import { listen } from '@tauri-apps/api/event';
import {
  cacheApi,
  clearSmtc,
  getSmtcStatus,
  isTauri,
  lastFmApi,
  listNativeAudioOutputDevices,
  neteaseApi,
  pruneCoverCache,
  setDesktopLyricsAccent,
  setDesktopLyricsCover,
  setDiscordRpcConfig,
  setExternalSmtcEnabled,
  setGlobalHotkeysNative,
  setMiniModeWindow,
  SIDECAR_BASE,
  syncDesktopLyricsClock,
  syncDesktopLyricsConfig,
  syncDesktopLyricsTimeline,
  syncSmtcMetadata,
  syncSmtcPlayback,
  toAssetUrl,
  updateDiscordRpcActivity,
  withSidecarToken,
  type SyncLyricLinePayload,
} from './api';
import {
  rustAudioBridge,
  type AudioClockEvent,
  type AudioEngineStatus,
  type AudioSourceSpec,
  type DspConfig,
  type EngineOutputMode,
  type MeloFluxPlanResult,
  type TrackAdvancedEvent,
  type TransitionPlan,
} from './audio/rustAudioBridge';
import {
  buildQualityMeta,
  resolveNextTrackForPreload,
  resolveTrackSource,
  type ResolveContext,
} from './audio/trackResolver';
import {
  applyLyricCandidateService,
  clearTrackLyricsCacheService,
  fetchLyricCandidatesService,
  loadLyricsForExternalService,
  loadLyricsForTrackService,
  smartMatchLocalTrackMetaService,
} from './audio/lyricService';
import { extractCoverArtAndAccent } from './lyrics';
import {
  loadAmbientLightingConfig,
  pushAmbientLightingColor,
} from './componentTools';
import { readPersistedRaw, writePersistedRaw } from '../constants/storage';
import { usePlayerStore } from '../store/playerStore';
import { buildSmartShuffleOrder, describeSmartShuffleDims } from '../utils/smartShuffle';
import type {
  ExternalMediaState,
  LyricCandidate,
  SmartShuffleDims,
  Track,
} from '../types/music';

function formatOutputMode(enabled: boolean): EngineOutputMode {
  return enabled ? 'exclusive' : 'shared';
}

function normalizeDeviceId(deviceId?: string | null): string | null {
  if (!deviceId || deviceId === 'default') return null;
  return deviceId;
}

class MeloAudioEngine {
  private initialized = false;
  private playSeq = 0;
  private currentSpec: AudioSourceSpec | null = null;
  private waveformCache = new Map<string, number[]>();
  private localAutoMatchedIds = new Set<string>();
  private shuffleOrder: number[] = [];
  private shufflePos = 0;
  private shuffleQueueSig = '';
  private pendingResumeSec = 0;
  private autoCrossfadeTriggeredFor = '';
  private smtcTickAt = 0;
  private lastPersistAt = 0;
  private lastStatsTickAt = 0;
  private scrobbledKey = '';
  private lbSubmittedKey = '';
  private neteaseScrobbledKey = '';
  private activeTrackPlayedSec = 0;
  private activeTrackRef: Track | null = null;
  private activeTrackPlaySeq = 0;
  private lastExternalKey = '';
  private fmReplenishing = false;
  private autoplayLoading = false;
  private prefetchedTrackKey = '';
  private prefetchTimerId: number | null = null;
  private sleepTimerTickId: number | null = null;
  private sleepFadeBaseVolume: number | null = null;
  private lastFallbackToastReason = '';
  private urlPrefetchedAt = new Map<string, number>();
  private preparedTransition: {
    fromTrackId: string;
    toTrackId: string;
    result: MeloFluxPlanResult;
  } | null = null;
  private previousTrackRef: Track | null = null;
  private previousSpecRef: AudioSourceSpec | null = null;
  private flowScoreCache = new Map<string, Record<string, number>>();
  private preanalyzedTrackIds = new Set<string>();
  private preanalyzeTimerId: number | null = null;

  /** Silently pre-resolve playback URL into 5-min cache (search top hits / row hover) */
  prefetchTrackUrl(track: Track) {
    if (!track || track.source === 'local') return;
    const st = usePlayerStore.getState();
    if (!st.sidecarOnline) return;
    const key = `${track.id}:${st.neteaseQuality}:${st.lxQuality}:${st.activeLxSourceId || ''}`;
    const last = this.urlPrefetchedAt.get(key) || 0;
    if (Date.now() - last < 180_000) return;
    this.urlPrefetchedAt.set(key, Date.now());
    if (this.urlPrefetchedAt.size > 160) {
      const oldest = this.urlPrefetchedAt.keys().next().value;
      if (oldest) this.urlPrefetchedAt.delete(oldest);
    }
    void resolveTrackSource(track, this.buildResolveContext()).catch(() => {});
  }

  /**
   * Returns continuous sub-millisecond playback position extrapolated from Rust audio engine anchors.
   */
  getPreciseTimeMs(): number {
    return rustAudioBridge.clock.getPositionMs();
  }

  sampleFrequencyData(out: Uint8Array): boolean {
    return rustAudioBridge.sampleSpectrum(out);
  }

  acquireSpectrum() {
    rustAudioBridge.acquireSpectrum();
  }

  releaseSpectrum() {
    rustAudioBridge.releaseSpectrum();
  }

  private buildDspConfig(): DspConfig {
    const st = usePlayerStore.getState();
    const gains = Array.from({ length: 10 }, (_, i) => {
      const v = Number(st.eqGains[i] ?? 0);
      return Number.isFinite(v) ? Math.max(-12, Math.min(12, v)) : 0;
    });
    return {
      eqEnabled: Boolean(st.eqEnabled),
      eqGains: gains,
      crossfeedMode: st.crossfeedMode ?? 'off',
      loudnessNormalization: Boolean(st.loudnessNormalization),
      playbackRate: Math.max(0.5, Math.min(2.0, Number(st.playbackRate) || 1)),
      preservePitch: st.preservePitch ?? true,
      volume: Math.max(0, Math.min(1, Number(st.volume) || 0)),
      muted: Boolean(st.muted),
      spectrumEnabled: rustAudioBridge.isSpectrumActive(),
    };
  }

  private buildResolveContext(overrides?: Partial<ResolveContext>): ResolveContext {
    const st = usePlayerStore.getState();
    return {
      neteaseQuality: st.neteaseQuality,
      lxQuality: st.lxQuality,
      ramPreloadEnabled: st.ramPreloadEnabled,
      audioCacheEnabled: st.audioCacheEnabled,
      autoLxFallback: st.autoLxFallback,
      activeLxSourceId: st.activeLxSourceId || null,
      ...overrides,
    };
  }

  private syncEngineStatus(status: AudioEngineStatus | null) {
    const st = usePlayerStore.getState();
    st.setAudioEngineStatus(status);
    const isExclusiveActive = Boolean(status?.active && status.outputMode === 'exclusive');
    st.setWasapiExclusiveActive(isExclusiveActive);
    if (
      status?.fallbackReason &&
      status.requestedMode === 'exclusive' &&
      status.outputMode === 'shared' &&
      status.fallbackReason !== this.lastFallbackToastReason
    ) {
      this.lastFallbackToastReason = status.fallbackReason;
      st.showToast(`无法开启独占直通，已自动切换至共享模式：${status.fallbackReason}`);
    } else if (!status?.fallbackReason) {
      this.lastFallbackToastReason = '';
    }
  }

  private clearPrefetchTimer() {
    if (this.prefetchTimerId !== null) {
      clearTimeout(this.prefetchTimerId);
      this.prefetchTimerId = null;
    }
  }

  init() {
    if (this.initialized) return;
    this.initialized = true;

    const store = usePlayerStore.getState();

    // Restore last playback session (paused, ready to resume from exact position)
    const saved = store.getSavedPlaybackSnapshot();
    if (saved && saved.currentTrack) {
      const q = saved.queue && saved.queue.length > 0 ? saved.queue : [saved.currentTrack];
      const idx = Math.max(
        0,
        q.findIndex((t) => t.id === saved.currentTrack.id)
      );
      store.setQueueAndTrack(q, idx);
      store.setProgress(saved.currentTimeMs || 0, saved.durationMs || saved.currentTrack.durationMs);
      if (saved.activePlaybackLabel) store.setActivePlaybackLabel(saved.activePlaybackLabel);
      if (saved.activePlaybackMeta) store.setActivePlaybackMeta(saved.activePlaybackMeta);
      this.pendingResumeSec = Math.max(0, (saved.currentTimeMs || 0) / 1000);
      rustAudioBridge.clock.updateAnchor(
        saved.currentTimeMs || 0,
        saved.durationMs || saved.currentTrack.durationMs || 0,
        false,
        store.playbackRate || 1
      );
      this.pushSmtc(saved.currentTrack, false, saved.currentTimeMs || 0).catch(() => {});
      this.loadLyricsForTrack(saved.currentTrack).catch(() => {});
      this.syncCoverToDesktopLyrics(saved.currentTrack.coverUrl);
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', () => {
        usePlayerStore.getState().persistPlaybackSnapshot();
      });
      this.sleepTimerTickId = window.setInterval(() => this.tickSleepTimer(), 500);
    }

    // Seamless recovery when Bluetooth headphones / USB DAC are plugged or unplugged
    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.addEventListener) {
      let devTimer: ReturnType<typeof setTimeout> | null = null;
      navigator.mediaDevices.addEventListener('devicechange', () => {
        if (devTimer) clearTimeout(devTimer);
        devTimer = setTimeout(async () => {
          devTimer = null;
          const st = usePlayerStore.getState();
          const curId = st.audioOutputDeviceId || 'default';
          if (curId !== 'default') {
            try {
              const all = await this.listAudioOutputDevices();
              const stillPresent = all.some((d) => d.deviceId === curId);
              if (!stillPresent) {
                await this.setOutputDevice('default');
                st.showToast('输出设备已断开，已自动切换至系统默认');
              }
            } catch {}
          }
        }, 450);
      });
    }

    if (isTauri()) {
      syncDesktopLyricsConfig(store.desktopLyrics);
      setExternalSmtcEnabled(store.externalSmtcEnabled);
      setDiscordRpcConfig(store.discordRpcEnabled, store.discordClientId);

      // Push initial DSP state into Rust engine
      rustAudioBridge.setDsp(this.buildDspConfig());

      // Subscribe to unified pure-Rust audio engine events
      rustAudioBridge
        .subscribe({
          onClock: (ev) => this.handleEngineClock(ev),
          onEnded: (trackId) => this.handleEngineEnded(trackId),
          onTrackAdvanced: (ev) => this.handleTrackAdvanced(ev),
          onStatus: (status) => this.syncEngineStatus(status),
          onError: (msg) => this.handleEngineError(msg),
        })
        .catch(() => {});

      listen<ExternalMediaState>('external-smtc-update', (event) => {
        const ext = event.payload;
        const st = usePlayerStore.getState();
        st.setExternalMedia(ext?.active ? ext : null);
        if (st.isPlaying || !ext?.active) return;
        const key = `${ext.sourceApp}|${ext.title}|${ext.artist}`;
        if (key !== this.lastExternalKey) {
          this.lastExternalKey = key;
          this.loadLyricsForExternal(ext).catch(() => {});
        }
        syncDesktopLyricsClock(ext.positionMs, ext.isPlaying);
      }).catch(() => {});

      listen<{ action: string; positionMs?: number }>('smtc-action', (event) => {
        const { action, positionMs } = event.payload || {};
        if (action === 'play') this.play();
        else if (action === 'pause') this.pause();
        else if (action === 'toggle') this.togglePlay();
        else if (action === 'next') this.next();
        else if (action === 'previous') this.previous();
        else if (action === 'stop') this.pause();
        else if (action === 'toggleLike') {
          const st = usePlayerStore.getState();
          const track = st.currentTrack;
          if (track) {
            const nowLiked = st.toggleLikedLocalId(track.id);
            if (track.source === 'netease' && track.rawId && st.neteaseProfile) {
              neteaseApi.likeSong(track.rawId, nowLiked).catch(() => {});
            }
          }
        } else if (action === 'seek' && typeof positionMs === 'number') {
          this.seek(positionMs);
        }
      }).catch(() => {});

      listen<{ x: number; y: number }>('desktop-lyrics-moved', (event) => {
        const { x, y } = event.payload || {};
        if (typeof x === 'number' && typeof y === 'number') {
          const cur = usePlayerStore.getState().desktopLyrics;
          const next = { ...cur, floatingX: x, floatingY: y };
          usePlayerStore.setState({ desktopLyrics: next });
          try {
            const raw = readPersistedRaw();
            const parsed = raw ? JSON.parse(raw) : {};
            writePersistedRaw(JSON.stringify({ ...parsed, desktopLyrics: next }));
          } catch {}
        }
      }).catch(() => {});

      listen<{ action: string }>('lyrics-tray-action', (event) => {
        const action = event.payload?.action;
        const st = usePlayerStore.getState();
        if (action === 'toggle') {
          const nextEnabled = !st.desktopLyrics.enabled;
          st.setDesktopLyrics({ enabled: nextEnabled });
          if (nextEnabled) {
            this.pushDesktopLyricsTimeline();
            syncDesktopLyricsClock(st.currentTimeMs, st.isPlaying);
          }
        } else if (action === 'switchMode') {
          const order: Array<
            'taskbar' | 'floating' | 'dock-top' | 'dock-bottom' | 'dock-left' | 'dock-right' | 'wallpaper'
          > = [
            'taskbar',
            'floating',
            'dock-top',
            'dock-bottom',
            'dock-left',
            'dock-right',
            'wallpaper',
          ];
          const nextMode = order[(order.indexOf(st.desktopLyrics.mode) + 1) % order.length];
          st.applyDesktopLyricsPreset(nextMode);
          st.setDesktopLyrics({ enabled: true });
          this.pushDesktopLyricsTimeline();
          syncDesktopLyricsClock(st.currentTimeMs, st.isPlaying);
          const labels = {
            taskbar: '任务栏嵌入',
            floating: '桌面悬浮',
            'dock-top': '顶部停靠栏',
            'dock-bottom': '底部停靠栏',
            'dock-left': '左侧停靠栏',
            'dock-right': '右侧停靠栏',
            wallpaper: '桌面壁纸模式',
          };
          st.showToast(`已切换为：${labels[nextMode]}`);
        } else if (action === 'toggleLock') {
          const nextLocked = !st.desktopLyrics.locked;
          st.setDesktopLyrics({ locked: nextLocked });
          st.showToast(nextLocked ? '已锁定悬浮歌词穿透' : '已解锁悬浮歌词拖拽');
        }
      }).catch(() => {});

      listen<{ action: string }>('global-hotkey', (event) => {
        const action = event.payload?.action;
        const st = usePlayerStore.getState();
        if (action === 'togglePlay') this.togglePlay();
        else if (action === 'previous') this.previous();
        else if (action === 'next') this.next();
        else if (action === 'volumeUp') this.setVolume(Math.min(1, st.volume + 0.06));
        else if (action === 'volumeDown') this.setVolume(Math.max(0, st.volume - 0.06));
        else if (action === 'toggleLyrics') {
          const next = !st.desktopLyrics.enabled;
          st.setDesktopLyrics({ enabled: next });
          if (next) this.pushDesktopLyricsTimeline();
        } else if (action === 'toggleMini') {
          const next = !st.miniMode;
          st.setMiniMode(next);
          setMiniModeWindow(next).catch(() => {});
        } else if (action === 'toggleLike' && st.currentTrack) {
          const nowLiked = st.toggleLikedLocalId(st.currentTrack.id);
          if (st.currentTrack.source === 'netease' && st.currentTrack.rawId && st.neteaseProfile) {
            neteaseApi.likeSong(st.currentTrack.rawId, nowLiked).catch(() => {});
          }
          st.showToast(nowLiked ? `已收藏：${st.currentTrack.title}` : `已取消收藏：${st.currentTrack.title}`);
        }
      }).catch(() => {});

      listen<{ hidden: boolean }>('window-background-changed', (ev) => {
        if (ev.payload?.hidden) {
          this.waveformCache.clear();
        }
      }).catch(() => {});

      this.syncGlobalHotkeys();
    }

    cacheApi
      .setConfig({
        maxBytes: store.cacheMaxBytes,
        audioCacheEnabled: store.audioCacheEnabled,
      })
      .catch(() => {});
    if (store.cacheMaxBytes > 0) {
      pruneCoverCache(store.cacheMaxBytes).catch(() => {});
    }
  }

  private handleEngineClock(ev: AudioClockEvent) {
    const st = usePlayerStore.getState();
    const curTrack = st.currentTrack;
    const dur = ev.durationMs > 0 ? ev.durationMs : st.durationMs || curTrack?.durationMs || 0;
    st.setProgress(ev.positionMs, dur);
    if (ev.isPlaying !== st.isPlaying) {
      st.setIsPlaying(ev.isPlaying);
    }

    const now = Date.now();
    if (curTrack && this.lastStatsTickAt > 0 && ev.isPlaying) {
      const deltaSec = (now - this.lastStatsTickAt) / 1000;
      if (deltaSec > 0 && deltaSec <= 5) {
        st.addListeningSeconds(curTrack, deltaSec);
        if (this.activeTrackRef?.id === curTrack.id) {
          this.activeTrackPlayedSec += deltaSec;
        }
      }
    }
    this.lastStatsTickAt = now;

    if (curTrack && ev.isPlaying && dur > 0) {
      const scrobbleThreshold = Math.min(240_000, Math.max(30_000, dur * 0.5));
      if (ev.positionMs >= scrobbleThreshold) {
        if (this.activeTrackPlayedSec >= scrobbleThreshold / 1000) {
          this.flushNeteaseScrobble('playend');
        }
        const sk = `${curTrack.id}_${this.playSeq}`;
        if (this.scrobbledKey !== sk) {
          this.scrobbledKey = sk;
          if (st.lastFm.enabled && st.lastFm.apiKey && st.lastFm.apiSecret && st.lastFm.sessionKey) {
            lastFmApi
              .scrobble({
                apiKey: st.lastFm.apiKey,
                apiSecret: st.lastFm.apiSecret,
                sessionKey: st.lastFm.sessionKey,
                artist: curTrack.artist,
                track: curTrack.title,
                album: curTrack.album,
                method: 'track.scrobble',
              })
              .catch(() => {});
          }
        }
      }
    }

    if (curTrack && ev.positionMs >= 30000) {
      const lbKey = `${curTrack.id}_${this.playSeq}`;
      if (this.lbSubmittedKey !== lbKey) {
        this.lbSubmittedKey = lbKey;
        this.submitListenBrainz(curTrack, 'single');
      }
    }

    if (now - this.smtcTickAt > 900) {
      this.smtcTickAt = now;
      syncSmtcPlayback(ev.isPlaying, ev.positionMs, dur);
      syncDesktopLyricsClock(ev.positionMs, ev.isPlaying);
    }
    if (now - this.lastPersistAt > 5000) {
      this.lastPersistAt = now;
      st.persistPlaybackSnapshot(ev.positionMs);
    }

    // Equal-power / MeloFlux ONNX crossfade pre-trigger when transitionMode is enabled
    if (
      ev.isPlaying &&
      curTrack &&
      st.transitionMode !== 'off' &&
      !st.sleepTimerAfterTrack &&
      st.playMode !== 'single' &&
      st.queue.length > 1 &&
      dur > 0
    ) {
      let fadeMs = Math.max(1000, Math.round((st.crossfadeSeconds || 4) * 1000));
      if (
        st.transitionMode === 'smart' &&
        this.preparedTransition &&
        this.preparedTransition.fromTrackId === curTrack.id
      ) {
        fadeMs = Math.max(
          1200,
          Math.min(18000, this.preparedTransition.result.plan.durationMs || fadeMs)
        );
      }
      const remainingMs = dur - ev.positionMs;
      const triggerKey = `${curTrack.id}_${this.playSeq}`;
      if (
        dur > fadeMs + 4000 &&
        remainingMs > 200 &&
        remainingMs <= fadeMs &&
        this.autoCrossfadeTriggeredFor !== triggerKey
      ) {
        this.autoCrossfadeTriggeredFor = triggerKey;
        this.next(true);
      }
    }
  }

  private extractNeteaseSongId(track: Track | null): string | null {
    if (!track) return null;
    if (track.source === 'netease' && track.rawId && /^\d+$/.test(String(track.rawId))) {
      return String(track.rawId);
    }
    const idMatch = track.id.match(/^netease[:_](\d+)$/);
    if (idMatch) return idMatch[1];
    return null;
  }

  private flushNeteaseScrobble(endReason: 'playend' | 'ui') {
    const store = usePlayerStore.getState();
    if (!store.neteaseScrobbleEnabled) return;
    const track = this.activeTrackRef;
    if (!track || !store.sidecarOnline || !store.neteaseProfile?.userId) return;
    const rawId = this.extractNeteaseSongId(track);
    if (!rawId) return;

    const durSec = Math.round((track.durationMs || store.durationMs || 0) / 1000);
    const minRequired = durSec > 0 && durSec < 60 ? Math.max(10, Math.round(durSec * 0.5)) : 30;
    const playedSec = this.activeTrackPlayedSec;
    if (playedSec < minRequired && !(endReason === 'playend' && playedSec >= 10)) {
      return;
    }

    const key = `${track.id}_${this.activeTrackPlaySeq}`;
    if (this.neteaseScrobbledKey === key) return;
    this.neteaseScrobbledKey = key;

    const reportSec = Math.max(
      1,
      durSec > 0 ? Math.min(Math.round(playedSec), durSec) : Math.round(playedSec)
    );
    const send = (retried: boolean) => {
      neteaseApi
        .scrobble({ id: rawId, time: reportSec, end: endReason })
        .then((res) => {
          if (!res.ok && !retried) {
            window.setTimeout(() => send(true), 2000);
          }
        })
        .catch((err) => {
          if (!retried) {
            window.setTimeout(() => send(true), 2000);
          } else {
            console.warn('[netease-scrobble]', err);
          }
        });
    };
    send(false);
  }

  private handleTrackAdvanced(ev: TrackAdvancedEvent) {
    const st = usePlayerStore.getState();
    const idx = st.queue.findIndex((t) => t.id === ev.trackId);
    if (idx < 0) return;

    this.flushNeteaseScrobble('playend');
    const nextTrack = st.queue[idx];
    this.playSeq += 1;
    this.activeTrackRef = nextTrack;
    this.activeTrackPlaySeq = this.playSeq;
    this.activeTrackPlayedSec = 0;
    this.neteaseScrobbledKey = '';
    this.autoCrossfadeTriggeredFor = '';
    this.lastStatsTickAt = Date.now();
    this.scrobbledKey = '';
    this.lbSubmittedKey = '';
    this.prefetchedTrackKey = '';
    this.currentSpec = {
      trackId: nextTrack.id,
      localPath: nextTrack.source === 'local' ? nextTrack.localPath || null : null,
      url: nextTrack.source !== 'local' ? nextTrack.audioUrl || null : null,
      ramPreload: nextTrack.source === 'local' ? st.ramPreloadEnabled : false,
      cueStartMs: nextTrack.cueStartMs ?? null,
      cueEndMs: nextTrack.cueEndMs ?? null,
    };

    st.setQueueAndTrack(st.queue, idx);
    st.setProgress(0, ev.durationMs || nextTrack.durationMs || 0);
    st.setIsPlaying(true);
    st.setIsLoadingTrack(false);
    st.clearAbLoop();
    rustAudioBridge.setAbLoop(null);

    const meta = buildQualityMeta(
      nextTrack.source === 'local'
        ? '本地'
        : nextTrack.source === 'cloud'
          ? nextTrack.cloudServerName || '私有云'
          : nextTrack.source === 'lx'
            ? 'LX 音源'
            : '网易云',
      nextTrack.source,
      {
        format: nextTrack.format,
        bitrateKbps: nextTrack.bitrateKbps,
        sampleRateHz: nextTrack.sampleRateHz,
        bitDepth: nextTrack.bitDepth,
        lossless: nextTrack.lossless,
      }
    );
    st.setActivePlaybackMeta(meta);
    st.setActivePlaybackLabel(`${meta.sourceName} · ${meta.badgeLabel} ${meta.detailText}`.trim());

    this.pushSmtc(nextTrack, true, 0).catch(() => {});
    this.syncCoverToDesktopLyrics(nextTrack.coverUrl);
    this.loadLyricsForTrack(nextTrack).catch(() => {});
    if (st.discordRpcEnabled) {
      updateDiscordRpcActivity({
        title: nextTrack.title,
        artist: nextTrack.artist,
        album: nextTrack.album || nextTrack.title,
        isPlaying: true,
        remainingSec: Math.round((ev.durationMs || nextTrack.durationMs || 0) / 1000),
      });
    }
    this.scheduleNextTrackPreload();
  }

  private handleEngineEnded(endedTrackId?: string) {
    const st = usePlayerStore.getState();
    if (st.isLoadingTrack) return;
    if (endedTrackId && st.currentTrack && st.currentTrack.id !== endedTrackId) return;
    this.flushNeteaseScrobble('playend');
    if (st.sleepTimerAfterTrack) {
      st.clearSleepTimer();
      st.setIsPlaying(false);
      st.showToast('已按定时设置播放完本首后暂停');
      return;
    }
    if (st.playMode === 'single' && st.currentTrack) {
      this.playTrack(st.currentTrack, st.queue, { resumePositionSec: 0 });
      return;
    }
    this.next(false);
  }

  private handleEngineError(message: string) {
    const st = usePlayerStore.getState();
    st.setIsLoadingTrack(false);
    st.setIsPlaying(false);
    st.showToast(message || '原生音频播放异常，请检查音频设备');
  }

  private tickSleepTimer() {
    const st = usePlayerStore.getState();
    const endAt = st.sleepTimerEndAt;
    if (!endAt) {
      if (this.sleepFadeBaseVolume !== null) {
        rustAudioBridge.setVolume(this.sleepFadeBaseVolume);
        this.sleepFadeBaseVolume = null;
      }
      return;
    }
    const remainingMs = endAt - Date.now();
    if (remainingMs <= 0) {
      st.clearSleepTimer();
      this.pause();
      if (this.sleepFadeBaseVolume !== null) {
        rustAudioBridge.setVolume(this.sleepFadeBaseVolume);
        this.sleepFadeBaseVolume = null;
      }
      st.showToast('睡眠定时已到，已自动暂停播放');
      return;
    }
    if (remainingMs <= 8000 && st.isPlaying) {
      if (this.sleepFadeBaseVolume === null) {
        this.sleepFadeBaseVolume = st.volume;
      }
      const ratio = Math.max(0, Math.min(1, remainingMs / 8000));
      rustAudioBridge.setVolume(this.sleepFadeBaseVolume * ratio);
    }
  }

  syncDspSettings() {
    rustAudioBridge.setDsp(this.buildDspConfig());
  }

  applyPlaybackRate() {
    const st = usePlayerStore.getState();
    rustAudioBridge.setPlaybackRate(st.playbackRate, st.preservePitch);
  }

  syncAbLoop() {
    const st = usePlayerStore.getState();
    if (
      st.abLoopStartMs !== null &&
      st.abLoopEndMs !== null &&
      st.abLoopEndMs > st.abLoopStartMs
    ) {
      rustAudioBridge.setAbLoop({ startMs: st.abLoopStartMs, endMs: st.abLoopEndMs });
    } else {
      rustAudioBridge.setAbLoop(null);
    }
  }

  async listAudioOutputDevices(): Promise<
    Array<{ deviceId: string; label: string; isDefault?: boolean }>
  > {
    if (isTauri()) {
      const native = await listNativeAudioOutputDevices().catch(() => []);
      if (native.length > 0) {
        return native.map((d) => ({
          deviceId: d.id,
          label: d.isDefault ? `${d.name}（系统默认）` : d.name,
          isDefault: d.isDefault,
        }));
      }
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      return list
        .filter((d) => d.kind === 'audiooutput')
        .map((d) => ({
          deviceId: d.deviceId,
          label: d.label || (d.deviceId === 'default' ? '系统默认输出设备' : '音频输出设备'),
          isDefault: d.deviceId === 'default',
        }));
    } catch {
      return [];
    }
  }

  async setOutputDevice(deviceId: string): Promise<boolean> {
    const store = usePlayerStore.getState();
    const target = deviceId || 'default';
    store.setAudioOutputDeviceId(target);
    try {
      const status = await rustAudioBridge.setOutputDevice(
        normalizeDeviceId(target),
        formatOutputMode(store.wasapiExclusiveEnabled)
      );
      if (status) {
        this.syncEngineStatus(status);
      }
      return true;
    } catch (err: any) {
      store.showToast(err?.message || '切换输出设备失败');
      return false;
    }
  }

  async applyExclusiveModeChange(enabled: boolean) {
    const store = usePlayerStore.getState();
    try {
      const status = await rustAudioBridge.setExclusive(
        enabled,
        normalizeDeviceId(store.audioOutputDeviceId)
      );
      if (status) {
        this.syncEngineStatus(status);
      } else if (!enabled) {
        store.setWasapiExclusiveActive(false);
        store.setAudioEngineStatus(null);
      }
    } catch (err: any) {
      store.setWasapiExclusiveActive(false);
      store.showToast(err?.message || '切换独占直通模式失败');
    }
  }

  async getCurrentWaveformPeaks(bins = 96): Promise<number[] | null> {
    const store = usePlayerStore.getState();
    const track = store.currentTrack;
    const spec = this.currentSpec;
    if (!track || !spec || spec.trackId !== track.id) return null;

    const key = `${track.id}:${bins}`;
    const hit = this.waveformCache.get(key);
    if (hit) return hit;

    try {
      const peaks = await rustAudioBridge.extractWaveform(spec, bins);
      if (!peaks || peaks.length === 0) return null;
      this.waveformCache.set(key, peaks);
      if (this.waveformCache.size > 24) {
        const oldest = this.waveformCache.keys().next().value;
        if (oldest) this.waveformCache.delete(oldest);
      }
      return peaks;
    } catch {
      return null;
    }
  }

  private scheduleNextTrackPreload() {
    this.clearPrefetchTimer();
    const st = usePlayerStore.getState();
    if (st.queue.length < 2 || st.playMode === 'single') return;

    const nextTrack = this.peekNextTrack();
    if (!nextTrack) return;
    if (this.prefetchedTrackKey === nextTrack.id) return;

    this.prefetchTimerId = window.setTimeout(async () => {
      this.prefetchTimerId = null;
      const latest = usePlayerStore.getState();
      if (!latest.isPlaying) return;
      if (latest.gaplessEnabled && latest.transitionMode === 'off') {
        const nextSpec = await resolveNextTrackForPreload(
          nextTrack,
          this.buildResolveContext()
        );
        if (nextSpec) {
          this.prefetchedTrackKey = nextTrack.id;
          await rustAudioBridge.preloadNext(nextSpec);
          if (latest.audioCacheEnabled && nextSpec.url && nextTrack.source === 'netease' && nextTrack.rawId) {
            cacheApi
              .prefetch(`netease:${nextTrack.rawId}:${latest.neteaseQuality}`, nextSpec.url)
              .catch(() => {});
          }
        }
      } else if (latest.transitionMode === 'smart') {
        const nextSpec = await resolveNextTrackForPreload(
          nextTrack,
          this.buildResolveContext()
        );
        if (nextSpec) {
          this.prefetchedTrackKey = nextTrack.id;
          const curTrack = latest.currentTrack;
          if (curTrack) {
            const sameArtist =
              Boolean(curTrack.artist && nextTrack.artist) &&
              curTrack.artist.trim().toLowerCase() === nextTrack.artist.trim().toLowerCase();
            const planRes = await rustAudioBridge.planMeloFluxTransition({
              currentSpec: this.currentSpec?.localPath ? this.currentSpec : null,
              nextSpec: nextSpec.localPath ? nextSpec : null,
              currentTrackId: curTrack.id,
              nextTrackId: nextTrack.id,
              currentDurationSec: (curTrack.durationMs || latest.durationMs || 210000) / 1000,
              nextDurationSec: (nextTrack.durationMs || 210000) / 1000,
              sameArtist,
              fallbackCrossfadeSec: latest.crossfadeSeconds || 4,
            });
            if (planRes) {
              this.preparedTransition = {
                fromTrackId: curTrack.id,
                toTrackId: nextTrack.id,
                result: planRes,
              };
            }
          }
          if (latest.audioCacheEnabled && nextSpec.url && nextTrack.source === 'netease' && nextTrack.rawId) {
            cacheApi
              .prefetch(`netease:${nextTrack.rawId}:${latest.neteaseQuality}`, nextSpec.url)
              .catch(() => {});
          }
        }
      } else if (latest.audioCacheEnabled && nextTrack.source === 'netease' && nextTrack.rawId) {
        const nextSpec = await resolveNextTrackForPreload(
          nextTrack,
          this.buildResolveContext()
        );
        if (nextSpec?.url) {
          this.prefetchedTrackKey = nextTrack.id;
          cacheApi
            .prefetch(`netease:${nextTrack.rawId}:${latest.neteaseQuality}`, nextSpec.url)
            .catch(() => {});
        }
      }
    }, 2500);
  }

  private peekNextTrack(): Track | null {
    const st = usePlayerStore.getState();
    if (st.queue.length < 2) return null;
    if (st.playMode === 'shuffle') {
      this.ensureSmartShuffle(st.queue, st.currentIndex);
      const nextPos = (this.shufflePos + 1) % this.shuffleOrder.length;
      return st.queue[this.shuffleOrder[nextPos]] || null;
    }
    const nextIdx = st.currentIndex + 1;
    if (nextIdx < st.queue.length) return st.queue[nextIdx];
    return st.playMode === 'loop' ? st.queue[0] : null;
  }

  async playTrack(
    track: Track,
    queue?: Track[],
    options?: {
      crossfade?: boolean;
      resumePositionSec?: number;
      keepPersonalFm?: boolean;
    }
  ) {
    const store = usePlayerStore.getState();
    this.clearPrefetchTimer();
    this.flushNeteaseScrobble('ui');
    const seq = ++this.playSeq;
    this.previousTrackRef = this.activeTrackRef;
    this.previousSpecRef = this.currentSpec;
    this.activeTrackRef = track;
    this.activeTrackPlaySeq = seq;
    this.activeTrackPlayedSec = 0;
    this.neteaseScrobbledKey = '';
    this.autoCrossfadeTriggeredFor = '';
    this.prefetchedTrackKey = '';
    this.scrobbledKey = '';
    this.lbSubmittedKey = '';
    this.lastStatsTickAt = Date.now();

    if (queue && queue.length > 0) {
      if (!options?.keepPersonalFm && store.personalFmActive) {
        store.setPersonalFmActive(false);
      }
      const existingIdx = queue.findIndex((t) => t.id === track.id);
      if (existingIdx >= 0) {
        store.setQueueAndTrack(queue, existingIdx);
      } else {
        store.setQueueAndTrack([track, ...queue], 0);
      }
    } else {
      const idx = store.queue.findIndex((t) => t.id === track.id);
      if (idx >= 0) {
        store.setQueueAndTrack(store.queue, idx);
      } else {
        store.setQueueAndTrack([track, ...store.queue], 0);
      }
    }

    const resumeSec = Math.max(0, options?.resumePositionSec ?? 0);
    const resumeMs = Math.round(resumeSec * 1000);
    this.pendingResumeSec = 0;

    store.clearAbLoop();
    rustAudioBridge.setAbLoop(null);
    store.setIsLoadingTrack(true);
    store.setProgress(resumeMs, track.durationMs || 0);
    rustAudioBridge.clock.updateAnchor(
      resumeMs,
      track.durationMs || 0,
      true,
      store.playbackRate || 1
    );

    this.syncCoverToDesktopLyrics(track.coverUrl);
    this.pushSmtc(track, true, resumeMs).catch(() => {});
    this.loadLyricsForTrack(track).catch(() => {});

    if (store.discordRpcEnabled) {
      updateDiscordRpcActivity({
        title: track.title,
        artist: track.artist,
        album: track.album || track.title,
        isPlaying: true,
        remainingSec: Math.max(0, Math.round(((track.durationMs || 0) - resumeMs) / 1000)),
      });
    }
    if (
      store.lastFm.enabled &&
      store.lastFm.apiKey &&
      store.lastFm.apiSecret &&
      store.lastFm.sessionKey
    ) {
      lastFmApi
        .scrobble({
          apiKey: store.lastFm.apiKey,
          apiSecret: store.lastFm.apiSecret,
          sessionKey: store.lastFm.sessionKey,
          artist: track.artist,
          track: track.title,
          album: track.album,
          method: 'track.updateNowPlaying',
        })
        .catch(() => {});
    }

    if (
      track.source === 'local' &&
      store.sidecarOnline &&
      (!track.coverUrl || !track.album || track.album === '本地音乐') &&
      !this.localAutoMatchedIds.has(track.id)
    ) {
      this.localAutoMatchedIds.add(track.id);
      this.smartMatchLocalTrackMeta(track, false).catch(() => {});
    }

    const useCrossfade =
      Boolean(options?.crossfade) &&
      store.transitionMode !== 'off' &&
      resumeMs === 0;
    let transition: TransitionPlan | null = useCrossfade
      ? {
          strategy: 'plainBlend',
          durationMs: Math.max(500, Math.round((store.crossfadeSeconds || 4) * 1000)),
        }
      : null;

    if (useCrossfade && store.transitionMode === 'smart') {
      const prevTrack = this.previousTrackRef;
      if (
        this.preparedTransition &&
        this.preparedTransition.toTrackId === track.id &&
        (!prevTrack || this.preparedTransition.fromTrackId === prevTrack.id)
      ) {
        transition = this.preparedTransition.result.plan;
        store.setLastMixStatus(this.preparedTransition.result.summary);
        this.preparedTransition = null;
      } else if (prevTrack) {
        const sameArtist =
          Boolean(prevTrack.artist && track.artist) &&
          prevTrack.artist.trim().toLowerCase() === track.artist.trim().toLowerCase();
        const planned = await Promise.race([
          rustAudioBridge.planMeloFluxTransition({
            currentSpec: this.previousSpecRef,
            nextSpec: null,
            currentTrackId: prevTrack.id,
            nextTrackId: track.id,
            currentDurationSec: (prevTrack.durationMs || 210000) / 1000,
            nextDurationSec: (track.durationMs || 210000) / 1000,
            sameArtist,
            fallbackCrossfadeSec: store.crossfadeSeconds || 4,
          }),
          new Promise<null>((r) => window.setTimeout(() => r(null), 900)),
        ]);
        if (planned) {
          transition = planned.plan;
          store.setLastMixStatus(planned.summary);
        }
      }
    }

    const invokeRustPlay = async (resolved: Awaited<ReturnType<typeof resolveTrackSource>>) => {
      if (seq !== this.playSeq) return null;
      this.currentSpec = resolved.spec;
      store.setActivePlaybackMeta(resolved.playbackMeta);
      store.setActivePlaybackLabel(
        `${resolved.playbackMeta.sourceName} · ${resolved.playbackMeta.badgeLabel} ${resolved.playbackMeta.detailText}`.trim()
      );
      void rustAudioBridge.setDsp(this.buildDspConfig());
      const status = await rustAudioBridge.play({
        spec: resolved.spec,
        deviceId: normalizeDeviceId(store.audioOutputDeviceId),
        outputMode: formatOutputMode(store.wasapiExclusiveEnabled),
        startMs: resumeMs,
        transition,
      });
      if (seq !== this.playSeq) return null;
      this.syncEngineStatus(status);
      store.setIsLoadingTrack(false);
      store.setIsPlaying(true);
      if (usePlayerStore.getState().transitionMode === 'smart' && resolved.spec.localPath) {
        void rustAudioBridge.analyzeTrackProfile(resolved.spec).catch(() => {});
      }
      this.scheduleNextTrackPreload();
      this.scheduleQueuePreanalysis();
      return status;
    };

    try {
      const resolved = await resolveTrackSource(track, this.buildResolveContext());
      if (seq !== this.playSeq) return;
      if (resolved.downgradedTo) {
        store.showToast(`当前音质无法直接播放，已自动切换至 ${resolved.playbackMeta.badgeLabel}`);
      } else if (resolved.fallbackUsedLx) {
        store.showToast('网易云暂无完整音源，已自动换源播放');
      }
      try {
        await invokeRustPlay(resolved);
      } catch (playErr) {
        if (seq !== this.playSeq) return;
        const firstMsg = String((playErr as Error)?.message || playErr || '');
        if (firstMsg.includes('已切换至新曲目') || firstMsg.includes('已取消旧曲目加载')) {
          return;
        }
        if (track.source === 'netease' || track.source === 'lx') {
          let recovered = false;
          // 1) Refresh same quality URL first (handles expired signed URL 403 without downgrading)
          try {
            const freshResolved = await resolveTrackSource(
              track,
              this.buildResolveContext({
                forceFresh: true,
                forceDowngrade: false,
              })
            );
            if (seq !== this.playSeq) return;
            await invokeRustPlay(freshResolved);
            recovered = true;
          } catch (freshErr) {
            const freshMsg = String((freshErr as Error)?.message || freshErr || '');
            if (freshMsg.includes('已切换至新曲目') || freshMsg.includes('已取消旧曲目加载')) {
              return;
            }
          }
          // 2) For NetEase, fall back to downgrade chain / LX source if fresh same-quality URL still fails
          if (!recovered && track.source === 'netease') {
            const retryResolved = await resolveTrackSource(
              track,
              this.buildResolveContext({
                forceFresh: true,
                forceDowngrade: true,
              })
            );
            if (seq !== this.playSeq) return;
            await invokeRustPlay(retryResolved);
            if (retryResolved.downgradedTo) {
              store.showToast(`已自动切换至 ${retryResolved.playbackMeta.badgeLabel}`);
            } else if (retryResolved.fallbackUsedLx) {
              store.showToast('已自动换源播放');
            }
            recovered = true;
          }
          if (!recovered) throw playErr;
        } else {
          throw playErr;
        }
      }
    } catch (err: any) {
      if (seq !== this.playSeq) return;
      const errMsg = String(err?.message || err || '');
      if (errMsg.includes('已切换至新曲目') || errMsg.includes('已取消旧曲目加载')) {
        return;
      }
      store.setIsLoadingTrack(false);
      store.setIsPlaying(false);
      store.showToast(errMsg || '播放失败');
    }
  }

  /** Seamlessly switch audio quality while keeping playback position */
  async switchCurrentQuality(level: string) {
    const store = usePlayerStore.getState();
    const track = store.currentTrack;
    const meta = store.activePlaybackMeta;
    if (!track || !meta) return;

    const resumeMs = Math.round(this.getPreciseTimeMs() || store.currentTimeMs || 0);
    const seq = ++this.playSeq;
    store.showToast('正在切换音质…');

    try {
      if (meta.activeEngine === 'netease' && track.rawId) {
        store.setNeteaseQuality(level);
        const resolved = await resolveTrackSource(
          track,
          this.buildResolveContext({ overrideNeteaseLevel: level, forceFresh: true })
        );
        if (seq !== this.playSeq) return;
        this.currentSpec = resolved.spec;
        store.setActivePlaybackMeta(resolved.playbackMeta);
        store.setActivePlaybackLabel(
          `${resolved.playbackMeta.sourceName} · ${resolved.playbackMeta.badgeLabel} ${resolved.playbackMeta.detailText}`.trim()
        );
        const status = await rustAudioBridge.play({
          spec: resolved.spec,
          deviceId: normalizeDeviceId(store.audioOutputDeviceId),
          outputMode: formatOutputMode(store.wasapiExclusiveEnabled),
          startMs: resumeMs,
          transition: null,
        });
        this.syncEngineStatus(status);
        store.setIsPlaying(true);
        store.showToast(`已切换音质：${resolved.playbackMeta.badgeLabel}`);
        return;
      }

      if (meta.activeEngine === 'lx') {
        store.setLxQuality(level);
        const resolved = await resolveTrackSource(
          { ...track, source: 'lx' },
          this.buildResolveContext({
            overrideLxSourceId: meta.lxSourceId || store.activeLxSourceId || undefined,
            overrideLxPlatform: meta.lxPlatform || 'wy',
            forceFresh: true,
          })
        );
        if (seq !== this.playSeq) return;
        this.currentSpec = resolved.spec;
        store.setActivePlaybackMeta(resolved.playbackMeta);
        store.setActivePlaybackLabel(
          `${resolved.playbackMeta.sourceName} · ${resolved.playbackMeta.badgeLabel} ${resolved.playbackMeta.detailText}`.trim()
        );
        const status = await rustAudioBridge.play({
          spec: resolved.spec,
          deviceId: normalizeDeviceId(store.audioOutputDeviceId),
          outputMode: formatOutputMode(store.wasapiExclusiveEnabled),
          startMs: resumeMs,
          transition: null,
        });
        this.syncEngineStatus(status);
        store.setIsPlaying(true);
        store.showToast(`已切换音质：${resolved.playbackMeta.badgeLabel}`);
      }
    } catch (err: any) {
      store.showToast(err?.message || '切换音质失败');
    }
  }

  /** Seamlessly switch audio source (NetEase / LX source / Local match) while keeping position */
  async switchCurrentSource(opts: {
    engine: 'netease' | 'lx' | 'local';
    lxSourceId?: string;
    lxPlatform?: string;
  }) {
    const store = usePlayerStore.getState();
    const track = store.currentTrack;
    if (!track) return;

    const resumeMs = Math.round(this.getPreciseTimeMs() || store.currentTimeMs || 0);
    const seq = ++this.playSeq;
    store.showToast(
      opts.engine === 'netease'
        ? '正在切换至网易云音源…'
        : opts.engine === 'local'
          ? '正在匹配本地音源…'
          : '正在解析 LX 音源…'
    );

    try {
      let targetTrack: Track = track;
      let ctxOverrides: Partial<ResolveContext> = {};

      if (opts.engine === 'local') {
        const matched = store.localTracks.find(
          (t) =>
            t.id === track.id ||
            (t.title.toLowerCase() === track.title.toLowerCase() &&
              t.artist.toLowerCase().includes(track.artist.split('/')[0].trim().toLowerCase()))
        );
        if (!matched?.localPath) throw new Error('本地库未找到匹配曲目');
        targetTrack = matched;
      } else if (opts.engine === 'netease') {
        let rawId = track.source === 'netease' ? track.rawId : undefined;
        if (!rawId) {
          const sr = await neteaseApi.search(`${track.title} ${track.artist}`, 1);
          rawId = sr.songs?.[0]?.rawId;
        }
        if (!rawId) throw new Error('网易云未匹配到该歌曲');
        targetTrack = { ...track, source: 'netease', rawId };
      } else {
        const platform = opts.lxPlatform || 'wy';
        let rawId = track.rawId;
        if (platform === 'wy' && (!rawId || !/^\d+$/.test(String(rawId)))) {
          try {
            const sr = await neteaseApi.search(`${track.title} ${track.artist}`, 1);
            if (sr.songs?.[0]?.rawId) {
              rawId = sr.songs[0].rawId;
            }
          } catch {}
        }
        targetTrack = { ...track, source: 'lx', rawId, lxPlatform: platform };
        ctxOverrides = {
          overrideLxSourceId: opts.lxSourceId || store.activeLxSourceId || undefined,
          overrideLxPlatform: platform,
          forceFresh: true,
        };
      }

      const resolved = await resolveTrackSource(targetTrack, this.buildResolveContext(ctxOverrides));
      if (seq !== this.playSeq) return;
      this.currentSpec = resolved.spec;
      store.setActivePlaybackMeta(resolved.playbackMeta);
      store.setActivePlaybackLabel(
        `${resolved.playbackMeta.sourceName} · ${resolved.playbackMeta.badgeLabel} ${resolved.playbackMeta.detailText}`.trim()
      );
      const status = await rustAudioBridge.play({
        spec: resolved.spec,
        deviceId: normalizeDeviceId(store.audioOutputDeviceId),
        outputMode: formatOutputMode(store.wasapiExclusiveEnabled),
        startMs: resumeMs,
        transition: null,
      });
      this.syncEngineStatus(status);
      store.setIsPlaying(true);
      store.showToast(
        opts.engine === 'local'
          ? '已切换至本地无损音源'
          : opts.engine === 'netease'
            ? '已切换至网易云音源'
            : `已切换至音源：${resolved.playbackMeta.sourceName}`
      );
    } catch (err: any) {
      store.showToast(`切换音源失败：${err?.message || '请稍后重试'}`);
    }
  }

  async play() {
    const store = usePlayerStore.getState();
    if (!store.currentTrack) return;
    if (!this.currentSpec || this.currentSpec.trackId !== store.currentTrack.id) {
      await this.playTrack(store.currentTrack, store.queue, {
        resumePositionSec: this.pendingResumeSec || store.currentTimeMs / 1000,
      });
      return;
    }
    await rustAudioBridge.resume();
    store.setIsPlaying(true);
    syncSmtcPlayback(true, store.currentTimeMs, store.durationMs);
    syncDesktopLyricsClock(store.currentTimeMs, true);
  }

  async pause() {
    const store = usePlayerStore.getState();
    await rustAudioBridge.pause();
    store.setIsPlaying(false);
    syncSmtcPlayback(false, store.currentTimeMs, store.durationMs);
    syncDesktopLyricsClock(store.currentTimeMs, false);
  }

  togglePlay() {
    const store = usePlayerStore.getState();
    if (store.isPlaying) {
      void this.pause();
    } else {
      void this.play();
    }
  }

  seek(positionMs: number) {
    const store = usePlayerStore.getState();
    const clamped = Math.max(0, Math.min(store.durationMs || positionMs, positionMs));
    this.pendingResumeSec = clamped / 1000;
    store.setProgress(clamped, store.durationMs);
    rustAudioBridge.seek(clamped);
    syncSmtcPlayback(store.isPlaying, clamped, store.durationMs);
    syncDesktopLyricsClock(clamped, store.isPlaying);
  }

  setVolume(vol: number) {
    const clamped = Math.max(0, Math.min(1, Number(vol) || 0));
    const store = usePlayerStore.getState();
    store.setVolume(clamped);
    rustAudioBridge.setVolume(clamped);
  }

  toggleMute() {
    const store = usePlayerStore.getState();
    const nextMuted = !store.muted;
    store.setMuted(nextMuted);
    rustAudioBridge.setMuted(nextMuted);
  }

  stopAndClear() {
    this.clearPrefetchTimer();
    this.currentSpec = null;
    rustAudioBridge.stop();
    usePlayerStore.getState().setIsPlaying(false);
    usePlayerStore.getState().setWasapiExclusiveActive(false);
    usePlayerStore.getState().setAudioEngineStatus(null);
    clearSmtc();
  }

  /** Reserved hook for MeloFlux 2.2 smart transition model. */
  reanalyzeCurrentTrackForFlowMix() {
    // Intentionally left as a clean no-op in 2.1 while MeloFlux ONNX is training.
  }

  async syncGlobalHotkeys() {
    if (!isTauri()) return;
    const hk = usePlayerStore.getState().globalHotkeys;
    const bindings = [
      { action: 'togglePlay', shortcut: hk.togglePlay },
      { action: 'previous', shortcut: hk.previous },
      { action: 'next', shortcut: hk.next },
      { action: 'toggleLike', shortcut: hk.toggleLike },
      { action: 'toggleLyrics', shortcut: hk.toggleLyrics },
      { action: 'volumeUp', shortcut: hk.volumeUp },
      { action: 'volumeDown', shortcut: hk.volumeDown },
      { action: 'toggleMini', shortcut: hk.toggleMini },
    ].filter((b) => b.shortcut && b.shortcut.trim().length > 0);
    return setGlobalHotkeysNative(hk.enabled, bindings).catch(() => ({
      registered: [],
      failed: [],
    }));
  }

  private async submitListenBrainz(track: Track, type: 'playing_now' | 'single') {
    const lb = usePlayerStore.getState().listenBrainz;
    if (!lb.enabled || !lb.token.trim()) return;
    try {
      await fetch(withSidecarToken(`${SIDECAR_BASE}/api/listenbrainz/submit`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: lb.token.trim(),
          listenType: type,
          artist: track.artist,
          track: track.title,
          album: track.album,
          durationMs: track.durationMs,
        }),
      });
    } catch {}
  }

  private async pushSmtc(track: Track, isPlaying: boolean, positionMs = 0) {
    await syncSmtcMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album || track.artist,
      coverUrl: track.coverUrl.startsWith('http') ? track.coverUrl : undefined,
      localCoverPath: track.localCoverPath,
      durationMs: track.durationMs,
      positionMs,
      isPlaying,
    });
    if (typeof window !== 'undefined') {
      window.setTimeout(async () => {
        try {
          const s = await getSmtcStatus();
          usePlayerStore.getState().setSmtcStatus(s);
        } catch {}
      }, 600);
    }
  }

  pushDesktopLyricsTimeline() {
    const store = usePlayerStore.getState();
    const track = store.currentTrack;
    const fallbackTitle = track ? track.title : 'Melo';
    const fallbackSub = track ? track.artist : '';
    const offsetMs = track ? store.trackLyricOffsets[track.id] || 0 : 0;

    const payload: SyncLyricLinePayload[] = store.lyrics
      .filter((l) => !l.isBG)
      .map((l) => {
        const text = (l.words || []).map((w) => w.word).join('').trim();
        return {
          startMs: Math.max(0, Math.floor((l.startTime || 0) + offsetMs)),
          endMs: Math.max(0, Math.floor((l.endTime || l.startTime || 0) + offsetMs)),
          text,
          translation: (l.translatedLyric || '').trim(),
          roman: (l.romanLyric || '').trim(),
          words: (l.words || []).map((w) => ({
            text: w.word || '',
            startMs: Math.max(0, Math.floor((w.startTime || l.startTime || 0) + offsetMs)),
            endMs: Math.max(0, Math.floor((w.endTime || w.startTime || l.endTime || 0) + offsetMs)),
          })),
        };
      })
      .filter((l) => l.text.length > 0);

    syncDesktopLyricsTimeline(fallbackTitle, fallbackSub, payload);
    syncDesktopLyricsClock(store.currentTimeMs, store.isPlaying);
  }

  adjustCurrentLyricOffset(deltaMs: number) {
    const store = usePlayerStore.getState();
    const track = store.currentTrack;
    if (!track) return;
    const prev = store.trackLyricOffsets[track.id] || 0;
    const next = Math.max(-15000, Math.min(15000, prev + deltaMs));
    store.setTrackLyricOffset(track.id, next);
    this.pushDesktopLyricsTimeline();
  }

  resetCurrentLyricOffset() {
    const store = usePlayerStore.getState();
    const track = store.currentTrack;
    if (!track) return;
    store.setTrackLyricOffset(track.id, 0);
    this.pushDesktopLyricsTimeline();
  }

  async smartMatchLocalTrackMeta(
    track: Track,
    writeToFile = false
  ): Promise<{ matched: boolean; track: Track; message: string }> {
    return smartMatchLocalTrackMetaService(track, writeToFile, {
      syncCoverToDesktopLyrics: (url) => this.syncCoverToDesktopLyrics(url),
      pushSmtc: (t, p, ms) => this.pushSmtc(t, p, ms),
    });
  }

  private async loadLyricsForExternal(ext: ExternalMediaState) {
    return loadLyricsForExternalService(ext);
  }

  private async loadLyricsForTrack(track: Track) {
    return loadLyricsForTrackService(track, () => this.pushDesktopLyricsTimeline());
  }

  reloadCurrentTrackLyrics() {
    const store = usePlayerStore.getState();
    const track = store.currentTrack;
    if (!track || !store.sidecarOnline) return;
    if (store.lyrics.length === 0 && !store.lyricsLoading) {
      this.loadLyricsForTrack(track).catch(() => {});
    }
  }

  syncCurrentTrackCover() {
    const coverUrl = usePlayerStore.getState().currentTrack?.coverUrl;
    if (coverUrl) {
      this.syncCoverToDesktopLyrics(coverUrl);
    }
  }

  async fetchLyricCandidates(track?: Track): Promise<LyricCandidate[]> {
    return fetchLyricCandidatesService(track);
  }

  async applyLyricCandidate(candidate: LyricCandidate) {
    return applyLyricCandidateService(candidate, () => this.pushDesktopLyricsTimeline());
  }

  async clearCurrentTrackLyricsCache() {
    const track = usePlayerStore.getState().currentTrack;
    if (!track) return;
    await clearTrackLyricsCacheService(track, () => this.pushDesktopLyricsTimeline());
  }

  private syncCoverToDesktopLyrics(coverUrl?: string) {
    if (!coverUrl) {
      setDesktopLyricsCover(0, 0, []);
      return;
    }
    const resolved = /^https?:\/\/|^data:|^blob:|^asset:/i.test(coverUrl)
      ? coverUrl
      : toAssetUrl(coverUrl);
    extractCoverArtAndAccent(resolved).then((res) => {
      if (res) {
        setDesktopLyricsAccent(res.rgb[0], res.rgb[1], res.rgb[2]);
        setDesktopLyricsCover(res.width, res.height, res.bgra);
        const lightCfg = loadAmbientLightingConfig();
        if (lightCfg.enabled) {
          void pushAmbientLightingColor(lightCfg, res.rgb).catch(() => {});
        }
      }
    });
  }

  private scheduleQueuePreanalysis() {
    if (this.preanalyzeTimerId !== null) {
      window.clearTimeout(this.preanalyzeTimerId);
      this.preanalyzeTimerId = null;
    }
    this.preanalyzeTimerId = window.setTimeout(async () => {
      this.preanalyzeTimerId = null;
      const st = usePlayerStore.getState();
      if (!st.isPlaying || st.queue.length < 2) return;
      const upcoming = st.queue.slice(Math.max(0, st.currentIndex + 1), st.currentIndex + 4);
      let analyzedAny = false;
      for (const t of upcoming) {
        if (t.source !== 'local' || !t.localPath || this.preanalyzedTrackIds.has(t.id)) continue;
        this.preanalyzedTrackIds.add(t.id);
        await rustAudioBridge
          .analyzeTrackProfile({ trackId: t.id, localPath: t.localPath })
          .catch(() => null);
        analyzedAny = true;
      }
      if (analyzedAny || (st.currentTrack && !this.flowScoreCache.has(st.currentTrack.id))) {
        void this.fetchFlowScoresForQueue().catch(() => {});
      }
    }, 6500);
  }

  private buildSmartShuffleContext(anchorTrackId?: string) {
    const st = usePlayerStore.getState();
    const playCounts: Record<string, number> = {};
    for (const [id, entry] of Object.entries(st.listeningStats?.tracks || {})) {
      playCounts[id] = entry?.playCount || 0;
    }
    return {
      recentTrackIds: st.recentTracks.map((t) => t.id),
      dims: st.smartShuffleDims,
      flowScores: anchorTrackId ? this.flowScoreCache.get(anchorTrackId) || {} : {},
      playCounts,
      likedIds: new Set(st.likedTrackIds),
    };
  }

  async fetchFlowScoresForQueue(): Promise<Record<string, number>> {
    const st = usePlayerStore.getState();
    const cur = st.currentTrack;
    if (!cur || st.queue.length < 2) return {};

    // Opportunistically analyze a few local tracks so FlowRank has real BPM/Key/Energy
    const localCandidates = st.queue
      .filter((t) => t.id !== cur.id && t.source === 'local' && t.localPath && !this.preanalyzedTrackIds.has(t.id))
      .slice(0, 6);
    for (const t of localCandidates) {
      this.preanalyzedTrackIds.add(t.id);
      await rustAudioBridge
        .analyzeTrackProfile({ trackId: t.id, localPath: t.localPath })
        .catch(() => null);
    }

    const candidates = st.queue.filter((t) => t.id !== cur.id);
    if (candidates.length === 0) return {};
    const scored = await rustAudioBridge.rankFlowCandidates({
      currentTrackId: cur.id,
      currentArtist: cur.artist,
      candidates: candidates.map((t) => ({ trackId: t.id, artist: t.artist })),
    });
    const map: Record<string, number> = {};
    for (const item of scored) {
      map[item.trackId] = item.score;
    }
    this.flowScoreCache.set(cur.id, map);
    if (this.flowScoreCache.size > 32) {
      const oldest = this.flowScoreCache.keys().next().value;
      if (oldest) this.flowScoreCache.delete(oldest);
    }
    return map;
  }

  async applySmartShuffleDimensions(dims: SmartShuffleDims, seed?: number): Promise<number> {
    const store = usePlayerStore.getState();
    store.setSmartShuffleDims(dims);
    if (store.playMode !== 'shuffle') {
      store.setPlayMode('shuffle');
    }
    const latest = usePlayerStore.getState();
    const curIdx = latest.currentIndex;
    const cur = latest.currentTrack;
    if (latest.queue.length < 2 || curIdx < 0 || !cur) {
      latest.showToast(`智能随机已设为：${describeSmartShuffleDims(dims)}`);
      return 0;
    }

    const flowScores =
      this.flowScoreCache.get(cur.id) || (await this.fetchFlowScoresForQueue());
    const ctx = this.buildSmartShuffleContext(cur.id);
    const order = buildSmartShuffleOrder(latest.queue, curIdx, {
      ...ctx,
      dims,
      flowScores,
      seed,
    });

    // Reorder queue cleanly keeping current track at its position so QueueDrawer reflects the exact upcoming flow
    const head = latest.queue.slice(0, curIdx);
    const upcomingOrder = order.filter((idx) => idx !== curIdx);
    const reorderedUpcoming = upcomingOrder
      .map((idx) => latest.queue[idx])
      .filter((t): t is Track => Boolean(t));
    const headIds = new Set(head.map((t) => t.id));
    const tailTracks = reorderedUpcoming.filter((t) => !headIds.has(t.id));
    const headAfterReorder = reorderedUpcoming.filter((t) => headIds.has(t.id));
    const nextQueue = [...headAfterReorder, cur, ...tailTracks];
    const nextCurIdx = headAfterReorder.length;

    latest.setQueueAndTrack(nextQueue, nextCurIdx);
    this.shuffleOrder = nextQueue.map((_, i) => (nextCurIdx + i) % nextQueue.length);
    this.shufflePos = 0;
    this.shuffleQueueSig = `${nextQueue.length}:${nextQueue[0]?.id || ''}:${nextQueue[nextQueue.length - 1]?.id || ''}:${dims.familiarity.toFixed(2)}:${dims.styleJump.toFixed(2)}`;
    this.prefetchedTrackKey = '';
    this.preparedTransition = null;
    this.scheduleNextTrackPreload();

    latest.showToast(`已应用：${describeSmartShuffleDims(dims)}`);
    return tailTracks.length;
  }

  private ensureSmartShuffle(queue: Track[], currentIndex: number) {
    const st = usePlayerStore.getState();
    const dims = st.smartShuffleDims;
    const sig = `${queue.length}:${queue[0]?.id || ''}:${queue[queue.length - 1]?.id || ''}:${dims.familiarity.toFixed(2)}:${dims.styleJump.toFixed(2)}`;
    if (this.shuffleQueueSig !== sig || this.shuffleOrder.length !== queue.length) {
      const anchorId = queue[currentIndex]?.id;
      this.shuffleOrder = buildSmartShuffleOrder(
        queue,
        currentIndex,
        this.buildSmartShuffleContext(anchorId)
      );
      this.shufflePos = Math.max(0, this.shuffleOrder.indexOf(currentIndex));
      this.shuffleQueueSig = sig;
    } else {
      const idxInShuffle = this.shuffleOrder.indexOf(currentIndex);
      if (idxInShuffle >= 0) {
        this.shufflePos = idxInShuffle;
      }
    }
  }

  private async maybeAppendAutoplayTracks() {
    if (this.autoplayLoading) return;
    const st = usePlayerStore.getState();
    if (st.guestDjMode === 'off') return;
    this.autoplayLoading = true;
    try {
      const cur = st.currentTrack;
      const inQueue = new Set(st.queue.map((t) => t.id));
      let picked: Track[] = [];
      if (st.sidecarOnline) {
        try {
          const likedPl =
            st.neteasePlaylists.find((p) => p.name.includes('喜欢的音乐')) ||
            st.neteasePlaylists[0];
          const res = await neteaseApi.heartbeat({
            id: cur?.source === 'netease' ? cur.rawId : undefined,
            pid: likedPl?.id,
            keyword: cur ? `${cur.artist.split('/')[0].trim()} ${cur.title}` : undefined,
          });
          picked = (res.tracks || []).filter((t) => t?.id && !inQueue.has(t.id)).slice(0, 8);
        } catch {}
      }
      if (picked.length === 0) {
        const pool = [...st.localTracks, ...st.recentTracks].filter((t) => !inQueue.has(t.id));
        if (pool.length > 0) {
          pool.sort(() => Math.random() - 0.5);
          picked = pool.slice(0, 5);
        }
      }
      if (picked.length > 0) {
        // Rank Guest DJ candidates with FlowRank so appended tracks flow smoothly after current track
        let ordered = picked;
        if (cur && picked.length >= 2) {
          const scored = await rustAudioBridge.rankFlowCandidates({
            currentTrackId: cur.id,
            currentArtist: cur.artist,
            candidates: picked.map((t) => ({ trackId: t.id, artist: t.artist })),
          });
          if (scored.length > 0) {
            const byId = new Map(picked.map((t) => [t.id, t]));
            const ranked: Track[] = [];
            for (const s of scored) {
              const hit = byId.get(s.trackId);
              if (hit) {
                ranked.push(hit);
                byId.delete(s.trackId);
              }
            }
            for (const rest of byId.values()) ranked.push(rest);
            ordered = ranked;
          }
        }
        usePlayerStore.getState().appendTracksToQueue(ordered);
        usePlayerStore.getState().showToast(`已自动续播 ${ordered.length} 首`);
      }
    } finally {
      this.autoplayLoading = false;
    }
  }

  private async replenishPersonalFm(batches = 2): Promise<Track[]> {
    if (this.fmReplenishing) return [];
    const store = usePlayerStore.getState();
    if (!store.neteaseProfile) return [];
    this.fmReplenishing = true;
    try {
      const res = await neteaseApi.personalFm(batches);
      const existing = new Set(usePlayerStore.getState().queue.map((t) => t.id));
      const fresh = (res.songs || []).filter((t) => t?.id && !existing.has(t.id));
      if (fresh.length > 0) {
        usePlayerStore.getState().appendTracksToQueue(fresh);
      }
      return fresh;
    } catch {
      return [];
    } finally {
      this.fmReplenishing = false;
    }
  }

  next(autoCrossfade = false) {
    const store = usePlayerStore.getState();
    if (store.queue.length === 0) return;

    if (store.guestDjMode !== 'off' && store.currentIndex >= store.queue.length - 2) {
      this.maybeAppendAutoplayTracks().catch(() => {});
    }
    if (store.personalFmActive && store.currentIndex >= store.queue.length - 3) {
      this.replenishPersonalFm(2).catch(() => {});
    }

    if (store.playMode === 'shuffle' && store.queue.length > 1) {
      this.ensureSmartShuffle(store.queue, store.currentIndex);
      this.shufflePos += 1;
      if (this.shufflePos >= this.shuffleOrder.length) {
        this.shufflePos = 0;
      }
      const nextIdx = this.shuffleOrder[this.shufflePos];
      const target = store.queue[nextIdx];
      if (target) {
        void this.playTrack(target, undefined, { crossfade: autoCrossfade });
      }
      return;
    }

    const nextIdx = store.currentIndex + 1;
    if (nextIdx >= store.queue.length) {
      if (store.personalFmActive) {
        const oldLen = store.queue.length;
        this.replenishPersonalFm(3).then(() => {
          const latest = usePlayerStore.getState();
          if (latest.queue.length > oldLen) {
            const target = latest.queue[oldLen];
            if (target) void this.playTrack(target, undefined, { keepPersonalFm: true });
          }
        });
        return;
      }
      if (store.playMode === 'sequence') {
        void this.pause();
        return;
      }
      const first = store.queue[0];
      if (first) void this.playTrack(first, undefined, { crossfade: autoCrossfade });
      return;
    }

    const target = store.queue[nextIdx];
    if (target) {
      void this.playTrack(target, undefined, { crossfade: autoCrossfade });
    }
  }

  previous() {
    const store = usePlayerStore.getState();
    if (store.currentTimeMs > 4000) {
      this.seek(0);
      return;
    }
    if (store.queue.length === 0) return;

    if (store.guestDjMode !== 'off' && store.currentIndex >= store.queue.length - 2) {
      this.maybeAppendAutoplayTracks().catch(() => {});
    }

    if (store.playMode === 'shuffle' && store.queue.length > 1) {
      this.ensureSmartShuffle(store.queue, store.currentIndex);
      this.shufflePos =
        this.shufflePos > 0 ? this.shufflePos - 1 : this.shuffleOrder.length - 1;
      const prevIdx = this.shuffleOrder[this.shufflePos];
      const target = store.queue[prevIdx];
      if (target) void this.playTrack(target);
      return;
    }

    const prevIdx =
      store.currentIndex > 0 ? store.currentIndex - 1 : store.queue.length - 1;
    const target = store.queue[prevIdx];
    if (target) void this.playTrack(target);
  }

  async startPersonalFm(seedSongs?: Track[]): Promise<Track[]> {
    const store = usePlayerStore.getState();
    if (!store.neteaseProfile) {
      store.setActiveTab('netease');
      store.showToast('请先登录网易云账号以开启私人漫游');
      return [];
    }
    store.setHeartbeatActive(false);
    if (store.playMode === 'single') {
      store.setPlayMode('sequence');
    }
    if (seedSongs && seedSongs.length > 0) {
      store.setPersonalFmActive(true);
      await this.playTrack(seedSongs[0], seedSongs, { keepPersonalFm: true });
      store.showToast('已开启私人漫游（将自动无限续播）');
      this.replenishPersonalFm(3).catch(() => {});
      return usePlayerStore.getState().queue;
    }
    try {
      const res = await neteaseApi.personalFm(4);
      const songs = res.songs || [];
      if (!songs.length) {
        store.showToast('暂时没有获取到漫游歌曲');
        return [];
      }
      store.setPersonalFmActive(true);
      await this.playTrack(songs[0], songs, { keepPersonalFm: true });
      store.showToast(`已开启私人漫游（已装载 ${songs.length} 首，将自动续播）`);
      return songs;
    } catch {
      store.showToast('私人漫游加载失败，请检查网络连接');
      return [];
    }
  }

  async startHeartbeatMode() {
    const store = usePlayerStore.getState();
    store.setPersonalFmActive(false);
    store.showToast('正在开启心动模式…');
    try {
      let playlists = store.neteasePlaylists;
      if (playlists.length === 0 && store.neteaseProfile) {
        try {
          playlists = await neteaseApi.userPlaylists(store.neteaseProfile.userId);
          if (playlists.length > 0) store.setNeteasePlaylists(playlists);
        } catch {}
      }
      const likedPl =
        playlists.find((p) => p.name.includes('喜欢的音乐')) || playlists[0];
      const favPlaylistId = likedPl?.id;

      const cur = store.currentTrack;
      const likedIdSet = new Set(store.likedTrackIds);
      const likedNeteaseSeed = [...store.neteaseDailySongs, ...store.recentTracks].find(
        (t) => t.source === 'netease' && likedIdSet.has(t.id)
      );
      const seed =
        (cur?.source === 'netease' ? cur : null) ||
        likedNeteaseSeed ||
        store.neteaseDailySongs[0] ||
        cur ||
        store.recentTracks[0] ||
        null;

      const res = await neteaseApi.heartbeat({
        id: seed?.source === 'netease' ? seed.rawId : undefined,
        pid: favPlaylistId,
        keyword: seed ? `${seed.artist.split('/')[0].trim()} ${seed.title}` : undefined,
      });
      const rawTracks = res.tracks || [];
      if (rawTracks.length === 0) {
        store.showToast('暂未获取到心动推荐曲目，请检查网易云登录状态');
        return;
      }
      const fresh = seed ? rawTracks.filter((t) => t.id !== seed.id) : rawTracks;
      const queue = fresh.length > 0 ? fresh : rawTracks;
      store.setPlayMode('loop');
      store.setHeartbeatActive(true);
      await this.playTrack(queue[0], queue);
      store.showToast(`心动模式已开启（已匹配 ${queue.length} 首）`);
    } catch {
      store.showToast('心动模式获取失败，请检查网络或登录状态');
    }
  }

  async toggleHeartbeatMode() {
    const store = usePlayerStore.getState();
    if (store.heartbeatActive) {
      store.setHeartbeatActive(false);
      store.showToast('已关闭心动模式');
      return;
    }
    await this.startHeartbeatMode();
  }

  /**
   * Reorder upcoming queue tracks after currentIndex using FlowRank
   * (uses flowrank_max.onnx when 512-dim CLAP vectors are available,
   * otherwise uses the exact rule-teacher scalar formula without feeding zero vectors).
   */
  async optimizeQueueWithFlowRank(): Promise<number> {
    const store = usePlayerStore.getState();
    const cur = store.currentTrack;
    const curIdx = store.currentIndex;
    if (!cur || curIdx < 0 || store.queue.length - curIdx - 1 < 2) {
      store.showToast('待播队列至少需要 2 首歌曲才可顺滑排序');
      return 0;
    }

    const head = store.queue.slice(0, curIdx + 1);
    const upcoming = store.queue.slice(curIdx + 1);
    const scored = await rustAudioBridge.rankFlowCandidates({
      currentTrackId: cur.id,
      currentArtist: cur.artist,
      candidates: upcoming.map((t) => ({
        trackId: t.id,
        artist: t.artist,
      })),
    });

    if (!scored.length) {
      store.showToast('顺滑排序暂不可用');
      return 0;
    }

    const byId = new Map<string, Track[]>();
    for (const t of upcoming) {
      const arr = byId.get(t.id) || [];
      arr.push(t);
      byId.set(t.id, arr);
    }

    const reordered: Track[] = [];
    for (const item of scored) {
      const bucket = byId.get(item.trackId);
      if (bucket && bucket.length > 0) {
        reordered.push(bucket.shift()!);
      }
    }
    for (const rest of byId.values()) {
      for (const t of rest) reordered.push(t);
    }

    store.setQueueAndTrack([...head, ...reordered], curIdx);
    this.prefetchedTrackKey = '';
    this.preparedTransition = null;
    this.scheduleNextTrackPreload();

    store.showToast(`已顺滑重排后续 ${reordered.length} 首`);
    return reordered.length;
  }
}

export const audioEngine = new MeloAudioEngine();
