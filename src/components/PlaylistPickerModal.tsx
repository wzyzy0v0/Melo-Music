import React, { useState } from 'react';
import { Button, Input } from '@fluentui/react-components';
import { Add16Regular, Dismiss16Regular } from '@fluentui/react-icons';
import { neteaseApi } from '../services/api';
import { usePlayerStore } from '../store/playerStore';

export const PlaylistPickerModal: React.FC = () => {
  const track = usePlayerStore((s) => s.playlistPickerTrack);
  const openPlaylistPicker = usePlayerStore((s) => s.openPlaylistPicker);
  const neteaseProfile = usePlayerStore((s) => s.neteaseProfile);
  const neteasePlaylists = usePlayerStore((s) => s.neteasePlaylists);
  const localPlaylists = usePlayerStore((s) => s.localPlaylists);
  const createLocalPlaylist = usePlayerStore((s) => s.createLocalPlaylist);
  const addTrackToLocalPlaylist = usePlayerStore((s) => s.addTrackToLocalPlaylist);
  const showToast = usePlayerStore((s) => s.showToast);

  const [newName, setNewName] = useState('');

  if (!track) return null;

  const myNeteasePlaylists = neteaseProfile
    ? neteasePlaylists.filter((p) => !p.creator || p.creator === neteaseProfile.nickname)
    : [];

  const handleAddNetease = async (pid: string, pname: string) => {
    if (!track.rawId) return;
    try {
      const res = await neteaseApi.addToPlaylist(pid, track.rawId, 'add');
      showToast(res.ok ? `已添加到网易云歌单「${pname}」` : res.message || '添加失败');
      openPlaylistPicker(null);
    } catch (err: any) {
      showToast(err?.message || '添加到网易云歌单失败');
    }
  };

  const handleCreateLocal = () => {
    if (!newName.trim()) return;
    createLocalPlaylist(newName.trim(), track);
    showToast(`已创建歌单「${newName.trim()}」并添加歌曲`);
    setNewName('');
    openPlaylistPicker(null);
  };

  return (
    <div className="win-modal-backdrop" onClick={() => openPlaylistPicker(null)}>
      <div className="win-modal-card" onClick={(e) => e.stopPropagation()}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 12,
          }}
        >
          <div style={{ fontWeight: 600, fontSize: 15 }}>添加到歌单</div>
          <Button
            appearance="subtle"
            size="small"
            icon={<Dismiss16Regular />}
            onClick={() => openPlaylistPicker(null)}
          />
        </div>

        <div
          className="win-ellipsis"
          style={{ fontSize: 12.5, color: 'var(--win-text-secondary)', marginBottom: 14 }}
        >
          {track.title} — {track.artist}
        </div>

        <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
          <Input
            style={{ flex: 1 }}
            size="small"
            placeholder="新建本地跨源歌单…"
            value={newName}
            onChange={(_, d) => setNewName(d.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleCreateLocal()}
          />
          <Button size="small" appearance="primary" icon={<Add16Regular />} onClick={handleCreateLocal}>
            新建
          </Button>
        </div>

        <div style={{ maxHeight: 260, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
          {track.source === 'netease' && myNeteasePlaylists.length > 0 && (
            <>
              <div style={{ fontSize: 11.5, color: 'var(--win-text-tertiary)', padding: '4px 6px' }}>
                网易云自建歌单
              </div>
              {myNeteasePlaylists.map((pl) => (
                <button
                  key={pl.id}
                  className="win-ctx-item"
                  onClick={() => handleAddNetease(pl.id, pl.name)}
                >
                  <img
                    src={pl.coverUrl}
                    alt=""
                    style={{ width: 28, height: 28, borderRadius: 5, objectFit: 'cover' }}
                  />
                  <span className="win-ellipsis">{pl.name}</span>
                </button>
              ))}
            </>
          )}

          {localPlaylists.length > 0 && (
            <>
              <div style={{ fontSize: 11.5, color: 'var(--win-text-tertiary)', padding: '6px 6px 4px' }}>
                本地跨源歌单
              </div>
              {localPlaylists.map((pl) => (
                <button
                  key={pl.id}
                  className="win-ctx-item"
                  onClick={() => {
                    addTrackToLocalPlaylist(pl.id, track);
                    showToast(`已添加到「${pl.name}」`);
                    openPlaylistPicker(null);
                  }}
                >
                  <span className="win-ellipsis" style={{ flex: 1 }}>
                    {pl.name}
                  </span>
                  <span style={{ fontSize: 11.5, opacity: 0.6 }}>{pl.tracks.length} 首</span>
                </button>
              ))}
            </>
          )}

          {localPlaylists.length === 0 && myNeteasePlaylists.length === 0 && (
            <div style={{ textAlign: 'center', padding: 18, fontSize: 12.5, color: 'var(--win-text-secondary)' }}>
              在上方输入名称即可新建歌单
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
