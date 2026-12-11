import type { FloatLayoutNode, FloatPanel } from '../lib/api'

/**
 * 窗内布局的「翻译层」。
 *
 * 主进程存的是我们自己的二叉树（{t:'split',dir,r,a,b} / {t:'leaf',p}），
 * 窗内摆格子的是 dockview —— 这里负责两边互转，外加把每一格吸到整设备像素上。
 *
 * 为什么不让 dockview 自己存布局：合并 / 拆分 / 收起、拖动落点、窗口位置都在主进程那边，
 * 它们按同一棵二叉树算。配置格式不变，渲染层只是换了个摆法。
 */

/** 分叉中间那条缝（CSS 像素）。dockview 的 theme.gap 必须跟这个数一致 */
export const GAP_CSS = 4

/**
 * 每一格最小能压到多大。
 *
 * dockview 的组默认最小 100×100，而且分支的最小值会**累加**（上下两格就是 200）——
 * 四个面板全叠起来会超过浮窗自己的最小尺寸（220×180），接缝直接拖不动。
 * 压到 40：四个面板怎么排都不会超过窗口最小尺寸，接缝能一路拖到底。
 */
export const MIN_PANE = 40

/** 设备像素比 = 窗口字号（zoom）× 显示器缩放 */
export const dprOf = () => (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1)

/**
 * 缝的实际宽度（CSS 像素）：先吸到整设备像素。
 *
 * 缝的两条边都落在整设备像素上，缝的宽度才稳 —— 不然拉窗口时缝会在 4/5/6 个
 * 设备像素之间来回跳，看着像在闪。字号 120% 时 1 个 CSS 像素是 1.2 个设备像素，
 * 4 个 CSS 像素的缝其实是 4.8 个设备像素，得换成 5 个（4.1667 CSS 像素）。
 */
export function gapCss(dpr = dprOf()): number {
  return Math.max(1, Math.round(GAP_CSS * dpr)) / dpr
}

/** 布局树里第一个叶子 —— 这扇窗的「宿主」，旋钮和长条抓手都取它 */
export function firstPanel(node: FloatLayoutNode): FloatPanel {
  return node.t === 'leaf' ? node.p : firstPanel(node.a)
}

/** 这棵树里有哪些面板（先序） */
export function leavesOf(node: FloatLayoutNode, out: FloatPanel[] = []): FloatPanel[] {
  if (node.t === 'leaf') {
    out.push(node.p)
    return out
  }
  leavesOf(node.a, out)
  leavesOf(node.b, out)
  return out
}

interface Box {
  x: number
  y: number
  w: number
  h: number
}

/** dockview 序列化里的一格。我们只用到 type / data / size */
interface DvNode {
  type: 'leaf' | 'branch'
  data: any
  size: number
}

export interface DockJson {
  grid: { root: DvNode; width: number; height: number; orientation: 'HORIZONTAL' | 'VERTICAL' }
  panels: Record<string, any>
}

/**
 * 同一层里跟父分叉**同方向**的子分叉压平成一排。
 *
 * dockview 的网格每下一层**强制正交**（`_deserializeNode` 里子分支拿的是
 * `orthogonal(orientation)`）—— 它表达「三格竖排」用的是**一个分支挂三个孩子**，
 * 不是嵌套分支。照搬二叉树的话，`上下[礼物] / 上下[弹幕 / 观众]` 会被摆成左右两格
 * （用户实测），而主进程画的落点预览是按我们自己的树算的，方向是对的 —— 两边就对不上了。
 */
function flatten(
  node: FloatLayoutNode,
  box: Box,
  dir: 'h' | 'v',
  gap: number,
  out: Array<{ node: FloatLayoutNode; box: Box }> = [],
): Array<{ node: FloatLayoutNode; box: Box }> {
  if (node.t === 'leaf' || node.dir !== dir) {
    out.push({ node, box })
    return out
  }
  const total = dir === 'v' ? box.h : box.w
  const ra = Math.max(0, node.r * total - node.r * gap)
  const rb = Math.max(0, (1 - node.r) * total - (1 - node.r) * gap)
  const boxA: Box = dir === 'v' ? { x: box.x, y: box.y, w: box.w, h: ra } : { x: box.x, y: box.y, w: ra, h: box.h }
  const boxB: Box =
    dir === 'v'
      ? { x: box.x, y: box.y + ra + gap, w: box.w, h: rb }
      : { x: box.x + ra + gap, y: box.y, w: rb, h: box.h }
  flatten(node.a, boxA, dir, gap, out)
  flatten(node.b, boxB, dir, gap, out)
  return out
}

/** 压平之后，这一半在 dockview 那一排里占几个位置 */
function flatCount(node: FloatLayoutNode, dir: 'h' | 'v'): number {
  if (node.t === 'leaf' || node.dir !== dir) return 1
  return flatCount(node.a, dir) + flatCount(node.b, dir)
}

/** 一排渲染尺寸里 [from, to) 这一段连同它们之间的缝有多长 */
function spanOf(sizes: number[], from: number, to: number, gap: number): number {
  let s = 0
  for (let i = from; i < to; i++) s += sizes[i]
  return s + gap * Math.max(0, to - from - 1)
}

/**
 * 我们的二叉树 → dockview 的 fromJSON 数据。
 *
 * 三条规矩都是探针实测出来的（dockview 的源码里 size / orthogonalSize 存反了，
 * 靠读很容易读错，所以这里写清楚）：
 * 1. 一格的 size = 它在**父级**分割轴上的尺寸；根分支的 size = 容器在它自己正交方向上的尺寸。
 * 2. 父级分割轴上的 size 要**按可用空间等比放大**（缝不参与分配），各格渲染出来才正好是
 *    我们要的那一块。直接写尺寸的话整条分割会再按比例缩放一次，比例越偏越歪。
 * 3. 同方向的子分叉必须压平成一排（见 flatten），否则 dockview 会把它摆成正交方向。
 * 4. 单格窗口必须包一层单子分支当根 —— 直接拿叶子当根 dockview 会抛错。
 */
export function buildDockJson(tree: FloatLayoutNode, W: number, H: number): DockJson {
  const panels: Record<string, any> = {}
  const gap = gapCss()

  /** scale = 父级那一条分割的「总长 / 可用长度」，让 dockview 分完缝之后正好落在我们要的尺寸上 */
  const walk = (n: FloatLayoutNode, box: Box, parentDir: 'h' | 'v' | null, scale: number): DvNode => {
    if (n.t === 'leaf') {
      panels[n.p] = {
        id: n.p,
        contentComponent: 'pane',
        title: n.p,
        // 不指定 renderer：面板内容就画在自己那一格（.dv-view）里。
        // 用 always 的话内容会被挪到 .dv-render-overlay 上 —— 那一层的几何是它自己算的，
        // 跟分割对不齐（实测格子之间差 3.33px 而不是 4px，底部还差一截）。
        params: { p: n.p },
        // 不给最小尺寸的话，接缝一拖就被 dockview 默认的 100×100 卡住（还会累加）
        minimumWidth: MIN_PANE,
        minimumHeight: MIN_PANE,
      }
      const along = parentDir === 'v' ? box.h : box.w
      return {
        type: 'leaf',
        data: { views: [n.p], activeView: n.p, id: `g-${n.p}`, hideHeader: true },
        size: along * scale,
      }
    }
    const kids = flatten(n, box, n.dir, gap)
    const total = n.dir === 'v' ? box.h : box.w
    const avail = Math.max(1, total - gap * Math.max(0, kids.length - 1))
    const data = kids.map((k) => walk(k.node, k.box, n.dir, total / avail))
    const own = parentDir ? (parentDir === 'v' ? box.h : box.w) * scale : n.dir === 'v' ? box.w : box.h
    return { type: 'branch', data, size: own }
  }

  const single = tree.t === 'leaf'
  const rootDir = single ? 'h' : (tree as Extract<FloatLayoutNode, { t: 'split' }>).dir
  const root: DvNode = single
    ? { type: 'branch', data: [walk(tree, { x: 0, y: 0, w: W, h: H }, 'h', 1)], size: H }
    : walk(tree, { x: 0, y: 0, w: W, h: H }, null, 1)

  return {
    grid: { root, width: W, height: H, orientation: rootDir === 'v' ? 'VERTICAL' : 'HORIZONTAL' },
    panels,
  }
}

/**
 * 接缝拖完之后：把 dockview 序列化出来的尺寸换回我们的比例。
 *
 * toJSON() 给的是**渲染尺寸**（不含缝），所以 r = 前一半 / 两半之和 —— 每一半的长度是
 * 它那一排渲染尺寸加起来再补上中间的缝，跟 buildDockJson 正好互逆，拖完再重建位置
 * 一像素都不变。压平后的多子分支按树的结构一段一段还原回二叉树。
 * 结构对不上（dockview 自己整理过树）就原样返回，绝不瞎改。
 */
export function readRatios(tree: FloatLayoutNode, dv: any): FloatLayoutNode {
  if (tree.t === 'leaf') return tree
  const gap = gapCss()
  if (!dv || dv.type !== 'branch' || !Array.isArray(dv.data)) return tree
  const dir = tree.dir
  // 压平之后这一排有几个孩子必须跟树对得上，对不上就是 dockview 自己整理过树，原样返回
  if (dv.data.length !== flatCount(tree, dir)) return tree
  const sizes = dv.data.map((d: any) => Number(d?.size))
  if (sizes.some((v: number) => !Number.isFinite(v))) return tree
  let bad = false
  const walk = (node: FloatLayoutNode, from: number): FloatLayoutNode => {
    if (node.t === 'leaf') {
      const id = dv.data[from]?.data?.views?.[0]
      if (id && id !== node.p) bad = true
      return node
    }
    if (node.dir !== dir) {
      // 方向不同：它是这一排里的一个独立分支（占 dockview 的一个子节点）
      return readRatios(node, dv.data[from])
    }
    const na = flatCount(node.a, dir)
    const to = from + flatCount(node, dir)
    const sa = spanOf(sizes, from, from + na, gap)
    const sb = spanOf(sizes, from + na, to, gap)
    const sum = sa + sb
    const r = Number.isFinite(sum) && sum > 0 ? sa / sum : node.r
    return {
      t: 'split',
      dir: node.dir,
      r: Math.min(0.98, Math.max(0.02, r)),
      a: walk(node.a, from),
      b: walk(node.b, from + na),
    }
  }
  const out = walk(tree, 0)
  return bad ? tree : out
}

/** 两棵树的差别是不是「接缝真被拖过」（比例差一点点不算） */
export function ratiosMoved(a: FloatLayoutNode, b: FloatLayoutNode, tol = 0.004): boolean {
  if (a.t !== b.t) return true
  if (a.t === 'leaf' && b.t === 'leaf') return a.p !== b.p
  if (a.t === 'split' && b.t === 'split') {
    if (a.dir !== b.dir) return true
    if (Math.abs(a.r - b.r) > tol) return true
    return ratiosMoved(a.a, b.a, tol) || ratiosMoved(a.b, b.b, tol)
  }
  return true
}

/**
 * 只吸**我们自己的内容层**（.float-pane），不碰 dockview 自己的几何。
 *
 * 千万别去改 .dv-view —— 那是 dockview 自己算出来、并且会持续重算的几何：
 * 改它等于跟它的布局循环对着干，格子会被挤得对不上缝（实测底边差 4 个设备像素）。
 * 我们只把内容摆到「格子范围内最近的整设备像素边界」上，怎么摆都不影响它的布局。
 */
const PANE_SELECTOR = '.float-pane'

/**
 * 读内联样式里的数值，没有就退回量出来的那个。
 *
 * dockview 只写它管的那一维：竖着分的那一格只写 height/top，宽是 CSS 的 100%。
 * 少读一维就等于把内容摆成 0 宽 —— 所以缺哪一维就补哪一维。
 */
function inlineNum(el: HTMLElement, prop: string, fallback: number): number {
  const raw = el.style.getPropertyValue(prop)
  if (raw) {
    const v = parseFloat(raw)
    if (Number.isFinite(v)) return v
  }
  return fallback
}

/** 吸到整设备像素（返回的还是 CSS 像素） */
const snapDevice = (v: number, dpr: number) => Math.round(v * dpr) / dpr

/**
 * 把一层的四条边吸到整**设备**像素上。
 *
 * dockview 自己算出来的格子边界是小数 CSS 像素（它直接写 left/top/width/height，不取整）。
 * 字号 120% 时 1 个 CSS 像素是 1.2 个设备像素，竖着拉窗口时每帧的小数部分都在变，
 * 底部那条 UI 的边就会一像素一像素地闪（用户实测过的老毛病）。
 *
 * 按**边**吸而不是按宽高吸：相邻两格共用同一条边，两条边都落在整设备像素上才不重叠、
 * 也不留缝。值没变就不写 —— 不写就不会再触发一次 MutationObserver，循环自然收敛。
 */
/**
 * 把一格的内容摆到「整设备像素」的框里。
 *
 * 位置取 dockview 写在格子上的内联值（left/top/width/height）—— 那是它自己算出来的
 * 精确数字，不带测量误差；四条边再各自吸到最近的整设备像素。
 *
 * 贴着窗口边的那一条原样保留：那是窗口自己的边，不归我们凑整
 * （dockview 的尺寸取整过，最后一格常常差 0.3 个 CSS 像素才到边）。
 */
function snapPane(pane: HTMLElement, view: HTMLElement, base: DOMRect, W: number, H: number, dpr: number): boolean {
  const r = view.getBoundingClientRect()
  const vx = inlineNum(view, 'left', r.left - base.left)
  const vy = inlineNum(view, 'top', r.top - base.top)
  const vw = inlineNum(view, 'width', r.width)
  const vh = inlineNum(view, 'height', r.height)
  const edge = (v: number, limit: number) => (Math.abs(v - limit) < 1 ? limit : snapDevice(v, dpr))
  const x0 = edge(vx, 0)
  const y0 = edge(vy, 0)
  const x1 = edge(vx + vw, W)
  const y1 = edge(vy + vh, H)
  const s = pane.style
  let changed = false
  const put = (k: 'left' | 'top' | 'width' | 'height', v: number) => {
    const q = Math.round(v * 1000) / 1000
    const cur = parseFloat(s.getPropertyValue(k))
    // 没写过（NaN）也算「不一样」，照写
    if (!Number.isFinite(cur) || Math.abs(cur - q) > 0.0005) {
      s.setProperty(k, q + 'px')
      changed = true
    }
  }
  put('left', x0 - vx)
  put('top', y0 - vy)
  put('width', Math.max(0, x1 - x0))
  put('height', Math.max(0, y1 - y0))
  return changed
}

/** 把每一格的内容都吸一遍，返回动过几格 */
export function snapPanes(root: HTMLElement | null): number {
  if (!root) return 0
  const dpr = dprOf()
  const base = root.getBoundingClientRect()
  const W = base.width
  const H = base.height
  let n = 0
  for (const pane of root.querySelectorAll<HTMLElement>(PANE_SELECTOR)) {
    const view = pane.closest('.dv-view') as HTMLElement | null
    if (!view || !view.isConnected) continue
    if (snapPane(pane, view, base, W, H, dpr)) n++
  }
  return n
}

/**
 * 盯着 dockview：它每改一次格子位置，我们就紧跟着吸一次。
 *
 * 为什么不能只靠 onDidLayoutChange + rAF：dockview 是在 ResizeObserver 回调里改内联样式的，
 * 那一步排在 rAF **之后**（一帧里是 rAF → 样式布局 → ResizeObserver → 绘制），我们在 rAF 里
 * 吸完，它随后又把小数写回去 —— 画出来的还是小数。MutationObserver 的回调是微任务，
 * 排在它那次写之后、绘制之前，所以这一拍一定是对齐过的。
 */
export function watchPanes(root: HTMLElement | null, onSettle?: () => void): () => void {
  if (!root || typeof MutationObserver === 'undefined') return () => {}
  let queued = false
  const mo = new MutationObserver(() => {
    if (queued) return
    queued = true
    // 再排一个微任务：dockview 这次写完、这一帧画出去之前，我们把它吸回来
    queueMicrotask(() => {
      queued = false
      snapPanes(root)
      onSettle?.()
    })
  })
  mo.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] })
  return () => mo.disconnect()
}
