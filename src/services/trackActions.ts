import { listen } from '@tauri-apps/api/event';
import type { LyricLine } from '@applemusic-like-lyrics/lyric';
import {
  cacheApi,
  cancelAudioDownload,
  downloadAudioFile,
  extraLyricsApi,
  isTauri,
  lxApi,
  neteaseApi,
  revealInExplorer,
  saveDownloadedLyrics,
} from './api';
import { tryProviderLyrics } from './audio/lyricService';
import { resolveQualityBadge } from '../utils/quality';
import { usePlayerStore } from '../store/playerStore';
import type { DownloadNameFormat, DownloadQuality, LyricProviderId, Track } from '../types/music';

let progressListenerAttached = false;

function ensureDownloadProgressListener() {
  if (progressListenerAttached || !isTauri()) return;
  progressListenerAttached = true;
  listen<{
    taskId: string;
    downloadedBytes: number;
    totalBytes: number;
    percent: number;
  }>('download-progress', (event) => {
    const p = event.payload;
    if (!p?.taskId) return;
    usePlayerStore.setState((s) => ({
      downloadTasks: s.downloadTasks.map((t) =>
        t.id === p.taskId && t.status === 'downloading'
          ? {
              ...t,
              progress: p.percent,
              downloadedBytes: p.downloadedBytes,
              totalBytes: p.totalBytes,
            }
          : t
      ),
    }));
  }).catch(() => {});
}

export async function toggleLikeTrack(track: Track) {
  const store = usePlayerStore.getState();
  if (store.likeTargetMode === 'ask') {
    store.openPlaylistPicker(track);
    return;
  }

  const nowLiked = store.toggleLikedLocalId(track.id);
  const wantNetease =
    store.neteaseProfile &&
    (store.likeTargetMode === 'netease' ||
      (store.likeTargetMode === 'auto' && track.source === 'netease'));

  if (wantNetease) {
    let ncmId = track.source === 'netease' ? track.rawId : undefined;
    if (!ncmId && store.likeTargetMode === 'netease') {
      try {
        const res = await neteaseApi.search(`${track.title} ${track.artist}`, 3);
        ncmId = res.songs?.[0]?.rawId;
      } catch {}
    }
    if (ncmId) {
      try {
        await neteaseApi.likeSong(ncmId, nowLiked);
        store.showToast(
          nowLiked ? `已同步收藏到网易云与本地：${track.title}` : `已取消喜欢：${track.title}`
        );
        return;
      } catch {}
    }
  }
  store.showToast(nowLiked ? `已收藏到本地喜欢：${track.title}` : `已取消收藏：${track.title}`);
}

interface QueuedDownloadJob {
  taskId: string;
  track: Track;
  subfolder?: string;
  trackNumber?: number;
  skipExisting: boolean;
  silentToast: boolean;
  isBatch: boolean;
}

const pendingDownloadQueue: QueuedDownloadJob[] = [];
const runningDownloadIds = new Set<string>();
const cancelledDownloadIds = new Set<string>();

let batchDoneCount = 0;
let batchFailCount = 0;
let batchCancelCount = 0;
let batchActive = false;

function maybeEmitBatchSummary() {
  if (!batchActive) return;
  if (runningDownloadIds.size > 0 || pendingDownloadQueue.length > 0) return;
  const total = batchDoneCount + batchFailCount + batchCancelCount;
  if (total > 1) {
    const parts: string[] = [];
    if (batchDoneCount > 0) parts.push(`成功 ${batchDoneCount} 首`);
    if (batchFailCount > 0) parts.push(`失败 ${batchFailCount} 首`);
    if (batchCancelCount > 0) parts.push(`取消 ${batchCancelCount} 首`);
    if (parts.length > 0) {
      usePlayerStore.getState().showToast(`批量下载完成：${parts.join('，')}`);
    }
  }
  batchDoneCount = 0;
  batchFailCount = 0;
  batchCancelCount = 0;
  batchActive = false;
}

export function formatDownloadFilename(
  track: Track,
  ext: string,
  format: DownloadNameFormat,
  trackNumber?: number
): string {
  const artist = (track.artist || '未知歌手').trim();
  const title = (track.title || '未知歌曲').trim();
  if (format === 'title-artist') {
    return `${title} - ${artist}.${ext}`;
  }
  if (format === 'index-artist-title' && trackNumber && trackNumber > 0) {
    const idx = String(trackNumber).padStart(2, '0');
    return `${idx}. ${artist} - ${title}.${ext}`;
  }
  return `${artist} - ${title}.${ext}`;
}

function mapDownloadQualityToLx(q: DownloadQuality, fallbackLx: string): string {
  switch (q) {
    case 'standard':
      return '128k';
    case 'exhigh':
      return '320k';
    case 'lossless':
      return 'flac';
    case 'hires':
    case 'jymaster':
      return 'flac24bit';
    case 'follow':
    default:
      return fallbackLx || 'flac';
  }
}

function mapDownloadQualityToNetease(q: DownloadQuality, fallbackNcm: string): string {
  return q === 'follow' ? fallbackNcm || 'exhigh' : q;
}

function formatLrcTimestamp(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const totalSec = Math.floor(safe / 1000);
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  const centis = Math.floor((safe % 1000) / 10);
  return `[${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(
    centis
  ).padStart(2, '0')}]`;
}

function serializeLyricLinesToLrc(lines: LyricLine[]): string {
  const out: string[] = [];
  for (const line of lines) {
    const text = line.words.map((w) => w.word).join('').trim();
    if (!text) continue;
    const tag = formatLrcTimestamp(line.startTime || 0);
    out.push(`${tag}${text}`);
    const trans = line.translatedLyric?.trim();
    if (trans) {
      out.push(`${tag}${trans}`);
    }
  }
  return out.join('\n');
}

async function fetchTrackLrcContent(track: Track): Promise<string | null> {
  try {
    if (track.source === 'netease' && track.rawId && /^\d+$/.test(track.rawId)) {
      const ncm = await neteaseApi.lyric(track.rawId);
      const rawLrc = (ncm?.lrc || '').trim();
      if (rawLrc && /\[\d{1,2}:\d{2}/.test(rawLrc)) {
        const tlyric = (ncm?.tlyric || '').trim();
        return tlyric ? `${rawLrc}\n${tlyric}` : rawLrc;
      }
    }
  } catch {
    // fall through to unified provider chain
  }

  const providers: LyricProviderId[] = ['ttml', 'netease', 'qq', 'lrclib'];
  for (const provider of providers) {
    try {
      const res = await tryProviderLyrics(provider, {
        title: track.title,
        artist: track.artist,
        album: track.album,
        durationMs: track.durationMs,
        source: track.source,
        rawId: track.rawId,
      });
      if (res && res.lines.length > 0) {
        const lrc = serializeLyricLinesToLrc(res.lines);
        if (lrc.trim()) return lrc;
      }
    } catch {
      // try next provider
    }
  }
  return null;
}

async function resolveDownloadableUrl(
  track: Track
): Promise<{ url: string; ext: string }> {
  const store = usePlayerStore.getState();
  const targetNcmQuality = mapDownloadQualityToNetease(store.downloadQuality, store.neteaseQuality);
  const targetLxQuality = mapDownloadQualityToLx(store.downloadQuality, store.lxQuality);
  let url = track.audioUrl || '';
  let ext = 'mp3';

  if (track.source === 'netease' && track.rawId) {
    const res = await neteaseApi.songUrl(track.rawId, targetNcmQuality);
    if (res.url && !res.isTrial) {
      url = res.url;
      ext =
        res.type ||
        (['lossless', 'hires', 'jymaster'].includes(res.level || '') ? 'flac' : 'mp3');
    } else if (store.activeLxSourceId) {
      const lxRes = await lxApi.resolveMusicUrl({
        platform: 'wy',
        quality: targetLxQuality,
        musicInfo: {
          songmid: track.rawId,
          id: track.rawId,
          name: track.title,
          singer: track.artist,
          albumName: track.album,
          interval: track.durationMs,
        },
      });
      url = lxRes.url;
      ext = lxRes.quality.includes('flac') ? 'flac' : 'mp3';
    } else if (res.url) {
      url = res.url;
      ext = res.type || 'mp3';
    }
  } else if (track.source === 'lx') {
    const lxRes = await lxApi.resolveMusicUrl({
      platform: track.lxPlatform || 'wy',
      quality: targetLxQuality,
      musicInfo: {
        songmid: track.rawId || track.id,
        id: track.rawId || track.id,
        name: track.title,
        singer: track.artist,
        albumName: track.album,
        interval: track.durationMs,
      },
    });
    url = lxRes.url;
    ext = lxRes.quality.includes('flac') ? 'flac' : 'mp3';
  }

  if (!url) {
    throw new Error('该音源暂不支持直接下载（可先启用 LX 音源或切换网易云）');
  }
  return { url, ext };
}

async function executeDownloadJob(job: QueuedDownloadJob) {
  const { taskId, track, subfolder, trackNumber, skipExisting, silentToast, isBatch } = job;
  const store = usePlayerStore.getState();

  if (cancelledDownloadIds.has(taskId)) {
    cancelledDownloadIds.delete(taskId);
    if (isBatch) batchCancelCount++;
    store.upsertDownloadTask({
      id: taskId,
      track,
      subfolder,
      trackNumber,
      status: 'cancelled',
      createdAt: Date.now(),
    });
    return;
  }

  store.upsertDownloadTask({
    id: taskId,
    track,
    subfolder,
    trackNumber,
    status: 'downloading',
    progress: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    createdAt: Date.now(),
  });

  try {
    const { url, ext } = await resolveDownloadableUrl(track);
    if (cancelledDownloadIds.has(taskId)) {
      throw new Error('已取消下载');
    }

    const latest = usePlayerStore.getState();
    const filename = formatDownloadFilename(track, ext, latest.downloadNameFormat, trackNumber);

    // Pre-fetch lyrics when lyrics saving or metadata embedding is enabled
    let fetchedLrc: string | null = null;
    if (latest.downloadWithLyrics && !cancelledDownloadIds.has(taskId)) {
      try {
        fetchedLrc = await fetchTrackLrcContent(track);
      } catch {
        fetchedLrc = null;
      }
    }

    const savedPath = await downloadAudioFile(url, filename, taskId, {
      subfolder,
      skipExisting,
      metadata: latest.downloadEmbedMetadata
        ? {
            title: track.title,
            artist: track.artist,
            album: track.album,
            coverUrl: track.coverUrl,
            trackNumber,
            lyrics: fetchedLrc || undefined,
            embedMetadata: true,
          }
        : undefined,
    });

    const realExt =
      savedPath.split('.').pop()?.trim().toUpperCase() || ext.toUpperCase();

    let lyricsSaved = false;
    if (usePlayerStore.getState().downloadWithLyrics && !cancelledDownloadIds.has(taskId)) {
      try {
        const lrc = fetchedLrc ?? (await fetchTrackLrcContent(track));
        if (lrc) {
          await saveDownloadedLyrics(savedPath, lrc);
          lyricsSaved = true;
        }
      } catch {
        // Lyrics failure does not fail audio download
      }
    }

    if (isBatch) batchDoneCount++;
    usePlayerStore.getState().upsertDownloadTask({
      id: taskId,
      track: { ...track, localPath: savedPath, format: realExt },
      subfolder,
      trackNumber,
      status: 'done',
      progress: 100,
      format: realExt,
      savedPath,
      lyricsSaved,
      metadataEmbedded: latest.downloadEmbedMetadata,
      createdAt: Date.now(),
    });
    if (!silentToast) {
      usePlayerStore.getState().showToast(`下载完成：${track.title}`);
    }
  } catch (err: any) {
    const msg = err?.message || '下载失败';
    const isCancelled = cancelledDownloadIds.has(taskId) || msg.includes('已取消下载');
    cancelledDownloadIds.delete(taskId);
    if (isBatch) {
      if (isCancelled) batchCancelCount++;
      else batchFailCount++;
    }
    usePlayerStore.getState().upsertDownloadTask({
      id: taskId,
      track,
      subfolder,
      trackNumber,
      status: isCancelled ? 'cancelled' : 'error',
      error: isCancelled ? undefined : msg,
      createdAt: Date.now(),
    });
    if (!silentToast && !isCancelled) {
      usePlayerStore.getState().showToast(msg);
    }
  }
}

function pumpDownloadQueue() {
  const store = usePlayerStore.getState();
  if (store.downloadsPaused) return;
  const maxConcurrency = Math.min(6, Math.max(1, store.downloadConcurrency || 3));
  while (
    runningDownloadIds.size < maxConcurrency &&
    pendingDownloadQueue.length > 0
  ) {
    const job = pendingDownloadQueue.shift();
    if (!job) break;
    if (cancelledDownloadIds.has(job.taskId)) {
      cancelledDownloadIds.delete(job.taskId);
      continue;
    }
    runningDownloadIds.add(job.taskId);
    executeDownloadJob(job).finally(() => {
      runningDownloadIds.delete(job.taskId);
      pumpDownloadQueue();
      maybeEmitBatchSummary();
    });
  }
  maybeEmitBatchSummary();
}

export function pauseAllDownloads() {
  const store = usePlayerStore.getState();
  if (store.downloadsPaused) return;
  store.setDownloadsPaused(true);
  store.showToast('已暂停下载队列（当前进行中的任务完成后将停止拉取新任务）');
}

export function resumeAllDownloads() {
  const store = usePlayerStore.getState();
  if (store.downloadsPaused) {
    store.setDownloadsPaused(false);
  }
  if (pendingDownloadQueue.length > 0) {
    store.showToast(`已继续下载队列（剩余 ${pendingDownloadQueue.length} 首）`);
    pumpDownloadQueue();
  }
}

export async function downloadTrackToLocal(
  track: Track,
  options?: { subfolder?: string; silent?: boolean }
) {
  const store = usePlayerStore.getState();
  if (track.source === 'local' && track.localPath) {
    await revealInExplorer(track.localPath).catch(() => {});
    store.showToast('已在资源管理器中定位该本地文件');
    return;
  }

  ensureDownloadProgressListener();
  const taskId = `dl_${track.id}`;
  cancelledDownloadIds.delete(taskId);

  if (
    runningDownloadIds.has(taskId) ||
    pendingDownloadQueue.some((j) => j.taskId === taskId)
  ) {
    if (!options?.silent) {
      store.showToast(`已在下载队列中：${track.title}`);
    }
    return;
  }

  store.upsertDownloadTask({
    id: taskId,
    track,
    subfolder: options?.subfolder,
    status: 'queued',
    progress: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    createdAt: Date.now(),
  });
  if (!options?.silent) {
    store.showToast(`已加入下载队列：${track.title}`);
  }

  pendingDownloadQueue.push({
    taskId,
    track,
    subfolder: options?.subfolder,
    skipExisting: true,
    silentToast: Boolean(options?.silent),
    isBatch: false,
  });
  if (store.downloadsPaused) {
    store.setDownloadsPaused(false);
  }
  pumpDownloadQueue();
}

export function downloadTracksBatch(
  tracks: Track[],
  options?: { collectionName?: string }
): { queued: number; skippedLocal: number; skippedDuplicate: number } {
  const store = usePlayerStore.getState();
  ensureDownloadProgressListener();

  const seen = new Set<string>();
  const subfolder =
    store.downloadSubfolderByCollection && options?.collectionName?.trim()
      ? options.collectionName.trim()
      : undefined;

  let queued = 0;
  let skippedLocal = 0;
  let skippedDuplicate = 0;
  const now = Date.now();

  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i];
    if (track.source === 'local') {
      skippedLocal++;
      continue;
    }
    if (seen.has(track.id)) {
      skippedDuplicate++;
      continue;
    }
    seen.add(track.id);

    const taskId = `dl_${track.id}`;
    if (
      runningDownloadIds.has(taskId) ||
      pendingDownloadQueue.some((j) => j.taskId === taskId)
    ) {
      skippedDuplicate++;
      continue;
    }

    const trackNumber = i + 1;
    cancelledDownloadIds.delete(taskId);
    store.upsertDownloadTask({
      id: taskId,
      track,
      subfolder,
      trackNumber,
      status: 'queued',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      createdAt: now + queued,
    });
    pendingDownloadQueue.push({
      taskId,
      track,
      subfolder,
      trackNumber,
      skipExisting: true,
      silentToast: true,
      isBatch: true,
    });
    queued++;
  }

  if (queued > 0) {
    batchActive = true;
    const maxConcurrency = Math.min(6, Math.max(1, store.downloadConcurrency || 3));
    const suffix = subfolder ? `，将保存至子文件夹「${subfolder}」` : '';
    if (store.downloadsPaused) {
      store.setDownloadsPaused(false);
    }
    store.showToast(`已加入批量下载队列：${queued} 首（最多 ${maxConcurrency} 首并发）${suffix}`);
    pumpDownloadQueue();
  } else if (skippedLocal > 0 && skippedDuplicate === 0) {
    store.showToast('所选歌曲均为本地文件，无需下载');
  } else {
    store.showToast('所选歌曲已在下载队列中');
  }

  return { queued, skippedLocal, skippedDuplicate };
}

export async function cancelDownloadTask(taskId: string) {
  const store = usePlayerStore.getState();
  cancelledDownloadIds.add(taskId);

  const pendingIdx = pendingDownloadQueue.findIndex((j) => j.taskId === taskId);
  if (pendingIdx >= 0) {
    const [removed] = pendingDownloadQueue.splice(pendingIdx, 1);
    cancelledDownloadIds.delete(taskId);
    store.upsertDownloadTask({
      id: taskId,
      track: removed.track,
      subfolder: removed.subfolder,
      status: 'cancelled',
      createdAt: Date.now(),
    });
    return;
  }

  if (runningDownloadIds.has(taskId)) {
    await cancelAudioDownload(taskId).catch(() => {});
  } else {
    const existing = store.downloadTasks.find((t) => t.id === taskId);
    if (existing && (existing.status === 'queued' || existing.status === 'downloading')) {
      store.upsertDownloadTask({
        ...existing,
        status: 'cancelled',
        error: undefined,
      });
    }
  }
}

export async function cancelAllDownloads() {
  const store = usePlayerStore.getState();
  const toCancelIds = new Set<string>();

  while (pendingDownloadQueue.length > 0) {
    const job = pendingDownloadQueue.shift();
    if (!job) break;
    toCancelIds.add(job.taskId);
    store.upsertDownloadTask({
      id: job.taskId,
      track: job.track,
      subfolder: job.subfolder,
      status: 'cancelled',
      createdAt: Date.now(),
    });
  }

  for (const id of runningDownloadIds) {
    toCancelIds.add(id);
    cancelledDownloadIds.add(id);
    cancelAudioDownload(id).catch(() => {});
  }

  if (toCancelIds.size > 0) {
    store.showToast(`已取消 ${toCancelIds.size} 个下载任务`);
  }
}

export function retryFailedDownloads(): number {
  const store = usePlayerStore.getState();
  const failed = store.downloadTasks.filter(
    (t) => t.status === 'error' || t.status === 'cancelled'
  );
  if (failed.length === 0) return 0;

  ensureDownloadProgressListener();
  let count = 0;
  for (const task of failed) {
    if (
      runningDownloadIds.has(task.id) ||
      pendingDownloadQueue.some((j) => j.taskId === task.id)
    ) {
      continue;
    }
    cancelledDownloadIds.delete(task.id);
    store.upsertDownloadTask({
      ...task,
      status: 'queued',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      error: undefined,
      createdAt: Date.now() + count,
    });
    pendingDownloadQueue.push({
      taskId: task.id,
      track: task.track,
      subfolder: task.subfolder,
      trackNumber: task.trackNumber,
      skipExisting: true,
      silentToast: true,
      isBatch: failed.length > 1,
    });
    count++;
  }

  if (count > 0) {
    if (count > 1) batchActive = true;
    if (store.downloadsPaused) {
      store.setDownloadsPaused(false);
    }
    store.showToast(`已重新加入队列：${count} 首失败/取消任务`);
    pumpDownloadQueue();
  }
  return count;
}

export async function cacheTracksOffline(
  tracks: Track[],
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal
): Promise<{ total: number; cached: number; skipped: number }> {
  const store = usePlayerStore.getState();
  const targets = tracks.filter((t) => t.source !== 'local');
  const total = targets.length;
  if (total === 0) return { total: 0, cached: 0, skipped: tracks.length };

  let done = 0;
  let cached = 0;
  let idx = 0;
  const concurrency = 2;

  const runWorker = async () => {
    while (idx < targets.length) {
      if (signal?.aborted) break;
      const track = targets[idx++];
      try {
        let url = '';
        let levelTag = '';
        if (track.source === 'netease' && track.rawId) {
          const res = await neteaseApi.songUrl(track.rawId, store.neteaseQuality);
          if (res.url && !res.isTrial) {
            url = res.url;
            const badge = resolveQualityBadge({
              level: res.level,
              format: res.type,
              bitrateKbps: res.bitrate,
              url: res.url,
            });
            levelTag = res.level || badge.label;
          } else if (store.activeLxSourceId) {
            const lxRes = await lxApi.resolveMusicUrl({
              platform: 'wy',
              quality: store.lxQuality,
              musicInfo: {
                songmid: track.rawId,
                id: track.rawId,
                name: track.title,
                singer: track.artist,
                albumName: track.album,
                interval: track.durationMs,
              },
            });
            url = lxRes.url;
            levelTag = lxRes.quality;
          }
          if (/^\d+$/.test(track.rawId)) {
            extraLyricsApi.ttml('ncm', track.rawId).catch(() => {});
          }
        } else if (track.source === 'cloud' && track.audioUrl) {
          url = track.audioUrl;
          levelTag = track.format || 'cloud';
        }
        if (url) {
          const cacheKey = `${track.source}:${track.rawId || track.id}:${levelTag}`;
          await cacheApi.prefetch(cacheKey, url);
          cached++;
        }
      } catch {
        // continue with remaining tracks
      } finally {
        done++;
        onProgress?.(done, total);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, runWorker));
  return { total, cached, skipped: tracks.length - total };
}
