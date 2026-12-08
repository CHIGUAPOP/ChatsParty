import React from 'react'
import { api } from '../lib/api'
import { Chip, Icon, VolumeSlider } from './ui'
import VideoStage from './VideoStage'
import { useMusicPlayer } from '../lib/music-engine'
import { qualityText } from '../lib/quality'

function fmt(sec: number) {
  // 拿流之前 duration 是 NaN、音频还没解出时长时是 Infinity ——
  // 不挡一下就会在界面上印出「Infinity:NaN」
  const n = Number(sec)
  const s = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * 正在播放 —— 按「音乐播放器」的样子做。
 *
 * 为什么改：点歌页原来是一堆设置卡片，「正在播放」只是其中一张，
 * 封面 88px、按钮两个、进度只是一行文字 —— 像个状态栏，不像播放器。
 * 主播在直播里最常做的事就是「看现在放的是哪首、拖一下进度、按一下暂停」，
 * 所以这一块单独拎出来做成播放器：封面、进度条、上一首/播放/下一首、音量。
 *
 * 播放器本体不在这里（还在 src/lib/music-engine.tsx 里常驻），
 * 这一块只是遥控器 —— 切页面、关窗口都不影响正在放的那首。
 *
 * 音量走引擎给的 activeVolume / setActiveVolume：它自己知道当前播的是歌还是
 * B 站视频，播视频时改的是视频音量、播歌时改的是歌的音量。写死成配置里的
 * music.volume 就会出现「滑块动了、视频一点没变」的老毛病。
 */
export default function PlayerPanel({ onOpenPlaylist }: { onOpenPlaylist?: () => void }) {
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
    lrc,
    lrcIndex,
  } = useMusicPlayer()

  const cur = state.current
  const isVideo = Boolean(video)

  const title = isVideo ? video?.title || 'B 站视频' : cur ? cur.name : '没有在播的歌'
  const sub = isVideo
    ? video?.up
      ? `UP：${video.up}`
      : 'B 站视频'
    : cur
      ? cur.artists || '未知歌手'
      : '搜一首，或者等观众在弹幕里点'
  const from = cur
    ? cur.source === 'playlist'
      ? `来自歌单「${cur.requester || '歌单'}」`
      : `${cur.requester || '主播'}点的`
    : ''

  // 进度：歌用引擎给的 position/duration，视频用视频自己的时间轴
  const total = isVideo ? videoDuration || video?.duration || 0 : duration
  const now = isVideo ? videoElapsed : position
  const pct = total > 0 ? Math.min(100, Math.max(0, (now / total) * 100)) : 0

  // 播放 / 暂停：播视频时看视频自己的状态（原生 video 的 paused 反面）
  const isPlaying = isVideo ? videoPlaying : playing

  // 音量跟着当前条目走：引擎已经分好「播的是视频还是歌」
  const vol = activeMuted ? 0 : activeVolume
  const setVol = (v: number) => {
    setActiveMuted(false)
    setActiveVolume(v)
  }
  const toggleMute = () => setActiveMuted(!activeMuted)

  return (
    <div className="player">
      {/* 封面。轮到 B 站视频时这一块换成画面 —— 播放器本体在那儿 */}
      {!isVideo && (
        <div className="player__cover">
          {cur?.picUrl ? <img src={cur.picUrl} alt="" /> : <Icon name="music" size={44} />}
        </div>
      )}

      <div className="player__body">
        <div className="player__head">
          <div className="player__title">
            {title}
            {isVideo && <Chip variant="gift">B 站视频</Chip>}
            {/* 选了 1080P 也可能被 B 站夹回 720P —— 这里写的是实际拿到的那一档 */}
            {isVideo && state.streamQuality ? (
              <Chip variant="guard">{`实际 ${qualityText(state.streamQuality)}`}</Chip>
            ) : null}
          </div>
          <div className="player__sub">
            {sub}
            {from && <span className="player__from">{from}</span>}
          </div>
        </div>

        {video && (
          <div className="player__video">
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

        {/* 进度条：歌暂时不能拖（引擎只支持视频 seek），先做成能看的样子。
            视频的进度在画面自己的控件条里，这里就不重复画一条了。 */}
        {!isVideo && (
          <div className="player__bar">
            <div className="player__bar-track">
              <div className="player__bar-fill" style={{ width: `${pct}%` }} />
            </div>
            <div className="player__bar-time">
              <span>{fmt(now)}</span>
              <span>{fmt(total)}</span>
            </div>
          </div>
        )}

        <div className="player__ctrl">
          <button
            type="button"
            className="player__btn"
            onClick={() => api.music.prev()}
            title="上一首"
            aria-label="上一首"
          >
            <Icon name="prev" size={22} />
          </button>
          <button
            type="button"
            className="player__btn player__btn--main"
            onClick={toggle}
            title={isPlaying ? '暂停' : '播放'}
            aria-label={isPlaying ? '暂停' : '播放'}
          >
            <Icon name={isPlaying ? 'pause' : 'play'} size={26} />
          </button>
          <button
            type="button"
            className="player__btn"
            onClick={() => api.music.next()}
            title="下一首"
            aria-label="下一首"
          >
            <Icon name="skip" size={22} />
          </button>
          {/* 播放列表收在右侧抽屉里，入口放这儿：这是主播最常点的一个键 */}
          {onOpenPlaylist && (
            <button
              type="button"
              className="player__btn player__btn--mini player__btn--queue"
              onClick={onOpenPlaylist}
              title="播放列表"
              aria-label="播放列表"
            >
              <Icon name="playlist" size={20} />
              {state.queued > 0 && <span className="player__badge">{state.queued}</span>}
            </button>
          )}
          {loading && <span className="player__loading">取播放地址…</span>}

          <div className="player__vol">
            {/* 静音是给视频准备的（歌没有静音这一档），播歌时就不摆这个键 */}
            {isVideo && (
              <button
                type="button"
                className="player__btn player__btn--mini"
                onClick={toggleMute}
                title={activeMuted ? '取消静音' : '静音'}
                aria-label={activeMuted ? '取消静音' : '静音'}
              >
                <Icon name={activeMuted ? 'volMute' : 'vol'} size={18} />
              </button>
            )}
            <VolumeSlider className="player__volslider" value={vol} onChange={setVol} />
          </div>
        </div>

        {/* 歌词：跟着当前句高亮 */}
        {lrc.length > 0 && (
          <div className="player__lyric">
            {lrc.slice(Math.max(0, lrcIndex - 1), lrcIndex + 4).map((l, i) => {
              const realIndex = Math.max(0, lrcIndex - 1) + i
              return (
                <div key={realIndex} className={`player__lyric-line${realIndex === lrcIndex ? ' is-active' : ''}`}>
                  {l.text}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
