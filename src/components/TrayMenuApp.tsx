import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  ArrowSwap16Regular,
  Checkmark16Regular,
  ChevronRight16Regular,
  LockClosed16Regular,
  LockOpen16Regular,
  Next16Regular,
  Pause16Regular,
  Play16Regular,
  Power20Regular,
  Previous16Regular,
  TextBulletListLtr16Regular,
  Window16Regular,
} from '@fluentui/react-icons';

interface TrayMenuState {
  title: string;
  artist: string;
  isPlaying: boolean;
  lyricsEnabled: boolean;
  lyricsLocked: boolean;
  lyricsMode: string;
  isDark: boolean;
}

const DEFAULT_STATE: TrayMenuState = {
  title: '',
  artist: '',
  isPlaying: false,
  lyricsEnabled: false,
  lyricsLocked: false,
  lyricsMode: 'taskbar',
  isDark: true,
};

function formatLyricsModeTag(mode: string): string {
  switch (mode) {
    case 'overlay':
    case 'floating':
      return '悬浮';
    case 'dock':
    case 'docked':
      return '停靠';
    case 'taskbar':
    default:
      return '任务栏';
  }
}

export const TrayMenuApp: React.FC = () => {
  const [state, setState] = useState<TrayMenuState>(DEFAULT_STATE);
  const shellRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const dismissSplash = (window as unknown as { __hideMeloSplash?: () => void }).__hideMeloSplash;
    if (dismissSplash) dismissSplash();

    document.documentElement.classList.add('melo-tray-menu-doc');
    document.body.classList.add('melo-tray-menu-doc');

    invoke<TrayMenuState>('get_tray_menu_state')
      .then((snap) => {
        if (snap) {
          setState(snap);
          document.documentElement.dataset.theme = snap.isDark ? 'dark' : 'light';
        }
      })
      .catch(() => {});

    let unlisten: (() => void) | null = null;
    listen<TrayMenuState>('tray-menu-state', (ev) => {
      if (ev.payload) {
        setState(ev.payload);
        document.documentElement.dataset.theme = ev.payload.isDark ? 'dark' : 'light';
      }
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        invoke('hide_tray_menu').catch(() => {});
        return;
      }
      const el = shellRef.current;
      if (!el) return;
      const items = Array.from(el.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
      if (items.length === 0) return;
      const idx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        items[(idx + 1) % items.length]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        items[idx <= 0 ? items.length - 1 : idx - 1]?.focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        items[0]?.focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        items[items.length - 1]?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (unlisten) unlisten();
      document.documentElement.classList.remove('melo-tray-menu-doc');
      document.body.classList.remove('melo-tray-menu-doc');
    };
  }, []);

  const trigger = (action: string) => {
    invoke('tray_menu_action', { action }).catch(() => {});
  };

  return (
    <div
      ref={shellRef}
      role="menu"
      aria-label="Melo 托盘菜单"
      className="win-tray-menu-shell"
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        type="button"
        role="menuitem"
        className="win-ctx-item"
        onClick={() => trigger('show')}
      >
        <span className="win-ctx-icon">
          <Window16Regular />
        </span>
        <span className="win-ctx-label">显示主窗口</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="win-ctx-item"
        onClick={() => trigger('toggle')}
      >
        <span className="win-ctx-icon">
          {state.isPlaying ? <Pause16Regular /> : <Play16Regular />}
        </span>
        <span className="win-ctx-label">{state.isPlaying ? '暂停播放' : '继续播放'}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="win-ctx-item"
        onClick={() => trigger('prev')}
      >
        <span className="win-ctx-icon">
          <Previous16Regular />
        </span>
        <span className="win-ctx-label">上一首</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="win-ctx-item"
        onClick={() => trigger('next')}
      >
        <span className="win-ctx-icon">
          <Next16Regular />
        </span>
        <span className="win-ctx-label">下一首</span>
      </button>

      <div className="win-ctx-sep" role="separator" />

      <button
        type="button"
        role="menuitem"
        className="win-ctx-item"
        onClick={() => trigger('lyrics_toggle')}
      >
        <span className="win-ctx-icon">
          {state.lyricsEnabled ? <Checkmark16Regular /> : <TextBulletListLtr16Regular />}
        </span>
        <span className="win-ctx-label">
          {state.lyricsEnabled ? '桌面歌词' : '开启桌面歌词'}
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="win-ctx-item"
        onClick={() => trigger('lyrics_mode')}
      >
        <span className="win-ctx-icon">
          <ArrowSwap16Regular />
        </span>
        <span className="win-ctx-label">歌词模式</span>
        <span className="win-tray-trailing">
          {formatLyricsModeTag(state.lyricsMode)}
          <ChevronRight16Regular style={{ width: 12, height: 12 }} />
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="win-ctx-item"
        onClick={() => trigger('lyrics_lock')}
      >
        <span className="win-ctx-icon">
          {state.lyricsLocked ? <LockOpen16Regular /> : <LockClosed16Regular />}
        </span>
        <span className="win-ctx-label">
          {state.lyricsLocked ? '解锁悬浮歌词' : '锁定歌词穿透'}
        </span>
      </button>

      <div className="win-ctx-sep" role="separator" />

      <button
        type="button"
        role="menuitem"
        className="win-ctx-item"
        onClick={() => trigger('quit')}
      >
        <span className="win-ctx-icon">
          <Power20Regular style={{ width: 16, height: 16 }} />
        </span>
        <span className="win-ctx-label">退出</span>
      </button>
    </div>
  );
};
