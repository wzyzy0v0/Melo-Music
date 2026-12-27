import { describe, it, expect } from 'vitest';
import {
  resolveQualityBadge,
  formatQualityWithKhz,
  formatAppleQualityPill,
  isSkyLevel,
  isDecodeFailure,
  NETEASE_SKY_DOWNGRADE_LEVELS,
} from '../quality';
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

  it('infers lossless from URL extension and dotted format strings', () => {
    expect(
      resolveQualityBadge({ url: 'https://cdn.example.com/audio/song.flac?token=abc' })
    ).toEqual({
      label: 'SQ',
      tier: 'sq',
    });
    expect(resolveQualityBadge({ format: '.flac', bitrateKbps: 920 })).toEqual({
      label: 'SQ',
      tier: 'sq',
    });
  });

  it('does not misclassify lossy MP3 320kbps as lossless even with wrong level', () => {
    expect(
      resolveQualityBadge({ level: 'lossless', format: 'MP3', bitrateKbps: 320 })
    ).toEqual({
      label: 'HQ',
      tier: 'hq',
    });
  });

  it('upgrades lossless level to Hi-Res when bitrate or sample rate exceeds CD', () => {
    expect(
      resolveQualityBadge({ level: 'lossless', format: 'FLAC', sampleRateHz: 96000 })
    ).toEqual({
      label: 'Hi-Res',
      tier: 'hires',
    });
  });

  it('maps quality tiers to Apple Music pill labels', () => {
    expect(formatAppleQualityPill({ badgeLabel: '母带', badgeTier: 'master' })).toEqual({
      text: '母带',
      isLossless: true,
      tier: 'master',
    });
    expect(formatAppleQualityPill({ badgeLabel: 'Hi-Res', badgeTier: 'hires' })).toEqual({
      text: '高解析度无损',
      isLossless: true,
      tier: 'hires',
    });
    expect(formatAppleQualityPill({ badgeLabel: 'SQ', badgeTier: 'sq' })).toEqual({
      text: '无损',
      isLossless: true,
      tier: 'sq',
    });
    expect(formatAppleQualityPill({ badgeLabel: 'HQ', badgeTier: 'hq' })).toEqual({
      text: '极高音质',
      isLossless: false,
      tier: 'hq',
    });
    expect(formatAppleQualityPill({ badgeLabel: '标准', badgeTier: 'std' })).toEqual({
      text: '标准音质',
      isLossless: false,
      tier: 'std',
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
