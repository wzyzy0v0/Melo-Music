import React, { useState } from 'react';
import {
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
import type { NavTab } from '../types/music';

interface NavEntry {
  id: NavTab;
  label: string;
  icon: React.ReactNode;
  status?: 'online' | 'offline';
}

export const Sidebar: React.FC = () => {
  const [collapsed, setCollapsed] = useState(false);
  const activeTab = usePlayerStore((s) => s.activeTab);
  const detailTarget = usePlayerStore((s) => s.detailTarget);
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const pinnedPlaylists = usePlayerStore((s) => s.pinnedPlaylists);
  const togglePinPlaylist = usePlayerStore((s) => s.togglePinPlaylist);
  const showToast = usePlayerStore((s) => s.showToast);
  const neteaseProfile = usePlayerStore((s) => s.neteaseProfile);
  const qqProfile = usePlayerStore((s) => s.qqProfile);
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
    { id: 'home', label: '主页发现', icon: <Home20Regular /> },
    { id: 'search', label: '跨源搜索', icon: <Search20Regular /> },
    {
      id: 'local',
      label: localTracks.length > 0 ? `本地音乐 (${localTracks.length})` : '本地音乐',
      icon: <Folder20Regular />,
    },
    {
      id: 'downloads',
      label: activeDownloadsCount > 0 ? `下载管理 (${activeDownloadsCount})` : '下载管理',
      icon: <ArrowDownload20Regular />,
    },
    {
      id: 'playlists',
      label: localPlaylists.length > 0 ? `跨源歌单 (${localPlaylists.length})` : '跨源歌单',
      icon: <Library20Regular />,
    },
    { id: 'stats', label: '听歌统计', icon: <DataBarVertical20Regular /> },
  ];

  const allOnlineNav: Array<NavEntry & { sourceKey: keyof typeof visibleSources }> = [
    {
      sourceKey: 'netease',
      id: 'netease',
      label: neteaseProfile ? `网易云 · ${neteaseProfile.nickname}` : '网易云音乐',
      icon: <Cloud20Regular />,
      status: neteaseProfile ? 'online' : 'offline',
    },
    {
      sourceKey: 'qq',
      id: 'qq',
      label: qqProfile ? `QQ · ${qqProfile.nickname}` : 'QQ 音乐',
      icon: <MusicNote120Regular />,
      status: qqProfile ? 'online' : 'offline',
    },
    {
      sourceKey: 'apple',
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

  const onlineNav = allOnlineNav.filter((item) => visibleSources[item.sourceKey] !== false);

  const renderItem = (item: NavEntry) => (
    <button
      key={item.id}
      className={`win-nav-item ${activeTab === item.id ? 'active' : ''}`}
      onClick={() => setActiveTab(item.id)}
      title={collapsed ? item.label : undefined}
    >
      <span style={{ display: 'inline-flex', flexShrink: 0 }}>{item.icon}</span>
      {!collapsed && <span className="win-ellipsis">{item.label}</span>}
      {!collapsed && item.status && <span className={`win-nav-dot ${item.status}`} />}
    </button>
  );

  return (
    <aside className={`win-sidebar ${collapsed ? 'collapsed' : ''}`}>
      <div className="win-nav-scroll">
        <div className="win-nav-group">
          <button
            className="win-nav-item"
            onClick={() => setCollapsed((v) => !v)}
            title={collapsed ? '展开导航栏' : '折叠导航栏'}
          >
            <Navigation20Regular />
            {!collapsed && <span style={{ fontSize: 12.5, opacity: 0.72 }}>导航</span>}
          </button>

          {mainNav.map(renderItem)}

          {onlineNav.length > 0 && (
            <>
              {!collapsed && (
                <button
                  className="win-nav-section-toggle"
                  onClick={() => setSidebarOnlineCollapsed(!sidebarOnlineCollapsed)}
                  title={sidebarOnlineCollapsed ? '展开在线音乐与音源' : '隐藏在线音乐与音源'}
                >
                  <span>在线音乐与音源</span>
                  {sidebarOnlineCollapsed ? <ChevronRight12Regular /> : <ChevronDown12Regular />}
                </button>
              )}
              {(!sidebarOnlineCollapsed || collapsed) && onlineNav.map(renderItem)}
            </>
          )}
        </div>

        {pinnedPlaylists.length > 0 && (
          <div className="win-nav-group" style={{ marginTop: 4 }}>
            {!collapsed && <div className="win-nav-section-label">固定歌单</div>}
            {pinnedPlaylists.map((pl) => {
              const isCurrent =
                activeTab === 'detail' &&
                detailTarget?.type === 'playlist' &&
                detailTarget.id === pl.id &&
                detailTarget.source === pl.source;
              return (
                <div
                  key={`${pl.source}_${pl.id}`}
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
                    <img className="win-pinned-cover" src={pl.coverUrl} alt="" />
                  ) : (
                    <span className="win-pinned-fallback">
                      <MusicNote220Regular />
                    </span>
                  )}
                  {!collapsed && (
                    <>
                      <span className="win-ellipsis" style={{ flex: 1 }}>
                        {pl.name}
                      </span>
                      <button
                        className="win-unpin-btn"
                        title="取消固定"
                        onClick={(e) => {
                          e.stopPropagation();
                          togglePinPlaylist(pl);
                          showToast(`已取消固定「${pl.name}」`);
                        }}
                      >
                        <Dismiss12Regular />
                      </button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="win-nav-group" style={{ flexShrink: 0, paddingTop: 6 }}>
        {renderItem({ id: 'settings', label: '设置', icon: <Settings20Regular /> })}
      </div>
    </aside>
  );
};
