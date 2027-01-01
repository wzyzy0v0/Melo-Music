import React, { useEffect, useMemo, useRef, useState } from 'react';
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
import { audioEngine } from '../services/audioEngine';
import { usePlayerStore } from '../store/playerStore';
import type { NavTab, PlaylistSummary, PrimarySourceId } from '../types/music';
import { prefetchDetailTarget } from './views/DetailView';

let sidebarHoverPrefetchTimer: number | null = null;
function scheduleSidebarPlaylistPrefetch(pl: {
  id: string;
  name: string;
  coverUrl?: string;
  source: 'netease' | 'local';
}) {
  if (pl.source !== 'netease') return;
  if (sidebarHoverPrefetchTimer) window.clearTimeout(sidebarHoverPrefetchTimer);
  sidebarHoverPrefetchTimer = window.setTimeout(() => {
    sidebarHoverPrefetchTimer = null;
    prefetchDetailTarget({ type: 'playlist', id: pl.id, name: pl.name, coverUrl: pl.coverUrl, source: 'netease' });
  }, 90);
}
function cancelSidebarPlaylistPrefetch() {
  if (sidebarHoverPrefetchTimer) {
    window.clearTimeout(sidebarHoverPrefetchTimer);
    sidebarHoverPrefetchTimer = null;
  }
}

interface NavEntry {
  id: NavTab;
  label: string;
  count?: number;
  icon: React.ReactNode;
  activeIcon?: React.ReactNode;
  status?: 'online' | 'offline';
  badge?: string;
}

interface UnifiedPlaylistItem {
  key: string;
  id: string;
  name: string;
  coverUrl?: string;
  source: 'netease' | 'local';
  isCross?: boolean;
  unpin?: boolean;
}

export const Sidebar: React.FC = () => {
  const [playlistsExpanded, setPlaylistsExpanded] = useState(true);
  const [showAllSourcePls, setShowAllSourcePls] = useState(false);
  const [fmLoading, setFmLoading] = useState(false);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<{ key: string; pos: 'top' | 'bottom' } | null>(null);
  const [dragGhost, setDragGhost] = useState<{
    x: number;
    y: number;
    name: string;
    coverUrl?: string;
  } | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);
  const suppressClickRef = useRef(false);
  const orderedRef = useRef<UnifiedPlaylistItem[]>([]);
  const orderPrefRef = useRef<string[]>([]);

  const collapsed = usePlayerStore((s) => s.sidebarCollapsed);
  const activeTab = usePlayerStore((s) => s.activeTab);
  const detailTarget = usePlayerStore((s) => s.detailTarget);
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const primarySource = usePlayerStore((s) => s.primarySource);
  const pinnedPlaylists = usePlayerStore((s) => s.pinnedPlaylists);
  const togglePinPlaylist = usePlayerStore((s) => s.togglePinPlaylist);
  const sidebarPlaylistOrder = usePlayerStore((s) => s.sidebarPlaylistOrder);
  const setSidebarPlaylistOrder = usePlayerStore((s) => s.setSidebarPlaylistOrder);
  const showToast = usePlayerStore((s) => s.showToast);
  const heartbeatActive = usePlayerStore((s) => s.heartbeatActive);
  const personalFmActive = usePlayerStore((s) => s.personalFmActive);
  const recentTracks = usePlayerStore((s) => s.recentTracks);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);
  const neteaseProfile = usePlayerStore((s) => s.neteaseProfile);
  const neteasePlaylists = usePlayerStore((s) => s.neteasePlaylists);
  const activeLxSourceId = usePlayerStore((s) => s.activeLxSourceId);
  const lxSources = usePlayerStore((s) => s.lxSources);
  const localTracks = usePlayerStore((s) => s.localTracks);
  const localPlaylists = usePlayerStore((s) => s.localPlaylists);
  const downloadTasks = usePlayerStore((s) => s.downloadTasks);
  const downloadsPaused = usePlayerStore((s) => s.downloadsPaused);
  const activeDownloadsCount = downloadTasks.filter(
    (t) => t.status === 'downloading' || t.status === 'queued'
  ).length;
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

  // Primary source playlists
  const neteaseEnabled = visibleSources.netease !== false;
  const rawPrimaryPlaylists: PlaylistSummary[] =
    neteaseEnabled ? neteasePlaylists : [];

  // Identify "Liked Music" playlist so it's pinned cleanly under "我的" without duplication
  const likedPlaylist =
    rawPrimaryPlaylists.find((p) => /我喜欢|喜欢的音乐/.test(p.name)) ||
    (neteaseEnabled ? rawPrimaryPlaylists[0] : undefined);

  const primaryPlaylists = likedPlaylist
    ? rawPrimaryPlaylists.filter((p) => p.id !== likedPlaylist.id)
    : rawPrimaryPlaylists;

  // Build unified sortable playlist list (primary + extra pinned + cross-source playlists)
  const orderedPlaylists = useMemo<UnifiedPlaylistItem[]>(() => {
    const items: UnifiedPlaylistItem[] = [];
    const seen = new Set<string>();

    for (const pl of primaryPlaylists) {
      const key = `${pl.source}_${pl.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({
        key,
        id: pl.id,
        name: pl.name,
        coverUrl: pl.coverUrl,
        source: pl.source,
      });
    }

    const likedKey = likedPlaylist ? `${likedPlaylist.source}_${likedPlaylist.id}` : '';
    for (const pl of pinnedPlaylists) {
      const key = `${pl.source}_${pl.id}`;
      if (key === likedKey || seen.has(key)) continue;
      seen.add(key);
      items.push({
        key,
        id: pl.id,
        name: pl.name,
        coverUrl: pl.coverUrl,
        source: pl.source,
        unpin: true,
      });
    }

    for (const pl of localPlaylists) {
      const key = `local_cross_${pl.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({
        key,
        id: pl.id,
        name: pl.name,
        coverUrl: pl.coverUrl || pl.tracks[0]?.coverUrl,
        source: 'local',
        isCross: true,
      });
    }

    if (sidebarPlaylistOrder.length === 0) return items;
    const rank = new Map<string, number>();
    sidebarPlaylistOrder.forEach((k, idx) => rank.set(k, idx));
    return [...items].sort((a, b) => {
      const ra = rank.has(a.key) ? rank.get(a.key)! : Number.MAX_SAFE_INTEGER;
      const rb = rank.has(b.key) ? rank.get(b.key)! : Number.MAX_SAFE_INTEGER;
      return ra - rb;
    });
  }, [primaryPlaylists, likedPlaylist, pinnedPlaylists, localPlaylists, sidebarPlaylistOrder]);

  orderedRef.current = orderedPlaylists;
  orderPrefRef.current = sidebarPlaylistOrder;

  const shownPlaylists = showAllSourcePls ? orderedPlaylists : orderedPlaylists.slice(0, 12);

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
        source: likedPlaylist.source,
      });
      return;
    }
    if (neteaseEnabled && primarySource === 'netease') {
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
    setFmLoading(true);
    try {
      await audioEngine.startPersonalFm();
    } finally {
      setFmLoading(false);
    }
  };

  // Pointer-based drag & drop (works reliably inside Tauri WebView2 where HTML5 draggable is often blocked)
  const startPointerDrag = (e: React.PointerEvent<HTMLDivElement>, pl: UnifiedPlaylistItem) => {
    if (collapsed || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button')) return;

    const startX = e.clientX;
    const startY = e.clientY;
    let started = false;
    let latestOver: { key: string; pos: 'top' | 'bottom' } | null = null;

    const computeDropTarget = (clientY: number) => {
      const container = listRef.current;
      if (!container) return null;
      const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-pl-key]'));
      for (const row of rows) {
        const key = row.dataset.plKey;
        if (!key) continue;
        const rect = row.getBoundingClientRect();
        if (clientY >= rect.top && clientY <= rect.bottom) {
          const pos: 'top' | 'bottom' =
            clientY - rect.top < rect.height / 2 ? 'top' : 'bottom';
          return key === pl.key ? null : { key, pos };
        }
      }
      if (rows.length > 0) {
        const first = rows[0];
        const last = rows[rows.length - 1];
        if (clientY < first.getBoundingClientRect().top && first.dataset.plKey !== pl.key) {
          return { key: first.dataset.plKey!, pos: 'top' as const };
        }
        if (clientY > last.getBoundingClientRect().bottom && last.dataset.plKey !== pl.key) {
          return { key: last.dataset.plKey!, pos: 'bottom' as const };
        }
      }
      return null;
    };

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!started) {
        if (Math.hypot(dx, dy) < 6) return;
        started = true;
        setDraggingKey(pl.key);
      }
      ev.preventDefault();
      const over = computeDropTarget(ev.clientY);
      latestOver = over;
      setDragOver(over);
      setDragGhost({
        x: ev.clientX + 14,
        y: ev.clientY - 18,
        name: pl.name,
        coverUrl: pl.coverUrl,
      });
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove, { capture: true });
      window.removeEventListener('pointerup', onUp, { capture: true });
      window.removeEventListener('pointercancel', onUp, { capture: true });
    };

    const onUp = () => {
      cleanup();
      if (started) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 80);

        if (latestOver && latestOver.key !== pl.key) {
          const keys = orderedRef.current.map((item) => item.key);
          const fromIdx = keys.indexOf(pl.key);
          if (fromIdx >= 0) {
            keys.splice(fromIdx, 1);
            let toIdx = keys.indexOf(latestOver.key);
            if (toIdx >= 0) {
              if (latestOver.pos === 'bottom') toIdx += 1;
              keys.splice(toIdx, 0, pl.key);
              const visibleSet = new Set(keys);
              const extras = orderPrefRef.current.filter((k) => !visibleSet.has(k));
              setSidebarPlaylistOrder([...keys, ...extras]);
            }
          }
        }
      }
      setDraggingKey(null);
      setDragOver(null);
      setDragGhost(null);
    };

    window.addEventListener('pointermove', onMove, { capture: true, passive: false });
    window.addEventListener('pointerup', onUp, { capture: true });
    window.addEventListener('pointercancel', onUp, { capture: true });
  };

  useEffect(() => {
    return () => {
      setDraggingKey(null);
      setDragOver(null);
      setDragGhost(null);
    };
  }, []);

  const discoverNav: NavEntry[] = [
    ...(neteaseEnabled
      ? [
          {
            id: 'home' as NavTab,
            label: '主页',
            icon: <Home20Regular />,
            activeIcon: <Home20Filled />,
          },
          {
            id: 'explore' as NavTab,
            label: '精选',
            icon: <Grid20Regular />,
            activeIcon: <Grid20Filled />,
          },
        ]
      : []),
    {
      id: 'search',
      label: '搜索',
      icon: <Search20Regular />,
    },
  ];

  const showNeteaseCloudEntry =
    neteaseEnabled && (primarySource === 'netease' || Boolean(neteaseProfile));

  const renderItem = (item: NavEntry, accented = false) => {
    const isActive = activeTab === item.id;
    return (
      <button
        key={item.id}
        className={`win-nav-item ${accented ? 'is-accented' : ''} ${isActive ? 'active' : ''}`}
        onClick={() => setActiveTab(item.id)}
        title={collapsed ? item.label : undefined}
      >
        <span className="win-nav-icon">
          {isActive && item.activeIcon ? item.activeIcon : item.icon}
        </span>
        {!collapsed && <span className="win-ellipsis">{item.label}</span>}
        {!collapsed && item.badge && <span className="win-nav-badge primary">{item.badge}</span>}
        {!collapsed && item.count !== undefined && (
          <span className="win-nav-count">{item.count}</span>
        )}
        {!collapsed && item.status && <span className={`win-nav-dot ${item.status}`} />}
      </button>
    );
  };

  const renderPlaylistRow = (pl: UnifiedPlaylistItem) => {
    const isCurrent =
      activeTab === 'detail' &&
      detailTarget?.type === 'playlist' &&
      detailTarget.id === pl.id &&
      detailTarget.source === pl.source;
    const isDragging = draggingKey === pl.key;
    const dropPos = dragOver?.key === pl.key ? dragOver.pos : null;

    return (
      <div
        key={pl.key}
        data-pl-key={pl.key}
        onPointerDown={(e) => startPointerDrag(e, pl)}
        onMouseEnter={() => scheduleSidebarPlaylistPrefetch(pl)}
        onMouseLeave={cancelSidebarPlaylistPrefetch}
        className={`win-nav-item win-pinned-item win-pl-draggable ${isCurrent ? 'active' : ''} ${
          isDragging ? 'dragging' : ''
        } ${dropPos === 'top' ? 'drag-over-top' : ''} ${
          dropPos === 'bottom' ? 'drag-over-bottom' : ''
        }`}
        onClick={() => {
          if (suppressClickRef.current) return;
          openDetail({
            type: 'playlist',
            id: pl.id,
            name: pl.name,
            coverUrl: pl.coverUrl,
            source: pl.source,
          });
        }}
        title={`${pl.name}（按住拖动调整顺序）`}
        role="button"
        tabIndex={0}
      >
        {pl.coverUrl ? (
          <img
            className="win-pinned-cover"
            src={pl.coverUrl}
            alt=""
            decoding="async"
            draggable={false}
          />
        ) : (
          <span className="win-pinned-fallback">
            {pl.isCross ? (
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
            {pl.isCross && <span className="win-nav-badge">跨源</span>}
            {pl.unpin && (
              <button
                className="win-unpin-btn"
                title="取消固定"
                onClick={(e) => {
                  e.stopPropagation();
                  togglePinPlaylist({
                    id: pl.id,
                    name: pl.name,
                    coverUrl: pl.coverUrl,
                    source: pl.source,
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

  const totalPlaylistCount = orderedPlaylists.length;

  return (
    <aside className={`win-sidebar ${collapsed ? 'collapsed' : ''}`}>
      <div className="win-nav-scroll">
        {/* Group 1: Discover */}
        <div className="win-nav-group">
          {discoverNav.map((item) => renderItem(item, true))}

          {neteaseEnabled && (
            <button
              className={`win-nav-item is-accented ${personalFmActive ? 'is-fm-active' : ''}`}
              onClick={handleStartPersonalFm}
              disabled={fmLoading}
              title={collapsed ? '私人漫游' : '开启私人漫游（自动无限续播）'}
            >
              <span className="win-nav-icon">
                <RadioButton20Regular />
              </span>
              {!collapsed && (
                <>
                  <span className="win-ellipsis" style={{ flex: 1 }}>
                    {fmLoading ? '正在漫游…' : '私人漫游'}
                  </span>
                  {personalFmActive && <span className="win-nav-dot online" title="漫游播放中" />}
                </>
              )}
            </button>
          )}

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

          {neteaseEnabled && (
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
          )}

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
              badge: downloadsPaused && activeDownloadsCount > 0 ? '暂停' : undefined,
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

          {renderItem(
            {
              id: 'playlists',
              label: '我的歌单',
              count: totalPlaylistCount > 0 ? totalPlaylistCount : undefined,
              icon: <Library20Regular />,
            },
            true
          )}
        </div>

        {/* Group 3: Unified Pointer-Draggable Playlists (Primary + Pinned + Cross-Source freely mixed) */}
        {!collapsed && (
          <div className="win-nav-group" style={{ marginTop: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center' }}>
              <button
                className="win-nav-section-toggle"
                style={{ flex: 1 }}
                onClick={() => setPlaylistsExpanded((v) => !v)}
                title={playlistsExpanded ? '折叠歌单' : '展开歌单（按住拖动混排排序）'}
              >
                <span>
                  歌单列表{totalPlaylistCount > 0 ? ` ${totalPlaylistCount}` : ''}
                </span>
                {playlistsExpanded ? <ChevronDown12Regular /> : <ChevronRight12Regular />}
              </button>
              <button
                className="win-nav-mini-add"
                title="管理 / 新建歌单"
                aria-label="管理歌单"
                onClick={() => setActiveTab('playlists')}
              >
                <Add12Regular />
              </button>
            </div>

            {playlistsExpanded && (
              <div ref={listRef} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                {shownPlaylists.map(renderPlaylistRow)}
                {orderedPlaylists.length > 12 && (
                  <button
                    className="win-nav-item"
                    style={{ height: 30, fontSize: 12, color: 'var(--win-text-tertiary)' }}
                    onClick={() => setShowAllSourcePls((v) => !v)}
                  >
                    <span>
                      {showAllSourcePls
                        ? '收起歌单'
                        : `展开全部 (${orderedPlaylists.length})`}
                    </span>
                  </button>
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
              </div>
            )}
          </div>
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

      {dragGhost && (
        <div
          className="win-drag-ghost"
          style={{ left: dragGhost.x, top: dragGhost.y }}
          aria-hidden="true"
        >
          {dragGhost.coverUrl ? (
            <img
              src={dragGhost.coverUrl}
              alt=""
              style={{ width: 24, height: 24, borderRadius: 5, objectFit: 'cover', flexShrink: 0 }}
            />
          ) : (
            <MusicNote220Regular style={{ width: 16, height: 16, opacity: 0.7 }} />
          )}
          <span className="win-ellipsis">{dragGhost.name}</span>
        </div>
      )}
    </aside>
  );
};
