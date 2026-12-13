import React from 'react'
import { createPortal } from 'react-dom'
import { Button } from './ui'

/**
 * 气泡教程的引擎：把每一步的说明贴到真实控件旁边，指着它让你去点。
 *
 * 三条规矩：
 *  1. 不挡操作 —— 整层 pointer-events: none，只有气泡自己能点。
 *  2. 挂在 body 上（portal），所以能指到侧边栏这种内容区之外的控件。
 *  3. 「指路，等你点」：点中目标、页面真的切过去、或者条件成立，才进下一步；
 *     每一步都能单独跳过，也能整体跳过。
 */

export interface TourStep {
  id: string
  title: string
  text: React.ReactNode
  /** 目标元素的选择器（一般指向 data-tour / data-nav）。不给 = 居中的卡片（开场 / 收尾） */
  target?: string
  /** 进入这一步时先把页面切过去。指路去某个入口的步骤不要给 —— 那一步就是要用户自己点 */
  goto?: string
  /**
   * 进入这一步时顺手替用户做的一件事：配好提供方、打开开关……
   *
   * 教程要带着人把配置配对，而不是光指着让人自己点 —— 一路指下去，
   * 走完了还是什么都不配，那不算带着走了一遍。
   */
  apply?: () => void | Promise<void>
  /** 完成条件，三种可以叠加；都不给就只能点按钮 */
  done?: {
    /** 点中目标就算完成 */
    click?: boolean
    /** 当前页变成它就算完成 */
    page?: string
    /**
     * 轮询到它成立就算完成。snap 是进入这一步时给的一份空白快照，
     * 可以往里记东西做前后对比（「提供商真的换了」就是这么判的）
     */
    until?: (snap: Record<string, unknown>) => boolean
  }
  /** 给了就显示一个主按钮（纯说明步骤靠它推进） */
  nextLabel?: string
  /** 气泡优先贴在哪一侧；不给就按目标位置自动挑 */
  side?: 'right' | 'left' | 'top' | 'bottom'
  /** 这一步在等什么，给用户看的一句提示 */
  waitHint?: string
}

interface Props {
  steps: TourStep[]
  /** 当前页 id —— 用来判断「用户真的切过去了」 */
  page: string
  /** 切页 */
  goto: (page: string) => void
  /** 走完 / 全部跳过 */
  onFinish: () => void
}

interface Rect {
  x: number
  y: number
  w: number
  h: number
  /** 目标是个下拉框：面板是从它底下铺开的，气泡绝不能放在下面 */
  drop?: boolean
  /** 下拉已经展开了 —— 这时候不压暗，不然列表灰着还点不准 */
  open?: boolean
}

type Side = 'right' | 'left' | 'top' | 'bottom'

interface Placement {
  left: number
  top: number
  side: Side | 'center'
  arrow: number
}

/** 气泡和目标之间的缝 */
const GAP = 12
/** 气泡离窗口边缘至少这么远 */
const MARGIN = 12
/** 还没量到气泡真尺寸时先按这个估 */
const BUBBLE_W = 320
const BUBBLE_H = 180

export default function Tour({ steps, page, goto, onFinish }: Props) {
  const [i, setI] = React.useState(0)
  const step = steps[Math.min(i, steps.length - 1)]
  const [rect, setRect] = React.useState<Rect | null>(null)
  const [missing, setMissing] = React.useState(false)
  const [pos, setPos] = React.useState<Placement | null>(null)
  const bubbleRef = React.useRef<HTMLDivElement | null>(null)
  const snapRef = React.useRef<Record<string, unknown>>({})
  const stepRef = React.useRef(step)
  const pageRef = React.useRef(page)
  stepRef.current = step
  pageRef.current = page

  const isLast = i >= steps.length - 1

  /**
   * 推进。完成条件是轮询出来的，点击也可能紧跟着触发 —— 同一步里被推两次就会
   * 一步跳两步（把下一步的说明直接跳过）。所以每一步只认第一次。
   */
  const firedRef = React.useRef(false)
  const advance = React.useCallback(() => {
    if (firedRef.current) return
    firedRef.current = true
    setI((n) => Math.min(n + 1, steps.length - 1))
  }, [steps.length])
  const back = React.useCallback(() => {
    firedRef.current = false
    setI((n) => Math.max(0, n - 1))
  }, [])

  /** 气泡摆哪：贴目标旁边，放不下就夹回窗口里；没有目标就居中 */
  const place = React.useCallback((r: Rect | null) => {
    const b = bubbleRef.current
    const bw = b ? b.offsetWidth : BUBBLE_W
    const bh = b ? b.offsetHeight : BUBBLE_H
    const vw = window.innerWidth
    const vh = window.innerHeight
    if (!r) {
      const next: Placement = {
        left: Math.round((vw - bw) / 2),
        top: Math.round((vh - bh) / 2),
        side: 'center',
        arrow: 0,
      }
      setPos((prev) => (prev && prev.left === next.left && prev.top === next.top && prev.side === next.side ? prev : next))
      return
    }
    /**
     * 往哪边放。
     *
     * 下拉框是特例：面板从目标底下铺开，气泡放下面就正好压住列表 ——
     * 用户看到「点了没反应」（列表其实开了，只是被气泡和压暗层挡住）。
     * 所以下拉一律先试右边。
     */
    const auto = r.drop ? (['right', 'left', 'top', 'bottom'] as Side[]) : sideOrder(r, vw, vh)
    const want = stepRef.current.side
    const cands = want ? [want, ...auto.filter((s) => s !== want)] : auto
    /**
     * 挨个候选位置试，取「不压住目标」的那一侧。
     *
     * 以前只按位置硬算，窗口一窄气泡就被夹回目标身上 —— 用户想点输入框，
     * 点到的却是气泡。压住目标 = 这一步白搭，所以这一条比什么都重要。
     */
    let best: { side: Side; left: number; top: number; score: number } | null = null
    for (const side of cands) {
      let l = 0
      let t = 0
      if (side === 'right') {
        l = r.x + r.w + GAP
        t = r.y + r.h / 2 - bh / 2
      } else if (side === 'left') {
        l = r.x - GAP - bw
        t = r.y + r.h / 2 - bh / 2
      } else if (side === 'bottom') {
        l = r.x + r.w / 2 - bw / 2
        t = r.y + r.h + GAP
      } else {
        l = r.x + r.w / 2 - bw / 2
        t = r.y - GAP - bh
      }
      const c = clampPos(l, t, vw, vh, bw, bh)
      const score = overlapArea({ x: c.left, y: c.top, w: bw, h: bh }, r)
      if (!best || score < best.score) best = { side, left: c.left, top: c.top, score }
      if (score === 0) break
    }
    const pick = best || { side: 'bottom' as Side, left: MARGIN, top: MARGIN, score: 0 }
    const side = pick.side
    const left = pick.left
    const top = pick.top
    const vertical = side === 'left' || side === 'right'
    const arrow = vertical
      ? Math.min(Math.max(18, r.y + r.h / 2 - top), Math.max(18, bh - 18))
      : Math.min(Math.max(18, r.x + r.w / 2 - left), Math.max(18, bw - 18))
    const next: Placement = { left: Math.round(left), top: Math.round(top), side, arrow: Math.round(arrow) }
    setPos((prev) =>
      prev && prev.left === next.left && prev.top === next.top && prev.side === next.side && prev.arrow === next.arrow
        ? prev
        : next,
    )
  }, [])

  // 进入新的一步：清掉上一步的位置和快照，需要的话把页面切过去
  React.useEffect(() => {
    snapRef.current = {}
    firedRef.current = false
    setRect(null)
    setPos(null)
    setMissing(false)
    const s = steps[Math.min(i, steps.length - 1)]
    if (s.goto && pageRef.current !== s.goto) goto(s.goto)
    // 教程替用户做的那件事：出错也别把教程带崩，忽略就行
    if (s.apply) Promise.resolve().then(() => s.apply!()).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [i])

  // 找目标、量位置、盯完成条件。轮询比事件省心：目标可能晚一点才渲染出来，
  // 量出来的位置也会跟着布局变（下拉框展开、卡片被撑高）
  React.useEffect(() => {
    let dead = false
    let tries = 0
    let scrolled = false
    let lastScroll = 0
    const tick = () => {
      if (dead) return
      const s = stepRef.current
      if (s.done?.page && pageRef.current === s.done.page) {
        advance()
        return
      }
      if (s.done?.until && s.done.until(snapRef.current)) {
        advance()
        return
      }
      if (!s.target) {
        place(null)
        return
      }
      const el = document.querySelector(s.target) as HTMLElement | null
      const raw = el ? el.getBoundingClientRect() : null
      /**
       * 「找到了」不等于「看得见」：侧边栏折叠起来的分组里那几项还在 DOM 里，
       * 只是 display:none —— 量出来是 0×0。拿它去挖洞就是屏幕左上角一个小黑点，
       * 气泡还会被夹到左上角去。
       */
      const visible = Boolean(raw && raw.width > 0 && raw.height > 0)
      if (!el || !raw || !visible) {
        tries += 1
        setRect((prev) => (prev ? null : prev))
        // 找了 3 秒还没找到：别干等，居中显示并说明情况
        if (tries > 25) {
          setMissing(true)
          place(null)
        }
        return
      }
      setMissing(false)
      /**
       * 把目标留在可视区。
       *
       * 自己滚内容区，别用 scrollIntoView —— 它会把祖先容器一起滚，目标反倒落到
       * 屏幕外（实测目标跑到 y=-56，用户只看见一个指不到东西的气泡）。
       *
       * 而且不能只滚一次：滚完之后页面还会动（配置回显、别的控件抢焦点都会挪内容），
       * 那一下滚动就被抵消了。所以每次都查一下目标是不是整个滚出去了，是就滚回来。
       */
      const box = el.closest('.content') as HTMLElement | null
      if (box) {
        const br = box.getBoundingClientRect()
        const outside = raw.bottom <= br.top + 4 || raw.top >= br.bottom - 4
        if (!scrolled || (outside && Date.now() - lastScroll > 700)) {
          scrolled = true
          lastScroll = Date.now()
          const want = box.scrollTop + (raw.top - br.top) - (br.height - raw.height) / 2
          if (Math.abs(want - box.scrollTop) > 2) {
            box.scrollTo({ top: Math.max(0, want), behavior: 'smooth' })
          }
        }
      } else if (!scrolled) {
        scrolled = true
        el.scrollIntoView({ block: 'center', behavior: 'smooth' })
      }
      const next: Rect = { x: raw.left, y: raw.top, w: raw.width, h: raw.height }
      /** 下拉框：面板从底下铺开，气泡要躲到旁边；面板展开了就别再压暗它 */
      const combo = el.matches('m3e-select, select') ? el : el.querySelector('m3e-select, select')
      if (combo) {
        next.drop = true
        next.open = combo.getAttribute('aria-expanded') === 'true'
      }
      setRect((prev) =>
        prev &&
        Math.abs(prev.x - next.x) < 0.5 &&
        Math.abs(prev.y - next.y) < 0.5 &&
        Math.abs(prev.w - next.w) < 0.5 &&
        Math.abs(prev.h - next.h) < 0.5 &&
        prev.drop === next.drop &&
        prev.open === next.open
          ? prev
          : next,
      )
      place(next)
    }
    tick()
    const timer = window.setInterval(tick, 120)
    return () => {
      dead = true
      window.clearInterval(timer)
    }
  }, [i, advance, place])

  // 「点中目标就算完成」：捕获阶段听，免得被页面自己的处理吞掉
  React.useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const s = stepRef.current
      if (!s.done?.click || !s.target) return
      const el = document.querySelector(s.target)
      if (el && e.target instanceof Node && el.contains(e.target)) advance()
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [advance])

  const arrowStyle: React.CSSProperties =
    pos && (pos.side === 'left' || pos.side === 'right')
      ? { top: pos.arrow - 6 }
      : { left: pos ? pos.arrow - 6 : 0 }

  return createPortal(
    <div className="tour">
      {rect ? (
        <>
          {/* 下拉展开时不压暗：压暗层会盖住浮在下拉框底下的面板，列表灰着还点不准 */}
          {!rect.open && (
            <div
              className="tour__hole"
              style={{ left: rect.x - 4, top: rect.y - 4, width: rect.w + 8, height: rect.h + 8 }}
            />
          )}
          <div
            className="tour__ring"
            style={{ left: rect.x - 4, top: rect.y - 4, width: rect.w + 8, height: rect.h + 8 }}
          />
        </>
      ) : !step.target || missing ? (
        <div className="tour__scrim" />
      ) : null}

      <div
        ref={bubbleRef}
        className={`tour__bubble${pos ? ' is-ready' : ''}${pos?.side === 'center' ? ' is-center' : ''}`}
        role="dialog"
        aria-label={step.title}
        style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: 0 }}
      >
        {pos && pos.side !== 'center' && (
          <span className="tour__arrow" data-side={pos.side} style={arrowStyle} />
        )}
        <div className="tour__meta">
          {i + 1} / {steps.length}
        </div>
        <h3 className="tour__title">{step.title}</h3>
        <div className="tour__text">{step.text}</div>
        {step.waitHint && !missing && <div className="tour__wait">{step.waitHint}</div>}
        {missing && (
          <div className="tour__missing">
            这一步的控件这会儿没找到（可能在别的页面，或还没展开）。可以先跳过。
          </div>
        )}
        <div className="tour__foot">
          <button type="button" className="tour__link" onClick={onFinish}>
            全部跳过
          </button>
          <span style={{ flex: 1 }} />
          {i > 0 && (
            <button type="button" className="tour__link" onClick={back}>
              上一步
            </button>
          )}
          {!isLast && (
            <button type="button" className="tour__link" onClick={advance}>
              跳过这一步
            </button>
          )}
          {step.nextLabel && (
            <Button small onClick={isLast ? onFinish : advance}>
              {step.nextLabel}
            </Button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}

/**
 * 气泡优先贴在哪一侧（按顺序试，第一个放得下的就用它）。
 * 目标在左边就往右放，在右边就往左放；太宽的目标（整块内容）就上下放。
 */
function sideOrder(r: Rect, vw: number, vh: number): Side[] {
  const cx = r.x + r.w / 2
  const cy = r.y + r.h / 2
  if (r.w > vw * 0.55) return cy < vh / 2 ? ['bottom', 'top', 'right', 'left'] : ['top', 'bottom', 'right', 'left']
  if (cx < vw * 0.35) return ['right', 'left', 'bottom', 'top']
  if (cx > vw * 0.65) return ['left', 'right', 'bottom', 'top']
  return cy < vh / 2 ? ['bottom', 'top', 'right', 'left'] : ['top', 'bottom', 'right', 'left']
}

/** 夹回窗口里（别让气泡有一半跑到屏幕外） */
function clampPos(left: number, top: number, vw: number, vh: number, bw: number, bh: number) {
  return {
    left: Math.min(Math.max(MARGIN, left), Math.max(MARGIN, vw - bw - MARGIN)),
    top: Math.min(Math.max(MARGIN, top), Math.max(MARGIN, vh - bh - MARGIN)),
  }
}

/** 两个矩形压在一起的重叠面积 */
function overlapArea(a: Rect, b: Rect) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}
