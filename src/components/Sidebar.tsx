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
  Grid20Filled,
  Grid20Regular,
  Heart20Filled,
  Heart20Regular,
  HeartPulse20Filled,
  HeartPulse20Regular,
  History20Regular,
  Home20Filled,
  Home20Regular,
  Library20Regular,
  MusicNote120Regular,
  MusicNote220Regular,
  PlugConnected20Regular,
  RadioButton20Regular,
  Search20Regular,
  Settings20Regular,
} from '@fluentui/react-icons';
import { neteaseApi } from '../services/api';
import { audioEngine } from '../services/audioEngine';
import { usePlayerStore } from '../store/playerStore';
import type { NavTab, PlaylistSummary, PrimarySourceId } from '../types/music';

interface NavEntry {
  id: NavTab;
  label: string;
  count?: number;
  icon: React.ReactNode;
  activeIcon?: React.ReactNode;
  status?: 'online' | 'offline';
  badge?: string;
}

export const Sidebar: React.FC = () => {
  const [playlistsExpanded, setPlaylistsExpanded] = useState(true);
  const [showAllSourcePls, setShowAllSourcePls] = useState(false);
  const [fmLoading, setFmLoading] = useState(false);

  const collapsed = usePlayerStore((s) => s.sidebarCollapsed);
  const activeTab = usePlayerStore((s) => s.activeTab);
  const detailTarget = usePlayerStore((s) => s.detailTarget);
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const primarySource = usePlayerStore((s) => s.primarySource);
  const pinnedPlaylists = usePlayerStore((s) => s.pinnedPlaylists);
  const togglePinPlaylist = usePlayerStore((s) => s.togglePinPlaylist);
  const showToast = usePlayerStore((s) => s.showToast);
  const heartbeatActive = usePlayerStore((s) => s.heartbeatActive);
  const recentTracks = usePlayerStore((s) => s.recentTracks);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);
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

  const sourceEntries: Array<
    NavEntry & { sourceKey: keyof typeof visibleSources; primaryId?: PrimarySourceId }
  > = [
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

  // Primary source playlists shown right above attached cross-source playlists
  const rawPrimaryPlaylists: PlaylistSummary[] =
    primarySource === 'netease'
      ? neteasePlaylists
      : primarySource === 'qq'
      ? qqPlaylists
      : [];

  // Identify primary "Liked Music" playlist so it's pinned cleanly under "我的" without duplication
  const likedPlaylist =
    rawPrimaryPlaylists.find((p) => /我喜欢|喜欢的音乐/.test(p.name)) ||
    (primarySource === 'netease' ? rawPrimaryPlaylists[0] : undefined);

  const primaryPlaylists = likedPlaylist
    ? rawPrimaryPlaylists.filter((p) => p.id !== likedPlaylist.id)
    : rawPrimaryPlaylists;

  const shownPrimaryPlaylists = showAllSourcePls
    ? primaryPlaylists
    : primaryPlaylists.slice(0, 8);
  const shownPrimaryIds = new Set(
    shownPrimaryPlaylists.map((p) => `${p.source}_${p.id}`)
  );
  if (likedPlaylist) shownPrimaryIds.add(`${likedPlaylist.source}_${likedPlaylist.id}`);

  const extraPinned = pinnedPlaylists.filter(
    (p) => !shownPrimaryIds.has(`${p.source}_${p.id}`)
  );

  // Supplementary sources section (includes primary online account shortcut when collapsed neatly at bottom)
  const bottomSources = sourceEntries
    .filter((e) => visibleSources[e.sourceKey] !== false)
    .map((e) => (e.primaryId === primarySource ? { ...e, badge: '主' } : e));

  const isLikedActive =
    (likedPlaylist &&
      activeTab === 'detail' &&
      detailTarget?.type === 'playlist' &&
      detailTarget.id === likedPlaylist.id &&
      detailTarget.source === likedPlaylist.source) ||
    false;

  const handleOpenLiked = () => {
    if (likedPlaylist) {
      openDetail({
        type: 'playlist',
        id: likedPlaylist.id,
        name: likedPlaylist.name,
        coverUrl: likedPlaylist.coverUrl,
        source: likedPlaylist.source as 'netease' | 'qq',
      });
      return;
    }
    if (primarySource === 'qq') {
      setActiveTab('qq');
      showToast('请先登录 QQ 音乐以查看我喜欢的音乐');
      return;
    }
    if (primarySource === 'netease') {
      setActiveTab('netease');
      showToast('请先登录网易云以同步我喜欢的音乐');
      return;
    }
    if (likedTrackIds.length > 0) {
      setActiveTab('local');
    } else {
      showToast('还没有喜欢的歌曲，点击红心即可收藏');
    }
  };

  const handleStartPersonalFm = async () => {
    if (fmLoading) return;
    if (!neteaseProfile) {
      setActiveTab('netease');
      showToast('请先登录网易云账号以开启私人漫游');
      return;
    }
    setFmLoading(true);
    try {
      const res = await neteaseApi.personalFm();
      if (res.songs?.length) {
        await audioEngine.playTrack(res.songs[0], res.songs);
        showToast('已开启私人漫游');
      } else {
        showToast('暂时没有获取到漫游歌曲');
      }
    } catch {
      showToast('私人漫游加载失败，请检查网络连接');
    } finally {
      setFmLoading(false);
    }
  };

  const discoverNav: NavEntry[] = [
    {
      id: 'home',
      label: '主页',
      icon: <Home20Regular />,
      activeIcon: <Home20Filled />,
    },
    {
      id: 'explore',
      label: '精选',
      icon: <Grid20Regular />,
      activeIcon: <Grid20Filled />,
    },
    {
      id: 'search',
      label: '搜索',
      icon: <Search20Regular />,
    },
  ];

  const showNeteaseCloudEntry = primarySource === 'netease' || Boolean(neteaseProfile);

  const renderItem = (item: NavEntry, accented = false) => {
    const isActive = activeTab === item.id;
    return (
      <button
        key={item.id}
        className={`win-nav-item ${accented ? 'is-accented' : ''} ${isActive ? 'active' : ''}`}
        onClick={() => setActiveTab(item.id)}
        title={collapsed ? item.label : undefined}
      >
        <span className="win-nav-icon">{isActive && item.activeIcon ? item.activeIcon : item.icon}</span>
        {!collapsed && <span className="win-ellipsis">{item.label}</span>}
        {!collapsed && item.badge && <span className="win-nav-badge primary">{item.badge}</span>}
        {!collapsed && item.count !== undefined && (
          <span className="win-nav-count">{item.count}</span>
        )}
        {!collapsed && item.status && <span className={`win-nav-dot ${item.status}`} />}
      </button>
    );
  };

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
            {opts?.isCross ? (
              <Library20Regular style={{ width: 15, height: 15 }} />
            ) : (
              <MusicNote220Regular style={{ width: 15, height: 15 }} />
            )}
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

  const totalPlaylistCount = primaryPlaylists.length + localPlaylists.length;

  return (
    <aside className={`win-sidebar ${collapsed ? 'collapsed' : ''}`}>
      <div className="win-nav-scroll">
        {/* Group 1: Discover */}
        <div className="win-nav-group">
          {discoverNav.map((item) => renderItem(item, true))}

          <button
            className="win-nav-item is-accented"
            onClick={handleStartPersonalFm}
            disabled={fmLoading}
            title={collapsed ? '私人漫游' : '开启主音源私人漫游 FM'}
          >
            <span className="win-nav-icon">
              <RadioButton20Regular />
            </span>
            {!collapsed && (
              <span className="win-ellipsis">{fmLoading ? '正在漫游…' : '私人漫游'}</span>
            )}
          </button>

          {renderItem(
            {
              id: 'stats',
              label: '听歌报告',
              icon: <DataBarVertical20Regular />,
            },
            true
          )}
        </div>

        {/* Group 2: Library / My */}
        <div className="win-nav-group" style={{ marginTop: 6 }}>
          {!collapsed && <div className="win-nav-section-label">我的</div>}

          <div
            className={`win-nav-item is-accented win-nav-liked-row ${isLikedActive ? 'active' : ''}`}
            onClick={handleOpenLiked}
            role="button"
            tabIndex={0}
            title={collapsed ? '我喜欢的音乐' : undefined}
          >
            <span className="win-nav-icon">
              {isLikedActive ? <Heart20Filled /> : <Heart20Regular />}
            </span>
            {!collapsed && (
              <>
                <span className="win-ellipsis" style={{ flex: 1 }}>
                  我喜欢的音乐
                </span>
                <button
                  className={`win-nav-heartbeat-btn ${heartbeatActive ? 'active' : ''}`}
                  title={heartbeatActive ? '心动模式已开启' : '心动模式'}
                  aria-label="心动模式"
                  onClick={(e) => {
                    e.stopPropagation();
                    audioEngine.startHeartbeatMode();
                  }}
                >
                  {heartbeatActive ? (
                    <HeartPulse20Filled style={{ width: 16, height: 16 }} />
                  ) : (
                    <HeartPulse20Regular style={{ width: 16, height: 16 }} />
                  )}
                </button>
              </>
            )}
          </div>

          {renderItem(
            {
              id: 'recent',
              label: '最近播放',
              count: recentTracks.length > 0 ? recentTracks.length : undefined,
              icon: <History20Regular />,
            },
            true
          )}

          {renderItem(
            {
              id: 'local',
              label: '本地音乐',
              count: localTracks.length > 0 ? localTracks.length : undefined,
              icon: <Folder20Regular />,
              badge: primarySource === 'local' ? '主' : undefined,
            },
            true
          )}

          {renderItem(
            {
              id: 'downloads',
              label: '下载管理',
              count: activeDownloadsCount > 0 ? activeDownloadsCount : undefined,
              icon: <ArrowDownload20Regular />,
            },
            true
          )}

          {showNeteaseCloudEntry &&
            renderItem(
              {
                id: 'ncm_cloud',
                label: '我的音乐网盘',
                icon: <Cloud20Regular />,
              },
              true
            )}
        </div>

        {/* Group 3: Primary Source Playlists + Attached Cross-Source Playlists */}
        {!collapsed ? (
          <div className="win-nav-group" style={{ marginTop: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center' }}>
              <button
                className="win-nav-section-toggle"
                style={{ flex: 1 }}
                onClick={() => setPlaylistsExpanded((v) => !v)}
                title={playlistsExpanded ? '折叠歌单' : '展开歌单'}
              >
                <span>
                  我的歌单{totalPlaylistCount > 0 ? ` ${totalPlaylistCount}` : ''}
                </span>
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
                {primaryPlaylists.length > 8 && (
                  <button
                    className="win-nav-item"
                    style={{ height: 30, fontSize: 12, color: 'var(--win-text-tertiary)' }}
                    onClick={() => setShowAllSourcePls((v) => !v)}
                  >
                    <span>
                      {showAllSourcePls
                        ? '收起歌单'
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

                {totalPlaylistCount === 0 && (
                  <button
                    className={`win-nav-item ${activeTab === 'playlists' ? 'active' : ''}`}
                    style={{ height: 34, fontSize: 12.5, color: 'var(--win-text-secondary)' }}
                    onClick={() => setActiveTab('playlists')}
                  >
                    <Library20Regular style={{ opacity: 0.8 }} />
                    <span className="win-ellipsis">创建跨源歌单</span>
                  </button>
                )}
              </>
            )}
          </div>
        ) : (
          renderItem({ id: 'playlists', label: '跨源歌单', icon: <Library20Regular /> }, true)
        )}

        {/* Group 4: Collapsible Supplementary Sources & Account Management */}
        {bottomSources.length > 0 && (
          <div className="win-nav-group" style={{ marginTop: 8 }}>
            {!collapsed && (
              <button
                className="win-nav-section-toggle"
                onClick={() => setSidebarOnlineCollapsed(!sidebarOnlineCollapsed)}
                title="管理主音源账号与无版权补充音源"
              >
                <span>补充音源</span>
                {sidebarOnlineCollapsed ? <ChevronRight12Regular /> : <ChevronDown12Regular />}
              </button>
            )}
            {(!sidebarOnlineCollapsed || collapsed) &&
              bottomSources.map((item) => renderItem(item))}
          </div>
        )}
      </div>

      <div className="win-nav-group" style={{ flexShrink: 0, paddingTop: 6 }}>
        {renderItem({ id: 'settings', label: '设置', icon: <Settings20Regular /> })}
      </div>
    </aside>
  );
};
