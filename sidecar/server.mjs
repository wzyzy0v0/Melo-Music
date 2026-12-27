import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import {
  MELO_DATA_DIR,
  AUDIO_CACHE_DIR,
  CACHE_CONFIG_PATH,
  ensureDir,
  initDataDir,
} from './paths.mjs';
import {
  isOriginAllowed,
  applyCorsHeaders,
  sidecarAuthMiddleware,
  fetchSafeCoverImage,
  safeFetchRemote,
} from './security.mjs';
import { registerNeteaseRoutes } from './netease.mjs';
import { registerLxRoutes } from './lx-engine.mjs';
import { registerAppleRoutes } from './apple-bridge.mjs';
import { registerQqRoutes } from './qq.mjs';
import { registerExtraLyricsRoutes } from './lyrics-extra.mjs';
import { registerPlaylistImportRoutes } from './playlist-import.mjs';
import { registerAiStemRoutes } from './ai-stem.mjs';
import { registerCloudLibraryRoutes } from './cloud-library.mjs';
import { registerRemoteControlRoutes } from './remote-control.mjs';
import { registerExtrasRoutes } from './extras.mjs';

initDataDir();

const PORT = Number(process.env.MELO_SIDECAR_PORT || process.env.AURA_SIDECAR_PORT || 41920);
const app = express();

function resolveAppVersion() {
  if (typeof process.env.MELO_APP_VERSION === 'string' && process.env.MELO_APP_VERSION.trim()) {
    return process.env.MELO_APP_VERSION.trim();
  }
  try {
    const pkgPath = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg?.version) return String(pkg.version);
    }
  } catch {}
  return '1.1.0';
}
const APP_VERSION = resolveAppVersion();

const AUDIO_MIME_MAP = {
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.wma': 'audio/x-ms-wma',
  '.aiff': 'audio/aiff',
  '.alac': 'audio/mp4',
  '.wv': 'audio/wavpack',
  '.ape': 'audio/ape',
};

function readCacheConfig() {
  try {
    if (fs.existsSync(CACHE_CONFIG_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(CACHE_CONFIG_PATH, 'utf8'));
      const maxBytes = Number(parsed?.maxBytes);
      if (Number.isFinite(maxBytes) && maxBytes >= 0) {
        return {
          maxBytes,
          audioCacheEnabled: parsed?.audioCacheEnabled !== false,
        };
      }
    }
  } catch {}
  return { maxBytes: 2 * 1024 * 1024 * 1024, audioCacheEnabled: true }; // Default 2 GB
}

function writeCacheConfig(cfg) {
  ensureDir(MELO_DATA_DIR);
  const next = {
    maxBytes: Math.max(0, Number(cfg.maxBytes) || 0),
    audioCacheEnabled: cfg.audioCacheEnabled !== false,
  };
  fs.writeFileSync(CACHE_CONFIG_PATH, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function getAudioCacheStats() {
  let bytes = 0;
  let files = 0;
  if (fs.existsSync(AUDIO_CACHE_DIR)) {
    for (const ent of fs.readdirSync(AUDIO_CACHE_DIR, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('.audio')) continue;
      try {
        bytes += fs.statSync(path.join(AUDIO_CACHE_DIR, ent.name)).size;
        files++;
      } catch {}
    }
  }
  return { bytes, files };
}

function pruneAudioCache(maxBytesOverride) {
  const cfg = readCacheConfig();
  const limit = maxBytesOverride !== undefined ? maxBytesOverride : cfg.maxBytes;
  if (!limit || limit <= 0 || !fs.existsSync(AUDIO_CACHE_DIR)) return;
  // Reserve 70% of global cache limit for audio cache when stems/covers share budget
  const audioLimit = Math.max(128 * 1024 * 1024, Math.floor(limit * 0.7));
  const entries = [];
  let total = 0;
  for (const ent of fs.readdirSync(AUDIO_CACHE_DIR, { withFileTypes: true })) {
    if (!ent.isFile() || !ent.name.endsWith('.audio')) continue;
    const full = path.join(AUDIO_CACHE_DIR, ent.name);
    try {
      const st = fs.statSync(full);
      total += st.size;
      entries.push({ full, meta: full.replace(/\.audio$/, '.json'), size: st.size, mtime: st.mtimeMs });
    } catch {}
  }
  if (total <= audioLimit) return;
  entries.sort((a, b) => a.mtime - b.mtime); // oldest first
  for (const item of entries) {
    if (total <= audioLimit) break;
    try {
      fs.unlinkSync(item.full);
      if (fs.existsSync(item.meta)) fs.unlinkSync(item.meta);
      total -= item.size;
    } catch {}
  }
}

function streamFileWithRange(filePath, contentType, req, res) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return res.status(404).end();
  }
  if (!stat.isFile() || stat.size === 0) {
    return res.status(404).end();
  }
  const total = stat.size;
  applyCorsHeaders(req, res);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'no-store');

  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (!m) {
      res.setHeader('Content-Range', `bytes */${total}`);
      return res.status(416).end();
    }
    let start = m[1] ? parseInt(m[1], 10) : 0;
    let end = m[2] ? parseInt(m[2], 10) : total - 1;
    if (!m[1] && m[2]) {
      start = Math.max(0, total - parseInt(m[2], 10));
      end = total - 1;
    }
    if (start >= total || end >= total || start > end) {
      res.setHeader('Content-Range', `bytes */${total}`);
      return res.status(416).end();
    }
    const chunkSize = end - start + 1;
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
    res.setHeader('Content-Length', String(chunkSize));
    const stream = fs.createReadStream(filePath, { start, end, highWaterMark: 64 * 1024 });
    req.on('close', () => stream.destroy());
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
      else res.end();
    });
    stream.pipe(res);
  } else {
    res.status(200);
    res.setHeader('Content-Length', String(total));
    const stream = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
    req.on('close', () => stream.destroy());
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
      else res.end();
    });
    stream.pipe(res);
  }
}

const activeBgCaching = new Set();

function triggerBackgroundAudioCache(cacheKey, url) {
  if (!cacheKey || !url || activeBgCaching.has(cacheKey)) return;
  const cfg = readCacheConfig();
  if (!cfg.audioCacheEnabled) return;
  ensureDir(AUDIO_CACHE_DIR);
  const hash = crypto.createHash('sha1').update(cacheKey).digest('hex');
  const audioFile = path.join(AUDIO_CACHE_DIR, `${hash}.audio`);
  const metaFile = path.join(AUDIO_CACHE_DIR, `${hash}.json`);
  const partFile = path.join(AUDIO_CACHE_DIR, `${hash}.part`);
  if (fs.existsSync(audioFile)) return;

  activeBgCaching.add(cacheKey);
  (async () => {
    try {
      const { upstream } = await safeFetchRemote(url, {
        requireCoverHost: false,
        timeoutMs: 90000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
      });
      if (!upstream.ok || !upstream.body) return;
      const contentType = upstream.headers.get('content-type') || 'audio/mpeg';
      const contentLen = Number(upstream.headers.get('content-length') || '0');
      // Skip huge uncompressed streams > 120 MB
      if (contentLen > 120 * 1024 * 1024) return;

      const ws = fs.createWriteStream(partFile);
      const reader = upstream.body.getReader();
      let written = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          written += value.byteLength;
          if (written > 120 * 1024 * 1024) {
            reader.cancel().catch(() => {});
            ws.destroy();
            try { fs.unlinkSync(partFile); } catch {}
            return;
          }
          if (!ws.write(Buffer.from(value))) {
            await new Promise((r) => ws.once('drain', r));
          }
        }
        await new Promise((resolve, reject) => {
          ws.on('finish', resolve);
          ws.on('error', reject);
          ws.end();
        });
      } catch (err) {
        ws.destroy();
        try { fs.unlinkSync(partFile); } catch {}
        return;
      }

      // Verify full download when Content-Length is known
      if (written < 8192 || (contentLen > 0 && written < contentLen * 0.98)) {
        try { fs.unlinkSync(partFile); } catch {}
        return;
      }
      fs.renameSync(partFile, audioFile);
      fs.writeFileSync(
        metaFile,
        JSON.stringify({ contentType, size: written, key: cacheKey, cachedAt: Date.now() }),
        'utf8'
      );
      pruneAudioCache();
    } catch {
      try { if (fs.existsSync(partFile)) fs.unlinkSync(partFile); } catch {}
    } finally {
      activeBgCaching.delete(cacheKey);
    }
  })();
}

app.use(
  cors({
    origin(origin, callback) {
      if (isOriginAllowed(origin)) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Melo-Token', 'Range'],
    exposedHeaders: ['Content-Length', 'Content-Range', 'Accept-Ranges'],
  })
);
app.use(express.json({ limit: '10mb' }));
app.use(sidecarAuthMiddleware);

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'melo-sidecar', version: APP_VERSION });
});

app.get('/api/cache/stats', (_req, res) => {
  const cfg = readCacheConfig();
  const audio = getAudioCacheStats();
  res.json({
    ok: true,
    maxBytes: cfg.maxBytes,
    audioCacheEnabled: cfg.audioCacheEnabled,
    audioBytes: audio.bytes,
    audioFiles: audio.files,
    audioCacheDir: AUDIO_CACHE_DIR,
  });
});

app.post('/api/cache/config', (req, res) => {
  try {
    const next = writeCacheConfig({
      maxBytes: req.body?.maxBytes ?? readCacheConfig().maxBytes,
      audioCacheEnabled: req.body?.audioCacheEnabled ?? readCacheConfig().audioCacheEnabled,
    });
    pruneAudioCache(next.maxBytes);
    const audio = getAudioCacheStats();
    res.json({ ok: true, ...next, audioBytes: audio.bytes, audioFiles: audio.files });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || '更新缓存配置失败' });
  }
});

app.post('/api/cache/clear', (_req, res) => {
  try {
    if (fs.existsSync(AUDIO_CACHE_DIR)) {
      fs.rmSync(AUDIO_CACHE_DIR, { recursive: true, force: true });
      ensureDir(AUDIO_CACHE_DIR);
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || '清理音频缓存失败' });
  }
});

app.get('/api/cache/has', (req, res) => {
  const cacheKey = String(req.query.key || '').trim();
  if (!cacheKey) return res.json({ cached: false });
  const hash = crypto.createHash('sha1').update(cacheKey).digest('hex');
  const audioFile = path.join(AUDIO_CACHE_DIR, `${hash}.audio`);
  res.json({ cached: fs.existsSync(audioFile) });
});

app.post('/api/cache/check', (req, res) => {
  const keys = Array.isArray(req.body?.keys) ? req.body.keys.slice(0, 500) : [];
  const cachedKeys = [];
  for (const rawKey of keys) {
    const k = String(rawKey || '').trim();
    if (!k) continue;
    const hash = crypto.createHash('sha1').update(k).digest('hex');
    if (fs.existsSync(path.join(AUDIO_CACHE_DIR, `${hash}.audio`))) {
      cachedKeys.push(k);
    }
  }
  res.json({ ok: true, cachedKeys });
});

app.post('/api/cache/prefetch', (req, res) => {
  const cacheKey = String(req.body?.cacheKey || '').trim();
  const url = String(req.body?.url || '').trim();
  if (!cacheKey || !/^https?:\/\//i.test(url)) {
    return res.status(400).json({ ok: false, cached: false });
  }
  const hash = crypto.createHash('sha1').update(cacheKey).digest('hex');
  const audioFile = path.join(AUDIO_CACHE_DIR, `${hash}.audio`);
  if (fs.existsSync(audioFile)) {
    return res.json({ ok: true, cached: true });
  }
  triggerBackgroundAudioCache(cacheKey, url);
  res.json({ ok: true, cached: false });
});

// Fail-closed allowlist for /api/local-audio: only files under directories the
// client explicitly registered (local music folders, download dir) are served.
// Registration is additive so independent callers do not clear each other.
const ALLOWED_LOCAL_DIRS = new Set();
app.post('/api/local-dirs', (req, res) => {
  const dirs = Array.isArray(req.body?.dirs) ? req.body.dirs.slice(0, 64) : [];
  if (req.body?.replace) ALLOWED_LOCAL_DIRS.clear();
  for (const d of dirs) {
    try {
      const real = fs.realpathSync(path.resolve(String(d)));
      if (fs.statSync(real).isDirectory()) ALLOWED_LOCAL_DIRS.add(real);
    } catch {}
  }
  res.json({ ok: true, count: ALLOWED_LOCAL_DIRS.size });
});

app.get('/api/local-audio', (req, res) => {
  const rawPath = String(req.query.path || '').trim();
  if (!rawPath) return res.status(400).end();
  const resolved = path.resolve(rawPath);
  const ext = path.extname(resolved).toLowerCase();
  const mime = AUDIO_MIME_MAP[ext];
  if (!mime) return res.status(403).end();
  let realTarget;
  try { realTarget = fs.realpathSync(resolved); } catch { return res.status(404).end(); }
  const inAllowedDir = Array.from(ALLOWED_LOCAL_DIRS).some((base) => {
    const rel = path.relative(base, realTarget);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  });
  if (!inAllowedDir) return res.status(403).end();
  streamFileWithRange(realTarget, mime, req, res);
});

const COVER_CACHE_MAX_ENTRIES = 60;
const COVER_CACHE_MAX_BYTES = 18 * 1024 * 1024;
const COVER_CACHE_TTL_MS = 15 * 60 * 1000;
const coverMemoryCache = new Map();
let coverMemoryBytes = 0;

function getCachedCover(url) {
  const entry = coverMemoryCache.get(url);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    coverMemoryCache.delete(url);
    coverMemoryBytes = Math.max(0, coverMemoryBytes - entry.buffer.length);
    return null;
  }
  // Refresh LRU order
  coverMemoryCache.delete(url);
  coverMemoryCache.set(url, entry);
  return entry;
}

function setCachedCover(url, buffer, contentType) {
  if (!buffer || buffer.length === 0 || buffer.length > 4 * 1024 * 1024) return;
  const prev = coverMemoryCache.get(url);
  if (prev) {
    coverMemoryCache.delete(url);
    coverMemoryBytes = Math.max(0, coverMemoryBytes - prev.buffer.length);
  }
  while (
    (coverMemoryCache.size >= COVER_CACHE_MAX_ENTRIES ||
      coverMemoryBytes + buffer.length > COVER_CACHE_MAX_BYTES) &&
    coverMemoryCache.size > 0
  ) {
    const oldestKey = coverMemoryCache.keys().next().value;
    const oldest = coverMemoryCache.get(oldestKey);
    coverMemoryCache.delete(oldestKey);
    if (oldest) coverMemoryBytes = Math.max(0, coverMemoryBytes - oldest.buffer.length);
  }
  coverMemoryCache.set(url, {
    buffer,
    contentType: contentType || 'image/jpeg',
    expiresAt: Date.now() + COVER_CACHE_TTL_MS,
  });
  coverMemoryBytes += buffer.length;
}

app.get('/api/cover-proxy', async (req, res) => {
  const url = String(req.query.url || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    return res.status(400).end();
  }
  const cached = getCachedCover(url);
  if (cached) {
    applyCorsHeaders(req, res);
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.send(cached.buffer);
  }
  try {
    const result = await fetchSafeCoverImage(url);
    if (result.status !== 200 || !result.buffer) {
      return res.status(result.status || 502).end();
    }
    setCachedCover(url, result.buffer, result.contentType || 'image/jpeg');
    applyCorsHeaders(req, res);
    res.setHeader('Content-Type', result.contentType || 'image/jpeg');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(result.buffer);
  } catch (err) {
    const msg = String(err?.message || '');
    if (msg.includes('not allowed') || msg.includes('blocked') || msg.includes('Invalid') || msg.includes('Unsupported')) {
      return res.status(403).end();
    }
    res.status(502).end();
  }
});

app.get('/api/audio-proxy', async (req, res) => {
  const url = String(req.query.url || '').trim();
  const cacheKey = String(req.query.cacheKey || '').trim();

  // Serve directly from disk cache when hit (instant playback + offline resilience)
  if (cacheKey) {
    const hash = crypto.createHash('sha1').update(cacheKey).digest('hex');
    const audioFile = path.join(AUDIO_CACHE_DIR, `${hash}.audio`);
    const metaFile = path.join(AUDIO_CACHE_DIR, `${hash}.json`);
    if (fs.existsSync(audioFile)) {
      let ct = 'audio/mpeg';
      try {
        const now = new Date();
        fs.utimesSync(audioFile, now, now);
        if (fs.existsSync(metaFile)) {
          const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
          if (meta?.contentType) ct = meta.contentType;
        }
      } catch {}
      return streamFileWithRange(audioFile, ct, req, res);
    }
  }

  if (!/^https?:\/\//i.test(url)) {
    return res.status(400).end();
  }

  // Kick off background disk caching without blocking streaming playback
  if (cacheKey) {
    triggerBackgroundAudioCache(cacheKey, url);
  }

  try {
    const headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    };
    if (req.headers.range) {
      headers.Range = String(req.headers.range);
    }
    const { upstream } = await safeFetchRemote(url, {
      requireCoverHost: false,
      timeoutMs: 25000,
      headers,
    });
    applyCorsHeaders(req, res);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      const v = upstream.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    res.status(upstream.status);
    if (!upstream.body) return res.end();
    const reader = upstream.body.getReader();
    const pump = async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          res.end();
          break;
        }
        if (res.writableEnded || res.destroyed) {
          reader.cancel().catch(() => {});
          break;
        }
        if (!res.write(Buffer.from(value))) {
          await new Promise((r) => res.once('drain', r));
        }
      }
    };
    req.on('close', () => {
      reader.cancel().catch(() => {});
    });
    await pump();
  } catch (err) {
    const msg = String(err?.message || '');
    const status =
      msg.includes('blocked') || msg.includes('Invalid') || msg.includes('Unsupported') ? 403 : 502;
    if (!res.headersSent) res.status(status).end();
    else res.end();
  }
});

registerNeteaseRoutes(app);
registerLxRoutes(app);
registerAppleRoutes(app);
registerQqRoutes(app);
registerExtraLyricsRoutes(app);
registerPlaylistImportRoutes(app, PORT);
registerAiStemRoutes(app, PORT);
registerCloudLibraryRoutes(app, PORT);
registerRemoteControlRoutes(app);
registerExtrasRoutes(app);

app.listen(PORT, '127.0.0.1', () => {
  console.log(`[Melo Sidecar] listening on http://127.0.0.1:${PORT}`);
});
