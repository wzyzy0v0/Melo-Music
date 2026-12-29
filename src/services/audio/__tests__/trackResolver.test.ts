import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../../../types/music';

const mockHasAudioCache = vi.fn();
const mockSongUrl = vi.fn();
const mockResolveMusicUrl = vi.fn();
const mockInvalidateSongUrlCache = vi.fn();
const mockInvalidateLxUrlCache = vi.fn();
const mockInitSidecarToken = vi.fn();

vi.mock('../../api', () => ({
  SIDECAR_BASE: 'http://127.0.0.1:41920',
  isTauri: () => false,
  initSidecarToken: (...args: unknown[]) => mockInitSidecarToken(...args),
  withSidecarToken: (url: string) => url,
  invalidateSongUrlCache: (...args: unknown[]) => mockInvalidateSongUrlCache(...args),
  invalidateLxUrlCache: (...args: unknown[]) => mockInvalidateLxUrlCache(...args),
  cacheApi: {
    hasAudioCache: (...args: unknown[]) => mockHasAudioCache(...args),
  },
  neteaseApi: {
    songUrl: (...args: unknown[]) => mockSongUrl(...args),
  },
  lxApi: {
    resolveMusicUrl: (...args: unknown[]) => mockResolveMusicUrl(...args),
  },
}));

import { resolveTrackSource, type ResolveContext } from '../trackResolver';

const baseCtx: ResolveContext = {
  neteaseQuality: 'hires',
  lxQuality: 'flac',
  ramPreloadEnabled: true,
  audioCacheEnabled: false,
  autoLxFallback: true,
  activeLxSourceId: 'lx-test',
};

describe('resolveTrackSource', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockHasAudioCache.mockResolvedValue({ cached: false });
    mockInitSidecarToken.mockResolvedValue('tok');
  });

  it('resolves local tracks directly to localPath with ramPreload and CUE bounds', async () => {
    const track: Track = {
      id: 'local-1',
      title: 'Symphony',
      artist: 'Orchestra',
      album: 'Live',
      durationMs: 240000,
      coverUrl: '',
      source: 'local',
      localPath: 'D:\\Music\\disc.flac',
      format: 'FLAC',
      sampleRateHz: 96000,
      bitDepth: 24,
      lossless: true,
      cueStartMs: 12000,
      cueEndMs: 252000,
    };

    const res = await resolveTrackSource(track, baseCtx);
    expect(res.spec).toEqual({
      trackId: 'local-1',
      localPath: 'D:\\Music\\disc.flac',
      ramPreload: true,
      cueStartMs: 12000,
      cueEndMs: 252000,
    });
    expect(res.isCached).toBe(true);
    expect(res.playbackMeta.activeEngine).toBe('local');
  });

  it('downgrades netease sky stream automatically and falls back to LX if unavailable', async () => {
    const track: Track = {
      id: 'wy-1',
      rawId: '1001',
      title: 'Night',
      artist: 'Singer',
      album: 'Album',
      durationMs: 180000,
      coverUrl: '',
      source: 'netease',
    };

    mockSongUrl.mockImplementation((_id: string, level: string) => {
      if (level === 'hires') {
        return Promise.resolve({
          url: 'https://m7.music.126.net/sky.mp4',
          level: 'sky',
          type: 'mp4',
          bitrate: 999,
          isTrial: false,
        });
      }
      if (level === 'lossless') {
        return Promise.resolve({
          url: 'https://m7.music.126.net/flac.flac',
          level: 'lossless',
          type: 'flac',
          bitrate: 920,
          isTrial: false,
        });
      }
      return Promise.resolve({ url: '', level, type: '', bitrate: 0, isTrial: false });
    });

    const downgraded = await resolveTrackSource(track, baseCtx);
    expect(downgraded.spec.url).toBe('https://m7.music.126.net/flac.flac');
    expect(downgraded.downgradedTo).toBe('lossless');

    // Now test LX fallback when NetEase only returns trial stream
    mockSongUrl.mockResolvedValue({
      url: 'https://m7.music.126.net/trial.mp3',
      level: 'standard',
      type: 'mp3',
      bitrate: 128,
      isTrial: true,
    });
    mockResolveMusicUrl.mockResolvedValue({
      url: 'https://lx.example/full.flac',
      quality: 'flac',
      sourceName: 'TestLX',
    });

    const fb = await resolveTrackSource(track, baseCtx);
    expect(fb.spec.url).toBe('https://lx.example/full.flac');
    expect(fb.fallbackUsedLx).toBe(true);
    expect(fb.playbackMeta.activeEngine).toBe('lx');
  });

  it('retries LX resolution with invalidated cache when first call fails', async () => {
    const track: Track = {
      id: 'lx-1',
      rawId: '5001',
      title: 'Drift',
      artist: 'Artist',
      album: 'EP',
      durationMs: 200000,
      coverUrl: '',
      source: 'lx',
      lxPlatform: 'wy',
    };

    mockResolveMusicUrl
      .mockRejectedValueOnce(new Error('expired'))
      .mockResolvedValueOnce({
        url: 'https://lx.example/fresh.flac',
        quality: 'flac',
        sourceName: 'FreshLX',
      });

    const res = await resolveTrackSource(track, baseCtx);
    expect(mockInvalidateLxUrlCache).toHaveBeenCalledTimes(1);
    expect(mockResolveMusicUrl).toHaveBeenCalledTimes(2);
    expect(res.spec.url).toBe('https://lx.example/fresh.flac');
  });
});
