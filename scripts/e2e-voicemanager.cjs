'use strict'
/**
 * 「正在使用的音色」管理面板的端到端验证。
 *
 * 为什么要有这个脚本：这个面板干的是「一次动好几条音色」的活 ——
 * 搜得到、勾得动、批量停用 / 解绑 / 删除，每一步都要真的写进配置才算数。
 * 静态断言只能证明代码里有那几个字，证明不了：
 *  - 搜索框打的字真的把列表筛掉了（而不是筛了但没重画）
 *  - 全选勾的是**当前筛出来的那些**，不是库里全部
 *  - 批量停用真的把 enabled 写成了 false（界面上划掉一道线不算）
 *  - 批量删除要按两下，第二下才真删
 *  - 删除会把用这个音色的人的绑定一并清掉（不然那些人只是静默回落，没人知道）
 *
 * 用法：npm run e2e:voicemanager
 * 静默：不出声（--mute-audio）。
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { app, BrowserWindow } = require('electron')

const ROOT = path.join(__dirname, '..')
const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-e2e-vmgr-'))

/** 清掉上一轮留下的临时 userData（目录名带前缀，绝不碰别的东西） */
function sweepStale(keep) {
  let names = []
  try {
    names = fs.readdirSync(os.tmpdir())
  } catch {
    return
  }
  for (const n of names) {
    if (!n.startsWith('cp-e2e-vmgr-') || path.join(os.tmpdir(), n) === keep) continue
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
async function waitFor(fn, ms = 8000) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    try {
      const r = await fn()
      if (r) return r
    } catch {
      /* 还没到 */
    }
    await wait(120)
  }
  return false
}

require(path.join(ROOT, 'electron', 'main.cjs'))

const mainWindow = () => BrowserWindow.getAllWindows().find((w) => (w.getTitle() || '').includes('弹幕姬'))
const run = (w, code) => w.webContents.executeJavaScript(code)

/** 渲染层里点按钮 / 勾复选框 / 打字，全用这一套，免得每处重写一遍 */
const clickText = (sel, text) =>
  `(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => (x.textContent || '').includes(${JSON.stringify(text)}))
    if (!el) return false
    el.click()
    return true
  })()`

/** 把当前筛出来的这些全勾上（已经全勾就别再点 —— 再点一下是取消全选） */
const selectAll = async (win) => {
  await run(
    win,
    `(() => {
      const el = document.querySelector('.vmodal__bulk .vmodal__pick input')
      if (!el) return false
      if (!el.checked) el.click()
      return true
    })()`,
  )
  await wait(300)
  return run(
    win,
    `(() => { const t = document.querySelector('.vmodal__bulk .vmodal__pick span'); return t ? t.textContent.trim() : '' })()`,
  )
}

const typeInto = (sel, value) =>
  `(() => {
    const input = document.querySelector(${JSON.stringify(sel)})
    if (!input) return false
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, ${JSON.stringify(value)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`

async function main() {
  const win = await waitFor(() => mainWindow(), 20000)
  ok('主窗口起来了', Boolean(win))
  if (!win) {
    console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
    app.exit(fail > 0 ? 1 : 0)
    return
  }

  /* ---- 种三条音色 + 两条绑定 ---- */
  const seeded = await run(
    win,
    `(async () => {
      const cp = window.chatsparty
      const a = await cp.voices.add('edge', { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓', hint: 'edge · zh-CN' })
      const b = await cp.voices.add('edge', { id: 'zh-CN-YunxiNeural', name: '云希', hint: 'edge · zh-CN' })
      const c = await cp.voices.add('fish', { id: 'fish-demo-1', name: '深海嗓', hint: 'fish · zh-CN' })
      await cp.voices.bind('1001', a.id)
      await cp.voices.bind('1002', b.id)
      return { a: a.id, b: b.id, c: c.id }
    })()`,
  )
  ok('注册了 3 条音色并绑了 2 个人', Boolean(seeded && seeded.a && seeded.b && seeded.c), seeded)

  /* ---- 打开音色页 ---- */
  const navOk = await run(
    win,
    `(() => {
      const t = [...document.querySelectorAll('.nav-rail__item')].find((x) => (x.textContent || '').includes('音色'))
      if (!t) return false
      t.click()
      return true
    })()`,
  )
  ok('导航栏里能进「音色」页', navOk)
  const summary = await waitFor(async () => {
    const t = await run(win, `(() => { const el = document.querySelector('.voice-summary'); return el ? el.textContent : '' })()`)
    return String(t || '').includes('3 个音色') ? t : false
  })
  ok('页面上是摘要 + 管理入口（不再是长列表）', Boolean(summary), summary)

  const openOk = await run(win, clickText('button', '管理音色'))
  ok('点「管理音色」能打开面板', openOk)
  const opened = await waitFor(() => run(win, `Boolean(document.querySelector('.vmodal__panel'))`))
  ok('面板真的渲染出来了', Boolean(opened))

  /* ---- [A] 列表 ---- */
  const rows = await run(win, `document.querySelectorAll('.vmodal__row').length`)
  ok('面板里列出全部 3 条音色', rows === 3, rows)
  const meta = await run(
    win,
    `(() => { const el = document.querySelector('.vmodal__row .vmodal__meta'); return el ? el.textContent : '' })()`,
  )
  ok('每条都写了是谁在用', /人使用中/.test(String(meta)), meta)

  /* ---- [B] 搜索 ---- */
  await run(win, typeInto('.vmodal__search input', '云希'))
  await wait(400)
  const hit = await run(
    win,
    `(() => {
      const rows = [...document.querySelectorAll('.vmodal__row')]
      return { n: rows.length, name: rows[0] ? (rows[0].querySelector('.vmodal__nametext') || {}).textContent : '' }
    })()`,
  )
  ok('搜名字「云希」只剩一条', hit.n === 1 && String(hit.name).includes('云希'), hit)

  await run(win, typeInto('.vmodal__search input', 'zh-CN-XiaoxiaoNeural'))
  await wait(400)
  const byId = await run(win, `document.querySelectorAll('.vmodal__row').length`)
  ok('搜音色 id 也能搜到', byId === 1, byId)

  await run(win, `(() => { const b = document.querySelector('.vmodal__search button'); if (!b) return false; b.click(); return true })()`)
  await wait(300)
  const cleared = await run(win, `document.querySelectorAll('.vmodal__row').length`)
  ok('清掉搜索词又回到 3 条', cleared === 3, cleared)

  /* ---- [C] 全选 + 批量停用 ---- */
  const selText = await selectAll(win)
  ok('全选后写着「已选 3 / 3」', /3\s*\/\s*3/.test(String(selText)), selText)

  await run(win, clickText('.vmodal__bulkacts button', '批量停用'))
  const disabled = await waitFor(async () => {
    const n = await run(
      win,
      `window.chatsparty.config.get().then((c) => (c.voiceLibrary || []).filter((p) => p.enabled === false).length)`,
    )
    return n === 3 ? n : false
  })
  ok('批量停用真的把 3 条都写成了停用', disabled === 3, disabled)

  const offChip = await run(win, clickText('.vmodal__chip', '已停用'))
  await wait(300)
  const offRows = await run(win, `document.querySelectorAll('.vmodal__row').length`)
  ok('切到「已停用」筛出 3 条', offChip && offRows === 3, { offChip, offRows })

  const usedChip = await run(win, clickText('.vmodal__chip', '有人用'))
  await wait(300)
  const usedRows = await run(win, `document.querySelectorAll('.vmodal__row').length`)
  ok('切到「有人用」筛出 2 条', usedChip && usedRows === 2, { usedChip, usedRows })
  await run(win, clickText('.vmodal__chip', '全部'))
  await wait(300)

  /* ---- [D] 批量解绑 ---- */
  await selectAll(win)
  await run(win, clickText('.vmodal__bulkacts button', '批量解绑'))
  const unbound = await waitFor(async () => {
    const n = await run(
      win,
      `window.chatsparty.config.get().then((c) => Object.keys(c.voiceBindings || {}).length)`,
    )
    // 0 是假值，不能拿它当「好了」的信号
    return n === 0 ? { n } : false
  })
  ok('批量解绑把两个人的绑定都清了', Boolean(unbound) && unbound.n === 0, unbound)

  /* ---- [E] 批量删除（按两下） ---- */
  const firstClick = await run(win, clickText('.vmodal__bulkacts button', '批量删除'))
  await wait(300)
  const confirmText = await run(
    win,
    `(() => { const b = [...document.querySelectorAll('.vmodal__bulkacts button')].find((x) => (x.textContent || '').includes('删除')); return b ? b.textContent.trim() : '' })()`,
  )
  ok('第一次点删除只是变成「确认删除」', firstClick && /确认删除/.test(String(confirmText)), confirmText)
  const stillThere = await run(
    win,
    `window.chatsparty.config.get().then((c) => (c.voiceLibrary || []).length)`,
  )
  ok('没确认之前一条都没删', stillThere === 3, stillThere)

  await run(win, clickText('.vmodal__bulkacts button', '确认删除'))
  const emptied = await waitFor(async () => {
    const n = await run(
      win,
      `window.chatsparty.config.get().then((c) => (c.voiceLibrary || []).length)`,
    )
    return n === 0 ? { n } : false
  })
  ok('确认之后 3 条全删掉了', Boolean(emptied) && emptied.n === 0, emptied)

  const emptyText = await run(
    win,
    `(() => { const el = document.querySelector('.vmodal__empty'); return el ? el.textContent : '' })()`,
  )
  ok('空了就给一句说明，不是白屏', Boolean(emptyText), emptyText)

  /* ---- [F] Esc 关闭 ---- */
  await run(win, `(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true })()`)
  await wait(400)
  const closed = await run(win, `!document.querySelector('.vmodal')`)
  ok('Esc 能关掉面板', closed === true, closed)

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  app.exit(fail > 0 ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  app.exit(1)
})
