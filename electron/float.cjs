'use strict'

/**
 * 桌面浮窗 —— 四个面板（弹幕 / 当前观众 / 礼物·付费留言 / 音乐控制台）。
 *
 * 每个面板可以单独弹成一个无边框小窗，也可以像 Blender 的功能区那样**拖到一起合并**：
 * 把 B 拖到 A 的底边 → 上下合成一个与 A 等宽的窗口；拖到侧边 → 左右合并；
 * 拖到「已经左右合并的窗口」的底部正中间 → 变成 左上 / 右上 / 底部 三格。
 * 合并后透明度、字号跟宿主（A）走；再把其中一格拖出去，就拆回独立窗口 ——
 * 拆出去的那一格回到它**合并前**自己的透明度 / 字号（合并时记在 float.groups[].before 里）。
 *
 * 拖动是**手动**的：渲染层按住抓手 → 主进程按光标位置挪窗口。不是系统的
 * `-webkit-app-region: drag` —— 那等于把窗口当标题栏拖，拖到屏幕顶上 Windows 11
 * 会弹分屏布局、松手还会变全屏。手动拖动系统全程不知情，也就不会插一脚。
 *
 * 浮窗加载的是**应用渲染层本尊**（?float=<panel> 只渲染那一个区域），
 * 不是 OBS 叠加层 —— 所以样式跟弹幕功能区一模一样（同一套 M3 设计令牌）。
 *
 * ⚠️ 窗口一律**不透明**（PANEL_BG 底板）。为什么不用纯透明：透明窗要 Chromium 走
 * GPU 合成路径，而本程序为了兼容无 GPU / 受限环境，默认（GPU 加速渲染关着时）启动就
 * `disableHardwareAcceleration()` + `disable-gpu-compositing`（见 main.cjs 顶部）。
 * 两者一撞，透明窗在屏幕上 **一像素都画不出来** —— 实测采样到的是桌面色。
 * 开关打开后也照样不透明：两条渲染路径下都得能画出来。
 */

/** 数值夹在合理区间里：太透会变成一片看不见的膜，太大太小都没法用 */
function num(v, def, lo, hi) {
  const n = Number(v)
  if (!Number.isFinite(n)) return def
  return Math.min(hi, Math.max(lo, n))
}

/** 有底板模式的窗口底色（跟界面的 surface 同族，看着是一家的） */
const PANEL_BG = '#14121a'

/** 四个浮窗。名字同时是 ?float= 的参数值，两侧必须逐字一致 */
const FLOAT_PANELS = ['danmaku', 'viewers', 'gifts', 'music']

/** 各浮窗的默认尺寸。弹幕竖着刷流要高一些；音乐横一点好放进度条 */
const PANEL_DEFAULT_SIZE = {
  danmaku: [380, 620],
  viewers: [330, 560],
  gifts: [370, 520],
  music: [360, 460],
}

/**
 * 位置专用：null 就是「没记住过」，**不能**当成 0。
 * Number(null) === 0，直接 Number 会让浮窗每次都开在屏幕左上角。
 */
function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** 一个面板的配置夹在合理区间里 */
function clampPanel(panel, cfg) {
  const f = cfg || {}
  const b = f.bounds || {}
  const [dw, dh] = PANEL_DEFAULT_SIZE[panel] || [380, 520]
  const sfNum = Number(b.sf)
  return {
    opened: Boolean(f.opened),
    // 0.2 以下基本看不见了；1 就是完全不透明
    opacity: num(f.opacity, 0.95, 0.2, 1),
    // 「字体大小」的实现：窗口自身 zoom，连带布局一起缩
    scale: num(f.scale, 100, 50, 200),
    /**
     * 静音开关（只对音乐浮窗有意义）：里面有 B 站视频时，声音是渲染层自己放的
     * 那一路音频，得有个能一键闭麦的地方 —— 主播切画面/接电话时用得上。
     */
    muted: f.muted === true,
    bounds: {
      width: Math.round(num(b.width, dw, 200, 4000)),
      height: Math.round(num(b.height, dh, 160, 4000)),
      x: numOrNull(b.x),
      y: numOrNull(b.y),
      // 记这笔宽高时所在屏幕的缩放（跨缩放屏恢复时要按物理大小折算）。
      // 没有就是老配置，恢复时不做换算
      sf: Number.isFinite(sfNum) && sfNum > 0 ? sfNum : null,
    },
  }
}

/** 某一格**合并前**自己的透明度 / 字号（拆出去的时候照着还原） */
function parkedOf(raw) {
  const f = raw || {}
  return {
    opacity: num(f.opacity, 0.95, 0.2, 1),
    scale: num(f.scale, 100, 50, 200),
  }
}

/**
 * 记下来的位置还在不在某块屏幕上。
 * 拔掉外接显示器之后，那个坐标会落在屏幕外 —— 还照着开的话浮窗就「不见了」。
 */
function isOnScreen(x, y, screen) {
  if (!screen || x === null || y === null) return false
  let displays = []
  try {
    displays = screen.getAllDisplays()
  } catch {
    return false
  }
  return displays.some((d) => {
    const a = d.bounds || {}
    const w = Number(a.width) || 0
    const h = Number(a.height) || 0
    return x >= a.x - 8 && x <= a.x + w && y >= a.y - 8 && y <= a.y + h
  })
}

/* ------------------------------ 布局树 ------------------------------
   一扇浮窗 = 一棵二叉树：叶子是面板，分叉是「上下（v）/ 左右（h）」两半，
   r 是前一半占的比例。渲染层按同一棵树摆格子，主进程按同一棵树算落点。 */

const leaf = (p) => ({ t: 'leaf', p })
const split = (dir, r, a, b) => ({ t: 'split', dir, r, a, b })

/** 这棵树里有哪些面板（先序，第一个就是「宿主」） */
function leavesOf(node, out = []) {
  if (!node) return out
  if (node.t === 'leaf') {
    out.push(node.p)
    return out
  }
  leavesOf(node.a, out)
  leavesOf(node.b, out)
  return out
}

/** 渲染层两格之间的那条缝（必须跟 src/float/dock-layout.ts 的 GAP_CSS 一致） */
const GAP = 4

/**
 * 每个叶子在窗口里的矩形（窗口内坐标）。给命中测试和落点预览用。
 *
 * 必须跟渲染层（dock-layout 的 buildDockJson）用同一套算法 —— 每一半按比例让出自己
 * 那份缝。不带缝的话预览画的框会比实际那一格大一圈，两边就对不上了。
 */
function leafRects(node, rect, out = {}) {
  if (!node) return out
  if (node.t === 'leaf') {
    out[node.p] = rect
    return out
  }
  if (node.dir === 'v') {
    const ha = Math.max(0, Math.round(node.r * rect.h - node.r * GAP))
    leafRects(node.a, { x: rect.x, y: rect.y, w: rect.w, h: ha }, out)
    leafRects(node.b, { x: rect.x, y: rect.y + ha + GAP, w: rect.w, h: rect.h - ha - GAP }, out)
  } else {
    const wa = Math.max(0, Math.round(node.r * rect.w - node.r * GAP))
    leafRects(node.a, { x: rect.x, y: rect.y, w: wa, h: rect.h }, out)
    leafRects(node.b, { x: rect.x + wa + GAP, y: rect.y, w: rect.w - wa - GAP, h: rect.h }, out)
  }
  return out
}

/** 把某个叶子换成 make(叶子) 给出的新子树 */
function replaceLeaf(node, panel, make) {
  if (!node) return node
  if (node.t === 'leaf') return node.p === panel ? make(node) : node
  return { ...node, a: replaceLeaf(node.a, panel, make), b: replaceLeaf(node.b, panel, make) }
}

/** 摘掉一个叶子。摘掉之后只剩一半的分支直接塌缩成那一半 */
function removeLeaf(node, panel) {
  if (!node) return null
  if (node.t === 'leaf') return node.p === panel ? null : node
  const a = removeLeaf(node.a, panel)
  const b = removeLeaf(node.b, panel)
  if (!a) return b
  if (!b) return a
  return { ...node, a, b }
}

/** 配置文件里读回来的布局树能不能用（老配置、被手改坏的一律当没有） */
function isValidLayout(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return false
  if (node.t === 'leaf') return FLOAT_PANELS.includes(node.p)
  if (node.t !== 'split') return false
  if (node.dir !== 'h' && node.dir !== 'v') return false
  const r = Number(node.r)
  if (!Number.isFinite(r) || r <= 0.02 || r >= 0.98) return false
  return isValidLayout(node.a, depth + 1) && isValidLayout(node.b, depth + 1)
}

/** 落点边缘占一格的多少：太宽容易误合并，太窄不好瞄 */
const EDGE = 0.28
/** 多格窗口底部 / 顶部正中间那一档：横向偏离中线不超过这个比例才算「中间」 */
const MID = 0.2
/** 多格窗口贴着整扇窗左右边的那一条：优先给「放侧边」（见 zoneOf） */
const SIDE = 0.16
const SIDE_MIN = 28
/** 一格最少要有这么大（跟窗口的最小尺寸一致）。合并时宿主太小就长到刚好放得下两格 */
const MIN_PANE_W = 220
const MIN_PANE_H = 180

/**
 * 浮窗管家。
 *
 * @param {object} o
 * @param {string} o.preload            preload 脚本路径（浮窗和主窗口共用同一份）
 * @param {() => object} [o.icon]       窗口图标（没有就不设）
 * @param {(m: string, e?: object) => void} [o.log]  日志。浮窗出了问题只能靠日志判案
 * @param {() => object} o.getConfig    读当前配置（要 float 那一段）
 * @param {(p: object) => void} o.patchConfig 写回配置（记位置 / 改开关，deep merge）
 * @param {(w: import('electron').BrowserWindow, panel: string) => void} o.load
 *                                       把对应面板的页面装进窗口（dev 走 dev server、
 *                                       打包走 dist-renderer，主进程比这里清楚）
 * @param {(s: object) => void} [o.onState]  状态变了推给所有窗口
 */
class FloatWindows {
  constructor(o) {
    this.o = o || {}
    /** 窗口组：[{ id, layout, panels, win }]。一扇窗一组，组里可以有好几格 */
    this.groups = []
    this.seq = 1
    /** 记位置用的防抖定时器，键是组 id */
    this.rememberTimers = {}
    /** 组内调旋钮的落盘防抖定时器，键是组 id */
    this.setTimers = {}
    /** panel 名 → sync 串行队列（面板之间互不干扰，各排各的） */
    this.queues = {}
    /**
     * 「已经写到窗口上的值」，键是 `${win.id}:opacity|zoom|top`。
     *
     * 存在的唯一理由：`setZoomFactor` 会让整页重新布局，页面里挂着视频 iframe 时
     * 一次重排就是画面整个重画。而 applyTo 会被每次配置变更调到（包括拖位置松手后
     * 400ms 那次落盘）—— 不复用旧值就会「收起浮窗时整个界面抽一下」。
     * 窗口关掉时要把它的键清掉（id 会被复用）。
     */
    this.applied = {}
    /** 组 id → 上一次落盘的位置/大小。挡住「值没变也写一遍」 */
    this.lastBounds = {}
    /** 正在进行的拖动 */
    this.drag = null
    this.dragTimer = null
    /** 拖动期间别写配置（每帧都在挪窗口，写盘会把拖动拖成幻灯片） */
    this.dragging = false
    /** 当前正亮着落点预览的那扇窗 */
    this.dockTarget = null
    /**
     * 应用要退了。
     *
     * 退出时浮窗也会被系统关掉 —— 要是照「用户手动关窗」那一套把 opened 拨成 false、
     * 又把合并过的分组抹掉，下次启动就一片空白（用户实测：浮窗摆好退出，重开全收回软件里了）。
     * 退出时只记位置，不动开关。
     */
    this.quitting = false
    /** 上一次发出去的落点预览（组 id + 内容）。拖动中每 16ms 都会算一次，
     *  落点没变就别再发 —— 渲染层收一次就要把整扇窗重画一遍 */
    this.lastDockKey = ''
  }

  /**
   * 开 / 关某一扇浮窗的鼠标穿透。
   *
   * 渲染层发现指针停在浮窗里「真能点的东西」上时就喊一声开，
   * 离开就关 —— 平时它该是个透明的罩子，别抢主界面的点击。
   */
  setInteractive(sender, on) {
    // 来的可能是 WebContents（IPC 的 sender），也可能是窗口本身
    const g = this.groups.find((x) => x.win === sender || x.win.webContents === sender)
    if (!g) return false
    try {
      g.win.setIgnoreMouseEvents(!on, { forward: true })
    } catch {
      return false
    }
    return true
  }

  say(msg, extra) {
    try {
      this.o.log?.(`[float] ${msg}`, extra)
    } catch {
      /* 日志失败不影响功能 */
    }
  }

  cfg() {
    return this.o.getConfig() || {}
  }

  panelCfg(panel) {
    return clampPanel(panel, (this.cfg().panels || {})[panel])
  }

  /** 整扇窗的旋钮取宿主（第一个叶子）的值 —— 透明度是窗口级的，没法一窗两值 */
  groupCfg(g) {
    return this.panelCfg(g.panels[0])
  }

  /**
   * 某一格要离开这扇合并窗了：把它**合并前**的透明度 / 字号还给它。
   *
   * 合并时这些格被改成了宿主的值（整扇窗只能有一套旋钮），离开就该各回各的。
   * 没记过（本来就是宿主、或者老配置里没有这一笔）就什么都不做。
   */
  unpark(g, panel) {
    const own = g && g.parked ? g.parked[panel] : null
    if (g && g.parked) delete g.parked[panel]
    return own || null
  }

  /** 清洗「合并前的旋钮」：只认还在这扇窗里、且不是宿主的那些格 */
  parkedFrom(raw, panels) {
    const out = {}
    if (!raw || typeof raw !== 'object') return out
    for (const p of panels || []) {
      if (p === panels[0]) continue
      const v = raw[p]
      if (!v || typeof v !== 'object') continue
      out[p] = parkedOf(v)
    }
    return out
  }

  /** 宿主（能拖整扇窗的那一格）换了：新宿主自己说了算，不留还原值 */
  settleHost(g) {
    if (!g || !g.parked || !g.panels.length) return
    delete g.parked[g.panels[0]]
  }

  groupOfPanel(panel) {
    return this.groups.find((g) => g.panels.includes(panel) && !g.win.isDestroyed()) || null
  }

  groupOfSender(sender) {
    return this.groups.find((g) => !g.win.isDestroyed() && g.win.webContents === sender) || null
  }

  isOpen(panel) {
    return Boolean(this.groupOfPanel(panel))
  }

  /** 全量状态。界面据此渲染每个区域的圆点与占位 */
  state() {
    const cfg = this.cfg()
    const panels = {}
    for (const p of FLOAT_PANELS) {
      const c = this.panelCfg(p)
      panels[p] = {
        opened: this.isOpen(p),
        opacity: c.opacity,
        scale: c.scale,
        muted: c.muted,
      }
    }
    return { panels, alwaysOnTop: cfg.alwaysOnTop !== false }
  }

  /** 每个浮窗的标题栏文字。窗口是无边框的，标题看不见，但 Alt+Tab 和无障碍读的是它 */
  label(panel) {
    return {
      danmaku: '弹幕浮窗',
      viewers: '当前观众浮窗',
      gifts: '礼物浮窗',
      music: '音乐控制台浮窗',
    }[panel] || panel
  }

  titleOf(g) {
    return `ChatsParty · ${g.panels.map((p) => this.label(p)).join(' + ')}`
  }

  async open(panel) {
    const g = this.groupOfPanel(panel)
    if (g) {
      g.win.focus()
      return true
    }
    await this.createGroup(leaf(panel), null)
    return true
  }

  /**
   * 开一扇浮窗。
   *
   * @param {object} layout 布局树
   * @param {{x?:number,y?:number,width:number,height:number}|null} rect 指定位置与大小
   *        （拆分 / 恢复合并窗时用）；不给就按面板自己记住的位置来
   */
  async createGroup(layout, rect) {
    const { BrowserWindow, screen } = require('electron')
    const panels = leavesOf(layout)
    const primary = panels[0]
    const c = this.panelCfg(primary)
    const alwaysOnTop = this.cfg().alwaysOnTop !== false
    const b = c.bounds

    // 跨缩放屏折算：记下的宽高是「那块屏的缩放」下的 DIP 值。拖到一块缩放不同
    // 的屏幕上时 Windows 会重排窗口并触发 resize，被记住的就是折过一遍的数 ——
    // 不换算的话，关掉再开就会比关闭前大（用户实测）。按物理大小折回目标屏。
    let width = b.width
    let height = b.height
    let target = null
    try {
      target = isOnScreen(b.x, b.y, screen)
        ? screen.getDisplayMatching({ x: b.x, y: b.y, width: b.width, height: b.height })
        : screen.getPrimaryDisplay()
    } catch {
      target = null
    }
    const tsf = Number(target && target.scaleFactor)
    if (b.sf && Number.isFinite(tsf) && tsf > 0) {
      width = Math.round((b.width * b.sf) / tsf)
      height = Math.round((b.height * b.sf) / tsf)
    }
    if (rect && Number.isFinite(rect.width) && Number.isFinite(rect.height)) {
      width = Math.round(rect.width)
      height = Math.round(rect.height)
    }

    const opts = {
      width,
      height,
      minWidth: 220,
      minHeight: 180,
      title: '',
      // 无边框：它本来就该像贴在画面上的一层，不该有系统那条边框
      frame: false,
      // 不透明深色底板。透明窗在本程序里一像素都画不出来（见文件顶部注释）
      backgroundColor: PANEL_BG,
      // 浮窗不该去任务栏里占一个格子
      skipTaskbar: true,
      resizable: true,
      ...(this.o.icon ? this.o.icon() : {}),
      webPreferences: {
        preload: this.o.preload,
        contextIsolation: true,
        nodeIntegration: false,
        // 不聚焦时也要继续跑动画、继续收弹幕，否则切走就定格
        backgroundThrottling: false,
      },
    }
    if (rect && Number.isFinite(rect.x) && Number.isFinite(rect.y)) {
      opts.x = Math.round(rect.x)
      opts.y = Math.round(rect.y)
    } else if (isOnScreen(b.x, b.y, screen)) {
      opts.x = b.x
      opts.y = b.y
    } else {
      // 没记住过（或记的那个位置已经不在任何屏幕上了）就摆到屏幕中间，
      // 别让它落在角落里 —— 无边框窗口一旦跑到看不见的地方就找不回来了
      opts.center = true
    }

    const w = new BrowserWindow({ ...opts, show: false })
    /**
     * 浮窗浮在主界面上，可它**不该把主界面的点击吃掉**。
     *
     * 这一扇是不透明的暗色板子，压在主界面上时看着就是「挡了一块」；
     * 用户去点底下的控件，点到的是这扇窗 —— 主界面那边根本收不到点击，
     * 表现就是「点哪儿都没反应」。
     *
     * 所以默认让鼠标穿透（forward: true：鼠标移动照样送到渲染层，
     * 渲染层发现指针停在真能点的东西上时，再喊主进程把穿透关掉）。
     */
    try {
      w.setIgnoreMouseEvents(true, { forward: true })
    } catch {
      /* 穿透不支持就算了，不影响显示 */
    }
    // parked：这一扇里各格**合并前**的透明度 / 字号（拆出去 / 收起时还回去）
    const g = { id: `g${this.seq++}`, layout, panels, win: w, parked: {} }
    this.groups.push(g)
    opts.title = this.titleOf(g)
    this.say(`打开${this.titleOf(g)}`)

    this.applyTo(w, c, alwaysOnTop)
    // ⚠️ 这两个监听必须在 load 之前挂：loadURL/loadFile 返回时页面已经加载完，
    // did-finish-load 和 page-title-updated 都已经发过了 —— 挂晚了就永远等不到。
    // 缩放是 webContents 上的，加载完再压一次才牢 —— 换页会被重置回 1
    w.webContents.on('did-finish-load', () => {
      try {
        w.webContents.setZoomFactor(c.scale / 100)
      } catch {
        /* 缩放失败不影响显示 */
      }
    })
    // 页面自己的 <title> 会盖掉窗口标题 —— 拦下来
    w.webContents.on('page-title-updated', (ev) => {
      ev.preventDefault()
      w.setTitle(this.titleOf(g))
    })
    try {
      await this.o.load(w, primary)
    } catch (e) {
      this.say(`加载页面失败：${e?.message || e}`)
      this.destroyGroup(g)
      throw e
    }

    // 记住了位置的才要校准：跨缩放屏的「首落」会被双重换算。窗口落定之后再
    // setBounds 一遍就是 1:1 精确落位 —— 量一量、不对就再摆一遍，摆准了才亮出来。
    if (opts.x !== undefined) {
      await this.settleBounds(w, { x: opts.x, y: opts.y, width, height })
    }
    w.show()

    // 拖到哪儿、拉成多大都记下来，下次在同一处开。
    // move/resize 每帧都来，全量加密写盘会把拖动拖成幻灯片 —— 攒 400ms
    const rememberSoon = () => this.scheduleRemember(g)
    w.on('move', rememberSoon)
    w.on('moved', rememberSoon)
    w.on('resize', rememberSoon)
    w.on('resized', rememberSoon)
    w.on('closed', () => this.onClosed(g, w))

    this.push()
    this.pushLayout(g)
    const [x, y] = w.getPosition()
    const [ww, hh] = w.getSize()
    this.say(`${this.titleOf(g)}已打开 ${ww}×${hh} @ ${x},${y}（不透明度 ${c.opacity}·缩放 ${c.scale}%·置顶 ${alwaysOnTop}）`)
    return g
  }

  /**
   * 落位校准：量到的尺寸和要摆的不一致就再 setBounds 一遍，最多五轮。
   * DPICHANGED 的重排是异步的，所以每一轮之间要留出间隔让它落地。
   */
  async settleBounds(w, rect) {
    for (let i = 0; i < 5; i++) {
      let cw = 0
      let ch = 0
      try {
        ;[cw, ch] = w.getSize()
      } catch {
        return
      }
      if (Math.abs(cw - rect.width) <= 2 && Math.abs(ch - rect.height) <= 2) return
      try {
        w.setBounds(rect)
      } catch {
        return
      }
      await new Promise((r) => setTimeout(r, 120))
    }
    this.say('落位校准五轮还没摆准，就这样了')
  }

  /**
   * 把旋钮落到窗口上。
   *
   * **每个值都先比一下再写**，这不是抠性能，是抠手感：
   * `setZoomFactor` 会让整页重新布局一遍 —— 页面里挂着 B 站视频 iframe 时，
   * 一次重排就是画面整个重画。而这个函数会被**每一次**配置变更调到。
   * 值没变就别碰它，抽搐自然没了。
   */
  applyTo(w, c, alwaysOnTop) {
    if (!w || w.isDestroyed()) return
    /**
     * 透明度**必须走窗口级 setOpacity**（DWM 层，本机禁了 GPU 合成也有效）。
     * 试过让渲染层把 opacity 写在内容区 CSS 上 —— 窗口底板是不透明的深色，
     * 内容淡下去只是「深底上更暗」，永远透不到窗后的桌面，用户看着就是「没生效」。
     * 代价是整扇窗（含文字）一起淡 —— DWM 是逐像素乘 alpha，没法让文字例外。
     *
     * 所以拖一条**可读性曲线**抬低端：滑块 100% → 实际 100%，50% → 68%，
     * 20% → 41% —— 拉得再低文字也不会淡成影子。
     * 配合渲染层 is-dim（低不透明度时文字加阴影、次要文字提亮）双保险。
     */
    const wantOpacity = Math.pow(c.opacity, 0.55)
    if (this.applied[`${w.id}:opacity`] !== wantOpacity) {
      try {
        w.setOpacity(wantOpacity)
        this.applied[`${w.id}:opacity`] = wantOpacity
      } catch {
        /* noop */
      }
    }
    if (alwaysOnTop !== undefined && this.applied[`${w.id}:top`] !== alwaysOnTop) {
      try {
        // screen-saver 这一档才能真正压在全屏游戏上面，普通档会被盖住
        w.setAlwaysOnTop(alwaysOnTop, 'screen-saver')
        this.applied[`${w.id}:top`] = alwaysOnTop
      } catch {
        /* noop */
      }
    }
    // 缩放是重排的大头：值没变就一个字都别写（见上面注释）
    if (this.applied[`${w.id}:zoom`] !== c.scale) {
      try {
        w.webContents.setZoomFactor(c.scale / 100)
        this.applied[`${w.id}:zoom`] = c.scale
      } catch {
        /* noop */
      }
    }
  }

  /**
   * 窗口被真的关掉了（不是我们主动拆 / 并掉的）。
   *
   * 身份校验靠「还在不在 this.groups 里」：合并、拆分时旧窗口的 closed 会晚一步到，
   * 那时它早就被摘出去了，不能再把开关拨回关。
   */
  onClosed(g, w) {
    const idx = this.groups.indexOf(g)
    if (idx < 0) return
    this.groups.splice(idx, 1)
    this.clearApplied(w.id)
    // 随应用退出而关掉的，不算「用户把这一格收回了」——
    // 开关和分组都得留着，下次启动原样摆回来（见 shutdown）
    if (this.quitting) {
      this.say(`${this.titleOf(g)}随应用退出了（下次启动原样摆回来）`)
      return
    }
    this.say(`${this.titleOf(g)}被关掉了（× 或窗框），内容回到弹幕姬`)
    const patch = { panels: {} }
    for (const p of g.panels) patch.panels[p] = { opened: false }
    // 合并时跟着宿主走的那几格：窗都没了，各回各的
    for (const p of g.panels) {
      const own = this.unpark(g, p)
      if (own) patch.panels[p] = { ...patch.panels[p], ...own }
    }
    this.o.patchConfig(patch)
    this.saveGroups()
    this.push()
  }

  clearApplied(winId) {
    // 窗口 id 会被复用，留着旧值会让下一个复用这个 id 的窗口跳过 setOpacity/setZoomFactor
    for (const k of Object.keys(this.applied)) if (k.startsWith(`${winId}:`)) delete this.applied[k]
  }

  /** 把一扇窗连同它的引用一起清掉（不写 opened —— 调用方自己决定要不要写） */
  destroyGroup(g) {
    const idx = this.groups.indexOf(g)
    if (idx >= 0) this.groups.splice(idx, 1)
    if (this.rememberTimers[g.id]) {
      clearTimeout(this.rememberTimers[g.id])
      delete this.rememberTimers[g.id]
    }
    if (this.setTimers[g.id]) {
      clearTimeout(this.setTimers[g.id])
      delete this.setTimers[g.id]
    }
    delete this.lastBounds[g.id]
    this.clearApplied(g.win.id)
    try {
      g.win.destroy()
    } catch {
      /* 已经没了 */
    }
  }

  /** 收起一个面板。合并窗里收起其中一格，剩下几格接着用同一扇窗 */
  close(panel) {
    const g = this.groupOfPanel(panel)
    if (!g) return
    this.flushPending(g)
    if (g.panels.length <= 1) {
      this.destroyGroup(g)
    } else {
      const next = removeLeaf(g.layout, panel)
      g.layout = next
      g.panels = leavesOf(next)
      this.applyTo(g.win, this.groupCfg(g), this.cfg().alwaysOnTop !== false)
      try {
        g.win.setTitle(this.titleOf(g))
      } catch {
        /* noop */
      }
      this.pushLayout(g)
    }
    // 退出时别把开关拨回关（见 shutdown）
    if (this.quitting) return
    this.o.patchConfig({ panels: { [panel]: { opened: false } } })
    // 这一格离开合并窗了：把它合并前的透明度 / 字号还给它
    const own = this.unpark(g, panel)
    if (own) this.o.patchConfig({ panels: { [panel]: own } })
    this.settleHost(g)
    this.saveGroups()
    this.say(`${this.label(panel)}已收起，内容回到弹幕姬`)
    this.push()
  }

  closeAll() {
    for (const p of FLOAT_PANELS) this.close(p)
  }

  /**
   * 应用要退出了：把位置记下来，但**别把开关拨回关**。
   *
   * 退出时浮窗也会被系统关掉（主窗口一没就 app.quit()，所有窗口跟着关）。
   * 要是照「用户手动关窗」那一套处理，把 opened 拨成 false、再把合并过的分组抹掉，
   * 下次启动就一片空白 —— 用户实测：浮窗摆好退出，重开全收回软件里了。
   */
  shutdown() {
    if (this.quitting) return
    this.quitting = true
    // 位置还差最后一下（刚拖完就退出）的话，此刻补上
    for (const g of [...this.groups]) this.flushPending(g)
    // 分组和位置在这一刻落一次盘
    this.saveGroups()
  }

  /** 收之前把两笔没落盘的都补上：旋钮刚拖完、位置刚拖完就关窗的话 */
  flushPending(g) {
    if (this.setTimers[g.id]) {
      clearTimeout(this.setTimers[g.id])
      this.setTimers[g.id] = null
      const c = this.groupCfg(g)
      const patch = { panels: {} }
      for (const p of g.panels) patch.panels[p] = { opacity: c.opacity, scale: c.scale }
      this.o.patchConfig(patch)
    }
    if (this.rememberTimers[g.id]) {
      clearTimeout(this.rememberTimers[g.id])
      this.rememberTimers[g.id] = null
      this.remember(g)
    }
  }

  /** 浮窗里的设置弹层改了透明度 / 字体大小：上窗立刻生效，落盘攒 400ms */
  set(panel, patch) {
    const g = this.groupOfPanel(panel)
    const cur = this.cfg().panels || {}
    const merged = { ...(cur[panel] || {}), ...(patch || {}) }
    const c = clampPanel(panel, merged)
    if (g) this.applyTo(g.win, c, this.cfg().alwaysOnTop !== false)
    // 透明度 / 字号是窗口级的：同组每一格都跟着写，免得拆出去以后各走各的
    const shared = patch && ('opacity' in patch || 'scale' in patch)
    const key = g ? g.id : panel
    // 拖滑块时每帧都到这里，全量加密写盘会把拖动拖成幻灯片 —— 攒一下
    if (this.setTimers[key]) clearTimeout(this.setTimers[key])
    this.setTimers[key] = setTimeout(() => {
      this.setTimers[key] = null
      const p = { panels: {} }
      const names = g && this.groups.includes(g) ? g.panels : [panel]
      for (const name of names) {
        p.panels[name] =
          name === panel
            ? { opacity: c.opacity, scale: c.scale, muted: c.muted }
            : shared
              ? { opacity: c.opacity, scale: c.scale }
              : {}
      }
      this.o.patchConfig(p)
      this.push()
    }, 400)
    return c
  }

  /** 配置改了（config:patch 里带着 float）：逐个面板对齐 */
  syncAll() {
    for (const p of FLOAT_PANELS) this.sync(p)
  }

  /**
   * 单个面板对齐配置。串行化：config:patch 可能被连续触发，
   * 而开关切换是「关一个 / 开一个」的多步动作，并发跑会互相踩。
   */
  sync(panel) {
    const next = (this.queues[panel] || Promise.resolve()).then(
      () => this.applySync(panel),
      () => this.applySync(panel),
    )
    this.queues[panel] = next.catch(() => {})
    return next
  }

  async applySync(panel) {
    const cfg = this.cfg()
    const want = (cfg.panels || {})[panel]?.opened === true
    const g = this.groupOfPanel(panel)
    if (want && !g) {
      try {
        await this.open(panel)
      } catch (e) {
        this.say(`打开${this.label(panel)}失败：${e?.message || e}`)
      }
      return
    }
    if (!want && g) {
      this.close(panel)
      return
    }
    if (want && g) {
      this.applyTo(g.win, this.groupCfg(g), cfg.alwaysOnTop !== false)
      this.push()
    }
  }

  /** 上次开着的浮窗都带回来（启动时调）。合并过的按记住的分组还原 */
  async restore() {
    const cfg = this.cfg()
    const opened = FLOAT_PANELS.filter((p) => cfg.panels?.[p]?.opened === true)
    const saved = Array.isArray(cfg.groups) ? cfg.groups : []
    const used = new Set()
    for (const entry of saved) {
      const layout = entry && entry.layout
      if (!isValidLayout(layout)) continue
      const panels = leavesOf(layout)
      if (panels.length < 2) continue
      // 这一组里的面板得全都还开着、且没被别的组认领过
      if (!panels.every((p) => opened.includes(p) && !used.has(p))) continue
      panels.forEach((p) => used.add(p))
      try {
        const g = await this.createGroup(layout, entry.bounds || null)
        if (g) g.parked = this.parkedFrom(entry.before, g.panels)
      } catch (e) {
        this.say(`恢复合并浮窗失败：${e?.message || e}`)
      }
    }
    for (const p of opened) {
      if (used.has(p)) continue
      try {
        await this.open(p)
      } catch (e) {
        this.say(`恢复${this.label(p)}失败：${e?.message || e}`)
      }
    }
  }

  /** 攒一下再落盘：拖动中每帧写一次配置，拖动会变成幻灯片 */
  scheduleRemember(g) {
    // 手动拖动期间每帧都在挪窗口 —— 这时候写配置要走「加密落盘 + 全量广播」，
    // 每 400ms 一次，拖动就会顿一下。松手时 dragEnd 会补记一次。
    if (this.dragging) return
    if (this.rememberTimers[g.id]) clearTimeout(this.rememberTimers[g.id])
    this.rememberTimers[g.id] = setTimeout(() => {
      this.rememberTimers[g.id] = null
      this.remember(g)
    }, 400)
  }

  boundsOf(g) {
    const w = g.win
    if (!w || w.isDestroyed()) return null
    try {
      const [x, y] = w.getPosition()
      const [width, height] = w.getSize()
      const { screen } = require('electron')
      const d = screen.getDisplayMatching({ x, y, width, height })
      const n = Number(d && d.scaleFactor)
      return { x, y, width, height, sf: Number.isFinite(n) && n > 0 ? n : null }
    } catch {
      return null
    }
  }

  remember(g) {
    if (!this.groups.includes(g)) return
    const b = this.boundsOf(g)
    if (!b) return
    /**
     * **位置/大小没变就别写**。这笔写盘会走 store → config:changed → syncAll →
     * applyTo，而 applyTo 里有 setZoomFactor（整页重排）。窗口静止时也照写的话，
     * 每次开窗/收起都会平白触发一次全页重排 —— 屏幕上就是「界面抽一下」。
     */
    const last = this.lastBounds[g.id]
    const same =
      last &&
      last.x === b.x &&
      last.y === b.y &&
      last.width === b.width &&
      last.height === b.height &&
      last.sf === b.sf
    if (same) return
    this.lastBounds[g.id] = b
    if (g.panels.length > 1) this.saveGroups()
    else this.o.patchConfig({ panels: { [g.panels[0]]: { bounds: b } } })
  }

  /** 合并过的窗口记在 float.groups 里（单格窗口仍走面板自己的 bounds） */
  saveGroups() {
    const list = []
    for (const g of this.groups) {
      if (g.panels.length < 2) continue
      const b = this.boundsOf(g)
      if (!b) continue
      const entry = { layout: g.layout, bounds: b }
      // 各格合并前的透明度 / 字号跟着一起存 —— 重启之后拆出来照样还原
      const before = this.parkedFrom(g.parked, g.panels)
      if (Object.keys(before).length) entry.before = before
      list.push(entry)
    }
    this.o.patchConfig({ groups: list })
  }

  push() {
    try {
      this.o.onState?.(this.state())
    } catch {
      /* noop */
    }
  }

  sendTo(g, channel, payload) {
    try {
      if (g.win.isDestroyed() || g.win.webContents.isDestroyed()) return
      g.win.webContents.send(channel, payload)
    } catch {
      /* 这个窗口已经在关闭了，丢掉这一帧就行 */
    }
  }

  /** 把布局树推给那扇窗的渲染层（合并 / 拆分 / 收起一格之后） */
  pushLayout(g) {
    this.sendTo(g, 'float:layout', { layout: g.layout, panels: g.panels })
  }

  /** 渲染层问「我这扇窗现在是什么布局」 */
  layoutOf(sender) {
    const g = this.groupOfSender(sender)
    if (!g) return null
    return { layout: g.layout, panels: g.panels }
  }

  /**
   * 渲染层拖完接缝：把这扇窗的布局比例改成新的。
   *
   * 只收「面板集合一模一样、只是比例变了」的树 —— 结构（合并 / 拆分 / 收起哪几格）
   * 归主进程管，渲染层只负责把接缝拖出来的比例报回来。落盘走 saveGroups，
   * 单格窗口没有比例可记，直接算成功。
   */
  setLayout(sender, layout) {
    const g = this.groupOfSender(sender)
    if (!g) return false
    if (!isValidLayout(layout)) return false
    const panels = leavesOf(layout)
    if (panels.length !== g.panels.length) return false
    if (!panels.every((p) => g.panels.includes(p))) return false
    g.layout = layout
    if (g.panels.length > 1) this.saveGroups()
    return true
  }

  /* ------------------------------ 拖动与合并 ------------------------------ */

  cursor(at, screen) {
    if (at && Number.isFinite(at.x) && Number.isFinite(at.y)) return at
    return screen.getCursorScreenPoint()
  }

  /** 窗口现在在哪块屏幕上 —— 按窗口中心找，跟 Chromium 换算 bounds 用的是同一套 */
  displayOf(w, screen, b) {
    try {
      const bb = b || w.getBounds()
      return screen.getDisplayNearestPoint({
        x: Math.round(bb.x + bb.width / 2),
        y: Math.round(bb.y + bb.height / 2),
      })
    } catch {
      return null
    }
  }

  scaleOf(d) {
    const n = Number(d && d.scaleFactor)
    return Number.isFinite(n) && n > 0 ? n : 1
  }

  /**
   * 开始拖动。渲染层在抓手上按下就调它，之后主进程自己按光标位置挪窗口。
   *
   * @param {object} sender 发起拖动的那扇窗的 webContents
   * @param {string} panel  抓的是哪一格
   * @param {{x:number,y:number}} [at] 光标位置（只有 e2e 会给 —— 真实光标没法伪造）
   */
  async dragStart(sender, panel, at) {
    if (this.drag) this.dragEnd()
    this.dragging = true
    let g = this.groupOfSender(sender)
    if (!g) {
      this.dragging = false
      return false
    }
    if (!g.panels.includes(panel)) panel = g.panels[0]
    // 合并窗里抓的是**非宿主**的那一格：先把这一格拆成独立窗口，再拖它。
    // 抓宿主（第一格）= 整扇窗一起动 —— 合并之后要挪位置，拖的是「这扇窗」而不是某一格；
    // 只有「把某一格拖出去」才该拆（用户点名：拖首个窗的横杠得一起移动）。
    if (g.panels.length > 1 && panel !== g.panels[0]) {
      const detached = await this.detach(g, panel)
      if (!detached) {
        this.dragging = false
        return false
      }
      g = detached
    }
    const { screen } = require('electron')
    const cur = this.cursor(at, screen)
    const [x, y] = g.win.getPosition()
    const [width, height] = g.win.getSize()
    // 物理尺寸：窗口换到缩放不同的屏幕上时按它折回 DIP，占的地方才不会变
    const d0 = this.displayOf(g.win, screen)
    const sf0 = this.scaleOf(d0)
    this.drag = {
      group: g,
      dx: cur.x - x,
      dy: cur.y - y,
      physW: width * sf0,
      physH: height * sf0,
      target: null,
      at: at || null,
      lastCursor: null,
      lastHitKey: '',
    }
    try {
      // 拖着的时候必须压在最上面，不然会被目标窗口盖住
      g.win.setAlwaysOnTop(true, 'screen-saver')
    } catch {
      /* noop */
    }
    this.sendDrag(true)
    if (this.dragTimer) clearInterval(this.dragTimer)
    // 跟着屏幕刷新率走：60Hz 的屏 16ms 一次，144Hz 的屏 7ms 一次。
    // 固定 16ms 在高刷屏上每帧只挪 1/2.4 的距离，看着就是拖影。
    const hz = Number(d0 && d0.displayFrequency) || 60
    this.dragTimer = setInterval(() => this.dragTick(), Math.min(16, Math.max(6, Math.round(1000 / hz))))
    this.dragTick()
    return true
  }

  dragTick() {
    const d = this.drag
    if (!d) return
    const w = d.group.win
    if (!w || w.isDestroyed()) {
      this.dragEnd()
      return
    }
    const { screen } = require('electron')
    const c = this.cursor(d.at, screen)
    const b = w.getBounds()
    /**
     * 物理尺寸守恒。
     *
     * `setPosition` 内部是拿窗口**当前的** DIP 尺寸再设一遍；窗口跨到缩放不同的屏幕上时
     * 系统会按 DPICHANGED 改它的尺寸，于是「读回来的尺寸」和「写进去的尺寸」互相喂，
     * 每帧都按新缩放再放大一次 —— 用户实测的「按住不放还会缓慢变大」就是这么来的。
     * 这里每帧都从**拖动开始时的物理大小**重新折算，尺寸不可能累积变大。
     */
    const sf = this.scaleOf(this.displayOf(w, screen, b))
    const width = Math.max(220, Math.round(d.physW / sf))
    const height = Math.max(180, Math.round(d.physH / sf))
    const x = Math.round(c.x - d.dx)
    const y = Math.round(c.y - d.dy)
    // 位置大小都没变就别碰窗口：setBounds 每次都要过一遍系统消息
    if (b.x !== x || b.y !== y || b.width !== width || b.height !== height) {
      try {
        w.setBounds({ x, y, width, height })
      } catch {
        /* noop */
      }
    }
    // 光标没动、别的窗也没动 → 落点不会变，这一轮的命中测试可以省掉
    if (d.lastCursor && d.lastCursor.x === c.x && d.lastCursor.y === c.y) return
    d.lastCursor = { x: c.x, y: c.y }
    const hit = this.hitTest(c, d.group)
    const key = hit ? `${hit.group.id}:${hit.kind}:${hit.panel || ''}:${hit.edge}` : ''
    // 落点没换就别重算预览、也别重发（渲染层收一次就要把整扇窗重画一遍）
    if (key !== d.lastHitKey) {
      d.lastHitKey = key
      if (hit) this.sendDock(hit.group, this.previewRect(hit))
      else this.sendDock(null)
    }
    d.target = hit
  }

  /** 松手：落在落点里就合并，否则只是挪了个位置 */
  dragEnd() {
    const d = this.drag
    if (!d) return
    if (this.dragTimer) {
      clearInterval(this.dragTimer)
      this.dragTimer = null
    }
    this.drag = null
    this.dragging = false
    this.sendDock(null)
    this.sendDrag(false)
    const g = d.group
    if (!g || g.win.isDestroyed() || !this.groups.includes(g)) return
    const target = d.target
    if (target && this.groups.includes(target.group) && target.group !== g) {
      this.dock(target.group, g, target)
      return
    }
    this.applyTo(g.win, this.groupCfg(g), this.cfg().alwaysOnTop !== false)
    this.remember(g)
  }

  sendDrag(active) {
    for (const g of this.groups) this.sendTo(g, 'float:drag', { active })
  }

  /** 落点预览只发给目标窗口；换了目标就把上一扇的预览撤掉 */
  sendDock(group, payload) {
    const key = group ? `${group.id}:${payload ? JSON.stringify(payload) : ''}` : ''
    if (key === this.lastDockKey) return
    this.lastDockKey = key
    const prev = this.dockTarget
    if (prev && prev !== group) {
      this.sendTo(prev, 'float:dock', null)
      this.dockTarget = null
    }
    if (!group) return
    this.dockTarget = group
    this.sendTo(group, 'float:dock', payload || null)
  }

  /** 光标底下是哪扇窗的哪个落点 */
  hitTest(cursor, exclude) {
    for (const g of this.groups) {
      if (g === exclude || g.win.isDestroyed()) continue
      const b = g.win.getBounds()
      if (cursor.x < b.x || cursor.x > b.x + b.width) continue
      if (cursor.y < b.y || cursor.y > b.y + b.height) continue
      const zone = this.zoneOf(g, cursor, b)
      // 落在这一格的正中间 = 只是路过，不合并（否则挪个窗口就误合并了）
      return zone ? { group: g, ...zone } : null
    }
    return null
  }

  zoneOf(g, cursor, b) {
    const lx = cursor.x - b.x
    const ly = cursor.y - b.y
    const rects = leafRects(g.layout, { x: 0, y: 0, w: b.width, h: b.height })
    const names = Object.keys(rects)
    if (names.length > 1) {
      // 多格窗口的底部 / 顶部正中间是「整窗」那一档：拖到这儿会多出一整行 / 一整列
      const midX = Math.abs(lx / b.width - 0.5) <= MID
      if (midX && ly >= b.height * 0.78) return { kind: 'root', edge: 'bottom', label: '并到整窗下方' }
      if (midX && ly <= b.height * 0.22) return { kind: 'root', edge: 'top', label: '并到整窗上方' }
    }
    const panel = names.find((p) => {
      const r = rects[p]
      return lx >= r.x && lx <= r.x + r.w && ly >= r.y && ly <= r.y + r.h
    })
    if (!panel) return null
    const r = rects[panel]
    const rx = (lx - r.x) / r.w
    const ry = (ly - r.y) / r.h
    const name = this.label(panel)
    /**
     * 贴着**整扇窗**左右边的那一条：优先给「放侧边」。
     *
     * 以前一律先判上下再判左右 —— 上下合并的窗口里，两格交界那一整条（上面那格的下边缘
     * + 下面那格的上边缘）全被归给「并到上/下方」，光标拖到侧边也只给上下（用户实测）。
     * 侧边是「这扇窗的边」，比「这一格自己的边」更接近用户的意图。
     */
    if (names.length > 1) {
      const side = Math.min(lx, b.width - lx)
      if (side <= Math.max(SIDE_MIN, b.width * SIDE)) {
        return lx <= b.width - lx
          ? { kind: 'leaf', panel, edge: 'left', label: `并到「${name}」左侧` }
          : { kind: 'leaf', panel, edge: 'right', label: `并到「${name}」右侧` }
      }
    }
    if (ry >= 1 - EDGE) return { kind: 'leaf', panel, edge: 'bottom', label: `并到「${name}」下方` }
    if (ry <= EDGE) return { kind: 'leaf', panel, edge: 'top', label: `并到「${name}」上方` }
    if (rx <= EDGE) return { kind: 'leaf', panel, edge: 'left', label: `并到「${name}」左侧` }
    if (rx >= 1 - EDGE) return { kind: 'leaf', panel, edge: 'right', label: `并到「${name}」右侧` }
    return null
  }

  /**
   * 落点预览画在哪：那一格（或整窗）的一半。
   *
   * 顺手带上整扇窗的宽高（bw / bh）：渲染层是按**百分比**摆这块预览的。
   * 「字体大小」是窗口自身的 zoom（setZoomFactor），页面的 CSS 像素和窗口的
   * DIP 不是 1:1 —— 直接把 x/y 当像素用，缩放一改预览就偏到别处去了。
   */
  previewRect(hit) {
    const b = hit.group.win.getBounds()
    const size = { bw: b.width, bh: b.height }
    if (hit.kind === 'root') {
      const h = Math.round(b.height / 2)
      return hit.edge === 'bottom'
        ? { x: 0, y: b.height - h, w: b.width, h, label: hit.label, ...size }
        : { x: 0, y: 0, w: b.width, h, label: hit.label, ...size }
    }
    const rects = leafRects(hit.group.layout, { x: 0, y: 0, w: b.width, h: b.height })
    const r = rects[hit.panel]
    if (!r) return null
    const hw = Math.round(r.w / 2)
    const hh = Math.round(r.h / 2)
    if (hit.edge === 'bottom') return { x: r.x, y: r.y + r.h - hh, w: r.w, h: hh, label: hit.label, ...size }
    if (hit.edge === 'top') return { x: r.x, y: r.y, w: r.w, h: hh, label: hit.label, ...size }
    if (hit.edge === 'left') return { x: r.x, y: r.y, w: hw, h: r.h, label: hit.label, ...size }
    return { x: r.x + r.w - hw, y: r.y, w: hw, h: r.h, label: hit.label, ...size }
  }

  /** 把被拖的那扇窗并进目标窗口 */
  dock(target, src, zone) {
    const tb = target.win.getBounds()
    let layout
    let width = tb.width
    let height = tb.height
    if (zone.kind === 'root') {
      // 整窗下面 / 上面多出一整行：宿主占一半，新来的占一半
      layout =
        zone.edge === 'bottom'
          ? split('v', 0.5, target.layout, src.layout)
          : split('v', 0.5, src.layout, target.layout)
      height = Math.max(tb.height, MIN_PANE_H * 2)
    } else {
      const node = leaf(zone.panel)
      let next
      if (zone.edge === 'bottom' || zone.edge === 'top') {
        // 上下合并：宽度不变（与宿主等宽），高度各分一半
        next = zone.edge === 'bottom' ? split('v', 0.5, node, src.layout) : split('v', 0.5, src.layout, node)
        height = Math.max(tb.height, MIN_PANE_H * 2)
      } else {
        // 左右合并：高度不变，宽度各分一半
        next = zone.edge === 'right' ? split('h', 0.5, node, src.layout) : split('h', 0.5, src.layout, node)
        width = Math.max(tb.width, MIN_PANE_W * 2)
      }
      layout = replaceLeaf(target.layout, zone.panel, () => next)
    }

    /**
     * 合并**不拉长**宿主窗口（用户点名：自动拉长之后太大）—— 新来的那一格分走宿主
     * 一半的地方，跟 Blender 的功能区一样挤在一起。只有宿主小到放不下两格（每格至少
     * 一扇最小窗口那么大）才长一点点，并且照样夹进工作区。
     *
     * 也因此**没有尺寸补间**：每 16ms 改一次窗口大小，底部的 UI 会跟着一帧一帧地抖
     * （用户实测），要挪就一次挪到位。
     */
    const rect = width === tb.width && height === tb.height ? null : this.fit(tb.x, tb.y, width, height)

    // 透明度 / 字号继承宿主：被并进来的那些格改成宿主主面板的值
    const host = this.panelCfg(target.panels[0])
    const patch = { panels: {} }
    // 改之前先记下它们自己原来的值 —— 拆出去 / 收起的时候要还回去（用户点名）
    const parked = { ...(target.parked || {}) }
    for (const p of src.panels) {
      const own = (src.parked && src.parked[p]) || this.panelCfg(p)
      parked[p] = { opacity: own.opacity, scale: own.scale }
      patch.panels[p] = { opacity: host.opacity, scale: host.scale }
    }
    this.o.patchConfig(patch)

    const srcName = this.titleOf(src)
    this.destroyGroup(src)

    target.layout = layout
    target.panels = leavesOf(layout)
    // 新宿主（能拖整扇窗的那一格）自己说了算，不留还原值
    target.parked = parked
    this.settleHost(target)
    this.applyTo(target.win, this.panelCfg(target.panels[0]), this.cfg().alwaysOnTop !== false)
    try {
      target.win.setTitle(this.titleOf(target))
    } catch {
      /* noop */
    }
    if (rect) {
      try {
        target.win.setBounds(rect)
      } catch {
        /* noop */
      }
    }
    this.pushLayout(target)
    this.saveGroups()
    this.push()
    this.say(`合并：${srcName} → ${this.titleOf(target)}（${zone.label}）`)
  }

  /** 把合并窗里的一格拆成独立窗口（位置大小就按它原来那一格来，不会跳） */
  async detach(g, panel) {
    const b = g.win.getBounds()
    const rects = leafRects(g.layout, { x: 0, y: 0, w: b.width, h: b.height })
    const r = rects[panel]
    const next = removeLeaf(g.layout, panel)
    if (!next) return null
    // 旋钮 / 位置刚动完就拆：先把没落盘的补上，再把这一格还原成合并前的样子
    this.flushPending(g)
    const own = this.unpark(g, panel)
    if (own) this.o.patchConfig({ panels: { [panel]: own } })
    g.layout = next
    g.panels = leavesOf(next)
    this.settleHost(g)
    try {
      g.win.setTitle(this.titleOf(g))
    } catch {
      /* noop */
    }
    this.pushLayout(g)
    this.saveGroups()
    const rect = r
      ? { x: b.x + r.x, y: b.y + r.y, width: Math.max(220, r.w), height: Math.max(180, r.h) }
      : null
    try {
      const ng = await this.createGroup(leaf(panel), rect)
      this.say(`从${this.titleOf(g)}里拆出${this.label(panel)}`)
      return ng
    } catch (e) {
      this.say(`拆分失败：${e?.message || e}`)
      return null
    }
  }

  /** 合并后的尺寸不能有一半落在屏幕外：夹进目标窗口所在屏幕的工作区 */
  fit(x, y, width, height) {
    const { screen } = require('electron')
    let area = null
    try {
      area = screen.getDisplayMatching({ x, y, width, height }).workArea
    } catch {
      area = null
    }
    if (!area) return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }
    const w = Math.min(width, area.width)
    const h = Math.min(height, area.height)
    return {
      x: Math.round(Math.min(Math.max(x, area.x), area.x + area.width - w)),
      y: Math.round(Math.min(Math.max(y, area.y), area.y + area.height - h)),
      width: Math.round(w),
      height: Math.round(h),
    }
  }

}

module.exports = {
  FloatWindows,
  FLOAT_PANELS,
  PANEL_DEFAULT_SIZE,
  PANEL_BG,
  clampPanel,
  isOnScreen,
  leaf,
  split,
  leavesOf,
  leafRects,
  replaceLeaf,
  removeLeaf,
  isValidLayout,
}
