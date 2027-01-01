import { describe, expect, it } from 'vitest';
import type { Track } from '../../types/music';
import { buildSmartShuffleOrder, describeSmartShuffleDims } from '../smartShuffle';

function makeTrack(id: string, artist: string): Track {
  return {
    id,
    source: 'local',
    title: `Song ${id}`,
    artist,
    album: 'Album',
    durationMs: 200_000,
    coverUrl: '',
  };
}

describe('smartShuffle 2D dimensions', () => {
  const queue = [
    makeTrack('anchor', 'Artist 0'),
    makeTrack('t1', 'Artist 1'),
    makeTrack('t2', 'Artist 2'),
    makeTrack('t3', 'Artist 3'),
    makeTrack('t4', 'Artist 4'),
  ];

  it('prioritizes high FlowRank tracks when styleJump moves toward 风格相似 (-1)', () => {
    const order = buildSmartShuffleOrder(queue, 0, {
      dims: { familiarity: 0, styleJump: -1 },
      flowScores: { t1: 0.2, t2: 0.95, t3: 0.5, t4: 0.85 },
      seed: 42,
    });
    expect(order[0]).toBe(0);
    // t2 (0.95) and t4 (0.85) should appear ahead of t1 (0.2)
    expect(order.indexOf(2)).toBeLessThan(order.indexOf(1));
    expect(order.indexOf(4)).toBeLessThan(order.indexOf(1));
  });

  it('prioritizes low FlowRank tracks when styleJump moves toward 风格跳跃 (+1)', () => {
    const order = buildSmartShuffleOrder(queue, 0, {
      dims: { familiarity: 0, styleJump: 1 },
      flowScores: { t1: 0.12, t2: 0.96, t3: 0.55, t4: 0.88 },
      seed: 42,
    });
    expect(order[0]).toBe(0);
    expect(order.indexOf(1)).toBeLessThan(order.indexOf(2));
  });

  it('respects familiarity axis between 极少听 (-1) and 最常听 (+1)', () => {
    const playCounts = { t1: 0, t2: 80, t3: 2, t4: 45 };
    const mostPlayed = buildSmartShuffleOrder(queue, 0, {
      dims: { familiarity: 1, styleJump: 0 },
      playCounts,
      seed: 7,
    });
    const leastPlayed = buildSmartShuffleOrder(queue, 0, {
      dims: { familiarity: -1, styleJump: 0 },
      playCounts,
      seed: 7,
    });
    expect(mostPlayed.indexOf(2)).toBeLessThan(mostPlayed.indexOf(1));
    expect(leastPlayed.indexOf(1)).toBeLessThan(leastPlayed.indexOf(2));
  });

  it('formats human-readable labels for 2D coordinates', () => {
    expect(describeSmartShuffleDims({ familiarity: 0, styleJump: 0 })).toBe('均衡随机');
    expect(describeSmartShuffleDims({ familiarity: 0.8, styleJump: -0.7 })).toBe('风格相似 · 最常听');
    expect(describeSmartShuffleDims({ familiarity: -0.6, styleJump: 0.9 })).toBe('风格跳跃 · 极少听');
  });
});
