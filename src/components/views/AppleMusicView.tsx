import React, { useEffect, useState } from 'react';
import { Button, Input, Tab, TabList } from '@fluentui/react-components';
import {
  ArrowSync20Regular,
  EyeOff20Regular,
  Next20Filled,
  Open20Regular,
  Pause20Filled,
  Play20Filled,
  Previous20Filled,
  Search20Regular,
} from '@fluentui/react-icons';
import {
  appleApi,
  appleMusicExec,
  hideAppleMusicWindow,
  openAppleMusicWindow,
  resetAppleMusicWindow,
} from '../../services/api';
import { usePlayerStore } from '../../store/playerStore';
import type { PlaylistSummary, Track } from '../../types/music';
import { TrackTable } from '../TrackTable';

type AmTab = 'library' | 'playlists' | 'recent' | 'search';

export const AppleMusicView: React.FC = () => {
  const appleStatus = usePlayerStore((s) => s.appleStatus);
  const primarySource = usePlayerStore((s) => s.primarySource);
  const setPrimarySource = usePlayerStore((s) => s.setPrimarySource);
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const showToast = usePlayerStore((s) => s.showToast);

  const [subTab, setSubTab] = useState<AmTab>('library');
  const [librarySongs, setLibrarySongs] = useState<Track[]>([]);
  const [recentSongs, setRecentSongs] = useState<Track[]>([]);
  const [libraryPlaylists, setLibraryPlaylists] = useState<PlaylistSummary[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState<Track[]>([]);
  const [loading, setLoading] = useState(false);

  const handleOpenLogin = async () => {
    try {
      await openAppleMusicWindow(true);
    } catch (err: any) {
      showToast(err?.message || '打开窗口失败');
    }
  };

  const handleResetWindow = async () => {
    try {
      await resetAppleMusicWindow();
      showToast('已重载 Apple Music 窗口');
    } catch (err: any) {
      showToast(err?.message || '重载失败');
    }
  };

  const handleSyncAll = async () => {
    setLoading(true);
    try {
      const [songsRes, plsRes, recentRes] = await Promise.all([
        appleApi.librarySongs().catch(() => ({ songs: [] })),
        appleApi.libraryPlaylists().catch(() => []),
        appleApi.recentSongs().catch(() => ({ songs: [] })),
      ]);
      setLibrarySongs(songsRes.songs || []);
      setLibraryPlaylists(plsRes || []);
      setRecentSongs(recentRes.songs || []);
      if ((songsRes.songs?.length || 0) + (plsRes?.length || 0) === 0) {
        showToast('已连接，若资料库为空请先在 Apple Music 窗口播放任意歌曲以刷新凭证');
      } else {
        showToast(`已同步 ${songsRes.songs?.length || 0} 首资料库曲目`);
      }
    } finally {
      setLoading(false);
    }
  };

  // Auto-sync once authorized with tokens
  useEffect(() => {
    if (
      appleStatus?.authorized &&
      appleStatus?.hasDeveloperToken &&
      appleStatus?.hasUserToken &&
      librarySongs.length === 0
    ) {
      handleSyncAll();
    }
  }, [appleStatus?.authorized, appleStatus?.hasDeveloperToken, appleStatus?.hasUserToken]);

  const handleSearch = async () => {
    if (!searchTerm.trim()) return;
    setSubTab('search');
    setLoading(true);
    try {
      const res = await appleApi.search(searchTerm.trim());
      setSearchResults(res.songs || []);
    } catch (err: any) {
      showToast(err?.message || '搜索失败');
    } finally {
      setLoading(false);
    }
  };

  const np = appleStatus?.nowPlaying;

  return (
    <div>
      <div className="win-view-head">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h1 className="win-page-title">Apple Music</h1>
            <span className={`win-source-role-pill ${primarySource === 'apple' ? 'primary' : ''}`}>
              {primarySource === 'apple' ? '主音源' : '补充音源 · 自动补位'}
            </span>
          </div>
          <p className="win-page-subtitle">
            {primarySource === 'apple'
              ? '当前为主音源'
              : '用于无版权曲目补源与跨源资料库同步'}
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {primarySource !== 'apple' && (
            <button
              className="win-btn-subtle"
              onClick={() => {
                setPrimarySource('apple');
                showToast('已将 Apple Music 设为主音源');
              }}
            >
              设为主音源
            </button>
          )}
          <button className="win-btn-primary" onClick={handleOpenLogin}>
            <Open20Regular />
            <span>{appleStatus?.bridgeConnected ? '显示窗口' : '登录 Apple ID'}</span>
          </button>
          <button className="win-btn-subtle" onClick={handleResetWindow}>
            重载窗口
          </button>
          {appleStatus?.bridgeConnected && (
            <button className="win-btn-subtle" onClick={() => hideAppleMusicWindow().catch(() => {})}>
              <EyeOff20Regular />
              <span>隐藏到后台</span>
            </button>
          )}
          <button className="win-btn-subtle" disabled={loading} onClick={handleSyncAll}>
            <ArrowSync20Regular />
            <span>{loading ? '同步中…' : '同步资料库'}</span>
          </button>
        </div>
      </div>

      {/* Status + Token Pills + Live Now Playing Card */}
      <div
        className="win-card"
        style={{
          marginBottom: 18,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 16,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span
            className={`win-source-tag ${appleStatus?.authorized ? 'lx' : ''}`}
            style={{ fontSize: 12.5, padding: '4px 10px' }}
          >
            {appleStatus?.authorized
              ? '已登录 Apple ID'
              : appleStatus?.bridgeConnected
              ? '窗口已连接 · 待登录'
              : '未连接'}
          </span>
          <span className="win-source-tag">
            API 凭证：{appleStatus?.hasDeveloperToken ? '已就绪' : '待获取'}
          </span>
          <span className="win-source-tag">
            用户凭证：{appleStatus?.hasUserToken ? '已就绪' : '待获取'}
          </span>
        </div>

        <Button appearance="subtle" onClick={() => setActiveTab('settings')}>
          Token 设置
        </Button>
      </div>

      {/* Live Apple Music Now Playing Mini Deck */}
      {np && (
        <div
          className="win-card"
          style={{
            marginBottom: 18,
            display: 'flex',
            alignItems: 'center',
            gap: 14,
          }}
        >
          {np.coverUrl && (
            <img
              src={np.coverUrl}
              alt={np.title}
              style={{ width: 58, height: 58, borderRadius: 8, objectFit: 'cover' }}
            />
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 11.5, color: '#ff4d67', fontWeight: 600 }}>正在通过 Apple Music 播放</div>
            <div className="win-ellipsis" style={{ fontWeight: 700, fontSize: 15 }}>
              {np.title}
            </div>
            <div className="win-ellipsis" style={{ fontSize: 12.5, color: 'var(--win-text-secondary)' }}>
              {np.artist} {np.album ? `— ${np.album}` : ''}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Button
              appearance="subtle"
              icon={<Previous20Filled />}
              onClick={() => appleMusicExec({ type: 'previous' })}
            />
            <Button
              appearance="primary"
              icon={appleStatus?.isPlaying ? <Pause20Filled /> : <Play20Filled />}
              onClick={() =>
                appleMusicExec({ type: appleStatus?.isPlaying ? 'pause' : 'play' })
              }
            />
            <Button
              appearance="subtle"
              icon={<Next20Filled />}
              onClick={() => appleMusicExec({ type: 'next' })}
            />
          </div>
        </div>
      )}

      {/* Search Bar */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, maxWidth: 480 }}>
        <Input
          style={{ flex: 1 }}
          contentBefore={<Search20Regular />}
          placeholder="搜索 Apple Music 曲库…"
          value={searchTerm}
          onChange={(_, d) => setSearchTerm(d.value)}
          onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
        />
        <Button appearance="secondary" onClick={handleSearch} disabled={loading}>
          搜索
        </Button>
      </div>

      {/* Sub Tabs */}
      <div style={{ marginBottom: 14 }}>
        <TabList selectedValue={subTab} onTabSelect={(_, d) => setSubTab(d.value as AmTab)}>
          <Tab value="library">资料库歌曲 ({librarySongs.length})</Tab>
          <Tab value="playlists">我的歌单 ({libraryPlaylists.length})</Tab>
          <Tab value="recent">最近播放 ({recentSongs.length})</Tab>
          <Tab value="search">搜索结果 ({searchResults.length})</Tab>
        </TabList>
      </div>

      {subTab === 'library' && (
        <TrackTable tracks={librarySongs} emptyText="登录后点击「同步资料库」" />
      )}
      {subTab === 'recent' && (
        <TrackTable tracks={recentSongs} emptyText="暂无最近播放记录" />
      )}
      {subTab === 'search' && (
        <TrackTable tracks={searchResults} emptyText="输入关键词搜索 Apple Music 曲库" />
      )}
      {subTab === 'playlists' && (
        libraryPlaylists.length > 0 ? (
          <div className="win-grid-cards">
            {libraryPlaylists.map((pl) => (
              <div
                key={pl.id}
                className="win-playlist-card"
                onClick={() => appleMusicExec({ type: 'playPlaylist', playlistId: pl.id })}
              >
                <img className="win-playlist-cover" src={pl.coverUrl} alt={pl.name} />
                <div className="win-playlist-name">{pl.name}</div>
                <div className="win-playlist-meta">点击播放</div>
              </div>
            ))}
          </div>
        ) : (
          <div className="win-card" style={{ color: 'var(--win-text-secondary)', fontSize: 13 }}>
            暂无同步的歌单
          </div>
        )
      )}
    </div>
  );
};
