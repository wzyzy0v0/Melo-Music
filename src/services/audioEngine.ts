import { listen } from '@tauri-apps/api/event';
import {
  automixAiApi,
  cacheApi,
  clearSmtc,
  extraLyricsApi,
  type AutomixStemResult,
  getLocalLyrics,
  getSmtcStatus,
  initSidecarToken,
  invalidateLxUrlCache,
  invalidateSongUrlCache,
  isTauri,
  lastFmApi,
  listNativeAudioOutputDevices,
  lxApi,
  nativeAudioApi,
  neteaseApi,
  pruneCoverCache,
  setDesktopLyricsAccent,
  setDesktopLyricsCover,
  setDiscordRpcConfig,
  setExternalSmtcEnabled,
  setGlobalHotkeysNative,
  setMiniModeWindow,
  setNativeAudioOutputDevice,
  SIDECAR_BASE,
  withSidecarToken,
  syncDesktopLyricsClock,
  syncDesktopLyricsConfig,
  syncDesktopLyricsTimeline,
  syncSmtcMetadata,
  syncSmtcPlayback,
  toAssetUrl,
  toLocalAudioStreamUrl,
  updateDiscordRpcActivity,
  writeLocalTrackTags,
  type SyncLyricLinePayload,
} from './api';
import type { LyricLine } from '@applemusic-like-lyrics/lyric';
import { extractCoverArtAndAccent, parseLyricBundle } from './lyrics';
import {
  ambientNoiseEngine,
  createEqAndCrossfeedRack,
  type AmbientSoundId,
  type EqAndCrossfeedRack,
} from './audio/dspChain';
import {
  applyLyricCandidateService,
  clearTrackLyricsCacheService,
  fetchLyricCandidatesService,
  loadLyricsForExternalService,
  loadLyricsForTrackService,
  smartMatchLocalTrackMetaService,
} from './audio/lyricService';
import { readPersistedRaw, writePersistedRaw } from '../constants/storage';
import { usePlayerStore } from '../store/playerStore';
import {
  resolveQualityBadge,
  inferLevelFromTier,
  isSkyLevel,
  isDecodeFailure,
  NETEASE_SKY_DOWNGRADE_LEVELS,
} from '../utils/quality';
import { buildSmartShuffleOrder } from '../utils/smartShuffle';
import {
  analyzeTrackForFlowMix,
  computeBeatSyncRate,
  getCachedMixProfile,
  type TrackMixProfile,
} from './flowMixAnalyzer';
import type {
  ExternalMediaState,
  LyricCandidate,
  LyricProviderId,
  PlaybackMetaBadge,
  Track,
} from '../types/music';

interface DeckDspNodes {
  source: MediaElementAudioSourceNode;
  hpFilter: BiquadFilterNode;
  loudnessGain: GainNode;
  rack: EqAndCrossfeedRack;
  analyser: AnalyserNode;
}

const TARGET_LOUDNESS_RMS = 0.145;

interface OutgoingStemDecks {
  drums: HTMLAudioElement;
  bass: HTMLAudioElement;
  other: HTMLAudioElement;
}

class MeloAudioEngine {
  private audio: HTMLAudioElement;
  private outgoingAudio: HTMLAudioElement | null = null;
  private outgoingStems: OutgoingStemDecks | null = null;
  private audioCtx: AudioContext | null = null;
  private deckDsp = new WeakMap<HTMLAudioElement, DeckDspNodes>();
  private ramBlobCache = new Map<string, string>();
  private waveformCache = new Map<string, number[]>();
  private standbyAudio: HTMLAudioElement | null = null;
  private standbyTrackId = '';
  private standbyPlayUrl = '';
  private usingNativeAudio = false;
  private nativePositionMs = 0;
  private nativeDurationMs = 0;
  private lbSubmittedKey = '';
  private lowOutroStreak = 0;
  private currentMixProfile: TrackMixProfile | null = null;
  private outgoingMixProfile: TrackMixProfile | null = null;
  private currentPlayUrl = '';
  private currentRawUrl = '';
  private outroStemsMap = new Map<string, AutomixStemResult>();
  private fadeTimerId: number | null = null;
  private autoCrossfadeTriggeredFor = '';
  private smtcTickAt = 0;
  private sleepTimerTickId: number | null = null;
  private loudnessTickId: number | null = null;
  private sleepFadeBaseVolume: number | null = null;
  private currentLoudnessGain = 1;
  private localAutoMatchedIds = new Set<string>();
  private initialized = false;
  private idleSuspendTimer: number | null = null;
  private playSeq = 0;
  private skyFallbackKey = '';
  private shuffleOrder: number[] = [];
  private shufflePos = 0;
  private shuffleQueueSig = '';
  private pendingResumeSec = 0;
  private lastPersistAt = 0;
  private lastStatsTickAt = 0;
  private scrobbledKey = '';
  private lastExternalKey = '';
  private fmReplenishing = false;
  private autoplayLoading = false;
  private prefetchedTrackKey = '';
  private prefetchTimerId: number | null = null;

  constructor() {
    this.audio = this.createDeck();
  }

  /**
   * Returns continuous sub-millisecond playback position directly from active HTMLAudioElement
   * (avoids 250ms timeupdate jitter for 60fps word-by-word lyric animations).
   */
  getPreciseTimeMs(): number {
    if (this.usingNativeAudio) {
      return this.nativePositionMs;
    }
    const t = this.audio.currentTime;
    if (Number.isFinite(t) && t >= 0 && (this.audio.src || t > 0)) {
      return t * 1000;
    }
    return usePlayerStore.getState().currentTimeMs;
  }

  private createDeck(enableCors = false): HTMLAudioElement {
    const el = new Audio();
    el.preload = 'auto';
    if (enableCors) {
      el.crossOrigin = 'anonymous';
    }
    const sinkId = usePlayerStore.getState().audioOutputDeviceId;
    if (sinkId && sinkId !== 'default') {
      this.applySinkIdToElement(el, sinkId);
    }
    this.bindDeckEvents(el);
    return el;
  }

  private applySinkIdToElement(el: HTMLAudioElement, deviceId: string) {
    const media = el as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    if (typeof media.setSinkId === 'function') {
      media.setSinkId(deviceId === 'default' ? '' : deviceId).catch(() => {});
    }
  }

  async listAudioOutputDevices(): Promise<
    Array<{ deviceId: string; label: string; isDefault?: boolean }>
  > {
    // On Windows desktop, use native Core Audio IMMDeviceEnumerator so all real speakers/headphones/DACs appear with real names
    if (isTauri()) {
      const native = await listNativeAudioOutputDevices();
      if (native.length > 0) {
        return native.map((d) => ({
          deviceId: d.id,
          label: d.name,
          isDefault: d.isDefault,
        }));
      }
    }
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      return all
        .filter((d) => d.kind === 'audiooutput')
        .map((d, idx) => ({
          deviceId: d.deviceId || 'default',
          label: d.label || (d.deviceId === 'default' ? '系统默认输出设备' : `音频输出设备 ${idx + 1}`),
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
    if (isTauri() && target !== 'default') {
      try {
        await setNativeAudioOutputDevice(target);
        if (store.wasapiExclusiveEnabled && store.isPlaying) {
          await this.applyExclusiveModeChange(true);
        }
        return true;
      } catch {
        // Fallback to browser sink switching below
      }
    }
    if (isTauri() && store.wasapiExclusiveEnabled && store.isPlaying) {
      await this.applyExclusiveModeChange(true);
    }
    this.applySinkIdToElement(this.audio, target);
    if (this.outgoingAudio) {
      this.applySinkIdToElement(this.outgoingAudio, target);
    }
    const ctx = this.audioCtx as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (ctx && typeof ctx.setSinkId === 'function') {
      ctx.setSinkId(target === 'default' ? '' : target).catch(() => {});
    }
    return true;
  }

  private ensureDeckDsp(el: HTMLAudioElement): DeckDspNodes | null {
    const existing = this.deckDsp.get(el);
    if (existing) {
      if (this.audioCtx?.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
      return existing;
    }
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return null;
      if (!this.audioCtx) {
        this.audioCtx = new Ctx();
        const sinkId = usePlayerStore.getState().audioOutputDeviceId;
        const ctxWithSink = this.audioCtx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
        if (sinkId && sinkId !== 'default' && typeof ctxWithSink.setSinkId === 'function') {
          ctxWithSink.setSinkId(sinkId).catch(() => {});
        }
      }
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
      const source = this.audioCtx.createMediaElementSource(el);
      const hpFilter = this.audioCtx.createBiquadFilter();
      hpFilter.type = 'highpass';
      hpFilter.frequency.value = 18;
      hpFilter.Q.value = 0.707;
      const loudnessGain = this.audioCtx.createGain();
      loudnessGain.gain.value = 1;
      const rack = createEqAndCrossfeedRack(this.audioCtx);
      const st = usePlayerStore.getState();
      rack.setEq(st.eqEnabled, st.eqGains);
      rack.setCrossfeed(st.crossfeedMode);
      const analyser = this.audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(hpFilter);
      hpFilter.connect(loudnessGain);
      loudnessGain.connect(rack.input);
      rack.output.connect(analyser);
      analyser.connect(this.audioCtx.destination);
      const nodes: DeckDspNodes = { source, hpFilter, loudnessGain, rack, analyser };
      this.deckDsp.set(el, nodes);
      return nodes;
    } catch {
      return null;
    }
  }

  private updateLoudnessNormalization() {
    const store = usePlayerStore.getState();
    const dsp = this.deckDsp.get(this.audio);
    if (!dsp || !this.audioCtx) return;

    if (!store.loudnessNormalization) {
      if (Math.abs(this.currentLoudnessGain - 1) > 0.01) {
        this.currentLoudnessGain = 1;
        dsp.loudnessGain.gain.setTargetAtTime(1, this.audioCtx.currentTime, 0.25);
      }
      return;
    }
    if (this.audio.paused || store.isTransitioning) return;

    // Prefer exact measured bodyRms from track profile when available; otherwise gentle AGC
    let desiredGain = 1;
    if (this.currentMixProfile && this.currentMixProfile.bodyRms > 0.015) {
      desiredGain = TARGET_LOUDNESS_RMS / this.currentMixProfile.bodyRms;
    } else {
      const rms = this.sampleDeckRms(this.audio);
      if (rms === null || rms < 0.012) return; // Don't boost quiet intros or silence
      const instantTarget = TARGET_LOUDNESS_RMS / rms;
      desiredGain = this.currentLoudnessGain * 0.88 + instantTarget * 0.12;
    }
    desiredGain = Math.max(0.58, Math.min(1.42, desiredGain));
    this.currentLoudnessGain = desiredGain;
    dsp.loudnessGain.gain.setTargetAtTime(desiredGain, this.audioCtx.currentTime, 0.65);
  }

  private tickSleepTimer() {
    const store = usePlayerStore.getState();
    const endAt = store.sleepTimerEndAt;
    if (!endAt) {
      if (this.sleepFadeBaseVolume !== null) {
        this.audio.volume = store.muted ? 0 : store.volume;
        this.sleepFadeBaseVolume = null;
      }
      return;
    }
    const remainingMs = endAt - Date.now();
    if (remainingMs <= 0) {
      const restoreVol = this.sleepFadeBaseVolume ?? store.volume;
      this.sleepFadeBaseVolume = null;
      store.clearSleepTimer();
      this.pause();
      this.audio.volume = store.muted ? 0 : restoreVol;
      store.showToast('睡眠定时已到，已自动暂停播放');
      return;
    }
    // Smooth 8-second fade out before pausing
    if (remainingMs <= 8000 && !this.audio.paused) {
      if (this.sleepFadeBaseVolume === null) {
        this.sleepFadeBaseVolume = store.muted ? 0 : store.volume;
      }
      const ratio = Math.max(0, Math.min(1, remainingMs / 8000));
      this.audio.volume = this.sleepFadeBaseVolume * ratio;
    }
  }

  sampleFrequencyData(out: Uint8Array<ArrayBuffer>): boolean {
    if (this.audio.paused || !this.audio.src) return false;
    const dsp = this.deckDsp.get(this.audio) || this.ensureDeckDsp(this.audio);
    if (!dsp) return false;
    dsp.analyser.getByteFrequencyData(out);
    return true;
  }

  /** Sync 10-band EQ & BS2B Crossfeed settings immediately onto active deck */
  syncDspSettings() {
    const st = usePlayerStore.getState();
    const needRack = st.eqEnabled || st.crossfeedMode !== 'off';
    const dsp = needRack ? this.ensureDeckDsp(this.audio) : this.deckDsp.get(this.audio);
    if (dsp) {
      dsp.rack.setEq(st.eqEnabled, st.eqGains);
      dsp.rack.setCrossfeed(st.crossfeedMode);
    }
  }

  /** Apply playback speed & pitch preservation immediately */
  applyPlaybackRate() {
    const st = usePlayerStore.getState();
    const rate = Math.max(0.5, Math.min(2.0, Number(st.playbackRate) || 1));
    this.audio.playbackRate = rate;
    const media = this.audio as HTMLAudioElement & {
      preservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };
    if ('preservesPitch' in media) media.preservesPitch = st.preservePitch;
    if ('webkitPreservesPitch' in media) media.webkitPreservesPitch = st.preservePitch;
  }

  /** Set procedural ambient sound volume (Rain / Vinyl / Fireplace / Cafe) */
  setAmbientSoundVolume(id: AmbientSoundId, volume: number) {
    usePlayerStore.getState().setAmbientVolume(id, volume);
    ambientNoiseEngine.setChannelVolume(id, volume);
  }

  /** Extract normalized waveform peaks (0..1) for the current track on demand */
  async getCurrentWaveformPeaks(bins = 96): Promise<number[] | null> {
    const track = usePlayerStore.getState().currentTrack;
    const url = this.currentPlayUrl;
    if (!track || !url) return null;
    const cacheKey = `${track.id}_${bins}`;
    const hit = this.waveformCache.get(cacheKey);
    if (hit) return hit;

    try {
      const resp = await fetch(url);
      if (!resp.ok) return null;
      const len = Number(resp.headers.get('content-length') || '0');
      if (len > 48 * 1024 * 1024) return null;
      const buf = await resp.arrayBuffer();
      if (buf.byteLength > 48 * 1024 * 1024) return null;

      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return null;
      const tempCtx = new Ctx();
      try {
        const audioBuf = await tempCtx.decodeAudioData(buf.slice(0));
        const ch = audioBuf.getChannelData(0);
        const startRatio =
          track.cueStartMs && audioBuf.duration > 0
            ? Math.max(0, Math.min(0.99, track.cueStartMs / 1000 / audioBuf.duration))
            : 0;
        const endRatio =
          track.cueEndMs && audioBuf.duration > 0
            ? Math.max(startRatio + 0.01, Math.min(1, track.cueEndMs / 1000 / audioBuf.duration))
            : 1;
        const startIdx = Math.floor(ch.length * startRatio);
        const endIdx = Math.floor(ch.length * endRatio);
        const span = Math.max(bins, endIdx - startIdx);
        const step = Math.max(1, Math.floor(span / bins));
        const peaks: number[] = [];
        let maxPeak = 0.001;
        for (let i = 0; i < bins; i++) {
          const base = startIdx + i * step;
          let peak = 0;
          const stride = Math.max(1, Math.floor(step / 120));
          for (let j = 0; j < step && base + j < endIdx; j += stride) {
            const v = Math.abs(ch[base + j]);
            if (v > peak) peak = v;
          }
          peaks.push(peak);
          if (peak > maxPeak) maxPeak = peak;
        }
        const normalized = peaks.map((p) => Math.max(0.08, Math.min(1, p / maxPeak)));
        if (this.waveformCache.size > 24) {
          const oldest = this.waveformCache.keys().next().value;
          if (oldest) this.waveformCache.delete(oldest);
        }
        this.waveformCache.set(cacheKey, normalized);
        return normalized;
      } finally {
        tempCtx.close().catch(() => {});
      }
    } catch {
      return null;
    }
  }

  /** Preload local audio into RAM Blob URL when RAM Cache playback is enabled */
  private async resolveRamPreloadedUrl(track: Track | null, rawUrl: string): Promise<string> {
    const st = usePlayerStore.getState();
    if (!st.ramPreloadEnabled || !track || track.source !== 'local') return rawUrl;
    const key = track.localPath || track.id;
    const existing = this.ramBlobCache.get(key);
    if (existing) return existing;
    try {
      const resp = await fetch(rawUrl);
      if (!resp.ok) return rawUrl;
      const len = Number(resp.headers.get('content-length') || '0');
      if (len > 120 * 1024 * 1024) return rawUrl;
      const blob = await resp.blob();
      if (blob.size > 120 * 1024 * 1024) return rawUrl;
      const objUrl = URL.createObjectURL(blob);
      if (this.ramBlobCache.size >= 3) {
        const oldest = this.ramBlobCache.entries().next().value;
        if (oldest) {
          URL.revokeObjectURL(oldest[1]);
          this.ramBlobCache.delete(oldest[0]);
        }
      }
      this.ramBlobCache.set(key, objUrl);
      return objUrl;
    } catch {
      return rawUrl;
    }
  }

  private clearStandbyDeck() {
    if (this.standbyAudio) {
      try {
        this.standbyAudio.pause();
        this.standbyAudio.removeAttribute('src');
        this.standbyAudio.load();
      } catch {}
      this.standbyAudio = null;
      this.standbyTrackId = '';
      this.standbyPlayUrl = '';
    }
  }

  private promoteStandbyDeck(): HTMLAudioElement | null {
    const el = this.standbyAudio;
    if (!el) return null;
    this.standbyAudio = null;
    this.standbyTrackId = '';
    this.standbyPlayUrl = '';
    this.bindDeckEvents(el);
    return el;
  }

  async applyExclusiveModeChange(enabled: boolean) {
    const store = usePlayerStore.getState();
    if (!enabled) {
      const resumeSec = this.usingNativeAudio
        ? this.nativePositionMs / 1000
        : this.audio.currentTime || store.currentTimeMs / 1000;
      const wasPlaying = store.isPlaying;
      if (this.usingNativeAudio) {
        await nativeAudioApi.stop();
        this.usingNativeAudio = false;
      }
      store.setWasapiExclusiveActive(false);
      store.setWasapiExclusiveDetail(null);
      if (wasPlaying && store.currentTrack) {
        await this.playTrack(store.currentTrack, store.queue, { resumePositionSec: resumeSec });
      }
      return;
    }
    if (store.isPlaying && store.currentTrack) {
      const resumeSec = this.usingNativeAudio
        ? this.nativePositionMs / 1000
        : this.audio.currentTime || store.currentTimeMs / 1000;
      await this.playTrack(store.currentTrack, store.queue, { resumePositionSec: resumeSec });
    }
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

  private async maybeAppendAutoplayTracks() {
    if (this.autoplayLoading) return;
    const st = usePlayerStore.getState();
    if (st.guestDjMode === 'off') return;
    this.autoplayLoading = true;
    try {
      const cur = st.currentTrack;
      const inQueue = new Set(st.queue.map((t) => t.id));
      let picked: Track[] = [];

      // Primary: fetch recommendations from NetEase Heartbeat Mode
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
        } catch {
          // fallback below
        }
      }

      // Fallback: local + recent pool when offline or heartbeat returned empty
      if (picked.length === 0) {
        const pool = [...st.localTracks, ...st.recentTracks].filter((t) => !inQueue.has(t.id));
        if (pool.length > 0) {
          pool.sort(() => Math.random() - 0.5);
          picked = pool.slice(0, 5);
        }
      }

      if (picked.length > 0) {
        usePlayerStore.getState().appendTracksToQueue(picked);
        usePlayerStore.getState().showToast(`已自动续播 ${picked.length} 首`);
      }
    } finally {
      this.autoplayLoading = false;
    }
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

  private sampleDeckRms(el: HTMLAudioElement): number | null {
    const dsp = this.deckDsp.get(el);
    if (!dsp) return null;
    const buf = new Float32Array(dsp.analyser.fftSize);
    dsp.analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) {
      sum += buf[i] * buf[i];
    }
    return Math.sqrt(sum / buf.length);
  }

  private clearAudioElement(el: HTMLAudioElement) {
    try {
      el.pause();
      el.removeAttribute('src');
      el.load();
    } catch {}
  }

  private stopOutgoingFade() {
    if (this.fadeTimerId !== null) {
      window.clearInterval(this.fadeTimerId);
      this.fadeTimerId = null;
    }
    if (this.outgoingAudio) {
      this.clearAudioElement(this.outgoingAudio);
      this.outgoingAudio = null;
    }
    if (this.outgoingStems) {
      for (const el of [this.outgoingStems.drums, this.outgoingStems.bass, this.outgoingStems.other]) {
        this.clearAudioElement(el);
      }
      this.outgoingStems = null;
    }
  }

  /**
   * Transition runner:
   * - 'crossfade': classic equal-power cos/sin crossfade
   * - 'smart' (Folia Automix style): smoothstep S-curve with mid-overlap energy hold
   * Uses setInterval instead of rAF so background/tray playback never stalls fades.
   */
  private runEqualPowerFade(
    outEl: HTMLAudioElement | null,
    inEl: HTMLAudioElement,
    durationMs: number,
    mode: 'crossfade' | 'smart' = 'crossfade',
    syncOptions?: {
      startPlaybackRate?: number;
      loudnessRatio?: number;
      outStems?: OutgoingStemDecks | null;
    }
  ) {
    if (this.fadeTimerId !== null) {
      window.clearInterval(this.fadeTimerId);
      this.fadeTimerId = null;
    }
    const startAt = performance.now();
    const outStartVol = outEl ? outEl.volume : 0;
    const stInit = usePlayerStore.getState();
    const expressive = mode === 'smart' && stInit.automixExpressive;
    const effectiveDurMs = expressive ? Math.round(durationMs * 1.3) : durationMs;
    const showVisual = effectiveDurMs >= 5000 || expressive;
    if (showVisual) {
      stInit.setIsTransitioning(true);
    }

    const startRate = syncOptions?.startPlaybackRate ?? 1;
    const loudnessRatio = Math.max(0.8, Math.min(1.25, syncOptions?.loudnessRatio ?? 1));
    const outStems = syncOptions?.outStems || null;
    if (Math.abs(startRate - 1) > 0.002) {
      try {
        (inEl as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
        inEl.playbackRate = startRate;
      } catch {}
    }

    const outDsp = outEl ? this.deckDsp.get(outEl) || null : null;
    const inDsp = mode === 'smart' ? this.deckDsp.get(inEl) || null : null;

    // FlowMix DJ-style Bass Swap: start incoming track high-passed so low-end kicks never clash
    if (mode === 'smart' && inDsp && this.audioCtx) {
      inDsp.hpFilter.frequency.setValueAtTime(
        expressive ? 320 : 250,
        this.audioCtx.currentTime
      );
    }

    const step = () => {
      const store = usePlayerStore.getState();
      const targetVol = store.muted ? 0 : store.volume;
      const t = Math.min(1, Math.max(0, (performance.now() - startAt) / Math.max(150, effectiveDurMs)));

      let inGain: number;
      let outGain: number;
      if (mode === 'smart') {
        const inCut = expressive ? 0.62 : 0.72;
        const outDelay = expressive ? 0.24 : 0.18;
        const inT = Math.min(1, t / inCut);
        const outT = Math.max(0, (t - outDelay) / (1 - outDelay));
        inGain = inT * inT * (3 - 2 * inT);
        outGain = 1 - outT * outT * (3 - 2 * outT);

        // Smoothly glide beat-matched playbackRate back to 1.00x during the second half of transition
        if (Math.abs(startRate - 1) > 0.002) {
          const rateT = Math.max(0, Math.min(1, (t - 0.35) / 0.65));
          const curRate = startRate + (1 - startRate) * rateT;
          try {
            inEl.playbackRate = curRate;
          } catch {}
        }

        // Bass Swap crossover around midpoint t = 0.45..0.60
        if (this.audioCtx) {
          const nowCtx = this.audioCtx.currentTime;
          if (inDsp) {
            const hpIn =
              t < 0.42
                ? expressive
                  ? 320
                  : 250
                : t < 0.62
                ? (expressive ? 320 : 250) * (1 - (t - 0.42) / 0.2) + 18 * ((t - 0.42) / 0.2)
                : 18;
            inDsp.hpFilter.frequency.setTargetAtTime(Math.max(18, hpIn), nowCtx, 0.04);
          }
          if (outDsp) {
            const hpOut =
              t < 0.38
                ? 18
                : t < 0.65
                ? 18 + ((expressive ? 360 : 290) - 18) * ((t - 0.38) / 0.27)
                : expressive
                ? 360
                : 290;
            outDsp.hpFilter.frequency.setTargetAtTime(hpOut, nowCtx, 0.04);
          }
        }
      } else {
        inGain = Math.sin((t * Math.PI) / 2);
        outGain = Math.cos((t * Math.PI) / 2);
      }

      // Gently blend loudness ratio during overlap and release to 1.0 by the end
      const dynamicLoudness = loudnessRatio + (1 - loudnessRatio) * t;
      inEl.volume = Math.max(0, Math.min(1, targetVol * inGain * dynamicLoudness));
      if (outStems) {
        // Ultra 4-Stem DJ Mix:
        // 1. Original mix (vocals) exits cleanly by t=0.36 so vocals never clash
        // 2. Bass stem holds till midpoint then executes crisp Stem Bass-Swap at t=0.42..0.54
        // 3. Drums stem rides rhythm grid through t=0.74
        // 4. Other (harmonic/pads) stem gently rides tail through t=0.94
        const stemBlendIn = Math.min(1, t / 0.14);
        const vocalFade = Math.max(0, 1 - t / 0.36);
        const bassOut = t < 0.4 ? 1 : Math.max(0, 1 - (t - 0.4) / 0.14);
        const drumsOut = t < 0.48 ? 1 : Math.max(0, 1 - (t - 0.48) / 0.28);
        const otherOut = t < 0.58 ? 1 : Math.max(0, 1 - (t - 0.58) / 0.38);

        if (outEl) {
          outEl.volume = Math.max(0, Math.min(1, outStartVol * vocalFade * vocalFade));
        }
        outStems.bass.volume = Math.max(0, Math.min(1, outStartVol * stemBlendIn * bassOut * 0.92));
        outStems.drums.volume = Math.max(0, Math.min(1, outStartVol * stemBlendIn * drumsOut * 0.92));
        outStems.other.volume = Math.max(0, Math.min(1, outStartVol * stemBlendIn * otherOut * 0.92));
      } else if (outEl) {
        outEl.volume = Math.max(0, Math.min(1, outStartVol * outGain));
      }

      if (t >= 1) {
        if (this.fadeTimerId !== null) {
          window.clearInterval(this.fadeTimerId);
          this.fadeTimerId = null;
        }
        inEl.volume = targetVol;
        if (Math.abs(startRate - 1) > 0.002) {
          try {
            inEl.playbackRate = 1;
          } catch {}
        }
        if (inDsp && this.audioCtx) {
          inDsp.hpFilter.frequency.setValueAtTime(18, this.audioCtx.currentTime);
        }
        if (showVisual) {
          usePlayerStore.getState().setIsTransitioning(false);
        }
        if (outEl) {
          this.clearAudioElement(outEl);
          if (this.outgoingAudio === outEl) this.outgoingAudio = null;
        }
        if (outStems) {
          for (const sEl of [outStems.drums, outStems.bass, outStems.other]) {
            this.clearAudioElement(sEl);
          }
          if (this.outgoingStems === outStems) this.outgoingStems = null;
        }
      }
    };

    inEl.volume = 0;
    this.fadeTimerId = window.setInterval(step, 25);
  }

  init() {
    if (this.initialized) return;
    this.initialized = true;

    const store = usePlayerStore.getState();
    this.audio.volume = store.volume;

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
      this.pushSmtc(saved.currentTrack, false, saved.currentTimeMs || 0).catch(() => {});
      this.loadLyricsForTrack(saved.currentTrack).catch(() => {});
      this.syncCoverToDesktopLyrics(saved.currentTrack.coverUrl);
    }

    window.addEventListener('beforeunload', () => {
      usePlayerStore.getState().persistPlaybackSnapshot();
    });

    // Seamless recovery when Bluetooth headphones / USB DAC are plugged or unplugged
    if (navigator.mediaDevices?.addEventListener) {
      let devTimer: number | null = null;
      navigator.mediaDevices.addEventListener('devicechange', () => {
        if (devTimer) window.clearTimeout(devTimer);
        devTimer = window.setTimeout(async () => {
          devTimer = null;
          const st = usePlayerStore.getState();
          const curId = st.audioOutputDeviceId || 'default';
          if (curId !== 'default') {
            try {
              const all = await navigator.mediaDevices.enumerateDevices();
              const stillPresent = all.some(
                (d) => d.kind === 'audiooutput' && d.deviceId === curId
              );
              if (!stillPresent) {
                await this.setOutputDevice('default');
                st.showToast('输出设备已断开，已自动切换至系统默认');
              }
            } catch {}
          }
          if (st.isPlaying) {
            if (this.audioCtx?.state === 'suspended') {
              this.audioCtx.resume().catch(() => {});
            }
            if (this.audio.src && this.audio.paused) {
              this.audio.play().catch(() => {});
            }
          }
        }, 450);
      });
    }

    if (isTauri()) {
      syncDesktopLyricsConfig(store.desktopLyrics);
      setExternalSmtcEnabled(store.externalSmtcEnabled);
      listen<{ positionMs: number; durationMs: number; isPlaying: boolean }>(
        'native-audio-progress',
        (ev) => {
          if (!this.usingNativeAudio) return;
          const p = ev.payload;
          this.nativePositionMs = p.positionMs;
          if (p.durationMs > 0) this.nativeDurationMs = p.durationMs;
          const st = usePlayerStore.getState();
          const curTrack = st.currentTrack;
          const dur = p.durationMs > 0 ? p.durationMs : st.durationMs || curTrack?.durationMs || 0;
          st.setProgress(p.positionMs, dur);
          if (p.isPlaying !== st.isPlaying) {
            st.setIsPlaying(p.isPlaying);
          }
          const now = Date.now();
          if (curTrack && this.lastStatsTickAt > 0 && p.isPlaying) {
            const deltaSec = (now - this.lastStatsTickAt) / 1000;
            if (deltaSec > 0 && deltaSec <= 5) {
              st.addListeningSeconds(curTrack, deltaSec);
            }
          }
          this.lastStatsTickAt = now;
          if (curTrack && p.isPlaying) {
            const scrobbleThreshold = Math.min(240_000, Math.max(30_000, dur * 0.5));
            if (p.positionMs >= scrobbleThreshold) {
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
          if (curTrack && p.positionMs >= 30000) {
            const lbKey = `${curTrack.id}_${this.playSeq}`;
            if (this.lbSubmittedKey !== lbKey) {
              this.lbSubmittedKey = lbKey;
              this.submitListenBrainz(curTrack, 'single');
            }
          }
          if (now - this.smtcTickAt > 900) {
            this.smtcTickAt = now;
            syncSmtcPlayback(p.isPlaying, p.positionMs, dur);
            syncDesktopLyricsClock(p.positionMs, p.isPlaying);
          }
          if (now - this.lastPersistAt > 5000) {
            this.lastPersistAt = now;
            st.persistPlaybackSnapshot(p.positionMs);
          }
        }
      ).catch(() => {});

      listen('native-audio-ended', () => {
        if (!this.usingNativeAudio) return;
        const st = usePlayerStore.getState();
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
      }).catch(() => {});

      listen<string>('native-audio-error', (ev) => {
        if (!this.usingNativeAudio) return;
        const st = usePlayerStore.getState();
        this.usingNativeAudio = false;
        st.setWasapiExclusiveActive(false);
        st.setWasapiExclusiveDetail(null);
        st.setIsPlaying(false);
        st.showToast(ev.payload || '独占直通播放异常，请检查音频设备');
      }).catch(() => {});
      setDiscordRpcConfig(store.discordRpcEnabled, store.discordClientId);

      listen<ExternalMediaState>('external-smtc-update', (event) => {
        const ext = event.payload;
        const st = usePlayerStore.getState();
        st.setExternalMedia(ext?.active ? ext : null);
        // Only drive lyrics from external player when Melo itself is not actively playing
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
        }
        else if (action === 'seek' && typeof positionMs === 'number') {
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

      this.syncGlobalHotkeys();
    }

    this.sleepTimerTickId = window.setInterval(() => this.tickSleepTimer(), 500);
    this.loudnessTickId = window.setInterval(() => this.updateLoudnessNormalization(), 650);

    if (isTauri()) {
      listen<{ hidden: boolean }>('window-background-changed', (ev) => {
        if (ev.payload?.hidden) {
          this.waveformCache.clear();
          const st = usePlayerStore.getState();
          const hasAmbient = Object.values(st.ambientVolumes || {}).some((v) => v > 0.01);
          if (this.audio.paused && !hasAmbient && this.audioCtx?.state === 'running') {
            this.audioCtx.suspend().catch(() => {});
          }
        }
      }).catch(() => {});
    }

    // Sync cache limit & audio cache config to sidecar / Rust on startup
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

  private bindDeckEvents(el: HTMLAudioElement) {
    el.addEventListener('play', () => {
      if (el !== this.audio) return;
      if (this.idleSuspendTimer !== null) {
        window.clearTimeout(this.idleSuspendTimer);
        this.idleSuspendTimer = null;
      }
      if (this.audioCtx?.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
      const store = usePlayerStore.getState();
      store.setIsPlaying(true);
      syncSmtcPlayback(
        true,
        el.currentTime * 1000,
        (el.duration || store.durationMs / 1000) * 1000
      );
    });

    el.addEventListener('pause', () => {
      if (el !== this.audio) return;
      if (this.idleSuspendTimer !== null) {
        window.clearTimeout(this.idleSuspendTimer);
      }
      this.idleSuspendTimer = window.setTimeout(() => {
        this.idleSuspendTimer = null;
        const st = usePlayerStore.getState();
        const hasAmbient = Object.values(st.ambientVolumes || {}).some((v) => v > 0.01);
        if (this.audio.paused && !hasAmbient && this.audioCtx?.state === 'running') {
          this.audioCtx.suspend().catch(() => {});
        }
      }, 15000);
      const store = usePlayerStore.getState();
      store.setIsPlaying(false);
      syncSmtcPlayback(
        false,
        el.currentTime * 1000,
        (el.duration || store.durationMs / 1000) * 1000
      );
    });

    el.addEventListener('loadedmetadata', () => {
      if (el !== this.audio) return;
      const durMs = Math.floor((el.duration || 0) * 1000);
      if (durMs > 0) {
        usePlayerStore.getState().setProgress(Math.floor(el.currentTime * 1000), durMs);
        syncSmtcPlayback(!el.paused, el.currentTime * 1000, durMs);
      }
    });

    el.addEventListener('timeupdate', () => {
      if (el !== this.audio) return;
      const store = usePlayerStore.getState();
      const curTrack = store.currentTrack;
      const cueStartMs = curTrack?.cueStartMs || 0;
      const cueEndMs = curTrack?.cueEndMs || 0;
      const rawPosMs = Math.floor(el.currentTime * 1000);
      const posMs = cueStartMs > 0 ? Math.max(0, rawPosMs - cueStartMs) : rawPosMs;
      const durMs =
        cueEndMs > cueStartMs
          ? cueEndMs - cueStartMs
          : Math.floor((el.duration || 0) * 1000) || store.durationMs;
      store.setProgress(posMs, durMs);

      // A-B Loop repeat check
      if (
        store.abLoopStartMs !== null &&
        store.abLoopEndMs !== null &&
        store.abLoopEndMs > store.abLoopStartMs + 500 &&
        posMs >= store.abLoopEndMs
      ) {
        this.seek(store.abLoopStartMs);
        return;
      }

      // CUE virtual track end check
      if (cueEndMs > cueStartMs && rawPosMs >= cueEndMs - 120 && !el.paused) {
        const cueKey = `cue_${curTrack?.id}_${this.playSeq}`;
        if (this.autoCrossfadeTriggeredFor !== cueKey) {
          this.autoCrossfadeTriggeredFor = cueKey;
          this.next(false);
          return;
        }
      }

      // Gapless standby preload (when transitionMode === 'off' and gaplessEnabled)
      if (
        store.gaplessEnabled &&
        store.transitionMode === 'off' &&
        store.playMode !== 'single' &&
        !el.paused &&
        Number.isFinite(el.duration) &&
        el.duration - el.currentTime <= 7 &&
        store.queue.length > 1
      ) {
        const nextIdx =
          store.currentIndex + 1 < store.queue.length
            ? store.currentIndex + 1
            : store.playMode === 'loop'
            ? 0
            : -1;
        const nextTrack = nextIdx >= 0 ? store.queue[nextIdx] : null;
        if (nextTrack && nextTrack.id !== this.standbyTrackId && nextTrack.source === 'local' && nextTrack.localPath) {
          this.standbyTrackId = nextTrack.id;
          const standby = new Audio();
          standby.preload = 'auto';
          standby.src = toLocalAudioStreamUrl(nextTrack.localPath);
          standby.load();
          this.standbyAudio = standby;
        }
      }

      // ListenBrainz single listen submit after 30s
      if (curTrack && posMs >= 30000) {
        const lbKey = `${curTrack.id}_${this.playSeq}`;
        if (this.lbSubmittedKey !== lbKey) {
          this.lbSubmittedKey = lbKey;
          this.submitListenBrainz(curTrack, 'single');
        }
      }

      // Smart Transition / Crossfade near track ending (with network preload lead time)
      const mode = store.transitionMode;
      const leadSec =
        mode === 'smart'
          ? store.crossfadeSeconds + (store.automixExpressive ? 4.2 : 2.8)
          : store.crossfadeSeconds + 1.6;
      if (
        mode !== 'off' &&
        !store.sleepTimerAfterTrack &&
        store.playMode !== 'single' &&
        store.queue.length > 1 &&
        !el.paused &&
        Number.isFinite(el.duration) &&
        el.duration > leadSec + 6
      ) {
        const remainingSec = el.duration - el.currentTime;
        const trackKey = `${store.currentTrack?.id || ''}_${this.playSeq}`;

        // FlowMix Pro / Ultra: use analyzed outro cliff + beat_this downbeat alignment; Lite: real-time RMS drop
        let earlyOutroTrigger = false;
        if (
          mode === 'smart' &&
          (store.flowMixProfile === 'pro' || store.flowMixProfile === 'ultra') &&
          this.currentMixProfile &&
          this.currentMixProfile.trackId === store.currentTrack?.id
        ) {
          let proTriggerAt = Math.max(
            12,
            this.currentMixProfile.outroCueSec - (store.automixExpressive ? 2.4 : 1.4)
          );
          // Ultra: snap trigger cue to nearest beat_this downbeat when available
          if (store.flowMixProfile === 'ultra' && store.currentTrack?.id) {
            const stem = this.outroStemsMap.get(store.currentTrack.id);
            if (stem?.downbeats && stem.downbeats.length > 0) {
              const nearest = stem.downbeats.find((db) => db >= proTriggerAt - 1.2 && db <= el.duration - 3.5);
              if (nearest) proTriggerAt = nearest;
            }
          }
          if (el.currentTime >= proTriggerAt) {
            earlyOutroTrigger = true;
          }
        } else if (mode === 'smart' && remainingSec <= 18 && remainingSec > leadSec) {
          const rms = this.sampleDeckRms(el);
          const threshold = store.automixExpressive ? 0.048 : 0.026;
          if (rms !== null && rms < threshold) {
            this.lowOutroStreak++;
            if (this.lowOutroStreak >= 2) earlyOutroTrigger = true;
          } else {
            this.lowOutroStreak = 0;
          }
        } else {
          this.lowOutroStreak = 0;
        }

        if (
          (remainingSec <= leadSec || earlyOutroTrigger) &&
          remainingSec > 0.5 &&
          this.autoCrossfadeTriggeredFor !== trackKey
        ) {
          this.autoCrossfadeTriggeredFor = trackKey;
          this.lowOutroStreak = 0;
          this.next(true);
          return;
        }
      }

      const now = Date.now();
      if (now - this.smtcTickAt > 1500) {
        this.smtcTickAt = now;
        syncSmtcPlayback(!el.paused, posMs, durMs);
      }
      if (now - this.lastPersistAt > 3000) {
        this.lastPersistAt = now;
        store.persistPlaybackSnapshot(posMs);
      }
      if (!el.paused && store.currentTrack && now - this.lastStatsTickAt >= 5000) {
        this.lastStatsTickAt = now;
        store.addListeningSeconds(store.currentTrack, 5);
        // Trigger Last.fm scrobble once played past 30s
        const lf = store.lastFm;
        const scrobbleId = `${store.currentTrack.id}_${this.playSeq}`;
        if (
          lf.enabled &&
          lf.apiKey &&
          lf.apiSecret &&
          lf.sessionKey &&
          posMs >= 30000 &&
          this.scrobbledKey !== scrobbleId
        ) {
          this.scrobbledKey = scrobbleId;
          lastFmApi
            .scrobble({
              apiKey: lf.apiKey,
              apiSecret: lf.apiSecret,
              sessionKey: lf.sessionKey,
              artist: store.currentTrack.artist,
              track: store.currentTrack.title,
              album: store.currentTrack.album,
              method: 'track.scrobble',
            })
            .catch(() => {});
        }
      }
    });

    el.addEventListener('ended', () => {
      if (el !== this.audio) return;
      const store = usePlayerStore.getState();
      if (store.sleepTimerAfterTrack) {
        store.clearSleepTimer();
        store.setIsPlaying(false);
        store.showToast('当前歌曲播放完毕，已按睡眠定时自动暂停');
        return;
      }
      if (store.playMode === 'single') {
        el.currentTime = 0;
        el.play().catch(() => {});
      } else {
        this.next(false);
      }
    });

    el.addEventListener('error', () => {
      if (el !== this.audio) return;
      if (!el.getAttribute('src')) return;
      const store = usePlayerStore.getState();
      const meta = store.activePlaybackMeta;
      const track = store.currentTrack;
      if (track?.source === 'netease' && track.rawId && isSkyLevel(meta?.level) && isDecodeFailure(null, el.error?.code)) {
        void this.fallbackFromSky(track, this.playSeq, el.currentTime || store.currentTimeMs / 1000).then((ok) => {
          if (!ok) {
            store.setIsLoadingTrack(false);
            store.setIsPlaying(false);
            store.showToast('沉浸环绕声无法解码，且无可用降级音质');
          }
        });
        return;
      }
      store.setIsLoadingTrack(false);
      store.setIsPlaying(false);
    });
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
    window.setTimeout(async () => {
      try {
        const s = await getSmtcStatus();
        usePlayerStore.getState().setSmtcStatus(s);
      } catch {}
    }, 600);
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

  /**
   * Smartly match missing album & cover art for a local track from online sources.
   * When writeToFile is true, embeds matched metadata & cover back into the audio file via Rust lofty.
   */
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
      } else {
        setDesktopLyricsCover(0, 0, []);
      }
    });
  }


  /** Sky (E-AC-3) stream undecodable on this client: downgrade quality, then LX. */
  private async fallbackFromSky(track: Track, seq: number, resumeSec: number, fadeMs = 0): Promise<boolean> {
    if (!track.rawId) return false;
    const key = `${track.id}:${seq}`;
    if (this.skyFallbackKey === key) return false;
    this.skyFallbackKey = key;
    const store = usePlayerStore.getState();
    for (const level of NETEASE_SKY_DOWNGRADE_LEVELS) {
      if (seq !== this.playSeq) return false;
      try {
        const res = await neteaseApi.songUrl(track.rawId, level);
        if (!res.url || res.isTrial || isSkyLevel(res.level)) continue;
        const badge = resolveQualityBadge({
          level: res.level,
          format: res.type,
          bitrateKbps: res.bitrate,
          url: res.url,
        });
        const detail = [res.type ? res.type.toUpperCase() : '', res.bitrate ? `${res.bitrate} kbps` : '']
          .filter(Boolean)
          .join(' · ');
        await this.startStreamAt(res.url, {
          sourceName: '网易云', badgeLabel: badge.label, badgeTier: badge.tier,
          detailText: detail,
          level: res.level || inferLevelFromTier(badge.tier), activeEngine: 'netease',
        }, seq, resumeSec, fadeMs);
        store.showToast(`沉浸环绕声无法解码，已自动切换至 ${badge.label}`);
        return true;
      } catch { /* try next level */ }
    }
    if (store.autoLxFallback && store.activeLxSourceId) {
      try {
        const lxRes = await lxApi.resolveMusicUrl({
          platform: 'wy', quality: store.lxQuality,
          musicInfo: { songmid: track.rawId, id: track.rawId, name: track.title, singer: track.artist, albumName: track.album, interval: track.durationMs },
        });
        const badge = resolveQualityBadge({ level: lxRes.quality, url: lxRes.url });
        await this.startStreamAt(lxRes.url, {
          sourceName: `LX·${lxRes.sourceName}`, badgeLabel: badge.label, badgeTier: badge.tier,
          detailText: lxRes.quality.toUpperCase(), level: lxRes.quality, activeEngine: 'lx',
          lxSourceId: store.activeLxSourceId, lxPlatform: 'wy',
        }, seq, resumeSec, fadeMs);
        store.showToast('沉浸环绕声无法解码，已自动换源播放');
        return true;
      } catch { /* fall through */ }
    }
    return false;
  }

  /** If a sky stream stalls without progressing, treat it as undecodable and downgrade. */
  private watchSkyStall(track: Track, seq: number) {
    const startPos = this.audio.currentTime;
    window.setTimeout(() => {
      const store = usePlayerStore.getState();
      if (seq !== this.playSeq || store.currentTrack?.id !== track.id) return;
      if (!store.isPlaying || !isSkyLevel(store.activePlaybackMeta?.level)) return;
      if (this.audio.currentTime <= startPos + 0.5 && this.audio.readyState < 3) {
        void this.fallbackFromSky(track, seq, this.audio.currentTime || store.currentTimeMs / 1000);
      }
    }, 8000);
  }

  private async startStreamAt(
    url: string,
    meta: PlaybackMetaBadge,
    seq: number,
    seekToSec = 0,
    fadeDurationMs = 0
  ) {
    const store = usePlayerStore.getState();
    if (seq !== this.playSeq) return;
    if (isTauri()) {
      await initSidecarToken();
      if (seq !== this.playSeq) return;
    }

    store.setActivePlaybackMeta(meta);
    store.setActivePlaybackLabel(`${meta.sourceName} · ${meta.badgeLabel} ${meta.detailText}`.trim());

    const prevDeck = this.audio;
    const mode = store.transitionMode;
    const useFlowDsp = mode === 'smart';
    const needAudioDsp =
      useFlowDsp ||
      store.loudnessNormalization ||
      store.playerSpectrumEnabled ||
      store.eqEnabled ||
      store.crossfeedMode !== 'off';
    const useCrossfade =
      fadeDurationMs > 0 && mode !== 'off' && !prevDeck.paused && Boolean(prevDeck.src);

    const currentTrack = store.currentTrack;
    const isRemoteHttp = /^https?:\/\//i.test(url) && !url.startsWith(SIDECAR_BASE);
    const useAudioProxy = isRemoteHttp && (needAudioDsp || store.audioCacheEnabled);
    const needCors = useAudioProxy || (needAudioDsp && !isRemoteHttp);

    if (useCrossfade) {
      this.stopOutgoingFade();
      this.outgoingAudio = prevDeck;
      this.audio = this.createDeck(needCors);
    } else {
      this.stopOutgoingFade();
      const hasCors = this.audio.crossOrigin === 'anonymous';
      if (needCors && !hasCors) {
        this.clearAudioElement(this.audio);
        this.audio = this.createDeck(true);
      } else if (!needCors && hasCors) {
        this.clearAudioElement(this.audio);
        this.audio = this.createDeck(false);
      }
    }

    let activeDeck = this.audio;
    const cacheKey =
      store.audioCacheEnabled && currentTrack && currentTrack.source !== 'local'
        ? `${currentTrack.source}:${currentTrack.rawId || currentTrack.id}:${meta.level || meta.badgeLabel}`
        : '';

    // Route remote HTTP streams through local CORS-enabled audio proxy (with disk audio cache when enabled)
    let playUrl = useAudioProxy
      ? withSidecarToken(
          `${SIDECAR_BASE}/api/audio-proxy?url=${encodeURIComponent(url)}${
            cacheKey ? `&cacheKey=${encodeURIComponent(cacheKey)}` : ''
          }`
        )
      : withSidecarToken(url);

    // Optional RAM Cache playback for local tracks (zero disk seek)
    if (currentTrack?.source === 'local' && store.ramPreloadEnabled) {
      playUrl = await this.resolveRamPreloadedUrl(currentTrack, playUrl);
      if (seq !== this.playSeq) return;
    }

    // Stop any previous WASAPI exclusive session before starting next stream
    if (this.usingNativeAudio) {
      await nativeAudioApi.stop();
      this.usingNativeAudio = false;
      if (seq !== this.playSeq) return;
    }

    // Attempt true Rust WASAPI Exclusive DAC pass-through when enabled
    if (isTauri() && store.wasapiExclusiveEnabled) {
      this.stopOutgoingFade();
      this.clearAudioElement(this.audio);
      this.clearStandbyDeck();
      try {
        const status = await nativeAudioApi.play({
          localPath: currentTrack?.source === 'local' ? currentTrack.localPath : undefined,
          url: currentTrack?.source === 'local' ? undefined : playUrl,
          deviceId: store.audioOutputDeviceId,
          startSec: seekToSec > 0.2 ? seekToSec : 0,
          volume: store.volume,
          muted: store.muted,
        });
        if (seq !== this.playSeq) {
          await nativeAudioApi.stop();
          return;
        }
        this.usingNativeAudio = true;
        this.nativePositionMs = Math.floor(Math.max(0, seekToSec) * 1000);
        this.nativeDurationMs = currentTrack?.durationMs || 0;
        this.currentPlayUrl = playUrl;
        this.currentRawUrl = url;
        store.clearAbLoop();
        store.setWasapiExclusiveActive(true);
        store.setWasapiExclusiveDetail(status);
        store.setIsLoadingTrack(false);
        store.setIsPlaying(true);
        if (currentTrack) {
          this.submitListenBrainz(currentTrack, 'playing_now');
        }
        this.scheduleNextTrackPrefetch();
        return;
      } catch (err: any) {
        if (seq !== this.playSeq) return;
        store.setWasapiExclusiveActive(false);
        store.setWasapiExclusiveDetail(null);
        const msg = String(err?.message || err || '独占模式初始化失败');
        store.showToast(`独占直通未启用，已回退系统共享输出：${msg}`);
      }
    } else if (store.wasapiExclusiveActive || store.wasapiExclusiveDetail) {
      store.setWasapiExclusiveActive(false);
      store.setWasapiExclusiveDetail(null);
    }

    // Fast path: promote preloaded standby deck when URL and CORS mode match (instant track switch)
    if (
      !useCrossfade &&
      this.standbyAudio &&
      !this.standbyAudio.error &&
      this.standbyPlayUrl === playUrl &&
      this.standbyAudio.readyState >= 2 &&
      Boolean(this.standbyAudio.crossOrigin === 'anonymous') === needCors
    ) {
      const promoted = this.promoteStandbyDeck();
      if (promoted) {
        this.clearAudioElement(this.audio);
        this.audio = promoted;
        this.currentPlayUrl = playUrl;
        this.currentRawUrl = url;
        store.clearAbLoop();
        if (currentTrack) {
          this.submitListenBrainz(currentTrack, 'playing_now');
        }
        this.audio.volume = store.muted ? 0 : store.volume;
        if (needAudioDsp) {
          this.ensureDeckDsp(this.audio);
        }
        if (seekToSec > 0.5 && Number.isFinite(this.audio.duration)) {
          this.audio.currentTime = Math.min(seekToSec, Math.max(0, this.audio.duration - 1));
        }
        await this.audio.play();
        if (seq !== this.playSeq) return;
        store.setIsLoadingTrack(false);
        store.setIsPlaying(true);
        this.scheduleNextTrackPrefetch();
        return;
      }
    }

    this.currentPlayUrl = playUrl;
    this.currentRawUrl = url;
    this.clearStandbyDeck();
    store.clearAbLoop();
    if (currentTrack) {
      this.submitListenBrainz(currentTrack, 'playing_now');
    }

    const currentTrackId = store.currentTrack?.id || '';
    const isUltraMode = useFlowDsp && store.flowMixProfile === 'ultra';
    const isProMode = useFlowDsp && (store.flowMixProfile === 'pro' || isUltraMode);
    const prevTrackId = useCrossfade ? this.currentMixProfile?.trackId || '' : '';
    const prevProfile = useCrossfade ? this.currentMixProfile : null;
    const prevPosSec = useCrossfade && prevDeck ? prevDeck.currentTime : 0;
    this.outgoingMixProfile = prevProfile;
    this.currentMixProfile = currentTrackId ? getCachedMixProfile(currentTrackId) : null;

    // FlowMix Pro / Ultra: async deep audio analysis (BPM, intro silence trim, outro cliff, loudness)
    if (isProMode && currentTrackId) {
      if (!this.currentMixProfile) {
        const analysisPromise = analyzeTrackForFlowMix(currentTrackId, playUrl);
        if (useCrossfade && fadeDurationMs >= 1500) {
          const quick = await Promise.race([
            analysisPromise,
            new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1200)),
          ]);
          if (seq !== this.playSeq) return;
          if (quick) {
            this.currentMixProfile = quick;
          }
        }
        analysisPromise
          .then((profile) => {
            if (profile && usePlayerStore.getState().currentTrack?.id === currentTrackId) {
              this.currentMixProfile = profile;
              const bpmText = profile.bpm > 0 ? `${Math.round(profile.bpm)} BPM` : '自由节拍';
              const tag = isUltraMode ? 'Ultra' : 'Pro';
              usePlayerStore
                .getState()
                .setLastMixStatus(`${tag} 已分析 · ${bpmText} · 尾奏 ${Math.round(profile.outroCueSec)}s`);
            }
          })
          .catch(() => {});
      }

      // FlowMix Ultra: pre-separate current track's outro into 4 stems + beat_this downbeats (non-blocking)
      if (isUltraMode && !this.outroStemsMap.has(currentTrackId)) {
        this.requestUltraStemsForTrack(currentTrackId, url, store.currentTrack?.localPath, (store.currentTrack?.durationMs || 0) / 1000);
      }
    } else if (useFlowDsp) {
      store.setLastMixStatus('Lite · 尾奏响度感知 + Bass-Swap');
    }

    activeDeck.src = playUrl;
    activeDeck.volume = useCrossfade ? 0 : store.muted ? 0 : store.volume;
    this.currentLoudnessGain = 1;
    if (needAudioDsp) {
      const dsp = this.ensureDeckDsp(activeDeck);
      if (dsp && this.audioCtx) {
        if (!useCrossfade) {
          dsp.hpFilter.frequency.setValueAtTime(18, this.audioCtx.currentTime);
        }
        dsp.loudnessGain.gain.setValueAtTime(1, this.audioCtx.currentTime);
      }
    }

    // Determine intro entry seek time: FlowMix Pro uses real measured silence trim; Lite uses gentle heuristic
    const inProfile = this.currentMixProfile;
    const effectiveSeekSec =
      seekToSec > 0.5
        ? seekToSec
        : useCrossfade && mode === 'smart' && fadeDurationMs >= 1500
        ? isProMode && inProfile && inProfile.introEntrySec > 0.35
          ? inProfile.introEntrySec
          : store.automixExpressive
          ? 1.9
          : 1.2
        : 0;

    if (effectiveSeekSec > 0.5) {
      const onMeta = () => {
        if (Number.isFinite(activeDeck.duration) && activeDeck.duration > 35) {
          activeDeck.currentTime = Math.min(effectiveSeekSec, Math.max(0, activeDeck.duration - 1));
        }
        activeDeck.removeEventListener('loadedmetadata', onMeta);
      };
      activeDeck.addEventListener('loadedmetadata', onMeta);
    }

    try {
      await activeDeck.play();
    } catch (playErr: any) {
      if (seq !== this.playSeq) return;
      const errMsg = String(playErr?.message || '');
      const isNoSource =
        playErr?.name === 'NotSupportedError' ||
        /no supported source|failed to load/i.test(errMsg);
      if (isNoSource && useAudioProxy && isRemoteHttp) {
        // Retry once directly without local proxy / CORS mode (avoids strict CDN or proxy MIME mismatch)
        this.clearAudioElement(activeDeck);
        const directDeck = this.createDeck(false);
        this.audio = directDeck;
        activeDeck = directDeck;
        activeDeck.src = url;
        activeDeck.volume = useCrossfade ? 0 : store.muted ? 0 : store.volume;
        this.currentPlayUrl = url;
        await activeDeck.play();
      } else {
        throw playErr;
      }
    }
    if (seq !== this.playSeq) return;

    if (useCrossfade) {
      let startPlaybackRate = 1;
      let loudnessRatio = 1;
      let outStems: OutgoingStemDecks | null = null;
      const prevStem = isUltraMode && prevTrackId ? this.outroStemsMap.get(prevTrackId) : null;

      // Ultra AI: spin up 3 vocal-free stems (drums, bass, other) synced to outgoing track position
      if (prevStem && prevStem.ok && prevStem.drumsUrl && prevStem.bassUrl && prevStem.otherUrl) {
        try {
          const offset = Math.max(0, prevPosSec - (prevStem.offsetSec || 0));
          const mkStem = (src: string) => {
            const el = new Audio(src);
            el.crossOrigin = 'anonymous';
            el.volume = 0;
            el.currentTime = offset;
            return el;
          };
          const drums = mkStem(prevStem.drumsUrl);
          const bass = mkStem(prevStem.bassUrl);
          const other = mkStem(prevStem.otherUrl);
          await Promise.all([drums.play(), bass.play(), other.play()]);
          outStems = { drums, bass, other };
          this.outgoingStems = outStems;
        } catch {
          outStems = null;
        }
      }

      if (isProMode && prevProfile && inProfile) {
        const outBpm = prevStem?.bpm && prevStem.bpm > 0 ? prevStem.bpm : prevProfile.bpm;
        startPlaybackRate = computeBeatSyncRate(outBpm, inProfile.bpm);
        if (prevProfile.bodyRms > 0.01 && inProfile.bodyRms > 0.01) {
          loudnessRatio = Math.max(0.8, Math.min(1.25, prevProfile.bodyRms / inProfile.bodyRms));
        }
        const parts: string[] = [
          outStems
            ? prevStem?.beatEngine === 'beat_this'
              ? 'Ultra 4轨+beat_this'
              : 'Ultra 4轨'
            : isUltraMode
            ? 'Ultra(回退Pro)'
            : 'Pro',
        ];
        if (outBpm > 0 && inProfile.bpm > 0) {
          parts.push(`${Math.round(outBpm)}→${Math.round(inProfile.bpm)} BPM`);
        }
        if (Math.abs(startPlaybackRate - 1) > 0.004) {
          parts.push(`对拍 ${startPlaybackRate.toFixed(2)}x`);
        }
        if (effectiveSeekSec > 0.5) {
          parts.push(`跳前奏 ${effectiveSeekSec.toFixed(1)}s`);
        }
        store.setLastMixStatus(parts.join(' · '));
      }

      this.runEqualPowerFade(
        this.outgoingAudio,
        activeDeck,
        fadeDurationMs,
        mode === 'smart' ? 'smart' : 'crossfade',
        { startPlaybackRate, loudnessRatio, outStems }
      );
    }

    store.setIsLoadingTrack(false);
    store.setIsPlaying(true);
    this.scheduleNextTrackPrefetch();
  }

  private scheduleNextTrackPrefetch() {
    if (this.prefetchTimerId) {
      window.clearTimeout(this.prefetchTimerId);
      this.prefetchTimerId = null;
    }
    this.prefetchTimerId = window.setTimeout(() => {
      this.prefetchTimerId = null;
      const store = usePlayerStore.getState();
      if (!store.sidecarOnline || store.playMode === 'single' || store.queue.length < 2) return;
      const nextIdx =
        store.currentIndex + 1 < store.queue.length
          ? store.currentIndex + 1
          : store.playMode === 'loop'
          ? 0
          : -1;
      const nextTrack = nextIdx >= 0 ? store.queue[nextIdx] : null;
      if (!nextTrack) return;

      const preloadStandby = (urlToPreload: string, needsCors: boolean) => {
        if (store.wasapiExclusiveEnabled || store.transitionMode !== 'off') return;
        if (this.standbyPlayUrl === urlToPreload) return;
        this.clearStandbyDeck();
        const standby = new Audio();
        standby.preload = 'auto';
        if (needsCors) {
          standby.crossOrigin = 'anonymous';
        }
        const sinkId = store.audioOutputDeviceId;
        if (sinkId && sinkId !== 'default') {
          this.applySinkIdToElement(standby, sinkId);
        }
        standby.src = urlToPreload;
        standby.load();
        this.standbyAudio = standby;
        this.standbyTrackId = nextTrack.id;
        this.standbyPlayUrl = urlToPreload;
      };

      const needStandbyDsp =
        store.loudnessNormalization ||
        store.playerSpectrumEnabled ||
        store.eqEnabled ||
        store.crossfeedMode !== 'off';

      if (nextTrack.source === 'local' && nextTrack.localPath) {
        const localUrl = store.sidecarOnline
          ? toLocalAudioStreamUrl(nextTrack.localPath)
          : toAssetUrl(nextTrack.localPath);
        preloadStandby(localUrl, needStandbyDsp);
        return;
      }

      if (nextTrack.source === 'netease' && nextTrack.rawId) {
        const key = `wy:${nextTrack.rawId}:${store.neteaseQuality}`;
        if (this.prefetchedTrackKey === key) return;
        this.prefetchedTrackKey = key;
        neteaseApi
          .songUrl(nextTrack.rawId, store.neteaseQuality)
          .then((res) => {
            if (!res.url || res.isTrial) return;
            const cacheKey = `netease:${nextTrack.rawId}:${res.level || store.neteaseQuality}`;
            if (store.audioCacheEnabled) {
              cacheApi.prefetch(cacheKey, res.url).catch(() => {});
              preloadStandby(
                withSidecarToken(
                  `${SIDECAR_BASE}/api/audio-proxy?url=${encodeURIComponent(res.url)}&cacheKey=${encodeURIComponent(cacheKey)}`
                ),
                true
              );
            } else if (!needStandbyDsp) {
              preloadStandby(withSidecarToken(res.url), false);
            }
          })
          .catch(() => {});
        return;
      }

      if (nextTrack.source === 'lx') {
        const key = `lx:${nextTrack.lxPlatform || 'wy'}:${nextTrack.rawId || nextTrack.id}:${store.lxQuality}`;
        if (this.prefetchedTrackKey === key) return;
        this.prefetchedTrackKey = key;
        lxApi
          .resolveMusicUrl({
            platform: nextTrack.lxPlatform || 'wy',
            quality: store.lxQuality,
            musicInfo: {
              songmid: nextTrack.rawId || nextTrack.id,
              id: nextTrack.rawId || nextTrack.id,
              name: nextTrack.title,
              singer: nextTrack.artist,
              albumName: nextTrack.album,
              interval: nextTrack.durationMs,
            },
          })
          .then((res) => {
            if (!res.ok || !res.url) return;
            const cacheKey = `lx:${nextTrack.rawId || nextTrack.id}:${res.quality || store.lxQuality}`;
            if (store.audioCacheEnabled) {
              cacheApi.prefetch(cacheKey, res.url).catch(() => {});
            }
          })
          .catch(() => {});
      }
    }, 900);
  }

  private requestUltraStemsForTrack(
    trackId: string,
    rawUrl: string,
    localPath?: string,
    durationSec = 0
  ) {
    automixAiApi
      .requestStems({
        trackId,
        audioUrl: /^https?:\/\//i.test(rawUrl) ? rawUrl : undefined,
        localPath,
        mode: 'outro',
        durationSec,
      })
      .then((stem) => {
        if (stem && stem.ok && stem.drumsUrl && stem.bassUrl && stem.otherUrl) {
          this.outroStemsMap.set(trackId, stem);
          if (this.outroStemsMap.size > 10) {
            const firstKey = this.outroStemsMap.keys().next().value;
            if (firstKey) this.outroStemsMap.delete(firstKey);
          }
          if (usePlayerStore.getState().currentTrack?.id === trackId) {
            const beatTag =
              stem.beatEngine === 'beat_this' && stem.bpm
                ? `beat_this ${Math.round(stem.bpm)} BPM`
                : 'htdemucs 4-stem';
            usePlayerStore.getState().setLastMixStatus(`Ultra 就绪 · ${beatTag}`);
          }
        }
      })
      .catch(() => {});
  }

  reanalyzeCurrentTrackForFlowMix() {
    const store = usePlayerStore.getState();
    const track = store.currentTrack;
    if (!track || !this.currentPlayUrl || store.transitionMode !== 'smart') return;
    if (store.flowMixProfile === 'lite') {
      store.setLastMixStatus('Lite · 尾奏响度感知 + Bass-Swap');
      return;
    }
    const isUltra = store.flowMixProfile === 'ultra';
    analyzeTrackForFlowMix(track.id, this.currentPlayUrl)
      .then((profile) => {
        if (profile && usePlayerStore.getState().currentTrack?.id === track.id) {
          this.currentMixProfile = profile;
          const bpmText = profile.bpm > 0 ? `${Math.round(profile.bpm)} BPM` : '自由节拍';
          usePlayerStore
            .getState()
            .setLastMixStatus(`${isUltra ? 'Ultra' : 'Pro'} 已分析 · ${bpmText} · 尾奏 ${Math.round(profile.outroCueSec)}s`);
        }
      })
      .catch(() => {});

    if (isUltra && !this.outroStemsMap.has(track.id)) {
      this.requestUltraStemsForTrack(track.id, this.currentRawUrl, track.localPath, (track.durationMs || 0) / 1000);
    }
  }

  async playTrack(
    track: Track,
    queue?: Track[],
    options?: { autoCrossfade?: boolean; resumePositionSec?: number; keepPersonalFm?: boolean }
  ) {
    const seq = ++this.playSeq;
    if (this.prefetchTimerId) {
      window.clearTimeout(this.prefetchTimerId);
      this.prefetchTimerId = null;
    }
    const store = usePlayerStore.getState();
    const resumeSec = Math.max(0, options?.resumePositionSec || 0);
    this.pendingResumeSec = 0;

    if (queue && queue.length > 0) {
      if (!options?.keepPersonalFm && store.personalFmActive) {
        store.setPersonalFmActive(false);
      }
      const idx = queue.findIndex((t) => t.id === track.id);
      store.setQueueAndTrack(queue, idx >= 0 ? idx : 0);
    } else {
      const existingIdx = store.queue.findIndex((t) => t.id === track.id);
      if (existingIdx >= 0) {
        store.setQueueAndTrack(store.queue, existingIdx);
      } else {
        store.setQueueAndTrack([track, ...store.queue], 0);
      }
    }

    const postSt = usePlayerStore.getState();
    if (
      postSt.personalFmActive &&
      postSt.queue.length - 1 - postSt.currentIndex <= 3
    ) {
      this.replenishPersonalFm(2).catch(() => {});
    }

    const fadeMs =
      resumeSec > 0 || store.transitionMode === 'off'
        ? 0
        : options?.autoCrossfade
        ? store.crossfadeSeconds * 1000
        : 600;

    store.setIsLoadingTrack(true);
    store.setActivePlaybackMeta(null);
    store.setProgress(Math.floor(resumeSec * 1000), track.durationMs);
    store.pushRecentTrack(track);
    store.recordTrackPlay(track);
    store.persistPlaybackSnapshot(Math.floor(resumeSec * 1000));
    this.lastStatsTickAt = Date.now();
    this.lastExternalKey = '';

    this.syncCoverToDesktopLyrics(track.coverUrl);
    if (store.discordRpcEnabled) {
      updateDiscordRpcActivity({
        title: track.title,
        artist: track.artist,
        album: track.album || '',
        isPlaying: true,
        remainingSec: Math.max(0, Math.floor((track.durationMs - resumeSec * 1000) / 1000)),
      });
    }
    if (store.lastFm.enabled && store.lastFm.apiKey && store.lastFm.apiSecret && store.lastFm.sessionKey) {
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
    if (store.transitionMode === 'off' || resumeSec > 0) {
      this.stopOutgoingFade();
      this.audio.pause();
    }

    this.pushSmtc(track, true, Math.floor(resumeSec * 1000));
    this.loadLyricsForTrack(track).catch(() => {});

    try {
      if (track.source === 'local' && track.localPath) {
        // Auto-match missing cover/album metadata in background for local tracks
        if (
          store.sidecarOnline &&
          (!track.coverUrl || !track.album || track.album === '本地音乐') &&
          !this.localAutoMatchedIds.has(track.id)
        ) {
          this.localAutoMatchedIds.add(track.id);
          this.smartMatchLocalTrackMeta(track, false).catch(() => {});
        }
        const badge = resolveQualityBadge({
          format: track.format,
          bitrateKbps: track.bitrateKbps,
          sampleRateHz: track.sampleRateHz,
          bitDepth: track.bitDepth,
          lossless: track.lossless,
        });
        const detail = [
          track.format,
          track.bitrateKbps ? `${track.bitrateKbps}kbps` : '',
          track.sampleRateHz ? `${(track.sampleRateHz / 1000).toFixed(1)}kHz` : '',
        ]
          .filter(Boolean)
          .join(' ');
        // Stream via local HTTP Range server instead of asset.localhost to avoid WebView2 CORS/IPC freezes
        const localUrl = store.sidecarOnline
          ? toLocalAudioStreamUrl(track.localPath)
          : toAssetUrl(track.localPath);
        await this.startStreamAt(
          localUrl,
          {
            sourceName: '本地',
            badgeLabel: badge.label,
            badgeTier: badge.tier,
            detailText: detail,
            activeEngine: 'local',
          },
          seq,
          resumeSec,
          fadeMs
        );
        return;
      }

      if (track.source === 'cloud' && track.audioUrl) {
        const badge = resolveQualityBadge({
          format: track.format,
          bitrateKbps: track.bitrateKbps,
          sampleRateHz: track.sampleRateHz,
          bitDepth: track.bitDepth,
          lossless: track.lossless,
        });
        const detail = [
          track.format,
          track.bitrateKbps ? `${track.bitrateKbps}kbps` : '',
          track.sampleRateHz ? `${(track.sampleRateHz / 1000).toFixed(1)}kHz` : '',
        ]
          .filter(Boolean)
          .join(' ');
        await this.startStreamAt(
          track.audioUrl,
          {
            sourceName: track.cloudServerName || '私有云',
            badgeLabel: badge.label,
            badgeTier: badge.tier,
            detailText: detail,
            activeEngine: 'cloud',
          },
          seq,
          resumeSec,
          fadeMs
        );
        return;
      }

      if (track.source === 'lx') {
        const resolveLx = () =>
          lxApi.resolveMusicUrl({
            platform: track.lxPlatform || 'wy',
            quality: store.lxQuality,
            musicInfo: {
              songmid: track.rawId || track.id,
              id: track.rawId || track.id,
              name: track.title,
              singer: track.artist,
              albumName: track.album,
              interval: track.durationMs,
            },
          });
        const startLx = async (res: { url: string; quality: string; sourceName: string }) => {
          const badge = resolveQualityBadge({ level: res.quality, url: res.url });
          await this.startStreamAt(
            res.url,
            {
              sourceName: res.sourceName,
              badgeLabel: badge.label,
              badgeTier: badge.tier,
              detailText: res.quality.toUpperCase(),
              level: res.quality,
              activeEngine: 'lx',
              lxSourceId: store.activeLxSourceId || undefined,
              lxPlatform: track.lxPlatform || 'wy',
            },
            seq,
            resumeSec,
            fadeMs
          );
        };
        const res = await resolveLx();
        try {
          await startLx(res);
        } catch (err: any) {
          const msg = String(err?.message || '');
          if (
            seq === this.playSeq &&
            (err?.name === 'NotSupportedError' || /no supported source|failed to load/i.test(msg))
          ) {
            invalidateLxUrlCache();
            const freshRes = await resolveLx();
            await startLx(freshRes);
          } else {
            throw err;
          }
        }
        return;
      }

      if (track.source === 'netease' && track.rawId) {
        const startNetease = async (item: {
          url: string;
          level: string | null;
          type: string;
          bitrate: number;
        }) => {
          const badge = resolveQualityBadge({
            level: item.level,
            format: item.type,
            bitrateKbps: item.bitrate,
            url: item.url,
          });
          const detail = [item.type ? item.type.toUpperCase() : '', item.bitrate ? `${item.bitrate} kbps` : '']
            .filter(Boolean)
            .join(' · ');
          const resolvedLevel = item.level || inferLevelFromTier(badge.tier);
          await this.startStreamAt(
            item.url,
            {
              sourceName: '网易云',
              badgeLabel: badge.label,
              badgeTier: badge.tier,
              detailText: detail,
              level: resolvedLevel,
              activeEngine: 'netease',
            },
            seq,
            resumeSec,
            fadeMs
          );
          return resolvedLevel;
        };

        const res = await neteaseApi.songUrl(track.rawId, store.neteaseQuality);
        if (res.url && !res.isTrial) {
          let resolvedLevel = res.level || '';
          try {
            resolvedLevel = await startNetease({ ...res, url: res.url });
          } catch (err: any) {
            const errMsg = String(err?.message || '');
            const isNoSource =
              err?.name === 'NotSupportedError' ||
              /no supported source|failed to load/i.test(errMsg);
            if (isSkyLevel(resolvedLevel) && isDecodeFailure(err, this.audio.error?.code)) {
              if (await this.fallbackFromSky(track, seq, resumeSec, fadeMs)) return;
              store.showToast('沉浸环绕声无法解码，且无可用降级音质');
              throw err;
            }
            if (isNoSource && seq === this.playSeq) {
              // Refresh expired URL first, then step down high-tier codec if WebView2 still rejects it
              invalidateSongUrlCache(track.rawId);
              const fresh = await neteaseApi.songUrl(track.rawId, store.neteaseQuality, true);
              let recovered = false;
              if (fresh.url && !fresh.isTrial) {
                try {
                  resolvedLevel = await startNetease({ ...fresh, url: fresh.url });
                  recovered = true;
                } catch {}
              }
              if (!recovered && ['jymaster', 'jyeffect', 'hires', 'sky'].includes(store.neteaseQuality)) {
                for (const fbLevel of ['lossless', 'exhigh']) {
                  if (seq !== this.playSeq) return;
                  try {
                    const fb = await neteaseApi.songUrl(track.rawId, fbLevel, true);
                    if (fb.url && !fb.isTrial) {
                      resolvedLevel = await startNetease({ ...fb, url: fb.url });
                      store.showToast(`当前音质无法播放，已自动切换至 ${fbLevel === 'lossless' ? '无损 FLAC' : '极高音质'}`);
                      recovered = true;
                      break;
                    }
                  } catch {}
                }
              }
              if (!recovered) throw err;
            } else {
              throw err;
            }
          }
          if (isSkyLevel(resolvedLevel)) this.watchSkyStall(track, seq);
          return;
        }
        if (store.autoLxFallback && store.activeLxSourceId) {
          try {
            const lxRes = await lxApi.resolveMusicUrl({
              platform: 'wy',
              quality: store.lxQuality,
              musicInfo: {
                songmid: track.rawId,
                id: track.rawId,
                name: track.title,
                singer: track.artist,
                albumName: track.album,
                interval: track.durationMs,
              },
            });
            const badge = resolveQualityBadge({ level: lxRes.quality, url: lxRes.url });
            await this.startStreamAt(
              lxRes.url,
              {
                sourceName: `LX·${lxRes.sourceName}`,
                badgeLabel: badge.label,
                badgeTier: badge.tier,
                detailText: lxRes.quality.toUpperCase(),
                level: lxRes.quality,
                activeEngine: 'lx',
                lxSourceId: store.activeLxSourceId,
                lxPlatform: 'wy',
              },
              seq,
              resumeSec,
              fadeMs
            );
            return;
          } catch {}
        }
        if (res.url) {
          const badge = resolveQualityBadge({
            level: res.level,
            format: res.type,
            bitrateKbps: res.bitrate,
            url: res.url,
          });
          const detail = [res.type ? res.type.toUpperCase() : '', res.bitrate ? `${res.bitrate} kbps` : '']
            .filter(Boolean)
            .join(' · ');
          await this.startStreamAt(
            res.url,
            {
              sourceName: res.isTrial ? '网易云·试听' : '网易云',
              badgeLabel: badge.label,
              badgeTier: badge.tier,
              detailText: detail,
              level: res.level || inferLevelFromTier(badge.tier),
              activeEngine: 'netease',
            },
            seq,
            resumeSec,
            fadeMs
          );
          return;
        }
      }

      throw new Error('未获取到有效播放链接');
    } catch (err: any) {
      if (seq !== this.playSeq) return;
      const msg = String(err?.message || '');
      if (err?.name === 'AbortError' || msg.includes('interrupted by a new load request')) {
        return;
      }
      store.setIsLoadingTrack(false);
      store.setIsPlaying(false);
      store.showToast(msg || '播放失败');
    }
  }

  /** Seamlessly switch audio quality while keeping playback position */
  async switchCurrentQuality(level: string) {
    const store = usePlayerStore.getState();
    const track = store.currentTrack;
    const meta = store.activePlaybackMeta;
    if (!track || !meta) return;

    const resumeSec = this.audio.currentTime || store.currentTimeMs / 1000;
    const seq = ++this.playSeq;

    try {
      if (meta.activeEngine === 'netease' && track.rawId) {
        store.setNeteaseQuality(level);
        const res = await neteaseApi.songUrl(track.rawId, level);
        if (!res.url) throw new Error('该音质暂不可用');
        const badge = resolveQualityBadge({
          level: res.level,
          format: res.type,
          bitrateKbps: res.bitrate,
          url: res.url,
        });
        const detail = [res.type ? res.type.toUpperCase() : '', res.bitrate ? `${res.bitrate} kbps` : '']
          .filter(Boolean)
          .join(' · ');
        const resolvedLevel = res.level || inferLevelFromTier(badge.tier);
        try {
          await this.startStreamAt(
            res.url,
            {
              ...meta,
              badgeLabel: badge.label,
              badgeTier: badge.tier,
              detailText: detail,
              level: resolvedLevel,
            },
            seq,
            resumeSec
          );
        } catch (err) {
          if (isSkyLevel(resolvedLevel) && isDecodeFailure(err, this.audio.error?.code)) {
            if (await this.fallbackFromSky(track, seq, resumeSec)) return;
          }
          throw err;
        }
        if (isSkyLevel(resolvedLevel)) this.watchSkyStall(track, seq);
        store.showToast(`已切换音质：${badge.label} ${res.bitrate ? `${res.bitrate} kbps` : ''}`);
        return;
      }

      if (meta.activeEngine === 'lx') {
        store.setLxQuality(level);
        const lxRes = await lxApi.resolveMusicUrl({
          sourceId: meta.lxSourceId || store.activeLxSourceId || undefined,
          platform: meta.lxPlatform || 'wy',
          quality: level,
          musicInfo: {
            songmid: track.rawId || track.id,
            id: track.rawId || track.id,
            name: track.title,
            singer: track.artist,
            albumName: track.album,
            interval: track.durationMs,
          },
        });
        const badge = resolveQualityBadge({ level: lxRes.quality, url: lxRes.url });
        await this.startStreamAt(
          lxRes.url,
          {
            ...meta,
            badgeLabel: badge.label,
            badgeTier: badge.tier,
            detailText: lxRes.quality.toUpperCase(),
            level: lxRes.quality,
          },
          seq,
          resumeSec
        );
        store.showToast(`已切换 LX 音质：${badge.label}`);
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

    const resumeSec = this.audio.currentTime || store.currentTimeMs / 1000;
    const seq = ++this.playSeq;

    try {
      if (opts.engine === 'local') {
        const matched = store.localTracks.find(
          (t) =>
            t.id === track.id ||
            (t.title.toLowerCase() === track.title.toLowerCase() &&
              t.artist.toLowerCase().includes(track.artist.split('/')[0].trim().toLowerCase()))
        );
        if (!matched?.localPath) throw new Error('本地库未找到匹配曲目');
        const badge = resolveQualityBadge({
          format: matched.format,
          bitrateKbps: matched.bitrateKbps,
          sampleRateHz: matched.sampleRateHz,
          bitDepth: matched.bitDepth,
          lossless: matched.lossless,
        });
        const localSwitchUrl = store.sidecarOnline
          ? toLocalAudioStreamUrl(matched.localPath)
          : toAssetUrl(matched.localPath);
        await this.startStreamAt(
          localSwitchUrl,
          {
            sourceName: '本地',
            badgeLabel: badge.label,
            badgeTier: badge.tier,
            detailText: matched.format || '',
            activeEngine: 'local',
          },
          seq,
          resumeSec
        );
        store.showToast('已切换至本地无损音源');
        return;
      }

      if (opts.engine === 'netease') {
        let rawId = track.source === 'netease' ? track.rawId : undefined;
        if (!rawId) {
          const sr = await neteaseApi.search(`${track.title} ${track.artist}`, 1);
          rawId = sr.songs?.[0]?.rawId;
        }
        if (!rawId) throw new Error('网易云未匹配到该歌曲');
        const res = await neteaseApi.songUrl(rawId, store.neteaseQuality);
        if (!res.url) throw new Error('网易云无可用播链');
        const badge = resolveQualityBadge({
          level: res.level,
          format: res.type,
          bitrateKbps: res.bitrate,
          url: res.url,
        });
        const detail = [res.type ? res.type.toUpperCase() : '', res.bitrate ? `${res.bitrate} kbps` : '']
          .filter(Boolean)
          .join(' · ');
        await this.startStreamAt(
          res.url,
          {
            sourceName: '网易云',
            badgeLabel: badge.label,
            badgeTier: badge.tier,
            detailText: detail,
            level: res.level || inferLevelFromTier(badge.tier),
            activeEngine: 'netease',
          },
          seq,
          resumeSec
        );
        store.showToast('已切换至网易云音源');
        return;
      }

      if (opts.engine === 'lx') {
        const platform = opts.lxPlatform || 'wy';
        const lxRes = await lxApi.resolveMusicUrl({
          sourceId: opts.lxSourceId || store.activeLxSourceId || undefined,
          platform,
          quality: store.lxQuality,
          musicInfo: {
            songmid: track.rawId || track.id,
            id: track.rawId || track.id,
            name: track.title,
            singer: track.artist,
            albumName: track.album,
            interval: track.durationMs,
          },
        });
        const badge = resolveQualityBadge({ level: lxRes.quality, url: lxRes.url });
        await this.startStreamAt(
          lxRes.url,
          {
            sourceName: `LX·${lxRes.sourceName}`,
            badgeLabel: badge.label,
            badgeTier: badge.tier,
            detailText: lxRes.quality.toUpperCase(),
            level: lxRes.quality,
            activeEngine: 'lx',
            lxSourceId: opts.lxSourceId || store.activeLxSourceId || undefined,
            lxPlatform: platform,
          },
          seq,
          resumeSec
        );
        store.showToast(`已切换至 LX 音源：${lxRes.sourceName}`);
      }
    } catch (err: any) {
      store.showToast(err?.message || '切换音源失败');
    }
  }

  async play() {
    const store = usePlayerStore.getState();
    if (!store.currentTrack) return;
    if (this.usingNativeAudio) {
      await nativeAudioApi.resume();
      store.setIsPlaying(true);
      syncSmtcPlayback(true, this.nativePositionMs, this.nativeDurationMs || store.durationMs);
      syncDesktopLyricsClock(this.nativePositionMs, true);
      return;
    }
    if (!this.audio.src) {
      const resumeSec = this.pendingResumeSec;
      this.pendingResumeSec = 0;
      await this.playTrack(store.currentTrack, store.queue, { resumePositionSec: resumeSec });
      return;
    }
    try {
      await this.audio.play();
      store.setIsPlaying(true);
    } catch {}
  }

  async pause() {
    const store = usePlayerStore.getState();
    store.persistPlaybackSnapshot();
    if (this.usingNativeAudio) {
      await nativeAudioApi.pause();
      store.setIsPlaying(false);
      syncSmtcPlayback(false, this.nativePositionMs, this.nativeDurationMs || store.durationMs);
      syncDesktopLyricsClock(this.nativePositionMs, false);
      return;
    }
    this.audio.pause();
    store.setIsPlaying(false);
  }

  togglePlay() {
    if (usePlayerStore.getState().isPlaying) {
      this.pause();
    } else {
      this.play();
    }
  }

  seek(positionMs: number) {
    const store = usePlayerStore.getState();
    const clamped = Math.max(0, Math.min(store.durationMs || positionMs, positionMs));
    store.setProgress(clamped);
    store.persistPlaybackSnapshot(clamped);
    if (this.usingNativeAudio) {
      this.nativePositionMs = clamped;
      nativeAudioApi.seek(clamped);
      syncSmtcPlayback(store.isPlaying, clamped, this.nativeDurationMs || store.durationMs);
      syncDesktopLyricsClock(clamped, store.isPlaying);
      return;
    }
    if (!this.audio.src) {
      this.pendingResumeSec = clamped / 1000;
      return;
    }
    if (Number.isFinite(this.audio.duration)) {
      const cueOffsetSec = (store.currentTrack?.cueStartMs || 0) / 1000;
      this.audio.currentTime = cueOffsetSec + clamped / 1000;
    }
    syncSmtcPlayback(!this.audio.paused, clamped, store.durationMs);
  }

  setVolume(vol: number) {
    const store = usePlayerStore.getState();
    const clamped = Math.max(0, Math.min(1, vol));
    store.setVolume(clamped);
    this.audio.volume = clamped;
    if (this.usingNativeAudio) {
      nativeAudioApi.setVolume(clamped);
    }
  }

  toggleMute() {
    const store = usePlayerStore.getState();
    const nextMuted = !store.muted;
    store.setMuted(nextMuted);
    this.audio.volume = nextMuted ? 0 : store.volume;
    if (this.usingNativeAudio) {
      nativeAudioApi.setMuted(nextMuted);
    }
  }

  private ensureSmartShuffle(queue: Track[], currentIndex: number) {
    const sig = `${queue.length}:${queue[0]?.id || ''}:${queue[queue.length - 1]?.id || ''}`;
    if (this.shuffleQueueSig !== sig || this.shuffleOrder.length !== queue.length) {
      const recentIds = usePlayerStore.getState().recentTracks.map((t) => t.id);
      this.shuffleOrder = buildSmartShuffleOrder(queue, currentIndex, recentIds);
      this.shufflePos = Math.max(0, this.shuffleOrder.indexOf(currentIndex));
      this.shuffleQueueSig = sig;
    } else {
      const idxInShuffle = this.shuffleOrder.indexOf(currentIndex);
      if (idxInShuffle >= 0) {
        this.shufflePos = idxInShuffle;
      }
    }
  }

  next(autoCrossfade = false) {
    const store = usePlayerStore.getState();
    if (store.queue.length === 0) return;

    // Guest DJ: auto-extend queue when reaching the last track
    if (store.guestDjMode !== 'off' && store.currentIndex >= store.queue.length - 2) {
      this.maybeAppendAutoplayTracks().catch(() => {});
    }

    // Personal FM: silently replenish before reaching the tail
    if (store.personalFmActive && store.currentIndex >= store.queue.length - 3) {
      this.replenishPersonalFm(2).catch(() => {});
    }

    if (store.playMode === 'shuffle' && store.queue.length > 1) {
      this.ensureSmartShuffle(store.queue, store.currentIndex);
      this.shufflePos += 1;
      if (this.shufflePos >= this.shuffleOrder.length) {
        const recentIds = store.recentTracks.map((t) => t.id);
        this.shuffleOrder = buildSmartShuffleOrder(store.queue, store.currentIndex, recentIds);
        this.shufflePos = this.shuffleOrder.length > 1 ? 1 : 0;
      }
      const nextIdx = this.shuffleOrder[this.shufflePos];
      const target = store.queue[nextIdx];
      if (target) this.playTrack(target, undefined, { autoCrossfade });
      return;
    }

    let nextIdx = store.currentIndex + 1;
    if (nextIdx >= store.queue.length) {
      if (store.personalFmActive) {
        const oldLen = store.queue.length;
        this.replenishPersonalFm(2)
          .then(() => {
            const latest = usePlayerStore.getState();
            if (!latest.personalFmActive) return;
            if (latest.queue.length > oldLen) {
              const target = latest.queue[oldLen];
              if (target) this.playTrack(target, undefined, { autoCrossfade });
            } else if (!autoCrossfade) {
              this.pause();
            }
          })
          .catch(() => {
            if (!autoCrossfade) this.pause();
          });
        return;
      }
      if (store.playMode === 'sequence') {
        if (!autoCrossfade) this.pause();
        return;
      }
      nextIdx = 0;
    }
    const target = store.queue[nextIdx];
    if (target) this.playTrack(target, undefined, { autoCrossfade });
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

  previous() {
    const store = usePlayerStore.getState();
    if (store.currentTimeMs > 4000) {
      this.seek(0);
      return;
    }
    if (store.queue.length === 0) return;

    // Guest DJ: auto-extend queue when reaching the last track
    if (store.guestDjMode !== 'off' && store.currentIndex >= store.queue.length - 2) {
      this.maybeAppendAutoplayTracks().catch(() => {});
    }

    if (store.playMode === 'shuffle' && store.queue.length > 1) {
      this.ensureSmartShuffle(store.queue, store.currentIndex);
      this.shufflePos =
        this.shufflePos > 0 ? this.shufflePos - 1 : this.shuffleOrder.length - 1;
      const prevIdx = this.shuffleOrder[this.shufflePos];
      const target = store.queue[prevIdx];
      if (target) this.playTrack(target);
      return;
    }

    const prevIdx =
      store.currentIndex > 0 ? store.currentIndex - 1 : store.queue.length - 1;
    const target = store.queue[prevIdx];
    if (target) this.playTrack(target);
  }

  stopAndClear() {
    this.clearAudioElement(this.audio);
    usePlayerStore.getState().setIsPlaying(false);
    clearSmtc();
  }
}

export const audioEngine = new MeloAudioEngine();
