import type { SmartShuffleDims, Track } from '../types/music';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fisherYates<T>(items: T[], rand: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function primaryArtistKey(track: Track): string {
  const raw = track.artists?.[0]?.name || track.artist || 'unknown';
  return raw.split(/\s*[/、,&]\s*/)[0].trim().toLowerCase() || 'unknown';
}

export interface SmartShuffleOptions {
  recentTrackIds?: string[];
  dims?: SmartShuffleDims;
  /** FlowRank compatibility scores per trackId in [0, 1] relative to the current anchor track */
  flowScores?: Record<string, number>;
  /** Local play counts per trackId from listeningStats.tracks */
  playCounts?: Record<string, number>;
  /** Liked track IDs */
  likedIds?: Set<string>;
  /** Optional deterministic seed for smooth live preview while dragging */
  seed?: number;
}

export function describeSmartShuffleDims(dims?: SmartShuffleDims): string {
  const x = dims?.familiarity ?? 0;
  const y = dims?.styleJump ?? 0;
  const parts: string[] = [];
  if (y <= -0.22) parts.push('风格相似');
  else if (y >= 0.22) parts.push('风格跳跃');
  if (x <= -0.22) parts.push('极少听');
  else if (x >= 0.22) parts.push('最常听');
  return parts.length > 0 ? parts.join(' · ') : '均衡随机';
}

/**
 * Dimensional Smart Shuffle combining:
 * 1. Martin Fiedler / Spotify-style artist-balanced base spread.
 * 2. Familiarity axis (-1 极少听 .. +1 最常听) driven by playCount, recency cooldown & liked tracks.
 * 3. Style axis (-1 风格相似 .. +1 风格跳跃) driven by FlowRank scores (with artist/album fallback).
 */
export function buildSmartShuffleOrder(
  queue: Track[],
  anchorIndex: number,
  recentTrackIdsOrOpts: string[] | SmartShuffleOptions = []
): number[] {
  const n = queue.length;
  if (n <= 1) return n === 1 ? [0] : [];

  const opts: SmartShuffleOptions = Array.isArray(recentTrackIdsOrOpts)
    ? { recentTrackIds: recentTrackIdsOrOpts }
    : recentTrackIdsOrOpts;

  const recentTrackIds = opts.recentTrackIds ?? [];
  const familiarity = Math.max(-1, Math.min(1, opts.dims?.familiarity ?? 0));
  const styleJump = Math.max(-1, Math.min(1, opts.dims?.styleJump ?? 0));
  const flowScores = opts.flowScores ?? {};
  const playCounts = opts.playCounts ?? {};
  const likedIds = opts.likedIds ?? new Set<string>();
  const rand = opts.seed !== undefined ? mulberry32(opts.seed) : Math.random;

  const recentRank = new Map<string, number>();
  recentTrackIds.forEach((id, idx) => {
    if (!recentRank.has(id)) recentRank.set(id, idx);
  });

  // Normalize play counts across the current queue
  let maxLogPlay = 0;
  for (const t of queue) {
    const lp = Math.log1p(Math.max(0, playCounts[t.id] || 0));
    if (lp > maxLogPlay) maxLogPlay = lp;
  }
  const anchorTrack = anchorIndex >= 0 && anchorIndex < n ? queue[anchorIndex] : null;
  const anchorArtist = anchorTrack ? primaryArtistKey(anchorTrack) : '';

  // Bucket indices by primary artist (excluding current anchor track)
  const buckets = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    if (i === anchorIndex) continue;
    const key = primaryArtistKey(queue[i]);
    const list = buckets.get(key);
    if (list) list.push(i);
    else buckets.set(key, [i]);
  }

  const absFam = Math.abs(familiarity);
  const absStyle = Math.abs(styleJump);
  // Random base keeps breathing room near center; fades smoothly as user pulls to edges
  const baseWeight = Math.max(0.16, 1.0 - (absFam * 0.42 + absStyle * 0.42));

  const scored: Array<{ index: number; score: number }> = [];

  for (const indices of buckets.values()) {
    const shuffled = fisherYates(indices, rand);
    const k = shuffled.length;
    const phase = rand() / k;
    for (let j = 0; j < k; j++) {
      const idx = shuffled[j];
      const track = queue[idx];
      const jitter = (rand() - 0.5) * (0.45 / k);
      let basePos = (j / k + phase + jitter + 1) % 1;

      // Default mild recency cooldown when familiarity is near neutral or towards "极少听"
      const rIdx = recentRank.get(track.id);
      if (familiarity <= 0.15 && rIdx !== undefined && rIdx < 12) {
        const cooldownBoost = ((12 - rIdx) / 12) * 0.28;
        basePos = Math.min(0.999, basePos * 0.78 + 0.22 + cooldownBoost * 0.2);
      }

      // Familiarity score in [0, 1]: higher = more frequently played / liked
      const rawPlay = maxLogPlay > 0 ? Math.log1p(Math.max(0, playCounts[track.id] || 0)) / maxLogPlay : 0;
      const likeBonus = likedIds.has(track.id) ? 0.25 : 0;
      const recencyBonus = rIdx !== undefined && rIdx < 20 ? ((20 - rIdx) / 20) * 0.2 : 0;
      const famNorm = Math.min(1, rawPlay * 0.75 + likeBonus + recencyBonus);

      // Desired position from familiarity axis (smaller score plays earlier):
      // familiarity > 0 (最常听) -> high famNorm gets low score
      // familiarity < 0 (极少听) -> low famNorm gets low score
      const famPos = familiarity >= 0 ? 1 - famNorm : famNorm;

      // Style similarity score in [0, 1] from FlowRank (higher = smoother / more similar)
      let flowSim = flowScores[track.id];
      if (flowSim === undefined || !Number.isFinite(flowSim)) {
        const sameAr = anchorArtist && primaryArtistKey(track) === anchorArtist;
        const sameAl = anchorTrack?.album && track.album && anchorTrack.album === track.album;
        flowSim = sameAl ? 0.78 : sameAr ? 0.65 : 0.48;
      }
      // styleJump < 0 (风格相似) -> high flowSim gets low score (plays earlier)
      // styleJump > 0 (风格跳跃) -> low flowSim gets low score (plays earlier)
      const stylePos = styleJump <= 0 ? 1 - flowSim : flowSim;

      const totalWeight = baseWeight + absFam * 0.95 + absStyle * 0.95;
      const finalScore =
        (basePos * baseWeight + famPos * (absFam * 0.95) + stylePos * (absStyle * 0.95)) /
        Math.max(1e-6, totalWeight);

      scored.push({ index: idx, score: finalScore });
    }
  }

  scored.sort((a, b) => a.score - b.score);

  // De-clumping guard: stronger when styleJump >= -0.3 so same artist rarely clumps back-to-back
  if (styleJump >= -0.5) {
    for (let i = 1; i < scored.length - 1; i++) {
      const prevArtist = primaryArtistKey(queue[scored[i - 1].index]);
      const currArtist = primaryArtistKey(queue[scored[i].index]);
      if (prevArtist === currArtist) {
        for (let swap = i + 1; swap < Math.min(scored.length, i + 6); swap++) {
          if (primaryArtistKey(queue[scored[swap].index]) !== prevArtist) {
            const tmp = scored[i];
            scored[i] = scored[swap];
            scored[swap] = tmp;
            break;
          }
        }
      }
    }
  }

  const order = scored.map((s) => s.index);
  if (anchorIndex >= 0 && anchorIndex < n) {
    return [anchorIndex, ...order];
  }
  return order;
}
