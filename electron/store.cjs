'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { app, safeStorage } = require('electron')
const { PROVIDERS, fishBase } = require('./tts.cjs')

const FILE_NAME = 'chatsparty.enc'

const DEFAULTS = {
  room: {
    roomId: '',
    realRoomId: 0,
    title: '',
    anchor: '',
    // 本房间主播的 uid。弹幕包里没有「我是主播」的标记，
    // 开了「需要粉丝牌」之后要靠它把主播本人放行（见 main.cjs 的 isPrivileged）
    anchorUid: 0,
    autoConnect: false,
  },
  credentials: {
    SESSDATA: '',
    bili_jct: '',
    DedeUserID: '',
    buvid3: '',
    buvid4: '',
    refreshToken: '',
    savedAt: 0,
  },
  tts: {
    provider: 'mimo',
    protocol: 'chat-completions',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    apiKey: '',
    model: 'mimo-v2.5-tts',
    voice: 'mimo_default',
    format: 'wav',
    speed: 1,
    pitch: '+0Hz',
    stylePrompt: '用自然、轻快、亲切的口吻朗读直播弹幕，语速适中，咬字清晰。',
    enabled: true,
    // 音量是「听感百分比」（滑块位置），不是数字增益
    volume: 0.9,
    maxLength: 60,
    minIntervalMs: 700,
    perUserCooldownMs: 8000,
    mergeDuplicate: true,
    readUsername: true,
    /**
     * B 站没改过昵称的账号是 `bili_3706983133743519` 这种，念出来是一长串数字。
     * 打开后这类名字统一按 defaultUserName 念（纯数字的名字同理）。
     */
    renameDefaultUser: true,
    defaultUserName: '一个b站用户',
    /**
     * 名字里夹着一长串数字（4 位以上连续）时，那一串不念数字，改念 digitRunText。
     * 默认昵称那类整名替换的仍归 renameDefaultUser 管，两者互不干扰。
     */
    renameDigitRun: true,
    digitRunText: '一串数字',
    readGift: true,
    readGuard: true,
    readSuperchat: true,
    readEnter: false,
    blockWords: '',
    /**
     * 弹幕刷起来的时候播报一定追不上：一条念完要几秒，队列越堆越长，
     * 观众说的话早就滚过去了。堆到 threshold 条就切「追播」—— 不改编排好的语速
     * （那会连合成结果都变、缓存全废），而是在播放端把音频快放（变速不变调）。
     * 队列读空后还要再等 holdSec 秒没有新需求才回原速，免得一停一快来回抖。
     */
    catchUp: {
      enabled: true,
      /** 待念条数（含正在念的这条）到多少条开始加速 */
      threshold: 5,
      /** 加速倍率：1.0 等于不加速 */
      rate: 1.5,
      /** 队列读空后再等多久没有新需求就回原速 */
      holdSec: 30,
    },
    /**
     * 观众整条弹幕只发一个标点时（「？」「！」「…」），念出来基本是静音 ——
     * 他明明发了东西，直播间什么都没听到。按符号换成一句对应语气的语气词再念；
     * 原文没有实词，所以这不是替他加话，而是把他本来就有的语气说出口。
     *
     * 注意：随机让同一条弹幕的合成文本每次不同，缓存命中率会降到 1/候选数。
     */
    interjection: {
      enabled: true,
      /** 省略号默认不念：无语就是无语，不用替他找词 */
      ellipsis: false,
      /** 主播自己写的那张表（界面按符号逐条编辑）。留空 = 用下面的内置表 */
      tones: '',
      /**
       * 内置表：每行「符号 候选词…」（空格分隔，念的时候随机抽一个）。
       * 符号只认 `? ! . ~` 的组合（连发先折叠成一个）和省略号；全角会先折成半角。
       *
       * ⚠️ 这是**唯一的一份**：主进程按它回落（tones 为空、或写坏了），
       * 界面在 tones 为空时按它显示，「恢复内置默认」也是把 tones 清空落回它。
       * 别在别的文件里再抄一份（smoke 有断言盯着）。
       */
      builtinTones: [
        '? 啊？ 嗯？ 诶？',
        '! 哇！ 啊！ 诶！',
        '?! 啥？！ 啊？！',
        '!? 啊！？ 啥！？',
        '. 嗯。 哦。',
        '~ 诶～',
        '… 呃…',
      ].join('\n'),
    },
    /**
     * 在线语音（Fish / MiMo / OpenAI …）这一句没合成出来时，别让直播间静音 ——
     * 自动换这个「备用嗓子」把这句念完。
     *
     * 只对**平台这会儿不顶用**的情况生效：超时、断网、额度用完、被限流、平台 5xx。
     * Key 无效 / 没权限（401、403）**不回退** —— 那是配置错了，
     * 静默换嗓子会让人永远发现不了自己填的 Key 是坏的。
     *
     * 触发之后进入 cooldownMs 的冷却：这段时间里直接走备用嗓子，不再去撞原平台 ——
     * 否则每条弹幕都要先卡上一次超时才降级。冷却结束后自动回去试一次，通了就恢复。
     */
    fallback: {
      enabled: true,
      /** 备用嗓子：edge（免费·免密钥）或 system（本地·离线，完全不联网） */
      provider: 'edge',
      /** 备用音色。留空按提供方自带的默认来（Edge 是晓晓，系统语音用本机默认） */
      voice: 'zh-CN-XiaoxiaoNeural',
      /** 冷却时长。0 = 每条都先试一次原平台（会明显变慢，一般没必要） */
      cooldownMs: 5 * 60 * 1000,
    },
    /**
     * 合成缓存：同一套音色 + 同一句话只向服务请求一次。
     * ttlMs 是「自从最后一次用到它」起算的保留时长 —— 每命中一次就刷新时间戳（滑动过期），
     * 所以常说的话会被一直续期，冷下来的自然过期。默认 7 天，最多占 200 MB。
     */
    cache: { enabled: true, ttlMs: 7 * 24 * 60 * 60 * 1000, maxMB: 200 },
  },
  theme: {
    seed: '#6750A4',
    mode: 'dark',
    contrast: 0,
    // 动效方案：expressive = M3E 弹簧（默认），standard = 几乎不过冲的平静档
    motion: 'expressive',
  },
  overlay: {
    enabled: true,
    // 用户主动点过「停止」才在下次启动时不自动拉起
    userStopped: false,
    port: 12450,
    maxItems: 40,
    showFace: true,
    showMedal: true,
    showGift: true,
    showSuperchat: true,
    // 信息流样式：普通弹幕轻量行内排版，礼物 / 醒目留言 / 上舰用强调卡片。
    // 同时作用于主界面弹幕列表、弹幕浮窗和 OBS 叠加层，默认关闭保持老气泡风格
    feedStyle: false,
    // 卡片背景透明度（20–100，百分比）。100 = 当前设计；只影响卡片背景，不影响文字和头像。
    // 同时作用于叠加层气泡/卡片与主界面、浮窗里的信息流卡片。
    cardOpacity: 100,
    // 点歌面板：关掉就只出弹幕。位置与队列条数也是主播自己定的
    showMusic: true,
    musicPos: 'tl',
    musicQueueCount: 3,
    // 弹幕堆在哪个角：tl/tr/bl/br。头像与文字对齐会跟着这一侧自动镜像
    danmakuPos: 'br',
    /**
     * 气泡塞不下时，最老那条往哪边滑出去并淡出。
     *   natural = 朝离角落最远的那一侧（贴底就往上走、贴顶就往下走）
     *   up / down = 固定方向
     * 叠加层现在是「能塞几条留几条」，塞不下才走这条，不会再为了多塞而把气泡压扁。
     */
    danmakuOverflow: 'natural',
    // 界面整体大小百分比：乘在头像、间距、圆角、字号上，OBS 画布不等于 1080p 时用来整体调大小
    scale: 100,
    // 字体大小百分比：只再乘一次字号。想在不动布局的前提下把字调大就用它
    fontSize: 100,
    // 歌词：默认底部居中，像字幕。行数是指「当前句 + 后面预告几句」
    showLyric: true,
    lyricPos: 'bc',
    lyricLines: 2,
    /**
     * 音色选择面板：观众发「#音色列表 关键词」时，把候选摆到直播画面上供他挑。
     * 一次只显示一条 —— 每条存活 voicePickTtlMs，同时来了多条就排队依次放。
     */
    showVoicePick: true,
    voicePickPos: 'tr',
    voicePickHits: 4,
    voicePickTtlMs: 8000,
    /**
     * 在线观众面板：把高能榜前几名常驻在画面上。
     * 榜单是空的（没连直播间 / 房间没人互动）时整块自动隐藏，不留空框 ——
     * 和点歌、歌词一个规矩。
     */
    showViewers: true,
    viewersPos: 'bl',
    viewersCount: 5,
    // 自动避让：画面窄（比如把 OBS 浏览器源拖成一条竖带）时，
    // 把弹幕/点歌/歌词分到互不相交的几段里，不再压成一坨
    autoLayout: true,
    customCss: '',
    fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
    accent: '#D0BCFF',
  },
  danmaku: {
    sendColor: 16777215,
    sendFontSize: 25,
    sendMode: 1,
    // 弹幕列表是否自动滚到底部。存进配置，切走再回来不该被重置
    autoScroll: true,
  },
  /**
   * 桌面浮窗：把弹幕功能区的每一块单独开成无边框小窗，压在别的窗口上面。
   *
   * 一共四块：弹幕（带输入框）/ 当前观众 / 礼物·付费留言 / 音乐控制台。
   * 主窗口里点区域右上角的圆点「弹出为浮窗」，那块区域就收进浮窗；
   * 浮窗里点 × 收回，内容回到主窗口 —— 两边永远只显示一份。
   *
   * 浮窗加载的是应用渲染层本尊（?float=<panel>），不是 OBS 叠加层 ——
   * 样式跟弹幕功能区一模一样（同一套 M3 设计令牌）。
   *
   * ⚠️ 窗口一律不透明（深色底板）。透明窗要 GPU 合成，本程序为兼容
   * 无 GPU 环境把它关了（见 main.cjs 顶部），两者一撞就一像素都画不出来。
   */
  float: {
    // 全体浮窗共用的置顶。压全屏游戏要用 screen-saver 档，见 float.cjs
    alwaysOnTop: true,
    /** 每个面板一份。opened = 上次走的时候开着的，启动时照着带回来 */
    panels: {
      danmaku: {
        opened: false,
        // 0.2 ~ 1。渲染层把 opacity 写在内容区 CSS 上（横杠始终不透明）
        opacity: 0.95,
        // 「字体大小」：窗口自身 zoom 的百分比（50–200）
        scale: 100,
        // 弹幕浮窗是否显示头像。关掉能一眼看更多弹幕（只对弹幕浮窗生效）
        showFaces: true,
        // 记住上次拖到哪儿、拉成多大。x / y 为 null = 没记住过，系统自己摆。
        // 拖动时主进程还会记一笔 sf（那块屏的缩放），恢复时跨缩放屏要折算
        bounds: { x: null, y: null, width: 380, height: 620 },
      },
      viewers: {
        opened: false,
        opacity: 0.95,
        scale: 100,
        bounds: { x: null, y: null, width: 330, height: 560 },
      },
      gifts: {
        opened: false,
        opacity: 0.95,
        scale: 100,
        bounds: { x: null, y: null, width: 370, height: 520 },
      },
      music: {
        opened: false,
        opacity: 0.95,
        scale: 100,
        // 静音（音乐浮窗）：B 站视频的声音是渲染层自己放的那一路，一键闭麦用
        muted: false,
        bounds: { x: null, y: null, width: 360, height: 460 },
      },
    },
  },
  /**
   * 在线观众（B站高能榜）。
   *
   * 拿不到「完整观众名单」（平台不开放），高能榜只收**在线且有互动**的人，
   * 所以界面上必须写清楚这一点，别让主播把榜上人数当成观看人数。
   * intervalMs 有风控下限（10 秒），改小会被钳回去，见 electron/viewers.cjs。
   */
  viewers: {
    enabled: true,
    intervalMs: 20000,
  },
  // 已经在库里注册过的音色档案。平台名 + 音色 id（或 MiMo 的音色描述）是它的全部内容
  voiceLibrary: [],
  // { [uid]: profileId } —— 观众自助绑定的结果
  voiceBindings: {},
  // 文本大模型：只用来给「#设计 描述」扩写音色描述，不参与朗读
  llm: {
    provider: 'deepseek',
    baseUrl: '',
    apiKey: '',
    model: 'deepseek-chat',
    enabled: true,
    // 扩写用的提示词模板，含上面那条公式；改坏了可以用界面上的「恢复默认」
    promptTemplate: '',
    temperature: 0.8,
    // 推理模型的思考过程占 max_tokens 预算，给小了正文会空 —— 见 llm.cjs DEFAULT_MAX_TOKENS
    maxTokens: 1200,
    // 关掉模型思考：写音色描述不需要推理，思考只会吃预算、拖慢速度，还会让输出被掐断
    noThink: true,
    timeoutMs: 20000,
  },
  // 各音色平台的独立密钥。MiMo 复用 tts.apiKey，这两家得单独给
  platformKeys: { fish: '', openai: '' },
  // 平台接口地址。留空用默认；被墙 / 要走中转时在这里改成镜像地址
  platformBase: { fish: '', openai: '' },
  // 平台模型。留空 = 用音色档案里记的那个；填了就全局生效（换模型不用重新注册音色）
  platformModel: { fish: '' },
  // 外网请求怎么走：auto = 需要代理的平台走系统代理，其余直连
  proxy: { mode: 'auto' },
  voicePolicy: {
    enabled: true,
    prefix: '#',
    requireMedal: false,
    minMedalLevel: 1,
    allowBind: true,
    allowDesign: true,
    allowSearch: true,
    allowUnbind: true,
    // 弹幕搜索时去哪些平台现查。MiMo / OpenAI 没有开放列表接口，走文档里的原生名单过滤
    searchSources: ['mimo', 'fish', 'edge'],
    searchLimit: 6,
    maxAudienceVoices: 50,
    dailyDesignLimit: 20,
    cooldownMs: 5000,
    replyInChat: true,
    fallbackToDefault: true,
    /**
     * 第一次要朗读没绑定音色的观众时，从 35 种 MiMo 文字设计音色里随机抽一种，
     * 建档并绑定，再用它朗读。已有音色的人不受影响。
     * 需要「观众音色」总开关打开、默认朗读提供方是小米 MiMo 并填了 Key。
     */
    randomVoiceOnFirstSpeak: true,
  },
  /**
   * 弹幕指令叫法。改这里就能改观众发什么词触发，不用改代码。
   * 每类给一串叫法，逗号分隔；**第一个是「正名」**，帮助信息里显示的就是它。
   * 与 electron/voices.cjs 的 COMMAND_ALIASES 保持同步（smoke 里有断言盯着）。
   */
  commands: {
    voice: {
      query: ['我的音色', '音色', '当前音色', '查音色', 'voice', 'myvoice'],
      list: ['音色列表', '搜音色', '音色库', '音色搜索', '搜声音', 'list', 'voices', 'search'],
      bind: ['绑定', '用', '换成', '我要', '选', 'bind', 'use'],
      design: ['设计', '定制', '造一个', '创建音色', 'design', 'create'],
      unbind: ['删除音色', '解绑', '取消音色', '恢复默认音色', 'unbind', 'reset'],
      help: ['帮助音色', '音色帮助', '怎么换音色', '音色怎么用', 'help'],
    },
  },
  // 网易云点歌。接口实现见 electron/netease.cjs（自写，不依赖第三方服务）
  music: {
    enabled: true,
    // 观众在弹幕里发「点歌 歌名」触发；改成就改这里（逗号分隔可多个）
    commands: ['点歌', '点首歌'],
    // 有人点歌后自动开播；关掉则只进队列，等主播在音乐页点播放
    autoPlay: true,
    // 128000 / 192000 / 320000
    br: 320000,
    // 听感百分比：实际增益是它的平方（0.6 → 0.36）
    volume: 0.6,
    maxQueue: 20,
    // 同一个人多久才能再点一首，防止一个人刷满歌单
    perUserCooldownMs: 30000,
    maxKeywordLength: 30,
    // 点歌成功时用 TTS 念一句「谁点了什么」
    announce: true,
    // 在直播间弹幕里回执
    replyInChat: true,
    // 填自己的网易云 Cookie 可以解锁会员音质和灰色歌曲。留空用匿名身份，大部分歌也能播
    cookie: '',
    /**
     * 自己的歌单（账号里的「我创建 / 我收藏」）。仍然走 web 接口取音频，
     * 不驱动本地网易云客户端 —— 队列、歌词、OBS 面板、追播全是现有那条链路。
     */
    playlist: {
      /** 上次放的是哪个歌单。界面下次打开直接选中它 */
      lastId: 0,
      lastName: '',
      /**
       * 一次整单入队的上限。歌单动辄几百首，全塞进队列会把观众点歌的名额挤没，
       * 队列面板和 OBS 也装不下。
       */
      maxEnqueue: 50,
    },
  },
  /**
   * B 站视频（点歌队列里和歌混排的那一类）。
   *
   * 画面和声音都来自同一条流：platform=html5 的整条 mp4（音视频混流），
   * 交给渲染层的原生 <video> 播 —— 进度、音量、暂停全都是真控件，碰得到。
   *
   * quality 是**请求的清晰度**（B 站的 qn 码），不是保证拿到的那个：
   * 服务端返回的 `accept_quality` 才是这条视频真正可选的档位，要高了会被
   * 夹回最接近的一档（实测 html5 这条老接口大多只给 16 / 64，即 360P / 720P）。
   * 所以界面上要显示「实际拿到多少」，别让用户以为选了 1080P 就是 1080P。
   */
  // 视频音量：听感百分比，实际增益是它的平方
  video: {
    volume: 0.8,
    muted: false,
    // 默认 720P（qn=64）。档位表见 electron/bilibili/video.cjs 的 QUALITY_OPTIONS
    quality: 64,
  },
  /**
   * 一键准备开播：把 OBS / VTube Studio / 直播姬这些直播用的程序一次拉起来。
   * 扫描与命令构造都在 electron/launchpad.cjs（纯逻辑，不依赖 electron）。
   */
  launchpad: {
    // 要拉起的程序 id，**顺序就是启动顺序**（留空 = 还没选过）。
    // 具体有哪些 id 由现扫决定，不写死在这里
    order: [],
    // Steam 库里的程序默认走官方 steam://rungameid/<appid>；
    // 关掉就直启 exe（VTS / VBridger 会自动带上官方的 -nosteam）
    useSteam: true,
    // 两个程序之间隔多久。OBS 起来要读一堆插件，Steam 没开时第一个还得先把 Steam 唤起来
    gapMs: 1500,
    // 程序拉起来之后自动连上直播间
    autoConnect: true,
    // 已经开着的就别再拉一遍（OBS 被重复启动会弹「已在运行」的警告框）
    skipRunning: true,
    // 自动扫不到的程序在这里手补（比如装在不常见位置的）
    custom: [],
  },
  window: { width: 1180, height: 780 },
  general: {
    /**
     * 关掉主界面时缩到系统托盘，而不是整个退出。
     * 弹幕姬是要一直挂在后台收弹幕、念弹幕、放点歌的 —— 主播点×多半只是想把
     * 窗口收起来，不是想停掉。真要退出就去托盘图标上点「退出」。
     */
    closeToTray: true,
    /**
     * 「每个音色各自指定型号」那次迁移做过没有。
     *
     * 只做一次：做完之后用户自己挑的型号（哪怕挑的就是默认那档）不能再被清掉。
     */
    voiceModelScoped: false,
    /**
     * 「GPU 加速渲染」（默认关，重启生效）。
     *
     * 关着 = 强制软件渲染，无显卡 / 远程桌面 / 受限环境也能把窗口画出来。
     * 打开 = 交给 Chromium 自己挑（有显卡就用显卡），拉窗口时整扇窗不用 CPU 重画一遍。
     *
     * ⚠️ 这个决定必须在 app ready **之前**做，而配置是加密的、ready 之后才解得开 ——
     * 所以另有一份明文小文件 gpu.json 跟着它走（见 main.cjs 的 gpuPref / syncGpuPref）。
     */
    gpu: false,
    /**
     * 首次启动的新手引导走过了没有。
     *
     * 默认 true 是**故意的**：老用户升级上来配置文件已经在，不该突然被弹一脸向导。
     * 只有全新安装（配置文件不存在）时 load() 才把它翻成 false，那才是真的要引导。
     */
    onboardingSeen: true,
    /** 启动时查一次 GitHub Release 看有没有新版本 */
    autoCheckUpdate: true,
    /** 用户点了「这个版本先不提醒」记住的版本号 */
    skipUpdateVersion: '',
  },
}

/**
 * 这些配置段是「键 → 值」的字典，键本身由用户增删改（比如 uid → 音色档案）。
 *
 * 必须整体替换，不能深合并 —— 深合并只看补丁里有什么，**删掉的键不会消失**：
 *   base = { 123: 'a', 456: 'b' }，patch = { 123: 'a' }  →  456 还在
 * 于是「解绑」「清理失效绑定」这类操作点了没反应：写是写了，读回来还是老样子。
 *
 * 只有 voiceBindings 需要这套语义。platformKeys / platformBase 这类同样是字典，
 * 但界面上永远是「只改其中一项」地打补丁（patch({platformKeys:{fish:v}})），
 * 而且它们也不需要真的删键 —— 清空写成空串就够了。把它们列进来的话，
 * 改 Fish 的 Key 会把 OpenAI 的 Key 一起抹掉。
 *
 * 数组不受影响（数组本来就整体替换），普通配置段（music / overlay 之类）
 * 保持合并语义，免得只改一项就把同段其他默认值冲掉。
 */
const REPLACE_WHOLE = new Set(['voiceBindings'])

/** 弹幕指令的六类动作。界面上按这个顺序排，解析时也只认这几类 */
const VOICE_COMMAND_KINDS = ['query', 'list', 'bind', 'design', 'unbind', 'help']

/**
 * 把界面传来的指令名收拾干净。
 * 用户可能粘一整串「绑定,换音色，用」进来，也可能某一类留空 ——
 * 这里统一成去空格、去空项、去重复（忽略大小写）的字符串数组。
 * 返回空数组是合法的，意思是「这类指令停用」，解析层会看到并跳过。
 */
function normalizeCommandNames(v) {
  const arr = Array.isArray(v) ? v : String(v ?? '').split(/[,，、\n]/)
  const out = []
  for (const raw of arr) {
    const s = String(raw ?? '').trim()
    if (!s) continue
    if (!out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s)
  }
  return out
}

function deepMerge(base, patch, key = '') {
  const out = Array.isArray(base) ? [...base] : { ...base }
  if (!patch || typeof patch !== 'object') return out
  for (const [k, v] of Object.entries(patch)) {
    if (REPLACE_WHOLE.has(k)) {
      // 字典段：以补丁为准，缺的键就是被删掉了
      if (v === null || typeof v !== 'object' || Array.isArray(v)) out[k] = {}
      else out[k] = { ...v }
      continue
    }
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') {
      out[k] = deepMerge(base[k], v, k)
    } else if (v !== undefined) {
      out[k] = v
    }
  }
  void key
  return out
}

class ConfigStore {
  constructor() {
    this.file = path.join(app.getPath('userData'), FILE_NAME)
    this.data = deepMerge(DEFAULTS, {})
    this.loadError = null
    this.saveError = null
    this.load()
  }

  load() {
    try {
      if (!fs.existsSync(this.file)) {
        // 全新安装：这是第一次打开，该弹引导。
        // 老用户升级上来配置文件是存在的，走不到这里，也就不会被打扰。
        this.data.general.onboardingSeen = false
        return
      }
      const raw = fs.readFileSync(this.file)
      const text = safeStorage.isEncryptionAvailable()
        ? safeStorage.decryptString(raw)
        : raw.toString('utf8')
      this.data = deepMerge(DEFAULTS, JSON.parse(text))
      this.migrate()
      this.loadError = null
    } catch (e) {
      this.loadError = e.message || String(e)
      this.data = deepMerge(DEFAULTS, {})
    }
  }

  /**
   * 老配置的默认值已经不再合适时，在这里就地升级。
   * 只动「正好等于旧默认值」的字段 —— 用户自己改过的值一律不动。
   */
  migrate() {
    const l = this.data?.llm
    if (l && Number(l.maxTokens) === 320) {
      // 320 是给非推理模型定的旧默认。会思考的模型光推理就烧掉 288~320 个 token，
      // 预算全被吃掉 → 正文为空 → 扩写静默失效。统一抬到 1200
      l.maxTokens = DEFAULTS.llm.maxTokens
    }
    // Fish 换过两轮平台，模型 id 也跟着变了：fishaudio-* 是 fishaudio.org 那套，
    // 留着的话每次合成都要先白撞一次 402 才落回免费档。这里直接换成新平台的默认。
    const pm = this.data?.platformModel
    if (pm && /^fishaudio-/i.test(String(pm.fish || ''))) pm.fish = ''
    // 同理，接口地址如果还指着上一家平台，合成一定 401，清掉让它走默认
    const pb = this.data?.platformBase
    if (pb && /fishaudio\.org/i.test(String(pb.fish || ''))) pb.fish = ''

    // Fish / OpenAI 的接口地址从朗读页的 tts.baseUrl 收归「音色」页的 platformBase：
    // 两处曾同时可编辑、真正生效的却只有 platformBase。老配置只填过朗读页的也搬过去，
    // 顺手把 Fish 误填成 .../v1/tts 的完整端点收成根地址；tts.baseUrl 清空，避免两套再分叉。
    const tts0 = this.data?.tts
    if (tts0 && pb && (tts0.provider === 'fish' || tts0.provider === 'openai')) {
      const old = String(tts0.baseUrl || '').trim()
      if (old) {
        if (tts0.provider === 'fish') {
          if (!String(pb.fish || '').trim()) pb.fish = fishBase(old)
        } else if (!String(pb.openai || '').trim()) {
          pb.openai = old.replace(/\/+$/, '')
        }
        tts0.baseUrl = ''
      }
    }

    // Fish 的全局模型只留 platformModel.fish 一处。老配置的 tts.model 还是有效型号时
    // 搬过去，默认朗读与已注册音色从此用同一档；s1 之类已退役型号不搬。
    const pmFish = this.data?.platformModel
    if (tts0 && tts0.provider === 'fish' && pmFish && !String(pmFish.fish || '').trim()) {
      const m = String(tts0.model || '').trim()
      if (m && (PROVIDERS.fish?.models || []).includes(m)) pmFish.fish = m
    }

    // 音色档案的型号改成「每个音色各自指定」之后，注册时预填的那个默认档要清掉。
    //
    // 为什么：预填值会挡住「全局统一指定型号」—— 用户明明在全局换型号了，
    // 音色还在用登记那一刻的旧型号，看着就像「换了没反应」。
    // 现在档案里的型号含义是「空 = 跟着全局走」，预填值自然就该让位。
    //
    // 只做一次（voiceModelScoped）：做完之后用户自己挑的型号不许再被清 ——
    // 哪怕他挑的正好是默认那档，那也是他点的，不能动。
    const g = this.data?.general
    if (g && g.voiceModelScoped !== true) {
      const lib = Array.isArray(this.data?.voiceLibrary) ? this.data.voiceLibrary : []
      for (const p of lib) {
        if (!p || !p.model) continue
        // 设计 / 克隆音色的型号是它的一部分（靠这三个驱动），不能清
        if (p.mimoMode && p.mimoMode !== 'preset') continue
        const list = (PROVIDERS[p.platform] || {}).models || []
        if (list.includes(p.model)) p.model = ''
      }
      g.voiceModelScoped = true
    }
  }

  /**
   * 留一份上一版的快照。
   * 配置里最贵的不是密钥，是用户一个个攒出来的音色库和房间设置 ——
   * 一旦被误写（比如另一个实例拿旧状态整份盖回来），没有备份就只能重来。
   * 只保留最近一份，且 5 分钟内不重复留，避免每次改设置都复制一遍。
   */
  backup() {
    try {
      if (!fs.existsSync(this.file)) return
      const bak = `${this.file}.bak`
      if (fs.existsSync(bak) && Date.now() - fs.statSync(bak).mtimeMs < 5 * 60 * 1000) return
      fs.copyFileSync(this.file, bak)
    } catch {
      /* 备份失败不能影响保存本身 */
    }
  }

  /**
   * 原子写：先写临时文件再 rename。
   * 直接 writeFileSync 的话，进程在写入过程中被杀掉会留下截断的文件，
   * 下次启动 JSON 解析失败 → 整个配置回退默认值（凭据也就跟着没了）。
   */
  save() {
    const tmp = `${this.file}.${process.pid}.tmp`
    try {
      const text = JSON.stringify(this.data)
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const buf = safeStorage.isEncryptionAvailable()
        ? safeStorage.encryptString(text)
        : Buffer.from(text, 'utf8')
      this.backup()
      fs.writeFileSync(tmp, buf)
      fs.renameSync(tmp, this.file)
      try {
        fs.chmodSync(this.file, 0o600)
      } catch {
        /* Windows 上无意义，忽略 */
      }
      this.saveError = null
      return true
    } catch (e) {
      this.saveError = e.message || String(e)
      try {
        fs.unlinkSync(tmp)
      } catch {
        /* 临时文件本来就没写成功 */
      }
      console.error('[store] 保存失败', e)
      return false
    }
  }

  get() {
    return this.data
  }

  patch(partial) {
    // 指令名是用户手打的，先按「逗号分隔的一串叫法」收拾干净再落盘，
    // 免得解析时拿「绑定 , 换音色」这种带空格的字符串去比对，永远匹配不上
    // 不就地改调用方传进来的对象 —— sanitize 之类的后置逻辑还要读它
    let next = partial || {}
    if (next.commands && next.commands.voice && typeof next.commands.voice === 'object') {
      const voice = {}
      for (const kind of VOICE_COMMAND_KINDS) {
        if (next.commands.voice[kind] === undefined) continue
        const names = normalizeCommandNames(next.commands.voice[kind])
        // 清空 = 恢复内置叫法。留成空数组等于让这条指令彻底失联，
        // 而主播在界面上把输入框删空，多半只是想重来，不是想关掉它。
        voice[kind] = names.length ? names : [...(DEFAULTS.commands.voice[kind] || [])]
      }
      next = { ...next, commands: { ...next.commands, voice } }
    }
    // 点歌触发词同理：删空了就没人能点歌了，补回默认
    const mc = next.music && next.music.commands
    if (mc !== undefined) {
      const list = normalizeCommandNames(mc)
      const final = list.length ? list : [...DEFAULTS.music.commands]
      if (JSON.stringify(final) !== JSON.stringify(mc)) next = { ...next, music: { ...next.music, commands: final } }
    }
    this.data = deepMerge(this.data, next)
    this.save()
    return this.data
  }

  reset() {
    this.data = deepMerge(DEFAULTS, {})
    this.save()
    return this.data
  }
}

module.exports = { ConfigStore, DEFAULTS, VOICE_COMMAND_KINDS, normalizeCommandNames }
