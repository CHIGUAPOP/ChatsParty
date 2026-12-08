/**
 * B 站视频清晰度（qn 码）。
 *
 * 跟 electron/bilibili/video.cjs 的 QUALITY_OPTIONS 是**镜像**，改一边要改另一边
 * （smoke 有断言盯着）。选哪一档不代表一定能拿到：服务端按视频本身有的清晰度
 * 和当前身份夹一次（实测这条老接口大多只给 360P / 720P），
 * 所以界面上另外显示「实际拿到多少」。
 *
 * 抽成单独一份是因为有两处要用同一张表：
 * 一处是点歌页的「视频清晰度」下拉，一处是播放器面板里
 * 显示「实际拿到哪一档」。各写一份的话，迟早有一边忘了改。
 */
export const QUALITY_OPTIONS = [
  { value: '16', label: '360P' },
  { value: '32', label: '480P' },
  { value: '64', label: '720P' },
  { value: '74', label: '720P60' },
  { value: '80', label: '1080P' },
  { value: '116', label: '1080P60' },
  { value: '120', label: '4K' },
]

/** qn → 「720P」。认不出就空串（界面上不显示） */
export function qualityText(qn?: number) {
  return QUALITY_OPTIONS.find((o) => o.value === String(qn || 0))?.label || ''
}
