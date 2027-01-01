/**
 * Melo Pulse Component Runtime
 * ----------------------------
 * Manages lifecycle, permission-scoped API contexts, Disposable cleanup,
 * command palette & track context menu contributions, domain-allowlisted fetch,
 * and throttled zero-code Webhooks for enabled external components.
 */

import {
  getComponentSettings,
  loadExternalComponents,
  type InstalledExternalComponent,
  type MeloComponentEventName,
  type MeloComponentManifest,
  type MeloComponentPermission,
} from './componentRegistry';

export interface MeloDisposable {
  dispose: () => void;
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

export interface MeloThemeSnapshot {
  darkMode: boolean;
  accentHex: string;
  backdrop: string;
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

export interface MeloThemePatch {
  darkMode?: boolean;
  accentColorMode?: 'cover' | 'system' | 'custom';
  customAccentColor?: string;
  backdrop?: 'mica' | 'mica-alt' | 'acrylic' | 'none';
}

export interface MeloTrackMenuItemDef {
  id: string;
  label: string;
  onClick: (track: MeloTrackSnapshot) => void | Promise<void>;
}

export interface RegisteredTrackMenuItem {
  componentId: string;
  componentName: string;
  itemId: string;
  label: string;
}

export interface MeloHostAdapter {
  // Playback
  getPlaybackState: () => MeloPlaybackSnapshot;
  play: () => void;
  pause: () => void;
  togglePlay: () => void;
  next: () => void;
  previous: () => void;
  seek: (ms: number) => void;
  setVolume: (vol: number) => void;
  setPlayMode: (mode: 'sequence' | 'loop' | 'single' | 'shuffle') => void;
  setPlaybackRate: (rate: number, preservePitch?: boolean) => void;
  setSleepTimer: (minutes: number | null) => void;

  // Queue
  getQueue: () => MeloTrackSnapshot[];
  playQueueIndex: (index: number) => void;
  removeQueueAt: (index: number) => void;
  reorderQueue: (fromIndex: number, toIndex: number) => void;
  optimizeQueueFlowRank: () => Promise<void>;

  // Library & Stats
  getLocalTracks: () => MeloTrackSnapshot[];
  getPlaylists: () => MeloPlaylistSnapshot[];
  getRecentTracks: () => MeloTrackSnapshot[];
  isLiked: (trackId: string) => boolean;
  toggleLike: (trackId?: string) => void;
  getListeningStats: () => { totalPlays: number; totalSec: number };

  // Lyrics
  getCurrentLyricLine: () => MeloLyricLineSnapshot | null;
  getLyrics: () => MeloLyricLineSnapshot[];
  getLyricOffset: (trackId: string) => number;
  setLyricOffset: (trackId: string, offsetMs: number) => void;

  // Audio & DSP
  getSpectrum: () => number[];
  getAccentColor: () => string;
  getEngineStatus: () => MeloEngineStatusSnapshot | null;
  setEq: (enabled: boolean, gains: number[]) => void;
  setCrossfeed: (mode: 'off' | 'gentle' | 'standard' | 'spatial') => void;
  getTransition: () => MeloTransitionConfig;
  setTransition: (patch: Partial<MeloTransitionConfig>) => void;
  getSmartShuffleDims: () => MeloSmartShuffleDimsSnapshot;
  setSmartShuffleDims: (patch: Partial<MeloSmartShuffleDimsSnapshot>) => void;

  // UI
  getTheme: () => MeloThemeSnapshot;
  setTheme: (patch: MeloThemePatch) => void;
  navigate: (tab: string) => void;
  showToast: (message: string) => void;
}

export interface MeloPluginContext {
  readonly sdk: string;
  readonly manifest: Readonly<MeloComponentManifest>;
  readonly subscriptions: MeloDisposable[];
  readonly settings: {
    get: <T = string | number | boolean>(key: string) => T | undefined;
    getAll: () => Record<string, string | number | boolean>;
    onChange: (
      handler: (values: Record<string, string | number | boolean>) => void
    ) => MeloDisposable;
  };
  readonly storage?: {
    get: <T = unknown>(key: string) => T | undefined;
    set: (key: string, value: unknown) => void;
    remove: (key: string) => void;
    clear: () => void;
  };
  readonly playback?: {
    getState?: () => MeloPlaybackSnapshot;
    play?: () => void;
    pause?: () => void;
    togglePlay?: () => void;
    next?: () => void;
    previous?: () => void;
    seek?: (ms: number) => void;
    setVolume?: (vol: number) => void;
    setPlayMode?: (mode: 'sequence' | 'loop' | 'single' | 'shuffle') => void;
    setRate?: (rate: number, preservePitch?: boolean) => void;
    setSleepTimer?: (minutes: number | null) => void;
  };
  readonly queue?: {
    getQueue?: () => MeloTrackSnapshot[];
    playIndex?: (index: number) => void;
    removeAt?: (index: number) => void;
    reorder?: (fromIndex: number, toIndex: number) => void;
    optimizeFlowRank?: () => Promise<void>;
  };
  readonly library?: {
    getLocalTracks?: () => MeloTrackSnapshot[];
    getPlaylists?: () => MeloPlaylistSnapshot[];
    getRecentTracks?: () => MeloTrackSnapshot[];
    isLiked?: (trackId: string) => boolean;
    getListeningStats?: () => { totalPlays: number; totalSec: number };
    toggleLike?: (trackId?: string) => void;
  };
  readonly lyrics?: {
    getCurrentLine?: () => MeloLyricLineSnapshot | null;
    getLines?: () => MeloLyricLineSnapshot[];
    getOffset?: (trackId: string) => number;
    setOffset?: (trackId: string, offsetMs: number) => void;
  };
  readonly audio?: {
    getSpectrum?: () => number[];
    getAccentColor?: () => string;
    getEngineStatus?: () => MeloEngineStatusSnapshot | null;
    getTransition?: () => MeloTransitionConfig;
    getSmartShuffleDims?: () => MeloSmartShuffleDimsSnapshot;
    setEq?: (enabled: boolean, gains: number[]) => void;
    setCrossfeed?: (mode: 'off' | 'gentle' | 'standard' | 'spatial') => void;
    setTransition?: (patch: Partial<MeloTransitionConfig>) => void;
    setSmartShuffleDims?: (patch: Partial<MeloSmartShuffleDimsSnapshot>) => void;
  };
  readonly network?: {
    fetch: (url: string, init?: RequestInit) => Promise<Response>;
  };
  readonly ui?: {
    getTheme: () => MeloThemeSnapshot;
    showToast?: (message: string) => void;
    navigate?: (tab: string) => void;
    registerCommand?: (commandId: string, handler: () => void | Promise<void>) => MeloDisposable;
    registerTrackMenuItem?: (item: MeloTrackMenuItemDef) => MeloDisposable;
    setTheme?: (patch: MeloThemePatch) => void;
    setCssVars?: (vars: Record<string, string>) => MeloDisposable;
  };
  readonly on: (
    event: MeloComponentEventName,
    handler: (payload: unknown) => void
  ) => MeloDisposable;
}

export interface RegisteredComponentCommand {
  componentId: string;
  componentName: string;
  commandId: string;
  title: string;
  description?: string;
}

export interface ComponentRuntimeStatus {
  componentId: string;
  active: boolean;
  error?: string;
  commandCount: number;
  menuCount: number;
  webhookCount: number;
}

interface ActiveInstance {
  manifest: InstalledExternalComponent;
  disposables: MeloDisposable[];
  deactivateFn?: () => void;
  settingsListeners: Set<(values: Record<string, string | number | boolean>) => void>;
  eventListeners: Map<MeloComponentEventName, Set<(payload: unknown) => void>>;
  commands: Map<string, () => void | Promise<void>>;
  trackMenuItems: Map<string, MeloTrackMenuItemDef>;
  lastWebhookAt: Map<number, number>;
  fetchTimestamps: number[];
  error?: string;
}

const DEFAULT_HOST: MeloHostAdapter = {
  getPlaybackState: () => ({
    track: null,
    isPlaying: false,
    currentTimeMs: 0,
    durationMs: 0,
    volume: 1,
    playMode: 'sequence',
    playbackRate: 1,
  }),
  play: () => {},
  pause: () => {},
  togglePlay: () => {},
  next: () => {},
  previous: () => {},
  seek: () => {},
  setVolume: () => {},
  setPlayMode: () => {},
  setPlaybackRate: () => {},
  setSleepTimer: () => {},
  getQueue: () => [],
  playQueueIndex: () => {},
  removeQueueAt: () => {},
  reorderQueue: () => {},
  optimizeQueueFlowRank: async () => {},
  getLocalTracks: () => [],
  getPlaylists: () => [],
  getRecentTracks: () => [],
  isLiked: () => false,
  toggleLike: () => {},
  getListeningStats: () => ({ totalPlays: 0, totalSec: 0 }),
  getCurrentLyricLine: () => null,
  getLyrics: () => [],
  getLyricOffset: () => 0,
  setLyricOffset: () => {},
  getSpectrum: () => [],
  getAccentColor: () => '#0067C0',
  getEngineStatus: () => null,
  setEq: () => {},
  setCrossfeed: () => {},
  getTransition: () => ({
    mode: 'smart',
    flowMixProfile: 'lite',
    crossfadeSeconds: 5,
    expressive: false,
  }),
  setTransition: () => {},
  getSmartShuffleDims: () => ({ familiarity: 0, styleJump: 0 }),
  setSmartShuffleDims: () => {},
  getTheme: () => ({ darkMode: true, accentHex: '#0067C0', backdrop: 'mica' }),
  setTheme: () => {},
  navigate: () => {},
  showToast: () => {},
};

function interpolateTemplate(
  raw: string,
  settings: Record<string, string | number | boolean>
): string {
  return raw.replace(/\{\{settings\.([a-z0-9_.-]+)\}\}/gi, (_, key) =>
    String(settings[key] ?? '')
  );
}

export const MAX_FETCH_PER_MINUTE = 20;
export const MAX_FETCH_REQUEST_BYTES = 256 * 1024; // 256 KB
export const MAX_FETCH_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MB

const ALLOWED_CSS_VAR_PREFIXES = [
  '--accent',
  '--bg',
  '--surface',
  '--text',
  '--border',
  '--radius',
  '--font',
  '--win-',
  '--melo-',
];

function isSafeCssVarName(key: string): boolean {
  if (!/^--[a-z0-9-]+$/i.test(key)) return false;
  const lower = key.toLowerCase();
  return ALLOWED_CSS_VAR_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

function isSafeCssVarValue(val: string): boolean {
  if (!val || val.length > 160) return false;
  if (/[;{}<>]/.test(val)) return false;
  if (/url\s*\(|@import|expression\s*\(|javascript:/i.test(val)) return false;
  return true;
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
}

function isDomainAllowed(urlStr: string, allowlist?: string[]): boolean {
  if (!allowlist || allowlist.length === 0) return false;
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname))) {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const hostPort = parsed.host.toLowerCase();
  for (const rawRule of allowlist) {
    const rule = rawRule.trim().toLowerCase();
    if (!rule) continue;
    if (rule === host || rule === hostPort) return true;
    if (rule.startsWith('*.')) {
      const suffix = rule.slice(1); // ".example.com"
      if (host.endsWith(suffix) && host.length > suffix.length) return true;
    }
  }
  return false;
}

function estimateBodyBytes(body: BodyInit | null | undefined): number {
  if (!body) return 0;
  if (typeof body === 'string') return new TextEncoder().encode(body).byteLength;
  if (body instanceof ArrayBuffer) return body.byteLength;
  if (ArrayBuffer.isView(body)) return body.byteLength;
  if (typeof Blob !== 'undefined' && body instanceof Blob) return body.size;
  if (body instanceof URLSearchParams) return new TextEncoder().encode(body.toString()).byteLength;
  return 0;
}

async function guardResponseSize(res: Response, maxBytes: number): Promise<Response> {
  const lenHeader = res.headers?.get?.('content-length');
  if (lenHeader) {
    const declared = Number(lenHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      try {
        await res.body?.cancel();
      } catch {}
      throw new Error(`响应体超过上限（${Math.round(maxBytes / 1024)} KB）`);
    }
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    return res;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {}
        throw new Error(`响应体超过上限（${Math.round(maxBytes / 1024)} KB）`);
      }
      chunks.push(value);
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Response(merged, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}

function readKvStore(componentId: string): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(`melo_ext_kv:${componentId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeKvStore(componentId: string, data: Record<string, unknown>): void {
  try {
    localStorage.setItem(`melo_ext_kv:${componentId}`, JSON.stringify(data));
  } catch {}
}

type EntryRunner = (
  ctx: MeloPluginContext,
  exportsObj: {
    activate?: (c: MeloPluginContext) => void | (() => void);
    deactivate?: () => void;
  }
) => unknown;

async function loadEntryRunner(entryScript: string): Promise<EntryRunner> {
  const moduleSource = `export default function __meloEntry(ctx, exports) {\n"use strict";\n${entryScript}\n}\n`;
  // Browser / Tauri WebView2 path: Blob URL + dynamic import (CSP script-src 'self' blob:, no unsafe-eval)
  if (
    typeof window !== 'undefined' &&
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    const blob = new Blob([moduleSource], { type: 'text/javascript;charset=utf-8' });
    const blobUrl = URL.createObjectURL(blob);
    try {
      const mod = await import(/* @vite-ignore */ blobUrl);
      if (typeof mod?.default !== 'function') {
        throw new Error('组件入口模块加载失败');
      }
      return mod.default as EntryRunner;
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }
  // Node / test runner fallback: data: ESM URL (still zero eval / new Function)
  const encoded =
    typeof Buffer !== 'undefined'
      ? Buffer.from(moduleSource, 'utf8').toString('base64')
      : btoa(unescape(encodeURIComponent(moduleSource)));
  const mod = await import(/* @vite-ignore */ `data:text/javascript;base64,${encoded}`);
  if (typeof mod?.default !== 'function') {
    throw new Error('组件入口模块加载失败');
  }
  return mod.default as EntryRunner;
}

export class MeloComponentRuntime {
  private host: MeloHostAdapter = DEFAULT_HOST;
  private active = new Map<string, ActiveInstance>();
  private statusListeners = new Set<() => void>();

  setHostAdapter(adapter: MeloHostAdapter): void {
    this.host = adapter;
  }

  subscribeStatus(cb: () => void): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }

  private notifyStatus(): void {
    for (const cb of this.statusListeners) {
      try {
        cb();
      } catch {}
    }
  }

  private hasPerm(comp: MeloComponentManifest, perm: MeloComponentPermission): boolean {
    return comp.permissions.includes(perm);
  }

  private requiredPermForEvent(event: MeloComponentEventName): MeloComponentPermission {
    switch (event) {
      case 'lyric:line':
        return 'lyrics:read';
      case 'accent:change':
        return 'audio:features';
      case 'queue:change':
        return 'queue:read';
      case 'like:change':
        return 'library:read';
      case 'theme:change':
        return 'ui:commands';
      default:
        return 'playback:read';
    }
  }

  private buildContext(inst: ActiveInstance): MeloPluginContext {
    const comp = inst.manifest;
    const registerDisposable = (dispose: () => void): MeloDisposable => {
      const d: MeloDisposable = { dispose };
      inst.disposables.push(d);
      return d;
    };

    const ctx: MeloPluginContext = {
      sdk: comp.sdk || 'pulse',
      manifest: Object.freeze({ ...comp }),
      subscriptions: inst.disposables,
      settings: {
        get: <T = string | number | boolean>(key: string) =>
          getComponentSettings(comp.id, comp.contributes?.settings)[key] as T | undefined,
        getAll: () => getComponentSettings(comp.id, comp.contributes?.settings),
        onChange: (handler) => {
          inst.settingsListeners.add(handler);
          return registerDisposable(() => inst.settingsListeners.delete(handler));
        },
      },
      on: (event, handler) => {
        const required = this.requiredPermForEvent(event);
        if (!this.hasPerm(comp, required)) {
          throw new Error(`组件 ${comp.id} 缺少权限 ${required}，无法订阅事件 ${event}`);
        }
        let set = inst.eventListeners.get(event);
        if (!set) {
          set = new Set();
          inst.eventListeners.set(event, set);
        }
        set.add(handler);
        return registerDisposable(() => set?.delete(handler));
      },
    };

    if (this.hasPerm(comp, 'storage')) {
      Object.assign(ctx, {
        storage: {
          get: <T = unknown>(key: string) => readKvStore(comp.id)[key] as T | undefined,
          set: (key: string, value: unknown) => {
            const data = readKvStore(comp.id);
            data[key] = value;
            writeKvStore(comp.id, data);
          },
          remove: (key: string) => {
            const data = readKvStore(comp.id);
            delete data[key];
            writeKvStore(comp.id, data);
          },
          clear: () => writeKvStore(comp.id, {}),
        },
      });
    }

    const canReadPlayback = this.hasPerm(comp, 'playback:read');
    const canControlPlayback = this.hasPerm(comp, 'playback:control');
    if (canReadPlayback || canControlPlayback) {
      Object.assign(ctx, {
        playback: {
          ...(canReadPlayback ? { getState: () => this.host.getPlaybackState() } : {}),
          ...(canControlPlayback
            ? {
                play: () => this.host.play(),
                pause: () => this.host.pause(),
                togglePlay: () => this.host.togglePlay(),
                next: () => this.host.next(),
                previous: () => this.host.previous(),
                seek: (ms: number) => this.host.seek(ms),
                setVolume: (vol: number) => this.host.setVolume(Math.max(0, Math.min(1, vol))),
                setPlayMode: (mode: 'sequence' | 'loop' | 'single' | 'shuffle') =>
                  this.host.setPlayMode(mode),
                setRate: (rate: number, preservePitch?: boolean) =>
                  this.host.setPlaybackRate(Math.max(0.5, Math.min(2, rate)), preservePitch),
                setSleepTimer: (minutes: number | null) => this.host.setSleepTimer(minutes),
              }
            : {}),
        },
      });
    }

    const canReadQueue = this.hasPerm(comp, 'queue:read');
    const canWriteQueue = this.hasPerm(comp, 'queue:write');
    if (canReadQueue || canWriteQueue) {
      Object.assign(ctx, {
        queue: {
          ...(canReadQueue ? { getQueue: () => this.host.getQueue() } : {}),
          ...(canWriteQueue
            ? {
                playIndex: (index: number) => this.host.playQueueIndex(index),
                removeAt: (index: number) => this.host.removeQueueAt(index),
                reorder: (fromIndex: number, toIndex: number) =>
                  this.host.reorderQueue(fromIndex, toIndex),
                optimizeFlowRank: () => this.host.optimizeQueueFlowRank(),
              }
            : {}),
        },
      });
    }

    const canReadLib = this.hasPerm(comp, 'library:read');
    const canWriteLib = this.hasPerm(comp, 'library:write');
    if (canReadLib || canWriteLib) {
      Object.assign(ctx, {
        library: {
          ...(canReadLib
            ? {
                getLocalTracks: () => this.host.getLocalTracks(),
                getPlaylists: () => this.host.getPlaylists(),
                getRecentTracks: () => this.host.getRecentTracks(),
                isLiked: (trackId: string) => this.host.isLiked(trackId),
                getListeningStats: () => this.host.getListeningStats(),
              }
            : {}),
          ...(canWriteLib
            ? {
                toggleLike: (trackId?: string) => this.host.toggleLike(trackId),
              }
            : {}),
        },
      });
    }

    const canReadLyrics = this.hasPerm(comp, 'lyrics:read');
    const canWriteLyrics = this.hasPerm(comp, 'lyrics:write');
    if (canReadLyrics || canWriteLyrics) {
      Object.assign(ctx, {
        lyrics: {
          ...(canReadLyrics
            ? {
                getCurrentLine: () => this.host.getCurrentLyricLine(),
                getLines: () => this.host.getLyrics(),
                getOffset: (trackId: string) => this.host.getLyricOffset(trackId),
              }
            : {}),
          ...(canWriteLyrics
            ? {
                setOffset: (trackId: string, offsetMs: number) =>
                  this.host.setLyricOffset(trackId, offsetMs),
              }
            : {}),
        },
      });
    }

    const canReadAudio = this.hasPerm(comp, 'audio:features');
    const canTransition = this.hasPerm(comp, 'audio:transition');
    const canWriteDsp = this.hasPerm(comp, 'audio:dsp');
    if (canReadAudio || canTransition || canWriteDsp) {
      Object.assign(ctx, {
        audio: {
          ...(canReadAudio
            ? {
                getSpectrum: () => this.host.getSpectrum(),
                getAccentColor: () => this.host.getAccentColor(),
                getEngineStatus: () => this.host.getEngineStatus(),
                getTransition: () => this.host.getTransition(),
                getSmartShuffleDims: () => this.host.getSmartShuffleDims(),
              }
            : {}),
          ...(canTransition
            ? {
                setTransition: (patch: Partial<MeloTransitionConfig>) =>
                  this.host.setTransition(patch),
                setSmartShuffleDims: (patch: Partial<MeloSmartShuffleDimsSnapshot>) =>
                  this.host.setSmartShuffleDims(patch),
              }
            : {}),
          ...(canWriteDsp
            ? {
                setEq: (enabled: boolean, gains: number[]) => this.host.setEq(enabled, gains),
                setCrossfeed: (mode: 'off' | 'gentle' | 'standard' | 'spatial') =>
                  this.host.setCrossfeed(mode),
              }
            : {}),
        },
      });
    }

    if (this.hasPerm(comp, 'network:fetch')) {
      Object.assign(ctx, {
        network: {
          fetch: async (url: string, init?: RequestInit) => {
            if (!isDomainAllowed(url, comp.allowedDomains)) {
              throw new Error(`域名未在组件 allowedDomains 白名单中或未使用 HTTPS：${url}`);
            }
            const now = Date.now();
            inst.fetchTimestamps = inst.fetchTimestamps.filter((ts) => now - ts < 60_000);
            if (inst.fetchTimestamps.length >= MAX_FETCH_PER_MINUTE) {
              throw new Error(`请求频率超限（每分钟最多 ${MAX_FETCH_PER_MINUTE} 次）`);
            }
            const reqBytes = estimateBodyBytes(init?.body);
            if (reqBytes > MAX_FETCH_REQUEST_BYTES) {
              throw new Error(`请求体超过上限（${Math.round(MAX_FETCH_REQUEST_BYTES / 1024)} KB）`);
            }
            inst.fetchTimestamps.push(now);
            const res = await fetch(url, init);
            return guardResponseSize(res, MAX_FETCH_RESPONSE_BYTES);
          },
        },
      });
    }

    const canCommands = this.hasPerm(comp, 'ui:commands');
    const canMenus = this.hasPerm(comp, 'ui:menus');
    const canCustomize = this.hasPerm(comp, 'ui:customize');
    if (canCommands || canMenus || canCustomize) {
      Object.assign(ctx, {
        ui: {
          getTheme: () => this.host.getTheme(),
          ...(canCommands
            ? {
                showToast: (message: string) =>
                  this.host.showToast(String(message).slice(0, 120)),
                navigate: (tab: string) => this.host.navigate(tab),
                registerCommand: (commandId: string, handler: () => void | Promise<void>) => {
                  inst.commands.set(commandId, handler);
                  this.notifyStatus();
                  return registerDisposable(() => {
                    inst.commands.delete(commandId);
                    this.notifyStatus();
                  });
                },
              }
            : {}),
          ...(canMenus
            ? {
                registerTrackMenuItem: (item: MeloTrackMenuItemDef) => {
                  const id = String(item.id || '').trim();
                  const label = String(item.label || '').trim().slice(0, 32);
                  if (!id || !label || typeof item.onClick !== 'function') {
                    throw new Error('菜单项需要合法的 id、label 与 onClick 回调');
                  }
                  inst.trackMenuItems.set(id, { id, label, onClick: item.onClick });
                  this.notifyStatus();
                  return registerDisposable(() => {
                    inst.trackMenuItems.delete(id);
                    this.notifyStatus();
                  });
                },
              }
            : {}),
          ...(canCustomize
            ? {
                setTheme: (patch: MeloThemePatch) => this.host.setTheme(patch),
                setCssVars: (vars: Record<string, string>) => {
                  const appliedKeys: Array<[string, string]> = [];
                  if (typeof document !== 'undefined') {
                    const root = document.documentElement;
                    for (const [k, rawVal] of Object.entries(vars)) {
                      const val = String(rawVal ?? '').trim();
                      if (!isSafeCssVarName(k) || !isSafeCssVarValue(val)) continue;
                      appliedKeys.push([k, root.style.getPropertyValue(k)]);
                      root.style.setProperty(k, val);
                    }
                  }
                  return registerDisposable(() => {
                    if (typeof document === 'undefined') return;
                    const root = document.documentElement;
                    for (const [k, prev] of appliedKeys) {
                      if (prev) root.style.setProperty(k, prev);
                      else root.style.removeProperty(k);
                    }
                  });
                },
              }
            : {}),
        },
      });
    }

    return ctx;
  }

  activateComponent(comp: InstalledExternalComponent): ComponentRuntimeStatus {
    void this.activateComponentAsync(comp);
    return this.getStatus(comp.id);
  }

  async activateComponentAsync(comp: InstalledExternalComponent): Promise<ComponentRuntimeStatus> {
    this.deactivateComponent(comp.id);
    const inst: ActiveInstance = {
      manifest: comp,
      disposables: [],
      settingsListeners: new Set(),
      eventListeners: new Map(),
      commands: new Map(),
      trackMenuItems: new Map(),
      lastWebhookAt: new Map(),
      fetchTimestamps: [],
    };
    this.active.set(comp.id, inst);

    if (comp.entryScript) {
      try {
        const runner = await loadEntryRunner(comp.entryScript);
        // Guard against deactivation/reload while async module import was in-flight
        if (this.active.get(comp.id) !== inst) {
          return this.getStatus(comp.id);
        }
        const ctx = this.buildContext(inst);
        const exportsObj: {
          activate?: (c: MeloPluginContext) => void | (() => void);
          deactivate?: () => void;
        } = {};
        const ret = runner(ctx, exportsObj);
        if (typeof exportsObj.activate === 'function') {
          const cleanup = await exportsObj.activate(ctx);
          if (this.active.get(comp.id) !== inst) {
            if (typeof cleanup === 'function') {
              try {
                cleanup();
              } catch {}
            }
            return this.getStatus(comp.id);
          }
          if (typeof cleanup === 'function') {
            inst.disposables.push({ dispose: cleanup });
          }
        } else if (typeof ret === 'function') {
          inst.disposables.push({ dispose: ret as () => void });
        }
        if (typeof exportsObj.deactivate === 'function') {
          inst.deactivateFn = exportsObj.deactivate;
        }
      } catch (err: any) {
        if (this.active.get(comp.id) === inst) {
          inst.error = err?.message || String(err);
        }
      }
    }

    this.notifyStatus();
    return this.getStatus(comp.id);
  }

  deactivateComponent(componentId: string): void {
    const inst = this.active.get(componentId);
    if (!inst) return;
    this.active.delete(componentId);
    try {
      inst.deactivateFn?.();
    } catch {}
    for (const d of inst.disposables.reverse()) {
      try {
        d.dispose();
      } catch {}
    }
    inst.disposables.length = 0;
    inst.eventListeners.clear();
    inst.settingsListeners.clear();
    inst.commands.clear();
    inst.trackMenuItems.clear();
    this.notifyStatus();
  }

  syncFromStorage(): void {
    const list = loadExternalComponents();
    const enabledMap = new Map<string, InstalledExternalComponent>();
    for (const c of list) {
      if (c.enabled) enabledMap.set(c.id, c);
    }
    for (const activeId of Array.from(this.active.keys())) {
      if (!enabledMap.has(activeId)) {
        this.deactivateComponent(activeId);
      }
    }
    for (const [id, comp] of enabledMap.entries()) {
      const existing = this.active.get(id);
      if (!existing || existing.manifest.installedAt !== comp.installedAt) {
        this.activateComponent(comp);
      }
    }
  }

  notifySettingsChanged(
    componentId: string,
    values: Record<string, string | number | boolean>
  ): void {
    const inst = this.active.get(componentId);
    if (!inst) return;
    for (const cb of inst.settingsListeners) {
      try {
        cb(values);
      } catch {}
    }
  }

  emitEvent(event: MeloComponentEventName, payload: unknown): void {
    const now = Date.now();
    for (const inst of this.active.values()) {
      const listeners = inst.eventListeners.get(event);
      if (listeners) {
        for (const fn of listeners) {
          try {
            fn(payload);
          } catch {}
        }
      }

      if (
        inst.manifest.webhooks &&
        inst.manifest.webhooks.length > 0 &&
        this.hasPerm(inst.manifest, 'network:webhook')
      ) {
        const settings = getComponentSettings(
          inst.manifest.id,
          inst.manifest.contributes?.settings
        );
        inst.manifest.webhooks.forEach((rule, idx) => {
          if (rule.event !== event) return;
          const lastAt = inst.lastWebhookAt.get(idx) ?? 0;
          const throttle = rule.throttleMs ?? 500;
          if (now - lastAt < throttle) return;
          const resolvedUrl = interpolateTemplate(rule.url, settings).trim();
          if (!/^https?:\/\//i.test(resolvedUrl)) return;
          inst.lastWebhookAt.set(idx, now);

          const headers: Record<string, string> = {
            'Content-Type': 'application/json',
          };
          if (rule.headers) {
            for (const [k, v] of Object.entries(rule.headers)) {
              headers[k] = interpolateTemplate(v, settings);
            }
          }
          if (typeof fetch === 'function') {
            fetch(resolvedUrl, {
              method: 'POST',
              headers,
              body: JSON.stringify({
                sdk: inst.manifest.sdk || 'pulse',
                componentId: inst.manifest.id,
                event,
                timestamp: now,
                payload,
              }),
            }).catch(() => {});
          }
        });
      }
    }
  }

  getRegisteredCommands(): RegisteredComponentCommand[] {
    const out: RegisteredComponentCommand[] = [];
    for (const inst of this.active.values()) {
      if (!this.hasPerm(inst.manifest, 'ui:commands')) continue;
      const schemaById = new Map(
        (inst.manifest.contributes?.commands || []).map((c) => [c.id, c])
      );
      for (const cmdId of inst.commands.keys()) {
        const meta = schemaById.get(cmdId);
        out.push({
          componentId: inst.manifest.id,
          componentName: inst.manifest.name,
          commandId: cmdId,
          title: meta?.title || cmdId,
          description: meta?.description,
        });
      }
    }
    return out;
  }

  async executeCommand(componentId: string, commandId: string): Promise<boolean> {
    const inst = this.active.get(componentId);
    const handler = inst?.commands.get(commandId);
    if (!handler) return false;
    await handler();
    return true;
  }

  getRegisteredTrackMenuItems(): RegisteredTrackMenuItem[] {
    const out: RegisteredTrackMenuItem[] = [];
    for (const inst of this.active.values()) {
      if (!this.hasPerm(inst.manifest, 'ui:menus')) continue;
      for (const item of inst.trackMenuItems.values()) {
        out.push({
          componentId: inst.manifest.id,
          componentName: inst.manifest.name,
          itemId: item.id,
          label: item.label,
        });
      }
    }
    return out;
  }

  async executeTrackMenuItem(
    componentId: string,
    itemId: string,
    track: MeloTrackSnapshot
  ): Promise<boolean> {
    const inst = this.active.get(componentId);
    const item = inst?.trackMenuItems.get(itemId);
    if (!item) return false;
    await item.onClick(track);
    return true;
  }

  getStatus(componentId: string): ComponentRuntimeStatus {
    const inst = this.active.get(componentId);
    if (!inst) {
      return {
        componentId,
        active: false,
        commandCount: 0,
        menuCount: 0,
        webhookCount: 0,
      };
    }
    return {
      componentId,
      active: true,
      error: inst.error,
      commandCount: inst.commands.size,
      menuCount: inst.trackMenuItems.size,
      webhookCount: inst.manifest.webhooks?.length ?? 0,
    };
  }
}

export const componentRuntime = new MeloComponentRuntime();
