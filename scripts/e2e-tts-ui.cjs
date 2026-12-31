'use strict'
/**
 * 朗读页 / 音色页的 TTS 去重与 Fish 现有音色端到端验证。
 *
 * 不联网：只验证已注册 Fish 音色进下拉、选中后写对配置、平台接入单一入口、
 * 单处试听、折叠说明、以及「设为默认」后配置推送与界面同步。
 *
 * 用法：npm run e2e:ttsui   （静默：--mute-audio）
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { app, BrowserWindow } = require('electron')

const ROOT = path.join(__dirname, '..')
const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-e2e-ttsui-'))
function sweepStale(keep) {
  try {
    for (const n of fs.readdirSync(os.tmpdir())) {
      if (!n.startsWith('cp-e2e-ttsui-') || path.join(os.tmpdir(), n) === keep) continue
      try { fs.rmSync(path.join(os.tmpdir(), n), { recursive: true, force: true }) } catch {}
    }
  } catch {}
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
  if (cond) { pass++; console.log(`  PASS  ${label}`) }
  else { fail++; console.log(`  FAIL  ${label}${extra === undefined ? '' : `  → ${JSON.stringify(extra)}`}`) }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms = 10000) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    try { const r = await fn(); if (r) return r } catch {}
    await wait(120)
  }
  return false
}

require(path.join(ROOT, 'electron', 'main.cjs'))
const mainWindow = () => BrowserWindow.getAllWindows().find((w) => (w.getTitle() || '').includes('弹幕姬'))
const run = (w, code) => w.webContents.executeJavaScript(code)
const clickText = (sel, text) =>
  `(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => (x.textContent || '').includes(${JSON.stringify(text)})); if (!el) return false; el.click(); return true })()`

async function showPage(win, id) {
  await run(win, `(() => { const t = document.querySelector('[data-nav="${id}"]'); if (t) t.click(); return !!t })()`)
  await wait(700)
}

async function main() {
  const win = await waitFor(() => mainWindow(), 20000)
  ok('主窗口起来了', Boolean(win))
  if (!win) { console.log(`\n结果：${pass} 通过 / ${fail} 失败`); app.exit(fail > 0 ? 1 : 0); return }
  await wait(700)

  /* ---- 种配置：当前是 Fish、库里两条已注册 Fish 音色、一条 MiMo ---- */
  const seeded = await run(win, `(async () => {
    const cp = window.chatsparty
    const a = await cp.voices.add('fish', { id: '85cdb210950d4316895f5ad290b3765e', name: '尼古喵喵', hint: 'ja · female/young' })
    const b = await cp.voices.add('fish', { id: 'eb7f8352f3fb4aa79ef63117c63de5da', name: '朝比奈真冬', hint: 'ja · female/young' })
    await cp.voices.add('mimo', { id: '冰糖', name: '冰糖', hint: 'mimo' })
    await cp.config.patch({
      tts: { provider: 'fish', protocol: 'fish-tts', baseUrl: 'https://api.fish.audio/v1/tts', model: 's2.1-pro-free', voice: '', format: 'mp3', enabled: true },
      platformModel: { fish: '' }, platformKeys: { fish: 'sk-fake-for-ui-only' }, voiceBindings: {},
    })
    return { a: a.id, b: b.id }
  })()`)
  ok('已种两条 Fish 音色与 Fish 默认配置', Boolean(seeded && seeded.a && seeded.b), seeded)
  win.webContents.reload()
  await wait(1100)

  /* ---- 朗读页：Fish 文案、折叠说明、无重复输入框、Fish 音色进下拉 ---- */
  await showPage(win, 'voice')
  const placed = await waitFor(() => run(win, `document.body.innerText.includes('Fish Audio') && Boolean(document.querySelector('.tts-voice m3e-select'))`))
  ok('朗读页切到 Fish 后渲染完成', Boolean(placed))
  const info = await run(win, `(() => {
    const card = document.querySelector('.sgroup')
    const details = document.querySelector('details.tts-guide')
    const li = details ? details.querySelector('li') : null
    const sel = document.querySelector('.tts-voice m3e-select')
    const visibleLabels = [...card.querySelectorAll('label')].filter((l) => l.getBoundingClientRect().width > 0).map((l) => (l.textContent || '').trim())
    return {
      cardText: card ? card.innerText : '',
      guideOpen: details ? details.open : null,
      guideDisplay: li ? getComputedStyle(li).display : null,
      guideOlDisplay: details && details.querySelector('ol') ? getComputedStyle(details.querySelector('ol')).display : null,
      guideOlRect: details && details.querySelector('ol') ? details.querySelector('ol').getBoundingClientRect().toJSON() : null,
      selectValue: sel ? sel.value : null,
      options: sel ? [...sel.querySelectorAll('m3e-option')].map((o) => ({ value: o.value, text: o.textContent, selected: o.hasAttribute('selected') })) : [],
      visibleLabels,
      passwordInputs: [...document.querySelectorAll('.sgroup input[type="password"]')].filter((i) => i.getBoundingClientRect().width > 0).length,
      baseUrlInputs: [...document.querySelectorAll('.sgroup input')].filter((i) => i.getBoundingClientRect().width > 0 && /api\.fish\.audio/.test(i.value)).length,
      auditionCount: document.querySelectorAll('[data-tour="audition"]').length,
      hasOldTestBtn: [...document.querySelectorAll('button')].some((b) => /^(测试语音|试听这个音色)$/.test((b.textContent || '').trim())),
      hasStatusCard: [...document.querySelectorAll('.sgroup__title')].some((h) => (h.textContent || '').includes('当前状态')),
    }
  })()`)
  ok('Fish 的「怎么用」默认折叠，闭合时步骤列表 display:none、不占位', info.guideOpen === false && info.guideOlDisplay === 'none' && info.guideOlRect && info.guideOlRect.height === 0, { open: info.guideOpen, olDisplay: info.guideOlDisplay, olRect: info.guideOlRect })
  ok('朗读页 Fish 不摆第二套 API Key 输入框', info.passwordInputs === 0, info.passwordInputs)
  ok('朗读页 Fish 不摆第二套接口地址输入框', info.baseUrlInputs === 0, info.baseUrlInputs)
  ok('已注册 Fish 音色进入朗读页下拉（带名字）', info.options.some((o) => o.value === '85cdb210950d4316895f5ad290b3765e' && /尼古喵喵/.test(o.text)) && info.options.some((o) => o.value === 'eb7f8352f3fb4aa79ef63117c63de5da' && /朝比奈真冬/.test(o.text)), info.options)
  ok('Fish 下拉保留「默认音色（不指定）」且默认选中', info.options[0] && info.options[0].value === '' && info.selectValue === '', { sel: info.selectValue, first: info.options[0] })
  ok('三处试听合并成一处置听按钮（试听这个音色/测试语音都没了）', info.auditionCount === 1 && !info.hasOldTestBtn, { auditionCount: info.auditionCount, old: info.hasOldTestBtn })
  ok('「当前状态」重复卡已删除', !info.hasStatusCard)
  ok('Fish 的 Key 只读显示音色页那把 + 去填写按钮', /Fish Audio Key：已保存/.test(info.cardText) && /去音色页填写/.test(info.cardText), info.cardText.slice(0, 240))
  ok('Fish 模型在朗读页只读显示（不出现模型选择器）', /Fish 模型：s2\.1-pro-free/.test(info.cardText) && !info.visibleLabels.includes('模型'), { labels: info.visibleLabels })

  /* ---- 在朗读页选中已注册 Fish 音色 → 写 tts.voice 并统一模型 ---- */
  const picked = await run(win, `(async () => {
    const sel = document.querySelector('.tts-voice m3e-select')
    sel.value = '85cdb210950d4316895f5ad290b3765e'
    sel.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 900))
    const c = await window.chatsparty.config.get()
    const s = document.querySelector('.tts-voice m3e-select')
    return { provider: c.tts.provider, voice: c.tts.voice, jsonModel: c.tts.model, fishModel: c.platformModel.fish, sel: s.value }
  })()`)
  ok('选中已注册 Fish 音色会写 tts.voice', picked.voice === '85cdb210950d4316895f5ad290b3765e', picked)
  ok('选中后 Fish 全局模型收敛到同一档（s2.1-pro-free）', picked.fishModel === 's2.1-pro-free', picked)
  ok('选择后下拉回显同步', picked.sel === '85cdb210950d4316895f5ad290b3765e', picked)

  /* ---- 音色页：平台接入唯一归属 + 音色库 ---- */
  await showPage(win, 'voices')
  const voicesInfo = await waitFor(() => run(win, `(() => {
    const text = document.body.innerText
    if (!text.includes('平台接入')) return false
    const keyLabels = [...document.querySelectorAll('label')].filter((l) => l.getBoundingClientRect().width > 0).map((l) => (l.textContent || '').trim())
    return { text, keyLabels, fishKeyRow: text.includes('Fish Audio API Key'), hasFishModel: /Fish 模型（全局唯一）/.test(text), hasProxy: text.includes('外网请求怎么走') }
  })()`))
  ok('音色页有独立的「平台接入」卡', Boolean(voicesInfo) && voicesInfo.fishKeyRow && voicesInfo.hasFishModel, voicesInfo)
  ok('接口地址/代理收进折叠里（默认不占首屏）', voicesInfo && !voicesInfo.hasProxy, voicesInfo && voicesInfo.hasProxy)
  ok('音色库标题统一为「音色库」', voicesInfo && voicesInfo.text.includes('音色库') && !voicesInfo.text.includes('观众可绑定的名单'))

  /* ---- 改 Fish 全局模型 → 朗读页只读显示跟着变 ---- */
  const modelChanged = await run(win, `(async () => {
    const selects = [...document.querySelectorAll('.sgroup m3e-select')]
    // 平台接入卡里的第一个 select 就是 Fish 模型（前面搜索卡的平台/来源不是 m3e-select？取 label 包含 Fish 模型）
    const fields = [...document.querySelectorAll('.sgroup m3e-form-field, .sgroup cp-field, .sgroup .cp-field')]
    const fishField = fields.find((f) => (f.textContent || '').includes('Fish 模型'))
    const sel = fishField ? fishField.querySelector('m3e-select') : null
    if (!sel) return { err: 'no fish model select', selects: selects.length, fields: fields.length }
    sel.value = 's3-pro-free'
    sel.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 700))
    const c = await window.chatsparty.config.get()
    return { fishModel: c.platformModel.fish, provider: c.tts.provider }
  })()`)
  ok('在音色页改 Fish 模型会写 platformModel.fish', modelChanged && modelChanged.fishModel === 's3-pro-free', modelChanged)
  await showPage(win, 'voice')
  const afterModel = await waitFor(async () => {
    const t = await run(win, `document.querySelector('.sgroup') ? document.querySelector('.sgroup').innerText : ''`)
    return /Fish 模型：s3-pro-free/.test(String(t || '')) ? String(t) : false
  })
  ok('朗读页 Fish 模型只读显示跟着全局变', Boolean(afterModel))

  /* ---- VoiceManager 设为默认 → pushConfig + 徽标 + 朗读页回显 ---- */
  await showPage(win, 'voices')
  await waitFor(async () => run(win, `[...document.querySelectorAll('button')].some((b) => (b.textContent || '').includes('管理音色'))`))
  const openOk = await run(win, clickText('button', '管理音色'))
  ok('能打开管理音色面板', openOk)
  await waitFor(() => run(win, `Boolean(document.querySelector('.vmodal__panel'))`))
  const setDefault = await run(win, `(async () => {
    const rows = [...document.querySelectorAll('.vmodal__row')]
    const row = rows.find((r) => (r.textContent || '').includes('朝比奈真冬'))
    if (!row) return { err: 'row not found' }
    const btn = [...row.querySelectorAll('button')].find((b) => (b.textContent || '').includes('设为默认'))
    if (!btn) return { err: 'button not found' }
    btn.click()
    await new Promise((r) => setTimeout(r, 900))
    const c = await window.chatsparty.config.get()
    const rows2 = [...document.querySelectorAll('.vmodal__row')]
    const row2 = rows2.find((r) => (r.textContent || '').includes('朝比奈真冬'))
    return { voice: c.tts.voice, provider: c.tts.provider, fishModel: c.platformModel.fish, rowText: row2 ? row2.innerText : '' }
  })()`)
  ok('管理音色里「设为默认」写对 tts.voice', setDefault && setDefault.voice === 'eb7f8352f3fb4aa79ef63117c63de5da', setDefault)
  ok('设为默认后徽标立刻变「已是默认」（配置真的推回来了）', setDefault && /已是默认/.test(setDefault.rowText || ''), setDefault && setDefault.rowText)
  await run(win, `(() => { const b = [...document.querySelectorAll('.vmodal__close')][0]; if (b) b.click(); return true })()`)
  await wait(300)
  await showPage(win, 'voice')
  await wait(500)
  const afterDefault = await run(win, `(() => { const s = document.querySelector('.tts-voice m3e-select'); return { value: s ? s.value : null, text: s ? [...s.querySelectorAll('m3e-option')].filter((o) => o.hasAttribute('selected')).map((o) => o.textContent) : [] } })()`)
  ok('关闭管理面板后朗读页下拉回显新默认音色', afterDefault && afterDefault.value === 'eb7f8352f3fb4aa79ef63117c63de5da', afterDefault)

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  app.exit(fail > 0 ? 1 : 0)
}

main().catch((e) => { console.error(e); app.exit(1) })