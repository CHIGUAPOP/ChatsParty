'use strict'
/**
 * 界面截图：起一个临时实例，把每个页面各拍一张，供改 UI 时肉眼对照。
 *
 * 为什么需要它：改布局最容易出的问题不是「报错」而是「看着怪」——
 * 行高、间距、分组这类东西，类型检查和冒烟测试一个字都不会说。
 * 这个脚本用临时 userData（绝不碰真实配置）、假弹幕数据、不联网的方式
 * 把每个页面拍下来，改之前拍一遍、改之后拍一遍。
 *
 * 用法（项目根目录）：
 *   npm run shots                     # 全部页面 → .shots/
 *   npm run shots -- music voice      # 只拍指定页面
 *   npm run shots -- --light          # 浅色模式
 *   npm run shots -- --m2             # Material 2 风格
 *   npm run shots -- --size 1100x760  # 指定窗口尺寸（默认 1440x900）
 *   npm run shots -- --float          # 顺手拍弹幕浮窗
 *   npm run shots -- --overlay        # 顺手拍 OBS 叠加层
 *   npm run shots -- voice --probe '内置默认'   # 找出含这段文字的元素及其位置
 *
 * 产物在 .shots/，可以整个删掉。脚本本身只在需要看界面时用。
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { app, BrowserWindow } = require('electron')

const argv = process.argv.slice(2)
const flag = (name) => argv.includes(name)
const opt = (name, fallback) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}
const ONLY = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--size')
const LIGHT = flag('--light')
const [W, H] = opt('--size', '1440x900').split('x').map(Number)
const OUT = path.join(__dirname, '..', '.shots')

const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-shots-'))

app.setPath('userData', tmpUserData)
app.commandLine.appendSwitch('no-sandbox')
app.commandLine.appendSwitch('use-gl', 'swiftshader')
process.env.CP_PROD = '1'
process.env.CP_E2E = '1'
// 叠加层端口错开，别去抢主播正在用的 12450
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

/** 导航栏顺序：和 src/App.tsx 的 PAGES 一致 */
const PAGES = ['connect', 'danmaku', 'music', 'voice', 'voices', 'theme', 'obs', 'about']

/** 假弹幕：把列表撑起来才看得出行高和层级 */
const FAKE_EVENTS = [
  { type: 'danmaku', uid: 10001, username: '夜航的鲸', content: '主播晚上好！今天也是准点蹲到了' },
  { type: 'danmaku', uid: 10002, username: '阿橘不加班', content: '点歌 晴天', medal: { name: '鲸鱼', level: 12 } },
  { type: 'enter', uid: 10003, username: '路过的风', content: '' },
  {
    type: 'danmaku',
    uid: 10004,
    username: '半糖去冰',
    content: '这个新界面好看多了，列表终于不挤了',
    medal: { name: '鲸鱼', level: 3 },
    isAdmin: true,
  },
  { type: 'gift', uid: 10005, username: 'wowow_233', giftName: '人气票', count: 1, price: 1 },
  { type: 'danmaku', uid: 10006, username: '键盘侠本侠', content: '哈哈哈哈哈哈这也太真实了' },
  {
    type: 'superchat',
    uid: 10007,
    username: '打赏的老板',
    content: '辛苦主播，晚饭吃了吗',
    price: 30,
  },
  { type: 'danmaku', uid: 10008, username: '一只小笼包', content: '从第一期追到现在，真的好看', medal: { name: '鲸鱼', level: 21 } },
  { type: 'guard', uid: 10009, username: '新舰长', guardName: '舰长', price: 198 },
  { type: 'danmaku', uid: 10010, username: '深夜食堂常客', content: '点歌 稻香' },
  { type: 'danmaku', uid: 10011, username: '摸鱼中', content: '666666' },
  { type: 'danmaku', uid: 10012, username: '名字特别长的观众甲乙丙丁', content: '测试一下很长的名字会不会把这一行撑破', medal: { name: '鲸鱼', level: 8 } },
]

/** 假队列：autoplay 关掉，所以只会排队不会真去联网取链 */
const FAKE_SONGS = [
  { id: 186016, name: '晴天', artists: '周杰伦', requester: '阿橘不加班' },
  { id: 186014, name: '稻香', artists: '周杰伦', requester: '深夜食堂常客' },
  { id: 1974443814, name: '起风了', artists: '买辣椒也用券', requester: '半糖去冰' },
  { id: 1330348068, name: '孤勇者', artists: '陈奕迅', requester: '一只小笼包' },
]

async function main() {
  fs.mkdirSync(OUT, { recursive: true })

  const hook = await waitFor(() => global.__cpE2E, 20000)
  if (!hook) throw new Error('CP_E2E 测试钩子没挂上')

  // 配置：关掉更新检查和自动连接，别让截图过程去联网
  hook.store.patch({
    general: { onboardingSeen: true, autoCheckUpdate: false },
    room: { roomId: '6154037', realRoomId: 6154037, title: '今晚也播到天亮', anchor: '鲸鱼', anchorUid: 10001 },
    music: { enabled: true, autoPlay: false },
    theme: { mode: LIGHT ? 'light' : 'dark', motion: 'expressive', style: flag('--m2') ? 'm2' : 'm3' },
    voiceLibrary: [
      {
        id: 'prof_demo',
        owner: 'host',
        ownerName: '',
        enabled: true,
        name: '示例音色',
        platform: 'system',
        protocol: 'system',
        baseUrl: '',
        apiKey: '',
        model: '',
        voice: 'Microsoft Huihui',
        format: 'wav',
        speed: 1,
        stylePrompt: '',
        mimoMode: 'preset',
        createdAt: Date.now(),
      },
    ],
  })

  const win = await waitFor(
    () => BrowserWindow.getAllWindows().find((w) => (w.getTitle() || '').includes('弹幕姬')),
    20000,
  )
  if (!win) throw new Error('主窗口没起来')
  const js = (code) => win.webContents.executeJavaScript(code)
  await waitFor(() => js('1').then(() => true).catch(() => false))
  await waitFor(() => js('Boolean(window.chatsparty)').catch(() => false))

  // 固定窗口尺寸：截图要能前后对比
  win.setBounds({ x: 40, y: 40, width: W, height: H })
  // 不闪到桌面上（截图走的是 webContents 自己的合成，不受窗口透明度影响）
  try {
    win.setOpacity(0)
  } catch {
    /* 不支持就算了 */
  }
  await wait(400)

  // 引导浮层：全新安装会弹，挡着整页
  await js(`(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').includes('全部跳过'))
    if (b) b.click()
    return Boolean(b)
  })()`)

  for (const ev of FAKE_EVENTS) {
    hook.dispatchEvent({ id: `shot-${Math.random().toString(36).slice(2)}`, timestamp: Date.now(), face: '', ...ev })
    await wait(60)
  }

  for (const s of FAKE_SONGS) {
    await js(
      `window.chatsparty.music.enqueue(${JSON.stringify({ id: s.id, name: s.name, artists: s.artists })}, ${JSON.stringify(s.requester)})`,
    ).catch(() => {})
    await wait(120)
  }

  const names = ONLY.length ? ONLY.filter((n) => PAGES.includes(n)) : PAGES
  const suffix = LIGHT ? '-light' : ''
  for (const name of names) {
    await js(`(() => {
      const items = [...document.querySelectorAll('.nav-rail__item')]
      const idx = ${JSON.stringify(PAGES)}.indexOf(${JSON.stringify(name)})
      if (idx >= 0 && items[idx]) items[idx].click()
      else { const logo = document.querySelector('.nav-rail__logo'); if (logo) logo.click() }
      const c = document.querySelector('.content')
      if (c) c.scrollTop = 0
      return true
    })()`)
    await wait(900)

    const img = await win.webContents.capturePage()
    const file = path.join(OUT, `${name}${suffix}.png`)
    fs.writeFileSync(file, img.toPNG())
    console.log(`  拍到 ${path.relative(process.cwd(), file)}`)

    // 长页面再拍一张滚到底的，不然只能看到上半截
    const more = await js(`(() => {
      const c = document.querySelector('.content')
      if (!c || c.scrollHeight <= c.clientHeight + 40) return false
      c.scrollTop = c.scrollHeight
      return true
    })()`)
    if (more) {
      await wait(500)
      const img2 = await win.webContents.capturePage()
      const file2 = path.join(OUT, `${name}${suffix}-2.png`)
      fs.writeFileSync(file2, img2.toPNG())
      console.log(`  拍到 ${path.relative(process.cwd(), file2)}`)
    }
  }

  // 浮窗和主界面共用同一份样式表，改了列表行高它也跟着变 —— 不看一眼不放心
  if (flag('--float')) {
    await js("window.chatsparty.float.open('danmaku')").catch(() => {})
    const fw = await waitFor(
      () => BrowserWindow.getAllWindows().find((w) => w !== win && !w.isDestroyed()),
      12000,
    )
    if (fw) {
      await waitFor(() => fw.webContents.executeJavaScript('document.readyState === "complete"').catch(() => false), 10000)
      await wait(1500)
      const img = await fw.webContents.capturePage()
      fs.writeFileSync(path.join(OUT, 'float-danmaku.png'), img.toPNG())
      console.log('  拍到 .shots\\float-danmaku.png')
    } else {
      console.log('  浮窗没起来，跳过')
    }
  }

  // 叠加层是主播画面上的东西：起服务、开一个离屏窗口把它拍下来
  if (flag('--overlay')) {
    const started = await js('window.chatsparty.overlay.start()').catch(() => null)
    const port = started && started.port
    if (port) {
      const ow = new BrowserWindow({ show: false, width: 1280, height: 720, webPreferences: { offscreen: true } })
      await ow.loadURL(`http://127.0.0.1:${port}/overlay`)
      await wait(2500)
      const img = await ow.webContents.capturePage()
      fs.writeFileSync(path.join(OUT, 'overlay.png'), img.toPNG())
      console.log('  拍到 .shots\\overlay.png')
      ow.destroy()
    } else {
      console.log('  叠加层没起来，跳过')
    }
  }

  // 探针：--probe "文字" 会把含这段文字的元素连同位置一起打出来，
  // 排查「这行字怎么被挤成竖排了」这类问题时不用靠猜
  const PROBE = opt('--probe', '')
  if (PROBE) {
    for (const name of names) {
      await js(`(() => {
        const items = [...document.querySelectorAll('.nav-rail__item')]
        const idx = ${JSON.stringify(PAGES)}.indexOf(${JSON.stringify(name)})
        if (idx >= 0 && items[idx]) items[idx].click()
        else { const logo = document.querySelector('.nav-rail__logo'); if (logo) logo.click() }
        return true
      })()`)
      await wait(600)
      const hits = await js(`(() => {
        const out = []
        for (const el of document.querySelectorAll('*')) {
          if (el.children.length) continue
          const t = (el.textContent || '').trim()
          if (!t.includes(${JSON.stringify(PROBE)})) continue
          const r = el.getBoundingClientRect()
          const cs = getComputedStyle(el)
          out.push({
            tag: el.tagName, cls: el.className, text: t.slice(0, 30),
            x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
            ws: cs.whiteSpace, writing: cs.writingMode, flex: cs.flex, display: cs.display,
          })
        }
        return out
      })()`)
      if (hits && hits.length) {
        console.log(`\n[${name}] 含「${PROBE}」的元素：`)
        for (const h of hits) console.log('  ' + JSON.stringify(h))
      }
    }
  }

  // 布局自检：把每页的关键度量打出来，改完能直接对比数字
  const metrics = await js(`(() => {
    const pick = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      return { h: Math.round(r.height), pad: cs.padding, gap: cs.gap, radius: cs.borderRadius, font: cs.fontSize }
    }
    return {
      导航栏: pick('.nav-rail'),
      导航项: pick('.nav-rail__item'),
      顶栏: pick('.top-bar'),
      卡片: pick('.card'),
      设置行: pick('.row'),
      弹幕行: pick('.danmaku-item'),
    }
  })()`)
  console.log('\n度量：')
  for (const [k, v] of Object.entries(metrics || {})) console.log(`  ${k}：${JSON.stringify(v)}`)
}

app.whenReady().then(() =>
  main()
    .catch((e) => {
      console.error('截图脚本异常：', e && e.stack ? e.stack : e)
      process.exitCode = 1
    })
    .finally(async () => {
      for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.destroy()
      await wait(300)
      try {
        fs.rmSync(tmpUserData, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
      } catch {
        /* 交给系统清理 */
      }
      setTimeout(() => app.exit(process.exitCode || 0), 200)
    }),
)
