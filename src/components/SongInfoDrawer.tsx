import React, { useState } from 'react';
import { Button } from '@fluentui/react-components';
import { Dismiss16Regular, MusicNote220Regular } from '@fluentui/react-icons';
import { usePlayerStore } from '../store/playerStore';
import { SongInfoContent, type SongInfoTab } from './SongInfoContent';

export const SongInfoDrawer: React.FC = () => {
  const track = usePlayerStore((s) => s.songInfoTrack);
  const openSongInfo = usePlayerStore((s) => s.openSongInfo);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const [activeTab, setActiveTab] = useState<SongInfoTab>('comments');

  if (!track) return null;

  const jumpDetail = (target: Parameters<typeof openDetail>[0]) => {
    openSongInfo(null);
    openDetail(target);
  };

  return (
    <aside className="win-songinfo-drawer" aria-label="评论与歌曲百科">
      <div className="win-songinfo-header">
        <div style={{ fontWeight: 600, fontSize: 15 }}>评论与百科</div>
        <Button
          appearance="subtle"
          size="small"
          icon={<Dismiss16Regular />}
          onClick={() => openSongInfo(null)}
          aria-label="关闭"
        />
      </div>

      {/* Track Summary */}
      <div className="win-songinfo-track">
        <div className="win-track-cover" style={{ width: 46, height: 46, borderRadius: 8 }}>
          {track.coverUrl ? (
            <img src={track.coverUrl} alt={track.title} />
          ) : (
            <MusicNote220Regular />
          )}
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="win-ellipsis" style={{ fontSize: 14, fontWeight: 600 }}>
            {track.title}
          </div>
          <div
            className="win-ellipsis"
            style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginTop: 2 }}
          >
            <span
              className="win-link-text"
              onClick={() =>
                jumpDetail({
                  type: 'artist',
                  id: track.artists?.[0]?.id,
                  name: track.artists?.[0]?.name || track.artist.split('/')[0] || track.artist,
                  source: track.source,
                })
              }
            >
              {track.artist}
            </span>
            {track.album && (
              <>
                {' · '}
                <span
                  className="win-link-text"
                  onClick={() =>
                    jumpDetail({
                      type: 'album',
                      id: track.albumId,
                      name: track.album,
                      source: track.source,
                    })
                  }
                >
                  {track.album}
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      <SongInfoContent
        track={track}
        variant="drawer"
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onJumpDone={() => openSongInfo(null)}
      />
    </aside>
  );
};
