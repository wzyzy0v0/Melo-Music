import { describe, it, expect } from 'vitest';
import {
  extractVersionTags,
  parseCleanTrackMeta,
  scoreSongCandidateMatch,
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
});
