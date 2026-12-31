'use strict'
// session 用别名：同文件里 `session` 已经是 B站会话的变量了，撞名会直接编译不过
const { app, BrowserWindow, ipcMain, shell, dialog, Tray, Menu, session: electronSession } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const { spawn, execFile } = require('node:child_process')

const { Session, Wbi } = require('./lib/http.cjs')
const { BilibiliAPI } = require('./bilibili/api.cjs')
const BVIDEO = require('./bilibili/video.cjs')
const { QrLogin, collectCredentials } = require('./bilibili/auth.cjs')
const { LiveClient } = require('./bilibili/live.cjs')
const {
  PROVIDERS,
  synthesize,
  listVoices,
  listAudioModels,
  mergeAudioModels,
  probeFish,
  canFallback,
  classifyFailure,
  missingKey,
  fishBase,
  synthPlaybackRate,
  isOpenAIRealtimeModel,
} = require('./tts.cjs')
/**
 * 真正的合成入口。默认就是 tts.cjs 那份，**只有 e2e 会替换它**（注入超时 / 402），
 * 生产代码一律走 synthesize。
 */
let synthImpl = synthesize
const V = require('./voices.cjs')
const L = require('./llm.cjs')
const { shouldSpeakNow, speakableName } = require('./speech-rules.cjs')
const { createPickQueue } = require('./voice-pick.cjs')
const LP = require('./launchpad.cjs')
const { createSpeechControl } = require('./speech-control.cjs')
const { createCatchUp, normalizeCatchUp } = require('./catch-up.cjs')
const { createTtsCache } = require('./tts-cache.cjs')
const VW = require('./viewers.cjs')
const NCM = require('./netease.cjs')
const net = require('./lib/net.cjs')
const { normalizeKey, describeKey, keySummary, keyWarnings, keyShapeWarnings } = require('./lib/keytext.cjs')
const { FaceResolver } = require('./faces.cjs')
const { EmoticonBook } = require('./emoticons.cjs')
const { Logger } = require('./log.cjs')
const { OverlayServer, OVERLAY_PANELS } = require('./overlay.cjs')
const { FloatWindows, FLOAT_PANELS } = require('./float.cjs')
const { ConfigStore, DEFAULTS: STORE_DEFAULTS } = require('./store.cjs')
const { checkLatest } = require('./update.cjs')
const pkg = require('../package.json')
const { claimAppName } = require('./app-name.cjs')

/**
 * 自报家门（名字 + AUMID）。
 *
 * 放在文件最前面：setName 会影响 userData 的落点，必须在第一次 getPath 之前。
 * 细节见 electron/app-name.cjs。
 */
claimAppName(app)

// CP_PROD=1 可以在未打包时直接加载构建产物，方便验证生产路径
const isDev = !app.isPackaged && process.env.CP_PROD !== '1'
let win = null
let store = null
let session = null
let wbi = null
let api = null
let live = null
let overlay = null
/**
 * 「谁在选音色」面板的队列（electron/voice-pick.cjs）。
 * 观众搜音色 → 候选推到 OBS 画面上；随后绑定 → 把选中那条标出来。
 * 一次只显示一条、默认 8 秒、多条排队依次放 —— 规则都在那个模块里，这里只负责推帧。
 */
const pickQueue = createPickQueue()
let pickTimer = null
let qrLogin = null
let log = null
// 网易云网页登录窗口（单例）。放在这里是为了关窗时能摘掉监听
let ncmWin = null
let ncmSession = null
/** 桌面浮窗（弹幕/观众/礼物/音乐四个）。懒建：要用才起窗口，配置里没开过就不占一个窗口 */
let floats = null
// 是我们自己关的（登录成功）还是用户手动关的。用户手动关要通知界面解除「等待登录中」
let ncmClosedByUs = false
const NCM_LOGIN_PARTITION = 'persist:ncm-login'

// 播报队列和「跳过」状态机都在里面（electron/speech-control.cjs）
const speech = createSpeechControl()
let lastSpeakAt = 0
/** TTS 结果缓存。bootstrap 里创建（要用到 userData 路径） */
let ttsCache = null
let cachePruneTimer = null

/* ------------------------------ 点歌 ------------------------------ */
// 队列放主进程：观众点歌是从弹幕来的，渲染进程可能根本没打开音乐页
const musicQueue = []
let musicCurrent = null
/**
 * 拥有播放权的窗口推来的最后一条进度心跳（原样存底，随快照下发）。
 * 浮窗这类窗口是**按需新建**的：它挂载时东西可能已经在别的窗口播到一半 ——
 * 不把这份进度带给它，它接管播放权那一刻就会从头播（用户实测报过）。
 */
let musicLastTick = null

/**
 * 队列条目的编号，**只增不减**。
 *
 * 身份判定不能只看 `kind:id`：同一首歌被两个人先后点了、或者同一个人隔一会儿
 * 又点一次，两条条目的 id 一模一样 —— 渲染层推进 effect 依赖的是
 * `state.current?.id`，id 没变 effect 就不重跑，第二条永远不会启动
 * （队列里明明还有一条，画面却停在最后一帧上不动）。
 * 给每条入队的东西一个真正的唯一编号，这种「重复点同一首」才走得通。
 */
let musicQidSeq = 0

/**
 * 当前视频条目已解析的整条播放地址（key → url）。
 * 叠加层要在 OBS 里直接放画面，而 bilivideo CDN 认 Referer —— OBS 浏览源
 * 发出的请求我们管不着，只能让流从本进程的 overlay 服务代理出去（见
 * overlay.cjs 的 /stream/video 路由）。e2e 下 videoAudioProvider 返回
 * data: URL，叠加层对它直连（data: 没有 Referer 一说）。
 */
/**
 * 视频流地址缓存。**必须带过期时间**：B 站这条 URL 自带签名时效（约 2 小时），
 * 以前缓存永不过期 —— 同一个视频隔很久再点，就是拿着过期地址去 403，
 * 用户看到的是「点了没反应 / 卡在一帧不动」。这里按 90 分钟作废，留点余量。
 */
const STREAM_TTL_MS = 90 * 60 * 1000
/** key -> { url, at } */
const musicStreamCache = new Map()
/** 实际拿到的清晰度（qn 码）。要 1080P 也可能被 B 站夹成 720P，界面得显示真拿到的那档 */
const musicStreamQuality = new Map()
/** 防并发重解：同一 key 的解析在途时不再起第二份 */
const musicStreamInflight = new Map()

/** 取缓存里的流地址，过期就地丢掉。没有/过期都返回 null */
function cachedStream(key) {
  const hit = musicStreamCache.get(key)
  if (!hit) return null
  if (Date.now() - hit.at > STREAM_TTL_MS) {
    musicStreamCache.delete(key)
    musicStreamQuality.delete(key)
    return null
  }
  return hit.url || null
}

/** 配置里请求的清晰度（qn）。认不出的值退到默认档 720P */
function videoQualityWanted() {
  return BVIDEO.normalizeQuality(store.get().video?.quality)
}

function musicKeyOf(v) {
  return `${v && v.kind === 'video' ? 'video' : 'song'}:${(v && v.id) ?? 0}`
}

/**
 * 队列条目的**身份串**（和渲染层 `keyOf` 同一口径：qid 优先，老数据回落 kind:id）。
 *
 * 注意它跟 `musicKeyOf` 不是一回事，别混用：
 *  - `musicKeyOf` 按「内容」认（kind:id），给流缓存用 —— 同一条视频点两次该共用一条流；
 *  - 这个按「队列里的这一条」认（带 qid），给心跳比对用 —— 同一条视频点两次是两条。
 *
 * 以前叠加层和 e2e 都自己拼 `'video:' + id` 去比心跳，一改口径就全对不上
 * （心跳对不上 → OBS 中途连上时不补进度；e2e 直接等不到那帧）。统一从快照拿。
 */
function musicItemKey(it) {
  if (!it) return ''
  const k = it.kind === 'video' ? 'video' : 'song'
  const q = Number(it.qid) || 0
  return q > 0 ? `${k}#${q}` : `${k}:${it.id ?? 0}`
}

async function resolveVideoStream(v) {
  const key = musicKeyOf(v)
  const cached = cachedStream(key)
  if (cached) return cached
  if (musicStreamInflight.has(key)) return musicStreamInflight.get(key)
  const p = (async () => {
    try {
      const cfg = store.get()
      ensureSession()
      let r
      if (typeof videoAudioProvider === 'function') r = await videoAudioProvider(v || {})
      else r = await BVIDEO.videoPlayUrl(v || {}, { session, mode: net.resolveMode('bilibili', cfg), qn: videoQualityWanted() })
      // 渲染层那条路（music:videoAudio）返回 { url, quality }，这里统一取 url
      const url = r && typeof r === 'object' ? r.url : r
      if (typeof url === 'string' && url) {
        musicStreamCache.set(key, { url, at: Date.now() })
        const q = Number(r && r.quality) || 0
        if (q) musicStreamQuality.set(key, q)
      }
      return url || null
    } catch {
      return null
    } finally {
      musicStreamInflight.delete(key)
    }
  })()
  musicStreamInflight.set(key, p)
  return p
}

/** 当前条目是视频就把流地址备好。pushMusicState 每次都问一声，缓存/在途去重兜着 */
function ensureCurrentStream() {
  if (!musicCurrent || musicCurrent.kind !== 'video') return
  const key = musicKeyOf(musicCurrent)
  if (cachedStream(key) || musicStreamInflight.has(key)) return
  resolveVideoStream(musicCurrent).then((url) => {
    // 解析期间可能已经切了条目 —— key 对不上就别把旧流推出去
    if (url && musicCurrent && musicKeyOf(musicCurrent) === key) pushMusicState()
  })
}

function musicSnapshot() {
  const isVideo = Boolean(musicCurrent && musicCurrent.kind === 'video')
  const key = musicKeyOf(musicCurrent)
  const stream = isVideo ? cachedStream(key) : null
  // 实际拿到的清晰度（不是用户选的那档）—— 界面拿它显示「这条现在是 720P」
  const streamQuality = isVideo ? Number(musicStreamQuality.get(key)) || 0 : 0
  return {
    items: musicQueue.slice(),
    current: musicCurrent,
    /** 当前条目的身份串（心跳 `tick.key` 就是它）。别让外面自己拼 `'video:'+id` */
    itemKey: musicItemKey(musicCurrent),
    queued: musicQueue.length,
    tick: musicLastTick,
    stream,
    streamQuality,
  }
}

/**
 * 清晰度改了：所有缓存的流都作废（旧流是上一个清晰度），
 * 让渲染层按新的重取一次，正在播的那条也重新解析（进度由渲染层自己接回去）。
 */
async function applyVideoQualityChange() {
  musicStreamCache.clear()
  musicStreamQuality.clear()
  // 先喊一声：渲染层清掉自己那份流缓存，重新取流（此时配置已经是新的了）
  send('music:reload')
  if (musicCurrent && musicCurrent.kind === 'video') {
    await resolveVideoStream(musicCurrent)
    pushMusicState()
  }
}

/** 当前歌词的一份快照。渲染层推过来，广播给 OBS 用 */
let lyricState = { songId: 0, lines: [], index: -1, text: '', playing: false }

function pushLyric() {
  if (overlay) overlay.broadcast('lyric', snapshotLyric())
}

/** 给叠加层用的歌词帧。整个 lines 数组不发 —— OBS 只需要当前行附近的几句 */
function snapshotLyric() {
  const { index, lines, playing } = lyricState
  if (!lines.length) return { songId: lyricState.songId, index: -1, text: '', playing }
  return {
    songId: lyricState.songId,
    index,
    text: lyricState.text,
    playing,
    lines: lines.map((l) => l.text),
    times: lines.map((l) => l.time),
  }
}

/* ---------------------------- 音色选择面板 ----------------------------
   观众发 `#音色列表 关键词` 时，把候选摆到 OBS 画面上；他随后 `#绑定 2`，
   面板就把第 2 条标出来。主进程持有整条队列（谁是当前、还剩几秒、后面排着几条），
   叠加层永远只管画推给它的那一帧 —— 这样多开几个 OBS 源也是同一份状态。 */

/** 把当前这一帧推给所有叠加层客户端 */
function pushPick() {
  if (overlay) overlay.broadcast('voicepick', pickQueue.snapshot())
}

/**
 * 过期换人靠这个心跳。250ms 一次：面板的存活精度到这个量级就够了，
 * 再密只是白占 CPU。没事发生时 prune 返回 false，一帧都不推。
 * 队列空了就自己停掉 —— 没人用这个功能时不该有个定时器一直在转。
 */
function startPickTimer() {
  if (pickTimer) return
  pickTimer = setInterval(() => {
    if (pickQueue.prune(Date.now())) pushPick()
    if (!pickQueue.size()) stopPickTimer()
  }, 250)
  // 别为了一个提示面板把进程钉住不退出
  if (pickTimer.unref) pickTimer.unref()
}

function stopPickTimer() {
  if (!pickTimer) return
  clearInterval(pickTimer)
  pickTimer = null
}

/**
 * 有人搜了一批音色 → 排队展示。
 * @param {{uid?:number|string, who?:string, keyword?:string, hits?:Array}} item
 */
function announcePick(item) {
  const ttl = Number(store?.get()?.overlay?.voicePickTtlMs)
  if (ttl > 0) pickQueue.setTtl(ttl)
  pickQueue.push(item)
  startPickTimer()
  pushPick()
}

/**
 * 这个人选完了。n 是候选里的序号（1 起）；failed 是失败原因。
 * 没有对应的面板（比如他自己直接发名字绑的、没搜过）就什么都不做。
 */
function settlePick(uid, result) {
  if (pickQueue.resolve(uid, result)) pushPick()
}

function pushMusicState() {
  // 当前条目是视频就顺手把流地址备上（异步，好了会再推一帧）
  ensureCurrentStream()
  const snap = musicSnapshot()
  send('music:state', snap)
  // OBS 那边也要跟着变：换歌、有人点歌都得立刻反映到画面上
  if (overlay) overlay.broadcast('music', snap)
}

/**
 * 播过的歌留一份底 —— 「上一首」要从这儿取。
 * 队列本身是「还没播的」，播完就 shift 掉了，不留底就再也回不去了。
 */
const musicHistory = []
const MUSIC_HISTORY_MAX = 20

/** 取下一首来播。没有就置空。换了条目，旧心跳就作废（不能拿去给新条目续播） */
function musicAdvance() {
  if (musicCurrent) {
    musicHistory.push(musicCurrent)
    while (musicHistory.length > MUSIC_HISTORY_MAX) musicHistory.shift()
  }
  musicCurrent = musicQueue.shift() || null
  musicLastTick = null
  // 旧条目的流地址跟着作废（B 站流 URL 本身带签名时效，留着也是误导）
  musicStreamCache.clear()
  return musicCurrent
}

/**
 * 回到上一首。队列是「还没播的」，播完就丢了 —— 所以要靠 musicHistory 那份底。
 * 现在这首放回队首（它等会儿还会再播一遍），心跳和流缓存一起作废。
 *
 * 放在模块层是为了让 e2e 的钩子也能调它 —— 测试要的是同一套逻辑，不是复制一份。
 */
function musicPrev() {
  const back = musicHistory.pop()
  if (!back) return musicSnapshot()
  if (musicCurrent) musicQueue.unshift(musicCurrent)
  musicCurrent = back
  musicLastTick = null
  musicStreamCache.clear()
  pushMusicState()
  return musicSnapshot()
}

/* ------------------------ 网易云网页登录 ------------------------ */

/** 登录窗口里用到的浏览器标识。带 Electron 字样容易被网站判成爬虫，伪装成普通 Chrome */
const NCM_LOGIN_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

/** Cookie 罐里那份「登录凭证」有没有拿到。拿到就立刻存，不等用户点什么 */
async function tryCollectNeteaseCookie(reason) {
  if (!ncmSession) return false
  let jar = []
  try {
    jar = await ncmSession.cookies.get({ url: 'https://music.163.com' })
  } catch {
    return false
  }
  const cookie = NCM.cookieFromJar(jar)
  if (!cookie) return false

  store.patch({ music: { cookie } })
  log?.info('[music] 已从网页登录拿到 Cookie（' + reason + '）')
  // 顺手查一次账号，让界面能立刻显示「已登录 某某」，不用再点一次检测
  let account = null
  try {
    account = await NCM.accountInfo({ cookie, mode: (store.get().proxy?.mode === 'system' ? 'system' : 'direct') })
  } catch {
    /* 查不到不影响保存，界面会自己再查 */
  }
  send('music:login', {
    ok: true,
    cookie,
    nickname: account?.nickname || '',
    vip: Boolean(account?.vip),
  })
  closeNeteaseLogin()
  return true
}

function openNeteaseLoginWindow() {
  ncmSession = electronSession.fromPartition(NCM_LOGIN_PARTITION)

  // 登录页一写 Cookie 就会被通知到，比定时轮询及时得多
  const onCookieChanged = (event, cookie, cause, removed) => {
    if (removed || !cookie || cookie.name !== 'MUSIC_U') return
    tryCollectNeteaseCookie(cause === 'explicit' ? '页面写入' : '登录成功')
  }
  ncmSession.cookies.on('changed', onCookieChanged)

  const w = new BrowserWindow({
    width: 960,
    height: 720,
    minWidth: 720,
    minHeight: 560,
    title: '登录网易云音乐 · ChatsParty',
    parent: win && !win.isDestroyed() ? win : undefined,
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    ...appIcon(),
    webPreferences: {
      // 独立分区：和主窗口的 Cookie 隔开，也不会被别的站点串
      partition: NCM_LOGIN_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      // 官网自己的页面要跑脚本，不能禁；它不是我们渲染层，不存在注入风险
      sandbox: false,
    },
  })
  w.webContents.setUserAgent(NCM_LOGIN_UA)

  // 兜底：cookie 事件万一漏了，页面每次跳完转也再看一眼
  w.webContents.on('did-navigate', () => tryCollectNeteaseCookie('页面跳转'))
  w.webContents.on('did-fail-load', (_e, code, desc) => {
    if (code === -102 || /CONNECTION|NAME_NOT_RESOLVED|TIMEOUT/i.test(String(desc))) {
      send('music:login', { ok: false, message: '打不开网易云官网，检查网络后重试' })
    }
  })

  w.on('closed', () => {
    if (ncmSession) {
      ncmSession.cookies.removeListener('changed', onCookieChanged)
      ncmSession = null
    }
    ncmWin = null
    // 用户半路把窗口关了（没登录成功）也要回一声，否则界面一直卡在「等待登录中」。
    // 登录成功那条路径是我们自己 close 的，ncmClosedByUs 为真，这里就不要再报「取消」。
    if (!ncmClosedByUs) send('music:login', { ok: false, cancelled: true, message: '已取消登录' })
    ncmClosedByUs = false
  })

  w.loadURL('https://music.163.com/#/login')
  return w
}

function closeNeteaseLogin() {
  if (ncmWin && !ncmWin.isDestroyed()) {
    ncmClosedByUs = true
    ncmWin.close()
  }
}

/**
 * 点歌：从搜索结果里挑一首能播的，放进队列。
 *
 * 队列里不只有歌 —— B 站视频（BV 号）也走同一条队列，用 `kind` 区分：
 * 歌交给网易云取音频地址，视频交给渲染层内嵌官方播放器。
 * 对队列来说它们都是「一条要播的东西」，顺序、上限、移除规则完全一样。
 */
function musicEnqueue(song, requester, opts = {}) {
  const cfg = store.get()
  const m = cfg.music || {}
  const source = opts.source === 'playlist' || opts.source === 'self' ? opts.source : 'request'
  const playlistCount = musicQueue.filter((it) => itemSource(it) === 'playlist').length
  if (source === 'playlist') {
    // 歌单自己的上限。默认 50 —— 几百首的歌单全塞进来，队列面板和 OBS 都装不下
    const cap = Number(m.playlist?.maxEnqueue) || 50
    if (playlistCount >= cap) return { ok: false, reason: 'playlist-full' }
  } else {
    // 队列上限只数观众 / 主播自己点的：歌单是背景，不该把观众的名额挤掉
    const max = Number(m.maxQueue) || 20
    if (musicQueue.length - playlistCount >= max) return { ok: false, reason: 'full' }
  }
  // 每条都盖上唯一编号（qid）：重复点同一首歌也必须是两条不同的条目
  const qid = ++musicQidSeq
  const tail = { source, requester: requester || '', at: Date.now() }
  const item =
    song?.kind === 'video'
      ? {
          qid,
          kind: 'video',
          // 视频的 id 用 cid（同一稿件的不同分 P cid 不同，天然唯一）
          id: Number(song.cid) || Number(song.id) || 0,
          bvid: song.bvid || '',
          cid: Number(song.cid) || 0,
          name: song.title || song.name || '',
          // 视频没有「歌手」，这一栏显示 UP 主 —— 界面上那行字本来就是给「谁做的」留的
          artists: song.up ? `UP：${song.up}` : 'B 站视频',
          durationText: song.durationText || '',
          duration: Number(song.duration) || 0,
          picUrl: song.pic || song.picUrl || '',
          ...tail,
        }
      : {
          qid,
          kind: 'song',
          id: Number(song.id),
          name: song.name || '',
          artists: song.artists || '',
          durationText: song.durationText || '',
          picUrl: song.picUrl || '',
          ...tail,
        }
  if (source === 'playlist') {
    musicQueue.push(item)
  } else {
    // 观众 / 主播点的插到第一首歌单条目之前；队列里没有歌单就照旧追加到末尾
    const at = musicQueue.findIndex((it) => itemSource(it) === 'playlist')
    if (at < 0) musicQueue.push(item)
    else musicQueue.splice(at, 0, item)
  }
  // 队列空着并且开着自动播放 → 立刻开播。
  // 整单入队时由调用方统一处理（传 defer）：否则第一条进来就自动开播，
  // 调用方再 advance 一次就把第一首跳过去了。
  if (!opts.defer && !musicCurrent && m.autoPlay !== false) musicAdvance()
  pushMusicState()
  return { ok: true, position: musicQueue.indexOf(item) + 1 }
}

/** 队列里的这一条是哪一类。老配置（没有 kind 字段）一律当歌 */
function itemKind(it) {
  return it?.kind === 'video' ? 'video' : 'song'
}

/**
 * 队列条目的来源。老数据（没有 source 字段）一律当观众点歌。
 *  - request  观众在弹幕里点的：占 maxQueue、按人冷却、要回执和播报
 *  - self     主播在界面上自己搜了点的：和观众同一套上限，但不播报
 *  - playlist 主播从自己的歌单放进去的：自己的上限，不占观众名额
 */
function itemSource(it) {
  const s = it?.source
  return s === 'playlist' || s === 'self' ? s : 'request'
}

/** Fisher–Yates 洗牌（原地）。随机播放用：把整单打乱再放 */
function shuffleInPlace(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const tmp = list[i]
    list[i] = list[j]
    list[j] = tmp
  }
  return list
}

/**
 * 取视频播放地址的实现（music:videoAudio 的真身是 BVIDEO.videoPlayUrl）。
 * 提到模块层是因为 CP_E2E 的钩子要换掉它 —— e2e 用本地 data: URL 桩取流，
 * 不联网也能验「真渲染层引擎 + 真 <video>」的整条链路。
 */
let videoAudioProvider = null
const lastTextAt = new Map()
const userLastSpeak = new Map()

// { 观众标识: 上次点歌时间 }，防止一个人把歌单刷满
const musicCooldown = new Map()
/** { 观众标识: 上次「点太快」提示时间 }。被挡下来也要说一声，但提示本身得限流 */
const musicNotice = new Map()

/**
 * 点歌被节流挡下来时说一声。
 *
 * 以前是纯 return：观众发完「点歌 晴天」看不到任何反馈，只当自己没发出去，
 * 于是反复重发 —— 反而把冷却刷得更长。提示自己也要限流（10 秒一条），
 * 否则刷屏的人能把回执刷满。
 */
async function notifyMusicCooldown(id, waitMs) {
  const cfg = store.get()
  if (cfg.music?.replyInChat === false) return
  const now = Date.now()
  if (now - (musicNotice.get(id) || 0) < 10000) return
  musicNotice.set(id, now)
  const left = Math.max(1, Math.ceil(waitMs / 1000))
  await replyChat(`点太快啦，${left} 秒后再点吧`, { force: true })
}

const faceQueue = []
let faceBusy = 0
// 头像 bytes 的解析结果，原 URL -> data URL，跨事件复用
let faces = null
const faceDispatched = new Set()

/**
 * 表情图册。弹幕里的「[表情名]」靠它换成图片 —— 弹幕包自带的 `meta.emots`
 * 只覆盖一部分（键格式还不统一），见 electron/emoticons.cjs 顶上的说明。
 */
let emoticons = null
function ensureEmoticons() {
  if (emoticons) return emoticons
  emoticons = new EmoticonBook({ getSession: () => session, log })
  emoticons.onChange = (book) => {
    // 界面与叠加层是两份渲染进程，各自维护一份图册；换代时两份都要换
    send('emoticons:changed', book)
    if (overlay) overlay.broadcast('emoticons', book)
  }
  return emoticons
}

/** 拉一次图册。只在前台「已经知道房间、已经登录」的时机调用，失败静默 */
function refreshEmoticons(force = false) {
  const roomId = Number(store?.get?.().room?.realRoomId) || 0
  if (!session) return
  ensureEmoticons()
    .refresh(roomId, { force })
    .catch(() => {})
}

/**
 * B站图床有防盗链，界面这边（file:// 或 OBS 的 127.0.0.1）直接 <img src> 会拿到 403。
 * 统一由主进程带 Referer 抓回来转成 data: 地址，一个 URL 只抓一次。
 */
/**
 * 头像缓存落盘的位置。放在 userData 下，不进加密配置 ——
 * 里面是 B 站公开头像，不是任何隐私数据。
 */
function facesCacheFile() {
  return path.join(app.getPath('userData'), 'faces-cache.json')
}

function ensureFace(src) {
  if (!src || faceDispatched.has(src)) return
  faceDispatched.add(src)
  if (!faces) faces = new FaceResolver({ cacheFile: facesCacheFile() })

  // 上次抓到的先给界面：重启之后不用等网络，弹幕里的头像立刻就显示出来。
  // 这一步是「还没拉取到就先用之前缓存的」的那份旧图。
  const cached = faces.cached(src)
  if (cached) {
    send('live:face', { src, data: cached })
    if (overlay) overlay.broadcast('face', { src, data: cached })
  }

  // 再去刷一次新的 —— 重新启动后才会有这个动作（faceDispatched 保证一个会话只刷一次）。
  // 新的还没回来之前，界面显示的还是上面那份旧缓存；刷失败也保留旧的。
  faces
    .refresh(src)
    .then((data) => {
      if (!data) {
        log?.warn('[face] 下载失败（图床防盗链或网络问题）', src.slice(0, 70))
        return
      }
      // 不再「和缓存一样就跳过」：那次推送要是发生在某个窗口订阅 live:face 之前，
      // 跳过就等于这个头像永远到不了它那边（主窗口启动时最容易撞上）。
      send('live:face', { src, data })
      if (overlay) overlay.broadcast('face', { src, data })
    })
    .catch(() => {})
}

// 观众最近一次搜索的结果，供「#绑定 3」这种按序号选；超过 5 分钟作废
const searchCache = new Map()
const SEARCH_TTL = 5 * 60 * 1000
// 命令冷却，防止有人连着刷把 API 额度打满。
// 键是「谁 + 哪条指令」：同一个人换完音色还能马上反悔，但同一条指令不能连刷。
const commandCooldown = new Map()
// 被冷却挡下时发过一次提示就别再发，否则刷屏的人能把回执刷满
const cooldownNotice = new Map()

/**
 * 命令冷却时长（毫秒）。
 * 界面上那个滑块的 min 就是 0，语义是「不限制」，所以这里不能再用 `|| 5000` ——
 * `0 || 5000` 等于 5000，用户把滑块拖到 0 却一点变化都看不到。
 */
function cooldownOf(policy) {
  const n = Number(policy?.cooldownMs)
  if (!Number.isFinite(n) || n < 0) return 5000
  return n
}
// 每天的音色设计额度，跨天自动重置
let designState = { date: '', used: 0 }
// 往直播间发回执要节流，发太快会被 B站判定刷屏
let lastReplyAt = 0

/* ------------------------------- 窗口 ------------------------------- */

let tray = null
/** 「已经缩到托盘」这句提示只说一次，之后每次都弹就是骚扰 */
let trayHinted = false
/** 真要退出的标志。点×被拦成「缩到托盘」，托盘菜单里的退出才置它 */
let quitting = false

/**
 * 托盘图标文件在哪。
 *
 * build/ 不进 asar（exe 的图标是 electron-builder 拿 build/icon.ico 烧进去的），
 * 所以打包后 build/icon.png 根本不存在 —— 托盘会变成一个空白图标，而用户是
 * 靠它把窗口找回来的，等于点了×就失联。三条路依次兜：
 *   打包后 → extraResources 拷出去的 resources/tray-icon.png
 *   再兜   → electron/tray-icon.png（跟代码一起进 asar，开发时用的就是这个）
 *   最后   → 开发目录下的 build/icon.png
 */
function trayIconPath() {
  if (app.isPackaged && process.resourcesPath) {
    const packed = path.join(process.resourcesPath, 'tray-icon.png')
    if (fs.existsSync(packed)) return packed
  }
  const bundled = path.join(__dirname, 'tray-icon.png')
  if (fs.existsSync(bundled)) return bundled
  const dev = path.join(__dirname, '..', 'build', 'icon.png')
  return fs.existsSync(dev) ? dev : ''
}

/** 把主界面找回来。窗口被 destroy 过（理论上不会）就重建一个 */
function showMainWindow() {
  if (!win || win.isDestroyed()) {
    createWindow()
    return
  }
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  win.focus()
}

function ensureTray() {
  if (tray && !tray.isDestroyed()) return tray
  const iconPath = trayIconPath()
  if (!iconPath) return null
  tray = new Tray(iconPath)
  tray.setToolTip('ChatsParty · 弹幕姬')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示主界面', click: () => showMainWindow() },
      { type: 'separator' },
      { label: '退出', click: () => quitApp() },
    ]),
  )
  // Windows 上左键单击是 click，双击是 double-click —— 两个都接住，别让人觉得点了没反应
  tray.on('click', () => showMainWindow())
  tray.on('double-click', () => showMainWindow())
  return tray
}

/** 只在真退出时撤掉托盘图标 —— 用户要的是常驻在右下角，不是关掉窗口才出现 */
function destroyTray() {
  if (!tray) return
  try {
    tray.destroy()
  } catch {}
  tray = null
}

function quitApp() {
  quitting = true
  app.quit()
}

/**
 * 窗口与任务栏图标。
 *
 * 开发时读仓库里的 `build/icon.png`；打包后这个文件不在 asar 里（exe 自带图标，
 * 由 electron-builder 用 `build/icon.ico` 烧进去），所以必须先 existsSync 兜一下——
 * 直接把不存在的路径交给 Electron，控制台会一直刷 "Failed to load image" 警告。
 */
function appIcon() {
  const p = path.join(__dirname, '..', 'build', 'icon.png')
  return fs.existsSync(p) ? { icon: p } : {}
}

function createWindow() {
  const cfg = store.get()
  win = new BrowserWindow({
    width: cfg.window?.width || 1180,
    height: cfg.window?.height || 780,
    // 最小尺寸压得比较低：窗口得能拉到很窄很高、很宽很矮的各种比例，
    // 里面的布局自己会适配（见 styles.css 末尾的窄屏/矮屏规则）。
    minWidth: 480,
    minHeight: 360,
    title: 'ChatsParty · 弹幕姬',
    backgroundColor: '#101014',
    autoHideMenuBar: true,
    ...appIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  })

  win.on('resize', () => {
    const [w, h] = win.getSize()
    store.patch({ window: { width: w, height: h } })
  })

  // 点× = 收进右下角托盘，后台继续跑。弹幕姬是要一直挂着收弹幕、念弹幕、放点歌的，
  // 主播点×多半只是想把窗口收起来，不是想停掉。
  //
  // 窗口**不留任务栏按钮**（hide 而不是 minimize）：留一个最小化的窗口在任务栏里，
  // 看着像「还开着」却点不出内容，反而像界面卡死了。托盘图标是常驻的（启动就建），
  // 窗口收起来、叫回来它都一直在右下角。
  //
  // 彻底退出：右键托盘图标 → 「退出」（quitApp）。
  win.on('close', (e) => {
    if (quitting) return
    if (store?.get()?.general?.closeToTray === false) return
    // 托盘图标建不起来（找不到图标文件）就没地方把窗口找回来 —— 那就照常关，
    // 宁可把应用退掉，也不能把界面藏得再也找不着
    if (!ensureTray()) return
    e.preventDefault()
    win.hide()
    if (!trayHinted) {
      trayHinted = true
      // 头一次收进去得说一声，不然用户不知道上哪儿把窗口找回来
      try {
        tray.displayBalloon({
          title: 'ChatsParty',
          content: '已收到右下角托盘，弹幕姬还在后台收弹幕。点托盘图标恢复界面；要退出就右键托盘图标选「退出」。',
        })
      } catch {}
    }
  })


  // 浮窗是个常驻小窗，它开着的时候「所有窗口都关了」这个信号永远等不到 ——
  // 结果就是主界面关了、进程还在后台跑，任务栏里又看不见。所以主窗口没了就整个退出。
  win.on('closed', () => {
    // 主窗口没了就是要退出：先告诉浮窗「别把开关拨回关」，
    // 不然退出时浮窗被系统关掉会把「哪几扇开着」「怎么合并的」一起抹掉，
    // 下次启动浮窗就全收回软件里了（用户实测）
    if (floats) {
      floats.shutdown()
      floats.closeAll()
    }
    if (process.platform !== 'darwin') app.quit()
  })

  // 头像缓存整包补发给主窗口：ensureFace 一个头像只广播一次（faceDispatched 挡着），
  // 推送要是发生在渲染层订阅 live:face 之前（比如启动时登录信息先到），
  // 这个头像本会话就再也到不了 —— 主窗口以前没有浮窗那段补发，所以侧栏头像一直空着。
  win.webContents.on('did-finish-load', () => {
    try {
      const cached = faces ? [...faces.cache] : []
      for (const [src, data] of cached) {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
          win.webContents.send('live:face', { src, data })
        }
      }
    } catch {
      /* 补发失败只是头像变占位，不影响别的 */
    }
  })

  if (isDev) {
    win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
      if (level === 'error' || level === 3 || level === 2) {
        console.log(`[renderer:${level}] ${message} @ ${sourceId}:${line}`)
      }
    })
    win.webContents.on('did-fail-load', (_e, code, desc) => console.log(`[renderer] 加载失败 ${code} ${desc}`))
    win.loadURL('http://127.0.0.1:5180')
  } else {
    win.loadFile(path.join(__dirname, '..', 'dist-renderer', 'index.html'))
  }
}

/**
 * 关窗后主进程的那几个定时器/队列还会再跑几拍，
 * 此时 webContents 已经没了，直接 send 会抛 "Render frame was disposed"。
 */
function send(channel, payload) {
  /**
   * 广播给所有窗口，不只是主窗口 —— 浮窗也是渲染层本尊（同一个 preload），
   * float:state / config:changed / 弹幕事件这些它同样要收。
   * 窗口正在关闭时 send 会抛 "Render frame was disposed"，逐个 try。
   */
  for (const w of BrowserWindow.getAllWindows()) {
    try {
      if (!w.isDestroyed() && !w.webContents.isDestroyed()) {
        w.webContents.send(channel, payload)
      }
    } catch {
      /* 这个窗口已经在关闭了，丢掉这一帧就行 */
    }
  }
}

/**
 * 主进程自己改了配置时要回传给界面。
 * 界面上的 config 只在它自己调 patch 时才更新 —— 主进程（连接成功写入房间信息、
 * 兜底模型改写、叠加层端口顺延）改的那份，界面永远看不到，还一直显示旧值。
 */
function pushConfig() {
  send('config:changed', store.get())
}

/* ---------------------------- B站 会话初始化 ---------------------------- */

function ensureSession() {
  if (session) return
  session = new Session()
  wbi = new Wbi(session)
  api = new BilibiliAPI(wbi, session)
  api.onFaceMiss = (mid, why) => log?.warn('[face] 头像补查失败', { mid, why })

  const cred = store.get().credentials || {}
  const halfYear = 15552000
  const twoYear = 63072000
  if (cred.SESSDATA) {
    session.jar.set(`SESSDATA=${encodeURIComponent(cred.SESSDATA)}; Domain=.bilibili.com; Path=/; Max-Age=${halfYear}`)
  }
  if (cred.bili_jct) session.jar.set(`bili_jct=${cred.bili_jct}; Domain=.bilibili.com; Path=/; Max-Age=${halfYear}`)
  if (cred.DedeUserID) session.jar.set(`DedeUserID=${cred.DedeUserID}; Domain=.bilibili.com; Path=/; Max-Age=${halfYear}`)
  if (cred.buvid3) session.jar.set(`buvid3=${cred.buvid3}; Domain=.bilibili.com; Path=/; Max-Age=${twoYear}`)
  if (cred.buvid4) session.jar.set(`buvid4=${cred.buvid4}; Domain=.bilibili.com; Path=/; Max-Age=${twoYear}`)

  if (cred.SESSDATA) {
    log?.info('[auth] 恢复已保存凭据', {
      DedeUserID: cred.DedeUserID,
      savedAt: cred.savedAt ? new Date(cred.savedAt).toLocaleString('zh-CN') : 0,
    })
  }
  if (store.loadError) log?.error('[store] 上次保存的配置文件没能读回来', store.loadError)
}

/**
 * 把当前 Cookie 罐里的凭据落盘。
 *
 * 关键是「不破坏」：拿到的新值为空但本地已有值时保持原样。
 * 以前的写法无条件覆盖，任何一次在凭据还没建立时触发的保存，都会把登录状态洗掉。
 *
 * @param {'merge'|'overwrite'} policy merge=保留旧值，overwrite=无条件写（退出登录用）
 */
function persistCredentials(policy = 'merge') {
  const current = collectCredentials(session)
  const saved = store.get().credentials || {}
  const next = { ...current }

  if (policy === 'merge') {
    for (const k of ['SESSDATA', 'bili_jct', 'DedeUserID', 'buvid3', 'buvid4']) {
      if (!next[k] && saved[k]) next[k] = saved[k]
    }
  }

  const had = Boolean(saved.SESSDATA)
  const has = Boolean(next.SESSDATA)
  // 既没有新增也没有变化就不用反复写盘
  if (policy === 'merge' && had === has && next.SESSDATA === saved.SESSDATA && next.bili_jct === saved.bili_jct) {
    return false
  }

  next.refreshToken = saved.refreshToken || ''
  next.savedAt = Date.now()
  const ok = store.patch({ credentials: next })
  if (store.saveError) {
    log?.error('[auth] 凭据保存失败', store.saveError)
    return false
  }
  log?.info('[auth] 凭据已写入', { has, DedeUserID: next.DedeUserID || '', ok: Boolean(ok) })
  // 连接页要显示「已保存到本机（时间）」，这份 savedAt 是主进程写的
  pushConfig()
  return true
}

/** 每次拿到「确实已登录」的响应都顺手补一次持久化，防止某次写入时机错过 */
function rememberIfLoggedIn(navData) {
  if (navData?.isLogin) {
    persistCredentials('merge')
    // 两个表情面板都要登录态，登录成功才能拿到；没登录时调用只会白跑一次
    refreshEmoticons()
  }
  return Boolean(navData?.isLogin)
}

/* ------------------------------ 头像补全 ------------------------------ */

function enqueueFace(uid, cb) {
  if (!uid) return cb?.('')
  faceQueue.push({ uid, cb })
  pumpFace()
}

function pumpFace() {
  while (faceBusy < 2 && faceQueue.length) {
    const job = faceQueue.shift()
    faceBusy++
    api
      .getUserFace(job.uid)
      .then((face) => job.cb?.(face))
      .catch(() => job.cb?.(''))
      .finally(() => {
        faceBusy--
        setTimeout(pumpFace, 120)
      })
  }
}

/* ------------------------------ 弹幕接入 ------------------------------ */

const BILI_COOKIE_NAMES = ['SESSDATA', 'bili_jct', 'DedeUserID', 'buvid3', 'buvid4']

/**
 * 把登录凭据同步一份给**浏览器**（渲染层的默认会话）。
 *
 * 为什么需要这一步：我们扫码登录拿到的 Cookie 只存在自己的 Cookie 罐里
 * （见 ensureSession），主进程发请求时手动带上它。但 B 站视频用的是官方内嵌
 * 播放器（iframe），它认的是浏览器自己的 Cookie —— 不同步过去，iframe 就是
 * 游客身份，会员专属的内容和高清晰度一律看不了。观众点了个充电视频才发现
 * 播不了，那很难看。
 *
 * 值的编码跟 ensureSession 保持一致：SESSDATA / bili_jct 存的是解码后的值，
 * 写回 Cookie 时要再编一次（线上的 Cookie 本来就是带 %XX 的）。
 */
async function syncBiliCookiesToBrowser() {
  const cred = (store && store.get().credentials) || {}
  if (!cred.SESSDATA) return
  const jar = electronSession.defaultSession.cookies
  const expirationDate = Math.floor(Date.now() / 1000) + 15552000
  for (const name of BILI_COOKIE_NAMES) {
    const raw = cred[name]
    if (!raw) continue
    const value = name === 'SESSDATA' || name === 'bili_jct' ? encodeURIComponent(String(raw)) : String(raw)
    try {
      await jar.set({
        url: 'https://www.bilibili.com',
        name,
        value,
        domain: '.bilibili.com',
        path: '/',
        secure: true,
        sameSite: 'no_restriction',
        expirationDate,
      })
    } catch (e) {
      log?.warn('[auth] 同步 Cookie 给浏览器失败', { name, message: e?.message })
    }
  }
}

/** 退出登录：浏览器里那份也要清掉，否则 iframe 还是登录态 */
async function clearBiliCookiesInBrowser() {
  const jar = electronSession.defaultSession.cookies
  for (const name of BILI_COOKIE_NAMES) {
    try {
      await jar.remove('https://www.bilibili.com', name)
    } catch {
      /* noop */
    }
  }
}

/**
 * 给 B 站视频 CDN 的媒体请求补上 Referer。
 *
 * 视频画面现在走原生 <video> 直接播 platform=html5 取来的流（见
 * electron/bilibili/video.cjs 的 videoPlayUrl）。流地址在 bilivideo 的 CDN 上，
 * **认 Referer**：没有 `https://www.bilibili.com/` 就可能被防盗链挡成 403。
 * 以前画面走内嵌 iframe 时请求自带正确的 Referer，感知不到这条规矩；
 * 换原生 <video> 之后请求从我们的会话发出去，就得自己补上。
 * （在 <video> 标签上写 referrerPolicy 是不够的 —— 那只能控制「带不带页面地址」，
 * 控制不了「换成 B 站想要的那一个」，所以在网络层统一注入。）
 *
 * 域名清单按 B 站实际在用的 CDN 根域收口：bilivideo.com / bilivideo.cn /
 * akamaized.net（upos 的海外镜像）。没写端口 = 任何端口都匹配
 * （实测存在 mcdn.bilivideo.cn:4483 这种带端口的地址）。
 */
function installVideoRefererHeader() {
  try {
    electronSession.defaultSession.webRequest.onBeforeSendHeaders(
      {
        urls: ['*://*.bilivideo.com/*', '*://*.bilivideo.cn/*', '*://*.akamaized.net/*'],
      },
      (details, callback) => {
        details.requestHeaders.Referer = 'https://www.bilibili.com/'
        callback({ requestHeaders: details.requestHeaders })
      },
    )
  } catch (e) {
    log?.warn('[video] Referer 头注入失败（视频画面可能被 CDN 防盗链挡住）', e?.message)
  }
}

async function startLive(roomIdInput) {
  ensureSession()
  stopLive()

  const roomId = Number(String(roomIdInput).trim())
  if (!roomId) throw new Error('请填写直播间号')

  send('live:status', { status: 'connecting', roomId })
  let info
  try {
    info = await api.getRoomInfo(roomId)
  } catch (e) {
    send('live:status', { status: 'error', message: e.message })
    throw e
  }

  const realRoomId = info.room_id || roomId
  // 主播 uid：room/v1/Room/get_info 的 data.uid 就是主播 uid（已和 getInfoByRoom 的
  // room_info.uid 对过）。存进配置是为了「需要粉丝牌」这类开关能把主播本人放行 ——
  // 弹幕包里没有任何「我是主播」的标记，只能靠这个 uid 比对。
  const anchorUid = Number(info.uid) || 0
  const roomBefore = store.get().room || {}
  const sameAnchor = Number(roomBefore.anchorUid) === anchorUid
  store.patch({
    room: {
      roomId: String(roomId),
      realRoomId,
      title: info.title || '',
      anchorUid,
      // get_info **不返回** anchor_info（实测字段不存在，所以这里以前一直是空串），
      // 主播名得拿 uid 去 card 接口补；换房间时先清掉上一家的名字
      anchor: sameAnchor ? roomBefore.anchor || '' : '',
    },
  })
  // 房间标题/主播名是主进程拉到的，不回传的话顶栏和连接页一直显示上一次的
  pushConfig()
  // 补主播名：不阻塞连接，拿不到就算了（顶栏少一行字，不影响任何功能）
  if (anchorUid) {
    api
      .getUserName(anchorUid)
      .then((name) => {
        // 拿到的是不是当前房间的主播：这中间用户可能已经切房间了
        if (name && Number(store.get().room?.anchorUid) === anchorUid) {
          store.patch({ room: { anchor: name } })
          pushConfig()
        }
      })
      .catch(() => {})
  }

  const uid = Number(session.jar.get('DedeUserID') || 0)
  live = new LiveClient({ api, roomId: realRoomId, uid })

  live.on('status', (status) => send('live:status', { status, roomId: realRoomId }))
  live.on('popularity', (p) => send('live:popularity', { popularity: p }))
  live.on('error', (e) => send('live:error', { message: e.message || String(e) }))
  live.on('event', (ev) => onLiveEvent(ev))
  // 每个 cmd 只记一次。出了「某种事件根本不显示」的问题时，这是唯一能立刻回答
  // 「包到底发过来没有」的东西 —— 没有它只能靠猜（是没收到，还是收到了没认出来）。
  live.on('raw', logLiveCmd)

  await live.start()
  // 进了房间才知道主播 uid，到时候才能查高能榜
  startViewersPolling()
  // 表情图册要真实房间号（面板按房间给收藏集/粉丝团表情），连上之后再拉
  refreshEmoticons()
  return { realRoomId, title: info.title || '' }
}

function stopLive() {
  if (live) {
    live.stop()
    live = null
  }
  // 房间断了就没得问了 —— 留着定时器只会一路撞风控
  stopViewersPolling()
  send('live:status', { status: 'idle' })
}

/* ------------------------------ 在线观众 ------------------------------
   高能榜。B站没有任何接口能给出「此刻房间里都有谁」，只有这一张榜：
   当前在线、且**有过互动**（发弹幕 / 投喂 / 点赞）的人，按贡献值排行。
   所以界面上永远写「高能榜」，不写成「观众总数」——
   榜上 80 人不等于直播间的观看人数，写错了主播会误判。

   合并分页、去重、间隔钳制、错误翻译都在 electron/viewers.cjs（纯逻辑，有测试盯着），
   这里只负责轮询、推帧，以及把头像接进既有的抓取管线。
*/

/** 最近一次拉到的名单。推给界面和叠加层的是同一份 */
let viewersState = {
  ok: false,
  roomId: 0,
  anchorUid: 0,
  onlineNum: 0,
  items: [],
  updatedAt: 0,
  error: '',
  /**
   * 「在线用户」那一路单独的错误。
   *
   * 两份名单的来源不同：高能榜匿名就能调，在线名单**必须登录**。
   * 所以没登录时不能把整张榜判死 —— 榜上那几十人还是好的，
   * 只是看不到「在线但没互动」的那批。这个字段就是用来把这件事说清楚的。
   */
  onlineError: '',
  fetching: false,
}
let viewersTimer = null
/** 同一时刻只跑一次 —— 自动轮询和用户手点刷新会撞在一起 */
let viewersBusy = false
/**
 * 真正发出去的请求次数。
 * 用来分辨「定时器根本没跳」和「跳了但榜单没变化」—— 这两种毛病在界面上长得一模一样，
 * 只看结果分不出来。
 */
let viewersFetches = 0

function viewersConfig() {
  const v = store.get().viewers || {}
  return { enabled: v.enabled !== false, intervalMs: VW.clampInterval(v.intervalMs) }
}

function viewersSnapshot() {
  return viewersState
}

function pushViewersState() {
  send('viewers:state', viewersState)
  if (overlay) overlay.broadcast('viewers', viewersState)
}

/**
 * 拉一次高能榜。
 *
 * 「还没连上直播间」不算错误 —— 那是启动后的常态，只是没东西可拉。
 * 真正的错误（风控 -352 之类）留在 state.error 里，界面按需展示。
 */
async function refreshViewers({ manual = false } = {}) {
  const room = store.get().room || {}
  const roomId = Number(room.realRoomId || room.roomId || 0)
  const anchorUid = Number(room.anchorUid || 0)
  if (!roomId || !anchorUid) {
    viewersState = { ...viewersState, ok: false, fetching: false, roomId, anchorUid, error: '还没连上直播间' }
    if (manual) pushViewersState()
    return viewersState
  }
  // 手点刷新撞上自动轮询时直接返回上一份，别把两次请求打成一前一后（风控就是这么来的）
  if (viewersBusy) return viewersState

  // api 是懒建的：没连过直播间时它还是 null，而「在线用户」那一路要登录态，
  // 必须先把会话建出来（ensureSession 是幂等的）
  ensureSession()

  viewersBusy = true
  viewersFetches++
  try {
    // 推帧也要在 try 里：以前这行在 try 外面，它一旦抛出去（比如叠加层广播出问题），
    // viewersBusy 就永远停在 true —— 之后每次轮询都在上面那行直接 return，
    // 界面从此定格在第一份名单上，而且**什么日志都没有**。
    viewersState = { ...viewersState, fetching: true, roomId, anchorUid }
    pushViewersState()
    const merged = await api.getOnlineViewers({ roomId, anchorUid })

    // 「在线用户」是另一路：人在房间里就算，不要求互动过，网页端那批
    // 排名栏显示「-」的人就是它给的。**要登录**，所以它失败**不算**整体失败 ——
    // 榜上那几十人还是好的，只是少一批「只看不说」的人。
    let online = { onlineNum: 0, items: [] }
    let onlineError = ''
    try {
      online = VW.mergeOnlineRank(await api.getOnlineRank({ roomId, anchorUid }))
    } catch (e) {
      onlineError = e.message || String(e)
      log?.warn('[viewers] 在线名单拉取失败（榜上的人不受影响）', onlineError)
    }

    const items = VW.combineViewers(merged.items, online.items)
    // 头像有防盗链，必须由主进程带 Referer 抓回来转 data:。抓回来会广播 face 帧，
    // 叠加层按 data-face 回填 —— 和弹幕走的是同一条路，不用另起一套
    for (const it of items) if (it.face) ensureFace(it.face)
    viewersState = {
      ok: true,
      roomId,
      anchorUid,
      // 在线人数优先用「在线用户」那份：它算的是「人在房间里」，比高能榜的
      // onlineNum 更接近网页端右上角那个数字。拿不到就退回榜单的
      onlineNum: online.onlineNum || merged.onlineNum,
      items,
      updatedAt: Date.now(),
      error: '',
      onlineError,
      fetching: false,
    }
  } catch (e) {
    // 拉失败时**保留上一份名单**（清空会让画面闪一下变空），但 error 要留着 ——
    // 界面必须能看见「这是旧的」，否则一份卡住的旧数据和一个空房间长得一样
    viewersState = { ...viewersState, ok: false, fetching: false, error: e.message || String(e), updatedAt: Date.now() }
    log?.warn('[viewers] 高能榜拉取失败', viewersState.error)
  } finally {
    viewersBusy = false
    try {
      pushViewersState()
    } catch {
      /* 推帧失败不该把锁卡住，上面已经放开了 */
    }
  }
  return viewersState
}

function stopViewersPolling() {
  if (viewersTimer) {
    clearInterval(viewersTimer)
    viewersTimer = null
  }
}

/**
 * 房间连上之后才开始轮询，连上先立刻拉一次（不然要等一整个间隔才看到东西）。
 * 间隔下限 10 秒是接口的风控底线，改小会被 clampInterval 钳回去。
 */
function startViewersPolling() {
  stopViewersPolling()
  const { enabled, intervalMs } = viewersConfig()
  if (!enabled) {
    log?.info('[viewers] 自动刷新是关的，不轮询')
    return
  }
  // 记一笔「轮询开了、间隔多少」。这里不写日志的话，出了「名单不动」的问题
  // 只能靠猜：日志里既没有失败、也看不出到底有没有在跑
  log?.info('[viewers] 开始轮询高能榜，间隔', `${Math.round(intervalMs / 1000)} 秒`)
  refreshViewers().catch((e) => log?.warn('[viewers] 这一轮异常', e?.message || String(e)))
  // 定时器里这个 promise 没人接：一旦 reject，Node 会按 unhandledRejection 处理，
  // 在 Electron 主进程里那是**整个应用直接退出**。所以这里必须自己收掉。
  viewersTimer = setInterval(
    () => refreshViewers().catch((e) => log?.warn('[viewers] 这一轮异常', e?.message || String(e))),
    intervalMs,
  )
}

/* ---------------------------- 一键准备开播 ----------------------------
   把直播要用的程序一次拉起来：Steam 库里的（OBS / VTube Studio / VBridger）默认走
   官方 steam://rungameid/<appid>，直播姬这种独立安装的直接起 exe，最后按配置连上直播间。
   两条纪律：
   - **绝不碰已经在跑的程序** —— 扫到在跑就跳过，不重复拉第二遍（OBS 被重复启动会弹警告框）；
   - 「怎么拼命令」全在 electron/launchpad.cjs 里（有测试盯着），这里只负责执行与回报进度。
*/

/** 扫描结果缓存。界面上会连着点「重新扫描」，没必要每次都把文件系统翻一遍 */
let lpScan = null
let lpScanAt = 0
/** 同一时刻只允许跑一次，防连点把程序起两遍 */
let lpBusy = false

/** 当前有哪些进程在跑。查不到就返回 null（当作「不知道」）——绝不因此拦住启动 */
function runningProcesses() {
  return new Promise((resolve) => {
    try {
      execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
        if (err) return resolve(null)
        resolve(LP.parseTasklistCsv(stdout))
      })
    } catch {
      resolve(null)
    }
  })
}

function scanLaunchpad(force) {
  const now = Date.now()
  if (!force && lpScan && now - lpScanAt < 20000) return lpScan
  const cfg = (store && store.get().launchpad) || {}
  lpScan = LP.scanLaunchpad({ extraExe: Array.isArray(cfg.custom) ? cfg.custom : [] })
  lpScanAt = now
  return lpScan
}

/** 扫描结果 + 每个程序「是不是已经在跑」 */
async function launchpadView(force) {
  const scan = scanLaunchpad(force)
  const running = await runningProcesses()
  return {
    steamRoot: scan.steamRoot,
    steamExe: scan.steamExe,
    libraries: scan.libraries,
    errors: scan.errors,
    apps: LP.withRunning(scan.apps, running),
  }
}

/** 等 UAC 弹窗的上限。用户一直不理的话，一键开播不能永远停在这一步 */
const ELEVATE_TIMEOUT_MS = 120000

/**
 * 需要管理员权限的程序：走 PowerShell 的 `Start-Process -Verb RunAs`，
 * 让系统弹一次 UAC。
 *
 * 和别的程序不一样，这个**要等** —— 等的不是程序退出（直播姬会一直开着），
 * 而是 PowerShell 把 UAC 那一下走完：用户点「否」会拿到非 0 退出码，
 * 界面才能如实说「没起来」，而不是骗人地说启动成功。
 */
function runElevated(plan) {
  const cmd = LP.elevateCommand(plan)
  return new Promise((resolve) => {
    let settled = false
    let timer = null
    const done = (v) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(v)
    }
    let child
    try {
      child = spawn(cmd.exe, cmd.args, {
        cwd: plan.cwd || path.dirname(plan.exe),
        stdio: 'ignore',
        // PowerShell 自己的窗口别让人看见；UAC 那个是系统的，不受这里影响
        windowsHide: true,
      })
    } catch (e) {
      return done({ ok: false, message: e.message || String(e) })
    }
    timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* 已经退出了 */
      }
      done({ ok: false, message: '等待管理员授权超时，这一步先跳过了（程序可能没起来）' })
    }, ELEVATE_TIMEOUT_MS)
    child.once('error', (e) => done({ ok: false, message: e.message || String(e), code: e.code, errno: e.errno }))
    child.once('exit', (code) => {
      if (code === 0) done({ ok: true, pid: child.pid, elevated: true })
      else
        done({
          ok: false,
          message: '它需要管理员权限，但没能起来 —— 桌面弹出的那个授权窗口要点「是」才放行（也可能是程序自己起不来）',
        })
    })
  })
}

/**
 * 拉起来就松手：detached + unref，关掉 ChatsParty 也不会把它们带走。
 * 用 'spawn' 事件判定「起来了」，不用延时猜。
 */
function spawnDetached(plan) {
  if (plan.elevate) return runElevated(plan)
  return new Promise((resolve) => {
    let settled = false
    const done = (v) => {
      if (settled) return
      settled = true
      resolve(v)
    }
    let child
    try {
      // .bat / .cmd 是脚本不是可执行映像，CreateProcess 直接跑不了，得让 cmd 代劳 ——
      // 界面上允许手选这类文件，不处理的话表现就是「点了没反应」
      const ext = path.extname(plan.exe).toLowerCase()
      const isScript = ext === '.bat' || ext === '.cmd'
      const file = isScript ? process.env.ComSpec || 'cmd.exe' : plan.exe
      const args = isScript ? ['/c', plan.exe, ...(plan.args || [])] : plan.args || []
      child = spawn(file, args, {
        // OBS 官方文档要求：从快捷方式/计划任务拉起时工作目录必须是 exe 所在目录，
        // 否则它找不到 data / obs-plugins，起来是个空壳
        cwd: plan.cwd || path.dirname(plan.exe),
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      })
    } catch (e) {
      return done({ ok: false, message: e.message || String(e), code: e.code, errno: e.errno })
    }
    child.once('error', (e) => done({ ok: false, message: e.message || String(e), code: e.code, errno: e.errno }))
    child.once('spawn', () => {
      child.unref()
      done({ ok: true, pid: child.pid })
    })
  })
}

/** 拉起一个。返回 { status: 'started'|'skipped'|'failed', message, mode } */
async function launchOne(app, useSteam, running) {
  const plan = LP.planLaunch(app, { useSteam })
  if (plan.mode === 'none') {
    return { status: 'failed', message: plan.note || '找不到可执行文件', mode: 'none' }
  }
  // 「已经在跑」的判断只看进程名对不对得上，而且查不到时一律不跳过 ——
  // 宁可多启动一次，也不能因为查不到就把用户想开的程序悄悄咽掉
  if (LP.shouldSkip(app, running)) {
    return { status: 'skipped', message: '已经在运行，没有重复启动', mode: plan.mode }
  }
  if (plan.mode === 'steam') {
    try {
      await shell.openExternal(plan.url)
      return {
        status: 'started',
        message: '已交给 Steam 启动（Steam 没开的话会先把它唤起来，要等一会儿）',
        mode: 'steam',
      }
    } catch (e) {
      return { status: 'failed', message: `唤起 Steam 失败：${e.message || e}`, mode: 'steam' }
    }
  }
  let r = await spawnDetached(plan)
  // 没预判出要提权、失败原因却像是「它要管理员权限」：再试一次，这次带上 RunAs。
  // 用户手补的程序（自己把 livehime.exe 加进来）走的正是这条路。
  if (!r.ok && !plan.elevate && LP.looksLikeElevationError(r)) {
    log?.info('[launchpad] 看着像需要管理员权限，改用提权启动', app.id, r.message)
    r = await spawnDetached({ ...plan, elevate: true })
    if (r.ok) return { status: 'started', message: '这个程序要求管理员权限，已用管理员权限启动', mode: 'exe' }
    return { status: 'failed', message: r.message, mode: 'exe' }
  }
  if (!r.ok) return { status: 'failed', message: r.message, mode: 'exe' }
  if (r.elevated) return { status: 'started', message: '已用管理员权限启动（桌面弹的那个窗口点的「是」）', mode: 'exe' }
  return { status: 'started', message: `已启动（pid ${r.pid}）`, mode: 'exe' }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 一键开播的主流程。进度一路 send 给界面，最后可选连上直播间 */
async function runLaunchpad(payload = {}) {
  if (lpBusy) throw new Error('上一轮还在启动中，稍等一下')
  const cfg = store.get()
  const lp = cfg.launchpad || {}
  lpBusy = true
  try {
    const order = Array.isArray(payload.order) ? payload.order : Array.isArray(lp.order) ? lp.order : []
    const useSteam = payload.useSteam == null ? lp.useSteam !== false : Boolean(payload.useSteam)
    const skipRunning = payload.skipRunning == null ? lp.skipRunning !== false : Boolean(payload.skipRunning)
    const rawGap = payload.gapMs == null ? lp.gapMs : payload.gapMs
    const gapMs = Math.max(0, Math.min(15000, Number(rawGap) || 0))

    const scan = scanLaunchpad(Boolean(payload.rescan))
    const byId = new Map(scan.apps.map((a) => [a.id, a]))
    const targets = order.map((id) => byId.get(String(id))).filter(Boolean)
    if (!targets.length) throw new Error('还没选要拉起的程序')

    const running = skipRunning ? await runningProcesses() : null
    const steps = targets.map((a) => ({ id: a.id, name: a.name, status: 'pending', message: '' }))
    send('launchpad:progress', { steps, index: -1 })

    for (let i = 0; i < targets.length; i++) {
      const app = targets[i]
      steps[i].status = 'running'
      // 提权那一步会弹系统的 UAC 窗口，先说清楚 —— 不然看起来就像卡住了
      steps[i].message = LP.needsElevation(app, useSteam)
        ? '正在请求管理员权限 —— 桌面会弹一个窗口，点「是」就行…'
        : '正在启动…'
      send('launchpad:progress', { steps, index: i })
      const r = await launchOne(app, useSteam, running)
      steps[i].status = r.status
      steps[i].message = r.message
      steps[i].mode = r.mode
      if (r.status === 'failed') log?.warn('[launchpad] 启动失败', app.id, app.name, r.message)
      else log?.info('[launchpad] 启动', app.id, app.name, r.status, r.mode)
      send('launchpad:progress', { steps, index: i })
      // 给上一个留点起身的时间，别一窝蜂同时抢磁盘
      if (i < targets.length - 1 && gapMs) await sleep(gapMs)
    }

    let connect = null
    const wantConnect = payload.connect == null ? lp.autoConnect !== false : Boolean(payload.connect)
    if (wantConnect) {
      const roomId = String(payload.roomId || cfg.room?.roomId || '').trim()
      if (!roomId) {
        connect = { ok: false, message: '还没填直播间号，跳过了自动连接' }
      } else {
        send('launchpad:progress', { steps, index: targets.length, connecting: true })
        try {
          const r = await startLive(roomId)
          connect = { ok: true, ...r }
          log?.info('[launchpad] 已连上直播间', r.realRoomId || roomId, r.title || '')
        } catch (e) {
          connect = { ok: false, message: e.message || String(e) }
          log?.warn('[launchpad] 连直播间失败', connect.message)
        }
      }
    }

    const count = (s) => steps.filter((x) => x.status === s).length
    log?.info(
      '[launchpad] 完成',
      `启动 ${count('started')}`,
      `跳过 ${count('skipped')}`,
      `失败 ${count('failed')}`,
      connect ? (connect.ok ? '已连直播间' : `连直播间失败：${connect.message}`) : '未连直播间',
    )
    return { ok: count('failed') === 0, steps, connect }
  } finally {
    lpBusy = false
  }
}

/**
 * 每个 cmd 只在日志里记一次。
 *
 * 为什么值得专门记：出了「某种事件根本不显示」的问题时（比如礼物），
 * 唯一的第一个问题就是「包到底发过来没有」。没有这行日志，只能靠猜 ——
 * 是没收到、还是收到了没认出来、还是认出来了没画出来，三者长得一模一样。
 * B站改字段名/改 cmd 名的时候，这里也是最直接的证据。
 */

/** 和「钱」有关的 cmd。这些连 payload 一起记，其余只记名字 */
const MONEY_CMD = /GIFT|GUARD|SUPER_CHAT|TOAST|COMBO/

const seenLiveCmds = new Set()
function logLiveCmd(raw) {
  const cmd = String(raw?.cmd || '')
  if (!cmd || seenLiveCmds.has(cmd)) return
  seenLiveCmds.add(cmd)
  // 只记名字不够：礼物那次就是「包收到了、但 cmd 变成了 SEND_GIFT_V2」，
  // 光看「收到了 SEND_GIFT_V2」还得再猜一次字段名。钱相关的包留一份 payload，
  // 下次 B站 再改名字/改结构，日志本身就能给出答案。
  // 其余 cmd 只记名字 —— 弹幕一秒十条，全存会把日志刷爆。
  if (MONEY_CMD.test(cmd)) {
    let dump = ''
    try {
      dump = JSON.stringify(raw?.data ?? null).slice(0, 900)
    } catch {
      dump = '(payload 无法序列化)'
    }
    log?.info('[live] 收到 cmd', cmd, dump)
    return
  }
  log?.info('[live] 收到 cmd', cmd)
}

function onLiveEvent(ev) {
  // 头像兜底：弹幕消息不一定自带 face，异步补一次再推给前端
  if (ev.uid && !ev.face && ev.type === 'danmaku') {
    enqueueFace(ev.uid, (face) => {
      ev.face = face || ''
      dispatchEvent(ev)
    })
  } else {
    dispatchEvent(ev)
  }
}

function dispatchEvent(ev) {
  // 是否主播在这里统一判定：主界面、浮窗、OBS 叠加层都必须显示同一套身份标记。
  // 主播只能在连接房间之后才知道，所以不能指望事件包自己带这个字段。
  const anchorUid = Number(store.get()?.room?.anchorUid) || 0
  const enriched = {
    ...ev,
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    isAnchor: anchorUid > 0 && Number(ev.uid) === anchorUid,
  }
  if (enriched.face) ensureFace(enriched.face)
  send('live:event', enriched)
  if (overlay) overlay.broadcast('event', enriched)
  // 点歌先处理：它跟「要不要出声」没关系，不该被播报开关连坐（见 handleMusicCommand）
  const isMusicCmd = handleMusicCommand(enriched)
  maybeSpeak(enriched, { skipMusic: isMusicCmd })
}

/* --------------------------- 音色绑定与命令 --------------------------- */

const REPLY_MAX = 20 // B站单条弹幕的字符上限，回执写长了发不出去

function clipReply(s, n = REPLY_MAX) {
  return String(s || '').replace(/\s+/g, ' ').trim().slice(0, n)
}

/** 点歌触发词里挑一个用来教观众（可能配了多个，取第一个） */
function musicTriggerWord(cfg) {
  const list = Array.isArray(cfg?.music?.commands) ? cfg.music.commands.filter((x) => String(x || '').trim()) : []
  return list[0] || '点歌'
}

/**
 * 拼一条回执：中间那段（歌名/关键词）太长就截成「前半…」，**尾巴必须保住**。
 *
 * `clipReply` 是齐头截断，于是「已点歌：某首名字很长的歌 - 某歌手（第 3 位）」
 * 被切到 20 字时，「（第 3 位）」正好被切掉 —— 观众最想知道的那条信息没了。
 */
function replyMsg(head, mid, tail, max = REPLY_MAX) {
  const h = String(head || '')
  const t = String(tail || '')
  const room = Math.max(0, max - h.length - t.length)
  let m = String(mid || '').replace(/\s+/g, ' ').trim()
  if (m.length > room) m = room <= 1 ? '' : m.slice(0, room - 1) + '…'
  return h + m + t
}

/**
 * 点歌指令：**功能**，不是播报。
 *
 * 原来这段写在 maybeSpeak（播报）里，`tts.enabled=false` 那一行 return 顺带把点歌
 * 也一起吃掉了 —— 主播一关语音播报，观众点歌就彻底没反应（不排队、不回执、不报错）。
 * 实测：关掉 tts 后发「点歌 晴天」，队列始终为空。所以挪到事件派发主链路上来。
 *
 * @returns {boolean} 这条弹幕是不是点歌指令（是的话就不再进播报队列）
 */
function handleMusicCommand(ev) {
  if (ev.type !== 'danmaku') return false
  const cfg = store.get()
  if (!cfg.music?.enabled) return false
  const kw = NCM.parseMusicCommand(ev.content, cfg.music.commands)
  if (kw === null) return false
  if (kw) {
    handleMusicRequest(ev, kw).catch((e) => console.warn('[music] 点歌失败：', e.message))
  } else if (cfg.music?.replyInChat !== false) {
    // 用主播自己设的触发词，别教一个已经被改掉的旧词
    replyChat(`想点什么歌？发「${musicTriggerWord(cfg)} 歌名」`, { force: true })
  }
  return true
}

/**
 * 谁是「不受音色开关限制的人」。
 *
 * 房管的身份位在弹幕包里（info[2][2] → ev.isAdmin），这部分照旧。
 * **主播却没有任何标记**：实测当前协议下 DANMU_MSG 不带 identities（identity 字段只在
 * 进场事件里，而且是 packed 编码），主播自己身上也没有自己房间的粉丝牌（info[3] 为空）。
 * 所以主播只能靠 uid 比对认出来：房间信息里的主播 uid + 本机登录账号的 uid
 * （弹幕姬是主播自己开的，正常情况下这两个是同一个号）。
 *
 * 不这么做的话，一开「需要粉丝牌才能换音色」，主播连自己都换不了音色 ——
 * 而且报错文案还会说「要 N 级粉丝牌」，主播只会更懵：他哪来的自己房间的牌子。
 */
function privilegedUids() {
  const out = new Set()
  try {
    const own = Number(session?.jar.get('DedeUserID') || 0)
    if (own) out.add(own)
  } catch {
    /* 还没建会话就当作没登录 */
  }
  const anchor = Number(store.get()?.room?.anchorUid || 0)
  if (anchor) out.add(anchor)
  return out
}

function isPrivileged(ev) {
  if (ev?.isAdmin) return true
  // uid 0 是所有「没解出来」的兜底值，绝不能拿它去撞集合
  const uid = Number(ev?.uid) || 0
  if (!uid) return false
  return privilegedUids().has(uid)
}

/** 谁来播出都行，Key 不落到每条档案里，换 Key 时所有档案自动生效 */
function keyForPlatform(platform) {
  const cfg = store.get()
  if (platform === 'fish') return normalizeKey(cfg.platformKeys?.fish)
  if (platform === 'openai') {
    // 老配置可能只把 OpenAI Key 填在朗读页的 tts.apiKey；只有当前提供方就是 OpenAI 时才回退，
    // 免得把 MiMo 的 Key 误当成 OpenAI 的。
    return normalizeKey(cfg.platformKeys?.openai) || (cfg.tts?.provider === 'openai' ? normalizeKey(cfg.tts?.apiKey) : '')
  }
  return normalizeKey(cfg.tts?.apiKey)
}

/**
 * 当前实际会用的 Fish 音色。
 * 校验 Key 时要用它真合成一次 —— 合成接口少了 voiceId 只会回 400，
 * 那个 400 和 Key 没有任何关系，不带上音色就等于自己造一个假故障出来。
 */
function currentFishVoice(cfg) {
  if (cfg.tts?.provider === 'fish' && cfg.tts?.voice) return String(cfg.tts.voice)
  const hit = (cfg.voiceLibrary || []).find((p) => p.platform === 'fish' && p.voice && p.enabled !== false)
  return hit ? String(hit.voice) : ''
}

/**
 * 密钥入库前统一清洗。
 * 从网页复制密钥时经常连带零宽字符、换行、全角空格，甚至整段
 * `Authorization: Bearer xxx`。这些在界面上看不出任何区别，但一定会让平台回 401。
 * 所以这里直接洗干净存下来，并把「动了什么」告诉用户，别让他蒙在鼓里。
 */
function sanitizeSecrets(patch) {
  const notes = []
  if (!patch || typeof patch !== 'object') return notes
  const scrub = (raw, label) => {
    const warns = keyWarnings(raw)
    const clean = normalizeKey(raw)
    if (warns.length) notes.push(`${label} ${warns.join('、')}，已自动清理`)
    return clean
  }
  if (patch.platformKeys && typeof patch.platformKeys === 'object') {
    if (typeof patch.platformKeys.fish === 'string') {
      patch.platformKeys.fish = scrub(patch.platformKeys.fish, 'Fish Audio Key')
      keyShapeWarnings(patch.platformKeys.fish, 'fish').forEach((w) =>
        notes.push(`Fish Audio Key ${w}`),
      )
    }
    if (typeof patch.platformKeys.openai === 'string') patch.platformKeys.openai = scrub(patch.platformKeys.openai, 'OpenAI Key')
  }
  if (patch.tts && typeof patch.tts.apiKey === 'string') {
    patch.tts.apiKey = scrub(patch.tts.apiKey, 'TTS Key')
  }
  // 界面上承诺「粘贴时混进的零宽字符会在保存时自动清掉」，LLM 那把也得算进去
  if (patch.llm && typeof patch.llm.apiKey === 'string') {
    patch.llm.apiKey = scrub(patch.llm.apiKey, 'LLM Key')
  }
  // Cookie 不能按 Key 那套洗（它本身带空格和分号），但换行和零宽字符必须去掉
  if (patch.music && typeof patch.music.cookie === 'string') {
    const before = patch.music.cookie
    const clean = before.replace(/[\r\n\t]/g, '').replace(/[\u200b-\u200f\ufeff]/g, '').trim()
    if (clean !== before) {
      patch.music.cookie = clean
      notes.push('网易云 Cookie 里的换行或不可见字符已清掉')
    }
    // 只粘了 MUSIC_U 的值（没有「名=值」结构）也认，补上前缀，省得用户自己拼
    const cur = patch.music.cookie
    if (cur && !cur.includes('=') && !cur.includes(';')) {
      patch.music.cookie = `MUSIC_U=${cur}`
      notes.push('已把单独的 MUSIC_U 值补成完整 Cookie')
    }
  }
  return notes
}

/**
 * 一个音色实际会用哪个型号。
 *
 * 三级优先，谁在前谁说了算：
 *   1. 这个音色自己指定的（用户在「管理音色」里单独挑的）—— 点过头的，不能被全局盖掉
 *   2. 全局统一指定的（音色页那栏）—— 换了型号不用把已注册的音色重新注册一遍
 *   3. 平台的默认那档
 *
 * 两边都得有：第 2 条管「一把换全局」，第 1 条管「每个音色单独换」。
 * 档案里的型号为空 = 跟着全局走（注册时不再预填，见 store.cjs 里那次一次性迁移）。
 */
function modelForProfile(p, cfg) {
  const def = (PROVIDERS[p.platform] || {}).models?.[0] || ''
  return p.model || cfg.platformModel?.[p.platform] || def
}

function profileCfg(p) {
  const speed = Number(p.speed) || 1
  const cfg = store.get()
  return {
    provider: p.platform,
    protocol: p.protocol,
    // 平台地址以全局配置为准，换了镜像 / 中转时所有已注册音色一起生效
    baseUrl: cfg.platformBase?.[p.platform] || p.baseUrl,
    apiKey: keyForPlatform(p.platform),
    // 型号：这个音色自己指定的 → 全局统一指定的 → 平台默认那档
    model: modelForProfile(p, cfg),
    voice: p.voice,
    format: p.format,
    speed,
    volume: Number(cfg.tts?.volume) || 0.9,
    // 跟全局语音设置一致，别让配了音色的人改音高改了个寂寞
    pitch: cfg.tts?.pitch || '+0Hz',
    rate: `${speed >= 1 ? '+' : '-'}${Math.abs(Math.round((speed - 1) * 100))}%`,
    mimoMode: p.mimoMode || 'preset',
    designPrompt: p.designPrompt || '',
    cloneFile: p.cloneFile || '',
    proxy: cfg.proxy,
    platformBase: cfg.platformBase,
  }
}

/**
 * Fish 的合成可能是由兜底模型救回来的（付费模型 401 → 免费模型成功）。
 * 把救回来的那个模型记进配置，之后每条弹幕都直接用它 —— 否则每条都要先撞一次墙。
 */
function rememberFishModel(usedCfg, audio) {
  if (!audio || usedCfg?.provider !== 'fish' || !audio.fallback || !audio.model) return
  const cfg = store.get()
  if (String(cfg.platformModel?.fish || '') === audio.model) return
  store.patch({ platformModel: { fish: audio.model } })
  pushConfig() // 让音色页的「Fish 模型」下拉显示真正生效的那个
  log?.warn(`[fish] ${usedCfg.model} 被拒，已自动改用 ${audio.model} 并记录到配置`)
}

/** 绑定指向的那条档案（不管有没有启用）。「已经有音色了」按这条算。 */
function boundProfileOf(uid) {
  const cfg = store.get()
  if (uid == null) return null
  const pid = cfg.voiceBindings?.[uid] || cfg.voiceBindings?.[String(uid)]
  if (!pid) return null
  return (cfg.voiceLibrary || []).find((p) => p.id === pid) || null
}

function currentProfileOf(uid) {
  const cfg = store.get()
  if (!cfg.voicePolicy?.enabled || uid == null) return null
  const p = boundProfileOf(uid)
  return p && p.enabled !== false ? p : null
}

/**
 * 第一次要朗读某个观众时，从 35 种 MiMo 文字设计音色里随机给一种。
 *
 * 只有同时满足下面这些才会动手（任何一条不满足都静默跳过，不影响这条弹幕正常朗读）：
 *  - 「观众音色」总开关和「首次发言随机音色」都开着；
 *  - 被朗读的是普通弹幕（礼物 / 上舰 / SC / 进场不算「发言」）；
 *  - 默认朗读提供方是小米 MiMo 且填了 Key —— 随机音色用的就是这把 Key；
 *  - 这位观众还没有任何绑定档案。已经有音色的（包括被停用的、别人手动给的）
 *    一律不碰；主播 / 本机登录账号自己发言也不会抽。
 *
 * 必须在「这条弹幕确实要进播报队列」之后调用 —— 被屏蔽词 / 冷却 / 空白文本拦下
 * 的那条不该白白占掉一种音色。
 */
function assignRandomVoiceOnFirstSpeak(ev, t) {
  const cfg = store.get()
  const policy = cfg.voicePolicy || {}
  if (!policy.enabled || policy.randomVoiceOnFirstSpeak === false) return null
  if (!ev || ev.type !== 'danmaku') return null
  const uid = ev.uid
  if (!Number(uid)) return null
  if (t?.provider !== 'mimo' || !String(t?.apiKey || '').trim()) return null
  if (privilegedUids().has(Number(uid))) return null
  if (boundProfileOf(uid)) return null

  const library = cfg.voiceLibrary || []
  const style = V.pickRandomStyle(library)
  const p = V.makeRandomVoiceProfile({
    ownerUid: Number(uid),
    ownerName: ev.username || '观众',
    style,
    tts: t,
  })
  store.patch({
    voiceLibrary: [...library, p],
    voiceBindings: { ...(cfg.voiceBindings || {}), [uid]: p.id },
  })
  sendLibraryChanged()
  log?.info('[voices] 随机音色', `uid ${uid}`, `${ev.username || '观众'} → ${p.name}(${style.id})`)
  return p
}

/** 同一个平台的同一个音色只留一条档案，不同观众共用 */
function ensureProfile(voice) {
  const cfg = store.get()
  const lib = cfg.voiceLibrary || []
  const exist = lib.find((p) => p.platform === voice.source && p.voice === voice.id && p.mimoMode !== 'design')
  if (exist) return exist
  const p = V.profileFromVoice({ source: voice.source, voice, cfg })
  store.patch({ voiceLibrary: [...lib, p] })
  sendLibraryChanged()
  return p
}

function bindProfile(uid, profile, name) {
  const cfg = store.get()
  const bindings = { ...(cfg.voiceBindings || {}) }
  bindings[uid] = profile.id
  store.patch({ voiceBindings: bindings })
  return true
}

function unbindUser(uid) {
  const cfg = store.get()
  const bindings = { ...(cfg.voiceBindings || {}) }
  const pid = bindings[uid] ?? bindings[String(uid)]
  if (pid != null) {
    delete bindings[uid]
    delete bindings[String(uid)]
  }
  // 观众自己设计的音色跟着一起删，公共音色的档案留着给别人用
  const lib = (cfg.voiceLibrary || []).filter((p) => !(pid && p.id === pid && p.owner === 'audience'))
  store.patch({ voiceBindings: bindings, voiceLibrary: lib })
  sendLibraryChanged()
  return Boolean(pid)
}

function sendLibraryChanged() {
  const cfg = store.get()
  // 音色库是用户自己攒出来的东西，丢了只能重来。每次变更都记一笔数量，
  // 下次真要出问题，日志里能直接看出「谁把它写没了」。
  log?.info(
    '[voices] 音色库变更',
    `库 ${(cfg.voiceLibrary || []).length}`,
    `绑定 ${Object.keys(cfg.voiceBindings || {}).length}`,
  )
  send('voices:changed', {
    library: cfg.voiceLibrary || [],
    bindings: cfg.voiceBindings || {},
  })
  // 音色库也是配置的一部分：注册 / 改名 / 停用 / 删除 / 设为默认之后
  // 朗读页的下拉和徽标要马上看到新数据，不能等下一次别的操作才刷新。
  pushConfig()
}

let replyChain = Promise.resolve()

/** 往直播间发命令回执。串行 + 节流，避免连发触发 B站刷屏风控。 */
/**
 * 发一条回执弹幕（串行队列 + 至少隔 2 秒，避免连续发触发 B 站刷屏风控）。
 *
 * `force` 表示「这条和语音策略无关，调用方自己已经判过该不该发」。
 * 点歌回执就属于这种：它归「点歌 → 弹幕里回执」那个开关管，不该被语音页的
 * 「用弹幕回执回复观众」连带关掉 —— 以前两个开关是耦合的，用户看到的就是
 * 「点歌回执明明开着却一条都没有」。
 */
function replyChat(text, { force = false } = {}) {
  replyChain = replyChain.then(async () => {
    const cfg = store.get()
    if (!force && !cfg.voicePolicy?.replyInChat) return
    const roomId = cfg.room?.realRoomId || Number(cfg.room?.roomId)
    if (!roomId || !session || !api) return
    try {
      const wait = Math.max(0, 2000 - (Date.now() - lastReplyAt))
      if (wait) await new Promise((r) => setTimeout(r, wait))
      await api.sendDanmaku({
        roomId,
        message: clipReply(text),
        color: 16777215,
        fontSize: 25,
        mode: 1,
      })
      lastReplyAt = Date.now()
    } catch (e) {
      console.warn('[voice-command] 回执发送失败：', e.message)
    }
  })
  return replyChain
}

/** 这个人上一次搜的结果还算不算数 */
function freshSearchOf(uid) {
  const cache = searchCache.get(uid)
  return cache && Date.now() - cache.at < SEARCH_TTL ? cache.voices : null
}

/**
 * 弹幕里「列表」到底该列出哪些音色。
 *
 * 以前这里只查在线平台，于是**主播已经注册到库里的音色观众永远搜不到** ——
 * 尤其是 MiMo 文字设计出来的、以及观众自己造的那些，平台上压根没有。
 * 结果就是「明明（库里）有这个音色，却怎么都换不过去」。
 * 现在库里命中的排前面，再补在线搜索结果，按「平台:id」去重。
 */
async function searchForList(cfg, keyword, limit) {
  const lib = cfg.voiceLibrary || []
  const out = []
  const seen = new Set()
  const push = (v) => {
    const key = `${v.source}:${v.id}`
    if (!v.id || seen.has(key)) return
    seen.add(key)
    out.push(v)
  }
  // 1) 库里的：能直接切过去，标成「已注册」。
  //    带上 profileId —— 设计音色（mimoMode='design'）在平台上没有对应的「音色 id」，
  //    不带的话绑定那一步会重新造一条重复档案出来。
  for (const p of V.searchProfiles(lib, keyword, limit)) {
    push({ id: p.voice, name: p.name, hint: p.voiceHint || '', source: p.platform, profileId: p.id })
  }
  const localCount = out.length
  // 2) 在线平台补位
  const errors = []
  if (cfg.voicePolicy?.allowSearch !== false) {
    const r = await V.searchEverywhere(cfg.voicePolicy?.searchSources, { keyword, limit, cfg })
    for (const e of r.errors || []) errors.push(e)
    for (const v of r.voices || []) push({ id: v.id, name: v.name, hint: v.hint, source: v.source })
  }
  return { voices: out.slice(0, Math.max(limit, 1)), localCount, errors }
}

/**
 * 这个音色在库里是什么状态。面板要据此标「已注册 / 已停用」——
 * 「为什么点了却没反应」十有八九是这一栏，得让主播一眼看见。
 */
function libStateOf(cfg, voice) {
  const lib = cfg.voiceLibrary || []
  const hit =
    (voice.profileId && lib.find((p) => p.id === voice.profileId)) ||
    lib.find((p) => p.platform === voice.source && p.voice === voice.id && p.mimoMode !== 'design')
  if (!hit) return 'none'
  return hit.enabled === false ? 'disabled' : 'enabled'
}

/**
 * 这个音色对应的档案。库里已经有就直接用它 —— 别再造一条重复的。
 * 设计音色只能靠 profileId 认出来（它在平台上没有那个「音色 id」）。
 */
function profileForVoice(cfg, voice) {
  const lib = cfg.voiceLibrary || []
  return (
    (voice.profileId && lib.find((p) => p.id === voice.profileId)) ||
    lib.find((p) => p.platform === voice.source && p.voice === voice.id && p.mimoMode !== 'design') ||
    null
  )
}

async function pickVoiceForBind(ev, arg, policy) {
  const uid = ev.uid || 0
  const fresh = freshSearchOf(uid)

  const num = Number(arg)
  if (arg && Number.isFinite(num) && num >= 1 && fresh) {
    const hit = fresh[Math.floor(num) - 1]
    return hit ? { voice: hit, from: 'list', n: Math.floor(num) } : { voice: null, reason: 'outOfRange' }
  }
  // 纯数字但手上没有新鲜的列表 —— 以前会把这个数字当关键词丢去在线搜，
  // 于是「#绑定 3」可能绑到一个名字里带 3 的完全不相干的音色。
  if (/^\d+$/.test(String(arg).trim())) return { voice: null, reason: 'staleList' }

  const kw = String(arg).trim().toLowerCase()
  if (fresh) {
    const hit = fresh.find(
      (v) =>
        String(v.name).toLowerCase() === kw ||
        String(v.id).toLowerCase() === kw ||
        String(v.name).toLowerCase().includes(kw),
    )
    if (hit) return { voice: hit, from: 'list', n: fresh.indexOf(hit) + 1 }
  }
  // 上次搜索的结果不算了（或者压根没搜过），先找已注册的音色库
  const cfg = store.get()
  const local = V.findByName(cfg.voiceLibrary || [], arg)
  if (local) {
    return {
      voice: { source: local.platform, id: local.voice, name: local.name, hint: local.voiceHint, profileId: local.id },
      from: 'library',
    }
  }
  if (policy.allowSearch === false) return { voice: null, reason: 'noSearch' }
  const r = await V.searchEverywhere(policy.searchSources, { keyword: arg, limit: 1, cfg })
  if (!r.ok || !r.voices.length) return { voice: null, reason: 'notFound', errors: r.errors }
  return { voice: r.voices[0], from: 'online' }
}

async function handleVoiceCommand(ev, cmd, policy) {
  const cfg = store.get()
  const uid = ev.uid || 0
  const name = ev.username || '观众'
  const need = cmd.kind === 'design' ? 'design' : cmd.kind === 'bind' ? 'bind' : cmd.kind === 'unbind' ? 'unbind' : ''
  const perm = V.checkPermission(ev, policy, { need, isPrivileged: isPrivileged(ev) })
  if (!perm.ok) {
    await replyChat(`${name}，${perm.reason}`)
    return
  }
  // 回执里提到的指令名必须跟着主播改过的名字走，否则主播改名后
  // 机器人教的还是旧词，观众照着发只会没反应
  const N = (kind) => V.primaryName(cfg, kind)

  switch (cmd.kind) {
    case 'help':
      await replyChat(`换音色：${policy.prefix}${N('list')} 关键词，再${policy.prefix}${N('bind')} 序号`)
      return

    case 'query': {
      const p = currentProfileOf(uid)
      await replyChat(p ? `${name}的音色：${p.name}` : `${name}还没绑定音色`)
      return
    }

    case 'list': {
      if (policy.allowSearch === false && !(cfg.voiceLibrary || []).length) {
        await replyChat('主播没开放音色搜索')
        return
      }
      const limit = Number(policy.searchLimit) || 6
      const r = await searchForList(cfg, cmd.arg, limit)
      // 搜索这条链路以前一个字都不记，出了「搜不到」只能靠猜 —— 记下来
      log?.info(
        '[voices] 列表',
        `uid ${uid}`,
        `关键词「${cmd.arg || ''}」`,
        `库里 ${r.localCount}`,
        `共 ${r.voices.length}`,
        r.errors.length ? `错误 ${r.errors.join(' / ')}` : '',
      )
      if (!r.voices.length) {
        if (r.errors.length) log?.warn('[voices] 列表失败', cmd.arg || '(空)', r.errors.join(' / '))
        await replyChat(cmd.arg ? `没搜到「${clipReply(cmd.arg, 8)}」` : '暂时没有可用音色')
        return
      }
      // 台上和聊天里必须是**同一份顺序** —— 否则观众照着聊天里的第 2 条去绑定，
      // 绑上的是面板上的第 2 条，两个列表对不上
      searchCache.set(uid, { at: Date.now(), voices: r.voices })
      let line = ''
      for (let i = 0; i < r.voices.length; i++) {
        const piece = `${i + 1}${r.voices[i].name} `
        if (clipReply(line + piece + `${policy.prefix}${N('bind')}序号`).length > REPLY_MAX + 6) break
        line += piece
      }
      await replyChat(`${line.trim()}${policy.prefix}${N('bind')}序号`)
      // 候选摆到直播画面上
      announcePick({
        uid,
        who: name,
        keyword: cmd.arg,
        hits: r.voices.map((v) => {
          const state = libStateOf(cfg, v)
          return {
            name: v.name,
            source: v.source,
            hint: v.hint,
            registered: state !== 'none',
            disabled: state === 'disabled',
          }
        }),
      })
      return
    }

    case 'bind': {
      if (!cmd.arg) {
        await replyChat(`要指定哪个？发${policy.prefix}${N('list')} 关键词`)
        return
      }
      const picked = await pickVoiceForBind(ev, cmd.arg, policy)
      const voice = picked.voice
      if (!voice) {
        // 数字但列表过期：**别**把它当关键词去在线搜（那样会绑到毫不相干的音色），说清楚就行
        const msg =
          picked.reason === 'staleList'
            ? `列表过期了，先发一次${policy.prefix}${N('list')} 关键词`
            : picked.reason === 'outOfRange'
              ? '没有这个序号，重新发一次列表看看'
              : picked.reason === 'noSearch'
                ? '主播没开放音色搜索'
                : `没找到「${clipReply(cmd.arg, 8)}」`
        log?.info(
          '[voices] 绑定失败',
          `uid ${uid}`,
          `「${cmd.arg}」`,
          picked.reason || 'notFound',
          (picked.errors || []).join(' / '),
        )
        settlePick(uid, { failed: msg })
        await replyChat(msg)
        return
      }
      // 命中了库里已经**停用**的档案：以前这里会照常回「音色已设为 X」，
      // 但 currentProfileOf() 会把停用的档案过滤掉 → 那个人继续听默认音色，
      // 界面上看却「绑定成功了」。这是最难查的一种失败：说了成功，什么都没变。
      const reused = profileForVoice(cfg, voice)
      if (reused && reused.enabled === false) {
        const msg = `「${clipReply(reused.name, 8)}」已经被主播停用了，挑一个别的`
        log?.warn('[voices] 绑定到已停用的音色', `uid ${uid}`, `${voice.source}:${voice.id}`, reused.id)
        settlePick(uid, { failed: msg })
        await replyChat(msg)
        return
      }
      const profile = reused || ensureProfile(voice)
      bindProfile(uid, profile)
      log?.info(
        '[voices] 绑定',
        `uid ${uid}`,
        `${profile.name}(${profile.platform}:${profile.voice})`,
        `来源 ${picked.from}`,
      )
      settlePick(uid, picked.n ? { n: picked.n } : {})
      await replyChat(`${name}的音色已设为${clipReply(profile.name, 10)}`)
      // 立刻用新音色念一句，让观众听见效果
      previewBinding(profile, name)
      return
    }

    case 'design': {
      if (!cmd.arg) {
        await replyChat(`描述一下想要的声音，例如${policy.prefix}${N('design')} 温柔的御姐音`)
        return
      }
      const q = V.designQuota({ ...designState, limit: policy.dailyDesignLimit })
      if (!q.ok) {
        await replyChat('今天的音色设计额度用完了')
        return
      }
      if (!String(cfg.tts?.apiKey || '').trim()) {
        await replyChat('主播还没配置 MiMo 的 Key')
        return
      }
      designState = { date: q.today, used: q.used + 1 }
      // 先让文本大模型按公式把粗糙要求补全成一段结构化描述。
      // 失败（没填 Key / 超时 / Key 无效）一律回落到原话，绝不让观众的设计请求落空。
      let promptText = cmd.arg
      let expanded = false
      if (L.ready(cfg).ok) {
        try {
          const r = await L.expandDesign(cmd.arg, cfg)
          if (r.used && r.text) {
            promptText = r.text
            expanded = true
            log?.info('[design] LLM 扩写', `${cmd.arg.slice(0, 20)} → ${r.text.slice(0, 40)}`)
          }
        } catch (e) {
          log?.warn('[design] LLM 扩写失败，用原话兜底', e.message)
        }
      }
      // 写库之前重新读一次：命令是异步处理的，这中间主播可能刚在界面上注册了新音色，
      // 用开头那份快照去覆盖会把人家刚加的东西写没
      const fresh = store.get()
      const lib = fresh.voiceLibrary || []
      const mine = lib.find((p) => p.ownerUid === uid && p.mimoMode === 'design')
      const p = V.makeDesignProfile({
        ownerUid: uid,
        ownerName: name,
        prompt: promptText,
        rawPrompt: cmd.arg,
        expanded,
        tts: fresh.tts,
      })
      store.patch({
        voiceLibrary: [...lib.filter((x) => x.id !== (mine && mine.id)), p],
        voiceBindings: { ...(fresh.voiceBindings || {}), [uid]: p.id },
      })
      sendLibraryChanged()
      await replyChat(expanded ? `${name}的专属音色已生成：${clipReply(promptText, 24)}` : `${name}的专属音色已生成`)
      previewBinding(p, name)
      return
    }

    case 'unbind': {
      const done = unbindUser(uid)
      await replyChat(done ? `${name}已恢复默认音色` : `${name}本来就没绑定音色`)
      // 真解掉了才念：否则连刷「#删除音色」会一遍遍出声，成了刷屏工具
      if (done) previewDefault(name)
      return
    }
  }
}

/**
 * 观众发「点歌 歌名」时走这里。
 * 注意这里**不做**命令冷却（voicePolicy 那套 5 秒冷却是给音色指令的，点歌有自己的节流），
 * 否则一个人点完歌会连累他后面发的所有指令。
 */
async function handleMusicRequest(ev, keyword) {
  const cfg = store.get()
  const m = cfg.music || {}
  const kw = String(keyword || '').trim()
  if (!kw) return
  // BV 号优先：观众发「点歌 BV1xx…」或整条视频链接，走的是视频那条路，
  // 拿去网易云搜歌名必然搜不到。链接可能很长，长度限制对视频不适用。
  const bvid = BVIDEO.parseBvid(kw)
  if (bvid) return handleVideoRequest(ev, bvid)
  if (kw.length > (Number(m.maxKeywordLength) || 30)) {
    // 也是静默丢弃过的：观众不知道是「太长」还是「没发出去」
    if (m.replyInChat !== false) await replyChat('歌名太长啦，短一点试试', { force: true })
    return
  }

  const name = ev.username || '观众'
  // 一个人刷屏点歌会把歌单塞满 —— 按人节流
  const id = ev.uid || ev.username || 'anon'
  const now = Date.now()
  const prev = musicCooldown.get(id) || 0
  const cd = Number(m.perUserCooldownMs) || 30000
  if (now - prev < cd) {
    await notifyMusicCooldown(id, cd - (now - prev))
    return
  }
  musicCooldown.set(id, now)
  for (const [k, v] of musicCooldown) if (now - v > 600000) musicCooldown.delete(k)
  for (const [k, v] of musicNotice) if (now - v > 600000) musicNotice.delete(k)

  try {
    const songs = await NCM.searchMusic(kw, { limit: 5, cookie: m.cookie, mode: net.resolveMode('netease', cfg) })
    if (!songs.length) {
      if (m.replyInChat !== false) await replyChat(replyMsg('没找到「', kw, '」，换个名字试试'), { force: true })
      return
    }
    // 优先挑「看着能播」的那首；一首都没有就照第一首试。
    // **不能用 playable 判死**：搜索走匿名通道，返回的 pl 反映不了会员身份，
    // 而匿名实测也能拿到 VIP 歌的 128k。真播不了 songUrl 会自己降级重试，
    // 真拿不到才抛，那时再回执（见下面的 catch）—— 比在这儿凭空否定准得多。
    const pick = songs.find((s) => s.playable) || songs[0]
    const r = musicEnqueue(pick, name)
    if (!r.ok) {
      if (m.replyInChat !== false) await replyChat('歌单满了，等主播放完几首再来', { force: true })
      return
    }
    if (m.replyInChat !== false) {
      // 尾巴「（第 N 位）」必须留住 —— 齐头截断会正好把它切掉
      await replyChat(replyMsg('已点歌：', pick.name, `（第 ${r.position} 位）`), { force: true })
    }
    // 念一句，主播不用盯着屏幕也知道有人点了歌
    if (m.announce !== false && cfg.tts?.enabled) {
      if (speech.queue.length > 24) speech.queue.shift()
      speech.queue.push({
        text: `${speakName(name, cfg.tts)}点了一首${pick.name}`,
        style: cfg.tts.stylePrompt || '',
        meta: { type: 'music' },
      })
      pumpSpeech()
    }
  } catch (e) {
    console.warn('[music] 点歌失败：', e.message)
    if (m.replyInChat !== false) await replyChat('点歌服务这会儿不太顺，稍后再试', { force: true })
  }
}

/**
 * 观众发「点歌 BV号 / 视频链接」时走这里。
 * 和点歌同一套节流、回执、播报 —— 对观众来说这就是「点了个东西」。
 */
async function handleVideoRequest(ev, bvid) {
  const cfg = store.get()
  const m = cfg.music || {}
  const name = ev.username || '观众'
  const id = ev.uid || ev.username || 'anon'
  const now = Date.now()
  const prev = musicCooldown.get(id) || 0
  const cd = Number(m.perUserCooldownMs) || 30000
  if (now - prev < cd) {
    await notifyMusicCooldown(id, cd - (now - prev))
    return
  }
  musicCooldown.set(id, now)
  for (const [k, v] of musicCooldown) if (now - v > 600000) musicCooldown.delete(k)
  for (const [k, v] of musicNotice) if (now - v > 600000) musicNotice.delete(k)

  try {
    // 带上登录身份查：会员专属视频游客查不到
    ensureSession()
    const v = await BVIDEO.videoInfo(bvid, { session, mode: net.resolveMode('bilibili', cfg) })
    const r = musicEnqueue({ kind: 'video', ...v }, name)
    if (!r.ok) {
      if (m.replyInChat !== false) await replyChat('播放列表满了，等主播放完几个再来', { force: true })
      return
    }
    if (m.replyInChat !== false) {
      await replyChat(replyMsg('已点视频：', v.title, `（第 ${r.position} 位）`), { force: true })
    }
    if (m.announce !== false && cfg.tts?.enabled) {
      if (speech.queue.length > 24) speech.queue.shift()
      speech.queue.push({
        text: `${speakName(name, cfg.tts)}点了一个视频${v.title}`,
        style: cfg.tts.stylePrompt || '',
        meta: { type: 'music' },
      })
      pumpSpeech()
    }
  } catch (e) {
    console.warn('[video] 点视频失败：', e.message)
    if (m.replyInChat !== false) await replyChat(`这个视频点不了：${e.message}`, { force: true })
  }
}

/** 绑定完成后念一句确认词，用的是新音色本身 */
function previewBinding(profile, name) {
  if (speech.queue.length > 24) speech.queue.shift()
  speech.queue.push({
    text: `${speakName(name)}换音色了，现在是这样`,
    style: profile.stylePrompt || '',
    profile,
    meta: { type: 'voice-preview' },
  })
  pumpSpeech()
}

/**
 * 解绑之后用**全局默认音色**念一句。
 *
 * 换音色能立刻听见效果，解绑却只有一行文字回执 —— 观众（和主播）根本没法确认
 * 「默认音色到底回来没有」，只能靠下一条弹幕去猜。给个同样的一句，闭环才算合上。
 * profile 为 null 是有意的：这就是「回落到全局默认」那条路径本身。
 */
function previewDefault(name) {
  const t = store.get().tts || {}
  if (!t.enabled) return
  if (speech.queue.length > 24) speech.queue.shift()
  speech.queue.push({
    text: `${speakName(name, t)}换回默认音色了，现在是这样`,
    style: t.stylePrompt || '',
    profile: null,
    meta: { type: 'voice-preview' },
  })
  pumpSpeech()
}

/* ------------------------------ 播报过滤 ------------------------------ */

function isBlocked(text, blockWords) {
  if (!blockWords) return false
  const words = String(blockWords)
    .split(/[,，\n]/)
    .map((w) => w.trim())
    .filter(Boolean)
  const lower = text.toLowerCase()
  return words.some((w) => lower.includes(w.toLowerCase()))
}

/* ------------------------ 纯标点弹幕 → 语气词 ------------------------
   观众有时候整条弹幕只发一个符号（「？」「！」「…」）。这些内容过完过滤直接进
   TTS，而 TTS 对孤立符号基本不出声 —— 表现就是「他发了，直播间没听到」。
   按符号换成一句对应语气的语气词：原文没有实词，所以这不是替观众加话，
   只是把他本来就有的语气说出口。 */

/** 全角/半角统一成半角；两点以上的点收敛成一个省略号 */
function normalizeTone(s) {
  return String(s || '')
    .replace(/？/g, '?')
    .replace(/！/g, '!')
    .replace(/[。．]/g, '.')
    .replace(/～/g, '~')
    .replace(/\.{2,}|…+/g, '…')
}

/**
 * 这条内容是不是「只有标点」：剥完空白和符号什么都不剩才算。
 * 连续同符号先折叠 —— 「？？？」和「？」是同一个语气，别念成三倍惊讶。
 * 认不出的组合（'?~' 这种）返回空，原样念，不乱猜。
 */
function toneKeyOf(content) {
  let s = normalizeTone(String(content || '').replace(/\s+/g, ''))
  if (!s) return ''
  s = s.replace(/(.)\1+/g, '$1')
  if (s === '…') return '…'
  if (/^[?!.~]+$/.test(s)) return s
  return ''
}

/**
 * 一张表 → { 符号: [候选词…] }。每行「符号 词1 词2 …」，
 * 少于两段的行（只有符号、没说法的）不算 —— 那正好等于「这个符号保持静音」。
 *
 * 符号用 toneKeyOf 收拾，和「观众发来的内容」走同一套判定，两边不会各认各的。
 */
function parseToneTable(raw) {
  const out = {}
  for (const line of String(raw || '').split('\n')) {
    const parts = line.trim().split(/\s+/).filter(Boolean)
    if (parts.length < 2) continue
    const key = toneKeyOf(parts[0])
    if (!key) continue
    out[key] = parts.slice(1)
  }
  return out
}

/** 内置表的原文。**只在 store 里存一份**（见 store.cjs 的 builtinTones），这里不另抄 */
function builtinToneText() {
  return String(STORE_DEFAULTS?.tts?.interjection?.builtinTones || '')
}

/**
 * 当前生效的词表：主播自己写的那张优先，留空或整张写坏了就回落内置 ——
 * 写坏一句就一声不吭地全静音，比念错还难查。
 */
function toneTable(t) {
  const mine = parseToneTable(t?.interjection?.tones)
  if (Object.keys(mine).length) return mine
  return parseToneTable(t?.interjection?.builtinTones || builtinToneText())
}

/** 同一个符号最近念过的词。连着两条都念「啊？」比静音还难听 */
const toneRecent = new Map()
function pickTone(key, table) {
  const list = table[key] || []
  if (!list.length) return ''
  let pool = list.filter((w) => !(toneRecent.get(key) || []).includes(w))
  if (!pool.length) pool = list.slice()
  const word = pool[Math.floor(Math.random() * pool.length)]
  const next = (toneRecent.get(key) || []).concat(word)
  // 至少留一个候选是「没念过」的，否则随机就退化成轮播
  toneRecent.set(key, next.slice(-Math.max(1, list.length - 1)))
  return word
}

/**
 * 把拼好的播报句里那段「只有标点」的内容换成语气词。
 * 只在**去重之后**调用：去重按原文比对，先转的话同一个「？」会变出三种说法
 * 绕过去重，20 秒内连念三遍。
 */
function applyTone(text, content, t) {
  const ij = t?.interjection
  if (!ij || ij.enabled === false) return text
  const key = toneKeyOf(content)
  if (!key) return text
  // 省略号默认保持静音：无语就是无语，不替他找词
  if (key === '…' && !ij.ellipsis) return text
  const word = pickTone(key, toneTable(t))
  if (!word) return text
  const c = String(content || '').trim()
  const i = c ? text.lastIndexOf(c) : -1
  if (i < 0) return word
  return text.slice(0, i) + word + text.slice(i + c.length)
}

/**
 * 播报里怎么称呼这个人：B 站没改过昵称的账号是 `bili_3706983133743519` 这种，
 * 直接念是一长串数字。统一换成「一个b站用户」（可在语音页改），节目里更好听，
 * 也不会把观众的 uid 念给整个直播间。
 */
function speakName(raw, t) {
  return speakableName(raw, t || store.get().tts)
}

function buildSpeechText(ev, t) {
  const name = speakName(ev.username, t) || '一位观众'
  switch (ev.type) {
    case 'danmaku':
      return t.readUsername ? `${name}说，${ev.content}` : ev.content
    case 'gift':
      return `感谢 ${name} 的 ${ev.giftName || '礼物'}`
    case 'guard':
      return `感谢 ${name} 开通 ${ev.giftName || '大航海'}`
    case 'superchat':
      return `${name} 的醒目留言，${ev.content}`
    case 'enter':
      return `欢迎 ${name} 进入直播间`
    default:
      return ''
  }
}

function maybeSpeak(ev, { skipMusic = false } = {}) {
  const cfg = store.get()
  const t = cfg.tts || {}
  const policy = cfg.voicePolicy || {}
  if (!t.enabled) return
  if (ev.type === 'gift' && !t.readGift) return
  if (ev.type === 'guard' && !t.readGuard) return
  if (ev.type === 'superchat' && !t.readSuperchat) return
  if (ev.type === 'enter' && !t.readEnter) return
  if (ev.type === 'live' || ev.type === 'offline' || ev.type === 'other') return

  // 点歌弹幕不进播报队列（「点歌 七里香」被念出来很怪）。
  // **只负责跳过，真正的点歌在 dispatchEvent → handleMusicCommand 里做** ——
  // 这段以前自带点歌处理，于是 tts.enabled=false 时点歌整个失效。
  if (skipMusic) return

  // 命令弹幕不进播报队列，先处理掉；顺便做冷却，防止连刷把 API 打满
  if (policy.enabled && ev.type === 'danmaku') {
    const cmd = V.parseCommand(ev.content, { prefix: policy.prefix, names: cfg.commands?.voice })
    if (cmd) {
      const id = ev.uid || ev.username || 'anon'
      const now = Date.now()
      const cd = cooldownOf(policy)
      // 冷却是**按指令**算的，不是按人算的。
      //
      // 以前按人算，于是「刚换完音色想撤销」这条最自然的操作会被吃掉：
      // 观众发完 #换音色，5 秒内再发 #删除音色 直接静默丢弃 —— 没回执、没反应，
      // 看起来就是「删除音色指令坏了」。可这两条指令一条在读配置、一条在写配置，
      // 谁也不该挡住谁；真正要防的是同一条指令被连刷打满 API。
      const key = `${id}|${cmd.kind}`
      const prev = commandCooldown.get(key) || 0
      if (cd > 0 && now - prev < cd) {
        // 挡下来可以，但不能一声不吭：观众只会以为指令坏了，然后一直重发。
        // 提示本身也要限流，否则刷屏的人反而把回执刷满。
        const lastNotice = cooldownNotice.get(id) || 0
        if (now - lastNotice >= 10000) {
          cooldownNotice.set(id, now)
          const left = Math.max(1, Math.ceil((cd - (now - prev)) / 1000))
          replyChat(`慢一点，${policy.prefix}${V.primaryName(cfg, cmd.kind)} 还要等 ${left} 秒`)
        }
        return
      }
      commandCooldown.set(key, now)
      for (const [k, v] of commandCooldown) if (now - v > 60000) commandCooldown.delete(k)
      for (const [k, v] of cooldownNotice) if (now - v > 60000) cooldownNotice.delete(k)
      handleVoiceCommand(ev, cmd, policy).catch((e) => {
        console.warn('[voice-command] 处理失败：', e.message)
      })
      return
    }
  }

  // 绑了音色的人走他的平台，没绑的回落全局默认
  let profile = policy.enabled ? currentProfileOf(ev.uid) : null

  let text = buildSpeechText(ev, t)
  if (!text) return
  text = text.replace(/\[[^\]]{1,12}\]/g, '').replace(/\s+/g, ' ').trim()
  if (!text) return
  if (isBlocked(text, t.blockWords)) return

  const max = Number(t.maxLength) || 60
  if (text.length > max) text = text.slice(0, max)

  const now = Date.now()

  if (t.mergeDuplicate) {
    const prev = lastTextAt.get(text)
    if (prev && now - prev < 20000) return
    lastTextAt.set(text, now)
    for (const [k, v] of lastTextAt) if (now - v > 60000) lastTextAt.delete(k)
  }

  if (ev.uid && t.perUserCooldownMs) {
    const last = userLastSpeak.get(ev.uid) || 0
    if (now - last < Number(t.perUserCooldownMs)) return
    userLastSpeak.set(ev.uid, now)
  }

  // 确实要念了：没绑定音色的观众，在第一次被朗读时随机抽一种 MiMo 音色并绑定。
  // 放在种种「不进队列就 return」之后，别让一次被冷却拦下的发言白占一个音色。
  if (!profile && ev.type === 'danmaku') profile = assignRandomVoiceOnFirstSpeak(ev, t)

  if (speech.queue.length > 24) speech.queue.shift()
  speech.queue.push({
    // 纯标点弹幕进队列前才换成语气词（去重/冷却都按上面的原文算过了）
    text: applyTone(text, ev.content, t),
    style: profile && profile.stylePrompt ? profile.stylePrompt : t.stylePrompt,
    profile: profile || null,
    meta: { type: ev.type, username: ev.username, voiceName: profile?.name || '' },
  })
  pumpSpeech()
}

/** 把存储里的 tts 配置整理成适配层需要的形状（语速换算成各家协议要的写法） */
function ttsCfg(t) {
  const speed = Number(t.speed) || 1
  const cfg = store.get()
  return {
    provider: t.provider,
    protocol: t.protocol,
    // Fish 的地址两处历史字段（platformBase.fish / tts.baseUrl）都可能存过，
    // 以 platformBase 为准，并且把旧 UI 误填的 .../v1/tts 收成根地址。
    baseUrl:
      t.provider === 'fish'
        ? fishBase(cfg.platformBase?.fish || t.baseUrl)
        : cfg.platformBase?.[t.provider] || t.baseUrl,
    // Fish 的密钥只有一把，放在「音色」页的 platformKeys.fish —— 朗读页那个框现在也是它。
    // 老配置可能只把 Fish 密钥填在朗读页（tts.apiKey），那时 platformKeys.fish 是空的，补位用它。
    // 其它提供方反过来：朗读页自己填的优先，没填才用「音色」页那把，
    // 否则在那边保存的 OpenAI Key 对全局默认播报完全不起作用。
    apiKey: t.provider === 'fish' ? keyForPlatform('fish') || t.apiKey : t.apiKey || keyForPlatform(t.provider),
    // Fish 只有一个全局模型：音色页的 platformModel.fish；空 = 平台免费默认档。
    // tts.model 是旧朗读页选择器留下的值，store.migrate 已搬进 platformModel，不再参与。
    model:
      t.provider === 'fish'
        ? String(cfg.platformModel?.fish || '').trim() || PROVIDERS.fish?.models?.[0] || 's3-pro-free'
        : t.model,
    voice: t.voice,
    format: t.format,
    speed,
    volume: t.volume,
    pitch: t.pitch || '+0Hz',
    // Edge 用百分号字符串，系统语音用 -10~10
    rate: `${speed >= 1 ? '+' : '-'}${Math.abs(Math.round((speed - 1) * 100))}%`,
    // 外网请求走哪条网络栈（lib/net.cjs）
    proxy: cfg.proxy,
    platformBase: cfg.platformBase,
    // 设计 / 克隆出来的音色靠描述或样音驱动，不是靠一个「音色 id」。
    // 不带这三样，把它们设成默认音色时嗓子会照旧用 preset —— 听起来就是「换了没反应」。
    mimoMode: t.mimoMode || 'preset',
    designPrompt: t.designPrompt || '',
    cloneFile: t.cloneFile || '',
  }
}

/* ---------------------- 队列堆积时加速朗读（追播） ---------------------- */

/**
 * 弹幕刷起来的时候播报一定追不上：一条念完要几秒，队列越堆越长，等念到的时候
 * 那句话早就滚出屏幕了。堆到 threshold 条就切「追播」。
 *
 * 为什么在**播放端**加速而不是调合成语速：语速是合成参数，改它等于换了一份音频 ——
 * 缓存全废、音色味道也变了，而且中途改还会让同一个人前后两句话判若两人。
 * `playbackRate` 快放是变速不变调的（Chromium 默认 preservesPitch），耳朵听到的
 * 还是同一个声音，只是说得快一些。
 *
 * 判定与静默期的那套时序在 `catch-up.cjs` 里（纯状态机，smoke 能注入假定时器跑）。
 */
const catchUpCtl = createCatchUp()

function catchUpCfg() {
  return normalizeCatchUp(store.get().tts?.catchUp)
}

/** 这一条该用多快的速度播（队列里还没念的条数 + 正在念的这条 = backlog） */
function speechRate() {
  return catchUpCtl.rateFor(speech.queue.length, catchUpCfg())
}

/** 一条处理完了（含被丢弃的）：队列空了才开始数静默期 */
function afterSpeech() {
  catchUpCtl.afterSpeech(speech.queue.length, catchUpCfg())
}

/** 又有东西要念了：静默期从头算 */
function noteSpeechDemand() {
  catchUpCtl.noteDemand()
}

function pumpSpeech() {
  // 队列里还有东西等着念 —— 静默期重新起算，否则读空后 30 秒一到就回原速，
  // 哪怕这期间已经来了七八条新弹幕
  if (speech.queue.length) noteSpeechDemand()
  if (speech.busy || !speech.queue.length) return
  speech.setBusy(true)
  const item = speech.queue.shift()
  runSpeech(item).finally(() => {
    speech.setBusy(false)
    afterSpeech()
    setTimeout(pumpSpeech, 50)
  })
}

/**
 * 缓存策略来自配置，每次都现读 —— 用户在语音页改了时长/开关，下一次合成就生效，
 * 不用重启。
 * 注意：关掉开关**不会**顺带删磁盘上的旧缓存（只是不再读写），
 * 想立刻腾空间要用「清空缓存」。
 */
function cachePolicy() {
  const c = store.get().tts?.cache || {}
  const ttlMs = Number(c.ttlMs) || 0
  const maxMB = Number(c.maxMB) || 0
  return {
    enabled: c.enabled !== false,
    // <=0 视为「不过期」，只有容量上限兜底
    ttlMs: ttlMs > 0 ? ttlMs : 0,
    maxBytes: maxMB > 0 ? maxMB * 1024 * 1024 : 0,
    ttlMsRaw: ttlMs,
    maxMBRaw: maxMB,
  }
}

/** 按当前策略清一遍过期/超限条目。启动时和每 10 分钟各跑一次 */
function pruneTtsCache() {
  if (!ttsCache) return { removed: 0, bytes: 0 }
  const p = cachePolicy()
  return ttsCache.prune({ ttlMs: p.enabled ? p.ttlMs : 0, maxBytes: p.enabled ? p.maxBytes : 0 })
}

/**
 * 备用嗓子的配置。
 *
 * 候选只有 Edge（免费·免密钥）和系统语音（本地·离线）两个 —— 备用的意义就是
 * 「不依赖任何账号和额度」，所以换成另一个付费平台没有意义。
 * 两者都挂了才算真失败（Edge 也要联网，断网时系统语音是最后一道）。
 */
function fallbackCfg(t, provider) {
  const fb = t.fallback || {}
  const id = provider || (fb.provider === 'system' ? 'system' : 'edge')
  const speed = Number(t.speed) || 1
  return {
    provider: id,
    protocol: id === 'system' ? 'sapi' : 'edge-tts',
    baseUrl: '',
    apiKey: '',
    model: '',
    // 系统语音没得挑（用本机默认），Edge 默认给晓晓
    voice: id === 'system' ? '' : String(fb.voice || '').trim() || 'zh-CN-XiaoxiaoNeural',
    format: id === 'system' ? 'wav' : 'mp3',
    speed,
    volume: Number(t.volume) || 0.9,
    pitch: t.pitch || '+0Hz',
    rate: `${speed >= 1 ? '+' : '-'}${Math.abs(Math.round((speed - 1) * 100))}%`,
    mimoMode: 'preset',
    designPrompt: '',
    cloneFile: '',
    proxy: store.get().proxy,
  }
}

/** 备用嗓子的尝试顺序：先按配置来，系统语音兜底（它完全离线） */
function fallbackChain(t) {
  const first = t.fallback?.provider === 'system' ? 'system' : 'edge'
  return first === 'system' ? ['system'] : ['edge', 'system']
}

/** 冷却状态：until 之后才回去试原平台。reason 只用于日志和提示文案 */
const ttsFallback = { until: 0, reason: '' }

function fallbackActive() {
  return ttsFallback.until > Date.now()
}

function fallbackLabel(reason) {
  if (reason === 'credit') return '额度用完或被限流'
  if (reason === 'network') return '连不上平台（超时或断网）'
  if (reason === 'server') return '平台自己出错'
  if (reason === 'no-key') return '还没填 API Key'
  return '合成失败'
}

function providerLabel(id) {
  return id === 'system' ? '系统语音' : id === 'edge' ? 'Edge 朗读' : id
}

/** 进入冷却。冷却期内不再去撞原平台 —— 否则每条弹幕都要先卡满一次超时才降级 */
function enterFallback(provider, reason, err) {
  const t = store.get().tts || {}
  const cd = Number(t.fallback?.cooldownMs) || 0
  // 同一个原因只说一次。光看 until 不够：冷却时长配成 0 时它一直是 0，
  // 就变成每条弹幕弹一次提示（空 Key 这种「会一直存在」的原因尤其明显）
  if (ttsFallback.reason !== reason) {
    send('tts:notice', {
      message:
        `${fallbackLabel(reason)}，${cd > 0 ? `${Math.round(cd / 60000)} 分钟内` : '暂时'}先用${providerLabel(provider)}念。`,
      reason,
      provider,
    })
  }
  ttsFallback.until = cd > 0 ? Date.now() + cd : 0
  ttsFallback.reason = reason
  log?.warn('[tts] 在线合成失败，已换备用嗓子', provider, fallbackLabel(reason), err?.message || String(err))
}

/** 原平台又通了：退出冷却，让它接着用 */
function leaveFallback() {
  if (!ttsFallback.until && !ttsFallback.reason) return
  ttsFallback.until = 0
  ttsFallback.reason = ''
  send('tts:notice', { message: '在线语音恢复了，已经换回原来的嗓子。' })
  log?.info('[tts] 在线合成恢复，已退出备用嗓子')
}

/**
 * OpenAI Realtime 走 WebSocket，而 `ws` 不读 Windows 系统代理 ——
 * 这里用 Electron 的 resolveProxy 问出和浏览器同一份代理，再交给 tts.cjs 的 ws agent。
 * 直连 / 没配代理时返回空串。只对 OpenAI 实时模型调用。
 */
async function resolveOpenAiWsProxy(cfg) {
  if (net.resolveMode('openai', cfg) !== 'system') return ''
  try {
    const raw = await electronSession.defaultSession.resolveProxy('https://api.openai.com/v1/realtime')
    const first = String(raw || '')
      .split(';')
      .map((x) => x.trim())
      .filter(Boolean)[0] || ''
    if (!first || /^DIRECT$/i.test(first)) return ''
    const m = first.match(/^(PROXY|HTTPS|SOCKS5?|SOCKS4?)\s+(\S+)$/i)
    if (!m) return ''
    return `${/^SOCKS/i.test(m[1]) ? 'socks5' : 'http'}://${m[2]}`
  } catch {
    return ''
  }
}

/**
 * 带缓存的合成。三条会发声的路径（弹幕播报 / 语音测试 / 音色试听）都走这里。
 * 返回 { base64, mime, cached } —— cached 只用于日志和排错，不影响播放逻辑。
 *
 * opts.allowFallback：音色试听要传 false —— 那边是在**验音色**，
 * 悄悄换成别的嗓子，用户会以为自己配的那个是好的。
 */
async function synthesizeWithCache(cfg, text, style, opts = {}) {
  const p = cachePolicy()
  const t = store.get().tts || {}
  const run = async (c) => {
    const input = { cfg: c, text, style }
    if (ttsCache && p.enabled) {
      const hit = ttsCache.get(input)
      if (hit) return { base64: hit.base64, mime: hit.mime, cached: true }
    }
    // 只有 OpenAI 的 Realtime 模型需要 WebSocket 代理；缓存键不含 wsProxy，同配置仍命中。
    const realC =
      c && c.provider === 'openai' && isOpenAIRealtimeModel(c.model)
        ? { ...c, wsProxy: await resolveOpenAiWsProxy(c) }
        : c
    const audio = await synthImpl(realC, text, style)
    // Fish 用兜底模型（一般是付费额度没了，自动降级到免费模型）出声时不缓存：
    // 等平台恢复后同一个配置会出「正品」音频，缓存住旧的会让人以为一直没恢复。
    const cachable = Boolean(ttsCache && p.enabled && audio?.base64 && !audio.fallback)
    if (cachable) {
      ttsCache.put(input, audio)
      // 每新增一条就核一次配额，免得短时间内大量新句子把磁盘撑到上限之外
      pruneTtsCache()
    }
    return { ...audio, cached: false }
  }

  // 备用嗓子也只是「另一个 TTS」，它自己挂了不该再回退一次（否则两份配置来回打转）
  const online = cfg && cfg.provider !== 'edge' && cfg.provider !== 'system'
  const fbEnabled = online && opts.allowFallback !== false && t.fallback?.enabled !== false

  // 没填 Key 的云平台：连请求都不要发。空 Key 换来的 401 属于 config 类，
  // 而 config 类**故意不自动回退**（坏 Key 不能静默掩盖）—— 于是压根没配语音的人，
  // 每来一条弹幕都会白发一次请求、刷一条警告。这里直接把这条路掐掉：
  // 开了备用嗓子就当场换过去（它本来就不需要 Key），没开就干脆不出声（见 runSpeech）。
  if (missingKey(cfg)) {
    if (fbEnabled) {
      const out = await runFallbackChain(t, run)
      if (out) {
        enterFallback(out.fallbackProvider, 'no-key', { message: 'API Key 为空，跳过原平台' })
        return { ...out, fallbackReason: 'no-key' }
      }
      throw new Error('没填 API Key，备用嗓子也没能出声')
    }
    const e = new Error(`还没填「${PROVIDERS[cfg.provider]?.name || '语音平台'}」的 API Key`)
    // 调用方靠 code 认它（试听 / 语音测试要把它原样提示出来）
    e.code = 'NO_KEY'
    throw e
  }

  if (fbEnabled && fallbackActive()) {
    const out = await runFallbackChain(t, run)
    if (out) return { ...out, fallbackReason: ttsFallback.reason || 'credit' }
    // 冷却期内连备用也没出声：清掉冷却，让下一条回去撞原平台碰碰运气
    ttsFallback.until = 0
    throw new Error('备用嗓子也没合成出来，稍后再试')
  }

  try {
    const audio = await run(cfg)
    leaveFallback()
    return audio
  } catch (e) {
    if (!fbEnabled || !canFallback(e)) throw e
    const out = await runFallbackChain(t, run)
    if (out) {
      enterFallback(out.fallbackProvider, classifyFailure(e), e)
      return { ...out, fallbackReason: classifyFailure(e) }
    }
    throw e
  }
}

/** 按备用链依次试，第一个出声的就用它。全都哑了返回 null（这时才真的报错） */
async function runFallbackChain(t, run) {
  for (const id of fallbackChain(t)) {
    try {
      const audio = await run(fallbackCfg(t, id))
      if (audio?.base64) return { ...audio, fallbackProvider: id }
    } catch (e) {
      log?.warn('[tts] 备用嗓子也没出声', id, e.message || String(e))
    }
  }
  return null
}

/** 空 Key 的提示只记一次（不然每条弹幕都刷一行，日志里全是它） */
const keylessNoticed = new Set()
function noteKeylessSpeech(provider) {
  if (keylessNoticed.has(provider)) return
  keylessNoticed.add(provider)
  log?.info('[tts] 没填 API Key，弹幕播报先跳过（备用嗓子也没开）', provider)
}

async function runSpeech(item) {
  const t = store.get().tts || {}
  // 上一轮留下的跳过标记不该影响这一条
  speech.begin(item.text)
  // 入队那一刻的开关可能已经改了：主播关掉播报 / 临时加了屏蔽词之后，
  // 队列里剩下的那些不该继续念完（队列最多 24 条，不复核的话能念小半分钟）
  const verdict = shouldSpeakNow(item, t)
  if (verdict.drop) {
    speech.finish()
    return
  }
  // 有人绑了自己的音色就用他那份配置，否则回落全局默认
  const usedCfg = item.profile ? profileCfg(item.profile) : ttsCfg(t)
  // 没填 Key、又没开备用嗓子：这一句根本没人能念。连请求都不发 ——
  // 否则每条弹幕都要白打一次 401、刷一条警告（日志里那串「这把 Key 无效」就是它）。
  // 静默跳过而不是报错：对压根没打算用在线语音的人来说，报错本身才是噪音。
  if (missingKey(usedCfg) && t.fallback?.enabled === false) {
    noteKeylessSpeech(usedCfg.provider)
    speech.finish()
    return
  }
  const gap = Number(t.minIntervalMs) || 700
  const wait = Math.max(0, gap - (Date.now() - lastSpeakAt))
  if (wait) await new Promise((r) => setTimeout(r, wait))

  send('tts:state', { state: 'loading', text: item.text })
  try {
    const audio = await synthesizeWithCache(usedCfg, item.text, item.style)
    // 合成期间用户点了跳过 —— 这条就别播了（标记在这里消费掉，不会误伤下一条）
    if (speech.consumeSkip()) {
      send('tts:state', { state: 'idle' })
      return
    }
    // 兜底模型顶上了：记下来，下次直接用它，别每条弹幕都先白撞一次付费模型
    rememberFishModel(usedCfg, audio)
    lastSpeakAt = Date.now()

    // 堆了几条就先问一句「这条该多快」—— 倍速只在这一刻定，播到一半不改
    // 免费 Fish 模型不接受自定义 prosody.speed，语速改在播放端补（与追播倍率相乘）。
    // 备用嗓子（edge/system）已经在合成时带上了语速，不要再乘一次。
    const baseRate = audio.fallbackProvider ? 1 : synthPlaybackRate(usedCfg, audio.model || usedCfg.model)
    const rate = speechRate() * baseRate
    const done = speech.waitPlayback()
    send('tts:play', { ...audio, rate, text: item.text, meta: item.meta, volume: t.volume })
    speech.markPlaying()
    send('tts:state', { state: 'playing', text: item.text })
    await done
  } catch (e) {
    log?.warn('[tts] 播报失败', `${item.profile?.platform || 'default'}`, e.message || String(e))
    send('tts:error', { message: e.message || String(e), text: item.text })
  } finally {
    speech.finish()
    send('tts:state', { state: 'idle' })
  }
}

/* ------------------------------- IPC ------------------------------- */

/**
 * 自动检查更新在每个进程里只跑一次。
 * 窗口重载（开发时 F5）不该再撞一次 GitHub —— 未认证只有 60 次/小时的额度，
 * 而且「只在打开的时候检查一次」本来就是这个意思。
 */
let autoUpdateChecked = false

function registerIpc() {
  ipcMain.handle('config:get', () => store.get())
  // 表情图册：界面启动时先要一份（可能弹幕比图册先到），之后靠 emoticons:changed 更新
  ipcMain.handle('emoticons:get', () => (emoticons ? emoticons.get() : {}))
  ipcMain.handle('config:patch', async (_e, patch) => {
    const before = store.get().overlay?.port
    const beforeQuality = store.get().video?.quality
    // 密钥先洗干净再落盘，脏字符是「Key 明明填对了却 401」的头号原因
    const secretNotes = sanitizeSecrets(patch)
    const next = store.patch(patch || {})
    // 「GPU 加速渲染」要重启才生效，而重启前读的是那份明文小文件 —— 配置一改就同步过去
    if (patch && patch.general) syncGpuPref(next.general?.gpu === true)
    if (secretNotes.length) {
      log?.info('[config] 密钥已清洗', secretNotes.join('；'))
      send('config:notice', { messages: secretNotes })
    }
    // 叠加层设置改了要立刻推给已连接的 OBS 页面。
    if (patch && patch.overlay && overlay) {
      overlay.broadcast('config', { ...next.overlay })
    }
    /**
     * 外观类改动要回灌给所有窗口。
     *
     * 发起 patch 的那个窗口靠返回值自己更新了，但**别的窗口不会** —— 浮窗是独立
     * 渲染进程，主窗口换主题色/改关窗行为时它那边完全不知道，得等下次重开
     * 才读到新值。这里补一发广播。
     *
     * 只广播这几类：文本输入框有自己的本地草稿（useDraftInput），
     * 每敲一个字都回灌会让光标乱跳。
     */
    if (patch && (patch.theme || patch.overlay || patch.general)) send('config:changed', next)
    // 浮窗的开关 / 旋钮改了要当场落到窗口上（开着就是「拖滑块马上看得见」）
    if (patch && patch.float) {
      ensureFloats().syncAll()
    }
    // 视频清晰度改了：旧的流是上一个清晰度的，作废重取（正在播的那条当场换，进度接回去）
    if (patch && patch.video && BVIDEO.normalizeQuality(next.video?.quality) !== BVIDEO.normalizeQuality(beforeQuality)) {
      await applyVideoQualityChange()
    }
    // 在线观众的开关 / 刷新间隔改了：重开定时器，不然新间隔要等下次连房间才生效
    if (patch && patch.viewers) {
      stopViewersPolling()
      if (live) startViewersPolling()
    }
    // 改端口要重启服务，否则界面显示的地址和实际监听的对不上
    if (patch && patch.overlay && Number(next.overlay?.port) !== Number(before) && overlay) {
      await overlay.stop()
      overlay = null
      try {
        const p = await ensureOverlay(overlayPort())
        // 端口被占时会自动顺延，界面上要显示真正监听的那个
        if (Number(p) !== Number(next.overlay.port)) store.patch({ overlay: { port: p } })
        pushConfig()
      } catch (e) {
        sendOverlayStatus(e.message)
      }
      sendOverlayStatus()
    }
    return store.get()
  })
  ipcMain.handle('config:reset', () => {
    const c = store.reset()
    syncGpuPref(c?.general?.gpu === true)
    return c
  })

  /* 在线观众（高能榜）。没连直播间时返回一份「空的但结构完整」的状态，
     界面据此显示「先连上直播间」，而不是空白或者报错 */
  ipcMain.handle('viewers:state', () => viewersSnapshot())
  ipcMain.handle('viewers:refresh', () => refreshViewers({ manual: true }))

  /**
   * 拉回来的音频模型放在这儿（不进配置）。
   *
   * 它是「应用从网上查到的数据」，不是用户设置 —— 导出配置时不该带上，
   * 也不该被当成用户改过的东西。
   */
  function ttsModelsFile() {
    return path.join(app.getPath('userData'), 'tts-models.json')
  }

  function readTtsModels() {
    try {
      const f = ttsModelsFile()
      if (!fs.existsSync(f)) return {}
      const o = JSON.parse(fs.readFileSync(f, 'utf8'))
      return o && typeof o === 'object' ? o : {}
    } catch {
      return {}
    }
  }

  function writeTtsModels(obj) {
    try {
      const f = ttsModelsFile()
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, JSON.stringify(obj, null, 2), 'utf8')
      return true
    } catch {
      return false
    }
  }

  /**
   * 提供方名单 + 之前拉到的音频模型。
   *
   * 拉到的型号接在已知名单后面 —— 换提供方时取的是 models[0]，
   * 新的抢到第一位就等于自动换模型了，用户没点头的事不能替他做。
   */
  function providersWithModels() {
    const cache = readTtsModels()
    const out = {}
    for (const [id, p] of Object.entries(PROVIDERS)) {
      const known = p.models || []
      const extra = Array.isArray(cache[id]) ? cache[id] : []
      const models = mergeAudioModels(known, extra)
      out[id] = models.length > known.length ? { ...p, models } : p
    }
    return out
  }

  ipcMain.handle('tts:providers', () => providersWithModels())

  /**
   * 手动拉一次音频模型。
   *
   * 只在用户点了按钮时才去问平台：各家随时上新，但没必要在后台偷偷撞网络。
   * 拉到的新型号存进 userData/tts-models.json（重启还在）；
   * **不会**改掉用户正在用的型号 —— 换不换由他自己在下拉里选。
   */
  ipcMain.handle('tts:fetchModels', async () => {
    const cfg = store.get()
    const r = await listAudioModels(cfg)
    if (r.ok && r.added.length) {
      const cache = readTtsModels()
      const cur = Array.isArray(cache[r.provider]) ? cache[r.provider] : []
      writeTtsModels({ ...cache, [r.provider]: [...cur, ...r.added.filter((m) => !cur.includes(m))] })
    }
    log?.info(`[tts] 拉音频模型 ${r.provider} ok=${r.ok} 新增 ${r.added.length} 个`, r.message || '')
    return r
  })

  ipcMain.handle('bili:qr:generate', async () => {
    ensureSession()
    await api.ensureBuvid() // 登录流程要有设备指纹，否则 B站可能拒发 Cookie
    qrLogin = new QrLogin(session)
    return qrLogin.generate()
  })

  ipcMain.handle('bili:qr:poll', async () => {
    ensureSession()
    if (!qrLogin) throw new Error('请先生成二维码')
    try {
      const r = await qrLogin.startPolling((status, message) => {
        send('bili:qr:status', { status, message })
      })
      // 登录成功这里一定有一份完整凭据；再存一次，这次允许覆盖（扫码拿到的就是最新的）
      persistCredentials('overwrite')
      // 刚登录：把凭据同步给浏览器，内嵌播放器才是登录身份
      syncBiliCookiesToBrowser().catch(() => {})
      const info = await getLoginInfo()
      send('bili:login', info)
      return { ok: true, info }
    } catch (e) {
      throw e
    }
  })

  ipcMain.handle('bili:login:info', async () => {
    ensureSession()
    return getLoginInfo()
  })

  ipcMain.handle('bili:logout', async () => {
    log?.info('[auth] 退出登录')
    if (session) session.jar.clear()
    store.patch({
      credentials: { SESSDATA: '', bili_jct: '', DedeUserID: '', buvid3: '', buvid4: '', refreshToken: '', savedAt: 0 },
    })
    await clearBiliCookiesInBrowser()
    return { ok: true }
  })

  ipcMain.handle('live:start', async (_e, roomId) => {
    try {
      const r = await startLive(roomId)
      return { ok: true, ...r }
    } catch (e) {
      return { ok: false, message: e.message || String(e) }
    }
  })

  ipcMain.handle('live:stop', () => {
    stopLive()
    return { ok: true }
  })

  // 扫描本机的直播相关程序（只读：读 vdf/acf、看 exe 在不在、查一下进程名）
  ipcMain.handle('launchpad:scan', async (_e, opts) => {
    try {
      const v = await launchpadView(Boolean(opts && opts.force))
      return { ok: true, ...v }
    } catch (e) {
      log?.warn('[launchpad] 扫描失败', e.message || String(e))
      return { ok: false, message: e.message || String(e), apps: [], libraries: [], errors: [] }
    }
  })

  // 一键开播
  ipcMain.handle('launchpad:run', async (_e, payload) => {
    try {
      return await runLaunchpad(payload || {})
    } catch (e) {
      return { ok: false, message: e.message || String(e), steps: [] }
    }
  })

  // 手补一个扫描不到的程序（装在不常见位置的那种）
  ipcMain.handle('launchpad:pickExe', async () => {
    const r = await dialog.showOpenDialog(win || undefined, {
      title: '选择要加入开播准备的程序',
      properties: ['openFile'],
      filters: [{ name: '可执行文件', extensions: ['exe', 'bat', 'cmd'] }],
    })
    if (r.canceled || !r.filePaths.length) return { ok: false }
    const file = r.filePaths[0]
    return { ok: true, exe: file, name: path.basename(file, path.extname(file)) }
  })

  ipcMain.handle('live:send', async (_e, text) => {
    ensureSession()
    const cfg = store.get()
    const roomId = cfg.room?.realRoomId || Number(cfg.room?.roomId)
    if (!roomId) throw new Error('还没有连接到直播间')
    try {
      await api.sendDanmaku({
        roomId,
        message: String(text || '').slice(0, 30),
        color: cfg.danmaku?.sendColor ?? 16777215,
        fontSize: cfg.danmaku?.sendFontSize ?? 25,
        mode: cfg.danmaku?.sendMode ?? 1,
      })
      return { ok: true }
    } catch (e) {
      return { ok: false, message: e.message || String(e) }
    }
  })

  // 音色列表：Edge 拉在线音色表，系统语音读本机注册表
  ipcMain.handle('tts:voices', async (_e, provider, force) => {
    try {
      return { ok: true, voices: await listVoices(provider, { force: Boolean(force) }) }
    } catch (e) {
      return { ok: false, message: e.message || String(e) }
    }
  })

  /**
   * 试听：用当前配置念一句。
   *
   * payload 可以带 { text, voice }：
   *   text  —— 「试听文本」里写的话，留空就念默认那句；
   *   voice —— 兼容旧调用方：临时覆盖音色，只换音色，别的照当前配置。
   * 朗读页现在只保留一处试听，统一传 text；voice 参数继续留给 e2e / 旧版界面。
   */
  ipcMain.handle('tts:test', async (_e, payload) => {
    const t = store.get().tts || {}
    const opt = typeof payload === 'string' ? { text: payload } : payload && typeof payload === 'object' ? payload : {}
    const text = String(opt.text || '').trim().slice(0, 200) || '语音播报测试成功，你现在可以听到我的声音了。'
    const cfg = ttsCfg(t)
    if (opt.voice) cfg.voice = String(opt.voice)
    const started = Date.now()
    // 这里是「验嗓子」，不是播报：换成别的嗓子就听不出配置到底对不对了
    const audio = await synthesizeWithCache(cfg, text, t.stylePrompt, { allowFallback: false })
    // 直接播放，省得测完还不知道效果；免费 Fish 的自定义语速在播放端补。
    send('tts:play', {
      ...audio,
      rate: synthPlaybackRate(cfg, audio.model || cfg.model),
      text: text.slice(0, 20),
      meta: { type: 'test' },
      volume: t.volume,
    })
    return { ...audio, latency: Date.now() - started }
  })

  ipcMain.handle('tts:speak', async (_e, text) => {
    if (speech.queue.length > 24) speech.queue.shift()
    speech.queue.push({ text: String(text || '').slice(0, 200), style: store.get().tts?.stylePrompt || '', meta: { type: 'manual' } })
    pumpSpeech()
    return { ok: true }
  })

  ipcMain.on('tts:ack', () => {
    speech.ack()
  })

  /**
   * 跳过当前这条播报。
   * 两种时机要分开处理：
   *  - 正在播放 → 直接放行队列，音频由渲染进程停掉
   *  - 正在合成（还没播出来）→ 打标记，合成完直接丢掉，别再推给渲染进程
   */
  ipcMain.handle('tts:skip', () => {
    const r = speech.requestSkip()
    // 告诉渲染进程把声音停掉（它自己不要再 ack，队列这边已经放行了）
    send('tts:skip', {})
    if (r.skipped) log?.info('[tts] 跳过当前播报')
    return r
  })

  /** 清空待播队列（堆积太多时用），当前这条也一起跳过 */
  ipcMain.handle('tts:clear', () => {
    const r = speech.clearQueue()
    send('tts:skip', {})
    log?.info('[tts] 清空播报队列', r.cleared)
    return r
  })

  // 渲染进程切页面后会重新问一次：现在还在念吗、念的是什么
  ipcMain.handle('tts:queue', () => speech.snapshot())

  /* ------------------------------ 点歌 ------------------------------ */

  function musicOpts() {
    const cfg = store.get()
    return { cookie: cfg.music?.cookie || '', mode: net.resolveMode('netease', cfg) }
  }

  ipcMain.handle('music:search', async (_e, keyword, limit) => {
    const cfg = store.get()
    return NCM.searchMusic(keyword, { limit: limit || 10, ...musicOpts() })
  })

  // 播放链接只在真要播的那一刻取：地址 20 分钟就过期
  ipcMain.handle('music:url', async (_e, id) => {
    const cfg = store.get()
    return NCM.songUrl(id, { br: cfg.music?.br || 320000, ...musicOpts() })
  })

  ipcMain.handle('music:lyric', async (_e, id) => NCM.lyric(id, musicOpts()))

  // 登录态只有这里能查（要带上 Cookie 去问网易云），界面上单独放一个按钮触发
  /**
   * 歌词中转。播放器在渲染层（那边才有 Audio 实例），OBS 只认主进程的 WebSocket，
   * 所以行号和整份文本由渲染层推过来，这里存一份再广播出去。
   * 存下来还为了一件事：OBS 中途才连上时，能把当前歌词补发一遍，
   * 否则主播得等到下一句才会看到字。
   */
  ipcMain.handle('music:lyricSync', (_e, p) => {
    const songId = Number(p?.songId) || 0
    if (!songId) {
      lyricState = { songId: 0, lines: [], index: -1, text: '', playing: false }
      pushLyric()
      return
    }
    // 换歌了：先把上一首的行清掉，等渲染层把新歌词送过来。
    // 不然会出现「新歌配旧词」的几百毫秒。
    // 这一帧也必须推出去 —— OBS 那边得有人告诉它「刚才那些词过期了」，
    // 光在本地清空的话，画面上会一直挂着上一首的最后一句。
    let dirty = false
    if (songId !== lyricState.songId) {
      lyricState = { songId, lines: [], index: -1, text: '', playing: false }
      dirty = true
    }
    // 整份歌词到手也要推：新词往往落在同一个行号上（前奏时都是 -1），
    // 只看行号变没变的话，词换了却没人广播，画面上就一直是上一首的。
    if (Array.isArray(p?.lines)) {
      lyricState.lines = p.lines
      dirty = true
    }
    const index = Number.isFinite(Number(p?.index)) ? Number(p.index) : -1
    lyricState.playing = Boolean(p?.playing)
    if (index !== lyricState.index) {
      lyricState.index = index
      lyricState.text = (lyricState.lines[index] || {}).text || ''
      dirty = true
    } else if (index === -1 && lyricState.text) {
      lyricState.text = ''
      dirty = true
    }
    if (dirty) pushLyric()
  })

  ipcMain.handle('music:account', async () => NCM.accountInfo(musicOpts()))

  ipcMain.handle('music:check', async () => {
    const cfg = store.get()
    return NCM.check({ br: cfg.music?.br, ...musicOpts() })
  })

  ipcMain.handle('music:state', () => musicSnapshot())

  /**
   * 跨窗口播放权的中继（归属规则见 src/lib/music-engine.tsx 顶部）。
   * 主进程自己不碰播放器，只做两件事：把「拥有播放权的窗口」推来的进度心跳
   * 广播给其余窗口（它们的界面照着动）；把非拥有者的播放/暂停/拖进度转给拥有者。
   */
  ipcMain.on('music:tick-push', (_e, p) => {
    // 存一份底：新挂载的窗口（浮窗）拉快照时把镜像进度一次性补上
    if (p && typeof p === 'object') {
      musicLastTick = {
        key: String(p.key || ''),
        pos: Number(p.pos) || 0,
        dur: Number(p.dur) || 0,
        playing: Boolean(p.playing),
        at: Date.now(),
      }
    }
    send('music:tick', p)
    // 叠加层的视频镜像也靠这份心跳对齐进度（OBS 里放视频画面用）
    if (overlay) overlay.broadcast('musictick', p)
  })
  ipcMain.on('music:remote', (_e, cmd) => send('music:remote', cmd))

  ipcMain.handle('music:enqueue', (_e, song, requester) => musicEnqueue(song, requester, { source: 'self' }))

  /* ------------------------------ 我的歌单 ------------------------------
     仍然走 web 接口取音频（electron/netease.cjs 的 userPlaylists / playlistTracks），
     不驱动本地网易云客户端 —— 队列、歌词、OBS 面板、追播全都复用现有那条链路。 */

  /** 我的歌单列表。没登录就直说，界面据此提示去登录 */
  ipcMain.handle('music:playlists', async () => {
    const opts = musicOpts()
    let acc
    try {
      acc = await NCM.accountInfo(opts)
    } catch (e) {
      return { ok: false, reason: 'error', message: String(e?.message || e) }
    }
    if (!acc.loggedIn || !acc.userId) {
      return { ok: false, reason: 'no-login', message: '先登录网易云，才能看到你的歌单' }
    }
    try {
      const playlists = await NCM.userPlaylists(acc.userId, { limit: 50, ...opts })
      return { ok: true, uid: acc.userId, nickname: acc.nickname, playlists }
    } catch (e) {
      return { ok: false, reason: 'error', message: String(e?.message || e) }
    }
  })

  /** 一个歌单里的曲目（界面列表 + 整单入队都用它） */
  ipcMain.handle('music:playlistTracks', async (_e, id, limit) => {
    try {
      const d = await NCM.playlistTracks(id, { limit: Number(limit) || 100, ...musicOpts() })
      return {
        ok: true,
        playlist: {
          id: d.id,
          name: d.name,
          trackCount: d.trackCount,
          total: d.total,
          coverImgUrl: d.coverImgUrl,
          specialType: d.specialType,
        },
        tracks: d.tracks,
      }
    } catch (e) {
      return { ok: false, reason: 'error', message: String(e?.message || e) }
    }
  })

  /**
   * 整单入队。
   *   replace  先清空队列（当前正在播的那首不动，和 music:clear 一个口径）
   *   playNow  立刻从歌单第一首开始，不等当前这首播完
   *   shuffle  打乱整单再放。**先把整单拉回来再洗牌** —— 只洗前 cap 首的话，
   *            等于「前 50 首里随机」，歌单后面那几百首永远轮不到
   * 歌单条目不占观众点歌的名额（见 musicEnqueue 的 source 规则）。
   */
  ipcMain.handle('music:enqueuePlaylist', async (_e, id, opts = {}) => {
    const m = store.get().music || {}
    const cap = Math.max(1, Math.min(Number(opts?.limit) || Number(m.playlist?.maxEnqueue) || 50, 500))
    const want = opts?.shuffle ? 500 : cap
    let d
    try {
      d = await NCM.playlistTracks(id, { limit: want, ...musicOpts() })
    } catch (e) {
      return { ok: false, reason: 'error', message: String(e?.message || e) }
    }
    if (!d.tracks.length) return { ok: false, reason: 'empty', message: '这个歌单里没有歌' }
    const tracks = opts?.shuffle ? shuffleInPlace([...d.tracks]).slice(0, cap) : d.tracks
    if (opts?.replace) musicQueue.length = 0
    let added = 0
    let reason
    for (const t of tracks) {
      const r = musicEnqueue(t, opts?.requester || d.name || '歌单', { source: 'playlist', defer: true })
      if (!r.ok) {
        reason = r.reason
        break
      }
      added++
    }
    // 记住了：下次打开直接选中这个歌单
    store.patch({ music: { playlist: { lastId: d.id, lastName: d.name } } })
    if (added) {
      if (opts?.playNow) {
        // 立刻换到歌单第一首：当前这首不等播完（没在播时就是从第一首开始，不会跳）
        musicAdvance()
        pushMusicState()
      } else if (!musicCurrent && m.autoPlay !== false) {
        // 没在播又开着自动播放：入队时统一起第一首（defer 之后在这里补）
        musicAdvance()
        pushMusicState()
      }
    }
    if (!added) return { ok: false, reason: reason || 'playlist-full', message: '队列里歌单已经放满了' }
    return {
      ok: true,
      added,
      total: d.tracks.length,
      shuffled: Boolean(opts?.shuffle),
      playlist: { id: d.id, name: d.name },
    }
  })

  /* B 站视频点播：点歌页里粘 BV 号 / 链接先查一下是不是有这么个视频，
     确认了再入队（不然队列里躺着一条点不开的东西） */
  ipcMain.handle('music:videoInfo', async (_e, text) => {
    const cfg = store.get()
    ensureSession()
    return BVIDEO.videoInfo(text, { session, mode: net.resolveMode('bilibili', cfg) })
  })

  ipcMain.handle('music:enqueueVideo', (_e, v, requester) =>
    musicEnqueue({ kind: 'video', ...(v || {}) }, requester, { source: 'self' }),
  )

  /**
   * 视频的**整条播放地址**走这条路：platform=html5 的音视频混流 mp4，
   * 原生 <video> 直接播（画面和声音同一个元素）。见 bilibili/video.cjs。
   * CP_E2E 下可换成桩（本地 data: URL），见 __cpE2E.video。
   */
  ipcMain.handle('music:videoAudio', async (_e, v) => {
    const cfg = store.get()
    ensureSession()
    if (typeof videoAudioProvider === 'function') return videoAudioProvider(v || {})
    return BVIDEO.videoPlayUrl(v || {}, {
      session,
      mode: net.resolveMode('bilibili', cfg),
      qn: videoQualityWanted(),
    })
  })

  /** 主播手动开始播队列第一首 */
  ipcMain.handle('music:play', () => {
    if (!musicCurrent) musicAdvance()
    pushMusicState()
    return musicSnapshot()
  })

  /** 播完 / 切歌 */
  ipcMain.handle('music:next', () => {
    musicAdvance()
    pushMusicState()
    return musicSnapshot()
  })

  /** 回到上一首（真身在 musicPrev） */
  ipcMain.handle('music:prev', () => musicPrev())

  ipcMain.handle('music:remove', (_e, index) => {
    if (Number.isInteger(index) && index >= 0 && index < musicQueue.length) musicQueue.splice(index, 1)
    pushMusicState()
    return musicSnapshot()
  })

  ipcMain.handle('music:clear', () => {
    musicQueue.length = 0
    pushMusicState()
    return musicSnapshot()
  })

  /* ------------------------ 网易云网页登录 ------------------------ */

  /**
   * 开一个窗口让用户直接登录网易云，登录成功自动把 Cookie 存进配置。
   *
   * 为什么不去逆向它的扫码接口：unikey 能拿到，但 qrcode/create 和 qrcode/check
   * 实测全是 404（官方路径已经变了），自己拼出来的二维码扫了也没地方验状态。
   * 而程序本身就是 Chromium —— 直接用真窗口打开官网登录页，
   * 登录完从 session 的 Cookie 罐里读 MUSIC_U，走的是官方自己的流程，最稳。
   * 扫码、手机号、账号密码哪种方式登录都行，只要页面登录成功就会触发。
   */
  ipcMain.handle('music:login', async () => {
    if (ncmWin && !ncmWin.isDestroyed()) {
      ncmWin.focus()
      return { ok: true, opened: true }
    }
    try {
      ncmWin = openNeteaseLoginWindow()
      return { ok: true, opened: true }
    } catch (e) {
      return { ok: false, message: String(e?.message || e) }
    }
  })

  ipcMain.handle('music:loginCancel', () => {
    closeNeteaseLogin()
    return { ok: true }
  })

  /* ---------------------------- 音色库 ---------------------------- */

  ipcMain.handle('voices:search', async (_e, source, keyword, opts) => {
    const cfg = store.get()
    const policy = cfg.voicePolicy || {}
    const sources = !source || source === 'all' ? policy.searchSources || ['mimo'] : [source]
    const r = await V.searchEverywhere(sources, {
      keyword: String(keyword || ''),
      limit: Number((opts && opts.limit) || policy.searchLimit || 12),
      cfg,
      force: Boolean(opts && opts.force),
    })
    return r
  })

  ipcMain.handle('voices:library', () => {
    const cfg = store.get()
    return { library: cfg.voiceLibrary || [], bindings: cfg.voiceBindings || {} }
  })

  /**
   * 外网连通性体检。用 DNS → TCP → HTTP 三步把「域名被污染」「代理没生效」
   * 「Key 不对」区分开，省得看到一句 fetch failed 不知道从哪下手。
   */
  ipcMain.handle('voices:netcheck', async (_e, which) => {
    const cfg = store.get()
    const mode = cfg.proxy?.mode || 'auto'
    const targets = []
    const want = which && which !== 'all' ? [which] : ['fish', 'openai', 'mimo']
    for (const id of want) {
      const base = String(cfg.platformBase?.[id] || '').trim() || V.DEFAULT_BASE[id]
      if (!base) continue
      targets.push({
        id,
        label: { fish: 'Fish Audio', openai: 'OpenAI', mimo: '小米 MiMo' }[id] || id,
        base,
        mode: net.resolveMode(id, cfg),
      })
    }
    const results = []
    for (const t of targets) {
      const r = await net.checkEndpoint(t.base, { mode: t.mode, timeoutMs: 8000 })
      results.push({ ...t, ...r, modeSource: mode })
    }
    return { results, mode }
  })

  /**
   * 单独验一把 Key：不合成、不产生费用，只问平台「这把钥匙认不认」。
   * 「连通性自检」只能说明网络通不通，说不清 Key 对不对，这里补上后半段。
   */
  ipcMain.handle('voices:keycheck', async (_e, source) => {
    const cfg = store.get()
    const id = String(source || 'fish')
    const isLlm = id === 'llm'
    const label = isLlm ? L.providerOf(cfg).label : { fish: 'Fish Audio', openai: 'OpenAI' }[id] || id
    const key = isLlm ? L.keyFor(cfg) : keyForPlatform(id)
    const info = describeKey(key)
    if (!key) {
      return { ok: false, source: id, label, key: info, status: 0, message: `还没填写 ${label} 的 API Key` }
    }
    const base = isLlm
      ? L.baseFor(cfg)
      : id === 'fish'
        ? fishBase(
            String(cfg.platformBase?.fish || '').trim() ||
              (cfg.tts?.provider === 'fish' ? String(cfg.tts?.baseUrl || '').trim() : '') ||
              V.DEFAULT_BASE.fish,
          )
        : String(cfg.platformBase?.[id] || '').trim().replace(/\/+$/, '') || V.DEFAULT_BASE[id] || ''
    if (!base) return { ok: false, source: id, label, key: info, status: 0, message: '这个平台没有接口地址' }

    /**
     * Fish 必须真合成一次才算验过。
     * 只读接口在 Key 不对时也可能给 200；而钱包接口对只有 TTS 权限的 scoped key
     * 会回 403 billing:read。所以以真合成出音频为唯一通过标准（钱包只做可选诊断）。
     */
    if (id === 'fish') {
      const probe = await probeFish({
        apiKey: key,
        baseUrl: base,
        model: cfg.platformModel?.fish || PROVIDERS.fish?.models?.[0] || 's3-pro-free',
        // 音色可以不带：这家平台不给 reference_id 也能出声（用默认音色）。
        // 但绑了就顺带一起验，音色 id 失效能当场发现。
        voice: currentFishVoice(cfg),
        proxy: cfg.proxy,
      })
      log?.info(`[keycheck] Fish 合成实测 ok=${probe.ok}`, probe.message)
      return {
        ok: probe.ok,
        source: id,
        label,
        key: info,
        status: probe.ok ? 200 : Number(probe.tried?.[0]?.status) || 0,
        message: probe.message,
        workingModel: probe.workingModel,
        tried: probe.tried,
        account: probe.account,
      }
    }

    // 其余平台挑一个「必须带 Key 才能过」的轻量 GET：拿 200 就说明 Key 是有效的
    const url = `${base}/models`
    let res
    try {
      res = await net.httpJson(url, {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        timeoutMs: 15000,
        mode: net.resolveMode(isLlm ? L.providerOf(cfg).id : id, cfg),
      })
    } catch (e) {
      log?.warn(`[keycheck] ${label} 请求失败`, e.message)
      return { ok: false, source: id, label, key: info, status: 0, message: e.message || String(e) }
    }
    if (res.ok) {
      log?.info(`[keycheck] ${label} 通过`, keySummary(key))
      return {
        ok: true,
        source: id,
        label,
        key: info,
        status: res.status,
        message: `${label} 认这把 Key（HTTP ${res.status}）· ${keySummary(key)}`,
      }
    }
    log?.warn(`[keycheck] ${label} 未通过 HTTP ${res.status}`, keySummary(key))
    return {
      ok: false,
      source: id,
      label,
      key: info,
      status: res.status,
      message: net.describeHttpError(res.status, res.text, { label, keySummary: keySummary(key) }),
    }
  })

  /* ---------------------------- 文本大模型 ---------------------------- */

  // 供应商清单（含默认地址 / 默认模型），界面上的下拉框直接吃这个
  ipcMain.handle('llm:providers', () => ({
    providers: Object.values(L.LLM_PROVIDERS).map((p) => ({
      id: p.id,
      label: p.label,
      baseUrl: p.baseUrl,
      defaultModel: p.defaultModel,
      keyUrl: p.keyUrl,
      note: p.note,
    })),
    formula: L.DESIGN_FORMULA,
    template: L.defaultTemplate(),
  }))

  // 在线拉模型列表。模型名是唯一没法写死的东西 —— 各家随时上下架
  ipcMain.handle('llm:models', async () => {
    const cfg = store.get()
    const r = await L.listModels(cfg)
    log?.info(`[llm] 模型列表 ${r.provider} ok=${r.ok} 共 ${r.models.length} 个`, r.message || '')
    return r
  })

  // 验 Key + 验模型名。列表接口不通时会退化成发一句话看能不能出字
  ipcMain.handle('llm:check', async () => {
    const cfg = store.get()
    const r = await L.check(cfg)
    log?.info(`[llm] 自检 ok=${r.ok}`, r.message || '')
    return r
  })

  // 界面上试扩写：不用等直播间有人发命令也能看到补全效果
  ipcMain.handle('llm:expand', async (_e, rough) => {
    const cfg = store.get()
    try {
      const r = await L.expandDesign(rough, cfg)
      if (!r.used) return { ...r, message: r.message || '没走 LLM，用的原话' }
      return r
    } catch (e) {
      const message = e.message || String(e)
      log?.warn('[llm] 扩写失败', message)
      return { ok: false, used: false, text: String(rough || ''), message }
    }
  })

  ipcMain.handle('voices:add', (_e, source, voice) => {
    if (!voice || !voice.id) throw new Error('缺少音色 id')
    return ensureProfile({ source, id: voice.id, name: voice.name, hint: voice.hint })
  })

  ipcMain.handle('voices:save', (_e, profile) => {
    if (!profile || !profile.id) throw new Error('缺少音色档案 id')
    const cfg = store.get()
    const lib = cfg.voiceLibrary || []
    const next = lib.map((p) => (p.id === profile.id ? { ...p, ...profile, id: p.id } : p))
    store.patch({ voiceLibrary: next })
    sendLibraryChanged()
    return next.find((p) => p.id === profile.id) || null
  })

  ipcMain.handle('voices:remove', (_e, id) => {
    const cfg = store.get()
    const bindings = { ...(cfg.voiceBindings || {}) }
    for (const [uid, pid] of Object.entries(bindings)) if (pid === id) delete bindings[uid]
    store.patch({
      voiceLibrary: (cfg.voiceLibrary || []).filter((p) => p.id !== id),
      voiceBindings: bindings,
    })
    sendLibraryChanged()
    return { ok: true }
  })

  ipcMain.handle('voices:bind', (_e, uid, profileId) => {
    const cfg = store.get()
    const bindings = { ...(cfg.voiceBindings || {}) }
    if (profileId) bindings[uid] = profileId
    else delete bindings[uid]
    store.patch({ voiceBindings: bindings })
    sendLibraryChanged()
    return { ok: true }
  })

  ipcMain.handle('voices:unbind', (_e, uid) => {
    // unbindUser 内部已经推过一次库变更事件，界面会自己刷新
    unbindUser(uid)
    return { ok: true }
  })

  /**
   * 把库里的某个音色设成**全局默认**（所有人共用的那条嗓子）。
   *
   * 以前只能在语音页那个下拉里选，而下拉列的是平台自带的音色 —— 自己注册进库的
   * 根本不在里面，于是「明明有这个音色却换不过去」。这里直接从档案把
   * 提供方 / 模型 / 音色 / 格式一起写进 tts 配置。
   */
  ipcMain.handle('voices:useAsDefault', (_e, id) => {
    const cfg = store.get()
    const p = (cfg.voiceLibrary || []).find((x) => x.id === id)
    if (!p) throw new Error('这个音色不在库里')
    const next = {
      provider: p.platform,
      protocol: p.protocol || '',
      // 跟 profileCfg 一个口径：自己指定的 → 全局 → 平台默认
      model: modelForProfile(p, cfg),
      voice: p.voice || '',
      format: p.format || '',
      // 设计 / 克隆音色靠这三样驱动，不带上就还是 preset 那条嗓子
      mimoMode: p.mimoMode || 'preset',
      designPrompt: p.designPrompt || '',
      cloneFile: p.cloneFile || '',
    }
    // Fish 只有一个全局模型：把这条音色实际用的型号同步回 platformModel.fish，
    // 这样「设为默认」之后默认朗读与所有未单独指定的 Fish 音色仍用同一档。
    store.patch(p.platform === 'fish' ? { tts: next, platformModel: { fish: next.model || '' } } : { tts: next })
    // 让朗读页 / VoiceManager 的「设置已生效」立刻跟上；否则徽标和下拉要等下一次操作。
    sendLibraryChanged()
    log?.info('[voices] 设为默认音色', `${p.name}(${p.platform}:${p.voice})`, p.mimoMode || 'preset')
    return { ok: true, tts: store.get().tts }
  })

  // 用指定音色念一句固定的试听词
  ipcMain.handle('voices:test', async (_e, payload) => {
    const started = Date.now()
    const cfg = store.get()
    let synthCfg
    if (payload && payload.profileId) {
      const p = (cfg.voiceLibrary || []).find((x) => x.id === payload.profileId)
      if (!p) throw new Error('这个音色不在库里')
      synthCfg = profileCfg(p)
    } else if (payload && payload.source && payload.voice) {
      synthCfg = profileCfg(
        V.profileFromVoice({ source: payload.source, voice: payload.voice, cfg }),
      )
    } else {
      throw new Error('要试听哪个音色？')
    }
    // 试听 = 验这个音色本身，绝不能悄悄换成备用嗓子（否则坏的 Key 听起来像是好的）
    const audio = await synthesizeWithCache(
      synthCfg,
      '音色试听，大家好，我是你的新声音。',
      '',
      { allowFallback: false },
    ).catch((e) => {
      // 试听失败是用户最需要线索的地方，落一份日志，省得只能看到界面上一句话
      log?.warn(
        '[voices:test] 失败',
        `${synthCfg.provider}(${synthCfg.model || ''}) key=${keySummary(synthCfg.apiKey)}`,
        e.message || String(e),
      )
      throw e
    })
    send('tts:play', {
      ...audio,
      rate: synthPlaybackRate(synthCfg, audio.model || synthCfg.model),
      text: '音色试听',
      meta: { type: 'voice-test' },
      volume: cfg.tts?.volume,
    })
    log?.info('[voices:test] 合成成功', payload?.profileId || `${payload?.source}:${payload?.voice?.id || ''}`)
    return { latency: Date.now() - started }
  })

  ipcMain.handle('overlay:start', async () => {
    ensureSession()
    const port = overlayPort()
    try {
      const p = await ensureOverlay(port)
      store.patch({ overlay: { enabled: true, userStopped: false, port: p } })
      sendOverlayStatus()
      return { ok: true, port: p }
    } catch (e) {
      sendOverlayStatus(e.message)
      return { ok: false, message: e.message || String(e) }
    }
  })

  ipcMain.handle('overlay:stop', async () => {
    if (overlay) await overlay.stop()
    overlay = null
    store.patch({ overlay: { enabled: false, userStopped: true } })
    sendOverlayStatus()
    return { ok: true }
  })

  /** 在浏览器里打开叠加层。带 panel 就开「只有那一块」的地址，方便单独调 */
  ipcMain.handle('overlay:open', async (_e, panel) => {
    const port = overlayPort()
    const p = String(panel || '').toLowerCase()
    const suffix = p && p !== 'all' && OVERLAY_PANELS.indexOf(p) >= 0 ? `/${p}` : ''
    await shell.openExternal(`http://127.0.0.1:${port}/overlay${suffix}`)
    return { ok: true }
  })

  /** 往叠加层推一条假消息，用来确认 OBS 那边到底通没通 */
  ipcMain.handle('overlay:test', () => {
    if (!overlay || !overlay.clientCount) {
      return { ok: false, clients: overlay ? overlay.clientCount : 0 }
    }
    const ev = {
      id: `test-${Date.now()}`,
      type: 'danmaku',
      username: 'ChatsParty',
      content: '叠加层测试消息 —— 看到这条就说明链路通了',
      // 故意带一个真实头像地址：顺手把「抓回来 -> 回填」这一路也验掉
      face: 'https://i2.hdslb.com/bfs/face/ef0457addb24141e15dfac6fbf45293ccf1e32ab.jpg',
      medal: null,
      timestamp: Date.now(),
    }
    overlay.broadcast('event', ev)
    ensureFace(ev.face)
    return { ok: true, clients: overlay.clientCount }
  })

  /* ------------------------ 桌面浮窗（弹幕/观众/礼物/音乐） ------------------------ */
  // 管家本体在模块层（bootstrap 的启动恢复也要用它，见 ensureFloats 定义处）

  ipcMain.handle('float:state', () => ensureFloats().state())

  ipcMain.handle('float:open', async (_e, panel) => {
    if (!FLOAT_PANELS.includes(panel)) return { ok: false, message: `不认识的浮窗：${panel}` }
    try {
      await ensureFloats().open(panel)
      store.patch({ float: { panels: { [panel]: { opened: true } } } })
      pushConfig()
      return { ok: true }
    } catch (e) {
      log?.warn('[float] 打开失败', e.message || String(e))
      return { ok: false, message: e.message || String(e) }
    }
  })

  ipcMain.handle('float:close', (_e, panel) => {
    if (!FLOAT_PANELS.includes(panel)) return { ok: false, message: `不认识的浮窗：${panel}` }
    if (floats && floats.isOpen(panel)) {
      floats.close(panel)
    } else {
      log?.info(`[float] 收到收起指令，但${panel}浮窗并没有开着`)
    }
    store.patch({ float: { panels: { [panel]: { opened: false } } } })
    pushConfig()
    return { ok: true }
  })

  /** 浮窗里的设置弹层：改不透明度 / 字体大小，当场生效 */
  ipcMain.handle('float:set', (_e, panel, patch) => {
    if (!FLOAT_PANELS.includes(panel)) return { ok: false, message: `不认识的浮窗：${panel}` }
    ensureFloats().set(panel, patch || {})
    pushConfig()
    return { ok: true }
  })

  /** 浮窗渲染层问「我这扇窗现在是什么布局」（合并过的话有好几格） */
  ipcMain.handle('float:layout', (e) => ensureFloats().layoutOf(e.sender))

  /** 渲染层拖完接缝：把新比例报回来落盘（只改比例，结构不动） */
  ipcMain.handle('float:setLayout', (e, layout) => ({ ok: ensureFloats().setLayout(e.sender, layout) }))

  /** 按住抓手开始拖动：主进程按光标位置挪窗口，顺便找落点 */
  ipcMain.handle('float:drag:start', async (e, panel, at) => {
    try {
      // at 只有 e2e 会给 —— 真实光标的位置没法伪造，测试里得能指定
      const ok = await ensureFloats().dragStart(e.sender, panel, process.env.CP_E2E ? at : null)
      return { ok: Boolean(ok) }
    } catch (err) {
      log?.warn('[float] 拖动没起来', err?.message || String(err))
      return { ok: false }
    }
  })

  /** 松手：落在落点里就合并，否则只是挪了个位置 */
  ipcMain.handle('float:drag:end', () => {
    ensureFloats().dragEnd()
    return { ok: true }
  })

  /**
   * 浮窗的渲染层说「指针停在我这儿能点的东西上」/「离开了」。
   * 关着的时候鼠标穿过去，主界面照样能点；开着的这一小会儿才抢。
   */
  ipcMain.handle('float:interact', (e, on) => ({ ok: ensureFloats().setInteractive(e.sender, Boolean(on)) }))

  /** 用主进程自己去拉一次叠加层页面，能拿到 HTML 就说明本地服务是活的 */
  ipcMain.handle('overlay:selfcheck', async () => {
    const port = overlayPort()
    const url = `http://127.0.0.1:${port}/overlay`
    const out = { url, running: Boolean(overlay), port, clients: overlay ? overlay.clientCount : 0 }
    if (!overlay) {
      out.ok = false
      out.message = '叠加层服务没在跑，点上面的「启动」'
      return out
    }
    try {
      const r = await net.httpRequest(url, { timeoutMs: 5000, mode: 'direct' })
      out.ok = r.ok
      out.http = r.status
      out.message = r.ok
        ? out.clients
          ? `服务正常，且已有 ${out.clients} 个连接（OBS 浏览器源或桌面浮窗）`
          : '服务正常，但还没有客户端连上 —— 检查 OBS 浏览器源的 URL 是否一致'
        : `HTTP ${r.status}`
    } catch (e) {
      out.ok = false
      out.message = `本地服务访问不了：${e.message}`
    }
    return out
  })

  /**
   * 「关于」页用。version 走 app.getVersion()：开发时读 package.json，
   * 打包后读 exe 的版本信息 —— 所以升级后不用改代码，数字自己跟着变。
   */
  ipcMain.handle('tts:cache:info', () => ({
    // 统计 + 当前策略一起返回，界面一次拿全，不用再读配置
    ...(ttsCache ? ttsCache.stats() : { entries: 0, bytes: 0, hits: 0, putCount: 0 }),
    ...cachePolicy(),
  }))

  ipcMain.handle('tts:cache:clear', () => {
    const r = ttsCache ? ttsCache.clear() : { cleared: 0, bytes: 0 }
    log?.info('[tts-cache] 手动清空', r.cleared, '条')
    return { ok: true, ...r }
  })

  ipcMain.handle('tts:cache:prune', () => ({ ok: true, ...pruneTtsCache() }))

  ipcMain.handle('app:info', () => ({
    // app.getName() / getVersion() 在未打包时给的是 Electron 自己的名字和版本
    // （实测返回 "Electron" 与 "33.4.11"），显示出来会误导，所以统一读 package.json。
    // 打包后 electron-builder 也是拿同一个 version 写进 exe，两边一致。
    name: pkg.productName || pkg.name,
    version: pkg.version,
    electron: process.versions.electron || '',
    chrome: process.versions.chrome || '',
    node: process.versions.node || '',
    platform: `${process.platform}-${process.arch}`,
    /** 打包版还是从源码跑的。关于页据此说明「为什么没自动检查更新」 */
    packaged: app.isPackaged,
  }))

  /**
   * 外链一律交给系统默认浏览器。
   * 渲染层不能直接开窗口，所以这里做一道协议白名单：只放行 http(s)，
   * 挡掉 file:// / 自定义协议，避免被喂一个本地路径或协议处理器链接。
   */
  /**
   * 检查更新。只在启动时自动查一次（渲染层配置就绪后调一次，reason='auto'），
   * 关于页的手动按钮走 reason='manual'。
   *
   * 两个刻意的限制：
   *   1. 版本号读 package.json，不用 app.getVersion() —— 未打包时后者是 Electron
   *      自己的版本（33.4.11），拿它去比会永远认为「线上是新的」（见上面 app:info 的注释）。
   *   2. 未打包（从源码跑）不自动查。开发时 package.json 的版本通常低于线上最新
   *      Release，每次启动都弹「有新版本」纯属噪音；手动点还是照查。
   */
  ipcMain.handle('app:updateCheck', async (_e, payload) => {
    const auto = payload?.reason === 'auto'
    if (auto) {
      if (autoUpdateChecked) return { ok: false, skipped: true, reason: 'already', current: pkg.version }
      autoUpdateChecked = true
      if (!app.isPackaged) return { ok: false, skipped: true, reason: 'dev', current: pkg.version }
      if (store.get().general?.autoCheckUpdate === false) {
        return { ok: false, skipped: true, reason: 'off', current: pkg.version }
      }
    }
    const r = await checkLatest({ current: pkg.version })
    if (!r.ok) {
      // 连不上就放弃：不重试、不弹窗。只在日志里留一行，方便排查是不是网络问题
      log?.info('[update] 检查更新没成', r.reason, r.message || '')
    } else if (r.hasUpdate) {
      log?.info('[update] 发现新版本', r.latest, '当前', r.current)
    }
    return r
  })

  ipcMain.handle('app:openExternal', async (_e, url) => {
    let u
    try {
      u = new URL(String(url || ''))
    } catch {
      return { ok: false, message: '链接无效' }
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      return { ok: false, message: `不支持的协议：${u.protocol}` }
    }
    try {
      await shell.openExternal(u.href)
      return { ok: true }
    } catch (e) {
      return { ok: false, message: e?.message || '打不开链接' }
    }
  })

  ipcMain.handle('app:diagnostics', () => {
    const cred = store.get().credentials || {}
    return {
      hasCredentials: Boolean(cred.SESSDATA && cred.bili_jct),
      savedAt: Number(cred.savedAt) || 0,
      uid: cred.DedeUserID || '',
      loadError: store.loadError || '',
      saveError: store.saveError || '',
      logPath: log ? log.file : '',
      // 上一版配置的备份，出事了能从这里捞回来
      /** 这一次启动实际用的是不是 GPU 渲染（开关改了要重启才生效） */
      gpu: GPU_ON,
      backupPath: store.file ? `${store.file}.bak` : '',
      voiceCount: (store.get().voiceLibrary || []).length,
      bindingCount: Object.keys(store.get().voiceBindings || {}).length,
    }
  })

  ipcMain.handle('app:exportLog', async () => {
    const res = await dialog.showSaveDialog(win, {
      title: '导出配置',
      defaultPath: 'chatsparty-config.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (res.canceled || !res.filePath) return { ok: false }
    const safe = JSON.parse(JSON.stringify(store.get()))
    if (safe.credentials) {
      safe.credentials.SESSDATA = safe.credentials.SESSDATA ? '***' : ''
      safe.credentials.bili_jct = safe.credentials.bili_jct ? '***' : ''
    }
    if (safe.tts) safe.tts.apiKey = safe.tts.apiKey ? '***' : ''
    fs.writeFileSync(res.filePath, JSON.stringify(safe, null, 2), 'utf8')
    return { ok: true, path: res.filePath }
  })
}

/**
 * 叠加层该听哪个端口。
 *
 * 平时就是配置里那个（默认 12450）。**测试脚本必须把它换掉** ——
 * `start()` 碰到端口被占是会往后顺延没错，但顺延救不了这个场景：
 * 你正在直播、真实实例占着 12450，测试实例就会静静占掉 12451；
 * 反过来更糟 —— 你自己没开、测试先占了 12450，之后真实实例被挤到 12451，
 * 而 OBS 里那几个源写死的还是 12450，直播时就是一片透明、还不报错。
 * 所以测试一律用 `CP_OVERLAY_PORT` 指一个别处的端口，别去碰 12450。
 */
function overlayPort() {
  const forced = Number(process.env.CP_OVERLAY_PORT)
  if (Number.isInteger(forced) && forced > 0) return forced
  return Number(store.get().overlay?.port) || 12450
}

function sendOverlayStatus(error) {
  const port = overlayPort()
  send('overlay:status', {
    enabled: Boolean(overlay),
    port,
    url: `http://127.0.0.1:${port}/overlay`,
    clients: overlay ? overlay.clientCount : 0,
    error: error || '',
  })
}

/**
 * 起叠加层服务。端口被占会自动往后顺延，并且把「有几个连接」实时推给界面 ——
 * 之前只显示「运行中」，OBS 到底连没连上完全看不出来。
 */
async function ensureOverlay(port) {
  if (!overlay) {
    overlay = new OverlayServer(port)
    overlay.configProvider = () => {
      const c = store.get()
      return { ...c.overlay }
    }
    overlay.faceProvider = () => (faces ? [...faces.cache].map(([src, data]) => ({ src, data })) : [])
    overlay.musicProvider = () => musicSnapshot()
    // 叠加层 <video> 播视频走本服务的流代理（CDN 防盗链），这里供真地址。
    // 缓存在 musicAdvance 换条目时整包作废，不会有旧 key 的遗物流。
    overlay.streamProvider = (key) => cachedStream(String(key || ''))
    overlay.lyricProvider = () => snapshotLyric()
    // 音色选择面板：OBS 中途连上时补发当前那一条，不然要等下一个观众搜才出现
    overlay.voicePickProvider = () => pickQueue.snapshot()
    // 在线观众：OBS 中途连上时补发当前名单，不然要等下一次轮询（十几秒）
    overlay.viewersProvider = () => viewersSnapshot()
    // 表情图册：OBS 在弹幕跑了一阵之后才连上时补发，否则新页面只认自己收到事件之后的那几张图
    overlay.emoticonProvider = () => (emoticons ? emoticons.get() : null)
    overlay.onClientsChange = () => sendOverlayStatus()
  }
  return overlay.start(Number(port) || overlayPort())
}

async function getLoginInfo() {
  try {
    const nav = await session.getJSON('https://api.bilibili.com/x/web-interface/nav')
    if (!nav || nav.code !== 0) return { isLogin: false }
    const d = nav.data || {}
    const info = {
      isLogin: Boolean(d.isLogin),
      mid: d.mid || 0,
      uname: d.uname || '',
      face: d.face || '',
      level: d.level_info?.current_level || 0,
    }
    // 确认在线就补一次持久化；凭据却已经被判失效时把原因带给界面，而不是让它悄悄变成匿名
    rememberIfLoggedIn(info)
    if (!info.isLogin && store.get().credentials?.SESSDATA) {
      info.expired = true
      log?.warn('[auth] 本机保存的凭据已失效，需要重新扫码')
    }
    if (info.face) ensureFace(info.face)
    return info
  } catch (e) {
    log?.warn('[auth] 登录状态查询失败', e.message)
    return { isLogin: false }
  }
}

/* ------------------------------- 启动 ------------------------------- */

/**
 * 「GPU 加速渲染」开关（默认关）。
 *
 * 关着 = 下面那套强制软件渲染：无显卡 / 远程桌面 / 受限环境也能把窗口画出来
 * （实测透明窗在软件渲染下一像素都画不出来，所以浮窗一律不透明，见 float.cjs 顶部）。
 * 打开 = 一个开关都不加，交给 Chromium 自己挑：有显卡就用显卡，GPU 进程起不来它会
 * 自己退回软件渲染。改尺寸时整扇窗不用 CPU 重画一遍，浮窗底部那条 UI 才跟得上边框。
 *
 * ⚠️ 这个决定必须在 app ready **之前**做，而配置（chatsparty.enc）是加密的、
 * 要 ready 之后才解得开 —— 所以开关另存一份明文小文件 gpu.json：配置是主、文件是影，
 * 改配置和启动时都对一次账（bootstrap 里以配置为准重写一遍，写坏了能自愈）。
 */
const GPU_FLAG_FILE = 'gpu.json'

function gpuPref() {
  try {
    const f = path.join(app.getPath('userData'), GPU_FLAG_FILE)
    if (!fs.existsSync(f)) return false
    return JSON.parse(fs.readFileSync(f, 'utf8'))?.enabled === true
  } catch {
    // 读不到 / 写坏了都按「关」处理 —— 软件渲染是兜底那一侧
    return false
  }
}

/** 把配置里的开关镜像到明文小文件。写不进去只影响「下次启动」，不影响这次 */
function syncGpuPref(on) {
  try {
    const f = path.join(app.getPath('userData'), GPU_FLAG_FILE)
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, JSON.stringify({ enabled: on === true }))
    return true
  } catch {
    return false
  }
}

const GPU_ON = gpuPref()
if (!GPU_ON) {
  app.disableHardwareAcceleration()
  // 部分无 GPU / 受限环境下 Chromium 的 GPU 进程起不来会直接崩掉，这里强制走软件渲染。
  // 注意别加 --disable-software-rasterizer：--disable-gpu 之后就靠 SwiftShader 顶上，
  // 把它一起禁掉会让 GPU 进程初始化失败，Chromium 直接 FATAL 退出（整机黑屏）。
  app.commandLine.appendSwitch('disable-gpu')
  app.commandLine.appendSwitch('disable-gpu-compositing')
  app.commandLine.appendSwitch('disable-gpu-sandbox')
}

/**
 * 只允许一个实例。
 *
 * 两个实例会同时读写同一份 chatsparty.enc，而后启动的那个在启动阶段就会
 * 把「它启动那一刻读到的配置」整份写回去（叠加层端口、登录自检都会触发保存），
 * 于是另一个实例期间的改动 —— 音色库、绑定、房间号 —— 会被整段覆盖回旧版本。
 * 表现就是「我明明注册了音色，重开却没了」。所以第二个实例直接退出，
 * 顺便把已有窗口拉到前台，用户不会以为「点了没反应」。
 */
const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    // 这一行是排查「双击没反应」的唯一证据：老实例收到通知却没记日志，就说明它卡住了
    if (log) log.info('[app] 收到二次启动，唤起已有窗口')
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore()
      // 点×只是收进了托盘，这时得把它显出来再置前
      if (!win.isVisible()) win.setSkipTaskbar(false)
      win.show()
      // Windows 有前台锁：直接 focus 经常被系统忽略，用一次性置顶把它顶到最前面
      win.setAlwaysOnTop(true)
      win.focus()
      win.setAlwaysOnTop(false)
    }
  })

  app.whenReady().then(bootstrap)
}

/**
 * 四个桌面浮窗（弹幕/观众/礼物/音乐）的管家。懒建，模块层 ——
 * registerIpc 的四个 IPC 和 bootstrap 的启动恢复都要用它。
 *
 * 浮窗加载的是应用渲染层本尊（?float=<panel> 只渲染那一个区域），
 * 和主窗口共用同一份 preload —— 所以弹幕浮窗能直接发弹幕，
 * 观众/礼物/音乐三块就是弹幕页右侧栏那几个组件本尊，样式天然一致。
 */
function ensureFloats() {
  if (floats) return floats
  floats = new FloatWindows({
    preload: path.join(__dirname, 'preload.cjs'),
    icon: appIcon,
    // 浮窗「开了但看不见」和「压根没开」在屏幕上完全一样，只能靠日志分辨
    log: (m, e) => log?.info(m, e),
    getConfig: () => store.get().float || {},
    patchConfig: (p) => {
      store.patch({ float: p })
      pushConfig()
    },
    load: async (w, panel) => {
      if (isDev) {
        await w.loadURL(`http://127.0.0.1:5180/?float=${panel}`)
      } else {
        await w.loadFile(path.join(__dirname, '..', 'dist-renderer', 'index.html'), {
          query: { float: panel },
        })
      }
      // 头像缓存整包补发给新开的浮窗：ensureFace 解析过一个头像只广播一次，
      // 那时浮窗还没开的话它那边 cache 是空的 —— 之后同一个人再说话也不会
      // 重播（faceDispatched 挡着），浮窗里就一直显示首字母占位。
      try {
        const cached = faces ? [...faces.cache] : []
        for (const [src, data] of cached) {
          if (!w.isDestroyed() && !w.webContents.isDestroyed()) {
            w.webContents.send('live:face', { src, data })
          }
        }
      } catch {
        /* 补发失败只是头像变占位，不影响别的 */
      }
    },
    onState: (s) => send('float:state', s),
  })
  return floats
}

/** 主进程启动流程。抽出来是为了让上面的「单实例」判断保持扁平。 */
function bootstrap() {
  log = new Logger(app.getPath('userData'))
  log.info('[app] 启动', process.version, 'packaged=', app.isPackaged)
  store = new ConfigStore()
  // 明文小文件以配置为准重写一遍：写坏了 / 被别的实例盖掉都能自愈（这次启动已经改不了了）
  syncGpuPref(store.get().general?.gpu === true)
  if (store.loadError) log.error('[store] 配置读取失败，已回退默认值', store.loadError)
  // 启动时把「载入到了什么」写进日志：配置被另一个实例盖掉时，这一行是唯一证据
  const boot = store.get()
  log.info(
    '[store] 已载入',
    `音色库 ${(boot.voiceLibrary || []).length}`,
    `绑定 ${Object.keys(boot.voiceBindings || {}).length}`,
    `房间 ${boot.room?.roomId || '-'}`,
    `凭据 ${boot.credentials?.SESSDATA ? '有' : '无'}`,
    `Fish Key ${keySummary(boot.platformKeys?.fish) || '无'}`,
  )
  registerIpc()
  // 视频 CDN 的防盗链头要在任何媒体请求发出去之前装好
  installVideoRefererHeader()
  createWindow()
  // 托盘图标常驻：启动就建，窗口回来也不撤（用户点名要它一直挂在右下角）
  ensureTray()

  // TTS 缓存：同一套音色 + 同一句话只合成一次，TTL 内复用。
  // 目录放在 userData 下（不在项目里），也不会被仓库/Git 带上。
  ttsCache = createTtsCache({ dir: path.join(app.getPath('userData'), 'tts-cache'), logger: log })
  if (ttsCache.stats().entries) log.info('[tts-cache] 已载入', ttsCache.stats().entries, '条')
  // 启动时先清一遍：上次退出到现在的时长也算在内
  pruneTtsCache()
  cachePruneTimer = setInterval(pruneTtsCache, 10 * 60 * 1000)
  if (typeof cachePruneTimer.unref === 'function') cachePruneTimer.unref()

  // 有存过的凭据就立刻验一次，顺带把登录状态推给界面，不用等用户点开连接页
  verifyStoredLogin()
  // 上次登录的 Cookie 同步给浏览器：B 站视频的内嵌播放器要用它（游客身份看不了会员内容）
  syncBiliCookiesToBrowser().catch(() => {})

  // 叠加层是纯本地服务，开销可以忽略，所以默认就拉起来 ——
  // 之前要手动点「启动」，忘了点就会以为「OBS 没效果」。除非用户主动停过。
  if (store.get().overlay?.userStopped !== true) {
    ensureOverlay(overlayPort())
      .then((p) => {
        store.patch({ overlay: { enabled: true, port: p } })
        sendOverlayStatus()
      })
      .catch((e) => sendOverlayStatus(e.message))
  } else {
    sendOverlayStatus()
  }

  // 上次开着的浮窗都带回来（每个面板独立判断）
  setTimeout(() => {
    ensureFloats()
      .restore()
      .catch((e) => log?.warn('[float] 恢复浮窗失败', e.message || String(e)))
  }, 300)

  // 上次勾了自动连接就顺手接上
  const room = store.get().room
  if (room?.autoConnect && room?.roomId) {
    setTimeout(() => {
      startLive(room.roomId).catch(() => {
        /* 失败会通过 live:status 推送到界面 */
      })
    }, 1500)
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })

  // CP_E2E=1 时自动推一条带头像的测试弹幕，给端到端脚本用，正常启动不会走到
  if (process.env.CP_E2E === '1') {
    setTimeout(() => {
      const ev = {
        id: `e2e-${Date.now()}`,
        type: 'danmaku',
        username: '端到端测试',
        content: '这条是自检消息',
        face: 'https://i2.hdslb.com/bfs/face/ef0457addb24141e15dfac6fbf45293ccf1e32ab.jpg',
        medal: null,
        timestamp: Date.now(),
      }
      dispatchEvent(ev)
    }, 6000)
    // 弹幕指令（#绑定 / #删除音色 这类）只有真实弹幕事件才走得到，而直播连接在测试里
    // 没法起。把派发口和 store 挂到 global 上，端到端脚本才能复现「观众发一条弹幕」。
    // 回执本来要发到直播间，测试里没有直播间，所以顺手截一份下来供断言。
    // 只在 CP_E2E=1 时存在，正常启动不会走到这里。
    const replies = []
    const rawReply = replyChat
    // 第二个参数（{ force }）必须透传：点歌回执靠它绕过语音策略那道门
    replyChat = (text, opts) => {
      replies.push(String(text))
      return rawReply(text, opts)
    }
    global.__cpE2E = {
      dispatchEvent,
      store,
      replies,
      /** 浮窗管家本体：e2e 要在拖动途中改伪造光标的位置（真实光标没法摆） */
      floats: () => ensureFloats(),
      speech,
      /** 纯标点弹幕 → 语气词。结果带随机且有「最近念过」的状态，直接问转换结果最稳 */
      tone: {
        keyOf: (content) => toneKeyOf(content),
        apply: (text, content, cfg) => applyTone(text, content, cfg || store.get().tts),
        table: () => toneTable(store.get().tts),
      },
      /**
       * 合成回退（在线语音挂了 → 换免费嗓子）的测试口。
       * `setSynthesizer` 换掉真正的合成实现，e2e 就能注入「超时」「402 额度用完」
       * 这类只能靠线上触发的失败，不必真去撞 fish.audio。
       */
      ttsFallback: {
        synth: (cfg, text, style, opts) => synthesizeWithCache(cfg, text, style, opts),
        setSynthesizer: (fn) => {
          synthImpl = typeof fn === 'function' ? fn : synthesize
        },
        state: () => ({ ...ttsFallback, active: fallbackActive() }),
        reset: () => {
          ttsFallback.until = 0
          ttsFallback.reason = ''
        },
        classify: (e) => classifyFailure(e),
        canFallback: (e) => canFallback(e),
      },
      /**
       * 关窗缩托盘的测试口。托盘是系统级的（截不了图也没法比对），
       * 真正能验的是「点×之后窗口还在不在、看不看得见、图标建没建起来」。
       */
      tray: {
        mainWindow: () => win,
        show: () => showMainWindow(),
        icon: () => Boolean(tray && !tray.isDestroyed()),
        iconPath: () => trayIconPath(),
        quitting: () => quitting,
        /** 走真退出那条路（托盘菜单里的「退出」）。调了它就准备收尾 */
        quit: () => quitApp(),
      },
      /**
       * 队列堆积加速的测试口。
       * 时序本身在 catch-up.cjs 里有假时钟单测，这里暴露的是**接线后的真状态** ——
       * 「队列读空 → 静默期 → 回原速」这条链只有在真进程里才跑得通。
       */
      catchUp: {
        cfg: () => catchUpCfg(),
        active: () => catchUpCtl.active,
        hasHold: () => catchUpCtl.hasHold(),
        reset: () => catchUpCtl.reset(),
      },
      /** 所有窗口的真实状态。排查「主窗口看不见」时唯一可信的来源 —— 进程表看不出来 */
      windows: () =>
        BrowserWindow.getAllWindows().map((w) => ({
          title: w.getTitle(),
          visible: w.isVisible(),
          minimized: w.isMinimized(),
          bounds: w.getBounds(),
          destroyed: w.isDestroyed(),
        })),
      currentProfileOf,
      /**
       * 表情图册的测试口。
       *
       * 两个面板都要登录态，e2e 的临时 userData 永远没登录 —— 所以既能换掉取数实现，
       * 也能直接塞一份图册。真正要验的是「界面上那行 [表情名] 有没有变成图片」，
       * 以及名字归一（收藏集给 `[dog]`、通用表情给 `啊`）有没有吃掉格式差异。
       */
      emoticons: {
        book: () => (emoticons ? emoticons.get() : {}),
        setBook: (book) => {
          ensureEmoticons()
          emoticons.book = book && typeof book === 'object' ? book : {}
          emoticons.at = Date.now()
          send('emoticons:changed', emoticons.book)
          if (overlay) overlay.broadcast('emoticons', emoticons.book)
        },
        refresh: (force) =>
          ensureEmoticons().refresh(Number(store.get().room?.realRoomId) || 0, { force: Boolean(force) }),
        /** 换掉取面板的实现（不联网也能验合并逻辑） */
        setFetcher: (fn) => {
          ensureEmoticons()
          emoticons.fetchJson = typeof fn === 'function' ? fn : null
        },
        reset: () => {
          if (emoticons) {
            emoticons.reset()
            emoticons.fetchJson = null
          }
        },
      },
      /**
       * 点歌链路的测试口。
       *
       * 这里有两个只能靠**真跑一遍**才看得见的毛病：
       * ① 关掉语音播报后点歌彻底失效（点歌曾住在 maybeSpeak 里）；
       * ② 同一首被点两次时第二条卡住不播（推进 effect 只认 id）。
       * 前者要真发一条弹幕走完整链路，后者要把播放器真跑起来，所以给两个替换口：
       * 搜歌和取歌链接。e2e 用全零 wav 当音源 —— 能解码、有真时长、一点声音都没有。
       */
      music: (() => {
        const orig = { search: NCM.searchMusic, url: NCM.songUrl }
        return {
          snapshot: () => musicSnapshot(),
          /** 假装观众发了条弹幕，走的是真正的 dispatchEvent（点歌 → 入队 → 播报） */
          danmaku: (content, opts) =>
            dispatchEvent({
              type: 'danmaku',
              uid: Number(opts?.uid) || 1,
              username: opts?.username || 'e2e观众',
              content: String(content || ''),
              ...(opts || {}),
            }),
          setSearch: (fn) => {
            if (typeof fn === 'function') NCM.searchMusic = fn
          },
          setUrl: (fn) => {
            if (typeof fn === 'function') NCM.songUrl = fn
          },
          /** 还原真实实现（联网那份） */
          resetSource: () => {
            NCM.searchMusic = orig.search
            NCM.songUrl = orig.url
          },
          next: () => {
            musicAdvance()
            pushMusicState()
            return musicSnapshot()
          },
          /** 「上一首」还能退回去几首（测试用它把旧账清干净再验那条路） */
          history: () => musicHistory.length,
          /** 回到上一首（跟界面上那个键是同一套逻辑） */
          prev: () => musicPrev(),
          /** 清空待播队列（测试用；真界面上是「清空队列」那个键） */
          clear: () => {
            musicQueue.length = 0
            pushMusicState()
            return musicSnapshot()
          },
        }
      })(),
      /** 音色选择面板的队列。断言「台上画的那一帧」和「主进程排的队」是不是同一件事 */
      pickQueue,
      pickSnapshot: () => pickQueue.snapshot(),
      /**
       * 假装本机登录着某个 B 站账号（= 主播自己扫的码）。
       * 「需要粉丝牌」门槛要靠 uid 认出主播，而登录态只有真扫码才有，
       * 测试里没法获得，所以留这个口子把这条路径也验上。
       */
      setOwnUid(uid) {
        ensureSession()
        session.jar.set(`DedeUserID=${Number(uid) || 0}; Domain=.bilibili.com; Path=/; Max-Age=3600`)
      },
      /**
       * 在线观众（高能榜）的派发口。
       *
       * 「拉了一次就不再刷新」这种毛病只有把**真正的轮询**跑起来才看得见 ——
       * 静态断言和单测都验不到「定时器到底有没有在跳」。
       * `setFetcher` 换掉取榜单的实现，测试里不必真联网，只验链路。
       */
      viewers: {
        snapshot: () => viewersSnapshot(),
        config: () => viewersConfig(),
        start: () => startViewersPolling(),
        stop: () => stopViewersPolling(),
        refresh: (opts) => refreshViewers(opts),
        /** 假装房间已经连上了 —— 不真连直播间也能验轮询 */
        setRoom: (room) => store.patch({ room: room || {} }),
        setFetcher: (fn) => {
          ensureSession() // api 是懒建的，不先初始化出来就没得替换
          api.getOnlineViewers = fn
        },
        /**
         * 「在线用户」那一路的派发口。
         *
         * 单独一个口是因为它**要登录**：真实环境里没登录就是 -101，
         * 而 e2e 用的是临时 userData，永远没登录。要验「合并后的界面」
         * 就得把这一路也换掉。
         */
        setOnlineFetcher: (fn) => {
          ensureSession()
          api.getOnlineRank = fn
        },
        /** 数一数真正发出去的请求次数，用来分辨「定时器没跳」和「跳了但没更新」 */
        calls: () => viewersFetches,
      },
      /**
       * B 站视频那条链路的派发口。
       * `setUrlProvider` 把取流换成桩（e2e 用本地 data: URL，不联网也能验
       * 「真渲染层引擎 + 真 <video> 元素」的整条链路）；enqueue/snapshot
       * 直接操作队列，省得测试去够渲染层的 API。
       */
      video: {
        setUrlProvider: (fn) => {
          videoAudioProvider = fn
        },
        enqueue: (item, requester) => musicEnqueue({ kind: 'video', ...(item || {}) }, requester || 'e2e'),
        snapshot: () => musicSnapshot(),
      },
    }
  }
}

/**
 * 启动时检查上次保存的凭据还灵不灵。
 * 不验的话，凭据失效的表现只是「弹幕变成匿名用户」，界面上完全看不出原因。
 */
function verifyStoredLogin() {
  const cred = store.get().credentials
  if (!cred || !cred.SESSDATA) return
  ensureSession()
  getLoginInfo()
    .then((info) => {
      send('bili:login', info)
      log.info('[auth] 启动自检：', info.isLogin ? `已登录 ${info.uname}` : '凭据失效')
    })
    .catch((e) => log.warn('[auth] 启动自检失败', e.message))
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  // 退出这一刻浮窗也会被系统关掉 —— 先把位置记下来，开关和分组留着（下次启动原样摆回来）
  try {
    floats?.shutdown()
  } catch {
    /* noop */
  }
  stopLive()
  // 头像缓存落盘（防抖可能还没到点，退出时补一次）
  if (faces) faces.save()
  if (overlay) overlay.stop()
  // 托盘不主动销毁的话，Windows 上退出后图标会挂一会儿才被系统清掉，
  // 看着就像「没退干净」
  if (tray) {
    try {
      tray.destroy()
    } catch {}
    tray = null
  }
  // 索引是节流写的，退出前补一次落盘，别把「这一轮命中过几次」丢了
  if (cachePruneTimer) clearInterval(cachePruneTimer)
  try {
    ttsCache?.flush()
  } catch {}
})
