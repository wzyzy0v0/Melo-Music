/**
 * Melo Component Runtime (SDK v2)
 * -------------------------------
 * Manages lifecycle, permission-scoped API contexts, Disposable cleanup,
 * command palette contributions, and throttled zero-code Webhooks for
 * enabled external components.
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

export interface MeloHostAdapter {
  getPlaybackState: () => MeloPlaybackSnapshot;
  play: () => void;
  pause: () => void;
  togglePlay: () => void;
  next: () => void;
  previous: () => void;
  seek: (ms: number) => void;
  setVolume: (vol: number) => void;
  getQueue: () => MeloPlaybackSnapshot['track'][];
  getCurrentLyricLine: () => MeloLyricLineSnapshot | null;
  getLyrics: () => MeloLyricLineSnapshot[];
  getSpectrum: () => number[];
  getAccentColor: () => string;
  showToast: (message: string) => void;
}

export interface MeloPluginContext {
  readonly apiVersion: number;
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
  };
  readonly queue?: {
    getQueue?: () => MeloPlaybackSnapshot['track'][];
  };
  readonly lyrics?: {
    getCurrentLine: () => MeloLyricLineSnapshot | null;
    getLines: () => MeloLyricLineSnapshot[];
  };
  readonly audio?: {
    getSpectrum: () => number[];
    getAccentColor: () => string;
  };
  readonly ui?: {
    showToast: (message: string) => void;
    registerCommand: (commandId: string, handler: () => void | Promise<void>) => MeloDisposable;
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
  webhookCount: number;
}

interface ActiveInstance {
  manifest: InstalledExternalComponent;
  disposables: MeloDisposable[];
  deactivateFn?: () => void;
  settingsListeners: Set<(values: Record<string, string | number | boolean>) => void>;
  eventListeners: Map<MeloComponentEventName, Set<(payload: unknown) => void>>;
  commands: Map<string, () => void | Promise<void>>;
  lastWebhookAt: Map<number, number>;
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
  }),
  play: () => {},
  pause: () => {},
  togglePlay: () => {},
  next: () => {},
  previous: () => {},
  seek: () => {},
  setVolume: () => {},
  getQueue: () => [],
  getCurrentLyricLine: () => null,
  getLyrics: () => [],
  getSpectrum: () => [],
  getAccentColor: () => '#0067C0',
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

  private buildContext(inst: ActiveInstance): MeloPluginContext {
    const comp = inst.manifest;
    const registerDisposable = (dispose: () => void): MeloDisposable => {
      const d: MeloDisposable = { dispose };
      inst.disposables.push(d);
      return d;
    };

    const ctx: MeloPluginContext = {
      apiVersion: comp.apiVersion,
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
        const required: MeloComponentPermission =
          event === 'lyric:line'
            ? 'lyrics:read'
            : event === 'accent:change'
            ? 'audio:features'
            : 'playback:read';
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
              }
            : {}),
        },
      });
    }

    if (this.hasPerm(comp, 'queue:read')) {
      Object.assign(ctx, {
        queue: {
          getQueue: () => this.host.getQueue(),
        },
      });
    }

    if (this.hasPerm(comp, 'lyrics:read')) {
      Object.assign(ctx, {
        lyrics: {
          getCurrentLine: () => this.host.getCurrentLyricLine(),
          getLines: () => this.host.getLyrics(),
        },
      });
    }

    if (this.hasPerm(comp, 'audio:features')) {
      Object.assign(ctx, {
        audio: {
          getSpectrum: () => this.host.getSpectrum(),
          getAccentColor: () => this.host.getAccentColor(),
        },
      });
    }

    if (this.hasPerm(comp, 'ui:commands')) {
      Object.assign(ctx, {
        ui: {
          showToast: (message: string) => this.host.showToast(String(message).slice(0, 120)),
          registerCommand: (commandId: string, handler: () => void | Promise<void>) => {
            inst.commands.set(commandId, handler);
            this.notifyStatus();
            return registerDisposable(() => {
              inst.commands.delete(commandId);
              this.notifyStatus();
            });
          },
        },
      });
    }

    return ctx;
  }

  activateComponent(comp: InstalledExternalComponent): ComponentRuntimeStatus {
    this.deactivateComponent(comp.id);
    const inst: ActiveInstance = {
      manifest: comp,
      disposables: [],
      settingsListeners: new Set(),
      eventListeners: new Map(),
      commands: new Map(),
      lastWebhookAt: new Map(),
    };
    this.active.set(comp.id, inst);

    if (comp.entryScript) {
      try {
        const ctx = this.buildContext(inst);
        const exportsObj: {
          activate?: (c: MeloPluginContext) => void | (() => void);
          deactivate?: () => void;
        } = {};
        const runner = new Function('ctx', 'exports', `"use strict";\n${comp.entryScript}`);
        const ret = runner(ctx, exportsObj);
        if (typeof exportsObj.activate === 'function') {
          const cleanup = exportsObj.activate(ctx);
          if (typeof cleanup === 'function') {
            inst.disposables.push({ dispose: cleanup });
          }
        } else if (typeof ret === 'function') {
          inst.disposables.push({ dispose: ret });
        }
        if (typeof exportsObj.deactivate === 'function') {
          inst.deactivateFn = exportsObj.deactivate;
        }
      } catch (err: any) {
        inst.error = err?.message || String(err);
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
      // 1. JS listeners
      const listeners = inst.eventListeners.get(event);
      if (listeners) {
        for (const fn of listeners) {
          try {
            fn(payload);
          } catch {}
        }
      }

      // 2. Zero-code Webhooks (requires network:webhook permission)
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

  getStatus(componentId: string): ComponentRuntimeStatus {
    const inst = this.active.get(componentId);
    if (!inst) {
      return {
        componentId,
        active: false,
        commandCount: 0,
        webhookCount: 0,
      };
    }
    return {
      componentId,
      active: true,
      error: inst.error,
      commandCount: inst.commands.size,
      webhookCount: inst.manifest.webhooks?.length ?? 0,
    };
  }
}

export const componentRuntime = new MeloComponentRuntime();
