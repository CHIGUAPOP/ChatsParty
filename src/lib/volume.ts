/**
 * 音量滑块是「听感百分比」，不是数字增益。
 *
 * 以前滑块的 0~1 直接落在 HTMLMediaElement.volume 上 —— 那是**线性幅度**：
 * 滑块 50% = 幅度 0.5（约 -6 dB），听着已经「不小」；
 * 滑块 10% = 幅度 0.1（约 -20 dB），也只比静音低一点。
 * 于是两头都别扭：上半段一推就吵，下半段又不够小。
 * 用户实测「得拉到 0.1 才不会被音乐吵到」，还想再小 —— 线性滑块给不了。
 *
 * 改法：滑块位置 p（0~1）→ 实际增益 p²。
 *   p=100% → 100%（还是满音量）
 *   p= 90% →  81%（-1.8 dB，原来 -0.9 dB）
 *   p= 50% →  25%（-12  dB，原来  -6  dB）
 *   p= 30% →   9%（-21  dB）
 *   p= 10% →   1%（-40  dB，比原来低 20 dB —— 这就是「能再小一点」）
 *   p=  5% → 0.25%（-52 dB）
 *
 * 存进配置的是**滑块位置**，不是增益：界面上显示多少，配置文件里就是多少，
 * 不用再猜「0.3 到底是 30% 还是 30% 增益」。
 */

/** 曲线的指数：2 = 平方 */
export const VOLUME_CURVE = 2

/** 滑块步进：0.01 —— 低音区要能一格一格地细调 */
export const VOLUME_STEP = 0.01

/** 滑块位置（0~1）→ 实际增益（线性幅度 0~1） */
export function gainOf(position: number): number {
  const p = Number(position)
  if (!Number.isFinite(p)) return 0
  const c = Math.min(1, Math.max(0, p))
  return Math.pow(c, VOLUME_CURVE)
}

/** 实际增益（线性幅度）→ 滑块位置 */
export function positionOf(gain: number): number {
  const g = Number(gain)
  if (!Number.isFinite(g)) return 0
  const c = Math.min(1, Math.max(0, g))
  return Math.pow(c, 1 / VOLUME_CURVE)
}
