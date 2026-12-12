export type MusicSource = 'local' | 'netease' | 'apple' | 'lx';

export type NavTab =
  | 'home'
  | 'local'
  | 'netease'
  | 'apple'
  | 'lx'
  | 'search'
  | 'detail'
  | 'settings';

export type DetailTarget =
  | { type: 'artist'; id?: string; name: string; source: MusicSource }
  | { type: 'album'; id?: string; name: string; artist?: string; source: MusicSource }
  | {
      type: 'playlist';
      id: string;
      name: string;
      coverUrl?: string;
      source: 'netease' | 'apple' | 'local';
    };

export interface PinnedPlaylist {
  id: string;
  name: string;
  coverUrl?: string;
  source: 'netease' | 'apple' | 'local';
}

export interface PlaybackMetaBadge {
  sourceName: string;
  badgeLabel: string;
  badgeTier: 'master' | 'hires' | 'sq' | 'hq' | 'std';
  detailText: string;
  level?: string;
  activeEngine: 'local' | 'netease' | 'lx' | 'apple';
  lxSourceId?: string;
  lxPlatform?: string;
}

export interface LyricCandidate {
  id: string;
  title: string;
  artist: string;
  album: string;
  sourceLabel: string;
  type: 'local' | 'netease';
  rawId?: string;
  localPath?: string;
}

export type PlayMode = 'sequence' | 'loop' | 'single' | 'shuffle';

export type BackdropMode = 'mica' | 'mica-alt' | 'acrylic' | 'none';

export interface Track {
  id: string;
  rawId?: string;
  source: MusicSource;
  title: string;
  artist: string;
  artists?: Array<{ id?: string; name: string }>;
  album: string;
  albumId?: string;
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
  /** Apple Music preview or catalog ID */
  libraryId?: string;
  fee?: number;
}

export interface NeteaseProfile {
  userId: number;
  nickname: string;
  avatarUrl: string;
  signature: string;
  vipType: number;
}

export interface PlaylistSummary {
  id: string;
  name: string;
  coverUrl: string;
  description?: string;
  playCount?: number;
  trackCount?: number;
  creator?: string;
  source: 'netease' | 'apple';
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
  lrc?: string;
  yrc?: string;
  tlyric?: string;
  ytlrc?: string;
  romalrc?: string;
  yromalrc?: string;
}
