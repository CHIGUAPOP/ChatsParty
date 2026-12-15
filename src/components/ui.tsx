import React from 'react'
import { createPortal } from 'react-dom'
import '../md3e-loader.css'
import { M3eFormField, type M3eFormFieldElement } from '@m3e/react/form-field'
import { M3eSelect, type M3eSelectElement } from '@m3e/react/select'
import { M3eOption } from '@m3e/react/option'
import { M3eExpansionPanel } from '@m3e/react/expansion-panel'
import { resolveFace } from '../lib/faces'
import { openUserSpace, userSpaceUrl } from '../lib/links'
import { VOLUME_STEP } from '../lib/volume'

/* --------------------------------- 图标 --------------------------------- */

/** 内部有挖空区域的图标：外框实心 → 内圈挖空 → 内部小块再实心，靠 evenodd 逐层切换 */
const EVEN_ODD = new Set(['settings', 'chat', 'video', 'info', 'disc'])

const PATHS: Record<string, string> = {
  // 插头：两枚插脚 + 圆头本体 + 底部一截电线，整体上下各留 1px
  plug: 'M9 1h2v5H9V1Zm4 0h2v5h-2V1ZM5 6h14v4.5a7 7 0 0 1-7 7 7 7 0 0 1-7-7V6Zm6 11.5h2v4.5h-2v-4.5Z',
  // 弹幕：气泡外框挖空，里面放两条长短不一的消息行。
  // 行数不能多 —— 24px 画三行以上，抗锯齿后就是一片条纹
  chat:
    'M4 2H20a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-9l-5 5v-5H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2ZM7 6.5h10v2.5H7ZM7 11.5h7v2.5H7Z',
  voice:
    'M12 15a4 4 0 0 0 4-4V6a4 4 0 1 0-8 0v5a4 4 0 0 0 4 4Zm6-4a6 6 0 0 1-5 5.92V20h-2v-3.08A6 6 0 0 1 6 11h2a4 4 0 0 0 8 0h2Z',
  palette:
    'M12 3a9 9 0 0 0 0 18c1.1 0 1.8-.8 1.8-1.7 0-.5-.2-.8-.5-1.2-.3-.3-.5-.7-.5-1.2 0-.9.7-1.7 1.7-1.7H16a5 5 0 0 0 5-5c0-4-4-7.2-9-7.2Zm-5.5 9a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm3-4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm5 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm3 4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Z',
  layers: 'M12 2 2 7l10 5 10-5-10-5Zm0 9.5L4.2 7.6 2 8.7l10 5 10-5-2.2-1.1-7.8 3.9Zm0 4L4.2 11.6 2 12.7l10 5 10-5-2.2-1.1-7.8 3.9Z',
  // 齿轮：原来那条是手写的相对坐标版本，齿形不闭合，放大看是歪的。换成官方 Material Icons 路径
  settings:
    'M19.43 12.98c.04-.32.07-.64.07-.98s-.03-.66-.07-.98l2.11-1.65c.19-.15.24-.42.12-.64l-2-3.46c-.12-.22-.39-.3-.61-.22l-2.49 1c-.52-.4-1.08-.73-1.69-.98l-.38-2.65C14.46 2.18 14.25 2 14 2h-4c-.25 0-.46.18-.49.42l-.38 2.65c-.61.25-1.17.59-1.69.98l-2.49-1c-.23-.09-.49 0-.61.22l-2 3.46c-.13.22-.07.49.12.64l2.11 1.65c-.04.32-.07.65-.07.98s.03.66.07.98l-2.11 1.65c-.19.15-.24.42-.12.64l2 3.46c.12.22.39.3.61.22l2.49-1c.52.4 1.08.73 1.69.98l.38 2.65c.03.24.24.42.49.42h4c.25 0 .46-.18.49-.42l.38-2.65c.61-.25 1.17-.59 1.69-.98l2.49 1c.23.09.49 0 .61-.22l2-3.46c.12-.22.07-.49-.12-.64l-2.11-1.65zM12 15.5c-1.93 0-3.5-1.57-3.5-3.5s1.57-3.5 3.5-3.5 3.5 1.57 3.5 3.5-1.57 3.5-3.5 3.5z',
  send: 'M3 20.5 21 12 3 3.5 3 10l12 2-12 2v6.5Z',
  refresh: 'M12 5V2L7 6l5 4V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7Z',
  stop: 'M7 7h10v10H7V7Z',
  play: 'M8 5v14l11-7L8 5Z',
  shuffle:
    'M10.59 9.17 5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z',
  // 跳到下一首：朝右的三角 + 右边一条竖线（⏭）
  // 原来的画法是「竖线 + 朝左的三角」—— 跟「上一首」长得一样，看着像倒着放
  skip: 'M6 5l9 7-9 7V5Zm11 0h2v14h-2V5Z',
  // 跳到上一首：左边一条竖线 + 朝左的三角（⏮）
  prev: 'M6 5h2v14H6V5Zm3 7 9-7v14l-9-7Z',
  // 暂停：两根竖条。播放器用，别拿 stop（方块）凑 —— 那是「停止」的意思
  pause: 'M6 5h4v14H6V5Zm8 0h4v14h-4V5Z',
  // 播放列表：三根横线 + 右下一个播放三角（别跟 prev/skip 混，那两个是切歌）
  playlist: 'M3 5h10v2H3V5Zm0 5h10v2H3v-2Zm0 5h7v2H3v-2Zm11-6 7 4-7 4V9Z',
  logout: 'M10 17v-2H5V9h5V7l5 5-5 5Zm2-14h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6v-2h6V5h-6V3Z',
  search: 'M10 2a8 8 0 1 0 4.9 14.32l4.39 4.39 1.42-1.42-4.39-4.39A8 8 0 0 0 10 2Zm0 2a6 6 0 1 1 0 12 6 6 0 0 1 0-12Z',
  add: 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5Z',
  delete: 'M9 3h6l1 2h4v2H4V5h4l1-2ZM6 9h12l-1 11a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1L6 9Zm3 2v8h2v-8H9Zm4 0v8h2v-8h-2Z',
  // 铅笔：改名用。斜杆 + 笔尖那一撇，别跟别的图标撞形
  edit:
    'M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25ZM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83Z',
  link: 'M3.9 12a3.1 3.1 0 0 1 3.1-3.1h4V7H7a5 5 0 0 0 0 10h4v-1.9H7A3.1 3.1 0 0 1 3.9 12ZM8 13h8v-2H8v2Zm9-6h-4v1.9h4a3.1 3.1 0 0 1 0 6.2h-4V17h4a5 5 0 0 0 0-10Z',
  // 音符：八分音符双联
  music:
    'M20 3v11.5a3.5 3.5 0 1 1-2-3.16V6.3l-7 1.4v9.3a3.5 3.5 0 1 1-2-3.16V5.7l11-2.2ZM11 9.1l7-1.4v2.1l-7 1.4V9.1Z',
  check: 'M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17Z',
  // 说明：实心圆 + 挖空的 i（evenodd，和 settings/chat/video 一样靠它出效果）
  info: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z',
  // 电源：一圈断口 + 中间一竖，用来表示「拉起这个程序」
  power: 'M13 3h-2v10h2V3Zm4.83 2.17-1.42 1.42A6.92 6.92 0 0 1 19 12c0 3.87-3.13 7-7 7s-7-3.13-7-7c0-2.21 1.03-4.17 2.62-5.44L6.2 5.15A8.93 8.93 0 0 0 3 12a9 9 0 0 0 18 0c0-2.76-1.24-5.22-3.17-6.83Z',
  // 显示器：代表「本机上装着的一个程序」
  desktop: 'M3 4h18v11H3V4Zm2 2v7h14V6H5Zm4 11h6v2h3v2H6v-2h3v-2Z',
  // 两个人：观众榜。只画头和肩，24px 下别塞细节
  users:
    'M16 11c1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3 1.34 3 3 3Zm-8 0c1.66 0 3-1.34 3-3S9.66 5 8 5 5 6.34 5 8s1.34 3 3 3Zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5C15 14.17 10.33 13 8 13Zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5Z',
  // 礼物盒：盒身 + 盒盖 + 蝴蝶结，用来标礼物/付费留言
  gift:
    'M20 6h-2.18c.11-.31.18-.65.18-1a3 3 0 0 0-5.5-1.65l-.5.67-.5-.68A3 3 0 0 0 9 2 3 3 0 0 0 6 5c0 .35.07.69.18 1H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2Zm-5-2a1 1 0 1 1 0 2 1 1 0 0 1 0-2ZM9 4a1 1 0 1 1 0 2 1 1 0 0 1 0-2Zm11 15H4v-2h16v2Zm0-5H4V8h5.08L7 10.83 8.62 12 11 8.76l1-1.36 1 1.36L15.38 12 17 10.83 14.92 8H20v6Z',
  // 关闭：一条 45° 的叉。浮窗标题栏收回按钮用
  close: 'M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12 19 6.41Z',
  // 下载：一支向下的箭头 + 承托的托盘，用在「有新版本」
  download: 'M19 9h-4V3H9v6H5l7 7 7-7ZM5 18v2h14v-2H5Z',
  // 视频：屏幕外框挖空 + 里面一个播放三角（evenodd 三层切换，见 EVEN_ODD）
  video: 'M3 5h18v14H3V5ZM5 7h14v10H5V7Zm5 2.5 5.5 2.5L10 14.5V9.5Z',
  // 喇叭：宽的一头在左、窄口朝右，右边两段声波。音量旋钮用；静音时换成下面那条
  vol: 'M4 9h3l4-3v12l-4-3H4V9Zm10.5 1.5a2 2 0 0 1 0 3.4l1 1.7a4 4 0 0 0 0-6.8l-1 1.7Zm2.6-3.4a6 6 0 0 1 0 9.8l1 1.7a8 8 0 0 0 0-13.2l-1 1.7Z',
  volMute: 'M4 9h3l4-3v12l-4-3H4V9Zm10.6 1.4L16 9l2 2 2-2 1.4 1.4L19.4 12.4l2 2L20 15.8l-2-2-2 2-1.4-1.4 2-2-2-2Z',
  // 直播信号：四根从矮到高的柱子。代表「正在直播/连着直播间」这一类
  signal: 'M3 15h3v6H3v-6Zm5-4h3v10H8V11Zm5-4h3v14h-3V7Zm5-6h3v20h-3V1Z',
  // 唱片：外圈挖空成环，正中一颗实心轴。给「点歌」用
  disc: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 5a5 5 0 1 1 0 10 5 5 0 0 1 0-10Zm0 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z',
  // 混音台：三条横线 + 三颗竖着的推子。给「朗读」用（语速、语气都是推子）
  tune: 'M3 5h18v2H3V5Zm5-2h3v6H8V3Zm7 6h3v6h-3V9Zm-7 6h3v6H8v-6ZM3 11h18v2H3v-2Zm0 6h18v2H3v-2Z',
  // 声波：五根高低不同的竖条。给「音色」用
  waveform: 'M3 12h2v8H3v-8Zm4-6h2v14H7V6Zm4 4h2v10h-2V10Zm4-8h2v18h-2V2Zm4 12h2v6h-2v-6Z',
  // 投屏：屏幕轮廓 + 左下角三段信号弧。给「画面」这一组用
  cast: 'M21 3H3c-1.1 0-2 .9-2 2v3h2V5h18v14h-7v2h7c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2ZM1 18v3h3c0-1.66-1.34-3-3-3Zm0-4v2c2.76 0 5 2.24 5 5h2c0-3.87-3.13-7-7-7Zm0-4v2c4.97 0 9 4.03 9 9h2c0-6.08-4.93-11-11-11Z',
  // 画中画：外框挖空 + 里面一小块实心。给「桌面浮窗」用
  panels: 'M19 11h-8v6h8v-6zm4 8V4.98C23 3.88 22.1 3 21 3H3c-1.1 0-2 .88-2 1.98V19c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2zm-2 .02H3V4.97h18v14.05z',
  // 展开箭头：默认朝下，收起时靠 CSS 转 90° 变成朝右
  chevron: 'M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z',
}

export function Icon({ name, size = 24 }: { name: keyof typeof PATHS | string; size?: number }) {
  const d = PATHS[name] || PATHS.chat
  // 这两个图标是「外框挖空 + 内部实心」的组合，靠 evenodd 出效果，不依赖子路径方向
  const rule = EVEN_ODD.has(name) ? 'evenodd' : undefined
  return (
    <svg className="nav-rail__icon" width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d={d} fillRule={rule} clipRule={rule} />
    </svg>
  )
}

/**
 * 说明气泡：平时只占标题旁边一个 ⓘ，鼠标停上去 / 点一下 / 键盘聚焦才把整段说明弹出来。
 *
 * 语音页原来把每个功能的用法整段铺在标题下面 —— 实测 1290 字、1160px 高，比一屏还长。
 * 现在页面上只留一句短的，完整的挪进这里。
 *
 * 气泡用 portal 挂到 body 上再 fixed 定位：分组卡 hover 会抬 3px（transform），
 * 页面切换动画也在动 transform —— 留在卡片里的话 fixed 会变成相对卡片定位，一算就甩到屏幕外。
 */
export function Hint({ text, title }: { text: string; title?: string }) {
  const [hover, setHover] = React.useState(false)
  const [pinned, setPinned] = React.useState(false)
  const [pos, setPos] = React.useState<{ left: number; top: number; width: number } | null>(null)
  const btn = React.useRef<HTMLButtonElement>(null)
  const timer = React.useRef<number | null>(null)
  const id = React.useId()
  const open = hover || pinned

  const place = React.useCallback(() => {
    const el = btn.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const width = Math.min(360, Math.max(220, window.innerWidth - 32))
    const left = Math.max(16, Math.min(r.left - 12, window.innerWidth - width - 16))
    setPos({ left, top: r.bottom + 8, width })
  }, [])

  React.useEffect(() => {
    if (!open) return
    place()
    const onDown = (e: MouseEvent) => {
      if (btn.current && !btn.current.contains(e.target as Node)) setPinned(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setPinned(false)
      setHover(false)
    }
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, place])

  React.useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current)
    },
    [],
  )

  const enter = () => {
    if (timer.current) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
    setHover(true)
  }
  const leave = () => {
    if (timer.current) window.clearTimeout(timer.current)
    // 留一点余量：鼠标从 ⓘ 往下挪到气泡上的那一拍不该把它关掉
    timer.current = window.setTimeout(() => {
      timer.current = null
      setHover(false)
    }, 140)
  }

  if (!text) return null
  return (
    <span className="hint">
      <button
        ref={btn}
        type="button"
        className="hint__btn"
        aria-label={title ? title + '：说明' : '说明'}
        aria-describedby={open ? id : undefined}
        onMouseEnter={enter}
        onMouseLeave={leave}
        onFocus={enter}
        onBlur={leave}
        onClick={() => setPinned((v) => !v)}
      >
        <Icon name="info" size={16} />
      </button>
      {open &&
        pos &&
        createPortal(
          <div className="hint__pop" id={id} role="tooltip" style={{ left: pos.left, top: pos.top, width: pos.width }}>
            {text}
          </div>,
          document.body,
        )}
    </span>
  )
}

/* --------------------------------- 卡片 --------------------------------- */

export function Card({
  title,
  desc,
  variant = 'filled',
  children,
  actions,
}: {
  title?: string
  desc?: string
  variant?: 'filled' | 'outlined' | 'elevated'
  children?: React.ReactNode
  actions?: React.ReactNode
}) {
  return (
    <div className={`card${variant === 'outlined' ? ' card--outlined' : variant === 'elevated' ? ' card--filled' : ''}`}>
      {(title || actions) && (
        <div className="row row--between" style={{ marginBottom: desc ? 4 : 16 }}>
          <h3 className="card__title">{title}</h3>
          {actions && <div className="row" style={{ gap: 8 }}>{actions}</div>}
        </div>
      )}
      {desc && <p className="card__desc">{desc}</p>}
      {children}
    </div>
  )
}

export function Row({
  label,
  hint,
  help,
  children,
  tour,
}: {
  label?: string
  hint?: string
  /** 完整说明：平时不显示，鼠标停在标题上（或点一下标题旁的 ⓘ）才弹出来 */
  help?: string
  children: React.ReactNode
  /** 气泡教程要指着这一行时给一个标记（渲染成 data-tour） */
  tour?: string
}) {
  return (
    <div className="row row--between row--setting" data-tour={tour}>
      {(label || hint) && (
        <div className="row__text">
          {label && (
            <div className="row__label">
              {label}
              {help && <Hint text={help} title={label} />}
            </div>
          )}
          {hint && <div className="row__hint">{hint}</div>}
        </div>
      )}
      {children}
    </div>
  )
}

/**
 * 设置分组：一张卡 = 一类设置。
 *
 * 以前每个开关各占一张卡、页面还被一堆小标题切开，同一个功能散在两三处；
 * 现在同类开关收进同一张卡，行与行之间一条发丝线（见 styles.css 的 .row--setting），
 * 宽窗口下这些卡按两列流式排（.page-cols）。
 */
export function SettingsGroup({
  icon,
  title,
  desc,
  help,
  actions,
  wide,
  children,
  tour,
}: {
  icon?: string
  /** 不给标题就是「无头分组」：外面已经有折叠头 / 分区标题在说明这一组是什么时用，免得标题出现两次 */
  title?: string
  desc?: string
  /** 完整说明：平时不显示，鼠标停在标题上（或点一下标题旁的 ⓘ）才弹出来 */
  help?: string
  actions?: React.ReactNode
  /**
   * 横跨整行。这张卡比同排另一张高得多时用它 ——
   * 否则旁边会空出一大块，看着像少了一张卡。
   */
  wide?: boolean
  children: React.ReactNode
  /** 气泡教程要指着整张卡时给一个标记（渲染成 data-tour） */
  tour?: string
}) {
  const bare = !icon && !title && !desc && !actions
  return (
    <div className={`card sgroup${wide ? ' sgroup--wide' : ''}${bare ? ' sgroup--bare' : ''}`} data-tour={tour}>
      {!bare && (
        <div className="sgroup__head">
          {icon && (
            <span className="sgroup__icon">
              <Icon name={icon} size={20} />
            </span>
          )}
          <div className="sgroup__text">
            {title && (
              <h3 className="sgroup__title">
                {title}
                {help && <Hint text={help} title={title} />}
              </h3>
            )}
            {desc && <p className="sgroup__desc">{desc}</p>}
          </div>
          {actions && (
            <div className="row" style={{ gap: 8 }}>
              {actions}
            </div>
          )}
        </div>
      )}
      <div className="sgroup__rows">{children}</div>
    </div>
  )
}

export function SectionTitle({ children }: { children: React.ReactNode }) {
  return <div className="section__title">{children}</div>
}

/* --------------------------------- 按钮 --------------------------------- */

export function Button({
  children,
  onClick,
  variant = 'filled',
  disabled,
  small,
  icon,
  tour,
}: {
  children?: React.ReactNode
  onClick?: () => void
  variant?: 'filled' | 'tonal' | 'outlined' | 'text' | 'danger'
  disabled?: boolean
  small?: boolean
  icon?: string
  /** 气泡教程要指着它时给一个标记（渲染成 data-tour） */
  tour?: string
}) {
  return (
    <button
      className={`btn btn--${variant}${small ? ' btn--sm' : ''}`}
      onClick={onClick}
      disabled={disabled}
      type="button"
      data-tour={tour}
    >
      {icon && <Icon name={icon} size={20} />}
      {children}
    </button>
  )
}

/* -------------------------------- 按钮组 -------------------------------- */

/**
 * M3E 的 connected button group（分段按钮的继任者）。
 *
 * 用在「互斥选择」上：开关表达的是开/关，按钮组表达的是「哪一个」。
 * 形状全在 CSS 里（.btn-group），这里只负责无障碍语义：role=group + aria-pressed。
 */
export function ButtonGroup({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: { value: string; label: string; icon?: string }[]
  onChange: (v: string) => void
}) {
  return (
    <div className="btn-group" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className="btn-group__btn"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
        >
          {o.icon && <Icon name={o.icon} size={20} />}
          {o.label}
        </button>
      ))}
    </div>
  )
}

/* ------------------------------- 加载指示器 ------------------------------- */

/**
 * M3E 的 LoadingIndicator：形状在 7 个官方 MaterialShapes 之间循环变形，外层匀速转。
 * 短等待（< 5 秒）用它，不要再拿「检测中…」这种文字顶替 —— 文字读不出来「在转」。
 * 几何与时序全在 md3e-loader.css 里。
 */
export function LoadingIndicator({
  size = 'md',
  contained,
  label = '加载中',
}: {
  size?: 'sm' | 'md'
  contained?: boolean
  label?: string
}) {
  return (
    <span
      className={`cp-loader${size === 'sm' ? ' cp-loader--sm' : ''}${contained ? ' cp-loader--contained' : ''}`}
      role="status"
      aria-label={label}
    >
      <svg className="cp-loader__svg" viewBox="0 0 100 100" aria-hidden>
        <path className="cp-loader__path" />
      </svg>
    </span>
  )
}

/* --------------------------------- 开关 --------------------------------- */

export function Switch({
  value,
  onChange,
  tour,
}: {
  value: boolean
  onChange: (v: boolean) => void
  /** 气泡教程要指着它时给一个标记（渲染成 data-tour） */
  tour?: string
}) {
  return (
    <button
      type="button"
      className={`switch${value ? ' is-on' : ''}`}
      role="switch"
      aria-checked={value}
      data-tour={tour}
      onClick={() => onChange(!value)}
    >
      <span className="switch__knob" />
    </button>
  )
}

/* -------------------------------- 文本输入 ------------------------------- */

/**
 * 受控输入框 + 中文输入法的老问题：
 *
 * 拼音在候选窗里还没上屏时，浏览器会先把拼音字母塞进 input 的 value。
 * 我们这边每个按键都要回一趟主进程（改配置）再把新值灌回 value，
 * 于是 React 拿着上一拍的值去覆盖 DOM —— 候选窗被顶掉，字母还会重复上屏。
 *
 * 解法是给输入框留一份本地草稿：
 *  - 合成期间（compositionstart → compositionend）只更新草稿，绝不回传父组件
 *  - 父组件给的 value 变了（比如切换了提供方），才把草稿同步回来
 *  - 合成结束把最终值一次性提交
 */
export function useDraftInput(value: string, onChange: (v: string) => void) {
  const [draft, setDraft] = React.useState(value)
  const composing = React.useRef(false)
  // 已经发出去、还没被父组件回显的值。父组件的回显是异步的（走一遍 IPC + 落盘），
  // 连续输入时旧的回显会晚于新的一次到达 —— 那时如果拿它回灌，用户后面敲的字就被截掉了。
  // 密钥这种「错一个字符就 401」的字段被截断，表现就是「明明填对了却说 invalid token」。
  const pending = React.useRef<string[]>([])
  const lastEmitted = React.useRef(value)

  React.useEffect(() => {
    const idx = pending.current.indexOf(value)
    if (idx >= 0) {
      // 这是我们自己发出去的值回来了（可能是乱序的旧值），不是外部改动，忽略。
      // 注意不要顺手改 lastEmitted —— 已经排空的值再回来一次时就认不出来了。
      pending.current.splice(idx, 1)
      return
    }
    if (value === lastEmitted.current) return
    // 真正的外部改动（比如发完弹幕清空、点了重置），才回灌
    pending.current = []
    lastEmitted.current = value
    setDraft(value)
  }, [value])

  const emit = React.useCallback(
    (v: string) => {
      lastEmitted.current = v
      pending.current.push(v)
      // 只留最近 8 个，避免长时间输入把队列堆爆
      if (pending.current.length > 8) pending.current.shift()
      setDraft(v)
      onChange(v)
    },
    [onChange],
  )

  type T = HTMLInputElement | HTMLTextAreaElement

  return {
    value: draft,
    onChange: (e: React.ChangeEvent<T>) => {
      if (composing.current) {
        setDraft(e.target.value)
        return
      }
      emit(e.target.value)
    },
    onCompositionStart: () => {
      composing.current = true
    },
    onCompositionEnd: (e: React.CompositionEvent<T>) => {
      composing.current = false
      emit(e.currentTarget.value)
    },
  }
}

/**
 * 输入即保存 —— 不用回车，也不用点「保存」。
 *
 * 三个要点：
 *  1. 焦点在框里时，显示的是你正在打的原文，**绝不拿服务端回写去覆盖它**。
 *     否则「绑定, 换音色」会被配置层标准化成「绑定、换音色」，
 *     打到一半逗号就被吃掉、光标乱跳 —— 这正是以前必须回车提交的原因。
 *  2. 停手 delay 毫秒自动落一次盘（打字过程中不会每敲一下就写一次配置文件）。
 *  3. 失焦立刻补一次，并把显示切回标准化后的真值（顺手把「点歌, 点歌」这类收拾整齐）。
 *
 * 只给「写进配置」的字段用。搜索词、试听句、弹幕内容这类只是触发动作的输入框不要用。
 *
 * @param external 配置里的当前值（显示用，未聚焦时以它为准）
 * @param onSave   真正落盘的动作
 */
export function useLiveSave(
  external: string,
  onSave: (v: string) => void,
  delay = 600,
): { value: string; onChange: (v: string) => void; onBlur: () => void } {
  // 非 null = 用户正在编辑，显示以它为准
  const [typing, setTyping] = React.useState<string | null>(null)
  const timer = React.useRef<number | null>(null)
  const latest = React.useRef('')
  const saveRef = React.useRef(onSave)
  saveRef.current = onSave

  const stopTimer = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
  }

  const onChange = (v: string) => {
    setTyping(v)
    latest.current = v
    stopTimer()
    timer.current = window.setTimeout(() => {
      timer.current = null
      saveRef.current(latest.current)
    }, delay)
  }

  const onBlur = () => {
    if (typing === null) return
    stopTimer()
    saveRef.current(latest.current)
    // 交回给配置显示。此时配置里已经是标准化后的值，框里的文字会被收拾整齐
    setTyping(null)
  }

  // 切页导致卸载时，把还没落盘的最后几个字补上。
  // 只有 timer 还挂着才补 —— StrictMode 的「假卸载」没有挂起的 timer，不会误写空值。
  React.useEffect(
    () => () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current)
        timer.current = null
        saveRef.current(latest.current)
      }
    },
    [],
  )

  return { value: typing ?? external, onChange, onBlur }
}

/**
 * m3e-form-field 的「描边缺口」补丁。
 *
 * 字段里有一个隐形标签（.pseudo-label），专门用来在描边上量出标签的缺口宽度。它没有
 * white-space: nowrap：标签不上浮（字段为空）时会被压成 max-width: 0，文字于是按字符折成一列 ——
 * 实测「Fish 接口地址」折成 5 行 80px，而宿主只有 76px。多出来的那截看不见，
 * 但会把字段和它的容器撑出「纵向硬裁切」，还会给滚动容器加一截幽灵可滚距离。
 * 上游 2.14.1（当前最新）没修，shadow DOM 里的样式外面也改不到，
 * 所以在字段自己的 shadowRoot 里补一条：隐形标签不折行，缺口允许缩到 0。
 */
function useNotchFix(ref: React.MutableRefObject<M3eFormFieldElement | null>) {
  React.useEffect(() => {
    let tries = 0
    let raf = 0
    const apply = () => {
      const root = ref.current && ref.current.shadowRoot
      if (!root) {
        // 自定义元素还没升级完：下一帧再试，最多 20 帧
        if (tries++ < 20) raf = requestAnimationFrame(apply)
        return
      }
      if (root.querySelector('style[data-cp-notch]')) return
      const style = document.createElement('style')
      style.setAttribute('data-cp-notch', '')
      style.textContent = '.pseudo-label{white-space:nowrap;overflow:hidden}.outline-notch{min-width:0}'
      root.appendChild(style)
    }
    apply()
    return () => cancelAnimationFrame(raf)
  }, [ref])
}

/** 带缺口补丁的 m3e 表单域（outlined 变体）。页面里别直接用 M3eFormField —— 走这个。 */
export function M3eField({ children, ...rest }: React.ComponentProps<typeof M3eFormField>) {
  const ref = React.useRef<M3eFormFieldElement | null>(null)
  useNotchFix(ref)
  return (
    <M3eFormField ref={ref} variant="outlined" className="cp-field" {...rest}>
      {children}
    </M3eFormField>
  )
}
export function TextField({
  label,
  value,
  onChange,
  type = 'text',
  placeholder,
  mono,
  hint,
  onEnter,
  onBlur,
  tour,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  type?: string
  placeholder?: string
  mono?: boolean
  /** 字段下方的补充说明。写在这里而不是塞进 label：标签一长就会在描边缺口里换行，把字段撑出一截看不见的高度 */
  hint?: string
  /** 只给「触发动作」的输入框用（搜索、试一句）。写配置的字段请用 useLiveSave，不要靠回车 */
  onEnter?: () => void
  /** 失焦回调。和 useLiveSave 搭配时用来把没落盘的补上，并把显示切回标准化后的真值 */
  onBlur?: () => void
  /** 气泡教程要指着这个字段时给一个标记（渲染成 data-tour） */
  tour?: string
}) {
  const draft = useDraftInput(value, onChange)
  const id = React.useId()
  return (
    // M3E 的 outlined 文本框：四角 4dp 圆角 + 1dp 描边 + 浮动标签（标签在描边上开缺口）。
    // 早先自己写的那套是「上圆下直 + 只有底部一条线」，和下拉框长得一模一样。
    <M3eField {...(hint ? { hideSubscript: 'never' as const } : {})} data-tour={tour}>
      <label slot="label" htmlFor={id}>
        {label}
      </label>
      {hint && <span slot="hint">{hint}</span>}
      <input
        id={id}
        className={mono ? 'cp-field__control is-mono' : 'cp-field__control'}
        type={type}
        placeholder={placeholder}
        onChange={draft.onChange}
        onCompositionStart={draft.onCompositionStart}
        onCompositionEnd={draft.onCompositionEnd}
        onKeyDown={
          onEnter
            ? (e) => {
                // 合成期间的回车是选词，不能当成提交
                if (e.key === 'Enter' && !(e.nativeEvent as any).isComposing) onEnter()
              }
            : undefined
        }
        onBlur={onBlur}
        value={draft.value}
      />
    </M3eField>
  )
}

export function TextArea({
  label,
  value,
  onChange,
  onBlur,
  rows = 3,
  placeholder,
  hint,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  onBlur?: () => void
  rows?: number
  /** 字段下方的补充说明。写在这里而不是塞进 label：标签一长就会在描边缺口里换行，把字段撑出一截看不见的高度 */
  hint?: string
  /** 空着的时候给个格式示例。标签是浮动的，所以占位文字只在没内容时出现 */
  placeholder?: string
}) {
  const draft = useDraftInput(value, onChange)
  const id = React.useId()
  return (
    <M3eField {...(hint ? { hideSubscript: 'never' as const } : {})}>
      <label slot="label" htmlFor={id}>
        {label}
      </label>
      {hint && <span slot="hint">{hint}</span>}
      <textarea
        id={id}
        className="cp-field__control"
        rows={rows}
        placeholder={placeholder}
        onChange={draft.onChange}
        onCompositionStart={draft.onCompositionStart}
        onCompositionEnd={draft.onCompositionEnd}
        onBlur={onBlur}
        value={draft.value}
      />
    </M3eField>
  )
}

export function Select({
  label,
  value,
  onChange,
  options,
  hint,
  tour,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  options: { value: string; label: string }[]
  /** 字段下方的补充说明。写在这里而不是塞进 label：标签一长就会在描边缺口里换行，把字段撑出一截看不见的高度 */
  hint?: string
  /** 气泡教程要指着它时给一个标记（渲染成 data-tour） */
  tour?: string
}) {
  const id = React.useId()
  const ref = React.useRef<M3eSelectElement | null>(null)
  const [bump, setBump] = React.useState(0)
  const bumped = React.useRef('')

  /**
   * m3e 下拉有两个坑，都出在「自定义元素升级有先后」上：
   *
   *  1. 它按 instanceof 收选项。选项刚插进 DOM、还没升级成 m3e-option 时，
   *     它一个都收不到 —— 菜单是空的（点不动），框里也是空的。
   *  2. value 是「先存着、选项齐了再应用」。选项没齐时给的值会被忘掉。
   *
   * 所以等选项都升级好了，替它再收一遍（重建选项会触发它的监听），再把值给一次。
   *
   * 注意：**不要**用 key 重建整个下拉 —— 重建出来的下拉又会撞上同一个坑，
   * 而且用户正开着的菜单会被无声地关掉。
   *
   * 还有个大坑在 lib/m3e-fix：m3e-form-field 会给控件装 value 拦截器，
   * 把 Lit 的原型访问器盖住，Lit 开发模式一查就抛错，控件第一次更新就废了
   * （选项没收到，菜单永远开不了）。那边修好了，这里不用管。
   */
  React.useEffect(() => {
    const el = ref.current
    if (!el || options.length === 0) return
    let dead = false
    const stamp = `${options.length}:${value}`
    const apply = () => {
      if (dead) return
      const opts = Array.from(el.querySelectorAll('m3e-option')) as any[]
      const ready = opts.map((o) => o.valueReady).filter((p) => p && typeof p.then === 'function')
      const go = () => {
        if (dead) return
        // 一个选项都没收到：让 React 重建一遍选项，它就会重新收一次
        if (!el.options || el.options.length === 0) {
          if (bumped.current !== stamp) {
            bumped.current = stamp
            setBump((n) => n + 1)
          }
          return
        }
        // 再给一次值：之前存下的那个可能没赶上选项
        ;(el as any).value = value
      }
      if (ready.length) Promise.all(ready).then(go)
      else go()
    }
    apply()
    // 兜底：有些选项的 valueReady 迟迟不落地，过一会儿再补一次
    const timer = window.setTimeout(apply, 500)
    return () => {
      dead = true
      window.clearTimeout(timer)
    }
  }, [value, options.length, bump])

  return (
    // exposed dropdown：容器和文本框同一套形状，尾部多一颗箭头图标 ——
    // 早先是原生 <select> 去掉外观后什么都不补，和输入框第一眼分不清。
    <M3eField {...(hint ? { hideSubscript: 'never' as const } : {})} data-tour={tour}>
      <label slot="label" htmlFor={id}>
        {label}
      </label>
      {hint && <span slot="hint">{hint}</span>}
      {/* m3e 的 value 类型带多选（string[]）和 null，单选时取字符串即可 */}
      <M3eSelect
        ref={ref}
        id={id}
        value={value}
        disabled={options.length === 0}
        onChange={(e) => onChange(String((e.target as M3eSelectElement).value ?? ''))}
      >
        {options.length === 0 ? (
          // 一项都没有时给个占位：空壳下拉框点不动，用户会以为软件坏了。
          // 摆一句「没有可选项」至少看得懂发生了什么。
          <M3eOption key={`empty#${bump}`} value="" disabled>
            （没有可选项）
          </M3eOption>
        ) : (
          options.map((o) => (
            <M3eOption key={`${o.value}#${bump}`} value={o.value}>
              {o.label}
            </M3eOption>
          ))
        )}
      </M3eSelect>
    </M3eField>
  )
}

/**
 * 受控滑块显示的值。
 *
 * 受控值（父组件给的）是**异步回显**的：改一下要绕一趟 IPC 才回来，
 * 回来之前它还是旧的。直接拿它渲染的话，松手之后只要中间夹着一次重渲染
 * （别的状态变了、音乐推了一帧队列状态……），滑块就被按回旧位置再跳回来 ——
 * 用户说的「拉动音量条会回弹」。
 *
 * 规矩：**我们设的值优先**。父组件回显之前一直显示我们设的；
 * 回显的是别的值（外部真的改了，比如另一个窗口改了）才听它的。
 *
 * 回显可能乱序（连续拖动时旧值后到），所以发出去的值要记一份：
 * 回显里出现的是自己发过的值 → 当回显处理，不按回去
 * （跟 useDraftInput 的 pending 队列一个道理）。
 */
function useSliderValue(value: number) {
  const [local, setLocal] = React.useState(value)
  /** 用户正在拖 */
  const dragging = React.useRef(false)
  /** 我们最后发出的值（松手提交用它） */
  const latest = React.useRef(value)
  /** 已发出、还没回显的值（认得出自己的回显，也认得出乱序的旧回显） */
  const pending = React.useRef<number[]>([])

  React.useEffect(() => {
    const v = Number(value)
    if (!Number.isFinite(v)) return
    const idx = pending.current.indexOf(v)
    if (idx >= 0) {
      // 这是我们自己发出去的值回来了（可能是乱序的旧值）—— 忽略，别把滑块按回去
      pending.current.splice(idx, 1)
      return
    }
    if (dragging.current) return
    // 父组件给的是别的值：外部改动，照它走
    latest.current = v
    setLocal(v)
  }, [value])

  return {
    /** 界面上该显示的值 */
    shown: local,
    /** 用户动过了：立刻显示，同时记下等回显 */
    set: (v: number) => {
      latest.current = v
      pending.current.push(v)
      if (pending.current.length > 8) pending.current.shift()
      setLocal(v)
    },
    /** 最后发出的值 */
    latest,
    dragging,
  }
}

export function Slider({
  value,
  onChange,
  onCommit,
  min,
  max,
  step = 1,
  suffix,
}: {
  value: number
  /** 拖动中每次变动都触发 —— 要「跟手」的旋钮用这个 */
  onChange?: (v: number) => void
  /** 松手/失焦才提交 —— 会改布局的旋钮用这个（拖动中界面不动，滑块不会位移） */
  onCommit?: (v: number) => void
  min: number
  max: number
  step?: number
  suffix?: string
}) {
  // 拖动期间用本地值：受控值要经过一次异步 IPC 才回显，中间那一拍 React 会把
  // 滑块弹回旧位置，手感发涩。松手/键盘操作才真正提交
  const { shown, set: setShown, latest, dragging } = useSliderValue(value)

  const commit = () => {
    dragging.current = false
    onCommit?.(latest.current)
  }
  const pct = ((shown - min) / (max - min)) * 100
  return (
    <div className="row" style={{ gap: 12 }}>
      <input
        className="slider"
        type="range"
        min={min}
        max={max}
        step={step}
        value={shown}
        style={{ ['--slider-pct' as any]: `${pct}%` }}
        onChange={(e) => {
          const v = Number(e.target.value)
          setShown(v)
          onChange?.(v)
        }}
        onPointerDown={() => {
          dragging.current = true
        }}
        onPointerUp={commit}
        onKeyUp={() => {
          // 键盘方向键不设 dragging，调完直接提交
          if (!dragging.current) commit()
        }}
        onBlur={() => {
          if (dragging.current) commit()
        }}
      />
      <span style={{ minWidth: 64, textAlign: 'right', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
        {shown}
        {suffix || ''}
      </span>
    </div>
  )
}

/**
 * 音量滑块。
 *
 * 和普通 Slider 的差别只有两处，但都很要紧：
 *  1. **读数只有一个，而且是百分比**。以前音量滑块上同时挂着两个数字 ——
 *     Slider 自己印一个原始值（0.6），调用方在旁边再印一个百分比（60%）。
 *     在窄浮窗里两个还会叠成两行，看着像坏掉了一样（实测过）。
 *  2. **步进 0.01**。低音区要能一格一格地细调：实测「得拉到 0.1 才不会被
 *     音乐吵到」，0.05 一格根本不够用。
 *
 * 位置是「听感百分比」，实际增益是位置的平方（见 lib/volume.ts）。
 */
export function VolumeSlider({
  value,
  onChange,
  onCommit,
  disabled,
  className,
}: {
  value: number
  onChange?: (v: number) => void
  onCommit?: (v: number) => void
  disabled?: boolean
  className?: string
}) {
  // 拖动期间用本地值：受控值要绕一趟 IPC 才回显，中间那一拍滑块会弹回旧位置，手感发涩
  const { shown: raw, set: setShown, latest, dragging } = useSliderValue(value)

  const commit = () => {
    dragging.current = false
    onCommit?.(latest.current)
  }

  const shown = Math.min(1, Math.max(0, Number(raw) || 0))
  const pct = shown * 100
  return (
    <div className={`vslider${className ? ' ' + className : ''}`}>
      <input
        className="slider"
        type="range"
        min={0}
        max={1}
        step={VOLUME_STEP}
        value={shown}
        disabled={disabled}
        style={{ ['--slider-pct' as any]: `${pct}%` }}
        onChange={(e) => {
          const v = Number(e.target.value)
          setShown(v)
          onChange?.(v)
        }}
        onPointerDown={() => {
          dragging.current = true
        }}
        onPointerUp={commit}
        onKeyUp={() => {
          if (!dragging.current) commit()
        }}
        onBlur={() => {
          if (dragging.current) commit()
        }}
      />
      <span className="vslider__val">{Math.round(pct)}%</span>
    </div>
  )
}

/**
 * 视频控件条上用的细音量条。
 *
 * 和上面的 Slider 不同点只有两个，但都必要：
 *  1. **没有数字**。滚动条所在的控件条宽度是抢来的（时间、进度条、三颗按钮都要位置），
 *     再挂一个「80」的读数会把它挤没。
 *  2. 轨道细、滑块小。它飘在视频画面上，不该有表单控件那种体量。
 * 手感跟 Slider 一样：拖动中用本地值（受控值要绕一趟 IPC 才回显，中间那一拍会弹回去）。
 */
export function SliderFit({
  value,
  onChange,
  min = 0,
  max = 1,
  step = 0.05,
  title,
  ariaLabel,
}: {
  value: number
  onChange: (v: number) => void
  min?: number
  max?: number
  step?: number
  title?: string
  ariaLabel?: string
}) {
  const { shown, set: setShown, dragging } = useSliderValue(value)
  const pct = max > min ? ((shown - min) / (max - min)) * 100 : 0
  return (
    <input
      className="slider slider--fit"
      type="range"
      min={min}
      max={max}
      step={step}
      value={shown}
      title={title}
      aria-label={ariaLabel}
      style={{ ['--slider-pct' as any]: `${pct}%` }}
      onChange={(e) => {
        const v = Number(e.target.value)
        setShown(v)
        onChange(v)
      }}
      onPointerDown={() => {
        dragging.current = true
      }}
      onPointerUp={() => {
        dragging.current = false
      }}
      onBlur={() => {
        dragging.current = false
      }}
    />
  )
}

/* -------------------------------- 提示条 -------------------------------- */
export function Snackbar({ message, error }: { message: string; error?: boolean }) {
  if (!message) return null
  return (
    <div className={`snackbar${error ? ' is-error' : ''}`}>
      <span style={{ flex: 1 }}>{message}</span>
    </div>
  )
}

/* --------------------------------- 头像 --------------------------------- */

export function Avatar({ src, name, size }: { src?: string; name?: string; size?: number }) {
  const [broken, setBroken] = React.useState(false)
  const resolved = resolveFace(src)
  React.useEffect(() => setBroken(false), [resolved])
  const style = size ? { width: size, height: size, fontSize: Math.round(size * 0.42) } : undefined
  if (!resolved || broken) {
    return (
      <div className="avatar avatar--fallback" style={style}>
        {(name || '?').slice(0, 1)}
      </div>
    )
  }
  return <img className="avatar" style={style} src={resolved} alt="" onError={() => setBroken(true)} />
}

/**
 * 可点开的头像 —— 点了用系统默认浏览器打开这个人的 B站主页。
 *
 * 有 uid 才做成按钮：匿名包、被风控抹掉 uid 的包（uid=0）点了也没地方去，
 * 这时候就该是个纯展示的头像，而不是一个点了没反应的按钮。
 *
 * 用 `<button>` 而不是 `<div onClick>` 是为了键盘能 Tab 到、回车能打开，
 * 也不用自己补 role/tabIndex。
 */
export function UserAvatar({
  src,
  name,
  size,
  uid,
}: {
  src?: string
  name?: string
  size?: number
  uid?: number | string
}) {
  const label = name || '这位观众'
  if (!userSpaceUrl(uid)) return <Avatar src={src} name={name} size={size} />
  return (
    <button
      type="button"
      className="avatar-btn"
      title={`用浏览器打开「${label}」的主页`}
      aria-label={`用浏览器打开「${label}」的主页`}
      onClick={() => void openUserSpace(uid)}
    >
      <Avatar src={src} name={name} size={size} />
    </button>
  )
}

/* --------------------------------- 徽章 --------------------------------- */

export function Chip({
  children,
  variant,
  className,
}: {
  children: React.ReactNode
  variant?: 'gift' | 'sc' | 'guard' | 'ok'
  className?: string
}) {
  return <span className={`chip${variant ? ` chip--${variant}` : ''}${className ? ` ${className}` : ''}`}>{children}</span>
}

/* -------------------------------- 折叠块 -------------------------------- */

/**
 * 可折叠的一段内容。
 *
 * 以前一页平铺十几张设置卡 —— 常用的和「调一次就不管」的混在一起，
 * 想找「语速」得先滚过三屏。现在常用的摆在明面上，不常用的收进这个折叠块。
 *
 * 折叠时内容**仍然留在 DOM 里**（只是不显示）：切页、脚本抓元素都不会因为
 * 折叠而找不到东西 —— 这是刻意的，不是图省事。
 *
 * 展开状态不进配置：每次进来都是同一个样子（常用展开、其余收起），不用记。
 */
export function Collapsible({
  title,
  icon,
  desc,
  defaultOpen = false,
  meta,
  children,
}: {
  title: string
  icon?: string
  desc?: string
  defaultOpen?: boolean
  /** 标题右边的小字，比如「6 项」 */
  meta?: React.ReactNode
  children: React.ReactNode
}) {
  const [open, setOpen] = React.useState(defaultOpen)
  return (
    // M3E 折叠面板：头和内容是同一个容器的上下两半（不再是一个带描边的圆角矩形
    // 顶着另一堆圆角卡片），展开/收起有官方的高度动画。
    // open 受控：面板自己点开时发 opening/closing，这里跟着同步，React 重渲染才不会把状态按回去。
    <M3eExpansionPanel
      className="fold"
      open={open}
      onOpening={() => setOpen(true)}
      onClosing={() => setOpen(false)}
    >
      <span slot="header" className="cp-fold__head">
        {icon && (
          <span className="cp-fold__icon" aria-hidden>
            <Icon name={icon} size={18} />
          </span>
        )}
        <span className="cp-fold__text">
          <span className="cp-fold__title">{title}</span>
          {desc && <span className="cp-fold__desc">{desc}</span>}
        </span>
        {meta && <span className="cp-fold__meta">{meta}</span>}
      </span>
      <div className="cp-fold__body">{children}</div>
    </M3eExpansionPanel>
  )
}
