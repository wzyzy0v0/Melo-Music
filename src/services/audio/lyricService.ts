import type { LyricLine } from '@applemusic-like-lyrics/lyric';
import {
  extraLyricsApi,
  getLocalLyrics,
  isTauri,
  neteaseApi,
  qqApi,
  syncDesktopLyricsClock,
  syncDesktopLyricsTimeline,
  writeLocalTrackTags,
  type SyncLyricLinePayload,
} from '../api';
import { parseLyricBundle } from '../lyrics';
import { usePlayerStore } from '../../store/playerStore';
import type {
  ExternalMediaState,
  LyricCandidate,
  LyricProviderId,
  Track,
} from '../../types/music';
import {
  parseCleanTrackMeta,
  scoreLyricLines,
  scoreSongCandidateMatch,
} from './matchScoring';

export interface LyricServiceCallbacks {
  pushDesktopLyricsTimeline: () => void;
  syncCoverToDesktopLyrics: (coverUrl?: string) => void;
  pushSmtc: (track: Track, isPlaying: boolean, positionMs: number) => Promise<void>;
}

const LYRIC_CACHE_MAX = 80;
const resolvedLyricCache = new Map<string, { lines: LyricLine[]; label: string }>();

function setResolvedLyricCache(trackId: string, lines: LyricLine[], label: string) {
  if (resolvedLyricCache.has(trackId)) resolvedLyricCache.delete(trackId);
  resolvedLyricCache.set(trackId, { lines, label });
  if (resolvedLyricCache.size > LYRIC_CACHE_MAX) {
    const oldest = resolvedLyricCache.keys().next().value;
    if (oldest) resolvedLyricCache.delete(oldest);
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, ms);
    promise
      .then((val) => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve(val);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve(fallback);
        }
      });
  });
}

export async function tryProviderLyrics(
  provider: LyricProviderId,
  meta: {
    title: string;
    artist: string;
    album?: string;
    durationMs?: number;
    source?: string;
    rawId?: string;
    localPath?: string;
  }
): Promise<{
  lines: ReturnType<typeof parseLyricBundle>;
  label: string;
  matchScore: number;
  exactId: boolean;
} | null> {
  try {
    const clean = parseCleanTrackMeta({
      title: meta.title,
      artist: meta.artist,
      album: meta.album,
      durationMs: meta.durationMs,
    });

    if (provider === 'ttml') {
      let directPlatform: 'ncm' | 'qq' | 'am' | null = null;
      let directId = '';
      if (meta.source === 'netease' && meta.rawId && /^\d+$/.test(meta.rawId)) {
        directPlatform = 'ncm';
        directId = meta.rawId;
      } else if (meta.source === 'qq' && meta.rawId && /^\d+$/.test(meta.rawId)) {
        directPlatform = 'qq';
        directId = meta.rawId;
      } else if (meta.source === 'apple' && meta.rawId && /^\d+$/.test(meta.rawId)) {
        directPlatform = 'am';
        directId = meta.rawId;
      }

      if (directPlatform && directId) {
        const res = await extraLyricsApi.ttml(directPlatform, directId);
        if (res?.ttml) {
          const lines = parseLyricBundle({ ttml: res.ttml });
          const sc = scoreLyricLines(lines);
          if (lines.length > 0 && sc.validCount >= 3) {
            return {
              lines,
              label: '精校逐字 · TTML',
              matchScore: 220,
              exactId: true,
            };
          }
        }
      }

      // Cross-source fallback for local / LX / cloud / non-numeric QQ IDs
      const q = `${clean.title} ${clean.artist}`.trim();
      if (!q) return null;
      let search = await neteaseApi.search(q, 5);
      if ((!search.songs || search.songs.length === 0) && clean.title && clean.title !== q) {
        search = await neteaseApi.search(clean.title, 5);
      }
      let bestSong: Track | null = null;
      let bestScore = -1e9;
      for (const cand of search.songs || []) {
        const sc = scoreSongCandidateMatch(clean, cand);
        if (sc > bestScore) {
          bestScore = sc;
          bestSong = cand;
        }
      }
      if (bestSong?.rawId && /^\d+$/.test(bestSong.rawId) && bestScore >= 40) {
        if (directPlatform === 'ncm' && bestSong.rawId === directId) return null;
        const res = await extraLyricsApi.ttml('ncm', bestSong.rawId);
        if (res?.ttml) {
          const lines = parseLyricBundle({ ttml: res.ttml });
          const sc = scoreLyricLines(lines);
          if (lines.length > 0 && sc.validCount >= 3) {
            return {
              lines,
              label: '精校逐字 · TTML',
              matchScore: Math.max(bestScore, 140),
              exactId: false,
            };
          }
        }
      }
      return null;
    }

    if (provider === 'local' && meta.localPath) {
      const localLrc = await getLocalLyrics(meta.localPath);
      if (localLrc) {
        const lines = parseLyricBundle({ lrc: localLrc });
        if (lines.length > 0) {
          return { lines, label: '本地歌词', matchScore: 140, exactId: true };
        }
      }
      return null;
    }
    if (provider === 'netease') {
      if (meta.source === 'netease' && meta.rawId) {
        const bundle = await neteaseApi.lyric(meta.rawId);
        const lines = parseLyricBundle(bundle);
        const sc = scoreLyricLines(lines);
        if (lines.length > 0 && sc.validCount >= 3) {
          return {
            lines,
            label: bundle.yrc ? '网易云 · 逐字' : '网易云',
            matchScore: 160,
            exactId: true,
          };
        }
        // Native NetEase track has no valid lyrics; skip redundant search on same platform
        return null;
      }
      const q = `${clean.title} ${clean.artist}`.trim();
      if (!q) return null;
      let search = await neteaseApi.search(q, 6);
      if ((!search.songs || search.songs.length === 0) && clean.title && clean.title !== q) {
        search = await neteaseApi.search(clean.title, 6);
      }
      let bestSong: Track | null = null;
      let bestScore = -1e9;
      for (const cand of search.songs || []) {
        const sc = scoreSongCandidateMatch(clean, cand);
        if (sc > bestScore) {
          bestScore = sc;
          bestSong = cand;
        }
      }
      if (bestSong?.rawId && bestScore >= 18) {
        const bundle = await neteaseApi.lyric(bestSong.rawId);
        const lines = parseLyricBundle(bundle);
        const lsc = scoreLyricLines(lines);
        if (lines.length > 0 && lsc.validCount >= 3) {
          return {
            lines,
            label: bundle.yrc ? '网易云 · 逐字' : '网易云',
            matchScore: bestScore,
            exactId: false,
          };
        }
      }
      return null;
    }
    if (provider === 'qq') {
      if (meta.source === 'qq' && meta.rawId) {
        const bundle = await qqApi.lyric(meta.rawId);
        const lines = parseLyricBundle(bundle);
        const sc = scoreLyricLines(lines);
        if (lines.length > 0 && sc.validCount >= 3) {
          return { lines, label: 'QQ 音乐', matchScore: 160, exactId: true };
        }
        return null;
      }
      const q = `${clean.title} ${clean.artist}`.trim();
      if (!q) return null;
      let search = await qqApi.search(q, 8);
      if ((!search.songs || search.songs.length === 0) && clean.title && clean.title !== q) {
        search = await qqApi.search(clean.title, 8);
      }
      let bestSong: Track | null = null;
      let bestScore = -1e9;
      for (const cand of search.songs || []) {
        const sc = scoreSongCandidateMatch(clean, cand);
        if (sc > bestScore) {
          bestScore = sc;
          bestSong = cand;
        }
      }
      if (bestSong?.rawId && bestScore >= 15) {
        const bundle = await qqApi.lyric(bestSong.rawId);
        const lines = parseLyricBundle(bundle);
        const lsc = scoreLyricLines(lines);
        if (lines.length > 0 && lsc.validCount >= 3) {
          return { lines, label: 'QQ 音乐', matchScore: bestScore, exactId: false };
        }
      }
      return null;
    }
    if (provider === 'lrclib') {
      const res = await extraLyricsApi.lrclib({
        title: clean.title,
        artist: clean.artist,
        album: clean.album,
        duration: (clean.durationMs || 0) / 1000,
      });
      const list =
        res.candidates && res.candidates.length > 0
          ? res.candidates
          : res.item
            ? [res.item]
            : [];
      let bestItem: (typeof list)[number] | null = null;
      let bestScore = -1e9;
      for (const c of list) {
        if (!c?.lrc) continue;
        const sc =
          scoreSongCandidateMatch(clean, {
            title: c.title,
            artist: c.artist,
            durationMs: ((c as { duration?: number }).duration || 0) * 1000,
          }) + (c.synced ? 25 : -15);
        if (sc > bestScore) {
          bestScore = sc;
          bestItem = c;
        }
      }
      if (bestItem?.lrc && bestScore >= 15) {
        const lines = parseLyricBundle({ lrc: bestItem.lrc });
        if (lines.length > 0) {
          return { lines, label: 'LRCLIB', matchScore: bestScore, exactId: false };
        }
      }
      return null;
    }
    if (provider === 'kugou') {
      const res = await extraLyricsApi.kugou(clean.title, clean.artist, clean.durationMs || 0);
      if (res.lrc && res.item) {
        const sc = scoreSongCandidateMatch(clean, {
          title: res.item.title || clean.title,
          artist: res.item.artist || clean.artist,
          durationMs: res.item.durationMs || 0,
        });
        if (sc >= 15 || !clean.artist) {
          const lines = parseLyricBundle({ lrc: res.lrc });
          if (lines.length > 0) {
            return { lines, label: '酷狗歌词', matchScore: Math.max(sc, 30), exactId: false };
          }
        }
      }
      return null;
    }
  } catch {}
  return null;
}

export async function smartMatchLocalTrackMetaService(
  track: Track,
  writeToFile: boolean,
  cb: Pick<LyricServiceCallbacks, 'syncCoverToDesktopLyrics' | 'pushSmtc'>
): Promise<{ matched: boolean; track: Track; message: string }> {
  const store = usePlayerStore.getState();
  if (!store.sidecarOnline) {
    return { matched: false, track, message: '请等待本地服务启动后再匹配' };
  }
  const clean = parseCleanTrackMeta({
    title: track.title,
    artist: track.artist,
    album: track.album,
    durationMs: track.durationMs,
  });
  const query = `${clean.title} ${clean.artist}`.trim();
  if (!query) return { matched: false, track, message: '缺少可匹配的歌名信息' };

  const [ncmRes, qqRes] = await Promise.all([
    neteaseApi.search(query, 6).catch(() => ({ songs: [] as Track[] })),
    qqApi.search(query, 6).catch(() => ({ songs: [] as Track[] })),
  ]);

  const pool = [...(ncmRes.songs || []), ...(qqRes.songs || [])];
  let bestSong: Track | null = null;
  let bestScore = -1e9;
  for (const cand of pool) {
    const s = scoreSongCandidateMatch(clean, cand);
    if (s > bestScore) {
      bestScore = s;
      bestSong = cand;
    }
  }

  if (!bestSong || bestScore < 45) {
    return { matched: false, track, message: '未找到高置信度的专辑与封面匹配结果' };
  }

  const nextTitle = clean.title || bestSong.title;
  const nextArtist =
    track.artist && track.artist !== '未知艺术家' ? track.artist : bestSong.artist;
  const nextAlbum =
    track.album && track.album !== '本地音乐' ? track.album : bestSong.album || track.album;
  const nextCover = bestSong.coverUrl || track.coverUrl;

  if (writeToFile && track.localPath && isTauri()) {
    const updated = await writeLocalTrackTags({
      audioPath: track.localPath,
      title: nextTitle,
      artist: nextArtist,
      album: nextAlbum,
      coverSource: nextCover || undefined,
    });
    store.updateLocalTrack(updated);
    if (store.currentTrack?.id === updated.id) {
      cb.syncCoverToDesktopLyrics(updated.coverUrl);
    }
    return { matched: true, track: updated, message: `已写入标签与封面：${nextAlbum || nextTitle}` };
  }

  store.setLocalTrackMetaOverride(track.id, {
    title: nextTitle,
    artist: nextArtist,
    album: nextAlbum,
    coverUrl: nextCover,
  });
  const patched: Track = {
    ...track,
    title: nextTitle,
    artist: nextArtist,
    album: nextAlbum,
    coverUrl: nextCover || track.coverUrl,
  };
  if (store.currentTrack?.id === track.id && nextCover) {
    cb.syncCoverToDesktopLyrics(nextCover);
    cb.pushSmtc(patched, store.isPlaying, store.currentTimeMs).catch(() => {});
  }
  return { matched: true, track: patched, message: `已匹配专辑：${nextAlbum || nextTitle}` };
}

export async function loadLyricsForExternalService(ext: ExternalMediaState) {
  const store = usePlayerStore.getState();
  const order = store.lyricProviderOrder;
  syncDesktopLyricsTimeline(ext.title, ext.artist, []);
  if (!store.sidecarOnline) return;

  for (const provider of order) {
    if (provider === 'local') continue;
    const hit = await tryProviderLyrics(provider, {
      title: ext.title,
      artist: ext.artist,
      album: ext.album,
      durationMs: ext.durationMs,
    });
    if (hit && hit.lines.length > 0) {
      const payload: SyncLyricLinePayload[] = hit.lines
        .filter((l) => !l.isBG)
        .map((l) => ({
          startMs: Math.max(0, Math.floor(l.startTime || 0)),
          endMs: Math.max(0, Math.floor(l.endTime || l.startTime || 0)),
          text: (l.words || []).map((w) => w.word).join('').trim(),
          translation: (l.translatedLyric || '').trim(),
          roman: (l.romanLyric || '').trim(),
          words: (l.words || []).map((w) => ({
            text: w.word || '',
            startMs: Math.max(0, Math.floor(w.startTime || l.startTime || 0)),
            endMs: Math.max(0, Math.floor(w.endTime || w.startTime || l.endTime || 0)),
          })),
        }))
        .filter((l) => l.text.length > 0);
      syncDesktopLyricsTimeline(ext.title, ext.artist, payload);
      syncDesktopLyricsClock(ext.positionMs, ext.isPlaying);
      return;
    }
  }
}

export async function loadLyricsForTrackService(
  track: Track,
  pushDesktopLyricsTimeline: () => void
) {
  const store = usePlayerStore.getState();
  store.setLyrics([]);
  store.setLyricCandidates([]);
  store.setLyricsLoading(true);
  pushDesktopLyricsTimeline();

  const meta = {
    title: track.title,
    artist: track.artist,
    album: track.album,
    durationMs: track.durationMs,
    source: track.source,
    rawId: track.rawId,
    localPath: track.localPath,
  };

  const applyBest = (lines: LyricLine[], label: string, fromDisk = false) => {
    if (usePlayerStore.getState().currentTrack?.id !== track.id) return;
    setResolvedLyricCache(track.id, lines, label);
    store.setLyrics(lines);
    store.setActiveLyricLabel(label);
    store.setLyricsLoading(false);
    pushDesktopLyricsTimeline();
    if (!fromDisk && lines.length >= 3 && store.sidecarOnline) {
      extraLyricsApi.saveCached(track.id, lines, label).catch(() => {});
    }
  };

  try {
    // Instant 0ms hit for previously resolved tracks in this session
    const cached = resolvedLyricCache.get(track.id);
    if (cached && cached.lines.length > 0) {
      applyBest(cached.lines, cached.label, true);
      return;
    }

    // Persistent disk cache (0ms offline word-synced lyrics across restarts)
    if (store.sidecarOnline) {
      const disk = await withTimeout(extraLyricsApi.getCached(track.id), 450, { hit: false });
      if (disk?.hit && Array.isArray(disk.lines) && disk.lines.length > 0) {
        const diskLines = disk.lines as LyricLine[];
        applyBest(diskLines, disk.label || '已缓存歌词', true);
        if (scoreLyricLines(diskLines).hasWordSync || !store.autoBestLyrics) {
          return;
        }
      }
    }

    if (track.source === 'local') {
      const localHit = await tryProviderLyrics('local', meta);
      if (localHit && localHit.lines.length > 0) {
        const sc = scoreLyricLines(localHit.lines);
        applyBest(localHit.lines, localHit.label);
        if (sc.hasWordSync || !store.autoBestLyrics || !store.sidecarOnline) {
          return;
        }
      }
    }

    if (!store.sidecarOnline) return;

    const nativeProvider: LyricProviderId | null =
      track.source === 'netease' ? 'netease' : track.source === 'qq' ? 'qq' : null;

    if (store.autoBestLyrics) {
      // Launch ALL providers simultaneously (including nativeProvider) — zero serial waiting!
      const providers: LyricProviderId[] = ['ttml', 'qq', 'kugou', 'netease', 'lrclib'];
      let bestCombined = -1e9;
      let nativeValidCount = 0;

      await Promise.all(
        providers.map(async (p) => {
          const timeoutMs = p === 'ttml' ? 2600 : p === 'lrclib' ? 1800 : 2200;
          const hit = await withTimeout(tryProviderLyrics(p, meta), timeoutMs, null);
          if (!hit || hit.lines.length === 0) return;
          if (usePlayerStore.getState().currentTrack?.id !== track.id) return;

          const sc = scoreLyricLines(hit.lines);
          if (sc.score <= 0) return;

          const isNative = p === nativeProvider && hit.exactId;
          if (isNative) {
            nativeValidCount = sc.validCount;
          } else if (
            p !== 'ttml' &&
            nativeValidCount >= 6 &&
            store.keepNativeWordLyrics &&
            !sc.hasWordSync &&
            hit.matchScore < 75
          ) {
            return;
          }

          let durPenalty = 0;
          if (track.durationMs > 20000 && hit.lines.length > 0) {
            const lastMs = hit.lines[hit.lines.length - 1].startTime || 0;
            if (lastMs > track.durationMs + 12000) durPenalty = 140;
          }
          const ttmlBonus = p === 'ttml' ? 500 : 0;
          const nativeBonus = isNative ? 95 : 0;
          const combined = sc.score + hit.matchScore + ttmlBonus + nativeBonus - durPenalty;
          if (combined > bestCombined) {
            bestCombined = combined;
            applyBest(hit.lines, hit.label);
          }
        })
      );
      return;
    }

    const baseOrder = [...store.lyricProviderOrder];
    const preferred: LyricProviderId[] = [];
    if (baseOrder[0] === 'ttml') preferred.push('ttml');
    if (nativeProvider && !preferred.includes(nativeProvider)) preferred.push(nativeProvider);
    for (const p of baseOrder) {
      if (p !== 'local' && !preferred.includes(p)) preferred.push(p);
    }

    for (const provider of preferred) {
      const hit = await withTimeout(
        tryProviderLyrics(provider, meta),
        provider === 'ttml' ? 2600 : 2200,
        null
      );
      if (hit && hit.lines.length > 0) {
        applyBest(hit.lines, hit.label);
        return;
      }
    }
  } finally {
    if (usePlayerStore.getState().currentTrack?.id === track.id) {
      store.setLyricsLoading(false);
    }
  }
}

export async function fetchLyricCandidatesService(track?: Track): Promise<LyricCandidate[]> {
  const store = usePlayerStore.getState();
  const target = track || store.currentTrack;
  if (!target) return [];

  const candidates: LyricCandidate[] = [];
  if (target.localPath) {
    const localLrc = await getLocalLyrics(target.localPath).catch(() => null);
    if (localLrc) {
      candidates.push({
        id: `local_${target.id}`,
        title: target.title,
        artist: target.artist,
        album: target.album,
        sourceLabel: '本地歌词',
        type: 'local',
        localPath: target.localPath,
      });
    }
  }

  if (store.sidecarOnline) {
    const q = `${target.title} ${target.artist}`.trim();
    const directTtmlPlatform: 'ncm' | 'qq' | 'am' | null =
      target.source === 'netease' && target.rawId && /^\d+$/.test(target.rawId)
        ? 'ncm'
        : target.source === 'qq' && target.rawId && /^\d+$/.test(target.rawId)
        ? 'qq'
        : target.source === 'apple' && target.rawId && /^\d+$/.test(target.rawId)
        ? 'am'
        : null;

    const [directTtmlRes, ncmRes, qqRes, lrcRes, kgRes] = await Promise.all([
      directTtmlPlatform && target.rawId
        ? withTimeout(extraLyricsApi.ttml(directTtmlPlatform, target.rawId), 2600, { ttml: '' })
        : Promise.resolve({ ttml: '' }),
      withTimeout(neteaseApi.search(q, 5), 2500, { songs: [] as Track[], total: 0 }),
      withTimeout(qqApi.search(q, 4), 2500, { songs: [] as Track[] }),
      withTimeout(
        extraLyricsApi.lrclib({
          title: target.title,
          artist: target.artist,
          album: target.album,
          duration: target.durationMs / 1000,
        }),
        2200,
        { lrc: '', candidates: [] }
      ),
      withTimeout(extraLyricsApi.kugou(target.title, target.artist), 2500, { lrc: '', item: null }),
    ]);

    let resolvedTtml = directTtmlRes?.ttml || '';
    let resolvedTtmlId = target.rawId || target.id;
    if (!resolvedTtml && ncmRes.songs?.[0]?.rawId && /^\d+$/.test(ncmRes.songs[0].rawId)) {
      const firstId = ncmRes.songs[0].rawId;
      if (!(directTtmlPlatform === 'ncm' && firstId === target.rawId)) {
        const fallbackTtml = await withTimeout(extraLyricsApi.ttml('ncm', firstId), 2600, {
          ttml: '',
        });
        if (fallbackTtml?.ttml) {
          resolvedTtml = fallbackTtml.ttml;
          resolvedTtmlId = firstId;
        }
      }
    }
    if (resolvedTtml) {
      candidates.unshift({
        id: `ttml_${resolvedTtmlId}`,
        title: target.title,
        artist: target.artist,
        album: target.album,
        sourceLabel: '精校逐字 · TTML',
        type: 'ttml',
        lrcText: resolvedTtml,
      });
    }

    for (const s of ncmRes.songs || []) {
      if (!s.rawId) continue;
      candidates.push({
        id: `ncm_lrc_${s.rawId}`,
        title: s.title,
        artist: s.artist,
        album: s.album,
        sourceLabel: '网易云',
        type: 'netease',
        rawId: s.rawId,
      });
    }
    for (const s of qqRes.songs || []) {
      if (!s.rawId) continue;
      candidates.push({
        id: `qq_lrc_${s.rawId}`,
        title: s.title,
        artist: s.artist,
        album: s.album,
        sourceLabel: 'QQ 音乐',
        type: 'qq',
        rawId: s.rawId,
      });
    }
    for (const c of lrcRes.candidates || []) {
      candidates.push({
        id: `lrclib_${c.id}_${c.title}`,
        title: c.title || target.title,
        artist: c.artist || target.artist,
        album: c.album || target.album,
        sourceLabel: c.synced ? 'LRCLIB · 同步' : 'LRCLIB',
        type: 'lrclib',
        lrcText: c.lrc,
      });
    }
    if (kgRes.lrc) {
      candidates.push({
        id: `kg_lrc_${kgRes.item?.id || target.id}`,
        title: kgRes.item?.title || target.title,
        artist: kgRes.item?.artist || target.artist,
        album: target.album,
        sourceLabel: '酷狗',
        type: 'kugou',
        lrcText: kgRes.lrc,
      });
    }
  }

  store.setLyricCandidates(candidates);
  return candidates;
}

export async function applyLyricCandidateService(
  candidate: LyricCandidate,
  pushDesktopLyricsTimeline: () => void
) {
  const store = usePlayerStore.getState();
  try {
    if (candidate.type === 'local' && candidate.localPath) {
      const lrc = await getLocalLyrics(candidate.localPath);
      if (lrc) {
        store.setLyrics(parseLyricBundle({ lrc }));
        store.setActiveLyricLabel('本地歌词');
        pushDesktopLyricsTimeline();
        store.showToast('已切换到本地歌词');
      }
      return;
    }
    if (candidate.type === 'netease' && candidate.rawId) {
      const bundle = await neteaseApi.lyric(candidate.rawId);
      const parsed = parseLyricBundle(bundle);
      store.setLyrics(parsed);
      store.setActiveLyricLabel(`网易云 (${bundle.yrc ? '逐字' : 'LRC'})`);
      pushDesktopLyricsTimeline();
      store.showToast(`已切换歌词：${candidate.title}`);
      return;
    }
    if (candidate.type === 'qq' && candidate.rawId) {
      const bundle = await qqApi.lyric(candidate.rawId);
      const parsed = parseLyricBundle(bundle);
      store.setLyrics(parsed);
      store.setActiveLyricLabel('QQ 音乐');
      pushDesktopLyricsTimeline();
      store.showToast(`已切换歌词：${candidate.title}`);
      return;
    }
    if (candidate.type === 'ttml' && candidate.lrcText) {
      store.setLyrics(parseLyricBundle({ ttml: candidate.lrcText }));
      store.setActiveLyricLabel('精校逐字 · TTML');
      pushDesktopLyricsTimeline();
      store.showToast('已切换歌词：精校逐字 · TTML');
      return;
    }
    if ((candidate.type === 'lrclib' || candidate.type === 'kugou') && candidate.lrcText) {
      store.setLyrics(parseLyricBundle({ lrc: candidate.lrcText }));
      store.setActiveLyricLabel(candidate.sourceLabel);
      pushDesktopLyricsTimeline();
      store.showToast(`已切换歌词：${candidate.sourceLabel}`);
    }
  } catch (err: any) {
    store.showToast(err?.message || '加载歌词失败');
  }
}
