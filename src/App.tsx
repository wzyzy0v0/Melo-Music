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
import { applyUiFontToDocument } from './data/fontPresets';
import { audioEngine } from './services/audioEngine';
import { rustAudioBridge } from './services/audio/rustAudioBridge';
import { toggleLikeTrack } from './services/trackActions';
import { componentRuntime } from './services/componentRuntime';
import { usePlayerStore } from './store/playerStore';
import { TitleBar } from './components/TitleBar';
import { Sidebar } from './components/Sidebar';
import { PlayerBar } from './components/PlayerBar';
import { TrackContextMenu } from './components/TrackContextMenu';
import { QueueDrawer } from './components/QueueDrawer';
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

const SmartShuffleModal = lazy(() =>
  import('./components/SmartShuffleModal').then((m) => ({ default: m.SmartShuffleModal }))
);
const OnboardingWizardModal = lazy(() =>
  import('./components/OnboardingWizardModal').then((m) => ({ default: m.OnboardingWizardModal }))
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
      const activeIdx = st.lyrics.findIndex((l) => nowMs >= l.startTime && nowMs <= l.endTime);
      const activeLine = activeIdx >= 0 ? st.lyrics[activeIdx] : undefined;
      const lineText = (l?: (typeof st.lyrics)[number]) =>
        l ? l.words.map((w) => w.word).join('').trim() : '';
      const lyricLine = lineText(activeLine);
      const lyricTrans = activeLine?.translatedLyric?.trim() || '';
      const prevLyric = activeIdx > 0 ? lineText(st.lyrics[activeIdx - 1]) : '';
      const nextLyric =
        activeIdx >= 0 && activeIdx + 1 < st.lyrics.length ? lineText(st.lyrics[activeIdx + 1]) : '';
      const accentHex =
        getComputedStyle(document.documentElement).getPropertyValue('--win-accent').trim() ||
        '#60a5fa';
      const startQ = Math.max(0, st.currentIndex - 2);
      const remoteQueue = st.queue.slice(startQ, startQ + 18).map((t, offset) => ({
        index: startQ + offset,
        title: t.title,
        artist: t.artist,
        active: startQ + offset === st.currentIndex,
      }));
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
          lyricTrans,
          prevLyric,
          nextLyric,
          isLiked: cur ? st.likedTrackIds.includes(cur.id) : false,
          playMode: st.playMode,
          qualityLabel: st.activePlaybackMeta?.badgeLabel || '',
          accentHex,
          queue: remoteQueue,
        });
        for (const cmd of res.commands || []) {
          if (cmd.action === 'togglePlay') audioEngine.togglePlay();
          else if (cmd.action === 'next') audioEngine.next(false);
          else if (cmd.action === 'previous') audioEngine.previous();
          else if (cmd.action === 'volume' && typeof cmd.value === 'number') {
            audioEngine.setVolume(cmd.value);
          } else if (cmd.action === 'seek' && typeof cmd.value === 'number') {
            audioEngine.seek(cmd.value);
          } else if (cmd.action === 'cyclePlayMode') {
            usePlayerStore.getState().cyclePlayMode();
          } else if (cmd.action === 'toggleLike' && cur) {
            void import('./services/trackActions').then((m) => m.toggleLikeTrack(cur));
          } else if (cmd.action === 'playQueueIndex' && typeof cmd.value === 'number') {
            const target = usePlayerStore.getState().queue[cmd.value];
            if (target) void audioEngine.playTrack(target);
          }
        }
      } catch {}
    }, 900);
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
  const uiFontPreset = usePlayerStore((s) => s.uiFontPreset);
  const customUiFont = usePlayerStore((s) => s.customUiFont);
  const accentColorMode = usePlayerStore((s) => s.accentColorMode);
  const customAccentColor = usePlayerStore((s) => s.customAccentColor);
  const toastMessage = usePlayerStore((s) => s.toastMessage);
  const setSidecarOnline = usePlayerStore((s) => s.setSidecarOnline);
  const setNeteaseProfile = usePlayerStore((s) => s.setNeteaseProfile);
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
    applyUiFontToDocument(uiFontPreset, customUiFont);
  }, [uiFontPreset, customUiFont]);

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
    if (!currentTrack) return;
    componentRuntime.emitEvent('track:change', {
      id: currentTrack.id,
      title: currentTrack.title,
      artist: currentTrack.artist,
      album: currentTrack.album,
      durationMs: currentTrack.durationMs,
      source: currentTrack.source,
    });
  }, [currentTrack?.id]);

  useEffect(() => {
    componentRuntime.emitEvent('playback:state', {
      isPlaying,
      trackId: currentTrack?.id ?? null,
    });
  }, [isPlaying, currentTrack?.id]);

  useEffect(() => {
    componentRuntime.emitEvent('theme:change', {
      darkMode,
      backdrop,
    });
  }, [darkMode, backdrop]);

  useEffect(() => {
    componentRuntime.emitEvent('like:change', {
      count: likedTrackIds.length,
    });
  }, [likedTrackIds.length]);

  // Dispatch remaining Pulse events via store subscription (zero React re-render overhead)
  useEffect(() => {
    let prevQueue = usePlayerStore.getState().queue;
    let prevVolume = usePlayerStore.getState().volume;
    let prevAccent = usePlayerStore.getState().customAccentColor;
    let prevLyricIdx = -1;
    let lastTickEmit = 0;

    const unsub = usePlayerStore.subscribe((s) => {
      if (s.queue !== prevQueue) {
        prevQueue = s.queue;
        componentRuntime.emitEvent('queue:change', {
          count: s.queue.length,
          currentIndex: s.currentIndex,
        });
      }
      if (s.volume !== prevVolume) {
        prevVolume = s.volume;
        componentRuntime.emitEvent('volume:change', { volume: s.volume });
      }
      const nextAccent =
        (typeof document !== 'undefined'
          ? getComputedStyle(document.documentElement).getPropertyValue('--accent-color').trim()
          : '') || s.customAccentColor;
      if (nextAccent && nextAccent !== prevAccent) {
        prevAccent = nextAccent;
        componentRuntime.emitEvent('accent:change', { accentHex: nextAccent });
      }
      const now = Date.now();
      if (s.isPlaying && now - lastTickEmit >= 500) {
        lastTickEmit = now;
        componentRuntime.emitEvent('time:tick', {
          currentTimeMs: Math.round(s.currentTimeMs || 0),
          durationMs: Math.round(s.durationMs || 0),
        });
      }
      if (s.lyrics.length > 0) {
        const curMs = s.currentTimeMs || 0;
        let idx = -1;
        for (let i = 0; i < s.lyrics.length; i++) {
          if (s.lyrics[i].startTime <= curMs) idx = i;
          else break;
        }
        if (idx !== prevLyricIdx) {
          prevLyricIdx = idx;
          if (idx >= 0) {
            const line = s.lyrics[idx];
            componentRuntime.emitEvent('lyric:line', {
              startTimeMs: line.startTime,
              text: line.words.map((w) => w.word).join(''),
              translation: line.translatedLyric || undefined,
            });
          }
        }
      } else if (prevLyricIdx !== -1) {
        prevLyricIdx = -1;
      }
    });
    return unsub;
  }, []);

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
    const mapTrackSnap = (t: any) => ({
      id: t.id,
      title: t.title,
      artist: t.artist,
      album: t.album,
      durationMs: t.durationMs,
      coverUrl: t.coverUrl,
      source: t.source,
    });
    componentRuntime.setHostAdapter({
      getPlaybackState: () => {
        const s = usePlayerStore.getState();
        return {
          track: s.currentTrack ? mapTrackSnap(s.currentTrack) : null,
          isPlaying: s.isPlaying,
          currentTimeMs: s.currentTimeMs,
          durationMs: s.durationMs,
          volume: s.volume,
          playMode: s.playMode,
          playbackRate: s.playbackRate,
        };
      },
      play: () => {
        if (!usePlayerStore.getState().isPlaying) audioEngine.togglePlay();
      },
      pause: () => {
        if (usePlayerStore.getState().isPlaying) audioEngine.togglePlay();
      },
      togglePlay: () => audioEngine.togglePlay(),
      next: () => audioEngine.next(),
      previous: () => audioEngine.previous(),
      seek: (ms) => audioEngine.seek(ms),
      setVolume: (v) => audioEngine.setVolume(v),
      setPlayMode: (mode) => usePlayerStore.getState().setPlayMode(mode),
      setPlaybackRate: (rate, preservePitch) => {
        const s = usePlayerStore.getState();
        s.setPlaybackRate(rate);
        if (preservePitch !== undefined) s.setPreservePitch(preservePitch);
        void rustAudioBridge.setPlaybackRate(rate, preservePitch ?? s.preservePitch);
      },
      setSleepTimer: (minutes) => usePlayerStore.getState().setSleepTimer(minutes, false),
      getQueue: () => usePlayerStore.getState().queue.map(mapTrackSnap),
      playQueueIndex: (idx) => {
        const q = usePlayerStore.getState().queue;
        if (idx >= 0 && idx < q.length) {
          void audioEngine.playTrack(q[idx], q);
        }
      },
      removeQueueAt: (idx) => {
        const q = usePlayerStore.getState().queue;
        if (idx >= 0 && idx < q.length) {
          usePlayerStore.getState().removeTrackFromQueue(q[idx].id);
        }
      },
      reorderQueue: (fromIdx, toIdx) => {
        const s = usePlayerStore.getState();
        const nextQ = [...s.queue];
        if (fromIdx < 0 || fromIdx >= nextQ.length || toIdx < 0 || toIdx >= nextQ.length) return;
        const [moved] = nextQ.splice(fromIdx, 1);
        nextQ.splice(toIdx, 0, moved);
        const curIdx = s.currentTrack ? nextQ.findIndex((t) => t.id === s.currentTrack?.id) : -1;
        usePlayerStore.setState({ queue: nextQ, currentIndex: curIdx });
      },
      optimizeQueueFlowRank: async () => {
        await audioEngine.optimizeQueueWithFlowRank();
      },
      getLocalTracks: () => usePlayerStore.getState().localTracks.map(mapTrackSnap),
      getPlaylists: () => {
        const s = usePlayerStore.getState();
        return [
          ...s.localPlaylists.map((p) => ({
            id: p.id,
            name: p.name,
            source: 'local',
            trackCount: p.tracks.length,
            coverUrl: p.coverUrl || p.tracks[0]?.coverUrl,
          })),
          ...s.neteasePlaylists.map((p) => ({
            id: p.id,
            name: p.name,
            source: 'netease',
            trackCount: p.trackCount || 0,
            coverUrl: p.coverUrl,
          })),
        ];
      },
      getRecentTracks: () => usePlayerStore.getState().recentTracks.map(mapTrackSnap),
      isLiked: (trackId) => usePlayerStore.getState().likedTrackIds.includes(trackId),
      toggleLike: (trackId) => {
        const s = usePlayerStore.getState();
        const target =
          (trackId ? s.queue.find((t) => t.id === trackId) || s.localTracks.find((t) => t.id === trackId) : null) ||
          s.currentTrack;
        if (target) void toggleLikeTrack(target);
      },
      getListeningStats: () => {
        const st = usePlayerStore.getState().listeningStats;
        return { totalPlays: st?.totalPlays || 0, totalSec: st?.totalSec || 0 };
      },
      getCurrentLyricLine: () => {
        const s = usePlayerStore.getState();
        let cur = null;
        for (let i = s.lyrics.length - 1; i >= 0; i--) {
          if (s.lyrics[i].startTime <= s.currentTimeMs) {
            cur = s.lyrics[i];
            break;
          }
        }
        if (!cur) return null;
        return {
          startTimeMs: cur.startTime,
          text: cur.words.map((w) => w.word).join(''),
          translation: cur.translatedLyric || undefined,
        };
      },
      getLyrics: () =>
        usePlayerStore.getState().lyrics.map((l) => ({
          startTimeMs: l.startTime,
          text: l.words.map((w) => w.word).join(''),
          translation: l.translatedLyric || undefined,
        })),
      getLyricOffset: (trackId) => usePlayerStore.getState().trackLyricOffsets[trackId] || 0,
      setLyricOffset: (trackId, offsetMs) =>
        usePlayerStore.getState().setTrackLyricOffset(trackId, offsetMs),
      getSpectrum: () => {
        const buf = new Uint8Array(64);
        rustAudioBridge.sampleSpectrum(buf);
        return Array.from(buf);
      },
      getAccentColor: () =>
        getComputedStyle(document.documentElement).getPropertyValue('--win-accent').trim() ||
        '#0067C0',
      getEngineStatus: () => {
        const st = usePlayerStore.getState().audioEngineStatus;
        if (!st) return null;
        return {
          sampleRateHz: st.sampleRateHz,
          sourceSampleRateHz: st.sourceSampleRateHz,
          channels: st.channels,
          mode: st.outputMode,
          deviceName: st.deviceName,
        };
      },
      setEq: (enabled, gains) => {
        const s = usePlayerStore.getState();
        const clamped = Array.from({ length: 10 }, (_, i) =>
          Math.max(-12, Math.min(12, Number(gains[i] ?? 0) || 0))
        );
        s.setEqEnabled(enabled);
        s.setEqPreset('custom', clamped);
        void rustAudioBridge.setDsp({
          eqEnabled: enabled,
          eqGains: clamped,
          crossfeedMode: s.crossfeedMode,
          loudnessNormalization: s.loudnessNormalization,
          playbackRate: s.playbackRate,
          preservePitch: s.preservePitch,
          volume: s.volume,
          muted: s.muted,
          spectrumEnabled: rustAudioBridge.isSpectrumActive(),
        });
      },
      setCrossfeed: (mode) => {
        const s = usePlayerStore.getState();
        s.setCrossfeedMode(mode);
        void rustAudioBridge.setDsp({
          eqEnabled: s.eqEnabled,
          eqGains: [...s.eqGains],
          crossfeedMode: mode,
          loudnessNormalization: s.loudnessNormalization,
          playbackRate: s.playbackRate,
          preservePitch: s.preservePitch,
          volume: s.volume,
          muted: s.muted,
          spectrumEnabled: rustAudioBridge.isSpectrumActive(),
        });
      },
      getTransition: () => {
        const s = usePlayerStore.getState();
        return {
          mode: s.transitionMode,
          flowMixProfile: s.flowMixProfile,
          crossfadeSeconds: s.crossfadeSeconds,
          expressive: s.automixExpressive,
        };
      },
      setTransition: (patch) => {
        const s = usePlayerStore.getState();
        if (patch.mode) s.setTransitionMode(patch.mode);
        if (patch.flowMixProfile) s.setFlowMixProfile(patch.flowMixProfile);
        if (typeof patch.crossfadeSeconds === 'number') {
          s.setCrossfadeSeconds(Math.max(1, Math.min(12, Math.round(patch.crossfadeSeconds))));
        }
        if (typeof patch.expressive === 'boolean') s.setAutomixExpressive(patch.expressive);
      },
      getSmartShuffleDims: () => {
        const d = usePlayerStore.getState().smartShuffleDims;
        return { familiarity: d.familiarity, styleJump: d.styleJump };
      },
      setSmartShuffleDims: (patch) => {
        const cur = usePlayerStore.getState().smartShuffleDims;
        usePlayerStore.getState().setSmartShuffleDims({
          ...cur,
          ...(typeof patch.familiarity === 'number' ? { familiarity: patch.familiarity } : {}),
          ...(typeof patch.styleJump === 'number' ? { styleJump: patch.styleJump } : {}),
        });
      },
      getTheme: () => {
        const s = usePlayerStore.getState();
        return {
          darkMode: s.darkMode,
          accentHex:
            getComputedStyle(document.documentElement).getPropertyValue('--win-accent').trim() ||
            '#0067C0',
          backdrop: s.backdrop,
        };
      },
      setTheme: (patch) => {
        const s = usePlayerStore.getState();
        if (typeof patch.darkMode === 'boolean') {
          s.setDarkMode(patch.darkMode);
          setWindowBackdrop(patch.backdrop || s.backdrop, patch.darkMode);
        }
        if (patch.backdrop) {
          s.setBackdrop(patch.backdrop);
          setWindowBackdrop(patch.backdrop, patch.darkMode ?? s.darkMode);
        }
        if (patch.accentColorMode) s.setAccentColorMode(patch.accentColorMode);
        if (patch.customAccentColor && /^#[0-9a-f]{6}$/i.test(patch.customAccentColor)) {
          s.setCustomAccentColor(patch.customAccentColor.toUpperCase());
        }
      },
      navigate: (tab) => usePlayerStore.getState().setActiveTab(tab as any),
      showToast: (msg) => usePlayerStore.getState().showToast(msg),
    });
    componentRuntime.syncFromStorage();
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
          audioEngine.syncCurrentTrackCover();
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
        className={`melo-shell ${!isTauri() || backdrop === 'none' ? 'no-native-mica' : ''}`}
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
            {!windowHidden && queueDrawerOpen && <QueueDrawer />}
            {!windowHidden && fullPlayerOpen && (
              <Suspense fallback={null}>
                <ImmersivePlayer />
              </Suspense>
            )}
            {!windowHidden && songInfoTrack && (
              <Suspense fallback={null}>
                <SongInfoDrawer />
              </Suspense>
            )}
            {!windowHidden && playlistPickerTrack && (
              <Suspense fallback={null}>
                <PlaylistPickerModal />
              </Suspense>
            )}
            {!windowHidden && tagEditorTrack && (
              <Suspense fallback={null}>
                <TagEditorModal />
              </Suspense>
            )}
            {!windowHidden && commandPaletteOpen && (
              <Suspense fallback={null}>
                <CommandPalette />
              </Suspense>
            )}
            {!windowHidden && lyricCardOpen && (
              <Suspense fallback={null}>
                <LyricCardModal />
              </Suspense>
            )}
            {!windowHidden && (
              <Suspense fallback={null}>
                <SignalPathModal />
              </Suspense>
            )}
            {!windowHidden && (
              <Suspense fallback={null}>
                <SmartShuffleModal />
              </Suspense>
            )}
            {!windowHidden && (
              <Suspense fallback={null}>
                <OnboardingWizardModal />
              </Suspense>
            )}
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
