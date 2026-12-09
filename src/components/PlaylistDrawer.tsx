import React from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './ui'

interface Props {
  open: boolean
  onClose: () => void
  title: string
  /** 标题右边那行小字（当前状态说明） */
  hint?: string
  /** 底部固定区（清空队列之类的按钮） */
  footer?: React.ReactNode
  children?: React.ReactNode
}

/**
 * 应用内的侧边抽屉。
 *
 * 为什么不用弹窗（dialog）：弹窗会把整个窗口盖住，主播就没法一边看队列
 * 一边接着操作别的了。抽屉只占右边一条，底下该干什么还干什么 —— 而且它是
 * 画在应用自己的窗口里，不是另开一个系统窗口，OBS 那边也不受影响。
 *
 * 三种关法都留着：点遮罩、按 Esc、点右上角的 ×。
 */
export default function PlaylistDrawer({ open, onClose, title, hint, footer, children }: Props) {
  React.useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  // 挂到 body 上：页面容器带着入场动画的 transform，会把 fixed 定位的抽屉困在页面那一格里，
  // 抽屉既盖不住顶栏、也伸不到窗口右边。portal 之后它贴着窗口边。
  return createPortal(
    <div className="drawer" role="dialog" aria-label={title}>
      <div className="drawer__scrim" onClick={onClose} />
      <aside className="drawer__panel">
        <header className="drawer__head">
          <Icon name="playlist" size={20} />
          <span className="drawer__title">{title}</span>
          {hint && <span className="drawer__hint">{hint}</span>}
          <button type="button" className="icon-btn" onClick={onClose} title="关闭" aria-label="关闭">
            <Icon name="close" size={18} />
          </button>
        </header>
        <div className="drawer__body">{children}</div>
        {footer ? <footer className="drawer__foot">{footer}</footer> : null}
      </aside>
    </div>,
    document.body,
  )
}
