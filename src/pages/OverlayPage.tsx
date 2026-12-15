import React from 'react'
import { api, AppConfig, MusicState } from '../lib/api'
import { Button, Collapsible, M3eField, SettingsGroup, Row, Slider, Switch, TextField, TextArea, Select } from '../components/ui'
import MusicWidget, { MUSIC_POS } from '../components/MusicWidget'
import DanmakuPreview, { DANMAKU_OVERFLOW, DANMAKU_POS } from '../components/DanmakuPreview'
import LyricPreview, { LYRIC_POS, LYRIC_LINE_OPTIONS } from '../components/LyricPreview'
import VoicePickPreview, { PICK_POS, PICK_HIT_OPTIONS } from '../components/VoicePickPreview'
import ViewersPreview, { VIEWERS_POS, VIEWERS_COUNT_OPTIONS } from '../components/ViewersPreview'

interface Props {
  config: AppConfig
  patch: (p: Record<string, unknown>) => Promise<AppConfig>
  notify: (m: string, e?: boolean) => void
}

interface OverlayStatus {
  enabled: boolean
  port: number
  url?: string
  clients: number
  error?: string
}

/**
 * 能单独打开的几块，一块一个 OBS「浏览器」源。
 *
 * id 必须与 electron/overlay.cjs 的 OVERLAY_PANELS、以及 overlay/index.html 里认的
 * 那几个名字一致 —— 对不上的话界面给出来的地址会是一个纯透明页，还不报错。
 * （smoke 里有断言盯着这三处。）
 */
const PANEL_SOURCES = [
  { id: 'danmaku', name: '弹幕', hint: '头像 + 昵称 + 内容' },
  { id: 'lyric', name: '歌词', hint: '当前唱到的那句高亮' },
  { id: 'music', name: '点歌', hint: '正在播放 + 队列' },
  { id: 'voicepick', name: '音色面板', hint: '观众搜音色时弹的候选' },
  { id: 'viewers', name: '在线观众', hint: '在线榜前几名' },
]

export default function OverlayPage({ config, patch, notify }: Props) {
  const o = config.overlay
  const [status, setStatus] = React.useState<OverlayStatus>({
    enabled: false,
    port: o.port,
    url: `http://127.0.0.1:${o.port}/overlay`,
    clients: 0 })
  const [checking, setChecking] = React.useState(false)
  const [check, setCheck] = React.useState<{ ok: boolean; message: string } | null>(null)
  /** 刚复制的是哪一个（'all' 或面板 id）。空串 = 谁都没复制 */
  const [copied, setCopied] = React.useState('')
  // 端口改一次就要重启一次服务，所以这里先本地打字，回车/失焦才提交
  const [portDraft, setPortDraft] = React.useState(String(o.port))
  // 预览要拿真实的点歌队列，没歌时也能看到「空态」长什么样
  const [music, setMusic] = React.useState<MusicState>({ items: [], current: null, queued: 0 })

  React.useEffect(() => setPortDraft(String(o.port)), [o.port])
  React.useEffect(() => {
    api.music.state().then(setMusic)
    return api.music.onState(setMusic)
  }, [])

  React.useEffect(() => api.overlay.onStatus(setStatus), [])

  // 桌面浮窗的设置搬去了弹幕页（浮窗弹的就是弹幕功能区里的东西，设置放那儿才找得到）

  const commitPort = () => {
    const v = Number(portDraft)
    if (!v || v < 1 || v > 65535 || v === Number(o.port)) {
      setPortDraft(String(o.port))
      return
    }
    patch({ overlay: { port: v } })
    notify(`叠加层端口改为 ${v}，服务重启中`)
  }

  /**
   * 端口没法「每敲一下存一下」—— 存一次就要重启一次叠加层服务。
   * 所以停手 1 秒自动提交；且只认完整端口（≥1024），
   * 免得打到一半的「1」「12」被当成端口真的去监听。
   * 回车 / 失焦仍然立即生效，两条路都留着。
   */
  React.useEffect(() => {
    if (portDraft === String(o.port)) return
    if (Number(portDraft) < 1024) return
    const t = window.setTimeout(() => commitPort(), 1000)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [portDraft, o.port])

  const start = async () => {
    const r = await api.overlay.start()
    if (!r.ok) notify(r.message || '启动失败', true)
    else notify(`叠加层已启动，端口 ${r.port}`)
  }

  const stop = async () => {
    await api.overlay.stop()
    notify('叠加层已停止')
  }

  const runCheck = async () => {
    setChecking(true)
    try {
      const r = await api.overlay.selfcheck()
      setCheck({ ok: r.ok, message: r.message })
      if (r.clients !== status.clients) setStatus((s) => ({ ...s, clients: r.clients }))
    } catch (e: any) {
      setCheck({ ok: false, message: String(e?.message || e) })
    } finally {
      setChecking(false)
    }
  }

  const pushTest = async () => {
    const r = await api.overlay.test()
    if (r.ok) notify('已推送测试消息，去 OBS 看有没有出现')
    else notify('还没有客户端连上，先在 OBS 里加上浏览器源', true)
  }

  const origin = status.url
    ? status.url.replace(/\/overlay.*$/, '')
    : `http://127.0.0.1:${o.port}`
  const url = status.url || `${origin}/overlay`
  /** 某一块的地址。'all' 就是原来那个「三块齐全」的地址 */
  const panelUrl = (id: string) => (id === 'all' ? `${origin}/overlay` : `${origin}/overlay/${id}`)

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(key)
      window.setTimeout(() => setCopied(''), 1600)
    } catch {
      notify('复制失败，手动选中地址复制吧', true)
    }
  }

  const live = status.enabled && status.clients > 0

  return (
    <div className="section overlay-page">
      <SettingsGroup
        icon="power" title="OBS 连接"
        desc="给 OBS / 直播姬用的本地弹幕画面；配好后在 OBS 里加「浏览器」源，URL 填下面的地址，背景默认透明"
        actions={
          <div className="row" style={{ gap: 8 }}>
            <Button variant="text" small onClick={() => api.overlay.open()} icon="link">
              在浏览器打开
            </Button>            {status.enabled ? (
              <Button variant="outlined" small onClick={stop} icon="stop">
                停止
              </Button>
            ) : (
              <Button small onClick={start} icon="play">
                启动
              </Button>
            )}
          </div>
        }
      >
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <span className="status-pill">
            <span
              className="status-dot"
              style={{ background: live ? '#4caf50' : status.enabled ? '#ffb300' : undefined }}
            />
            {status.enabled ? '服务运行中' : '服务未启动'}
          </span>
          <span className="status-pill">
            <span className="status-dot" style={{ background: live ? '#4caf50' : undefined }} />
            {/* 浮窗连的也是这个服务，所以这里数的是「画面数」——
                只写 OBS 的话，主播开着浮窗会以为 OBS 那边多连了一个 */}
            画面连接 {status.clients} 个
          </span>
          <M3eField style={{ maxWidth: 140 }}>
            <label slot="label" htmlFor="overlay-port">
              端口（改完自动生效）
            </label>
            <input
              id="overlay-port"
              className="cp-field__control"
              inputMode="numeric"
              value={portDraft}
              onChange={(e) => setPortDraft(e.target.value.replace(/[^\d]/g, ''))}
              // 逐字提交会把服务重启 5 次，所以交给上面那个防抖 effect；失焦/回车立即生效
              onBlur={commitPort}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitPort()
              }}
            />
          </M3eField>
        </div>

        <div className="row" data-tour="overlay-url" style={{ marginTop: 14, gap: 8, flexWrap: 'wrap' }}>
          <code className="overlay-url">{url}</code>
          <Button variant="tonal" small onClick={() => copy('all', url)}>
            {copied === 'all' ? '已复制' : '复制'}
          </Button>
          <Button variant="outlined" small onClick={pushTest} disabled={!status.enabled} icon="send">
            推一条测试消息
          </Button>
          <Button variant="text" small onClick={runCheck} disabled={checking} icon="refresh">
            {checking ? '检测中…' : '自检'}
          </Button>
        </div>

        {status.error && (
          <div className="tip tip--warn" style={{ marginTop: 12 }}>
            服务启动有问题：{status.error}
          </div>
        )}

        {check && (
          <div className={`tip${check.ok ? '' : ' tip--warn'}`} style={{ marginTop: 12 }}>
            {check.message}
          </div>
        )}

        {status.enabled && status.clients === 0 && (
          <div className="tip tip--warn" style={{ marginTop: 8 }}>
            服务正常，但 OBS 还没连上：源类型选「浏览器」、URL 填 <span className="mono">{url}</span>、宽高设成画布尺寸（1920×1080），改完点源的「刷新」。
          </div>
        )}

        <div className="tip" style={{ marginTop: 8 }}>
          别在 OBS 里勾选「源不可见时关闭浏览器源」，切场景回来会丢消息。
        </div>
      </SettingsGroup>


      <div className="overlay-grid">
        <div className="overlay-col overlay-col--main">
          <SettingsGroup icon="chat" title="弹幕显示" desc="位置、溢出、显示内容和条数；卡片样式在「弹幕样式」里调整。">
        <Row label="弹幕位置" hint="新弹幕始终贴着你选的角">
          <div style={{ width: 190 }}>
            <Select
              label="弹幕位置"
              value={o.danmakuPos || 'br'}
              onChange={(v) => patch({ overlay: { danmakuPos: v } })}
              options={DANMAKU_POS}
            />
          </div>
        </Row>

        <Row
          label="塞不下时"
          hint="被挤走的那条往哪边滑出去"
        >
          <div style={{ width: 260 }}>
            <Select
              label="塞不下时"
              value={o.danmakuOverflow || 'natural'}
              onChange={(v) => patch({ overlay: { danmakuOverflow: v } })}
              options={DANMAKU_OVERFLOW}
            />
          </div>
        </Row>

        <div className="obs-preview" style={{ marginTop: 4 }}>
          <span className="obs-preview__tag">效果预览</span>
          <DanmakuPreview pos={o.danmakuPos} feed={o.feedStyle === true} />
        </div>

        <Row label="显示头像">
          <Switch value={o.showFace} onChange={(v) => patch({ overlay: { showFace: v } })} />
        </Row>
        <Row label="显示粉丝勋章">
          <Switch value={o.showMedal} onChange={(v) => patch({ overlay: { showMedal: v } })} />
        </Row>
        <Row label="显示礼物">
          <Switch value={o.showGift} onChange={(v) => patch({ overlay: { showGift: v } })} />
        </Row>
        <Row label="显示醒目留言">
          <Switch value={o.showSuperchat} onChange={(v) => patch({ overlay: { showSuperchat: v } })} />
        </Row>
        <Row label="条数上限" hint="只是兜底，以能塞下为准">
          <div style={{ width: 220 }}>
            <Slider value={o.maxItems} min={5} max={120} step={5} onChange={(v) => patch({ overlay: { maxItems: v } })} suffix=" 条" />
          </div>
        </Row>
          </SettingsGroup>
        </div>

        <div className="overlay-col overlay-col--side">
          <SettingsGroup icon="palette" title="弹幕样式" desc="信息流开关、卡片透明度、字体和强调色；字体和强调色同时作用于主界面与弹幕浮窗的弹幕卡片。">
          <Row
            label="信息流样式"
            hint="普通弹幕轻量行内排版，礼物 / 醒目留言 / 上舰用强调卡片；主界面、弹幕浮窗和叠加层同步生效"
          >
            <Switch
              value={o.feedStyle === true}
              onChange={(v) => patch({ overlay: { feedStyle: v } })}
            />
          </Row>
          <Row label="卡片透明度" hint="100% 为当前设计；越低背景越透">
            <div style={{ width: 220 }}>
              <Slider
                value={o.cardOpacity ?? 100}
                min={20}
                max={100}
                step={5}
                onChange={(v) => patch({ overlay: { cardOpacity: v } })}
                suffix="%"
              />
            </div>
          </Row>
          <div className="grid">
            <Select
              label="字体"
              value={o.fontFamily}
              onChange={(v) => patch({ overlay: { fontFamily: v } })}
              options={[
                { value: 'system-ui, "Microsoft YaHei", sans-serif', label: '系统默认' },
                { value: '"Microsoft YaHei", sans-serif', label: '微软雅黑' },
                { value: '"PingFang SC", sans-serif', label: '苹方' },
                { value: '"Source Han Sans SC", sans-serif', label: '思源黑体' },
              ]}
            />
            <div className="cp-swatch">
              <span className="cp-swatch__label">强调色</span>
              <input
                className="color-input"
                type="color"
                value={o.accent}
                onChange={(e) => patch({ overlay: { accent: e.target.value.toUpperCase() } })}
              />
            </div>
          </div>
          </SettingsGroup>

          <SettingsGroup icon="desktop" title="尺寸与适配" desc="整体缩放会把头像、间距、圆角连同文字一起放大或缩小；只想动字就单独调字体大小。OBS 画布不是 1920×1080 时先调这个。">
        <Row label="界面大小" hint="左边对齐不变，整体等比例缩放">
          <div style={{ width: 220 }}>
            <Slider
              value={o.scale ?? 100}
              min={50}
              max={200}
              step={5}
              onChange={(v) => patch({ overlay: { scale: v } })}
              suffix="%"
            />
          </div>
        </Row>
        <Row label="字体大小" hint="只调字号，布局不动">
          <div style={{ width: 220 }}>
            <Slider
              value={o.fontSize ?? 100}
              min={50}
              max={200}
              step={5}
              onChange={(v) => patch({ overlay: { fontSize: v } })}
              suffix="%"
            />
          </div>
        </Row>
        <div className="row" style={{ gap: 8 }}>
          <Button variant="text" small onClick={() => patch({ overlay: { scale: 100, fontSize: 100 } })} icon="refresh">
            恢复默认
          </Button>
        </div>
            <Row label="自动避让" hint="同一侧真挨在一起才叠开">
              <Switch value={o.autoLayout !== false} onChange={(v) => patch({ overlay: { autoLayout: v } })} />
            </Row>
            <div className="tip" style={{ marginTop: 8 }}>
              窄于 640px（或矮于 540px）时各块会限宽限高，给弹幕留地方。
            </div>
          </SettingsGroup>
        </div>
      </div>

      <Collapsible icon="music" title="画面里还能放什么" desc="点歌面板、歌词、音色选择面板、在线观众">
        <SettingsGroup
          icon="music" title="点歌面板"
          desc="画面上常驻显示「正在播放」和接下来的待播列表。一首歌都没有时整块自动隐藏，不会在画面上留空框。"
        >
          <Row label="显示点歌面板">
            <Switch value={o.showMusic !== false} onChange={(v) => patch({ overlay: { showMusic: v } })} />
          </Row>
          <Row label="位置" hint="挑一个不和弹幕打架的角">
            <div style={{ width: 150 }}>
              <Select
                label="位置"
                value={o.musicPos || 'tl'}
                onChange={(v) => patch({ overlay: { musicPos: v } })}
                options={MUSIC_POS}
              />
            </div>
          </Row>
          <Row label="待播显示条数" hint="设为 0 就只显示正在播放那一首">
            <div style={{ width: 220 }}>
              <Slider
                value={o.musicQueueCount ?? 3}
                min={0}
                max={8}
                step={1}
                onChange={(v) => patch({ overlay: { musicQueueCount: v } })}
                suffix=" 首"
              />
            </div>
          </Row>

          <div className="obs-preview" style={{ marginTop: 12 }}>
            <span className="obs-preview__tag">效果预览</span>
            <MusicWidget
              state={music}
              queueCount={o.musicQueueCount}
              pos={o.musicPos || 'tl'}
            />
            {!music.current && music.items.length === 0 && (
              <div className="obs-preview__off">还没有歌 —— 去「点歌」页加一首，或让观众在弹幕里发「点歌 歌名」</div>
            )}
          </div>
        </SettingsGroup>

        <SettingsGroup
          icon="layers" title="歌词"
          desc="当前这首歌的歌词会跟着播放进度滚动。纯音乐间奏没有歌词时这一块自动隐藏，不会在画面上留空白。"
        >
          <Row label="显示歌词">
            <Switch value={o.showLyric !== false} onChange={(v) => patch({ overlay: { showLyric: v } })} />
          </Row>
          <Row label="位置" hint="默认底部居中">
            <div style={{ width: 150 }}>
              <Select
                label="位置"
                value={o.lyricPos || 'bc'}
                onChange={(v) => patch({ overlay: { lyricPos: v } })}
                options={LYRIC_POS}
              />
            </div>
          </Row>
          <Row label="同屏行数" hint="第一行是当前正在唱的，其余是提前预告">
            <div style={{ width: 150 }}>
              <Select
                label="同屏行数"
                value={String(o.lyricLines ?? 2)}
                onChange={(v) => patch({ overlay: { lyricLines: Number(v) } })}
                options={LYRIC_LINE_OPTIONS}
              />
            </div>
          </Row>

          <div className="obs-preview" style={{ marginTop: 12 }}>
            <span className="obs-preview__tag">效果预览</span>
            <LyricPreview pos={o.lyricPos} lines={o.lyricLines} />
          </div>
          <div className="tip" style={{ marginTop: 8 }}>
            预览不含缩放，实际大小在 OBS 里看。
          </div>
        </SettingsGroup>

        <SettingsGroup
          icon="voice" title="音色选择面板"
          desc="观众发「#音色列表 关键词」时，把候选连同信息摆到画面上供他挑；他再发「#绑定 2」，第 2 条就会被标出来。"
        >
          <Row label="显示选择面板">
            <Switch value={o.showVoicePick !== false} onChange={(v) => patch({ overlay: { showVoicePick: v } })} />
          </Row>
          <Row label="位置" hint="挑一个不和弹幕、歌词打架的角">
            <div style={{ width: 150 }}>
              <Select
                label="位置"
                value={o.voicePickPos || 'tr'}
                onChange={(v) => patch({ overlay: { voicePickPos: v } })}
                options={PICK_POS}
              />
            </div>
          </Row>
          <Row label="最多列几条" hint="列太多会顶掉弹幕">
            <div style={{ width: 150 }}>
              <Select
                label="最多列几条"
                value={String(o.voicePickHits ?? 4)}
                onChange={(v) => patch({ overlay: { voicePickHits: Number(v) } })}
                options={PICK_HIT_OPTIONS}
              />
            </div>
          </Row>
          <Row label="每条显示时长" hint="到点自动消失">
            <div style={{ width: 220 }}>
              <Slider
                value={Math.round((o.voicePickTtlMs ?? 8000) / 1000)}
                min={3}
                max={30}
                step={1}
                onChange={(v) => patch({ overlay: { voicePickTtlMs: v * 1000 } })}
                suffix=" 秒"
              />
            </div>
          </Row>

          <div className="obs-preview" style={{ marginTop: 12 }}>
            <span className="obs-preview__tag">效果预览</span>
            <VoicePickPreview pos={o.voicePickPos} hits={o.voicePickHits} />
          </div>
          <div className="tip" style={{ marginTop: 8 }}>
            一次显示一个人，排队时底部写「还有 N 位在等」。
          </div>
        </SettingsGroup>

        <SettingsGroup
          icon="users" title="在线观众（在线榜）"
          help="榜单 = B站「高能榜」+「在线用户」两份名单合并。挂着不动的纯潜水观众两边都不出现，所以它不等于观看人数。"
          desc="把观众榜常驻到画面上。榜单是两份合起来的：高能榜（在线且有过互动，有贡献值和名次）和在线用户（人在房间里就算，排名栏显示「-」）。合成之后仍然不等于观看人数 —— 挂着一直不动的纯潜水观众两边都不出现，榜上人数比实际观看人数少得多，别把它当在线人数用。"
        >
          <Row label="显示观众面板">
            <Switch value={o.showViewers !== false} onChange={(v) => patch({ overlay: { showViewers: v } })} />
          </Row>
          <Row label="位置" hint="挑一个不和弹幕、歌词打架的角">
            <div style={{ width: 150 }}>
              <Select
                label="位置"
                value={o.viewersPos || 'bl'}
                onChange={(v) => patch({ overlay: { viewersPos: v } })}
                options={VIEWERS_POS}
              />
            </div>
          </Row>
          <Row label="列几个人" hint="一屏放不下就少列几个">
            <div style={{ width: 150 }}>
              <Select
                label="列几个人"
                value={String(o.viewersCount ?? 5)}
                onChange={(v) => patch({ overlay: { viewersCount: Number(v) } })}
                options={VIEWERS_COUNT_OPTIONS}
              />
            </div>
          </Row>
          <Row label="自动刷新" hint="连上直播间之后按下面的间隔去拉一次榜">
            <Switch
              value={config.viewers?.enabled !== false}
              onChange={(v) => patch({ viewers: { enabled: v } })}
            />
          </Row>
          <Row label="刷新间隔" hint="接口有风控（-352），短于 10 秒会被自动抬回来">
            <div style={{ width: 220 }}>
              <Slider
                value={Math.round((config.viewers?.intervalMs ?? 20000) / 1000)}
                min={10}
                max={300}
                step={10}
                onChange={(v) => patch({ viewers: { intervalMs: v * 1000 } })}
                suffix=" 秒"
              />
            </div>
          </Row>

          <div className="obs-preview" style={{ marginTop: 12 }}>
            <span className="obs-preview__tag">效果预览</span>
            <ViewersPreview pos={o.viewersPos} count={o.viewersCount} />
          </div>
          <div className="tip" style={{ marginTop: 8 }}>
            榜上没人时整块自动隐藏。
          </div>
        </SettingsGroup>
      </Collapsible>


      <Collapsible icon="link" title="拆开用（推荐）" desc="把弹幕、歌词、点歌、音色面板、在线观众拆成独立的 OBS 浏览器源">
        <div className="card">
          <div className="row" style={{ gap: 8, marginBottom: 12 }}>
            <Button variant="text" small onClick={() => api.overlay.open('lyric')} icon="link">
              预览歌词源
            </Button>
          </div>
        <div className="panel-src">
          {PANEL_SOURCES.map((p) => (
            <div className="panel-src__row" key={p.id}>
              <span className="panel-src__name">{p.name}</span>
              <span className="panel-src__hint">{p.hint}</span>
              <code className="overlay-url panel-src__url">{panelUrl(p.id)}</code>
              <Button variant="tonal" small onClick={() => copy(p.id, panelUrl(p.id))}>
                {copied === p.id ? '已复制' : '复制'}
              </Button>
              <Button variant="text" small onClick={() => api.overlay.open(p.id)} icon="link">
                打开
              </Button>
            </div>
          ))}
        </div>
        <div className="tip" style={{ marginTop: 10 }}>
          建议按画布尺寸（1920×1080）建源，再用 OBS 的变换拖到想要的位置。
        </div>
        </div>
      </Collapsible>

      <Collapsible icon="edit" title="高级：自定义 CSS（仅叠加层）" desc="只在 OBS 叠加层页面注入；主界面和弹幕浮窗不加载">
        <div className="card">
          <TextArea
            label="自定义 CSS"
            value={o.customCss}
            onChange={(v) => patch({ overlay: { customCss: v } })}
            rows={4}
            placeholder=".cp-item { font-size: 20px; }"
          />
          <div className="row__hint" style={{ marginTop: 8 }}>
            主界面和弹幕浮窗共用信息流样式、透明度、字体与强调色；自定义 CSS 只影响叠加层，不跟随另外两处。
          </div>
        </div>
      </Collapsible>
    </div>
  )
}
