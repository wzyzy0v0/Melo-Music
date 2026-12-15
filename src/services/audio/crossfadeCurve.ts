/**
 * Pure math utilities for equal-power crossfade curves, BPM tempo matching,
 * and ReplayGain / loudness normalization.
 */

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/**
 * Equal-power crossfade gains at progress t in [0, 1].
 * Preserves perceived acoustic energy (out^2 + in^2 === 1).
 */
export function equalPowerGains(t: number): { fadeOut: number; fadeIn: number } {
  const clamped = clamp(t, 0, 1);
  return {
    fadeOut: Math.cos(clamped * Math.PI * 0.5),
    fadeIn: Math.sin(clamped * Math.PI * 0.5),
  };
}

/**
 * Compute gentle playbackRate nudge for beat-matched transitions.
 * Returns 1.0 when BPM difference is too large or confidence is low.
 */
export function computeTempoMatchRate(
  sourceBpm: number,
  targetBpm: number,
  maxDeltaRatio = 0.06
): number {
  if (!Number.isFinite(sourceBpm) || !Number.isFinite(targetBpm)) return 1;
  if (sourceBpm <= 0 || targetBpm <= 0) return 1;

  // Consider half-time / double-time equivalents
  const candidates = [targetBpm, targetBpm * 2, targetBpm * 0.5];
  let bestRate = 1;
  let bestDiff = Infinity;
  for (const cand of candidates) {
    const rate = sourceBpm / cand;
    const diff = Math.abs(rate - 1);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestRate = rate;
    }
  }
  if (bestDiff > maxDeltaRatio) return 1;
  return clamp(bestRate, 1 - maxDeltaRatio, 1 + maxDeltaRatio);
}

/**
 * Convert measured body RMS to a gentle ReplayGain-like linear multiplier.
 */
export function computeLoudnessGain(bodyRms: number, targetRms = 0.14): number {
  if (!Number.isFinite(bodyRms) || bodyRms <= 0.005) return 1;
  const raw = targetRms / bodyRms;
  return clamp(raw, 0.5, 1.45);
}

export function formatDurationMs(ms: number): string {
  const safeSec = Math.max(0, Math.floor((ms || 0) / 1000));
  const min = Math.floor(safeSec / 60);
  const sec = safeSec % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}
