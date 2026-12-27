import { describe, expect, it, vi } from 'vitest';

const { qqSearch } = vi.hoisted(() => ({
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
}));

vi.mock('../../api', () => ({
  extraLyricsApi: {
    ttml: vi.fn(async () => ({ ttml: '' })),
    lrclib: vi.fn(async () => ({ lrc: '', candidates: [] })),
    kugou: vi.fn(async () => ({ lrc: '', item: null })),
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

vi.mock('../../../store/playerStore', () => ({
  usePlayerStore: {
    getState: () => ({
      currentTrack: null,
      sidecarOnline: true,
      setLyricCandidates: vi.fn(),
    }),
  },
}));

import { fetchLyricCandidatesService } from '../lyricService';
import type { Track } from '../../../types/music';

describe('QQ lyric source retention', () => {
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
});
