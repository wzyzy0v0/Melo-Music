import React, { useEffect } from 'react';
import {
  AddSquareMultiple16Regular,
  ArrowDownload16Regular,
  Copy16Regular,
  FolderOpen16Regular,
  Heart16Filled,
  Heart16Regular,
  MusicNote216Regular,
  Person16Regular,
  Play16Regular,
  TextBulletListAddRegular,
  Next16Regular,
} from '@fluentui/react-icons';
import { audioEngine } from '../services/audioEngine';
import { downloadTrackToLocal, toggleLikeTrack } from '../services/trackActions';
import { usePlayerStore } from '../store/playerStore';

export const TrackContextMenu: React.FC = () => {
  const ctx = usePlayerStore((s) => s.contextMenu);
  const closeContextMenu = usePlayerStore((s) => s.closeContextMenu);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);
  const insertPlayNext = usePlayerStore((s) => s.insertPlayNext);
  const appendToQueue = usePlayerStore((s) => s.appendToQueue);
  const openPlaylistPicker = usePlayerStore((s) => s.openPlaylistPicker);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const showToast = usePlayerStore((s) => s.showToast);

  useEffect(() => {
    if (!ctx) return;
    const onDismiss = () => closeContextMenu();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeContextMenu();
    };
    window.addEventListener('click', onDismiss);
    window.addEventListener('scroll', onDismiss, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', onDismiss);
      window.removeEventListener('scroll', onDismiss, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctx, closeContextMenu]);

  if (!ctx) return null;

  const { track, queue } = ctx;
  const isLiked = likedTrackIds.includes(track.id);

  // Clamp coordinates so menu never overflows viewport
  const menuW = 216;
  const menuH = 340;
  const left = Math.min(ctx.x, Math.max(8, window.innerWidth - menuW - 10));
  const top = Math.min(ctx.y, Math.max(8, window.innerHeight - menuH - 10));

  const primaryArtist =
    track.artists?.[0] || {
      id: undefined,
      name: track.artist.split(/\s*[/、]\s*/)[0] || track.artist,
    };

  const run = (fn: () => void) => {
    closeContextMenu();
    fn();
  };

  return (
    <div
      className="win-context-menu"
      style={{ left, top }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="win-ctx-header">
        <div className="win-ellipsis" style={{ fontWeight: 600, fontSize: 12.5 }}>
          {track.title}
        </div>
        <div className="win-ellipsis" style={{ fontSize: 11, color: 'var(--win-text-secondary)' }}>
          {track.artist}
        </div>
      </div>

      <div className="win-ctx-sep" />

      <button className="win-ctx-item" onClick={() => run(() => audioEngine.playTrack(track, queue))}>
        <Play16Regular />
        <span>立即播放</span>
      </button>

      <button
        className="win-ctx-item"
        onClick={() =>
          run(() => {
            insertPlayNext(track);
            showToast(`下一首播放：${track.title}`);
          })
        }
      >
        <Next16Regular />
        <span>下一首播放</span>
      </button>

      <button
        className="win-ctx-item"
        onClick={() =>
          run(() => {
            appendToQueue(track);
            showToast(`已加入队列：${track.title}`);
          })
        }
      >
        <TextBulletListAddRegular style={{ width: 16, height: 16 }} />
        <span>添加到播放队列</span>
      </button>

      <div className="win-ctx-sep" />

      <button className="win-ctx-item" onClick={() => run(() => toggleLikeTrack(track))}>
        {isLiked ? <Heart16Filled style={{ color: '#ff4d67' }} /> : <Heart16Regular />}
        <span>{isLiked ? '取消收藏' : '收藏 / 喜欢'}</span>
      </button>

      <button className="win-ctx-item" onClick={() => run(() => openPlaylistPicker(track))}>
        <AddSquareMultiple16Regular />
        <span>添加到歌单…</span>
      </button>

      <button className="win-ctx-item" onClick={() => run(() => downloadTrackToLocal(track))}>
        {track.source === 'local' ? <FolderOpen16Regular /> : <ArrowDownload16Regular />}
        <span>{track.source === 'local' ? '打开文件位置' : '下载到本地'}</span>
      </button>

      <div className="win-ctx-sep" />

      <button
        className="win-ctx-item"
        onClick={() =>
          run(() =>
            openDetail({
              type: 'artist',
              id: primaryArtist.id,
              name: primaryArtist.name,
              source: track.source,
            })
          )
        }
      >
        <Person16Regular />
        <span>查看歌手：{primaryArtist.name}</span>
      </button>

      {track.album && (
        <button
          className="win-ctx-item"
          onClick={() =>
            run(() =>
              openDetail({
                type: 'album',
                id: track.albumId,
                name: track.album,
                artist: track.artist,
                source: track.source,
              })
            )
          }
        >
          <MusicNote216Regular />
          <span>查看专辑</span>
        </button>
      )}

      <button
        className="win-ctx-item"
        onClick={() =>
          run(() => {
            navigator.clipboard?.writeText(`${track.title} - ${track.artist}`).catch(() => {});
            showToast('已复制歌名与歌手');
          })
        }
      >
        <Copy16Regular />
        <span>复制歌曲信息</span>
      </button>
    </div>
  );
};
