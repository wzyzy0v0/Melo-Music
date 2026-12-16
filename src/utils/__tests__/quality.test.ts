import { describe, it, expect } from 'vitest';
import { resolveQualityBadge, formatQualityWithKhz, isSkyLevel, isDecodeFailure, NETEASE_SKY_DOWNGRADE_LEVELS } from '../quality';
import { evaluateSmartPlaylist } from '../smartPlaylists';
import type { Track } from '../../types/music';

describe('quality badge resolver', () => {
  it('classifies lossless CD FLAC as SQ and 24bit/96kHz as Hi-Res', () => {
    expect(resolveQualityBadge({ level: 'lossless', format: 'FLAC', sampleRateHz: 44100 })).toEqual({
      label: 'SQ',
      tier: 'sq',
    });
    expect(resolveQualityBadge({ format: 'FLAC', sampleRateHz: 96000, bitDepth: 24 })).toEqual({
      label: 'Hi-Res',
      tier: 'hires',
    });
    expect(resolveQualityBadge({ level: 'jymaster' })).toEqual({
      label: '母带',
      tier: 'master',
    });
  });

  it('formats bitrate cleanly with lowercase kbps unit', () => {
    const label = formatQualityWithKhz(
      { badgeLabel: 'SQ', badgeTier: 'sq', detailText: 'FLAC 920 kbps' },
      { sampleRate: 44100 }
    );
    expect(label).toBe('SQ · 920 kbps');
  });
});

describe('smart playlist evaluator', () => {
  const sampleTracks: Track[] = [
    {
      id: 'local_1',
      source: 'local',
      title: '晴天',
      artist: '周杰伦',
      album: '叶惠美',
      coverUrl: '',
      durationMs: 269000,
      lossless: true,
      format: 'FLAC',
    },
    {
      id: 'ncm_2',
      source: 'netease',
      title: '稻香',
      artist: '周杰伦',
      album: '魔杰座',
      coverUrl: '',
      durationMs: 223000,
      lossless: false,
      format: 'MP3',
    },
  ];

  it('filters lossless-only smart playlist accurately', () => {
    const result = evaluateSmartPlaylist(
      {
        id: 'sp_lossless',
        name: '无损专区',
        losslessOnly: true,
        limit: 50,
      },
      {
        localTracks: [sampleTracks[0]],
        likedTrackIds: ['ncm_2'],
        recentTracks: sampleTracks,
        localPlaylists: [],
        listeningStats: {
          totalPlays: 0,
          totalSec: 0,
          tracks: {},
          artists: {},
          sources: {},
        },
      }
    );
    expect(result.map((t) => t.id)).toEqual(['local_1']);
  });
});

describe('sky decode fallback helpers', () => {
  it('identifies sky level and downgrade chain', () => {
    expect(isSkyLevel('sky')).toBe(true);
    expect(isSkyLevel('lossless')).toBe(false);
    expect(NETEASE_SKY_DOWNGRADE_LEVELS[0]).toBe('hires');
    expect(NETEASE_SKY_DOWNGRADE_LEVELS).not.toContain('sky');
  });
  it('detects decode failures only', () => {
    expect(isDecodeFailure({ name: 'NotSupportedError' })).toBe(true);
    expect(isDecodeFailure(new Error('Failed to load because no supported source was found'))).toBe(true);
    expect(isDecodeFailure(null, 4)).toBe(true);
    expect(isDecodeFailure(new Error('network timeout'))).toBe(false);
    expect(isDecodeFailure(null, 2)).toBe(false);
  });
});
