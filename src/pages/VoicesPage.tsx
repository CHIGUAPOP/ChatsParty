import React from 'react'
import { api, AppConfig, LlmProvider, VoiceProfile, VoiceSearchHit } from '../lib/api'
import { inspectKey, keySummary } from '../lib/keys'
import { Button, Collapsible, SectionTitle, SettingsGroup, Row, Select, Slider, Switch, TextArea, TextField, useLiveSave } from '../components/ui'
import VoiceManager from '../components/VoiceManager'
import { SOURCE_LABEL } from '../lib/tts-providers'

interface Props {
  config: AppConfig
  patch: (p: Record<string, unknown>) => Promise<AppConfig>
  notify: (m: string, e?: boolean) => void
}

/**
 * 平台密钥输入行：边打边存 + 一键校验 + 指纹回显。
 *
 * 密钥是错一个字符就 401 的东西，而 401 的原因在界面上完全看不出来 ——
 * 是少了字符、带了不可见字符，还是这把 Key 早就过期了？
 * 所以既把「已保存的是哪一把」（指纹）摆到明面上，也把「平台认不认」（校验）做成一步。
 *
 * 保存是自动的（和语音页的 Key 输入框一致），不需要回车也不需要点保存；
 * 「校验」按的是已保存的那一把，点它之前输入框会先失焦把最后一次改动落盘。
 */
function KeyRow({
  label,
  source,
  value,
  onSave,
  notify }: {
  label: string
  source: string
  value: string
  onSave: (v: string) => void
  notify: (m: string, e?: boolean) => void
}) {
  const [busy, setBusy] = React.useState(false)
  const [check, setCheck] = React.useState<{
    ok: boolean
    message: string
    tried?: { model: string; status: number; message: string }[]
  } | null>(null)

  const live = useLiveSave(value, (v) => {
    // 换了 Key，上一次的自检结论就作废了，别让人对着旧结论判断新钥匙
    setCheck(null)
    onSave(v)
  })

  const info = inspectKey(live.value)
  const savedInfo = inspectKey(value)

  const verify = async () => {
    // 输入框还focus着的话，先让它失焦把最后一次改动落盘，校验的才是真存进去的那把
    live.onBlur()
    setBusy(true)
    try {
      const r = await api.voices.keycheck(source)
      setCheck({ ok: r.ok, message: r.message, tried: r.tried })
      notify(r.message, !r.ok)
    } catch (e: any) {
      notify(String(e?.message || e), true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <TextField
        label={label}
        value={live.value}
        onChange={live.onChange}
        onBlur={live.onBlur}
        type="password"
        mono
      />
      <div className="row" style={{ gap: 8, marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Button variant="text" small onClick={verify} disabled={busy} icon="link">
          {busy ? '校验中…' : '校验 Key'}
        </Button>
        <span className="row__hint" style={{ fontSize: 12 }}>
          已保存：{keySummary(value)}
        </span>
      </div>
      {info.warnings.length > 0 && (
        <div className="tip tip--warn" style={{ marginTop: 8, fontSize: 12 }}>
          粘贴的内容{info.warnings.join('、')}，会自动清理
          {!info.empty && savedInfo.len !== info.len ? `（清理后长度 ${info.len}）` : ''}
        </div>
      )}
      {check && (
        <div className={check.ok ? 'tip' : 'tip tip--warn'} style={{ marginTop: 8, fontSize: 12 }}>
          {check.message}
          {check.tried && check.tried.length > 0 && (
            <div style={{ marginTop: 6 }}>
              {check.tried.map((t) => (
                <div key={t.model} className="mono">
                  {t.model} → HTTP {t.status || '网络错误'}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * 音色设计扩写。
 *
 * 观众发「#设计 御姐音」这种四个字的要求，直接喂给 voicedesign 模型等于让模型
 * 自由发挥：年龄、共鸣、语速这些维度全是空的，同一个要求两次生成可能完全不像。
 * 所以先让文本大模型按一条固定公式（年龄性别口音 / 明暗厚薄虚实粗细 / 共鸣咬字 /
 * 语速语气 / 质感距离 / 职业锚点）把要求补全成 60~120 字的结构化描述，再交给 TTS。
 *
 * 模型名是唯一不能写死的东西 —— 各家随时上下架模型，所以模型列表一律在线检测。
 */
/**
 * 六类音色指令的用途与参数样板。界面按这个顺序排。
 * 名字本身**不写在这里** —— 那是主播可以在界面上改的东西，存在 config.commands.voice 里。
 */
const VOICE_COMMANDS: { kind: string; label: string; arg: string }[] = [
  { kind: 'query', label: '查看自己的音色', arg: '' },
  { kind: 'list', label: '搜索音色', arg: ' 关键词' },
  { kind: 'bind', label: '绑定音色', arg: ' 序号或名字' },
  { kind: 'design', label: '设计专属音色', arg: ' 描述' },
  { kind: 'unbind', label: '恢复默认音色', arg: '' },
  { kind: 'help', label: '帮助', arg: '' },
]

/**
 * 逗号 / 顿号 / 换行分隔的一串叫法 → 数组。
 * 与 electron/store.cjs 的 normalizeCommandNames 同一套规则。
 */
function splitAliases(s: string): string[] {
  return String(s || '')
    .split(/[,，、\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
}

/**
 * 一个「叫法」输入框：边打边存。
 *
 * 显示用本地草稿（不会打到一半被标准化重排），停手 600ms 自动落盘，
 * 失焦再补一次。所以既不用回车，也不用点保存。
 */
function AliasField({
  label,
  hint,
  placeholder,
  value,
  onSave,
  notify }: {
  label: string
  hint?: string
  placeholder?: string
  value: string[]
  onSave: (arr: string[]) => Promise<unknown>
  notify: (m: string, e?: boolean) => void
}) {
  const live = useLiveSave(value.join('、'), (text) => {
    onSave(splitAliases(text)).catch((e: any) => notify(String(e?.message || e), true))
  })
  return (
    <TextField
      label={label}
      hint={hint}
      value={live.value}
      onChange={live.onChange}
      onBlur={live.onBlur}
      placeholder={placeholder}
    />
  )
}

/**
 * 指令名编辑器。
 *
 * 每类指令都能改成自己直播间顺口的叫法，多个叫法用逗号分隔，**第一个是正名**
 * （机器人回执和下面的命令一览都用它）。输入框删空 = 恢复内置叫法，
 * 不会出现「改错了导致这条指令再也没人触发得了」的死角。
 */
function CommandNamesCard({ config, patch, notify }: Props) {
  const voice = config.commands?.voice || {}
  const prefix = config.voicePolicy?.prefix || '#'

  const primary = (kind: string) => (Array.isArray(voice[kind]) ? voice[kind][0] || '' : '')

  const reset = async () => {
    const empty: Record<string, string[]> = {}
    for (const c of VOICE_COMMANDS) empty[c.kind] = []
    try {
      await patch({ commands: { voice: empty } })
      notify('指令名已恢复默认')
    } catch (e: any) {
      notify(String(e?.message || e), true)
    }
  }

  return (
    <div style={{ marginTop: 14 }}>
      <div className="grid">
        {VOICE_COMMANDS.map((c) => (
          <AliasField
            key={c.kind}
            label={`${c.label}的叫法`}
            placeholder="删空 = 用内置叫法"
            value={Array.isArray(voice[c.kind]) ? voice[c.kind] : []}
            onSave={(arr) => patch({ commands: { voice: { [c.kind]: arr } } })}
            notify={notify}
          />
        ))}
      </div>

      <div style={{ marginTop: 14 }}>
        <TextArea
          label="命令一览"
          hint="跟着上面的叫法自动变"
          value={VOICE_COMMANDS.map((c) => `${prefix}${primary(c.kind)}${c.arg}`).join('  ')}
          onChange={() => {}}
          rows={2}
        />
      </div>

      <div style={{ marginTop: 12 }}>
        {/* 点歌触发词跟音色指令是两回事（不用前缀、直接「点歌 歌名」），
            但主播改指令时想一起看到，就并排放在这里；点歌页里也能改，改的是同一处 */}
        <AliasField
          label="点歌触发词"
          hint="不用前缀，直接发「点歌 歌名」"
          placeholder="删空 = 用「点歌」"
          value={Array.isArray(config.music?.commands) ? config.music.commands : []}
          onSave={(arr) => patch({ music: { commands: arr } })}
          notify={notify}
        />
      </div>

      <div className="row" style={{ marginTop: 10, gap: 8 }}>
        <Button variant="text" small onClick={reset} icon="refresh">
          恢复默认叫法
        </Button>
      </div>

      <div className="tip" style={{ marginTop: 10 }}>
        多个叫法用逗号分隔，第一个是正名。
      </div>
    </div>
  )
}

function DesignExpander({ config, patch, notify }: Props) {
  const llm = config.llm || ({} as any)
  const [providers, setProviders] = React.useState<LlmProvider[]>([])
  const [formula, setFormula] = React.useState('')
  const [fallbackTemplate, setFallbackTemplate] = React.useState('')
  const [models, setModels] = React.useState<string[]>([])
  const [busy, setBusy] = React.useState<'detect' | 'check' | 'expand' | ''>('')
  const [rough, setRough] = React.useState('')
  const [result, setResult] = React.useState<{ text: string; model?: string; used: boolean; message?: string } | null>(
    null,
  )

  React.useEffect(() => {
    api.llm
      .providers()
      .then((r) => {
        setProviders(r.providers || [])
        setFormula(r.formula || '')
        setFallbackTemplate(r.template || '')
      })
      .catch(() => {})
  }, [])

  const template = String(llm.promptTemplate || '')
  // 提示词模板也是边打边存：长文本用 700ms 防抖，停手才落一次盘，不会每敲一个字写一次。
  // 和历史内置文案一模一样就存空字符串 —— 以后改内置文案时用户能自动跟着更新。
  const tpl = useLiveSave(template || fallbackTemplate, (v) => {
    patch({ llm: { promptTemplate: v === fallbackTemplate ? '' : v } })
  }, 700)

  const current = providers.find((x) => x.id === (llm.provider || 'deepseek'))
  const modelList = models.length ? models : []

  const setLlm = (k: string, v: unknown) => patch({ llm: { [k]: v } })

  const pickProvider = (id: string) => {
    const hit = providers.find((x) => x.id === id)
    setModels([])
    // 换供应商时清掉地址、套用它的默认模型，避免拿着 DeepSeek 的模型名去问 OpenAI
    patch({ llm: { provider: id, baseUrl: '', model: hit?.defaultModel || '' } })
  }

  const detect = async () => {
    setBusy('detect')
    try {
      const r = await api.llm.models()
      setModels(r.models || [])
      notify(r.ok ? `检测到 ${r.models.length} 个模型` : r.message, !r.ok)
      if (r.ok && r.models.length && !r.models.includes(String(llm.model || ''))) {
        notify(`当前模型「${llm.model || '空'}」不在列表里，从下面的下拉选一个`, true)
      }
    } catch (e: any) {
      notify(String(e?.message || e), true)
    } finally {
      setBusy('')
    }
  }

  const check = async () => {
    setBusy('check')
    try {
      const r = await api.llm.check()
      if (r.models && r.models.length) setModels(r.models)
      notify(r.message, !r.ok)
    } catch (e: any) {
      notify(String(e?.message || e), true)
    } finally {
      setBusy('')
    }
  }

  const expand = async () => {
    if (!String(rough).trim()) {
      notify('先写一句粗糙的要求，比如「御姐音」', true)
      return
    }
    setBusy('expand')
    try {
      const r = await api.llm.expand(rough)
      setResult({ text: r.text, model: r.model, used: r.used, message: r.message })
      notify(r.used ? '已扩写' : r.message || '没走 LLM，用的原话', !r.used)
    } catch (e: any) {
      notify(String(e?.message || e), true)
    } finally {
      setBusy('')
    }
  }

  return (
    <SettingsGroup
      icon="palette" title="音色设计扩写（LLM）"
      desc="观众发「#设计 御姐音」这种要求太糙，先让文本大模型按公式补全成一段结构化描述，再交给 MiMo 的音色设计模型。扩写失败会自动用原话兜底，不会卡住观众。"
      help="要求太糙时先让文本模型补全成结构化描述，再交给音色设计模型；扩写失败会用原话兜底"
      actions={
        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          <span className="row__hint" style={{ fontSize: 12 }}>
            启用扩写
          </span>
          <Switch value={llm.enabled !== false} onChange={(v) => setLlm('enabled', v)} />
        </div>
      }
    >
      <div className="grid">
        <Select
          label="LLM 供应商"
          value={llm.provider || 'deepseek'}
          onChange={pickProvider}
          options={
            providers.length
              ? providers.map((x) => ({ value: x.id, label: x.label }))
              : [{ value: 'deepseek', label: 'DeepSeek（默认）' }]
          }
        />
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8 }}>
          <Button variant="tonal" small onClick={detect} disabled={busy === 'detect'} icon="refresh">
            {busy === 'detect' ? '检测中…' : '检测模型列表'}
          </Button>
          <Button variant="text" small onClick={check} disabled={busy === 'check'} icon="link">
            {busy === 'check' ? '自检中…' : '自检'}
          </Button>
        </div>
      </div>

      <div className="grid" style={{ marginTop: 12 }}>
        <TextField
          label="模型（可手填）"
          value={llm.model || ''}
          onChange={(v) => setLlm('model', v.trim())}
          placeholder={current?.defaultModel || 'deepseek-chat'}
          mono
        />
        {modelList.length > 0 && (
          <Select
            label={`从检测到的 ${modelList.length} 个模型里选`}
            value={modelList.includes(llm.model || '') ? llm.model || '' : ''}
            onChange={(v) => setLlm('model', v)}
            options={[{ value: '', label: '（不改）' }, ...modelList.map((m) => ({ value: m, label: m }))]}
          />
        )}
      </div>

      <div className="grid" style={{ marginTop: 12 }}>
        <TextField
          label="接口地址"
          hint="留空用供应商默认"
          value={llm.baseUrl || ''}
          onChange={(v) => setLlm('baseUrl', v.trim())}
          placeholder={current?.baseUrl || 'https://api.deepseek.com/v1'}
          mono
        />
        <div>
          <div className="row__hint" style={{ fontSize: 12, marginBottom: 4 }}>
            发散程度 {Number(llm.temperature ?? 0.8).toFixed(1)}
          </div>
          <Slider
            value={Number(llm.temperature ?? 0.8)}
            min={0}
            max={1.5}
            step={0.1}
            onChange={(v) => setLlm('temperature', v)}
          />
        </div>
        <div>
          <div className="row__hint" style={{ fontSize: 12, marginBottom: 4 }}>
            最大输出 {Number(llm.maxTokens ?? 1200)} token
          </div>
          <Slider
            value={Number(llm.maxTokens ?? 1200)}
            min={200}
            max={4000}
            step={100}
            onChange={(v) => setLlm('maxTokens', v)}
          />
        </div>
      </div>

      <div style={{ marginTop: 12 }}>
        <Row
          label="关闭模型思考"
          hint="关掉后更快也更完整"
        >
          <Switch value={llm.noThink !== false} onChange={(v) => setLlm('noThink', v)} />
        </Row>
      </div>

      <div style={{ marginTop: 12 }}>
        <KeyRow
          label={`${current?.label || 'LLM'} API Key`}
          source="llm"
          value={llm.apiKey || ''}
          onSave={(v) => patch({ llm: { apiKey: v } })}
          notify={notify}
        />
      </div>

      <SectionTitle>补全公式</SectionTitle>
      <TextArea
        label="模型要填的公式"
        hint="改提示词模板时照着这个写"
        value={formula}
        onChange={() => {}}
        rows={6}
      />

      <div style={{ marginTop: 12 }}>
        <TextArea
          label="提示词模板"
          value={tpl.value}
          onChange={tpl.onChange}
          onBlur={tpl.onBlur}
          rows={10}
        />
        <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          <Button
            variant="text"
            small
            icon="refresh"
            onClick={() => {
              patch({ llm: { promptTemplate: '' } })
              notify('已恢复默认模板')
            }}
          >
            恢复默认
          </Button>
        </div>
      </div>

      <div style={{ marginTop: 14 }}>
        <TextField
          label="试一句粗糙要求"
          value={rough}
          onChange={setRough}
          onEnter={expand}
          placeholder="御姐音 / 温柔的大叔 / 台湾腔女生"
        />
        <div className="row" style={{ gap: 8, marginTop: 8 }}>
          <Button variant="tonal" small onClick={expand} disabled={busy === 'expand'} icon="play">
            {busy === 'expand' ? '扩写中…' : '扩写看看'}
          </Button>
        </div>
        {result && (
          <div className={result.used ? 'tip' : 'tip tip--warn'} style={{ marginTop: 10 }}>
            {result.used ? (
              <>
                补全后（{result.model}）：{result.text}
              </>
            ) : (
              <>没走 LLM：{result.message}。设计音色时会直接用观众的原文。</>
            )}
          </div>
        )}
      </div>

      <div className="tip" style={{ marginTop: 12 }}>
        {current?.note || ''}
        {current?.keyUrl ? (
          <>
            {' '}
            Key 在 <span className="mono">{current.keyUrl}</span> 拿。
          </>
        ) : null}
      </div>
    </SettingsGroup>
  )
}

export default function VoicesPage({ config, patch, notify }: Props) {
  const p = config.voicePolicy || ({} as any)
  const [library, setLibrary] = React.useState<VoiceProfile[]>(config.voiceLibrary || [])
  const [managerOpen, setManagerOpen] = React.useState(false)
  const [bindings, setBindings] = React.useState<Record<string, string>>(config.voiceBindings || {})
  const [keyword, setKeyword] = React.useState('')
  const [source, setSource] = React.useState('all')
  const [results, setResults] = React.useState<VoiceSearchHit[]>([])
  const [errors, setErrors] = React.useState<string[]>([])
  const [searching, setSearching] = React.useState(false)
  const [testingId, setTestingId] = React.useState('')
  const [checking, setChecking] = React.useState(false)
  const [fishModels, setFishModels] = React.useState<string[]>([])
  /** 各平台能用的型号（platform id -> 型号列表），「管理音色」里给每个音色单独选型号用 */
  const [providerModels, setProviderModels] = React.useState<Record<string, string[]>>({})
  const [clearing, setClearing] = React.useState(false)
  const [netResults, setNetResults] = React.useState<
    { id: string; label: string; base: string; dns: string; ip: string; tcp: string; http: number | null; ok: boolean; message: string }[]
  >([])

  React.useEffect(() => {
    api.voices
      .library()
      .then((r) => {
        setLibrary(r.library || [])
        setBindings((r.bindings as any) || {})
      })
      .catch(() => {})
    const off = api.voices.onChanged((v) => {
      setLibrary(v.library || [])
      setBindings(v.bindings || {})
    })
    // Fish 的模型名是官网随时在变的，从主进程那份清单里取
    api
      .tts
      .providers()
      .then((r: any) => {
        setFishModels(r?.fish?.models || [])
        const map: Record<string, string[]> = {}
        for (const [id, p] of Object.entries(r || {})) {
          const ms = (p as any)?.models
          if (Array.isArray(ms) && ms.length) map[id] = ms
        }
        setProviderModels(map)
      })
      .catch(() => {})
    return off
  }, [])

  const search = async (force?: boolean) => {
    setSearching(true)
    setErrors([])
    try {
      const r = await api.voices.search(source, keyword, { limit: 12, force })
      setResults(r.voices || [])
      setErrors(r.errors || [])
      if (!r.ok) {
        // 把平台返回的真实原因抛出来，别再盖一句笼统的提示
        notify(r.errors?.[0] || '没搜到符合条件的音色，换个关键词试试', true)
      }
    } catch (e: any) {
      notify(String(e?.message || e), true)
    } finally {
      setSearching(false)
    }
  }

  const netcheck = async () => {
    setChecking(true)
    try {
      const r = await api.voices.netcheck('all')
      setNetResults(r.results || [])
      const bad = (r.results || []).filter((x) => x.tcp !== 'ok')
      notify(
        bad.length
          ? `${bad.map((b) => b.label).join('、')} 直连不通，需要代理`
          : '各平台网络都正常',
        bad.length > 0,
      )
    } catch (e: any) {
      notify(String(e?.message || e), true)
    } finally {
      setChecking(false)
    }
  }

  const test = async (payload: Parameters<typeof api.voices.test>[0]) => {
    setTestingId(String(JSON.stringify(payload)))
    try {
      const r = await api.voices.test(payload)
      notify(`合成成功，耗时 ${r.latency} ms`)
    } catch (e: any) {
      notify(String(e?.message || e), true)
    } finally {
      setTestingId('')
    }
  }

  const addVoice = async (hit: VoiceSearchHit) => {
    try {
      await api.voices.add(hit.source, { id: hit.id, name: hit.name, hint: hit.hint })
      notify(`已注册「${hit.name}」，观众可以绑定了`)
    } catch (e: any) {
      notify(String(e?.message || e), true)
    }
  }

  // 绑定指向一条已经不在库里的音色 = 这个人只会听到默认音色。
  // 正常删除档案会顺手清掉绑定，出现孤儿说明配置某一步没走完，摆出来让主播能收拾。
  const orphanUids = Object.entries(bindings)
    .filter(([, pid]) => !library.some((v) => v.id === pid))
    .map(([uid]) => uid)

  /**
   * 清理完之后重新拉一次核对。
   * 光按「发过几次解绑请求」报成功是假的 —— 真没写进去的话界面还是老样子，
   * 主播只会觉得按钮没反应，却不知道到底清没清掉。
   */
  const clearOrphans = async () => {
    if (clearing || !orphanUids.length) return
    const targets = [...orphanUids]
    setClearing(true)
    try {
      for (const uid of targets) await api.voices.unbind(uid)
      const r = await api.voices.library()
      const left = Object.entries(r.bindings || {}).filter(
        ([, pid]) => !(r.library || []).some((v) => v.id === pid),
      ).length
      if (left) notify(`清掉了 ${targets.length - left} 条，还剩 ${left} 条没清掉 —— 再点一次试试`, true)
      else notify(`已清理 ${targets.length} 条失效绑定`)
    } catch (e: any) {
      notify(String(e?.message || e || '清理失败'), true)
    } finally {
      setClearing(false)
    }
  }

  const set = (k: string, val: unknown) => patch({ voicePolicy: { [k]: val } })

  const boundCount = Object.keys(bindings).length
  const randomIds = new Set(library.filter((v) => v.randomVoice).map((v) => v.id))
  const randomCount = randomIds.size
  const randomUserCount = Object.values(bindings).filter((pid) => randomIds.has(pid)).length
  const randomOn = p.randomVoiceOnFirstSpeak !== false
  const randomReady = config.tts?.provider === 'mimo' && Boolean(String(config.tts?.apiKey || '').trim())

  return (
    <div className="section page-cols">
      <SettingsGroup
        icon="search" title="搜索各平台的音色"
        desc="实时去平台拉，不缓存名单。Fish（fish.audio）搜到的音色可以直接引用，不用先克隆；搜不到换个短词或往后翻页。"
        actions={
          <div style={{ display: 'flex', gap: 8 }}>
            <Select
              label="平台"
              value={source}
              onChange={setSource}
              options={[
                { value: 'all', label: '全部（按策略）' },
                ...Object.keys(SOURCE_LABEL).map((k) => ({ value: k, label: SOURCE_LABEL[k] })),
              ]}
            />
            <Button variant="tonal" small onClick={() => search(true)} disabled={searching} icon="search">
              {searching ? '搜索中…' : '搜索'}
            </Button>
          </div>
        }
      >
        <TextField
          tour="voice-search"
          label="关键词"
          value={keyword}
          onChange={setKeyword}
          onEnter={() => search()}
          placeholder="御姐 / 男声 / narration / 粤语"
        />

        {results.length > 0 && (
          <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {results.map((hit) => {
              const known = library.some((v) => v.platform === hit.source && v.voice === hit.id)
              return (
                <div key={`${hit.source}-${hit.id}`} className="row" style={{ gap: 8 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600 }}>{hit.name}</div>
                    <div className="row__hint mono" style={{ fontSize: 12 }}>
                      {SOURCE_LABEL[hit.source] || hit.source} · {hit.hint || hit.id}
                    </div>
                  </div>
                  <Button variant="text" small onClick={() => test({ source: hit.source, voice: hit })} disabled={!!testingId} icon="play">
                    试听
                  </Button>
                  <Button variant="tonal" small onClick={() => addVoice(hit)} disabled={known} icon="add">
                    {known ? '已注册' : '注册'}
                  </Button>
                </div>
              )
            })}
          </div>
        )}

        {errors.length > 0 && (
          <div className="tip tip--warn" style={{ marginTop: 12 }}>
            {errors.slice(0, 3).join('；')}
          </div>
        )}

        <div className="row__hint" style={{ marginTop: 12 }}>
          发弹幕时观众搜的是这里的结果；搜不到或没填 Fish Key 时，到右侧「平台接入」里补。
        </div>
      </SettingsGroup>

      <SettingsGroup
        icon="key" title="平台接入"
        desc="Fish / OpenAI 的 Key、接口地址、Fish 全局模型统一在这里；MiMo 的密钥跟朗读页共用"
        help="Fish 的音色搜索、默认朗读、音色试听共用这一把 Key。接口地址与代理也在这一张卡里；朗读页不再重复摆输入框。"
      >
        <div className="row__hint" style={{ marginBottom: 8 }}>
          Fish / OpenAI 的 Key 只在这里填；MiMo 的密钥跟朗读页共用同一把。「校验 Key」以真合成一次为准，会走当前模型。
        </div>
        <div className="grid">
          <KeyRow
            label="Fish Audio API Key"
            source="fish"
            value={config.platformKeys?.fish || ''}
            onSave={(v) => patch({ platformKeys: { fish: v } })}
            notify={notify}
          />
          <KeyRow
            label="OpenAI API Key"
            source="openai"
            value={config.platformKeys?.openai || ''}
            onSave={(v) => patch({ platformKeys: { openai: v } })}
            notify={notify}
          />
        </div>

        <div className="grid" style={{ marginTop: 12 }}>
          <Select
            label="Fish 模型（全局唯一）"
            hint="默认朗读与所有没单独指定型号的 Fish 音色都跟这一档；单独换某个音色去「管理音色」里点它的型号"
            value={config.platformModel?.fish || ''}
            onChange={(v) => patch({ platformModel: { fish: v } })}
            options={[
              { value: '', label: fishModels[0] ? `平台默认（${fishModels[0]}）` : '平台默认（s3-pro-free）' },
              ...fishModels.map((m) => ({
                value: m,
                label: /-free$/.test(m) ? `${m}（免费）` : `${m}（要 API 额度）`,
              })),
            ]}
          />
        </div>

        <Collapsible icon="tune" title="接口地址、代理与连通性" desc="留空用官方默认；国内直连不通再调这里">
          <div className="grid">
            <Select
              label="外网请求怎么走"
              value={config.proxy?.mode || 'auto'}
              onChange={(v) => patch({ proxy: { mode: v } })}
              options={[
                { value: 'auto', label: '自动（被墙的平台走系统代理）' },
                { value: 'system', label: '全部走系统代理' },
                { value: 'direct', label: '全部直连' },
              ]}
            />
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 160 }}>
              <Button variant="tonal" small onClick={netcheck} disabled={checking} icon="refresh">
                {checking ? '检测中…' : '连通性自检'}
              </Button>
            </div>
          </div>

          <div className="grid" style={{ marginTop: 12 }}>
            <TextField
              label="Fish 接口地址"
              hint="留空用默认；填完整 .../v1/tts 也会自动收成根地址"
              value={config.platformBase?.fish || ''}
              onChange={(v) => patch({ platformBase: { fish: v.trim() } })}
              placeholder="https://api.fish.audio"
              mono
            />
            <TextField
              label="OpenAI 接口地址"
              hint="留空用默认；e.g. https://api.openai.com/v1"
              value={config.platformBase?.openai || ''}
              onChange={(v) => patch({ platformBase: { openai: v.trim() } })}
              placeholder="https://api.openai.com/v1"
              mono
            />
          </div>

          {netResults.length > 0 && (
            <div className="netcheck" style={{ marginTop: 12 }}>
              {netResults.map((r) => {
                const direct = r.tcp === 'ok'
                return (
                  <div key={r.id} className="netcheck__row">
                    <span className={`netcheck__dot${r.ok ? ' is-ok' : direct ? ' is-warn' : ' is-bad'}`} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>{r.label}</div>
                      <div className="row__hint mono" style={{ fontSize: 11 }}>
                        {r.base} · DNS {r.dns} · {r.ip || '无'} · 直连 TCP {r.tcp}
                      </div>
                      <div className="row__hint" style={{ fontSize: 12 }}>
                        {r.message}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          <div className="tip" style={{ marginTop: 12 }}>
            Fish 的 Key 必须在 fish.audio 生成（Kitta 的 fishaudio.org 密钥不通用）；新账号先用免费档 s3-pro-free / s2.1-pro-free。
            校验 Key 以真合成为准：401 是 Key 不对，402 是 API 额度不够，403 是没有对应权限；钱包接口 403 只代表没有 billing:read，不妨碍合成。
          </div>
        </Collapsible>
      </SettingsGroup>

      <SettingsGroup
        icon="users"
        title="音色库"
        actions={
          <Button variant="tonal" small icon="playlist" onClick={() => setManagerOpen(true)}>
            管理音色
          </Button>
        }
      >
        {orphanUids.length > 0 && (
          <div className="tip tip--warn" style={{ marginBottom: 12 }}>
            {'有 ' + orphanUids.length + ' 条绑定指向已经不在库里的音色（uid ' + orphanUids.slice(0, 3).join('、') + '），这些人现在只会听到默认音色。'}
            <div style={{ marginTop: 8 }}>
              <Button variant="tonal" small onClick={clearOrphans} disabled={clearing} icon="delete">
                {clearing ? '清理中…' : '清理失效绑定（' + orphanUids.length + '）'}
              </Button>
            </div>
          </div>
        )}
        <div className="voice-summary">
          <div className="voice-summary__row">
            <span className="voice-summary__num">{library.length}</span> 个音色 · 
            <span className="voice-summary__num">{boundCount}</span> 人在用 · 
            <span className="voice-summary__num">{library.filter((v) => v.enabled === false).length}</span> 个已停用
            {randomCount > 0 ? (
              <> · <span className="voice-summary__num">{randomUserCount}</span> 位随机音色使用者</>
            ) : null}
          </div>
          <div className="row__hint" style={{ fontSize: 12 }}>
            搜到音色点「注册」加进库里；批量启用、停用、解绑、删除用右上角「管理音色」。
          </div>
        </div>
      </SettingsGroup>

      <SettingsGroup
        icon="shuffle"
        title="首次发言随机音色"
        desc="没绑定音色的观众第一次被朗读时，从 35 种 MiMo 文字设计音色里随机抽一种：先建档、绑定，再用它念这条弹幕。"
      >
        <Row
          label="给首次发言的观众随机分配 MiMo 音色"
          hint="已有音色的人（包括被停用的）不会被动到；主播和本机登录账号不参与"
        >
          <Switch value={randomOn} onChange={(v) => set('randomVoiceOnFirstSpeak', v)} />
        </Row>
        {!randomOn ? null : !randomReady ? (
          <div className="tip tip--warn" style={{ marginBottom: 6 }}>
            随机音色还不会生效：到「朗读」页把提供方选成“小米 MiMo”并填好 API Key。
          </div>
        ) : !p.enabled ? (
          <div className="tip tip--warn" style={{ marginBottom: 6 }}>
            随机音色还不会生效：下面的「启用弹幕音色命令」总开关当前是关的。
          </div>
        ) : null}
        <div className="row__hint">
          35 种描述涵盖不同年龄、性别、质感和语速（清栀、暖柚、墨言、青川、阿岳……）；前 35 位尽量一人一种，不撞声。
          已为 <b>{randomUserCount}</b> 位观众分配、库里有 <b>{randomCount}</b> 条随机音色；
          点上方「管理音色」再选「随机音色」可只看这些人。
        </div>
      </SettingsGroup>

      <Collapsible icon="palette" title="音色设计扩写（LLM）">
        <DesignExpander config={config} patch={patch} notify={notify} />
      </Collapsible>

      <Collapsible icon="chat" title="观众怎么用与门槛" desc="命令前缀、粉丝牌要求、每人能占几个名额">
        <SettingsGroup icon="chat" title="观众怎么用">
          <div className="grid">
            <Row label="启用弹幕音色命令">
              <Switch value={p.enabled} onChange={(v) => set('enabled', v)} />
            </Row>
            <TextField label="命令前缀" value={p.prefix || '#'} onChange={(v) => set('prefix', v || '#')} mono />
          </div>
          <CommandNamesCard config={config} patch={patch} notify={notify} />
        </SettingsGroup>

        <SettingsGroup icon="check" title="门槛与配额">
          <Row label="需要粉丝牌才能换音色" hint="房管和主播不受限制">
            <Switch value={p.requireMedal} onChange={(v) => set('requireMedal', v)} />
          </Row>
          {p.requireMedal && (
            <div className="tip" style={{ marginBottom: 6 }}>
              {config.room?.anchorUid
                ? `已识别主播 ${config.room.anchor || `（uid ${config.room.anchorUid}）`}，主播和房管不受这条限制。`
                : '还没识别出主播，去「连接」页连一次直播间。'}
            </div>
          )}
          {p.requireMedal && (
            <Row label={`粉丝牌等级 ≥ ${p.minMedalLevel || 1}`}>
              <div style={{ width: 200 }}>
                <Slider value={p.minMedalLevel || 1} min={1} max={40} step={1} onChange={(v) => set('minMedalLevel', v)} />
              </div>
            </Row>
          )}
          <Row label="允许搜索音色">
            <Switch value={p.allowSearch !== false} onChange={(v) => set('allowSearch', v)} />
          </Row>
          <Row label="允许绑定公共音色">
            <Switch value={p.allowBind !== false} onChange={(v) => set('allowBind', v)} />
          </Row>
          <Row label="允许用文字设计音色" hint="每次都会调 MiMo 的 voicedesign">
            <Switch value={p.allowDesign !== false} onChange={(v) => set('allowDesign', v)} />
          </Row>
          <Row label="用弹幕回执回复观众" hint="关闭后命令静默执行">
            <Switch value={p.replyInChat !== false} onChange={(v) => set('replyInChat', v)} />
          </Row>
          <Row
            label={`命令冷却 ${p.cooldownMs ? Math.round(p.cooldownMs / 1000) + ' 秒' : '不限'}`}
            hint="拖到最左＝不限"
          >
            <div style={{ width: 200 }}>
              <Slider value={p.cooldownMs ?? 5000} min={0} max={30000} step={1000} onChange={(v) => set('cooldownMs', v)} />
            </div>
          </Row>
          <Row label={`每天设计配额 ${p.dailyDesignLimit || 20} 次`} hint="防止有人刷爆额度">
            <div style={{ width: 200 }}>
              <Slider value={p.dailyDesignLimit || 20} min={1} max={200} step={1} onChange={(v) => set('dailyDesignLimit', v)} />
            </div>
          </Row>
          <Row label={`观众自造音色上限 ${p.maxAudienceVoices || 50} 个`} hint="绑定公共音色不占这个额度">
            <div style={{ width: 200 }}>
              <Slider value={p.maxAudienceVoices || 50} min={5} max={500} step={5} onChange={(v) => set('maxAudienceVoices', v)} />
            </div>
          </Row>
          <div style={{ marginTop: 14 }}>
            <Select
              label="每次搜索最多返回"
              value={String(p.searchLimit || 6)}
              onChange={(v) => set('searchLimit', Number(v))}
              options={[3, 5, 6, 8, 10].map((n) => ({ value: String(n), label: `${n} 个` }))}
            />
          </div>
        </SettingsGroup>
      </Collapsible>

      <VoiceManager
        open={managerOpen}
        onClose={() => setManagerOpen(false)}
        library={library}
        bindings={bindings}
        tts={config.tts}
        modelsByPlatform={providerModels}
        globalModels={config.platformModel as any}
        notify={notify}
      />
    </div>
  )
}
