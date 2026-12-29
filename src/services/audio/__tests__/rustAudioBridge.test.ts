import { describe, expect, it } from 'vitest';
import { ClockInterpolator, copySpectrumBins } from '../rustAudioBridge';

describe('ClockInterpolator', () => {
  it('extrapolates smoothly while playing and clamps to duration', () => {
    const clock = new ClockInterpolator();
    clock.updateAnchor(1000, 5000, true, 1.0, 100);
    expect(clock.getPositionMs(350)).toBe(1250);
    expect(clock.getPositionMs(9000)).toBe(5000);
  });

  it('freezes position when paused', () => {
    const clock = new ClockInterpolator();
    clock.updateAnchor(2400, 10000, true, 1.0, 0);
    clock.setPlaying(false, 600);
    expect(clock.getPositionMs(600)).toBe(3000);
    expect(clock.getPositionMs(5000)).toBe(3000);
  });

  it('scales elapsed time by playbackRate and preserves continuity on rate changes', () => {
    const clock = new ClockInterpolator();
    clock.updateAnchor(1000, 20000, true, 1.5, 0);
    expect(clock.getPositionMs(1000)).toBe(2500);
    clock.setPlaybackRate(0.5, 1000);
    expect(clock.getPositionMs(2000)).toBe(3000);
  });

  it('resets anchor immediately on seek', () => {
    const clock = new ClockInterpolator();
    clock.updateAnchor(1000, 10000, true, 1.0, 0);
    clock.seek(7500, 500);
    expect(clock.getPositionMs(500)).toBe(7500);
    expect(clock.getPositionMs(1000)).toBe(8000);
  });
});

describe('copySpectrumBins', () => {
  it('returns false when input is empty or all zero', () => {
    const dst = new Uint8Array(128);
    expect(copySpectrumBins([], dst)).toBe(false);
    expect(copySpectrumBins(new Array(64).fill(0), dst)).toBe(false);
  });

  it('interpolates 64-bin spectrum into 128-bin target buffer', () => {
    const src = Array.from({ length: 64 }, (_, i) => i * 4);
    const dst = new Uint8Array(128);
    expect(copySpectrumBins(src, dst)).toBe(true);
    expect(dst[0]).toBe(0);
    expect(dst[127]).toBe(252);
    expect(dst[64]).toBeGreaterThan(120);
    expect(dst[64]).toBeLessThan(136);
  });
});
