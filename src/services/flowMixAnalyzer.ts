export interface TrackMixProfile {
  trackId: string;
  durationSec: number;
  bpm: number; // 70..160 normalized BPM, 0 if uncertain
  bpmConfidence: number; // 0..1
  introEntrySec: number; // First meaningful musical onset (skip leading silence)
  outroCueSec: number; // Best timestamp to start fading out
  bodyRms: number; // Effective loudness of main body
}

const MAX_CACHE = 32;
const MAX_ANALYZE_BYTES = 28 * 1024 * 1024;
const profileCache = new Map<string, TrackMixProfile>();
const inflight = new Map<string, Promise<TrackMixProfile | null>>();

export function getCachedMixProfile(trackId: string): TrackMixProfile | null {
  return profileCache.get(trackId) || null;
}

function setCachedMixProfile(trackId: string, profile: TrackMixProfile) {
  if (profileCache.has(trackId)) {
    profileCache.delete(trackId);
  }
  profileCache.set(trackId, profile);
  if (profileCache.size > MAX_CACHE) {
    const oldest = profileCache.keys().next().value;
    if (oldest) profileCache.delete(oldest);
  }
}

/**
 * Computes BPM, intro entry, outro energy drop cue, and main body RMS
 * from a decoded AudioBuffer, then lets the caller drop the buffer immediately.
 */
function analyzeAudioBuffer(trackId: string, buffer: AudioBuffer): TrackMixProfile {
  const sr = buffer.sampleRate;
  const totalSamples = buffer.length;
  const durationSec = buffer.duration || totalSamples / sr;

  // Mix down to mono Float32Array (decimated by 2 if >= 44.1kHz to keep CPU/RAM lean)
  const stride = sr >= 44100 ? 2 : 1;
  const effSr = sr / stride;
  const monoLen = Math.floor(totalSamples / stride);
  const mono = new Float32Array(monoLen);
  const chCount = Math.min(2, buffer.numberOfChannels);
  const ch0 = buffer.getChannelData(0);
  const ch1 = chCount > 1 ? buffer.getChannelData(1) : null;

  if (ch1) {
    for (let i = 0; i < monoLen; i++) {
      const idx = i * stride;
      mono[i] = (ch0[idx] + ch1[idx]) * 0.5;
    }
  } else {
    for (let i = 0; i < monoLen; i++) {
      mono[i] = ch0[i * stride];
    }
  }

  // 1. 50ms RMS envelope across the full track for intro/outro/loudness
  const win50 = Math.max(1, Math.floor(effSr * 0.05));
  const numFrames = Math.floor(monoLen / win50);
  const rmsEnv = new Float32Array(numFrames);
  const sortedRms: number[] = [];

  for (let f = 0; f < numFrames; f++) {
    const start = f * win50;
    let sumSq = 0;
    for (let j = 0; j < win50; j++) {
      const v = mono[start + j];
      sumSq += v * v;
    }
    const r = Math.sqrt(sumSq / win50);
    rmsEnv[f] = r;
    if (r > 0.004) sortedRms.push(r);
  }

  sortedRms.sort((a, b) => a - b);
  const bodyRms =
    sortedRms.length > 0
      ? sortedRms[Math.min(sortedRms.length - 1, Math.floor(sortedRms.length * 0.65))]
      : 0.12;

  // 2. Intro entry point: first sustained musical energy within first 22s
  const introThresh = Math.max(0.015, bodyRms * 0.22);
  const maxIntroFrame = Math.min(numFrames - 2, Math.floor(22 / 0.05));
  let introEntrySec = 0;
  for (let f = 0; f < maxIntroFrame; f++) {
    if (rmsEnv[f] >= introThresh && rmsEnv[f + 1] >= introThresh * 0.85) {
      // Back off 0.12s so we don't clip the first attack transient
      introEntrySec = Math.max(0, f * 0.05 - 0.12);
      break;
    }
  }
  // Cap intro trim to 12s so intentional quiet intros aren't skipped too aggressively
  introEntrySec = Math.min(introEntrySec, 12);

  // 3. Outro cue point: scan backwards in the last 32s to locate where energy falls below 42% of body
  const outroThresh = Math.max(0.02, bodyRms * 0.42);
  const minOutroFrame = Math.max(0, numFrames - Math.floor(32 / 0.05));
  let lastStrongFrame = numFrames - 1;
  for (let f = numFrames - 1; f >= minOutroFrame; f--) {
    if (rmsEnv[f] >= outroThresh) {
      lastStrongFrame = f;
      break;
    }
  }
  // Start fading slightly before the energy cliff, clamped to a safe window [dur-24s, dur-3.5s]
  const rawOutroSec = lastStrongFrame * 0.05;
  const outroCueSec = Math.max(
    Math.min(durationSec - 3.5, Math.max(durationSec - 24, rawOutroSec - 1.5)),
    Math.max(10, durationSec * 0.65)
  );

  // 4. BPM estimation via low-pass onset flux + autocorrelation on a 32s core slice
  const sliceStartSec = Math.min(Math.max(12, durationSec * 0.22), Math.max(0, durationSec - 34));
  const sliceDurSec = Math.min(32, Math.max(8, durationSec - sliceStartSec - 2));
  const { bpm, confidence } = estimateBpm(mono, effSr, sliceStartSec, sliceDurSec);

  return {
    trackId,
    durationSec,
    bpm,
    bpmConfidence: confidence,
    introEntrySec: Number(introEntrySec.toFixed(2)),
    outroCueSec: Number(outroCueSec.toFixed(2)),
    bodyRms: Number(bodyRms.toFixed(4)),
  };
}

function estimateBpm(
  mono: Float32Array,
  sr: number,
  startSec: number,
  durSec: number
): { bpm: number; confidence: number } {
  const startIdx = Math.floor(startSec * sr);
  const endIdx = Math.min(mono.length, startIdx + Math.floor(durSec * sr));
  if (endIdx - startIdx < sr * 6) {
    return { bpm: 0, confidence: 0 };
  }

  // Simple 1-pole low-pass filter (~180 Hz) to emphasize kick/bass transients
  const rc = 1 / (2 * Math.PI * 180);
  const dt = 1 / sr;
  const alpha = dt / (rc + dt);

  // 10ms energy frames (100 Hz envelope rate)
  const hop = Math.max(1, Math.floor(sr * 0.01));
  const envRate = sr / hop;
  const frameCount = Math.floor((endIdx - startIdx) / hop);
  const env = new Float32Array(frameCount);

  let lp = 0;
  for (let f = 0; f < frameCount; f++) {
    const base = startIdx + f * hop;
    let sum = 0;
    for (let j = 0; j < hop; j++) {
      lp = lp + alpha * (mono[base + j] - lp);
      sum += lp * lp;
    }
    env[f] = Math.sqrt(sum / hop);
  }

  // Half-wave rectified first-order difference (onset flux)
  const flux = new Float32Array(frameCount);
  let meanFlux = 0;
  for (let f = 1; f < frameCount; f++) {
    const d = env[f] - env[f - 1];
    flux[f] = d > 0 ? d : 0;
    meanFlux += flux[f];
  }
  meanFlux /= Math.max(1, frameCount);
  for (let f = 0; f < frameCount; f++) {
    flux[f] = Math.max(0, flux[f] - meanFlux * 0.5);
  }

  // Autocorrelation over BPM 70..160 (lag in frames)
  const minLag = Math.max(1, Math.floor((60 / 160) * envRate));
  const maxLag = Math.min(Math.floor(frameCount / 3), Math.ceil((60 / 70) * envRate));
  if (maxLag <= minLag) return { bpm: 0, confidence: 0 };

  let bestLag = minLag;
  let bestScore = -1;
  let sumScores = 0;
  let countScores = 0;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0;
    const limit = frameCount - lag;
    for (let i = 0; i < limit; i++) {
      corr += flux[i] * flux[i + lag];
    }
    // Slight perceptual prior favoring 90..138 BPM
    const candBpm = (60 * envRate) / lag;
    const prior = 1 - Math.abs(candBpm - 116) / 140;
    const weighted = (corr / limit) * (0.85 + 0.15 * Math.max(0, prior));
    sumScores += weighted;
    countScores++;
    if (weighted > bestScore) {
      bestScore = weighted;
      bestLag = lag;
    }
  }

  const avgScore = sumScores / Math.max(1, countScores);
  const ratio = avgScore > 1e-9 ? bestScore / avgScore : 0;
  const bpm = Math.round(((60 * envRate) / bestLag) * 10) / 10;
  const confidence = Math.max(0, Math.min(1, (ratio - 1.08) / 0.85));

  if (confidence < 0.18 || !Number.isFinite(bpm)) {
    return { bpm: 0, confidence: 0 };
  }
  return { bpm, confidence };
}

/**
 * Fetches & decodes audio URL asynchronously for FlowMix Pro analysis.
 * AudioBuffer is discarded immediately after extracting compact numeric cues.
 */
export async function analyzeTrackForFlowMix(
  trackId: string,
  playUrl: string
): Promise<TrackMixProfile | null> {
  if (!trackId || !playUrl) return null;
  const cached = getCachedMixProfile(trackId);
  if (cached) return cached;

  const existing = inflight.get(trackId);
  if (existing) return existing;

  const job = (async (): Promise<TrackMixProfile | null> => {
    let ctx: AudioContext | null = null;
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 14000);
      const res = await fetch(playUrl, { signal: controller.signal });
      window.clearTimeout(timer);
      if (!res.ok) return null;

      // Guard against large lossless files > 28 MB so WebView2 never stalls decoding
      const contentLen = Number(res.headers.get('content-length') || '0');
      if (contentLen > MAX_ANALYZE_BYTES) return null;

      const arrayBuf = await res.arrayBuffer();
      if (arrayBuf.byteLength > MAX_ANALYZE_BYTES || arrayBuf.byteLength < 8192) {
        return null;
      }

      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return null;
      ctx = new Ctx();
      const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
      const profile = analyzeAudioBuffer(trackId, decoded);
      setCachedMixProfile(trackId, profile);
      return profile;
    } catch {
      return null;
    } finally {
      inflight.delete(trackId);
      if (ctx) {
        ctx.close().catch(() => {});
      }
    }
  })();

  inflight.set(trackId, job);
  return job;
}

/**
 * Computes optimal tempo-sync playbackRate for incoming track so beats align cleanly.
 * Supports half-time / double-time tempo matching (e.g., 70 BPM <-> 140 BPM).
 */
export function computeBeatSyncRate(outBpm: number, inBpm: number): number {
  if (!outBpm || !inBpm || outBpm < 50 || inBpm < 50) return 1;
  const candidates = [outBpm / inBpm, (outBpm * 2) / inBpm, outBpm / (inBpm * 2)];
  let best = 1;
  let bestDist = Infinity;
  for (const r of candidates) {
    const dist = Math.abs(r - 1);
    if (dist < bestDist) {
      bestDist = dist;
      best = r;
    }
  }
  // Only tempo-match when within +-12% so vocals/grooves stay completely natural
  if (bestDist > 0.12) return 1;
  return Math.max(0.9, Math.min(1.1, Number(best.toFixed(4))));
}
