/**
 * Melo Pulse Component SDK TypeScript Definitions
 * Online Docs: https://wiki.wzy0v0.fun/
 * Repository: https://github.com/wzyzy0v0/Melo-Music
 * License: GNU AGPL-3.0
 */

export type MeloComponentCategory = 'lyrics' | 'ai' | 'audio' | 'integration' | 'other';

export type MeloComponentPermission =
  | 'playback:read'
  | 'playback:control'
  | 'queue:read'
  | 'queue:write'
  | 'library:read'
  | 'library:write'
  | 'lyrics:read'
  | 'lyrics:write'
  | 'audio:features'
  | 'audio:transition'
  | 'audio:dsp'
  | 'storage'
  | 'network:webhook'
  | 'network:fetch'
  | 'ui:commands'
  | 'ui:menus'
  | 'ui:customize';

export type MeloComponentEventName =
  | 'track:change'
  | 'playback:state'
  | 'time:tick'
  | 'queue:change'
  | 'lyric:line'
  | 'accent:change'
  | 'like:change'
  | 'volume:change'
  | 'theme:change';

export interface MeloSettingSchema {
  key: string;
  title: string;
  type: 'string' | 'number' | 'boolean' | 'select';
  default?: string | number | boolean;
  description?: string;
  options?: string[];
  secret?: boolean;
}

export interface MeloCommandSchema {
  id: string;
  title: string;
  description?: string;
}

export interface MeloWebhookRule {
  event: MeloComponentEventName;
  url: string;
  headers?: Record<string, string>;
  throttleMs?: number;
}

export interface MeloComponentManifest {
  sdk: 'pulse';
  id: string;
  name: string;
  version?: string;
  author?: string;
  category?: MeloComponentCategory;
  description?: string;
  sizeLabel?: string;
  minAppVersion?: string;
  permissions?: MeloComponentPermission[];
  allowedDomains?: string[];
  homepage?: string;
  contributes?: {
    settings?: MeloSettingSchema[];
    commands?: MeloCommandSchema[];
  };
  webhooks?: MeloWebhookRule[];
  entryScript?: string;
}

export interface MeloDisposable {
  dispose(): void;
}

export interface MeloTrackSnapshot {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  coverUrl?: string;
  source: string;
}

export interface MeloPlaybackSnapshot {
  track: MeloTrackSnapshot | null;
  isPlaying: boolean;
  currentTimeMs: number;
  durationMs: number;
  volume: number;
  playMode: string;
  playbackRate: number;
}

export interface MeloPlaylistSnapshot {
  id: string;
  name: string;
  source: string;
  trackCount: number;
  coverUrl?: string;
}

export interface MeloLyricLineSnapshot {
  startTimeMs: number;
  text: string;
  translation?: string;
}

export interface MeloEngineStatusSnapshot {
  sampleRateHz: number;
  sourceSampleRateHz: number;
  channels: number;
  mode: string;
  deviceName: string;
}

export interface MeloTransitionConfig {
  mode: 'off' | 'crossfade' | 'smart';
  flowMixProfile: 'lite' | 'pro' | 'ultra';
  crossfadeSeconds: number;
  expressive: boolean;
}

export interface MeloSmartShuffleDimsSnapshot {
  familiarity: number;
  styleJump: number;
}

export interface MeloThemeSnapshot {
  darkMode: boolean;
  accentHex: string;
  backdrop: string;
}

export interface MeloThemePatch {
  darkMode?: boolean;
  accentColorMode?: 'cover' | 'system' | 'custom';
  customAccentColor?: string;
  backdrop?: 'mica' | 'mica-alt' | 'acrylic' | 'none';
}

export interface MeloTrackMenuItemDef {
  id: string;
  label: string;
  onClick(track: MeloTrackSnapshot): void | Promise<void>;
}

export interface MeloPluginContext {
  readonly sdk: string;
  readonly manifest: Readonly<MeloComponentManifest>;
  readonly subscriptions: MeloDisposable[];
  readonly settings: {
    get<T = string | number | boolean>(key: string): T | undefined;
    getAll(): Record<string, string | number | boolean>;
    onChange(handler: (values: Record<string, string | number | boolean>) => void): MeloDisposable;
  };
  readonly storage?: {
    get<T = unknown>(key: string): T | undefined;
    set(key: string, value: unknown): void;
    remove(key: string): void;
    clear(): void;
  };
  readonly playback?: {
    getState?(): MeloPlaybackSnapshot;
    play?(): void;
    pause?(): void;
    togglePlay?(): void;
    next?(): void;
    previous?(): void;
    seek?(ms: number): void;
    setVolume?(vol: number): void;
    setPlayMode?(mode: 'sequence' | 'loop' | 'single' | 'shuffle'): void;
    setRate?(rate: number, preservePitch?: boolean): void;
    setSleepTimer?(minutes: number | null): void;
  };
  readonly queue?: {
    getQueue?(): MeloTrackSnapshot[];
    playIndex?(index: number): void;
    removeAt?(index: number): void;
    reorder?(fromIndex: number, toIndex: number): void;
    optimizeFlowRank?(): Promise<void>;
  };
  readonly library?: {
    getLocalTracks?(): MeloTrackSnapshot[];
    getPlaylists?(): MeloPlaylistSnapshot[];
    getRecentTracks?(): MeloTrackSnapshot[];
    isLiked?(trackId: string): boolean;
    getListeningStats?(): { totalPlays: number; totalSec: number };
    toggleLike?(trackId?: string): void;
  };
  readonly lyrics?: {
    getCurrentLine?(): MeloLyricLineSnapshot | null;
    getLines?(): MeloLyricLineSnapshot[];
    getOffset?(trackId: string): number;
    setOffset?(trackId: string, offsetMs: number): void;
  };
  readonly audio?: {
    getSpectrum?(): number[];
    getAccentColor?(): string;
    getEngineStatus?(): MeloEngineStatusSnapshot | null;
    getTransition?(): MeloTransitionConfig;
    getSmartShuffleDims?(): MeloSmartShuffleDimsSnapshot;
    setEq?(enabled: boolean, gains: number[]): void;
    setCrossfeed?(mode: 'off' | 'gentle' | 'standard' | 'spatial'): void;
    setTransition?(patch: Partial<MeloTransitionConfig>): void;
    setSmartShuffleDims?(patch: Partial<MeloSmartShuffleDimsSnapshot>): void;
  };
  readonly network?: {
    fetch(url: string, init?: RequestInit): Promise<Response>;
  };
  readonly ui?: {
    getTheme(): MeloThemeSnapshot;
    showToast?(message: string): void;
    navigate?(tab: string): void;
    registerCommand?(commandId: string, handler: () => void | Promise<void>): MeloDisposable;
    registerTrackMenuItem?(item: MeloTrackMenuItemDef): MeloDisposable;
    setTheme?(patch: MeloThemePatch): void;
    setCssVars?(vars: Record<string, string>): MeloDisposable;
  };
  on(event: MeloComponentEventName, handler: (payload: unknown) => void): MeloDisposable;
}

export interface MeloComponentExports {
  activate?(ctx: MeloPluginContext): void | (() => void);
  deactivate?(): void;
}
