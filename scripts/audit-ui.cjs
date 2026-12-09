'use strict'
/**
 * 界面自检：重叠 + 裁切 + 溢出 + 动效是否合 M3E。
 *
 * 为什么要单独写一个：这两类问题都不报错。
 *   - 重叠：两个元素压在一起，只有把窗口拉到那个尺寸才看得见；
 *   - 动效：M3E 要求「位移/尺寸用带过冲的 spatial 弹簧，颜色/透明度用不带过冲的 effects 弹簧」，
 *     写错了界面照样能跑，只是悬停时颜色会「冲过头再弹回来」。
 *
 * 量法（都在真渲染进程里）：
 *   1. 重叠：带文字的叶子 / 控件两两求交。行内元素按**每一行**的盒子算（跨行不算重叠），
 *      并且先用祖先的 overflow 框裁一遍（滚出容器的那部分不算重叠）。
 *   2. 裁切 / 溢出：内容比盒子大、又没有滚动；子元素顶出父元素的内边距框。
 *   3. 动效：读每个交互元素的计算样式，和样式表里的 :hover / :active / :focus-visible 对一遍，
 *      再按「属性类别 × 缓动类别」判 M3E。
 *
 * 用法（项目根目录）：
 *   npm run audit                  # 1440x900 全页面
 *   npm run audit -- --size 1180x780
 *   npm run audit -- voice obs     # 只查指定页面
 *   npm run audit -- --shell        # 连顶栏、导航栏一起查（默认只看内容区）
 *   npm run audit -- --float        # 顺手查四个桌面浮窗
 *   npm run audit -- --overlay      # 顺手查 OBS 叠加层（1920x1080 与 1280x720）
 *   npm run audit -- --sizes 1920x1080,1440x900,1180x780,1024x720,960x640   # 响应式扫描
 *
 * 完整结果写到 .shots/audit-<宽>x<高>.json。
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { app, BrowserWindow } = require('electron')

const argv = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}
const ONLY = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--size' && argv[i - 1] !== '--sizes')
const [W, H] = opt('--size', '1440x900').split('x').map(Number)
const SIZES = opt('--sizes', '')
  ? opt('--sizes', '').split(',').map((s) => s.split('x').map(Number))
  : [[W, H]]
const SHELL = argv.includes('--shell')
const FLOAT = argv.includes('--float')
const OVERLAY = argv.includes('--overlay')
const OUT = path.join(__dirname, '..', '.shots')

const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-audit-'))
app.setPath('userData', tmpUserData)
app.commandLine.appendSwitch('no-sandbox')
app.commandLine.appendSwitch('use-gl', 'swiftshader')
process.env.CP_PROD = '1'
process.env.CP_E2E = '1'
process.env.CP_OVERLAY_PORT = String(20000 + Math.floor(Math.random() * 20000))

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await wait(150)
  }
  return null
}

require(path.join(__dirname, '..', 'electron', 'main.cjs'))

const PAGES = ['connect', 'danmaku', 'music', 'voice', 'voices', 'theme', 'obs', 'float', 'about']

const FAKE_EVENTS = [
  { type: 'danmaku', uid: 10001, username: '夜航的鲸', content: '主播晚上好！今天也是准点蹲到了' },
  { type: 'danmaku', uid: 10002, username: '阿橘不加班', content: '点歌 晴天', medal: { name: '鲸鱼', level: 12 } },
  { type: 'enter', uid: 10003, username: '路过的风', content: '' },
  { type: 'danmaku', uid: 10004, username: '半糖去冰', content: '这个新界面好看多了', medal: { name: '鲸鱼', level: 3 }, isAdmin: true },
  { type: 'gift', uid: 10005, username: 'wowow_233', giftName: '人气票', count: 1, price: 1 },
  { type: 'superchat', uid: 10007, username: '打赏的老板', content: '辛苦主播，晚饭吃了吗', price: 30 },
  { type: 'guard', uid: 10009, username: '新舰长', guardName: '舰长', price: 198 },
  { type: 'danmaku', uid: 10012, username: '名字特别长的观众甲乙丙丁', content: '测试一下很长的名字会不会把这一行撑破', medal: { name: '鲸鱼', level: 8 } },
]

/**
 * 页面里的自检。整个函数体会被 toString() 送进渲染进程执行，
 * 所以**不能引用外层任何变量**。
 */
function pageAudit(opts) {
  const o = opts || {}
  const out = { overlaps: [], clipped: [], overflow: [], hscroll: 0, motion: [], tokens: {} }
  // --shell：连顶栏、导航栏一起查（默认只看内容区）
  const root = o.shell ? document.body : document.querySelector('.content') || document.body

  const describe = (el) => {
    const cls = typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean).slice(0, 3).join('.') : ''
    return el.tagName.toLowerCase() + (cls ? '.' + cls : '')
  }
  const textOf = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 18)
  const vis = (el) => {
    const cs = getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden') return false
    if (Number(cs.opacity) === 0) return false
    const r = el.getBoundingClientRect()
    return r.width > 1 && r.height > 1
  }
  const all = [...root.querySelectorAll('*')].filter(vis)

  /** 元素真正**画得出来**的盒子：行内按行拆，再被祖先的 overflow 框裁一遍 */
  const clipBox = (rect, el) => {
    const box = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
    let p = el.parentElement
    while (p) {
      const cs = getComputedStyle(p)
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
        const pr = p.getBoundingClientRect()
        box.left = Math.max(box.left, pr.left)
        box.top = Math.max(box.top, pr.top)
        box.right = Math.min(box.right, pr.right)
        box.bottom = Math.min(box.bottom, pr.bottom)
      }
      p = p.parentElement
    }
    return box
  }
  const boxesOf = (el) => {
    const cs = getComputedStyle(el)
    const raw = cs.display === 'inline' ? [...el.getClientRects()] : [el.getBoundingClientRect()]
    return raw
      .map((r) => clipBox(r, el))
      .filter((b) => b.right - b.left > 1 && b.bottom - b.top > 1)
  }

  /* ---------- 1. 重叠 ---------- */
  const hasOwnText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
  const isControl = (el) => ['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'A'].includes(el.tagName)
  /** 这些压在一起是设计如此，不报 */
  const intentional = (el) =>
    !!el.closest('.field') || // 浮动标签本来就盖在输入框上
    !!el.closest('.snackbar') ||
    el.classList.contains('float-bar') ||
    el.classList.contains('icon-btn__dot') ||
    el.classList.contains('swatch')

  const cands = all.filter((el) => (hasOwnText(el) || isControl(el)) && !intentional(el))
  const boxes = new Map()
  for (const el of cands) boxes.set(el, boxesOf(el))

  for (let i = 0; i < cands.length; i++) {
    for (let j = i + 1; j < cands.length; j++) {
      const a = cands[i]
      const b = cands[j]
      if (a.contains(b) || b.contains(a)) continue
      if (intentional(b)) continue
      let best = null
      for (const ra of boxes.get(a)) {
        for (const rb of boxes.get(b)) {
          const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left)
          const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top)
          if (w <= 1 || h <= 1) continue
          const area = w * h
          if (!best || area > best.area) {
            best = { area, w, h, x: Math.max(ra.left, rb.left), y: Math.max(ra.top, rb.top) }
          }
        }
      }
      if (!best) continue
      const aArea = boxes.get(a).reduce((s, r) => s + (r.right - r.left) * (r.bottom - r.top), 0)
      const bArea = boxes.get(b).reduce((s, r) => s + (r.right - r.left) * (r.bottom - r.top), 0)
      const minArea = Math.min(aArea, bArea)
      if (best.area < 8 || best.area / minArea < 0.1) continue
      const posA = getComputedStyle(a).position
      const posB = getComputedStyle(b).position
      out.overlaps.push({
        a: describe(a) + '「' + textOf(a) + '」',
        b: describe(b) + '「' + textOf(b) + '」',
        area: Math.round(best.area),
        pct: Math.round((best.area / minArea) * 100),
        at: Math.round(best.x) + ',' + Math.round(best.y),
        layer: posA === 'absolute' || posA === 'fixed' || posB === 'absolute' || posB === 'fixed',
      })
    }
  }

  /* ---------- 2. 裁切 ---------- */
  /** 输入框 / 滑杆本来就是「内容在框里滚」，不算裁切 */
  const nativeScroll = (el) => el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT'
  /** 状态层（::before / ::after 绝对定位的圆）故意比控件大 —— 那不是裁切 */
  const stateLayer = (el) => {
    for (const pe of ['::before', '::after']) {
      const ps = getComputedStyle(el, pe)
      if (!ps || ps.content === 'none' || ps.position !== 'absolute') continue
      const w = parseFloat(ps.width) || 0
      const h = parseFloat(ps.height) || 0
      if (w > el.clientWidth + 2 || h > el.clientHeight + 2) return true
    }
    return false
  }
  for (const el of all) {
    if (nativeScroll(el) || stateLayer(el)) continue
    const cs = getComputedStyle(el)
    const scrollableX = cs.overflowX === 'auto' || cs.overflowX === 'scroll'
    const scrollableY = cs.overflowY === 'auto' || cs.overflowY === 'scroll'
    const dx = el.scrollWidth - el.clientWidth
    const dy = el.scrollHeight - el.clientHeight
    if (dx > 2 && !scrollableX) {
      out.clipped.push({ el: describe(el) + '「' + textOf(el) + '」', axis: '横向', px: dx, ellipsis: cs.textOverflow === 'ellipsis' })
    }
    if (dy > 2 && !scrollableY) {
      out.clipped.push({ el: describe(el) + '「' + textOf(el) + '」', axis: '纵向', px: dy, ellipsis: cs.textOverflow === 'ellipsis' })
    }
  }

  /* ---------- 3. 溢出 ---------- */
  for (const el of all) {
    const parent = el.parentElement
    if (!parent || !vis(parent)) continue
    const pcs = getComputedStyle(parent)
    if (pcs.overflow !== 'visible' || pcs.overflowX !== 'visible' || pcs.overflowY !== 'visible') continue
    if (pcs.position === 'fixed' || getComputedStyle(el).position === 'fixed') continue
    const pr = parent.getBoundingClientRect()
    const er = el.getBoundingClientRect()
    const over = { 左: pr.left - er.left, 右: er.right - pr.right, 上: pr.top - er.top, 下: er.bottom - pr.bottom }
    const worst = Object.entries(over).sort((x, y) => y[1] - x[1])[0]
    if (worst[1] > 3) {
      out.overflow.push({ child: describe(el) + '「' + textOf(el) + '」', parent: describe(parent), side: worst[0], px: Math.round(worst[1]) })
    }
  }

  const content = document.querySelector('.content')
  if (content) out.hscroll = content.scrollWidth - content.clientWidth

  /* ---------- 4. 动效 ---------- */
  const rs = getComputedStyle(document.documentElement)
  const tok = (n) => rs.getPropertyValue(n).trim()
  out.tokens = {
    motion: document.documentElement.dataset.motion || '',
    durationShort: tok('--md-sys-motion-duration-short'),
    durationMedium: tok('--md-sys-motion-duration-medium'),
    spatialShort: tok('--md-sys-motion-duration-spatial-short'),
    spatialMedium: tok('--md-sys-motion-duration-spatial-medium'),
    press: tok('--md-sys-motion-press'),
    grow: tok('--md-sys-motion-grow'),
  }
  const ms = (v) => {
    const m = /^([\d.]+)m?s$/.exec(String(v).trim())
    if (!m) return null
    return v.trim().endsWith('ms') ? Number(m[1]) : Number(m[1]) * 1000
  }
  const tokenDurations = [ms(out.tokens.durationShort), ms(out.tokens.durationMedium), ms(out.tokens.spatialShort), ms(out.tokens.spatialMedium)].filter((v) => v !== null)

  /** 按顶层逗号切（linear(...) 里面的逗号不能切） */
  const splitTop = (s) => {
    const list = []
    let depth = 0
    let cur = ''
    for (const ch of String(s)) {
      if (ch === '(') depth++
      if (ch === ')') depth--
      if (ch === ',' && depth === 0) {
        list.push(cur.trim())
        cur = ''
      } else cur += ch
    }
    if (cur.trim()) list.push(cur.trim())
    return list
  }
  /** 缓动类别：带过冲 = spatial；不过冲的弹簧 = effects；M3 标准 = standard；其余 = other */
  const easingKind = (e) => {
    const v = String(e).trim()
    if (/^linear\(/.test(v)) {
      const inner = v.slice(v.indexOf('(') + 1, v.lastIndexOf(')'))
      const over = inner.split(',').some((p) => parseFloat(p) > 1.0001)
      return over ? 'spatial' : 'effects'
    }
    if (/^cubic-bezier\(0\.2,\s*0,\s*0,\s*1\)$/.test(v)) return 'standard'
    if (/^cubic-bezier\(/.test(v)) return 'other'
    return v === 'ease' || v === 'linear' || v.startsWith('steps') ? 'other' : 'other'
  }

  const rules = []
  for (const sheet of document.styleSheets) {
    try {
      for (const r of sheet.cssRules) if (r.selectorText) rules.push(r)
    } catch (e) {
      /* 跨域样式表读不到，跳过 */
    }
  }
  const strip = (sel) => sel.replace(/::?(before|after)/g, '').replace(/:hover|:active|:focus-visible|:focus/g, '').trim()
  const rulesOf = (pseudo) => rules.filter((r) => r.selectorText.includes(pseudo))
  const hoverRules = rulesOf(':hover')
  const activeRules = rulesOf(':active')
  const focusRules = rulesOf(':focus-visible')
  const plainFocusRules = rulesOf(':focus')
  const matchesAny = (el, list) =>
    list.some((r) =>
      r.selectorText
        .split(',')
        .map(strip)
        .filter(Boolean)
        .some((p) => {
          try {
            if (el.matches(p)) return true
            // 「.switch:active .switch__knob」这类：状态挂在父级上，被改的是子元素
            const head = p.replace(/\s+[^\s]+$/, '')
            return head !== p && el.matches(head)
          } catch (e) {
            return false
          }
        }),
    )

  const COLORISH = /^(color|background|background-color|border-color|box-shadow|opacity|fill|outline-color|outline|filter)$/
  const SPATIAL = /^(transform|width|height|top|left|right|bottom|border-radius|margin|padding|inset|flex|gap|translate)/

  const interactives = [...root.querySelectorAll('button, a, input, select, textarea, [role=switch], [tabindex]')].filter(vis)
  const seen = new Set()
  for (const el of interactives) {
    const key = describe(el)
    const cs = getComputedStyle(el)
    const sig = key + '|' + cs.transitionProperty + '|' + cs.transitionDuration + '|' + cs.transitionTimingFunction
    if (seen.has(sig)) continue
    seen.add(sig)

    const props = splitTop(cs.transitionProperty)
    const durs = splitTop(cs.transitionDuration)
    const eases = splitTop(cs.transitionTimingFunction)
    const issues = []

    // 浏览器默认值就是 all + 0s，根本没写 transition 的元素不算
    if (props.includes('all') && durs.some((d) => d !== '0s')) issues.push('transition: all（应逐项写属性）')

    props.forEach((p, i) => {
      const d = durs[i] || durs[0] || '0s'
      const e = eases[i] || eases[0] || ''
      if (d === '0s' || !e) return
      const kind = easingKind(e)
      const dms = ms(d)
      if (COLORISH.test(p) && kind === 'spatial') issues.push('颜色类属性「' + p + '」用了带过冲的 spatial 弹簧')
      if (SPATIAL.test(p) && kind === 'effects') issues.push('位移类属性「' + p + '」用了不过冲的 effects 弹簧')
      if (kind === 'other') issues.push('属性「' + p + '」的缓动不是 M3 令牌：' + e.slice(0, 24))
      if (dms !== null && tokenDurations.length && !tokenDurations.some((t) => Math.abs(t - dms) < 2)) {
        issues.push('属性「' + p + '」的时长 ' + d + ' 不在令牌里')
      }
    })

    if (cs.animationName && cs.animationName !== 'none') {
      const aEase = cs.animationTimingFunction
      if (easingKind(aEase) === 'other') issues.push('animation 用的缓动不是 M3 令牌：' + aEase.slice(0, 24))
    }

    const isButton = el.tagName === 'BUTTON' || el.getAttribute('role') === 'switch' || el.tagName === 'A'
    const isField = ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)
    // 禁用态没有悬停和按下，标出来只会是噪声
    const disabled = el.disabled === true
    const hasHover = !disabled && matchesAny(el, hoverRules)
    const hasActive = !disabled && matchesAny(el, activeRules)
    const hasFocus = matchesAny(el, focusRules) || (isField && matchesAny(el, plainFocusRules))
    const pseudoDur = ['::before', '::after'].some((pe) => {
      const ps = getComputedStyle(el, pe)
      return Boolean(ps && ps.content !== 'none' && String(ps.transitionDuration || '').split(',').some((d) => d.trim() !== '0s'))
    })
    const noTransition = durs.every((d) => d === '0s') && !pseudoDur

    if (isButton && !hasHover && !disabled) issues.push('没有 hover 状态层')
    if (isButton && hasHover && noTransition) issues.push('hover 状态层没有过渡（硬切）')
    if (isButton && !hasActive && !disabled) issues.push('没有按下反馈')
    if (!hasFocus) issues.push('没有 focus-visible 焦点环')

    out.motion.push({
      el: key,
      text: textOf(el),
      transition: cs.transitionProperty + ' / ' + cs.transitionDuration,
      easing: eases.join(' | ').slice(0, 60),
      issues,
    })
  }

  /* ---------- 5. 挤压（响应式） ---------- */
  out.squeeze = []
  for (const el of all) {
    if (!hasOwnText(el)) continue
    const cs = getComputedStyle(el)
    const fs = parseFloat(cs.fontSize) || 0
    const lh = parseFloat(cs.lineHeight) || fs * 1.4
    const r = el.getBoundingClientRect()
    if (fs > 0 && r.width < fs * 1.6 && r.height > lh * 1.8) {
      out.squeeze.push({ el: describe(el) + '「' + textOf(el) + '」', w: Math.round(r.width), h: Math.round(r.height), fs: Math.round(fs) })
    }
  }
  for (const el of interactives) {
    const r = el.getBoundingClientRect()
    if (r.width < 28 || r.height < 20) {
      out.squeeze.push({ el: describe(el) + '「' + textOf(el) + '」', w: Math.round(r.width), h: Math.round(r.height), ctl: true })
    }
  }

  /* ---------- 6. 圆角与边框 ---------- */
  const paintOf = (el) => {
    const cs = getComputedStyle(el)
    const m = /rgba?\(([^)]+)\)/.exec(cs.backgroundColor || '')
    let alpha = 0
    if (m) {
      const parts = m[1].split(',').map((x) => Number(x.trim()))
      alpha = parts.length > 3 ? parts[3] : 1
    }
    const bw = ['borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth'].map((k) => parseFloat(cs[k]) || 0)
    const bs = cs.borderTopStyle
    const hasBorder = Math.max(...bw) > 0 && bs !== 'none' && bs !== 'hidden'
    return { painted: alpha > 0.05 || cs.backgroundImage !== 'none' || hasBorder, hasBorder, bw, cs }
  }
  const px = (v, ref) => (String(v).trim().endsWith('%') ? (parseFloat(v) / 100) * ref : parseFloat(v) || 0)
  const radiiOf = (el) => {
    const cs = getComputedStyle(el)
    const r = el.getBoundingClientRect()
    return [
      px(cs.borderTopLeftRadius, r.width),
      px(cs.borderTopRightRadius, r.width),
      px(cs.borderBottomRightRadius, r.width),
      px(cs.borderBottomLeftRadius, r.width),
    ]
  }
  // 允许的圆角：M3E 的十档形状刻度（0 / 4 / 8 / 12 / 16 / 20 / 28 / 32 / 48）
  const scale = [0, 4, 8, 12, 16, 20, 28, 32, 48]
  const KEEP_ROUND = ['.nav-rail__logo', '.cp-lyric', '.float-bar']
  out.radius = { values: {}, offScale: [], nested: [] }
  out.borders = { widths: {}, rows: [] }
  const seenRadius = new Set()
  for (const el of all) {
    const pt = paintOf(el)
    if (!pt.painted) continue
    const rr = radiiOf(el)
    const maxR = Math.max(...rr)
    if (maxR <= 0) continue
    const key = rr.map((v) => Math.round(v)).join('/')
    if (!out.radius.values[key]) out.radius.values[key] = { count: 0, sample: describe(el) + '「' + textOf(el) + '」' }
    out.radius.values[key].count++
    const rounded = rr.map((v) => Math.round(v))
    const isFull = rounded.every((v) => v >= 100)
    const box = el.getBoundingClientRect()
    const isCircle = Math.abs(box.width - box.height) <= 2 && maxR >= Math.min(box.width, box.height) * 0.45
    const offScale = isFull ? false : rounded.some((v) => !scale.some((s) => Math.abs(s - v) < 0.6))
    if (offScale && !isCircle && !KEEP_ROUND.some((s) => el.matches(s))) {
      const sig = describe(el) + '|' + key
      if (!seenRadius.has(sig)) {
        seenRadius.add(sig)
        out.radius.offScale.push({ el: describe(el) + '「' + textOf(el) + '」', radius: key, w: Math.round(box.width), h: Math.round(box.height) })
      }
    }
    // 嵌套圆角：内圆角应 ≈ 外圆角 − 间距，否则四角处的缝隙和边上不一样宽
    if (maxR >= 8 && maxR < 100) {
      const bl = parseFloat(pt.cs.borderLeftWidth) || 0
      const bt = parseFloat(pt.cs.borderTopWidth) || 0
      const br = parseFloat(pt.cs.borderRightWidth) || 0
      const bb = parseFloat(pt.cs.borderBottomWidth) || 0
      for (const child of el.children) {
        if (!vis(child) || !paintOf(child).painted) continue
        const cr = child.getBoundingClientRect()
        const gap = Math.min(cr.left - (box.left + bl), cr.top - (box.top + bt), box.right - br - cr.right, box.bottom - bb - cr.bottom)
        if (gap < -1 || gap > maxR + 2) continue
        // 父级自己裁圆角时，贴边的子元素跟着父级圆角走；圆形子元素（头像、圆点）也不参与
        if (gap <= 1 && pt.cs.overflow !== 'visible') continue
        const r2 = Math.max(...radiiOf(child))
        if (Math.abs(cr.width - cr.height) <= 2 && r2 >= Math.min(cr.width, cr.height) * 0.45) continue
        const ideal = Math.max(0, maxR - Math.max(0, gap))
        if (Math.abs(r2 - ideal) > 4) {
          out.radius.nested.push({
            parent: describe(el) + '「' + textOf(el) + '」',
            R: Math.round(maxR),
            child: describe(child) + '「' + textOf(child) + '」',
            r: Math.round(r2),
            gap: Math.round(gap),
            ideal: Math.round(ideal),
          })
        }
      }
    }
  }
  for (const el of all) {
    const pt = paintOf(el)
    if (!pt.hasBorder) continue
    const key = pt.bw.map((v) => Math.round(v * 10) / 10).join('/') + ' ' + pt.cs.borderTopStyle
    if (!out.borders.widths[key]) out.borders.widths[key] = { count: 0, sample: describe(el) + '「' + textOf(el) + '」' }
    out.borders.widths[key].count++
  }
  // 设置行：控件右边缘应当和行（也就是分隔线）的右端对齐
  for (const row of root.querySelectorAll('.row--setting')) {
    if (!vis(row)) continue
    const rr2 = row.getBoundingClientRect()
    let worst = null
    for (const ctl of row.querySelectorAll('input, select, textarea, button, .field, .slider, .switch')) {
      if (!vis(ctl)) continue
      const cr = ctl.getBoundingClientRect()
      const over = cr.right - rr2.right
      if (!worst || over > worst.over) worst = { over, el: describe(ctl) + '「' + textOf(ctl) + '」', right: Math.round(cr.right) }
    }
    if (worst && worst.over > 2) {
      out.borders.rows.push({ row: describe(row) + '「' + textOf(row) + '」', rowRight: Math.round(rr2.right), ctl: worst.el, ctlRight: worst.right, over: Math.round(worst.over) })
    }
  }

  /* ---------- 6b. 输入框内部 ---------- */
  // 浮动标签本来就盖在输入框上，所以 .field 内部被排除在重叠检查之外；
  // 但标签不能压到文字上 —— 输入框被压矮（padding 被吃掉）时就会压上去
  out.fields = []
  for (const f of root.querySelectorAll('.field')) {
    if (!vis(f)) continue
    const input = f.querySelector('.field__input, .field__select, .field__textarea')
    const label = f.querySelector('.field__label')
    if (!input || !label || !vis(input) || !vis(label)) continue
    // 只有标签已经上浮（is-floating 或聚焦）时才可能压到文字；空字段的静止标签本来就是占位
    if (!f.classList.contains('is-floating') && !f.matches(':focus-within')) continue
    const ir = input.getBoundingClientRect()
    const lr = label.getBoundingClientRect()
    const cs = getComputedStyle(input)
    const textTop = ir.top + (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.borderTopWidth) || 0)
    const textBottom = ir.bottom - (parseFloat(cs.paddingBottom) || 0) - (parseFloat(cs.borderBottomWidth) || 0)
    const overlapY = Math.min(lr.bottom, textBottom) - Math.max(lr.top, textTop)
    if (ir.height < 40 || overlapY > 1) {
      out.fields.push({
        field: describe(f) + '「' + textOf(label) + '」',
        inputH: Math.round(ir.height),
        textH: Math.round(textBottom - textTop),
        overlapY: Math.round(overlapY),
      })
    }
  }

  /* ---------- 7. 当前布局模式（响应式断点落在哪一档） ---------- */
  const boxW = (sel) => {
    const e = root.querySelector(sel)
    return e ? Math.round(e.getBoundingClientRect().width) : null
  }
  out.layout = {
    pageCols: (() => {
      const e = root.querySelector('.page-cols')
      if (!e) return null
      // column-count 读的是「写死的值」，不是实际排出来的列数 —— 数子元素的左边缘才准
      const lefts = new Set()
      for (const c of e.children) if (vis(c)) lefts.add(Math.round(c.getBoundingClientRect().left))
      return { width: Math.round(e.getBoundingClientRect().width), columns: lefts.size }
    })(),
    musicCols: (() => {
      const e = root.querySelector('.music-cols')
      if (!e) return null
      return { width: Math.round(e.getBoundingClientRect().width), tracks: getComputedStyle(e).gridTemplateColumns.split(' ').length }
    })(),
    danmaku: (() => {
      const list = boxW('.danmaku-list')
      const side = boxW('.danmaku-side')
      return list === null || side === null ? null : { list, side }
    })(),
    topBar: (() => {
      const t = document.querySelector('.top-bar')
      if (!t) return null
      return { width: Math.round(t.getBoundingClientRect().width), overflow: t.scrollWidth - t.clientWidth }
    })(),
  }
  // 这次到底查到了多少东西 —— 空页面「0 重叠」没有意义，得能看出来它非空
  out.sample = {
    leaves: [...root.querySelectorAll('*')].filter((el) =>
      [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()),
    ).length,
    text: (root.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60),
  }

  return out
}

async function main() {
  const hook = await waitFor(() => global.__cpE2E, 20000)
  if (!hook) throw new Error('CP_E2E 测试钩子没挂上')
  hook.store.patch({
    general: { onboardingSeen: true, autoCheckUpdate: false },
    room: { roomId: '6154037', realRoomId: 6154037, title: '今晚也播到天亮', anchor: '鲸鱼', anchorUid: 10001 },
    music: { enabled: true, autoPlay: false },
    theme: { motion: 'expressive' },
  })

  const win = await waitFor(
    () => BrowserWindow.getAllWindows().find((w) => (w.getTitle() || '').includes('弹幕姬')),
    20000,
  )
  if (!win) throw new Error('主窗口没起来')
  const js = (code) => win.webContents.executeJavaScript(code)
  await waitFor(() => js('1').then(() => true).catch(() => false))
  await waitFor(() => js('Boolean(window.chatsparty)').catch(() => false))

  win.setBounds({ x: 40, y: 40, width: W, height: H })
  try {
    win.setOpacity(0)
  } catch (e) {
    /* 不支持就算了 */
  }
  await wait(400)

  await js(`(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').includes('全部跳过'))
    if (b) b.click()
    return true
  })()`)

  for (const ev of FAKE_EVENTS) {
    hook.dispatchEvent({ id: 'audit-' + Math.random().toString(36).slice(2), timestamp: Date.now(), face: '', ...ev })
    await wait(50)
  }
  for (const s of [
    { id: 186016, name: '晴天', artists: '周杰伦' },
    { id: 186014, name: '稻香', artists: '周杰伦' },
    { id: 1974443814, name: '起风了', artists: '买辣椒也用券' },
  ]) {
    await js(`window.chatsparty.music.enqueue(${JSON.stringify(s)}, '观众')`).catch(() => {})
    await wait(100)
  }

  const names = ONLY.length ? ONLY.filter((n) => PAGES.includes(n)) : PAGES
  const report = {}
  const jobs = []
  for (const [sw, sh] of SIZES) for (const name of names) jobs.push({ sw, sh, name })
  let curSize = ''
  for (const job of jobs) {
    const sizeKey = job.sw + 'x' + job.sh
    if (sizeKey !== curSize) {
      curSize = sizeKey
      win.setBounds({ x: 40, y: 40, width: job.sw, height: job.sh })
      await wait(600)
    }
    const name = job.name
    await js(`(() => {
      const t = document.querySelector('[data-nav="' + ${JSON.stringify(name)} + '"]')
      if (t) t.click()
      else { const logo = document.querySelector('.nav-rail__logo'); if (logo) logo.click() }
      const c = document.querySelector('.content')
      if (c) c.scrollTop = 0
      return true
    })()`)
    await wait(800)
    const key = SIZES.length > 1 ? name + '@' + sizeKey : name
    report[key] = await js('(' + pageAudit.toString() + ')(' + JSON.stringify({ shell: SHELL }) + ')')
  }

  // 浮窗：独立窗口，尺寸和定位另算一套。状态是主进程推的，测试里没有直播间，
  // 所以直接给浮窗的渲染进程推一个 connected，再灌一遍假弹幕把列表撑起来。
  if (FLOAT) {
    for (const panel of ['danmaku', 'viewers', 'gifts', 'music']) {
      const before = new Set(BrowserWindow.getAllWindows())
      await js(`window.chatsparty.float.open(${JSON.stringify(panel)})`).catch(() => {})
      const fw = await waitFor(
        () => BrowserWindow.getAllWindows().find((w) => !before.has(w) && !w.isDestroyed()),
        12000,
      )
      if (!fw) continue
      await waitFor(
        () => fw.webContents.executeJavaScript('document.readyState === "complete"').catch(() => false),
        10000,
      )
      fw.webContents.send('live:status', { status: 'connected', roomId: 6154037 })
      for (const ev of FAKE_EVENTS) {
        hook.dispatchEvent({ id: 'audit-f-' + Math.random().toString(36).slice(2), timestamp: Date.now(), face: '', ...ev })
        await wait(40)
      }
      await wait(1200)
      report['float-' + panel] = await fw.webContents.executeJavaScript(
        '(' + pageAudit.toString() + ')(' + JSON.stringify({ shell: true }) + ')',
      )
      fs.mkdirSync(OUT, { recursive: true })
      fs.writeFileSync(path.join(OUT, `audit-float-${panel}.png`), (await fw.webContents.capturePage()).toPNG())
      fw.destroy()
      await wait(300)
    }
  }

  // 叠加层：主播画面上的东西，位置全是 fixed，全靠自动避让保证不打架 —— 最该查重叠的就是它
  if (OVERLAY) {
    const started = await js('window.chatsparty.overlay.start()').catch(() => null)
    const port = started && started.port
    if (port) {
      for (const [ow, oh] of [
        [1920, 1080],
        [1280, 720],
      ]) {
        const ow2 = new BrowserWindow({ show: false, width: ow, height: oh, webPreferences: { offscreen: true } })
        await ow2.loadURL(`http://127.0.0.1:${port}/overlay`)
        await wait(1500)
        for (const ev of FAKE_EVENTS) {
          hook.dispatchEvent({ id: 'audit-o-' + Math.random().toString(36).slice(2), timestamp: Date.now(), face: '', ...ev })
          await wait(40)
        }
        await wait(1500)
        report[`overlay-${ow}x${oh}`] = await ow2.webContents.executeJavaScript(
          '(' + pageAudit.toString() + ')(' + JSON.stringify({ shell: true }) + ')',
        )
        fs.mkdirSync(OUT, { recursive: true })
        fs.writeFileSync(path.join(OUT, `audit-overlay-${ow}x${oh}.png`), (await ow2.webContents.capturePage()).toPNG())
        ow2.destroy()
      }
    }
  }

  fs.mkdirSync(OUT, { recursive: true })
  const tag = SIZES.length > 1 ? 'sweep' : `${W}x${H}`
  const file = path.join(OUT, `audit-${tag}.json`)
  fs.writeFileSync(file, JSON.stringify(report, null, 2))

  console.log(`\n===== 界面自检 ${W}x${H} =====`)
  for (const [name, r] of Object.entries(report)) {
    const real = r.overlaps.filter((o) => !o.layer)
    const layer = r.overlaps.filter((o) => o.layer)
    const hard = r.clipped.filter((c) => !c.ellipsis)
    const bad = r.motion.filter((m) => m.issues.length)
    console.log(
      `\n【${name}】重叠 ${real.length}（浮层 ${layer.length}）· 硬裁切 ${hard.length} · 溢出 ${r.overflow.length} · 挤压 ${r.squeeze.length} · 非令牌圆角 ${r.radius.offScale.length} · 嵌套圆角不匹配 ${r.radius.nested.length} · 行内右边缘不齐 ${r.borders.rows.length} · 输入框异常 ${r.fields.length} · 横向滚动 ${r.hscroll}px · 动效问题 ${bad.length}/${r.motion.length}`,
    )
    for (const o of real) console.log(`   重叠 ${o.a} × ${o.b}  ${o.area}px²（${o.pct}%）@${o.at}`)
    for (const o of layer) console.log(`   浮层 ${o.a} × ${o.b}  ${o.area}px² @${o.at}`)
    for (const c of hard) console.log(`   裁切 ${c.el} ${c.axis}超 ${c.px}px`)
    for (const o of r.overflow) console.log(`   溢出 ${o.child} 顶出 ${o.parent} 的${o.side}边 ${o.px}px`)
    for (const m of bad) console.log(`   动效 ${m.el}「${m.text}」→ ${m.issues.join('；')}`)
    for (const s of r.squeeze) console.log(`   挤压 ${s.el} ${s.w}x${s.h}px${s.ctl ? '（控件）' : ''}`)
    for (const x of r.radius.offScale) console.log(`   非令牌圆角 ${x.el} ${x.radius}（${x.w}x${x.h}）`)
    for (const x of r.radius.nested) console.log(`   嵌套圆角 ${x.parent} R${x.R} → ${x.child} r${x.r}（间距 ${x.gap}，应约 ${x.ideal}）`)
    for (const x of r.borders.rows) console.log(`   行内对齐 ${x.ctl} 右边缘 ${x.ctlRight} 超出行右端 ${x.rowRight} ${x.over}px`)
    for (const x of r.fields) console.log(`   输入框 ${x.field} 高 ${x.inputH}px（文字区 ${x.textH}px，标签压住 ${x.overlapY}px）`)
    if (r.layout.pageCols) console.log(`   布局 page-cols ${r.layout.pageCols.width}px → ${r.layout.pageCols.columns} 列`)
    if (r.layout.musicCols) console.log(`   布局 music-cols ${r.layout.musicCols.width}px → ${r.layout.musicCols.tracks} 栏`)
  }

  const first = Object.values(report)[0]
  if (first) {
    console.log('\n令牌：' + JSON.stringify(first.tokens))
  }
  console.log(`\n完整结果：${path.relative(process.cwd(), file)}`)
}

app.whenReady().then(() =>
  main()
    .catch((e) => {
      console.error('自检脚本异常：', e && e.stack ? e.stack : e)
      process.exitCode = 1
    })
    .finally(async () => {
      for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.destroy()
      await wait(300)
      try {
        fs.rmSync(tmpUserData, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
      } catch (e) {
        /* 交给系统清理 */
      }
      setTimeout(() => app.exit(process.exitCode || 0), 200)
    }),
)
