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
  Next16Regular,
  Person16Regular,
  Play16Regular,
  Sparkle16Regular,
  TextBulletListAddRegular,
} from '@fluentui/react-icons';
import { audioEngine } from '../services/audioEngine';
import { componentRuntime } from '../services/componentRuntime';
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
  const [pos, setPos] = useState<{
    left: number;
    top: number;
    placement: 'bottom' | 'top';
  }>({ left: 0, top: 0, placement: 'bottom' });

  useLayoutEffect(() => {
    if (!ctx) return;
    const el = menuRef.current;
    const w = el ? el.offsetWidth : 236;
    const h = el ? el.offsetHeight : 380;
    const margin = 8;
    const left = Math.max(margin, Math.min(ctx.x, window.innerWidth - w - margin));
    const openUp = ctx.y + h > window.innerHeight - margin && ctx.y - h >= margin;
    const top = openUp
      ? Math.max(margin, ctx.y - h)
      : Math.max(margin, Math.min(ctx.y, window.innerHeight - h - margin));
    setPos({ left, top, placement: openUp ? 'top' : 'bottom' });
  }, [ctx]);

  useEffect(() => {
    if (!ctx) return;
    const onDismiss = () => closeContextMenu();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeContextMenu();
        return;
      }
      const el = menuRef.current;
      if (!el) return;
      const items = Array.from(
        el.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])')
      );
      if (items.length === 0) return;
      const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length;
        items[nextIdx]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prevIdx = currentIdx <= 0 ? items.length - 1 : currentIdx - 1;
        items[prevIdx]?.focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        items[0]?.focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        items[items.length - 1]?.focus();
      }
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
      role="menu"
      aria-label={`${track.title} 操作菜单`}
      data-placement={pos.placement}
      className="win-context-menu"
      style={{
        left: pos.left,
        top: pos.top,
        maxHeight: 'calc(100vh - 16px)',
        overflowY: 'auto',
      }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="win-ctx-header">
        <div className="win-ctx-thumb">
          {track.coverUrl ? (
            <img src={track.coverUrl} alt="" />
          ) : (
            <MusicNote216Regular style={{ opacity: 0.65 }} />
          )}
        </div>
        <div className="win-ctx-meta">
          <div className="win-ellipsis win-ctx-title">{track.title}</div>
          <div className="win-ellipsis win-ctx-sub">{track.artist}</div>
        </div>
      </div>

      <div className="win-ctx-sep" role="separator" />

      <button
        type="button"
        role="menuitem"
        className="win-ctx-item"
        onClick={() => run(() => audioEngine.playTrack(track, queue))}
      >
        <span className="win-ctx-icon">
          <Play16Regular />
        </span>
        <span className="win-ctx-label">立即播放</span>
        <span className="win-ctx-shortcut">Enter</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="win-ctx-item"
        onClick={() =>
          run(() => {
            insertPlayNext(track);
            showToast(`下一首播放：${track.title}`);
          })
        }
      >
        <span className="win-ctx-icon">
          <Next16Regular />
        </span>
        <span className="win-ctx-label">下一首播放</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="win-ctx-item"
        onClick={() =>
          run(() => {
            appendToQueue(track);
            showToast(`已加入队列：${track.title}`);
          })
        }
      >
        <span className="win-ctx-icon">
          <TextBulletListAddRegular style={{ width: 16, height: 16 }} />
        </span>
        <span className="win-ctx-label">添加到播放队列</span>
      </button>

      <div className="win-ctx-sep" role="separator" />

      <button
        type="button"
        role="menuitem"
        className="win-ctx-item"
        onClick={() => run(() => toggleLikeTrack(track))}
      >
        <span className="win-ctx-icon">
          {isLiked ? <Heart16Filled style={{ color: '#ff4d67' }} /> : <Heart16Regular />}
        </span>
        <span className="win-ctx-label">{isLiked ? '取消收藏' : '收藏 / 喜欢'}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="win-ctx-item"
        onClick={() => run(() => openPlaylistPicker(track))}
      >
        <span className="win-ctx-icon">
          <AddSquareMultiple16Regular />
        </span>
        <span className="win-ctx-label">添加到歌单…</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="win-ctx-item"
        onClick={() => run(() => downloadTrackToLocal(track))}
      >
        <span className="win-ctx-icon">
          {track.source === 'local' ? <FolderOpen16Regular /> : <ArrowDownload16Regular />}
        </span>
        <span className="win-ctx-label">
          {track.source === 'local' ? '打开文件位置' : '下载到本地'}
        </span>
      </button>

      {track.source === 'local' && track.localPath && (
        <>
          <button
            type="button"
            role="menuitem"
            className="win-ctx-item"
            onClick={() => run(() => openTagEditor(track))}
          >
            <span className="win-ctx-icon">
              <Edit16Regular />
            </span>
            <span className="win-ctx-label">编辑标签与封面…</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="win-ctx-item"
            onClick={() =>
              run(async () => {
                showToast(`正在智能匹配：${track.title}…`);
                const res = await audioEngine.smartMatchLocalTrackMeta(track, false);
                showToast(res.message);
              })
            }
          >
            <span className="win-ctx-icon">
              <Sparkle16Regular />
            </span>
            <span className="win-ctx-label">智能匹配封面与专辑</span>
          </button>
        </>
      )}

      {(ctx.onRemove || track.source === 'local' || queueTracks.some((q) => q.id === track.id)) && (
        <button
          type="button"
          role="menuitem"
          className="win-ctx-item is-danger"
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
          <span className="win-ctx-icon">
            <Delete16Regular />
          </span>
          <span className="win-ctx-label">
            {ctx.removeLabel || (track.source === 'local' ? '从列表移除' : '从播放队列移除')}
          </span>
        </button>
      )}

      <div className="win-ctx-sep" role="separator" />

      <button
        type="button"
        role="menuitem"
        className="win-ctx-item"
        onClick={() => run(() => openSongInfo(track))}
      >
        <span className="win-ctx-icon">
          <Comment16Regular />
        </span>
        <span className="win-ctx-label">评论与歌曲百科…</span>
      </button>

      <button
        type="button"
        role="menuitem"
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
        <span className="win-ctx-icon">
          <Person16Regular />
        </span>
        <span className="win-ctx-label">查看歌手：{primaryArtist.name}</span>
      </button>

      {track.album && (
        <button
          type="button"
          role="menuitem"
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
          <span className="win-ctx-icon">
            <MusicNote216Regular />
          </span>
          <span className="win-ctx-label">查看专辑</span>
        </button>
      )}

      <button
        type="button"
        role="menuitem"
        className="win-ctx-item"
        onClick={() =>
          run(() => {
            navigator.clipboard?.writeText(`${track.title} - ${track.artist}`).catch(() => {});
            showToast('已复制歌名与歌手');
          })
        }
      >
        <span className="win-ctx-icon">
          <Copy16Regular />
        </span>
        <span className="win-ctx-label">复制歌曲信息</span>
        <span className="win-ctx-shortcut">Ctrl+C</span>
      </button>

      {(() => {
        const extItems = componentRuntime.getRegisteredTrackMenuItems();
        if (extItems.length === 0) return null;
        return (
          <>
            <div className="win-ctx-sep" role="separator" />
            {extItems.map((ext) => (
              <button
                key={`${ext.componentId}:${ext.itemId}`}
                type="button"
                role="menuitem"
                className="win-ctx-item"
                onClick={() =>
                  run(() => {
                    void componentRuntime.executeTrackMenuItem(ext.componentId, ext.itemId, {
                      id: track.id,
                      title: track.title,
                      artist: track.artist,
                      album: track.album,
                      durationMs: track.durationMs,
                      coverUrl: track.coverUrl,
                      source: track.source,
                    });
                  })
                }
              >
                <span className="win-ctx-icon">
                  <Sparkle16Regular />
                </span>
                <span className="win-ctx-label">{ext.label}</span>
              </button>
            ))}
          </>
        );
      })()}
    </div>
  );
};
