import { describe, expect, it } from 'vitest';
import { convertLyricLinesToSimplified, toSimplifiedChinese } from '../zhConvert';
import type { LyricLine } from '@applemusic-like-lyrics/lyric';

describe('zhConvert', () => {
  it('converts Traditional Chinese phrases to Simplified Chinese', () => {
    expect(toSimplifiedChinese('無法長大 頭髮 發現 以後 裡面 臺灣')).toBe(
      '无法长大 头发 发现 以后 里面 台湾'
    );
    expect(toSimplifiedChinese('Hello World 123')).toBe('Hello World 123');
  });

  it('preserves word-by-word timestamps while converting Traditional Chinese lyrics', () => {
    const input: LyricLine[] = [
      {
        startTime: 1000,
        endTime: 3000,
        words: [
          { startTime: 1000, endTime: 1500, word: '無' },
          { startTime: 1500, endTime: 2000, word: '法' },
          { startTime: 2000, endTime: 2500, word: '長' },
          { startTime: 2500, endTime: 3000, word: '大' },
        ],
        translatedLyric: '這是繁體翻譯',
        romanLyric: 'wu fa zhang da',
        isBG: false,
        isDuet: false,
      },
    ];
    const out = convertLyricLinesToSimplified(input);
    expect(out[0].words.map((w) => w.word)).toEqual(['无', '法', '长', '大']);
    expect(out[0].words[2].startTime).toBe(2000);
    expect(out[0].words[2].endTime).toBe(2500);
    expect(out[0].translatedLyric).toBe('这是繁体翻译');
    expect(out[0].romanLyric).toBe('wu fa zhang da');
  });
});
