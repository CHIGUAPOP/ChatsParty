'use strict'

/**
 * TTS 适配层。
 * MiMo 走 OpenAI 兼容的 chat/completions（文本放 assistant、风格放 user）；
 * OpenAI 官方及多数第三方走 /audio/speech。两者都支持，界面上可自由填。
 */

const WebSocket = require('ws')
const edge = require('./tts-edge.cjs')
const sapi = require('./tts-sapi.cjs')
const { httpRequest, httpJson, resolveMode, describeHttpError, describeNetError } = require('./lib/net.cjs')
const { normalizeKey, keySummary } = require('./lib/keytext.cjs')

/**
 * Fish Audio 的接口地址。
 *
 * 这里必须写清楚，因为来回踩过两次坑：
 *   - `fishaudio.org`（Kitta Audio）是**另一家公司**的同名产品，密钥与之不通用；
 *   - `fish.audio` 才是 Fish Audio 官方，API 走 `https://api.fish.audio`。
 * 两边产品名一样、Key 长得像，拿错平台一律 401/402，极容易误判成「Key 填错了」。
 *
 * 协议要点（以官方 openapi.json / TTS 指南为准，别再照抄旧文档）：
 *   - 合成 `POST /v1/tts`，模型放在 **model 请求头**（不是 body 字段）；
 *   - 音色是 **reference_id**（音色库里的 model id）；不给也能出声，用默认音色；
 *   - 音色列表是 `GET /model`（**没有 /v1 前缀**，旧文档里的 /v1/models 已 404）；
 *   - 免费模型（s3-pro-free / s2.1-pro-free）只接受默认 prosody（speed=1、volume=0），
 *     传别的会直接 400 —— 所以不要给它们发 prosody，语速在播放端调；
 *   - `GET /wallet/self/package` 需要 Key 带 billing:read scope，只做可选诊断，
 *     不能拿它判定一把只能合成的 Key 无效。
 *
 * 额度有两套，别混为一谈：
 *   平台额度（package.balance）→ 只有免费模型 `s2.1-pro-free` 能用；
 *   API 额度（api-credit）     → 付费模型（s2.1-pro / s1 / s2-pro）才扣这个。
 * 新账号 API 额度是 0，所以默认必须走 `s2.1-pro-free`，否则一定 402。
 */
const FISH_BASE = 'https://api.fish.audio'

const PROVIDERS = {
  edge: {
    id: 'edge',
    name: 'Edge 朗读（免费 · 免密钥）',
    protocol: 'edge-tts',
    baseUrl: '',
    needsKey: false,
    supportsStylePrompt: false,
    models: [],
    voices: [
      { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓 · 女声（推荐）' },
      { id: 'zh-CN-XiaoyiNeural', label: '晓伊 · 女声（活泼）' },
      { id: 'zh-CN-YunxiNeural', label: '云希 · 男声（年轻）' },
      { id: 'zh-CN-YunyangNeural', label: '云扬 · 男声（播报）' },
      { id: 'zh-CN-YunjianNeural', label: '云健 · 男声（有力）' },
      { id: 'zh-CN-YunxiaNeural', label: '云夏 · 男声（少年）' },
      { id: 'zh-CN-liaoning-XiaobeiNeural', label: '晓北 · 东北话' },
      { id: 'zh-CN-shaanxi-XiaoniNeural', label: '晓妮 · 陕西话' },
      { id: 'zh-HK-HiuMaanNeural', label: '曉曼 · 粤语女声' },
      { id: 'zh-TW-HsiaoChenNeural', label: '曉臻 · 台湾国语女声' },
    ],
    formats: ['mp3'],
    note: '走微软 Edge「大声朗读」接口，无需 API Key、不限量。首次使用会拉取完整音色表（300+），中文音色在「音色」下拉里挑即可。',
    /** 朗读页「怎么用」里跟着这个提供方换的分步说明 */
    guide: [
      '什么都不用填：这个框选上就能直接念，不用申请密钥，也不用填地址。',
      '声音在下面「音色」里挑，默认是「晓晓 · 女声（推荐）」；点「刷新音色列表」能拉完整的三百多种。',
      '说话的快慢和高低只能靠「语速与语气」里那两档调，风格指令它不支持。',
      '想先听听效果：在「试听文本」里写一句，点「试听」；留空就念默认句。',
    ],
  },
  system: {
    id: 'system',
    name: '系统语音（本地 · 离线）',
    protocol: 'sapi',
    baseUrl: '',
    needsKey: false,
    supportsStylePrompt: false,
    models: [],
    voices: [],
    formats: ['wav'],
    note: '调用 Windows 系统已安装的语音，完全离线、不联网、零延迟。音色取决于系统里装了什么，点「刷新本机音色」查看。',
    guide: [
      '免密钥、完全离线：调用 Windows 自带的语音，不联网。',
      '「音色」下拉里是本机装了的语音，装了几个就有几个；装完点「刷新音色列表」重新读一遍。',
      '同样不吃风格指令，语气靠语速和音高调。',
      '一点声音都没有：先确认 Windows 本身能出声，并且装的是中文语音。',
    ],
  },
  mimo: {
    id: 'mimo',
    name: '小米 MiMo',
    protocol: 'chat-completions',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    needsKey: true,
    /** 去哪申请 Key。新手引导要给出这条路，别让人自己去搜 */
    consoleUrl: 'https://platform.xiaomimimo.com',
    /** 官方开了 /models 接口，能拉最新的音频型号 */
    canListModels: true,
    models: ['mimo-v2.5-tts', 'mimo-v2.5-tts-voicedesign', 'mimo-v2.5-tts-voiceclone'],
    voices: [
      { id: 'mimo_default', label: 'MiMo-默认' },
      { id: '冰糖', label: '冰糖 · 女声' },
      { id: '茉莉', label: '茉莉 · 女声' },
      { id: '苏打', label: '苏打 · 男声' },
      { id: '白桦', label: '白桦 · 男声' },
      { id: 'Mia', label: 'Mia · 英文女声' },
      { id: 'Chloe', label: 'Chloe · 英文女声' },
      { id: 'Milo', label: 'Milo · 英文男声' },
      { id: 'Dean', label: 'Dean · 英文男声' },
    ],
    formats: ['wav', 'mp3', 'pcm16'],
    note: '限时免费。合成文本必须放在 assistant 消息，风格指令放 user 消息。',
    guide: [
      '第一步：去 platform.xiaomimimo.com 注册，生成一个 API Key，复制下来。',
      '第二步：把密钥整段粘进下面的「API Key」框（限时免费，额度用完再换一家）。',
      '「Base URL」已经填好了，不用改。',
      '如果 Key 以 tp- / ttp- 开头（Token Plan），接口地址要改成 https://token-plan-cn.xiaomimimo.com/v1；按量付费 Key 才用默认地址。',
      '「模型」选 mimo-v2.5-tts；另外两个是「设计音色 / 复刻音色」用的，先别管。',
      '想换语气：在「语速与语气」里写一句风格说明，它会一起发给模型。',
      '出错了：401 / 403 是密钥不对或没权限，402 / 429 是额度用完了或者被限流。',
    ],
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'audio-speech',
    baseUrl: 'https://api.openai.com/v1',
    needsKey: true,
    consoleUrl: 'https://platform.openai.com/api-keys',
    /** 官方开了 /models 接口，能拉最新的音频型号 */
    canListModels: true,
    // 2026-12-31 官方口径：/v1/audio/speech 上的 tts-1 / tts-1-hd / gpt-4o-mini-tts
    // 全部标记为 deprecated，2027-01-06 停用；新接入改走 Realtime API 的
    // gpt-realtime-2.1-mini（WebSocket，出 24kHz mono PCM，这里包成 WAV）。
    // 旧模型继续保留到停用日，让已有配置还能用，不强行替用户切换。
    models: ['gpt-realtime-2.1-mini', 'gpt-4o-mini-tts-2025-12-15', 'gpt-4o-mini-tts', 'tts-1-hd', 'tts-1'],
    voices: ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse', 'marin', 'cedar'].map((v) => ({
      id: v,
      label: v,
    })),
    /** Realtime 模型只认这一组声音（fable / nova / onyx 不在里面） */
    realtimeVoices: ['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse', 'marin', 'cedar'],
    /** tts-1 / tts-1-hd 只认这 9 个；ballad / verse / marin / cedar 只有 gpt-4o-mini-tts 才有 */
    tts1Voices: ['alloy', 'ash', 'coral', 'echo', 'fable', 'onyx', 'nova', 'sage', 'shimmer'],
    formats: ['mp3', 'wav', 'opus', 'aac', 'flac', 'pcm'],
    note: '新模型 gpt-realtime-2.1-mini 走 Realtime WebSocket，输出 WAV；旧的 /v1/audio/speech 模型 2027-01-06 停用，仅作兼容保留。',
    guide: [
      '去 platform.openai.com/api-keys 生成 API Key，整段粘贴到「音色」页「平台接入」的 OpenAI API Key。',
      '接口地址也在「音色」页「平台接入」里统一填；朗读页只管选模型和试听。',
      '新接入选 gpt-realtime-2.1-mini：官方已宣布 /v1/audio/speech 上的 tts-1、tts-1-hd、gpt-4o-mini-tts 于 2027-01-06 停用，新模型改走 Realtime WebSocket。',
      '旧模型仍可临时使用；实时模型不支持 fable / nova / onyx，推荐 marin 或 cedar，输出固定为 24kHz 单声道 WAV。',
      '风格指令在实时模型里作为 instructions 发给模型，不会再混进要朗读的正文。',
      '国内直连通常不通：去「音色」页把「外网请求怎么走」切成「全部走系统代理」，并确认代理软件开着。',
      '报错：401 是 Key 不对；402 / 429 是额度用完或被限流。',
    ],
  },
  fish: {
    id: 'fish',
    name: 'Fish Audio（fish.audio · 在线音色库）',
    protocol: 'fish-tts',
    baseUrl: FISH_BASE,
    needsKey: true,
    consoleUrl: 'https://fish.audio',
    supportsStylePrompt: false,
    canSearch: true,
    /** 官方 openapi.json 里写着 /v1/tts 的 model 头枚举，能问出最新的引擎型号 */
    canListModels: true,
    // 官方 openapi.json 里 /v1/tts 的 model 请求头枚举（2026-12-31 实测：
    // s2-pro / s2.1-pro / s2.1-pro-free / drama-3 / s3-pro / s3-pro-free）。
    // 官方指南：s3-pro 是推荐模型，s3-pro-free 是官方推荐的免费开发档；
    // s1 在 2026-12-31 退役，之后带 s1 的请求会按付费的 s3-pro 计费，所以不再列出来。
    // 名字带 -free 的走平台额度（新账号默认有），其余走 API 额度。
    // 名单按「免费档在前」排 —— 换提供方时取的是 models[0]，
    // 第一个必须是免费那档，新用户才不会一上来就撞 402。
    // 2026-12-31 实测：s2.1-pro-free 约 1.8s；官方推荐的 s3-pro-free 排队约 91s，
    // 直播弹幕念一句等不起，所以默认仍放 s2.1-pro-free，s3-pro-free 放第二。
    models: ['s2.1-pro-free', 's3-pro-free', 's3-pro', 's2.1-pro', 's2-pro', 'drama-3'],
    voices: [], // 没有固定列表，走 GET /model 实时搜
    formats: ['mp3', 'wav'],
    note: 'fish.audio 官方 API。音色库里的音色可直接引用，不用先克隆到自己账号；不绑音色也能用默认音色出声。免费档（s3-pro-free / s2.1-pro-free）只支持默认语速与音量，额外语速由播放端变速不变调处理。',
    guide: [
      'Key 必须在 fish.audio 生成 —— fishaudio.org 是另一家同名平台，密钥不通用（会一直 401）。',
      '模型默认 s2.1-pro-free（免费且实测约 2 秒出声）；s3-pro-free 也免费、质量更高但排队可能很慢（实测约 90 秒）。s3-pro / s2.1-pro / s2-pro / drama-3 要另充 API 额度；全局模型在「音色」页「平台接入」里换。',
      '音色去「音色」页搜一个并「注册」，回到这里的「音色」下拉就能选到；不绑也能用 Fish 默认音色出声。',
      '免费模型不支持自定义 prosody 音量/语速（会 400），这里的「语速」改在播放端变速不变调；音量也由播放端控制。',
      '报错：401 拿错平台的 Key；402 API 额度用完（改回免费模型）；403 这把 Key 没有 TTS 权限；400/422 看平台原话（多半是音色或参数）。',
    ],
  },
  custom: {
    id: 'custom',
    name: '自定义（OpenAI 兼容）',
    protocol: 'chat-completions',
    baseUrl: '',
    models: [],
    voices: [],
    formats: ['wav', 'mp3'],
    note: '自行填写 Base URL、模型与音色，协议可选 chat/completions 或 audio/speech。',
    guide: [
      '自己填 Base URL（OpenAI 兼容服务），再选协议：chat/completions（MiMo 这类）或 audio/speech（OpenAI 这类）。',
      '模型名和音色名按那家服务的文档填，直接写在下面两个输入框里。',
      'Key 有的服务要、有的不要：不要就留空。',
      '报 404 多半是路径或模型名不对；401 是 Key 不被接受。',
    ],
  },
}

const MIME = { wav: 'audio/wav', mp3: 'audio/mpeg', opus: 'audio/ogg', aac: 'audio/aac', flac: 'audio/flac', pcm16: 'audio/wav' }

function normalizeBase(url) {
  return String(url || '').trim().replace(/\/+$/, '')
}

const fs = require('node:fs')

/* -------------------- MiMo 音色复刻样本 -------------------- */

const cloneCache = new Map() // key → data URI，值是几 MB 的字符串，缓存别开太大

/**
 * 复刻音色每次请求都要把样本塞进 audio.voice，格式
 * `data:audio/mpeg;base64,<...>`，官方文档给的上限是 base64 后 10 MB。
 * 同一个文件重复读盘太浪费，用 mtime+size 做 key 缓存一跳。
 */
function cloneDataUri(file) {
  const p = String(file || '').trim()
  if (!p) throw new Error('这个音色缺少复刻用的音频样本')
  if (!fs.existsSync(p)) throw new Error(`复刻样本找不到了：${p}`)

  const stat = fs.statSync(p)
  const key = `${p}|${stat.mtimeMs}|${stat.size}`
  const hit = cloneCache.get(key)
  if (hit) return hit

  const ext = p.split('.').pop().toLowerCase()
  const mime = ext === 'wav' ? 'audio/wav' : ext === 'mp3' ? 'audio/mpeg' : null
  if (!mime) throw new Error('复刻样本只支持 mp3 或 wav')

  const b64 = fs.readFileSync(p).toString('base64')
  if (b64.length > 10 * 1024 * 1024) {
    throw new Error('复刻样本太大了，base64 后不能超过 10 MB')
  }

  const uri = `data:${mime};base64,${b64}`
  if (cloneCache.size > 2) cloneCache.delete(cloneCache.keys().next().value)
  cloneCache.set(key, uri)
  return uri
}

async function synthChatCompletions(cfg, text, style) {
  const base = normalizeBase(cfg.baseUrl)
  if (!base) throw new Error('请先填写 TTS 的 Base URL')

  const messages = []
  const audio = { format: cfg.format || 'wav' }
  let model = cfg.model

  if (cfg.mimoMode === 'design') {
    // voicedesign 没有可持久的 voice id，每次都得把描述文本当 user 消息重算一遍
    model = cfg.model || 'mimo-v2.5-tts-voicedesign'
    const desc = String(cfg.designPrompt || '').trim()
    // user 消息是 voicedesign 的必填项：描述为空时绝不能静默省略后发给平台换回一个 400
    if (!desc) throw new Error('音色设计缺少描述：请写一句音色描述（例如「温柔的御姐音」）再试')
    messages.push({ role: 'user', content: desc })
    messages.push({ role: 'assistant', content: text })
    // 注意：不能传预置音色名，否则会被当成「音色设计 + 预置音色」的非法组合
  } else if (cfg.mimoMode === 'clone') {
    model = cfg.model || 'mimo-v2.5-tts-voiceclone'
    if (style) messages.push({ role: 'user', content: style })
    messages.push({ role: 'assistant', content: text })
    audio.voice = cloneDataUri(cfg.cloneFile)
  } else {
    if (style) messages.push({ role: 'user', content: style })
    messages.push({ role: 'assistant', content: text })
    if (cfg.voice) audio.voice = cfg.voice
  }

  const url = `${base}/chat/completions`
  const key = normalizeKey(cfg.apiKey)
  const res = await httpJson(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'api-key': key,
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({ model, messages, audio, stream: false }),
    timeoutMs: 60000,
    mode: resolveMode(cfg.provider, cfg),
  })

  const json = res.data
  if (!res.ok) {
    const label = cfg.provider === 'mimo' ? '小米 MiMo' : 'TTS 服务'
    const msg = json?.error?.message || json?.message || ''
    if (res.status === 401 || res.status === 403) {
      throw httpFail(
        describeHttpError(res.status, res.text, { label, keySummary: keySummary(key) }),
        res.status,
      )
    }
    throw httpFail(
      `TTS 请求失败：${msg || `HTTP ${res.status} ${String(res.text || '').slice(0, 160)}`}`,
      res.status,
    )
  }
  const data =
    json?.choices?.[0]?.message?.audio?.data || json?.audio?.data || json?.data?.[0]?.audio || ''
  if (!data) throw new Error('TTS 未返回音频数据，请检查模型名与音色是否匹配')
  // MiMo 的 pcm16 是 24kHz 单声道裸 PCM，不是带 RIFF 头的 WAV；
  // 直接按 audio/wav 丢给 <audio> 会解码失败。这里统一包成 WAV 再返回。
  if (cfg.format === 'pcm16') {
    return {
      base64: pcm16ToWav(Buffer.from(data, 'base64')).toString('base64'),
      mime: 'audio/wav',
    }
  }
  return { base64: data, mime: MIME[cfg.format] || 'audio/wav' }
}

/** OpenAI 新模型走 Realtime API；旧的 /v1/audio/speech 模型仍按原协议兼容。 */
function isOpenAIRealtimeModel(model) {
  return /^gpt-realtime/i.test(String(model || '').trim())
}

/** 把配置里的 https://.../v1 转成 Realtime WebSocket 地址。 */
function openAIRealtimeUrl(baseUrl, model) {
  const base = normalizeBase(baseUrl) || PROVIDERS.openai.baseUrl
  let u
  try {
    u = new URL(base)
  } catch {
    throw new Error('OpenAI 的接口地址格式不对：' + base)
  }
  u.protocol = u.protocol === 'http:' ? 'ws:' : 'wss:'
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/realtime`
  u.searchParams.set('model', String(model || 'gpt-realtime-2.1-mini'))
  return u.toString()
}

/** 24kHz / mono / 16-bit PCM → WAV（Realtime 返回的是裸 PCM 分片）。 */
function pcm16ToWav(pcm, sampleRate = 24000) {
  if (!pcm.length) throw new Error('OpenAI 实时语音没有返回音频数据')
  if (pcm.length % 2 !== 0) throw new Error('OpenAI 实时语音返回的 PCM 不完整（字节数不是偶数）')
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // mono
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

/**
 * OpenAI Realtime 单轮朗读：
 *   WebSocket → response.create（文本输入 + instructions + 声音）→
 *   收集 response.output_audio.delta 的 base64 PCM → response.done 完成后包 WAV。
 *
 * gpt-realtime-2.1-mini 不支持 /v1/audio/speech（官方已宣布旧 Speech 模型
 * 2027-01-06 停用），所以新模型必须走这条 WebSocket 路。
 */
function synthOpenAIRealtime(cfg, text, style) {
  const key = normalizeKey(cfg.apiKey)
  if (!key) throw new Error('请先填写 OpenAI 的 API Key')
  const model = String(cfg.model || '').trim() || 'gpt-realtime-2.1-mini'
  const url = openAIRealtimeUrl(cfg.baseUrl, model)
  const voice = String(cfg.voice || '').trim() || 'marin'
  const allowed = PROVIDERS.openai.realtimeVoices || []
  if (allowed.length && !allowed.includes(voice)) {
    throw httpFail(
      `OpenAI 的实时模型不支持音色「${voice}」；请换成 ${allowed.join('、')}，推荐 marin 或 cedar。`,
      400,
    )
  }

  // instructions 是「怎么念」的指令；正文放在 input 里，绝不能再混进要朗读的文本。
  const instructions = [String(style || '').trim(), 'Read the supplied text aloud exactly as written.']
    .filter(Boolean)
    .join(' ')

  return new Promise((resolve, reject) => {
    const options = {
      headers: { Authorization: `Bearer ${key}` },
      handshakeTimeout: 15000,
    }
    const proxy = String(cfg.wsProxy || '').trim()
    try {
      if (proxy) {
        if (/^socks/i.test(proxy)) {
          const { SocksProxyAgent } = require('socks-proxy-agent')
          options.agent = new SocksProxyAgent(proxy)
        } else {
          const { HttpsProxyAgent } = require('https-proxy-agent')
          options.agent = new HttpsProxyAgent(proxy)
        }
      }
    } catch (e) {
      reject(new Error(`OpenAI 实时语音的代理设置不可用：${e.message || e}`))
      return
    }

    let ws
    try {
      ws = new WebSocket(url, options)
    } catch (e) {
      reject(describeNetError(e, url))
      return
    }

    let settled = false
    const chunks = []
    const finish = (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        ws.terminate()
      } catch {
        /* noop */
      }
      if (err) return reject(err)
      try {
        const wav = pcm16ToWav(Buffer.concat(chunks))
        resolve({ base64: wav.toString('base64'), mime: 'audio/wav', model, format: 'wav' })
      } catch (e) {
        reject(e)
      }
    }
    const timer = setTimeout(() => finish(new Error('OpenAI 实时语音合成超时（60 秒没有完成）')), 60000)

    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          type: 'response.create',
          response: {
            output_modalities: ['audio'],
            instructions,
            audio: {
              output: {
                format: { type: 'audio/pcm', rate: 24000 },
                voice,
              },
            },
            input: [
              {
                type: 'message',
                role: 'user',
                content: [{ type: 'input_text', text: String(text || '').slice(0, 4096) }],
              },
            ],
          },
        }),
      )
    })

    ws.on('message', (raw) => {
      let ev
      try {
        ev = JSON.parse(raw.toString())
      } catch {
        return
      }
      if (ev.type === 'response.output_audio.delta' && ev.delta) {
        try {
          chunks.push(Buffer.from(String(ev.delta), 'base64'))
        } catch {
          /* 忽略坏分片，response.done 时会按总长度校验 */
        }
        return
      }
      if (ev.type === 'error') {
        const apiMsg = String(ev.error?.message || ev.message || 'OpenAI Realtime 返回错误')
        const e = new Error(`OpenAI 实时语音合成失败：${apiMsg}`)
        if (ev.error?.status) e.status = Number(ev.error.status)
        finish(e)
        return
      }
      if (ev.type === 'response.done') {
        const status = String(ev.response?.status || '')
        if (status === 'completed' && chunks.length) return finish(null)
        const detail =
          ev.response?.status_details?.error?.message ||
          ev.response?.status_details?.reason ||
          ''
        finish(
          new Error(
            `OpenAI 实时语音没有完成（${status || '无状态'}）${detail ? `：${String(detail).slice(0, 160)}` : ''}`,
          ),
        )
      }
    })

    ws.on('unexpected-response', (_req, res) => {
      const body = []
      res.on('data', (d) => body.push(Buffer.isBuffer(d) ? d : Buffer.from(d)))
      res.on('end', () => {
        const textRes = Buffer.concat(body).toString('utf8')
        finish(httpFail(describeHttpError(res.statusCode, textRes, { label: 'OpenAI' }), res.statusCode))
      })
    })

    ws.on('error', (e) => finish(describeNetError(e, url)))
    ws.on('close', () => {
      if (!settled) finish(new Error('OpenAI 实时语音连接提前关闭，没有收到完整音频'))
    })
  })
}

async function synthAudioSpeech(cfg, text, style) {
  if (isOpenAIRealtimeModel(cfg.model)) return synthOpenAIRealtime(cfg, text, style)
  const base = normalizeBase(cfg.baseUrl)
  if (!base) throw new Error('请先填写 TTS 的 Base URL')
  const mini = /gpt-4o-mini-tts/i.test(String(cfg.model || ''))
  const body = {
    model: cfg.model,
    // instructions 是官方给 gpt-4o-mini-tts 的语气/风格入口，不会混进要朗读的文本；
    // tts-1 / tts-1-hd 不支持 instructions，也不能把提示拼进正文（可能被念出来）——
    // 对它们直接忽略风格，只念正文。
    input: text,
    voice: cfg.voice || 'alloy',
    response_format: cfg.format || 'mp3',
  }
  if (style && mini) body.instructions = String(style).slice(0, 4096)
  if (cfg.speed && Number(cfg.speed) !== 1) body.speed = Math.min(4, Math.max(0.25, Number(cfg.speed)))

  const key = normalizeKey(cfg.apiKey)
  const res = await httpRequest(`${base}/audio/speech`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
      'api-key': key,
    },
    body: JSON.stringify(body),
    timeoutMs: 60000,
    mode: resolveMode(cfg.provider, cfg),
  })

  if (!res.ok) {
    throw httpFail(
      describeHttpError(res.status, res.text, {
        label: cfg.provider === 'openai' ? 'OpenAI' : 'TTS 服务',
        keySummary: keySummary(key),
      }),
      res.status,
    )
  }
  // OpenAI /audio/speech 的 pcm 是 24kHz 单声道裸 PCM；和 MiMo 一样包成 WAV 再播放。
  if (cfg.format === 'pcm') {
    return { base64: pcm16ToWav(res.buffer).toString('base64'), mime: 'audio/wav' }
  }
  return { base64: res.buffer.toString('base64'), mime: MIME[cfg.format] || 'audio/mpeg' }
}

/**
 * 带 HTTP 状态码的失败。
 * 状态码必须挂在错误对象上（不能只留在中文句子里）—— 上层要按它判断
 * 「这次失败值不值得自动换嗓子」，而匹配中文是不可靠的。
 */
function httpFail(message, status) {
  const e = new Error(message)
  if (status) e.status = Number(status)
  return e
}

/**
 * 一次合成失败属于哪一类。
 *
 * 上层靠它决定「要不要临时换一条路走」：
 *   credit  额度用完 / 被限流（402/429）
 *   network 超时、断网、DNS、代理握手失败
 *   server  平台自己 5xx
 *   —— 这三种都是「平台这会儿不顶用」，换免费的嗓子把这一句念完是划算的；
 * config   Key 无效 / 没权限 / 参数不对（401/403/400/404）
 *   —— 这是**配置错了**。静默换嗓子会让人永远发现不了自己的 Key 是坏的，所以不回退。
 */
function classifyFailure(err) {
  const status = Number(err && err.status) || 0
  if (status === 402 || status === 429) return 'credit'
  if (status >= 500) return 'server'
  if (status >= 400) return 'config'
  const kind = err && err.netKind
  if (kind === 'timeout' || kind === 'dns' || kind === 'refused' || kind === 'tls') return 'network'
  return 'other'
}

/** 值得自动换嗓子顶上的那一类失败 */
const FALLBACK_KINDS = new Set(['credit', 'network', 'server'])

function canFallback(err) {
  return FALLBACK_KINDS.has(classifyFailure(err))
}

/**
 * 这份配置是「要 Key 的云平台但没填 Key」吗。
 *
 * 为什么必须单独判一次、而不是让它去请求然后收 401：
 * 空 Key 的 401 被归到 config 类，而 config 类**故意不自动回退**（坏 Key 不能静默掩盖）。
 * 于是一个压根没配语音的人，每来一条弹幕都会白发一次请求、刷一条警告 —— 白白耗流量。
 *
 * 只认 `needsKey === true` 的平台（mimo / openai / fish）。custom 不拦：
 * 自建或本地兼容服务经常压根不校验 Key，猜错就把能用的配置拦死了。
 */
function missingKey(cfg) {
  const p = PROVIDERS[cfg && cfg.provider]
  if (!p || p.needsKey !== true) return false
  return !String((cfg && cfg.apiKey) || '').trim()
}

/* -------------------- 免费 / 本地提供方 -------------------- */

function synthEdge(cfg, text) {
  return edge.synthesize(cfg, text)
}

function synthSapi(cfg, text) {
  // 界面上是 0~1 的音量 + 倍速，换算成 SAPI 的 0~100 / -10~10
  const volume = Math.round((Number(cfg.volume) || 0) * 100)
  const rate = Math.round((Number(cfg.speed) || 1) * 4) - 4 // 1.0 → 0（正常）
  return sapi.synthesize({ voice: cfg.voice, volume, rate }, text)
}

/**
 * Fish（fish.audio 官方 API）：音色库里任一音色的 id 都能直接引用，不必先克隆到自己账号。
 * 模型走 **model 请求头**，不是 body 字段。
 */
const FISH_MODELS = PROVIDERS.fish.models

/**
 * Fish 的接口根地址。
 *
 * 官方是 `https://api.fish.audio`，然后自己拼 `/v1/tts` 和 `/model`。
 * 用户很自然会把「接口地址」填成完整端点 `https://api.fish.audio/v1/tts`（尤其旧版 UI
 * 曾把它当 Base URL 用），于是拼出 `/v1/tts/v1/tts` 404；也见过多写一层 /v1 的。
 * 这里把常见的多写尾巴收掉，项目内所有 Fish 请求共用它。
 */
function fishBase(url) {
  let s = normalizeBase(url)
  if (!s) return FISH_BASE
  s = s.replace(/\/v1\/tts(?:\/stream\/with-timestamp)?$/i, '')
  s = s.replace(/\/v1$/i, '')
  return s || FISH_BASE
}

/** 仅免费档（s3-pro-free / s2.1-pro-free）只接受默认 prosody；付费模型才支持自定义。 */
function isFishFreeModel(modelId) {
  return /-free$/i.test(String(modelId || '').trim())
}

/**
 * 免费 Fish 模型不接受 prosody.speed（会 400），所以当用户把语速调成非 1.0 时，
 * 改在播放端用 playbackRate 变速不变调地补上。付费模型直接用合成参数，返回 1。
 */
function fishPlaybackRate(cfg, modelId) {
  if (!cfg || (cfg.provider !== 'fish' && cfg.protocol !== 'fish-tts')) return 1
  const model = String(modelId || cfg.model || FISH_MODELS[0] || '').trim()
  if (!isFishFreeModel(model)) return 1
  const speed = Number(cfg.speed)
  return Number.isFinite(speed) && speed >= 0.5 && speed <= 2 ? speed : 1
}

/**
 * 合成协议不支持自定义语速时的播放端补偿：
 *   - Fish 免费档（不接受 prosody.speed）
 *   - OpenAI Realtime（response.create 没有 speed 字段）
 * 其余走合成端语速，返回 1。
 */
function synthPlaybackRate(cfg, modelId) {
  if (cfg?.provider === 'openai' && isOpenAIRealtimeModel(modelId || cfg.model)) {
    const speed = Number(cfg.speed)
    return Number.isFinite(speed) && speed >= 0.25 && speed <= 4 ? speed : 1
  }
  return fishPlaybackRate(cfg, modelId)
}

/**
 * 换个模型再试一次的状态码。
 * 402 最常见：API 额度为 0 时付费模型全拒，但免费模型还能出声 —— 必试。
 * **429 不换模型**：官方语义是账号/团队级并发上限，换模型不增加槽位；直接报限流等用户稍后重试。
 * **401 不重试**：官方语义就是 Key 无效，换模型只会多撞几次同样的 401。
 * **403 不重试**：没有 TTS 权限，换任何模型都是同一个结果。
 */
const FISH_RETRY_STATUS = new Set([402])

function fishModelChain(primary) {
  // 只自动退回免费档。付费型号（s3-pro / s2.1-pro / s2-pro / drama-3）是用户自己选的，
  // 不能因为免费档碰巧 402/429 就替用户改去扣付费额度；而 s1 已退役（会被按 s3-pro 计费），
  // 也不能留在链里。回退优先用延迟正常的 s2.1-pro-free（实测 1.8s），s3-pro-free 排队很慢。
  const want = [primary, 's2.1-pro-free', 's3-pro-free']
  return want.filter((m, i) => m && want.indexOf(m) === i)
}

/** 从 Fish 的错误响应里取平台原话，排查 400 时比一句「音色不对」有用得多。 */
function fishServerMessage(res) {
  try {
    const j = JSON.parse(String(res && res.text || ''))
    return String(j?.message || j?.error?.message || j?.detail || '').trim()
  } catch {
    return ''
  }
}

/**
 * 把一次失败的合成翻译成「哪儿错了 + 现在做什么」。
 *
 * 刻意写得短：这里的话最终会一字不差地弹在用户眼前，用户要的是下一步动作，
 * 不是诊断过程。模型名、平台内部错误码、状态码明细、账户配额这类中间信息不进这句话，
 * 它们各自以结构化字段返回（tried / account），由界面单独排版。
 */
function fishError(res, key) {
  if (res.status === 403) {
    // 403 在这家平台是「没权限」，不是「Key 错了」—— 解决办法完全不同，不能混着说
    const detail = fishServerMessage(res)
    return `Fish 拒绝了这次合成（HTTP 403）${detail ? `：${detail.slice(0, 120)}` : ''}。这把 Key 有效，但可能没有 TTS 权限（或缺少所需 scope）；去 fish.audio 的账户页确认权限范围后重试。`
  }
  if (res.status === 402) {
    // 平台额度与 API 额度是两笔账，这里必须把「去哪充值」说准
    return 'Fish 的 API 额度用完了（HTTP 402）。去 fish.audio/app/developers/billing 充值，或把模型改成免费档 s3-pro-free / s2.1-pro-free。'
  }
  if (res.status === 404) {
    return '这个音色不存在（HTTP 404）。去「音色」页重新搜一个并绑定。'
  }
  if (res.status === 400) {
    const detail = fishServerMessage(res)
    if (/prosody|speed|volume/i.test(detail)) {
      return `Fish 拒绝了这次合成的语速/音量参数（HTTP 400）：${detail.slice(0, 160)} 免费模型只支持默认语速与音量；把语速调回 1.0 或换付费模型。`
    }
    return `Fish 说请求参数不对（HTTP 400）${detail ? `：${detail.slice(0, 160)}` : ''}。多半是音色 id 不对或已经失效，去「音色」页重新搜一个并绑定。`
  }
  if (res.status === 401) {
    // 这家平台 401 的头号原因是拿错平台的 Key（fishaudio.org 同名），先点破这一层
    return 'Fish 不认这把 Key（HTTP 401）：fishaudio.org 是另一家平台，密钥不能互换。去 fish.audio/app/developers 重新生成一把，整段粘贴回来再校验。'
  }
  return describeHttpError(res.status, res.text, { label: 'Fish Audio', keySummary: keySummary(key) })
}

/**
 * 组装 /v1/tts 的请求体。
 * 只写 openapi 里明确列出的字段，而且**空值一律不发** —— 平台对多余字段和空串很敏感。
 */
function fishBody(cfg, text, modelId) {
  const body = {
    text: String(text || '').slice(0, 10000),
    format: cfg.format || 'mp3',
  }
  // 音色可以留空：不给 reference_id 会用默认音色出声，不是错误
  const voice = String(cfg.voice || '').trim()
  if (voice) body.reference_id = voice

  // 音量不要发给 Fish：
  //  1) 项目里的 volume 是播放端听感音量，renderer 已经应用在 audio.volume 上；
  //     再换算成 prosody.volume 既会双重衰减，又会被免费模型直接 400。
  //  2) 免费档（s3-pro-free / s2.1-pro-free）只接受默认 speed=1、volume=0，
  //     传任何自定义值都会 400（官方 TTS 指南明确写了），非默认语速由播放端补。
  // 付费模型只把非默认的 speed 发给合成端。
  if (!modelId || isFishFreeModel(modelId)) return body
  const speed = Number(cfg.speed)
  if (Number.isFinite(speed) && speed >= 0.5 && speed <= 2 && speed !== 1) body.prosody = { speed }
  return body
}

async function synthFish(cfg, text) {
  // 密钥统一走清洗：把零宽字符 / 全角空格 / 误抄的 Bearer 前缀去掉，
  // 这类「看起来一模一样但就是 401」的坑占了一大半
  const key = normalizeKey(cfg.apiKey)
  if (!key) throw new Error('请先填写 Fish Audio 的 API Key')

  const base = fishBase(cfg.baseUrl)
  const primary = String(cfg.model || '').trim() || FISH_MODELS[0] || 's3-pro-free'
  const chain = fishModelChain(primary)
  const tried = []
  let last = null

  for (const modelId of chain) {
    let res
    try {
      res = await httpRequest(`${base}/v1/tts`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          model: modelId,
        },
        body: JSON.stringify(fishBody(cfg, text, modelId)),
        timeoutMs: 60000,
        mode: resolveMode('fish', cfg),
      })
    } catch (e) {
      tried.push({ model: modelId, status: 0, message: e.message || String(e) })
      last = e
      // DNS / 拒绝 / TLS 这类明确的网络不通换模型没有意义，直接报。
      // 超时只在一个更快的免费兜底还在后面时继续（s3-pro-free 实测 ~90s，超时后换 s2.1-pro-free 值得）；
      // 默认 s2.1-pro-free 本身都超时，多半是网络/代理问题，再等 s3 只会更慢。
      const rest = chain.slice(chain.indexOf(modelId) + 1)
      if (e && ['dns', 'refused', 'tls'].includes(e.netKind)) break
      if (e && e.netKind === 'timeout' && !rest.includes('s2.1-pro-free')) break
      continue
    }
    if (res.ok && res.buffer.length) {
      // 兜底模型顶上了：告诉调用方，好让它把这个模型记下来，下次别再白试一遍
      return {
        base64: res.buffer.toString('base64'),
        mime: MIME[cfg.format] || 'audio/mpeg',
        model: modelId,
        fallback: modelId !== primary,
        playbackRate: fishPlaybackRate(cfg, modelId),
      }
    }
    const message = fishError(res, key)
    tried.push({ model: modelId, status: res.status, message })
    // 401 / 403 换模型都没意义，直接把结论抛出去
    if (res.status === 401 || res.status === 403) throw httpFail(message, res.status)
    if (!res.ok && FISH_RETRY_STATUS.has(res.status)) {
      last = httpFail(message, res.status)
      continue
    }
    throw httpFail(message, res.status)
  }

  // 每个模型的失败原因都已经收在 tried 里（界面会把「模型 → HTTP 状态」列出来），
  // 这里只抛最后一条 —— 它已经是人话，不必再套一层「试过哪几个模型」的外壳
  if (last) throw last
  throw new Error(`Fish 合成没成功：换过 ${tried.length} 个模型都没出声，先确认网络能访问 fish.audio。`)
}

/**
 * 真·连通性自检：以「真合成出音频」为唯一通过标准。
 *
 * 钱包接口 GET /wallet/self/package 现在要求 Key 带 billing:read scope；
 * 新发的、只勾了 TTS 权限的 Key 会回 403 api_key_scope_forbidden —— 这是权限收窄，
 * 不是 Key 无效。所以钱包只当诊断：只有 401 才提前判 Key 无效；403 忽略，继续真合成。
 * 合成 402 = 额度为 0（换免费档），403 = 没 TTS 权限，401 = Key 不被接受。
 *
 * 报出来的话只讲「哪儿错了 + 现在做什么」，模型名 / 状态码明细 / 账户配额
 * 都不进 message —— 它们各自有结构化字段，界面会单独排版。
 */
async function probeFish(cfg, opts = {}) {
  const key = normalizeKey(cfg.apiKey)
  const base = fishBase(cfg.baseUrl)
  const out = { ok: false, account: null, tried: [], workingModel: '', bytes: 0, message: '' }
  if (!key) {
    out.message = '还没填 Fish Audio 的 API Key'
    return out
  }
  const mode = resolveMode('fish', cfg)

  // 第一步（可选）：钱包接口。只有明确 401 才说明 Key 不被接受；
  // 403 scope 不足、404、5xx 或网络问题都不影响 TTS —— 交给真合成下结论。
  try {
    const acc = await httpJson(`${base}/wallet/self/package`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      timeoutMs: 15000,
      mode,
    })
    out.account = acc.status
    if (acc.status === 401) {
      out.message =
        'Fish 不认这把 Key（HTTP 401）。' +
        '这把 Key 必须是在 fish.audio 生成的：fishaudio.org 是另一家平台，两边的密钥不能互换。' +
        '去 fish.audio/app/developers 重新生成一把，整段粘贴回来、点「保存」，再校验一次。'
      return out
    }
  } catch {
    // 钱包连不上不代表合成接口也连不上（有些代理只放行 /v1/tts）；继续真合成，
    // 真合成也失败时由下面的 tried 给出网络原因。
    out.account = null
  }

  // 第二步：真合成。这家平台不给 reference_id 也能出声（用默认音色），
  // 所以没绑音色照样能验到底通不通 —— 绑了就顺带验音色本身。
  const voiceId = String(opts.voiceId || cfg.voice || '').trim()
  const chain = fishModelChain(String(cfg.model || '').trim() || FISH_MODELS[0] || 's3-pro-free')
  const probeCfg = { ...cfg, voice: voiceId, format: 'mp3' }
  for (const modelId of chain) {
    let res
    try {
      res = await httpRequest(`${base}/v1/tts`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          model: modelId,
        },
        body: JSON.stringify(fishBody(probeCfg, opts.text || '好', modelId)),
        timeoutMs: 30000,
        mode,
      })
    } catch (e) {
      out.tried.push({ model: modelId, status: 0, message: String(describeNetError(e, `${base}/v1/tts`).message) })
      const rest = chain.slice(chain.indexOf(modelId) + 1)
      if (e && ['dns', 'refused', 'tls'].includes(e.netKind)) break
      if (e && e.netKind === 'timeout' && !rest.includes('s2.1-pro-free')) break
      continue
    }
    out.tried.push({ model: modelId, status: res.status, message: res.ok ? '成功' : fishError(res, key) })
    if (res.ok && res.buffer.length) {
      out.ok = true
      out.workingModel = modelId
      out.bytes = res.buffer.length
      break
    }
    if (!FISH_RETRY_STATUS.has(res.status)) break
  }

  if (out.ok) {
    out.message = voiceId
      ? `合成实测通过：出了 ${out.bytes} 字节音频，这把 Key 和当前音色都能正常用。`
      : `合成实测通过：出了 ${out.bytes} 字节音频（用的默认音色）。想换成别的音色，去「音色库」搜一个绑定。`
    return out
  }

  // 合成失败：只报最后一个具体原因。
  // fishError / describeNetError 给出的已经是「哪儿错了 + 现在做什么」，
  // 再拼上「试过哪几个模型」「账户还剩多少配额」只会把重点淹掉 ——
  // 那些中间信息都在 out.tried 里，界面自己要展示就展示。
  const last = out.tried[out.tried.length - 1]
  out.message = (last && last.message) || '合成没成功，先确认网络能访问 fish.audio。'
  return out
}

async function synthesize(cfg, text, style) {
  const protocol = cfg.protocol || PROVIDERS[cfg.provider]?.protocol || 'chat-completions'
  switch (protocol) {
    case 'edge-tts':
      return synthEdge(cfg, text, style)
    case 'sapi':
      return synthSapi(cfg, text, style)
    case 'fish-tts':
      return synthFish(cfg, text, style)
    case 'audio-speech':
      return synthAudioSpeech(cfg, text, style)
    default:
      return synthChatCompletions(cfg, text, style)
  }
}

/**
 * 动态音色：Edge 走在线音色表，系统语音读注册表里已安装的。
 * 失败时回退到内置列表，不阻塞界面。
 */
async function listVoices(provider, { force } = {}) {
  if (provider === 'system') {
    const list = await sapi.listVoices()
    return list.length ? list : PROVIDERS.system.voices
  }
  if (provider === 'edge') {
    try {
      const all = await edge.listVoices({ force })
      const zh = all.filter((v) => /^zh/i.test(v.locale || ''))
      const rest = all.filter((v) => !/^zh/i.test(v.locale || ''))
      return [...zh, ...rest] // 中文排前面
    } catch {
      return PROVIDERS.edge.voices
    }
  }
  return null
}

/**
 * 问平台要一份「音频模型」清单。
 *
 * 模型名是唯一没法写死的东西 —— 各家随时上新，写死一份只会过期。
 * （文本大模型那边早就是同一套做法，见 llm.cjs 的 listModels。）
 *
 * 只取音频相关的：模型接口会把聊天、图像、向量模型也一并列出来，
 * 那些都不是 TTS，混进「模型」下拉只会让人选到根本念不出来的型号。
 */
const AUDIO_MODEL = /tts|audio|speech|voice|realtime/i

/** 已退役 / 会被按别的（付费）型号计费的 Fish 型号：不再当可选项推给用户。 */
const FISH_RETIRED_MODELS = new Set(['s1'])

/**
 * 从 Fish 官方 openapi.json 里挖出 /v1/tts 的 model 请求头枚举。
 *
 * 那是 Fish 当前全部可用的引擎型号（s2-pro / s3-pro …）。
 * 官方没开 /v1/models（实测 404），这份规格就是唯一的清单来源。
 */
function fishModelsFromSpec(spec) {
  const op = spec?.paths?.['/v1/tts']?.post
  const params = Array.isArray(op?.parameters) ? op.parameters : []
  const prm = params.find((x) => x && x.in === 'header' && String(x.name || '').toLowerCase() === 'model')
  const en = prm?.schema?.enum
  if (!Array.isArray(en)) return []
  return [...new Set(en.map((x) => String(x)).filter((m) => m && !FISH_RETIRED_MODELS.has(m)))]
}

async function listAudioModels(cfg) {
  const t = cfg?.tts || {}
  const id = String(t.provider || '')
  const p = PROVIDERS[id]
  const out = { ok: false, provider: id, label: p?.name || id, models: [], added: [], status: 0, message: '' }
  if (!p) {
    out.message = '先在上面选一个提供方'
    return out
  }
  if (id === 'edge' || id === 'system') {
    out.message = '这两个是本地引擎，没有模型列表'
    return out
  }
  if (id === 'fish') {
    // Fish 没有 /v1/models（实测 404），但型号清单写在它自己的 openapi.json 里：
    // /v1/tts 的 model 请求头带一个枚举，那就是当前全部可用的引擎型号。
    // 这条路不用密钥也能问（openapi.json 是公开的）。
    //
    // 枚举里全是 s1 / s2-pro / s3-pro 这种名字，没有 tts / audio 字样 ——
    // 所以不能套 AUDIO_MODEL 那套过滤（一过滤就全筛没了），它本来就是纯 TTS 引擎清单。
    // 接口地址以「音色」页的 platformBase.fish 为准；老配置里 tts.baseUrl 可能是
    // 完整端点 /v1/tts，必须交给 fishBase 收成根地址，否则会拼出 .../v1/tts/openapi.json。
    const fbase = fishBase(cfg.platformBase?.fish || t.baseUrl)
    let spec
    try {
      spec = await httpJson(`${fbase}/openapi.json`, {
        headers: { Accept: 'application/json' },
        timeoutMs: 20000,
        mode: resolveMode(id, cfg),
      })
    } catch (e) {
      out.message = e.message || String(e)
      return out
    }
    out.status = spec.status
    if (!spec.ok) {
      out.message = describeHttpError(spec.status, spec.text, {
        label: p.name,
        hint: '拿不到官方型号清单，就在「模型」里手动填型号名（Fish 的型号写在请求头里）。',
      })
      return out
    }
    const ids = fishModelsFromSpec(spec.data)
    if (!ids.length) {
      out.message = '官方 openapi.json 里没找到 /v1/tts 的型号枚举，型号得照文档填'
      return out
    }
    const known = p.models || []
    const added = ids.filter((m) => !known.includes(m))
    out.added = added
    out.models = mergeAudioModels(known, added)
    out.ok = true
    const free = ids.filter((m) => /-free$/i.test(m))
    out.message = added.length
      ? `Fish 官方清单共 ${ids.length} 个引擎型号，其中 ${added.length} 个是新的：${added.join('、')}`
      : `Fish 官方清单共 ${ids.length} 个引擎型号，都是已知的，没有新的` +
        (free.length ? `（免费档：${free.join('、')}；其余要 API 额度）` : '')
    return out
  }
  // OpenAI 的接口地址 / API Key 在「音色」页的平台接入里，优先于朗读页的旧字段
  const base = normalizeBase(cfg.platformBase?.[id] || t.baseUrl) || p.baseUrl
  const key = normalizeKey((id === 'openai' ? cfg.platformKeys?.openai : '') || t.apiKey)
  if (!base) {
    out.message = '还没有接口地址'
    return out
  }
  if (!key) {
    out.message = `还没填 ${p.name} 的 API Key`
    return out
  }
  let res
  try {
    res = await httpJson(`${base}/models`, {
      headers: { Authorization: `Bearer ${key}`, 'api-key': key, Accept: 'application/json' },
      timeoutMs: 15000,
      mode: resolveMode(id, cfg),
    })
  } catch (e) {
    out.message = e.message || String(e)
    return out
  }
  out.status = res.status
  if (!res.ok) {
    out.message = describeHttpError(res.status, res.text, {
      label: p.name,
      keySummary: keySummary(key),
      hint: '有些中转不开放 /models，这时在模型那一栏手动填型号就行。',
    })
    return out
  }
  const raw = Array.isArray(res.data?.data) ? res.data.data : Array.isArray(res.data) ? res.data : []
  const ids = [...new Set(raw.map((x) => String((typeof x === 'string' ? x : x?.id) || '')).filter(Boolean))]
  if (!ids.length) {
    out.message = '平台返回了空的模型列表'
    return out
  }
  const audio = ids.filter((m) => AUDIO_MODEL.test(m))
  const known = p.models || []
  const added = audio.filter((m) => !known.includes(m))
  out.added = added
  out.models = mergeAudioModels(known, added)
  out.ok = true
  out.message = added.length
    ? `拉到 ${ids.length} 个型号，其中 ${added.length} 个是新的音频模型：${added.join('、')}`
    : audio.length
      ? `拉到 ${ids.length} 个型号，其中 ${audio.length} 个音频模型都是已知的，没有新的`
      : `接口返回了 ${ids.length} 个型号，但没一个像音频模型（名字里带 tts / audio / speech / voice / realtime）`
  return out
}

/**
 * 把新型号并进已知名单。
 *
 * 规矩只有一条：**新的接在后面**，已知的顺序不动。
 * 因为换提供方时取的是 models[0] —— 新的抢到第一位就等于替用户换了模型，
 * 这种事不能替他做（用户点「获取音频模型」只是「让我看看有哪些」）。
 */
function mergeAudioModels(known = [], fetched = []) {
  const base = Array.isArray(known) ? known : []
  const extra = (Array.isArray(fetched) ? fetched : []).filter((m) => !base.includes(m))
  return [...base, ...extra]
}

module.exports = {
  PROVIDERS,
  synthesize,
  normalizeBase,
  listVoices,
  listAudioModels,
  mergeAudioModels,
  fishModelsFromSpec,
  probeFish,
  synthFish,
  FISH_MODELS,
  FISH_BASE,
  fishBase,
  isFishFreeModel,
  fishPlaybackRate,
  synthPlaybackRate,
  isOpenAIRealtimeModel,
  openAIRealtimeUrl,
  pcm16ToWav,
  synthOpenAIRealtime,
  classifyFailure,
  canFallback,
  missingKey,
  FALLBACK_KINDS,
}
