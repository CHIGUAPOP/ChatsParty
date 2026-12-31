/**
 * 提供方预置的公共逻辑。
 *
 * 朗读页换下拉框、新手教程替你选，走的是同一条路 ——
 * 不然两处各写一份，迟早会不一样（比如教程选了 Edge 却没跟着换协议，念不出来）。
 */

export interface TtsPreset {
  id: string
  name: string
  protocol: string
  baseUrl?: string
  /** 要不要 API Key */
  needsKey?: boolean
  models?: string[]
  voices?: ({ id?: string; label?: string } | string)[]
  formats?: string[]
}

/** OpenAI 的 gpt-realtime-* 走 Realtime WebSocket，不走 /audio/speech；音色集合也不同。 */
export function isOpenAIRealtimeModel(model?: string): boolean {
  return /^gpt-realtime/i.test(String(model || '').trim())
}

/**
 * Fish 只有一个全局模型：音色页的 platformModel.fish。
 * 老配置的 tts.model 作为兼容回退，再退到平台默认（s3-pro-free）。
 */
export function effectiveFishModel(t: any, platformModel: any, preset: any): string {
  return (
    String(platformModel?.fish || '').trim() ||
    String(preset?.models?.[0] || 's3-pro-free')
  )
}

export interface VoiceChoice {
  value: string
  label: string
  /** 命中的已注册档案（选中时走 useAsDefault，一次写全 provider/model/format） */
  profileId?: string
}

/** OpenAI 各模型实际支持的声音集合：Realtime 10 个，tts-1 9 个，gpt-4o-mini 13 个。 */
export function openAiVoicesFor(model: string | undefined, preset: any): string[] {
  const all = (preset?.voices || []).map((v: any) => (typeof v === 'string' ? v : v.id)).filter(Boolean)
  if (isOpenAIRealtimeModel(model)) {
    const a = Array.isArray(preset?.realtimeVoices) ? preset.realtimeVoices : []
    return a.length ? a : all
  }
  if (/^tts-1(-hd)?$/i.test(String(model || '').trim())) {
    const a = Array.isArray(preset?.tts1Voices) ? preset.tts1Voices : []
    return a.length ? a : all
  }
  return all
}

/**
 * 朗读页「音色」下拉的选项。
 *
 * 以前只读 preset.voices —— Fish 的 preset.voices 是空数组，于是已经注册到
 * voiceLibrary 的 Fish 音色永远进不了下拉，只剩一个「（自定义）」空壳。
 * 这里把已注册档案（仅 preset 音色；MiMo 的文字设计 / 克隆没有可持久化的 voice id）
 * 合并进来。Fish 永远先给「默认音色（不指定）」。
 */
export function buildVoiceOptions(opts: {
  provider: string
  model?: string
  liveVoices?: any[]
  preset?: any
  library?: any[]
  currentVoice?: string
}): VoiceChoice[] {
  const { provider, model, liveVoices, preset, library, currentVoice } = opts
  const out: VoiceChoice[] = []
  const add = (value: unknown, label: string, profileId?: string) => {
    const v = String(value ?? '')
    if (!v && provider !== 'fish') return
    if (out.some((o) => o.value === v)) return
    out.push(profileId ? { value: v, label, profileId } : { value: v, label })
  }
  const registered = (library || []).filter(
    (p) =>
      p &&
      p.enabled !== false &&
      p.platform === provider &&
      String(p.voice || '').trim() &&
      (p.mimoMode || 'preset') === 'preset',
  )
  const addPreset = (v: any) => {
    if (typeof v === 'string') add(v, v)
    else if (v && v.id) add(v.id, v.label || v.id)
  }

  if (provider === 'fish') {
    add('', 'Fish 默认音色（不指定）')
    for (const p of registered) add(p.voice, `${p.name || p.voice} · 已注册`, p.id)
  } else if (provider === 'edge' || provider === 'system') {
    for (const v of liveVoices && liveVoices.length ? liveVoices : preset?.voices || []) addPreset(v)
    for (const p of registered) add(p.voice, `${p.name || p.voice}（已注册）`, p.id)
  } else if (provider === 'openai') {
    for (const v of openAiVoicesFor(model, preset)) add(v, v)
    for (const p of registered) add(p.voice, `${p.name || p.voice}（已注册）`, p.id)
  } else {
    for (const v of preset?.voices || []) addPreset(v)
    for (const p of registered) add(p.voice, `${p.name || p.voice}（已注册）`, p.id)
  }
  if (currentVoice && !out.some((o) => o.value === currentVoice)) {
    out.unshift({ value: currentVoice, label: `${currentVoice}（当前）` })
  }
  return out
}

/**
 * 按预置算出要写进配置的字段。
 *
 * keep 是「自定义」那种没有预置列表的提供方要留住的旧值。
 */
export function providerPatch(
  p: TtsPreset | any,
  keep: { baseUrl?: string; model?: string; voice?: string; format?: string },
) {
  const first = p?.voices?.[0]
  const voiceId = typeof first === 'string' ? first : (first?.id ?? '')
  return {
    provider: p.id,
    protocol: p.protocol,
    baseUrl: p.baseUrl || (p.id === 'custom' ? keep.baseUrl || '' : ''),
    model: p.models?.[0] || (p.id === 'custom' ? keep.model || '' : ''),
    voice: voiceId || (p.id === 'custom' ? keep.voice || '' : ''),
    format: p.formats?.[0] || keep.format || 'mp3',
  }
}
