import * as OpenCC from 'opencc-js';
import type { LyricLine } from '@applemusic-like-lyrics/lyric';

const t2sConverter = OpenCC.Converter({ from: 't', to: 'cn' });
const CJK_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/;

export function toSimplifiedChinese(text: string): string {
  if (!text || !CJK_RE.test(text)) return text;
  try {
    return t2sConverter(text);
  } catch {
    return text;
  }
}

/**
 * Convert Traditional Chinese lyric lines to Simplified Chinese while preserving
 * word-by-word karaoke timing. Converts the joined line first so OpenCC retains
 * phrase-level context (e.g. 頭髮/發現, 裡面/以後), then maps back onto each word span.
 */
export function convertLyricLinesToSimplified(lines: LyricLine[]): LyricLine[] {
  if (!Array.isArray(lines) || lines.length === 0) return lines;
  return lines.map((line) => {
    const words = Array.isArray(line.words) ? line.words : [];
    let nextWords = words;

    if (words.length > 0) {
      const joined = words.map((w) => w.word || '').join('');
      if (CJK_RE.test(joined)) {
        const converted = toSimplifiedChinese(joined);
        if (converted !== joined) {
          if (converted.length === joined.length) {
            let offset = 0;
            nextWords = words.map((w) => {
              const raw = w.word || '';
              const nextWord = converted.slice(offset, offset + raw.length);
              offset += raw.length;
              return nextWord === raw ? w : { ...w, word: nextWord };
            });
          } else {
            nextWords = words.map((w) => {
              const raw = w.word || '';
              const nextWord = toSimplifiedChinese(raw);
              return nextWord === raw ? w : { ...w, word: nextWord };
            });
          }
        }
      }
    }

    const nextTranslated = line.translatedLyric
      ? toSimplifiedChinese(line.translatedLyric)
      : line.translatedLyric;

    if (nextWords === words && nextTranslated === line.translatedLyric) {
      return line;
    }
    return {
      ...line,
      words: nextWords,
      translatedLyric: nextTranslated,
    };
  });
}
