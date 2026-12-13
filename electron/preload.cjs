'use strict'
const { contextBridge, ipcRenderer } = require('electron')

const api = {
  config: {
    get: () => ipcRenderer.invoke('config:get'),
    patch: (patch) => ipcRenderer.invoke('config:patch', patch),
    reset: () => ipcRenderer.invoke('config:reset'),
    onNotice: (cb) => on('config:notice', cb),
    onChanged: (cb) => on('config:changed', cb),
  },
  bilibili: {
    qrGenerate: () => ipcRenderer.invoke('bili:qr:generate'),
    qrPoll: () => ipcRenderer.invoke('bili:qr:poll'),
    loginInfo: () => ipcRenderer.invoke('bili:login:info'),
    logout: () => ipcRenderer.invoke('bili:logout'),
    onQrStatus: (cb) => on('bili:qr:status', cb),
    onLogin: (cb) => on('bili:login', cb),
  },
  live: {
    start: (roomId) => ipcRenderer.invoke('live:start', roomId),
    stop: () => ipcRenderer.invoke('live:stop'),
    send: (text) => ipcRenderer.invoke('live:send', text),
    onEvent: (cb) => on('live:event', cb),
    onStatus: (cb) => on('live:status', cb),
    onPopularity: (cb) => on('live:popularity', cb),
    onError: (cb) => on('live:error', cb),
    onFace: (cb) => on('live:face', cb),
  },
  // 表情图册：弹幕里的「[表情名]」→ 图片地址。图册由主进程统一维护，渲染层只读
  emoticons: {
    get: () => ipcRenderer.invoke('emoticons:get'),
    onChanged: (cb) => on('emoticons:changed', cb),
  },
  // 在线观众（B站高能榜）。榜单只在房间连上之后才有内容
  viewers: {
    state: () => ipcRenderer.invoke('viewers:state'),
    refresh: () => ipcRenderer.invoke('viewers:refresh'),
    onState: (cb) => on('viewers:state', cb),
  },
  tts: {
    providers: () => ipcRenderer.invoke('tts:providers'),
    /** 手动拉一次该提供方的音频模型清单（只加进下拉，不自动换） */
    fetchModels: () => ipcRenderer.invoke('tts:fetchModels'),
    voices: (provider, force) => ipcRenderer.invoke('tts:voices', provider, force),
    test: (payload) => ipcRenderer.invoke('tts:test', payload ?? null),
    speak: (text) => ipcRenderer.invoke('tts:speak', text),
    ack: () => ipcRenderer.send('tts:ack'),
    skip: () => ipcRenderer.invoke('tts:skip'),
    clear: () => ipcRenderer.invoke('tts:clear'),
    queue: () => ipcRenderer.invoke('tts:queue'),
    onPlay: (cb) => on('tts:play', cb),
    onState: (cb) => on('tts:state', cb),
    onError: (cb) => on('tts:error', cb),
    onNotice: (cb) => on('tts:notice', cb),
    onSkip: (cb) => on('tts:skip', cb),
    cacheInfo: () => ipcRenderer.invoke('tts:cache:info'),
    cacheClear: () => ipcRenderer.invoke('tts:cache:clear'),
    cachePrune: () => ipcRenderer.invoke('tts:cache:prune'),
  },
  voices: {
    search: (source, keyword, opts) => ipcRenderer.invoke('voices:search', source, keyword, opts),
    netcheck: (which) => ipcRenderer.invoke('voices:netcheck', which),
    keycheck: (source) => ipcRenderer.invoke('voices:keycheck', source),
    library: () => ipcRenderer.invoke('voices:library'),
    add: (source, voice) => ipcRenderer.invoke('voices:add', source, voice),
    save: (profile) => ipcRenderer.invoke('voices:save', profile),
    remove: (id) => ipcRenderer.invoke('voices:remove', id),
    bind: (uid, profileId) => ipcRenderer.invoke('voices:bind', uid, profileId),
    unbind: (uid) => ipcRenderer.invoke('voices:unbind', uid),
    useAsDefault: (id) => ipcRenderer.invoke('voices:useAsDefault', id),
    test: (payload) => ipcRenderer.invoke('voices:test', payload),
    onChanged: (cb) => on('voices:changed', cb),
  },
  music: {
    search: (keyword, limit) => ipcRenderer.invoke('music:search', keyword, limit),
    url: (id) => ipcRenderer.invoke('music:url', id),
    lyric: (id) => ipcRenderer.invoke('music:lyric', id),
    // 渲染层持有播放器，所以由它告诉主进程「现在唱到哪一行」，主进程再广播给 OBS
    lyricSync: (p) => ipcRenderer.invoke('music:lyricSync', p),
    check: () => ipcRenderer.invoke('music:check'),
    account: () => ipcRenderer.invoke('music:account'),
    login: () => ipcRenderer.invoke('music:login'),
    loginCancel: () => ipcRenderer.invoke('music:loginCancel'),
    onLogin: (cb) => on('music:login', cb),
    state: () => ipcRenderer.invoke('music:state'),
    enqueue: (song, requester) => ipcRenderer.invoke('music:enqueue', song, requester),
    // 自己的歌单：列表 / 曲目 / 整单入队（仍然走 web 接口，不驱动本地客户端）
    playlists: () => ipcRenderer.invoke('music:playlists'),
    playlistTracks: (id, limit) => ipcRenderer.invoke('music:playlistTracks', id, limit),
    enqueuePlaylist: (id, opts) => ipcRenderer.invoke('music:enqueuePlaylist', id, opts),
    // B 站视频（BV 号）也进同一条队列
    videoInfo: (text) => ipcRenderer.invoke('music:videoInfo', text),
    enqueueVideo: (v, requester) => ipcRenderer.invoke('music:enqueueVideo', v, requester),
    // 视频的「能拖的音量」：原生 <video> 的音量直接可调（platform=html5 整条流）
    videoAudio: (v) => ipcRenderer.invoke('music:videoAudio', v),
    // 跨窗口播放权：拥有者推进度心跳，别的窗口照着镜像；非拥有者的播放键转发给拥有者
    tickPush: (p) => ipcRenderer.send('music:tick-push', p),
    onTick: (cb) => on('music:tick', cb),
    remote: (cmd) => ipcRenderer.send('music:remote', cmd),
    onRemote: (cb) => on('music:remote', cb),
    // 清晰度改了主进程喊一嗓子：渲染层丢掉本地缓存的流，按新清晰度重取一条
    onReload: (cb) => on('music:reload', cb),
    play: () => ipcRenderer.invoke('music:play'),
    next: () => ipcRenderer.invoke('music:next'),
    prev: () => ipcRenderer.invoke('music:prev'),
    remove: (index) => ipcRenderer.invoke('music:remove', index),
    clear: () => ipcRenderer.invoke('music:clear'),
    onState: (cb) => on('music:state', cb),
  },
  llm: {
    providers: () => ipcRenderer.invoke('llm:providers'),
    models: () => ipcRenderer.invoke('llm:models'),
    check: () => ipcRenderer.invoke('llm:check'),
    expand: (rough) => ipcRenderer.invoke('llm:expand', rough),
  },
  overlay: {
    start: () => ipcRenderer.invoke('overlay:start'),
    stop: () => ipcRenderer.invoke('overlay:stop'),
    open: (panel) => ipcRenderer.invoke('overlay:open', panel),
    test: () => ipcRenderer.invoke('overlay:test'),
    selfcheck: () => ipcRenderer.invoke('overlay:selfcheck'),
    onStatus: (cb) => on('overlay:status', cb),
  },
  // 桌面浮窗：弹幕 / 当前观众 / 礼物 / 音乐控制台四块，各自弹出为独立小窗。
  // panel 取值：'danmaku' | 'viewers' | 'gifts' | 'music'，和渲染层 ?float= 一致
  float: {
    state: () => ipcRenderer.invoke('float:state'),
    open: (panel) => ipcRenderer.invoke('float:open', panel),
    close: (panel) => ipcRenderer.invoke('float:close', panel),
    /** 浮窗里的设置弹层用：改不透明度 / 字体大小，当场生效 */
    set: (panel, patch) => ipcRenderer.invoke('float:set', panel, patch),
    onState: (cb) => on('float:state', cb),
    /** 这扇浮窗现在是什么布局（合并过的话有好几格） */
    layout: () => ipcRenderer.invoke('float:layout'),
    onLayout: (cb) => on('float:layout', cb),
    /** 拖完接缝：把新的比例告诉主进程落盘（只改比例，结构不动） */
    setLayout: (layout) => ipcRenderer.invoke('float:setLayout', layout),
    /** 指针停在浮窗里能点的东西上时告诉主进程：这一小会儿别穿透 */
    interact: (on) => ipcRenderer.invoke('float:interact', on),
    /** 按住抓手开始拖动 / 松手。主进程按光标位置挪窗口 */
    dragStart: (panel, at) => ipcRenderer.invoke('float:drag:start', panel, at),
    dragEnd: () => ipcRenderer.invoke('float:drag:end'),
    /** 拖动时目标窗口收到的落点预览；null = 撤掉 */
    onDock: (cb) => on('float:dock', cb),
    /** 有没有别的窗口正在被拖（好让这扇窗也接住松手） */
    onDrag: (cb) => on('float:drag', cb),
  },
  // 一键准备开播：扫本机的直播软件、按顺序拉起来、可选连上直播间
  launchpad: {
    scan: (opts) => ipcRenderer.invoke('launchpad:scan', opts),
    run: (payload) => ipcRenderer.invoke('launchpad:run', payload),
    pickExe: () => ipcRenderer.invoke('launchpad:pickExe'),
    onProgress: (cb) => on('launchpad:progress', cb),
  },
  app: {
    exportLog: () => ipcRenderer.invoke('app:exportLog'),
    diagnostics: () => ipcRenderer.invoke('app:diagnostics'),
    info: () => ipcRenderer.invoke('app:info'),
    updateCheck: (opts) => ipcRenderer.invoke('app:updateCheck', opts),
    openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  },
}

function on(channel, cb) {
  const listener = (_e, payload) => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

contextBridge.exposeInMainWorld('chatsparty', api)
