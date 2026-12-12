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

function parseTimeTagMs(mm: string, ss: string, frac?: string): number {
  const min = Number(mm) || 0;
  const sec = Number(ss) || 0;
  let ms = 0;
  if (frac) {
    const padded = frac.length === 2 ? `${frac}0` : frac.slice(0, 3).padEnd(3, '0');
    ms = Number(padded) || 0;
  }
  return min * 60000 + sec * 1000 + ms;
}

/**
 * Parse Enhanced LRC (.eslrc) with inline word timestamps:
 * [00:12.34]<00:12.34>word1 <00:12.80>word2
 */
function parseEnhancedLrc(raw: string): LyricLine[] {
  const out: LyricLine[] = [];
  const lineRe = /^\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\](.*)$/;
  const wordRe = /<(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?>([^<]*)/g;

  for (const rawLine of raw.split(/\r?\n/)) {
    const m = rawLine.trim().match(lineRe);
    if (!m) continue;
    const lineStart = parseTimeTagMs(m[1], m[2], m[3]);
    const rest = m[4] || '';
    if (!rest.includes('<')) continue;

    const words: Array<{ startTime: number; endTime: number; word: string }> = [];
    let wm: RegExpExecArray | null;
    while ((wm = wordRe.exec(rest)) !== null) {
      const wt = parseTimeTagMs(wm[1], wm[2], wm[3]);
      const text = wm[4] || '';
      if (text.length > 0) {
        words.push({ startTime: wt, endTime: wt, word: text });
      }
    }
    if (words.length === 0) continue;
    for (let i = 0; i < words.length; i++) {
      words[i].endTime = i < words.length - 1 ? words[i + 1].startTime : words[i].startTime + 450;
    }
    out.push({
      startTime: lineStart,
      endTime: words[words.length - 1].endTime,
      words,
      translatedLyric: '',
      romanLyric: '',
      isBG: false,
      isDuet: false,
    });
  }
  return out;
}

export interface CoverArtExtract {
  width: number;
  height: number;
  bgra: number[];
  rgb: [number, number, number];
}

function loadImageForCanvas(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function renderRoundedCoverBgra(img: HTMLImageElement): CoverArtExtract | null {
  try {
    const size = 64;
    const radius = 12;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const sw = img.naturalWidth || img.width || size;
    const sh = img.naturalHeight || img.height || size;
    const side = Math.min(sw, sh);
    const sx = (sw - side) / 2;
    const sy = (sh - side) / 2;

    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(radius, 0);
    ctx.lineTo(size - radius, 0);
    ctx.quadraticCurveTo(size, 0, size, radius);
    ctx.lineTo(size, size - radius);
    ctx.quadraticCurveTo(size, size, size - radius, size);
    ctx.lineTo(radius, size);
    ctx.quadraticCurveTo(0, size, 0, size - radius);
    ctx.lineTo(0, radius);
    ctx.quadraticCurveTo(0, 0, radius, 0);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
    ctx.restore();

    const data = ctx.getImageData(0, 0, size, size).data;
    const bgra = new Array<number>(size * size * 4);
    let bestR = 96;
    let bestG = 205;
    let bestB = 255;
    let bestScore = -1;

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];

      bgra[i] = (b * a + 127) >> 8;
      bgra[i + 1] = (g * a + 127) >> 8;
      bgra[i + 2] = (r * a + 127) >> 8;
      bgra[i + 3] = a;

      if ((i & 15) === 0 && a >= 180) {
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const lum = (max + min) / 2;
        if (lum >= 45 && lum <= 235) {
          const sat = max === 0 ? 0 : (max - min) / max;
          const score = sat * 1.6 + (lum / 255) * 0.5;
          if (score > bestScore) {
            bestScore = score;
            bestR = r;
            bestG = g;
            bestB = b;
          }
        }
      }
    }
    return { width: size, height: size, bgra, rgb: [bestR, bestG, bestB] };
  } catch {
    return null;
  }
}

/**
 * Extract 64x64 rounded-corner premultiplied BGRA bitmap (16 KB) for native Direct2D
 * album cover rendering + high-saturation dominant RGB for chameleon lyric mode.
 */
export async function extractCoverArtAndAccent(imageUrl: string): Promise<CoverArtExtract | null> {
  if (!imageUrl) return null;
  const directImg = await loadImageForCanvas(imageUrl);
  if (directImg) {
    const res = renderRoundedCoverBgra(directImg);
    if (res) return res;
  }
  // Fallback via local sidecar proxy when remote CDN lacks CORS headers
  if (/^https?:\/\//i.test(imageUrl)) {
    const proxied = `http://127.0.0.1:41920/api/cover-proxy?url=${encodeURIComponent(imageUrl)}`;
    const proxyImg = await loadImageForCanvas(proxied);
    if (proxyImg) {
      return renderRoundedCoverBgra(proxyImg);
    }
  }
  return null;
}

/** Extract high-saturation dominant RGB from album art for chameleon lyric mode */
export async function extractDominantRgb(imageUrl: string): Promise<[number, number, number] | null> {
  const res = await extractCoverArtAndAccent(imageUrl);
  return res ? res.rgb : null;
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
      } else if (/<\d{1,3}:\d{2}(?:\.\d{1,3})?>/.test(raw)) {
        lines = parseEnhancedLrc(raw);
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
