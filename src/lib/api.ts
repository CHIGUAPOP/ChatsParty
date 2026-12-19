/** 一张表情图片。w/h 是 B 站给的原始尺寸（0 表示没给），渲染时只用高度 */
export interface EmoticonItem {
  url: string
  w?: number
  h?: number
}

/** 表情图册：归一后的表情名 → 图片。名字已剥掉方括号，同一份里也留了小写键 */
export type EmoticonBook = Record<string, EmoticonItem>

export interface LiveEvent {
  id?: string
  type: 'danmaku' | 'gift' | 'guard' | 'superchat' | 'enter' | 'live' | 'offline' | 'other'
  uid?: number
  username?: string
  face?: string
  content?: string
  medal?: { name: string; level: number; anchorName: string; color: number } | null
  level?: number
  isAdmin?: boolean
  /** 是否是当前直播间主播。主进程补上，OBS 叠加层也靠它显示「主播」标记 */
  isAnchor?: boolean
  color?: number
  giftName?: string
  num?: number
  price?: number
  emots?: Record<string, { url: string; width?: number; height?: number }> | null
  emojiUrl?: string
  timestamp?: number
}

export interface AppConfig {
  room: { roomId: string; realRoomId: number; title: string; anchor: string; anchorUid: number; autoConnect: boolean }
  credentials: {
    SESSDATA: string
    bili_jct: string
    DedeUserID: string
    buvid3: string
    buvid4: string
    refreshToken: string
    savedAt: number
  }
  tts: {
    provider: string
    protocol: string
    baseUrl: string
    apiKey: string
    model: string
    voice: string
    format: string
    speed: number
    pitch: string
    /** 全局默认音色也可以是设计 / 克隆出来的，这时靠下面三样驱动，不看 voice */
    mimoMode?: 'preset' | 'design' | 'clone'
    designPrompt?: string
    cloneFile?: string
    stylePrompt: string
    enabled: boolean
    /** 语音音量：滑块位置 0~1（听感百分比）。这一路由平台自己的 dB 曲线管，没走平方曲线 */
    volume: number
    maxLength: number
    minIntervalMs: number
    perUserCooldownMs: number
    mergeDuplicate: boolean
    readUsername: boolean
    /** B站默认昵称（bili_3706983133743519 这类）不念数字，改念 defaultUserName */
    renameDefaultUser: boolean
    defaultUserName: string
    /** 名字里夹着 4 位以上连续数字时，那一串改念 digitRunText（只换那一串） */
    renameDigitRun?: boolean
    digitRunText?: string
    readGift: boolean
    readGuard: boolean
    readSuperchat: boolean
    readEnter: boolean
    blockWords: string
    /**
     * 观众只发一个标点时（「？」「！」）换成对应语气的语气词再念 —— 孤立符号 TTS 念出来是静音。
     * tones 是主播自己写的那张表（每行「符号 词1 词2 …」，随机抽一个），留空用 builtinTones。
     */
    interjection?: {
      enabled?: boolean
      tones?: string
      /** 内置表（只读）。界面在 tones 为空时按它显示，「恢复内置默认」就是清空 tones */
      builtinTones?: string
      ellipsis?: boolean
    }
    /** 合成缓存：同一套音色 + 同一句话只请求一次，TTL 内复用并刷新时间戳 */
    cache: { enabled: boolean; ttlMs: number; maxMB: number }
    /**
     * 合成失败（超时 / 断网 / 额度用完 / 平台 5xx）时自动换免费嗓子把这句念完 ——
     * 别让直播间因为一个平台抽风就整段静音。Key 填错（401/403）不回退。
     */
    fallback?: {
      enabled?: boolean
      /** edge（免费·免密钥）或 system（本地·离线） */
      provider?: 'edge' | 'system'
      voice?: string
      /** 触发后多久之内不再去撞原平台（ms） */
      cooldownMs?: number
    }
    /**
     * 队列堆积时加速朗读。堆到 threshold 条就用 rate 倍速播（播放端变速不变调，
     * 不改合成语速）；队列读空后再等 holdSec 秒没有新需求才回原速。
     */
    catchUp?: {
      enabled?: boolean
      /** 待念条数（含正在念的这条）到这个数就开始加速 */
      threshold?: number
      /** 加速倍率，1.0 等于不加速 */
      rate?: number
      /** 读空后再等多少秒没有新需求就回原速 */
      holdSec?: number
    }
  }
  theme: {
    seed: string
    mode: 'light' | 'dark'
    contrast: number
    motion?: 'standard' | 'expressive'
  }
  overlay: {
    enabled: boolean
    userStopped?: boolean
    port: number
    maxItems: number
    showFace: boolean
    showMedal: boolean
    showGift: boolean
    showSuperchat: boolean
    /** 信息流样式：普通弹幕轻量行内排版，礼物 / 醒目留言 / 上舰用强调卡片。默认关闭 */
    feedStyle?: boolean
    /** 卡片背景透明度（20–100，百分比）。100 = 当前设计 */
    cardOpacity?: number
    showMusic?: boolean
    musicPos?: string
    musicQueueCount?: number
    danmakuPos?: string
    /**
     * 气泡塞不下时，最老那条往哪边滑出去并淡出。
     * natural = 朝离角落最远的那一侧（贴底往上、贴顶往下），或强制 up / down。
     */
    danmakuOverflow?: 'natural' | 'up' | 'down'
    customCss: string
    /** 界面整体大小百分比（50–200），乘在所有尺寸上 */
    scale?: number
    /** 字体大小百分比（50–200），在整体缩放之上再乘一次字号 */
    fontSize?: number
    showLyric?: boolean
    /** 歌词位置：tc / bc 上下居中，或 tl / tr / bl / br 四个角 */
    lyricPos?: string
    /** 同屏显示的歌词行数（含当前正在唱的那句） */
    lyricLines?: number
    /** 自动避让：画面一窄就把弹幕/点歌/歌词分到互不相交的几段里（默认开） */
    autoLayout?: boolean
    /** 音色选择面板：观众搜音色时把候选摆到直播画面上 */
    showVoicePick?: boolean
    /** 面板位置：tl / tr / bl / br 四个角（默认 tr） */
    voicePickPos?: string
    /** 面板上最多列几条候选（1–6） */
    voicePickHits?: number
    /** 每条候选在画面上存活多久（ms）。同时来了多条就按这个时长排队依次放 */
    voicePickTtlMs?: number
    /** 在线观众（高能榜）面板：常驻在画面上的一小块观众榜 */
    showViewers?: boolean
    /** 观众面板位置：tl / tr / bl / br 四个角 */
    viewersPos?: string
    /** 面板上最多列几个人（1–20） */
    viewersCount?: number
    fontFamily: string
    accent: string
  }
  /**
   * 桌面浮窗：弹幕功能区的每一块都能单独弹出成无边框小窗。
   * 弹出后那块区域在主窗口里就不再显示，收回时物归原主 —— 两边永远只有一份。
   */
  float?: {
    /** 全体浮窗共用的置顶 */
    alwaysOnTop: boolean
    /** 每个面板一份配置 */
    panels: Partial<
      Record<FloatPanel, { opened?: boolean; opacity?: number; scale?: number; bounds?: FloatBounds; showFaces?: boolean }>
    >
    /** 合并过的窗口：布局树 + 位置大小。启动时照着还原 */
    groups?: { layout: FloatLayoutNode; bounds: FloatBounds }[]
  }
  /** 一键准备开播：按顺序拉起本机的直播软件 */
  launchpad?: {
    /** 要拉起的程序 id，顺序就是启动顺序 */
    order: string[]
    /** Steam 库里的程序走 steam://rungameid/<appid>（关掉则直启 exe） */
    useSteam: boolean
    /** 两个程序之间隔多久 */
    gapMs: number
    /** 拉起来之后自动连上直播间 */
    autoConnect: boolean
    /** 已经在跑的就跳过，不再拉一遍 */
    skipRunning: boolean
    /** 扫描不到的手补项 */
    custom?: { id?: string; name?: string; exe: string; hint?: string }[]
  }
  danmaku: {
    sendColor: number
    sendFontSize: number
    sendMode: number
    autoScroll?: boolean
  }
  /**
   * 在线观众（B站高能榜）。
   * 只有「在线且有过互动」的人会上榜，所以它不等于观看人数 ——
   * 界面上必须说清楚，别让主播把榜上人数当成观众总数。
   */
  viewers?: {
    enabled: boolean
    /** 刷新间隔（ms）。风控下限 10 秒，改小会被主进程钳回去 */
    intervalMs: number
  }
  voiceLibrary: VoiceProfile[]
  voiceBindings: Record<string, string>
  /** 弹幕指令的叫法。每类一列，第一个是正名；留空数组 = 用内置叫法 */
  commands?: { voice?: Record<string, string[]> }
  platformKeys: { fish: string; openai: string }
  platformBase: { fish: string; openai: string }
  platformModel: { fish: string }
  llm: {
    provider: string
    baseUrl: string
    apiKey: string
    model: string
    enabled: boolean
    promptTemplate: string
    temperature: number
    maxTokens: number
    noThink: boolean
    timeoutMs: number
  }
  proxy: { mode: 'auto' | 'system' | 'direct' }
  voicePolicy: {
    enabled: boolean
    prefix: string
    requireMedal: boolean
    minMedalLevel: number
    allowBind: boolean
    allowDesign: boolean
    allowSearch: boolean
    allowUnbind: boolean
    searchSources: string[]
    searchLimit: number
    maxAudienceVoices: number
    dailyDesignLimit: number
    cooldownMs: number
    replyInChat: boolean
    fallbackToDefault: boolean
    /** 第一次朗读没绑定音色的观众时，随机给一种 MiMo 文字设计音色（默认开） */
    randomVoiceOnFirstSpeak: boolean
  }
  music: {
    enabled: boolean
    commands: string[]
    autoPlay: boolean
    br: number
    /** 音乐音量：滑块位置 0~1（听感百分比），实际增益是它的平方（见 lib/volume.ts） */
    volume: number
    maxQueue: number
    perUserCooldownMs: number
    maxKeywordLength: number
    announce: boolean
    replyInChat: boolean
    cookie: string
    /** 自己的歌单（账号里的）。仍然走 web 接口取音频 */
    playlist?: {
      /** 上次放的是哪个歌单，界面下次打开直接选中 */
      lastId?: number
      lastName?: string
      /** 一次整单入队的上限 */
      maxEnqueue?: number
    }
  }
  /** B 站视频的声音（画面在官方内嵌播放器里，跨域碰不到它的音量） */
  video: {
    /** 自己那一路音频的音量：滑块位置 0~1（听感百分比），实际增益是它的平方 */
    volume: number
    muted: boolean
    /**
     * B 站视频**请求的**清晰度（qn 码，见 MusicPage 的 QUALITY_OPTIONS）。
     * 实际拿到的可能更低 —— 服务端会夹，真值看 MusicState.streamQuality。
     */
    quality?: number
  }
  window: { width: number; height: number }
  /** 关掉主界面时收进系统托盘（任务栏不留按钮），后台继续收弹幕；真退出走托盘图标的右键菜单 */
  general?: {
    closeToTray?: boolean
    /** 「GPU 加速渲染」（默认关，重启生效）。关着 = 强制软件渲染 */
    gpu?: boolean
    /** 新手引导看过了没有。只有明确 false 才弹 —— 老配置里没这个键 = 不打扰 */
    onboardingSeen?: boolean
    /** 启动时查一次 GitHub Release */
    autoCheckUpdate?: boolean
    /** 点了「这个版本先不提醒」记住的版本号 */
    skipUpdateVersion?: string
  }
}

export interface MusicSong {
  id: number
  name: string
  alias?: string
  artists: string
  album: string
  picUrl?: string
  duration: number
  durationText: string
  playable: boolean
  maxBr: number
  fee: number
}

/** 网易云登录态。没填 Cookie 或 Cookie 失效时 loggedIn=false */
/** 账号里的一个歌单（我创建 / 我收藏） */
export interface MusicPlaylist {
  id: number
  name: string
  trackCount: number
  coverImgUrl?: string
  /** 5 = 我喜欢的音乐；其余是自建 / 收藏的歌单 */
  specialType?: number
  /** 0 = 公开 */
  privacy?: number
  userId?: number
  updateTime?: number
}

/** 一个歌单的曲目（主进程那边把权限合并好了再发过来） */
export interface MusicPlaylistDetail {
  ok: boolean
  reason?: string
  message?: string
  playlist?: {
    id: number
    name: string
    trackCount: number
    /** 歌单真实曲目数（tracks 只取了前 limit 条） */
    total: number
    coverImgUrl?: string
    specialType?: number
  }
  tracks?: MusicSong[]
}

export interface MusicAccount {
  loggedIn: boolean
  /** 自己的 uid。查「我的歌单」要靠它 */
  userId?: number
  nickname: string
  vip: boolean
  vipType: number
  channel: 'weapi' | 'linux'
}

/**
 * 队列里的一条。它**不一定是歌** —— B 站视频（BV 号）走的是同一条队列，
 * 用 kind 区分：歌交给网易云取音频，视频交给内嵌的 B 站官方播放器。
 */
export interface MusicQueueItem {
  /**
   * 队列条目的唯一编号（主进程入队时盖章，只增不减）。
   * **判「换没换条目」必须用它，不能只用 id** —— 同一首歌被点两次时 id 一样，
   * 用 id 判就会当成没换，第二条永远不启动。
   */
  qid?: number
  /** 'song' 是老数据（没有这个字段）的默认值 */
  kind?: 'song' | 'video'
  /**
   * 这条是谁放进来的。老数据（没有这个字段）一律当 request。
   *  - request  观众在弹幕里点的
   *  - self     主播在界面上自己搜了点的
   *  - playlist 主播从自己的歌单放进去的（不占观众点歌的名额，OBS 待播列表也不显示）
   */
  source?: 'request' | 'self' | 'playlist'
  id: number
  name: string
  artists: string
  durationText: string
  picUrl?: string
  requester?: string
  at: number
  /** 仅视频：BV 号 / cid / 总秒数（播放器按它计时推进下一首） */
  bvid?: string
  cid?: number
  duration?: number
}

/** B 站视频信息（点歌页粘 BV 号后查出来的那条） */
export interface VideoInfo {
  bvid: string
  aid: number
  cid: number
  title: string
  up: string
  pic: string
  duration: number
  durationText: string
  page: number
}

export interface MusicState {
  items: MusicQueueItem[]
  current: MusicQueueItem | null
  /**
   * 当前条目的身份串（主进程按 qid 生成，和引擎里 `keyOf` 同一口径）。
   * 心跳 `tick.key` 就是它 —— 外面要判「这条心跳还属不属于当前条目」时用它，
   * 别自己拼 `'video:' + id`（口径一改就对不上）。
   */
  itemKey?: string
  queued: number
  /**
   * 最后一条播放心跳（拥有播放权的窗口每 400ms 推一次，主进程存底）。
   * 新开的窗口（典型：刚弹出的音乐浮窗）挂载时靠它把镜像进度补上，
   * 否则接管播放权那一刻会被当成「换了条目」从头播。
   */
  tick?: { key: string; pos: number; dur: number; playing: boolean } | null
  /** 当前视频的整条流地址（歌没有）。浮窗与叠加层靠它播画面 */
  stream?: string | null
  /**
   * 这条流**实际拿到**的清晰度（B 站 qn 码）。
   * 选了 1080P 也可能被夹回 720P，所以显示的是它，不是设置里选的那档。
   */
  streamQuality?: number
}

export interface MusicAudio {
  id: number
  url: string
  br: number
  size: number
  type: string
  level: string
  expiresIn: number
  /** 实际拿到的音质比设置里选的低 */
  downgraded?: boolean
}

/** 高能榜上的一个人 */
export interface ViewerItem {
  uid: number
  name: string
  face: string
  /** 本场贡献值。榜单就是按它排的；不在榜上的人恒为 0 */
  score: number
  /** 0 = 没有大航海，1 总督 / 2 提督 / 3 舰长 */
  guardLevel: number
  guard: string
  /** 荣誉等级（财富等级），0 表示没有 */
  wealthLevel: number
  medal: { name: string; level: number } | null
  /**
   * 是否在高能榜上。
   *
   * false = 只是「人在房间里」，还没有过互动，所以没有贡献值、也没有排名。
   * 网页端「房间观众」里排名栏显示「-」的那批人就是这些。
   */
  onRank: boolean
}

/**
 * 在线观众快照。主进程轮询之后推过来，界面与 OBS 叠加层读的是同一份。
 *
 * items 是**两份名单合起来**的：高能榜（在线且有互动）+ 在线用户（人在房间里就算）。
 * 但仍然不等于观看人数 —— 挂着一直不动的纯潜水观众两边都不出现。
 *
 * 叠加层读的是同一份，加字段要三处一起改（这里 / main.cjs 的初始值 / overlay 的默认 cfg）。
 */
export interface ViewersState {
  ok: boolean
  roomId: number
  anchorUid: number
  /** 当前在线人数（B站给的近似值，不是「人气值」） */
  onlineNum: number
  items: ViewerItem[]
  updatedAt: number
  error: string
  /**
   * 「在线用户」那一路单独的失败原因。
   *
   * 它要登录态，高能榜不要 —— 没登录时榜还是好的，只是看不到「只看不说」的人。
   * 分开一个字段是为了不把整张榜判死，同时又能把这件事说出来。
   */
  onlineError: string
  fetching: boolean
}

/** 浮窗面板名。和 electron/float.cjs 的 FLOAT_PANELS、?float= 参数逐字一致 */
export type FloatPanel = 'danmaku' | 'viewers' | 'gifts' | 'music'

/** 浮窗记下来的位置与大小。x / y 为 null = 还没记住过；sf = 记这笔时所在屏幕的缩放 */
export interface FloatBounds {
  x: number | null
  y: number | null
  width: number
  height: number
  sf?: number | null
}

/** 桌面浮窗的实时状态。每个面板开了没有、两个旋钮现在是什么值 */
export interface FloatState {
  panels: Record<FloatPanel, { opened: boolean; opacity: number; scale: number; muted?: boolean }>
  alwaysOnTop: boolean
}

/**
 * 一扇浮窗的布局树：叶子是面板，分叉是上下（v）/ 左右（h）两半，r 是前一半占的比例。
 * 渲染层按这棵树摆格子，主进程按同一棵树算拖动落点。
 */
export type FloatLayoutNode =
  | { t: 'leaf'; p: FloatPanel }
  | { t: 'split'; dir: 'h' | 'v'; r: number; a: FloatLayoutNode; b: FloatLayoutNode }

export interface FloatLayoutInfo {
  layout: FloatLayoutNode
  panels: FloatPanel[]
}

/** 拖动时目标窗口里亮的落点预览（窗口内坐标，按 bw/bh 折成百分比摆） */
export interface FloatDockPreview {
  x: number
  y: number
  w: number
  h: number
  /** 整扇窗的宽高 —— 窗口自身有 zoom，坐标不能直接当 CSS 像素用 */
  bw: number
  bh: number
  label: string
}

export interface VoiceSearchHit {
  id: string
  name: string
  hint?: string
  source: string
}

export interface VoiceProfile {
  id: string
  owner: 'builtin' | 'host' | 'audience'
  ownerUid?: number
  ownerName?: string
  enabled?: boolean
  name: string
  platform: string
  provider: string
  protocol: string
  baseUrl?: string
  model?: string
  voice: string
  voiceHint?: string
  format?: string
  speed?: number
  stylePrompt?: string
  mimoMode?: 'preset' | 'design' | 'clone'
  designPrompt?: string
  /** 观众发 #设计 时的原话 / 扩写标记 */
  rawPrompt?: string
  expanded?: boolean
  /** 首次发言自动分配的随机 MiMo 音色 */
  randomVoice?: boolean
  /** 抽中的预设描述 id（voice-styles.cjs），同一种尽量不重复分给两个人 */
  randomStyleId?: string
  cloneFile?: string
  createdAt?: number
}

export interface LlmProvider {
  id: string
  label: string
  baseUrl: string
  defaultModel: string
  keyUrl: string
  note: string
}

export interface LoginInfo {
  isLogin: boolean
  mid?: number
  uname?: string
  face?: string
  level?: number
  // 本机存过凭据，但 B站已经判它失效 —— 需要重新扫码，而不是默默变成匿名
  expired?: boolean
}

interface Bridge {
  config: {
    get: () => Promise<AppConfig>
    patch: (patch: Record<string, unknown>) => Promise<AppConfig>
    reset: () => Promise<AppConfig>
    onNotice: (cb: (p: { messages: string[] }) => void) => () => void
    onChanged: (cb: (c: AppConfig) => void) => () => void
  }
  bilibili: {
    qrGenerate: () => Promise<{ qrcodeKey: string; url: string; dataUrl: string }>
    qrPoll: () => Promise<{ ok: boolean }>
    loginInfo: () => Promise<LoginInfo>
    logout: () => Promise<{ ok: boolean }>
    onQrStatus: (cb: (p: { status: string; message: string }) => void) => () => void
    onLogin: (cb: (info: LoginInfo) => void) => () => void
  }
  live: {
    start: (roomId: string) => Promise<{ ok: boolean; realRoomId?: number; title?: string; message?: string }>
    stop: () => Promise<{ ok: boolean }>
    send: (text: string) => Promise<{ ok: boolean; message?: string }>
    onEvent: (cb: (e: LiveEvent) => void) => () => void
    onStatus: (cb: (s: { status: string; message?: string; roomId?: number }) => void) => () => void
    onPopularity: (cb: (p: { popularity: number }) => void) => () => void
    onError: (cb: (e: { message: string }) => void) => () => void
    onFace: (cb: (p: { src: string; data: string }) => void) => () => void
  }
  /** 在线观众（B站高能榜）。房间没连上时返回一份空状态，不是报错 */
  viewers: {
    state: () => Promise<ViewersState>
    refresh: () => Promise<ViewersState>
    onState: (cb: (s: ViewersState) => void) => () => void
  }
  /**
   * 表情图册（名字 → 图片）。弹幕包自带的 `emots` 只覆盖一部分且键格式不统一，
   * 主进程会把直播面板 + 评论面板合并成一张全量表推过来。
   */
  emoticons: {
    get: () => Promise<EmoticonBook>
    onChanged: (cb: (book: EmoticonBook) => void) => () => void
  }
  tts: {
    providers: () => Promise<Record<string, any>>
    /** 手动拉一次该提供方的音频型号清单。拉到只加进下拉，不自动换 */
    fetchModels: () => Promise<{
      ok: boolean
      provider: string
      label: string
      models: string[]
      added: string[]
      status?: number
      message: string
    }>
    voices: (provider: string, force?: boolean) => Promise<{ ok: boolean; voices?: any[]; message?: string }>
    /** 试听：text 留空念默认句；voice 给了就只换音色，别的照当前配置 */
    test: (payload?: { text?: string; voice?: string }) => Promise<{ base64: string; mime: string; latency: number }>
    speak: (text: string) => Promise<{ ok: boolean }>
    ack: () => void
    skip: () => Promise<{ skipped: boolean; pending: boolean; queued: number }>
    clear: () => Promise<{ cleared: number }>
    queue: () => Promise<{ queued: number; busy: boolean; playing: boolean; state: string; text: string }>
    onPlay: (
      cb: (p: {
        base64: string
        mime: string
        text: string
        meta: unknown
        volume: number
        /** 播放倍速：队列堆积时主进程会下发 >1 的值（变速不变调） */
        rate?: number
      }) => void,
    ) => () => void
    onState: (cb: (s: { state: string; text: string }) => void) => () => void
    onError: (cb: (e: { message: string; text: string }) => void) => () => void
    /** 不是失败，是「换了个嗓子在念」这类需要主播知道一声的提示 */
    onNotice: (cb: (n: { message: string; reason?: string; provider?: string }) => void) => () => void
    onSkip: (cb: () => void) => () => void
    cacheInfo: () => Promise<TtsCacheInfo>
    cacheClear: () => Promise<{ ok: boolean; cleared: number; bytes: number }>
    cachePrune: () => Promise<{ ok: boolean; removed: number; bytes: number }>
  }
  voices: {
    search: (
      source: string,
      keyword?: string,
      opts?: { limit?: number; force?: boolean }
    ) => Promise<{ ok: boolean; voices?: VoiceSearchHit[]; errors?: string[] }>
    netcheck: (which?: string) => Promise<{
      mode: string
      results: {
        id: string
        label: string
        base: string
        dns: string
        ip: string
        tcp: string
        http: number | null
        ok: boolean
        message: string
      }[]
    }>
    library: () => Promise<{ library: VoiceProfile[]; bindings: Record<string, string> }>
    keycheck: (source: string) => Promise<{
      ok: boolean
      source: string
      label: string
      key: { len: number; fp: string; empty: boolean }
      status: number
      message: string
      // Fish 专用：真合成实测的结果
      workingModel?: string
      readOnly?: number | null
      tried?: { model: string; status: number; message: string }[]
    }>
    add: (source: string, voice: { id: string; name?: string; hint?: string }) => Promise<VoiceProfile>
    save: (profile: Partial<VoiceProfile> & { id: string }) => Promise<VoiceProfile | null>
    remove: (id: string) => Promise<{ ok: boolean }>
    bind: (uid: number | string, profileId: string | null) => Promise<{ ok: boolean }>
    unbind: (uid: number | string) => Promise<{ ok: boolean }>
    /** 把库里的音色设成全局默认（所有人共用的那条嗓子） */
    useAsDefault: (id: string) => Promise<{ ok: boolean; tts: AppConfig['tts'] }>
    test: (payload: { profileId?: string; source?: string; voice?: any }) => Promise<{ latency: number }>
    onChanged: (cb: (p: { library: VoiceProfile[]; bindings: Record<string, string> }) => void) => () => void
  }
  music: {
    search: (keyword: string, limit?: number) => Promise<MusicSong[]>
    url: (id: number) => Promise<MusicAudio>
    lyric: (id: number) => Promise<{ lrc: { time: number; text: string }[]; raw: string }>
    /** 上报歌词进度（不按帧，只在换歌 / 换行 / 播放状态变化时调） */
    lyricSync: (p: {
      songId: number
      lines?: { time: number; text: string }[]
      index: number
      playing: boolean
    }) => Promise<void>
    check: () => Promise<{
      ok: boolean
      song: MusicSong
      audio: MusicAudio
      account: MusicAccount
      channel: string
      latency: number
    }>
    account: () => Promise<MusicAccount>
    /** 开一个窗口让用户登录网易云官网，登录成功会自动保存 Cookie */
    login: () => Promise<{ ok: boolean; opened?: boolean; message?: string }>
    loginCancel: () => Promise<void>
    onLogin: (cb: (r: { ok: boolean; cookie?: string; nickname?: string; vip?: boolean; cancelled?: boolean; message?: string }) => void) => () => void
    state: () => Promise<MusicState>
    enqueue: (song: MusicSong, requester?: string) => Promise<{ ok: boolean; position?: number; reason?: string }>
    /** 我的歌单列表。没登录时 ok=false、reason='no-login' */
    playlists: () => Promise<{
      ok: boolean
      reason?: string
      message?: string
      uid?: number
      nickname?: string
      playlists?: MusicPlaylist[]
    }>
    /** 一个歌单里的曲目 */
    playlistTracks: (id: number, limit?: number) => Promise<MusicPlaylistDetail>
    /**
     * 整单入队。
     *   replace  先清空队列（当前正在播的那首不动）
     *   playNow  立刻从歌单第一首开始，不等当前这首播完
     */
    enqueuePlaylist: (
      id: number,
      opts?: { replace?: boolean; playNow?: boolean; shuffle?: boolean; limit?: number; requester?: string },
    ) => Promise<{
      ok: boolean
      added?: number
      total?: number
      shuffled?: boolean
      reason?: string
      message?: string
      playlist?: { id: number; name: string }
    }>
    /** 查一条 B 站视频（BV 号或链接） */
    videoInfo: (text: string) => Promise<VideoInfo>
    /** B 站视频入同一条队列 */
    enqueueVideo: (v: VideoInfo, requester?: string) => Promise<{ ok: boolean; position?: number; reason?: string }>
    /**
     * B 站视频的**整条播放地址**（platform=html5，音视频混流的 mp4）。
     * 原生 <video> 直接播它 —— 画面和声音从同一个元素出。
     */
    videoAudio: (v: { bvid?: string; cid?: number }) => Promise<{ url: string; quality?: number }>
    /**
     * 跨窗口播放权（见 music-engine 顶部说明）：同一时刻只有一个窗口真正出声。
     * 拥有者把当前进度当心跳推出去，其余窗口照着镜像；非拥有者的
     * 播放/暂停/拖进度转发给拥有者去执行。
     */
    tickPush: (p: { key?: string; pos: number; dur: number; playing: boolean }) => void
    onTick: (cb: (p: { pos: number; dur: number; playing: boolean }) => void) => () => void
    remote: (cmd: { type: 'toggle' } | { type: 'seek'; sec: number } | { type: 'volume'; v: number }) => void
    onRemote: (cb: (cmd: { type: 'toggle' } | { type: 'seek'; sec: number } | { type: 'volume'; v: number }) => void) => () => void
    /** 视频清晰度被改了：主进程喊一声，渲染层丢掉本地缓存的流并按新清晰度重取（进度接回原处） */
    onReload: (cb: () => void) => () => void
    play: () => Promise<MusicState>
    next: () => Promise<MusicState>
    /** 回到上一首（主进程留着播过的那份底） */
    prev: () => Promise<MusicState>
    remove: (index: number) => Promise<MusicState>
    clear: () => Promise<MusicState>
    onState: (cb: (s: MusicState) => void) => () => void
  },
  llm: {
    providers: () => Promise<{
      providers: LlmProvider[]
      formula: string
      template: string
    }>
    models: () => Promise<{
      ok: boolean
      provider: string
      label: string
      base: string
      models: string[]
      status?: number
      message: string
    }>
    check: () => Promise<{
      ok: boolean
      provider: string
      models: string[]
      status?: number
      message: string
    }>
    expand: (rough: string) => Promise<{
      ok: boolean
      used: boolean
      text: string
      raw?: string
      model?: string
      message?: string
    }>
  }
  overlay: {
    start: () => Promise<{ ok: boolean; port?: number; message?: string }>
    stop: () => Promise<{ ok: boolean }>
    /** 不带参数 = 打开「全部」那个地址；带面板名 = 只开那一块（/overlay/lyric 这种） */
    open: (panel?: string) => Promise<{ ok: boolean }>
    test: () => Promise<{ ok: boolean; clients: number }>
    selfcheck: () => Promise<{
      ok: boolean
      url: string
      running: boolean
      port: number
      clients: number
      http?: number
      message: string
    }>
    onStatus: (cb: (s: { enabled: boolean; port: number; url?: string; clients: number; error?: string }) => void) => () => void
  }
  /** 桌面浮窗：弹幕/观众/礼物/音乐四块，各自弹出为独立小窗（M3 风格） */
  float: {
    state: () => Promise<FloatState>
    open: (panel: FloatPanel) => Promise<{ ok: boolean; message?: string }>
    close: (panel: FloatPanel) => Promise<{ ok: boolean }>
    /** 指针停在浮窗里能点的东西上时告诉主进程：这一小会儿别穿透 */
    interact: (on: boolean) => Promise<{ ok: boolean }>
    /** 浮窗里的设置弹层用：改不透明度 / 字体大小，当场生效 */
    set: (
      panel: FloatPanel,
      patch: { opacity?: number; scale?: number; muted?: boolean },
    ) => Promise<{ ok: boolean }>
    /** 开关、拖拽、关窗都会推一帧，界面据此把圆点/占位摆到正确的位置 */
    onState: (cb: (s: FloatState) => void) => () => void
    /** 这扇浮窗现在是什么布局（合并过的话有好几格） */
    layout: () => Promise<FloatLayoutInfo | null>
    onLayout: (cb: (l: FloatLayoutInfo) => void) => () => void
    /** 拖完接缝：把新的比例告诉主进程落盘（只改比例，结构不动） */
    setLayout: (layout: FloatLayoutNode) => Promise<{ ok: boolean }>
    /** 按住抓手开始拖动 / 松手。主进程按光标位置挪窗口 */
    /** at 只有端到端测试会传（真实光标的位置没法伪造），主进程只在 CP_E2E 下认它 */
    dragStart: (panel: FloatPanel, at?: { x: number; y: number }) => Promise<{ ok: boolean }>
    dragEnd: () => Promise<{ ok: boolean }>
    /** 拖动时目标窗口收到的落点预览；null = 撤掉 */
    onDock: (cb: (d: FloatDockPreview | null) => void) => () => void
    /** 有没有别的窗口正在被拖（好让这扇窗也接住松手） */
    onDrag: (cb: (s: { active: boolean }) => void) => () => void
  }
  app: {
    exportLog: () => Promise<{ ok: boolean; path?: string }>
    diagnostics: () => Promise<Diagnostics>
    info: () => Promise<AppInfo>
    /** reason='auto' 时主进程会跳过开发模式与已检查过的情形，永远不会打扰用户 */
    updateCheck: (opts?: { reason?: 'auto' | 'manual' }) => Promise<UpdateCheckResult>
    openExternal: (url: string) => Promise<{ ok: boolean; message?: string }>
  }
  launchpad: {
    /** 现扫本机的直播相关程序（只读，不启动任何东西） */
    scan: (opts?: { force?: boolean }) => Promise<LaunchpadScan>
    /** 一键拉起，并按配置连上直播间 */
    run: (payload?: {
      order?: string[]
      useSteam?: boolean
      skipRunning?: boolean
      gapMs?: number
      connect?: boolean
      roomId?: string
      rescan?: boolean
    }) => Promise<LaunchpadRunResult>
    /** 手补一个扫描不到的程序 */
    pickExe: () => Promise<{ ok: boolean; exe?: string; name?: string }>
    onProgress: (cb: (p: LaunchpadProgress) => void) => () => void
  }
}

/** 「一键准备开播」扫到的一个程序 */
export interface LaunchpadApp {
  id: string
  name: string
  hint: string
  /** capture=推流/录制，avatar=虚拟形象，tracking=面捕，audio=音频设备，custom=手补 */
  kind: string
  origin: 'steam' | 'external' | 'custom'
  appid: string
  exe: string
  /** 有 appid 但没扫到 exe：装是装了，得手动指定 */
  exeMissing?: boolean
  /** 直启时要带的参数（比如 VTS 官方的 -nosteam） */
  nosteamArg?: string
  installdir?: string
  library?: string
  version?: string
  role?: string
  /**
   * 它要求管理员权限（manifest 里写着 requireAdministrator，直播姬就是这样）。
   * 启动时必须由系统弹一次 UAC，用户点「是」才起得来 —— 没有别的办法。
   */
  elevate?: boolean
  /** 现在是不是已经在跑。null = 查不到（当作未知，不影响启动） */
  running?: boolean | null
}

export interface LaunchpadScan {
  ok: boolean
  message?: string
  steamRoot?: string
  steamExe?: string
  libraries?: string[]
  errors?: string[]
  apps?: LaunchpadApp[]
}

export interface LaunchpadStep {
  id: string
  name: string
  status: 'pending' | 'running' | 'started' | 'skipped' | 'failed'
  message: string
  mode?: string
}

export interface LaunchpadProgress {
  steps: LaunchpadStep[]
  index: number
  connecting?: boolean
}

export interface LaunchpadRunResult {
  ok: boolean
  message?: string
  steps: LaunchpadStep[]
  connect?: { ok: boolean; realRoomId?: number; title?: string; message?: string } | null
}

/** 「关于」页展示的版本与运行时信息。version 由主进程的 app.getVersion() 给 */
export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
  /** false = 从源码跑的（未打包）。这种情况下不会自动检查更新 */
  packaged?: boolean
}

/**
 * 检查更新的结果。
 * ok=false 时 reason 说明为什么没查成（连不上 / 限流 / 开发模式跳过），
 * 只有手动点的时候才值得把这些告诉用户，自动检查一律静默。
 */
export interface UpdateCheckResult {
  ok: boolean
  current: string
  latest?: string
  hasUpdate?: boolean
  /** 下载页：优先 Release 里挂的 exe，退回到 Release 页面 */
  url?: string
  /** Release 正文摘出来的开头 */
  notes?: string
  publishedAt?: string
  /** 跳过自动检查时给的原因：dev / already / off */
  skipped?: boolean
  reason?: string
  message?: string
}

/** TTS 合成缓存的统计与当前策略 */
export interface TtsCacheInfo {
  enabled: boolean
  ttlMs: number
  maxBytes: number
  /** 累计省下的合成次数 */
  hits: number
  /** 累计写入条目次数 */
  putCount: number
  entries: number
  bytes: number
  oldestSavedAt: number
  newestSavedAt: number
  dir: string
}

export interface Diagnostics {
  hasCredentials: boolean
  savedAt: number
  uid: string
  loadError: string
  saveError: string
  logPath: string
  backupPath?: string
  /** 这一次启动实际用的是不是 GPU 渲染（开关改了要重启才生效） */
  gpu?: boolean
  voiceCount?: number
  bindingCount?: number
}

export const api: Bridge = (window as any).chatsparty
