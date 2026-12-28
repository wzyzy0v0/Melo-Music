import type { LyricLine } from '@applemusic-like-lyrics/lyric';

export function normalizeMatchText(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[\s\-_()（）【】[\].,·'"!?！？/\\&、]+/g, '');
}

const VERSION_TAG_RE =
  /(live|现场|伴奏|纯音乐|instrumental|remix|dj|翻唱|cover|加速|加快|sped\s*up|slowed|demo|acoustic|吉他版|钢琴版|合唱|concert|演唱会)/gi;

export function extractVersionTags(text: string): string[] {
  const matches = String(text || '').toLowerCase().match(VERSION_TAG_RE);
  return matches ? Array.from(new Set(matches)) : [];
}

export function parseCleanTrackMeta(meta: {
  title: string;
  artist: string;
  album?: string;
  durationMs?: number;
}) {
  let title = (meta.title || '').trim();
  let artist = (meta.artist || '').trim();
  if (!artist || artist === '未知艺术家' || artist.toLowerCase() === 'unknown') {
    const dashParts = title.split(/\s*[-–—]\s*/);
    if (dashParts.length >= 2 && dashParts[0].length > 0 && dashParts[1].length > 0) {
      artist = dashParts[0].trim();
      title = dashParts.slice(1).join(' - ').trim();
    } else {
      artist = '';
    }
  }
  title = title
    .replace(/[\[(（【]\s*(flac|mp3|wav|sq|hq|hi-?res|无损|320k|128k)\s*[\])）】]/gi, '')
    .trim();
  return { title, artist, album: meta.album || '', durationMs: meta.durationMs || 0 };
}

export function scoreSongCandidateMatch(
  target: { title: string; artist: string; durationMs?: number },
  cand: { title: string; artist: string; durationMs?: number }
): number {
  const nTargetTitle = normalizeMatchText(target.title);
  const nCandTitle = normalizeMatchText(cand.title);
  if (!nTargetTitle || !nCandTitle) return -100;

  let score = 0;
  if (nTargetTitle === nCandTitle) {
    score += 70;
  } else if (nCandTitle.includes(nTargetTitle) || nTargetTitle.includes(nCandTitle)) {
    const lenRatio =
      Math.min(nTargetTitle.length, nCandTitle.length) /
      Math.max(nTargetTitle.length, nCandTitle.length);
    score += Math.round(42 * lenRatio);
  } else {
    return -100;
  }

  const targetArtists = String(target.artist || '')
    .split(/[/、,&，]+/)
    .map((x) => normalizeMatchText(x))
    .filter((x) => x.length > 0 && x !== '未知艺术家');
  const candArtists = String(cand.artist || '')
    .split(/[/、,&，]+/)
    .map((x) => normalizeMatchText(x))
    .filter(Boolean);

  if (targetArtists.length > 0 && candArtists.length > 0) {
    const matchedArtist = targetArtists.some((ta) =>
      candArtists.some((ca) => ca === ta || ca.includes(ta) || ta.includes(ca))
    );
    if (matchedArtist) {
      score += 50;
    } else {
      score -= 75;
    }
  }

  const tTags = extractVersionTags(target.title);
  const cTags = extractVersionTags(cand.title);
  const sameTags = tTags.length === cTags.length && tTags.every((t) => cTags.includes(t));
  if (!sameTags && (tTags.length > 0 || cTags.length > 0)) {
    score -= 60;
  }

  const tDur = Number(target.durationMs || 0);
  const cDur = Number(cand.durationMs || 0);
  if (tDur > 15000 && cDur > 15000) {
    const diffMs = Math.abs(tDur - cDur);
    if (diffMs <= 2000) score += 60;
    else if (diffMs <= 4500) score += 32;
    else if (diffMs <= 8500) score -= 12;
    else if (diffMs <= 14000) score -= 65;
    else score -= 140;
  }

  return score;
}

export const STRICT_TTML_FALLBACK_THRESHOLD = 85;

/**
 * Strict scoring for cross-source AMLL TTML fallback (local / LX / cloud / non-numeric QQ).
 * Enforces hard rejections on version tag mismatch, artist mismatch, and duration drift > 6.5s.
 */
export function scoreStrictCrossSourceTtmlMatch(
  target: { title: string; artist: string; durationMs?: number },
  cand: { title: string; artist: string; durationMs?: number }
): number {
  const tTags = extractVersionTags(target.title);
  const cTags = extractVersionTags(cand.title);
  const sameTags = tTags.length === cTags.length && tTags.every((t) => cTags.includes(t));
  if (!sameTags && (tTags.length > 0 || cTags.length > 0)) {
    return -1000;
  }

  const targetArtists = String(target.artist || '')
    .split(/[/、,&，]+/)
    .map((x) => normalizeMatchText(x))
    .filter((x) => x.length > 0 && x !== '未知艺术家');
  const candArtists = String(cand.artist || '')
    .split(/[/、,&，]+/)
    .map((x) => normalizeMatchText(x))
    .filter(Boolean);
  if (targetArtists.length > 0 && candArtists.length > 0) {
    const matchedArtist = targetArtists.some((ta) =>
      candArtists.some((ca) => ca === ta || ca.includes(ta) || ta.includes(ca))
    );
    if (!matchedArtist) {
      return -1000;
    }
  }

  const tDur = Number(target.durationMs || 0);
  const cDur = Number(cand.durationMs || 0);
  if (tDur > 15000 && cDur > 15000 && Math.abs(tDur - cDur) > 6500) {
    return -1000;
  }

  return scoreSongCandidateMatch(target, cand);
}

export interface LyricCacheMeta {
  source?: string;
  platform?: string;
  rawId?: string;
  matchMode?: 'direct' | 'fallback' | 'manual';
  matchScore?: number;
}

export function isLyricCacheEntryFresh(
  savedAt: number | undefined,
  meta: LyricCacheMeta | undefined,
  nowMs = Date.now()
): boolean {
  if (!savedAt || savedAt <= 0) return false;
  const ageMs = nowMs - savedAt;
  if (ageMs < 0) return false;
  // Legacy entries without meta expire aggressively (3 days) so stale bad matches self-heal
  if (!meta || !meta.matchMode) {
    return ageMs <= 3 * 86400 * 1000;
  }
  if (meta.matchMode === 'manual') return ageMs <= 30 * 86400 * 1000;
  if (meta.matchMode === 'direct') return ageMs <= 14 * 86400 * 1000;
  return ageMs <= 3 * 86400 * 1000;
}

export function scoreLyricLines(lines: LyricLine[]): {
  score: number;
  hasWordSync: boolean;
  validCount: number;
} {
  if (!Array.isArray(lines) || lines.length === 0) {
    return { score: 0, hasWordSync: false, validCount: 0 };
  }
  let validCount = 0;
  let wordSyncedLines = 0;
  let translatedLines = 0;
  let romanLines = 0;
  for (const line of lines) {
    const txt = (line.words || []).map((w) => w.word).join('').trim();
    if (!txt) continue;
    if (/^(纯音乐|暂无歌词|作词|作曲|编曲|制作人|混音|母带)\s*[:：]?/i.test(txt)) continue;
    validCount++;
    if (
      Array.isArray(line.words) &&
      line.words.length > 1 &&
      line.words.some((w) => w.endTime > w.startTime)
    ) {
      wordSyncedLines++;
    }
    if (line.translatedLyric && line.translatedLyric.trim()) translatedLines++;
    if (line.romanLyric && line.romanLyric.trim()) romanLines++;
  }
  if (validCount === 0) return { score: 0, hasWordSync: false, validCount: 0 };
  const hasWordSync = wordSyncedLines >= Math.min(3, Math.ceil(validCount * 0.35));
  let score = Math.min(45, validCount * 2);
  if (validCount < 5) score -= 25;
  if (hasWordSync) score += 120;
  if (translatedLines >= 3) score += 25;
  if (romanLines >= 3) score += 10;
  return { score, hasWordSync, validCount };
}
