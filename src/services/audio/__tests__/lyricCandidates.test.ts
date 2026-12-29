import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockLines = [
  { startTime: 1000, endTime: 3000, words: [{ startTime: 1000, endTime: 2000, word: '你' }, { startTime: 2000, endTime: 3000, word: '好' }], translatedLyric: '', romanLyric: '', isBG: false, isDuet: false },
  { startTime: 3500, endTime: 5500, words: [{ startTime: 3500, endTime: 4500, word: '世' }, { startTime: 4500, endTime: 5500, word: '界' }], translatedLyric: '', romanLyric: '', isBG: false, isDuet: false },
  { startTime: 6000, endTime: 8000, words: [{ startTime: 6000, endTime: 7000, word: '音' }, { startTime: 7000, endTime: 8000, word: '乐' }], translatedLyric: '', romanLyric: '', isBG: false, isDuet: false },
];

const sampleTtml = `<?xml version="1.0" encoding="utf-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
  <body><div>
    <p begin="00:00:01.000" end="00:00:03.000"><span begin="00:00:01.000" end="00:00:02.000">你</span><span begin="00:00:02.000" end="00:00:03.000">好</span></p>
    <p begin="00:00:03.500" end="00:00:05.500"><span begin="00:00:03.500" end="00:00:04.500">世</span><span begin="00:00:04.500" end="00:00:05.500">界</span></p>
    <p begin="00:00:06.000" end="00:00:08.000"><span begin="00:00:06.000" end="00:00:07.000">音</span><span begin="00:00:07.000" end="00:00:08.000">乐</span></p>
  </div></body>
</tt>`;

const { qqSearch, mockTtml, mockGetCached, mockSaveCached, mockSetLyrics, mockSetActiveLyricLabel, mockState } =
  vi.hoisted(() => {
    const state = {
      currentTrack: null as unknown,
      sidecarOnline: true,
      autoBestLyrics: true,
      keepNativeWordLyrics: true,
      lyricProviderOrder: ['ttml', 'netease', 'qq', 'kugou', 'lrclib'],
      setLyrics: vi.fn(),
      setActiveLyricLabel: vi.fn(),
      setLyricCandidates: vi.fn(),
      setLyricsLoading: vi.fn(),
    };
    return {
      qqSearch: vi.fn(async () => ({
        songs: [
          {
            id: 'qq_mid123',
            rawId: 'mid123',
            source: 'qq',
            title: '测试歌曲',
            artist: '测试歌手',
            album: '测试专辑',
            durationMs: 200000,
            coverUrl: '',
          },
        ],
      })),
      mockTtml: vi.fn(async () => ({ ttml: '' })),
      mockGetCached: vi.fn(async () => ({ hit: false })),
      mockSaveCached: vi.fn(async () => ({ ok: true })),
      mockSetLyrics: state.setLyrics,
      mockSetActiveLyricLabel: state.setActiveLyricLabel,
      mockState: state,
    };
  });

vi.mock('../../api', () => ({
  extraLyricsApi: {
    ttml: (...args: unknown[]) => (mockTtml as (...a: unknown[]) => unknown)(...args),
    lrclib: vi.fn(async () => ({ lrc: '', candidates: [] })),
    kugou: vi.fn(async () => ({ lrc: '', item: null })),
    getCached: (...args: unknown[]) => (mockGetCached as (...a: unknown[]) => unknown)(...args),
    saveCached: (...args: unknown[]) => (mockSaveCached as (...a: unknown[]) => unknown)(...args),
    deleteCached: vi.fn(async () => ({ ok: true })),
  },
  getLocalLyrics: vi.fn(async () => null),
  isTauri: () => false,
  neteaseApi: {
    search: vi.fn(async () => ({ songs: [], total: 0 })),
    lyric: vi.fn(async () => ({ lrc: '' })),
  },
  qqLyricsApi: {
    search: qqSearch,
    lyric: vi.fn(async () => ({ lrc: '[00:01.00]测试歌词' })),
  },
  syncDesktopLyricsClock: vi.fn(),
  syncDesktopLyricsTimeline: vi.fn(),
  writeLocalTrackTags: vi.fn(),
}));

vi.mock('../../lyrics', () => ({
  parseLyricBundle: (bundle: { ttml?: string; lrc?: string }) =>
    bundle.ttml || bundle.lrc ? mockLines : [],
}));

vi.mock('../../../store/playerStore', () => ({
  usePlayerStore: {
    getState: () => mockState,
  },
}));

import { fetchLyricCandidatesService, loadLyricsForTrackService } from '../lyricService';
import type { Track } from '../../../types/music';

describe('QQ lyric source retention', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.currentTrack = null;
    mockState.sidecarOnline = true;
    mockState.autoBestLyrics = true;
    mockState.lyricProviderOrder = ['ttml', 'netease', 'qq', 'kugou', 'lrclib'];
  });

  it('keeps QQ Music in lyric candidates after QQ playback removal', async () => {
    vi.stubGlobal('window', globalThis);
    const track: Track = {
      id: 'local_1',
      rawId: '1',
      source: 'local',
      title: '测试歌曲',
      artist: '测试歌手',
      album: '测试专辑',
      durationMs: 200000,
      coverUrl: '',
    };

    const candidates = await fetchLyricCandidatesService(track);

    expect(qqSearch).toHaveBeenCalled();
    expect(candidates).toContainEqual(
      expect.objectContaining({
        id: 'qq_lrc_mid123',
        type: 'qq',
        sourceLabel: 'QQ 音乐',
        rawId: 'mid123',
      })
    );
    vi.unstubAllGlobals();
  });

  it('upgrades non-TTML cached YRC lyrics to AMLL TTML in background', async () => {
    vi.stubGlobal('window', globalThis);
    const track: Track = {
      id: 'wy_186016',
      rawId: '186016',
      source: 'netease',
      title: '晴天',
      artist: '周杰伦',
      album: '叶惠美',
      durationMs: 269000,
      coverUrl: '',
    };
    mockState.currentTrack = track;
    mockGetCached.mockResolvedValueOnce({
      hit: true,
      lines: mockLines,
      label: '网易云 · 逐字',
      savedAt: Date.now(),
      meta: { source: 'netease', platform: 'netease', rawId: '186016', matchMode: 'direct', matchScore: 160 },
    } as never);
    mockTtml.mockResolvedValueOnce({ ttml: sampleTtml } as never);

    await loadLyricsForTrackService(track, vi.fn());
    await new Promise((r) => setTimeout(r, 30));

    expect(mockTtml).toHaveBeenCalledWith('ncm', '186016');
    expect(mockSetLyrics).toHaveBeenCalled();
    expect(mockSetActiveLyricLabel).toHaveBeenCalledWith('网易云 · 逐字');
    expect(mockSetActiveLyricLabel).toHaveBeenCalledWith('精校逐字 · TTML');
    expect(mockSaveCached).toHaveBeenCalledWith(
      track.id,
      expect.any(Array),
      '精校逐字 · TTML',
      expect.objectContaining({ source: 'ttml' })
    );
    vi.unstubAllGlobals();
  });
});
