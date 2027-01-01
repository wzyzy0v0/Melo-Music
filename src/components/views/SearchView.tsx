import React, { useEffect, useState } from 'react';
import { ArrowDownload16Regular, Search16Regular } from '@fluentui/react-icons';
import { lxApi, neteaseApi } from '../../services/api';
import { audioEngine } from '../../services/audioEngine';
import { downloadTracksBatch } from '../../services/trackActions';
import { usePlayerStore } from '../../store/playerStore';
import type { Track } from '../../types/music';
import { TrackTable } from '../TrackTable';

type SearchScope = 'netease' | 'lx' | 'local';
type LxPlatform = 'tx' | 'kw' | 'kg';

export const SearchView: React.FC = () => {
  const searchQuery = usePlayerStore((s) => s.searchQuery);
  const setSearchQuery = usePlayerStore((s) => s.setSearchQuery);
  const primarySource = usePlayerStore((s) => s.primarySource);
  const localTracks = usePlayerStore((s) => s.localTracks);
  const visibleSources = usePlayerStore((s) => s.visibleSources);
  const showToast = usePlayerStore((s) => s.showToast);

  const orderedScopes: Array<{ id: SearchScope; label: string; isPrimary?: boolean }> = [];
  const addScope = (id: SearchScope, label: string, enabled: boolean) => {
    if (!enabled) return;
    orderedScopes.push({ id, label, isPrimary: id === primarySource });
  };
  addScope('netease', '网易云', visibleSources.netease);
  addScope('local', '本地音乐', true);
  addScope('lx', 'LX 补充源', visibleSources.lx);
  orderedScopes.sort((a, b) => (a.isPrimary ? -1 : b.isPrimary ? 1 : 0));

  const [scope, setScope] = useState<SearchScope>(orderedScopes[0]?.id || 'local');
  const [lxPlatform, setLxPlatform] = useState<LxPlatform>('tx');
  const [loading, setLoading] = useState(false);
  const [neteaseResults, setNeteaseResults] = useState<Track[]>([]);
  const [lxResults, setLxResults] = useState<Track[]>([]);

  const executeSearch = async (q = searchQuery, platform = lxPlatform) => {
    const keyword = q.trim();
    if (!keyword) return;
    setLoading(true);
    try {
      const [ncmRes, lxRes] = await Promise.all([
        visibleSources.netease
          ? neteaseApi.search(keyword, 30).catch(() => ({ songs: [] }))
          : Promise.resolve({ songs: [] }),
        visibleSources.lx
          ? lxApi.search(keyword, platform, 30).catch(() => ({ songs: [] }))
          : Promise.resolve({ songs: [] }),
      ]);
      const ncmSongs = ncmRes.songs || [];
      const lxSongs = lxRes.songs || [];
      setNeteaseResults(ncmSongs);
      setLxResults(lxSongs);
      const preList = scope === 'lx' ? lxSongs : ncmSongs;
      preList.slice(0, 2).forEach((t) => audioEngine.prefetchTrackUrl(t));
    } catch (err: any) {
      showToast(err?.message || '搜索失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (searchQuery.trim()) {
      executeSearch(searchQuery);
    }
  }, []);

  const handleSwitchLxPlatform = async (nextPlat: LxPlatform) => {
    setLxPlatform(nextPlat);
    if (!searchQuery.trim()) return;
    setLoading(true);
    try {
      const res = await lxApi.search(searchQuery.trim(), nextPlat, 30).catch(() => ({ songs: [] }));
      const lxSongs = res.songs || [];
      setLxResults(lxSongs);
      lxSongs.slice(0, 2).forEach((t) => audioEngine.prefetchTrackUrl(t));
    } finally {
      setLoading(false);
    }
  };

  const localResults = searchQuery.trim()
    ? localTracks.filter(
        (t) =>
          t.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
          t.artist.toLowerCase().includes(searchQuery.toLowerCase()) ||
          t.album.toLowerCase().includes(searchQuery.toLowerCase())
      )
    : [];

  const counts: Record<SearchScope, number> = {
    netease: neteaseResults.length,
    lx: lxResults.length,
    local: localResults.length,
  };

  const currentList =
    scope === 'netease'
      ? neteaseResults
      : scope === 'lx'
      ? lxResults
      : localResults;

  return (
    <div style={{ maxWidth: 1120 }}>
      <div className="win-view-head">
        <div>
          <h1 className="win-page-title">跨源搜索</h1>
          <p className="win-page-subtitle">主音源优先呈现，其余补充音源同步检索无版权曲目</p>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 10, marginBottom: 18, maxWidth: 580, alignItems: 'center' }}>
        <div className="win-search-capsule" style={{ flex: 1, height: 38, maxWidth: 'none' }}>
          <Search16Regular style={{ flexShrink: 0, opacity: 0.72 }} />
          <input
            placeholder="输入歌曲名、歌手或专辑名…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && executeSearch()}
          />
        </div>
        <button className="win-btn-primary" style={{ height: 38 }} onClick={() => executeSearch()} disabled={loading}>
          {loading ? '搜索中…' : '搜索'}
        </button>
      </div>

      <div style={{ marginBottom: 16, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div className="win-pivot-bar" role="tablist">
          {orderedScopes.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={scope === item.id}
              className={`win-pivot-btn ${scope === item.id ? 'active' : ''}`}
              onClick={() => setScope(item.id)}
            >
              {item.label}
              {item.isPrimary ? ' · 主' : ''} ({counts[item.id]})
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {scope === 'lx' && (
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <span style={{ fontSize: 12, color: 'var(--win-text-tertiary)' }}>平台</span>
              {(
                [
                  { id: 'kw', label: '酷我' },
                  { id: 'kg', label: '酷狗' },
                  { id: 'tx', label: 'QQ' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  className={`win-btn-subtle ${lxPlatform === p.id ? 'active' : ''}`}
                  style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                  onClick={() => handleSwitchLxPlatform(p.id)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          )}
          {scope !== 'local' && currentList.length > 0 && (
            <button
              type="button"
              className="win-btn-subtle"
              style={{ height: 28, padding: '0 10px', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 5 }}
              onClick={() => downloadTracksBatch(currentList)}
            >
              <ArrowDownload16Regular />
              <span>批量下载 ({currentList.length})</span>
            </button>
          )}
        </div>
      </div>

      <TrackTable tracks={currentList} emptyText={loading ? '搜索中…' : '输入关键词开始跨源检索'} />
    </div>
  );
};
