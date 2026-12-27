import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import {
  FluentProvider,
  webDarkTheme,
  webLightTheme,
} from '@fluentui/react-components';
import { listen } from '@tauri-apps/api/event';
import {
  checkSidecarHealth,
  cloudLibraryApi,
  getFlowPalette,
  getSidecarStatus,
  getSmtcStatus,
  getSystemTheme,
  initSidecarToken,
  isTauri,
  lxApi,
  neteaseApi,
  qqApi,
  remoteApi,
  registerLocalDirs,
  scanLocalMusicDirs,
  setCloseToTray,
  setWindowBackdrop,
  updateTaskbarThumbnailState,
  type FlowPalette,
  type SystemThemeColors,
} from './services/api';
import {
  applyCoverAccentCss,
  buildFluentThemeFromHex,
  resolveSoftAccent,
} from './utils/systemTheme';
import { audioEngine } from './services/audioEngine';
import { usePlayerStore } from './store/playerStore';
import { TitleBar } from './components/TitleBar';
import { Sidebar } from './components/Sidebar';
import { PlayerBar } from './components/PlayerBar';
import { TrackContextMenu } from './components/TrackContextMenu';
import { TermsModal } from './components/TermsModal';
import { UpdateBanner } from './components/UpdateBanner';
import { HomeView } from './components/views/HomeView';

const TagEditorModal = lazy(() =>
  import('./components/TagEditorModal').then((m) => ({ default: m.TagEditorModal }))
);
const SignalPathModal = lazy(() =>
  import('./components/SignalPathModal').then((m) => ({ default: m.SignalPathModal }))
);
const CommandPalette = lazy(() =>
  import('./components/CommandPalette').then((m) => ({ default: m.CommandPalette }))
);
const MiniPlayerView = lazy(() =>
  import('./components/MiniPlayerView').then((m) => ({ default: m.MiniPlayerView }))
);

const QueueDrawer = lazy(() =>
  import('./components/QueueDrawer').then((m) => ({ default: m.QueueDrawer }))
);
const SongInfoDrawer = lazy(() =>
  import('./components/SongInfoDrawer').then((m) => ({ default: m.SongInfoDrawer }))
);
const ImmersivePlayer = lazy(() =>
  import('./components/ImmersivePlayer').then((m) => ({ default: m.ImmersivePlayer }))
);
const PlaylistPickerModal = lazy(() =>
  import('./components/PlaylistPickerModal').then((m) => ({ default: m.PlaylistPickerModal }))
);
const LyricCardModal = lazy(() =>
  import('./components/LyricCardModal').then((m) => ({ default: m.LyricCardModal }))
);
const LocalMusicView = lazy(() =>
  import('./components/views/LocalMusicView').then((m) => ({ default: m.LocalMusicView }))
);
const DownloadsView = lazy(() =>
  import('./components/views/DownloadsView').then((m) => ({ default: m.DownloadsView }))
);
const CrossPlaylistsView = lazy(() =>
  import('./components/views/CrossPlaylistsView').then((m) => ({ default: m.CrossPlaylistsView }))
);
const CloudLibraryView = lazy(() =>
  import('./components/views/CloudLibraryView').then((m) => ({ default: m.CloudLibraryView }))
);
const NeteaseView = lazy(() =>
  import('./components/views/NeteaseView').then((m) => ({ default: m.NeteaseView }))
);
const ExploreView = lazy(() =>
  import('./components/views/ExploreView').then((m) => ({ default: m.ExploreView }))
);
const RecentView = lazy(() =>
  import('./components/views/RecentView').then((m) => ({ default: m.RecentView }))
);
const QqMusicView = lazy(() =>
  import('./components/views/QqMusicView').then((m) => ({ default: m.QqMusicView }))
);
const AppleMusicView = lazy(() =>
  import('./components/views/AppleMusicView').then((m) => ({ default: m.AppleMusicView }))
);
const LxSourceView = lazy(() =>
  import('./components/views/LxSourceView').then((m) => ({ default: m.LxSourceView }))
);
const SearchView = lazy(() =>
  import('./components/views/SearchView').then((m) => ({ default: m.SearchView }))
);
const StatsView = lazy(() =>
  import('./components/views/StatsView').then((m) => ({ default: m.StatsView }))
);
const DesktopLyricsView = lazy(() =>
  import('./components/views/DesktopLyricsView').then((m) => ({ default: m.DesktopLyricsView }))
);
const SettingsView = lazy(() =>
  import('./components/views/SettingsView').then((m) => ({ default: m.SettingsView }))
);
const DetailView = lazy(() =>
  import('./components/views/DetailView').then((m) => ({ default: m.DetailView }))
);

// Keep native Fluent surface tokens intact so Dropdown/Popover menus stay opaque!
export const App: React.FC = () => {
  const activeTab = usePlayerStore((s) => s.activeTab);
  const fullPlayerOpen = usePlayerStore((s) => s.fullPlayerOpen);
  const queueDrawerOpen = usePlayerStore((s) => s.queueDrawerOpen);
  const songInfoTrack = usePlayerStore((s) => s.songInfoTrack);
  const playlistPickerTrack = usePlayerStore((s) => s.playlistPickerTrack);
  const tagEditorTrack = usePlayerStore((s) => s.tagEditorTrack);
  const commandPaletteOpen = usePlayerStore((s) => s.commandPaletteOpen);
  const miniMode = usePlayerStore((s) => s.miniMode);
  const lanRemoteEnabled = usePlayerStore((s) => s.lanRemoteEnabled);
  const sidecarOnline = usePlayerStore((s) => s.sidecarOnline);

  // Sync playback state & execute commands from LAN mobile remote when enabled
  useEffect(() => {
    if (!lanRemoteEnabled || !sidecarOnline) return;
    let active = true;
    remoteApi.toggle(true).catch(() => {});
    const timer = window.setInterval(async () => {
      if (!active) return;
      const st = usePlayerStore.getState();
      const cur = st.currentTrack;
      const nowMs = st.currentTimeMs;
      const activeLine = st.lyrics.find((l) => nowMs >= l.startTime && nowMs <= l.endTime);
      const lyricLine = activeLine ? activeLine.words.map((w) => w.word).join('').trim() : '';
      try {
        const res = await remoteApi.sync({
          title: cur?.title || '未播放',
          artist: cur?.artist || 'Melo',
          album: cur?.album || '',
          coverUrl: cur?.coverUrl || '',
          isPlaying: st.isPlaying,
          currentTimeMs: st.currentTimeMs,
          durationMs: st.durationMs,
          volume: st.muted ? 0 : st.volume,
          lyricLine,
        });
        for (const cmd of res.commands || []) {
          if (cmd.action === 'togglePlay') audioEngine.togglePlay();
          else if (cmd.action === 'next') audioEngine.next(false);
          else if (cmd.action === 'previous') audioEngine.previous();
          else if (cmd.action === 'volume' && typeof cmd.value === 'number') {
            audioEngine.setVolume(cmd.value);
          }
        }
      } catch {}
    }, 1100);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [lanRemoteEnabled, sidecarOnline]);
  const lyricCardOpen = usePlayerStore((s) => s.lyricCardOpen);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);
  const [windowHidden, setWindowHidden] = useState(false);
  const darkMode = usePlayerStore((s) => s.darkMode);
  const backdrop = usePlayerStore((s) => s.backdrop);
  const accentColorMode = usePlayerStore((s) => s.accentColorMode);
  const customAccentColor = usePlayerStore((s) => s.customAccentColor);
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
  const [flowPalette, setFlowPalette] = useState<FlowPalette | null>(null);

  const activePalette = currentTrack ? flowPalette : null;

  const fluentTheme = useMemo(() => {
    const softAccent = resolveSoftAccent(
      activePalette,
      darkMode,
      sysColors,
      accentColorMode,
      customAccentColor
    );
    if (activePalette || sysColors || accentColorMode !== 'cover') {
      return buildFluentThemeFromHex(softAccent, darkMode);
    }
    return darkMode ? webDarkTheme : webLightTheme;
  }, [activePalette, sysColors, darkMode, accentColorMode, customAccentColor]);

  useEffect(() => {
    applyCoverAccentCss(
      activePalette,
      darkMode,
      sysColors,
      accentColorMode,
      customAccentColor
    );
  }, [activePalette, sysColors, darkMode, accentColorMode, customAccentColor]);

  useEffect(() => {
    setWindowBackdrop(backdrop, darkMode);
  }, [backdrop, darkMode]);

  useEffect(() => {
    getFlowPalette().then((p) => {
      if (p) setFlowPalette(p);
    });
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    listen<FlowPalette>('melo-flow-palette', (ev) => {
      if (ev.payload?.base) setFlowPalette(ev.payload);
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  useEffect(() => {
    const isLiked = currentTrack ? likedTrackIds.includes(currentTrack.id) : false;
    updateTaskbarThumbnailState({
      title: currentTrack?.title || '',
      artist: currentTrack?.artist || '',
      isPlaying,
      isLiked,
      hasTrack: Boolean(currentTrack),
    });
  }, [currentTrack, isPlaying, likedTrackIds]);

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    listen<{ hidden: boolean }>('window-background-changed', (ev) => {
      setWindowHidden(Boolean(ev.payload?.hidden));
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  useEffect(() => {
    // Dismiss instant HTML splash on first painted frame
    const rafId = requestAnimationFrame(() => {
      (window as unknown as { __hideMeloSplash?: () => void }).__hideMeloSplash?.();
    });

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

    // Defer local folder scan slightly so cold start stays snappy
    const scanTimer = window.setTimeout(() => {
      const { localDirs: savedDirs, autoScanLocal } = usePlayerStore.getState();
      if (savedDirs.length > 0 && isTauri()) {
        // Register with sidecar allowlist first so restored local tracks play
        // even when auto-scan is off.
        registerLocalDirs(savedDirs).catch(() => {});
        if (autoScanLocal) {
          scanLocalMusicDirs(savedDirs).then(setLocalTracks).catch(() => {});
        }
      }
    }, 450);

    // Fast backoff handshake with Node sidecar
    let cancelled = false;
    const delays = [20, 35, 50, 80, 120, 180, 260, 400, 600, 800];
    const connectSidecar = async () => {
      for (let i = 0; !cancelled && i < delays.length; i++) {
        const ok = await checkSidecarHealth();
        if (ok) {
          await initSidecarToken();
          setSidecarOnline(true);
          audioEngine.reloadCurrentTrackLyrics();
          const cachedProfile = usePlayerStore.getState().neteaseProfile;
          if (cachedProfile?.userId) {
            neteaseApi
              .userPlaylists(cachedProfile.userId)
              .then((pls) => usePlayerStore.getState().setNeteasePlaylists(pls))
              .catch(() => {});
          }
          neteaseApi
            .getAccount()
            .then((acc) => {
              if (acc.loggedIn && acc.profile) {
                setNeteaseProfile(acc.profile);
                neteaseApi
                  .likeList(acc.profile.userId)
                  .then((r) => mergeNeteaseLikes(r.ids || []))
                  .catch(() => {});
                if (acc.profile.userId !== cachedProfile?.userId) {
                  neteaseApi
                    .userPlaylists(acc.profile.userId)
                    .then((pls) => usePlayerStore.getState().setNeteasePlaylists(pls))
                    .catch(() => {});
                }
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
          cloudLibraryApi
            .listServers()
            .then((res) => usePlayerStore.getState().setCloudServers(res.servers || []))
            .catch(() => {});
          return;
        }
        await new Promise((r) => setTimeout(r, delays[i]));
      }
      if (!cancelled) {
        const st = await getSidecarStatus();
        if (st?.error) {
          usePlayerStore.getState().showToast(st.error);
        } else {
          usePlayerStore.getState().showToast('在线音乐服务未能启动，请检查 41920 端口占用或重新安装');
        }
      }
    };
    connectSidecar();

    // Global shortcuts: Ctrl+K command palette, Ctrl+F search focus, Space play/pause
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const st = usePlayerStore.getState();
        st.setCommandPaletteOpen(!st.commandPaletteOpen);
        return;
      }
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
      cancelAnimationFrame(rafId);
      window.clearTimeout(scanTimer);
      window.removeEventListener('focus', syncSystemColors);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('contextmenu', onGlobalContextMenu);
    };
  }, []);

  const renderView = () => {
    switch (activeTab) {
      case 'home':
        return <HomeView />;
      case 'explore':
        return <ExploreView />;
      case 'recent':
        return <RecentView />;
      case 'ncm_cloud':
        return <NeteaseView key="ncm_cloud" initialSubTab="cloud" />;
      case 'local':
        return <LocalMusicView />;
      case 'downloads':
        return <DownloadsView />;
      case 'playlists':
        return <CrossPlaylistsView />;
      case 'cloud':
        return <CloudLibraryView />;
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
      case 'lyrics':
        return <DesktopLyricsView />;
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
        <div className="win-ambient-bleed" aria-hidden="true" />
        {miniMode ? (
          <Suspense fallback={null}>
            <MiniPlayerView />
          </Suspense>
        ) : (
          <>
            <TitleBar />

            <div className="win-body">
              <Sidebar />
              <main className="win-content-layer">
                <Suspense fallback={null}>{renderView()}</Suspense>
              </main>
            </div>

            <PlayerBar />
            <Suspense fallback={null}>
              {!windowHidden && queueDrawerOpen && <QueueDrawer />}
              {!windowHidden && fullPlayerOpen && <ImmersivePlayer />}
              {!windowHidden && songInfoTrack && <SongInfoDrawer />}
              {!windowHidden && playlistPickerTrack && <PlaylistPickerModal />}
              {!windowHidden && tagEditorTrack && <TagEditorModal />}
              {!windowHidden && commandPaletteOpen && <CommandPalette />}
              {!windowHidden && lyricCardOpen && <LyricCardModal />}
              {!windowHidden && <SignalPathModal />}
            </Suspense>
            <TrackContextMenu />
            <TermsModal />
            <UpdateBanner />
          </>
        )}

        {toastMessage && <div className="win-toast">{toastMessage}</div>}
      </div>
    </FluentProvider>
  );
};

export default App;
