import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownload16Regular,
  Clock16Regular,
  Color16Regular,
  MusicNote216Regular,
  PictureInPictureEnter16Regular,
  Play16Regular,
  Search20Regular,
  Settings16Regular,
  SlideText16Regular,
  TextBulletListLtr16Regular,
} from '@fluentui/react-icons';
import { neteaseApi, setMiniModeWindow, setWindowBackdrop } from '../services/api';
import { audioEngine } from '../services/audioEngine';
import { componentRuntime } from '../services/componentRuntime';
import { usePlayerStore } from '../store/playerStore';
import type { Track } from '../types/music';

interface PaletteItem {
  id: string;
  group: '本地音乐' | '歌单' | '在线歌曲' | '快捷操作';
  title: string;
  subtitle?: string;
  coverUrl?: string;
  icon?: React.ReactNode;
  action: () => void;
}

export const CommandPalette: React.FC = () => {
  const open = usePlayerStore((s) => s.commandPaletteOpen);
  const setOpen = usePlayerStore((s) => s.setCommandPaletteOpen);
  const localTracks = usePlayerStore((s) => s.localTracks);
  const localPlaylists = usePlayerStore((s) => s.localPlaylists);
  const neteasePlaylists = usePlayerStore((s) => s.neteasePlaylists);
  const sidecarOnline = usePlayerStore((s) => s.sidecarOnline);
  const darkMode = usePlayerStore((s) => s.darkMode);
  const backdrop = usePlayerStore((s) => s.backdrop);
  const setDarkMode = usePlayerStore((s) => s.setDarkMode);
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const desktopLyrics = usePlayerStore((s) => s.desktopLyrics);
  const setDesktopLyrics = usePlayerStore((s) => s.setDesktopLyrics);
  const setMiniMode = usePlayerStore((s) => s.setMiniMode);
  const setSleepTimer = usePlayerStore((s) => s.setSleepTimer);
  const showToast = usePlayerStore((s) => s.showToast);

  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [onlineHits, setOnlineHits] = useState<Track[]>([]);
  const [searchingOnline, setSearchingOnline] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelectedIdx(0);
    setOnlineHits([]);
    window.setTimeout(() => inputRef.current?.focus(), 20);
  }, [open]);

  // Debounced online search when typing >= 2 characters
  useEffect(() => {
    if (!open || !sidecarOnline) return;
    const q = query.trim();
    if (q.length < 2) {
      setOnlineHits([]);
      setSearchingOnline(false);
      return;
    }
    let cancelled = false;
    setSearchingOnline(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await neteaseApi.search(q, 6);
        if (!cancelled) setOnlineHits(res.songs || []);
      } catch {
        if (!cancelled) setOnlineHits([]);
      } finally {
        if (!cancelled) setSearchingOnline(false);
      }
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, sidecarOnline]);

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const out: PaletteItem[] = [];

    const closeAnd = (fn: () => void) => () => {
      setOpen(false);
      fn();
    };

    // 1. Local tracks
    const matchedLocal = (
      q
        ? localTracks.filter(
            (t) =>
              t.title.toLowerCase().includes(q) ||
              t.artist.toLowerCase().includes(q) ||
              t.album.toLowerCase().includes(q)
          )
        : localTracks.slice(0, 4)
    ).slice(0, 6);

    for (const t of matchedLocal) {
      out.push({
        id: `loc_${t.id}`,
        group: '本地音乐',
        title: t.title,
        subtitle: `${t.artist}${t.album ? ` · ${t.album}` : ''}`,
        coverUrl: t.coverUrl,
        icon: <MusicNote216Regular />,
        action: closeAnd(() => audioEngine.playTrack(t, localTracks)),
      });
    }

    // 2. Playlists (cross-source + NetEase)
    const allPlaylists: Array<{
      id: string;
      name: string;
      coverUrl?: string;
      source: 'local' | 'netease';
      label: string;
    }> = [
      ...localPlaylists.map((p) => ({
        id: p.id,
        name: p.name,
        coverUrl: p.coverUrl || p.tracks[0]?.coverUrl,
        source: 'local' as const,
        label: `跨源歌单 · ${p.tracks.length} 首`,
      })),
      ...neteasePlaylists.map((p) => ({
        id: p.id,
        name: p.name,
        coverUrl: p.coverUrl,
        source: 'netease' as const,
        label: '网易云歌单',
      })),
    ];

    const matchedPl = (
      q ? allPlaylists.filter((p) => p.name.toLowerCase().includes(q)) : allPlaylists.slice(0, 3)
    ).slice(0, 5);

    for (const p of matchedPl) {
      out.push({
        id: `pl_${p.source}_${p.id}`,
        group: '歌单',
        title: p.name,
        subtitle: p.label,
        coverUrl: p.coverUrl,
        icon: <TextBulletListLtr16Regular />,
        action: closeAnd(() =>
          openDetail({
            type: 'playlist',
            id: p.id,
            name: p.name,
            coverUrl: p.coverUrl,
            source: p.source,
          })
        ),
      });
    }

    // 3. Online search results
    for (const t of onlineHits.slice(0, 6)) {
      out.push({
        id: `ol_${t.id}`,
        group: '在线歌曲',
        title: t.title,
        subtitle: `${t.artist}${t.album ? ` · ${t.album}` : ''} · 网易云`,
        coverUrl: t.coverUrl,
        icon: <Play16Regular />,
        action: closeAnd(() => audioEngine.playTrack(t, onlineHits)),
      });
    }

    // 4. Quick commands
    const commands: PaletteItem[] = [
      {
        id: 'cmd_mini',
        group: '快捷操作',
        title: '进入迷你悬浮小窗模式',
        subtitle: '缩成桌面置顶小卡片，含切歌与单行歌词',
        icon: <PictureInPictureEnter16Regular />,
        action: closeAnd(() => {
          setMiniMode(true);
          setMiniModeWindow(true).catch(() => {});
        }),
      },
      {
        id: 'cmd_lyrics',
        group: '快捷操作',
        title: desktopLyrics.enabled ? '关闭状态栏 / 桌面歌词' : '开启状态栏 / 桌面歌词',
        subtitle: '快捷切换任务栏或桌面悬浮歌词',
        icon: <SlideText16Regular />,
        action: closeAnd(() => {
          const next = !desktopLyrics.enabled;
          setDesktopLyrics({ enabled: next });
          if (next) audioEngine.pushDesktopLyricsTimeline();
          showToast(next ? '已开启状态栏歌词' : '已关闭状态栏歌词');
        }),
      },
      {
        id: 'cmd_sleep30',
        group: '快捷操作',
        title: '设置睡眠定时：30 分钟后淡出暂停',
        subtitle: '听歌助眠，到点平滑淡出',
        icon: <Clock16Regular />,
        action: closeAnd(() => {
          setSleepTimer(30, false);
          showToast('睡眠定时已开启：30 分钟后淡出暂停');
        }),
      },
      {
        id: 'cmd_theme',
        group: '快捷操作',
        title: darkMode ? '切换为浅色主题' : '切换为深色主题',
        subtitle: '即时切换应用外观',
        icon: <Color16Regular />,
        action: closeAnd(() => {
          const next = !darkMode;
          setDarkMode(next);
          setWindowBackdrop(backdrop, next);
        }),
      },
      {
        id: 'cmd_downloads',
        group: '快捷操作',
        title: '打开下载管理',
        icon: <ArrowDownload16Regular />,
        action: closeAnd(() => setActiveTab('downloads')),
      },
      {
        id: 'cmd_settings',
        group: '快捷操作',
        title: '打开应用设置',
        icon: <Settings16Regular />,
        action: closeAnd(() => setActiveTab('settings')),
      },
      ...componentRuntime.getRegisteredCommands().map((extCmd) => ({
        id: `ext_${extCmd.componentId}_${extCmd.commandId}`,
        group: '快捷操作' as const,
        title: extCmd.title,
        subtitle: extCmd.description || extCmd.componentName,
        icon: <Play16Regular />,
        action: closeAnd(() => {
          componentRuntime.executeCommand(extCmd.componentId, extCmd.commandId).catch(() => {});
        }),
      })),
    ];

    const matchedCmds = q
      ? commands.filter(
          (c) =>
            c.title.toLowerCase().includes(q) || (c.subtitle || '').toLowerCase().includes(q)
        )
      : commands;
    out.push(...matchedCmds);

    return out;
  }, [
    query,
    localTracks,
    localPlaylists,
    neteasePlaylists,
    onlineHits,
    desktopLyrics.enabled,
    darkMode,
    backdrop,
    setOpen,
    openDetail,
    setMiniMode,
    setDesktopLyrics,
    setSleepTimer,
    setDarkMode,
    setActiveTab,
    showToast,
  ]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query, onlineHits.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIdx((i) => (items.length > 0 ? (i + 1) % items.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIdx((i) => (items.length > 0 ? (i - 1 + items.length) % items.length : 0));
      } else if (e.key === 'Enter' && items[selectedIdx]) {
        e.preventDefault();
        items[selectedIdx].action();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, items, selectedIdx, setOpen]);

  if (!open) return null;

  let lastGroup = '';

  return (
    <div
      className="win-modal-backdrop"
      style={{ alignItems: 'flex-start', paddingTop: '11vh' }}
      onClick={() => setOpen(false)}
    >
      <div
        className="win-modal-card"
        style={{
          width: 580,
          maxWidth: '92vw',
          padding: 0,
          overflow: 'hidden',
          borderRadius: 12,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '12px 16px',
            borderBottom: '1px solid var(--win-stroke)',
          }}
        >
          <Search20Regular style={{ opacity: 0.7, flexShrink: 0 }} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索本地歌曲、歌单、在线曲目或输入快捷操作… (↑↓ 选择，Enter 播放)"
            style={{
              flex: 1,
              border: 'none',
              outline: 'none',
              background: 'transparent',
              color: 'var(--win-text-primary)',
              fontSize: 14,
              fontFamily: 'inherit',
            }}
          />
          <span
            style={{
              fontSize: 11,
              padding: '2px 6px',
              borderRadius: 4,
              background: 'var(--win-nav-active)',
              color: 'var(--win-text-secondary)',
            }}
          >
            Esc
          </span>
        </div>

        <div style={{ maxHeight: '56vh', overflowY: 'auto', padding: '6px 8px 10px' }}>
          {items.length === 0 ? (
            <div
              style={{
                padding: '30px 16px',
                textAlign: 'center',
                color: 'var(--win-text-secondary)',
                fontSize: 13,
              }}
            >
              {searchingOnline ? '正在搜索在线曲目…' : '没有找到匹配的结果'}
            </div>
          ) : (
            items.map((item, idx) => {
              const showHeader = item.group !== lastGroup;
              lastGroup = item.group;
              const active = idx === selectedIdx;
              return (
                <React.Fragment key={item.id}>
                  {showHeader && (
                    <div
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        color: 'var(--win-text-tertiary)',
                        padding: '8px 10px 4px',
                      }}
                    >
                      {item.group}
                    </div>
                  )}
                  <button
                    type="button"
                    onMouseEnter={() => setSelectedIdx(idx)}
                    onClick={item.action}
                    style={{
                      width: '100%',
                      border: 'none',
                      borderRadius: 8,
                      padding: '7px 10px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      textAlign: 'left',
                      cursor: 'pointer',
                      background: active ? 'var(--win-nav-active)' : 'transparent',
                      color: 'var(--win-text-primary)',
                      fontFamily: 'inherit',
                    }}
                  >
                    {item.coverUrl ? (
                      <img
                        src={item.coverUrl}
                        alt={item.title}
                        style={{
                          width: 32,
                          height: 32,
                          borderRadius: 6,
                          objectFit: 'cover',
                          flexShrink: 0,
                        }}
                      />
                    ) : (
                      <span
                        style={{
                          width: 32,
                          height: 32,
                          borderRadius: 6,
                          background: 'var(--win-card-bg)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                          color: 'var(--win-text-secondary)',
                        }}
                      >
                        {item.icon}
                      </span>
                    )}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="win-ellipsis" style={{ fontSize: 13.5, fontWeight: 500 }}>
                        {item.title}
                      </div>
                      {item.subtitle && (
                        <div
                          className="win-ellipsis"
                          style={{ fontSize: 11.5, color: 'var(--win-text-secondary)' }}
                        >
                          {item.subtitle}
                        </div>
                      )}
                    </div>
                  </button>
                </React.Fragment>
              );
            })
          )}
          {searchingOnline && items.length > 0 && (
            <div
              style={{
                padding: '6px 10px',
                fontSize: 11.5,
                color: 'var(--win-text-tertiary)',
              }}
            >
              正在补充在线搜索结果…
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
