import React, { useState } from 'react';
import { Tooltip } from '@fluentui/react-components';
import {
  ArrowRepeat120Regular,
  ArrowRepeatAll20Regular,
  ArrowRepeatAllOff20Regular,
  ArrowShuffle20Regular,
  ChevronUp20Regular,
  Comment20Regular,
  Heart20Filled,
  Heart20Regular,
  MusicNote220Regular,
  Next20Filled,
  Pause24Filled,
  Play24Filled,
  Previous20Filled,
  Speaker220Regular,
  SpeakerMute20Regular,
  TextBulletListLtr20Regular,
} from '@fluentui/react-icons';
import { audioEngine } from '../services/audioEngine';
import { formatCommentBadge, useTrackCommentCount } from '../services/commentCount';
import { toggleLikeTrack } from '../services/trackActions';
import { usePlayerStore } from '../store/playerStore';
import { formatQualityWithKhz } from '../utils/quality';

export { formatCommentBadge };

export function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${sec.toString().padStart(2, '0')}`;
}

const TopEdgeProgressBar: React.FC = React.memo(() => {
  const currentTimeMs = usePlayerStore((s) => s.currentTimeMs);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const hasTrack = usePlayerStore((s) => Boolean(s.currentTrack));
  const [hoverPct, setHoverPct] = useState<number | null>(null);
  const [dragMs, setDragMs] = useState<number | null>(null);

  const shownMs = dragMs !== null ? dragMs : currentTimeMs;
  const safeDur = Math.max(durationMs, 1);
  const pct = durationMs > 0 ? Math.min(100, (shownMs / durationMs) * 100) : 0;

  return (
    <div
      className="win-top-seek"
      onMouseMove={(e) => {
        if (!hasTrack) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        setHoverPct(ratio * 100);
      }}
      onMouseLeave={() => setHoverPct(null)}
    >
      <div className="win-top-seek-rail">
        <div className="win-top-seek-fill" style={{ width: `${pct}%` }} />
      </div>
      {hasTrack && hoverPct !== null && (
        <span
          className="win-top-seek-tip"
          style={{ left: `${Math.max(3, Math.min(97, hoverPct))}%` }}
        >
          {formatMs((hoverPct / 100) * safeDur)}
        </span>
      )}
      <input
        type="range"
        className="win-top-seek-input"
        aria-label="播放进度"
        min={0}
        max={safeDur}
        value={Math.min(shownMs, safeDur)}
        onChange={(e) => setDragMs(Number(e.target.value))}
        onMouseUp={(e) => {
          const val = Number((e.target as HTMLInputElement).value);
          setDragMs(null);
          audioEngine.seek(val);
        }}
        onTouchEnd={(e) => {
          const val = Number((e.target as HTMLInputElement).value);
          setDragMs(null);
          audioEngine.seek(val);
        }}
        disabled={!hasTrack}
      />
    </div>
  );
});

const LyricsCaptionIcon: React.FC = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round">
    <rect x="3.5" y="4.5" width="17" height="15" rx="3.5" />
    <path d="M7.5 10h9M7.5 14h5.5" />
  </svg>
);

export const PlayerBar: React.FC = () => {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isLoadingTrack = usePlayerStore((s) => s.isLoadingTrack);
  const volume = usePlayerStore((s) => s.volume);
  const muted = usePlayerStore((s) => s.muted);
  const playMode = usePlayerStore((s) => s.playMode);
  const activePlaybackMeta = usePlayerStore((s) => s.activePlaybackMeta);
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const queueDrawerOpen = usePlayerStore((s) => s.queueDrawerOpen);
  const setQueueDrawerOpen = usePlayerStore((s) => s.setQueueDrawerOpen);
  const cyclePlayMode = usePlayerStore((s) => s.cyclePlayMode);
  const isLiked = usePlayerStore((s) =>
    s.currentTrack ? s.likedTrackIds.includes(s.currentTrack.id) : false
  );
  const openPlaylistPicker = usePlayerStore((s) => s.openPlaylistPicker);
  const desktopLyrics = usePlayerStore((s) => s.desktopLyrics);
  const setDesktopLyrics = usePlayerStore((s) => s.setDesktopLyrics);
  const sidecarOnline = usePlayerStore((s) => s.sidecarOnline);
  const showToast = usePlayerStore((s) => s.showToast);
  const setSmartShuffleModalOpen = usePlayerStore((s) => s.setSmartShuffleModalOpen);

  const commentTotal = useTrackCommentCount(currentTrack, sidecarOnline);

  const playModeTitle =
    playMode === 'shuffle'
      ? '智能随机 · 右键调维度'
      : playMode === 'single'
      ? '单曲循环 · 右键调维度'
      : playMode === 'loop'
      ? '列表循环 · 右键调维度'
      : '顺序播放 · 右键调维度';
  const playModeIcon =
    playMode === 'shuffle' ? (
      <ArrowShuffle20Regular />
    ) : playMode === 'single' ? (
      <ArrowRepeat120Regular />
    ) : playMode === 'loop' ? (
      <ArrowRepeatAll20Regular />
    ) : (
      <ArrowRepeatAllOff20Regular />
    );

  const artistList = currentTrack
    ? currentTrack.artists && currentTrack.artists.length > 0
      ? currentTrack.artists
      : currentTrack.artist
          .split(/\s*[/、]\s*/)
          .filter(Boolean)
          .map((name) => ({ id: undefined, name }))
    : [];

  const fullQualityText = activePlaybackMeta
    ? formatQualityWithKhz(activePlaybackMeta, currentTrack)
    : '';
  const shortQualityLabel = activePlaybackMeta?.badgeLabel || '';

  return (
    <div className="win-playerbar-wrap">
      <footer className="win-playerbar">
        <TopEdgeProgressBar />

        {/* Left: Clean Cover + Title + Frameless Micro Quality + Artist */}
        <div className="win-playerbar-track">
          <div
            className="win-playerbar-cover-wrap"
            onClick={() => currentTrack && setFullPlayerOpen(true)}
            title="展开播放页"
          >
            {currentTrack?.coverUrl ? (
              <img src={currentTrack.coverUrl} alt={currentTrack.title} />
            ) : (
              <div className="win-playerbar-cover-fallback">
                <MusicNote220Regular />
              </div>
            )}
            {currentTrack && (
              <div className="win-playerbar-cover-overlay">
                <ChevronUp20Regular />
              </div>
            )}
          </div>

          <div className="win-playerbar-meta">
            <div className="win-playerbar-title-row">
              <span
                className="win-ellipsis win-playerbar-title"
                style={{ cursor: currentTrack ? 'pointer' : 'default' }}
                onClick={() => currentTrack && setFullPlayerOpen(true)}
              >
                {currentTrack ? currentTrack.title : '未在播放'}
              </span>
              {shortQualityLabel && (
                <Tooltip
                  content={`${fullQualityText || shortQualityLabel}${
                    activePlaybackMeta?.sourceName ? ` · ${activePlaybackMeta.sourceName}` : ''
                  }（点击查看信号链路）`}
                  relationship="label"
                >
                  <button
                    type="button"
                    className={`win-meta-tag tier-${activePlaybackMeta?.badgeTier || 'std'}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      usePlayerStore.getState().setSignalPathModalOpen(true);
                    }}
                  >
                    {shortQualityLabel}
                  </button>
                </Tooltip>
              )}
            </div>

            <div className="win-ellipsis win-playerbar-artist">
              {currentTrack ? (
                artistList.map((ar, i) => (
                  <React.Fragment key={`${ar.name}_${i}`}>
                    {i > 0 && ' / '}
                    <span
                      className="win-link-text"
                      onClick={(e) => {
                        e.stopPropagation();
                        openDetail({
                          type: 'artist',
                          id: ar.id,
                          name: ar.name,
                          source: currentTrack.source,
                        });
                      }}
                    >
                      {ar.name}
                    </span>
                  </React.Fragment>
                ))
              ) : (
                'Melo'
              )}
            </div>
          </div>
        </div>

        {/* Center: Frameless Balanced Transport Controls (Temperament 1) */}
        <div className="win-playerbar-center">
          <div className="win-playerbar-buttons">
            <Tooltip
              content={isLiked ? '取消喜欢（右键选歌单）' : '喜欢（右键选歌单）'}
              relationship="label"
            >
              <button
                type="button"
                className={`win-ghost-btn ${isLiked ? 'is-liked' : ''}`}
                disabled={!currentTrack}
                onClick={() => currentTrack && toggleLikeTrack(currentTrack)}
                onContextMenu={(e) => {
                  if (!currentTrack) return;
                  e.preventDefault();
                  openPlaylistPicker(currentTrack);
                }}
                aria-label={isLiked ? '取消喜欢' : '喜欢'}
              >
                {isLiked ? <Heart20Filled /> : <Heart20Regular />}
              </button>
            </Tooltip>

            <button
              type="button"
              className="win-ghost-btn"
              onClick={() => audioEngine.previous()}
              disabled={!currentTrack}
              title="上一首"
              aria-label="上一首"
            >
              <Previous20Filled />
            </button>

            <button
              type="button"
              className="win-play-bare"
              onClick={() => audioEngine.togglePlay()}
              disabled={!currentTrack || isLoadingTrack}
              title={isPlaying ? '暂停' : '播放'}
              aria-label={isPlaying ? '暂停' : '播放'}
            >
              {isPlaying ? <Pause24Filled /> : <Play24Filled />}
            </button>

            <button
              type="button"
              className="win-ghost-btn"
              onClick={() => audioEngine.next()}
              disabled={!currentTrack}
              title="下一首"
              aria-label="下一首"
            >
              <Next20Filled />
            </button>

            <Tooltip content={playModeTitle} relationship="label">
              <button
                type="button"
                className={`win-ghost-btn ${playMode !== 'sequence' ? 'is-active' : ''}`}
                onClick={cyclePlayMode}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setSmartShuffleModalOpen(true);
                }}
                aria-label={playModeTitle}
              >
                {playModeIcon}
              </button>
            </Tooltip>
          </div>
        </div>

        {/* Right: Lyrics + Frameless Comment Count + Queue + Volume */}
        <div className="win-playerbar-right">
          {desktopLyrics.enabled && (
            <Tooltip
              content={`${
                desktopLyrics.mode === 'taskbar'
                  ? '任务栏嵌入'
                  : desktopLyrics.mode === 'dock-top'
                  ? '顶部停靠栏'
                  : desktopLyrics.mode === 'dock-bottom'
                  ? '底部停靠栏'
                  : desktopLyrics.mode === 'dock-left'
                  ? '左侧停靠栏'
                  : desktopLyrics.mode === 'dock-right'
                  ? '右侧停靠栏'
                  : desktopLyrics.mode === 'wallpaper'
                  ? '桌面壁纸模式'
                  : '桌面悬浮'
              }（右键切换模式）`}
              relationship="label"
            >
              <button
                type="button"
                className="win-ghost-btn is-active"
                aria-label="桌面 / 状态栏歌词"
                onClick={() => {
                  setDesktopLyrics({ enabled: false });
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  const order: Array<
                    | 'taskbar'
                    | 'floating'
                    | 'dock-top'
                    | 'dock-bottom'
                    | 'dock-left'
                    | 'dock-right'
                    | 'wallpaper'
                  > = [
                    'taskbar',
                    'floating',
                    'dock-top',
                    'dock-bottom',
                    'dock-left',
                    'dock-right',
                    'wallpaper',
                  ];
                  const nextMode = order[(order.indexOf(desktopLyrics.mode) + 1) % order.length];
                  setDesktopLyrics({ enabled: true, mode: nextMode });
                  audioEngine.pushDesktopLyricsTimeline();
                  const labels = {
                    taskbar: '任务栏嵌入',
                    floating: '桌面悬浮',
                    'dock-top': '顶部停靠栏',
                    'dock-bottom': '底部停靠栏',
                    'dock-left': '左侧停靠栏',
                    'dock-right': '右侧停靠栏',
                    wallpaper: '桌面壁纸模式',
                  };
                  showToast(`已切换为：${labels[nextMode]}`);
                }}
              >
                <LyricsCaptionIcon />
              </button>
            </Tooltip>
          )}

          <Tooltip content="评论与歌曲百科" relationship="label">
            <button
              type="button"
              className="win-comment-inline-btn"
              disabled={!currentTrack}
              onClick={() =>
                currentTrack && usePlayerStore.getState().openSongInfo(currentTrack)
              }
              aria-label={commentTotal > 0 ? `评论与百科（${commentTotal} 条）` : '评论与歌曲百科'}
            >
              <Comment20Regular />
              {commentTotal > 0 && (
                <span className="win-comment-inline-count">
                  {formatCommentBadge(commentTotal)}
                </span>
              )}
            </button>
          </Tooltip>

          <Tooltip content="播放队列" relationship="label">
            <button
              type="button"
              className={`win-ghost-btn ${queueDrawerOpen ? 'is-active' : ''}`}
              onClick={() => setQueueDrawerOpen(!queueDrawerOpen)}
              aria-label="播放队列"
            >
              <TextBulletListLtr20Regular />
            </button>
          </Tooltip>

          <button
            type="button"
            className="win-ghost-btn"
            onClick={() => audioEngine.toggleMute()}
            aria-label={muted ? '取消静音' : '静音'}
          >
            {muted || volume === 0 ? <SpeakerMute20Regular /> : <Speaker220Regular />}
          </button>
          <div className="win-capsule-slider" style={{ maxWidth: 76, flex: '0 0 72px' }}>
            <div className="win-capsule-rail">
              <div className="win-capsule-fill" style={{ width: `${(muted ? 0 : volume) * 100}%` }} />
            </div>
            <input
              type="range"
              className="win-capsule-input"
              aria-label="音量"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              onChange={(e) => audioEngine.setVolume(Number(e.target.value))}
            />
          </div>
        </div>
      </footer>
    </div>
  );
};
