import type { Track } from '../types/music';

function fisherYates<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function primaryArtistKey(track: Track): string {
  const raw = track.artists?.[0]?.name || track.artist || 'unknown';
  return raw.split(/\s*[/、,&]\s*/)[0].trim().toLowerCase() || 'unknown';
}

/**
 * Martin Fiedler / Spotify-style Balanced Shuffle with recency cooldown:
 * 1. Groups tracks by primary artist so the same artist never clumps back-to-back.
 * 2. Spreads each artist's tracks evenly across [0, 1) with random phase + jitter.
 * 3. Applies a mild recency penalty to recently played tracks so fresh tracks surface first.
 * 4. Returns a full permutation of queue indices (no repeats until every track has played).
 */
export function buildSmartShuffleOrder(
  queue: Track[],
  anchorIndex: number,
  recentTrackIds: string[] = []
): number[] {
  const n = queue.length;
  if (n <= 1) return n === 1 ? [0] : [];

  const recentRank = new Map<string, number>();
  recentTrackIds.forEach((id, idx) => {
    if (!recentRank.has(id)) recentRank.set(id, idx);
  });

  // Bucket indices by primary artist (excluding current anchor track)
  const buckets = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    if (i === anchorIndex) continue;
    const key = primaryArtistKey(queue[i]);
    const list = buckets.get(key);
    if (list) list.push(i);
    else buckets.set(key, [i]);
  }

  const scored: Array<{ index: number; score: number }> = [];

  for (const indices of buckets.values()) {
    const shuffled = fisherYates(indices);
    const k = shuffled.length;
    const phase = Math.random() / k;
    for (let j = 0; j < k; j++) {
      const idx = shuffled[j];
      const jitter = (Math.random() - 0.5) * (0.45 / k);
      let pos = (j / k + phase + jitter + 1) % 1;

      // Push very recently played tracks slightly toward the second half
      const rIdx = recentRank.get(queue[idx].id);
      if (rIdx !== undefined && rIdx < 12) {
        const cooldownBoost = ((12 - rIdx) / 12) * 0.28;
        pos = Math.min(0.999, pos * 0.78 + 0.22 + cooldownBoost * 0.2);
      }

      scored.push({ index: idx, score: pos });
    }
  }

  scored.sort((a, b) => a.score - b.score);

  // Final single-pass de-clumping guard if same artist/album landed adjacent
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

  const order = scored.map((s) => s.index);
  if (anchorIndex >= 0 && anchorIndex < n) {
    return [anchorIndex, ...order];
  }
  return order;
}
