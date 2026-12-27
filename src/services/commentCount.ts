import { useEffect, useState } from 'react';
import { neteaseApi } from './api';
import type { Track } from '../types/music';

const countCache = new Map<string, number>();
const inflight = new Map<string, Promise<number>>();

export function formatCommentBadge(n: number): string {
  if (!n || n <= 0) return '';
  if (n < 10000) return String(n);
  return `${Math.floor(n / 10000)}w+`;
}

export function formatCompactCount(n: number): string {
  if (!n || n <= 0) return '';
  if (n < 10000) return String(n);
  if (n >= 100000) return `${Math.floor(n / 10000)}w`;
  const val = (n / 10000).toFixed(1).replace(/\.0$/, '');
  return `${val}w`;
}

export function fetchTrackCommentCount(track: Track): Promise<number> {
  const cached = countCache.get(track.id);
  if (cached !== undefined) return Promise.resolve(cached);
  const pending = inflight.get(track.id);
  if (pending) return pending;

  const rawId = track.source === 'netease' ? track.rawId : undefined;
  const keyword = `${track.title} ${track.artist.split('/')[0] || ''}`.trim();
  const req = neteaseApi
    .songComments({ id: rawId, keyword, limit: 1, offset: 0 })
    .then((res) => {
      const count = Number(res?.total || 0);
      countCache.set(track.id, count);
      return count;
    })
    .catch(() => 0)
    .finally(() => {
      inflight.delete(track.id);
    });
  inflight.set(track.id, req);
  return req;
}

export function useTrackCommentCount(track: Track | null, enabled: boolean): number {
  const [total, setTotal] = useState<number>(() =>
    track ? countCache.get(track.id) ?? 0 : 0
  );

  useEffect(() => {
    if (!track || !enabled) {
      setTotal(0);
      return;
    }
    const cached = countCache.get(track.id);
    if (cached !== undefined) {
      setTotal(cached);
      return;
    }
    let cancelled = false;
    setTotal(0);
    fetchTrackCommentCount(track).then((count) => {
      if (!cancelled) setTotal(count);
    });
    return () => {
      cancelled = true;
    };
  }, [track?.id, enabled]);

  return total;
}
