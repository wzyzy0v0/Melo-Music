import React, { useEffect, useState } from 'react';
import { Button, Input, Tab, TabList } from '@fluentui/react-components';
import { Search20Regular } from '@fluentui/react-icons';
import { appleApi, neteaseApi } from '../../services/api';
import { usePlayerStore } from '../../store/playerStore';
import type { Track } from '../../types/music';
import { TrackTable } from '../TrackTable';

type SearchScope = 'netease' | 'lx' | 'apple' | 'local';

export const SearchView: React.FC = () => {
  const searchQuery = usePlayerStore((s) => s.searchQuery);
  const setSearchQuery = usePlayerStore((s) => s.setSearchQuery);
  const localTracks = usePlayerStore((s) => s.localTracks);
  const showToast = usePlayerStore((s) => s.showToast);

  const [scope, setScope] = useState<SearchScope>('netease');
  const [loading, setLoading] = useState(false);
  const [neteaseResults, setNeteaseResults] = useState<Track[]>([]);
  const [appleResults, setAppleResults] = useState<Track[]>([]);

  const executeSearch = async (q = searchQuery) => {
    const keyword = q.trim();
    if (!keyword) return;
    setLoading(true);
    try {
      const [ncmRes, amRes] = await Promise.all([
        neteaseApi.search(keyword, 30).catch(() => ({ songs: [] })),
        appleApi.search(keyword).catch(() => ({ songs: [] })),
      ]);
      setNeteaseResults(ncmRes.songs || []);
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

  const localResults = searchQuery.trim()
    ? localTracks.filter(
        (t) =>
          t.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
          t.artist.toLowerCase().includes(searchQuery.toLowerCase()) ||
          t.album.toLowerCase().includes(searchQuery.toLowerCase())
      )
    : [];

  const lxResults: Track[] = neteaseResults.map((s) => ({
    ...s,
    id: `lx_${s.rawId}`,
    source: 'lx',
    lxPlatform: 'wy',
    format: 'LX 解析',
  }));

  const currentList =
    scope === 'netease'
      ? neteaseResults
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

      <div style={{ marginBottom: 16 }}>
        <TabList selectedValue={scope} onTabSelect={(_, d) => setScope(d.value as SearchScope)}>
          <Tab value="netease">网易云 ({neteaseResults.length})</Tab>
          <Tab value="lx">LX 音源直播 ({lxResults.length})</Tab>
          <Tab value="apple">Apple Music ({appleResults.length})</Tab>
          <Tab value="local">本地音乐 ({localResults.length})</Tab>
        </TabList>
      </div>

      <TrackTable
        tracks={currentList}
        emptyText={loading ? '搜索中…' : '暂无结果'}
      />
    </div>
  );
};
