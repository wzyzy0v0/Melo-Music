import React, { useEffect, useState } from 'react';
import { Search16Regular } from '@fluentui/react-icons';
import { appleApi, lxApi, neteaseApi, qqApi } from '../../services/api';
import { usePlayerStore } from '../../store/playerStore';
import type { Track } from '../../types/music';
import { TrackTable } from '../TrackTable';

type SearchScope = 'netease' | 'qq' | 'lx' | 'apple' | 'local';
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
  addScope('qq', 'QQ 音乐', visibleSources.qq);
  addScope('local', '本地音乐', true);
  addScope('apple', 'Apple Music', visibleSources.apple);
  addScope('lx', 'LX 补充源', visibleSources.lx);
  orderedScopes.sort((a, b) => (a.isPrimary ? -1 : b.isPrimary ? 1 : 0));

  const [scope, setScope] = useState<SearchScope>(orderedScopes[0]?.id || 'local');
  const [lxPlatform, setLxPlatform] = useState<LxPlatform>('tx');
  const [loading, setLoading] = useState(false);
  const [neteaseResults, setNeteaseResults] = useState<Track[]>([]);
  const [qqResults, setQqResults] = useState<Track[]>([]);
  const [lxResults, setLxResults] = useState<Track[]>([]);
  const [appleResults, setAppleResults] = useState<Track[]>([]);

  const executeSearch = async (q = searchQuery, platform = lxPlatform) => {
    const keyword = q.trim();
    if (!keyword) return;
    setLoading(true);
    try {
      const [ncmRes, qqRes, lxRes, amRes] = await Promise.all([
        visibleSources.netease
          ? neteaseApi.search(keyword, 30).catch(() => ({ songs: [] }))
          : Promise.resolve({ songs: [] }),
        visibleSources.qq
          ? qqApi.search(keyword, 30).catch(() => ({ songs: [] }))
          : Promise.resolve({ songs: [] }),
        visibleSources.lx
          ? lxApi.search(keyword, platform, 30).catch(() => ({ songs: [] }))
          : Promise.resolve({ songs: [] }),
        visibleSources.apple
          ? appleApi.search(keyword).catch(() => ({ songs: [] }))
          : Promise.resolve({ songs: [] }),
      ]);
      setNeteaseResults(ncmRes.songs || []);
      setQqResults(qqRes.songs || []);
      setLxResults(lxRes.songs || []);
      setAppleResults(amRes.songs || []);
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
      setLxResults(res.songs || []);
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
    qq: qqResults.length,
    lx: lxResults.length,
    apple: appleResults.length,
    local: localResults.length,
  };

  const currentList =
    scope === 'netease'
      ? neteaseResults
      : scope === 'qq'
      ? qqResults
      : scope === 'lx'
      ? lxResults
      : scope === 'apple'
      ? appleResults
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
      </div>

      <TrackTable tracks={currentList} emptyText={loading ? '搜索中…' : '输入关键词开始跨源检索'} />
    </div>
  );
};
