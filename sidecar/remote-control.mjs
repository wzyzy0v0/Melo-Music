import http from 'node:http';
import os from 'node:os';
import crypto from 'node:crypto';

const REMOTE_PORT = 41925;
let remoteServer = null;
let remotePin = '';
const failedAttemptsByIp = new Map();
const MAX_PIN_FAILURES = 5;
const LOCKOUT_MS = 5 * 60 * 1000;

function checkPinRateLimit(ip) {
  const rec = failedAttemptsByIp.get(ip);
  if (!rec) return { blocked: false };
  if (rec.lockedUntil && Date.now() < rec.lockedUntil) {
    return { blocked: true };
  }
  if (rec.lockedUntil && Date.now() >= rec.lockedUntil) {
    failedAttemptsByIp.delete(ip);
  }
  return { blocked: false };
}

function recordPinFailure(ip) {
  const rec = failedAttemptsByIp.get(ip) || { count: 0, lockedUntil: 0 };
  rec.count += 1;
  if (rec.count >= MAX_PIN_FAILURES) {
    rec.lockedUntil = Date.now() + LOCKOUT_MS;
  }
  failedAttemptsByIp.set(ip, rec);
}

function safePinEqual(a, b) {
  if (!a || !b) return false;
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}
let latestState = {
  title: '未播放',
  artist: 'Melo',
  album: '',
  coverUrl: '',
  isPlaying: false,
  currentTimeMs: 0,
  durationMs: 0,
  volume: 0.8,
  lyricLine: '',
};
let pendingCommands = [];

function getLanIp() {
  const nets = os.networkInterfaces();
  let fallback = '127.0.0.1';
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) {
        if (net.address.startsWith('192.168.') || net.address.startsWith('10.')) {
          return net.address;
        }
        fallback = net.address;
      }
    }
  }
  return fallback;
}

const MOBILE_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
<title>Melo 手机遥控</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    background: radial-gradient(circle at top, #1f2937, #0b0d14 70%);
    color: #f8fafc; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 24px;
  }
  .card {
    width: 100%; max-width: 360px; background: rgba(255,255,255,0.06); backdrop-filter: blur(20px);
    border: 1px solid rgba(255,255,255,0.12); border-radius: 22px; padding: 24px 22px; text-align: center;
    box-shadow: 0 24px 60px rgba(0,0,0,0.45);
  }
  .cover {
    width: 220px; height: 220px; border-radius: 16px; object-fit: cover; margin: 0 auto 18px;
    background: rgba(255,255,255,0.08); display: block; box-shadow: 0 12px 30px rgba(0,0,0,0.4);
  }
  .title { font-size: 19px; font-weight: 700; margin-bottom: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .artist { font-size: 13px; color: rgba(255,255,255,0.68); margin-bottom: 12px; }
  .lyric {
    min-height: 38px; font-size: 13.5px; color: rgba(255,255,255,0.88);
    display: flex; align-items: center; justify-content: center; margin-bottom: 16px; line-height: 1.4;
  }
  .controls { display: flex; align-items: center; justify-content: center; gap: 22px; margin-bottom: 20px; }
  .btn {
    width: 48px; height: 48px; border-radius: 50%; border: 1px solid rgba(255,255,255,0.14);
    background: rgba(255,255,255,0.08); color: #fff; font-size: 18px; cursor: pointer;
  }
  .btn.main { width: 60px; height: 60px; background: #fff; color: #0f172a; font-size: 22px; border: none; }
  .vol-row { display: flex; align-items: center; gap: 10px; font-size: 12px; color: rgba(255,255,255,0.72); }
  input[type=range] { flex: 1; accent-color: #fff; }
  .status { margin-top: 12px; font-size: 11px; color: rgba(255,255,255,0.45); }
</style>
</head>
<body>
  <div class="card">
    <img id="cover" class="cover" alt="" />
    <div id="title" class="title">连接中…</div>
    <div id="artist" class="artist">Melo</div>
    <div id="lyric" class="lyric"></div>
    <div class="controls">
      <button class="btn" onclick="send('previous')">⏮</button>
      <button class="btn main" id="playBtn" onclick="send('togglePlay')">▶</button>
      <button class="btn" onclick="send('next')">⏭</button>
    </div>
    <div class="vol-row">
      <span>音量</span>
      <input id="vol" type="range" min="0" max="100" value="80" oninput="send('volume', this.value / 100)" />
      <span id="volPct">80%</span>
    </div>
    <div class="status" id="status">局域网直连 · 无需安装 App</div>
  </div>
<script>
  const pin = new URLSearchParams(location.search).get('pin') || '';
  async function send(action, value) {
    await fetch('/remote/cmd?pin=' + encodeURIComponent(pin), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, value })
    }).catch(() => {});
    setTimeout(poll, 160);
  }
  async function poll() {
    try {
      const r = await fetch('/remote/state?pin=' + encodeURIComponent(pin));
      if (!r.ok) { document.getElementById('status').textContent = '配对码失效，请重新扫码'; return; }
      const s = await r.json();
      document.getElementById('title').textContent = s.title || '未播放';
      document.getElementById('artist').textContent = s.artist || 'Melo';
      document.getElementById('lyric').textContent = s.lyricLine || '';
      document.getElementById('playBtn').textContent = s.isPlaying ? '⏸' : '▶';
      const cov = document.getElementById('cover');
      if (s.coverUrl && /^https?:\\/\\//i.test(s.coverUrl)) {
        if (cov.src !== s.coverUrl) cov.src = s.coverUrl;
        cov.style.visibility = 'visible';
      } else {
        cov.style.visibility = 'hidden';
      }
      const v = Math.round((s.volume ?? 0.8) * 100);
      document.getElementById('vol').value = v;
      document.getElementById('volPct').textContent = v + '%';
    } catch {}
  }
  poll();
  setInterval(poll, 1200);
</script>
</body>
</html>`;

function startRemoteServer() {
  if (remoteServer) return getRemoteStatus();
  remotePin = crypto.randomBytes(6).toString('hex'); // 12-char cryptographic pairing code
  failedAttemptsByIp.clear();
  remoteServer = http.createServer((req, res) => {
    const clientIp = req.socket?.remoteAddress || 'unknown';
    if (checkPinRateLimit(clientIp).blocked) {
      res.writeHead(429, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Too Many Requests: PIN temporarily locked');
      return;
    }
    const parsed = new URL(req.url || '/', `http://127.0.0.1:${REMOTE_PORT}`);
    const pin = parsed.searchParams.get('pin') || '';
    if (!safePinEqual(pin, remotePin)) {
      recordPinFailure(clientIp);
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden: invalid PIN');
      return;
    }
    failedAttemptsByIp.delete(clientIp);

    if (parsed.pathname === '/' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(MOBILE_HTML);
      return;
    }

    if (parsed.pathname === '/remote/state' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(latestState));
      return;
    }

    if (parsed.pathname === '/remote/cmd' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > 4096) req.destroy();
      });
      req.on('end', () => {
        try {
          const parsedBody = JSON.parse(body || '{}');
          if (parsedBody && typeof parsedBody.action === 'string') {
            pendingCommands.push({
              action: parsedBody.action,
              value: parsedBody.value,
              at: Date.now(),
            });
            if (pendingCommands.length > 20) pendingCommands = pendingCommands.slice(-20);
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"ok":true}');
        } catch {
          res.writeHead(400);
          res.end();
        }
      });
      return;
    }

    res.writeHead(404);
    res.end();
  });

  remoteServer.listen(REMOTE_PORT, '0.0.0.0');
  return getRemoteStatus();
}

function stopRemoteServer() {
  if (remoteServer) {
    try {
      remoteServer.close();
    } catch {}
    remoteServer = null;
  }
  remotePin = '';
  pendingCommands = [];
  return getRemoteStatus();
}

function getRemoteStatus() {
  const ip = getLanIp();
  return {
    enabled: Boolean(remoteServer),
    port: REMOTE_PORT,
    pin: remotePin,
    url: remoteServer ? `http://${ip}:${REMOTE_PORT}/?pin=${remotePin}` : '',
    clients: 0,
  };
}

export function registerRemoteControlRoutes(app) {
  app.get('/api/remote/status', (_req, res) => {
    res.json({ ok: true, ...getRemoteStatus() });
  });

  app.post('/api/remote/toggle', (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    try {
      const status = enabled ? startRemoteServer() : stopRemoteServer();
      res.json({ ok: true, ...status });
    } catch (err) {
      res.status(500).json({ ok: false, error: err?.message || '遥控服务启动失败' });
    }
  });

  app.post('/api/remote/sync', (req, res) => {
    if (req.body && typeof req.body === 'object') {
      latestState = { ...latestState, ...req.body };
    }
    const commands = pendingCommands;
    pendingCommands = [];
    res.json({ ok: true, commands });
  });
}
