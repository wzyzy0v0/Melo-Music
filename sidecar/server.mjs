import express from 'express';
import cors from 'cors';
import { registerNeteaseRoutes } from './netease.mjs';
import { registerLxRoutes } from './lx-engine.mjs';
import { registerAppleRoutes } from './apple-bridge.mjs';
import { registerQqRoutes } from './qq.mjs';
import { registerExtraLyricsRoutes } from './lyrics-extra.mjs';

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

registerNeteaseRoutes(app);
registerLxRoutes(app);
registerAppleRoutes(app);
registerQqRoutes(app);
registerExtraLyricsRoutes(app);

app.listen(PORT, '127.0.0.1', () => {
  console.log(`[Aura Music Sidecar] listening on http://127.0.0.1:${PORT}`);
});
