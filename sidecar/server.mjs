import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import { registerNeteaseRoutes } from './netease.mjs';
import { registerLxRoutes } from './lx-engine.mjs';
import { registerAppleRoutes } from './apple-bridge.mjs';
import { registerQqRoutes } from './qq.mjs';
import { registerExtraLyricsRoutes } from './lyrics-extra.mjs';
import { registerPlaylistImportRoutes } from './playlist-import.mjs';
import { registerAiStemRoutes } from './ai-stem.mjs';
import { registerCloudLibraryRoutes } from './cloud-library.mjs';

const PORT = Number(process.env.AURA_SIDECAR_PORT || 41920);
const app = express();

const MELO_DATA_DIR = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
  'Melo'
);
const AUDIO_CACHE_DIR = path.join(MELO_DATA_DIR, 'audio-cache');
const CACHE_CONFIG_PATH = path.join(MELO_DATA_DIR, 'cache-config.json');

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

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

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
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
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
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 90000);
      const upstream = await fetch(url, {
        signal: controller.signal,
        redirect: 'follow',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
      });
      clearTimeout(timer);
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
    origin: true,
    credentials: true,
  })
);
app.use(express.json({ limit: '10mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'aura-music-sidecar', version: '1.1.0' });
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

app.get('/api/local-audio', (req, res) => {
  const rawPath = String(req.query.path || '').trim();
  if (!rawPath) return res.status(400).end();
  const resolved = path.resolve(rawPath);
  const ext = path.extname(resolved).toLowerCase();
  const mime = AUDIO_MIME_MAP[ext];
  if (!mime) return res.status(403).end();
  streamFileWithRange(resolved, mime, req, res);
});

app.get('/api/cover-proxy', async (req, res) => {
  const url = String(req.query.url || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    return res.status(400).end();
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const upstream = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
    });
    clearTimeout(timer);
    if (!upstream.ok) return res.status(upstream.status).end();
    const ct = upstream.headers.get('content-type') || 'image/jpeg';
    if (!ct.startsWith('image/')) return res.status(415).end();
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.setHeader('Content-Type', ct);
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.send(buf);
  } catch {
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
    const upstream = await fetch(url, { headers, redirect: 'follow' });
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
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
  } catch {
    if (!res.headersSent) res.status(502).end();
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

app.listen(PORT, '127.0.0.1', () => {
  console.log(`[Aura Music Sidecar] listening on http://127.0.0.1:${PORT}`);
});
