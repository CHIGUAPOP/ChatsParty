import React from 'react'
import { api, AppConfig } from '../lib/api'
import { PRESET_SEEDS } from '../lib/theme'
import { Button, ButtonGroup, M3eField, Row, SettingsGroup, Slider, Switch } from '../components/ui'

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

  /**
   * 这一次启动实际用的是不是 GPU 渲染。
   *
   * 开关改了要重启才生效 —— 只看配置的话，用户点了没反应会以为坏了，
   * 所以把主进程那边的实情摆出来。
   */
  const [gpuNow, setGpuNow] = React.useState<boolean | null>(null)
  React.useEffect(() => {
    Promise.resolve(api.app?.diagnostics?.())
      .then((d) => setGpuNow(d?.gpu === true))
      .catch(() => setGpuNow(null))
  }, [])
  const gpuPending = config.general?.gpu === true && gpuNow === false

  const commitHex = (raw: string) => {
    const v = raw.trim()
    if (isHex(v)) patch({ theme: { seed: (v.startsWith('#') ? v : `#${v}`).toUpperCase() } })
    else if (v === '') patch({ theme: { seed: '' } })
  }

  return (
    <div className="section page-cols">
      <SettingsGroup icon="palette" title="主题">
        <div className="row">
          <div className="cp-swatch">
            <span className="cp-swatch__label">主题色</span>
            <input
              className="color-input"
              type="color"
              value={seed}
              onChange={(e) => patch({ theme: { seed: e.target.value.toUpperCase() } })}
            />
          </div>
          <M3eField style={{ maxWidth: 160 }}>
            <label slot="label" htmlFor="theme-hex">
              HEX
            </label>
            <input
              id="theme-hex"
              className="cp-field__control is-mono"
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
          </M3eField>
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

        <Row label="外观">
          <ButtonGroup
            label="外观模式"
            value={mode}
            onChange={(v) => patch({ theme: { mode: v === 'light' ? 'light' : 'dark' } })}
            options={[
              { value: 'dark', label: '深色' },
              { value: 'light', label: '浅色' },
            ]}
          />
        </Row>
      </SettingsGroup>

      <SettingsGroup icon="desktop" title="窗口">
        <Row label="点×收进托盘" hint="关掉就是直接退出">
          <Switch
            value={config.general?.closeToTray !== false}
            onChange={(v) => patch({ general: { closeToTray: v } })}
          />
        </Row>
      </SettingsGroup>

      <SettingsGroup icon="video" title="渲染">
        <Row label="GPU 加速渲染" hint="重启后生效">
          <Switch
            value={config.general?.gpu === true}
            onChange={(v) => patch({ general: { gpu: v } })}
          />
        </Row>
        {gpuPending && <div className="row__hint">已打开，重启应用后才会换成 GPU 渲染</div>}
      </SettingsGroup>

      <SettingsGroup icon="chat" title="弹幕呈现">
        <Row
          label="信息流样式"
          hint="普通弹幕用轻量行内排版，礼物 / 醒目留言 / 上舰用强调卡片；同步作用于主界面、弹幕浮窗和 OBS 叠加层，关闭时保持当前样式"
        >
          <Switch
            value={config.overlay?.feedStyle === true}
            onChange={(v) => patch({ overlay: { feedStyle: v } })}
          />
        </Row>
        <Row label="卡片透明度" hint="100% 为当前设计；越低卡片背景越透明，文字和头像不受影响">
          <div style={{ width: 220 }}>
            <Slider
              value={config.overlay?.cardOpacity ?? 100}
              min={20}
              max={100}
              step={5}
              onChange={(v) => patch({ overlay: { cardOpacity: v } })}
              suffix="%"
            />
          </div>
        </Row>
      </SettingsGroup>
    </div>
  )
}
