import React from 'react'
import { api, AppConfig, MusicAccount, MusicPlaylist, MusicSong } from '../lib/api'
import { Button, SettingsGroup, Chip, Icon, Row, SectionTitle, Select, Slider, Switch, TextField, useLiveSave } from '../components/ui'
import VideoStage from '../components/VideoStage'
import { useMusicPlayer } from '../lib/music-engine'
import { VideoInfo } from '../lib/api'

interface Props {
  config: AppConfig
  patch: (p: Record<string, unknown>) => Promise<AppConfig>
  notify: (m: string, e?: boolean) => void
}

const BR_OPTIONS = [
  { value: '128000', label: '标准 128k' },
  { value: '192000', label: '较高 192k' },
  { value: '320000', label: '极高 320k' },
]

/**
 * B 站视频清晰度（qn 码）。
 *
 * 跟 electron/bilibili/video.cjs 的 QUALITY_OPTIONS 是**镜像**，改一边要改另一边
 * （smoke 有断言盯着）。选哪一档不代表一定能拿到：服务端按视频本身有的清晰度
 * 和当前身份夹一次（实测这条老接口大多只给 360P / 720P），
 * 所以界面上另外显示「实际拿到多少」。
 */
const QUALITY_OPTIONS = [
  { value: '16', label: '360P' },
  { value: '32', label: '480P' },
  { value: '64', label: '720P' },
  { value: '74', label: '720P60' },
  { value: '80', label: '1080P' },
  { value: '116', label: '1080P60' },
  { value: '120', label: '4K' },
]

/** qn → 「720P」。认不出就空串（界面上不显示） */
function qualityText(qn?: number) {
  return QUALITY_OPTIONS.find((o) => o.value === String(qn || 0))?.label || ''
}

/** 逗号 / 顿号 / 换行分隔的一串触发词 → 数组（与 electron/store.cjs 的清洗规则一致） */
function splitList(s: string): string[] {
  return String(s || '')
    .split(/[,，、\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
}

/**
 * 播放器和「当前这首的 id」放在组件外面：
 * 切到别的页面时 MusicPage 会被卸载，如果跟着组件走，切回来就会从头重播一遍。
 * 放外面则真正做到「切页面不影响听歌」，播完的回调也还在。
 */
/**
 * 这一页现在只是**遥控器**：界面上显示的一切都由常驻的播放引擎给了
 * （见 src/lib/music-engine.tsx）。
 *
 * 播放器本体曾经住在这里，后果是切到别的页面组件就被卸载，
 * 订阅一摘、effect 一停，歌放完也没人接着放下一首 —— 必须切回点歌页才继续。
 * 那套逻辑整体搬走之后，这一页怎么切都不影响听歌了。
 */
export default function MusicPage({ config, patch, notify }: Props) {
  const m = config.music
  const player = useMusicPlayer()
  const {
    state,
    playing,
    position,
    duration,
    loading: loadingUrl,
    lrc,
    lrcIndex,
    toggle,
    video,
    videoPlaying,
    videoElapsed,
    videoDuration,
    videoBuffering,
    videoReady,
    videoError,
    videoElsewhere,
    videoAttach,
    videoVolume,
    videoMuted,
    setVideoVolume,
    setVideoMuted,
    activeVolume,
    activeMuted,
    setActiveVolume,
    setActiveMuted,
    videoSeekTo,
  } = player
  // B 站视频点播：粘 BV 号或视频链接，先查出来再入队
  const [bvText, setBvText] = React.useState('')
  const [bvInfo, setBvInfo] = React.useState<VideoInfo | null>(null)
  const [bvBusy, setBvBusy] = React.useState(false)
  const [keyword, setKeyword] = React.useState('')
  const [results, setResults] = React.useState<MusicSong[]>([])
  const [searching, setSearching] = React.useState(false)
  const [acct, setAcct] = React.useState<MusicAccount | null>(null)
  const [acctChecking, setAcctChecking] = React.useState(false)

  // 触发词和 Cookie 都是边打边存：停手 600ms 自动落盘，失焦再补一次。
  // 以前要打回车才生效，粘完 Cookie 顺手点别处就白填了。
  const cmd = useLiveSave((m.commands || []).join('、'), (v) =>
    patch({ music: { commands: splitList(v) } }),
  )
  const cookie = useLiveSave(m.cookie || '', (v) => patch({ music: { cookie: v } }))

  const search = async () => {
    const kw = keyword.trim()
    if (!kw) return
    setSearching(true)
    try {
      const r = await api.music.search(kw, 10)
      setResults(r || [])
      if (!r?.length) notify('没搜到，换个关键词试试')
    } catch (e: any) {
      notify(String(e?.message || e), true)
    } finally {
      setSearching(false)
    }
  }

  const enqueue = async (song: MusicSong) => {
    const r = await api.music.enqueue(song, '主播')
    if (r.ok) notify(`已加入点歌队列（第 ${r.position} 位）`)
    else notify(r.reason === 'full' ? '歌单满了，先放完几首' : '加入失败', true)
  }
  /* ---------------- 我的歌单 ---------------- */
  const [playlists, setPlaylists] = React.useState<MusicPlaylist[]>([])
  const [plLoading, setPlLoading] = React.useState(false)
  const [plError, setPlError] = React.useState('')
  const [plDetail, setPlDetail] = React.useState<{ id: number; name: string; total: number } | null>(null)
  const [plTracks, setPlTracks] = React.useState<MusicSong[]>([])
  const [plTracksLoading, setPlTracksLoading] = React.useState(false)
  const [plBusy, setPlBusy] = React.useState(false)
  const [plPage, setPlPage] = React.useState(1)

  /** 队列里这一条是谁放的。歌单条目记的是歌单名，不加「点的」 */
  const whoOf = (it: { requester?: string; source?: string }) =>
    !it.requester ? '' : it.source === 'playlist' ? ` · 歌单「${it.requester}」` : ` · ${it.requester}点的`

  const loadPlaylists = async () => {
    setPlLoading(true)
    setPlError('')
    try {
      const r = await api.music.playlists()
      if (!r.ok) {
        setPlaylists([])
        setPlError(r.message || '读取歌单失败')
        return
      }
      setPlaylists(r.playlists || [])
    } catch (e: any) {
      setPlError(String(e?.message || e))
    } finally {
      setPlLoading(false)
    }
  }

  /** 一页显示多少首。整单一次拉回来（接口的偏移参数实测不生效），翻页在本地切 */
  const PL_PAGE_SIZE = 20
  /** 一次最多拉多少首 —— 接口上限 500，再多拉不到 */
  const PL_FETCH = 500

  const openPlaylist = async (p: MusicPlaylist) => {
    // 再点一次已经展开的那个歌单 = 收起
    if (plDetail?.id === p.id) {
      setPlDetail(null)
      setPlTracks([])
      setPlPage(1)
      return
    }
    setPlTracksLoading(true)
    try {
      const r = await api.music.playlistTracks(p.id, PL_FETCH)
      if (!r.ok || !r.playlist) {
        notify(r.message || '这个歌单读取失败', true)
        return
      }
      setPlDetail({ id: r.playlist.id, name: r.playlist.name, total: r.playlist.total })
      setPlTracks(r.tracks || [])
      setPlPage(1)
    } catch (e: any) {
      notify(String(e?.message || e), true)
    } finally {
      setPlTracksLoading(false)
    }
  }

  /** 收起曲目列表 */
  const closePlaylist = () => {
    setPlDetail(null)
    setPlTracks([])
    setPlPage(1)
  }

  const plPageCount = Math.max(1, Math.ceil(plTracks.length / PL_PAGE_SIZE))
  const plPageTracks = plTracks.slice((plPage - 1) * PL_PAGE_SIZE, plPage * PL_PAGE_SIZE)

  /**
   * now = 立刻播（清空队列并从第一首开始）；否则追加到队列末尾。
   * shuffle = 打乱整单：先把整单拉回来洗牌，再放前 maxEnqueue 首进队列。
   */
  const playPlaylist = async (p: MusicPlaylist, now: boolean, shuffle = false) => {
    setPlBusy(true)
    try {
      const r = await api.music.enqueuePlaylist(p.id, { replace: now, playNow: now, shuffle })
      if (r.ok) {
        const how = shuffle ? '随机播放' : now ? '开始播放' : '已加入队列'
        notify(`${how}歌单「${p.name}」（${r.added} 首）`)
      } else notify(r.message || '加入失败', true)
    } catch (e: any) {
      notify(String(e?.message || e), true)
    } finally {
      setPlBusy(false)
    }
  }

  React.useEffect(() => {
    loadPlaylists()
  }, [])

  const lookupVideo = async () => {
    const t = bvText.trim()
    if (!t) return
    setBvBusy(true)
    setBvInfo(null)
    try {
      const v = await api.music.videoInfo(t)
      setBvInfo(v)
    } catch (e: any) {
      notify(String(e?.message || e), true)
    } finally {
      setBvBusy(false)
    }
  }

  const enqueueVideo = async () => {
    if (!bvInfo) return
    const r = await api.music.enqueueVideo(bvInfo, '主播')
    if (r.ok) {
      notify(`已加入播放队列（第 ${r.position} 位）`)
      setBvText('')
      setBvInfo(null)
    } else notify(r.reason === 'full' ? '队列满了，先放完几个' : '加入失败', true)
  }

  const runCheck = async () => {
    try {
      const r = await api.music.check()
      const who = r.account?.loggedIn ? `（已登录 ${r.account.nickname}${r.account.vip ? ' · 会员' : ''}）` : ''
      notify(`网易云接口正常：${r.song.name}${who}（${r.latency}ms）`)
    } catch (e: any) {
      notify(String(e?.message || e), true)
    }
  }

  /**
   * 网页登录：开一个窗口让用户直接登 music.163.com，
   * 登录成功主进程会把 Cookie 存好并推事件回来，这里只负责把结果摆出来。
   */
  const [loginWaiting, setLoginWaiting] = React.useState(false)
  React.useEffect(() => api.music.onLogin((r) => {
    setLoginWaiting(false)
    if (!r.ok) {
      // 用户在登录窗口里自己关掉了：不是失败，别用报错样式吓人
      if (r.cancelled) {
        notify('已取消登录')
        return
      }
      notify(r.message || '登录没成功，再试一次', true)
      return
    }
    // Cookie 输入框跟着配置走：主进程存好之后 m.cookie 变了，框里会自动显示出来
    notify(r.nickname ? `已登录 ${r.nickname}${r.vip ? ' · 会员' : ''}，Cookie 已保存` : '登录成功，Cookie 已保存')
    // 立刻用新 Cookie 查一次，界面上的登录状态马上就对
    api.music.account().then(setAcct).catch(() => {})
    // 登录了才看得到歌单，顺手拉一次
    loadPlaylists()
  }), [notify])

  const startWebLogin = async () => {
    setLoginWaiting(true)
    try {
      const r = await api.music.login()
      if (!r.ok) {
        setLoginWaiting(false)
        notify(r.message || '打不开登录窗口', true)
      }
    } catch (e: any) {
      setLoginWaiting(false)
      notify(String(e?.message || e), true)
    }
  }

  /* 专门用来查「我这把 Cookie 到底还算不算登录」 */
  const checkingLogin = React.useRef(false)
  const checkLogin = async () => {
    if (checkingLogin.current) return
    checkingLogin.current = true
    setAcctChecking(true)
    try {
      // 输入框可能还聚焦着、防抖还没到点：先让它落盘，否则「粘贴完直接点检测」查的还是旧 Cookie
      cookie.onBlur()
      const typed = cookie.value.trim()
      const r = await api.music.account()
      setAcct(r)
      if (!r.loggedIn) notify(typed ? 'Cookie 没被认出来，可能已失效或被登出' : '当前是匿名身份，会员歌曲点不了', true)
      else loadPlaylists()
    } catch (e: any) {
      notify(String(e?.message || e), true)
    } finally {
      setAcctChecking(false)
      checkingLogin.current = false
    }
  }

  const fmt = (s: number) => {
    if (!Number.isFinite(s) || s < 0) s = 0
    return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
  }

  const cur = state.current

  return (
    <div className="music-page">
      <div className="music-cols">
        <div className="music-cols__main">
          <SettingsGroup icon="play" title="正在播放" desc={cur ? (cur.source === 'playlist' ? `来自歌单「${cur.requester || '歌单'}」` : `${cur.requester || '主播'}点的`) : '队列空着的时候这里是空的'}>
        <div className="music-now">
          {!video && (
            <div className="music-now__cover">
              {cur?.picUrl ? <img src={cur.picUrl} alt="" /> : <Icon name="music" size={36} />}
            </div>
          )}
          <div className="music-now__main">
            <div className="music-now__title">
              {video ? video.title : cur ? cur.name : '没有在播的歌'}
              {/* 选了 1080P 也可能被 B 站夹成 720P —— 显示实际拿到的那档，别让人以为生效了 */}
              {video && qualityText(state.streamQuality) && (
                <Chip variant="gift">{`实际 ${qualityText(state.streamQuality)}`}</Chip>
              )}
            </div>
            <div className="music-now__sub">
              {video ? (video.up ? `UP：${video.up}` : 'B 站视频') : cur ? cur.artists : '搜一首，或者等观众在弹幕里点'}
            </div>
            <div className="music-now__ctrl">
              <Button variant="filled" small onClick={toggle} icon={playing ? 'stop' : 'play'}>
                {playing ? '暂停' : '播放'}
              </Button>
              <Button variant="outlined" small onClick={() => api.music.next()} icon="skip">
                下一首
              </Button>
              <span className="music-now__time">
                {video ? `${fmt(videoElapsed)} / ${fmt(video.duration)}` : `${fmt(position)} / ${cur ? cur.durationText || fmt(duration) : '0:00'}`}
              </span>
              {!video && loadingUrl && <span className="music-now__tip">取播放地址…</span>}
            </div>
          </div>
        </div>

        {/* 轮到 B 站视频时把画面摆出来（和弹幕功能区那块是同一个组件） */}
        {video && (
          <div className="music-video">
            <VideoStage
              bvid={video.bvid}
              pic={video.pic}
              playing={videoPlaying}
              elapsed={videoElapsed}
              duration={videoDuration || video.duration}
              buffering={videoBuffering}
              ready={videoReady}
              error={videoError}
              elsewhere={videoElsewhere}
              videoAttach={videoAttach}
              volume={videoVolume}
              muted={videoMuted}
              onVolume={setVideoVolume}
              onMuted={setVideoMuted}
              onToggle={toggle}
              onNext={() => api.music.next()}
              onSeek={videoSeekTo}
            />
          </div>
        )}

        {/*
          音量跟着当前条目走：在播 B 站视频时这里是**视频音量**（以前写死 music.volume，
          播着视频拖它却一点没变化 —— 视频的音量在 video.volume 上）。
        */}
        <div className="music-now__vol">
          {video ? (
            <button
              type="button"
              className="icon-btn"
              onClick={() => setVideoMuted(!videoMuted)}
              title={videoMuted ? '取消静音' : '静音'}
              aria-label={videoMuted ? '取消静音' : '静音'}
            >
              <Icon name={videoMuted ? 'volMute' : 'vol'} size={18} />
            </button>
          ) : (
            <Icon name="voice" size={18} />
          )}
          <div style={{ width: 220 }}>
            <Slider
              value={video && videoMuted ? 0 : activeVolume}
              min={0}
              max={1}
              step={0.05}
              onChange={setActiveVolume}
            />
          </div>
          <span className="music-now__volval">
            {Math.round((video && videoMuted ? 0 : activeVolume) * 100)}%
            {video ? '（视频）' : ''}
          </span>
        </div>

        {lrc.length > 0 && (
          <div className="music-lyric">
            {lrc.slice(Math.max(0, lrcIndex - 2), lrcIndex + 6).map((l, i) => {
              const realIndex = Math.max(0, lrcIndex - 2) + i
              return (
                <div key={realIndex} className={`music-lyric__line${realIndex === lrcIndex ? ' is-active' : ''}`}>
                  {l.text}
                </div>
              )
            })}
          </div>
        )}
      </SettingsGroup>

          <SettingsGroup icon="search" title="点歌" desc="主播自己搜，或者让观众在弹幕里发「点歌 歌名」">
        <div className="row">
          <div className="music-search">
            <input
              className="field__input"
              placeholder="歌名 / 歌手，例如：晴天 周杰伦"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !(e.nativeEvent as any).isComposing) search()
              }}
            />
            <Button onClick={search} disabled={searching || !keyword.trim()} icon="search">
              搜索
            </Button>
          </div>
        </div>

        {results.length > 0 && (
          <div className="music-results">
            {results.map((s) => (
              <div key={s.id} className="music-result">
                <div className="music-result__main">
                  <span className="music-result__name">{s.name}</span>
                  {s.alias && <span className="music-result__alias">{s.alias}</span>}
                  <span className="music-result__meta">
                    {s.artists}
                    {s.album ? ` · ${s.album}` : ''}
                  </span>
                </div>
                <span className="music-result__dur">{s.durationText}</span>
                {!s.playable && <Chip variant="guard">版权受限</Chip>}
                <Button variant="outlined" small onClick={() => enqueue(s)} icon="add" disabled={!s.playable}>
                  点歌
                </Button>
              </div>
            ))}
          </div>
        )}
      </SettingsGroup>

      <SettingsGroup
        icon="music" title="我的歌单"
        desc="放你自己的歌单。观众点的歌会插在它前面，播完再回到歌单"
        actions={
          <Button variant="text" small onClick={loadPlaylists} disabled={plLoading} icon="refresh">
            {plLoading ? '读取中…' : '刷新'}
          </Button>
        }
      >
        {plError && <div className="tip">{plError}</div>}

        {!plError && playlists.length === 0 && !plLoading && (
          <div className="empty-state" style={{ padding: 18 }}>
            还没有歌单 —— 先在下面的「点歌设置」里登录网易云，再点右上角刷新
          </div>
        )}

        {playlists.length > 0 && (
          <div className="music-results">
            {playlists.map((p) => (
              <div key={p.id} className="music-result music-result--playlist">
                <div className="music-result__main">
                  <span className="music-result__name">{p.name}</span>
                  {p.specialType === 5 && <Chip variant="gift">我喜欢的音乐</Chip>}
                  <span className="music-result__meta">{p.trackCount} 首</span>
                </div>
                <div className="music-result__actions">
                  <Button variant="outlined" small onClick={() => openPlaylist(p)} disabled={plTracksLoading} icon="music">
                    {plDetail?.id === p.id ? '收起' : '看曲目'}
                  </Button>
                  <Button variant="outlined" small onClick={() => playPlaylist(p, false)} disabled={plBusy} icon="add">
                    加入队列
                  </Button>
                  <Button variant="filled" small onClick={() => playPlaylist(p, true)} disabled={plBusy} icon="play">
                    播放
                  </Button>
                  <Button variant="tonal" small onClick={() => playPlaylist(p, true, true)} disabled={plBusy} icon="shuffle">
                    随机播放
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {plDetail && (
          <>
            <div className="row" style={{ alignItems: 'center', justifyContent: 'space-between', marginTop: 8 }}>
              <SectionTitle>{`「${plDetail.name}」的曲目`}</SectionTitle>
              <Button variant="text" small onClick={closePlaylist}>
                收起
              </Button>
            </div>
            <div className="tip" style={{ marginBottom: 6 }}>
              {plTracks.length < plDetail.total
                ? `共 ${plDetail.total} 首，接口一次最多给 ${plTracks.length} 首 —— 下面是前 ${plTracks.length} 首`
                : `共 ${plTracks.length} 首`}
            </div>
            <div className="music-results">
              {plPageTracks.map((s) => (
                <div key={s.id} className="music-result">
                  <div className="music-result__main">
                    <span className="music-result__name">{s.name}</span>
                    {s.alias && <span className="music-result__alias">{s.alias}</span>}
                    <span className="music-result__meta">
                      {s.artists}
                      {s.album ? ` · ${s.album}` : ''}
                    </span>
                  </div>
                  <span className="music-result__dur">{s.durationText}</span>
                  {!s.playable && <Chip variant="guard">版权受限</Chip>}
                  <Button variant="outlined" small onClick={() => enqueue(s)} icon="add" disabled={!s.playable}>
                    点歌
                  </Button>
                </div>
              ))}
            </div>
            {plPageCount > 1 && (
              <div className="row" style={{ alignItems: 'center', justifyContent: 'space-between', marginTop: 10 }}>
                <Button variant="text" small disabled={plPage <= 1} onClick={() => setPlPage((n) => Math.max(1, n - 1))}>
                  上一页
                </Button>
                <span className="music-result__meta">{`第 ${plPage} / ${plPageCount} 页 · 共 ${plTracks.length} 首`}</span>
                <Button variant="text" small disabled={plPage >= plPageCount} onClick={() => setPlPage((n) => Math.min(plPageCount, n + 1))}>
                  下一页
                </Button>
              </div>
            )}
          </>
        )}

        <div className="tip" style={{ marginTop: 10 }}>
          歌单里的歌和你搜出来点的歌走同一条队列：观众点的歌排在歌单前面，歌单不会把观众的名额挤掉。
          一次最多放 {m.playlist?.maxEnqueue ?? 50} 首进队列。
        </div>
      </SettingsGroup>

      <SettingsGroup icon="video" title="点 B 站视频" desc="粘 BV 号或视频链接，和点歌共用同一条队列；观众也能在弹幕里发「点歌 BV号」">
        <div className="row">
          <div className="music-search">
            <input
              className="field__input"
              placeholder="BV号 或 https://www.bilibili.com/video/BV…"
              value={bvText}
              onChange={(e) => setBvText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !(e.nativeEvent as any).isComposing) lookupVideo()
              }}
            />
            <Button onClick={lookupVideo} disabled={bvBusy || !bvText.trim()} icon="search">
              {bvBusy ? '查询中…' : '查询'}
            </Button>
          </div>
        </div>

        {bvInfo && (
          <div className="music-result">
            <div className="music-result__main">
              <span className="music-result__name">{bvInfo.title}</span>
              <span className="music-result__meta">{bvInfo.up ? `UP：${bvInfo.up} · ` : ''}B 站视频</span>
            </div>
            <span className="music-result__dur">{bvInfo.durationText}</span>
            <Button variant="outlined" small onClick={enqueueVideo} icon="add">
              加入队列
            </Button>
          </div>
        )}

        <div className="tip" style={{ marginTop: 10 }}>
          视频画面直接播 B 站给的整条流 —— 暂停、进度、音量都是真控件。清晰度在下面的「点歌设置」里选，
          实际能拿到哪一档由 B 站决定（这条老接口多数视频只给到 720P），正在播放的卡片上会写明实际那档。
          会员 / 充电专属的视频拿不到地址，会提示并自动跳下一首。
        </div>
      </SettingsGroup>

        </div>
        <div className="music-cols__side">
      <SettingsGroup icon="layers" title={`待播队列（${state.queued}）`} desc="观众点的和主播点的都在这里，按顺序播">
        {state.items.length === 0 ? (
          <div className="empty-state" style={{ padding: 18 }}>
            还没有人点歌
          </div>
        ) : (
          <div className="music-results">
            {/* key 用 qid：同一条被点两次时 kind+id+at 可能撞上，React 会当成同一行 */}
            {state.items.map((it, i) => (
              <div key={it.qid ? `q${it.qid}` : `${it.kind || 'song'}-${it.id}-${it.at}`} className="music-result">
                <span className="music-result__no">{i + 1}</span>
                <div className="music-result__main">
                  <span className="music-result__name">{it.name}</span>
                  {it.kind === 'video' && <Chip variant="gift">B 站视频</Chip>}
                  <span className="music-result__meta">
                    {it.artists}
                    {whoOf(it)}
                  </span>
                </div>
                <span className="music-result__dur">{it.durationText}</span>
                <button type="button" className="icon-btn" title="移除" onClick={() => api.music.remove(i)}>
                  <Icon name="delete" size={18} />
                </button>
              </div>
            ))}
            <div className="row">
              <Button variant="text" small onClick={() => api.music.clear()} icon="delete">
                清空队列
              </Button>
            </div>
          </div>
        )}
      </SettingsGroup>

      <SettingsGroup icon="settings" title="点歌设置" desc="接口是自己写的，不走第三方服务，也不需要登录">
        <Row label="开启弹幕点歌" hint="关掉之后观众发「点歌」不再响应">
          <Switch value={m.enabled} onChange={(v) => patch({ music: { enabled: v } })} />
        </Row>
        <Row label="自动播放" hint="有人点歌就立刻开播；关掉则只进队列，等你点播放">
          <Switch value={m.autoPlay} onChange={(v) => patch({ music: { autoPlay: v } })} />
        </Row>
        <Row label="点歌时念一句" hint="用 TTS 播报「谁点了什么歌」">
          <Switch value={m.announce} onChange={(v) => patch({ music: { announce: v } })} />
        </Row>
        <Row label="弹幕里回执" hint="点歌成功后在直播间发一条确认弹幕">
          <Switch value={m.replyInChat} onChange={(v) => patch({ music: { replyInChat: v } })} />
        </Row>
        <Row label="音质" hint="匿名身份通常能拿到 320k；换更高需要填 Cookie">
          <div style={{ width: 150 }}>
            <Select label="音质" value={String(m.br)} onChange={(v) => patch({ music: { br: Number(v) } })} options={BR_OPTIONS} />
          </div>
        </Row>
        <Row
          label="视频清晰度"
          hint="点歌里点的 B 站视频按这一档取；拿不到就自动落到最接近的一档（正在播放的会当场换，进度接着走）"
        >
          <div style={{ width: 150 }}>
            <Select
              label="视频清晰度"
              value={String(config.video?.quality ?? 64)}
              onChange={(v) => patch({ video: { quality: Number(v) } })}
              options={QUALITY_OPTIONS}
            />
          </div>
        </Row>
        <Row label="队列上限" hint="防止一个人把歌单刷满">
          <div style={{ width: 150 }}>
            <Select
              label="队列上限"
              value={String(m.maxQueue)}
              onChange={(v) => patch({ music: { maxQueue: Number(v) } })}
              options={[10, 20, 30, 50].map((n) => ({ value: String(n), label: `${n} 首` }))}
            />
          </div>
        </Row>
        <Row label="每人点歌间隔" hint="同一个观众多久才能再点一首">
          <div style={{ width: 150 }}>
            <Select
              label="间隔"
              value={String(m.perUserCooldownMs)}
              onChange={(v) => patch({ music: { perUserCooldownMs: Number(v) } })}
              options={[
                { value: '10000', label: '10 秒' },
                { value: '30000', label: '30 秒' },
                { value: '60000', label: '1 分钟' },
                { value: '300000', label: '5 分钟' },
              ]}
            />
          </div>
        </Row>
        <Row label="触发词" hint="逗号或顿号分隔，观众发「这些词 + 歌名」就能点歌">
          <div style={{ width: 220 }}>
            <TextField
              label="触发词"
              value={cmd.value}
              onChange={cmd.onChange}
              onBlur={cmd.onBlur}
            />
          </div>
        </Row>

        <SectionTitle>网易云 Cookie（可选）</SectionTitle>
        <div className="card__desc" style={{ marginBottom: 8 }}>
          留空也能正常点歌，但会员歌曲和更高音质点不了 —— 这两样需要登录身份。
          填 music.163.com 的 <b>MUSIC_U</b> 这一条就够了（在 Cookie-Editor 里找它，或整段粘进来也行），
          其余如 NMTID、os 都是统计用的，可以不管。改完点一下「检测登录」确认有没有认出来。
          会员歌曲拿不到时另一个常见原因是这首歌要单独付费买专辑，跟有没有会员无关 —— 换一版原唱试试。
        </div>
        <TextField
          label="Cookie"
          value={cookie.value}
          onChange={cookie.onChange}
          onBlur={cookie.onBlur}
          mono
        />
        {acct && (
          <div className="row" style={{ marginTop: 6 }}>
            {acct.loggedIn ? (
              <Chip variant="ok">
                已登录 {acct.nickname}
                {acct.vip ? ' · 会员' : ' · 未开通会员'}
              </Chip>
            ) : (
              <Chip variant="guard">{m.cookie ? 'Cookie 没被认出来，重新取一次' : '匿名身份'}</Chip>
            )}
          </div>
        )}
        <div className="row">
          <Button variant="outlined" small onClick={checkLogin} disabled={acctChecking}>
            {acctChecking ? '检测中…' : '检测登录'}
          </Button>
          <Button variant="outlined" small onClick={runCheck} icon="refresh">
            测试接口
          </Button>
        </div>

        <div className="tip" style={{ marginTop: 12 }}>
          <b>不想手动填？点下面的按钮，直接开一个窗口登录网易云官网</b> —— 扫码、手机号、账号密码都行，
          登录成功会自动把 Cookie 取回来存好，不用再复制粘贴。
          {loginWaiting && (
            <div style={{ marginTop: 6 }}>
              <Chip variant="gift">等待登录中… 在刚打开的窗口里登录，成功后这个窗口会自动关掉</Chip>
            </div>
          )}
        </div>
        <div className="row" style={{ marginTop: 8 }}>
          <Button variant="tonal" small onClick={startWebLogin} disabled={loginWaiting} icon="plug">
            {loginWaiting ? '等待登录中…' : '登录网易云（自动取 Cookie）'}
          </Button>
          {loginWaiting && (
            <Button variant="text" small onClick={() => api.music.loginCancel().then(() => setLoginWaiting(false))}>
              取消
            </Button>
          )}
        </div>
      </SettingsGroup>
        </div>
      </div>
    </div>
  )
}
