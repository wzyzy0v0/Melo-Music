import { invoke } from '@tauri-apps/api/core';
import { isTauri, neteaseApi } from './api';
import { audioEngine } from './audioEngine';
import { rustAudioBridge } from './audio/rustAudioBridge';
import { usePlayerStore } from '../store/playerStore';
import type { CrossPlaylist, Track } from '../types/music';

export interface AiRadioScene {
  id: string;
  label: string;
  keywords: string[];
  preferredJump: number; // -1 smooth .. +1 jump
}

export const AI_RADIO_SCENES: AiRadioScene[] = [
  { id: 'late-night', label: '深夜专注', keywords: ['轻音乐', 'Lo-Fi', '钢琴', '纯音乐'], preferredJump: -0.7 },
  { id: 'morning', label: '晨间唤醒', keywords: ['清新', '民谣', 'R&B', '治愈'], preferredJump: -0.3 },
  { id: 'workout', label: '运动燃脂', keywords: ['节奏', '电音', '摇滚', '燃'], preferredJump: 0.45 },
  { id: 'cafe', label: '咖啡放松', keywords: ['爵士', 'Bossa Nova', 'Acoustic', '慵懒'], preferredJump: -0.6 },
  { id: 'drive', label: '公路兜风', keywords: ['City Pop', '独立流行', '复古', '电子'], preferredJump: 0.1 },
  { id: 'forgotten', label: '遗忘遗珠', keywords: ['经典', '怀旧'], preferredJump: 0.2 },
];

/**
 * 2.3 AI Atmosphere Radio:
 * Curates a queue from local library + NetEase search according to mood/scene,
 * then orders the queue smoothly using FlowRank.
 */
export async function launchAiAtmosphereRadio(
  sceneId: string,
  customMood?: string
): Promise<number> {
  const store = usePlayerStore.getState();
  const scene = AI_RADIO_SCENES.find((s) => s.id === sceneId) || AI_RADIO_SCENES[0];
  const moodQuery = customMood?.trim();
  const pool: Track[] = [];
  const seen = new Set<string>();

  const pushUnique = (t: Track) => {
    if (!t?.id || seen.has(t.id)) return;
    seen.add(t.id);
    pool.push(t);
  };

  // 1. Forgotten gems from local library & liked/recent with lowest playCount
  if (scene.id === 'forgotten' && store.localTracks.length > 0) {
    const counts = store.listeningStats?.tracks || {};
    const sorted = [...store.localTracks].sort(
      (a, b) => (counts[a.id]?.playCount || 0) - (counts[b.id]?.playCount || 0)
    );
    sorted.slice(0, 18).forEach(pushUnique);
  }

  // 2. Match local tracks by keyword if any
  const kwList = moodQuery ? [moodQuery] : scene.keywords;
  for (const t of store.localTracks) {
    const hay = `${t.title} ${t.artist} ${t.album}`.toLowerCase();
    if (kwList.some((k) => hay.includes(k.toLowerCase()))) {
      pushUnique(t);
      if (pool.length >= 16) break;
    }
  }

  // 3. Supplement from NetEase search if sidecar online
  if (store.sidecarOnline && pool.length < 18) {
    const q = moodQuery || scene.keywords[Math.floor(Math.random() * scene.keywords.length)];
    try {
      const res = await neteaseApi.search(q, 20);
      for (const s of res.songs || []) {
        pushUnique(s);
        if (pool.length >= 24) break;
      }
    } catch {
      // Fallback to local/recent pool
    }
  }

  // 4. Fallback to localTracks / recentTracks if still thin
  if (pool.length < 6) {
    [...store.localTracks, ...store.recentTracks].slice(0, 20).forEach(pushUnique);
  }

  if (pool.length === 0) {
    store.showToast('曲库暂无可编排的歌曲');
    return 0;
  }

  // Order smoothly with FlowRank starting from the first picked track
  const seed = pool[0];
  let finalQueue = pool;
  if (pool.length >= 3) {
    const scored = await rustAudioBridge.rankFlowCandidates({
      currentTrackId: seed.id,
      currentArtist: seed.artist,
      candidates: pool.slice(1).map((t) => ({ trackId: t.id, artist: t.artist })),
    });
    if (scored.length > 0) {
      const byId = new Map(pool.slice(1).map((t) => [t.id, t]));
      const ordered: Track[] = [seed];
      const list = scene.preferredJump > 0.35 ? [...scored].reverse() : scored;
      for (const item of list) {
        const hit = byId.get(item.trackId);
        if (hit) {
          ordered.push(hit);
          byId.delete(item.trackId);
        }
      }
      for (const rest of byId.values()) ordered.push(rest);
      finalQueue = ordered;
    }
  }

  await audioEngine.playTrack(finalQueue[0], finalQueue);
  store.showToast(`已开启「${moodQuery || scene.label}」电台（${finalQueue.length} 首）`);
  return finalQueue.length;
}

/**
 * 2.2 Batch Local Library Scraper:
 * Finds local tracks missing cover art or proper album metadata and matches them in batch.
 */
export async function batchScrapeLocalLibrary(
  onProgress?: (p: { done: number; total: number; matched: number }) => void
): Promise<{ total: number; matched: number }> {
  const store = usePlayerStore.getState();
  const targets = store.localTracks.filter(
    (t) =>
      t.source === 'local' &&
      (!t.coverUrl || !t.album || t.album === '本地音乐' || t.artist === '未知艺术家')
  );
  const total = targets.length;
  if (total === 0) {
    store.showToast('本地曲库元信息已完整，无需刮削');
    return { total: 0, matched: 0 };
  }

  let done = 0;
  let matched = 0;
  let cursor = 0;
  const concurrency = 2;

  const worker = async () => {
    while (cursor < targets.length) {
      const track = targets[cursor++];
      try {
        const cleanTitle = track.title.replace(/\.[^.]+$/, '').trim();
        const q =
          track.artist && track.artist !== '未知艺术家'
            ? `${cleanTitle} ${track.artist}`
            : cleanTitle;
        const res = await neteaseApi.search(q, 3);
        const best = res.songs?.[0];
        if (best && (best.coverUrl || best.album)) {
          usePlayerStore.getState().setLocalTrackMetaOverride(track.id, {
            title: best.title || track.title,
            artist:
              !track.artist || track.artist === '未知艺术家'
                ? best.artist || track.artist
                : track.artist,
            album: !track.album || track.album === '本地音乐' ? best.album || track.album : track.album,
            coverUrl: track.coverUrl || best.coverUrl,
          });
          matched++;
        }
      } catch {
        // continue remaining tracks
      } finally {
        done++;
        onProgress?.({ done, total, matched });
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, worker));
  usePlayerStore.getState().showToast(`刮削完成：成功补全 ${matched} / ${total} 首`);
  return { total, matched };
}

// ============================================================================
// 3.3 Cloud Sync (WebDAV / GitHub Gist)
// ============================================================================

export interface CloudSyncConfig {
  provider: 'webdav' | 'gist';
  webdavUrl: string;
  webdavUser: string;
  webdavPass: string;
  gistToken: string;
  gistId: string;
}

const CLOUD_SYNC_KEY = 'melo_cloud_sync_cfg_v1';

export function loadCloudSyncConfig(): CloudSyncConfig {
  try {
    const raw = localStorage.getItem(CLOUD_SYNC_KEY);
    if (raw) {
      return {
        provider: 'webdav',
        webdavUrl: '',
        webdavUser: '',
        webdavPass: '',
        gistToken: '',
        gistId: '',
        ...JSON.parse(raw),
      };
    }
  } catch {}
  return {
    provider: 'webdav',
    webdavUrl: '',
    webdavUser: '',
    webdavPass: '',
    gistToken: '',
    gistId: '',
  };
}

export function saveCloudSyncConfig(cfg: CloudSyncConfig): void {
  try {
    localStorage.setItem(CLOUD_SYNC_KEY, JSON.stringify(cfg));
  } catch {}
}

export async function pushCloudSync(cfg: CloudSyncConfig): Promise<{ gistId?: string }> {
  if (!isTauri()) throw new Error('仅桌面端支持云同步');
  const st = usePlayerStore.getState();
  const payload = JSON.stringify({
    schema: 'melo-sync-v1',
    updatedAt: Date.now(),
    localPlaylists: st.localPlaylists,
    likedTrackIds: st.likedTrackIds,
    smartShuffleDims: st.smartShuffleDims,
    listeningStats: {
      totalPlays: st.listeningStats.totalPlays,
      totalSec: st.listeningStats.totalSec,
      tracks: st.listeningStats.tracks,
      artists: st.listeningStats.artists,
    },
  });
  const res = await invoke<{ ok: boolean; gistId?: string }>('cloud_sync_push', {
    config: cfg,
    payloadJson: payload,
  });
  if (res.gistId && cfg.provider === 'gist' && res.gistId !== cfg.gistId) {
    saveCloudSyncConfig({ ...cfg, gistId: res.gistId });
  }
  return res;
}

export async function pullCloudSync(cfg: CloudSyncConfig): Promise<{ playlists: number; likes: number }> {
  if (!isTauri()) throw new Error('仅桌面端支持云同步');
  const raw = await invoke<string>('cloud_sync_pull', { config: cfg });
  const remote = JSON.parse(raw);
  const st = usePlayerStore.getState();

  // Merge cross playlists by id (union, keep newer)
  const plMap = new Map<string, CrossPlaylist>();
  for (const pl of st.localPlaylists) plMap.set(pl.id, pl);
  if (Array.isArray(remote?.localPlaylists)) {
    for (const rpl of remote.localPlaylists as CrossPlaylist[]) {
      if (!rpl?.id || !rpl?.name) continue;
      const cur = plMap.get(rpl.id);
      if (!cur || (rpl.updatedAt || 0) >= (cur.updatedAt || 0)) {
        plMap.set(rpl.id, rpl);
      }
    }
  }
  const mergedPlaylists = Array.from(plMap.values());

  // Merge likedTrackIds (union)
  const likedSet = new Set<string>(st.likedTrackIds);
  if (Array.isArray(remote?.likedTrackIds)) {
    for (const id of remote.likedTrackIds) {
      if (typeof id === 'string') likedSet.add(id);
    }
  }
  const mergedLikes = Array.from(likedSet);

  usePlayerStore.setState({
    localPlaylists: mergedPlaylists,
    likedTrackIds: mergedLikes,
  });
  if (remote?.smartShuffleDims) {
    st.setSmartShuffleDims(remote.smartShuffleDims);
  }
  return { playlists: mergedPlaylists.length, likes: mergedLikes.length };
}

// ============================================================================
// 3.2 Ambient Lighting (Yeelight LAN / OpenRGB SDK / Home Assistant Mi Home)
// ============================================================================

export interface AmbientLightingConfig {
  enabled: boolean;
  yeelightHost: string;
  openRgbHost: string;
  openRgbPort: number;
  haUrl: string;
  haToken: string;
  haEntityId: string;
  brightness: number; // 10..100
}

const LIGHTING_KEY = 'melo_ambient_lighting_v1';

export function loadAmbientLightingConfig(): AmbientLightingConfig {
  try {
    const raw = localStorage.getItem(LIGHTING_KEY);
    if (raw) {
      return {
        enabled: false,
        yeelightHost: '',
        openRgbHost: '',
        openRgbPort: 6742,
        haUrl: '',
        haToken: '',
        haEntityId: '',
        brightness: 75,
        ...JSON.parse(raw),
      };
    }
  } catch {}
  return {
    enabled: false,
    yeelightHost: '',
    openRgbHost: '',
    openRgbPort: 6742,
    haUrl: '',
    haToken: '',
    haEntityId: '',
    brightness: 75,
  };
}

export function saveAmbientLightingConfig(cfg: AmbientLightingConfig): void {
  try {
    localStorage.setItem(LIGHTING_KEY, JSON.stringify(cfg));
  } catch {}
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = parseInt(full.slice(0, 6), 16);
  if (Number.isNaN(num)) return [96, 165, 250];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

export async function pushAmbientLightingColor(
  cfg: AmbientLightingConfig,
  rgb: [number, number, number]
): Promise<string[]> {
  if (!isTauri()) return [];
  return invoke<string[]>('lighting_push_color', {
    config: cfg,
    r: rgb[0],
    g: rgb[1],
    b: rgb[2],
  });
}
