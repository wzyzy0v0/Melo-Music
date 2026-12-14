import { listen } from '@tauri-apps/api/event';
import {
  appleApi,
  appleMusicExec,
  automixAiApi,
  cacheApi,
  clearSmtc,
  extraLyricsApi,
  type AutomixStemResult,
  getLocalLyrics,
  getSmtcStatus,
  isTauri,
  lastFmApi,
  listNativeAudioOutputDevices,
  lxApi,
  neteaseApi,
  openAppleMusicWindow,
  pruneCoverCache,
  qqApi,
  setDesktopLyricsAccent,
  setDesktopLyricsCover,
  setDiscordRpcConfig,
  setExternalSmtcEnabled,
  setGlobalHotkeysNative,
  setMiniModeWindow,
  setNativeAudioOutputDevice,
  SIDECAR_BASE,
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
import { usePlayerStore } from '../store/playerStore';
import { resolveQualityBadge } from '../utils/quality';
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
  analyser: AnalyserNode;
}

const TARGET_LOUDNESS_RMS = 0.145;

function normalizeMatchText(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[\s\-_()（）【】[\].,·'"!?！？/\\&、]+/g, '');
}

const VERSION_TAG_RE =
  /(live|现场|伴奏|纯音乐|instrumental|remix|dj|翻唱|cover|加速|加快|sped\s*up|slowed|demo|acoustic|吉他版|钢琴版|合唱|concert|演唱会)/gi;

function extractVersionTags(text: string): string[] {
  const matches = String(text || '').toLowerCase().match(VERSION_TAG_RE);
  return matches ? Array.from(new Set(matches)) : [];
}

function parseCleanTrackMeta(meta: { title: string; artist: string; album?: string; durationMs?: number }) {
  let title = (meta.title || '').trim();
  let artist = (meta.artist || '').trim();
  if (!artist || artist === '未知艺术家' || artist.toLowerCase() === 'unknown') {
    const dashParts = title.split(/\s*[-–—]\s*/);
    if (dashParts.length >= 2 && dashParts[0].length > 0 && dashParts[1].length > 0) {
      artist = dashParts[0].trim();
      title = dashParts.slice(1).join(' - ').trim();
    } else {
      artist = '';
    }
  }
  // Strip common filename quality noise from local files
  title = title.replace(/[\[(（【]\s*(flac|mp3|wav|sq|hq|hi-?res|无损|320k|128k)\s*[\])）】]/gi, '').trim();
  return { title, artist, album: meta.album || '', durationMs: meta.durationMs || 0 };
}

function scoreSongCandidateMatch(
  target: { title: string; artist: string; durationMs?: number },
  cand: { title: string; artist: string; durationMs?: number }
): number {
  const nTargetTitle = normalizeMatchText(target.title);
  const nCandTitle = normalizeMatchText(cand.title);
  if (!nTargetTitle || !nCandTitle) return -100;

  let score = 0;
  if (nTargetTitle === nCandTitle) {
    score += 70;
  } else if (nCandTitle.includes(nTargetTitle) || nTargetTitle.includes(nCandTitle)) {
    const lenRatio = Math.min(nTargetTitle.length, nCandTitle.length) / Math.max(nTargetTitle.length, nCandTitle.length);
    score += Math.round(42 * lenRatio);
  } else {
    return -100;
  }

  // Artist comparison (critical to prevent cover songs matching original or vice versa)
  const targetArtists = String(target.artist || '')
    .split(/[/、,&，]+/)
    .map((x) => normalizeMatchText(x))
    .filter((x) => x.length > 0 && x !== '未知艺术家');
  const candArtists = String(cand.artist || '')
    .split(/[/、,&，]+/)
    .map((x) => normalizeMatchText(x))
    .filter(Boolean);

  if (targetArtists.length > 0 && candArtists.length > 0) {
    const matchedArtist = targetArtists.some((ta) =>
      candArtists.some((ca) => ca === ta || ca.includes(ta) || ta.includes(ca))
    );
    if (matchedArtist) {
      score += 50;
    } else {
      score -= 75;
    }
  }

  // Version keyword mismatch penalty (Live / Cover / Remix / Instrumental)
  const tTags = extractVersionTags(target.title);
  const cTags = extractVersionTags(cand.title);
  const sameTags = tTags.length === cTags.length && tTags.every((t) => cTags.includes(t));
  if (!sameTags && (tTags.length > 0 || cTags.length > 0)) {
    score -= 60;
  }

  // Strict duration validation: mismatched durations always cause drifting lyrics
  const tDur = Number(target.durationMs || 0);
  const cDur = Number(cand.durationMs || 0);
  if (tDur > 15000 && cDur > 15000) {
    const diffMs = Math.abs(tDur - cDur);
    if (diffMs <= 2000) score += 60;
    else if (diffMs <= 4500) score += 32;
    else if (diffMs <= 8500) score -= 12;
    else if (diffMs <= 14000) score -= 65;
    else score -= 140;
  }

  return score;
}

interface OutgoingStemDecks {
  drums: HTMLAudioElement;
  bass: HTMLAudioElement;
  other: HTMLAudioElement;
}

class AuraAudioEngine {
  private audio: HTMLAudioElement;
  private outgoingAudio: HTMLAudioElement | null = null;
  private outgoingStems: OutgoingStemDecks | null = null;
  private audioCtx: AudioContext | null = null;
  private deckDsp = new WeakMap<HTMLAudioElement, DeckDspNodes>();
  private lowOutroStreak = 0;
  private currentMixProfile: TrackMixProfile | null = null;
  private outgoingMixProfile: TrackMixProfile | null = null;
  private currentPlayUrl = '';
  private currentRawUrl = '';
  private outroStemsMap = new Map<string, AutomixStemResult>();
  private fadeTimerId: number | null = null;
  private autoCrossfadeTriggeredFor = '';
  private smtcTickAt = 0;
  private applePollTimer: number | null = null;
  private sleepTimerTickId: number | null = null;
  private loudnessTickId: number | null = null;
  private sleepFadeBaseVolume: number | null = null;
  private currentLoudnessGain = 1;
  private localAutoMatchedIds = new Set<string>();
  private initialized = false;
  private lastAppleTrackId = '';
  private playSeq = 0;
  private shuffleOrder: number[] = [];
  private shufflePos = 0;
  private shuffleQueueSig = '';
  private pendingResumeSec = 0;
  private lastPersistAt = 0;
  private lastStatsTickAt = 0;
  private scrobbledKey = '';
  private lastExternalKey = '';

  constructor() {
    this.audio = this.createDeck();
  }

  /**
   * Returns continuous sub-millisecond playback position directly from active HTMLAudioElement
   * (avoids 250ms timeupdate jitter for 60fps word-by-word lyric animations).
   */
  getPreciseTimeMs(): number {
    const store = usePlayerStore.getState();
    if (store.currentTrack?.source === 'apple') {
      return store.currentTimeMs;
    }
    const t = this.audio.currentTime;
    if (Number.isFinite(t) && t >= 0 && (this.audio.src || t > 0)) {
      return t * 1000;
    }
    return store.currentTimeMs;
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
        return true;
      } catch {
        // Fallback to browser sink switching below
      }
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
      const analyser = this.audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(hpFilter);
      hpFilter.connect(loudnessGain);
      loudnessGain.connect(analyser);
      analyser.connect(this.audioCtx.destination);
      const nodes: DeckDspNodes = { source, hpFilter, loudnessGain, analyser };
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

  private stopOutgoingFade() {
    if (this.fadeTimerId !== null) {
      window.clearInterval(this.fadeTimerId);
      this.fadeTimerId = null;
    }
    if (this.outgoingAudio) {
      this.outgoingAudio.pause();
      this.outgoingAudio.src = '';
      this.outgoingAudio = null;
    }
    if (this.outgoingStems) {
      for (const el of [this.outgoingStems.drums, this.outgoingStems.bass, this.outgoingStems.other]) {
        el.pause();
        el.src = '';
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
          outEl.pause();
          outEl.src = '';
          if (this.outgoingAudio === outEl) this.outgoingAudio = null;
        }
        if (outStems) {
          for (const sEl of [outStems.drums, outStems.bass, outStems.other]) {
            sEl.pause();
            sEl.src = '';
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

    if (isTauri()) {
      syncDesktopLyricsConfig(store.desktopLyrics);
      setExternalSmtcEnabled(store.externalSmtcEnabled);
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
            const raw = localStorage.getItem('aura_music_persisted_v1');
            const parsed = raw ? JSON.parse(raw) : {};
            localStorage.setItem(
              'aura_music_persisted_v1',
              JSON.stringify({ ...parsed, desktopLyrics: next })
            );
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

      listen('qq-login-updated', () => {
        qqApi
          .getAccount()
          .then((acc) => {
            const st = usePlayerStore.getState();
            if (acc.loggedIn && acc.profile) {
              st.setQqProfile(acc.profile);
              st.setQqPlaylists(acc.playlists || []);
              st.showToast(`QQ 音乐已登录：${acc.profile.nickname}`);
            }
          })
          .catch(() => {});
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

    this.applePollTimer = window.setInterval(() => this.pollAppleBridge(), 1000);
    this.sleepTimerTickId = window.setInterval(() => this.tickSleepTimer(), 500);
    this.loudnessTickId = window.setInterval(() => this.updateLoudnessNormalization(), 650);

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
      const store = usePlayerStore.getState();
      if (store.currentTrack?.source === 'apple') return;
      store.setIsPlaying(true);
      syncSmtcPlayback(
        true,
        el.currentTime * 1000,
        (el.duration || store.durationMs / 1000) * 1000
      );
    });

    el.addEventListener('pause', () => {
      if (el !== this.audio) return;
      const store = usePlayerStore.getState();
      if (store.currentTrack?.source === 'apple') return;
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
      if (store.currentTrack?.source === 'apple') return;
      const posMs = Math.floor(el.currentTime * 1000);
      const durMs = Math.floor((el.duration || 0) * 1000) || store.durationMs;
      store.setProgress(posMs, durMs);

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
      const store = usePlayerStore.getState();
      store.setIsLoadingTrack(false);
      store.setIsPlaying(false);
    });
  }

  private async pollAppleBridge() {
    const store = usePlayerStore.getState();
    if (!store.sidecarOnline) return;
    try {
      const st = await appleApi.status();
      store.setAppleStatus(st);

      if (st.bridgeConnected && st.nowPlaying && (st.isPlaying || store.currentTrack?.source === 'apple')) {
        if (st.isPlaying && !this.audio.paused) {
          this.audio.pause();
        }
        const np = st.nowPlaying;
        const appleTrack: Track = {
          id: `am_${np.id}`,
          rawId: np.id,
          source: 'apple',
          title: np.title,
          artist: np.artist,
          album: np.album,
          durationMs: np.durationMs || st.durationMs,
          coverUrl: np.coverUrl,
          format: 'Apple Music',
        };
        if (this.lastAppleTrackId !== appleTrack.id) {
          this.lastAppleTrackId = appleTrack.id;
          store.setCurrentTrack(appleTrack);
          store.setActivePlaybackLabel('Apple Music');
          store.setActivePlaybackMeta({
            sourceName: 'Apple Music',
            badgeLabel: 'HQ',
            badgeTier: 'hq',
            detailText: 'AAC 256kbps',
            activeEngine: 'apple',
          });
          store.pushRecentTrack(appleTrack);
          this.pushSmtc(appleTrack, st.isPlaying, st.currentTimeMs);
          this.loadLyricsForTrack(appleTrack).catch(() => {});
        }
        store.setIsPlaying(st.isPlaying);
        store.setProgress(st.currentTimeMs, st.durationMs || np.durationMs);
        syncSmtcPlayback(st.isPlaying, st.currentTimeMs, st.durationMs || np.durationMs);
      }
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
   * Smartly match missing album & cover art for a local track from NetEase / QQ.
   * When writeToFile is true, embeds matched metadata & cover back into the audio file via Rust lofty.
   */
  async smartMatchLocalTrackMeta(
    track: Track,
    writeToFile = false
  ): Promise<{ matched: boolean; track: Track; message: string }> {
    const store = usePlayerStore.getState();
    if (!store.sidecarOnline) {
      return { matched: false, track, message: '请等待本地服务启动后再匹配' };
    }
    const clean = parseCleanTrackMeta({
      title: track.title,
      artist: track.artist,
      album: track.album,
      durationMs: track.durationMs,
    });
    const query = `${clean.title} ${clean.artist}`.trim();
    if (!query) return { matched: false, track, message: '缺少可匹配的歌名信息' };

    const [ncmRes, qqRes] = await Promise.all([
      neteaseApi.search(query, 6).catch(() => ({ songs: [] as Track[] })),
      qqApi.search(query, 6).catch(() => ({ songs: [] as Track[] })),
    ]);

    const pool = [...(ncmRes.songs || []), ...(qqRes.songs || [])];
    let bestSong: Track | null = null;
    let bestScore = -1e9;
    for (const cand of pool) {
      const s = scoreSongCandidateMatch(clean, cand);
      if (s > bestScore) {
        bestScore = s;
        bestSong = cand;
      }
    }

    if (!bestSong || bestScore < 45) {
      return { matched: false, track, message: '未找到高置信度的专辑与封面匹配结果' };
    }

    const nextTitle = clean.title || bestSong.title;
    const nextArtist =
      track.artist && track.artist !== '未知艺术家' ? track.artist : bestSong.artist;
    const nextAlbum =
      track.album && track.album !== '本地音乐' ? track.album : bestSong.album || track.album;
    const nextCover = bestSong.coverUrl || track.coverUrl;

    if (writeToFile && track.localPath && isTauri()) {
      const updated = await writeLocalTrackTags({
        audioPath: track.localPath,
        title: nextTitle,
        artist: nextArtist,
        album: nextAlbum,
        coverSource: nextCover || undefined,
      });
      store.updateLocalTrack(updated);
      if (store.currentTrack?.id === updated.id) {
        this.syncCoverToDesktopLyrics(updated.coverUrl);
      }
      return { matched: true, track: updated, message: `已写入标签与封面：${nextAlbum || nextTitle}` };
    }

    store.setLocalTrackMetaOverride(track.id, {
      title: nextTitle,
      artist: nextArtist,
      album: nextAlbum,
      coverUrl: nextCover,
    });
    const patched: Track = {
      ...track,
      title: nextTitle,
      artist: nextArtist,
      album: nextAlbum,
      coverUrl: nextCover || track.coverUrl,
    };
    if (store.currentTrack?.id === track.id && nextCover) {
      this.syncCoverToDesktopLyrics(nextCover);
      this.pushSmtc(patched, store.isPlaying, store.currentTimeMs).catch(() => {});
    }
    return { matched: true, track: patched, message: `已匹配专辑：${nextAlbum || nextTitle}` };
  }

  private async tryProviderLyrics(
    provider: LyricProviderId,
    meta: {
      title: string;
      artist: string;
      album?: string;
      durationMs?: number;
      source?: string;
      rawId?: string;
      localPath?: string;
    }
  ): Promise<{
    lines: ReturnType<typeof parseLyricBundle>;
    label: string;
    matchScore: number;
    exactId: boolean;
  } | null> {
    try {
      const clean = parseCleanTrackMeta({
        title: meta.title,
        artist: meta.artist,
        album: meta.album,
        durationMs: meta.durationMs,
      });

      if (provider === 'local' && meta.localPath) {
        const localLrc = await getLocalLyrics(meta.localPath);
        if (localLrc) {
          const lines = parseLyricBundle({ lrc: localLrc });
          if (lines.length > 0) {
            return { lines, label: '本地歌词', matchScore: 140, exactId: true };
          }
        }
        return null;
      }
      if (provider === 'netease') {
        if (meta.source === 'netease' && meta.rawId) {
          const bundle = await neteaseApi.lyric(meta.rawId);
          const lines = parseLyricBundle(bundle);
          if (lines.length > 0) {
            return {
              lines,
              label: bundle.yrc ? '网易云 · 逐字' : '网易云',
              matchScore: 160,
              exactId: true,
            };
          }
        }
        const q = `${clean.title} ${clean.artist}`.trim();
        if (!q) return null;
        const search = await neteaseApi.search(q, 6);
        let bestSong: Track | null = null;
        let bestScore = -1e9;
        for (const cand of search.songs || []) {
          const sc = scoreSongCandidateMatch(clean, cand);
          if (sc > bestScore) {
            bestScore = sc;
            bestSong = cand;
          }
        }
        if (bestSong?.rawId && bestScore >= 40) {
          const bundle = await neteaseApi.lyric(bestSong.rawId);
          const lines = parseLyricBundle(bundle);
          if (lines.length > 0) {
            return {
              lines,
              label: bundle.yrc ? '网易云 · 逐字' : '网易云',
              matchScore: bestScore,
              exactId: false,
            };
          }
        }
        return null;
      }
      if (provider === 'qq') {
        if (meta.source === 'qq' && meta.rawId) {
          const bundle = await qqApi.lyric(meta.rawId);
          const lines = parseLyricBundle(bundle);
          if (lines.length > 0) {
            return { lines, label: 'QQ 音乐', matchScore: 160, exactId: true };
          }
        }
        const q = `${clean.title} ${clean.artist}`.trim();
        if (!q) return null;
        const search = await qqApi.search(q, 6);
        let bestSong: Track | null = null;
        let bestScore = -1e9;
        for (const cand of search.songs || []) {
          const sc = scoreSongCandidateMatch(clean, cand);
          if (sc > bestScore) {
            bestScore = sc;
            bestSong = cand;
          }
        }
        if (bestSong?.rawId && bestScore >= 40) {
          const bundle = await qqApi.lyric(bestSong.rawId);
          const lines = parseLyricBundle(bundle);
          if (lines.length > 0) {
            return { lines, label: 'QQ 音乐', matchScore: bestScore, exactId: false };
          }
        }
        return null;
      }
      if (provider === 'lrclib') {
        const res = await extraLyricsApi.lrclib({
          title: clean.title,
          artist: clean.artist,
          album: clean.album,
          duration: (clean.durationMs || 0) / 1000,
        });
        const list = res.candidates && res.candidates.length > 0 ? res.candidates : res.item ? [res.item] : [];
        let bestItem: (typeof list)[number] | null = null;
        let bestScore = -1e9;
        for (const c of list) {
          if (!c?.lrc) continue;
          const sc = scoreSongCandidateMatch(clean, {
            title: c.title,
            artist: c.artist,
            durationMs: ((c as { duration?: number }).duration || 0) * 1000,
          }) + (c.synced ? 25 : -20);
          if (sc > bestScore) {
            bestScore = sc;
            bestItem = c;
          }
        }
        if (bestItem?.lrc && bestScore >= 45) {
          const lines = parseLyricBundle({ lrc: bestItem.lrc });
          if (lines.length > 0) {
            return { lines, label: 'LRCLIB', matchScore: bestScore, exactId: false };
          }
        }
        return null;
      }
      if (provider === 'kugou') {
        const res = await extraLyricsApi.kugou(clean.title, clean.artist, clean.durationMs || 0);
        if (res.lrc && res.item) {
          const sc = scoreSongCandidateMatch(clean, {
            title: res.item.title || clean.title,
            artist: res.item.artist || clean.artist,
            durationMs: res.item.durationMs || 0,
          });
          if (sc >= 45) {
            const lines = parseLyricBundle({ lrc: res.lrc });
            if (lines.length > 0) {
              return { lines, label: '酷狗歌词', matchScore: sc, exactId: false };
            }
          }
        }
        return null;
      }
    } catch {}
    return null;
  }

  private async loadLyricsForExternal(ext: ExternalMediaState) {
    const store = usePlayerStore.getState();
    const order = store.lyricProviderOrder;
    syncDesktopLyricsTimeline(ext.title, ext.artist, []);
    if (!store.sidecarOnline) return;

    for (const provider of order) {
      if (provider === 'local') continue;
      const hit = await this.tryProviderLyrics(provider, {
        title: ext.title,
        artist: ext.artist,
        album: ext.album,
        durationMs: ext.durationMs,
      });
      if (hit && hit.lines.length > 0) {
        const payload: SyncLyricLinePayload[] = hit.lines
          .filter((l) => !l.isBG)
          .map((l) => ({
            startMs: Math.max(0, Math.floor(l.startTime || 0)),
            endMs: Math.max(0, Math.floor(l.endTime || l.startTime || 0)),
            text: (l.words || []).map((w) => w.word).join('').trim(),
            translation: (l.translatedLyric || '').trim(),
            roman: (l.romanLyric || '').trim(),
            words: (l.words || []).map((w) => ({
              text: w.word || '',
              startMs: Math.max(0, Math.floor(w.startTime || l.startTime || 0)),
              endMs: Math.max(0, Math.floor(w.endTime || w.startTime || l.endTime || 0)),
            })),
          }))
          .filter((l) => l.text.length > 0);
        syncDesktopLyricsTimeline(ext.title, ext.artist, payload);
        syncDesktopLyricsClock(ext.positionMs, ext.isPlaying);
        return;
      }
    }
  }

  private scoreLyricLines(lines: LyricLine[]): { score: number; hasWordSync: boolean; validCount: number } {
    if (!Array.isArray(lines) || lines.length === 0) {
      return { score: 0, hasWordSync: false, validCount: 0 };
    }
    let validCount = 0;
    let wordSyncedLines = 0;
    let translatedLines = 0;
    let romanLines = 0;
    for (const line of lines) {
      const txt = (line.words || []).map((w) => w.word).join('').trim();
      if (!txt) continue;
      if (/^(纯音乐|暂无歌词|作词|作曲|编曲|制作人|混音|母带)\s*[:：]?/i.test(txt)) continue;
      validCount++;
      if (
        Array.isArray(line.words) &&
        line.words.length > 1 &&
        line.words.some((w) => w.endTime > w.startTime)
      ) {
        wordSyncedLines++;
      }
      if (line.translatedLyric && line.translatedLyric.trim()) translatedLines++;
      if (line.romanLyric && line.romanLyric.trim()) romanLines++;
    }
    if (validCount === 0) return { score: 0, hasWordSync: false, validCount: 0 };
    const hasWordSync = wordSyncedLines >= Math.min(3, Math.ceil(validCount * 0.35));
    let score = Math.min(45, validCount * 2);
    if (validCount < 5) score -= 25;
    if (hasWordSync) score += 120;
    if (translatedLines >= 3) score += 25;
    if (romanLines >= 3) score += 10;
    return { score, hasWordSync, validCount };
  }

  private async loadLyricsForTrack(track: Track) {
    const store = usePlayerStore.getState();
    store.setLyrics([]);
    store.setLyricCandidates([]);
    this.pushDesktopLyricsTimeline();

    const meta = {
      title: track.title,
      artist: track.artist,
      album: track.album,
      durationMs: track.durationMs,
      source: track.source,
      rawId: track.rawId,
      localPath: track.localPath,
    };

    const applyBest = (lines: LyricLine[], label: string) => {
      if (usePlayerStore.getState().currentTrack?.id !== track.id) return;
      store.setLyrics(lines);
      store.setActiveLyricLabel(label);
      this.pushDesktopLyricsTimeline();
    };

    // 1. Always check embedded/local lyrics first for local files
    if (track.source === 'local') {
      const localHit = await this.tryProviderLyrics('local', meta);
      if (localHit && localHit.lines.length > 0) {
        const sc = this.scoreLyricLines(localHit.lines);
        if (sc.hasWordSync || !store.autoBestLyrics || !store.sidecarOnline) {
          applyBest(localHit.lines, localHit.label);
          return;
        }
      }
    }

    if (!store.sidecarOnline) return;

    // 2. Native platform exact-ID lyrics have highest accuracy trust
    const nativeProvider: LyricProviderId | null =
      track.source === 'netease' ? 'netease' : track.source === 'qq' ? 'qq' : null;
    let nativeHit: {
      lines: LyricLine[];
      label: string;
      matchScore: number;
      exactId: boolean;
    } | null = null;
    if (nativeProvider) {
      nativeHit = await this.tryProviderLyrics(nativeProvider, meta);
      if (nativeHit && nativeHit.lines.length > 0) {
        const sc = this.scoreLyricLines(nativeHit.lines);
        // Apply immediately so user gets accurate native lyrics right away
        applyBest(nativeHit.lines, nativeHit.label);
        if (store.keepNativeWordLyrics && sc.validCount >= 5) {
          // Keep exact native lyrics when it already has word sync OR has full line lyrics
          // Only look elsewhere when native has no word sync AND autoBestLyrics wants high-confidence upgrade
          if (sc.hasWordSync || !store.autoBestLyrics) {
            return;
          }
        }
      }
    }

    // 3. Auto-Best-Lyrics mode: query NetEase, QQ, Kugou, LRCLIB concurrently with strict version/duration scoring
    if (store.autoBestLyrics) {
      const providers: LyricProviderId[] = ['netease', 'qq', 'kugou', 'lrclib'].filter(
        (p) => p !== nativeProvider || !nativeHit
      ) as LyricProviderId[];

      const results = await Promise.all(
        providers.map(async (p) => {
          const hit = await this.tryProviderLyrics(p, meta);
          if (!hit || hit.lines.length === 0) return null;
          const sc = this.scoreLyricLines(hit.lines);
          // Validate lyric timeline does not drastically exceed track duration
          let durPenalty = 0;
          if (track.durationMs > 20000 && hit.lines.length > 0) {
            const lastMs = hit.lines[hit.lines.length - 1].startTime || 0;
            if (lastMs > track.durationMs + 12000) durPenalty = 140;
          }
          const combined = sc.score + hit.matchScore - durPenalty;
          return { ...hit, ...sc, combined };
        })
      );

      const allCandidates: Array<{
        lines: LyricLine[];
        label: string;
        combined: number;
        matchScore: number;
        hasWordSync: boolean;
        exactId: boolean;
      }> = [];

      if (nativeHit && nativeHit.lines.length > 0) {
        const nSc = this.scoreLyricLines(nativeHit.lines);
        // Strong +95 accuracy bonus for native exact-ID lyrics so cross-source mismatch never overrides it
        allCandidates.push({
          ...nativeHit,
          hasWordSync: nSc.hasWordSync,
          combined: nSc.score + nativeHit.matchScore + 95,
        });
      }

      for (const r of results) {
        if (!r || r.score <= 0) continue;
        // If native exact-ID lyrics already exist, only allow a cross-source replacement when matchScore is very high (>= 135) AND has word-sync
        if (nativeHit && nativeHit.lines.length >= 6) {
          if (!r.hasWordSync || r.matchScore < 135) continue;
        }
        allCandidates.push({
          lines: r.lines,
          label: r.label,
          combined: r.combined,
          matchScore: r.matchScore,
          hasWordSync: r.hasWordSync,
          exactId: r.exactId,
        });
      }

      if (allCandidates.length > 0) {
        allCandidates.sort((a, b) => b.combined - a.combined);
        applyBest(allCandidates[0].lines, allCandidates[0].label);
      }
      return;
    }

    // 4. Legacy sequential failover when autoBestLyrics is disabled
    const baseOrder = [...store.lyricProviderOrder];
    const preferred: LyricProviderId[] = [];
    if (nativeProvider) preferred.push(nativeProvider);
    for (const p of baseOrder) {
      if (p !== 'local' && !preferred.includes(p)) preferred.push(p);
    }

    for (const provider of preferred) {
      if (provider === nativeProvider && nativeHit) continue;
      const hit = await this.tryProviderLyrics(provider, meta);
      if (hit && hit.lines.length > 0) {
        applyBest(hit.lines, hit.label);
        return;
      }
    }
  }

  async fetchLyricCandidates(track?: Track): Promise<LyricCandidate[]> {
    const store = usePlayerStore.getState();
    const target = track || store.currentTrack;
    if (!target) return [];

    const candidates: LyricCandidate[] = [];
    if (target.localPath) {
      const localLrc = await getLocalLyrics(target.localPath).catch(() => null);
      if (localLrc) {
        candidates.push({
          id: `local_${target.id}`,
          title: target.title,
          artist: target.artist,
          album: target.album,
          sourceLabel: '本地歌词',
          type: 'local',
          localPath: target.localPath,
        });
      }
    }

    if (store.sidecarOnline) {
      const q = `${target.title} ${target.artist}`.trim();
      const [ncmRes, qqRes, lrcRes, kgRes] = await Promise.all([
        neteaseApi.search(q, 5).catch(() => ({ songs: [] })),
        qqApi.search(q, 4).catch(() => ({ songs: [] })),
        extraLyricsApi
          .lrclib({
            title: target.title,
            artist: target.artist,
            album: target.album,
            duration: target.durationMs / 1000,
          })
          .catch(() => ({ lrc: '', candidates: [] })),
        extraLyricsApi.kugou(target.title, target.artist).catch(() => ({ lrc: '', item: null })),
      ]);

      for (const s of ncmRes.songs || []) {
        if (!s.rawId) continue;
        candidates.push({
          id: `ncm_lrc_${s.rawId}`,
          title: s.title,
          artist: s.artist,
          album: s.album,
          sourceLabel: '网易云',
          type: 'netease',
          rawId: s.rawId,
        });
      }
      for (const s of qqRes.songs || []) {
        if (!s.rawId) continue;
        candidates.push({
          id: `qq_lrc_${s.rawId}`,
          title: s.title,
          artist: s.artist,
          album: s.album,
          sourceLabel: 'QQ 音乐',
          type: 'qq',
          rawId: s.rawId,
        });
      }
      for (const c of lrcRes.candidates || []) {
        candidates.push({
          id: `lrclib_${c.id}_${c.title}`,
          title: c.title || target.title,
          artist: c.artist || target.artist,
          album: c.album || target.album,
          sourceLabel: c.synced ? 'LRCLIB · 同步' : 'LRCLIB',
          type: 'lrclib',
          lrcText: c.lrc,
        });
      }
      if (kgRes.lrc) {
        candidates.push({
          id: `kg_lrc_${kgRes.item?.id || target.id}`,
          title: kgRes.item?.title || target.title,
          artist: kgRes.item?.artist || target.artist,
          album: target.album,
          sourceLabel: '酷狗',
          type: 'kugou',
          lrcText: kgRes.lrc,
        });
      }
    }

    store.setLyricCandidates(candidates);
    return candidates;
  }

  async applyLyricCandidate(candidate: LyricCandidate) {
    const store = usePlayerStore.getState();
    try {
      if (candidate.type === 'local' && candidate.localPath) {
        const lrc = await getLocalLyrics(candidate.localPath);
        if (lrc) {
          store.setLyrics(parseLyricBundle({ lrc }));
          store.setActiveLyricLabel('本地歌词');
          this.pushDesktopLyricsTimeline();
          store.showToast('已切换到本地歌词');
        }
        return;
      }
      if (candidate.type === 'netease' && candidate.rawId) {
        const bundle = await neteaseApi.lyric(candidate.rawId);
        const parsed = parseLyricBundle(bundle);
        store.setLyrics(parsed);
        store.setActiveLyricLabel(`网易云 (${bundle.yrc ? '逐字' : 'LRC'})`);
        this.pushDesktopLyricsTimeline();
        store.showToast(`已切换歌词：${candidate.title}`);
        return;
      }
      if (candidate.type === 'qq' && candidate.rawId) {
        const bundle = await qqApi.lyric(candidate.rawId);
        const parsed = parseLyricBundle(bundle);
        store.setLyrics(parsed);
        store.setActiveLyricLabel('QQ 音乐');
        this.pushDesktopLyricsTimeline();
        store.showToast(`已切换歌词：${candidate.title}`);
        return;
      }
      if ((candidate.type === 'lrclib' || candidate.type === 'kugou') && candidate.lrcText) {
        store.setLyrics(parseLyricBundle({ lrc: candidate.lrcText }));
        store.setActiveLyricLabel(candidate.sourceLabel);
        this.pushDesktopLyricsTimeline();
        store.showToast(`已切换歌词：${candidate.sourceLabel}`);
      }
    } catch (err: any) {
      store.showToast(err?.message || '加载歌词失败');
    }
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

  private async startStreamAt(
    url: string,
    meta: PlaybackMetaBadge,
    seq: number,
    seekToSec = 0,
    fadeDurationMs = 0
  ) {
    const store = usePlayerStore.getState();
    if (seq !== this.playSeq) return;

    store.setActivePlaybackMeta(meta);
    store.setActivePlaybackLabel(`${meta.sourceName} · ${meta.badgeLabel} ${meta.detailText}`.trim());

    const prevDeck = this.audio;
    const mode = store.transitionMode;
    const useFlowDsp = mode === 'smart';
    const needAudioDsp = useFlowDsp || store.loudnessNormalization || store.playerSpectrumEnabled;
    const useCrossfade =
      fadeDurationMs > 0 && mode !== 'off' && !prevDeck.paused && Boolean(prevDeck.src);

    if (useCrossfade) {
      this.stopOutgoingFade();
      this.outgoingAudio = prevDeck;
      this.audio = this.createDeck(needAudioDsp);
    } else {
      this.stopOutgoingFade();
      if (needAudioDsp && this.audio.crossOrigin !== 'anonymous') {
        this.audio.pause();
        this.audio = this.createDeck(true);
      }
    }

    const activeDeck = this.audio;
    const currentTrack = store.currentTrack;
    const isRemoteHttp = /^https?:\/\//i.test(url) && !url.startsWith(SIDECAR_BASE);
    const cacheKey =
      store.audioCacheEnabled && currentTrack && currentTrack.source !== 'local'
        ? `${currentTrack.source}:${currentTrack.rawId || currentTrack.id}:${meta.level || meta.badgeLabel}`
        : '';

    // Route remote HTTP streams through local CORS-enabled audio proxy (with disk audio cache when enabled)
    const playUrl =
      isRemoteHttp && (needAudioDsp || store.audioCacheEnabled)
        ? `${SIDECAR_BASE}/api/audio-proxy?url=${encodeURIComponent(url)}${
            cacheKey ? `&cacheKey=${encodeURIComponent(cacheKey)}` : ''
          }`
        : url;

    this.currentPlayUrl = playUrl;
    this.currentRawUrl = url;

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

    await activeDeck.play();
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
    options?: { autoCrossfade?: boolean; resumePositionSec?: number }
  ) {
    const seq = ++this.playSeq;
    const store = usePlayerStore.getState();
    const resumeSec = Math.max(0, options?.resumePositionSec || 0);
    this.pendingResumeSec = 0;

    if (queue && queue.length > 0) {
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

    const fadeMs =
      resumeSec > 0 || store.transitionMode === 'off'
        ? 0
        : options?.autoCrossfade
        ? store.crossfadeSeconds * 1000
        : 600;

    store.setIsLoadingTrack(true);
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
    if (store.transitionMode === 'off' || resumeSec > 0 || track.source === 'apple') {
      this.stopOutgoingFade();
      this.audio.pause();
    }

    this.pushSmtc(track, true, Math.floor(resumeSec * 1000));
    this.loadLyricsForTrack(track).catch(() => {});

    try {
      if (track.source === 'apple') {
        this.lastAppleTrackId = track.id;
        await openAppleMusicWindow(false);
        await appleMusicExec({
          type: 'playSong',
          songId: track.rawId || track.libraryId,
        });
        store.setActivePlaybackMeta({
          sourceName: 'Apple Music',
          badgeLabel: 'HQ',
          badgeTier: 'hq',
          detailText: 'AAC',
          activeEngine: 'apple',
        });
        store.setActivePlaybackLabel('Apple Music');
        store.setIsLoadingTrack(false);
        store.setIsPlaying(true);
        return;
      }

      if (store.appleStatus?.isPlaying) {
        appleMusicExec({ type: 'pause' }).catch(() => {});
      }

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
        const res = await lxApi.resolveMusicUrl({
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
        const badge = resolveQualityBadge({ level: res.quality });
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
        return;
      }

      if (track.source === 'qq' && track.rawId) {
        const res = await qqApi.songUrl(track.rawId, store.lxQuality === 'flac' ? 'flac' : '320k');
        if (res.url) {
          const badge = resolveQualityBadge({
            level: res.quality || '320k',
            format: res.type,
            bitrateKbps: res.bitrate,
          });
          await this.startStreamAt(
            res.url,
            {
              sourceName: 'QQ 音乐',
              badgeLabel: badge.label,
              badgeTier: badge.tier,
              detailText: res.bitrate ? `${res.bitrate}kbps` : (res.type || '').toUpperCase(),
              level: res.quality || '320k',
              activeEngine: 'qq',
            },
            seq,
            resumeSec,
            fadeMs
          );
          return;
        }
        if (store.autoLxFallback && store.activeLxSourceId) {
          const lxRes = await lxApi.resolveMusicUrl({
            platform: 'tx',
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
          const badge = resolveQualityBadge({ level: lxRes.quality });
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
              lxPlatform: 'tx',
            },
            seq,
            resumeSec,
            fadeMs
          );
          return;
        }
        throw new Error('该 QQ 音乐曲目需要登录绿钻账号或启用 LX 音源换源');
      }

      if (track.source === 'netease' && track.rawId) {
        const res = await neteaseApi.songUrl(track.rawId, store.neteaseQuality);
        if (res.url && !res.isTrial) {
          const badge = resolveQualityBadge({
            level: res.level || store.neteaseQuality,
            format: res.type,
            bitrateKbps: res.bitrate,
          });
          await this.startStreamAt(
            res.url,
            {
              sourceName: '网易云',
              badgeLabel: badge.label,
              badgeTier: badge.tier,
              detailText: res.bitrate ? `${res.bitrate}kbps` : (res.type || '').toUpperCase(),
              level: res.level || store.neteaseQuality,
              activeEngine: 'netease',
            },
            seq,
            resumeSec,
            fadeMs
          );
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
            const badge = resolveQualityBadge({ level: lxRes.quality });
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
          const badge = resolveQualityBadge({ level: res.level, bitrateKbps: res.bitrate });
          await this.startStreamAt(
            res.url,
            {
              sourceName: res.isTrial ? '网易云·试听' : '网易云',
              badgeLabel: badge.label,
              badgeTier: badge.tier,
              detailText: res.bitrate ? `${res.bitrate}kbps` : '',
              level: res.level || store.neteaseQuality,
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
          level: res.level || level,
          format: res.type,
          bitrateKbps: res.bitrate,
        });
        await this.startStreamAt(
          res.url,
          {
            ...meta,
            badgeLabel: badge.label,
            badgeTier: badge.tier,
            detailText: res.bitrate ? `${res.bitrate}kbps` : '',
            level: res.level || level,
          },
          seq,
          resumeSec
        );
        store.showToast(`已切换音质：${badge.label} ${res.bitrate ? `${res.bitrate}kbps` : ''}`);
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
        const badge = resolveQualityBadge({ level: lxRes.quality });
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
          level: res.level || store.neteaseQuality,
          format: res.type,
          bitrateKbps: res.bitrate,
        });
        await this.startStreamAt(
          res.url,
          {
            sourceName: '网易云',
            badgeLabel: badge.label,
            badgeTier: badge.tier,
            detailText: res.bitrate ? `${res.bitrate}kbps` : '',
            level: res.level || store.neteaseQuality,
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
        const badge = resolveQualityBadge({ level: lxRes.quality });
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
    if (store.currentTrack.source === 'apple') {
      await appleMusicExec({ type: 'play' }).catch(() => {});
      store.setIsPlaying(true);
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
    if (store.currentTrack?.source === 'apple') {
      await appleMusicExec({ type: 'pause' }).catch(() => {});
      store.setIsPlaying(false);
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
    if (store.currentTrack?.source === 'apple') {
      appleMusicExec({ type: 'seek', positionSec: clamped / 1000 }).catch(() => {});
      return;
    }
    if (!this.audio.src) {
      this.pendingResumeSec = clamped / 1000;
      return;
    }
    if (Number.isFinite(this.audio.duration)) {
      this.audio.currentTime = clamped / 1000;
    }
    syncSmtcPlayback(!this.audio.paused, clamped, store.durationMs);
  }

  setVolume(vol: number) {
    const store = usePlayerStore.getState();
    store.setVolume(vol);
    this.audio.volume = Math.max(0, Math.min(1, vol));
    if (store.currentTrack?.source === 'apple') {
      appleMusicExec({ type: 'volume', volume: vol }).catch(() => {});
    }
  }

  toggleMute() {
    const store = usePlayerStore.getState();
    const nextMuted = !store.muted;
    store.setMuted(nextMuted);
    this.audio.volume = nextMuted ? 0 : store.volume;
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
    if (store.currentTrack?.source === 'apple' && store.queue.length <= 1) {
      appleMusicExec({ type: 'next' }).catch(() => {});
      return;
    }
    if (store.queue.length === 0) return;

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
      if (store.playMode === 'sequence') {
        if (!autoCrossfade) this.pause();
        return;
      }
      nextIdx = 0;
    }
    const target = store.queue[nextIdx];
    if (target) this.playTrack(target, undefined, { autoCrossfade });
  }

  async toggleHeartbeatMode() {
    const store = usePlayerStore.getState();
    if (store.heartbeatActive) {
      store.setHeartbeatActive(false);
      store.showToast('已关闭心动模式');
      return;
    }
    const seed = store.currentTrack;
    if (!seed) {
      store.showToast('请先播放一首歌曲再开启心动模式');
      return;
    }
    store.showToast('正在生成心动模式推荐队列…');
    try {
      const favPlaylistId = store.neteasePlaylists[0]?.id;
      const res = await neteaseApi.heartbeat({
        id: seed.source === 'netease' ? seed.rawId : undefined,
        pid: favPlaylistId,
        keyword: `${seed.artist.split('/')[0].trim()} ${seed.title}`,
      });
      const fresh = (res.tracks || []).filter((t) => t.id !== seed.id);
      if (fresh.length === 0) {
        store.showToast('暂未获取到心动推荐曲目');
        return;
      }
      const nextQueue = [seed, ...fresh];
      usePlayerStore.setState({ queue: nextQueue, currentIndex: 0 });
      store.setPlayMode('loop');
      store.setHeartbeatActive(true);
      store.showToast(`心动模式已开启（已匹配 ${fresh.length} 首相似曲目）`);
    } catch {
      store.showToast('心动模式获取失败，请检查网络或登录状态');
    }
  }

  previous() {
    const store = usePlayerStore.getState();
    if (store.currentTrack?.source === 'apple' && store.queue.length <= 1) {
      appleMusicExec({ type: 'previous' }).catch(() => {});
      return;
    }
    if (store.currentTimeMs > 4000) {
      this.seek(0);
      return;
    }
    if (store.queue.length === 0) return;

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
    this.audio.pause();
    this.audio.src = '';
    usePlayerStore.getState().setIsPlaying(false);
    clearSmtc();
  }
}

export const audioEngine = new AuraAudioEngine();
