import React from 'react'
import { api, AppConfig, TtsCacheInfo } from '../lib/api'
import {
  Button,
  Collapsible,
  SettingsGroup, Chip,
  Row,
  Select,
  Slider,
  Switch,
  TextArea,
  TextField,
  VolumeSlider,
  useLiveSave } from '../components/ui'
import { ToneTableEditor } from '../components/ToneTable'
import { providerPatch } from '../lib/tts-preset'
import { providersOrFallback } from '../lib/tts-providers'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** ms → 「数字 + 单位」，优先还原成能整除的大单位，读起来最自然 */
function splitDuration(ms: number) {
  const v = Math.max(1, Number(ms) || 0)
  if (v % DAY === 0) return { n: v / DAY, unit: 'day' }
  if (v % HOUR === 0) return { n: v / HOUR, unit: 'hour' }
  return { n: Math.max(1, Math.round(v / MINUTE)), unit: 'minute' }
}

function joinDuration(n: number, unit: string) {
  const factor = unit === 'day' ? DAY : unit === 'hour' ? HOUR : MINUTE
  const v = Number(n)
  if (!Number.isFinite(v) || v <= 0) return DAY
  return Math.round(v * factor)
}

function fmtBytes(b: number) {
  const mb = Number(b || 0) / 1024 / 1024
  return mb >= 1 ? `${mb.toFixed(2)} MB` : `${Math.round(Number(b || 0) / 1024)} KB`
}

interface Props {
  config: AppConfig
  patch: (p: Record<string, unknown>) => Promise<AppConfig>
  notify: (m: string, e?: boolean) => void
}

/** '+8Hz' → 8；'0Hz' → 0；乱值回落 0 */
function parseHz(v: string) {
  const n = Number(String(v || '').replace(/[^-\d]/g, ''))
  return Number.isFinite(n) ? Math.max(-20, Math.min(20, n)) : 0
}

export default function VoicePage({ config, patch, notify }: Props) {
  const t = config.tts
  const [providers, setProviders] = React.useState<Record<string, any>>({})
  /** 提供方名单没送到时的说明（空着就是一切正常） */
  const [listError, setListError] = React.useState('')
  /** 正在拉音频型号 */
  const [fetchingModels, setFetchingModels] = React.useState(false)
  /** 这次拉到的新型号：下拉里标个「新」，但绝不自动切过去 */
  const [newModels, setNewModels] = React.useState<string[]>([])
  const [testing, setTesting] = React.useState(false)
  const [state, setState] = React.useState('')
  const [liveVoices, setLiveVoices] = React.useState<any[]>([])
  const [loadingVoices, setLoadingVoices] = React.useState(false)
  const [cacheInfo, setCacheInfo] = React.useState<TtsCacheInfo | null>(null)

  const refreshCache = React.useCallback(async () => {
    try {
      setCacheInfo(await api.tts.cacheInfo())
    } catch {
      setCacheInfo(null)
    }
  }, [])

  /**
   * 要提供方名单。
   *
   * 以前是 .then(setProviders) 就完了 —— 名单没送到（老主进程、通道没注册）的时候，
   * 报错被吞掉，名单永远是空的，页面上那个「提供方」下拉就成了一只点不开的空壳，
   * 用户看着像软件坏了。所以这里：拿不到就用内置名单顶上，并把原因摆出来。
   */
  const loadProviders = React.useCallback(async () => {
    try {
      const list = await api.tts.providers()
      const r = providersOrFallback(list)
      setProviders(r.providers)
      setListError(r.degraded ? '没读到提供方名单，先用内置的顶着。重启一下软件就好。' : '')
    } catch (e: any) {
      const r = providersOrFallback(null)
      setProviders(r.providers)
      setListError('提供方名单没送到（' + String(e?.message || e) + '），先用内置的顶着。重启一下软件就好。')
    }
  }, [])

  /**
   * 手动拉一次音频型号。
   *
   * 型号是唯一没法写死的东西 —— 各家随时上新，所以给个按钮让用户自己去问。
   * 拉到的只并进上面的下拉，**不碰**当前用的型号：换不换由用户自己选。
   */
  const fetchAudioModels = async () => {
    setFetchingModels(true)
    try {
      const r = await api.tts.fetchModels()
      if (!r.ok) {
        notify(r.message || '没拉到型号清单', true)
        return
      }
      // 并进本地这份名单，下拉立刻就能选
      setProviders((prev) => {
        const p = prev[r.provider]
        if (!p) return prev
        const known = p.models || []
        const models = [...known, ...(r.models || []).filter((m: string) => !known.includes(m))]
        return { ...prev, [r.provider]: { ...p, models } }
      })
      setNewModels(r.added || [])
      if ((r.added || []).length) {
        notify(`拉到 ${r.added.length} 个新型号：${r.added.join('、')}。当前还在用「${t.model}」，想换自己点上面的下拉`)
      } else {
        notify(r.message || '拉到了，没有新的音频型号')
      }
    } catch (e: any) {
      notify(String(e?.message || e), true)
    } finally {
      setFetchingModels(false)
    }
  }

  React.useEffect(() => {
    loadProviders()
    refreshCache()
    const off = api.tts.onState((s) => setState(s.state === 'idle' ? '' : s.state))
    return off
  }, [refreshCache, loadProviders])

  const preset = providers[t.provider] || null

  /** 跟着提供方换的分步说明（主进程给的；老批次没有就空着） */
  const guide: string[] = Array.isArray(preset?.guide) ? preset.guide : []
  /** 申请 Key 的地址：提示里只写域名，真正的跳转交给「去申请 Key」按钮 */
  const keyHost = (() => {
    try {
      return preset?.consoleUrl ? new URL(preset.consoleUrl).host : ''
    } catch {
      return ''
    }
  })()
  /** 真要 Key 的才警告；「自定义」经常压根不校验 Key，警告了只会误导 */
  const keyRequired = preset?.needsKey === true
  /** 「自定义」没有预置列表：模型和音色得自己写，不能只给一个下拉 */
  const freeForm = t.provider === 'custom'
  /** 模型 / 音频格式这两个下拉有没有东西可填：Edge、系统语音没有模型，格式只有一种时不值得占一行 */
  const showModel = freeForm || (preset?.models?.length || 0) > 0
  const showFormat = (preset?.formats?.length || 0) > 1
  /** 「试一句」里写的话；留空就念默认句。纯本地，不落盘 */
  const [sample, setSample] = React.useState('')

  const openKeyPage = () => {
    if (!preset?.consoleUrl) return
    api.app.openExternal(preset.consoleUrl).catch(() => notify('打不开链接', true))
  }

  // 免密钥的提供方（Edge / 系统语音）音色要现取
  const dynamic = t.provider === 'edge' || t.provider === 'system'

  const loadVoices = React.useCallback(
    async (force?: boolean) => {
      if (!dynamic) {
        setLiveVoices([])
        return
      }
      setLoadingVoices(true)
      try {
        const r = await api.tts.voices(t.provider, force)
        if (r.ok && r.voices?.length) setLiveVoices(r.voices)
        else if (r.message) notify(r.message, true)
      } catch (e: any) {
        notify(String(e?.message || e), true)
      } finally {
        setLoadingVoices(false)
      }
    },
    [dynamic, t.provider, notify]
  )

  React.useEffect(() => {
    loadVoices()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t.provider])

  const applyProvider = async (id: string) => {
    const p = providers[id]
    if (!p) return
    await patch({ tts: providerPatch(p, { baseUrl: t.baseUrl, model: t.model, voice: t.voice, format: t.format }) })
    if (id === 'system') {
      // 系统语音默认音色取自本机列表，取完再回填
      const r = await api.tts.voices('system').catch(() => null)
      if (r?.ok && r.voices?.length) patch({ tts: { voice: r.voices[0].id } })
    }
  }

  /**
   * 试听。text 留空念默认句；voice 给了就只换音色，别的照当前配置。
   * 走的是主进程那条「验嗓子」的路：不换备用嗓子，配置坏了就得让它坏给你看。
   */
  const audition = async (opt?: { text?: string; voice?: string }) => {
    setTesting(true)
    setState('loading')
    try {
      const r = await api.tts.test(opt)
      notify(`合成成功，耗时 ${r.latency} ms`)
    } catch (e: any) {
      notify(String(e?.message || e), true)
    } finally {
      setTesting(false)
      setState('')
    }
  }

  const set = (k: string, v: unknown) => patch({ tts: { [k]: v } })

  /**
   * Fish 的密钥只有一把 —— 就是「音色」页的 platformKeys.fish。
   *
   * 原来这个框读写的是 tts.apiKey，于是同一把 Fish 密钥要粘两遍，
   * 而且两处可能对不上（改了一边，另一边还停在旧的）。
   * 现在 Fish 时这个框跟音色页共用一个地方：填一次，两边都对。
   *
   * 只写 platformKeys.fish、不碰 tts.apiKey —— 后者那把是 MiMo 用的，
   * 在这儿改 Fish 密钥不能把它冲掉，来回切提供方才不会互相污染。
   */
  const fishKey = String(config.platformKeys?.fish || '')
  const apiKeyValue = t.provider === 'fish' ? fishKey || String(t.apiKey || '') : String(t.apiKey || '')
  const setApiKey = (v: string) => {
    if (t.provider === 'fish') patch({ platformKeys: { fish: v } })
    else set('apiKey', v)
  }

  /** 纯标点弹幕的语气词那组配置。整块是可选的，补丁只带改动的那个字段（store 是深合并） */
  const ij = {
    enabled: t.interjection?.enabled !== false,
    tones: t.interjection?.tones || '',
    ellipsis: t.interjection?.ellipsis === true }
  const setInterjection = (p: Record<string, unknown>) => patch({ tts: { interjection: p } })
  /** 队列堆积时加速朗读那组配置。整块可选，补丁只带改动的那个字段（store 是深合并） */
  const cu = {
    enabled: t.catchUp?.enabled !== false,
    threshold: Number(t.catchUp?.threshold) || 5,
    rate: Number(t.catchUp?.rate) || 1.5,
    holdSec: Number(t.catchUp?.holdSec ?? 30) }
  const setCatchUp = (p: Record<string, unknown>) => patch({ tts: { catchUp: p } })
  /** 合成失败时的备用嗓子。整块可选，补丁只带改动的那个字段（store 是深合并） */
  const fb = {
    enabled: t.fallback?.enabled !== false,
    provider: t.fallback?.provider === 'system' ? ('system' as const) : ('edge' as const),
    voice: t.fallback?.voice || 'zh-CN-XiaoxiaoNeural',
    cooldownMs: Number(t.fallback?.cooldownMs) || 5 * MINUTE }
  const setFallback = (p: Record<string, unknown>) => patch({ tts: { fallback: p } })

  /**
   * B站默认昵称改念的那个称呼。
   * 它紧挨着 TTS 的开关，改一个字就写一次盘太伤，交给 useLiveSave 停手 600ms 再落。
   */
  const defaultNameDraft = useLiveSave(t.defaultUserName || '', async (v) => {
    await set('defaultUserName', v.trim() || '一个b站用户')
  })

  /** 名字里那一长串数字改念的称呼（同样停手 600ms 再落盘） */
  const digitRunDraft = useLiveSave(t.digitRunText || '', async (v) => {
    await set('digitRunText', v.trim() || '一串数字')
  })

  /* ------------------------------ 合成缓存 ------------------------------ */
  const cache = t.cache || { enabled: true, ttlMs: 7 * DAY, maxMB: 200 }
  const [ttlUnit, setTtlUnit] = React.useState(() => splitDuration(Number(t.cache?.ttlMs) || 0).unit)

  // 换算单位时保持总时长不变：7 天 → 单位切到小时，显示成 168
  const ttlFactor = ttlUnit === 'day' ? DAY : ttlUnit === 'hour' ? HOUR : MINUTE
  const ttlShown = Math.max(1, Math.round((Number(cache.ttlMs) || MINUTE) / ttlFactor))
  const ttlDraft = useLiveSave(String(ttlShown), async (v) => {
    await patchCache({ ttlMs: joinDuration(Number(v) || 1, ttlUnit) })
  })

  async function patchCache(p: Record<string, unknown>) {
    await patch({ tts: { cache: p } })
    refreshCache()
  }

  async function pruneCache() {
    try {
      const r = await api.tts.cachePrune()
      notify(r.removed ? `已清理 ${r.removed} 条过期缓存` : '没有过期的缓存')
    } catch (e: any) {
      notify(String(e?.message || e), true)
    }
    refreshCache()
  }

  async function clearCache() {
    try {
      const r = await api.tts.cacheClear()
      notify(`已清空 ${r.cleared} 条缓存，回收 ${fmtBytes(r.bytes)}`)
    } catch (e: any) {
      notify(String(e?.message || e), true)
    }
    refreshCache()
  }

  const source = liveVoices.length ? liveVoices : preset?.voices || []
  const voiceOptions = source.map((v: any) => ({
    value: typeof v === 'string' ? v : v.id,
    label: typeof v === 'string' ? v : v.label }))
  if (voiceOptions.length === 0) voiceOptions.push({ value: t.voice, label: t.voice || '（自定义）' })
  else if (t.voice && !voiceOptions.some((o: any) => o.value === t.voice)) {
    voiceOptions.unshift({ value: t.voice, label: `${t.voice}（当前）` })
  }

  const needsKey = preset ? preset.needsKey !== false : true
  const hideStyle = preset ? preset.supportsStylePrompt === false : false
  // 只有 Edge 和 Windows 系统语音认音高参数，别的给了也是白给，控件就不出现
  const supportsPitch = t.provider === 'edge' || t.provider === 'sapi' || t.protocol === 'sapi'

  return (
    <div className="section page-cols">
      <SettingsGroup
        icon="voice" title="TTS 服务"
        desc="选念弹幕用哪个引擎。声音（音色）在左边「音色」页配"
        help="这一页只管「用哪个引擎念」—— 一次只用一个提供方。谁的声音、能不能现场设计音色、Fish / OpenAI 的密钥，都在左边「音色」页；MiMo 的密钥两边共用，就是下面这个框。不想申请密钥可以先用「Edge 朗读」或「系统语音」顶上。"
        actions={
          <Button variant="tonal" small onClick={() => audition()} disabled={testing} icon="play">
            {testing ? '合成中…' : '测试语音'}
          </Button>
        }
      >
        <div className="grid">
          <Select
            tour="provider"
            label="提供方"
            value={t.provider}
            onChange={applyProvider}
            options={Object.values(providers).map((p: any) => ({ value: p.id, label: p.name }))}
          />
          {t.provider === 'custom' && (
            <Select
              label="调用协议"
              value={t.protocol}
              onChange={(v) => set('protocol', v)}
              options={[
                { value: 'chat-completions', label: 'chat/completions（MiMo 等）' },
                { value: 'audio-speech', label: 'audio/speech（OpenAI 等）' },
              ]}
            />
          )}
        </div>

        {/* 名单没送到时的说明：不能默默变成一个点不开的空框 */}
        {listError && (
          <div className="tip tip--warn" style={{ marginTop: 12 }}>
            {listError}
            <Button variant="text" small icon="refresh" onClick={() => loadProviders()}>
              再读一次
            </Button>
          </div>
        )}

        {/* 怎么用：跟着选中的提供方换 */}
        {guide.length > 0 && (
          <div className="tts-guide" data-tour="guide">
            <div className="tts-guide__head">
              <span className="tts-guide__title">怎么用 · {preset?.name || t.provider}</span>
              {preset?.consoleUrl && (
                <Button variant="text" small icon="link" onClick={openKeyPage}>
                  去申请 Key
                </Button>
              )}
            </div>
            <ol className="tts-guide__steps">
              {guide.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          </div>
        )}

        {needsKey && (
          <div className="grid" style={{ marginTop: 12 }}>
            <TextField label="Base URL" value={t.baseUrl} onChange={(v) => set('baseUrl', v)} mono />
            <TextField
              tour="apikey"
              label="API Key"
              value={apiKeyValue}
              onChange={(v) => setApiKey(v)}
              type="password"
              mono
            />
          </div>
        )}

        {(showModel || showFormat) && (
          <div className="grid" style={{ marginTop: 12 }}>
            {showModel &&
              (freeForm ? (
                <TextField
                  label="模型"
                  value={t.model}
                  onChange={(v) => set('model', v)}
                  mono
                  placeholder="按那家服务的文档填"
                />
              ) : (
                <Select
                  label="模型"
                  value={t.model}
                  onChange={(v) => set('model', v)}
                  options={(preset?.models || []).map((m: string) => ({
                    value: m,
                    label: newModels.includes(m) ? m + '（新）' : m,
                  }))}
                />
              ))}
            {showFormat && (
              <Select
                label="音频格式"
                value={t.format}
                onChange={(v) => set('format', v)}
                options={(preset?.formats || []).map((f: string) => ({ value: f, label: f }))}
              />
            )}
          </div>
        )}

        {/* 拉一次最新的音频型号：手动点，不自动换 */}
        {preset?.canListModels === true && (
          <div className="row" style={{ marginTop: 8, gap: 8, alignItems: 'center' }}>
            <Button
              variant="text"
              small
              icon="refresh"
              onClick={fetchAudioModels}
              disabled={fetchingModels}
            >
              {fetchingModels ? '读取中…' : '获取音频模型'}
            </Button>
            <span className="row__hint">
              问一次 {preset?.name} 的接口，把最新的音频型号取回来。取到的只加进上面的下拉，不会自动换掉你现在用的。
            </span>
          </div>
        )}

        {/* 音色单独占一行：字段横向伸缩，右边贴着「试听这个音色」—— 换音色时逐个听 */}
        <div className="tts-voice">
          {freeForm ? (
            <TextField
              label="音色"
              value={t.voice}
              onChange={(v) => set('voice', v)}
              mono
              placeholder="按那家服务的文档填"
            />
          ) : (
            <Select label="音色" value={t.voice} onChange={(v) => set('voice', v)} options={voiceOptions} />
          )}
          <Button
            tour="audition"
            variant="text"
            small
            icon="play"
            onClick={() => audition({ voice: t.voice })}
            disabled={testing}
          >
            试听这个音色
          </Button>
        </div>

        {/* 这是全局默认。观众自己的声音、MiMo 的音色设计，都去「音色」页 */}
        <div className="tip" style={{ marginTop: 8 }}>
          这是所有人共用的默认音色。要让不同观众用不同声音说话，去「音色」页注册：观众弹幕发
          #音色列表 关键词 搜索、#绑定 序号 选定，也可以发 #设计 温柔的御姐音 现场造一个；
          发 #删除音色 恢复默认。
        </div>

        <div className="grid" style={{ marginTop: 12 }}>
          <TextField
            label="试一句"
            value={sample}
            onChange={setSample}
            onEnter={() => audition({ text: sample })}
            placeholder="留空就念默认那句"
          />
          <div className="tts-try">
            <Button
              variant="tonal"
              small
              icon="play"
              onClick={() => audition({ text: sample })}
              disabled={testing}
            >
              {testing ? '合成中…' : '试听'}
            </Button>
            <span className="row__hint">用当前配置念左边这句话，留空念默认句。</span>
          </div>
        </div>

        {dynamic && (
          <div className="row" style={{ marginTop: 12, gap: 8, alignItems: 'center' }}>
            <Button variant="text" small onClick={() => loadVoices(true)} disabled={loadingVoices} icon="refresh">
              {loadingVoices ? '读取中…' : '刷新音色列表'}
            </Button>
            <span className="row__hint">
              {t.provider === 'edge'
                ? `已载入 ${liveVoices.length || 0} 个音色`
                : `本机已安装 ${liveVoices.length || 0} 个语音`}
            </span>
          </div>
        )}

        {keyRequired && !apiKeyValue && (
          <div className="tip tip--warn" style={{ marginTop: 12 }}>
            还没填 API Key，弹幕不会朗读。{keyHost ? `去 ${keyHost} 生成一个，` : ''}或改用 Edge 朗读 / 系统语音。
          </div>
        )}
      </SettingsGroup>
      <SettingsGroup icon="check" title="开关">
        <Row label="启用语音播报">
          <Switch tour="tts-enabled" value={t.enabled} onChange={(v) => set('enabled', v)} />
        </Row>
        <Row label="朗读用户名" hint="关闭后只念弹幕内容">
          <Switch value={t.readUsername} onChange={(v) => set('readUsername', v)} />
        </Row>
        <Row
          label="默认昵称不念数字"
         
          help="bili_3706983133743519 这种没改过名的账号，念出来就是一长串数字。"
        >
          <Switch
            value={t.renameDefaultUser !== false}
            onChange={(v) => set('renameDefaultUser', v)}
          />
        </Row>
        {t.renameDefaultUser !== false && (
          <Row label="念作" hint="纯数字的名字也按这个念">
            <div style={{ width: 200 }}>
              <TextField
                label="念作"
                value={defaultNameDraft.value}
                onChange={defaultNameDraft.onChange}
                onBlur={defaultNameDraft.onBlur}
              />
            </div>
          </Row>
        )}
        <Row
          label="名字里的长数字不念"
         
          help="比如「小明20240101」会念成「小明一串数字」，只有那一串被换掉。默认昵称（bili_xxx）仍归上面那条管。"
        >
          <Switch value={t.renameDigitRun !== false} onChange={(v) => set('renameDigitRun', v)} />
        </Row>
        {t.renameDigitRun !== false && (
          <Row label="数字念作" hint="只换那一串数字，名字其余部分照念">
            <div style={{ width: 200 }}>
              <TextField
                label="数字念作"
                value={digitRunDraft.value}
                onChange={digitRunDraft.onChange}
                onBlur={digitRunDraft.onBlur}
              />
            </div>
          </Row>
        )}
        <Row label="礼物">
          <Switch value={t.readGift} onChange={(v) => set('readGift', v)} />
        </Row>
        <Row label="上舰">
          <Switch value={t.readGuard} onChange={(v) => set('readGuard', v)} />
        </Row>
        <Row label="醒目留言 SC">
          <Switch value={t.readSuperchat} onChange={(v) => set('readSuperchat', v)} />
        </Row>
        <Row label="进场欢迎" hint="人多的直播间会很吵">
          <Switch value={t.readEnter} onChange={(v) => set('readEnter', v)} />
        </Row>
      </SettingsGroup>

      <SettingsGroup
        icon="vol" title="语速与语气"
        desc={hideStyle ? '这个提供方不支持风格指令，用语速调' : '一句话告诉模型用什么语气念'}
        help={hideStyle ? undefined : '风格指令会作为 user 消息传给模型，用来控制语气、语速、情绪。文本里也能写（开心 语速稍快）、（东北话）这样的标签。'}
      >
        <Row label={`语速 ${(Number(t.speed) || 1).toFixed(2)}×`} hint="1.00 为正常语速">
          <div style={{ width: 200 }}>
            <Slider
              value={Number(t.speed) || 1}
              min={0.5}
              max={2}
              step={0.05}
              onChange={(v) => set('speed', v)}
            />
          </div>
        </Row>
        {supportsPitch && (
          <Row label={`音高 ${t.pitch || '+0Hz'}`} hint="只有 Edge 朗读和系统语音认这个">
            <div style={{ width: 200 }}>
              <Slider
                value={parseHz(t.pitch)}
                min={-20}
                max={20}
                step={1}
                suffix=" Hz"
                onChange={(v) => set('pitch', `${v >= 0 ? '+' : '-'}${Math.abs(v)}Hz`)}
              />
            </div>
          </Row>
        )}
        {!hideStyle && (
          <>
            <div style={{ marginTop: 16 }}>
              <TextArea label="风格指令" value={t.stylePrompt} onChange={(v) => set('stylePrompt', v)} rows={3} />
            </div>
          </>
        )}
      </SettingsGroup>

      <SettingsGroup icon="power" title="当前状态">
        <div className="row__hint">{state ? `正在${state === 'loading' ? '合成' : '播放'}…` : '空闲'}</div>
      </SettingsGroup>

      <Collapsible icon="stop" title="更多朗读规则" desc="节流、队列加速、语气词、换嗓子、重复去重">
        <SettingsGroup icon="stop" title="节流与过滤">
          <Row label="音量">
            <div style={{ width: 200 }}>
              <VolumeSlider value={t.volume} onChange={(v) => set('volume', v)} />
            </div>
          </Row>
          <Row label="单条最大字数">
            <div style={{ width: 200 }}>
              <Slider value={t.maxLength} min={10} max={200} step={5} onChange={(v) => set('maxLength', v)} suffix=" 字" />
            </div>
          </Row>
          <Row label="两条播报最小间隔">
            <div style={{ width: 200 }}>
              <Slider
                value={t.minIntervalMs}
                min={0}
                max={5000}
                step={100}
                onChange={(v) => set('minIntervalMs', v)}
                suffix=" ms"
              />
            </div>
          </Row>
          <Row label="同一用户冷却时间" hint="防止同一个人刷屏刷爆语音">
            <div style={{ width: 200 }}>
              <Slider
                value={t.perUserCooldownMs}
                min={0}
                max={60000}
                step={1000}
                onChange={(v) => set('perUserCooldownMs', v)}
                suffix=" ms"
              />
            </div>
          </Row>
          <Row label="20 秒内重复内容合并" hint="弹幕刷屏时只念一次">
            <Switch value={t.mergeDuplicate} onChange={(v) => set('mergeDuplicate', v)} />
          </Row>
          <div style={{ marginTop: 16 }}>
            <TextArea
              label="屏蔽词（逗号或换行分隔）"
              value={t.blockWords}
              onChange={(v) => set('blockWords', v)}
              rows={2}
            />
          </div>
        </SettingsGroup>

        <SettingsGroup
          icon="skip" title="队列堆积时加速朗读"
          desc="待念的攒到设定条数就快放"
          help="弹幕刷起来时播报是追不上的：一条念完要几秒，等念到的时候那句话早就滚过去了。待念的攒到设定条数就按下面的倍率快放，读完再等一会儿没人说话才回原速。改的是播放速度，不是合成的语速 —— 音色不变，也不会升调。"
        >
          <Row label="启用" hint="关掉就永远按原语速念">
            <Switch value={cu.enabled} onChange={(v) => setCatchUp({ enabled: v })} />
          </Row>
          <Row label={`堆到 ${cu.threshold} 条开始加速`} hint="含正在念的那一条">
            <div style={{ width: 200 }}>
              <Slider
                value={cu.threshold}
                min={2}
                max={20}
                step={1}
                onChange={(v) => setCatchUp({ threshold: v })}
                suffix=" 条"
              />
            </div>
          </Row>
          <Row label={`加速倍率 ${cu.rate.toFixed(2)}×`} hint="只加快播放，音调不变">
            <div style={{ width: 200 }}>
              <Slider
                value={cu.rate}
                min={1}
                max={2.5}
                step={0.05}
                onChange={(v) => setCatchUp({ rate: v })}
              />
            </div>
          </Row>
          <Row label={`读完后再等 ${cu.holdSec} 秒`} hint="这段时间内没有新的要念，才切回原速">
            <div style={{ width: 200 }}>
              <Slider
                value={cu.holdSec}
                min={0}
                max={120}
                step={5}
                onChange={(v) => setCatchUp({ holdSec: v })}
                suffix=" 秒"
              />
            </div>
          </Row>
        </SettingsGroup>

        <SettingsGroup
          icon="chat" title="纯标点弹幕念成语气词"
          desc="整条只有符号的弹幕，换成语气词再念"
          help="观众只发一个「？」「！」「…」时，TTS 念出来基本是静音 —— 他发了，直播间却没听到。按符号换成一句对应语气的语气词再念：原文没有实词，所以这不是替他加话，只是把他本来就有的语气说出口。"
          actions={<Chip>{ij.tones.trim() ? '自定义词表' : '内置默认'}</Chip>}
        >
          <Row label="启用" hint="只管整条只有符号的弹幕">
            <Switch value={ij.enabled !== false} onChange={(v) => setInterjection({ enabled: v })} />
          </Row>
          <Row label="省略号也念（呃…）" hint="关掉就保持静音">
            <Switch value={ij.ellipsis === true} onChange={(v) => setInterjection({ ellipsis: v })} />
          </Row>
          <div style={{ marginTop: 8 }}>
            <ToneTableEditor
              tones={ij.tones}
              builtin={t.interjection?.builtinTones || ''}
              ellipsis={ij.ellipsis}
              onChange={(v) => setInterjection({ tones: v })}
            />
          </div>
        </SettingsGroup>

        <SettingsGroup
          icon="refresh" title="自动换嗓子，别让直播间静音"
          desc="在线语音这一句没合成出来，就换免费嗓子念完"
          help="在线语音（Fish / MiMo / OpenAI）这一句没合成出来 —— 超时、断网、额度用完、平台自己出错 —— 就换下面这个免费嗓子把这句念完。Key 填错或没权限（401/403）不换：那是配置错了，悄悄换掉的话你永远发现不了自己填的 Key 是坏的。"
        >
          <Row label="启用" hint="只管平台临时抽风；配置错误照样报错">
            <Switch value={fb.enabled !== false} onChange={(v) => setFallback({ enabled: v })} />
          </Row>
          <div className="grid" style={{ marginTop: 8 }}>
            <Select
              label="备用嗓子"
              value={fb.provider === 'system' ? 'system' : 'edge'}
              onChange={(v) =>
                setFallback({
                  provider: v,
                  // 系统语音的音色是本机装的，这里给不了列表 —— 换过去就交给系统默认
                  voice: v === 'system' ? '' : fb.voice || 'zh-CN-XiaoxiaoNeural' })
              }
              options={[
                { value: 'edge', label: 'Edge 朗读（免费 · 免密钥）' },
                { value: 'system', label: '系统语音（本地 · 离线）' },
              ]}
            />
            {fb.provider !== 'system' && (
              <Select
                label="备用音色"
                value={fb.voice || 'zh-CN-XiaoxiaoNeural'}
                onChange={(v) => setFallback({ voice: v })}
                options={(providers.edge?.voices || []).map((v: any) => ({ value: v.id, label: v.label }))}
              />
            )}
          </div>
          <Row
            label={`冷却 ${Math.round((fb.cooldownMs || 0) / MINUTE)} 分钟`}
           
            help="这段时间里直接走备用嗓子，不再去撞那个抽风的平台 —— 否则每条弹幕都要先卡满一次超时才降级。冷却结束会自动回去试一次，通了就换回来。"
          >
            <div style={{ width: 200 }}>
              <Slider
                value={Math.round((fb.cooldownMs || 0) / MINUTE)}
                min={1}
                max={30}
                step={1}
                onChange={(v) => setFallback({ cooldownMs: v * MINUTE })}
                suffix=" 分钟"
              />
            </div>
          </Row>
        </SettingsGroup>

        <SettingsGroup
          icon="layers" title="重复的话不再重复合成"
          desc="同一句话合成一次，之后直接播本地那份"
          help="同一套音色 + 同一句话，第一次生成后存到本机；保留时长内再遇到就直接播本地那份，不再向服务请求。每命中一次就刷新保存时间 —— 常说的话会一直续期，没人再说的话自然过期。"
          actions={
            <div className="row" style={{ gap: 8 }}>
              <Button variant="text" small onClick={pruneCache} icon="refresh">
                清理过期
              </Button>
              <Button variant="tonal" small onClick={clearCache} icon="delete">
                清空
              </Button>
            </div>
          }
        >
          <Row label="启用缓存" hint="关掉后不再读写，已存的不会自动删">
            <Switch value={cache.enabled !== false} onChange={(v) => patchCache({ enabled: v })} />
          </Row>

          <div className="grid" style={{ marginTop: 12 }}>
            <TextField
              label="保留时长"
              value={ttlDraft.value}
              onChange={ttlDraft.onChange}
              onBlur={ttlDraft.onBlur}
              mono
            />
            <Select
              label="单位"
              value={ttlUnit}
              onChange={(v) => {
                setTtlUnit(v)
                patchCache({ ttlMs: joinDuration(Number(ttlDraft.value) || 1, v) })
              }}
              options={[
                { value: 'minute', label: '分钟' },
                { value: 'hour', label: '小时' },
                { value: 'day', label: '天' },
              ]}
            />
          </div>

          <Row label={`容量上限 ${cache.maxMB || 0} MB`} hint="装满了从「最久没人说过」的那句开始删">
            <div style={{ width: 200 }}>
              <Slider
                value={cache.maxMB || 0}
                min={20}
                max={1024}
                step={20}
                suffix=" MB"
                onChange={(v) => patchCache({ maxMB: v })}
              />
            </div>
          </Row>

          <div className="tip" style={{ marginTop: 12 }}>
            {cacheInfo ? (
              <>
                已存 <span className="mono">{cacheInfo.entries}</span> 条 · 占用{' '}
                <span className="mono">{fmtBytes(cacheInfo.bytes)}</span> · 累计省下{' '}
                <span className="mono">{cacheInfo.hits}</span> 次合成
                {cacheInfo.putCount ? ` · 生成过 ${cacheInfo.putCount} 条` : ''}
                {cacheInfo.enabled === false ? ' · 当前已停用' : ''}
              </>
            ) : (
              '正在读取缓存状态…'
            )}
          </div>
          <div className="row__hint" style={{ marginTop: 8 }}>
            存在本机（{cacheInfo?.dir || 'userData/tts-cache'}），不上传。
          </div>
        </SettingsGroup>

      </Collapsible>

    </div>
  )
}
