import React, { useState } from 'react';
import {
  Add12Regular,
  ArrowDownload20Regular,
  ChevronDown12Regular,
  ChevronRight12Regular,
  Cloud20Regular,
  DataBarVertical20Regular,
  Dismiss12Regular,
  Folder20Regular,
  Home20Regular,
  Library20Regular,
  MusicNote120Regular,
  MusicNote220Regular,
  Navigation20Regular,
  PlugConnected20Regular,
  Search20Regular,
  Settings20Regular,
} from '@fluentui/react-icons';
import { usePlayerStore } from '../store/playerStore';
import type { NavTab, PlaylistSummary, PrimarySourceId } from '../types/music';

interface NavEntry {
  id: NavTab;
  label: string;
  count?: number;
  icon: React.ReactNode;
  status?: 'online' | 'offline';
  badge?: string;
}

export const Sidebar: React.FC = () => {
  const [collapsed, setCollapsed] = useState(false);
  const [playlistsExpanded, setPlaylistsExpanded] = useState(true);
  const [showAllSourcePls, setShowAllSourcePls] = useState(false);

  const activeTab = usePlayerStore((s) => s.activeTab);
  const detailTarget = usePlayerStore((s) => s.detailTarget);
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const primarySource = usePlayerStore((s) => s.primarySource);
  const pinnedPlaylists = usePlayerStore((s) => s.pinnedPlaylists);
  const togglePinPlaylist = usePlayerStore((s) => s.togglePinPlaylist);
  const showToast = usePlayerStore((s) => s.showToast);
  const neteaseProfile = usePlayerStore((s) => s.neteaseProfile);
  const neteasePlaylists = usePlayerStore((s) => s.neteasePlaylists);
  const qqProfile = usePlayerStore((s) => s.qqProfile);
  const qqPlaylists = usePlayerStore((s) => s.qqPlaylists);
  const appleStatus = usePlayerStore((s) => s.appleStatus);
  const activeLxSourceId = usePlayerStore((s) => s.activeLxSourceId);
  const lxSources = usePlayerStore((s) => s.lxSources);
  const localTracks = usePlayerStore((s) => s.localTracks);
  const localPlaylists = usePlayerStore((s) => s.localPlaylists);
  const downloadTasks = usePlayerStore((s) => s.downloadTasks);
  const activeDownloadsCount = downloadTasks.filter((t) => t.status === 'downloading').length;
  const cloudServers = usePlayerStore((s) => s.cloudServers);
  const visibleSources = usePlayerStore((s) => s.visibleSources);
  const sidebarOnlineCollapsed = usePlayerStore((s) => s.sidebarOnlineCollapsed);
  const setSidebarOnlineCollapsed = usePlayerStore((s) => s.setSidebarOnlineCollapsed);

  const activeLxReady = lxSources.some((s) => s.id === activeLxSourceId && s.status === 'ready');

  const mainNav: NavEntry[] = [
    { id: 'home', label: '主页', icon: <Home20Regular /> },
    { id: 'search', label: '跨源搜索', icon: <Search20Regular /> },
    {
      id: 'local',
      label: '本地音乐',
      count: localTracks.length > 0 ? localTracks.length : undefined,
      icon: <Folder20Regular />,
      badge: primarySource === 'local' ? '主' : undefined,
    },
    {
      id: 'downloads',
      label: '下载管理',
      count: activeDownloadsCount > 0 ? activeDownloadsCount : undefined,
      icon: <ArrowDownload20Regular />,
    },
    { id: 'stats', label: '听歌统计', icon: <DataBarVertical20Regular /> },
  ];

  const sourceEntries: Array<NavEntry & { sourceKey: keyof typeof visibleSources; primaryId?: PrimarySourceId }> = [
    {
      sourceKey: 'netease',
      primaryId: 'netease',
      id: 'netease',
      label: neteaseProfile ? `网易云 · ${neteaseProfile.nickname}` : '网易云音乐',
      icon: <Cloud20Regular />,
      status: neteaseProfile ? 'online' : 'offline',
    },
    {
      sourceKey: 'qq',
      primaryId: 'qq',
      id: 'qq',
      label: qqProfile ? `QQ · ${qqProfile.nickname}` : 'QQ 音乐',
      icon: <MusicNote120Regular />,
      status: qqProfile ? 'online' : 'offline',
    },
    {
      sourceKey: 'apple',
      primaryId: 'apple',
      id: 'apple',
      label: 'Apple Music',
      icon: <MusicNote220Regular />,
      status: appleStatus?.authorized ? 'online' : 'offline',
    },
    {
      sourceKey: 'lx',
      id: 'lx',
      label: 'LX 自定义音源',
      icon: <PlugConnected20Regular />,
      status: activeLxReady ? 'online' : 'offline',
    },
    {
      sourceKey: 'cloud',
      id: 'cloud',
      label: cloudServers.length > 0 ? `私有云 · ${cloudServers.length} 台` : '私有云 / NAS',
      icon: <Cloud20Regular />,
      status: cloudServers.length > 0 ? 'online' : 'offline',
    },
  ];

  const primaryOnlineEntry =
    primarySource !== 'local'
      ? sourceEntries.find((e) => e.primaryId === primarySource)
      : undefined;

  const supplementaryNav = sourceEntries.filter(
    (e) => e.primaryId !== primarySource && visibleSources[e.sourceKey] !== false
  );

  // Primary source playlists shown right above attached cross-source playlists
  const primaryPlaylists: PlaylistSummary[] =
    primarySource === 'netease'
      ? neteasePlaylists
      : primarySource === 'qq'
      ? qqPlaylists
      : [];
  const shownPrimaryPlaylists = showAllSourcePls ? primaryPlaylists : primaryPlaylists.slice(0, 6);
  const shownPrimaryIds = new Set(shownPrimaryPlaylists.map((p) => `${p.source}_${p.id}`));

  // Keep pinned playlists that aren't already visible in the primary playlist list
  const extraPinned = pinnedPlaylists.filter((p) => !shownPrimaryIds.has(`${p.source}_${p.id}`));

  const renderItem = (item: NavEntry) => (
    <button
      key={item.id}
      className={`win-nav-item ${activeTab === item.id ? 'active' : ''}`}
      onClick={() => setActiveTab(item.id)}
      title={collapsed ? item.label : undefined}
    >
      <span style={{ display: 'inline-flex', flexShrink: 0, opacity: 0.88 }}>{item.icon}</span>
      {!collapsed && <span className="win-ellipsis">{item.label}</span>}
      {!collapsed && item.badge && <span className="win-nav-badge primary">{item.badge}</span>}
      {!collapsed && item.count !== undefined && (
        <span className="win-nav-count">{item.count}</span>
      )}
      {!collapsed && item.status && <span className={`win-nav-dot ${item.status}`} />}
    </button>
  );

  const renderPlaylistRow = (
    key: string,
    pl: { id: string; name: string; coverUrl?: string; source: 'netease' | 'qq' | 'local' | 'apple' },
    opts?: { isCross?: boolean; unpin?: boolean }
  ) => {
    const isCurrent =
      activeTab === 'detail' &&
      detailTarget?.type === 'playlist' &&
      detailTarget.id === pl.id &&
      detailTarget.source === pl.source;
    return (
      <div
        key={key}
        className={`win-nav-item win-pinned-item ${isCurrent ? 'active' : ''}`}
        onClick={() =>
          openDetail({
            type: 'playlist',
            id: pl.id,
            name: pl.name,
            coverUrl: pl.coverUrl,
            source: pl.source,
          })
        }
        title={pl.name}
        role="button"
        tabIndex={0}
      >
        {pl.coverUrl ? (
          <img className="win-pinned-cover" src={pl.coverUrl} alt="" decoding="async" />
        ) : (
          <span className="win-pinned-fallback">
            {opts?.isCross ? <Library20Regular style={{ width: 13, height: 13 }} /> : <MusicNote220Regular style={{ width: 13, height: 13 }} />}
          </span>
        )}
        {!collapsed && (
          <>
            <span className="win-ellipsis" style={{ flex: 1 }}>
              {pl.name}
            </span>
            {opts?.isCross && <span className="win-nav-badge">跨源</span>}
            {opts?.unpin && (
              <button
                className="win-unpin-btn"
                title="取消固定"
                onClick={(e) => {
                  e.stopPropagation();
                  togglePinPlaylist({
                    id: pl.id,
                    name: pl.name,
                    coverUrl: pl.coverUrl,
                    source: pl.source as 'netease' | 'qq',
                  });
                  showToast(`已取消固定「${pl.name}」`);
                }}
              >
                <Dismiss12Regular />
              </button>
            )}
          </>
        )}
      </div>
    );
  };

  return (
    <aside className={`win-sidebar ${collapsed ? 'collapsed' : ''}`}>
      <div className="win-nav-scroll">
        <div className="win-nav-group">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: collapsed ? 'center' : 'flex-end',
              padding: '0 4px 2px',
            }}
          >
            <button
              className="win-row-icon-btn"
              onClick={() => setCollapsed((v) => !v)}
              title={collapsed ? '展开导航栏' : '折叠导航栏'}
              aria-label={collapsed ? '展开导航栏' : '折叠导航栏'}
            >
              <Navigation20Regular style={{ opacity: 0.72 }} />
            </button>
          </div>

          {mainNav.map(renderItem)}

          {primaryOnlineEntry && (
            <>
              {!collapsed && <div className="win-nav-section-label">主音源</div>}
              {renderItem({ ...primaryOnlineEntry, badge: '主' })}
            </>
          )}
        </div>

        {/* Attached Playlists Section: Primary Source Playlists + Cross-Source Playlists right after */}
        {!collapsed ? (
          <div className="win-nav-group" style={{ marginTop: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center' }}>
              <button
                className="win-nav-section-toggle"
                style={{ flex: 1 }}
                onClick={() => setPlaylistsExpanded((v) => !v)}
                title={playlistsExpanded ? '折叠歌单' : '展开歌单'}
              >
                <span>我的歌单</span>
                {playlistsExpanded ? <ChevronDown12Regular /> : <ChevronRight12Regular />}
              </button>
              <button
                className="win-nav-mini-add"
                title="管理 / 新建跨源歌单"
                aria-label="管理跨源歌单"
                onClick={() => setActiveTab('playlists')}
              >
                <Add12Regular />
              </button>
            </div>

            {playlistsExpanded && (
              <>
                {shownPrimaryPlaylists.map((pl) =>
                  renderPlaylistRow(`${pl.source}_${pl.id}`, {
                    id: pl.id,
                    name: pl.name,
                    coverUrl: pl.coverUrl,
                    source: pl.source as 'netease' | 'qq',
                  })
                )}
                {primaryPlaylists.length > 6 && (
                  <button
                    className="win-nav-item"
                    style={{ height: 30, fontSize: 12, color: 'var(--win-text-tertiary)' }}
                    onClick={() => setShowAllSourcePls((v) => !v)}
                  >
                    <span>
                      {showAllSourcePls
                        ? '收起主音源歌单'
                        : `展开全部 (${primaryPlaylists.length})`}
                    </span>
                  </button>
                )}

                {extraPinned.map((pl) =>
                  renderPlaylistRow(`pin_${pl.source}_${pl.id}`, pl, { unpin: true })
                )}

                {/* Cross-source playlists attached directly beneath primary source playlists */}
                {localPlaylists.map((pl) =>
                  renderPlaylistRow(
                    `cross_${pl.id}`,
                    {
                      id: pl.id,
                      name: pl.name,
                      coverUrl: pl.coverUrl || pl.tracks[0]?.coverUrl,
                      source: 'local',
                    },
                    { isCross: true }
                  )
                )}

                <button
                  className={`win-nav-item ${activeTab === 'playlists' ? 'active' : ''}`}
                  style={{ height: 34, fontSize: 12.5, color: 'var(--win-text-secondary)' }}
                  onClick={() => setActiveTab('playlists')}
                >
                  <Library20Regular style={{ opacity: 0.8 }} />
                  <span className="win-ellipsis">跨源歌单管理</span>
                  {localPlaylists.length > 0 && (
                    <span className="win-nav-count">{localPlaylists.length}</span>
                  )}
                </button>
              </>
            )}
          </div>
        ) : (
          renderItem({ id: 'playlists', label: '跨源歌单', icon: <Library20Regular /> })
        )}

        {/* Supplementary Sources (used for fallback playback of unavailable tracks) */}
        {supplementaryNav.length > 0 && (
          <div className="win-nav-group" style={{ marginTop: 4 }}>
            {!collapsed && (
              <button
                className="win-nav-section-toggle"
                onClick={() => setSidebarOnlineCollapsed(!sidebarOnlineCollapsed)}
                title="非主音源用于无版权曲目自动补源"
              >
                <span>补充音源</span>
                {sidebarOnlineCollapsed ? <ChevronRight12Regular /> : <ChevronDown12Regular />}
              </button>
            )}
            {(!sidebarOnlineCollapsed || collapsed) && supplementaryNav.map(renderItem)}
          </div>
        )}
      </div>

      <div className="win-nav-group" style={{ flexShrink: 0, paddingTop: 6 }}>
        {renderItem({ id: 'settings', label: '设置', icon: <Settings20Regular /> })}
      </div>
    </aside>
  );
};
