import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import type {
  BackdropMode,
  CloudServerInfo,
  LxSourceInfo,
  LyricBundle,
  NeteaseProfile,
  PlaylistSummary,
  SmtcStatus,
  Track,
} from '../types/music';

export const SIDECAR_BASE = 'http://127.0.0.1:41920';

export const isTauri = () =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

let cachedSidecarToken: string | null = null;
let tokenPromise: Promise<string> | null = null;

export async function initSidecarToken(forceRefresh = false): Promise<string> {
  if (!forceRefresh && cachedSidecarToken !== null) return cachedSidecarToken;
  if (!isTauri()) {
    cachedSidecarToken = '';
    return '';
  }
  if (forceRefresh) {
    cachedSidecarToken = null;
    tokenPromise = null;
  }
  if (!tokenPromise) {
    tokenPromise = invoke<string>('get_sidecar_token')
      .then((t) => {
        cachedSidecarToken = (t || '').trim();
        return cachedSidecarToken;
      })
      .catch(() => {
        cachedSidecarToken = null;
        tokenPromise = null;
        return '';
      });
  }
  return tokenPromise;
}

export function stripSidecarToken(url?: string | null): string {
  if (!url || !url.includes('token=')) return url || '';
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete('token');
    return parsed.toString();
  } catch {
    return url.replace(/([?&])token=[^&]*(&?)/g, (_m, p1, p2) => (p2 ? p1 : '')).replace(/[?&]$/, '');
  }
}

export async function getTermsAcceptedVersionNative(): Promise<string | null> {
  if (!isTauri()) return null;
  return invoke<string | null>('get_terms_accepted_version').catch(() => null);
}

export async function saveTermsAcceptedVersionNative(version: string): Promise<void> {
  if (!isTauri()) return;
  await invoke('save_terms_accepted_version', { version }).catch(() => {});
}

export function getCachedSidecarToken(): string {
  return cachedSidecarToken || '';
}

export function withSidecarToken(url: string): string {
  const token = cachedSidecarToken;
  if (!token || !url || !url.startsWith(SIDECAR_BASE)) return url;
  if (/[?&]token=/.test(url)) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}token=${encodeURIComponent(token)}`;
}

export function toAssetUrl(filePath?: string | null): string {
  if (!filePath) return '';
  if (filePath.startsWith('http://') || filePath.startsWith('https://') || filePath.startsWith('data:')) {
    return filePath;
  }
  return isTauri() ? convertFileSrc(filePath) : filePath;
}

/** Stream local audio files over local HTTP with full 206 Range + CORS support (avoids asset.localhost freeze) */
export function toLocalAudioStreamUrl(filePath?: string | null): string {
  if (!filePath) return '';
  if (/^https?:\/\//i.test(filePath)) return withSidecarToken(filePath);
  return withSidecarToken(`${SIDECAR_BASE}/api/local-audio?path=${encodeURIComponent(filePath)}`);
}

async function sidecarFetch<T>(
  path: string,
  init?: RequestInit,
  attempt = 0
): Promise<T> {
  const token = await initSidecarToken(attempt > 0);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers['X-Melo-Token'] = token;
  }
  let res: Response;
  try {
    res = await fetch(`${SIDECAR_BASE}${path}`, {
      ...init,
      headers,
    });
  } catch (err) {
    if (attempt < 2) {
      await new Promise((r) => window.setTimeout(r, attempt === 0 ? 220 : 550));
      return sidecarFetch<T>(path, init, attempt + 1);
    }
    const raw = err instanceof Error ? err.message : String(err || '');
    if (/failed to fetch|networkerror|load failed/i.test(raw)) {
      throw new Error('本地音乐服务连接中断，请稍后重试');
    }
    throw err;
  }
  if (res.status === 403 && attempt === 0 && isTauri()) {
    return sidecarFetch<T>(path, init, 1);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `本地服务请求失败: HTTP ${res.status}`);
  }
  return data as T;
}

/* ==================== Rust Native Tauri Commands ==================== */

export interface SidecarRuntimeStatus {
  running: boolean;
  mode: 'bundled' | 'system' | 'external' | 'error';
  nodePath: string;
  scriptPath: string;
  logPath: string;
  error?: string | null;
}

export async function getSidecarStatus(): Promise<SidecarRuntimeStatus | null> {
  if (!isTauri()) return null;
  try {
    return await invoke<SidecarRuntimeStatus>('get_sidecar_status');
  } catch {
    return null;
  }
}

export async function checkSidecarHealth(): Promise<boolean> {
  try {
    const res = await sidecarFetch<{ ok: boolean }>('/api/health');
    return Boolean(res.ok);
  } catch {
    return false;
  }
}

// Register local folders with the sidecar fail-closed allowlist for
// /api/local-audio. Awaited by callers so playback right after a scan or
// app start does not race registration and 403.
export async function registerLocalDirs(directories: string[]): Promise<void> {
  if (!isTauri() || directories.length === 0) return;
  try {
    await sidecarFetch('/api/local-dirs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dirs: directories }),
    });
  } catch {}
}

export async function scanLocalMusicDirs(directories: string[]): Promise<Track[]> {
  if (!isTauri()) return [];
  const raw = await invoke<
    Array<{
      id: string;
      path: string;
      title: string;
      artist: string;
      album: string;
      durationMs: number;
      format: string;
      bitrateKbps?: number;
      sampleRateHz?: number;
      bitDepth?: number;
      lossless: boolean;
      coverPath?: string;
      cueStartMs?: number;
      cueEndMs?: number;
      cueSheetPath?: string;
    }>
  >('scan_local_music', { directories });

  await registerLocalDirs(directories);

  return raw.map((item) => ({
    id: item.id,
    source: 'local',
    title: item.title,
    artist: item.artist,
    album: item.album,
    durationMs: item.durationMs,
    localPath: item.path,
    localCoverPath: item.coverPath,
    coverUrl: item.coverPath ? toAssetUrl(item.coverPath) : '',
    format: item.format,
    bitrateKbps: item.bitrateKbps,
    sampleRateHz: item.sampleRateHz,
    bitDepth: item.bitDepth,
    lossless: item.lossless,
    cueStartMs: item.cueStartMs,
    cueEndMs: item.cueEndMs,
    cueSheetPath: item.cueSheetPath,
  }));
}

export interface WasapiExclusiveProbe {
  supported: boolean;
  deviceName: string;
  sampleRateHz: number;
  bitDepth: number;
  message: string;
}

export async function probeWasapiExclusive(
  deviceId?: string,
  sampleRateHz?: number,
  bitDepth?: number
): Promise<WasapiExclusiveProbe> {
  if (!isTauri()) {
    return {
      supported: false,
      deviceName: '浏览器环境',
      sampleRateHz: 44100,
      bitDepth: 16,
      message: '仅桌面版支持硬件直通检测',
    };
  }
  return invoke<WasapiExclusiveProbe>('probe_wasapi_exclusive', {
    deviceId: deviceId || null,
    sampleRateHz: sampleRateHz || null,
    bitDepth: bitDepth || null,
  });
}

export async function openWindowsSoundSettings(): Promise<void> {
  if (!isTauri()) return;
  await invoke<void>('open_windows_sound_settings');
}

export async function getLocalLyrics(audioPath: string): Promise<string | null> {
  if (!isTauri()) return null;
  return invoke<string | null>('get_local_lyrics', { audioPath });
}

export async function writeLocalTrackTags(payload: {
  audioPath: string;
  title?: string;
  artist?: string;
  album?: string;
  coverSource?: string;
}): Promise<Track> {
  if (!isTauri()) throw new Error('仅桌面端支持写入音频标签');
  const item = await invoke<{
    id: string;
    path: string;
    title: string;
    artist: string;
    album: string;
    durationMs: number;
    format: string;
    bitrateKbps?: number;
    sampleRateHz?: number;
    bitDepth?: number;
    lossless: boolean;
    coverPath?: string;
  }>('write_local_track_tags', payload);

  return {
    id: item.id,
    source: 'local',
    title: item.title,
    artist: item.artist,
    album: item.album,
    durationMs: item.durationMs,
    localPath: item.path,
    localCoverPath: item.coverPath,
    coverUrl: item.coverPath ? `${toAssetUrl(item.coverPath)}?t=${Date.now()}` : '',
    format: item.format,
    bitrateKbps: item.bitrateKbps,
    sampleRateHz: item.sampleRateHz,
    bitDepth: item.bitDepth,
    lossless: item.lossless,
  };
}

export interface DownloadAudioMetadata {
  title?: string;
  artist?: string;
  album?: string;
  coverUrl?: string;
  trackNumber?: number;
  lyrics?: string;
  embedMetadata?: boolean;
}

export async function downloadAudioFile(
  url: string,
  filename: string,
  taskId?: string,
  options?: {
    subfolder?: string;
    skipExisting?: boolean;
    metadata?: DownloadAudioMetadata;
  }
): Promise<string> {
  if (!isTauri()) throw new Error('仅桌面端支持下载到本地');
  return invoke<string>('download_audio_file', {
    url,
    filename,
    taskId: taskId || null,
    subfolder: options?.subfolder || null,
    skipExisting: options?.skipExisting ?? false,
    metadata: options?.metadata || null,
  });
}

export async function setDownloadDir(dir: string): Promise<string> {
  if (!isTauri()) throw new Error('仅桌面端支持更改下载目录');
  return invoke<string>('set_download_dir', { dir });
}

export async function cancelAudioDownload(taskId: string): Promise<boolean> {
  if (!isTauri()) return false;
  return invoke<boolean>('cancel_audio_download', { taskId });
}

export async function saveDownloadedLyrics(
  audioPath: string,
  lrcContent: string
): Promise<string> {
  if (!isTauri()) throw new Error('仅桌面端支持保存歌词');
  return invoke<string>('save_downloaded_lyrics', { audioPath, lrcContent });
}

export async function revealInExplorer(path: string): Promise<void> {
  if (!isTauri()) return;
  await invoke('reveal_in_explorer', { path });
}

export function updateTaskbarThumbnailState(payload: {
  title: string;
  artist: string;
  isPlaying: boolean;
  isLiked: boolean;
  hasTrack: boolean;
}): void {
  if (!isTauri()) return;
  invoke('update_taskbar_thumbnail_state', payload).catch(() => {});
}

export interface FlowPalette {
  base: string;
  orbs: [string, string, string, string];
  accent: string;
  glassTint: string;
  uiAccentLight?: string;
  uiAccentDark?: string;
  isAchromatic?: boolean;
}

export async function getFlowPalette(): Promise<FlowPalette | null> {
  if (!isTauri()) return null;
  try {
    return await invoke<FlowPalette>('get_flow_palette');
  } catch {
    return null;
  }
}

export async function openDownloadFolder(): Promise<string> {
  if (!isTauri()) return '';
  return invoke<string>('open_download_folder');
}

export async function getCacheInfo(): Promise<{
  cacheBytes: number;
  cacheFiles: number;
  downloadDir: string;
}> {
  if (!isTauri()) {
    return { cacheBytes: 0, cacheFiles: 0, downloadDir: 'Music/MeloMusic' };
  }
  return invoke('get_cache_info');
}

export async function clearCoverCache(): Promise<void> {
  if (!isTauri()) return;
  await invoke('clear_cover_cache');
}

export async function pruneCoverCache(maxBytes: number): Promise<void> {
  if (!isTauri()) return;
  await invoke('prune_cover_cache', { maxBytes: Math.max(0, Math.floor(maxBytes)) });
}

export interface NativeAudioOutputDevice {
  id: string;
  name: string;
  isDefault: boolean;
}

export async function listNativeAudioOutputDevices(): Promise<NativeAudioOutputDevice[]> {
  if (!isTauri()) return [];
  try {
    return await invoke<NativeAudioOutputDevice[]>('list_audio_output_devices');
  } catch {
    return [];
  }
}

export async function setNativeAudioOutputDevice(deviceId: string): Promise<void> {
  if (!isTauri()) return;
  await invoke('set_audio_output_device', { deviceId });
}

export async function setMiniModeWindow(enabled: boolean): Promise<void> {
  if (!isTauri()) return;
  await invoke('set_mini_mode', { enabled });
}

export async function setGlobalHotkeysNative(
  enabled: boolean,
  bindings: Array<{ action: string; shortcut: string }>
): Promise<{ registered: string[]; failed: string[] }> {
  if (!isTauri()) return { registered: [], failed: [] };
  return invoke('set_global_hotkeys', { enabled, bindings });
}

export async function moveFileToTrash(path: string): Promise<void> {
  if (!isTauri()) throw new Error('仅桌面端支持移入回收站');
  await invoke('move_file_to_trash', { path });
}

export async function writeTextFileNative(path: string, content: string): Promise<void> {
  if (!isTauri()) throw new Error('仅桌面端支持写入文件');
  await invoke('write_text_file', { path, content });
}

export async function writeTextFileInDirNative(
  dir: string,
  filename: string,
  content: string
): Promise<string> {
  if (!isTauri()) throw new Error('仅桌面端支持写入文件');
  return invoke<string>('write_text_file_in_dir', { dir, filename, content });
}

export async function readTextFileNative(path: string): Promise<string> {
  if (!isTauri()) throw new Error('仅桌面端支持读取文件');
  return invoke<string>('read_text_file', { path });
}

export async function pickTextFileForReadNative(
  title?: string,
  extensions?: string[]
): Promise<string | null> {
  if (!isTauri()) return null;
  return invoke<string | null>('pick_text_file_for_read', {
    title: title || null,
    extensions: extensions || null,
  });
}

export async function pickTextFileForWriteNative(
  title?: string,
  defaultName?: string,
  extensions?: string[]
): Promise<string | null> {
  if (!isTauri()) return null;
  return invoke<string | null>('pick_text_file_for_write', {
    title: title || null,
    defaultName: defaultName || null,
    extensions: extensions || null,
  });
}

export async function pickDirForExportNative(title?: string): Promise<string | null> {
  if (!isTauri()) return null;
  return invoke<string | null>('pick_dir_for_export', { title: title || null });
}

export async function pickCoverImageFileNative(): Promise<string | null> {
  if (!isTauri()) return null;
  return invoke<string | null>('pick_cover_image_file');
}

export async function downloadAndVerifyInstallerNative(
  url: string,
  filename: string,
  expectedSha256: string
): Promise<string> {
  if (!isTauri()) throw new Error('仅桌面端支持安装校验');
  return invoke<string>('download_and_verify_installer', {
    url,
    filename,
    expectedSha256,
  });
}

export async function syncSmtcMetadata(payload: {
  title: string;
  artist: string;
  album: string;
  coverUrl?: string;
  localCoverPath?: string;
  durationMs?: number;
  positionMs?: number;
  isPlaying: boolean;
}) {
  if (!isTauri()) return;
  try {
    await invoke('smtc_update_metadata', { metadata: payload });
  } catch (err) {
    console.warn('[SMTC] metadata sync failed:', err);
  }
}

export async function syncSmtcPlayback(
  isPlaying: boolean,
  positionMs: number,
  durationMs: number
) {
  if (!isTauri()) return;
  try {
    await invoke('smtc_update_playback', {
      isPlaying,
      positionMs: Math.floor(positionMs),
      durationMs: Math.floor(durationMs),
    });
  } catch {}
}

export async function clearSmtc() {
  if (!isTauri()) return;
  try {
    await invoke('smtc_clear');
  } catch {}
}

export async function getSmtcStatus(): Promise<SmtcStatus> {
  if (!isTauri()) {
    return { enabled: false, lastCoverBytes: 0, lastCoverSource: 'Browser Preview' };
  }
  return invoke<SmtcStatus>('smtc_get_status');
}

export interface SystemThemeColors {
  accent: string;
  accentLight1: string;
  accentLight2: string;
  accentLight3: string;
  accentDark1: string;
  accentDark2: string;
  accentDark3: string;
  isDark: boolean;
  r: number;
  g: number;
  b: number;
}

export async function getSystemTheme(): Promise<SystemThemeColors | null> {
  if (!isTauri()) return null;
  try {
    return await invoke<SystemThemeColors>('get_system_theme');
  } catch {
    return null;
  }
}

export async function setWindowBackdrop(mode: BackdropMode, dark: boolean) {
  if (!isTauri()) return;
  try {
    await invoke('set_window_backdrop', { mode, dark });
  } catch {}
}

export interface SyncLyricWordPayload {
  text: string;
  startMs: number;
  endMs: number;
}

export interface SyncLyricLinePayload {
  startMs: number;
  endMs: number;
  text: string;
  translation: string;
  roman: string;
  words: SyncLyricWordPayload[];
}

export type DesktopLyricsMode =
  | 'taskbar'
  | 'floating'
  | 'dock-top'
  | 'dock-bottom'
  | 'dock-left'
  | 'dock-right'
  | 'wallpaper';

export interface DesktopLyricsConfig {
  // Window
  enabled: boolean;
  mode: DesktopLyricsMode;
  taskbarAlign: 'auto' | 'left' | 'center' | 'right';
  taskbarOffsetX: number;
  taskbarWidth: number;
  dockHeight: number;
  alwaysOnTop: boolean;
  locked: boolean;
  showHoverControls: boolean;
  adaptToEnvironment: boolean;
  autoHideWhenPaused: boolean;
  autoHideDelayMs: number;
  edgeFeatheringEnabled: boolean;
  edgeFeatheringLeft: number;
  edgeFeatheringTop: number;
  edgeFeatheringRight: number;
  edgeFeatheringBottom: number;
  fps: 30 | 60 | 120;
  globalHotkeys: boolean;
  floatingX?: number | null;
  floatingY?: number | null;

  // Layout
  showAlbumArt: boolean;
  albumArtRadius: number;
  albumArtShadow: boolean;
  subLineMode: 'auto' | 'translation' | 'roman' | 'next' | 'none';
  textAlign: 'auto' | 'left' | 'center' | 'right';
  autoWrap: boolean;
  lineSpacing: number;
  playingLineAnchor: number;

  // Lyrics Style
  fontFamily: string;
  fontSize: number;
  subFontSize: number;
  fontWeight: number;
  playedOpacity: number;
  unplayedOpacity: number;
  subOpacity: number;
  colorMode: 'adaptive-gray' | 'accent' | 'chameleon' | 'white' | 'dark' | 'custom';
  customPlayedColor: string;
  customUnplayedColor: string;
  strokeWidth: number;
  strokeColor: string;

  // Lyrics Effect
  wordByWordMode: 'auto' | 'always' | 'never';
  blurInactiveLines: boolean;
  fadeInactiveLines: boolean;
  glowEffect: boolean;
  glowScope: 'long-syllable' | 'all';
  glowLongSyllableMs: number;
  glowAmount: number;
  shadowEffect: boolean;
  shadowAmount: number;
  scaleEffect: boolean;
  scaleAmount: number;
  floatAnimation: boolean;
  floatAmount: number;
  scrollEasing: 'spring' | 'sine' | 'cubic';
  scrollDurationMs: number;
  gapDotsEnabled: boolean;
  gapDotsMinMs: number;

  // Background Layers
  bgPureEnabled: boolean;
  bgPureOpacity: number;
  bgPureColor: string;
  bgCoverEnabled: boolean;
  bgCoverOpacity: number;
  bgCoverBlur: number;
  bgFluidEnabled: boolean;
  bgFluidOpacity: number;
  bgFluidSpeed: number;
  bgSpectrumEnabled: boolean;
  bgSpectrumStyle: 'bar' | 'curve';
  bgSpectrumOpacity: number;
  bgAmbient: 'none' | 'snow' | 'rain' | 'fog';

  // Timing
  lyricOffsetMs: number;
}

export async function setDesktopLyricsAccent(r: number, g: number, b: number) {
  if (!isTauri()) return;
  try {
    await invoke('set_desktop_lyrics_accent', { r, g, b });
  } catch {}
}

export async function setDesktopLyricsCover(width: number, height: number, bgra: number[]) {
  if (!isTauri()) return;
  try {
    await invoke('set_desktop_lyrics_cover', { width, height, bgra });
  } catch {}
}

export async function setExternalSmtcEnabled(enabled: boolean) {
  if (!isTauri()) return;
  try {
    await invoke('set_external_smtc_enabled', { enabled });
  } catch {}
}

export async function setDiscordRpcConfig(enabled: boolean, clientId?: string) {
  if (!isTauri()) return;
  try {
    await invoke('set_discord_rpc_config', { enabled, clientId: clientId || null });
  } catch {}
}

export async function updateDiscordRpcActivity(payload: {
  title: string;
  artist: string;
  album: string;
  isPlaying: boolean;
  remainingSec: number;
}) {
  if (!isTauri()) return;
  try {
    await invoke('update_discord_rpc_activity', payload);
  } catch {}
}

export async function syncDesktopLyricsConfig(config: DesktopLyricsConfig) {
  if (!isTauri()) return;
  try {
    await invoke('set_desktop_lyrics_config', { config });
  } catch (err) {
    console.error('[DesktopLyrics] sync config failed:', err);
  }
}

export async function syncDesktopLyricsTimeline(
  fallbackTitle: string,
  fallbackSub: string,
  lines: SyncLyricLinePayload[]
) {
  if (!isTauri()) return;
  try {
    await invoke('set_desktop_lyrics_timeline', { fallbackTitle, fallbackSub, lines });
  } catch {}
}

export async function syncDesktopLyricsClock(positionMs: number, isPlaying: boolean) {
  if (!isTauri()) return;
  try {
    await invoke('sync_desktop_lyrics_clock', {
      positionMs: Math.max(0, Math.floor(positionMs)),
      isPlaying,
    });
  } catch {}
}

export async function syncDesktopLyricsLine(text: string, translation: string) {
  if (!isTauri()) return;
  try {
    await invoke('update_desktop_lyrics_line', { text, translation });
  } catch {}
}

export async function setCloseToTray(enabled: boolean) {
  if (!isTauri()) return;
  try {
    await invoke('set_close_to_tray', { enabled });
  } catch {}
}

export async function quitApp() {
  if (!isTauri()) return;
  try {
    await invoke('quit_app');
  } catch {}
}

/* ==================== NetEase Cloud Music API ==================== */

export interface SongCommentItem {
  id: string;
  content: string;
  time: number;
  timeStr: string;
  likedCount: number;
  user: {
    nickname: string;
    avatarUrl: string;
    vipType: number;
  };
  beReplied?: {
    user: string;
    content: string;
  };
}

export interface SongCommentsResponse {
  songId: string;
  total: number;
  more: boolean;
  hotComments: SongCommentItem[];
  comments: SongCommentItem[];
}

export interface SongWikiCreator {
  role: string;
  id?: string;
  name: string;
  avatarUrl?: string;
  signature?: string;
}

export interface SongWikiPlaylist {
  id: string;
  name: string;
  coverUrl: string;
  playCount: number;
  trackCount: number;
  creator?: string;
}

export interface SongWikiResponse {
  songId: string;
  title: string;
  artist: string;
  album: string;
  albumId: string;
  publishTime: number;
  company: string;
  albumDesc: string;
  redCount?: number;
  redCountDesc?: string;
  bpm?: number;
  language?: string;
  genres?: string[];
  moodTags?: string[];
  maxQualityLabel?: string;
  availableTiers?: string[];
  creators?: SongWikiCreator[];
  awards?: string[];
  similarSongs?: Track[];
  relatedPlaylists?: SongWikiPlaylist[];
  tags: Array<{ label: string; value: string }>;
  blocks: Array<{ title: string; items: string[] }>;
}

type SongUrlResult = {
  url: string | null;
  level: string | null;
  bitrate: number;
  type: string;
  isTrial: boolean;
};

type LxUrlResult = { ok: boolean; url: string; quality: string; sourceName: string };

const URL_CACHE_TTL_MS = 8 * 60 * 1000;
const LX_URL_CACHE_TTL_MS = 90 * 1000;
const URL_CACHE_MAX = 80;
const neteaseSongUrlCache = new Map<string, { ts: number; data: SongUrlResult }>();
const neteaseSongUrlInflight = new Map<string, Promise<SongUrlResult>>();
const lxUrlCache = new Map<string, { ts: number; data: LxUrlResult }>();
const lxUrlInflight = new Map<string, Promise<LxUrlResult>>();

export function invalidateSongUrlCache(id: string, level?: string) {
  if (level) {
    neteaseSongUrlCache.delete(`${id}:${level}`);
    return;
  }
  const prefix = `${id}:`;
  for (const key of Array.from(neteaseSongUrlCache.keys())) {
    if (key.startsWith(prefix)) neteaseSongUrlCache.delete(key);
  }
}

export function invalidateLxUrlCache() {
  lxUrlCache.clear();
}

function setBoundedCache<T>(map: Map<string, { ts: number; data: T }>, key: string, data: T) {
  if (map.has(key)) map.delete(key);
  map.set(key, { ts: Date.now(), data });
  if (map.size > URL_CACHE_MAX) {
    const oldest = map.keys().next().value;
    if (oldest) map.delete(oldest);
  }
}

export const neteaseApi = {
  getAccount: () =>
    sidecarFetch<{ loggedIn: boolean; profile: NeteaseProfile | null }>('/api/netease/account'),
  createQr: () =>
    sidecarFetch<{ key: string; qrurl: string; qrimg: string }>('/api/netease/login/qr/create', {
      method: 'POST',
    }),
  checkQr: (key: string) =>
    sidecarFetch<{ code: number; message: string; nickname?: string; avatarUrl?: string }>(
      `/api/netease/login/qr/check?key=${encodeURIComponent(key)}`
    ),
  loginCookie: (cookie: string) =>
    sidecarFetch<{ ok: boolean; profile: NeteaseProfile | null }>('/api/netease/login/cookie', {
      method: 'POST',
      body: JSON.stringify({ cookie }),
    }),
  logout: () => sidecarFetch<{ ok: boolean }>('/api/netease/logout', { method: 'POST' }),
  recommendSongs: () => sidecarFetch<{ songs: Track[] }>('/api/netease/recommend/songs'),
  recommendPlaylists: async (): Promise<PlaylistSummary[]> => {
    const res = await sidecarFetch<{ playlists: Array<Omit<PlaylistSummary, 'source'>> }>(
      '/api/netease/recommend/playlists?limit=18'
    );
    return (res.playlists || []).map((p) => ({ ...p, source: 'netease' }));
  },
  homeFeed: async (seedId?: string) => {
    const res = await sidecarFetch<{
      dailySongs: Track[];
      fmSongs: Track[];
      simiSongs: Track[];
      styleCard: { tagId: string; tagName: string; title: string; songs: Track[] } | null;
      radarPlaylist: Omit<PlaylistSummary, 'source'> | null;
      playlists: Array<Omit<PlaylistSummary, 'source'>>;
    }>(`/api/netease/home/feed${seedId ? `?seedId=${encodeURIComponent(seedId)}` : ''}`);
    return {
      dailySongs: res.dailySongs || [],
      fmSongs: res.fmSongs || [],
      simiSongs: res.simiSongs || [],
      styleCard: res.styleCard || null,
      radarPlaylist: res.radarPlaylist ? { ...res.radarPlaylist, source: 'netease' as const } : null,
      playlists: (res.playlists || []).map((p) => ({ ...p, source: 'netease' as const })),
    };
  },
  userPlaylists: async (uid: number): Promise<PlaylistSummary[]> => {
    const res = await sidecarFetch<{ playlists: Array<Omit<PlaylistSummary, 'source'>> }>(
      `/api/netease/user/playlists?uid=${uid}`
    );
    return (res.playlists || []).map((p) => ({ ...p, source: 'netease' }));
  },
  playlistTracks: (id: string) =>
    sidecarFetch<{ playlist: PlaylistSummary | null; songs: Track[] }>(
      `/api/netease/playlist/tracks?id=${encodeURIComponent(id)}`
    ),
  search: (keywords: string, limit = 30) =>
    sidecarFetch<{ songs: Track[]; total: number }>(
      `/api/netease/search?keywords=${encodeURIComponent(keywords)}&limit=${limit}`
    ),
  songUrl: (id: string, level = 'exhigh', fresh = false): Promise<SongUrlResult> => {
    const key = `${id}:${level}`;
    if (!fresh) {
      const cached = neteaseSongUrlCache.get(key);
      if (cached && Date.now() - cached.ts < URL_CACHE_TTL_MS) {
        return Promise.resolve(cached.data);
      }
      const existing = neteaseSongUrlInflight.get(key);
      if (existing) return existing;
    } else {
      neteaseSongUrlCache.delete(key);
    }
    const qs = `id=${encodeURIComponent(id)}&level=${encodeURIComponent(level)}${fresh ? '&fresh=1' : ''}`;
    const req = sidecarFetch<SongUrlResult>(`/api/netease/song/url?${qs}`)
      .then((res) => {
        if (res.url && !res.isTrial) {
          setBoundedCache(neteaseSongUrlCache, key, res);
        }
        return res;
      })
      .finally(() => {
        if (!fresh) neteaseSongUrlInflight.delete(key);
      });
    if (!fresh) neteaseSongUrlInflight.set(key, req);
    return req;
  },
  songQualities: (id: string) =>
    sidecarFetch<{
      qualities: Array<{
        id: string;
        label: string;
        tag: string;
        tier: 'master' | 'hires' | 'sq' | 'hq' | 'std';
        desc: string;
      }>;
    }>(`/api/netease/song/qualities?id=${encodeURIComponent(id)}`),
  lyric: (id: string) =>
    sidecarFetch<LyricBundle>(`/api/netease/lyric?id=${encodeURIComponent(id)}`),
  artistDetail: (params: { id?: string; name?: string }) => {
    const qs = new URLSearchParams();
    if (params.id) qs.set('id', params.id);
    if (params.name) qs.set('name', params.name);
    return sidecarFetch<{
      artist: {
        id: string;
        name: string;
        avatarUrl: string;
        bannerUrl?: string;
        alias?: string[];
        identities?: string[];
        briefDesc: string;
        introduction?: Array<{ title: string; text: string }>;
        musicSize: number;
        albumSize: number;
      };
      songs: Track[];
      albums: Array<{
        id: string;
        name: string;
        coverUrl: string;
        publishTime: number;
        size: number;
        type?: string;
        subType?: string;
        artistName: string;
      }>;
      similarArtists?: Array<{
        id: string;
        name: string;
        avatarUrl: string;
        albumSize: number;
        musicSize: number;
      }>;
    }>(`/api/netease/artist/detail?${qs.toString()}`);
  },
  albumDetail: (params: { id?: string; name?: string }) => {
    const qs = new URLSearchParams();
    if (params.id) qs.set('id', params.id);
    if (params.name) qs.set('name', params.name);
    return sidecarFetch<{
      album: {
        id: string;
        name: string;
        coverUrl: string;
        artistName: string;
        artistId?: string;
        artistAvatar?: string;
        publishTime: number;
        company: string;
        subType?: string;
        description: string;
        commentCount?: number;
      };
      songs: Track[];
      moreAlbums?: Array<{
        id: string;
        name: string;
        coverUrl: string;
        publishTime: number;
        size: number;
        type?: string;
        subType?: string;
        artistName: string;
      }>;
    }>(`/api/netease/album/detail?${qs.toString()}`);
  },
  resourceComments: (params: {
    type: 'album' | 'playlist';
    id: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    qs.set('type', params.type);
    qs.set('id', params.id);
    qs.set('limit', String(params.limit ?? 20));
    qs.set('offset', String(params.offset ?? 0));
    return sidecarFetch<{
      total: number;
      more: boolean;
      hotComments: SongCommentItem[];
      comments: SongCommentItem[];
    }>(`/api/netease/resource/comments?${qs.toString()}`);
  },
  userRecord: (params?: { uid?: number; type?: 0 | 1 }) => {
    const qs = new URLSearchParams();
    if (params?.uid) qs.set('uid', String(params.uid));
    qs.set('type', String(params?.type ?? 1));
    return sidecarFetch<{
      loggedIn: boolean;
      uid?: string;
      type: 0 | 1;
      items: Array<{ playCount: number; score: number; track: Track }>;
    }>(`/api/netease/user/record?${qs.toString()}`);
  },
  songComments: (params: { id?: string; keyword?: string; limit?: number; offset?: number }) => {
    const qs = new URLSearchParams();
    if (params.id) qs.set('id', params.id);
    if (params.keyword) qs.set('keyword', params.keyword);
    qs.set('limit', String(params.limit ?? 20));
    qs.set('offset', String(params.offset ?? 0));
    return sidecarFetch<SongCommentsResponse>(`/api/netease/song/comments?${qs.toString()}`);
  },
  songWiki: (params: { id?: string; keyword?: string }) => {
    const qs = new URLSearchParams();
    if (params.id) qs.set('id', params.id);
    if (params.keyword) qs.set('keyword', params.keyword);
    return sidecarFetch<SongWikiResponse>(`/api/netease/song/wiki?${qs.toString()}`);
  },
  toplists: async (): Promise<PlaylistSummary[]> => {
    const res = await sidecarFetch<{ playlists: Array<Omit<PlaylistSummary, 'source'>> }>(
      '/api/netease/toplists'
    );
    return (res.playlists || []).map((p) => ({ ...p, source: 'netease' }));
  },
  personalFm: (batches = 1) =>
    sidecarFetch<{ songs: Track[] }>(`/api/netease/personal_fm?batches=${batches}`),
  cloud: (limit = 200, offset = 0) =>
    sidecarFetch<{ songs: Track[]; count: number; size?: string; maxSize?: string }>(
      `/api/netease/cloud?limit=${limit}&offset=${offset}`
    ),
  likeList: (uid: number) =>
    sidecarFetch<{ ids: string[] }>(`/api/netease/likelist?uid=${uid}`),
  likeSong: (id: string, like: boolean) =>
    sidecarFetch<{ ok: boolean }>('/api/netease/like', {
      method: 'POST',
      body: JSON.stringify({ id, like }),
    }),
  addToPlaylist: (pid: string, trackId: string, op: 'add' | 'del' = 'add') =>
    sidecarFetch<{ ok: boolean; message?: string }>('/api/netease/playlist/add', {
      method: 'POST',
      body: JSON.stringify({ pid, trackId, op }),
    }),
  scrobble: (payload: {
    id: string;
    sourceId?: string;
    time: number;
    end?: 'playend' | 'ui';
  }) =>
    sidecarFetch<{ ok: boolean; skipped?: boolean; code?: number; error?: string }>(
      '/api/netease/scrobble',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  heartbeat: (params: { id?: string; pid?: string; keyword?: string }) => {
    const qs = new URLSearchParams();
    if (params.id) qs.set('id', params.id);
    if (params.pid) qs.set('pid', params.pid);
    if (params.keyword) qs.set('keyword', params.keyword);
    return sidecarFetch<{ tracks: Track[] }>(`/api/netease/heartbeat?${qs.toString()}`);
  },
};

/* ==================== LX Custom Source API ==================== */

export const lxApi = {
  listSources: () =>
    sidecarFetch<{ activeId: string | null; sources: LxSourceInfo[] }>('/api/lx/sources'),
  importScript: (payload: { script?: string; url?: string; filename?: string }) =>
    sidecarFetch<{ ok: boolean; source: LxSourceInfo; activeId: string | null; sources: LxSourceInfo[] }>(
      '/api/lx/import',
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  setActive: (id: string | null) =>
    sidecarFetch<{ ok: boolean; activeId: string | null; sources: LxSourceInfo[] }>('/api/lx/active', {
      method: 'POST',
      body: JSON.stringify({ id }),
    }),
  removeSource: (id: string) =>
    sidecarFetch<{ ok: boolean; activeId: string | null; sources: LxSourceInfo[] }>(
      `/api/lx/sources/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),
  exportSource: (id: string) =>
    sidecarFetch<{
      ok: boolean;
      id: string;
      name: string;
      version: string;
      filename: string;
      script: string;
    }>(`/api/lx/sources/${encodeURIComponent(id)}/export`),
  exportAllSources: () =>
    sidecarFetch<{
      ok: boolean;
      sources: Array<{
        id: string;
        name: string;
        version: string;
        filename: string;
        script: string;
      }>;
    }>('/api/lx/export-all'),
  reinitSource: (id: string) =>
    sidecarFetch<{ ok: boolean; source: LxSourceInfo; activeId: string | null; sources: LxSourceInfo[] }>(
      `/api/lx/reinit/${encodeURIComponent(id)}`,
      { method: 'POST' }
    ),
  probeSources: (sourceId?: string) =>
    sidecarFetch<{
      ok: boolean;
      results: Array<{
        id: string;
        name: string;
        reachable: boolean;
        latencyMs: number;
        platform: string;
        quality: string;
        reason: string;
        verifiedQualities?: Array<{
          quality: string;
          ok: boolean;
          format: string;
          sizeMB: number;
          latencyMs: number;
          fakeLossless?: boolean;
          reason?: string;
        }>;
      }>;
    }>('/api/lx/probe', {
      method: 'POST',
      body: JSON.stringify(sourceId ? { sourceId } : {}),
    }),
  resolveMusicUrl: (payload: {
    sourceId?: string;
    platform?: string;
    quality?: string;
    musicInfo: Record<string, unknown>;
  }): Promise<LxUrlResult> => {
    const infoId = String(payload.musicInfo.songmid || payload.musicInfo.id || '');
    const key = infoId
      ? `${payload.sourceId || 'active'}:${payload.platform || 'wy'}:${payload.quality || ''}:${infoId}`
      : '';
    if (key) {
      const cached = lxUrlCache.get(key);
      if (cached && Date.now() - cached.ts < LX_URL_CACHE_TTL_MS) {
        return Promise.resolve(cached.data);
      }
      const existing = lxUrlInflight.get(key);
      if (existing) return existing;
    }
    const req = sidecarFetch<LxUrlResult>('/api/lx/music-url', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
      .then((res) => {
        if (key && res.ok && res.url) {
          setBoundedCache(lxUrlCache, key, res);
        }
        return res;
      })
      .finally(() => {
        if (key) lxUrlInflight.delete(key);
      });
    if (key) lxUrlInflight.set(key, req);
    return req;
  },
  search: (keywords: string, platform: 'tx' | 'kw' | 'kg' = 'tx', limit = 30) =>
    sidecarFetch<{ songs: Track[] }>(
      `/api/lx/search?keywords=${encodeURIComponent(keywords)}&platform=${platform}&limit=${limit}`
    ),
};

/* ==================== QQ Music Lyrics API ==================== */

export const qqLyricsApi = {
  search: (keywords: string, limit = 30) =>
    sidecarFetch<{ songs: Track[] }>(
      `/api/qq/search?keywords=${encodeURIComponent(keywords)}&limit=${limit}`
    ),
  lyric: (mid: string) =>
    sidecarFetch<LyricBundle>(`/api/qq/lyric?mid=${encodeURIComponent(mid)}`),
};

/* ==================== Extra Lyrics (LRCLIB / Kugou) & Last.fm ==================== */

export const extraLyricsApi = {
  getCached: (key: string) =>
    sidecarFetch<{
      hit: boolean;
      lines?: unknown[];
      label?: string;
      savedAt?: number;
      meta?: {
        source?: string;
        platform?: string;
        rawId?: string;
        matchMode?: 'direct' | 'fallback' | 'manual';
        matchScore?: number;
      };
    }>(`/api/lyrics/cache?key=${encodeURIComponent(key)}`),
  saveCached: (
    key: string,
    lines: unknown[],
    label: string,
    meta?: {
      source?: string;
      platform?: string;
      rawId?: string;
      matchMode?: 'direct' | 'fallback' | 'manual';
      matchScore?: number;
    }
  ) =>
    sidecarFetch<{ ok: boolean }>('/api/lyrics/cache', {
      method: 'POST',
      body: JSON.stringify({ key, lines, label, meta }),
    }),
  deleteCached: (key: string) =>
    sidecarFetch<{ ok: boolean }>(`/api/lyrics/cache?key=${encodeURIComponent(key)}`, {
      method: 'DELETE',
    }),
  ttml: (platform: 'ncm' | 'qq', id: string) => {
    const qs = new URLSearchParams({ platform, id });
    return sidecarFetch<{ ttml: string; mirror?: string }>(
      `/api/lyrics/ttml?${qs.toString()}`
    );
  },
  lrclib: (params: { title: string; artist?: string; album?: string; duration?: number }) => {
    const qs = new URLSearchParams({ title: params.title });
    if (params.artist) qs.set('artist', params.artist);
    if (params.album) qs.set('album', params.album);
    if (params.duration) qs.set('duration', String(Math.round(params.duration)));
    return sidecarFetch<{
      lrc: string;
      item?: { id: string; title: string; artist: string; album: string; synced: boolean; lrc: string } | null;
      candidates: Array<{
        id: string;
        title: string;
        artist: string;
        album: string;
        synced: boolean;
        lrc: string;
      }>;
    }>(`/api/lyrics/lrclib?${qs.toString()}`);
  },
  kugou: (title: string, artist = '', durationMs = 0) => {
    const qs = new URLSearchParams({ title, artist });
    if (durationMs > 10000) qs.set('durationMs', String(Math.round(durationMs)));
    return sidecarFetch<{
      lrc: string;
      item?: { id: string; title: string; artist: string; durationMs?: number; lrc: string } | null;
    }>(`/api/lyrics/kugou?${qs.toString()}`);
  },
};

export interface AudioCacheStats {
  ok: boolean;
  maxBytes: number;
  audioCacheEnabled: boolean;
  audioBytes: number;
  audioFiles: number;
  audioCacheDir: string;
}

export const cacheApi = {
  stats: () => sidecarFetch<AudioCacheStats>('/api/cache/stats'),
  setConfig: (payload: { maxBytes?: number; audioCacheEnabled?: boolean }) =>
    sidecarFetch<AudioCacheStats>('/api/cache/config', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  clearAudioCache: () =>
    sidecarFetch<{ ok: boolean }>('/api/cache/clear', { method: 'POST' }),
  hasAudioCache: (key: string) =>
    sidecarFetch<{ cached: boolean }>(`/api/cache/has?key=${encodeURIComponent(key)}`),
  checkKeys: (keys: string[]) =>
    sidecarFetch<{ ok: boolean; cachedKeys: string[] }>('/api/cache/check', {
      method: 'POST',
      body: JSON.stringify({ keys }),
    }),
  prefetch: (cacheKey: string, url: string) =>
    sidecarFetch<{ ok: boolean; cached: boolean }>('/api/cache/prefetch', {
      method: 'POST',
      body: JSON.stringify({ cacheKey, url }),
    }),
};

/* ==================== Private Cloud (WebDAV / Navidrome / Subsonic) ==================== */

export const cloudLibraryApi = {
  listServers: () => sidecarFetch<{ servers: CloudServerInfo[] }>('/api/cloud/servers'),
  saveServer: (payload: {
    id?: string;
    name: string;
    type: 'subsonic' | 'webdav';
    url: string;
    username?: string;
    password?: string;
    rootPath?: string;
  }) =>
    sidecarFetch<{ ok: boolean; server: CloudServerInfo; servers: CloudServerInfo[] }>(
      '/api/cloud/servers',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  deleteServer: (id: string) =>
    sidecarFetch<{ ok: boolean; servers: CloudServerInfo[] }>(
      `/api/cloud/servers/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),
  testConnection: (payload: {
    serverId?: string;
    type?: 'subsonic' | 'webdav';
    url?: string;
    username?: string;
    password?: string;
    rootPath?: string;
  }) =>
    sidecarFetch<{ ok: boolean; message?: string; error?: string }>('/api/cloud/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  browse: (serverId: string, relPath = '', q = '') => {
    const qs = new URLSearchParams({ serverId });
    if (relPath) qs.set('path', relPath);
    if (q) qs.set('q', q);
    return sidecarFetch<{
      type: 'webdav' | 'subsonic';
      dirs: Array<{ name: string; path: string }>;
      tracks: Track[];
      currentPath: string;
    }>(`/api/cloud/browse?${qs.toString()}`);
  },
};

export const lastFmApi = {
  scrobble: (payload: {
    apiKey: string;
    apiSecret: string;
    sessionKey: string;
    artist: string;
    track: string;
    album?: string;
    method?: 'track.scrobble' | 'track.updateNowPlaying';
  }) =>
    sidecarFetch<{ ok: boolean; error?: string }>('/api/lastfm/scrobble', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};

/* ==================== Cross-Platform Playlist Import ==================== */

export interface ImportedPlaylistResult {
  platform: string;
  platformLabel: string;
  sourcePlaylistId: string;
  sourceUrl?: string;
  name: string;
  coverUrl: string;
  description: string;
  tracks: Track[];
}

export const playlistImportApi = {
  importPlaylist: (input: string, name?: string) =>
    sidecarFetch<ImportedPlaylistResult>('/api/playlist/import', {
      method: 'POST',
      body: JSON.stringify({ input, name }),
    }),
};

/* ==================== Automix AI Stem Separation (Demucs) ==================== */

export interface AutomixAiStatus {
  ready: boolean;
  hasDemucs?: boolean;
  hasBeatThis?: boolean;
  engine: string;
  model: string;
  pythonFound: boolean;
  pythonVersion: string;
  uvReady?: boolean;
  ffmpegFound: boolean;
  cacheCount: number;
  cacheBytes: number;
  installing: boolean;
  progress?: number;
  stage: string;
  lastLog: string;
  error: string;
}

export interface AutomixStemResult {
  ok: boolean;
  ready?: boolean;
  key?: string;
  offsetSec?: number;
  bpm?: number;
  beats?: number[];
  downbeats?: number[];
  beatEngine?: string;
  vocalsUrl?: string;
  drumsUrl?: string;
  bassUrl?: string;
  otherUrl?: string;
  error?: string;
}

export const automixAiApi = {
  status: () => sidecarFetch<AutomixAiStatus>('/api/automix/ai-status'),
  setup: () => sidecarFetch<{ ok: boolean; installing: boolean }>('/api/automix/ai-setup', { method: 'POST' }),
  clearCache: () => sidecarFetch<{ ok: boolean }>('/api/automix/clear-cache', { method: 'POST' }),
  requestStems: (payload: {
    trackId: string;
    audioUrl?: string;
    localPath?: string;
    mode: 'intro' | 'outro';
    durationSec?: number;
  }) =>
    sidecarFetch<AutomixStemResult>('/api/automix/stems', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};

/* ==================== Mobile LAN Remote, AI Playlist & Fingerprint ==================== */

export const remoteApi = {
  status: () =>
    sidecarFetch<{ ok: boolean; enabled: boolean; port: number; pin: string; url: string }>(
      '/api/remote/status'
    ),
  toggle: (enabled: boolean) =>
    sidecarFetch<{ ok: boolean; enabled: boolean; port: number; pin: string; url: string }>(
      '/api/remote/toggle',
      { method: 'POST', body: JSON.stringify({ enabled }) }
    ),
  sync: (state: {
    title: string;
    artist: string;
    album: string;
    coverUrl: string;
    isPlaying: boolean;
    currentTimeMs: number;
    durationMs: number;
    volume: number;
    lyricLine: string;
    lyricTrans?: string;
    prevLyric?: string;
    nextLyric?: string;
    isLiked?: boolean;
    playMode?: string;
    qualityLabel?: string;
    accentHex?: string;
    queue?: Array<{ index: number; title: string; artist: string; active: boolean }>;
  }) =>
    sidecarFetch<{ ok: boolean; commands: Array<{ action: string; value?: unknown }> }>(
      '/api/remote/sync',
      { method: 'POST', body: JSON.stringify(state) }
    ),
};

export const aiPlaylistApi = {
  build: (payload: {
    provider?: string;
    baseUrl: string;
    apiKey: string;
    model: string;
    prompt: string;
    limit?: number;
    catalog: Array<{ id: string; title: string; artist: string; album: string }>;
  }) =>
    sidecarFetch<{ ok: boolean; name: string; trackIds: string[]; error?: string }>(
      '/api/ai/build-playlist',
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  test: (payload: { provider?: string; baseUrl: string; apiKey: string; model: string }) =>
    sidecarFetch<{ ok: boolean; reply?: string; error?: string }>('/api/ai/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};

export const fingerprintApi = {
  identify: (localPath: string) =>
    sidecarFetch<{
      ok: boolean;
      fpcalcMissing?: boolean;
      title?: string;
      artist?: string;
      album?: string;
      error?: string;
    }>('/api/fingerprint/identify', {
      method: 'POST',
      body: JSON.stringify({ localPath }),
    }),
};
