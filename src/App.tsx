import React, { useEffect, useMemo, useState } from 'react';
import {
  FluentProvider,
  webDarkTheme,
  webLightTheme,
} from '@fluentui/react-components';
import {
  checkSidecarHealth,
  getSmtcStatus,
  getSystemTheme,
  isTauri,
  lxApi,
  neteaseApi,
  qqApi,
  scanLocalMusicDirs,
  setCloseToTray,
  setWindowBackdrop,
  type SystemThemeColors,
} from './services/api';
import { applySystemAccentCss, buildFluentThemeFromSystem } from './utils/systemTheme';
import { audioEngine } from './services/audioEngine';
import { usePlayerStore } from './store/playerStore';
import { TitleBar } from './components/TitleBar';
import { Sidebar } from './components/Sidebar';
import { PlayerBar } from './components/PlayerBar';
import { QueueDrawer } from './components/QueueDrawer';
import { ImmersivePlayer } from './components/ImmersivePlayer';
import { TrackContextMenu } from './components/TrackContextMenu';
import { PlaylistPickerModal } from './components/PlaylistPickerModal';
import { LyricCardModal } from './components/LyricCardModal';
import { TermsModal } from './components/TermsModal';
import { HomeView } from './components/views/HomeView';
import { LocalMusicView } from './components/views/LocalMusicView';
import { NeteaseView } from './components/views/NeteaseView';
import { QqMusicView } from './components/views/QqMusicView';
import { AppleMusicView } from './components/views/AppleMusicView';
import { LxSourceView } from './components/views/LxSourceView';
import { SearchView } from './components/views/SearchView';
import { StatsView } from './components/views/StatsView';
import { SettingsView } from './components/views/SettingsView';
import { DetailView } from './components/views/DetailView';

// Keep native Fluent surface tokens intact so Dropdown/Popover menus stay opaque!
export const App: React.FC = () => {
  const activeTab = usePlayerStore((s) => s.activeTab);
  const darkMode = usePlayerStore((s) => s.darkMode);
  const backdrop = usePlayerStore((s) => s.backdrop);
  const toastMessage = usePlayerStore((s) => s.toastMessage);
  const setSidecarOnline = usePlayerStore((s) => s.setSidecarOnline);
  const setNeteaseProfile = usePlayerStore((s) => s.setNeteaseProfile);
  const setQqProfile = usePlayerStore((s) => s.setQqProfile);
  const setQqPlaylists = usePlayerStore((s) => s.setQqPlaylists);
  const mergeNeteaseLikes = usePlayerStore((s) => s.mergeNeteaseLikes);
  const setLxState = usePlayerStore((s) => s.setLxState);
  const setLocalTracks = usePlayerStore((s) => s.setLocalTracks);
  const setSmtcStatus = usePlayerStore((s) => s.setSmtcStatus);
  const [sysColors, setSysColors] = useState<SystemThemeColors | null>(null);

  const fluentTheme = useMemo(() => {
    if (sysColors) return buildFluentThemeFromSystem(sysColors, darkMode);
    return darkMode ? webDarkTheme : webLightTheme;
  }, [sysColors, darkMode]);

  useEffect(() => {
    if (sysColors) {
      applySystemAccentCss(sysColors, darkMode);
    }
  }, [sysColors, darkMode]);

  useEffect(() => {
    audioEngine.init();
    setWindowBackdrop(backdrop, darkMode);
    setCloseToTray(usePlayerStore.getState().closeToTray);
    getSmtcStatus().then(setSmtcStatus).catch(() => {});

    const syncSystemColors = () => {
      getSystemTheme()
        .then((c) => {
          if (c) setSysColors(c);
        })
        .catch(() => {});
    };
    syncSystemColors();
    window.addEventListener('focus', syncSystemColors);

    // Auto-scan saved local music folders on startup (if enabled)
    const { localDirs: savedDirs, autoScanLocal } = usePlayerStore.getState();
    if (autoScanLocal && savedDirs.length > 0 && isTauri()) {
      scanLocalMusicDirs(savedDirs).then(setLocalTracks).catch(() => {});
    }

    // Connect to Node sidecar with quick retries while Rust spawns it
    let cancelled = false;
    let attempts = 0;
    const connectSidecar = async () => {
      while (!cancelled && attempts < 10) {
        attempts += 1;
        const ok = await checkSidecarHealth();
        if (ok) {
          setSidecarOnline(true);
          neteaseApi
            .getAccount()
            .then((acc) => {
              if (acc.loggedIn && acc.profile) {
                setNeteaseProfile(acc.profile);
                neteaseApi
                  .likeList(acc.profile.userId)
                  .then((r) => mergeNeteaseLikes(r.ids || []))
                  .catch(() => {});
                neteaseApi
                  .userPlaylists(acc.profile.userId)
                  .then((pls) => usePlayerStore.getState().setNeteasePlaylists(pls))
                  .catch(() => {});
              }
            })
            .catch(() => {});
          lxApi
            .listSources()
            .then((res) => setLxState(res.activeId, res.sources))
            .catch(() => {});
          qqApi
            .getAccount()
            .then((acc) => {
              if (acc.loggedIn && acc.profile) {
                setQqProfile(acc.profile);
                setQqPlaylists(acc.playlists || []);
              }
            })
            .catch(() => {});
          return;
        }
        await new Promise((r) => setTimeout(r, 800));
      }
    };
    connectSidecar();

    // Global spacebar play/pause shortcut
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('melo-focus-search'));
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.code === 'Space') {
        e.preventDefault();
        audioEngine.togglePlay();
      }
    };
    // Suppress browser default context menu globally except inside text inputs
    const onGlobalContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('contextmenu', onGlobalContextMenu);

    return () => {
      cancelled = true;
      window.removeEventListener('focus', syncSystemColors);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('contextmenu', onGlobalContextMenu);
    };
  }, []);

  const renderView = () => {
    switch (activeTab) {
      case 'home':
        return <HomeView />;
      case 'local':
        return <LocalMusicView />;
      case 'netease':
        return <NeteaseView />;
      case 'qq':
        return <QqMusicView />;
      case 'apple':
        return <AppleMusicView />;
      case 'lx':
        return <LxSourceView />;
      case 'search':
        return <SearchView />;
      case 'stats':
        return <StatsView />;
      case 'detail':
        return <DetailView />;
      case 'settings':
        return <SettingsView />;
      default:
        return <HomeView />;
    }
  };

  return (
    <FluentProvider
      theme={fluentTheme}
      style={{ height: '100%', background: 'transparent' }}
    >
      <div
        className={`aura-shell ${!isTauri() || backdrop === 'none' ? 'no-native-mica' : ''}`}
        data-theme={darkMode ? 'dark' : 'light'}
      >
        <TitleBar />

        <div className="win-body">
          <Sidebar />
          <main className="win-content-layer">{renderView()}</main>
        </div>

        <PlayerBar />
        <QueueDrawer />
        <ImmersivePlayer />
        <TrackContextMenu />
        <PlaylistPickerModal />
        <LyricCardModal />
        <TermsModal />

        {toastMessage && <div className="win-toast">{toastMessage}</div>}
      </div>
    </FluentProvider>
  );
};

export default App;
