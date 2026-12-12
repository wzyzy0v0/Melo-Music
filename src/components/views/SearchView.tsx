import React, { useEffect, useState } from 'react';
import { Button, Input, Tab, TabList } from '@fluentui/react-components';
import { Search20Regular } from '@fluentui/react-icons';
import { appleApi, lxApi, neteaseApi, qqApi } from '../../services/api';
import { usePlayerStore } from '../../store/playerStore';
import type { Track } from '../../types/music';
import { TrackTable } from '../TrackTable';

type SearchScope = 'netease' | 'qq' | 'lx' | 'apple' | 'local';
type LxPlatform = 'tx' | 'kw' | 'kg';

export const SearchView: React.FC = () => {
  const searchQuery = usePlayerStore((s) => s.searchQuery);
  const setSearchQuery = usePlayerStore((s) => s.setSearchQuery);
  const localTracks = usePlayerStore((s) => s.localTracks);
  const visibleSources = usePlayerStore((s) => s.visibleSources);
  const showToast = usePlayerStore((s) => s.showToast);

  const initialScope: SearchScope = visibleSources.netease
    ? 'netease'
    : visibleSources.qq
    ? 'qq'
    : visibleSources.lx
    ? 'lx'
    : visibleSources.apple
    ? 'apple'
    : 'local';

  const [scope, setScope] = useState<SearchScope>(initialScope);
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
    <div>
      <div className="win-page-header">
        <h1 className="win-page-title">搜索</h1>
      </div>

      <div style={{ display: 'flex', gap: 8, marginBottom: 16, maxWidth: 540 }}>
        <Input
          style={{ flex: 1 }}
          contentBefore={<Search20Regular />}
          placeholder="输入歌曲名、歌手或专辑名…"
          value={searchQuery}
          onChange={(_, d) => setSearchQuery(d.value)}
          onKeyDown={(e) => e.key === 'Enter' && executeSearch()}
        />
        <Button appearance="primary" onClick={() => executeSearch()} disabled={loading}>
          {loading ? '搜索中…' : '搜索'}
        </Button>
      </div>

      <div style={{ marginBottom: 14 }}>
        <TabList selectedValue={scope} onTabSelect={(_, d) => setScope(d.value as SearchScope)}>
          {visibleSources.netease && <Tab value="netease">网易云 ({neteaseResults.length})</Tab>}
          {visibleSources.qq && <Tab value="qq">QQ 音乐 ({qqResults.length})</Tab>}
          {visibleSources.lx && <Tab value="lx">LX 音源 ({lxResults.length})</Tab>}
          {visibleSources.apple && <Tab value="apple">Apple Music ({appleResults.length})</Tab>}
          <Tab value="local">本地音乐 ({localResults.length})</Tab>
        </TabList>
      </div>

      {scope === 'lx' && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 14 }}>
          <span style={{ fontSize: 12.5, color: 'var(--win-text-secondary)' }}>LX 检索平台：</span>
          {(
            [
              { id: 'kw', label: '酷我 (kw)' },
              { id: 'kg', label: '酷狗 (kg)' },
              { id: 'tx', label: 'QQ 音乐 (tx)' },
            ] as const
          ).map((p) => (
            <Button
              key={p.id}
              size="small"
              appearance={lxPlatform === p.id ? 'primary' : 'secondary'}
              onClick={() => handleSwitchLxPlatform(p.id)}
            >
              {p.label}
            </Button>
          ))}
        </div>
      )}

      <TrackTable tracks={currentList} emptyText={loading ? '搜索中…' : '暂无结果'} />
    </div>
  );
};
