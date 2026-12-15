import { describe, it, expect } from 'vitest';
import {
  equalPowerGains,
  computeTempoMatchRate,
  computeLoudnessGain,
  formatDurationMs,
} from '../audio/crossfadeCurve';

describe('crossfade & FlowMix math', () => {
  it('maintains constant acoustic power along equal-power curve', () => {
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const { fadeOut, fadeIn } = equalPowerGains(t);
      expect(fadeOut * fadeOut + fadeIn * fadeIn).toBeCloseTo(1, 5);
    }
  });

  it('matches close BPMs including half-time/double-time and ignores large gaps', () => {
    expect(computeTempoMatchRate(120, 124)).toBeCloseTo(120 / 124, 4);
    expect(computeTempoMatchRate(120, 61)).toBeCloseTo(120 / 122, 4);
    expect(computeTempoMatchRate(120, 160)).toBe(1);
  });

  it('clamps loudness gain safely', () => {
    expect(computeLoudnessGain(0.14)).toBeCloseTo(1, 3);
    expect(computeLoudnessGain(0.01)).toBe(1.45);
    expect(computeLoudnessGain(0.9)).toBe(0.5);
  });

  it('formats track duration cleanly', () => {
    expect(formatDurationMs(0)).toBe('0:00');
    expect(formatDurationMs(65000)).toBe('1:05');
    expect(formatDurationMs(269900)).toBe('4:29');
  });
});
