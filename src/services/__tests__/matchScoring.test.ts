import { describe, it, expect } from 'vitest';
import {
  STRICT_TTML_FALLBACK_THRESHOLD,
  extractVersionTags,
  isLyricCacheEntryFresh,
  parseCleanTrackMeta,
  scoreSongCandidateMatch,
  scoreStrictCrossSourceTtmlMatch,
} from '../audio/matchScoring';

describe('cross-source song & lyric match scoring', () => {
  it('extracts artist/title from filename and strips quality tags', () => {
    const cleaned = parseCleanTrackMeta({
      title: '周杰伦 - 七里香 [FLAC]',
      artist: '未知艺术家',
    });
    expect(cleaned.artist).toBe('周杰伦');
    expect(cleaned.title).toBe('七里香');
  });

  it('penalizes version mismatch (Live vs studio) and duration mismatch', () => {
    expect(extractVersionTags('七里香 (Live)')).toContain('live');
    const exactScore = scoreSongCandidateMatch(
      { title: '七里香', artist: '周杰伦', durationMs: 299000 },
      { title: '七里香', artist: '周杰伦', durationMs: 299500 }
    );
    const liveMismatch = scoreSongCandidateMatch(
      { title: '七里香', artist: '周杰伦', durationMs: 299000 },
      { title: '七里香 (Live)', artist: '周杰伦', durationMs: 340000 }
    );
    expect(exactScore).toBeGreaterThan(150);
    expect(liveMismatch).toBeLessThan(exactScore - 120);
  });

  it('enforces strict cross-source TTML fallback threshold and hard rejections', () => {
    const validScore = scoreStrictCrossSourceTtmlMatch(
      { title: '七里香', artist: '周杰伦', durationMs: 299000 },
      { title: '七里香', artist: '周杰伦', durationMs: 301000 }
    );
    expect(validScore).toBeGreaterThanOrEqual(STRICT_TTML_FALLBACK_THRESHOLD);

    // Version tag mismatch must be rejected
    expect(
      scoreStrictCrossSourceTtmlMatch(
        { title: '七里香', artist: '周杰伦', durationMs: 299000 },
        { title: '七里香 (Live)', artist: '周杰伦', durationMs: 300000 }
      )
    ).toBeLessThan(0);

    // Duration diff > 6.5s must be rejected
    expect(
      scoreStrictCrossSourceTtmlMatch(
        { title: '七里香', artist: '周杰伦', durationMs: 299000 },
        { title: '七里香', artist: '周杰伦', durationMs: 310000 }
      )
    ).toBeLessThan(0);

    // Artist mismatch must be rejected
    expect(
      scoreStrictCrossSourceTtmlMatch(
        { title: '七里香', artist: '周杰伦', durationMs: 299000 },
        { title: '七里香', artist: '林俊杰', durationMs: 299000 }
      )
    ).toBeLessThan(0);
  });

  it('expires fallback and legacy lyric cache entries while keeping fresh manual/direct entries', () => {
    const now = Date.UTC(2026, 11, 28, 12, 0, 0);
    const dayMs = 24 * 60 * 60 * 1000;

    // Legacy cache without meta expires after 3 days
    expect(isLyricCacheEntryFresh(now - 4 * dayMs, undefined, now)).toBe(false);
    expect(isLyricCacheEntryFresh(now - 1 * dayMs, undefined, now)).toBe(true);

    // Fallback cache expires after 3 days
    expect(isLyricCacheEntryFresh(now - 4 * dayMs, { matchMode: 'fallback' }, now)).toBe(false);

    // Direct cache stays fresh within 14 days
    expect(isLyricCacheEntryFresh(now - 10 * dayMs, { matchMode: 'direct' }, now)).toBe(true);
    expect(isLyricCacheEntryFresh(now - 15 * dayMs, { matchMode: 'direct' }, now)).toBe(false);

    // Manual selection stays fresh within 30 days
    expect(isLyricCacheEntryFresh(now - 25 * dayMs, { matchMode: 'manual' }, now)).toBe(true);
  });
});
