import pkg from '../../package.json';

export const APP_VERSION: string = String((pkg as { version?: string }).version || '1.5.0');
export const UPDATE_REPO = 'wzyzy0v0/Melo-Music';
const DISMISSED_VER_KEY = 'melo_update_dismissed_ver';

export interface ReleaseUpdateInfo {
  hasUpdate: boolean;
  version: string;
  currentVersion: string;
  releaseUrl: string;
  downloadUrl?: string;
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
      releaseUrl: `https://github.com/${UPDATE_REPO}/releases`,
      notes: '',
    };
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const latestTag = String(data?.tag_name || '').trim();
  const releaseUrl = String(data?.html_url || `https://github.com/${UPDATE_REPO}/releases`);
  const assets: Array<{ name?: string; browser_download_url?: string }> = Array.isArray(data?.assets)
    ? data.assets
    : [];
  const exeAsset =
    assets.find((a) => /setup.*\.exe$/i.test(a?.name || '')) ||
    assets.find((a) => /\.exe$/i.test(a?.name || ''));
  const rawBody = String(data?.body || '').replace(/[#*`>]/g, '').trim();
  const notes = rawBody.length > 180 ? `${rawBody.slice(0, 180)}…` : rawBody;

  if (latestTag && compareSemver(latestTag, APP_VERSION) > 0) {
    return {
      hasUpdate: true,
      version: latestTag,
      currentVersion: APP_VERSION,
      releaseUrl,
      downloadUrl: exeAsset?.browser_download_url,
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
