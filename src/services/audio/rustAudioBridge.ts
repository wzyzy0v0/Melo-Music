import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { isTauri } from '../api';
import type { CrossfeedMode } from './dspChain';

export type EngineOutputMode = 'shared' | 'exclusive';

/**
 * Reserved transition strategies for MeloFlux ONNX distilled model (Melo 2.2).
 */
export type TransitionStrategy = 'plainBlend' | 'beatCut' | 'tailRide' | 'bassSwap';

export interface TransitionPlan {
  strategy: TransitionStrategy;
  outCueMs?: number | null;
  inEntryMs?: number | null;
  durationMs: number;
  tempoRatio?: number | null;
  bassSwapHz?: number | null;
  platform?: number | null;
  echoSend?: number | null;
}

export interface MeloMlStatus {
  melofluxLoaded: boolean;
  melofluxPath?: string | null;
  melofluxError?: string | null;
  flowrankLoaded: boolean;
  flowrankPath?: string | null;
  flowrankError?: string | null;
  flowrankMode: string;
}

export interface TrackAcousticProfile {
  trackId: string;
  durationSec: number;
  bpm: number;
  bpmConfidence: number;
  keyPc: number;
  keyIsMinor: boolean;
  keyKnown: boolean;
  lufs: number;
  introSec: number;
  outroCueSec: number;
  silenceBeats: number;
  endingDecay: number;
  endingCut: number;
  endingFull: number;
  inFull: number;
  vocalTail: number;
  vocalHead: number;
  drumTail: number;
  drumHead: number;
  bassTail: number;
  bassHead: number;
  energyTail: number;
  energyHead: number;
}

export interface MeloFluxPlanResult {
  plan: TransitionPlan;
  strategyProbs: [number, number, number, number];
  confidence: number;
  engine: string;
  summary: string;
}

export interface FlowRankCandidateInput {
  trackId: string;
  artist?: string | null;
  profile?: TrackAcousticProfile | null;
  clapEmb?: number[] | null;
  clapHead?: number[] | null;
}

export interface FlowRankRequest {
  currentTrackId: string;
  currentArtist?: string | null;
  currentProfile?: TrackAcousticProfile | null;
  currentClapEmb?: number[] | null;
  currentClapTail?: number[] | null;
  candidates: FlowRankCandidateInput[];
}

export interface FlowRankScoredItem {
  trackId: string;
  score: number;
  engine: string;
  tempoScore: number;
  keyScore: number;
  energyScore: number;
  sameArtist: boolean;
}

export interface ClapComponentStatus {
  installed: boolean;
  modelReady: boolean;
  runtimeReady: boolean;
  enabled: boolean;
  downloading: boolean;
  downloadPercent: number;
  downloadMessage: string;
  extracting: boolean;
  extractPaused: boolean;
  extractDone: number;
  extractTotal: number;
  cachedCount: number;
  diskBytes: number;
  componentDir: string;
  lastError?: string | null;
}

export interface ClapDownloadConfig {
  modelUrl?: string;
  modelSha256?: string;
  ortDllUrl?: string;
  ortDllSha256?: string;
}

export interface AbLoopRange {
  startMs: number;
  endMs: number;
}

export interface AudioSourceSpec {
  trackId: string;
  localPath?: string | null;
  url?: string | null;
  ramPreload?: boolean;
  cueStartMs?: number | null;
  cueEndMs?: number | null;
}

export interface DspConfig {
  eqEnabled: boolean;
  eqGains: number[];
  crossfeedMode: CrossfeedMode;
  loudnessNormalization: boolean;
  playbackRate: number;
  preservePitch: boolean;
  volume: number;
  muted: boolean;
  spectrumEnabled: boolean;
}

export interface AudioEngineStatus {
  active: boolean;
  outputMode: EngineOutputMode;
  requestedMode: EngineOutputMode;
  deviceName: string;
  sampleRateHz: number;
  sourceSampleRateHz: number;
  bitDepth: number;
  channels: number;
  bitPerfect: boolean;
  dspActive: boolean;
  formatLabel: string;
  decoderLabel?: string;
  fallbackReason?: string | null;
}

export interface AudioClockEvent {
  trackId: string;
  positionMs: number;
  durationMs: number;
  isPlaying: boolean;
  playbackRate: number;
}

export interface TrackAdvancedEvent {
  trackId: string;
  durationMs: number;
}

export interface RustAudioEventHandlers {
  onClock?: (event: AudioClockEvent) => void;
  onEnded?: (trackId?: string) => void;
  onTrackAdvanced?: (event: TrackAdvancedEvent) => void;
  onStatus?: (status: AudioEngineStatus) => void;
  onError?: (message: string) => void;
}

const getNowMs = () =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

/**
 * 60fps clock extrapolator anchored on periodic Rust audio engine clock events.
 */
export class ClockInterpolator {
  private anchorPosMs = 0;
  private anchorNowMs = 0;
  private durationMs = 0;
  private isPlaying = false;
  private playbackRate = 1;

  updateAnchor(
    posMs: number,
    durationMs: number,
    isPlaying: boolean,
    playbackRate: number,
    nowMs = getNowMs()
  ) {
    this.anchorPosMs = Math.max(0, Number.isFinite(posMs) ? posMs : 0);
    this.anchorNowMs = nowMs;
    if (Number.isFinite(durationMs) && durationMs >= 0) {
      this.durationMs = durationMs;
    }
    this.isPlaying = isPlaying;
    this.playbackRate = Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1;
  }

  seek(posMs: number, nowMs = getNowMs()) {
    const clamped = Math.max(0, Number.isFinite(posMs) ? posMs : 0);
    this.anchorPosMs = this.durationMs > 0 ? Math.min(this.durationMs, clamped) : clamped;
    this.anchorNowMs = nowMs;
  }

  setPlaying(isPlaying: boolean, nowMs = getNowMs()) {
    if (this.isPlaying === isPlaying) return;
    if (!isPlaying) {
      this.anchorPosMs = this.getPositionMs(nowMs);
    }
    this.anchorNowMs = nowMs;
    this.isPlaying = isPlaying;
  }

  setPlaybackRate(rate: number, nowMs = getNowMs()) {
    const nextRate = Math.max(0.5, Math.min(2.0, Number.isFinite(rate) ? rate : 1));
    if (this.isPlaying) {
      this.anchorPosMs = this.getPositionMs(nowMs);
      this.anchorNowMs = nowMs;
    }
    this.playbackRate = nextRate;
  }

  reset() {
    this.anchorPosMs = 0;
    this.anchorNowMs = getNowMs();
    this.durationMs = 0;
    this.isPlaying = false;
    this.playbackRate = 1;
  }

  getPositionMs(nowMs = getNowMs()): number {
    if (!this.isPlaying) {
      return this.durationMs > 0
        ? Math.min(this.durationMs, Math.max(0, this.anchorPosMs))
        : Math.max(0, this.anchorPosMs);
    }
    const elapsed = Math.max(0, nowMs - this.anchorNowMs);
    const est = this.anchorPosMs + elapsed * this.playbackRate;
    return this.durationMs > 0 ? Math.min(this.durationMs, Math.max(0, est)) : Math.max(0, est);
  }
}

/**
 * Linearly resample a 64-bin Rust FFT array (0..255) into a target Uint8Array.
 * Returns false if input is empty or silent (all zeros).
 */
export function copySpectrumBins(src64: ArrayLike<number>, dst: Uint8Array): boolean {
  const srcLen = src64.length;
  const dstLen = dst.length;
  if (srcLen === 0 || dstLen === 0) return false;

  let hasSignal = false;
  for (let i = 0; i < srcLen; i++) {
    if ((src64[i] ?? 0) > 0) {
      hasSignal = true;
      break;
    }
  }
  if (!hasSignal) return false;

  if (srcLen === 1) {
    const val = Math.max(0, Math.min(255, Math.round(src64[0] ?? 0)));
    dst.fill(val);
    return true;
  }

  const maxIdx = srcLen - 1;
  for (let i = 0; i < dstLen; i++) {
    const pos = dstLen === 1 ? 0 : (i / (dstLen - 1)) * maxIdx;
    const lo = Math.floor(pos);
    const hi = Math.min(maxIdx, lo + 1);
    const frac = pos - lo;
    const v = (src64[lo] ?? 0) * (1 - frac) + (src64[hi] ?? 0) * frac;
    dst[i] = Math.max(0, Math.min(255, Math.round(v)));
  }
  return true;
}

const SPECTRUM_STALE_MS = 400;

class RustAudioBridge {
  readonly clock = new ClockInterpolator();
  private spectrumBuf = new Uint8Array(64);
  private spectrumUpdatedAt = 0;
  private spectrumRefCount = 0;
  private handlers: RustAudioEventHandlers = {};
  private unlisteners: UnlistenFn[] = [];
  private subscribed = false;

  isSpectrumActive(): boolean {
    return this.spectrumRefCount > 0;
  }

  acquireSpectrum() {
    this.spectrumRefCount += 1;
    if (this.spectrumRefCount === 1) {
      this.setSpectrumEnabled(true);
    }
  }

  releaseSpectrum() {
    if (this.spectrumRefCount <= 0) return;
    this.spectrumRefCount -= 1;
    if (this.spectrumRefCount === 0) {
      this.spectrumBuf.fill(0);
      this.spectrumUpdatedAt = 0;
      this.setSpectrumEnabled(false);
    }
  }

  sampleSpectrum(out: Uint8Array, nowMs = getNowMs()): boolean {
    if (this.spectrumUpdatedAt === 0 || nowMs - this.spectrumUpdatedAt > SPECTRUM_STALE_MS) {
      return false;
    }
    return copySpectrumBins(this.spectrumBuf, out);
  }

  async subscribe(handlers: RustAudioEventHandlers) {
    this.handlers = handlers;
    if (this.subscribed || !isTauri()) return;
    this.subscribed = true;

    const regs = await Promise.all([
      listen<AudioClockEvent>('audio-engine-clock', (ev) => {
        const p = ev.payload;
        if (!p) return;
        this.clock.updateAnchor(p.positionMs, p.durationMs, p.isPlaying, p.playbackRate);
        this.handlers.onClock?.(p);
      }),
      listen<string | null>('audio-engine-ended', (ev) => {
        this.clock.setPlaying(false);
        const trackId = typeof ev.payload === 'string' && ev.payload ? ev.payload : undefined;
        this.handlers.onEnded?.(trackId);
      }),
      listen<TrackAdvancedEvent>('audio-engine-track-advanced', (ev) => {
        const p = ev.payload;
        if (!p) return;
        this.clock.updateAnchor(0, p.durationMs, true, 1);
        this.handlers.onTrackAdvanced?.(p);
      }),
      listen<number[]>('audio-engine-spectrum', (ev) => {
        const arr = ev.payload;
        if (!Array.isArray(arr) || arr.length === 0) return;
        const n = Math.min(64, arr.length);
        for (let i = 0; i < n; i++) {
          this.spectrumBuf[i] = Math.max(0, Math.min(255, Number(arr[i]) || 0));
        }
        if (n < 64) {
          this.spectrumBuf.fill(0, n);
        }
        this.spectrumUpdatedAt = getNowMs();
      }),
      listen<AudioEngineStatus>('audio-engine-status', (ev) => {
        if (ev.payload) {
          this.handlers.onStatus?.(ev.payload);
        }
      }),
      listen<string>('audio-engine-error', (ev) => {
        if (typeof ev.payload === 'string') {
          this.handlers.onError?.(ev.payload);
        }
      }),
    ]);

    this.unlisteners.push(...regs);
  }

  dispose() {
    for (const un of this.unlisteners) {
      try {
        un();
      } catch {}
    }
    this.unlisteners = [];
    this.subscribed = false;
  }

  async play(params: {
    spec: AudioSourceSpec;
    deviceId?: string | null;
    outputMode: EngineOutputMode;
    startMs?: number;
    transition?: TransitionPlan | null;
  }): Promise<AudioEngineStatus> {
    if (!isTauri()) {
      throw new Error('仅桌面端支持原生 Rust 音频引擎');
    }
    return invoke<AudioEngineStatus>('audio_engine_play', {
      spec: params.spec,
      deviceId: params.deviceId && params.deviceId !== 'default' ? params.deviceId : null,
      outputMode: params.outputMode,
      startMs: Math.max(0, Math.floor(params.startMs ?? 0)),
      transition: params.transition ?? null,
    });
  }

  preloadNext(spec: AudioSourceSpec): Promise<void> {
    if (!isTauri()) return Promise.resolve();
    return invoke<void>('audio_engine_preload_next', { spec }).catch(() => {});
  }

  pause(): Promise<void> {
    this.clock.setPlaying(false);
    if (!isTauri()) return Promise.resolve();
    return invoke<void>('audio_engine_pause').catch(() => {});
  }

  resume(): Promise<void> {
    this.clock.setPlaying(true);
    if (!isTauri()) return Promise.resolve();
    return invoke<void>('audio_engine_resume').catch(() => {});
  }

  seek(positionMs: number): Promise<void> {
    const clamped = Math.max(0, Math.floor(positionMs));
    this.clock.seek(clamped);
    if (!isTauri()) return Promise.resolve();
    return invoke<void>('audio_engine_seek', { positionMs: clamped }).catch(() => {});
  }

  setVolume(volume: number): Promise<void> {
    const clamped = Math.max(0, Math.min(1, Number(volume) || 0));
    if (!isTauri()) return Promise.resolve();
    return invoke<void>('audio_engine_set_volume', { volume: clamped }).catch(() => {});
  }

  setMuted(muted: boolean): Promise<void> {
    if (!isTauri()) return Promise.resolve();
    return invoke<void>('audio_engine_set_muted', { muted: Boolean(muted) }).catch(() => {});
  }

  setDsp(config: DspConfig): Promise<void> {
    if (!isTauri()) return Promise.resolve();
    return invoke<void>('audio_engine_set_dsp', { config }).catch(() => {});
  }

  setPlaybackRate(rate: number, preservePitch: boolean): Promise<void> {
    const clamped = Math.max(0.5, Math.min(2.0, Number(rate) || 1));
    this.clock.setPlaybackRate(clamped);
    if (!isTauri()) return Promise.resolve();
    return invoke<void>('audio_engine_set_playback_rate', {
      rate: clamped,
      preservePitch: Boolean(preservePitch),
    }).catch(() => {});
  }

  setAbLoop(loopRange: AbLoopRange | null): Promise<void> {
    if (!isTauri()) return Promise.resolve();
    return invoke<void>('audio_engine_set_ab_loop', {
      loopRange: loopRange
        ? {
            startMs: Math.max(0, Math.floor(loopRange.startMs)),
            endMs: Math.max(0, Math.floor(loopRange.endMs)),
          }
        : null,
    }).catch(() => {});
  }

  async setOutputDevice(
    deviceId: string | null,
    outputMode: EngineOutputMode
  ): Promise<AudioEngineStatus | null> {
    if (!isTauri()) return null;
    return invoke<AudioEngineStatus | null>('audio_engine_set_output_device', {
      deviceId: deviceId && deviceId !== 'default' ? deviceId : null,
      outputMode,
    });
  }

  async setExclusive(
    enabled: boolean,
    deviceId?: string | null
  ): Promise<AudioEngineStatus | null> {
    if (!isTauri()) return null;
    return invoke<AudioEngineStatus | null>('audio_engine_set_exclusive', {
      enabled: Boolean(enabled),
      deviceId: deviceId && deviceId !== 'default' ? deviceId : null,
    });
  }

  setSpectrumEnabled(enabled: boolean): Promise<void> {
    if (!isTauri()) return Promise.resolve();
    return invoke<void>('audio_engine_set_spectrum_enabled', { enabled: Boolean(enabled) }).catch(
      () => {}
    );
  }

  async extractWaveform(spec: AudioSourceSpec, bins = 96): Promise<number[]> {
    if (!isTauri()) return [];
    return invoke<number[]>('audio_engine_extract_waveform', { spec, bins });
  }

  async getMlStatus(): Promise<MeloMlStatus | null> {
    if (!isTauri()) return null;
    try {
      return await invoke<MeloMlStatus>('audio_ml_status');
    } catch {
      return null;
    }
  }

  async analyzeTrackProfile(spec: AudioSourceSpec): Promise<TrackAcousticProfile | null> {
    if (!isTauri()) return null;
    try {
      return await invoke<TrackAcousticProfile>('audio_ml_analyze_track', { spec });
    } catch {
      return null;
    }
  }

  async planMeloFluxTransition(params: {
    currentSpec?: AudioSourceSpec | null;
    nextSpec?: AudioSourceSpec | null;
    currentTrackId: string;
    nextTrackId: string;
    currentDurationSec?: number;
    nextDurationSec?: number;
    sameArtist: boolean;
    fallbackCrossfadeSec?: number;
  }): Promise<MeloFluxPlanResult | null> {
    if (!isTauri()) return null;
    try {
      return await invoke<MeloFluxPlanResult>('audio_ml_plan_transition', {
        currentSpec: params.currentSpec || null,
        nextSpec: params.nextSpec || null,
        currentTrackId: params.currentTrackId,
        nextTrackId: params.nextTrackId,
        currentDurationSec: params.currentDurationSec ?? null,
        nextDurationSec: params.nextDurationSec ?? null,
        sameArtist: params.sameArtist,
        fallbackCrossfadeSec: params.fallbackCrossfadeSec ?? 4.0,
      });
    } catch {
      return null;
    }
  }

  async rankFlowCandidates(req: FlowRankRequest): Promise<FlowRankScoredItem[]> {
    if (!isTauri()) return [];
    try {
      return await invoke<FlowRankScoredItem[]>('audio_ml_rank_flow', { req });
    } catch {
      return [];
    }
  }

  async clapGetStatus(): Promise<ClapComponentStatus | null> {
    if (!isTauri()) return null;
    try {
      return await invoke<ClapComponentStatus>('clap_get_status');
    } catch {
      return null;
    }
  }

  async clapSetEnabled(enabled: boolean): Promise<ClapComponentStatus | null> {
    if (!isTauri()) return null;
    return invoke<ClapComponentStatus>('clap_set_enabled', { enabled });
  }

  async clapDownloadComponent(config?: ClapDownloadConfig): Promise<ClapComponentStatus> {
    if (!isTauri()) throw new Error('仅桌面端支持下载组件');
    return invoke<ClapComponentStatus>('clap_download_component', { config: config || null });
  }

  async clapCancelDownload(): Promise<ClapComponentStatus | null> {
    if (!isTauri()) return null;
    return invoke<ClapComponentStatus>('clap_cancel_download');
  }

  async clapImportLocalFile(sourcePath: string): Promise<ClapComponentStatus> {
    if (!isTauri()) throw new Error('仅桌面端支持导入组件');
    return invoke<ClapComponentStatus>('clap_import_local_file', { sourcePath });
  }

  async clapStartExtraction(
    tracks: Array<{ trackId: string; localPath: string }>
  ): Promise<ClapComponentStatus> {
    if (!isTauri()) throw new Error('仅桌面端支持指纹提取');
    return invoke<ClapComponentStatus>('clap_start_extraction', { tracks });
  }

  async clapPauseExtraction(paused: boolean): Promise<ClapComponentStatus | null> {
    if (!isTauri()) return null;
    return invoke<ClapComponentStatus>('clap_pause_extraction', { paused });
  }

  async clapUninstall(): Promise<ClapComponentStatus> {
    if (!isTauri()) throw new Error('仅桌面端支持卸载组件');
    return invoke<ClapComponentStatus>('clap_uninstall');
  }

  subscribeClapStatus(cb: (st: ClapComponentStatus) => void): () => void {
    if (!isTauri()) return () => {};
    let unlisten: UnlistenFn | null = null;
    let disposed = false;
    listen<ClapComponentStatus>('clap-status', (ev) => {
      if (!disposed && ev.payload) cb(ev.payload);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }

  stop(): Promise<void> {
    this.clock.reset();
    this.spectrumBuf.fill(0);
    this.spectrumUpdatedAt = 0;
    if (!isTauri()) return Promise.resolve();
    return invoke<void>('audio_engine_stop').catch(() => {});
  }
}

export const rustAudioBridge = new RustAudioBridge();
