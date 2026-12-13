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
