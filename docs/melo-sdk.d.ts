/**
 * Melo Pulse Component SDK TypeScript Definitions
 * Repository: https://github.com/wzyzy0v0/Melo-Music
 * License: GNU AGPL-3.0
 */

export type MeloComponentCategory = 'lyrics' | 'ai' | 'audio' | 'integration' | 'other';

export type MeloComponentPermission =
  | 'playback:read'
  | 'playback:control'
  | 'queue:read'
  | 'queue:write'
  | 'lyrics:read'
  | 'audio:features'
  | 'storage'
  | 'network:webhook'
  | 'ui:commands';

export type MeloComponentEventName =
  | 'track:change'
  | 'playback:state'
  | 'lyric:line'
  | 'accent:change';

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
  /** Supports http://, https://, or {{settings.key}} template */
  url: string;
  headers?: Record<string, string>;
  /** Minimum interval between pushes in ms (default 500, range 100..60000) */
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

export interface MeloPlaybackSnapshot {
  track: {
    id: string;
    title: string;
    artist: string;
    album: string;
    durationMs: number;
    coverUrl?: string;
    source: string;
  } | null;
  isPlaying: boolean;
  currentTimeMs: number;
  durationMs: number;
  volume: number;
  playMode: string;
}

export interface MeloLyricLineSnapshot {
  startTimeMs: number;
  text: string;
  translation?: string;
}

export interface MeloPluginContext {
  readonly apiVersion: number;
  readonly manifest: Readonly<MeloComponentManifest>;
  readonly subscriptions: MeloDisposable[];
  readonly settings: {
    get<T = string | number | boolean>(key: string): T | undefined;
    getAll(): Record<string, string | number | boolean>;
    onChange(handler: (values: Record<string, string | number | boolean>) => void): MeloDisposable;
  };
  /** Available when `storage` permission is declared */
  readonly storage?: {
    get<T = unknown>(key: string): T | undefined;
    set(key: string, value: unknown): void;
    remove(key: string): void;
    clear(): void;
  };
  /** Available when `playback:read` or `playback:control` permission is declared */
  readonly playback?: {
    getState?(): MeloPlaybackSnapshot;
    play?(): void;
    pause?(): void;
    togglePlay?(): void;
    next?(): void;
    previous?(): void;
    seek?(ms: number): void;
    setVolume?(vol: number): void;
  };
  /** Available when `queue:read` permission is declared */
  readonly queue?: {
    getQueue?(): MeloPlaybackSnapshot['track'][];
  };
  /** Available when `lyrics:read` permission is declared */
  readonly lyrics?: {
    getCurrentLine(): MeloLyricLineSnapshot | null;
    getLines(): MeloLyricLineSnapshot[];
  };
  /** Available when `audio:features` permission is declared */
  readonly audio?: {
    getSpectrum(): number[];
    getAccentColor(): string;
  };
  /** Available when `ui:commands` permission is declared */
  readonly ui?: {
    showToast(message: string): void;
    registerCommand(commandId: string, handler: () => void | Promise<void>): MeloDisposable;
  };
  on(event: MeloComponentEventName, handler: (payload: unknown) => void): MeloDisposable;
}

export interface MeloComponentExports {
  activate?(ctx: MeloPluginContext): void | (() => void);
  deactivate?(): void;
}
