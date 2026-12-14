import React, { useState, useEffect, useRef } from 'react';
import { Input } from '@fluentui/react-components';
import {
  Dismiss16Regular,
  Maximize16Regular,
  PictureInPictureEnter16Regular,
  Search20Regular,
  SquareMultiple16Regular,
  Subtract16Regular,
} from '@fluentui/react-icons';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isTauri, setMiniModeWindow } from '../services/api';
import { usePlayerStore } from '../store/playerStore';
import { MeloLogo } from './MeloLogo';

export const TitleBar: React.FC = () => {
  const searchQuery = usePlayerStore((s) => s.searchQuery);
  const setSearchQuery = usePlayerStore((s) => s.setSearchQuery);
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const closeToTray = usePlayerStore((s) => s.closeToTray);
  const setMiniMode = usePlayerStore((s) => s.setMiniMode);
  const [maximized, setMaximized] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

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
        <MeloLogo size={20} className="win-app-logo-img" />
        <span className="win-app-title">Melo</span>
      </div>

      <div className="win-titlebar-search">
        <Input
          ref={searchInputRef}
          style={{ width: '100%' }}
          size="small"
          appearance="filled-darker"
          contentBefore={<Search20Regular />}
          placeholder="搜索本地、网易云、QQ 或 LX 音源… (Ctrl+K 快捷面板)"
          value={searchQuery}
          onChange={(_, data) => setSearchQuery(data.value)}
          onKeyDown={handleSearchKeyDown}
        />
      </div>

      <div className="win-titlebar-controls">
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
