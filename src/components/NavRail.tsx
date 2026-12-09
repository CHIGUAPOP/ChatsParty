import React from 'react'
import { Icon } from './ui'

export interface NavLeaf {
  id: string
  label: string
  icon: string
}

export interface NavGroup {
  id: string
  label: string
  icon: string
  items: NavLeaf[]
}

interface Props {
  groups: NavGroup[]
  /** 当前页 id */
  page: string
  onNavigate: (id: string) => void
  logoSrc: string
  /** 底部那一块（登录头像） */
  foot?: React.ReactNode
}

/**
 * 分组侧边栏。
 *
 * 以前 7 个入口平铺一列，功能一多就找不到地方放；现在按「直播 / 声音 / 画面 / 系统」
 * 分成四组，组头点一下展开或收起，组里的页面缩进排出来。
 *
 * 三条规矩：
 *  1. 当前页所在的组永远展开 —— 折叠起来的组里藏着一个你正在看的页面，说不通。
 *  2. 每个页面入口都带 `data-nav="<页面 id>"`。以后改名字、挪位置，
 *     自动化脚本按这个钩子找，不用去猜文字。
 *  3. 窄窗口由 CSS 收成图标栏（见 styles.css），这里不监听宽度 ——
 *     少一份 JS 状态就少一处能出错的同步。
 */
export default function NavRail({ groups, page, onNavigate, logoSrc, foot }: Props) {
  /** 展开的分组。进来只展开当前页那一组，侧栏一开始就是一棵有层级的树 */
  const [open, setOpen] = React.useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {}
    for (const g of groups) if (g.items.some((i) => i.id === page)) init[g.id] = true
    return init
  })

  /** 切到别的页时把它所在的组也展开 */
  React.useEffect(() => {
    const g = groups.find((x) => x.items.some((i) => i.id === page))
    if (!g) return
    setOpen((prev) => (prev[g.id] ? prev : { ...prev, [g.id]: true }))
  }, [page, groups])

  const toggle = (id: string) => setOpen((prev) => ({ ...prev, [id]: !prev[id] }))

  return (
    <nav className="nav-rail" aria-label="主导航">
      <button
        type="button"
        className={`nav-rail__logo${page === 'about' ? ' is-active' : ''}`}
        title="关于 ChatsParty"
        aria-label="关于 ChatsParty"
        onClick={() => onNavigate('about')}
      >
        <img src={logoSrc} alt="" />
      </button>

      <div className="nav-rail__tree">
        {groups.map((g) => {
          const expanded = Boolean(open[g.id])
          return (
            <div className={`nav-group${expanded ? ' is-open' : ''}`} key={g.id} data-group={g.id}>
              <button
                type="button"
                className="nav-group__head"
                title={g.label}
                aria-expanded={expanded}
                onClick={() => toggle(g.id)}
              >
                <span className="nav-group__icon" aria-hidden>
                  <Icon name={g.icon} size={20} />
                </span>
                <span className="nav-group__label">{g.label}</span>
                <span className="nav-group__chev" aria-hidden>
                  <Icon name="chevron" size={18} />
                </span>
              </button>
              <div className="nav-group__items" hidden={!expanded}>
                {g.items.map((it) => (
                  <button
                    key={it.id}
                    type="button"
                    className={`nav-rail__item${page === it.id ? ' is-active' : ''}`}
                    data-nav={it.id}
                    title={it.label}
                    onClick={() => onNavigate(it.id)}
                  >
                    <span className="nav-rail__indicator" aria-hidden />
                    <Icon name={it.icon} />
                    <span className="nav-rail__label">{it.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )
        })}
      </div>

      {foot && <div className="nav-rail__foot">{foot}</div>}
    </nav>
  )
}