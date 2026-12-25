import React from 'react';
import { Button, Tooltip } from '@fluentui/react-components';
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
  Pause20Filled,
  Play20Filled,
  Previous20Filled,
  Speaker220Regular,
  SpeakerMute20Regular,
  TextBulletListLtr20Regular,
} from '@fluentui/react-icons';
import { audioEngine } from '../services/audioEngine';
import { toggleLikeTrack } from '../services/trackActions';
import { usePlayerStore } from '../store/playerStore';
import { formatQualityWithKhz } from '../utils/quality';

export function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${sec.toString().padStart(2, '0')}`;
}

const PlayerProgressBar: React.FC = React.memo(() => {
  const currentTimeMs = usePlayerStore((s) => s.currentTimeMs);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const hasTrack = usePlayerStore((s) => Boolean(s.currentTrack));
  const safeDur = Math.max(durationMs, 1);
  const pct = durationMs > 0 ? Math.min(100, (currentTimeMs / durationMs) * 100) : 0;

  return (
    <div className="win-progress-row">
      <span>{formatMs(currentTimeMs)}</span>
      <div className="win-capsule-slider">
        <div className="win-capsule-rail">
          <div className="win-capsule-fill" style={{ width: `${pct}%` }} />
        </div>
        <input
          type="range"
          className="win-capsule-input"
          aria-label="播放进度"
          min={0}
          max={safeDur}
          value={Math.min(currentTimeMs, safeDur)}
          onChange={(e) => audioEngine.seek(Number(e.target.value))}
          disabled={!hasTrack}
        />
      </div>
      <span>{formatMs(durationMs)}</span>
    </div>
  );
});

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
  const showToast = usePlayerStore((s) => s.showToast);

  const playModeTitle =
    playMode === 'shuffle'
      ? '智能随机（点击切换顺序播放）'
      : playMode === 'single'
      ? '单曲循环（点击切换智能随机）'
      : playMode === 'loop'
      ? '列表循环（点击切换单曲循环）'
      : '顺序播放（点击切换列表循环）';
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

  return (
    <div className="win-playerbar-wrap">
      <footer className="win-playerbar">
      {/* Left: Cover + Track info + SQ/HQ/Hi-Res badge */}
      <div className="win-playerbar-track">
        <div
          className="win-playerbar-cover-wrap"
          onClick={() => currentTrack && setFullPlayerOpen(true)}
          title="展开播放页"
        >
          {currentTrack?.coverUrl ? (
            <img src={currentTrack.coverUrl} alt={currentTrack.title} />
          ) : (
            <div
              style={{
                width: '100%',
                height: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--win-text-secondary)',
              }}
            >
              <MusicNote220Regular />
            </div>
          )}
          {currentTrack && (
            <div className="win-playerbar-cover-overlay">
              <ChevronUp20Regular />
            </div>
          )}
        </div>

        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <span
              className="win-ellipsis"
              style={{ fontSize: 13.5, fontWeight: 600, cursor: currentTrack ? 'pointer' : 'default' }}
              onClick={() => currentTrack && setFullPlayerOpen(true)}
            >
              {currentTrack ? currentTrack.title : '未在播放'}
            </span>
            {activePlaybackMeta && (
              <span
                className={`q-badge ${activePlaybackMeta.badgeTier}`}
                style={{ flexShrink: 0, fontSize: 10, padding: '1px 5px', borderRadius: 4, cursor: 'pointer' }}
                title="点击查看音频信号链路 (Signal Path)"
                onClick={(e) => {
                  e.stopPropagation();
                  usePlayerStore.getState().setSignalPathModalOpen(true);
                }}
              >
                {formatQualityWithKhz(activePlaybackMeta, currentTrack)}
              </span>
            )}
          </div>

          <div
            className="win-ellipsis"
            style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginTop: 2 }}
          >
            {currentTrack ? (
              <>
                {artistList.map((ar, i) => (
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
                ))}
                {currentTrack.album && (
                  <>
                    {' - '}
                    <span
                      className="win-link-text"
                      onClick={(e) => {
                        e.stopPropagation();
                        openDetail({
                          type: 'album',
                          id: currentTrack.albumId,
                          name: currentTrack.album,
                          source: currentTrack.source,
                        });
                      }}
                    >
                      {currentTrack.album}
                    </span>
                  </>
                )}
                {activePlaybackMeta && (
                  <span style={{ opacity: 0.8 }}>
                    {' · '}
                    {activePlaybackMeta.sourceName}
                    {activePlaybackMeta.detailText ? ` ${activePlaybackMeta.detailText}` : ''}
                  </span>
                )}
              </>
            ) : (
              'Melo'
            )}
          </div>
        </div>
      </div>

      {/* Center: Playback controls & progress */}
      <div className="win-playerbar-center">
        <div className="win-playerbar-buttons">
          <Tooltip
            content={isLiked ? '取消喜欢（右键选目标歌单）' : '喜欢（右键选目标歌单）'}
            relationship="label"
          >
            <Button
              appearance="subtle"
              size="small"
              icon={isLiked ? <Heart20Filled /> : <Heart20Regular />}
              disabled={!currentTrack}
              onClick={() => currentTrack && toggleLikeTrack(currentTrack)}
              onContextMenu={(e) => {
                if (!currentTrack) return;
                e.preventDefault();
                openPlaylistPicker(currentTrack);
              }}
              style={{
                color: isLiked ? '#e74856' : 'var(--win-text-secondary)',
              }}
            />
          </Tooltip>

          <Button
            appearance="subtle"
            size="small"
            icon={<Previous20Filled />}
            onClick={() => audioEngine.previous()}
            disabled={!currentTrack}
          />

          <button
            className="win-play-circle"
            onClick={() => audioEngine.togglePlay()}
            disabled={!currentTrack || isLoadingTrack}
            title={isPlaying ? '暂停' : '播放'}
          >
            {isPlaying ? <Pause20Filled /> : <Play20Filled />}
          </button>

          <Button
            appearance="subtle"
            size="small"
            icon={<Next20Filled />}
            onClick={() => audioEngine.next()}
            disabled={!currentTrack}
          />

          <Tooltip content={playModeTitle} relationship="label">
            <Button
              appearance="subtle"
              size="small"
              icon={playModeIcon}
              onClick={cyclePlayMode}
              style={{
                color: playMode === 'sequence' ? 'var(--win-text-secondary)' : 'var(--win-accent)',
              }}
            />
          </Tooltip>
        </div>

        <PlayerProgressBar />
      </div>

      {/* Right: Volume + Queue + Fullscreen */}
      <div className="win-playerbar-right">
        <Button
          appearance="subtle"
          size="small"
          icon={muted || volume === 0 ? <SpeakerMute20Regular /> : <Speaker220Regular />}
          onClick={() => audioEngine.toggleMute()}
        />
        <div className="win-capsule-slider" style={{ maxWidth: 88, flex: '0 0 84px' }}>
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
        <Tooltip
          content={
            desktopLyrics.enabled
              ? `${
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
                }`
              : '状态栏 / 桌面歌词'
          }
          relationship="label"
        >
          <button
            className={`win-lyric-pill-btn ${desktopLyrics.enabled ? 'active' : ''}`}
            onClick={() => {
              const nextEnabled = !desktopLyrics.enabled;
              setDesktopLyrics({ enabled: nextEnabled });
              if (nextEnabled) {
                audioEngine.pushDesktopLyricsTimeline();
              }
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
            词
          </button>
        </Tooltip>
        <Tooltip content="评论与歌曲百科" relationship="label">
          <Button
            appearance="subtle"
            size="small"
            icon={<Comment20Regular />}
            disabled={!currentTrack}
            onClick={() =>
              currentTrack && usePlayerStore.getState().openSongInfo(currentTrack)
            }
          />
        </Tooltip>
        <Tooltip content="播放队列" relationship="label">
          <Button
            appearance={queueDrawerOpen ? 'secondary' : 'subtle'}
            size="small"
            icon={<TextBulletListLtr20Regular />}
            onClick={() => setQueueDrawerOpen(!queueDrawerOpen)}
          />
        </Tooltip>
      </div>
      </footer>
    </div>
  );
};
