import React from 'react'
import {
  api,
  AppConfig,
  FloatDockPreview,
  FloatLayoutNode,
  FloatPanel,
  FloatState,
  LiveEvent,
} from '../lib/api'
import { MusicPlayerProvider } from '../lib/music-engine'
import { setResolvedFace } from '../lib/faces'
import { applyThemeConfig } from '../lib/theme'
import { useEmoticonBookSync } from '../lib/emoticons'
import { Icon, Slider, Snackbar, Switch, useDraftInput } from '../components/ui'
import ViewersList from '../components/ViewersList'
import PaidHistory from '../components/PaidHistory'
import MusicConsole from '../components/MusicConsole'
import { EventRow } from '../pages/DanmakuPage'

/**
 * 桌面浮窗外壳。
 *
 * 四个面板（弹幕 / 当前观众 / 礼物 / 音乐控制台）加载的都是应用渲染层本尊，
 * 只是 ?float=<panel> 让这里只渲染对应那一个区域 —— 所以样式跟弹幕功能区
 * 一模一样（同一套 M3 设计令牌、同一批组件），不存在「第二套渲染」。
 *
 * 一扇窗里可以有好几格：主进程给一棵布局树（上下 / 左右分叉），这里照着摆。
 * 拖动是手动的 —— 每一格顶上有一条抓手，按住它主进程就按光标位置挪窗口；
 * 拖到别的浮窗边上时那扇窗会亮起落点预览，松手就合并。
 *
 * 没有独立标题栏（用户点名去掉）：设置和 × 两颗按钮**直接融进内容自己的 UI** ——
 * 观众 / 礼物 / 音乐塞进各自卡片头部，弹幕贴在列表右上角。透明度走主进程的
 * 窗口级 setOpacity —— CSS 淡化在不透明底板上透不到窗后的桌面。
 */

/** 分叉中间那条缝的宽度（CSS 像素）。写进内联之前会先吸附到整设备像素 */
const GAP_CSS = 4

/**
 * 设备像素比 = 窗口字号（zoom）× 显示器缩放。
 *
 * 「边落没落在整像素上」只看它：字号 120% 时 1 个 CSS 像素是 1.2 个设备像素，
 * 按 CSS 像素取整等于没取整 —— 竖着拉窗口时每帧的小数部分都在变，
 * 底部那条 UI 的边就会一像素一像素地闪（用户实测：横向不抖、竖向抖）。
 */
const dprOf = () => (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1)

/** 把一段 CSS 长度吸附到整设备像素上（返回的还是 CSS 像素） */
const snapToDevice = (css: number) => Math.max(1, Math.round(css * dprOf())) / dprOf()

/** 布局树 → 格子。分叉按 r 分配比例，中间隔一条缝 */
function LayoutView({
  node,
  render,
}: {
  node: FloatLayoutNode
  render: (p: FloatPanel) => React.ReactNode
}) {
  if (node.t === 'leaf') return <>{render(node.p)}</>
  const dpr = dprOf()
  const gap = snapToDevice(GAP_CSS)
  return (
    <div className={`float-split float-split--${node.dir}`}>
      {/* 前一半落在**整设备像素**上，后一半把剩下的全拿走（剩下的自然也是整的）。
          按 flex-grow 平分的话两格会算出半个设备像素；按 CSS 像素 round 的话，
          字号不是整数时照样是半像素。缝也按比例从两边各扣一半，两格才真的各占一半。
          浏览器不支持 round() 时这条内联声明整条作废，退回 CSS 里的按比例分。 */}
      <div
        className="float-split__cell"
        style={{
          flex: `0 0 round(nearest, calc(${(node.r * 100).toFixed(4)}% - ${(node.r * gap).toFixed(4)}px), calc(1px / ${dpr}))`,
        }}
      >
        <LayoutView node={node.a} render={render} />
      </div>
      <div className="float-split__gap" style={{ flex: `0 0 ${gap}px` }} />
      <div className="float-split__cell">
        <LayoutView node={node.b} render={render} />
      </div>
    </div>
  )
}

/** 窗口内坐标 → 百分比。窗口自身有 zoom（字体大小），DIP 不能直接当 CSS 像素 */
const pct = (v: number | undefined, total: number | undefined) =>
  v === undefined || !total ? '0%' : `${(v / total) * 100}%`

/** 布局树里第一个叶子 —— 也就是这扇窗的「宿主」，旋钮取它的值 */
function firstPanel(node: FloatLayoutNode): FloatPanel {
  return node.t === 'leaf' ? node.p : firstPanel(node.a)
}

export default function FloatShell({ panel }: { panel: FloatPanel }) {
  const [config, setConfig] = React.useState<AppConfig | null>(null)
  const [events, setEvents] = React.useState<LiveEvent[]>([])
  const [status, setStatus] = React.useState('idle')
  const [fs, setFs] = React.useState<FloatState | null>(null)
  const [layout, setLayout] = React.useState<FloatLayoutNode>({ t: 'leaf', p: panel })
  const [dock, setDock] = React.useState<FloatDockPreview | null>(null)
  const [dockRect, setDockRect] = React.useState<FloatDockPreview | null>(null)
  const [dragging, setDragging] = React.useState(false)
  const [popPanel, setPopPanel] = React.useState<FloatPanel | null>(null)
  const [toast, setToast] = React.useState<{ message: string; error?: boolean }>({ message: '' })
  // 头像 data URL 到位后强制重渲染一次（跟主窗口同一套管线）
  const [, setFaceTick] = React.useState(0)
  const listRef = React.useRef<HTMLDivElement>(null)

  const notify = React.useCallback((message: string, error?: boolean) => {
    setToast({ message, error })
    window.setTimeout(() => setToast({ message: '' }), error ? 5200 : 3200)
  }, [])

  // 弹幕浮窗是独立的渲染进程，表情图册要自己订一份（主进程推给所有窗口）
  useEmoticonBookSync()

  // 浮窗也要跟着主题走：配色与界面风格（M3 / M2）都刷一遍
  React.useEffect(() => {
    if (config) applyThemeConfig(config.theme)
  }, [config?.theme?.seed, config?.theme?.mode, config?.theme?.style, config?.theme?.motion])

  const endDrag = React.useCallback(() => {
    setDragging(false)
    api.float?.dragEnd?.().catch(() => {})
  }, [])

  /**
   * 接住松手。**每一扇浮窗都要接**：拖动中那一格可能被拆成另一扇新窗口，
   * 原来的抓手已经不在 DOM 里了（指针捕获跟着没了），松手会落到新窗口头上。
   */
  const armDragEnd = React.useCallback(() => {
    const done = () => {
      window.removeEventListener('pointerup', done)
      window.removeEventListener('pointercancel', done)
      endDrag()
    }
    window.addEventListener('pointerup', done)
    window.addEventListener('pointercancel', done)
  }, [endDrag])

  React.useEffect(() => {
    api.config.get().then(setConfig)
    const offs: Array<(() => void) | undefined> = [
      api.config.onChanged(setConfig),
      api.live.onEvent((e) => {
        setEvents((prev) => {
          const next = [...prev, e]
          return next.length > 300 ? next.slice(next.length - 300) : next
        })
      }),
      api.live.onStatus((s) => setStatus(s.status)),
      api.live.onFace((f) => {
        setResolvedFace(f.src, f.data)
        setFaceTick((t) => t + 1)
      }),
    ]
    try {
      offs.push(api.float?.onState?.(setFs))
    } catch {
      /* 主进程批次旧时没有这批接口 —— 浮窗少个状态显示而已 */
    }
    api.float
      ?.state()
      .then(setFs)
      .catch(() => {})

    // 布局树 / 落点预览 / 别人正在拖 —— 老批次没有这批接口时退化成单格浮窗
    try {
      const p = api.float?.layout?.()
      if (p) p.then((l) => l?.layout && setLayout(l.layout)).catch(() => {})
      offs.push(api.float?.onLayout?.((l) => l?.layout && setLayout(l.layout)))
      offs.push(api.float?.onDock?.((d) => setDock(d || null)))
      offs.push(
        api.float?.onDrag?.((s) => {
          if (s?.active) armDragEnd()
          else setDragging(false)
        }),
      )
    } catch {
      /* noop */
    }
    return () => offs.forEach((f) => f && f())
  }, [armDragEnd])

  // 弹幕浮窗：列表自动滚动
  const autoScroll = config?.danmaku?.autoScroll !== false
  React.useEffect(() => {
    if (!autoScroll || !listRef.current) return
    listRef.current.scrollTop = listRef.current.scrollHeight
  }, [events, autoScroll])

  // 落点预览的几何用「上一帧」的矩形：换落点时靠 CSS 过渡滑过去，才叫预见性
  React.useEffect(() => {
    if (dock) setDockRect(dock)
  }, [dock])

  const primary = firstPanel(layout)
  const me = fs?.panels?.[primary]

  const closeFloat = async (p: FloatPanel) => {
    try {
      await api.float?.close(p)
    } catch {
      /* 收回失败多半是主进程已经不在了，窗也跟着没了 */
    }
  }

  /**
   * 旋钮的本地值：一拖就改本地、一拖就发主进程（主进程那边自己防抖落盘）。
   * 关键是**绝不用主进程回流的状态盖回来** —— 之前滑块受控于 fs，拖完要等
   * 一次 IPC 往返才回显，松手那一拍先弹回旧值再应用，手感就是「不跟手 + 回弹」。
   */
  const [knobs, setKnobs] = React.useState<{ opacity: number; scale: number } | null>(null)
  const effOpacity = knobs?.opacity ?? me?.opacity ?? 1
  const effScale = knobs?.scale ?? me?.scale ?? 100
  /** 透明度 / 字号是窗口级的：改的是宿主那一格，主进程会让同组每一格都跟着走 */
  const turn = (p: { opacity?: number; scale?: number }) => {
    setKnobs({ opacity: effOpacity, scale: effScale, ...p })
    api.float?.set(primary, p).catch(() => {})
  }

  /** 静音是每一格自己的事（只有音乐格有声音），所以按格记 */
  const [mutedLocal, setMutedLocal] = React.useState<Partial<Record<FloatPanel, boolean>>>({})
  const patchMuted = (p: FloatPanel, v: boolean) => {
    setMutedLocal((prev) => ({ ...prev, [p]: v }))
    api.float?.set(p, { muted: v }).catch(() => {})
    api.config
      .patch({ video: { muted: v } })
      .then(setConfig)
      .catch(() => notify('没改成：配置没写进去', true))
  }

  // 弹幕浮窗可关头像：关掉能一眼看更多弹幕（只对弹幕浮窗生效，弹幕姬里照常显示）
  const showFaces = config?.float?.panels?.danmaku?.showFaces !== false
  const patchShowFaces = (v: boolean) => {
    api.config
      .patch({ float: { panels: { danmaku: { showFaces: v } } } })
      .then(setConfig)
      .catch(() => notify('没改成：配置没写进去', true))
  }

  const onGripDown = (e: React.PointerEvent<HTMLDivElement>, p: FloatPanel) => {
    if (e.button !== 0) return
    e.preventDefault()
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* 抓不住也没关系，window 上的松手监听兜着 */
    }
    setDragging(true)
    api.float?.dragStart?.(p).catch(() => {})
    armDragEnd()
  }

  // 低不透明度时的可读性补偿：窗口级透明是整扇窗一起淡，文字没法单独豁免
  const dim = effOpacity < 0.75

  const renderPane = (p: FloatPanel) => {
    const pme = fs?.panels?.[p]
    // 静音。两个旋钮是一回事：浮窗设置里那个开关写 float.panels.<panel>.muted，
    // 视频控件条上那颗喇叭写 video.muted —— 读的时候取并集，任一处静音都该安静
    const musicMuted = Boolean(config?.video?.muted) || (mutedLocal[p] ?? Boolean(pme?.muted))
    const isPop = popPanel === p

    /* 这一格自己的三颗常驻按钮：设置（弹层）+ 静音 + ×（收回）。
       观众/礼物/音乐通过 actions 塞进各自卡片头部；弹幕没有头部，贴在列表右上角。 */
    const buttons = (
      <>
        <button
          type="button"
          className={`float-tbtn${isPop ? ' is-active' : ''}`}
          title="浮窗设置"
          aria-label="浮窗设置"
          onClick={() => setPopPanel(isPop ? null : p)}
        >
          <Icon name="settings" size={17} />
        </button>
        <button
          type="button"
          className="float-tbtn"
          title="静音（只对音乐浮窗里的 B 站视频有效）"
          aria-label="静音"
          onClick={() => patchMuted(p, !musicMuted)}
        >
          <Icon name={musicMuted ? 'volMute' : 'vol'} size={17} />
        </button>
        <button
          type="button"
          className="float-tbtn"
          title="收回浮窗：内容回到弹幕姬"
          aria-label="收回浮窗：内容回到弹幕姬"
          onClick={() => closeFloat(p)}
        >
          <Icon name="close" size={17} />
        </button>
      </>
    )

    return (
      <div className="float-pane" key={p}>
        {/* 抓手：这一格顶上的一条。中间那颗小横条一直看得见 —— 用户说「哪里能拖不明确」 */}
        <div
          className="float-pane__grip"
          title="按住这里拖动；拖到别的浮窗的边上可以合并，拖到空白处只是挪位置"
          onPointerDown={(e) => onGripDown(e, p)}
        />

        {isPop && (
          <div className="float-pop" role="dialog" aria-label="浮窗显示设置">
            <div className="float-pop__row">
              <span>不透明度</span>
              <span className="float-pop__val">{Math.round(effOpacity * 100)}%</span>
            </div>
            <Slider
              value={Math.round(effOpacity * 100)}
              min={20}
              max={100}
              step={1}
              onChange={(v) => turn({ opacity: v / 100 })}
            />
            <div className="float-pop__row">
              <span>字体大小</span>
              <span className="float-pop__val">{effScale}%</span>
            </div>
            {/* 字体大小松手才应用：zoom 会缩放整个界面，跟手调的话滑块自己也跟着位移 */}
            <Slider value={effScale} min={50} max={200} step={5} onCommit={(v) => turn({ scale: v })} />
            {p === 'danmaku' && (
              <div className="float-pop__row">
                <span>显示头像</span>
                <Switch value={showFaces} onChange={patchShowFaces} />
              </div>
            )}
            <div className="float-pop__row">
              <span>静音（视频声音）</span>
              <Switch value={musicMuted} onChange={(v) => patchMuted(p, v)} />
            </div>
            <div className="float-pop__hint">拖动马上生效，关掉浮窗也会记住；调得越低会自动多给文字补一点对比度</div>
          </div>
        )}

        <div className={`float-body float-body--${p === 'viewers' || p === 'gifts' ? 'card' : p}`}>
          {p === 'danmaku' && (
            <>
              {/* 弹幕格没有卡片头部：三颗按钮融成一颗胶囊，贴在列表右上角 */}
              <div className="float-topline">{buttons}</div>
              <div className="danmaku-list" ref={listRef}>
                {events.length === 0 ? (
                  <div className="empty-state">
                    {status === 'idle' ? '还没连接直播间，先回弹幕姬「连接」页填房间号' : '等待弹幕…'}
                  </div>
                ) : (
                  events.map((e, i) => (
                    <EventRow
                      key={e.id || i}
                      ev={e}
                      anchorUid={Number(config?.room?.anchorUid) || 0}
                      showFace={showFaces}
                    />
                  ))
                )}
              </div>
              <DanmakuFloatComposer status={status} notify={notify} />
            </>
          )}
          {p === 'viewers' && <ViewersList actions={buttons} />}
          {p === 'gifts' && <PaidHistory events={events} actions={buttons} />}
          {/* 音量不在这里传：控制台自己按「当前播的是歌还是视频」选旋钮 */}
          {p === 'music' && <MusicConsole actions={buttons} />}
        </div>
      </div>
    )
  }

  return (
    <MusicPlayerProvider config={config} notify={notify}>
      <div className={`float-shell${dim ? ' is-dim' : ''}${dragging ? ' is-dragging' : ''}`}>
        {/* 透明度走主进程的窗口级 setOpacity（CSS 淡化透不到窗后的桌面） */}
        <div className="float-content">
          <LayoutView node={layout} render={renderPane} />
        </div>

        {/* 落点预览：拖着别的浮窗经过这扇窗时亮起来，松手就按这个位置合并 */}
        <div
          className="float-dock"
          style={{
            left: pct(dockRect?.x, dockRect?.bw),
            top: pct(dockRect?.y, dockRect?.bh),
            width: pct(dockRect?.w, dockRect?.bw),
            height: pct(dockRect?.h, dockRect?.bh),
            opacity: dock ? 1 : 0,
          }}
        >
          {dock?.label ? <span className="float-dock__label">{dock.label}</span> : null}
        </div>

        <Snackbar message={toast.message} error={toast.error} />
      </div>
    </MusicPlayerProvider>
  )
}

/** 弹幕浮窗自带的发送条：一条和弹幕区同色的深色矩形，贴着这一格底边。
 *  发送按钮只留一个图标（「发送」俩字是多余的），字数上限 40。 */
function DanmakuFloatComposer({ status, notify }: { status: string; notify: (m: string, e?: boolean) => void }) {
  const [text, setText] = React.useState('')
  const [sending, setSending] = React.useState(false)
  const draft = useDraftInput(text, setText)

  const send = async () => {
    const msg = text.trim()
    if (!msg) return
    setSending(true)
    const r = await api.live.send(msg)
    setSending(false)
    if (r.ok) {
      setText('')
      notify('已发送')
    } else {
      notify(r.message || '发送失败', true)
    }
  }

  return (
    <div className="float-composer">
      <input
        className="float-composer__input"
        maxLength={40}
        placeholder={status === 'idle' ? '先连接直播间才能发弹幕' : '说点什么…（Enter 发送）'}
        value={draft.value}
        onChange={draft.onChange}
        onCompositionStart={draft.onCompositionStart}
        onCompositionEnd={draft.onCompositionEnd}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !(e.nativeEvent as any).isComposing) send()
        }}
      />
      <span className="float-composer__count">{text.length}/40</span>
      <button
        type="button"
        className="icon-btn icon-btn--sm"
        title="发送"
        aria-label="发送"
        onClick={send}
        disabled={sending || !text.trim()}
      >
        <Icon name="send" size={18} />
      </button>
    </div>
  )
}
