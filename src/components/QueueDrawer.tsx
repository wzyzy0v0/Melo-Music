import React from 'react';
import { Button } from '@fluentui/react-components';
import { Dismiss16Regular, MusicNote220Regular } from '@fluentui/react-icons';
import { audioEngine } from '../services/audioEngine';
import { usePlayerStore } from '../store/playerStore';

export const QueueDrawer: React.FC = () => {
  const queueDrawerOpen = usePlayerStore((s) => s.queueDrawerOpen);
  const setQueueDrawerOpen = usePlayerStore((s) => s.setQueueDrawerOpen);
  const queue = usePlayerStore((s) => s.queue);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const removeTrackFromQueue = usePlayerStore((s) => s.removeTrackFromQueue);
  const openContextMenu = usePlayerStore((s) => s.openContextMenu);
  const showToast = usePlayerStore((s) => s.showToast);

  if (!queueDrawerOpen) return null;

  return (
    <aside className="win-queue-drawer">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 12,
        }}
      >
        <div style={{ fontWeight: 600, fontSize: 15 }}>播放队列 ({queue.length})</div>
        <Button
          appearance="subtle"
          size="small"
          icon={<Dismiss16Regular />}
          onClick={() => setQueueDrawerOpen(false)}
        />
      </div>

      <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
        {queue.length === 0 ? (
          <div style={{ textAlign: 'center', marginTop: 40, color: 'var(--win-text-secondary)', fontSize: 13 }}>
            队列为空
          </div>
        ) : (
          queue.map((t, i) => {
            const active = currentTrack?.id === t.id;
            return (
              <div
                key={`${t.id}_${i}`}
                onClick={() => audioEngine.playTrack(t)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  openContextMenu(e.clientX, e.clientY, t, queue, {
                    removeLabel: '从播放队列移除',
                    onRemove: () => {
                      removeTrackFromQueue(t.id);
                      showToast(`已从队列移除：${t.title}`);
                    },
                  });
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '7px 8px',
                  borderRadius: 7,
                  cursor: 'pointer',
                  background: active ? 'rgba(96, 205, 255, 0.14)' : 'transparent',
                }}
              >
                <div className="win-track-cover" style={{ width: 38, height: 38 }}>
                  {t.coverUrl ? <img src={t.coverUrl} alt={t.title} /> : <MusicNote220Regular />}
                </div>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div
                    className="win-ellipsis"
                    style={{
                      fontSize: 13,
                      fontWeight: active ? 600 : 400,
                      color: active ? 'var(--win-accent)' : 'var(--win-text-primary)',
                    }}
                  >
                    {t.title}
                  </div>
                  <div className="win-ellipsis" style={{ fontSize: 11.5, color: 'var(--win-text-secondary)' }}>
                    {t.artist}
                  </div>
                </div>
                <Button
                  appearance="subtle"
                  size="small"
                  icon={<Dismiss16Regular />}
                  title="从队列移除"
                  onClick={(e) => {
                    e.stopPropagation();
                    removeTrackFromQueue(t.id);
                  }}
                />
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
