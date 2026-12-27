export type MusicSource = 'local' | 'netease' | 'qq' | 'apple' | 'lx' | 'cloud';

export type NavTab =
  | 'home'
  | 'explore'
  | 'recent'
  | 'ncm_cloud'
  | 'local'
  | 'downloads'
  | 'playlists'
  | 'cloud'
  | 'netease'
  | 'qq'
  | 'apple'
  | 'lx'
  | 'search'
  | 'stats'
  | 'lyrics'
  | 'detail'
  | 'settings';

export type LyricProviderId = 'ttml' | 'local' | 'netease' | 'qq' | 'lrclib' | 'kugou';

export interface DownloadTask {
  id: string;
  track: Track;
  status: 'downloading' | 'done' | 'error';
  progress?: number;
  downloadedBytes?: number;
  totalBytes?: number;
  format?: string;
  savedPath?: string;
  error?: string;
  createdAt: number;
}

export interface LastFmConfig {
  enabled: boolean;
  apiKey: string;
  apiSecret: string;
  sessionKey: string;
}

export type WaveformStyle = 'bars' | 'mirror' | 'line' | 'curve' | 'dots' | 'ribbon';
export type SpectrumStyle = 'bars' | 'wave' | 'dots' | 'mirror';
export type GuestDjMode = 'off' | 'autoplay' | 'similar-artist' | 'forgotten' | 'shuffle-library';

export interface AiPlaylistConfig {
  provider?: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface ListenBrainzConfig {
  enabled: boolean;
  token: string;
  username?: string;
}

export interface LanRemoteStatus {
  enabled: boolean;
  port: number;
  url: string;
  pin: string;
  clients: number;
}

export interface ListeningStatEntry {
  id: string;
  title: string;
  artist: string;
  album: string;
  coverUrl: string;
  source: MusicSource;
  playCount: number;
  totalSec: number;
  lastPlayedAt: number;
}

export interface ListeningAlbumEntry {
  key: string;
  name: string;
  artist: string;
  albumId?: string;
  coverUrl: string;
  source: MusicSource;
  playCount: number;
  totalSec: number;
  lastPlayedAt: number;
}

export interface ListeningEvent {
  id: string;
  rawId: string;
  title: string;
  artist: string;
  album: string;
  albumId?: string;
  coverUrl: string;
  source: MusicSource;
  ts: number;
  durationSec: number;
}

export interface ListeningStats {
  totalPlays: number;
  totalSec: number;
  tracks: Record<string, ListeningStatEntry>;
  artists: Record<string, { name: string; playCount: number; totalSec: number }>;
  sources: Record<string, number>;
  albums?: Record<string, ListeningAlbumEntry>;
  daily?: Record<string, { plays: number; sec: number }>;
  hours?: number[];
  events?: ListeningEvent[];
}

export interface ExternalMediaState {
  active: boolean;
  sourceApp: string;
  title: string;
  artist: string;
  album: string;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
}

export type PrimarySourceId = 'netease' | 'qq' | 'local' | 'apple';

export interface VisibleSources {
  netease: boolean;
  qq: boolean;
  apple: boolean;
  lx: boolean;
  cloud?: boolean;
}

export interface CloudServerInfo {
  id: string;
  name: string;
  type: 'subsonic' | 'webdav';
  url: string;
  username: string;
  hasPassword: boolean;
  rootPath: string;
  createdAt: number;
}

export interface SmartPlaylistRule {
  id: string;
  name: string;
  preset?: 'lossless' | 'forgotten' | 'topPlayed' | 'recentAdded' | 'custom';
  losslessOnly?: boolean;
  artistContains?: string;
  titleContains?: string;
  minPlayCount?: number;
  notPlayedDays?: number;
  minDurationSec?: number;
  sourceFilter?: 'all' | 'local' | 'liked';
  limit?: number;
}

export interface GlobalHotkeysConfig {
  enabled: boolean;
  togglePlay: string;
  previous: string;
  next: string;
  toggleLike: string;
  toggleLyrics: string;
  volumeUp: string;
  volumeDown: string;
  toggleMini: string;
}

export type DetailTarget =
  | { type: 'artist'; id?: string; name: string; coverUrl?: string; source: MusicSource }
  | {
      type: 'album';
      id?: string;
      name: string;
      artist?: string;
      coverUrl?: string;
      source: MusicSource;
    }
  | {
      type: 'playlist';
      id: string;
      name: string;
      coverUrl?: string;
      source: 'netease' | 'qq' | 'apple' | 'local';
    };

export interface PinnedPlaylist {
  id: string;
  name: string;
  coverUrl?: string;
  source: 'netease' | 'qq' | 'apple' | 'local';
}

export interface PlaybackMetaBadge {
  sourceName: string;
  badgeLabel: string;
  badgeTier: 'master' | 'hires' | 'sq' | 'hq' | 'std';
  detailText: string;
  level?: string;
  activeEngine: 'local' | 'netease' | 'qq' | 'lx' | 'apple' | 'cloud';
  lxSourceId?: string;
  lxPlatform?: string;
}

export interface LyricCandidate {
  id: string;
  title: string;
  artist: string;
  album: string;
  sourceLabel: string;
  type: 'ttml' | 'local' | 'netease' | 'qq' | 'lrclib' | 'kugou';
  rawId?: string;
  localPath?: string;
  lrcText?: string;
}

export type PlayMode = 'sequence' | 'loop' | 'single' | 'shuffle';

export type BackdropMode = 'mica' | 'mica-alt' | 'acrylic' | 'none';

export type AccentColorMode = 'cover' | 'system' | 'custom';

export interface Track {
  id: string;
  rawId?: string;
  source: MusicSource;
  title: string;
  artist: string;
  artists?: Array<{ id?: string; name: string }>;
  album: string;
  albumId?: string;
  disc?: string;
  trackNo?: number;
  durationMs: number;
  /** High-resolution remote URL or converted asset URL */
  coverUrl: string;
  /** Original local cover file path (used directly by Rust SMTC for lossless HD art) */
  localCoverPath?: string;
  /** Local audio file path (when source === 'local') */
  localPath?: string;
  /** Audio quality / format badge, e.g. FLAC, HI-RES, 320K, Lossless */
  format?: string;
  bitrateKbps?: number;
  sampleRateHz?: number;
  bitDepth?: number;
  lossless?: boolean;
  /** Optional platform code for LX source resolution (wy / tx / kw / kg / mg) */
  lxPlatform?: string;
  /** Direct playable URL if already resolved */
  audioUrl?: string;
  /** CUE sheet virtual track range (ms) */
  cueStartMs?: number;
  cueEndMs?: number;
  cueSheetPath?: string;
  /** Apple Music preview or catalog ID */
  libraryId?: string;
  fee?: number;
  /** Cloud / NAS server metadata when source === 'cloud' */
  cloudServerId?: string;
  cloudServerName?: string;
}

export interface NeteaseProfile {
  userId: number;
  nickname: string;
  avatarUrl: string;
  signature: string;
  vipType: number;
}

export interface QqProfile {
  uin: string;
  nickname: string;
  avatarUrl: string;
  isVip?: boolean;
}

export interface PlaylistSummary {
  id: string;
  name: string;
  coverUrl: string;
  description?: string;
  playCount?: number;
  trackCount?: number;
  creator?: string;
  creatorAvatar?: string;
  tags?: string[];
  subscribedCount?: number;
  updateTime?: number;
  commentCount?: number;
  source: 'netease' | 'qq' | 'apple';
}

export interface CrossPlaylist {
  id: string;
  name: string;
  tracks: Track[];
  coverUrl?: string;
  description?: string;
  sourcePlatform?: string;
  sourceUrl?: string;
  updatedAt?: number;
}

export interface LxSourceInfo {
  id: string;
  name: string;
  description: string;
  version: string;
  author: string;
  homepage?: string;
  status: 'loading' | 'ready' | 'error';
  error?: string | null;
  sources: Record<
    string,
    {
      name?: string;
      type?: string;
      actions?: string[];
      qualitys?: string[];
    }
  >;
}

export interface AppleMusicStatus {
  bridgeConnected: boolean;
  authorized: boolean;
  isPlaying: boolean;
  currentTimeMs: number;
  durationMs: number;
  nowPlaying: {
    id: string;
    title: string;
    artist: string;
    album: string;
    durationMs: number;
    coverUrl: string;
  } | null;
  hasDeveloperToken: boolean;
  hasUserToken: boolean;
  storefront: string;
  hasManualConfig: boolean;
}

export interface SmtcStatus {
  enabled: boolean;
  lastCoverBytes: number;
  lastCoverSource: string;
}

export interface LyricBundle {
  ttml?: string;
  lrc?: string;
  yrc?: string;
  tlyric?: string;
  ytlrc?: string;
  romalrc?: string;
  yromalrc?: string;
}
