import React from 'react'
import { DockviewReact } from 'dockview-react'
import type { DockviewApi, IDockviewPanelProps } from 'dockview-react'
import 'dockview/dist/styles/dockview.css'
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
import { applyCardOpacity, applyOverlayStyle, applyThemeConfig } from '../lib/theme'
import { useEmoticonBookSync } from '../lib/emoticons'
import { Icon, Slider, Snackbar, Switch, useDraftInput } from '../components/ui'
import ViewersList from '../components/ViewersList'
import PaidHistory from '../components/PaidHistory'
import MusicConsole from '../components/MusicConsole'
import { EventRow } from '../pages/DanmakuPage'
import { buildDockJson, firstPanel, gapCss, leavesOf, ratiosMoved, readRatios, snapPanes, watchPanes } from './dock-layout'

/**
 * 桌面浮窗外壳。
 *
 * 四个面板（弹幕 / 当前观众 / 礼物 / 音乐控制台）加载的都是应用渲染层本尊，
 * 只是 ?float=<panel> 让这里只渲染对应那一个区域 —— 所以样式跟弹幕功能区
 * 一模一样（同一套 M3 设计令牌、同一批组件），不存在「第二套渲染」。
 *
 * 一扇窗里可以有好几格：主进程给一棵布局树（上下 / 左右分叉），这里照着摆。
 * 摆格子的是 dockview —— 它只管「窗内怎么分」，接缝可以直接拖；
 * 分组、窗口、跨窗合并、位置大小仍然全在主进程那边（拖到别的浮窗边上合并）。
 *
 * 拖动是手动的 —— 每一格顶上有一条抓手，按住它主进程就按光标位置挪窗口；
 * 拖到别的浮窗边上时那扇窗会亮起落点预览，松手就合并。
 *
 * 没有独立标题栏（用户点名去掉）：设置和 × 两颗按钮**直接融进内容自己的 UI** ——
 * 观众 / 礼物 / 音乐塞进各自卡片头部，弹幕贴在列表右上角。透明度走主进程的
 * 窗口级 setOpacity —— CSS 淡化在不透明底板上透不到窗后的桌面。
 */

/**
 * dockview 的主题：只借它的分割与接缝，标签栏一律隐藏（见 dock-layout 的 hideHeader）。
 *
 * 缝宽是状态而不是常量：字号变了 dpr 就变，缝得跟着吸到整设备像素，
 * 否则缝会在 4/5/6 个设备像素之间来回跳（见下面的 dpr 监视）。
 */
const DOCK_THEME = {
  name: 'cp-float',
  className: 'cp-float-dock',
  colorScheme: 'dark' as const,
}

/** 面板内容交给外壳画（外壳知道每一格该是什么）。dockview 用 portal 渲染，上下文能传进去 */
const PaneCtx = React.createContext<(p: FloatPanel) => React.ReactNode>(() => null)

function DockPane(props: IDockviewPanelProps) {
  const render = React.useContext(PaneCtx)
  return <>{render(props.api.id as FloatPanel)}</>
}

/** 组件表必须是稳定的引用：变了 dockview 会把面板整个重建 */
const DOCK_COMPONENTS = { pane: DockPane }

/** 窗口内坐标 → 百分比。窗口自身有 zoom（字体大小），DIP 不能直接当 CSS 像素 */
const pct = (v: number | undefined, total: number | undefined) =>
  v === undefined || !total ? '0%' : `${(v / total) * 100}%`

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

  /** dockview 就绪后把 api 存下来，布局树变了就照着搭一遍 */
  const [dockApi, setDockApi] = React.useState<DockviewApi | null>(null)
  /** 主题里的缝宽跟着 dpr 走（字号变了 dpr 就变） */
  const [dockTheme, setDockTheme] = React.useState(() => ({ ...DOCK_THEME, gap: gapCss() }))
  const dockRef = React.useRef<HTMLDivElement>(null)
  /** 最后一次搭进 dockview 的那棵树 —— 接缝拖完从这里换算新比例 */
  const treeRef = React.useRef<FloatLayoutNode>({ t: 'leaf', p: panel })

  const notify = React.useCallback((message: string, error?: boolean) => {
    setToast({ message, error })
    window.setTimeout(() => setToast({ message: '' }), error ? 5200 : 3200)
  }, [])

  // 弹幕浮窗是独立的渲染进程，表情图册要自己订一份（主进程推给所有窗口）
  useEmoticonBookSync()

  // 浮窗也要跟着主题走：配色与动效方案都刷一遍
  React.useEffect(() => {
    if (!config) return
    applyThemeConfig(config.theme)
    applyCardOpacity(config.overlay?.cardOpacity)
    applyOverlayStyle(config.overlay)
  }, [
    config?.theme?.seed,
    config?.theme?.mode,
    config?.theme?.motion,
    config?.overlay?.cardOpacity,
    config?.overlay?.accent,
    config?.overlay?.fontFamily,
  ])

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

  // 落点预览的几何用「上一帧」的矩形：换落点时靠 CSS 过渡滑过去，才叫预见性。
  // 但**刚从暗掉回来**时不能滑 —— 上一次那个矩形早就没有预览了，从它滑过来等于凭空指了一段路。
  const [dockSnap, setDockSnap] = React.useState(false)
  const dockShown = React.useRef(false)
  React.useEffect(() => {
    if (!dock) {
      dockShown.current = false
      return
    }
    setDockRect(dock)
    setDockSnap(!dockShown.current)
    dockShown.current = true
  }, [dock])
  // 落位那一帧关掉过渡，下一帧再打开（后面换落点照样滑）
  React.useEffect(() => {
    if (!dockSnap) return
    const id = window.requestAnimationFrame(() => setDockSnap(false))
    return () => window.cancelAnimationFrame(id)
  }, [dockSnap])

  const onReady = React.useCallback((e: { api: DockviewApi }) => setDockApi(e.api), [])

  /** 主进程给了新的布局树（或 dockview 刚就绪）：照着搭一遍 */
  React.useEffect(() => {
    const host = dockRef.current
    if (!dockApi || !host) return
    const r = host.getBoundingClientRect()
    if (r.width < 2 || r.height < 2) return
    treeRef.current = layout
    try {
      // 复用现有面板：重建布局不该把弹幕列表的滚动位置、播放器状态弄丢
      dockApi.fromJSON(buildDockJson(layout, r.width, r.height) as any, { reuseExistingPanels: true })
    } catch (e) {
      console.error('[float] 窗内布局没搭起来', e)
      return
    }
    snapPanes(host)
  }, [dockApi, layout])

  /** dockview 一改格子位置就紧跟着吸一次（MutationObserver 比 rAF 早一帧，见 dock-layout） */
  React.useEffect(() => watchPanes(dockRef.current), [])

  /** 字号变了 dpr 就变，缝宽得跟着重算 —— 否则缝会在 4/5/6 个设备像素之间抖 */
  React.useEffect(() => {
    let last = gapCss()
    const check = () => {
      const g = gapCss()
      if (Math.abs(g - last) < 1e-6) return
      last = g
      setDockTheme({ ...DOCK_THEME, gap: g })
    }
    window.addEventListener('resize', check)
    const id = window.setInterval(check, 500)
    return () => {
      window.removeEventListener('resize', check)
      window.clearInterval(id)
    }
  }, [])

  /** 布局变了（接缝拖过 / 窗口拉过）：兜底再吸一次 */
  React.useEffect(() => {
    const host = dockRef.current
    if (!dockApi || !host) return
    const off = dockApi.onDidLayoutChange(() => {
      window.requestAnimationFrame(() => snapPanes(host))
    })
    return () => off.dispose()
  }, [dockApi])

  /**
   * 接缝松手：把新比例报给主进程落盘。
   *
   * 只在真的拖过接缝之后才算 —— 窗口缩放也会触发布局变化，但那时候比例没变，
   * 没必要为它写一次配置。
   */
  React.useEffect(() => {
    const host = dockRef.current
    if (!dockApi || !host) return
    let onSash = false
    const down = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null
      onSash = Boolean(t && t.closest('.dv-sash'))
    }
    const up = () => {
      if (!onSash) return
      onSash = false
      const cur = treeRef.current
      if (cur.t === 'leaf') return
      let next: FloatLayoutNode
      try {
        next = readRatios(cur, (dockApi.toJSON() as any)?.grid?.root)
      } catch {
        return
      }
      if (!ratiosMoved(cur, next, 1e-4)) return
      treeRef.current = next
      api.float?.setLayout?.(next)?.catch?.(() => {})
    }
    host.addEventListener('pointerdown', down, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', up, true)
    return () => {
      host.removeEventListener('pointerdown', down, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', up, true)
    }
  }, [dockApi])

  /**
   * 浮窗平时该是块透明的罩子，别抢主界面的点击。
   *
   * 主进程把这一扇设成鼠标穿透，鼠标移动照样送到这儿（forward: true）。
   * 指针停在真能点的东西上时（按钮、输入框、抓手……），才让主进程把穿透关掉；
   * 离开就还回去。判定用浏览器自己那套：看祖先链上有没有 pointer-events 不是 none 的。
   */
  React.useEffect(() => {
    let on = false
    const send = (v: boolean) => {
      if (v === on) return
      on = v
      api.float?.interact?.(v).catch(() => {})
    }
    const move = (e: PointerEvent) => {
      let n = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null
      let hit = false
      while (n && n !== document.body && n !== document.documentElement) {
        if (getComputedStyle(n).pointerEvents !== 'none') {
          hit = true
          break
        }
        n = n.parentElement
      }
      send(hit)
    }
    window.addEventListener('pointermove', move, true)
    return () => {
      window.removeEventListener('pointermove', move, true)
      send(false)
    }
  }, [])

  const primary = firstPanel(layout)
  const merged = leavesOf(layout).length > 1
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
        {/* 抓手：这一格顶上的一条。宿主那一格（拖它 = 整扇窗一起走）保持长条；
            合并窗里其他几格平时只露一颗圆点，鼠标移上去才展开成横杠。 */}
        <div
          className={`float-pane__grip${merged && p !== primary ? ' is-dot' : ''}`}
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
                      feedStyle={config?.overlay?.feedStyle === true}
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
          <div className="float-dv" ref={dockRef}>
            <PaneCtx.Provider value={renderPane}>
              <DockviewReact
                components={DOCK_COMPONENTS}
                onReady={onReady}
                theme={dockTheme}
                disableFloatingGroups
                disableDnd
                hideBorders
              />
            </PaneCtx.Provider>
          </div>
        </div>

        {/* 落点预览：拖着别的浮窗经过这扇窗时亮起来，松手就按这个位置合并 */}
        <div
          className={`float-dock${dockSnap ? ' is-snap' : ''}`}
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
