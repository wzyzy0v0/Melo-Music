import type { LyricLine } from '@applemusic-like-lyrics/core';
import { parseLrc, parseLrcLike, parseTTML, parseYrc } from '@applemusic-like-lyrics/lyric';
import type { LyricBundle } from '../types/music';

function normalizeLines(rawLines: LyricLine[]): LyricLine[] {
  const valid = rawLines
    .filter((l) => l.words && l.words.some((w) => w.word.trim().length > 0))
    .map((l) => ({
      ...l,
      translatedLyric: l.translatedLyric || '',
      romanLyric: l.romanLyric || '',
      isBG: Boolean(l.isBG),
      isDuet: Boolean(l.isDuet),
    }))
    .sort((a, b) => a.startTime - b.startTime);

  // Fill missing endTime for standard LRC lines so AMLL highlights smoothly
  for (let i = 0; i < valid.length; i++) {
    const cur = valid[i];
    const next = valid[i + 1];
    if (!cur.endTime || cur.endTime <= cur.startTime) {
      cur.endTime = next ? Math.max(cur.startTime + 600, next.startTime) : cur.startTime + 5000;
    }
    for (let j = 0; j < cur.words.length; j++) {
      const w = cur.words[j];
      if (!w.endTime || w.endTime <= w.startTime) {
        w.endTime = j < cur.words.length - 1 ? cur.words[j + 1].startTime : cur.endTime;
      }
    }
  }
  return valid;
}

function attachAuxLines(
  mainLines: LyricLine[],
  auxText: string | undefined,
  field: 'translatedLyric' | 'romanLyric'
) {
  if (!auxText || !auxText.trim() || mainLines.length === 0) return;
  let auxLines: LyricLine[] = [];
  try {
    auxLines = parseLrc(auxText);
  } catch {
    return;
  }
  if (auxLines.length === 0) return;

  for (const line of mainLines) {
    let best: LyricLine | null = null;
    let bestDiff = 650; // ms tolerance
    for (const candidate of auxLines) {
      const diff = Math.abs(candidate.startTime - line.startTime);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = candidate;
      }
    }
    if (best) {
      const text = best.words.map((w) => w.word).join('').trim();
      if (text) {
        line[field] = text;
      }
    }
  }
}

export function parseLyricBundle(bundle: LyricBundle): LyricLine[] {
  let lines: LyricLine[] = [];

  if (bundle.yrc && bundle.yrc.trim()) {
    try {
      lines = parseYrc(bundle.yrc);
    } catch {
      lines = [];
    }
  }

  if (lines.length === 0 && bundle.lrc && bundle.lrc.trim()) {
    const raw = bundle.lrc.trim();
    try {
      if (raw.startsWith('<') && raw.includes('</tt>')) {
        lines = parseTTML(raw).lines;
      } else {
        lines = parseLrcLike(raw).lines;
      }
    } catch {
      try {
        lines = parseLrc(raw);
      } catch {
        lines = [];
      }
    }
  }

  const normalized = normalizeLines(lines);
  attachAuxLines(normalized, bundle.ytlrc || bundle.tlyric, 'translatedLyric');
  attachAuxLines(normalized, bundle.yromalrc || bundle.romalrc, 'romanLyric');
  return normalized;
}
