import express from 'express';
import cors from 'cors';
import { registerNeteaseRoutes } from './netease.mjs';
import { registerLxRoutes } from './lx-engine.mjs';
import { registerAppleRoutes } from './apple-bridge.mjs';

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

registerNeteaseRoutes(app);
registerLxRoutes(app);
registerAppleRoutes(app);

app.listen(PORT, '127.0.0.1', () => {
  console.log(`[Aura Music Sidecar] listening on http://127.0.0.1:${PORT}`);
});
