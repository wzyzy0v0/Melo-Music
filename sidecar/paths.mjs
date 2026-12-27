import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';

const LOCAL_APP_DATA =
  process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

/** Canonical Melo data directory (single source of truth for all sidecar modules) */
export const MELO_DATA_DIR = path.join(LOCAL_APP_DATA, 'Melo');
export const AUDIO_CACHE_DIR = path.join(MELO_DATA_DIR, 'audio-cache');
export const LYRICS_CACHE_DIR = path.join(MELO_DATA_DIR, 'lyrics-cache');
export const CACHE_CONFIG_PATH = path.join(MELO_DATA_DIR, 'cache-config.json');
export const STEM_CACHE_DIR = path.join(MELO_DATA_DIR, 'stems-cache');
export const LX_SOURCES_DIR = path.join(MELO_DATA_DIR, 'lx_sources');

/** Legacy directories from pre-rename versions (newest first so newer files take precedence) */
const LEGACY_DATA_DIRS = [
  path.join(LOCAL_APP_DATA, 'MeloSidecar'),
  path.join(LOCAL_APP_DATA, 'AuraMusic'),
  path.join(os.homedir(), '.aura-music', 'AuraMusic'),
];

const SENSITIVE_ENV_KEYS = [
  'MELO_VAULT_KEY',
  'MELO_SIDECAR_TOKEN',
  'AURA_SIDECAR_TOKEN',
];

let initialized = false;

export function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * Build a sanitized environment object for child processes (uv, python, fpcalc, LX worker).
 * Strips all Melo secret keys & sidecar tokens so untrusted code cannot read them.
 */
export function getSanitizedChildEnv(extra = {}) {
  const clean = { ...process.env };
  for (const key of SENSITIVE_ENV_KEYS) {
    delete clean[key];
  }
  return { ...clean, ...extra };
}

function isNonEmptyFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return false;
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size === 0) return false;
    const content = fs.readFileSync(filePath, 'utf8').trim();
    if (!content || content === '{}' || content === '[]') return false;
    return true;
  } catch {
    return false;
  }
}

function migrateSecretFileAndRemoveLegacy(src, dst) {
  try {
    if (!fs.existsSync(src)) return;
    const dstHasValid = isNonEmptyFile(dst);
    if (!dstHasValid && isNonEmptyFile(src)) {
      ensureDir(path.dirname(dst));
      fs.copyFileSync(src, dst);
    }
    // Remove legacy plaintext file once target holds valid data (or legacy itself is empty)
    if (isNonEmptyFile(dst) || !isNonEmptyFile(src)) {
      try {
        fs.unlinkSync(src);
      } catch (err) {
        console.warn(`[Melo Migration] Failed to delete legacy file ${src}:`, err?.message);
      }
    }
  } catch (err) {
    console.warn(`[Melo Migration] Failed migrating ${src}:`, err?.message);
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
      } else if (ent.isFile() && !fs.existsSync(dstPath)) {
        fs.copyFileSync(srcPath, dstPath);
      }
    }
  } catch {
    // Non-fatal migration error
  }
}

/**
 * Restrict data directory ACL while preserving SYSTEM & Administrators
 * so Windows services/installers/backups are never broken.
 * Runs asynchronously once per user/machine and persists a marker file
 * so subsequent cold starts never block on scanning thousands of cache files.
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
  const markerPath = path.join(dir, '.acl-hardened-v1');
  try {
    if (fs.existsSync(markerPath) && fs.readFileSync(markerPath, 'utf8').trim() === username) {
      return;
    }
  } catch {}
  execFile(
    'icacls',
    [
      dir,
      '/inheritance:r',
      '/grant:r',
      `${username}:(OI)(CI)F`,
      '*S-1-5-18:(OI)(CI)F', // SYSTEM
      '*S-1-5-32-544:(OI)(CI)F', // Administrators
    ],
    { windowsHide: true, timeout: 10000, env: getSanitizedChildEnv() },
    (err) => {
      if (err) {
        console.warn('[Melo Security] Failed to tighten data directory ACL:', err?.message || err);
        return;
      }
      try {
        fs.writeFileSync(markerPath, username, 'utf8');
      } catch {}
    }
  );
}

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
      migrateSecretFileAndRemoveLegacy(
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
