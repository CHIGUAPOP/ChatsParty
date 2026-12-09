'use strict'
/**
 * 「点× = 收进右下角托盘，后台继续收弹幕」的端到端验证。
 *
 * 为什么单开一个脚本：任务栏与托盘都是**系统级**的，截图截不到、也没法比对图标长什么样，
 * 静态断言只能证明代码写了这段，证明不了「点了×窗口还在不在、任务栏按钮还在不在、
 * 托盘图标建没建 / 撤没撤」—— 而这正是这个功能唯一重要的事
 *（真把应用关了 = 弹幕断了，比没有这功能还糟；把界面藏得找不回来也一样糟）。
 * 所以这里在真主进程里真点一次 ×，量窗口的存活、可见性和托盘图标的生命周期。
 *
 * 用法：npm run e2e:tray。用临时 userData，绝对不会碰真实配置。
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { app } = require('electron')

const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-e2e-tray-'))
app.setPath('userData', tmpUserData)
app.commandLine.appendSwitch('no-sandbox')
app.commandLine.appendSwitch('use-gl', 'swiftshader')
app.disableHardwareAcceleration()
process.env.CP_PROD = '1'
process.env.CP_E2E = '1'
// 绝不占 12450：用户可能正开着真实例直播
process.env.CP_OVERLAY_PORT = String(20000 + Math.floor(Math.random() * 20000))

/**
 * 两条「真的会退出」的路径都得真点一遍，而第一次退出就会把进程带走。
 * 这里先拦一下 before-quit：窗口照关，进程留着，好把第二条路径也验完。
 */
let blockQuit = true
app.on('before-quit', (e) => {
  if (blockQuit) e.preventDefault()
})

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
  const T = hook.tray

  console.log('[1] 默认：点×是收进托盘，不是退出')
  ok('默认开着「收进托盘」', hook.store.get().general?.closeToTray === true, hook.store.get().general)
  ok('托盘图标文件找得到（打包后也要在）', Boolean(T.iconPath()) && fs.existsSync(T.iconPath()), T.iconPath())
  const trayUp = await waitFor(() => T.icon() === true, 6000)
  ok('窗口开着的时候托盘图标也在（常驻）', trayUp === true)

  const win = await waitFor(() => {
    const w = T.mainWindow()
    return w && !w.isDestroyed() && w.isVisible() ? w : null
  }, 15000)
  ok('主界面开着', Boolean(win))

  console.log('[2] 点一次 ×')
  win.close()
  const hidden = await waitFor(() => {
    const w = T.mainWindow()
    return w && !w.isDestroyed() && !w.isVisible() ? { alive: true } : null
  }, 6000)
  ok('窗口还在（进程没退出，弹幕还在收）', Boolean(hidden), hidden ? null : '窗口没了 = 真的退出了')
  ok('窗口藏起来了（任务栏里不留最小化按钮）', Boolean(T.mainWindow() && !T.mainWindow().isVisible()))
  ok('托盘图标建起来了', T.icon() === true)
  ok('没走退出路径', T.quitting() === false)

  console.log('[3] 从托盘把界面找回来')
  T.show()
  const back = await waitFor(() => {
    const w = T.mainWindow()
    return w && !w.isDestroyed() && w.isVisible() ? { ok: true } : null
  }, 6000)
  ok('点托盘图标界面回来了', Boolean(back))
  ok('还是原来那个窗口（没重开一个）', T.mainWindow() === win)
  ok('窗口回来之后托盘图标还在（常驻，不是关掉窗口才出现）', T.icon() === true)

  console.log('[4] 关掉这项 = 点×就是真退出')
  hook.store.patch({ general: { closeToTray: false } })
  ok('配置改过去了', hook.store.get().general?.closeToTray === false)
  const w2 = T.mainWindow()
  const closedBySetting = await new Promise((resolve) => {
    const done = (gone) => resolve(gone === true)
    w2.once('closed', () => done(true))
    setTimeout(() => done(false), 4000)
    w2.close()
  })
  ok('关掉开关后点×真的关掉了窗口', closedBySetting)

  console.log('[5] 开着这项时，先缩到任务栏再关一次 = 同样收进托盘（不会真退出）')
  hook.store.patch({ general: { closeToTray: true } })
  ok('配置改回来了', hook.store.get().general?.closeToTray === true)
  // 上一步把窗口关掉了，进程被 before-quit 拦着还在。重新开一个窗口来验这条路径。
  app.emit('activate')
  const win3 = await waitFor(() => {
    const w = T.mainWindow()
    return w && !w.isDestroyed() && w.isVisible() ? w : null
  }, 10000)
  ok('新窗口开起来了', Boolean(win3))
  if (win3) {
    win3.minimize()
    await waitFor(() => (T.mainWindow() && T.mainWindow().isMinimized()) || null, 4000)
    ok('先缩到任务栏', Boolean(T.mainWindow() && T.mainWindow().isMinimized()))
    const closedFromTaskbar = await new Promise((resolve) => {
      const done = (gone) => resolve(gone === true)
      win3.once('closed', () => done(true))
      setTimeout(() => done(false), 4000)
      win3.close()
    })
    ok('任务栏里再关一次 = 窗口没关，收进了托盘', closedFromTaskbar === false)
    ok('窗口还在（只是藏起来了）', Boolean(T.mainWindow() && !T.mainWindow().isDestroyed() && !T.mainWindow().isVisible()))
    ok('托盘图标在', T.icon() === true)
    T.show()
    const back3 = await waitFor(() => {
      const w = T.mainWindow()
      return w && !w.isDestroyed() && w.isVisible() ? { ok: true } : null
    }, 6000)
    ok('还能从托盘找回来', Boolean(back3))
    ok('找回来之后托盘图标还在（常驻）', T.icon() === true)
  }
}

main()
  .then(async () => {
    console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
    // 收尾：把 before-quit 的拦截放开，让应用自己退干净
    blockQuit = false
    app.quit()
    // pipe 出去的 stdout 是异步的，直接 app.exit 会把最后几行吞掉 —— 先等它被读走
    await wait(200)
    app.exit(fail ? 1 : 0)
  })
  .catch((e) => {
    console.error('\n脚本异常：', e && e.stack ? e.stack : e)
    blockQuit = false
    app.exit(1)
  })
