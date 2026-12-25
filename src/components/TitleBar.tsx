import React, { useState, useEffect, useRef } from 'react';
import {
  ChevronLeft16Regular,
  Dismiss16Regular,
  Maximize16Regular,
  Navigation16Regular,
  PictureInPictureEnter16Regular,
  Search16Regular,
  SquareMultiple16Regular,
  Subtract16Regular,
  WeatherMoon16Regular,
  WeatherSunny16Regular,
} from '@fluentui/react-icons';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isTauri, setMiniModeWindow } from '../services/api';
import { usePlayerStore } from '../store/playerStore';
import { MeloLogo } from './MeloLogo';

export const TitleBar: React.FC = () => {
  const searchQuery = usePlayerStore((s) => s.searchQuery);
  const setSearchQuery = usePlayerStore((s) => s.setSearchQuery);
  const activeTab = usePlayerStore((s) => s.activeTab);
  const prevTab = usePlayerStore((s) => s.prevTab);
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const closeDetail = usePlayerStore((s) => s.closeDetail);
  const darkMode = usePlayerStore((s) => s.darkMode);
  const setDarkMode = usePlayerStore((s) => s.setDarkMode);
  const closeToTray = usePlayerStore((s) => s.closeToTray);
  const setMiniMode = usePlayerStore((s) => s.setMiniMode);
  const sidebarCollapsed = usePlayerStore((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = usePlayerStore((s) => s.setSidebarCollapsed);
  const [maximized, setMaximized] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const canGoBack = activeTab === 'detail' || (activeTab !== 'home' && prevTab !== activeTab);

  useEffect(() => {
    const onFocusSearch = () => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener('melo-focus-search', onFocusSearch);
    return () => window.removeEventListener('melo-focus-search', onFocusSearch);
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    const win = getCurrentWindow();
    win.isMaximized().then(setMaximized).catch(() => {});
    const unlisten = win.onResized(() => {
      win.isMaximized().then(setMaximized).catch(() => {});
    });
    return () => {
      unlisten.then((fn) => fn()).catch(() => {});
    };
  }, []);

  const handleBack = () => {
    if (activeTab === 'detail') closeDetail();
    else setActiveTab(prevTab || 'home');
  };

  const handleMinimize = () => {
    if (isTauri()) getCurrentWindow().minimize().catch(() => {});
  };

  const handleToggleMaximize = async () => {
    if (!isTauri()) return;
    const win = getCurrentWindow();
    await win.toggleMaximize().catch(() => {});
    setMaximized(await win.isMaximized().catch(() => false));
  };

  const handleClose = () => {
    if (isTauri()) getCurrentWindow().close().catch(() => {});
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && searchQuery.trim()) {
      setActiveTab('search');
    }
  };

  return (
    <header className="win-titlebar" data-tauri-drag-region>
      <div className="win-titlebar-left" data-tauri-drag-region>
        <button
          className="win-titlebar-back"
          style={{ marginLeft: 0, marginRight: 2 }}
          onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
          title={sidebarCollapsed ? '展开导航栏' : '折叠导航栏'}
          aria-label={sidebarCollapsed ? '展开导航栏' : '折叠导航栏'}
        >
          <Navigation16Regular />
        </button>
        <MeloLogo size={20} className="win-app-logo-img" />
        <span className="win-app-title">Melo</span>
        {canGoBack && (
          <button
            className="win-titlebar-back"
            onClick={handleBack}
            title="返回上一页"
            aria-label="返回上一页"
          >
            <ChevronLeft16Regular />
          </button>
        )}
      </div>

      <div className="win-titlebar-search">
        <div className="win-search-capsule">
          <Search16Regular style={{ flexShrink: 0, opacity: 0.72 }} />
          <input
            ref={searchInputRef}
            placeholder="搜索歌曲、歌手、专辑或跨源歌单…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
          />
          <kbd className="win-search-kbd">Ctrl K</kbd>
        </div>
      </div>

      <div className="win-titlebar-controls">
        <button
          className="win-caption-btn"
          title={darkMode ? '切换浅色外观' : '切换深色外观'}
          onClick={() => setDarkMode(!darkMode)}
          aria-label="切换明暗外观"
        >
          {darkMode ? <WeatherSunny16Regular /> : <WeatherMoon16Regular />}
        </button>
        <button
          className="win-caption-btn"
          title="迷你悬浮小窗模式"
          onClick={() => {
            setMiniMode(true);
            setMiniModeWindow(true).catch(() => {});
          }}
          aria-label="迷你悬浮小窗"
        >
          <PictureInPictureEnter16Regular />
        </button>
        <button
          className="win-caption-btn"
          title="最小化"
          onClick={handleMinimize}
          aria-label="最小化"
        >
          <Subtract16Regular />
        </button>
        <button
          className="win-caption-btn"
          title={maximized ? '还原' : '最大化'}
          onClick={handleToggleMaximize}
          aria-label="最大化"
        >
          {maximized ? <SquareMultiple16Regular /> : <Maximize16Regular />}
        </button>
        <button
          className="win-caption-btn close"
          title={closeToTray ? '最小化到托盘（后台播放）' : '关闭'}
          onClick={handleClose}
          aria-label="关闭"
        >
          <Dismiss16Regular />
        </button>
      </div>
    </header>
  );
};
