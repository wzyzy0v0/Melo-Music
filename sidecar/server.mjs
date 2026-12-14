import express from 'express';
import cors from 'cors';
import { registerNeteaseRoutes } from './netease.mjs';
import { registerLxRoutes } from './lx-engine.mjs';
import { registerAppleRoutes } from './apple-bridge.mjs';
import { registerQqRoutes } from './qq.mjs';
import { registerExtraLyricsRoutes } from './lyrics-extra.mjs';
import { registerPlaylistImportRoutes } from './playlist-import.mjs';
import { registerAiStemRoutes } from './ai-stem.mjs';

const PORT = Number(process.env.AURA_SIDECAR_PORT || 41920);
const app = express();

app.use(
  cors({
    origin: true,
    credentials: true,
  })
);
app.use(express.json({ limit: '10mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'aura-music-sidecar', version: '0.1.0' });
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
  if (!/^https?:\/\//i.test(url)) {
    return res.status(400).end();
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

app.listen(PORT, '127.0.0.1', () => {
  console.log(`[Aura Music Sidecar] listening on http://127.0.0.1:${PORT}`);
});
