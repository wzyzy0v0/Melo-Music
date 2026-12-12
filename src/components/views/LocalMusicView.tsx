import React, { useMemo, useState } from 'react';
import { Button, Input, Tab, TabList } from '@fluentui/react-components';
import {
  ArrowSync20Regular,
  Delete16Regular,
  FolderAdd20Regular,
  Pin16Filled,
  Pin16Regular,
  Play20Filled,
  Search20Regular,
} from '@fluentui/react-icons';
import { open } from '@tauri-apps/plugin-dialog';
import { isTauri, scanLocalMusicDirs } from '../../services/api';
import { audioEngine } from '../../services/audioEngine';
import { usePlayerStore } from '../../store/playerStore';
import { TrackTable } from '../TrackTable';

type LocalTab = 'all' | 'liked' | 'playlists';

export const LocalMusicView: React.FC = () => {
  const localDirs = usePlayerStore((s) => s.localDirs);
  const setLocalDirs = usePlayerStore((s) => s.setLocalDirs);
  const localTracks = usePlayerStore((s) => s.localTracks);
  const setLocalTracks = usePlayerStore((s) => s.setLocalTracks);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);
  const recentTracks = usePlayerStore((s) => s.recentTracks);
  const localPlaylists = usePlayerStore((s) => s.localPlaylists);
  const pinnedPlaylists = usePlayerStore((s) => s.pinnedPlaylists);
  const togglePinPlaylist = usePlayerStore((s) => s.togglePinPlaylist);
  const showToast = usePlayerStore((s) => s.showToast);

  const [subTab, setSubTab] = useState<LocalTab>('all');
  const [selectedLocalPlId, setSelectedLocalPlId] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [filter, setFilter] = useState('');

  const handleScan = async (dirs = localDirs) => {
    if (dirs.length === 0) {
      setLocalTracks([]);
      return;
    }
    setScanning(true);
    try {
      const tracks = await scanLocalMusicDirs(dirs);
      setLocalTracks(tracks);
      showToast(`已扫描 ${tracks.length} 首本地音乐`);
    } catch (err: any) {
      showToast(err?.message || '扫描失败');
    } finally {
      setScanning(false);
    }
  };

  const handleAddFolder = async () => {
    if (!isTauri()) {
      showToast('请在桌面端选择文件夹');
      return;
    }
    const selected = await open({
      directory: true,
      multiple: false,
      title: '选择本地音乐文件夹',
    });
    if (typeof selected === 'string' && selected) {
      const next = Array.from(new Set([...localDirs, selected]));
      setLocalDirs(next);
      await handleScan(next);
    }
  };

  const handleRemoveDir = async (dir: string) => {
    const next = localDirs.filter((d) => d !== dir);
    setLocalDirs(next);
    await handleScan(next);
  };

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return localTracks;
    return localTracks.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.album.toLowerCase().includes(q)
    );
  }, [localTracks, filter]);

  const likedTracks = useMemo(() => {
    const pool = new Map<string, (typeof localTracks)[number]>();
    for (const t of localTracks) pool.set(t.id, t);
    for (const t of recentTracks) if (!pool.has(t.id)) pool.set(t.id, t);
    for (const pl of localPlaylists) {
      for (const t of pl.tracks) if (!pool.has(t.id)) pool.set(t.id, t);
    }
    return likedTrackIds.map((id) => pool.get(id)).filter(Boolean) as typeof localTracks;
  }, [likedTrackIds, localTracks, recentTracks, localPlaylists]);

  const selectedLocalPl = localPlaylists.find((p) => p.id === selectedLocalPlId) || localPlaylists[0];

  return (
    <div>
      <div className="win-page-header">
        <h1 className="win-page-title">本地音乐</h1>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button appearance="primary" icon={<FolderAdd20Regular />} onClick={handleAddFolder}>
            添加文件夹
          </Button>
          <Button
            appearance="secondary"
            icon={<ArrowSync20Regular />}
            disabled={scanning || localDirs.length === 0}
            onClick={() => handleScan()}
          >
            {scanning ? '扫描中…' : '重新扫描'}
          </Button>
          {filtered.length > 0 && subTab === 'all' && (
            <Button
              appearance="subtle"
              icon={<Play20Filled />}
              onClick={() => audioEngine.playTrack(filtered[0], filtered)}
            >
              播放全部
            </Button>
          )}
        </div>
      </div>

      <div style={{ marginBottom: 14 }}>
        <TabList selectedValue={subTab} onTabSelect={(_, d) => setSubTab(d.value as LocalTab)}>
          <Tab value="all">全部本地 ({localTracks.length})</Tab>
          <Tab value="liked">我的收藏 ({likedTracks.length})</Tab>
          <Tab value="playlists">跨源歌单 ({localPlaylists.length})</Tab>
        </TabList>
      </div>

      {subTab === 'all' && (
        <>
          {localDirs.length > 0 && (
            <div className="win-card" style={{ marginBottom: 14 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {localDirs.map((dir) => (
                  <div
                    key={dir}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '4px 10px',
                      borderRadius: 6,
                      background: 'var(--win-nav-active)',
                      fontSize: 12,
                    }}
                  >
                    <span>{dir}</span>
                    <button
                      onClick={() => handleRemoveDir(dir)}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--win-text-secondary)',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        padding: 0,
                      }}
                      title="移除目录"
                    >
                      <Delete16Regular />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div style={{ marginBottom: 14, maxWidth: 340 }}>
            <Input
              style={{ width: '100%' }}
              contentBefore={<Search20Regular />}
              placeholder="筛选本地歌曲、歌手或专辑…"
              value={filter}
              onChange={(_, d) => setFilter(d.value)}
            />
          </div>

          <TrackTable
            tracks={filtered}
            emptyText={localDirs.length === 0 ? '点击「添加文件夹」扫描本地音乐' : '无匹配歌曲'}
          />
        </>
      )}

      {subTab === 'liked' && (
        <TrackTable tracks={likedTracks} emptyText="点击歌曲行的红心即可收藏到这里" />
      )}

      {subTab === 'playlists' && (
        localPlaylists.length === 0 ? (
          <div className="win-card" style={{ color: 'var(--win-text-secondary)', fontSize: 13 }}>
            在任意歌曲上点击「添加到歌单」即可创建跨源歌单
          </div>
        ) : (
          <div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14, alignItems: 'center' }}>
              {localPlaylists.map((pl) => (
                <Button
                  key={pl.id}
                  appearance={selectedLocalPl?.id === pl.id ? 'primary' : 'secondary'}
                  size="small"
                  onClick={() => setSelectedLocalPlId(pl.id)}
                >
                  {pl.name} ({pl.tracks.length})
                </Button>
              ))}
              {selectedLocalPl && (() => {
                const pinned = pinnedPlaylists.some(
                  (p) => p.id === selectedLocalPl.id && p.source === 'local'
                );
                return (
                  <Button
                    appearance="subtle"
                    size="small"
                    icon={pinned ? <Pin16Filled /> : <Pin16Regular />}
                    onClick={() => {
                      const nowPinned = togglePinPlaylist({
                        id: selectedLocalPl.id,
                        name: selectedLocalPl.name,
                        coverUrl: selectedLocalPl.tracks[0]?.coverUrl,
                        source: 'local',
                      });
                      showToast(nowPinned ? '已固定到侧栏' : '已取消侧栏固定');
                    }}
                  >
                    {pinned ? '已固定' : '固定到侧栏'}
                  </Button>
                );
              })()}
            </div>
            {selectedLocalPl && (
              <TrackTable tracks={selectedLocalPl.tracks} emptyText="歌单为空" />
            )}
          </div>
        )
      )}
    </div>
  );
};
