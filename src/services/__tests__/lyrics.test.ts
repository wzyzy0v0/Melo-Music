import { describe, it, expect } from 'vitest';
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

  it('returns empty array for empty bundle', () => {
    expect(parseLyricBundle({ lrc: '' })).toEqual([]);
  });
});
