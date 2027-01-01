import { describe, expect, it } from 'vitest';
import { formatDownloadFilename } from '../trackActions';
import type { Track } from '../../types/music';

const sampleTrack: Track = {
  id: 'ncm_123',
  rawId: '123',
  source: 'netease',
  title: '晴天',
  artist: '周杰伦',
  album: '叶惠美',
  durationMs: 269000,
  coverUrl: '',
};

describe('formatDownloadFilename', () => {
  it('formats artist-title by default', () => {
    expect(formatDownloadFilename(sampleTrack, 'flac', 'artist-title')).toBe('周杰伦 - 晴天.flac');
  });

  it('formats title-artist', () => {
    expect(formatDownloadFilename(sampleTrack, 'mp3', 'title-artist')).toBe('晴天 - 周杰伦.mp3');
  });

  it('formats index-artist-title with zero padding when trackNumber provided', () => {
    expect(formatDownloadFilename(sampleTrack, 'flac', 'index-artist-title', 3)).toBe(
      '03. 周杰伦 - 晴天.flac'
    );
    expect(formatDownloadFilename(sampleTrack, 'flac', 'index-artist-title', 12)).toBe(
      '12. 周杰伦 - 晴天.flac'
    );
  });

  it('falls back to artist-title when trackNumber is missing', () => {
    expect(formatDownloadFilename(sampleTrack, 'flac', 'index-artist-title')).toBe(
      '周杰伦 - 晴天.flac'
    );
  });
});
