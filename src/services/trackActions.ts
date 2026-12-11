import {
  downloadAudioFile,
  lxApi,
  neteaseApi,
  revealInExplorer,
} from './api';
import { usePlayerStore } from '../store/playerStore';
import type { Track } from '../types/music';

export async function toggleLikeTrack(track: Track) {
  const store = usePlayerStore.getState();
  const nowLiked = store.toggleLikedLocalId(track.id);
  if (track.source === 'netease' && track.rawId && store.neteaseProfile) {
    try {
      await neteaseApi.likeSong(track.rawId, nowLiked);
      store.showToast(nowLiked ? `已收藏到网易云喜欢：${track.title}` : `已取消喜欢：${track.title}`);
      return;
    } catch {}
  }
  store.showToast(nowLiked ? `已收藏：${track.title}` : `已取消收藏：${track.title}`);
}

export async function downloadTrackToLocal(track: Track) {
  const store = usePlayerStore.getState();
  if (track.source === 'local' && track.localPath) {
    await revealInExplorer(track.localPath).catch(() => {});
    store.showToast('已在资源管理器中定位该本地文件');
    return;
  }

  store.showToast(`正在准备下载：${track.title}…`);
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
    const savedPath = await downloadAudioFile(url, filename);
    store.showToast(`已下载至：${savedPath}`);
  } catch (err: any) {
    store.showToast(err?.message || '下载失败');
  }
}
