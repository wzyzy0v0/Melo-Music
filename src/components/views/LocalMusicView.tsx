import React, { useMemo, useState } from 'react';
import { Button, Dropdown, Input, Option, Tab, TabList } from '@fluentui/react-components';
import {
  ArrowSync20Regular,
  Delete16Regular,
  Filter16Regular,
  Folder20Regular,
  FolderAdd20Regular,
  FolderProhibited16Regular,
  Pin16Filled,
  Pin16Regular,
  Play20Filled,
  Search20Regular,
  Sparkle20Regular,
} from '@fluentui/react-icons';
import { open } from '@tauri-apps/plugin-dialog';
import { isTauri, moveFileToTrash, scanLocalMusicDirs } from '../../services/api';
import { audioEngine } from '../../services/audioEngine';
import { usePlayerStore } from '../../store/playerStore';
import type { Track } from '../../types/music';
import { TrackTable } from '../TrackTable';

type LocalTab = 'all' | 'albums' | 'folders' | 'dedupe' | 'liked' | 'playlists';
type AlbumWallSort = 'forgotten' | 'random' | 'name';

function getParentFolder(filePath?: string): string {
  if (!filePath) return '未知目录';
  const norm = filePath.replace(/\//g, '\\');
  const idx = norm.lastIndexOf('\\');
  return idx > 0 ? norm.slice(0, idx) : norm;
}

function getFolderName(dirPath: string): string {
  const clean = dirPath.replace(/[\\/]+$/, '');
  const idx = Math.max(clean.lastIndexOf('\\'), clean.lastIndexOf('/'));
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

function normKey(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s\-_()（）【】[\].,·'"!?！？/\\&、]+/g, '');
}

function scoreTrackQuality(t: Track): number {
  let score = 0;
  if (t.lossless) score += 10000;
  const fmt = (t.format || '').toUpperCase();
  if (fmt === 'FLAC' || fmt === 'WAV' || fmt === 'ALAC' || fmt === 'AIFF') score += 3000;
  if (t.bitDepth && t.bitDepth >= 24) score += 2000;
  if (t.sampleRateHz) score += Math.min(2000, Math.round(t.sampleRateHz / 50));
  if (t.bitrateKbps) score += Math.min(2000, t.bitrateKbps);
  if (t.coverUrl) score += 100;
  return score;
}

export const LocalMusicView: React.FC = () => {
  const localDirs = usePlayerStore((s) => s.localDirs);
  const setLocalDirs = usePlayerStore((s) => s.setLocalDirs);
  const localTracks = usePlayerStore((s) => s.localTracks);
  const setLocalTracks = usePlayerStore((s) => s.setLocalTracks);
  const primarySource = usePlayerStore((s) => s.primarySource);
  const setPrimarySource = usePlayerStore((s) => s.setPrimarySource);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);
  const recentTracks = usePlayerStore((s) => s.recentTracks);
  const localPlaylists = usePlayerStore((s) => s.localPlaylists);
  const pinnedPlaylists = usePlayerStore((s) => s.pinnedPlaylists);
  const togglePinPlaylist = usePlayerStore((s) => s.togglePinPlaylist);
  const localHiddenPaths = usePlayerStore((s) => s.localHiddenPaths);
  const localBlacklistDirs = usePlayerStore((s) => s.localBlacklistDirs);
  const setLocalBlacklistDirs = usePlayerStore((s) => s.setLocalBlacklistDirs);
  const localMinDurationSec = usePlayerStore((s) => s.localMinDurationSec);
  const setLocalMinDurationSec = usePlayerStore((s) => s.setLocalMinDurationSec);
  const removeTrackFromLocalList = usePlayerStore((s) => s.removeTrackFromLocalList);
  const restoreHiddenLocalTracks = usePlayerStore((s) => s.restoreHiddenLocalTracks);
  const toggleLikedLocalId = usePlayerStore((s) => s.toggleLikedLocalId);
  const removeTrackFromLocalPlaylist = usePlayerStore((s) => s.removeTrackFromLocalPlaylist);
  const listeningStats = usePlayerStore((s) => s.listeningStats);
  const showToast = usePlayerStore((s) => s.showToast);

  const [subTab, setSubTab] = useState<LocalTab>('all');
  const [albumSort, setAlbumSort] = useState<AlbumWallSort>('forgotten');
  const [albumShuffleSeed, setAlbumShuffleSeed] = useState(1);
  const [selectedLocalPlId, setSelectedLocalPlId] = useState<string | null>(null);
  const [selectedFolder, setSelectedFolder] = useState<string>('');
  const [showFilterBox, setShowFilterBox] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [matchingAll, setMatchingAll] = useState(false);
  const [cleaningDupes, setCleaningDupes] = useState(false);
  const [filter, setFilter] = useState('');

  // Apply blacklist directories + minimum duration filter
  const visibleLocalTracks = useMemo(() => {
    const blackNorm = localBlacklistDirs.map((d) => d.replace(/\//g, '\\').toLowerCase().replace(/\\+$/, ''));
    const minMs = localMinDurationSec * 1000;
    return localTracks.filter((t) => {
      if (minMs > 0 && t.durationMs > 0 && t.durationMs < minMs) return false;
      if (blackNorm.length > 0 && t.localPath) {
        const p = t.localPath.replace(/\//g, '\\').toLowerCase();
        if (blackNorm.some((b) => p === b || p.startsWith(`${b}\\`))) return false;
      }
      return true;
    });
  }, [localTracks, localBlacklistDirs, localMinDurationSec]);

  // Album cover wall aggregation with "Least Recently Played" (forgotten) discovery
  const albumGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        album: string;
        artist: string;
        coverUrl: string;
        tracks: Track[];
        lastPlayedAt: number;
      }
    >();
    const stats = listeningStats.tracks || {};
    for (const t of visibleLocalTracks) {
      const albumName = (t.album || '未知专辑').trim();
      const artistName = (t.artist || '未知艺术家').trim();
      const key = `${albumName.toLowerCase()}__${artistName.split('/')[0].trim().toLowerCase()}`;
      const lp = stats[t.id]?.lastPlayedAt || 0;
      const existing = map.get(key);
      if (existing) {
        existing.tracks.push(t);
        if (!existing.coverUrl && t.coverUrl) existing.coverUrl = t.coverUrl;
        if (lp > existing.lastPlayedAt) existing.lastPlayedAt = lp;
      } else {
        map.set(key, {
          key,
          album: albumName,
          artist: artistName,
          coverUrl: t.coverUrl || '',
          tracks: [t],
          lastPlayedAt: lp,
        });
      }
    }
    const list = Array.from(map.values());
    if (albumSort === 'forgotten') {
      list.sort((a, b) => a.lastPlayedAt - b.lastPlayedAt || b.tracks.length - a.tracks.length);
    } else if (albumSort === 'random') {
      list.sort((a, b) => {
        const ha = Math.sin(a.key.length * 17.3 + albumShuffleSeed * 31.7 + a.album.charCodeAt(0));
        const hb = Math.sin(b.key.length * 17.3 + albumShuffleSeed * 31.7 + b.album.charCodeAt(0));
        return ha - hb;
      });
    } else {
      list.sort((a, b) => a.album.localeCompare(b.album, 'zh-CN'));
    }
    return list;
  }, [visibleLocalTracks, listeningStats, albumSort, albumShuffleSeed]);

  const excludedCount = localTracks.length - visibleLocalTracks.length;

  const folderGroups = useMemo(() => {
    const map = new Map<string, Track[]>();
    for (const t of visibleLocalTracks) {
      const dir = getParentFolder(t.localPath);
      const list = map.get(dir) || [];
      list.push(t);
      map.set(dir, list);
    }
    return Array.from(map.entries())
      .map(([dir, tracks]) => ({
        dir,
        name: getFolderName(dir),
        tracks,
      }))
      .sort((a, b) => a.dir.localeCompare(b.dir, 'zh-CN'));
  }, [visibleLocalTracks]);

  const activeFolderGroup =
    folderGroups.find((g) => g.dir === selectedFolder) || folderGroups[0] || null;

  // Duplicate track detection grouped by normalized title + artist
  const duplicateGroups = useMemo(() => {
    const map = new Map<string, Track[]>();
    for (const t of visibleLocalTracks) {
      const key = `${normKey(t.title)}__${normKey(t.artist === '未知艺术家' ? '' : t.artist)}`;
      if (!normKey(t.title)) continue;
      const list = map.get(key) || [];
      list.push(t);
      map.set(key, list);
    }
    return Array.from(map.entries())
      .filter(([, list]) => list.length > 1)
      .map(([key, list]) => {
        const sorted = [...list].sort((a, b) => scoreTrackQuality(b) - scoreTrackQuality(a));
        return {
          key,
          title: sorted[0].title,
          artist: sorted[0].artist,
          bestId: sorted[0].id,
          tracks: sorted,
        };
      })
      .sort((a, b) => b.tracks.length - a.tracks.length);
  }, [visibleLocalTracks]);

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

  const handleAddBlacklistDir = async (directPath?: string) => {
    let target = directPath;
    if (!target) {
      if (!isTauri()) return;
      const picked = await open({
        directory: true,
        multiple: false,
        title: '选择要排除的黑名单文件夹（如语音/铃声目录）',
      });
      if (typeof picked === 'string' && picked) target = picked;
    }
    if (!target) return;
    const next = Array.from(new Set([...localBlacklistDirs, target]));
    setLocalBlacklistDirs(next);
    showToast(`已将目录加入黑名单：${getFolderName(target)}`);
  };

  const handleRemoveDir = async (dir: string) => {
    const next = localDirs.filter((d) => d !== dir);
    setLocalDirs(next);
    await handleScan(next);
  };

  const handleBatchSmartMatch = async () => {
    const missing = visibleLocalTracks.filter(
      (t) => !t.coverUrl || !t.album || t.album === '本地音乐'
    );
    if (missing.length === 0) {
      showToast('所有本地歌曲都已有封面与专辑信息');
      return;
    }
    setMatchingAll(true);
    let okCount = 0;
    try {
      const batch = missing.slice(0, 30);
      for (const t of batch) {
        const r = await audioEngine.smartMatchLocalTrackMeta(t, false).catch(() => ({
          matched: false,
          track: t,
          message: '',
        }));
        if (r.matched) okCount++;
      }
      showToast(`智能匹配完成：已补全 ${okCount} / ${batch.length} 首封面与专辑`);
    } finally {
      setMatchingAll(false);
    }
  };

  const handleTrashDuplicate = async (t: Track) => {
    if (!t.localPath) {
      removeTrackFromLocalList(t);
      return;
    }
    try {
      await moveFileToTrash(t.localPath);
      removeTrackFromLocalList(t);
      showToast(`已将重复文件移入回收站：${t.title}`);
    } catch (err: any) {
      showToast(err?.message || '移入回收站失败');
    }
  };

  const handleCleanAllRedundant = async () => {
    const redundant = duplicateGroups.flatMap((g) => g.tracks.slice(1));
    if (redundant.length === 0) return;
    setCleaningDupes(true);
    let ok = 0;
    try {
      for (const t of redundant) {
        if (t.localPath) {
          try {
            await moveFileToTrash(t.localPath);
            removeTrackFromLocalList(t);
            ok++;
          } catch {}
        }
      }
      showToast(`去重完成：已将 ${ok} 个低音质重复文件安全移入回收站`);
    } finally {
      setCleaningDupes(false);
    }
  };

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return visibleLocalTracks;
    return visibleLocalTracks.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.album.toLowerCase().includes(q)
    );
  }, [visibleLocalTracks, filter]);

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
      <div className="win-view-head">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h1 className="win-page-title">本地音乐</h1>
            {primarySource === 'local' && (
              <span className="win-source-role-pill primary">主音源</span>
            )}
          </div>
          <p className="win-page-subtitle">
            {visibleLocalTracks.length} 首本地曲目{excludedCount > 0 ? ` · 已过滤 ${excludedCount} 首` : ''}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {primarySource !== 'local' && (
            <button
              className="win-btn-subtle"
              onClick={() => {
                setPrimarySource('local');
                showToast('已将本地音乐设为主音源');
              }}
            >
              设为主音源
            </button>
          )}
          <button className="win-btn-primary" onClick={handleAddFolder}>
            <FolderAdd20Regular />
            <span>添加文件夹</span>
          </button>
          <button
            className="win-btn-subtle"
            disabled={scanning || localDirs.length === 0}
            onClick={() => handleScan()}
          >
            <ArrowSync20Regular />
            <span>{scanning ? '扫描中…' : '重新扫描'}</span>
          </button>
          <button
            className={`win-btn-subtle ${showFilterBox || excludedCount > 0 ? 'active' : ''}`}
            onClick={() => setShowFilterBox((v) => !v)}
          >
            <Filter16Regular />
            <span>过滤规则{excludedCount > 0 ? ` (已滤 ${excludedCount})` : ''}</span>
          </button>
          {filtered.length > 0 && subTab === 'all' && (
            <>
              <Button
                appearance="secondary"
                icon={<Sparkle20Regular />}
                disabled={matchingAll}
                onClick={handleBatchSmartMatch}
              >
                {matchingAll ? '匹配中…' : '智能补全封面'}
              </Button>
              <Button
                appearance="subtle"
                icon={<Play20Filled />}
                onClick={() => audioEngine.playTrack(filtered[0], filtered)}
              >
                播放全部
              </Button>
            </>
          )}
          {localHiddenPaths.length > 0 && subTab === 'all' && (
            <Button
              appearance="subtle"
              onClick={async () => {
                restoreHiddenLocalTracks();
                await handleScan();
                showToast('已恢复隐藏的本地歌曲');
              }}
            >
              恢复移除 ({localHiddenPaths.length})
            </Button>
          )}
        </div>
      </div>

      {showFilterBox && (
        <div className="win-card" style={{ marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', marginBottom: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 500 }}>最短时长过滤：</span>
              <Dropdown
                size="small"
                value={localMinDurationSec === 0 ? '不过滤' : `跳过小于 ${localMinDurationSec} 秒`}
                selectedOptions={[String(localMinDurationSec)]}
                onOptionSelect={(_, d) => setLocalMinDurationSec(Number(d.optionValue || 0))}
                style={{ minWidth: 150 }}
              >
                <Option value="0">不过滤</Option>
                <Option value="15">跳过小于 15 秒</Option>
                <Option value="30">跳过小于 30 秒</Option>
                <Option value="60">跳过小于 60 秒</Option>
              </Dropdown>
            </div>

            <Button
              appearance="secondary"
              size="small"
              icon={<FolderProhibited16Regular />}
              onClick={() => handleAddBlacklistDir()}
            >
              添加黑名单目录
            </Button>
          </div>

          {localBlacklistDirs.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {localBlacklistDirs.map((dir) => (
                <div
                  key={dir}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '3px 9px',
                    borderRadius: 6,
                    background: 'rgba(232, 93, 104, 0.14)',
                    color: 'var(--win-text-primary)',
                    fontSize: 12,
                  }}
                >
                  <span>排除：{dir}</span>
                  <button
                    onClick={() => setLocalBlacklistDirs(localBlacklistDirs.filter((d) => d !== dir))}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: 'inherit',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      padding: 0,
                    }}
                    title="移除黑名单"
                  >
                    <Delete16Regular />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div style={{ marginBottom: 14 }}>
        <TabList selectedValue={subTab} onTabSelect={(_, d) => setSubTab(d.value as LocalTab)}>
          <Tab value="all">全部本地 ({visibleLocalTracks.length})</Tab>
          <Tab value="albums">专辑墙 ({albumGroups.length})</Tab>
          <Tab value="folders">按文件夹 ({folderGroups.length})</Tab>
          <Tab value="dedupe">
            曲库去重{duplicateGroups.length > 0 ? ` (${duplicateGroups.length} 组)` : ''}
          </Tab>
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
            removeLabel="从本地列表移除"
            onRemoveTrack={(t) => {
              removeTrackFromLocalList(t);
              showToast(`已从列表移除：${t.title}`);
            }}
          />
        </>
      )}

      {subTab === 'albums' && (
        albumGroups.length === 0 ? (
          <div className="win-card" style={{ color: 'var(--win-text-secondary)', fontSize: 13 }}>
            暂无本地专辑，请先添加音乐文件夹扫描
          </div>
        ) : (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
              <Button
                size="small"
                appearance={albumSort === 'forgotten' ? 'primary' : 'secondary'}
                onClick={() => setAlbumSort('forgotten')}
              >
                最久未听
              </Button>
              <Button
                size="small"
                appearance={albumSort === 'random' ? 'primary' : 'secondary'}
                onClick={() => {
                  setAlbumSort('random');
                  setAlbumShuffleSeed((s) => s + 1);
                }}
              >
                随机翻牌
              </Button>
              <Button
                size="small"
                appearance={albumSort === 'name' ? 'primary' : 'secondary'}
                onClick={() => setAlbumSort('name')}
              >
                按名称
              </Button>
              <span style={{ fontSize: 12, color: 'var(--win-text-tertiary)', marginLeft: 4 }}>
                点击任意封面直接整张专辑播放
              </span>
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(168px, 1fr))',
                gap: 16,
              }}
            >
              {albumGroups.map((alb) => (
                <div
                  key={alb.key}
                  className="win-playlist-card"
                  style={{ cursor: 'pointer' }}
                  onClick={() => {
                    if (alb.tracks.length > 0) {
                      audioEngine.playTrack(alb.tracks[0], alb.tracks);
                      showToast(`开始播放整张专辑：${alb.album}`);
                    }
                  }}
                >
                  <div className="win-playlist-cover" style={{ aspectRatio: '1 / 1' }}>
                    {alb.coverUrl ? (
                      <img src={alb.coverUrl} alt={alb.album} loading="lazy" />
                    ) : (
                      <div
                        style={{
                          width: '100%',
                          height: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          background: 'var(--win-subtle-bg)',
                          color: 'var(--win-text-tertiary)',
                          fontSize: 28,
                        }}
                      >
                        ♪
                      </div>
                    )}
                  </div>
                  <div className="win-playlist-title" title={alb.album}>
                    {alb.album}
                  </div>
                  <div className="win-playlist-meta">
                    {alb.artist} · {alb.tracks.length} 首
                    {alb.lastPlayedAt === 0 ? ' · 未播过' : ''}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )
      )}

      {subTab === 'folders' && (
        folderGroups.length === 0 ? (
          <div className="win-card" style={{ color: 'var(--win-text-secondary)', fontSize: 13 }}>
            暂无本地文件夹，请先点击「添加文件夹」扫描
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', gap: 16, alignItems: 'start' }}>
            <div className="win-card" style={{ padding: 8, maxHeight: '66vh', overflowY: 'auto' }}>
              {folderGroups.map((g) => {
                const active = activeFolderGroup?.dir === g.dir;
                return (
                  <div
                    key={g.dir}
                    onClick={() => setSelectedFolder(g.dir)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '8px 10px',
                      borderRadius: 8,
                      cursor: 'pointer',
                      background: active ? 'var(--win-nav-active)' : 'transparent',
                      marginBottom: 2,
                    }}
                    title={g.dir}
                  >
                    <Folder20Regular style={{ flexShrink: 0, color: active ? 'var(--win-accent)' : undefined }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="win-ellipsis" style={{ fontSize: 13, fontWeight: active ? 600 : 400 }}>
                        {g.name}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--win-text-secondary)' }}>
                        {g.tracks.length} 首
                      </div>
                    </div>
                    <button
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--win-text-secondary)',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        padding: 3,
                      }}
                      title="将该目录加入黑名单过滤"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleAddBlacklistDir(g.dir);
                      }}
                    >
                      <FolderProhibited16Regular />
                    </button>
                  </div>
                );
              })}
            </div>

            <div>
              {activeFolderGroup && (
                <>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      marginBottom: 10,
                      gap: 10,
                    }}
                  >
                    <div className="win-ellipsis" style={{ fontSize: 12.5, color: 'var(--win-text-secondary)' }}>
                      {activeFolderGroup.dir}
                    </div>
                    <Button
                      appearance="subtle"
                      size="small"
                      icon={<Play20Filled />}
                      onClick={() =>
                        audioEngine.playTrack(activeFolderGroup.tracks[0], activeFolderGroup.tracks)
                      }
                    >
                      播放该目录
                    </Button>
                  </div>
                  <TrackTable
                    tracks={activeFolderGroup.tracks}
                    removeLabel="从本地列表移除"
                    onRemoveTrack={(t) => {
                      removeTrackFromLocalList(t);
                      showToast(`已从列表移除：${t.title}`);
                    }}
                  />
                </>
              )}
            </div>
          </div>
        )
      )}

      {subTab === 'dedupe' && (
        duplicateGroups.length === 0 ? (
          <div className="win-card" style={{ textAlign: 'center', padding: '44px 20px' }}>
            <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 6 }}>本地曲库很干净，没有检测到重复歌曲</div>
            <div style={{ fontSize: 12.5, color: 'var(--win-text-secondary)' }}>
              系统会自动按歌名和歌手比对，找出同一首歌的不同码率或重复副本
            </div>
          </div>
        ) : (
          <div>
            <div
              className="win-card"
              style={{
                marginBottom: 14,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ fontSize: 13 }}>
                共发现 <strong>{duplicateGroups.length}</strong> 组重复曲目，系统已自动按「无损 &gt; 高采样 &gt; 高码率」标出推荐保留版本
              </div>
              <Button
                appearance="primary"
                size="small"
                icon={<Delete16Regular />}
                disabled={cleaningDupes}
                onClick={handleCleanAllRedundant}
              >
                {cleaningDupes ? '清理中…' : '一键将多余低音质移入回收站'}
              </Button>
            </div>

            <div className="win-settings-stack">
              {duplicateGroups.map((g) => (
                <div key={g.key} className="win-card" style={{ padding: '12px 14px' }}>
                  <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 8 }}>
                    {g.title} — <span style={{ fontWeight: 400, opacity: 0.78 }}>{g.artist}</span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {g.tracks.map((t, i) => {
                      const isBest = t.id === g.bestId;
                      return (
                        <div
                          key={`${t.id}_${i}`}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 10,
                            padding: '6px 10px',
                            borderRadius: 8,
                            background: isBest ? 'rgba(96, 205, 255, 0.1)' : 'var(--win-nav-hover)',
                          }}
                        >
                          <span
                            className={`win-status-pill ${isBest ? 'accent' : ''}`}
                            style={{ flexShrink: 0 }}
                          >
                            {isBest ? '推荐保留' : '重复项'}
                          </span>
                          <span style={{ fontSize: 12, fontWeight: 600, flexShrink: 0 }}>
                            {t.format || 'AUDIO'}
                            {t.bitrateKbps ? ` · ${t.bitrateKbps}kbps` : ''}
                            {t.sampleRateHz ? ` · ${(t.sampleRateHz / 1000).toFixed(1)}kHz` : ''}
                          </span>
                          <span
                            className="win-ellipsis"
                            style={{ flex: 1, fontSize: 11.5, color: 'var(--win-text-secondary)' }}
                            title={t.localPath}
                          >
                            {t.localPath}
                          </span>
                          <Button
                            appearance="subtle"
                            size="small"
                            onClick={() => audioEngine.playTrack(t, g.tracks)}
                          >
                            试听
                          </Button>
                          {!isBest && (
                            <>
                              <Button
                                appearance="subtle"
                                size="small"
                                onClick={() => {
                                  removeTrackFromLocalList(t);
                                  showToast('已从列表移除');
                                }}
                              >
                                仅移出列表
                              </Button>
                              <Button
                                appearance="secondary"
                                size="small"
                                icon={<Delete16Regular />}
                                onClick={() => handleTrashDuplicate(t)}
                              >
                                移入回收站
                              </Button>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )
      )}

      {subTab === 'liked' && (
        <TrackTable
          tracks={likedTracks}
          emptyText="点击歌曲行的红心即可收藏到这里"
          removeLabel="从收藏列表移除"
          onRemoveTrack={(t) => {
            toggleLikedLocalId(t.id);
            showToast(`已移出我的收藏：${t.title}`);
          }}
        />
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
              <TrackTable
                tracks={selectedLocalPl.tracks}
                emptyText="歌单为空"
                removeLabel="从歌单移除"
                onRemoveTrack={(t) => {
                  removeTrackFromLocalPlaylist(selectedLocalPl.id, t.id);
                  showToast(`已从「${selectedLocalPl.name}」移除：${t.title}`);
                }}
              />
            )}
          </div>
        )
      )}
    </div>
  );
};
