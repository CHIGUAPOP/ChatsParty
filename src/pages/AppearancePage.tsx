import React from 'react'
import { AppConfig } from '../lib/api'
import { PRESET_SEEDS } from '../lib/theme'
import { Button, Row, Select, SettingsGroup, Switch } from '../components/ui'

interface Props {
  config: AppConfig
  patch: (p: Record<string, unknown>) => Promise<AppConfig>
  notify: (m: string, e?: boolean) => void
}

export default function AppearancePage({ config, patch, notify }: Props) {
  const seed = config.theme?.seed || '#6750A4'
  const mode = config.theme?.mode || 'dark'
  // 直接拿 seed 当受控值的话，敲到 3 个字符时还不合法、不提交，React 会把刚敲的字回滚掉，
  // 看起来就是「输入框吞字符」。改成先记在本地，够 6 位或失焦时才提交
  const [hexDraft, setHexDraft] = React.useState(seed)
  const isHex = (v: string) => /^#?[0-9a-fA-F]{6}$/.test(v.trim())

  // 外部改了颜色（点了预设色、恢复了默认）要跟上；
  // 自己正在敲到一半（还不合法）时不能回灌，否则刚敲的字会被吞掉
  React.useEffect(() => {
    if (!isHex(hexDraft) || hexDraft.trim().toUpperCase() !== seed.toUpperCase()) setHexDraft(seed)
  }, [seed])

  const commitHex = (raw: string) => {
    const v = raw.trim()
    if (isHex(v)) patch({ theme: { seed: (v.startsWith('#') ? v : `#${v}`).toUpperCase() } })
    else if (v === '') patch({ theme: { seed: '' } })
  }

  return (
    <div className="section page-cols">
      <SettingsGroup
        icon="palette"
        title="主题色"
        desc="改一个颜色，整套 Material Design 3 配色会实时重新生成。"
      >
        <div className="row">
          <input
            className="color-input"
            type="color"
            value={seed}
            onChange={(e) => patch({ theme: { seed: e.target.value.toUpperCase() } })}
          />
          <div className="field is-floating" style={{ maxWidth: 160 }}>
            <input
              className="field__input mono"
              value={hexDraft}
              spellCheck={false}
              onChange={(e) => {
                const v = e.target.value.trim()
                setHexDraft(v)
                commitHex(v)
              }}
              onBlur={(e) => {
                // 没写完整就失焦，回滚成当前生效的颜色，别留个半截值在框里
                if (!/^#?[0-9a-fA-F]{6}$/.test(e.target.value.trim())) setHexDraft(seed)
              }}
            />
            <label className="field__label">HEX</label>
          </div>
          <Button
            variant="outlined"
            small
            onClick={() => {
              patch({ theme: { seed: '#6750A4' } })
              notify('已恢复默认配色')
            }}
          >
            重置
          </Button>
        </div>

        <div className="divider" />
        <div className="row__label" style={{ marginBottom: 8 }}>
          预设
        </div>
        <div className="swatch-row">
          {PRESET_SEEDS.map((c) => (
            <button
              key={c}
              className={`swatch${c.toLowerCase() === seed.toLowerCase() ? ' is-active' : ''}`}
              style={{ background: c }}
              onClick={() => patch({ theme: { seed: c } })}
              title={c}
            />
          ))}
        </div>
      </SettingsGroup>

      <SettingsGroup
        icon="layers"
        title="界面风格"
        desc="两套完整的视觉体系，不只是换个圆角：配色怎么用、阴影多重、按钮什么形状都不一样。浮窗和 OBS 叠加层会一起变。"
      >
        <Select
          label="风格"
          value={config.theme?.style === 'm2' ? 'm2' : 'm3'}
          onChange={(v) => patch({ theme: { style: v } })}
          options={[
            { value: 'm3', label: 'Material 3 · 大圆角、分层表面' },
            { value: 'm2', label: 'Material 2 · 方角、重阴影' },
          ]}
        />
        <div className="row__hint" style={{ marginTop: 10 }}>
          {config.theme?.style === 'm2'
            ? '当前：Material 2 —— 圆角收成 4px，卡片靠阴影分层，按钮是方角实心块。'
            : '当前：Material 3 —— 圆角分档、表面按色调分层，强调色用容器染色表达。'}
        </div>
        <Row label="深色模式" hint="关掉就是浅色；浮窗和叠加层跟着一起变">
          <Switch value={mode === 'dark'} onChange={(v) => patch({ theme: { mode: v ? 'dark' : 'light' } })} />
        </Row>
      </SettingsGroup>

      <SettingsGroup
        icon="desktop"
        title="窗口"
        desc="弹幕姬要一直挂着收弹幕、念弹幕、放点歌 —— 点×只是把窗口缩到任务栏，程序继续在后台跑。任务栏上的图标一直都在，鼠标移上去还有窗口缩略图，点一下就回来；要彻底退出，右键任务栏图标选「关闭窗口」。"
        wide
      >
        <Row label="点×缩到任务栏，后台继续运行" hint="关掉的话，点×就是真的退出">
          <Switch
            value={config.general?.closeToTray !== false}
            onChange={(v) => patch({ general: { closeToTray: v } })}
          />
        </Row>
        <div className="row__hint" style={{ marginTop: 10 }}>
          当前：{config.general?.closeToTray !== false ? '点×缩到任务栏' : '点×直接退出'}
        </div>
      </SettingsGroup>
    </div>
  )
}
