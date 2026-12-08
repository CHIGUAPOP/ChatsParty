'use strict'
/**
 * 音量滑块「回弹」的回归测试。
 *
 * 症状：拖动音量滑块，松手后滑块会弹回原来的位置（读数也跟着跳回去）。
 *
 * 根因（两条，缺一不可）：
 *  1. **受控值滞后**。歌的音量走 api.config.patch 直接 IPC，不经过 App 那份
 *     config state；主进程又只对 theme/overlay/general 广播 config:changed，
 *     music 段不回流 —— 渲染层手里的 config.music.volume 永远是拖动前的旧值。
 *     只要中间来一次重渲染（音乐推一帧队列状态就够了），滑块就被按回去。
 *  2. **组件没护住**。Slider/VolumeSlider/SliderFit 拖动中用本地值，
 *     松手后却直接用受控值渲染 —— 受控值没追上就弹。
 *
 * 修法（两边都改，缺一不可）：
 *  1. 引擎给歌的音量建本地 state（跟视频音量一个路数），受控值不再是旧值；
 *  2. 组件记住自己发出去的值：回显追上来之前一直显示自己设的，
 *     回显里出现的是自己发过的值 → 当回显处理，不按回去。
 *
 * 测法要点：**光派发事件不算**。回弹不是发生在松手那一瞬，
 * 而是「受控值还是旧的，下一次重渲染把滑块按回去」——
 * 所以拖完必须再逼一次重渲染（这里用 music.next() 让主进程推一帧 music:state）。
 *
 * 用法：npm run e2e:volume
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { app, BrowserWindow } = require('electron')

const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-e2e-volume-'))

/** 清掉上一轮留下的临时 userData（目录名带前缀，绝不碰别的东西） */
function sweepStale(keep) {
  let names = []
  try {
    names = fs.readdirSync(os.tmpdir())
  } catch {
    return
  }
  for (const n of names) {
    if (!n.startsWith('cp-e2e-volume-') || path.join(os.tmpdir(), n) === keep) continue
    try {
      fs.rmSync(path.join(os.tmpdir(), n), { recursive: true, force: true })
    } catch {
      /* 还被占着就留给下一轮 */
    }
  }
}
sweepStale(tmpUserData)

app.setPath('userData', tmpUserData)
app.commandLine.appendSwitch('no-sandbox')
app.commandLine.appendSwitch('mute-audio')
app.disableHardwareAcceleration()
process.env.CP_PROD = '1'
process.env.CP_E2E = '1'
process.env.CP_OVERLAY_PORT = String(20000 + Math.floor(Math.random() * 20000))

let pass = 0
let fail = 0
function ok(label, cond, extra) {
  if (cond) {
    pass++
    console.log(`  PASS  ${label}`)
  } else {
    fail++
    console.log(`  FAIL  ${label}${extra === undefined ? '' : `  → ${JSON.stringify(extra)}`}`)
  }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms = 10000) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    try {
      const r = await fn()
      if (r) return r
    } catch {
      /* 页面还没就绪时查询会抛，当「还没到」处理 */
    }
    await wait(120)
  }
  return false
}

require(path.join(__dirname, '..', 'electron', 'main.cjs'))

const mainWindow = () => BrowserWindow.getAllWindows().find((w) => (w.getTitle() || '').includes('弹幕姬'))
const run = (w, code) => w.webContents.executeJavaScript(code)

/** 滑块的当前值 + 读数（读数是用户真正看见的那个） */
const READ = `(() => {
  const input = document.querySelector('.player__volslider input[type=range]')
  if (!input) return null
  const out = input.parentElement ? input.parentElement.querySelector('.vslider__val') : null
  return { value: input.value, readout: out ? (out.textContent || '').trim() : '' }
})()`

/**
 * 真拖一次：pointerdown → 改值 → input（React 收的是这个）→ pointerup。
 * 用原生 setter 改受控 range 的值，直接赋 .value React 看不见。
 */
const DRAG = (sel, v) =>
  run(
    mainWindow(),
    `(() => {
      const el = document.querySelector(${JSON.stringify(sel)})
      if (!el) return null
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      const fire = (type) => el.dispatchEvent(new Event(type, { bubbles: true }))
      fire('pointerdown')
      setter.call(el, String(${v}))
      fire('input')
      const during = el.value
      fire('pointerup')
      return { during, afterUp: el.value }
    })()`,
  )

async function main() {
  const win = await waitFor(() => mainWindow(), 20000)
  ok('主窗口起来了', Boolean(win))
  if (!win) {
    console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
    app.exit(fail > 0 ? 1 : 0)
    return
  }
  const api = global.__cpE2E
  api.store.patch({
    general: { onboardingSeen: true, autoCheckUpdate: false },
    room: { roomId: '6154037', realRoomId: 6154037, title: 'room', anchor: 'a', anchorUid: 10001 },
    music: { enabled: true, autoPlay: false, volume: 0.3 },
    theme: { mode: 'dark', motion: 'expressive', style: 'm3' },
  })

  // 跳过新手引导
  await run(
    win,
    `(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').includes('全部跳过')); if (b) b.click(); return true })()`,
  )
  await wait(1200)

  console.log('[1] 切到点歌页，找到播放器里的音量滑块')
  await run(
    win,
    `(() => { const items = [...document.querySelectorAll('.nav-rail__item')]; const t = items.find((x) => (x.textContent || '').includes('点歌')); if (t) t.click(); return Boolean(t) })()`,
  )
  const found = await waitFor(async () => run(win, READ), 10000)
  ok('音量滑块在（点歌页播放器里）', Boolean(found), found)
  if (!found) {
    console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
    app.exit(fail > 0 ? 1 : 0)
    return
  }

  console.log('[2] 拖到 70% —— 拖动中、松手后都得是 70%')
  const dragged = await DRAG('.player__volslider input[type=range]', 0.7)
  ok('拖动中滑块跟着手（70%）', Boolean(dragged && Math.abs(Number(dragged.during) - 0.7) < 1e-6), dragged)
  ok('松手后仍停在 70%（没有当场弹回）', Boolean(dragged && Math.abs(Number(dragged.afterUp) - 0.7) < 1e-6), dragged)

  console.log('[3] **关键**：逼一次重渲染，看滑块会不会被按回去')
  // 回弹不是发生在松手那一瞬，而是「受控值还是旧的，下一次重渲染把它按回去」。
  // music.next() 会让主进程推一帧 music:state，渲染层必然重渲染。
  await run(win, `window.chatsparty.music.next().catch(() => {})`)
  await wait(1500)
  const after = await run(win, READ)
  ok('重渲染后滑块**没有**弹回 30%（这就是这次修的 bug）', Boolean(after && Math.abs(Number(after.value) - 0.7) < 1e-6), after)
  ok('读数也还是 70%（不是 30%）', Boolean(after && after.readout === '70%'), after)

  console.log('[4] 落盘的值也是 70%（配置确实写进去了，不是只在界面上看着对）')
  const cfg = await run(win, `window.chatsparty.config.get().then((c) => Number(c.music && c.music.volume))`)
  ok('配置里的 music.volume = 0.7', Math.abs(Number(cfg) - 0.7) < 1e-6, cfg)

  console.log('[5] 再拖一次到 40% —— 连着拖也不能回弹（回显乱序的那条路）')
  const dragged2 = await DRAG('.player__volslider input[type=range]', 0.4)
  ok('第二次拖动中就是 40%', Boolean(dragged2 && Math.abs(Number(dragged2.during) - 0.4) < 1e-6), dragged2)
  await run(win, `window.chatsparty.music.next().catch(() => {})`)
  await wait(1500)
  const after2 = await run(win, READ)
  ok('第二次重渲染后仍停在 40%', Boolean(after2 && Math.abs(Number(after2.value) - 0.4) < 1e-6), after2)
  const cfg2 = await run(win, `window.chatsparty.config.get().then((c) => Number(c.music && c.music.volume))`)
  ok('配置里也更新成 0.4', Math.abs(Number(cfg2) - 0.4) < 1e-6, cfg2)

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  app.exit(fail > 0 ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  app.exit(1)
})
