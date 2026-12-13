'use strict'
/**
 * 桌面浮窗「手动拖拽 + Blender 式合并 / 拆分」的端到端验证。
 *
 * 为什么单开一个脚本：合并是**窗口级**的事 —— 静态断言只能证明代码写了这段，
 * 证明不了「拖到 A 底部之后真的只剩一扇窗、真的没有把窗口拉长、真的继承了 A 的透明度」。
 * 这里在真主进程里真的拖一次：伪造光标（真实光标没法摆）→ 主进程按光标挪窗口 →
 * 松手 → 量窗口的存亡、尺寸、分组和渲染出来的格子。
 *
 * 用法：npm run e2e:float。用临时 userData，绝对不会碰真实配置。
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { app, BrowserWindow, screen } = require('electron')

const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-e2e-float-'))
app.setPath('userData', tmpUserData)
app.commandLine.appendSwitch('no-sandbox')
app.commandLine.appendSwitch('use-gl', 'swiftshader')
app.disableHardwareAcceleration()
process.env.CP_PROD = '1'
process.env.CP_E2E = '1'
// 绝不占 12450：用户可能正开着真实例直播
process.env.CP_OVERLAY_PORT = String(20000 + Math.floor(Math.random() * 20000))

let pass = 0
let fail = 0
function ok(label, cond, extra) {
  if (cond) {
    pass++
    console.log('  PASS  ' + label)
  } else {
    fail++
    console.log('  FAIL  ' + label + (extra === undefined ? '' : '  → ' + JSON.stringify(extra)))
  }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(fn, ms = 8000) {
  const t0 = Date.now()
  for (;;) {
    try {
      const v = await fn()
      if (v) return v
    } catch {
      /* 还没好，继续等 */
    }
    if (Date.now() - t0 > ms) return null
    await wait(120)
  }
}

require(path.join(__dirname, '..', 'electron', 'main.cjs'))

const isFloat = (w) => !w.isDestroyed() && /[?&]float=/.test(w.webContents.getURL())
const floats = () => BrowserWindow.getAllWindows().filter(isFloat)
const mainWindow = () => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && !isFloat(w)) || null
const js = (w, code) => w.webContents.executeJavaScript(code)

async function ready(w) {
  return Boolean(
    await waitFor(async () => {
      if (!w || w.isDestroyed()) return null
      return js(w, 'document.readyState === "complete" && !!window.chatsparty')
    }, 12000),
  )
}

/** 这扇窗里现在有哪几格（问渲染层要布局树 —— 跟界面摆出来的是同一份） */
async function panelsOf(w) {
  const info = await js(w, 'window.chatsparty.float.layout()')
  return info && Array.isArray(info.panels) ? info.panels : []
}

async function winOfPanel(panel) {
  for (const w of floats()) {
    try {
      if ((await panelsOf(w)).includes(panel)) return w
    } catch {
      /* 这扇窗正在换页 */
    }
  }
  return null
}

const DOM_PROBE = [
  'JSON.stringify({',
  '  panes: document.querySelectorAll(".float-pane").length,',
  '  grips: document.querySelectorAll(".float-pane__grip").length,',
  '  dots: document.querySelectorAll(".float-pane__grip.is-dot").length,',
  '  sashes: document.querySelectorAll(".dv-sash").length,',
  '  v: document.querySelectorAll(".dv-split-view-container.dv-vertical").length,',
  '  h: document.querySelectorAll(".dv-split-view-container.dv-horizontal").length,',
  '  overlays: document.querySelectorAll(".dv-render-overlay").length,',
  '  inView: [...document.querySelectorAll(".float-pane")].every((el) => !!el.closest(".dv-view")),',
  '  headers: [...document.querySelectorAll(".dv-tabs-and-actions-container")].map((el) => el.offsetHeight),',
  '})',
].join('\n')

const GRIP_PROBE = [
  '(() => {',
  '  const g = document.querySelector(".float-pane__grip")',
  '  if (!g) return null',
  '  const cs = getComputedStyle(g)',
  '  const pill = getComputedStyle(g, "::before")',
  '  const r = g.getBoundingClientRect()',
  '  return JSON.stringify({',
  '    cursor: cs.cursor,',
  '    region: cs.getPropertyValue("-webkit-app-region"),',
  '    top: r.top,',
  '    height: cs.height,',
  '    pillW: pill.width,',
  '    pillH: pill.height,',
  '    pillBg: pill.backgroundColor,',
  '  })',
  '})()',
].join('\n')

/** 落点预览 —— 按窗口尺寸折成比例（窗口自身有 zoom，CSS 像素不是窗口 DIP） */
const DOCK_PROBE = [
  '(() => {',
  '  const el = document.querySelector(".float-dock")',
  '  if (!el) return null',
  '  const r = el.getBoundingClientRect()',
  '  const label = document.querySelector(".float-dock__label")',
  '  return JSON.stringify({',
  '    opacity: Number(getComputedStyle(el).opacity),',
  '    x: r.x / window.innerWidth,',
  '    y: r.y / window.innerHeight,',
  '    w: r.width / window.innerWidth,',
  '    h: r.height / window.innerHeight,',
  '    label: label ? label.textContent : null,',
  '  })',
  '})()',
].join('\n')

/** 某一格的矩形 + 窗口尺寸：量「拉大拉小时底部 UI 抖不抖」 */
const RECT_PROBE = [
  '((sel) => {',
  '  const el = document.querySelector(sel)',
  '  if (!el) return null',
  '  const r = el.getBoundingClientRect()',
  '  return JSON.stringify({ bottom: window.innerHeight - r.bottom, h: r.height })',
  '})',
].join('\n')

const PANES_PROBE = [
  '(() => {',
  '  const panes = [...document.querySelectorAll(".float-pane")].map((el) => {',
  '    const r = el.getBoundingClientRect()',
  '    return { x: r.x, y: r.y, w: r.width, h: r.height }',
  '  })',
  '  const gaps = [...document.querySelectorAll(".dv-sash")].map((el) => {',
  '    const r = el.getBoundingClientRect()',
  '    return { w: r.width, h: r.height }',
  '  })',
  '  const sp = document.querySelector(".dv-shell")',
  '  const sr = sp ? sp.getBoundingClientRect() : null',
  '  return JSON.stringify({',
  '    panes,',
  '    gaps,',
  '    dpr: window.devicePixelRatio,',
  '    split: sr ? { x: sr.x, y: sr.y, w: sr.width, h: sr.height } : null,',
  '    innerH: window.innerHeight,',
  '    innerW: window.innerWidth,',
  '  })',
  '})()',
].join('\n')

async function dom(w) {
  return JSON.parse(await js(w, DOM_PROBE))
}
async function grip(w) {
  const raw = await js(w, GRIP_PROBE)
  return raw ? JSON.parse(raw) : null
}
async function dockPreview(w) {
  const raw = await js(w, DOCK_PROBE)
  return raw ? JSON.parse(raw) : null
}
async function rectOf(w, sel) {
  const raw = await js(w, RECT_PROBE + '(' + JSON.stringify(sel) + ')')
  return raw ? JSON.parse(raw) : null
}
async function panes(w) {
  return JSON.parse(await js(w, PANES_PROBE))
}

/** 两格是不是上下叠着 —— dockview 的容器 class 数不可靠（外壳会多包几层），只能量格子 */
const isStacked = (d) =>
  d.panes.length === 2 &&
  d.panes.every((p) => Math.abs(p.x - d.panes[0].x) < 1 && Math.abs(p.w - d.panes[0].w) < 1) &&
  Math.max(d.panes[0].y, d.panes[1].y) >= Math.min(d.panes[0].y + d.panes[0].h, d.panes[1].y + d.panes[1].h) - 1
/** 两格是不是左右并排 */
const isSideBySide = (d) =>
  d.panes.length === 2 &&
  d.panes.every((p) => Math.abs(p.y - d.panes[0].y) < 1 && Math.abs(p.h - d.panes[0].h) < 1) &&
  Math.max(d.panes[0].x, d.panes[1].x) >= Math.min(d.panes[0].x + d.panes[0].w, d.panes[1].x + d.panes[1].w) - 1
/** 横着的接缝（分开上下两格）/ 竖着的接缝（分开左右两格）各几条 */
const hSashes = (d) => d.gaps.filter((s) => s.w > s.h).length
const vSashes = (d) => d.gaps.filter((s) => s.h > s.w).length

async function openFloat(panel) {
  await js(mainWindow(), 'window.chatsparty.float.open(' + JSON.stringify(panel) + ')')
  return waitFor(async () => {
    const c = await winOfPanel(panel)
    return c && (await ready(c)) ? c : null
  }, 25000)
}

/** 按住抓手开始拖（伪造光标：真实光标的位置没法摆） */
const dragStart = (w, panel, at) =>
  js(w, 'window.chatsparty.float.dragStart(' + JSON.stringify(panel) + ', ' + JSON.stringify(at) + ')')
/** 松手从**主窗口**发：被并掉的那扇窗会在这次调用里被销毁，等它的回执永远等不到 */
const dragEnd = () => js(mainWindow(), 'window.chatsparty.float.dragEnd()')

async function place(w, b) {
  w.setBounds(b)
  await wait(220)
  w.setBounds(b) // 有些机器上第一次会被系统挪一下
  await wait(160)
}

async function main() {
  let hook = null
  for (let i = 0; i < 150; i++) {
    if (global.__cpE2E) {
      hook = global.__cpE2E
      break
    }
    await wait(200)
  }
  if (!hook) throw new Error('CP_E2E 测试钩子没挂上，检查 main.cjs 的 CP_E2E 分支')
  const mw = await waitFor(() => mainWindow(), 15000)
  ok('主界面开着', Boolean(mw))
  const area = screen.getPrimaryDisplay().workArea
  const F = hook.floats()

  console.log('[1] 开两扇浮窗，各就各位')
  const A = await openFloat('danmaku')
  const B = await openFloat('viewers')
  ok('弹幕浮窗开起来了', Boolean(A))
  ok('观众浮窗开起来了', Boolean(B))
  if (!A || !B) return
  await place(A, { x: area.x + 200, y: area.y + 100, width: 400, height: 600 })
  await place(B, { x: area.x + 700, y: area.y + 100, width: 300, height: 500 })
  ok('两扇窗各自一格', (await dom(A)).panes === 1 && (await dom(B)).panes === 1)

  console.log('[2] 每一格顶上有一条看得见的抓手，且不是系统拖拽区')
  const g = await grip(A)
  ok('抓手在手（cursor: grab）', Boolean(g) && g.cursor === 'grab', g)
  ok('抓手贴在这一格的顶上', Boolean(g) && Math.abs(g.top) < 1 && g.height === '20px', g)
  ok(
    '抓手中间有一颗看得见的小横条',
    Boolean(g) && g.pillW === '36px' && g.pillH === '4px' && g.pillBg !== 'rgba(0, 0, 0, 0)',
    g,
  )
  ok('没把窗口交给系统拖（那会招来 Win11 分屏 / 全屏）', Boolean(g) && (g.region === 'none' || g.region === ''), g)

  console.log('[3] 拉大拉小：底部的发送条不许抖')
  const rows = []
  for (let h = 600; h >= 420; h -= 6) {
    A.setBounds({ x: A.getBounds().x, y: A.getBounds().y, width: 400, height: h })
    await wait(60)
    rows.push({ h, r: await rectOf(A, '.float-composer') })
  }
  ok('发送条始终贴着窗口底边', rows.every((x) => x.r && Math.abs(x.r.bottom) < 1), rows.filter((x) => !x.r || Math.abs(x.r.bottom) >= 1))
  ok(
    '发送条的高度一次都没变过（没有随窗口高度来回跳）',
    new Set(rows.map((x) => x.r && x.r.h)).size === 1,
    [...new Set(rows.map((x) => x.r && x.r.h))],
  )
  await place(A, { x: area.x + 200, y: area.y + 100, width: 400, height: 600 })

  console.log('[4] 先把宿主的透明度 / 字号调掉，合并后要继承')
  await js(A, 'window.chatsparty.float.set("danmaku", { opacity: 0.5, scale: 120 })')
  // 被并进来的那一格自己先有一套不一样的旋钮 —— 合并后要跟宿主，拆出去要还回来
  await js(B, 'window.chatsparty.float.set("viewers", { opacity: 0.8, scale: 150 })')
  await wait(900) // 落盘攒 400ms
  ok(
    '观众浮窗自己先调成了另一套',
    Math.abs(B.getOpacity() - Math.pow(0.8, 0.55)) < 0.02 && Math.abs(B.webContents.getZoomFactor() - 1.5) < 0.01,
    { o: B.getOpacity(), z: B.webContents.getZoomFactor() },
  )
  ok('宿主的透明度落到窗口上了', Math.abs(A.getOpacity() - Math.pow(0.5, 0.55)) < 0.02, A.getOpacity())
  ok('宿主的字号落到窗口上了', Math.abs(A.webContents.getZoomFactor() - 1.2) < 0.01, A.webContents.getZoomFactor())

  console.log('[5] 落在正中间 = 路过，不合并')
  const ab0 = A.getBounds()
  await dragStart(B, 'viewers', { x: ab0.x + Math.round(ab0.width / 2), y: ab0.y + Math.round(ab0.height / 2) })
  await wait(320)
  const p0 = await dockPreview(A)
  ok('正中间不亮落点预览', !p0 || p0.opacity < 0.05, p0)
  await dragEnd()
  await wait(320)
  ok('两扇窗都还在', floats().length === 2, floats().length)

  console.log('[6] 拖到屏幕顶上再松手：不变全屏、不弹分屏')
  await dragStart(B, 'viewers', { x: area.x + Math.round(area.width / 2), y: area.y + 2 })
  await wait(320)
  await dragEnd()
  await wait(320)
  ok('没有变成全屏 / 最大化', !B.isMaximized() && !B.isFullScreen())
  const bb0 = B.getBounds()
  ok('窗口尺寸没被系统改掉', bb0.width === 300 && bb0.height === 500, bb0)
  ok('两扇窗都还在（屏幕顶上不是落点）', floats().length === 2, floats().length)

  console.log('[7] 拖到 A 底部 → 上下合并，与 A 等宽，且**不拉长**')
  await js(A, 'document.querySelector(".float-pane").dataset.mark = "keep"')
  const ab = A.getBounds()
  await dragStart(B, 'viewers', { x: ab.x + Math.round(ab.width * 0.5), y: ab.y + Math.round(ab.height * 0.9) })
  await wait(340)
  const p1 = await dockPreview(A)
  ok('A 亮起了落点预览', Boolean(p1) && p1.opacity > 0.9, p1)
  ok('预览写着「并到…下方」', Boolean(p1) && /下方/.test(p1.label || ''), p1 && p1.label)
  ok('预览画的是下半格', Boolean(p1) && Math.abs(p1.y - 0.5) < 0.08 && Math.abs(p1.h - 0.5) < 0.08, p1)
  await dragEnd()
  await wait(500)
  const left = floats()
  ok('只剩一扇窗（被拖的那扇并进去了）', left.length === 1, left.length)
  const M = left[0]
  ok('留下的正是宿主那一扇', M === A)
  ok('这扇窗里有两格', JSON.stringify(await panelsOf(M)) === JSON.stringify(['danmaku', 'viewers']), await panelsOf(M))
  const mb = M.getBounds()
  ok('与宿主等宽', mb.width === ab.width, { got: mb.width, want: ab.width })
  ok('高度没被拉长（还是宿主原来那么高）', mb.height === ab.height, { got: mb.height, want: ab.height })
  const d2 = await dom(M)
  const g2 = await panes(M)
  ok(
    '渲染层摆出两格 + 一条上下分叉（接缝是 dockview 的 sash）',
    d2.panes === 2 && d2.grips === 2 && isStacked(g2) && d2.sashes === 1 && d2.inView && d2.overlays === 0,
    { d2, panes: g2.panes },
  )
  ok('标签栏全隐藏（内容铺满整格）', d2.headers.every((h) => h === 0), d2.headers)
  ok('只有宿主那一格是长条抓手，另一格是圆点', d2.dots === 1, d2)
  ok(
    '合并只是重摆布局，宿主那一格的面板没被卸载（标记还在）',
    (await js(M, 'document.querySelectorAll(".float-pane[data-mark=keep]").length')) === 1,
  )
  const cfg = hook.store.get().float.panels
  ok('被并进来的那一格继承了宿主的透明度', Math.abs(Number(cfg.viewers.opacity) - 0.5) < 0.001, cfg.viewers)
  ok('被并进来的那一格继承了宿主的字号', cfg.viewers.scale === 120, cfg.viewers)
  ok('整扇窗的透明度还是宿主的', Math.abs(M.getOpacity() - Math.pow(0.5, 0.55)) < 0.02, M.getOpacity())
  const groups = hook.store.get().float.groups
  ok('合并窗记进了 float.groups', Array.isArray(groups) && groups.length === 1, groups)
  ok(
    '合并前各格自己的透明度 / 字号记进了 float.groups[].before（拆出去要还原）',
    Boolean(groups[0]?.before?.viewers) &&
      Math.abs(Number(groups[0].before.viewers.opacity) - 0.8) < 0.001 &&
      groups[0].before.viewers.scale === 150,
    groups[0]?.before,
  )

  console.log('[8] 合并窗拉大拉小：格子边界不许抖（量的是设备像素 —— 字号 120% 时 1px = 1.2px）')
  const mrows = []
  for (let h = 600; h >= 420; h -= 4) {
    M.setBounds({ x: M.getBounds().x, y: M.getBounds().y, width: 400, height: h })
    await wait(60)
    // 等两帧：dockview 是收到 resize 之后才重排的（ResizeObserver 回调里改内联样式），
    // 量早了会量到上一档的格子 —— 那不是布局错，是量早了
    await js(M, 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))')
    mrows.push({ h, d: await panes(M) })
  }
  // CSS 像素 → 设备像素。窗口字号是 zoom，「整不整」必须按设备像素算
  const dev = (v, d) => v * d.dpr
  // 布局本身只精确到 1/64 个设备像素，留出这个余量
  const whole = (v) => Math.abs(v - Math.round(v)) < 0.08
  // 窗口本身不是整设备像素的那一档（显示器缩放是 1.1 这类）没法要求整像素，跳过
  const wholeRows = mrows.filter((x) => x.d.split && whole(dev(x.d.split.h, x.d)) && whole(dev(x.d.split.w, x.d)))
  ok('这扇窗的字号确实不是 100%（否则量不出设备像素这回事）', mrows.every((x) => x.d.dpr > 1.1), mrows[0].d.dpr)
  ok('够多档高度是整设备像素的容器（不然整像素断言没意义）', wholeRows.length >= 8, wholeRows.length)
  ok(
    '分叉中间那条接缝约 4 个 CSS 像素（dockview 自己摆，我们只吸附格子）',
    wholeRows.every((x) => x.d.gaps.length === 1 && Math.abs(x.d.gaps[0].h - 4) < 1),
    wholeRows.map((x) => +dev(x.d.gaps[0].h, x.d).toFixed(3)),
  )
  ok(
    '每一格的高度都落在整设备像素上（没有半像素高度）',
    wholeRows.every((x) => x.d.panes.every((p) => whole(dev(p.h, x.d)))),
    wholeRows.map((x) => x.d.panes.map((p) => +dev(p.h, x.d).toFixed(3))),
  )
  ok(
    '每一格的上边也落在整设备像素上（后一半跟着缝走，自然也是整的）',
    wholeRows.every((x) => x.d.panes.every((p) => whole(dev(p.y, x.d)))),
    wholeRows.map((x) => x.d.panes.map((p) => +dev(p.y, x.d).toFixed(3))),
  )
  ok(
    '上下两格一样高（缝两边各扣一半，差不超过 1 个设备像素）',
    wholeRows.every((x) => Math.abs(dev(x.d.panes[0].h, x.d) - dev(x.d.panes[1].h, x.d)) <= 1.1),
    wholeRows.map((x) => x.d.panes.map((p) => Math.round(dev(p.h, x.d)))),
  )
  ok(
    '最底下那一格始终贴着分叉底边（= 窗口底边）',
    wholeRows.every((x) => {
      if (!x.d.split) return false
      const bottom = Math.max(...x.d.panes.map((p) => p.y + p.h))
      return Math.abs(dev(x.d.split.y + x.d.split.h - bottom, x.d)) < 0.08
    }),
    wholeRows.map((x) => {
      if (!x.d.split) return null
      const bottom = Math.max(...x.d.panes.map((p) => p.y + p.h))
      return +dev(x.d.split.y + x.d.split.h - bottom, x.d).toFixed(3)
    }),
  )
  await place(M, { x: area.x + 200, y: area.y + 100, width: 400, height: 600 })

  console.log('[9] 合并窗里拖宿主那一格 = 整扇窗一起动（不拆）')
  const b0 = M.getBounds()
  const at0 = { x: b0.x + 60, y: b0.y + 60 }
  await dragStart(M, 'danmaku', at0)
  await wait(150)
  ok(
    '拖动中没有把宿主那一格拆出去',
    F.groups.length === 1 && F.groups[0].panels.length === 2,
    F.groups.map((x) => x.panels),
  )
  // 拖动途中改伪造光标的位置：窗口得跟着走，两格得还在同一扇窗里
  if (F.drag) F.drag.at = { x: at0.x + 120, y: at0.y + 90 }
  await wait(220)
  const b1 = M.getBounds()
  ok(
    '整扇窗跟着光标走了',
    b1.x === b0.x + 120 && b1.y === b0.y + 90,
    { got: [b1.x, b1.y], want: [b0.x + 120, b0.y + 90] },
  )
  ok('两格还在同一扇窗里', F.groups.length === 1 && F.groups[0].panels.length === 2, F.groups.map((x) => x.panels))
  await dragEnd()
  await wait(320)
  ok('松手后还是一扇窗两格', floats().length === 1 && (await panelsOf(M)).length === 2, await panelsOf(M))

  console.log('[10] 拖合并窗里**别的**一格 → 拆回独立窗口')
  await dragStart(M, 'viewers', { x: area.x + 30, y: area.y + 30 })
  await wait(500)
  await dragEnd()
  await wait(400)
  ok('拆完又是两扇窗', floats().length === 2, floats().length)
  const V = await winOfPanel('viewers')
  const D = await winOfPanel('danmaku')
  ok('观众那一格独立成窗', Boolean(V) && Boolean(D) && V !== D)
  ok('宿主窗里只剩一格', Boolean(D) && JSON.stringify(await panelsOf(D)) === JSON.stringify(['danmaku']))
  ok('宿主窗的渲染层也回到一格', Boolean(D) && (await dom(D)).panes === 1)
  const cfg2 = hook.store.get().float.panels
  ok('拆出来的那一格回到合并前的透明度', Math.abs(Number(cfg2.viewers.opacity) - 0.8) < 0.001, cfg2.viewers)
  ok('拆出来的那一格回到合并前的字号', cfg2.viewers.scale === 150, cfg2.viewers)
  ok(
    '拆出来的那扇窗真按还原后的值显示',
    Boolean(V) && Math.abs(V.getOpacity() - Math.pow(0.8, 0.55)) < 0.02 && Math.abs(V.webContents.getZoomFactor() - 1.5) < 0.01,
    { o: V && V.getOpacity(), z: V && V.webContents.getZoomFactor() },
  )
  ok('宿主那一格没被这次还原改动', Math.abs(Number(cfg2.danmaku.opacity) - 0.5) < 0.001 && cfg2.danmaku.scale === 120, cfg2.danmaku)
  ok('拆完只剩单格窗，float.groups 里不再留着它的还原值', (hook.store.get().float.groups || []).length === 0, hook.store.get().float.groups)

  console.log('[11] 拖到侧边 → 左右合并，高度不变、宽度不拉长')
  await place(D, { x: area.x + 200, y: area.y + 100, width: 700, height: 600 })
  await place(V, { x: area.x + 1000, y: area.y + 100, width: 300, height: 500 })
  const db = D.getBounds()
  await dragStart(V, 'viewers', { x: db.x + Math.round(db.width * 0.9), y: db.y + Math.round(db.height * 0.5) })
  await wait(340)
  const p2 = await dockPreview(D)
  ok('预览写着「并到…右侧」', Boolean(p2) && /右侧/.test(p2.label || ''), p2 && p2.label)
  ok('预览画的是右半格', Boolean(p2) && Math.abs(p2.x - 0.5) < 0.08 && Math.abs(p2.w - 0.5) < 0.08, p2)
  await dragEnd()
  await wait(500)
  ok('又并成一扇窗', floats().length === 1, floats().length)
  const M2 = floats()[0]
  const m2 = M2.getBounds()
  ok('窗口没有被拉长（还是宿主原来的尺寸）', m2.width === db.width && m2.height === db.height, { got: [m2.width, m2.height], want: [db.width, db.height] })
  const d3 = await dom(M2)
  const g3 = await panes(M2)
  ok('渲染层摆出左右分叉', d3.panes === 2 && d3.sashes === 1 && isSideBySide(g3), { d3, panes: g3.panes })

  console.log('[12] 拖到「左右合并的浮窗」底部正中间 → 左上 / 右上 / 底部三格')
  const G = await openFloat('gifts')
  ok('礼物浮窗开起来了', Boolean(G))
  if (G) {
    const gx = Math.min(area.x + 950, area.x + area.width - 320)
    await place(G, { x: gx, y: area.y + 100, width: 300, height: 400 })
    const m2b = M2.getBounds()
    await dragStart(G, 'gifts', { x: m2b.x + Math.round(m2b.width * 0.5), y: m2b.y + Math.round(m2b.height * 0.9) })
    await wait(340)
    const p3 = await dockPreview(M2)
    ok('预览写着「并到整窗下方」', Boolean(p3) && /整窗下方/.test(p3.label || ''), p3 && p3.label)
    await dragEnd()
    await wait(500)
    ok(
      '三格都在一扇窗里',
      floats().length === 1 && JSON.stringify(await panelsOf(M2)) === JSON.stringify(['danmaku', 'viewers', 'gifts']),
      await panelsOf(M2),
    )
    const m3 = M2.getBounds()
    ok('三格也没有把窗口拉长', m3.width === m2b.width && m3.height === m2b.height, { got: [m3.width, m3.height], want: [m2b.width, m2b.height] })
    const d4 = await dom(M2)
    const g4 = await panes(M2)
    ok(
      '渲染层摆出三格（一个左右分叉 + 一个上下分叉，两条接缝）',
      d4.panes === 3 && d4.grips === 3 && d4.sashes === 2 && d4.inView && d4.overlays === 0 && hSashes(g4) === 1 && vSashes(g4) === 1,
      { d4, gaps: g4.gaps },
    )
    const wholeAt = (v, dpr) => Math.abs(v * dpr - Math.round(v * dpr)) < 0.08
    ok(
      '三格的每一条边都落在整设备像素上（嵌套分叉也一样）',
      g4.panes.every((p) => wholeAt(p.x, g4.dpr) && wholeAt(p.y, g4.dpr) && wholeAt(p.w, g4.dpr) && wholeAt(p.h, g4.dpr)),
      g4.panes.map((p) => [+(p.x * g4.dpr).toFixed(2), +(p.y * g4.dpr).toFixed(2), +(p.w * g4.dpr).toFixed(2), +(p.h * g4.dpr).toFixed(2)]),
    )
    const gs = hook.store.get().float.groups
    ok(
      '三格的布局记进了 float.groups',
      Array.isArray(gs) && gs.length === 1 && JSON.stringify(gs[0].layout).indexOf('gifts') >= 0,
      gs,
    )

    console.log('[13] 合并窗里收起一格：剩下的接着用同一扇窗')
    await js(mw, 'window.chatsparty.float.close("gifts")')
    await wait(500)
    ok('还是同一扇窗', floats().length === 1 && floats()[0] === M2)
    ok('剩下两格', JSON.stringify(await panelsOf(M2)) === JSON.stringify(['danmaku', 'viewers']), await panelsOf(M2))
    ok('渲染层也回到两格', (await dom(M2)).panes === 2, await dom(M2))
  }

  console.log('[14] 接缝能拖：拖完比例落盘，主进程只收同结构的树')
  const g0 = await panes(M2)
  const sashList = JSON.parse(
    await js(
      M2,
      'JSON.stringify([...document.querySelectorAll(".dv-sash")].map((el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height] }))',
    ),
  )
  ok('这扇窗里有接缝可拖', sashList.length >= 1, sashList.length)
  const ratiosOf = (n, out = []) => {
    if (!n || n.t !== 'split') return out
    out.push(n.r)
    ratiosOf(n.a, out)
    ratiosOf(n.b, out)
    return out
  }
  const before = ratiosOf(hook.store.get().float.groups?.[0]?.layout)
  // sendInputEvent 的坐标是窗口 DIP，getBoundingClientRect 是 CSS 像素（窗口自身有 zoom）
  const zoom = M2.webContents.getZoomFactor()
  const s0 = sashList[0]
  const sx = Math.round((s0[0] + s0[2] / 2) * zoom)
  const sy = Math.round((s0[1] + s0[3] / 2) * zoom)
  // 横着的接缝分开上下两格 → 竖着拖；竖着的接缝分开左右两格 → 横着拖
  const along = s0[2] > s0[3] ? { dx: 0, dy: -1 } : { dx: -1, dy: 0 }
  const at = (i) => ({ x: sx + along.dx * i * 10, y: sy + along.dy * i * 10 })
  M2.webContents.sendInputEvent({ type: 'mouseDown', x: sx, y: sy, button: 'left', clickCount: 1 })
  await wait(80)
  for (let i = 1; i <= 8; i++) {
    M2.webContents.sendInputEvent({ type: 'mouseMove', x: at(i).x, y: at(i).y, button: 'left' })
    await wait(30)
  }
  M2.webContents.sendInputEvent({ type: 'mouseUp', x: at(8).x, y: at(8).y, button: 'left', clickCount: 1 })
  await wait(700)
  const g1 = await panes(M2)
  ok(
    '拖接缝之后真的有格子变了尺寸',
    g1.panes.some((p, i) => Math.abs(p.h - g0.panes[i].h) > 8 || Math.abs(p.w - g0.panes[i].w) > 8),
    { before: g0.panes.map((p) => [Math.round(p.w), Math.round(p.h)]), after: g1.panes.map((p) => [Math.round(p.w), Math.round(p.h)]) },
  )
  const after = ratiosOf(hook.store.get().float.groups?.[0]?.layout)
  ok(
    '新比例落进了 float.groups（关掉再开还在）',
    after.length === before.length && after.length >= 1 && after.some((r, i) => Math.abs(r - before[i]) > 0.02),
    { before, after },
  )
  ok(
    '主进程只收「面板集合没变」的树（换一格就拒绝）',
    (await js(M2, 'window.chatsparty.float.setLayout({ t: "leaf", p: "music" })')).ok === false,
  )

  console.log('[15] 全部收起')
  for (const p of ['danmaku', 'viewers', 'gifts', 'music']) {
    try {
      await js(mw, 'window.chatsparty.float.close(' + JSON.stringify(p) + ')')
    } catch {
      /* 已经没了 */
    }
    await wait(200)
  }
  ok('浮窗全收了', floats().length === 0, floats().length)
}

main()
  .then(async () => {
    console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败')
    // pipe 出去的 stdout 是异步的，直接 app.exit 会把最后几行吞掉 —— 先等它被读走
    await wait(200)
    app.exit(fail ? 1 : 0)
  })
  .catch((e) => {
    console.error('\n脚本异常：', e && e.stack ? e.stack : e)
    app.exit(1)
  })
