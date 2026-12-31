/**
 * 提供方的「兜底名单」。
 *
 * 正常情况下这份名单是主进程给的（electron/tts.cjs 的 PROVIDERS），
 * 渲染层通过 tts:providers 要。万一这条 IPC 掉了 —— 老版本主进程、通道没注册、
 * 序列化失败 —— 列表就是空的，下拉框会变成一个点不开的空壳，
 * 用户看着像软件坏了，其实只是名单没送到。
 *
 * 所以这里抄一份最要紧的字段：名字、协议、地址、要不要密钥、模型、格式、音色。
 * 少的那几个字段（怎么用 / 申请 Key 的地址 / 说明）不影响能不能念。
 *
 * 抄一份就得防它跟主进程走散：scripts/smoke.cjs 里有条断言，
 * 两边的提供方 id 必须一模一样，改了一边忘了另一边，测试会叫。
 */
export interface TtsProviderFallback {
  id: string
  name: string
  protocol: string
  baseUrl: string
  /** 要不要 API Key。不写就是「要」（跟主进程一个规矩） */
  needsKey?: boolean
  /** 官方开了 /models 接口的，才能问平台要最新的音频型号 */
  canListModels?: boolean
  supportsStylePrompt?: boolean
  /** 只有部分模型支持的声音（例如 OpenAI Realtime 不含 fable / nova / onyx） */
  realtimeVoices?: string[]
  /** tts-1 / tts-1-hd 的较小声音集合（不含 ballad / verse / marin / cedar） */
  tts1Voices?: string[]
  consoleUrl?: string
  models: string[]
  formats: string[]
  voices: { id: string; label: string }[]
}

/** 平台 id → 界面上的中文名。音色页 / 管理弹窗共用这一份，别再各抄一份。 */
export const SOURCE_LABEL: Record<string, string> = {
  mimo: '小米 MiMo',
  fish: 'Fish Audio',
  edge: 'Edge 朗读',
  openai: 'OpenAI',
  system: '系统语音',
}

export const FALLBACK_PROVIDERS: Record<string, TtsProviderFallback> = {
  edge: {
    id: 'edge',
    name: 'Edge 朗读（免费 · 免密钥）',
    protocol: 'edge-tts',
    baseUrl: '',
    needsKey: false,
    supportsStylePrompt: false,
    models: [],
    formats: ['mp3'],
    voices: [
      { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓 · 女声（推荐）' },
      { id: 'zh-CN-XiaoyiNeural', label: '晓伊 · 女声（活泼）' },
      { id: 'zh-CN-YunxiNeural', label: '云希 · 男声（年轻）' },
      { id: 'zh-CN-YunyangNeural', label: '云扬 · 男声（播报）' },
      { id: 'zh-CN-YunjianNeural', label: '云健 · 男声（有力）' },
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
    formats: ['wav'],
    voices: [],
  },
  mimo: {
    id: 'mimo',
    name: '小米 MiMo',
    protocol: 'chat-completions',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    needsKey: true,
    canListModels: true,
    consoleUrl: 'https://platform.xiaomimimo.com',
    models: ['mimo-v2.5-tts', 'mimo-v2.5-tts-voicedesign', 'mimo-v2.5-tts-voiceclone'],
    voices: [
      { id: 'mimo_default', label: 'MiMo-默认' },
      { id: '冰糖', label: '冰糖 · 女声' },
      { id: '茉莉', label: '茉莉 · 女声' },
      { id: '苏打', label: '苏打 · 男声' },
      { id: '白桦', label: '白桦 · 男声' },
    ],
    formats: ['wav', 'mp3', 'pcm16'],
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'audio-speech',
    baseUrl: 'https://api.openai.com/v1',
    needsKey: true,
    canListModels: true,
    consoleUrl: 'https://platform.openai.com/api-keys',
    models: ['gpt-realtime-2.1-mini', 'gpt-4o-mini-tts-2025-12-15', 'gpt-4o-mini-tts', 'tts-1-hd', 'tts-1'],
    voices: ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse', 'marin', 'cedar'].map((id) => ({ id, label: id })),
    realtimeVoices: ['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse', 'marin', 'cedar'],
    tts1Voices: ['alloy', 'ash', 'coral', 'echo', 'fable', 'onyx', 'nova', 'sage', 'shimmer'],
    formats: ['mp3', 'wav', 'opus', 'aac', 'flac', 'pcm'],
  },
  fish: {
    id: 'fish',
    name: 'Fish Audio（fish.audio · 在线音色库）',
    protocol: 'fish-tts',
    baseUrl: 'https://api.fish.audio',
    needsKey: true,
    canListModels: true,
    consoleUrl: 'https://fish.audio',
    supportsStylePrompt: false,
    models: ['s3-pro-free', 's2.1-pro-free', 's3-pro', 's2.1-pro', 's2-pro', 'drama-3'],
    voices: [],
    formats: ['mp3', 'wav'],
  },
  custom: {
    id: 'custom',
    name: '自定义（OpenAI 兼容）',
    protocol: 'chat-completions',
    baseUrl: '',
    models: [],
    voices: [],
    formats: ['wav', 'mp3'],
  },
}

/**
 * 主进程给的名单能用就用它的，不能用就换兜底的。
 * 兜底也得能撑住最要紧的事：换个提供方、把它该填的地址协议填上。
 */
export function providersOrFallback(list: unknown): { providers: Record<string, any>; degraded: boolean } {
  const p = (list || {}) as Record<string, any>
  if (Object.keys(p).length > 0) return { providers: p, degraded: false }
  return { providers: FALLBACK_PROVIDERS as unknown as Record<string, any>, degraded: true }
}
