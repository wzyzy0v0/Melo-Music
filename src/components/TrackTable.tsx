import React from 'react';
import {
  AddSquareMultiple16Regular,
  ArrowDownload16Regular,
  FolderOpen16Regular,
  Heart16Filled,
  Heart16Regular,
  MusicNote220Regular,
  Next16Regular,
  Play16Filled,
} from '@fluentui/react-icons';
import { audioEngine } from '../services/audioEngine';
import { downloadTrackToLocal, toggleLikeTrack } from '../services/trackActions';
import { usePlayerStore } from '../store/playerStore';
import { resolveQualityBadge } from '../utils/quality';
import type { Track } from '../types/music';
import { formatMs } from './PlayerBar';

interface TrackTableProps {
  tracks: Track[];
  emptyText?: string;
}

export const TrackTable: React.FC<TrackTableProps> = ({
  tracks,
  emptyText = '暂无曲目',
}) => {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const openContextMenu = usePlayerStore((s) => s.openContextMenu);
  const openPlaylistPicker = usePlayerStore((s) => s.openPlaylistPicker);
  const insertPlayNext = usePlayerStore((s) => s.insertPlayNext);
  const showToast = usePlayerStore((s) => s.showToast);

  if (tracks.length === 0) {
    return (
      <div
        className="win-card"
        style={{
          textAlign: 'center',
          padding: '40px 20px',
          color: 'var(--win-text-secondary)',
        }}
      >
        {emptyText}
      </div>
    );
  }

  return (
    <div className="win-track-list">
      {tracks.map((track, idx) => {
        const isCurrent = currentTrack?.id === track.id;
        const isLiked = likedTrackIds.includes(track.id);
        const qBadge =
          track.source === 'local'
            ? resolveQualityBadge({
                format: track.format,
                bitrateKbps: track.bitrateKbps,
                sampleRateHz: track.sampleRateHz,
                bitDepth: track.bitDepth,
                lossless: track.lossless,
              })
            : null;
        const artistList =
          track.artists && track.artists.length > 0
            ? track.artists
            : track.artist
                .split(/\s*[/、]\s*/)
                .filter(Boolean)
                .map((name) => ({ id: undefined, name }));

        return (
          <div
            key={`${track.id}_${idx}`}
            className={`win-track-row ${isCurrent ? 'playing' : ''}`}
            onClick={() => audioEngine.playTrack(track, tracks)}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openContextMenu(e.clientX, e.clientY, track, tracks);
            }}
          >
            <div
              style={{
                textAlign: 'center',
                fontSize: 12.5,
                color: isCurrent ? 'var(--win-accent)' : 'var(--win-text-tertiary)',
                fontWeight: isCurrent ? 700 : 400,
              }}
            >
              {isCurrent && isPlaying ? <Play16Filled /> : idx + 1}
            </div>

            <div className="win-track-cover">
              {track.coverUrl ? (
                <img src={track.coverUrl} alt={track.title} loading="lazy" />
              ) : (
                <MusicNote220Regular />
              )}
            </div>

            <div style={{ minWidth: 0 }}>
              <div
                className="win-ellipsis"
                style={{
                  fontSize: 13.5,
                  fontWeight: isCurrent ? 600 : 500,
                  color: isCurrent ? 'var(--win-accent)' : 'var(--win-text-primary)',
                }}
              >
                {track.title}
              </div>
              <div
                className="win-ellipsis"
                style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginTop: 1 }}
              >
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
                          source: track.source,
                        });
                      }}
                    >
                      {ar.name}
                    </span>
                  </React.Fragment>
                ))}
              </div>
            </div>

            <div
              className="win-ellipsis"
              style={{ fontSize: 12.5, color: 'var(--win-text-secondary)' }}
            >
              {track.album ? (
                <span
                  className="win-link-text"
                  onClick={(e) => {
                    e.stopPropagation();
                    openDetail({
                      type: 'album',
                      id: track.albumId,
                      name: track.album,
                      artist: track.artist,
                      source: track.source,
                    });
                  }}
                >
                  {track.album}
                </span>
              ) : (
                '—'
              )}
            </div>

            {/* Row Quick Actions: Like, Add to Playlist, Download, Play Next */}
            <div className="win-track-actions" onClick={(e) => e.stopPropagation()}>
              <button
                className={`win-row-icon-btn ${isLiked ? 'liked' : ''}`}
                title={isLiked ? '取消收藏' : '收藏'}
                onClick={() => toggleLikeTrack(track)}
              >
                {isLiked ? <Heart16Filled /> : <Heart16Regular />}
              </button>
              <button
                className="win-row-icon-btn"
                title="添加到歌单"
                onClick={() => openPlaylistPicker(track)}
              >
                <AddSquareMultiple16Regular />
              </button>
              <button
                className="win-row-icon-btn"
                title={track.source === 'local' ? '打开文件位置' : '下载歌曲'}
                onClick={() => downloadTrackToLocal(track)}
              >
                {track.source === 'local' ? <FolderOpen16Regular /> : <ArrowDownload16Regular />}
              </button>
              <button
                className="win-row-icon-btn"
                title="下一首播放"
                onClick={() => {
                  insertPlayNext(track);
                  showToast(`已添加到下一首播放：${track.title}`);
                }}
              >
                <Next16Regular />
              </button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 5 }}>
              {qBadge && <span className={`q-badge ${qBadge.tier}`}>{qBadge.label}</span>}
              <span className={`win-source-tag ${track.source}`}>
                {track.source === 'local'
                  ? track.format || '本地'
                  : track.source === 'netease'
                  ? '网易云'
                  : track.source === 'qq'
                  ? 'QQ 音乐'
                  : track.source === 'apple'
                  ? 'Apple'
                  : track.lxPlatform === 'kw'
                  ? '酷我 · LX'
                  : track.lxPlatform === 'kg'
                  ? '酷狗 · LX'
                  : track.lxPlatform === 'tx'
                  ? 'QQ · LX'
                  : 'LX'}
              </span>
            </div>

            <div
              style={{
                textAlign: 'right',
                fontSize: 12,
                color: 'var(--win-text-secondary)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {formatMs(track.durationMs)}
            </div>
          </div>
        );
      })}
    </div>
  );
};
