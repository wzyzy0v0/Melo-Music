import { describe, it, expect, vi } from 'vitest';

const mockParseTTML = vi.fn();

vi.mock('@applemusic-like-lyrics/lyric', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@applemusic-like-lyrics/lyric')>();
  return {
    ...actual,
    parseTTML: (...args: Parameters<typeof actual.parseTTML>) => mockParseTTML(...args),
  };
});

import { parseLyricBundle } from '../lyrics';

describe('lyrics parser & NetEase JSON sanitizer', () => {
  it('parses standard LRC and fills endTime sequentially', () => {
    const bundle = {
      lrc: '[00:01.00]第一句歌词\n[00:05.50]第二句歌词\n[00:10.00]第三句歌词',
      tlyric: '[00:01.00]First line\n[00:05.50]Second line',
    };
    const lines = parseLyricBundle(bundle);
    expect(lines).toHaveLength(3);
    expect(lines[0].startTime).toBe(1000);
    expect(lines[0].endTime).toBe(5500);
    expect(lines[0].translatedLyric).toBe('First line');
    expect(lines[2].endTime).toBeGreaterThan(lines[2].startTime);
  });

  it('strips NetEase raw JSON credit lines without leaking JSON text', () => {
    const bundle = {
      lrc: [
        '{"t":0,"c":[{"tx":"作词: "},{"tx":"方文山","li":"http://p1.music.126.net/a.jpg"}]}',
        '{"t":1000,"c":[{"tx":"营销运营: 某公司"}]}',
        '[00:02.00]窗外的麻雀在电线杆上多嘴',
      ].join('\n'),
    };
    const lines = parseLyricBundle(bundle);
    const texts = lines.map((l) => l.words.map((w) => w.word).join(''));
    expect(texts.some((t) => t.includes('窗外的麻雀'))).toBe(true);
    expect(texts.some((t) => t.includes('{"t":') || t.includes('http://'))).toBe(false);
    expect(texts.some((t) => t.includes('营销运营'))).toBe(false);
  });

  it('prioritizes TTML word-by-word lyrics, strips BOM, and keeps translation & background vocals', () => {
    mockParseTTML.mockReset();
    mockParseTTML.mockReturnValueOnce({
      metadata: [],
      lines: [
        {
          startTime: 1000,
          endTime: 4500,
          words: [
            { startTime: 1000, endTime: 1500, word: '你' },
            { startTime: 1500, endTime: 2200, word: '好' },
          ],
          translatedLyric: 'Hello',
          romanLyric: 'ni hao',
          isBG: false,
          isDuet: false,
        },
        {
          startTime: 2300,
          endTime: 3800,
          words: [{ startTime: 2300, endTime: 3800, word: '(和声)' }],
          translatedLyric: '',
          romanLyric: '',
          isBG: true,
          isDuet: false,
        },
      ],
    });
    const ttml =
      '\uFEFF<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="00:01.000" end="00:04.500">你好</p></div></body></tt>';
    const lines = parseLyricBundle({ ttml, lrc: '[00:01.00]兜底LRC' });
    expect(mockParseTTML).toHaveBeenCalledTimes(1);
    expect(mockParseTTML.mock.calls[0][0].startsWith('<tt')).toBe(true);
    expect(lines).toHaveLength(2);
    expect(lines[0].words.map((w) => w.word).join('')).toBe('你好');
    expect(lines[0].words).toHaveLength(2);
    expect(lines[0].translatedLyric).toBe('Hello');
    expect(lines[1].isBG).toBe(true);
    expect(lines[1].words.map((w) => w.word).join('')).toBe('(和声)');
  });

  it('returns empty array for empty bundle', () => {
    expect(parseLyricBundle({ lrc: '' })).toEqual([]);
  });
});
