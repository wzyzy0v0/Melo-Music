import { create } from 'zustand';
import type { LyricLine } from '@applemusic-like-lyrics/core';
import type {
  AppleMusicStatus,
  BackdropMode,
  DetailTarget,
  LxSourceInfo,
  LyricCandidate,
  NavTab,
  NeteaseProfile,
  PinnedPlaylist,
  PlayMode,
  PlaybackMetaBadge,
  PlaylistSummary,
  SmtcStatus,
  Track,
} from '../types/music';

const STORAGE_KEY = 'aura_music_persisted_v1';

export interface LastPlaybackSnapshot {
  queue: Track[];
  currentIndex: number;
  currentTrack: Track;
  currentTimeMs: number;
  durationMs: number;
  activePlaybackLabel?: string;
  activePlaybackMeta?: PlaybackMetaBadge | null;
}

interface PersistedPrefs {
  localDirs: string[];
  volume: number;
  playMode: PlayMode;
  neteaseQuality: string;
  lxQuality: string;
  autoLxFallback: boolean;
  backdrop: BackdropMode;
  darkMode: boolean;
  showTranslation: boolean;
  showRoman: boolean;
  lyricFontSize: number;
  lyricEnableSpring: boolean;
  lyricEnableBlur: boolean;
  bgFlowSpeed: number;
  bgStaticMode: boolean;
  playerLayout: 'split' | 'lyrics' | 'cover';
  recentTracks: Track[];
  likedTrackIds: string[];
  localPlaylists: Array<{ id: string; name: string; tracks: Track[] }>;
  pinnedPlaylists: PinnedPlaylist[];
  lastPlayback: LastPlaybackSnapshot | null;
  termsAccepted: boolean;
  autoScanLocal: boolean;
  githubRepo: string;
  smartCrossfade: boolean;
  crossfadeSeconds: number;
  closeToTray: boolean;
}

function loadPrefs(): Partial<PersistedPrefs> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function savePrefs(partial: Partial<PersistedPrefs>) {
  try {
    const current = loadPrefs();
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...current, ...partial }));
  } catch {}
}

const initialPrefs = loadPrefs();

export interface PlayerStore {
  // Navigation & UI
  activeTab: NavTab;
  prevTab: NavTab;
  detailTarget: DetailTarget | null;
  searchQuery: string;
  fullPlayerOpen: boolean;
  queueDrawerOpen: boolean;
  darkMode: boolean;
  backdrop: BackdropMode;
  sidecarOnline: boolean;
  toastMessage: string | null;
  contextMenu: { x: number; y: number; track: Track; queue?: Track[] } | null;
  playlistPickerTrack: Track | null;
  termsAccepted: boolean;
  termsModalOpen: boolean;
  autoScanLocal: boolean;
  githubRepo: string;
  smartCrossfade: boolean;
  crossfadeSeconds: number;
  closeToTray: boolean;

  // Playback state
  currentTrack: Track | null;
  queue: Track[];
  currentIndex: number;
  isPlaying: boolean;
  isLoadingTrack: boolean;
  currentTimeMs: number;
  durationMs: number;
  volume: number;
  muted: boolean;
  playMode: PlayMode;
  activePlaybackLabel: string;
  activePlaybackMeta: PlaybackMetaBadge | null;
  activeLyricLabel: string;
  lyricCandidates: LyricCandidate[];
  lyrics: LyricLine[];
  showTranslation: boolean;
  showRoman: boolean;
  lyricFontSize: number;
  lyricEnableSpring: boolean;
  lyricEnableBlur: boolean;
  bgFlowSpeed: number;
  bgStaticMode: boolean;
  playerLayout: 'split' | 'lyrics' | 'cover';

  // Library & Sources
  localDirs: string[];
  localTracks: Track[];
  recentTracks: Track[];
  likedTrackIds: string[];
  localPlaylists: Array<{ id: string; name: string; tracks: Track[] }>;
  pinnedPlaylists: PinnedPlaylist[];
  neteaseProfile: NeteaseProfile | null;
  neteasePlaylists: PlaylistSummary[];
  neteaseRecommendPlaylists: PlaylistSummary[];
  neteaseDailySongs: Track[];
  neteaseQuality: string;
  lxSources: LxSourceInfo[];
  activeLxSourceId: string | null;
  lxQuality: string;
  autoLxFallback: boolean;
  appleStatus: AppleMusicStatus | null;
  smtcStatus: SmtcStatus | null;

  // Actions
  setActiveTab: (tab: NavTab) => void;
  openDetail: (target: DetailTarget) => void;
  closeDetail: () => void;
  setSearchQuery: (q: string) => void;
  setFullPlayerOpen: (open: boolean) => void;
  setQueueDrawerOpen: (open: boolean) => void;
  setDarkMode: (dark: boolean) => void;
  setBackdrop: (mode: BackdropMode) => void;
  setSidecarOnline: (online: boolean) => void;
  showToast: (msg: string) => void;
  openContextMenu: (x: number, y: number, track: Track, queue?: Track[]) => void;
  closeContextMenu: () => void;
  openPlaylistPicker: (track: Track | null) => void;
  acceptTerms: () => void;
  setTermsModalOpen: (open: boolean) => void;
  setAutoScanLocal: (v: boolean) => void;
  setGithubRepo: (repo: string) => void;
  setSmartCrossfade: (v: boolean) => void;
  setCrossfadeSeconds: (sec: number) => void;
  setCloseToTray: (v: boolean) => void;

  setQueueAndTrack: (queue: Track[], index: number) => void;
  insertPlayNext: (track: Track) => void;
  appendToQueue: (track: Track) => void;
  toggleLikedLocalId: (id: string) => boolean;
  mergeNeteaseLikes: (rawIds: string[]) => void;
  createLocalPlaylist: (name: string, firstTrack?: Track) => void;
  addTrackToLocalPlaylist: (playlistId: string, track: Track) => void;
  togglePinPlaylist: (pl: PinnedPlaylist) => boolean;
  persistPlaybackSnapshot: (overrideTimeMs?: number) => void;
  getSavedPlaybackSnapshot: () => LastPlaybackSnapshot | null;
  setCurrentTrack: (track: Track | null) => void;
  setIsPlaying: (playing: boolean) => void;
  setIsLoadingTrack: (loading: boolean) => void;
  setProgress: (currentTimeMs: number, durationMs?: number) => void;
  setVolume: (vol: number) => void;
  setMuted: (muted: boolean) => void;
  cyclePlayMode: () => void;
  setActivePlaybackLabel: (label: string) => void;
  setActivePlaybackMeta: (meta: PlaybackMetaBadge | null) => void;
  setActiveLyricLabel: (label: string) => void;
  setLyricCandidates: (items: LyricCandidate[]) => void;
  setLyrics: (lines: LyricLine[]) => void;
  setShowTranslation: (v: boolean) => void;
  setShowRoman: (v: boolean) => void;
  setLyricFontSize: (size: number) => void;
  setLyricEnableSpring: (v: boolean) => void;
  setLyricEnableBlur: (v: boolean) => void;
  setBgFlowSpeed: (speed: number) => void;
  setBgStaticMode: (v: boolean) => void;
  setPlayerLayout: (layout: 'split' | 'lyrics' | 'cover') => void;

  setLocalDirs: (dirs: string[]) => void;
  setLocalTracks: (tracks: Track[]) => void;
  pushRecentTrack: (track: Track) => void;
  setNeteaseProfile: (profile: NeteaseProfile | null) => void;
  setNeteasePlaylists: (playlists: PlaylistSummary[]) => void;
  setNeteaseRecommendPlaylists: (playlists: PlaylistSummary[]) => void;
  setNeteaseDailySongs: (songs: Track[]) => void;
  setNeteaseQuality: (q: string) => void;
  setLxState: (activeId: string | null, sources: LxSourceInfo[]) => void;
  setLxQuality: (q: string) => void;
  setAutoLxFallback: (v: boolean) => void;
  setAppleStatus: (status: AppleMusicStatus | null) => void;
  setSmtcStatus: (status: SmtcStatus | null) => void;
}

let toastTimer: number | null = null;

export const usePlayerStore = create<PlayerStore>((set, get) => ({
  activeTab: 'home',
  prevTab: 'home',
  detailTarget: null,
  searchQuery: '',
  fullPlayerOpen: false,
  queueDrawerOpen: false,
  darkMode: initialPrefs.darkMode ?? true,
  backdrop: initialPrefs.backdrop ?? 'mica',
  sidecarOnline: false,
  toastMessage: null,
  contextMenu: null,
  playlistPickerTrack: null,
  termsAccepted: initialPrefs.termsAccepted ?? false,
  termsModalOpen: !(initialPrefs.termsAccepted ?? false),
  autoScanLocal: initialPrefs.autoScanLocal ?? true,
  githubRepo: initialPrefs.githubRepo ?? 'wzyzy0v0/Melo-Music',
  smartCrossfade: initialPrefs.smartCrossfade ?? true,
  crossfadeSeconds: initialPrefs.crossfadeSeconds ?? 4,
  closeToTray: initialPrefs.closeToTray ?? true,

  currentTrack: null,
  queue: [],
  currentIndex: -1,
  isPlaying: false,
  isLoadingTrack: false,
  currentTimeMs: 0,
  durationMs: 0,
  volume: initialPrefs.volume ?? 0.8,
  muted: false,
  playMode: initialPrefs.playMode ?? 'sequence',
  activePlaybackLabel: '',
  activePlaybackMeta: null,
  activeLyricLabel: '自动匹配',
  lyricCandidates: [],
  lyrics: [],
  showTranslation: initialPrefs.showTranslation ?? true,
  showRoman: initialPrefs.showRoman ?? false,
  lyricFontSize: initialPrefs.lyricFontSize ?? 30,
  lyricEnableSpring: initialPrefs.lyricEnableSpring ?? true,
  lyricEnableBlur: initialPrefs.lyricEnableBlur ?? true,
  bgFlowSpeed: initialPrefs.bgFlowSpeed ?? 1.8,
  bgStaticMode: initialPrefs.bgStaticMode ?? false,
  playerLayout: initialPrefs.playerLayout ?? 'split',

  localDirs: initialPrefs.localDirs ?? [],
  localTracks: [],
  recentTracks: initialPrefs.recentTracks ?? [],
  likedTrackIds: initialPrefs.likedTrackIds ?? [],
  localPlaylists: initialPrefs.localPlaylists ?? [],
  pinnedPlaylists: initialPrefs.pinnedPlaylists ?? [],
  neteaseProfile: null,
  neteasePlaylists: [],
  neteaseRecommendPlaylists: [],
  neteaseDailySongs: [],
  neteaseQuality: initialPrefs.neteaseQuality ?? 'exhigh',
  lxSources: [],
  activeLxSourceId: null,
  lxQuality: initialPrefs.lxQuality ?? 'flac',
  autoLxFallback: initialPrefs.autoLxFallback ?? true,
  appleStatus: null,
  smtcStatus: null,

  setActiveTab: (activeTab) =>
    set((s) => ({
      activeTab,
      prevTab: s.activeTab === 'detail' ? s.prevTab : s.activeTab,
    })),
  openDetail: (detailTarget) =>
    set((s) => ({
      detailTarget,
      prevTab: s.activeTab === 'detail' ? s.prevTab : s.activeTab,
      activeTab: 'detail',
      fullPlayerOpen: false,
    })),
  closeDetail: () =>
    set((s) => ({
      activeTab: s.prevTab === 'detail' ? 'home' : s.prevTab,
      detailTarget: null,
    })),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setFullPlayerOpen: (fullPlayerOpen) => set({ fullPlayerOpen }),
  setQueueDrawerOpen: (queueDrawerOpen) => set({ queueDrawerOpen }),
  setDarkMode: (darkMode) => {
    savePrefs({ darkMode });
    set({ darkMode });
  },
  setBackdrop: (backdrop) => {
    savePrefs({ backdrop });
    set({ backdrop });
  },
  setSidecarOnline: (sidecarOnline) => set({ sidecarOnline }),
  showToast: (msg) => {
    if (toastTimer) window.clearTimeout(toastTimer);
    set({ toastMessage: msg });
    toastTimer = window.setTimeout(() => set({ toastMessage: null }), 3200);
  },
  openContextMenu: (x, y, track, queue) => set({ contextMenu: { x, y, track, queue } }),
  closeContextMenu: () => set({ contextMenu: null }),
  openPlaylistPicker: (playlistPickerTrack) => set({ playlistPickerTrack }),
  acceptTerms: () => {
    savePrefs({ termsAccepted: true });
    set({ termsAccepted: true, termsModalOpen: false });
  },
  setTermsModalOpen: (termsModalOpen) => set({ termsModalOpen }),
  setAutoScanLocal: (autoScanLocal) => {
    savePrefs({ autoScanLocal });
    set({ autoScanLocal });
  },
  setGithubRepo: (githubRepo) => {
    savePrefs({ githubRepo });
    set({ githubRepo });
  },
  setSmartCrossfade: (smartCrossfade) => {
    savePrefs({ smartCrossfade });
    set({ smartCrossfade });
  },
  setCrossfadeSeconds: (crossfadeSeconds) => {
    const clamped = Math.max(1, Math.min(10, crossfadeSeconds));
    savePrefs({ crossfadeSeconds: clamped });
    set({ crossfadeSeconds: clamped });
  },
  setCloseToTray: (closeToTray) => {
    savePrefs({ closeToTray });
    set({ closeToTray });
  },

  setQueueAndTrack: (queue, index) =>
    set({
      queue,
      currentIndex: index,
      currentTrack: queue[index] || null,
    }),
  insertPlayNext: (track) =>
    set((s) => {
      const cleaned = s.queue.filter((t) => t.id !== track.id);
      const curIdx = s.currentTrack
        ? cleaned.findIndex((t) => t.id === s.currentTrack?.id)
        : -1;
      const insertAt = curIdx >= 0 ? curIdx + 1 : 0;
      cleaned.splice(insertAt, 0, track);
      return { queue: cleaned, currentIndex: curIdx >= 0 ? curIdx : s.currentIndex };
    }),
  appendToQueue: (track) =>
    set((s) => {
      if (s.queue.some((t) => t.id === track.id)) return s;
      return { queue: [...s.queue, track] };
    }),
  toggleLikedLocalId: (id) => {
    const prev = get().likedTrackIds;
    const exists = prev.includes(id);
    const next = exists ? prev.filter((x) => x !== id) : [id, ...prev];
    savePrefs({ likedTrackIds: next });
    set({ likedTrackIds: next });
    return !exists;
  },
  mergeNeteaseLikes: (rawIds) => {
    const mapped = rawIds.map((r) => `ncm_${r}`);
    const merged = Array.from(new Set([...get().likedTrackIds, ...mapped]));
    savePrefs({ likedTrackIds: merged });
    set({ likedTrackIds: merged });
  },
  createLocalPlaylist: (name, firstTrack) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const pl = {
      id: `lpl_${Date.now()}`,
      name: trimmed,
      tracks: firstTrack ? [firstTrack] : [],
    };
    const next = [pl, ...get().localPlaylists];
    savePrefs({ localPlaylists: next });
    set({ localPlaylists: next });
  },
  addTrackToLocalPlaylist: (playlistId, track) => {
    const next = get().localPlaylists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      if (pl.tracks.some((t) => t.id === track.id)) return pl;
      return { ...pl, tracks: [track, ...pl.tracks] };
    });
    savePrefs({ localPlaylists: next });
    set({ localPlaylists: next });
  },
  togglePinPlaylist: (pl) => {
    const prev = get().pinnedPlaylists;
    const exists = prev.some((x) => x.id === pl.id && x.source === pl.source);
    const next = exists
      ? prev.filter((x) => !(x.id === pl.id && x.source === pl.source))
      : [pl, ...prev];
    savePrefs({ pinnedPlaylists: next });
    set({ pinnedPlaylists: next });
    return !exists;
  },
  persistPlaybackSnapshot: (overrideTimeMs) => {
    const s = get();
    if (!s.currentTrack) return;
    const maxQueue = 160;
    let queueSlice = s.queue;
    let idx = s.currentIndex;
    if (queueSlice.length > maxQueue) {
      const start = Math.max(0, Math.min(idx - 40, queueSlice.length - maxQueue));
      queueSlice = queueSlice.slice(start, start + maxQueue);
      idx = Math.max(0, idx - start);
    }
    savePrefs({
      lastPlayback: {
        queue: queueSlice,
        currentIndex: idx,
        currentTrack: s.currentTrack,
        currentTimeMs: Math.max(0, Math.floor(overrideTimeMs ?? s.currentTimeMs)),
        durationMs: s.durationMs || s.currentTrack.durationMs || 0,
        activePlaybackLabel: s.activePlaybackLabel,
        activePlaybackMeta: s.activePlaybackMeta,
      },
    });
  },
  getSavedPlaybackSnapshot: () => loadPrefs().lastPlayback ?? null,
  setCurrentTrack: (currentTrack) => set({ currentTrack }),
  setIsPlaying: (isPlaying) => set({ isPlaying }),
  setIsLoadingTrack: (isLoadingTrack) => set({ isLoadingTrack }),
  setProgress: (currentTimeMs, durationMs) =>
    set((s) => ({
      currentTimeMs,
      durationMs: durationMs !== undefined && durationMs > 0 ? durationMs : s.durationMs,
    })),
  setVolume: (volume) => {
    const clamped = Math.max(0, Math.min(1, volume));
    savePrefs({ volume: clamped });
    set({ volume: clamped, muted: clamped === 0 });
  },
  setMuted: (muted) => set({ muted }),
  cyclePlayMode: () => {
    const order: PlayMode[] = ['sequence', 'loop', 'single', 'shuffle'];
    const next = order[(order.indexOf(get().playMode) + 1) % order.length];
    savePrefs({ playMode: next });
    set({ playMode: next });
  },
  setActivePlaybackLabel: (activePlaybackLabel) => set({ activePlaybackLabel }),
  setActivePlaybackMeta: (activePlaybackMeta) => set({ activePlaybackMeta }),
  setActiveLyricLabel: (activeLyricLabel) => set({ activeLyricLabel }),
  setLyricCandidates: (lyricCandidates) => set({ lyricCandidates }),
  setLyrics: (lyrics) => set({ lyrics }),
  setShowTranslation: (showTranslation) => {
    savePrefs({ showTranslation });
    set({ showTranslation });
  },
  setShowRoman: (showRoman) => {
    savePrefs({ showRoman });
    set({ showRoman });
  },
  setLyricFontSize: (lyricFontSize) => {
    savePrefs({ lyricFontSize });
    set({ lyricFontSize });
  },
  setLyricEnableSpring: (lyricEnableSpring) => {
    savePrefs({ lyricEnableSpring });
    set({ lyricEnableSpring });
  },
  setLyricEnableBlur: (lyricEnableBlur) => {
    savePrefs({ lyricEnableBlur });
    set({ lyricEnableBlur });
  },
  setBgFlowSpeed: (bgFlowSpeed) => {
    savePrefs({ bgFlowSpeed });
    set({ bgFlowSpeed });
  },
  setBgStaticMode: (bgStaticMode) => {
    savePrefs({ bgStaticMode });
    set({ bgStaticMode });
  },
  setPlayerLayout: (playerLayout) => {
    savePrefs({ playerLayout });
    set({ playerLayout });
  },

  setLocalDirs: (localDirs) => {
    savePrefs({ localDirs });
    set({ localDirs });
  },
  setLocalTracks: (localTracks) => set({ localTracks }),
  pushRecentTrack: (track) => {
    const prev = get().recentTracks.filter((t) => t.id !== track.id);
    const next = [track, ...prev].slice(0, 24);
    savePrefs({ recentTracks: next });
    set({ recentTracks: next });
  },
  setNeteaseProfile: (neteaseProfile) => set({ neteaseProfile }),
  setNeteasePlaylists: (neteasePlaylists) => set({ neteasePlaylists }),
  setNeteaseRecommendPlaylists: (neteaseRecommendPlaylists) => set({ neteaseRecommendPlaylists }),
  setNeteaseDailySongs: (neteaseDailySongs) => set({ neteaseDailySongs }),
  setNeteaseQuality: (neteaseQuality) => {
    savePrefs({ neteaseQuality });
    set({ neteaseQuality });
  },
  setLxState: (activeLxSourceId, lxSources) => set({ activeLxSourceId, lxSources }),
  setLxQuality: (lxQuality) => {
    savePrefs({ lxQuality });
    set({ lxQuality });
  },
  setAutoLxFallback: (autoLxFallback) => {
    savePrefs({ autoLxFallback });
    set({ autoLxFallback });
  },
  setAppleStatus: (appleStatus) => set({ appleStatus }),
  setSmtcStatus: (smtcStatus) => set({ smtcStatus }),
}));
