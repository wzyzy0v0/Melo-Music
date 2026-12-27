import { listen } from '@tauri-apps/api/event';
import {
  cacheApi,
  downloadAudioFile,
  extraLyricsApi,
  isTauri,
  lxApi,
  neteaseApi,
  qqApi,
  revealInExplorer,
} from './api';
import { resolveQualityBadge } from '../utils/quality';
import { usePlayerStore } from '../store/playerStore';
import type { Track } from '../types/music';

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

export async function downloadTrackToLocal(track: Track) {
  const store = usePlayerStore.getState();
  if (track.source === 'local' && track.localPath) {
    await revealInExplorer(track.localPath).catch(() => {});
    store.showToast('已在资源管理器中定位该本地文件');
    return;
  }

  ensureDownloadProgressListener();
  const taskId = `dl_${track.id}`;
  store.upsertDownloadTask({
    id: taskId,
    track,
    status: 'downloading',
    progress: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    createdAt: Date.now(),
  });
  store.showToast(`开始下载：${track.title}`);
  try {
    let url = track.audioUrl || '';
    let ext = 'mp3';

    if (track.source === 'netease' && track.rawId) {
      const res = await neteaseApi.songUrl(track.rawId, store.neteaseQuality);
      if (res.url && !res.isTrial) {
        url = res.url;
        ext = res.type || (['lossless', 'hires', 'jymaster'].includes(res.level || '') ? 'flac' : 'mp3');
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
        ext = lxRes.quality.includes('flac') ? 'flac' : 'mp3';
      } else if (res.url) {
        url = res.url;
        ext = res.type || 'mp3';
      }
    } else if (track.source === 'lx') {
      const lxRes = await lxApi.resolveMusicUrl({
        platform: track.lxPlatform || 'wy',
        quality: store.lxQuality,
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

    const filename = `${track.artist} - ${track.title}.${ext}`;
    const savedPath = await downloadAudioFile(url, filename, taskId);
    store.upsertDownloadTask({
      id: taskId,
      track: { ...track, localPath: savedPath, format: ext.toUpperCase() },
      status: 'done',
      progress: 100,
      format: ext.toUpperCase(),
      savedPath,
      createdAt: Date.now(),
    });
    store.showToast(`下载完成：${track.title}`);
  } catch (err: any) {
    const msg = err?.message || '下载失败';
    store.upsertDownloadTask({
      id: taskId,
      track,
      status: 'error',
      error: msg,
      createdAt: Date.now(),
    });
    store.showToast(msg);
  }
}

export async function cacheTracksOffline(
  tracks: Track[],
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal
): Promise<{ total: number; cached: number; skipped: number }> {
  const store = usePlayerStore.getState();
  const targets = tracks.filter((t) => t.source !== 'local' && t.source !== 'apple');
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
        } else if (track.source === 'qq' && track.rawId) {
          const res = await qqApi.songUrl(track.rawId, store.lxQuality === 'flac' ? 'flac' : '320k');
          if (res.url) {
            url = res.url;
            levelTag = res.quality || '320k';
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
