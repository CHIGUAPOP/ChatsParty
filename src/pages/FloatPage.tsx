import React from 'react'
import { api, AppConfig, FloatPanel, FloatState } from '../lib/api'
import { Collapsible, Row, SettingsGroup, Slider, Switch } from '../components/ui'

interface Props {
  config: AppConfig
  patch: (p: Record<string, unknown>) => Promise<AppConfig>
  notify: (m: string, e?: boolean) => void
}

/**
 * 四个浮窗。和 electron/float.cjs 的 FLOAT_PANELS 逐字一致
 * （面板名是配置里的键，写错就开不出来）。
 */
const FLOAT_PANELS: { id: FloatPanel; label: string; desc: string; icon: string }[] = [
  { id: 'danmaku', label: '弹幕', desc: '正在滚的弹幕流水', icon: 'chat' },
  { id: 'viewers', label: '当前观众', desc: '在线观众与贡献榜', icon: 'users' },
  { id: 'gifts', label: '礼物 · 付费留言', desc: '收到的礼物和醒目留言', icon: 'gift' },
  { id: 'music', label: '音乐控制台', desc: '正在播的歌和音量', icon: 'music' },
]

/** 不透明度 0.2–1、缩放 50–200。写死了也要和 electron/float.cjs 的 clampPanel 对齐 */
const OPACITY_MIN = 20
const OPACITY_MAX = 100
const SCALE_MIN = 50
const SCALE_MAX = 200

/**
 * 桌面浮窗页。
 *
 * 以前这四个开关塞在弹幕页「发送设置」里 —— 发送设置是给弹幕用的，
 * 浮窗是画面输出的事，混在一起既不好找也不搭。
 * 现在它是「画面」组下的独立一页，常用的开关摆在明面上，
 * 透明度、字号这些平时不动的东西折起来。
 */
export default function FloatPage({ config, patch, notify }: Props) {
  const [floats, setFloats] = React.useState<FloatState | null>(null)

  React.useEffect(() => {
    // 用可选链兜底：主进程批次比渲染层旧时 api.float 整个是 undefined，
    // 直接 .state() 会同步抛出去，连 .catch 都接不住（那不是 rejected promise）
    try {
      api.float
        ?.state()
        .then(setFloats)
        .catch(() => {})
      return api.float?.onState?.(setFloats)
    } catch {
      return undefined
    }
  }, [])

  const opened = (p: FloatPanel) => Boolean(floats?.panels?.[p]?.opened)

  const openFloat = async (p: FloatPanel) => {
    const label = FLOAT_PANELS.find((x) => x.id === p)?.label || p
    try {
      const r = await api.float?.open(p)
      if (r?.ok) {
        notify(`${label}已弹出为浮窗：拖右上角的横杠挪位置`)
      } else {
        notify(r?.message || '打不开桌面浮窗', true)
      }
    } catch (e) {
      // 静默吞掉的话按钮点下去一点反应都没有 —— 这里必须说出声。
      notify(`打不开桌面浮窗：${(e as Error)?.message || '重启一下应用再试'}`, true)
    }
  }

  const closeFloat = async (p: FloatPanel) => {
    try {
      await api.float?.close(p)
    } catch {
      /* 收不回多半是主进程已经不在了 */
    }
  }

  const setPanel = async (p: FloatPanel, next: { opacity?: number; scale?: number; muted?: boolean }) => {
    try {
      await api.float?.set(p, next)
    } catch (e) {
      notify(`改不动浮窗：${(e as Error)?.message || '重启一下应用再试'}`, true)
    }
  }

  const alwaysOnTop = floats?.alwaysOnTop ?? config.float?.alwaysOnTop !== false

  return (
    <div className="section">
      <div className="page-cols">
        <SettingsGroup
          icon="panels"
          title="桌面浮窗"
          desc="把弹幕页里的几块单独弹成桌面小窗：可以拖到副屏上，也可以压在游戏画面上面。"
          wide
        >
          {FLOAT_PANELS.map((p) => (
            <Row key={p.id} label={p.label} hint={p.desc}>
              <Switch
                value={opened(p.id)}
                onChange={(v) => (v ? openFloat(p.id) : closeFloat(p.id))}
              />
            </Row>
          ))}
          <Row label="浮窗置顶" hint="压在全屏游戏上面，不被别的窗口盖住">
            <Switch value={alwaysOnTop} onChange={(v) => patch({ float: { alwaysOnTop: v } })} />
          </Row>
        </SettingsGroup>

        <SettingsGroup icon="info" title="怎么把一块弹成浮窗" wide>
          <div className="row__hint" style={{ lineHeight: 1.8 }}>
            弹幕页上每一块的右上角都有一条白色小横杠，点一下那一块就搬进桌面浮窗；
            浮窗开着的时候原位只留一颗「收回」小胶囊，点它就收回来。
            <br />
            两边永远只有一份 —— 弹出后主窗口里那块不再重复显示，收回后接着看。
          </div>
        </SettingsGroup>
      </div>

      <Collapsible
        icon="palette"
        title="每个浮窗的样子"
        desc="不透明度、字号、静音 —— 平时不动，需要的时候再展开"
      >
        {FLOAT_PANELS.map((p) => {
          const st = floats?.panels?.[p.id]
          const opacity = Math.round((st?.opacity ?? 0.95) * 100)
          const scale = st?.scale ?? 100
          return (
            <SettingsGroup key={p.id} icon={p.icon} title={p.label}>
              <Row label="不透明度" hint={`${opacity}% —— 背景还能透出后面的画面`}>
                <Slider
                  min={OPACITY_MIN}
                  max={OPACITY_MAX}
                  value={opacity}
                  suffix="%"
                  onCommit={(v) => setPanel(p.id, { opacity: v / 100 })}
                />
              </Row>
              <Row label="字号大小" hint={`${scale}% —— 整个窗口一起放大缩小`}>
                <Slider
                  min={SCALE_MIN}
                  max={SCALE_MAX}
                  value={scale}
                  suffix="%"
                  onCommit={(v) => setPanel(p.id, { scale: v })}
                />
              </Row>
              <Row label="静音" hint="这个浮窗不发声（弹幕浮窗本来就没声音）">
                <Switch
                  value={st?.muted === true}
                  onChange={(v) => setPanel(p.id, { muted: v })}
                />
              </Row>
            </SettingsGroup>
          )
        })}
      </Collapsible>
    </div>
  )
}