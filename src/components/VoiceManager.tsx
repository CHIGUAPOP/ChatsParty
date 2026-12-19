import React from 'react'
import { createPortal } from 'react-dom'
import { api, VoiceProfile } from '../lib/api'
import { Button, Icon, Switch } from './ui'

interface Props {
  open: boolean
  onClose: () => void
  /** 库里已注册的音色（页面那边一直盯着，改完立刻同步过来） */
  library: VoiceProfile[]
  /** 观众 uid -> 音色 id */
  bindings: Record<string, string>
  /** 当前全局默认嗓子：提供方和音色 id 都要对上才算 */
  tts?: { provider?: string; voice?: string }
  /** 各平台能用的型号（platform id -> 型号列表），给「这个音色用哪档型号」的选择器用 */
  modelsByPlatform?: Record<string, string[]>
  /** 全局统一指定的型号（platform id -> 型号），用来显示「跟着全局」时实际用的是哪一档 */
  globalModels?: Record<string, string>
  notify: (m: string, e?: boolean) => void
}

/** 库里的 platform 存的是平台 id，这里翻成人话 */
const SOURCE_LABEL: Record<string, string> = {
  mimo: '小米 MiMo',
  fish: 'Fish Audio',
  edge: 'Edge 朗读',
  openai: 'OpenAI',
  system: '系统语音',
}

type FilterKey = 'all' | 'used' | 'idle' | 'off' | 'random'

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'used', label: '有人用' },
  { key: 'idle', label: '没人用' },
  { key: 'off', label: '已停用' },
  { key: 'random', label: '随机音色' },
]

/** 首次发言自动分配的随机 MiMo 音色（打有 randomVoice 标记） */
const isRandomVoice = (v: VoiceProfile) => v.randomVoice === true

/**
 * 搜索用的文本：名字、音色 id、平台、模型、归属人一起找。
 * 主播记的是「平台 + 音色 id」，观众记的是「名字」，两边都能搜到才顺手。
 */
function haystack(v: VoiceProfile) {
  return [
    v.name,
    v.voice,
    v.platform,
    SOURCE_LABEL[v.platform] || '',
    v.model || '',
    v.ownerName || '',
    v.voiceHint || '',
    v.designPrompt || '',
    isRandomVoice(v) ? '随机音色' : '',
  ]
    .join(' ')
    .toLowerCase()
}

/**
 * 正在使用的音色的管理面板。
 *
 * 为什么单独做一个弹窗：这些音色平时不用管，真要管的时候（有人抱怨听着不对、
 * 想批量停用几个吃额度的、想给一串人解绑）一次要动好几个，逐条点太磨人。
 * 所以这里把「库」摊平成一张表：能搜、能多选、选中一批之后批量启停 / 解绑 / 删除。
 */
export default function VoiceManager({
  open,
  onClose,
  library,
  bindings,
  tts,
  modelsByPlatform,
  globalModels,
  notify,
}: Props) {
  const [q, setQ] = React.useState('')
  const [filter, setFilter] = React.useState<FilterKey>('all')
  const [picked, setPicked] = React.useState<string[]>([])
  const [busy, setBusy] = React.useState('')
  const [confirmBatch, setConfirmBatch] = React.useState(false)
  const [confirmDelete, setConfirmDelete] = React.useState('')
  const [renaming, setRenaming] = React.useState('')
  const [draftName, setDraftName] = React.useState('')
  /** 正在改型号的那一行（音色 id） */
  const [editingModel, setEditingModel] = React.useState('')

  // 每次打开都从头开始：上一次的搜索词和勾选留着只会让人以为漏选
  React.useEffect(() => {
    if (!open) return
    setQ('')
    setFilter('all')
    setPicked([])
    setBusy('')
    setConfirmBatch(false)
    setConfirmDelete('')
    setRenaming('')
    setEditingModel('')
  }, [open])

  // Esc 关掉。输入框里打字时也照关 —— 这面板不是表单，误触 Esc 不该丢东西
  React.useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  /** 每个音色被哪些人绑着 */
  const usersBy = React.useMemo(() => {
    const map = new Map<string, string[]>()
    for (const [uid, pid] of Object.entries(bindings || {})) {
      const list = map.get(pid)
      if (list) list.push(uid)
      else map.set(pid, [uid])
    }
    return map
  }, [bindings])

  const kw = q.trim().toLowerCase()
  const searched = React.useMemo(
    () => library.filter((v) => !kw || haystack(v).includes(kw)),
    [library, kw],
  )

  const counts = React.useMemo(() => {
    let used = 0
    let off = 0
    let random = 0
    for (const v of searched) {
      if ((usersBy.get(v.id) || []).length > 0) used++
      if (v.enabled === false) off++
      if (isRandomVoice(v)) random++
    }
    return { all: searched.length, used, idle: searched.length - used - off, off, random }
  }, [searched, usersBy])

  const filtered = React.useMemo(
    () =>
      searched.filter((v) => {
        const used = (usersBy.get(v.id) || []).length > 0
        if (filter === 'used') return used
        if (filter === 'idle') return !used && v.enabled !== false
        if (filter === 'off') return v.enabled === false
        if (filter === 'random') return isRandomVoice(v)
        return true
      }),
    [searched, filter, usersBy],
  )

  // 库变了（刚才的操作、或者别人在另一头改了）就把已经不存在的勾去掉
  React.useEffect(() => {
    setPicked((cur) => {
      const alive = cur.filter((id) => library.some((v) => v.id === id))
      return alive.length === cur.length ? cur : alive
    })
  }, [library])

  const allPicked = filtered.length > 0 && filtered.every((v) => picked.includes(v.id))

  const toggleOne = (id: string) =>
    setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]))

  const toggleAll = () =>
    setPicked((cur) =>
      allPicked
        ? cur.filter((id) => !filtered.some((v) => v.id === id))
        : [...new Set([...cur, ...filtered.map((v) => v.id)])],
    )

  const isDefault = (v: VoiceProfile) =>
    tts?.provider === v.platform && String(tts?.voice || '') === String(v.voice || '')

  /** 批量动作统一走这里：出错要讲清楚是哪一步炸的，不能闷掉 */
  const run = async (tag: string, fn: () => Promise<void>) => {
    setBusy(tag)
    try {
      await fn()
    } catch (e: any) {
      notify(String(e?.message || e), true)
    } finally {
      setBusy('')
    }
  }

  const batchEnable = () =>
    run('enable', async () => {
      const ids = [...picked]
      for (const id of ids) await api.voices.save({ id, enabled: true })
      notify(`已启用 ${ids.length} 个音色`)
    })

  const batchDisable = () =>
    run('disable', async () => {
      const ids = [...picked]
      for (const id of ids) await api.voices.save({ id, enabled: false })
      notify(`已停用 ${ids.length} 个音色`)
    })

  const batchUnbind = () =>
    run('unbind', async () => {
      const uids: string[] = []
      for (const id of picked) uids.push(...(usersBy.get(id) || []))
      for (const uid of uids) await api.voices.unbind(uid)
      notify(
        uids.length
          ? `已解除 ${uids.length} 人的绑定（观众自己设计的音色会跟着删掉）`
          : '选中的音色没人用，没什么可解绑',
      )
    })

  const batchDelete = () => {
    // 删掉就找不回来了，所以要点两下：第一下只是把按钮变成「确认删除」
    if (!confirmBatch) {
      setConfirmBatch(true)
      return
    }
    const ids = [...picked]
    setConfirmBatch(false)
    run('delete', async () => {
      let freed = 0
      for (const id of ids) {
        freed += (usersBy.get(id) || []).length
        await api.voices.remove(id)
      }
      setPicked([])
      notify(`已删除 ${ids.length} 个音色${freed ? `，${freed} 人的绑定一并清掉` : ''}`)
    })
  }

  const removeOne = (v: VoiceProfile) => {
    if (confirmDelete !== v.id) {
      setConfirmDelete(v.id)
      return
    }
    setConfirmDelete('')
    run('delete', async () => {
      const n = (usersBy.get(v.id) || []).length
      await api.voices.remove(v.id)
      notify(n ? `已删除「${v.name}」，${n} 人的绑定一并清掉` : `已删除「${v.name}」`)
    })
  }

  const toggleEnabled = (v: VoiceProfile) =>
    run('toggle', async () => {
      await api.voices.save({ id: v.id, enabled: v.enabled === false })
    })

  const test = (v: VoiceProfile) =>
    run('test', async () => {
      const r = await api.voices.test({ profileId: v.id })
      notify(`「${v.name}」试听完成，耗时 ${r.latency} ms`)
    })

  const useAsDefault = (v: VoiceProfile) =>
    run('default', async () => {
      await api.voices.useAsDefault(v.id)
      notify(`默认音色已换成「${v.name}」`)
    })

  /** 这个平台有哪些型号可选 */
  const modelsOf = (platform: string) => modelsByPlatform?.[platform] || []

  /**
   * 这个音色实际会用哪一档型号。
   *
   * 跟主进程 profileCfg 一个口径：自己指定的 → 全局统一指定的 → 平台默认那档。
   * 界面上显示的就是这个值 —— 不然用户改了全局，这里还写着旧型号，看不出实际用哪档。
   */
  const effectiveModel = (v: VoiceProfile) => {
    const list = modelsOf(v.platform)
    return v.model || globalModels?.[v.platform] || list[0] || v.model || ''
  }

  const commitModel = async (v: VoiceProfile, value: string) => {
    setEditingModel('')
    const model = String(value || '').trim()
    if (String(v.model || '') === model) return
    try {
      await api.voices.save({ id: v.id, model })
      notify(model ? `「${v.name}」以后用 ${model} 念` : `「${v.name}」改回跟着全局走`)
    } catch (e: any) {
      notify(String(e?.message || e), true)
    }
  }

  const startRename = (v: VoiceProfile) => {
    setRenaming(v.id)
    setDraftName(v.name)
  }

  const commitRename = async (v: VoiceProfile) => {
    const name = draftName.trim()
    setRenaming('')
    if (!name || name === v.name) return
    try {
      await api.voices.save({ id: v.id, name })
      notify('已改名')
    } catch (e: any) {
      notify(String(e?.message || e), true)
    }
  }

  if (!open) return null

  // 挂到 body 上：页面容器带着入场动画的 transform，会把 fixed 定位的浮层困在页面那一格里，
  // 弹窗既盖不住顶栏也会被切掉底边。portal 之后它跟窗口对齐。
  return createPortal(
    <div className="vmodal" role="dialog" aria-modal="true" aria-label="正在使用的音色">
      <div className="vmodal__scrim" onClick={onClose} />
      <div className="vmodal__panel">
        <div className="vmodal__head">
          <div style={{ minWidth: 0 }}>
            <div className="vmodal__title">正在使用的音色</div>
            <div className="vmodal__hint">
              共 {library.length} 个 · {counts.used} 个有人用 · {counts.off} 个已停用
            </div>
          </div>
          <button className="vmodal__close" onClick={onClose} title="关闭" aria-label="关闭">
            <Icon name="close" size={18} />
          </button>
        </div>

        <div className="vmodal__toolbar">
          <div className="vmodal__search">
            <Icon name="search" size={16} />
            <input
              value={q}
              autoFocus
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜名字 / 音色 id / 平台 / 归属人"
              aria-label="搜索音色"
            />
            {q ? (
              <button onClick={() => setQ('')} title="清空" aria-label="清空搜索">
                <Icon name="close" size={14} />
              </button>
            ) : null}
          </div>
          <div className="vmodal__chips">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                className={`vmodal__chip${filter === f.key ? ' is-active' : ''}`}
                onClick={() => setFilter(f.key)}
              >
                {f.label}
                <span className="vmodal__chipnum">{counts[f.key]}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="vmodal__bulk">
          <label className="vmodal__pick">
            <input type="checkbox" checked={allPicked} onChange={toggleAll} aria-label="全选" />
            <span>
              已选 {picked.length} / {filtered.length}
            </span>
          </label>
          <div className="vmodal__bulkacts">
            <Button variant="text" small icon="check" disabled={!picked.length || !!busy} onClick={batchEnable}>
              批量启用
            </Button>
            <Button variant="text" small icon="stop" disabled={!picked.length || !!busy} onClick={batchDisable}>
              批量停用
            </Button>
            <Button variant="text" small icon="logout" disabled={!picked.length || !!busy} onClick={batchUnbind}>
              批量解绑
            </Button>
            <Button
              variant="text"
              small
              icon="delete"
              disabled={!picked.length || !!busy}
              onClick={batchDelete}
            >
              {confirmBatch ? `确认删除 ${picked.length} 个` : '批量删除'}
            </Button>
          </div>
        </div>

        <div className="vmodal__body">
          {filtered.length === 0 ? (
            <div className="vmodal__empty">
              {library.length === 0
                ? '还没有注册音色。回到页面上面搜一个平台音色，点「注册」加进来。'
                : '没有符合条件的音色。换个词，或者把筛选切回「全部」。'}
            </div>
          ) : (
            filtered.map((v) => {
              const users = usersBy.get(v.id) || []
              const off = v.enabled === false
              return (
                <div
                  key={v.id}
                  className={`vmodal__row${picked.includes(v.id) ? ' is-picked' : ''}${off ? ' is-off' : ''}`}
                >
                  <label className="vmodal__pick">
                    <input
                      type="checkbox"
                      checked={picked.includes(v.id)}
                      onChange={() => toggleOne(v.id)}
                      aria-label={`选择 ${v.name}`}
                    />
                  </label>
                  <div className="vmodal__main">
                    {renaming === v.id ? (
                      <input
                        className="vmodal__rename"
                        value={draftName}
                        autoFocus
                        onChange={(e) => setDraftName(e.target.value)}
                        onBlur={() => commitRename(v)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitRename(v)
                          if (e.key === 'Escape') setRenaming('')
                        }}
                        aria-label="改名"
                      />
                    ) : (
                      <div className="vmodal__name" title={v.name}>
                        <span className="vmodal__nametext">{v.name}</span>
                        {isRandomVoice(v) ? (
                          <span className="vmodal__tag is-random" title={v.designPrompt || '随机 MiMo 文字设计音色'}>
                            随机音色
                          </span>
                        ) : v.mimoMode === 'design' ? (
                          <span className="vmodal__tag">文字设计</span>
                        ) : null}
                        {isDefault(v) ? <span className="vmodal__tag is-default">默认</span> : null}
                      </div>
                    )}
                    <div className="vmodal__meta">
                      {SOURCE_LABEL[v.platform] || v.platform}
                      {v.voice ? ` · ${v.voice}` : ''}
                      {users.length ? ` · ${users.length} 人使用中` : ' · 没人用'}
                      {v.ownerName ? ` · 为 ${v.ownerName} 生成` : ''}
                    </div>
                    {modelsOf(v.platform).length > 0 ? (
                      editingModel === v.id ? (
                        <select
                          className="vmodal__model"
                          value={v.model || ''}
                          autoFocus
                          onChange={(e) => commitModel(v, e.target.value)}
                          onBlur={() => setEditingModel('')}
                          aria-label={`${v.name} 用的型号`}
                        >
                          <option value="">（跟着全局 / 平台默认）</option>
                          {modelsOf(v.platform).map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <button
                          className="vmodal__modelbtn"
                          onClick={() => setEditingModel(v.id)}
                          title="改这个音色用的型号"
                        >
                          型号 {effectiveModel(v) || '（没指定）'}
                          {v.model ? '' : ' · 跟全局'}
                        </button>
                      )
                    ) : null}
                  </div>
                  <div className="vmodal__acts">
                    <Switch value={!off} onChange={() => toggleEnabled(v)} />
                    <Button variant="text" small icon="edit" disabled={!!busy} onClick={() => startRename(v)}>
                      改名
                    </Button>
                    <Button variant="text" small icon="play" disabled={!!busy} onClick={() => test(v)}>
                      试听
                    </Button>
                    <Button
                      variant="text"
                      small
                      icon="check"
                      disabled={!!busy || isDefault(v)}
                      onClick={() => useAsDefault(v)}
                    >
                      {isDefault(v) ? '已是默认' : '设为默认'}
                    </Button>
                    <Button
                      variant="text"
                      small
                      icon="delete"
                      disabled={!!busy}
                      onClick={() => removeOne(v)}
                    >
                      {confirmDelete === v.id ? '确认删除' : '删除'}
                    </Button>
                  </div>
                </div>
              )
            })
          )}
        </div>

        <div className="vmodal__foot">
          <span className="row__hint">
            停用后观众搜不到；删除会连带清掉绑定。
          </span>
          <Button variant="tonal" small onClick={onClose}>
            关闭
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
