import pkg from '../../package.json';
import { downloadAndVerifyInstallerNative } from './api';

export const APP_VERSION: string = String((pkg as { version?: string }).version || '1.5.0');
export const UPDATE_REPO = 'wzyzy0v0/Melo-Music';
export const DEFAULT_RELEASES_URL = `https://github.com/${UPDATE_REPO}/releases`;
const DISMISSED_VER_KEY = 'melo_update_dismissed_ver';

export interface ReleaseUpdateInfo {
  hasUpdate: boolean;
  version: string;
  currentVersion: string;
  releaseUrl: string;
  downloadUrl?: string;
  assetName?: string;
  expectedSha256?: string;
  checksumUrl?: string;
  notes: string;
}

export function compareSemver(a: string, b: string): number {
  const [coreA, preA = ''] = a.replace(/^v/i, '').split('-');
  const [coreB, preB = ''] = b.replace(/^v/i, '').split('-');
  const pa = coreA.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = coreB.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  if (!preA && preB) return 1;
  if (preA && !preB) return -1;
  return preA.localeCompare(preB, undefined, { numeric: true });
}

export function isTrustedReleaseUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.hostname.toLowerCase() !== 'github.com') return false;
    if (parsed.username || parsed.password || parsed.port) return false;
    const path = parsed.pathname;
    if (path.includes('..') || path.includes('\\')) return false;
    const expectedPrefix = `/${UPDATE_REPO}/releases`.toLowerCase();
    const lowerPath = path.toLowerCase();
    return lowerPath === expectedPrefix || lowerPath.startsWith(`${expectedPrefix}/`);
  } catch {
    return false;
  }
}

export function isTrustedDownloadUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.hostname.toLowerCase() !== 'github.com') return false;
    if (parsed.username || parsed.password || parsed.port) return false;
    const path = parsed.pathname;
    if (path.includes('..') || path.includes('\\')) return false;
    const expectedPrefix = `/${UPDATE_REPO}/releases/download/`.toLowerCase();
    return path.toLowerCase().startsWith(expectedPrefix);
  } catch {
    return false;
  }
}

export function isMatchingInstallerAsset(assetName: string, targetVersion: string): boolean {
  const trimmed = String(assetName || '').trim();
  if (!trimmed || /[/\\]/.test(trimmed)) return false;
  if (!/\.exe$/i.test(trimmed)) return false;
  const normalizedVer = String(targetVersion || '')
    .trim()
    .replace(/^v/i, '');
  if (!normalizedVer) return false;
  const lower = trimmed.toLowerCase();
  if (!lower.includes(normalizedVer.toLowerCase())) return false;
  return lower.includes('setup') || lower.startsWith('melo-');
}

export function parseSha256Sums(content: string, assetName: string): string | null {
  const target = String(assetName || '')
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    ?.toLowerCase();
  if (!target) return null;

  const lines = String(content || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (!match) continue;
    const hash = match[1].toLowerCase();
    const filePart = match[2]
      .trim()
      .replace(/^["']|["']$/g, '')
      .replace(/\\/g, '/')
      .split('/')
      .pop()
      ?.toLowerCase();
    if (filePart === target) {
      return hash;
    }
  }
  return null;
}

export function isUpdateVersionDismissed(ver: string): boolean {
  try {
    return localStorage.getItem(DISMISSED_VER_KEY) === ver;
  } catch {
    return false;
  }
}

export function dismissUpdateVersion(ver: string): void {
  try {
    localStorage.setItem(DISMISSED_VER_KEY, ver);
  } catch {}
}

export async function checkLatestRelease(): Promise<ReleaseUpdateInfo | null> {
  const res = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 404) {
    return {
      hasUpdate: false,
      version: `v${APP_VERSION}`,
      currentVersion: APP_VERSION,
      releaseUrl: DEFAULT_RELEASES_URL,
      notes: '',
    };
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const latestTag = String(data?.tag_name || '').trim();
  const candidateReleaseUrl = String(data?.html_url || DEFAULT_RELEASES_URL);
  const releaseUrl = isTrustedReleaseUrl(candidateReleaseUrl)
    ? candidateReleaseUrl
    : DEFAULT_RELEASES_URL;

  const assets: Array<{ name?: string; browser_download_url?: string }> = Array.isArray(data?.assets)
    ? data.assets
    : [];

  const validExeAssets = assets.filter(
    (a) =>
      typeof a?.name === 'string' &&
      typeof a?.browser_download_url === 'string' &&
      isMatchingInstallerAsset(a.name, latestTag) &&
      isTrustedDownloadUrl(a.browser_download_url)
  );
  const exeAsset =
    validExeAssets.find((a) => /setup.*\.exe$/i.test(a.name || '')) || validExeAssets[0];

  const checksumAsset = assets.find(
    (a) =>
      typeof a?.name === 'string' &&
      /^sha256sums\.txt$/i.test(a.name.trim()) &&
      typeof a?.browser_download_url === 'string' &&
      isTrustedDownloadUrl(a.browser_download_url)
  );

  const rawBody = String(data?.body || '').replace(/[#*`>]/g, '').trim();
  const notes = rawBody.length > 180 ? `${rawBody.slice(0, 180)}…` : rawBody;

  if (latestTag && compareSemver(latestTag, APP_VERSION) > 0) {
    let expectedSha256: string | undefined;
    if (exeAsset?.name && checksumAsset?.browser_download_url) {
      try {
        const sumRes = await fetch(checksumAsset.browser_download_url, {
          signal: AbortSignal.timeout(8000),
        });
        if (sumRes.ok) {
          const sumText = await sumRes.text();
          expectedSha256 = parseSha256Sums(sumText, exeAsset.name) || undefined;
        }
      } catch {
        expectedSha256 = undefined;
      }
    }

    return {
      hasUpdate: true,
      version: latestTag,
      currentVersion: APP_VERSION,
      releaseUrl,
      downloadUrl: exeAsset?.browser_download_url,
      assetName: exeAsset?.name,
      expectedSha256,
      checksumUrl: checksumAsset?.browser_download_url,
      notes,
    };
  }
  return {
    hasUpdate: false,
    version: latestTag || `v${APP_VERSION}`,
    currentVersion: APP_VERSION,
    releaseUrl,
    notes: '',
  };
}

export async function downloadVerifiedUpdate(info: ReleaseUpdateInfo): Promise<string> {
  if (!info.downloadUrl || !isTrustedDownloadUrl(info.downloadUrl)) {
    throw new Error('更新包下载链接未通过官方域名校验');
  }
  if (!info.assetName || !isMatchingInstallerAsset(info.assetName, info.version)) {
    throw new Error('安装包文件名与目标版本不匹配');
  }
  if (!info.expectedSha256 || !/^[a-f0-9]{64}$/i.test(info.expectedSha256)) {
    throw new Error('缺少官方 SHA256 校验值，已阻止直接下载，请前往 Release 页面手动核验');
  }
  return downloadAndVerifyInstallerNative(info.downloadUrl, info.assetName, info.expectedSha256);
}
