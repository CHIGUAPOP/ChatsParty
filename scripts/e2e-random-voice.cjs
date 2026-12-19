'use strict'
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { app, BrowserWindow } = require('electron')
const ROOT = path.join(__dirname, '..')
const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-e2e-randvoice-'))
app.setPath('userData', tmpUserData)
app.commandLine.appendSwitch('no-sandbox')
app.commandLine.appendSwitch('mute-audio')
app.disableHardwareAcceleration()
process.env.CP_PROD = '1'
process.env.CP_E2E = '1'
process.env.CP_OVERLAY_PORT = String(24000 + Math.floor(Math.random() * 10000))
let pass = 0; let fail = 0
function ok(label, cond, extra) { if (cond) { pass++; console.log('  PASS  ' + label) } else { fail++; console.log('  FAIL  ' + label + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))) } }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms = 8000) { const until = Date.now() + ms; while (Date.now() < until) { try { const r = await fn(); if (r) return r } catch {} await wait(120) } return false }
const S = require(path.join(ROOT, 'electron', 'voice-styles.cjs'))
require(path.join(ROOT, 'electron', 'main.cjs'))

async function main() {
  const win = await waitFor(() => BrowserWindow.getAllWindows().find((w) => (w.getTitle() || '').includes('弹幕姬')), 20000)
  if (!win) throw new Error('主窗口没起来')
  const ready = await waitFor(() => win.webContents.executeJavaScript('Boolean(window.chatsparty && window.chatsparty.config)').then(Boolean).catch(() => false))
  if (!ready) throw new Error('渲染层没拿到 chatsparty 接口')
  const patch = (p) => win.webContents.executeJavaScript(`window.chatsparty.config.patch(${JSON.stringify(p)})`)
  const hook = await waitFor(() => global.__cpE2E && global.__cpE2E.speech ? global.__cpE2E : false, 15000)
  if (!hook) throw new Error('CP_E2E 测试钩子没挂上')
  const { store, dispatchEvent, speech } = hook
  const clone = (x) => JSON.parse(JSON.stringify(x))
  const snap = () => { const c = store.get(); return { lib: clone(c.voiceLibrary || []), bind: clone(c.voiceBindings || {}) } }
  speech.setBusy(true)
  const drain = () => { speech.queue.length = 0 }
  const send = (uid, content, extra = {}) => dispatchEvent({ type: 'danmaku', uid, username: '阿明', content, medal: null, face: '', timestamp: Date.now(), ...extra })
  const lastQ = () => speech.queue[speech.queue.length - 1] || null

  const MANUAL = { id: 'vp_manual', owner: 'host', ownerName: '', enabled: true, name: '已有音色', platform: 'system', protocol: 'sapi', baseUrl: '', apiKey: '', model: '', voice: 'x', format: 'wav', speed: 1, stylePrompt: '', mimoMode: 'preset' }
  const OFF = { ...MANUAL, id: 'vp_manual_off', owner: 'host', enabled: false, name: '已停用的音色' }
  await patch({
    tts: { enabled: true, provider: 'mimo', apiKey: 'sk-e2e-test-key', baseUrl: 'https://api.xiaomimimo.com/v1', readUsername: false, perUserCooldownMs: 0, mergeDuplicate: false, blockWords: '', minIntervalMs: 0, maxLength: 120 },
    voicePolicy: { enabled: true, randomVoiceOnFirstSpeak: true, requireMedal: false, cooldownMs: 0, replyInChat: false },
    voiceLibrary: [MANUAL, OFF],
    voiceBindings: { '900010': 'vp_manual', '900011': 'vp_manual_off' },
    room: { anchorUid: 0 },
  })
  await wait(200)
  drain()

  console.log('\n[A] 新观众第一次被朗读：随机建档 + 绑定 + 本条就用它')
  const before = snap()
  send(900001, '你好呀，第一次说话', { username: '阿明' })
  let c = store.get()
  let lib = c.voiceLibrary || []
  const pA = lib.find((p) => p.randomVoice && p.ownerUid === 900001)
  ok('新观众被分配了一条随机音色', Boolean(pA), { len: lib.length, bind: c.voiceBindings })
  ok('随机音色来自 35 种描述', Boolean(pA) && S.STYLES.some((s) => s.prompt === pA.designPrompt))
  ok('随机音色走 MiMo voicedesign', pA && pA.platform === 'mimo' && pA.provider === 'mimo' && pA.model === 'mimo-v2.5-tts-voicedesign' && pA.mimoMode === 'design')
  ok('随机音色有随机标记与样式 id', pA && pA.randomVoice === true && typeof pA.randomStyleId === 'string' && S.STYLES.some((s) => s.id === pA.randomStyleId))
  ok('随机音色记在观众名下', pA && pA.owner === 'audience' && pA.ownerUid === 900001 && pA.ownerName === '阿明')
  ok('绑定指向新档案', pA && c.voiceBindings['900001'] === pA.id)
  const qA = lastQ()
  ok('本条播报队列已经带着新档案', qA && qA.profile && qA.profile.id === pA.id, qA && qA.profile && qA.profile.id)
  ok('播报队列的语音名也更新了', qA && qA.meta && qA.meta.voiceName === pA.name)
  ok('已有绑定的两个观众没被动过', JSON.stringify(before.bind) === JSON.stringify({ '900010': 'vp_manual', '900011': 'vp_manual_off' }))
  ok('原有档案原样还在', lib.some((x) => x.id === 'vp_manual') && lib.some((x) => x.id === 'vp_manual_off'))

  console.log('\n[B] 已有音色 / 重复发言：不重复建档、不覆盖绑定')
  drain()
  send(900001, '还是我，第二条', { username: '阿明' })
  c = store.get()
  ok('同一个人第二条不会重新抽', c.voiceLibrary.length === lib.length && c.voiceBindings['900001'] === pA.id)
  ok('第二条仍用同一个音色', lastQ() && lastQ().profile && lastQ().profile.id === pA.id)
  drain()
  send(900010, '我本来就有音色', { username: '老观众' })
  c = store.get()
  ok('已经有音色的人不新建随机音色', c.voiceLibrary.length === lib.length, c.voiceLibrary.length)
  ok('已绑定的音色没被改掉', c.voiceBindings['900010'] === 'vp_manual')
  ok('播报仍走他原来的音色', lastQ() && lastQ().profile && lastQ().profile.id === 'vp_manual')
  drain()
  send(900011, '我的音色被主播停用了', { username: '被停用者' })
  c = store.get()
  ok('被停用的音色绑定也算「已有音色」，不覆盖', c.voiceLibrary.length === lib.length && c.voiceBindings['900011'] === 'vp_manual_off')
  ok('停用的音色照旧回落到默认嗓子', lastQ() && lastQ().profile === null)

  console.log('\n[C] 新观众不撞声')
  drain()
  send(900002, '我也是第一次', { username: '阿红' })
  c = store.get()
  const pB = c.voiceLibrary.find((p) => p.randomVoice && p.ownerUid === 900002)
  ok('第二个新观众也拿到了随机音色', Boolean(pB))
  ok('前两个观众抽到不同音色', pB && pA.randomStyleId !== pB.randomStyleId, [pA.randomStyleId, pB && pB.randomStyleId])
  ok('第二个人的绑定独立', pB && c.voiceBindings['900002'] === pB.id && c.voiceBindings['900001'] === pA.id)
  const lib2 = c.voiceLibrary.length

  console.log('\n[D] 不满足条件时什么都不做')
  await patch({ voicePolicy: { randomVoiceOnFirstSpeak: false } })
  drain(); send(900003, '关掉开关以后', { username: '甲' })
  c = store.get()
  ok('关掉开关：不建档案也不绑定', c.voiceLibrary.length === lib2 && !c.voiceBindings['900003'])
  await patch({ voicePolicy: { randomVoiceOnFirstSpeak: true }, tts: { provider: 'edge' } })
  drain(); send(900004, '提供方不是 MiMo', { username: '乙' })
  c = store.get()
  ok('提供方不是 MiMo：不抽', c.voiceLibrary.length === lib2 && !c.voiceBindings['900004'])
  await patch({ tts: { provider: 'mimo', apiKey: '' } })
  drain(); send(900005, '还没填 Key', { username: '丙' })
  c = store.get()
  ok('MiMo 没填 Key：不抽', c.voiceLibrary.length === lib2 && !c.voiceBindings['900005'])
  await patch({ tts: { provider: 'mimo', apiKey: 'sk-e2e-test-key', blockWords: '屏蔽' } })
  drain(); send(900006, '这条含屏蔽词', { username: '丁' })
  c = store.get()
  ok('被屏蔽词拦下的发言不占音色', c.voiceLibrary.length === lib2 && !c.voiceBindings['900006'])
  await patch({ tts: { blockWords: '' } })
  drain(); dispatchEvent({ type: 'gift', uid: 900008, username: '送礼的人', giftName: '辣条', giftCount: 1, face: '', timestamp: Date.now() })
  c = store.get()
  ok('礼物不算「发言」：不抽', c.voiceLibrary.length === lib2 && !c.voiceBindings['900008'])
  await patch({ room: { anchorUid: 900012 } })
  drain(); send(900012, '主播自己发言', { username: '主播' })
  c = store.get()
  ok('主播自己发言不参与随机音色', c.voiceLibrary.length === lib2 && !c.voiceBindings['900012'])
  await patch({ room: { anchorUid: 0 } })

  console.log('\n[E] 音色页与「管理音色」里的随机音色筛选')
  const nav = await win.webContents.executeJavaScript("(() => { const t = document.querySelector('[data-nav=voices]'); if (!t) return false; t.click(); return true })()")
  ok('能进入音色页', Boolean(nav))
  const summary = await waitFor(async () => { const t = await win.webContents.executeJavaScript("(() => { const el = document.querySelector('.voice-summary'); return el ? el.textContent : '' })()"); return String(t || '').includes('随机音色使用者') ? t : false })
  ok('音色摘要里显示随机音色使用者数', Boolean(summary) && summary.includes('2 位随机音色使用者'), summary)
  const cardText = await win.webContents.executeJavaScript('document.body.innerText.includes("首次发言随机音色")')
  ok('音色页有「首次发言随机音色」卡片', cardText === true)
  const clicked = await win.webContents.executeJavaScript("(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').includes('管理音色')); if (!b) return false; b.click(); return true })()")
  ok('能打开管理音色', clicked === true)
  await waitFor(() => win.webContents.executeJavaScript("Boolean(document.querySelector('.vmodal__panel'))"))
  const chips = await win.webContents.executeJavaScript("(() => { const c = document.querySelector('.vmodal__chips'); return c ? c.innerText : '' })()")
  ok('管理音色里出现「随机音色」筛选', /随机音色/.test(String(chips)), chips)
  const chipClicked = await win.webContents.executeJavaScript("(() => { const b = [...document.querySelectorAll('.vmodal__chip')].find((x) => (x.textContent || '').includes('随机音色')); if (!b) return false; b.click(); return true })()")
  ok('能点「随机音色」筛选', chipClicked === true)
  await wait(200)
  const rowInfo = await win.webContents.executeJavaScript("(() => { const rows = [...document.querySelectorAll('.vmodal__row')]; return { n: rows.length, tags: rows.map((r) => { const t = r.querySelector('.vmodal__tag.is-random'); return t ? t.title : '' }), text: rows.map((r) => r.innerText).join('\\n') } })()")
  ok('筛选只留下 2 位随机音色使用者', rowInfo.n === 2, rowInfo.n)
  ok('每一行都标着「随机音色」且带描述提示', rowInfo.tags.every((t) => t && t.length > 20), rowInfo.tags)
  ok('行里能看到使用者昵称', rowInfo.text.includes('为 阿明 生成') && rowInfo.text.includes('为 阿红 生成'), rowInfo.text.slice(0, 300))
  await win.webContents.executeJavaScript("(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true })()")
  await wait(200)
  const closed = await win.webContents.executeJavaScript("!document.querySelector('.vmodal')")
  ok('Esc 关掉面板', closed === true)

  const toggled = await win.webContents.executeJavaScript("(() => { const row = [...document.querySelectorAll('.row')].find((r) => (r.innerText || '').includes('给首次发言的观众随机分配 MiMo 音色')); if (!row) return null; const sw = row.querySelector('button[role=switch]'); if (!sw) return null; const before = sw.getAttribute('aria-checked'); sw.click(); return { before } })()")
  ok('能找到随机音色开关', Boolean(toggled), toggled)
  await wait(300)
  const afterSwitch = await win.webContents.executeJavaScript("(() => { const row = [...document.querySelectorAll('.row')].find((r) => (r.innerText || '').includes('给首次发言的观众随机分配 MiMo 音色')); const sw = row && row.querySelector('button[role=switch]'); return sw ? sw.getAttribute('aria-checked') : null })()")
  const cfgAfter = store.get().voicePolicy.randomVoiceOnFirstSpeak
  ok('点开关能把设置写到配置里', afterSwitch === 'false' && cfgAfter === false, { afterSwitch, cfgAfter })
  await win.webContents.executeJavaScript("(() => { const row = [...document.querySelectorAll('.row')].find((r) => (r.innerText || '').includes('给首次发言的观众随机分配 MiMo 音色')); const sw = row && row.querySelector('button[role=switch]'); if (sw) sw.click(); return true })()")
  await wait(200)

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  app.exit(fail > 0 ? 1 : 0)
}
main().catch((e) => { console.error(e); console.log(`\n结果：${pass} 通过 / ${fail} 失败`); app.exit(1) })
