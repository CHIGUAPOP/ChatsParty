import React from 'react'
import { api } from '../lib/api'
import { Button, Icon, VolumeSlider } from './ui'
import VideoStage from './VideoStage'
import { useMusicPlayer } from '../lib/music-engine'

function fmt(sec: number) {
  const s = Math.max(0, Math.floor(Number(sec) || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * 简单音乐控制台。
 *
 * 「简单」是刻意的：完整的搜索、点歌、整张队列都在「点歌」页，
 * 而这一块是**在弹幕页顺手能按到**的那几个键 —— 暂停 / 下一首 / 清空 / 音量。
 * 主播大多数时候人在弹幕页，为了切一首歌专门跳走再跳回来，很打断节奏。
 *
 * 播放器本体不在这里（在 src/lib/music-engine.tsx 里常驻），
 * 所以这块只是遥控器：怎么切页面都不会影响正在放的那首。
 */
export default function MusicConsole({
  volume,
  onVolume,
  actions,
}: {
  /**
   * 音量。留空就用引擎那份「跟着当前条目走」的（在播视频时是视频音量、播歌时是歌的）——
   * 传了就按传的来。以前调用方一律传 `music.volume`，结果是播着视频拖它，
   * 视频一点没变（视频音量在 `video.volume` 上），看着像「音量控制失灵」。
   */
  volume?: number
  onVolume?: (v: number) => void
  /** 桌面浮窗的设置/× 两颗按钮：排在这个头部最右（主窗口不传） */
  actions?: React.ReactNode
}) {
  const {
    state,
    playing,
    position,
    duration,
    loading,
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
  } = useMusicPlayer()
  // 没传就跟着当前条目走：视频 → 视频音量，歌 → 歌的音量
  const vol = Number.isFinite(Number(volume)) ? Number(volume) : activeVolume
  const setVol = onVolume || setActiveVolume
  const muted = Boolean(video) && (Number.isFinite(Number(volume)) ? videoMuted : activeMuted)
  const toggleMute = () => (Number.isFinite(Number(volume)) ? setVideoMuted(!videoMuted) : setActiveMuted(!activeMuted))
  const cur = state.current
  // 只预告「下一首」，不预告两首：右侧栏高度是抢来的 —— 多摆一条歌名，
  // 观众榜就少一行。队列看全了去「点歌」页。
  const upcoming = state.items.slice(0, 1)

  /**
   * 队列里轮到 B 站视频：这一块**整个就是播放器**。
   *
   * 用户点名的：播放时只留画面和控件，其余全不要 —— 没有卡片头部（「B 站视频」
   * 那行字是废话，画面本身就是），没有视频标题、没有 UP 主、没有「待播 N」，
   * 也没有底下那条「下一个是谁」。那些信息在**点歌页**里看（那边是完整的
   * 播放面板 + 队列），而这里和浮窗只需要画面。
   *
   * 浮窗那两颗按钮（设置 / 静音 / 收回）例外 —— 它们是窗口的操作入口，
   * 去掉就没法收回浮窗了。所以它们浮在画面右上角，鼠标移上去才显形。
   */
  if (video) {
    return (
      <div className="vconsole">
        <VideoStage
          bare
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
        {actions && <div className="vconsole__actions">{actions}</div>}
      </div>
    )
  }

  return (
    <section className="side-card side-card--console">
      <header className="side-card__head">
        {/* 标题这一坨包进 .side-card__text：它吃掉剩余空间，三颗按钮自然靠右
            （早先少了占位元素，按钮全挤在左边，和别的浮窗不一致） */}
        <div className="side-card__text">
          <Icon name="music" size={16} />
          <span className="side-card__title">音乐控制台</span>
          {state.queued > 0 && <span className="side-card__badge">待播 {state.queued}</span>}
        </div>
        {actions}
      </header>

      <div className="side-card__body">
        <div className="mconsole__now">
          <div className="mconsole__cover">
            {cur?.picUrl ? <img src={cur.picUrl} alt="" /> : <Icon name="music" size={22} />}
          </div>
          <div className="mconsole__main">
            <div className="mconsole__title" title={cur?.name}>
              {cur ? cur.name : '没有在播的歌'}
            </div>
            <div className="mconsole__sub" title={cur?.artists}>
              {cur ? cur.artists : '等观众在弹幕里点，或去「点歌」页搜'}
            </div>
          </div>
        </div>

        <div className="mconsole__time">
          <span>{cur ? fmt(position) : '0:00'}</span>
          <span>{loading ? '取播放地址…' : cur ? cur.durationText || fmt(duration) : '0:00'}</span>
        </div>

        <div className="mconsole__ctrl">
          <Button variant="filled" small onClick={toggle} icon={playing ? 'stop' : 'play'} disabled={!cur}>
            {playing ? '暂停' : '播放'}
          </Button>
          <Button variant="outlined" small onClick={() => api.music.next()} icon="skip" disabled={!cur && state.items.length === 0}>
            下一首
          </Button>
          <Button
            variant="text"
            small
            onClick={() => api.music.clear()}
            icon="delete"
            disabled={state.items.length === 0}
          >
            清空
          </Button>
        </div>

        <div className="mconsole__vol">
          {/* 在播视频时这颗喇叭能一键静音（视频才有静音这一档），播歌时只是个图标 */}
          {video ? (
            <button
              type="button"
              className="icon-btn"
              onClick={toggleMute}
              title={muted ? '取消静音' : '静音'}
              aria-label={muted ? '取消静音' : '静音'}
            >
              <Icon name={muted || vol === 0 ? 'volMute' : 'vol'} size={16} />
            </button>
          ) : (
            <Icon name="voice" size={16} />
          )}
          <VolumeSlider className="mconsole__volslider" value={muted ? 0 : vol} onChange={setVol} />
        </div>

        {upcoming.length > 0 && (
          <div className="mconsole__queue">
            {upcoming.map((it, i) => (
              <div className="mconsole__qrow" key={`${it.id}-${it.at}`}>
                <span className="mconsole__qno">{i + 1}</span>
                <span className="mconsole__qname">{it.name}</span>
                <span className="mconsole__qmeta">{it.requester ? `${it.requester}点的` : it.artists}</span>
              </div>
            ))}
            {state.queued > upcoming.length && (
              <div className="mconsole__more">还有 {state.queued - upcoming.length} 首，去「点歌」页看全部</div>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
