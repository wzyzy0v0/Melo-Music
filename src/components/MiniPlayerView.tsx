import React, { useMemo } from 'react';
import {
  ArrowMaximize16Regular,
  Heart16Filled,
  Heart16Regular,
  MusicNote224Regular,
  Next16Filled,
  Pause16Filled,
  Play16Filled,
  Previous16Filled,
} from '@fluentui/react-icons';
import { setMiniModeWindow } from '../services/api';
import { audioEngine } from '../services/audioEngine';
import { toggleLikeTrack } from '../services/trackActions';
import { usePlayerStore } from '../store/playerStore';

export const MiniPlayerView: React.FC = () => {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const currentTimeMs = usePlayerStore((s) => s.currentTimeMs);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const lyrics = usePlayerStore((s) => s.lyrics);
  const trackLyricOffsets = usePlayerStore((s) => s.trackLyricOffsets);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);
  const setMiniMode = usePlayerStore((s) => s.setMiniMode);

  const isLiked = currentTrack ? likedTrackIds.includes(currentTrack.id) : false;
  const pct = durationMs > 0 ? Math.min(100, (currentTimeMs / durationMs) * 100) : 0;

  const currentLyricText = useMemo(() => {
    if (!currentTrack || lyrics.length === 0) return '';
    const offsetMs = trackLyricOffsets[currentTrack.id] || 0;
    const t = currentTimeMs - offsetMs;
    let active = '';
    for (let i = 0; i < lyrics.length; i++) {
      if (lyrics[i].startTime <= t + 80) {
        active = (lyrics[i].words || []).map((w) => w.word).join('').trim();
      } else {
        break;
      }
    }
    return active;
  }, [currentTrack, lyrics, currentTimeMs, trackLyricOffsets]);

  const exitMini = () => {
    setMiniMode(false);
    setMiniModeWindow(false).catch(() => {});
  };

  return (
    <div
      data-tauri-drag-region
      style={{
        height: '100vh',
        width: '100vw',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '10px 12px 0',
        boxSizing: 'border-box',
        background: 'var(--win-playerbar-bg)',
        color: 'var(--win-text-primary)',
        userSelect: 'none',
        overflow: 'hidden',
      }}
    >
      <div
        data-tauri-drag-region
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          flex: 1,
          minHeight: 0,
        }}
      >
        <div
          onClick={exitMini}
          title="点击还原完整窗口"
          style={{
            width: 58,
            height: 58,
            borderRadius: 8,
            overflow: 'hidden',
            background: 'var(--win-nav-active)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            cursor: 'pointer',
            boxShadow: '0 4px 12px rgba(0,0,0,0.22)',
          }}
        >
          {currentTrack?.coverUrl ? (
            <img
              src={currentTrack.coverUrl}
              alt={currentTrack.title}
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          ) : (
            <MusicNote224Regular style={{ opacity: 0.5 }} />
          )}
        </div>

        <div style={{ flex: 1, minWidth: 0 }} data-tauri-drag-region>
          <div
            className="win-ellipsis"
            style={{ fontSize: 13.5, fontWeight: 600, lineHeight: 1.3 }}
          >
            {currentTrack ? currentTrack.title : 'Melo'}
          </div>
          <div
            className="win-ellipsis"
            style={{
              fontSize: 11.5,
              color: 'var(--win-text-secondary)',
              marginTop: 2,
            }}
          >
            {currentLyricText || currentTrack?.artist || '未在播放'}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 6 }}>
            <button
              className="win-row-icon-btn"
              title="上一首"
              onClick={() => audioEngine.previous()}
            >
              <Previous16Filled />
            </button>
            <button
              className="win-row-icon-btn"
              title={isPlaying ? '暂停' : '播放'}
              onClick={() => audioEngine.togglePlay()}
              style={{
                background: 'var(--win-accent)',
                color: '#fff',
                borderRadius: '50%',
                width: 26,
                height: 26,
              }}
            >
              {isPlaying ? <Pause16Filled /> : <Play16Filled />}
            </button>
            <button
              className="win-row-icon-btn"
              title="下一首"
              onClick={() => audioEngine.next()}
            >
              <Next16Filled />
            </button>
            <button
              className={`win-row-icon-btn ${isLiked ? 'liked' : ''}`}
              title={isLiked ? '取消喜欢' : '喜欢'}
              onClick={() => currentTrack && toggleLikeTrack(currentTrack)}
            >
              {isLiked ? <Heart16Filled /> : <Heart16Regular />}
            </button>
            <div style={{ flex: 1 }} data-tauri-drag-region />
            <button
              className="win-row-icon-btn"
              title="还原完整窗口"
              onClick={exitMini}
            >
              <ArrowMaximize16Regular />
            </button>
          </div>
        </div>
      </div>

      {/* Slim interactive progress bar at bottom edge */}
      <div
        onClick={(e) => {
          if (!durationMs) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          audioEngine.seek(ratio * durationMs);
        }}
        style={{
          margin: '8px -12px 0',
          height: 4,
          background: 'var(--win-stroke)',
          cursor: 'pointer',
          position: 'relative',
        }}
      >
        <div
          style={{
            height: '100%',
            width: `${pct}%`,
            background: 'var(--win-accent)',
            transition: 'width 0.2s linear',
          }}
        />
      </div>
    </div>
  );
};
