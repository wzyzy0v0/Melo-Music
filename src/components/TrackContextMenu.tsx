import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AddSquareMultiple16Regular,
  ArrowDownload16Regular,
  Comment16Regular,
  Copy16Regular,
  Delete16Regular,
  Edit16Regular,
  FolderOpen16Regular,
  Heart16Filled,
  Heart16Regular,
  MusicNote216Regular,
  Person16Regular,
  Play16Regular,
  Sparkle16Regular,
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
  const openTagEditor = usePlayerStore((s) => s.openTagEditor);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const openSongInfo = usePlayerStore((s) => s.openSongInfo);
  const removeTrackFromQueue = usePlayerStore((s) => s.removeTrackFromQueue);
  const removeTrackFromLocalList = usePlayerStore((s) => s.removeTrackFromLocalList);
  const queueTracks = usePlayerStore((s) => s.queue);
  const showToast = usePlayerStore((s) => s.showToast);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  useLayoutEffect(() => {
    if (!ctx) return;
    const el = menuRef.current;
    const w = el ? el.offsetWidth : 220;
    const h = el ? el.offsetHeight : 420;
    const left = Math.max(10, Math.min(ctx.x, window.innerWidth - w - 10));
    const top = Math.max(10, Math.min(ctx.y, window.innerHeight - h - 10));
    setPos({ left, top });
  }, [ctx]);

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
      ref={menuRef}
      className="win-context-menu"
      style={{
        left: pos.left,
        top: pos.top,
        maxHeight: 'calc(100vh - 20px)',
        overflowY: 'auto',
      }}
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

      {track.source === 'local' && track.localPath && (
        <>
          <button className="win-ctx-item" onClick={() => run(() => openTagEditor(track))}>
            <Edit16Regular />
            <span>编辑标签与封面…</span>
          </button>
          <button
            className="win-ctx-item"
            onClick={() =>
              run(async () => {
                showToast(`正在智能匹配：${track.title}…`);
                const res = await audioEngine.smartMatchLocalTrackMeta(track, false);
                showToast(res.message);
              })
            }
          >
            <Sparkle16Regular />
            <span>智能匹配封面与专辑</span>
          </button>
        </>
      )}

      {(ctx.onRemove || track.source === 'local' || queueTracks.some((q) => q.id === track.id)) && (
        <button
          className="win-ctx-item"
          style={{ color: '#e85d68' }}
          onClick={() =>
            run(() => {
              if (ctx.onRemove) {
                ctx.onRemove();
              } else if (track.source === 'local') {
                removeTrackFromLocalList(track);
                showToast(`已从列表移除：${track.title}`);
              } else {
                removeTrackFromQueue(track.id);
                showToast(`已从播放队列移除：${track.title}`);
              }
            })
          }
        >
          <Delete16Regular />
          <span>
            {ctx.removeLabel || (track.source === 'local' ? '从列表移除' : '从播放队列移除')}
          </span>
        </button>
      )}

      <div className="win-ctx-sep" />

      <button
        className="win-ctx-item"
        onClick={() => run(() => openSongInfo(track))}
      >
        <Comment16Regular />
        <span>评论与歌曲百科…</span>
      </button>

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
