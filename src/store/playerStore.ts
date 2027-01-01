import { create } from 'zustand';
import type { LyricLine } from '@applemusic-like-lyrics/lyric';
import type { DesktopLyricsConfig, DesktopLyricsMode } from '../services/api';
import type { AudioEngineStatus } from '../services/audio/rustAudioBridge';

let snapshotPersistTimer: number | null = null;
import {
  saveTermsAcceptedVersionNative,
  setDiscordRpcConfig,
  setExternalSmtcEnabled,
  stripSidecarToken,
  syncDesktopLyricsConfig,
} from '../services/api';
import type {
  AccentColorMode,
  AiPlaylistConfig,
  BackdropMode,
  CloudServerInfo,
  CrossPlaylist,
  DetailTarget,
  DownloadNameFormat,
  DownloadQuality,
  DownloadTask,
  ExternalMediaState,
  GlobalHotkeysConfig,
  GuestDjMode,
  LastFmConfig,
  ListenBrainzConfig,
  ListeningStats,
  LxSourceInfo,
  LyricCandidate,
  LyricProviderId,
  NavTab,
  NeteaseProfile,
  PinnedPlaylist,
  SmartShuffleDims,
  PlayMode,
  PlaybackMetaBadge,
  PlaylistSummary,
  PrimarySourceId,
  SmartPlaylistRule,
  SmtcStatus,
  SpectrumStyle,
  Track,
  VisibleSources,
  WaveformStyle,
} from '../types/music';
import type {
  CrossfeedMode,
  EqPresetId,
} from '../services/audio/dspChain';
import type { UiFontPresetId } from '../data/fontPresets';

import {
  CURRENT_TERMS_VERSION,
  readPersistedRaw,
  writePersistedRaw,
} from '../constants/storage';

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
  lxAutoSelectFastest: boolean;
  neteaseScrobbleEnabled: boolean;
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
  localPlaylists: CrossPlaylist[];
  downloadTasks: DownloadTask[];
  downloadSubfolderByCollection?: boolean;
  downloadWithLyrics?: boolean;
  downloadQuality?: DownloadQuality;
  downloadConcurrency?: number;
  downloadNameFormat?: DownloadNameFormat;
  downloadEmbedMetadata?: boolean;
  pinnedPlaylists: PinnedPlaylist[];
  lastPlayback: LastPlaybackSnapshot | null;
  termsAccepted: boolean;
  termsAcceptedVersion?: string;
  onboardingCompleted?: boolean;
  autoScanLocal: boolean;
  githubRepo: string;
  smartCrossfade: boolean;
  transitionMode: 'off' | 'crossfade' | 'smart';
  flowMixProfile: 'lite' | 'pro' | 'ultra';
  crossfadeSeconds: number;
  automixExpressive: boolean;
  automixVisualRing: boolean;
  automixVisualBorder: boolean;
  autoBestLyrics: boolean;
  keepNativeWordLyrics: boolean;
  likeTargetMode: 'auto' | 'netease' | 'local' | 'ask';
  closeToTray: boolean;
  desktopLyrics: DesktopLyricsConfig;
  primarySource?: PrimarySourceId;
  accentColorMode?: AccentColorMode;
  customAccentColor?: string;
  uiFontPreset?: UiFontPresetId;
  customUiFont?: string;
  sidebarPlaylistOrder?: string[];
  visibleSources: VisibleSources;
  sidebarOnlineCollapsed: boolean;
  sidebarCollapsed: boolean;
  lyricProviderOrder: LyricProviderId[];
  externalSmtcEnabled: boolean;
  discordRpcEnabled: boolean;
  discordClientId: string;
  lastFm: LastFmConfig;
  listeningStats: ListeningStats;
  cacheMaxBytes: number;
  audioCacheEnabled: boolean;
  loudnessNormalization: boolean;
  audioOutputDeviceId: string;
  trackLyricOffsets: Record<string, number>;
  localHiddenPaths: string[];
  localBlacklistDirs: string[];
  localMinDurationSec: number;
  smartPlaylists: SmartPlaylistRule[];
  globalHotkeys: GlobalHotkeysConfig;
  playerSpectrumEnabled: boolean;
  playerSpectrumStyle: SpectrumStyle;
  waveformSeekbarEnabled: boolean;
  waveformStyle: WaveformStyle;
  eqEnabled: boolean;
  eqPreset: EqPresetId;
  eqGains: number[];
  crossfeedMode: CrossfeedMode;
  playbackRate: number;
  preservePitch: boolean;
  ramPreloadEnabled: boolean;
  gaplessEnabled: boolean;
  wasapiExclusiveEnabled: boolean;
  guestDjMode: GuestDjMode;
  smartShuffleDims?: SmartShuffleDims;
  aiPlaylistConfig: AiPlaylistConfig;
  listenBrainz: ListenBrainzConfig;
  lanRemoteEnabled: boolean;
  localTrackMetaOverrides: Record<
    string,
    { title?: string; artist?: string; album?: string; coverUrl?: string }
  >;
}

const DEFAULT_VISIBLE_SOURCES: VisibleSources = {
  netease: true,
  lx: true,
  cloud: true,
};

export const DEFAULT_GLOBAL_HOTKEYS: GlobalHotkeysConfig = {
  enabled: false,
  togglePlay: 'Ctrl+Alt+P',
  previous: 'Ctrl+Alt+Left',
  next: 'Ctrl+Alt+Right',
  toggleLike: 'Ctrl+Alt+L',
  toggleLyrics: 'Ctrl+Alt+D',
  volumeUp: 'Ctrl+Alt+Up',
  volumeDown: 'Ctrl+Alt+Down',
  toggleMini: 'Ctrl+Alt+M',
};

export const DEFAULT_SMART_PLAYLISTS: SmartPlaylistRule[] = [
  { id: 'sp_lossless', name: '全部无损 FLAC / Hi-Res', preset: 'lossless', losslessOnly: true, sourceFilter: 'local' },
  { id: 'sp_top', name: '最近常听 Top 30', preset: 'topPlayed', minPlayCount: 2, limit: 30, sourceFilter: 'all' },
  { id: 'sp_forgotten', name: '常听但 30 天未播', preset: 'forgotten', minPlayCount: 2, notPlayedDays: 30, sourceFilter: 'all' },
];

const NCM_SIDEBAR_CACHE_KEY = 'melo_ncm_sidebar_cache_v1';

function readNcmSidebarCache(): { profile: NeteaseProfile | null; playlists: PlaylistSummary[] } {
  try {
    const raw = localStorage.getItem(NCM_SIDEBAR_CACHE_KEY);
    if (!raw) return { profile: null, playlists: [] };
    const parsed = JSON.parse(raw);
    return {
      profile: parsed?.profile && parsed.profile.userId ? parsed.profile : null,
      playlists: Array.isArray(parsed?.playlists) ? parsed.playlists : [],
    };
  } catch {
    return { profile: null, playlists: [] };
  }
}

function writeNcmSidebarCache(profile: NeteaseProfile | null, playlists: PlaylistSummary[]) {
  try {
    if (!profile && playlists.length === 0) {
      localStorage.removeItem(NCM_SIDEBAR_CACHE_KEY);
      return;
    }
    localStorage.setItem(NCM_SIDEBAR_CACHE_KEY, JSON.stringify({ profile, playlists }));
  } catch {}
}

const initialNcmSidebar = readNcmSidebarCache();

const DEFAULT_LYRIC_PROVIDERS: LyricProviderId[] = ['ttml', 'local', 'netease', 'qq', 'lrclib', 'kugou'];

const DEFAULT_LASTFM: LastFmConfig = {
  enabled: false,
  apiKey: '',
  apiSecret: '',
  sessionKey: '',
};

const EMPTY_STATS: ListeningStats = {
  totalPlays: 0,
  totalSec: 0,
  tracks: {},
  artists: {},
  sources: {},
  albums: {},
  daily: {},
  hours: Array(24).fill(0),
  events: [],
};

function getLocalDateKey(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function normalizeHoursArray(raw?: number[]): number[] {
  const out = Array(24).fill(0);
  if (Array.isArray(raw)) {
    for (let i = 0; i < 24; i++) {
      out[i] = Number(raw[i] || 0);
    }
  }
  return out;
}

export const DEFAULT_DESKTOP_LYRICS: DesktopLyricsConfig = {
  enabled: false,
  mode: 'taskbar',
  taskbarAlign: 'auto',
  taskbarOffsetX: 0,
  taskbarWidth: 420,
  dockHeight: 54,
  alwaysOnTop: true,
  locked: false,
  showHoverControls: true,
  adaptToEnvironment: true,
  autoHideWhenPaused: false,
  autoHideDelayMs: 250,
  edgeFeatheringEnabled: true,
  edgeFeatheringLeft: 14,
  edgeFeatheringTop: 0,
  edgeFeatheringRight: 18,
  edgeFeatheringBottom: 0,
  fps: 60,
  globalHotkeys: true,
  floatingX: null,
  floatingY: null,

  showAlbumArt: true,
  albumArtRadius: 18,
  albumArtShadow: true,
  subLineMode: 'auto',
  textAlign: 'auto',
  autoWrap: false,
  lineSpacing: 0.45,
  playingLineAnchor: 50,

  fontFamily: 'Microsoft YaHei UI',
  fontSize: 14,
  subFontSize: 11,
  fontWeight: 600,
  playedOpacity: 100,
  unplayedOpacity: 35,
  subOpacity: 65,
  colorMode: 'adaptive-gray',
  customPlayedColor: '#FFFFFF',
  customUnplayedColor: '#FFFFFF',
  strokeWidth: 0,
  strokeColor: '#000000',

  wordByWordMode: 'auto',
  blurInactiveLines: true,
  fadeInactiveLines: true,
  glowEffect: true,
  glowScope: 'long-syllable',
  glowLongSyllableMs: 700,
  glowAmount: 7,
  shadowEffect: false,
  shadowAmount: 6,
  scaleEffect: true,
  scaleAmount: 112,
  floatAnimation: true,
  floatAmount: 4,
  scrollEasing: 'spring',
  scrollDurationMs: 480,
  gapDotsEnabled: true,
  gapDotsMinMs: 6000,

  bgPureEnabled: false,
  bgPureOpacity: 42,
  bgPureColor: '#14141A',
  bgCoverEnabled: false,
  bgCoverOpacity: 55,
  bgCoverBlur: 14,
  bgFluidEnabled: false,
  bgFluidOpacity: 65,
  bgFluidSpeed: 100,
  bgSpectrumEnabled: false,
  bgSpectrumStyle: 'bar',
  bgSpectrumOpacity: 55,
  bgAmbient: 'none',

  lyricOffsetMs: 0,
};

export function getModePresetPatch(mode: DesktopLyricsMode): Partial<DesktopLyricsConfig> {
  switch (mode) {
    case 'taskbar':
      return {
        mode,
        textAlign: 'auto',
        autoWrap: false,
        fontSize: 14,
        subFontSize: 11,
        showAlbumArt: true,
        bgPureEnabled: false,
        bgCoverEnabled: false,
        bgFluidEnabled: false,
        edgeFeatheringEnabled: true,
        edgeFeatheringLeft: 14,
        edgeFeatheringRight: 18,
        adaptToEnvironment: true,
      };
    case 'floating':
      return {
        mode,
        textAlign: 'center',
        autoWrap: false,
        fontSize: 22,
        subFontSize: 13,
        showAlbumArt: false,
        bgPureEnabled: true,
        bgPureOpacity: 42,
        adaptToEnvironment: true,
        shadowEffect: true,
        shadowAmount: 6,
      };
    case 'dock-top':
    case 'dock-bottom':
      return {
        mode,
        textAlign: 'center',
        autoWrap: false,
        fontSize: 18,
        subFontSize: 12,
        showAlbumArt: true,
        bgPureEnabled: true,
        bgPureOpacity: 55,
        adaptToEnvironment: true,
      };
    case 'dock-left':
    case 'dock-right':
      return {
        mode,
        textAlign: mode === 'dock-left' ? 'left' : 'right',
        autoWrap: false,
        fontSize: 20,
        subFontSize: 13,
        showAlbumArt: false,
        bgPureEnabled: false,
        fadeInactiveLines: true,
        blurInactiveLines: true,
        adaptToEnvironment: true,
      };
    case 'wallpaper':
      return {
        mode,
        textAlign: 'center',
        autoWrap: false,
        fontSize: 28,
        subFontSize: 15,
        showAlbumArt: false,
        bgPureEnabled: false,
        bgCoverEnabled: false,
        bgFluidEnabled: false,
        fadeInactiveLines: true,
        shadowEffect: true,
        shadowAmount: 8,
        adaptToEnvironment: true,
      };
  }
}

function migrateDesktopLyrics(
  raw?: Partial<DesktopLyricsConfig> & Record<string, any>
): DesktopLyricsConfig {
  const merged: DesktopLyricsConfig = { ...DEFAULT_DESKTOP_LYRICS, ...(raw || {}) };
  if ((merged.mode as string) === 'dock') merged.mode = 'dock-top';
  if ((merged.colorMode as string) === 'auto') merged.colorMode = 'adaptive-gray';
  // Upgrade smoothly from legacy config schema
  if (raw && raw.playedOpacity === undefined) {
    merged.playedOpacity = 100;
    merged.unplayedOpacity = 35;
    merged.subOpacity = 65;
    merged.glowEffect = true;
    merged.glowScope = 'long-syllable';
    merged.glowAmount = 7;
    merged.wordByWordMode = raw.karaokeSweep === false ? 'never' : 'auto';
    merged.strokeWidth = raw.textStroke ? 1.0 : 0;
    if (typeof raw.bgOpacity === 'number' && raw.bgOpacity > 0.05) {
      merged.bgPureOpacity = Math.round(raw.bgOpacity * 100);
    }
  }
  return merged;
}

let prefsCache: Partial<PersistedPrefs> | null = null;
let pendingPrefsPatch: Partial<PersistedPrefs> | null = null;
let prefsFlushTimer: number | null = null;

function flushPrefsNow() {
  if (prefsFlushTimer !== null) {
    if (typeof window !== 'undefined') window.clearTimeout(prefsFlushTimer);
    prefsFlushTimer = null;
  }
  if (!pendingPrefsPatch) return;
  try {
    const base = prefsCache ?? loadPrefs();
    const merged: Partial<PersistedPrefs> = { ...base, ...pendingPrefsPatch };
    prefsCache = merged;
    pendingPrefsPatch = null;
    writePersistedRaw(JSON.stringify(merged));
  } catch {
    pendingPrefsPatch = null;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushPrefsNow);
  window.addEventListener('beforeunload', flushPrefsNow);
}


const REMOVED_TRACK_SOURCES = new Set(['qq', 'apple']);

function isRemovedSourceTrack(track: unknown): boolean {
  if (!track || typeof track !== 'object') return false;
  const source = (track as { source?: unknown }).source;
  return typeof source === 'string' && REMOVED_TRACK_SOURCES.has(source);
}

function filterRemovedSourceTracks<T>(tracks: T[] | undefined): T[] | undefined {
  if (!Array.isArray(tracks)) return tracks;
  return tracks.filter((track) => !isRemovedSourceTrack(track));
}

/** Drop Apple/QQ playback data saved by older versions; QQ lyrics remain available. */
function migrateLegacyPrefs(parsed: Partial<PersistedPrefs>): Partial<PersistedPrefs> {
  const prefs = parsed as Partial<PersistedPrefs> & Record<string, any>;
  if (prefs.primarySource !== 'netease' && prefs.primarySource !== 'local') {
    prefs.primarySource = 'netease';
  }
  if (prefs.visibleSources && typeof prefs.visibleSources === 'object') {
    const visible = prefs.visibleSources as unknown as Record<string, unknown>;
    prefs.visibleSources = {
      netease: visible.netease !== false,
      lx: visible.lx !== false,
      cloud: visible.cloud !== false,
    };
  }
  prefs.recentTracks = filterRemovedSourceTracks(prefs.recentTracks);
  if (Array.isArray(prefs.localPlaylists)) {
    prefs.localPlaylists = prefs.localPlaylists.map((playlist: any) => ({
      ...playlist,
      tracks: filterRemovedSourceTracks(playlist?.tracks) ?? [],
    }));
  }
  if (Array.isArray(prefs.downloadTasks)) {
    prefs.downloadTasks = prefs.downloadTasks.filter(
      (task: any) => !isRemovedSourceTrack(task?.track)
    );
  }
  if (Array.isArray(prefs.pinnedPlaylists)) {
    prefs.pinnedPlaylists = prefs.pinnedPlaylists.filter(
      (playlist: any) => playlist?.source !== 'qq' && playlist?.source !== 'apple'
    );
  }
  if (Array.isArray(prefs.likedTrackIds)) {
    prefs.likedTrackIds = prefs.likedTrackIds.filter(
      (id: unknown) => typeof id !== 'string' || !/^(qq_|am_)/.test(id)
    );
  }
  if (prefs.lastPlayback) {
    if (isRemovedSourceTrack(prefs.lastPlayback.currentTrack)) {
      prefs.lastPlayback = null;
    } else if (Array.isArray(prefs.lastPlayback.queue)) {
      prefs.lastPlayback = {
        ...prefs.lastPlayback,
        queue: filterRemovedSourceTracks(prefs.lastPlayback.queue) ?? [],
      };
    }
  }
  if (prefs.listeningStats && typeof prefs.listeningStats === 'object') {
    const stats = prefs.listeningStats as Record<string, any>;
    if (stats.sources && typeof stats.sources === 'object') {
      delete stats.sources.qq;
      delete stats.sources.apple;
    }
    if (stats.tracks && typeof stats.tracks === 'object') {
      for (const [key, entry] of Object.entries(stats.tracks)) {
        if (isRemovedSourceTrack(entry)) delete stats.tracks[key];
      }
    }
    if (stats.albums && typeof stats.albums === 'object') {
      for (const [key, entry] of Object.entries(stats.albums)) {
        if (isRemovedSourceTrack(entry)) delete stats.albums[key];
      }
    }
    if (Array.isArray(stats.events)) {
      stats.events = stats.events.filter((event: unknown) => !isRemovedSourceTrack(event));
    }
  }
  return prefs;
}

function loadPrefs(): Partial<PersistedPrefs> {
  if (prefsCache) return prefsCache;
  try {
    const raw = readPersistedRaw();
    const parsed = migrateLegacyPrefs(raw ? (JSON.parse(raw) as Partial<PersistedPrefs>) : {});
    prefsCache = parsed;
    return parsed;
  } catch {
    prefsCache = {};
    return prefsCache;
  }
}

function sanitizeTrackForStorage(t: Track): Track {
  if (!t) return t;
  const coverUrl = stripSidecarToken(t.coverUrl);
  const audioUrl = t.audioUrl ? stripSidecarToken(t.audioUrl) : t.audioUrl;
  if (coverUrl === t.coverUrl && audioUrl === t.audioUrl) return t;
  return { ...t, coverUrl, ...(audioUrl !== undefined ? { audioUrl } : {}) };
}

function savePrefs(partial: Partial<PersistedPrefs>, immediate = false) {
  try {
    const sanitized: Partial<PersistedPrefs> = { ...partial };
    if (sanitized.recentTracks) {
      sanitized.recentTracks = sanitized.recentTracks.map(sanitizeTrackForStorage);
    }
    if (sanitized.localPlaylists) {
      sanitized.localPlaylists = sanitized.localPlaylists.map((pl) => ({
        ...pl,
        coverUrl: stripSidecarToken(pl.coverUrl),
        tracks: pl.tracks.map(sanitizeTrackForStorage),
      }));
    }
    if (sanitized.lastPlayback) {
      sanitized.lastPlayback = {
        ...sanitized.lastPlayback,
        currentTrack: sanitizeTrackForStorage(sanitized.lastPlayback.currentTrack),
        queue: sanitized.lastPlayback.queue.map(sanitizeTrackForStorage),
      };
    }
    prefsCache = { ...loadPrefs(), ...sanitized };
    pendingPrefsPatch = pendingPrefsPatch
      ? { ...pendingPrefsPatch, ...sanitized }
      : { ...sanitized };
    if (immediate || typeof window === 'undefined') {
      flushPrefsNow();
    } else if (prefsFlushTimer === null) {
      prefsFlushTimer = window.setTimeout(flushPrefsNow, 350);
    }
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
  songInfoTrack: Track | null;
  darkMode: boolean;
  backdrop: BackdropMode;
  accentColorMode: AccentColorMode;
  customAccentColor: string;
  uiFontPreset: UiFontPresetId;
  customUiFont: string;
  sidebarPlaylistOrder: string[];
  personalFmActive: boolean;
  sidecarOnline: boolean;
  toastMessage: string | null;
  contextMenu: {
    x: number;
    y: number;
    track: Track;
    queue?: Track[];
    removeLabel?: string;
    onRemove?: () => void;
  } | null;
  playlistPickerTrack: Track | null;
  tagEditorTrack: Track | null;
  commandPaletteOpen: boolean;
  miniMode: boolean;
  cacheMaxBytes: number;
  audioCacheEnabled: boolean;
  loudnessNormalization: boolean;
  audioOutputDeviceId: string;
  trackLyricOffsets: Record<string, number>;
  localHiddenPaths: string[];
  localBlacklistDirs: string[];
  localMinDurationSec: number;
  smartPlaylists: SmartPlaylistRule[];
  globalHotkeys: GlobalHotkeysConfig;
  playerSpectrumEnabled: boolean;
  playerSpectrumStyle: SpectrumStyle;
  waveformSeekbarEnabled: boolean;
  waveformStyle: WaveformStyle;
  eqEnabled: boolean;
  eqPreset: EqPresetId;
  eqGains: number[];
  crossfeedMode: CrossfeedMode;
  playbackRate: number;
  preservePitch: boolean;
  abLoopStartMs: number | null;
  abLoopEndMs: number | null;
  ramPreloadEnabled: boolean;
  gaplessEnabled: boolean;
  wasapiExclusiveEnabled: boolean;
  wasapiExclusiveActive: boolean;
  audioEngineStatus: AudioEngineStatus | null;
  guestDjMode: GuestDjMode;
  smartShuffleDims: SmartShuffleDims;
  smartShuffleModalOpen: boolean;
  aiPlaylistConfig: AiPlaylistConfig;
  listenBrainz: ListenBrainzConfig;
  lanRemoteEnabled: boolean;
  signalPathModalOpen: boolean;
  cloudServers: CloudServerInfo[];
  localTrackMetaOverrides: Record<
    string,
    { title?: string; artist?: string; album?: string; coverUrl?: string }
  >;
  sleepTimerEndAt: number | null;
  sleepTimerAfterTrack: boolean;
  termsAccepted: boolean;
  termsAcceptedVersion?: string;
  termsModalOpen: boolean;
  onboardingCompleted: boolean;
  onboardingOpen: boolean;
  autoScanLocal: boolean;
  githubRepo: string;
  smartCrossfade: boolean;
  transitionMode: 'off' | 'crossfade' | 'smart';
  flowMixProfile: 'lite' | 'pro' | 'ultra';
  lastMixStatus: string;
  crossfadeSeconds: number;
  automixExpressive: boolean;
  automixVisualRing: boolean;
  automixVisualBorder: boolean;
  autoBestLyrics: boolean;
  keepNativeWordLyrics: boolean;
  isTransitioning: boolean;
  likeTargetMode: 'auto' | 'netease' | 'local' | 'ask';
  heartbeatActive: boolean;
  closeToTray: boolean;
  desktopLyrics: DesktopLyricsConfig;
  primarySource: PrimarySourceId;
  visibleSources: VisibleSources;
  sidebarOnlineCollapsed: boolean;
  sidebarCollapsed: boolean;
  lyricProviderOrder: LyricProviderId[];
  externalSmtcEnabled: boolean;
  externalMedia: ExternalMediaState | null;
  discordRpcEnabled: boolean;
  discordClientId: string;
  lastFm: LastFmConfig;
  listeningStats: ListeningStats;
  lyricCardOpen: boolean;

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
  lyricsLoading: boolean;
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
  localPlaylists: CrossPlaylist[];
  downloadTasks: DownloadTask[];
  downloadSubfolderByCollection: boolean;
  downloadWithLyrics: boolean;
  downloadQuality: DownloadQuality;
  downloadConcurrency: number;
  downloadNameFormat: DownloadNameFormat;
  downloadEmbedMetadata: boolean;
  downloadsPaused: boolean;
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
  lxAutoSelectFastest: boolean;
  neteaseScrobbleEnabled: boolean;
  smtcStatus: SmtcStatus | null;

  // Actions
  setActiveTab: (tab: NavTab) => void;
  openDetail: (target: DetailTarget) => void;
  closeDetail: () => void;
  setSearchQuery: (q: string) => void;
  setFullPlayerOpen: (open: boolean) => void;
  setQueueDrawerOpen: (open: boolean) => void;
  openSongInfo: (track: Track | null) => void;
  setDarkMode: (dark: boolean) => void;
  setBackdrop: (mode: BackdropMode) => void;
  setAccentColorMode: (mode: AccentColorMode) => void;
  setCustomAccentColor: (hex: string) => void;
  setUiFont: (preset: UiFontPresetId, customFont?: string) => void;
  setSidebarPlaylistOrder: (order: string[]) => void;
  setPersonalFmActive: (active: boolean) => void;
  setSidecarOnline: (online: boolean) => void;
  showToast: (msg: string) => void;
  openContextMenu: (
    x: number,
    y: number,
    track: Track,
    queue?: Track[],
    opts?: { removeLabel?: string; onRemove?: () => void }
  ) => void;
  closeContextMenu: () => void;
  openPlaylistPicker: (track: Track | null) => void;
  openTagEditor: (track: Track | null) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setMiniMode: (enabled: boolean) => void;
  setCacheMaxBytes: (bytes: number) => void;
  setAudioCacheEnabled: (enabled: boolean) => void;
  setLoudnessNormalization: (enabled: boolean) => void;
  setAudioOutputDeviceId: (deviceId: string) => void;
  setTrackLyricOffset: (trackId: string, offsetMs: number) => void;
  setSleepTimer: (minutes: number | null, afterTrack?: boolean) => void;
  clearSleepTimer: () => void;
  removeTrackFromQueue: (trackId: string) => void;
  removeTrackFromLocalList: (track: Track) => void;
  restoreHiddenLocalTracks: () => void;
  setLocalBlacklistDirs: (dirs: string[]) => void;
  setLocalMinDurationSec: (sec: number) => void;
  addSmartPlaylist: (rule: SmartPlaylistRule) => void;
  deleteSmartPlaylist: (id: string) => void;
  setGlobalHotkeys: (patch: Partial<GlobalHotkeysConfig>) => void;
  setPlayerSpectrumEnabled: (enabled: boolean) => void;
  setPlayerSpectrumStyle: (style: SpectrumStyle) => void;
  setWaveformSeekbarEnabled: (enabled: boolean) => void;
  setWaveformStyle: (style: WaveformStyle) => void;
  setEqEnabled: (enabled: boolean) => void;
  setEqPreset: (preset: EqPresetId, gains?: number[]) => void;
  setEqBandGain: (index: number, gain: number) => void;
  setCrossfeedMode: (mode: CrossfeedMode) => void;
  setPlaybackRate: (rate: number) => void;
  setPreservePitch: (preserve: boolean) => void;
  setAbLoop: (startMs: number | null, endMs: number | null) => void;
  clearAbLoop: () => void;
  setRamPreloadEnabled: (enabled: boolean) => void;
  setGaplessEnabled: (enabled: boolean) => void;
  setWasapiExclusiveEnabled: (enabled: boolean) => void;
  setWasapiExclusiveActive: (active: boolean) => void;
  setAudioEngineStatus: (status: AudioEngineStatus | null) => void;
  setGuestDjMode: (mode: GuestDjMode) => void;
  setSmartShuffleDims: (dims: SmartShuffleDims) => void;
  setSmartShuffleModalOpen: (open: boolean) => void;
  setAiPlaylistConfig: (patch: Partial<AiPlaylistConfig>) => void;
  setListenBrainz: (patch: Partial<ListenBrainzConfig>) => void;
  setLanRemoteEnabled: (enabled: boolean) => void;
  setSignalPathModalOpen: (open: boolean) => void;
  setCloudServers: (servers: CloudServerInfo[]) => void;
  exportBackupData: () => string;
  importBackupData: (rawJson: string) => { playlists: number; likes: number; smarts: number };
  updateLocalTrack: (updated: Track) => void;
  setLocalTrackMetaOverride: (
    trackId: string,
    patch: { title?: string; artist?: string; album?: string; coverUrl?: string }
  ) => void;
  acceptTerms: () => void;
  setTermsModalOpen: (open: boolean) => void;
  setOnboardingOpen: (open: boolean) => void;
  completeOnboarding: () => void;
  setAutoScanLocal: (v: boolean) => void;
  upsertDownloadTask: (task: DownloadTask) => void;
  removeDownloadTask: (id: string) => void;
  clearCompletedDownloads: () => void;
  setDownloadSubfolderByCollection: (v: boolean) => void;
  setDownloadWithLyrics: (v: boolean) => void;
  setDownloadQuality: (q: DownloadQuality) => void;
  setDownloadConcurrency: (n: number) => void;
  setDownloadNameFormat: (fmt: DownloadNameFormat) => void;
  setDownloadEmbedMetadata: (v: boolean) => void;
  setDownloadsPaused: (paused: boolean) => void;
  setGithubRepo: (repo: string) => void;
  setSmartCrossfade: (v: boolean) => void;
  setTransitionMode: (m: 'off' | 'crossfade' | 'smart') => void;
  setFlowMixProfile: (p: 'lite' | 'pro' | 'ultra') => void;
  setLastMixStatus: (s: string) => void;
  setCrossfadeSeconds: (sec: number) => void;
  setAutomixExpressive: (v: boolean) => void;
  setAutomixVisualRing: (v: boolean) => void;
  setAutomixVisualBorder: (v: boolean) => void;
  setAutoBestLyrics: (v: boolean) => void;
  setKeepNativeWordLyrics: (v: boolean) => void;
  setIsTransitioning: (v: boolean) => void;
  setLikeTargetMode: (m: 'auto' | 'netease' | 'local' | 'ask') => void;
  setHeartbeatActive: (v: boolean) => void;
  setCloseToTray: (v: boolean) => void;
  setDesktopLyrics: (patch: Partial<DesktopLyricsConfig>) => void;
  applyDesktopLyricsPreset: (mode: DesktopLyricsMode) => void;
  resetDesktopLyrics: () => void;
  setPrimarySource: (src: PrimarySourceId) => void;
  setSourceVisible: (key: keyof VisibleSources, visible: boolean) => void;
  setSidebarOnlineCollapsed: (collapsed: boolean) => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setLyricProviderOrder: (order: LyricProviderId[]) => void;
  setExternalSmtcEnabled: (v: boolean) => void;
  setExternalMedia: (state: ExternalMediaState | null) => void;
  setDiscordRpc: (enabled: boolean, clientId?: string) => void;
  setLastFm: (patch: Partial<LastFmConfig>) => void;
  recordTrackPlay: (track: Track) => void;
  addListeningSeconds: (track: Track, sec: number) => void;
  clearListeningStats: () => void;
  setLyricCardOpen: (open: boolean) => void;

  setQueueAndTrack: (queue: Track[], index: number) => void;
  insertPlayNext: (track: Track) => void;
  appendToQueue: (track: Track) => void;
  appendTracksToQueue: (tracks: Track[]) => void;
  toggleLikedLocalId: (id: string) => boolean;
  mergeNeteaseLikes: (rawIds: string[]) => void;
  createLocalPlaylist: (name: string, firstTrack?: Track) => void;
  addTrackToLocalPlaylist: (playlistId: string, track: Track) => void;
  addTracksToLocalPlaylist: (playlistId: string, tracks: Track[]) => number;
  removeTrackFromLocalPlaylist: (playlistId: string, trackId: string) => void;
  renameLocalPlaylist: (playlistId: string, name: string) => void;
  deleteLocalPlaylist: (playlistId: string) => void;
  importCrossPlaylist: (data: {
    name: string;
    tracks: Track[];
    coverUrl?: string;
    description?: string;
    sourcePlatform?: string;
    sourceUrl?: string;
  }) => CrossPlaylist;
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
  setPlayMode: (mode: PlayMode) => void;
  toggleShuffleMode: () => void;
  cycleRepeatMode: () => void;
  setActivePlaybackLabel: (label: string) => void;
  setActivePlaybackMeta: (meta: PlaybackMetaBadge | null) => void;
  setActiveLyricLabel: (label: string) => void;
  setLyricCandidates: (items: LyricCandidate[]) => void;
  setLyrics: (lines: LyricLine[]) => void;
  setLyricsLoading: (loading: boolean) => void;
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
  setLxAutoSelectFastest: (v: boolean) => void;
  setNeteaseScrobbleEnabled: (v: boolean) => void;
  setSmtcStatus: (status: SmtcStatus | null) => void;
}

let toastTimer: number | null = null;

export const usePlayerStore = create<PlayerStore>((set, get) => ({
  activeTab: initialPrefs.visibleSources?.netease === false ? 'local' : 'home',
  prevTab: initialPrefs.visibleSources?.netease === false ? 'local' : 'home',
  detailTarget: null,
  searchQuery: '',
  fullPlayerOpen: false,
  queueDrawerOpen: false,
  songInfoTrack: null,
  darkMode: initialPrefs.darkMode ?? true,
  backdrop: initialPrefs.backdrop ?? 'mica',
  accentColorMode: initialPrefs.accentColorMode ?? 'cover',
  customAccentColor: initialPrefs.customAccentColor || '#0067C0',
  uiFontPreset: initialPrefs.uiFontPreset ?? 'modern',
  customUiFont: initialPrefs.customUiFont ?? '',
  sidebarPlaylistOrder: Array.isArray(initialPrefs.sidebarPlaylistOrder)
    ? initialPrefs.sidebarPlaylistOrder
    : [],
  personalFmActive: false,
  sidecarOnline: false,
  toastMessage: null,
  contextMenu: null,
  playlistPickerTrack: null,
  tagEditorTrack: null,
  commandPaletteOpen: false,
  miniMode: false,
  cacheMaxBytes: initialPrefs.cacheMaxBytes ?? 2 * 1024 * 1024 * 1024,
  audioCacheEnabled: initialPrefs.audioCacheEnabled ?? true,
  loudnessNormalization: initialPrefs.loudnessNormalization ?? true,
  audioOutputDeviceId: initialPrefs.audioOutputDeviceId ?? 'default',
  trackLyricOffsets: initialPrefs.trackLyricOffsets ?? {},
  localHiddenPaths: initialPrefs.localHiddenPaths ?? [],
  localBlacklistDirs: initialPrefs.localBlacklistDirs ?? [],
  localMinDurationSec: initialPrefs.localMinDurationSec ?? 0,
  smartPlaylists:
    Array.isArray(initialPrefs.smartPlaylists) && initialPrefs.smartPlaylists.length > 0
      ? initialPrefs.smartPlaylists
      : DEFAULT_SMART_PLAYLISTS,
  globalHotkeys: { ...DEFAULT_GLOBAL_HOTKEYS, ...(initialPrefs.globalHotkeys || {}) },
  playerSpectrumEnabled: initialPrefs.playerSpectrumEnabled ?? false,
  playerSpectrumStyle: initialPrefs.playerSpectrumStyle ?? 'bars',
  waveformSeekbarEnabled: initialPrefs.waveformSeekbarEnabled ?? false,
  waveformStyle: initialPrefs.waveformStyle ?? 'bars',
  eqEnabled: initialPrefs.eqEnabled ?? false,
  eqPreset: initialPrefs.eqPreset ?? 'flat',
  eqGains:
    Array.isArray(initialPrefs.eqGains) && initialPrefs.eqGains.length === 10
      ? initialPrefs.eqGains
      : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  crossfeedMode: initialPrefs.crossfeedMode ?? 'off',
  playbackRate: initialPrefs.playbackRate ?? 1,
  preservePitch: initialPrefs.preservePitch ?? true,
  abLoopStartMs: null,
  abLoopEndMs: null,
  ramPreloadEnabled: initialPrefs.ramPreloadEnabled ?? false,
  gaplessEnabled: initialPrefs.gaplessEnabled ?? true,
  wasapiExclusiveEnabled: initialPrefs.wasapiExclusiveEnabled ?? false,
  wasapiExclusiveActive: false,
  audioEngineStatus: null,
  guestDjMode: initialPrefs.guestDjMode ?? 'off',
  smartShuffleDims: {
    familiarity: Math.max(-1, Math.min(1, initialPrefs.smartShuffleDims?.familiarity ?? 0)),
    styleJump: Math.max(-1, Math.min(1, initialPrefs.smartShuffleDims?.styleJump ?? 0)),
    showOriginalOrder: Boolean(initialPrefs.smartShuffleDims?.showOriginalOrder),
  },
  smartShuffleModalOpen: false,
  aiPlaylistConfig: {
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
    ...(initialPrefs.aiPlaylistConfig || {}),
  },
  listenBrainz: {
    enabled: false,
    token: '',
    username: '',
    ...(initialPrefs.listenBrainz || {}),
  },
  lanRemoteEnabled: initialPrefs.lanRemoteEnabled ?? false,
  signalPathModalOpen: false,
  cloudServers: [],
  localTrackMetaOverrides: initialPrefs.localTrackMetaOverrides ?? {},
  sleepTimerEndAt: null,
  sleepTimerAfterTrack: false,
  termsAccepted: initialPrefs.termsAcceptedVersion === CURRENT_TERMS_VERSION,
  termsModalOpen: initialPrefs.termsAcceptedVersion !== CURRENT_TERMS_VERSION,
  onboardingCompleted:
    initialPrefs.onboardingCompleted ??
    initialPrefs.termsAcceptedVersion === CURRENT_TERMS_VERSION,
  onboardingOpen: false,
  autoScanLocal: initialPrefs.autoScanLocal ?? true,
  githubRepo: initialPrefs.githubRepo ?? 'wzyzy0v0/Melo-Music',
  smartCrossfade: initialPrefs.smartCrossfade ?? true,
  transitionMode:
    initialPrefs.transitionMode ?? (initialPrefs.smartCrossfade === false ? 'off' : 'smart'),
  flowMixProfile:
    (initialPrefs.flowMixProfile as string) === 'studio'
      ? 'ultra'
      : initialPrefs.flowMixProfile ?? 'lite',
  lastMixStatus: '',
  crossfadeSeconds: initialPrefs.crossfadeSeconds ?? 5,
  automixExpressive: initialPrefs.automixExpressive ?? false,
  automixVisualRing: initialPrefs.automixVisualRing ?? true,
  automixVisualBorder: initialPrefs.automixVisualBorder ?? true,
  autoBestLyrics: initialPrefs.autoBestLyrics ?? true,
  keepNativeWordLyrics: initialPrefs.keepNativeWordLyrics ?? true,
  isTransitioning: false,
  likeTargetMode: initialPrefs.likeTargetMode ?? 'auto',
  heartbeatActive: false,
  closeToTray: initialPrefs.closeToTray ?? true,
  desktopLyrics: migrateDesktopLyrics(initialPrefs.desktopLyrics),
  primarySource:
    initialPrefs.visibleSources?.netease === false
      ? 'local'
      : initialPrefs.primarySource || 'netease',
  visibleSources: { ...DEFAULT_VISIBLE_SOURCES, ...(initialPrefs.visibleSources || {}) },
  sidebarOnlineCollapsed: initialPrefs.sidebarOnlineCollapsed ?? true,
  sidebarCollapsed: false,
  lyricProviderOrder:
    Array.isArray(initialPrefs.lyricProviderOrder) && initialPrefs.lyricProviderOrder.length > 0
      ? initialPrefs.lyricProviderOrder.includes('ttml')
        ? initialPrefs.lyricProviderOrder
        : (['ttml', ...initialPrefs.lyricProviderOrder] as LyricProviderId[])
      : DEFAULT_LYRIC_PROVIDERS,
  externalSmtcEnabled: initialPrefs.externalSmtcEnabled ?? false,
  externalMedia: null,
  discordRpcEnabled: initialPrefs.discordRpcEnabled ?? false,
  discordClientId: initialPrefs.discordClientId ?? '',
  lastFm: { ...DEFAULT_LASTFM, ...(initialPrefs.lastFm || {}) },
  listeningStats: {
    ...EMPTY_STATS,
    ...(initialPrefs.listeningStats || {}),
    albums: { ...(initialPrefs.listeningStats?.albums || {}) },
    daily: { ...(initialPrefs.listeningStats?.daily || {}) },
    hours: normalizeHoursArray(initialPrefs.listeningStats?.hours),
    events: Array.isArray(initialPrefs.listeningStats?.events)
      ? initialPrefs.listeningStats.events.slice(0, 2000)
      : [],
  },
  lyricCardOpen: false,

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
  lyricsLoading: false,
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
  downloadTasks: (initialPrefs.downloadTasks ?? []).map((t) =>
    t.status === 'downloading' || t.status === 'queued'
      ? { ...t, status: 'error' as const, error: '上次未完成' }
      : t
  ),
  downloadSubfolderByCollection: initialPrefs.downloadSubfolderByCollection ?? false,
  downloadWithLyrics: initialPrefs.downloadWithLyrics ?? false,
  downloadQuality: initialPrefs.downloadQuality ?? 'follow',
  downloadConcurrency: Math.min(6, Math.max(1, Number(initialPrefs.downloadConcurrency ?? 3) || 3)),
  downloadNameFormat: initialPrefs.downloadNameFormat ?? 'artist-title',
  downloadEmbedMetadata: initialPrefs.downloadEmbedMetadata ?? true,
  downloadsPaused: false,
  pinnedPlaylists: initialPrefs.pinnedPlaylists ?? [],
  neteaseProfile: initialNcmSidebar.profile,
  neteasePlaylists: initialNcmSidebar.playlists,
  neteaseRecommendPlaylists: [],
  neteaseDailySongs: [],
  neteaseQuality: initialPrefs.neteaseQuality ?? 'exhigh',
  lxSources: [],
  activeLxSourceId: null,
  lxQuality: initialPrefs.lxQuality ?? 'flac',
  autoLxFallback: initialPrefs.autoLxFallback ?? true,
  lxAutoSelectFastest: initialPrefs.lxAutoSelectFastest ?? true,
  neteaseScrobbleEnabled: initialPrefs.neteaseScrobbleEnabled ?? true,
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
  openSongInfo: (songInfoTrack) => set({ songInfoTrack }),
  setDarkMode: (darkMode) => {
    savePrefs({ darkMode });
    set({ darkMode });
  },
  setBackdrop: (backdrop) => {
    savePrefs({ backdrop });
    set({ backdrop });
  },
  setAccentColorMode: (accentColorMode) => {
    savePrefs({ accentColorMode });
    set({ accentColorMode });
  },
  setCustomAccentColor: (customAccentColor) => {
    savePrefs({ customAccentColor });
    set({ customAccentColor });
  },
  setUiFont: (uiFontPreset, customFont) => {
    const nextCustom = customFont !== undefined ? customFont : get().customUiFont;
    savePrefs({ uiFontPreset, customUiFont: nextCustom });
    set({ uiFontPreset, customUiFont: nextCustom });
  },
  setSidebarPlaylistOrder: (sidebarPlaylistOrder) => {
    savePrefs({ sidebarPlaylistOrder });
    set({ sidebarPlaylistOrder });
  },
  setPersonalFmActive: (personalFmActive) => set({ personalFmActive }),
  setSidecarOnline: (sidecarOnline) => set({ sidecarOnline }),
  showToast: (msg) => {
    if (toastTimer) window.clearTimeout(toastTimer);
    set({ toastMessage: msg });
    toastTimer = window.setTimeout(() => set({ toastMessage: null }), 3200);
  },
  openContextMenu: (x, y, track, queue, opts) =>
    set({
      contextMenu: {
        x,
        y,
        track,
        queue,
        removeLabel: opts?.removeLabel,
        onRemove: opts?.onRemove,
      },
    }),
  closeContextMenu: () => set({ contextMenu: null }),
  openPlaylistPicker: (playlistPickerTrack) => set({ playlistPickerTrack }),
  openTagEditor: (tagEditorTrack) => set({ tagEditorTrack }),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  setMiniMode: (miniMode) => set({ miniMode }),
  setCacheMaxBytes: (cacheMaxBytes) => {
    const safe = Math.max(0, Math.floor(cacheMaxBytes));
    savePrefs({ cacheMaxBytes: safe });
    set({ cacheMaxBytes: safe });
  },
  setAudioCacheEnabled: (audioCacheEnabled) => {
    savePrefs({ audioCacheEnabled });
    set({ audioCacheEnabled });
  },
  setLoudnessNormalization: (loudnessNormalization) => {
    savePrefs({ loudnessNormalization });
    set({ loudnessNormalization });
  },
  setAudioOutputDeviceId: (audioOutputDeviceId) => {
    savePrefs({ audioOutputDeviceId });
    set({ audioOutputDeviceId });
  },
  setTrackLyricOffset: (trackId, offsetMs) => {
    const clamped = Math.max(-15000, Math.min(15000, Math.round(offsetMs)));
    const next = { ...get().trackLyricOffsets };
    if (clamped === 0) {
      delete next[trackId];
    } else {
      next[trackId] = clamped;
    }
    savePrefs({ trackLyricOffsets: next });
    set({ trackLyricOffsets: next });
  },
  setSleepTimer: (minutes, afterTrack = false) => {
    if (afterTrack) {
      set({ sleepTimerEndAt: null, sleepTimerAfterTrack: true });
      return;
    }
    if (minutes && minutes > 0) {
      set({ sleepTimerEndAt: Date.now() + minutes * 60 * 1000, sleepTimerAfterTrack: false });
    } else {
      set({ sleepTimerEndAt: null, sleepTimerAfterTrack: false });
    }
  },
  clearSleepTimer: () => set({ sleepTimerEndAt: null, sleepTimerAfterTrack: false }),
  removeTrackFromQueue: (trackId) =>
    set((s) => {
      const idx = s.queue.findIndex((t) => t.id === trackId);
      if (idx < 0) return s;
      const nextQueue = s.queue.filter((t) => t.id !== trackId);
      let nextIdx = s.currentIndex;
      if (idx < s.currentIndex) nextIdx = Math.max(0, s.currentIndex - 1);
      else if (idx === s.currentIndex) nextIdx = Math.min(nextIdx, nextQueue.length - 1);
      return { queue: nextQueue, currentIndex: nextIdx };
    }),
  removeTrackFromLocalList: (track) => {
    const pathKey = track.localPath || track.id;
    const nextHidden = Array.from(new Set([...get().localHiddenPaths, pathKey]));
    savePrefs({ localHiddenPaths: nextHidden });
    set((s) => ({
      localHiddenPaths: nextHidden,
      localTracks: s.localTracks.filter((t) => t.id !== track.id && t.localPath !== pathKey),
    }));
  },
  restoreHiddenLocalTracks: () => {
    savePrefs({ localHiddenPaths: [] });
    set({ localHiddenPaths: [] });
  },
  setLocalBlacklistDirs: (localBlacklistDirs) => {
    savePrefs({ localBlacklistDirs });
    set({ localBlacklistDirs });
  },
  setLocalMinDurationSec: (localMinDurationSec) => {
    const safe = Math.max(0, Math.min(600, Math.floor(localMinDurationSec)));
    savePrefs({ localMinDurationSec: safe });
    set({ localMinDurationSec: safe });
  },
  addSmartPlaylist: (rule) => {
    const prev = get().smartPlaylists.filter((r) => r.id !== rule.id);
    const next = [rule, ...prev];
    savePrefs({ smartPlaylists: next });
    set({ smartPlaylists: next });
  },
  deleteSmartPlaylist: (id) => {
    const next = get().smartPlaylists.filter((r) => r.id !== id);
    savePrefs({ smartPlaylists: next });
    set({ smartPlaylists: next });
  },
  setGlobalHotkeys: (patch) => {
    const next = { ...get().globalHotkeys, ...patch };
    savePrefs({ globalHotkeys: next });
    set({ globalHotkeys: next });
  },
  setPlayerSpectrumEnabled: (playerSpectrumEnabled) => {
    savePrefs({ playerSpectrumEnabled });
    set({ playerSpectrumEnabled });
  },
  setPlayerSpectrumStyle: (playerSpectrumStyle) => {
    savePrefs({ playerSpectrumStyle });
    set({ playerSpectrumStyle });
  },
  setWaveformSeekbarEnabled: (waveformSeekbarEnabled) => {
    savePrefs({ waveformSeekbarEnabled });
    set({ waveformSeekbarEnabled });
  },
  setWaveformStyle: (waveformStyle) => {
    savePrefs({ waveformStyle });
    set({ waveformStyle });
  },
  setEqEnabled: (eqEnabled) => {
    savePrefs({ eqEnabled });
    set({ eqEnabled });
  },
  setEqPreset: (eqPreset, gains) => {
    const nextGains = gains && gains.length === 10 ? [...gains] : get().eqGains;
    savePrefs({ eqPreset, eqGains: nextGains });
    set({ eqPreset, eqGains: nextGains });
  },
  setEqBandGain: (index, gain) => {
    const next = [...get().eqGains];
    if (index >= 0 && index < 10) {
      next[index] = Math.max(-12, Math.min(12, Number(gain) || 0));
    }
    savePrefs({ eqPreset: 'custom', eqGains: next });
    set({ eqPreset: 'custom', eqGains: next });
  },
  setCrossfeedMode: (crossfeedMode) => {
    savePrefs({ crossfeedMode });
    set({ crossfeedMode });
  },
  setPlaybackRate: (rate) => {
    const playbackRate = Math.max(0.5, Math.min(2.0, Number(rate) || 1));
    savePrefs({ playbackRate });
    set({ playbackRate });
  },
  setPreservePitch: (preservePitch) => {
    savePrefs({ preservePitch });
    set({ preservePitch });
  },
  setAbLoop: (abLoopStartMs, abLoopEndMs) => set({ abLoopStartMs, abLoopEndMs }),
  clearAbLoop: () => set({ abLoopStartMs: null, abLoopEndMs: null }),
  setRamPreloadEnabled: (ramPreloadEnabled) => {
    savePrefs({ ramPreloadEnabled });
    set({ ramPreloadEnabled });
  },
  setGaplessEnabled: (gaplessEnabled) => {
    savePrefs({ gaplessEnabled });
    set({ gaplessEnabled });
  },
  setWasapiExclusiveEnabled: (wasapiExclusiveEnabled) => {
    savePrefs({ wasapiExclusiveEnabled });
    set({ wasapiExclusiveEnabled });
  },
  setWasapiExclusiveActive: (wasapiExclusiveActive) => set({ wasapiExclusiveActive }),
  setAudioEngineStatus: (audioEngineStatus) => set({ audioEngineStatus }),
  setGuestDjMode: (guestDjMode) => {
    savePrefs({ guestDjMode });
    set({ guestDjMode });
  },
  setSmartShuffleDims: (dims) => {
    const clamped: SmartShuffleDims = {
      familiarity: Math.max(-1, Math.min(1, Number(dims.familiarity) || 0)),
      styleJump: Math.max(-1, Math.min(1, Number(dims.styleJump) || 0)),
      showOriginalOrder: Boolean(dims.showOriginalOrder),
    };
    savePrefs({ smartShuffleDims: clamped });
    set({ smartShuffleDims: clamped });
  },
  setSmartShuffleModalOpen: (smartShuffleModalOpen) => set({ smartShuffleModalOpen }),
  setAiPlaylistConfig: (patch) => {
    const next = { ...get().aiPlaylistConfig, ...patch };
    savePrefs({ aiPlaylistConfig: next });
    set({ aiPlaylistConfig: next });
  },
  setListenBrainz: (patch) => {
    const next = { ...get().listenBrainz, ...patch };
    savePrefs({ listenBrainz: next });
    set({ listenBrainz: next });
  },
  setLanRemoteEnabled: (lanRemoteEnabled) => {
    savePrefs({ lanRemoteEnabled });
    set({ lanRemoteEnabled });
  },
  setSignalPathModalOpen: (signalPathModalOpen) => set({ signalPathModalOpen }),
  setCloudServers: (cloudServers) => set({ cloudServers }),
  exportBackupData: () => {
    const s = get();
    const payload = {
      app: 'Melo',
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      data: {
        localPlaylists: s.localPlaylists,
        smartPlaylists: s.smartPlaylists,
        likedTrackIds: s.likedTrackIds,
        pinnedPlaylists: s.pinnedPlaylists,
        trackLyricOffsets: s.trackLyricOffsets,
        localBlacklistDirs: s.localBlacklistDirs,
        localMinDurationSec: s.localMinDurationSec,
        localTrackMetaOverrides: s.localTrackMetaOverrides,
        globalHotkeys: s.globalHotkeys,
        desktopLyrics: s.desktopLyrics,
        transitionMode: s.transitionMode,
        flowMixProfile: s.flowMixProfile,
        crossfadeSeconds: s.crossfadeSeconds,
        loudnessNormalization: s.loudnessNormalization,
        cacheMaxBytes: s.cacheMaxBytes,
        audioCacheEnabled: s.audioCacheEnabled,
        playerSpectrumEnabled: s.playerSpectrumEnabled,
        darkMode: s.darkMode,
        backdrop: s.backdrop,
      },
    };
    return JSON.stringify(payload, null, 2);
  },
  importBackupData: (rawJson) => {
    const parsed = JSON.parse(rawJson);
    const d = parsed?.data || parsed;
    if (!d || typeof d !== 'object') {
      throw new Error('备份文件格式无效');
    }
    const patch: Partial<PersistedPrefs> = {};
    if (Array.isArray(d.localPlaylists)) patch.localPlaylists = d.localPlaylists;
    if (Array.isArray(d.smartPlaylists)) patch.smartPlaylists = d.smartPlaylists;
    if (Array.isArray(d.likedTrackIds)) patch.likedTrackIds = d.likedTrackIds;
    if (Array.isArray(d.pinnedPlaylists)) patch.pinnedPlaylists = d.pinnedPlaylists;
    if (d.trackLyricOffsets && typeof d.trackLyricOffsets === 'object') {
      patch.trackLyricOffsets = d.trackLyricOffsets;
    }
    if (Array.isArray(d.localBlacklistDirs)) patch.localBlacklistDirs = d.localBlacklistDirs;
    if (typeof d.localMinDurationSec === 'number') patch.localMinDurationSec = d.localMinDurationSec;
    if (d.localTrackMetaOverrides && typeof d.localTrackMetaOverrides === 'object') {
      patch.localTrackMetaOverrides = d.localTrackMetaOverrides;
    }
    if (d.globalHotkeys && typeof d.globalHotkeys === 'object') {
      patch.globalHotkeys = { ...DEFAULT_GLOBAL_HOTKEYS, ...d.globalHotkeys };
    }
    if (typeof d.loudnessNormalization === 'boolean') {
      patch.loudnessNormalization = d.loudnessNormalization;
    }
    if (typeof d.cacheMaxBytes === 'number') patch.cacheMaxBytes = d.cacheMaxBytes;
    if (typeof d.audioCacheEnabled === 'boolean') patch.audioCacheEnabled = d.audioCacheEnabled;
    if (typeof d.playerSpectrumEnabled === 'boolean') {
      patch.playerSpectrumEnabled = d.playerSpectrumEnabled;
    }
    savePrefs(patch);
    set(patch as Partial<PlayerStore>);
    return {
      playlists: Array.isArray(patch.localPlaylists) ? patch.localPlaylists.length : 0,
      likes: Array.isArray(patch.likedTrackIds) ? patch.likedTrackIds.length : 0,
      smarts: Array.isArray(patch.smartPlaylists) ? patch.smartPlaylists.length : 0,
    };
  },
  updateLocalTrack: (updated) =>
    set((s) => {
      const patchList = (list: Track[]) =>
        list.map((t) => (t.id === updated.id ? { ...t, ...updated } : t));
      const cur = s.currentTrack?.id === updated.id ? { ...s.currentTrack, ...updated } : s.currentTrack;
      return {
        localTracks: patchList(s.localTracks),
        queue: patchList(s.queue),
        recentTracks: patchList(s.recentTracks),
        currentTrack: cur,
      };
    }),
  setLocalTrackMetaOverride: (trackId, patch) => {
    const prev = get().localTrackMetaOverrides;
    const merged = { ...(prev[trackId] || {}), ...patch };
    const next = { ...prev, [trackId]: merged };
    savePrefs({ localTrackMetaOverrides: next });
    set((s) => {
      const apply = (t: Track) =>
        t.id === trackId
          ? {
              ...t,
              title: merged.title || t.title,
              artist: merged.artist || t.artist,
              album: merged.album || t.album,
              coverUrl: merged.coverUrl || t.coverUrl,
            }
          : t;
      return {
        localTrackMetaOverrides: next,
        localTracks: s.localTracks.map(apply),
        queue: s.queue.map(apply),
        currentTrack: s.currentTrack ? apply(s.currentTrack) : null,
      };
    });
  },
  acceptTerms: () => {
    savePrefs({ termsAccepted: true, termsAcceptedVersion: CURRENT_TERMS_VERSION }, true);
    saveTermsAcceptedVersionNative(CURRENT_TERMS_VERSION).catch(() => {});
    const needWizard = !get().onboardingCompleted;
    set({
      termsAccepted: true,
      termsModalOpen: false,
      ...(needWizard ? { onboardingOpen: true } : {}),
    });
  },
  setTermsModalOpen: (termsModalOpen) => set({ termsModalOpen }),
  setOnboardingOpen: (onboardingOpen) => set({ onboardingOpen }),
  completeOnboarding: () => {
    savePrefs({ onboardingCompleted: true }, true);
    set({ onboardingCompleted: true, onboardingOpen: false });
  },
  setAutoScanLocal: (autoScanLocal) => {
    savePrefs({ autoScanLocal });
    set({ autoScanLocal });
  },
  upsertDownloadTask: (task) =>
    set((s) => {
      const idx = s.downloadTasks.findIndex((t) => t.id === task.id);
      const next =
        idx >= 0
          ? s.downloadTasks.map((t, i) => (i === idx ? task : t))
          : [task, ...s.downloadTasks].slice(0, 500);
      savePrefs({ downloadTasks: next });
      return { downloadTasks: next };
    }),
  removeDownloadTask: (id) =>
    set((s) => {
      const next = s.downloadTasks.filter((t) => t.id !== id);
      savePrefs({ downloadTasks: next });
      return { downloadTasks: next };
    }),
  clearCompletedDownloads: () =>
    set((s) => {
      const next = s.downloadTasks.filter(
        (t) => t.status === 'downloading' || t.status === 'queued'
      );
      savePrefs({ downloadTasks: next });
      return { downloadTasks: next };
    }),
  setDownloadSubfolderByCollection: (downloadSubfolderByCollection) => {
    savePrefs({ downloadSubfolderByCollection });
    set({ downloadSubfolderByCollection });
  },
  setDownloadWithLyrics: (downloadWithLyrics) => {
    savePrefs({ downloadWithLyrics });
    set({ downloadWithLyrics });
  },
  setDownloadQuality: (downloadQuality) => {
    savePrefs({ downloadQuality });
    set({ downloadQuality });
  },
  setDownloadConcurrency: (n) => {
    const downloadConcurrency = Math.min(6, Math.max(1, Math.round(n) || 3));
    savePrefs({ downloadConcurrency });
    set({ downloadConcurrency });
  },
  setDownloadNameFormat: (downloadNameFormat) => {
    savePrefs({ downloadNameFormat });
    set({ downloadNameFormat });
  },
  setDownloadEmbedMetadata: (downloadEmbedMetadata) => {
    savePrefs({ downloadEmbedMetadata });
    set({ downloadEmbedMetadata });
  },
  setDownloadsPaused: (downloadsPaused) => set({ downloadsPaused }),
  setGithubRepo: (githubRepo) => {
    savePrefs({ githubRepo });
    set({ githubRepo });
  },
  setSmartCrossfade: (smartCrossfade) => {
    const transitionMode = smartCrossfade ? 'smart' : 'off';
    savePrefs({ smartCrossfade, transitionMode });
    set({ smartCrossfade, transitionMode });
  },
  setTransitionMode: (transitionMode) => {
    const smartCrossfade = transitionMode !== 'off';
    savePrefs({ transitionMode, smartCrossfade });
    set({ transitionMode, smartCrossfade });
  },
  setFlowMixProfile: (flowMixProfile) => {
    savePrefs({ flowMixProfile });
    const immediateStatus =
      flowMixProfile === 'ultra'
        ? 'Ultra · AI 混音已启用'
        : flowMixProfile === 'pro'
        ? 'Pro · 深度节奏混音就绪'
        : 'Lite · 轻量模式';
    set({ flowMixProfile, lastMixStatus: immediateStatus });
  },
  setLastMixStatus: (lastMixStatus) => set({ lastMixStatus }),
  setCrossfadeSeconds: (crossfadeSeconds) => {
    const clamped = Math.max(1, Math.min(12, crossfadeSeconds));
    savePrefs({ crossfadeSeconds: clamped });
    set({ crossfadeSeconds: clamped });
  },
  setAutomixExpressive: (automixExpressive) => {
    savePrefs({ automixExpressive });
    set({ automixExpressive });
  },
  setAutomixVisualRing: (automixVisualRing) => {
    savePrefs({ automixVisualRing });
    set({ automixVisualRing });
  },
  setAutomixVisualBorder: (automixVisualBorder) => {
    savePrefs({ automixVisualBorder });
    set({ automixVisualBorder });
  },
  setAutoBestLyrics: (autoBestLyrics) => {
    savePrefs({ autoBestLyrics });
    set({ autoBestLyrics });
  },
  setKeepNativeWordLyrics: (keepNativeWordLyrics) => {
    savePrefs({ keepNativeWordLyrics });
    set({ keepNativeWordLyrics });
  },
  setIsTransitioning: (isTransitioning) => set({ isTransitioning }),
  setLikeTargetMode: (likeTargetMode) => {
    savePrefs({ likeTargetMode });
    set({ likeTargetMode });
  },
  setHeartbeatActive: (heartbeatActive) => set({ heartbeatActive }),
  setCloseToTray: (closeToTray) => {
    savePrefs({ closeToTray });
    set({ closeToTray });
  },
  setDesktopLyrics: (patch) => {
    const next = { ...get().desktopLyrics, ...patch };
    savePrefs({ desktopLyrics: next });
    set({ desktopLyrics: next });
    syncDesktopLyricsConfig(next);
  },
  applyDesktopLyricsPreset: (mode) => {
    const cur = get().desktopLyrics;
    const next = { ...cur, ...getModePresetPatch(mode) };
    savePrefs({ desktopLyrics: next });
    set({ desktopLyrics: next });
    syncDesktopLyricsConfig(next);
  },
  resetDesktopLyrics: () => {
    const cur = get().desktopLyrics;
    const next = { ...DEFAULT_DESKTOP_LYRICS, enabled: cur.enabled };
    savePrefs({ desktopLyrics: next });
    set({ desktopLyrics: next });
    syncDesktopLyricsConfig(next);
  },
  setPrimarySource: (primarySource) => {
    savePrefs({ primarySource });
    set({ primarySource });
  },
  setSourceVisible: (key, visible) => {
    const next = { ...get().visibleSources, [key]: visible };
    const patchPrefs: Partial<PersistedPrefs> = { visibleSources: next };
    if (key === 'netease' && !visible) {
      patchPrefs.primarySource = 'local';
    }
    savePrefs(patchPrefs);
    set((s) => {
      let nextTab = s.activeTab;
      if (key === 'netease' && !visible) {
        if (
          s.activeTab === 'netease' ||
          s.activeTab === 'ncm_cloud' ||
          s.activeTab === 'explore' ||
          s.activeTab === 'home'
        ) {
          nextTab = 'local';
        }
      } else if (!visible && s.activeTab === key) {
        nextTab = next.netease === false ? 'local' : 'home';
      }
      return {
        visibleSources: next,
        primarySource: key === 'netease' && !visible ? 'local' : s.primarySource,
        activeTab: nextTab,
      };
    });
  },
  setSidebarOnlineCollapsed: (sidebarOnlineCollapsed) => {
    savePrefs({ sidebarOnlineCollapsed });
    set({ sidebarOnlineCollapsed });
  },
  setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
  setLyricProviderOrder: (lyricProviderOrder) => {
    savePrefs({ lyricProviderOrder });
    set({ lyricProviderOrder });
  },
  setExternalSmtcEnabled: (externalSmtcEnabled) => {
    savePrefs({ externalSmtcEnabled });
    set({ externalSmtcEnabled });
    setExternalSmtcEnabled(externalSmtcEnabled);
  },
  setExternalMedia: (externalMedia) => set({ externalMedia }),
  setDiscordRpc: (discordRpcEnabled, clientId) => {
    const nextCid = clientId !== undefined ? clientId : get().discordClientId;
    savePrefs({ discordRpcEnabled, discordClientId: nextCid });
    set({ discordRpcEnabled, discordClientId: nextCid });
    setDiscordRpcConfig(discordRpcEnabled, nextCid);
  },
  setLastFm: (patch) => {
    const next = { ...get().lastFm, ...patch };
    savePrefs({ lastFm: next });
    set({ lastFm: next });
  },
  recordTrackPlay: (track) => {
    const now = Date.now();
    const dateKey = getLocalDateKey(now);
    const hour = new Date(now).getHours();
    const st = get().listeningStats;
    const prev = st.tracks[track.id];
    const nextTracks = {
      ...st.tracks,
      [track.id]: {
        id: track.id,
        title: track.title,
        artist: track.artist,
        album: track.album,
        coverUrl: track.coverUrl,
        source: track.source,
        playCount: (prev?.playCount || 0) + 1,
        totalSec: prev?.totalSec || 0,
        lastPlayedAt: now,
      },
    };
    const artistKey = track.artist.split(/\s*[/、]\s*/)[0]?.trim() || '未知歌手';
    const prevAr = st.artists[artistKey];
    const nextArtists = {
      ...st.artists,
      [artistKey]: {
        name: artistKey,
        playCount: (prevAr?.playCount || 0) + 1,
        totalSec: prevAr?.totalSec || 0,
      },
    };
    const nextSources = {
      ...st.sources,
      [track.source]: (st.sources[track.source] || 0) + 1,
    };

    const albumName = (track.album || '').trim();
    const nextAlbums = { ...(st.albums || {}) };
    if (albumName) {
      const albumKey = `${albumName}::${artistKey}`;
      const prevAl = nextAlbums[albumKey];
      nextAlbums[albumKey] = {
        key: albumKey,
        name: albumName,
        artist: artistKey,
        albumId: track.albumId || prevAl?.albumId,
        coverUrl: track.coverUrl || prevAl?.coverUrl || '',
        source: track.source,
        playCount: (prevAl?.playCount || 0) + 1,
        totalSec: prevAl?.totalSec || 0,
        lastPlayedAt: now,
      };
    }

    const prevDay = st.daily?.[dateKey] || { plays: 0, sec: 0 };
    const nextDaily = {
      ...(st.daily || {}),
      [dateKey]: { plays: prevDay.plays + 1, sec: prevDay.sec },
    };

    const nextHours = normalizeHoursArray(st.hours);
    nextHours[hour] = (nextHours[hour] || 0) + 1;

    const prevEvents = Array.isArray(st.events) ? st.events : [];
    const nextEvent = {
      id: track.id,
      rawId: track.rawId || track.id,
      title: track.title,
      artist: track.artist,
      album: track.album,
      albumId: track.albumId,
      coverUrl: track.coverUrl,
      source: track.source,
      ts: now,
      durationSec: 0,
    };
    const nextEvents = [nextEvent, ...prevEvents].slice(0, 2000);

    const next: ListeningStats = {
      totalPlays: st.totalPlays + 1,
      totalSec: st.totalSec,
      tracks: nextTracks,
      artists: nextArtists,
      sources: nextSources,
      albums: nextAlbums,
      daily: nextDaily,
      hours: nextHours,
      events: nextEvents,
    };
    savePrefs({ listeningStats: next });
    set({ listeningStats: next });
  },
  addListeningSeconds: (track, sec) => {
    if (sec <= 0) return;
    const now = Date.now();
    const dateKey = getLocalDateKey(now);
    const st = get().listeningStats;
    const prev = st.tracks[track.id];
    const artistKey = track.artist.split(/\s*[/、]\s*/)[0]?.trim() || '未知歌手';
    const prevAr = st.artists[artistKey];

    const albumName = (track.album || '').trim();
    const albumKey = albumName ? `${albumName}::${artistKey}` : '';
    const prevAl = albumKey ? st.albums?.[albumKey] : undefined;
    const nextAlbums =
      albumKey && prevAl
        ? { ...(st.albums || {}), [albumKey]: { ...prevAl, totalSec: prevAl.totalSec + sec } }
        : st.albums || {};

    const prevDay = st.daily?.[dateKey] || { plays: 0, sec: 0 };
    const nextDaily = {
      ...(st.daily || {}),
      [dateKey]: { plays: prevDay.plays, sec: prevDay.sec + sec },
    };

    const prevEvents = Array.isArray(st.events) ? st.events : [];
    let nextEvents = prevEvents;
    if (
      prevEvents.length > 0 &&
      prevEvents[0].id === track.id &&
      now - prevEvents[0].ts < 15 * 60 * 1000
    ) {
      nextEvents = [
        { ...prevEvents[0], durationSec: (prevEvents[0].durationSec || 0) + sec },
        ...prevEvents.slice(1),
      ];
    }

    const next: ListeningStats = {
      ...st,
      totalSec: st.totalSec + sec,
      tracks: prev
        ? { ...st.tracks, [track.id]: { ...prev, totalSec: prev.totalSec + sec } }
        : st.tracks,
      artists: prevAr
        ? { ...st.artists, [artistKey]: { ...prevAr, totalSec: prevAr.totalSec + sec } }
        : st.artists,
      albums: nextAlbums,
      daily: nextDaily,
      hours: normalizeHoursArray(st.hours),
      events: nextEvents,
    };
    savePrefs({ listeningStats: next });
    set({ listeningStats: next });
  },
  clearListeningStats: () => {
    savePrefs({ listeningStats: EMPTY_STATS });
    set({ listeningStats: EMPTY_STATS });
  },
  setLyricCardOpen: (lyricCardOpen) => set({ lyricCardOpen }),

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
  appendTracksToQueue: (tracks) =>
    set((s) => {
      if (!tracks.length) return s;
      const existing = new Set(s.queue.map((t) => t.id));
      const additions = tracks.filter((t) => t?.id && !existing.has(t.id));
      if (!additions.length) return s;
      return { queue: [...s.queue, ...additions] };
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
    const pl: CrossPlaylist = {
      id: `lpl_${Date.now()}`,
      name: trimmed,
      tracks: firstTrack ? [firstTrack] : [],
      coverUrl: firstTrack?.coverUrl || '',
      updatedAt: Date.now(),
    };
    const next = [pl, ...get().localPlaylists];
    savePrefs({ localPlaylists: next });
    set({ localPlaylists: next });
  },
  addTrackToLocalPlaylist: (playlistId, track) => {
    const next = get().localPlaylists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      if (pl.tracks.some((t) => t.id === track.id)) return pl;
      return {
        ...pl,
        coverUrl: pl.coverUrl || track.coverUrl || '',
        tracks: [track, ...pl.tracks],
        updatedAt: Date.now(),
      };
    });
    savePrefs({ localPlaylists: next });
    set({ localPlaylists: next });
  },
  addTracksToLocalPlaylist: (playlistId, tracks) => {
    let added = 0;
    const next = get().localPlaylists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      const existingIds = new Set(pl.tracks.map((t) => t.id));
      const fresh = tracks.filter((t) => !existingIds.has(t.id));
      added = fresh.length;
      if (added === 0) return pl;
      return {
        ...pl,
        coverUrl: pl.coverUrl || fresh[0]?.coverUrl || '',
        tracks: [...fresh, ...pl.tracks],
        updatedAt: Date.now(),
      };
    });
    if (added > 0) {
      savePrefs({ localPlaylists: next });
      set({ localPlaylists: next });
    }
    return added;
  },
  removeTrackFromLocalPlaylist: (playlistId, trackId) => {
    const next = get().localPlaylists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      return {
        ...pl,
        tracks: pl.tracks.filter((t) => t.id !== trackId),
        updatedAt: Date.now(),
      };
    });
    savePrefs({ localPlaylists: next });
    set({ localPlaylists: next });
  },
  renameLocalPlaylist: (playlistId, name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const next = get().localPlaylists.map((pl) =>
      pl.id === playlistId ? { ...pl, name: trimmed, updatedAt: Date.now() } : pl
    );
    savePrefs({ localPlaylists: next });
    set({ localPlaylists: next });
  },
  deleteLocalPlaylist: (playlistId) => {
    const next = get().localPlaylists.filter((pl) => pl.id !== playlistId);
    const nextPinned = get().pinnedPlaylists.filter(
      (p) => !(p.source === 'local' && p.id === playlistId)
    );
    savePrefs({ localPlaylists: next, pinnedPlaylists: nextPinned });
    set({ localPlaylists: next, pinnedPlaylists: nextPinned });
  },
  importCrossPlaylist: (data) => {
    const prev = get().localPlaylists;
    const existing = data.sourceUrl
      ? prev.find((pl) => pl.sourceUrl && pl.sourceUrl === data.sourceUrl)
      : undefined;
    const pl: CrossPlaylist = existing
      ? {
          ...existing,
          name: data.name || existing.name,
          coverUrl: data.coverUrl || existing.coverUrl || data.tracks[0]?.coverUrl || '',
          description: data.description ?? existing.description,
          sourcePlatform: data.sourcePlatform || existing.sourcePlatform,
          tracks: data.tracks,
          updatedAt: Date.now(),
        }
      : {
          id: `lpl_${Date.now()}`,
          name: data.name.trim() || '导入歌单',
          coverUrl: data.coverUrl || data.tracks[0]?.coverUrl || '',
          description: data.description || '',
          sourcePlatform: data.sourcePlatform,
          sourceUrl: data.sourceUrl,
          tracks: data.tracks,
          updatedAt: Date.now(),
        };
    const next = existing
      ? prev.map((x) => (x.id === existing.id ? pl : x))
      : [pl, ...prev];
    savePrefs({ localPlaylists: next });
    set({ localPlaylists: next });
    return pl;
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
    if (snapshotPersistTimer !== null) {
      window.clearTimeout(snapshotPersistTimer);
    }
    const maxQueue = 160;
    let queueSlice = s.queue;
    let idx = s.currentIndex;
    if (queueSlice.length > maxQueue) {
      const start = Math.max(0, Math.min(idx - 40, queueSlice.length - maxQueue));
      queueSlice = queueSlice.slice(start, start + maxQueue);
      idx = Math.max(0, idx - start);
    }
    const snapshot = {
      queue: queueSlice,
      currentIndex: idx,
      currentTrack: s.currentTrack,
      currentTimeMs: Math.max(0, Math.floor(overrideTimeMs ?? s.currentTimeMs)),
      durationMs: s.durationMs || s.currentTrack.durationMs || 0,
      activePlaybackLabel: s.activePlaybackLabel,
      activePlaybackMeta: s.activePlaybackMeta,
    };
    snapshotPersistTimer = window.setTimeout(() => {
      snapshotPersistTimer = null;
      savePrefs({ lastPlayback: snapshot });
    }, 180);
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
  setPlayMode: (next) => {
    savePrefs({ playMode: next });
    set({ playMode: next });
  },
  toggleShuffleMode: () => {
    const cur = get().playMode;
    const next: PlayMode = cur === 'shuffle' ? 'loop' : 'shuffle';
    savePrefs({ playMode: next });
    set({ playMode: next });
  },
  cycleRepeatMode: () => {
    const cur = get().playMode;
    const next: PlayMode =
      cur === 'sequence' || cur === 'shuffle'
        ? 'loop'
        : cur === 'loop'
        ? 'single'
        : 'sequence';
    savePrefs({ playMode: next });
    set({ playMode: next });
  },
  setActivePlaybackLabel: (activePlaybackLabel) => set({ activePlaybackLabel }),
  setActivePlaybackMeta: (activePlaybackMeta) => set({ activePlaybackMeta }),
  setActiveLyricLabel: (activeLyricLabel) => set({ activeLyricLabel }),
  setLyricCandidates: (lyricCandidates) => set({ lyricCandidates }),
  setLyrics: (lyrics) => set({ lyrics }),
  setLyricsLoading: (lyricsLoading) => set({ lyricsLoading }),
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
  setLocalTracks: (localTracks) => {
    const hidden = new Set(get().localHiddenPaths);
    const overrides = get().localTrackMetaOverrides;
    const cleaned = localTracks
      .filter((t) => !hidden.has(t.localPath || t.id) && !hidden.has(t.id))
      .map((t) => {
        const ov = overrides[t.id];
        if (!ov) return t;
        return {
          ...t,
          title: ov.title || t.title,
          artist: ov.artist || t.artist,
          album: (t.album && t.album !== '本地音乐' ? t.album : ov.album) || t.album,
          coverUrl: t.coverUrl || ov.coverUrl || '',
        };
      });
    set({ localTracks: cleaned });
  },
  pushRecentTrack: (track) => {
    const prev = get().recentTracks.filter((t) => t.id !== track.id);
    const next = [track, ...prev].slice(0, 24);
    savePrefs({ recentTracks: next });
    set({ recentTracks: next });
  },
  setNeteaseProfile: (neteaseProfile) => {
    const pls = neteaseProfile ? get().neteasePlaylists : [];
    writeNcmSidebarCache(neteaseProfile, pls);
    set(neteaseProfile ? { neteaseProfile } : { neteaseProfile: null });
  },
  setNeteasePlaylists: (neteasePlaylists) => {
    writeNcmSidebarCache(get().neteaseProfile, neteasePlaylists);
    set({ neteasePlaylists });
  },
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
  setLxAutoSelectFastest: (lxAutoSelectFastest) => {
    savePrefs({ lxAutoSelectFastest });
    set({ lxAutoSelectFastest });
  },
  setNeteaseScrobbleEnabled: (neteaseScrobbleEnabled) => {
    savePrefs({ neteaseScrobbleEnabled });
    set({ neteaseScrobbleEnabled });
  },
  setSmtcStatus: (smtcStatus) => set({ smtcStatus }),
}));
