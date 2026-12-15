import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';

const LOCAL_APP_DATA =
  process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

/** Canonical Melo data directory (single source of truth for all sidecar modules) */
export const MELO_DATA_DIR = path.join(LOCAL_APP_DATA, 'Melo');
export const AUDIO_CACHE_DIR = path.join(MELO_DATA_DIR, 'audio-cache');
export const CACHE_CONFIG_PATH = path.join(MELO_DATA_DIR, 'cache-config.json');
export const STEM_CACHE_DIR = path.join(MELO_DATA_DIR, 'stems-cache');
export const LX_SOURCES_DIR = path.join(MELO_DATA_DIR, 'lx_sources');

/** Legacy directories from pre-rename versions */
const LEGACY_DATA_DIRS = [
  path.join(LOCAL_APP_DATA, 'AuraMusic'),
  path.join(os.homedir(), '.aura-music', 'AuraMusic'),
  path.join(LOCAL_APP_DATA, 'MeloSidecar'),
];

let initialized = false;

export function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function copyFileIfMissing(src, dst) {
  try {
    if (!fs.existsSync(src) || fs.existsSync(dst)) return;
    ensureDir(path.dirname(dst));
    fs.copyFileSync(src, dst);
  } catch {
    // Non-fatal migration error
  }
}

function copyDirRecursiveIfMissing(srcDir, dstDir) {
  try {
    if (!fs.existsSync(srcDir)) return;
    ensureDir(dstDir);
    for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
      const srcPath = path.join(srcDir, ent.name);
      const dstPath = path.join(dstDir, ent.name);
      if (ent.isDirectory()) {
        copyDirRecursiveIfMissing(srcPath, dstPath);
      } else if (ent.isFile()) {
        copyFileIfMissing(srcPath, dstPath);
      }
    }
  } catch {
    // Non-fatal migration error
  }
}

/**
 * Restrict data directory ACL to current user on Windows (non-blocking).
 * Prevents other local user accounts on the same machine from reading credentials.
 */
function tightenDirectoryPermissions(dir) {
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(dir, 0o700);
    } catch {}
    return;
  }
  const username = process.env.USERNAME || os.userInfo().username;
  if (!username) return;
  try {
    execFile(
      'icacls',
      [dir, '/inheritance:r', '/grant:r', `${username}:(OI)(CI)F`],
      { windowsHide: true, timeout: 5000 },
      () => {
        // Best-effort hardening; ignore errors on restricted shells
      }
    );
  } catch {
    // Ignore
  }
}

/**
 * Initialize canonical Melo data directory, migrate legacy AuraMusic / MeloSidecar files
 * without losing user logins or imported LX sources, and tighten ACLs.
 */
export function initDataDir() {
  if (initialized) return MELO_DATA_DIR;
  initialized = true;
  ensureDir(MELO_DATA_DIR);

  const migrationFiles = [
    'netease_session.json',
    'qq-cookie.json',
    'apple_music_config.json',
    'cloud-servers.json',
  ];

  for (const legacyDir of LEGACY_DATA_DIRS) {
    if (!fs.existsSync(legacyDir)) continue;
    for (const fileName of migrationFiles) {
      copyFileIfMissing(
        path.join(legacyDir, fileName),
        path.join(MELO_DATA_DIR, fileName)
      );
    }
    copyDirRecursiveIfMissing(
      path.join(legacyDir, 'lx_sources'),
      LX_SOURCES_DIR
    );
  }

  tightenDirectoryPermissions(MELO_DATA_DIR);
  return MELO_DATA_DIR;
}

export function getSidecarToken() {
  return String(process.env.MELO_SIDECAR_TOKEN || '').trim();
}

export function appendSidecarToken(url) {
  const token = getSidecarToken();
  if (!token || !url) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}token=${encodeURIComponent(token)}`;
}
