import path from 'node:path';
import crypto from 'node:crypto';
import { initDataDir, appendSidecarToken } from './paths.mjs';
import { applyCorsHeaders } from './security.mjs';
import { readSecretJson, writeSecretJson } from './secret-store.mjs';

const MELO_DATA_DIR = initDataDir();
const CLOUD_CONFIG_PATH = path.join(MELO_DATA_DIR, 'cloud-servers.json');

const AUDIO_EXTS = new Set([
  '.mp3', '.flac', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.wma', '.aiff', '.alac', '.wv', '.ape',
]);

function readServers() {
  const parsed = readSecretJson(CLOUD_CONFIG_PATH, []);
  return Array.isArray(parsed) ? parsed : [];
}

function writeServers(list) {
  writeSecretJson(CLOUD_CONFIG_PATH, list);
}

function sanitizeServerForClient(srv) {
  return {
    id: srv.id,
    name: srv.name,
    type: srv.type,
    url: srv.url,
    username: srv.username || '',
    hasPassword: Boolean(srv.password),
    rootPath: srv.rootPath || '/',
    createdAt: srv.createdAt || Date.now(),
  };
}

function buildSubsonicAuthQuery(srv) {
  const salt = crypto.randomBytes(6).toString('hex');
  const token = crypto
    .createHash('md5')
    .update(`${srv.password || ''}${salt}`)
    .digest('hex');
  const qs = new URLSearchParams({
    u: srv.username || '',
    t: token,
    s: salt,
    v: '1.16.1',
    c: 'Melo',
    f: 'json',
  });
  return qs;
}

function normalizeBaseUrl(rawUrl) {
  return String(rawUrl || '').trim().replace(/\/+$/, '');
}

async function subsonicRequest(srv, endpoint, extraParams = {}) {
  const base = normalizeBaseUrl(srv.url);
  const qs = buildSubsonicAuthQuery(srv);
  for (const [k, v] of Object.entries(extraParams)) {
    if (v !== undefined && v !== null && v !== '') {
      qs.set(k, String(v));
    }
  }
  const url = `${base}/rest/${endpoint}?${qs.toString()}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Melo/1.1.0' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const body = json['subsonic-response'];
    if (!body) throw new Error('无效的 Subsonic 响应');
    if (body.status !== 'ok') {
      throw new Error(body.error?.message || `Subsonic 错误 (${body.error?.code || 'unknown'})`);
    }
    return body;
  } finally {
    clearTimeout(timer);
  }
}

function buildWebdavAuthHeader(srv) {
  if (!srv.username && !srv.password) return {};
  const token = Buffer.from(`${srv.username || ''}:${srv.password || ''}`, 'utf8').toString('base64');
  return { Authorization: `Basic ${token}` };
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function parseWebdavPropfindXml(xmlText, baseUrl) {
  const items = [];
  const respRe = /<(?:[a-z0-9_-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?response>/gi;
  let m;
  let baseOrigin = '';
  try {
    baseOrigin = new URL(baseUrl).origin;
  } catch {}

  while ((m = respRe.exec(xmlText)) !== null) {
    const block = m[1];
    const hrefMatch = block.match(/<(?:[a-z0-9_-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?href>/i);
    if (!hrefMatch) continue;
    const rawHref = decodeXmlEntities(hrefMatch[1].trim());
    const isDir = /<(?:[a-z0-9_-]+:)?collection\b/i.test(block);
    const sizeMatch = block.match(
      /<(?:[a-z0-9_-]+:)?getcontentlength\b[^>]*>(\d+)<\/(?:[a-z0-9_-]+:)?getcontentlength>/i
    );
    const size = sizeMatch ? Number(sizeMatch[1]) : 0;

    let fullUrl = rawHref;
    if (!/^https?:\/\//i.test(rawHref) && baseOrigin) {
      fullUrl = `${baseOrigin}${rawHref.startsWith('/') ? rawHref : `/${rawHref}`}`;
    }
    let pathname = rawHref;
    try {
      pathname = new URL(fullUrl).pathname;
    } catch {}
    let decodedPath = pathname;
    try {
      decodedPath = decodeURIComponent(pathname);
    } catch {}

    const trimmedPath = decodedPath.replace(/\/+$/, '');
    const name = trimmedPath.split('/').pop() || '/';
    items.push({
      href: rawHref,
      fullUrl,
      path: decodedPath,
      name,
      isDir,
      size,
    });
  }
  return items;
}

async function webdavListDir(srv, relPath = '') {
  const base = normalizeBaseUrl(srv.url);
  const root = String(srv.rootPath || '/').replace(/^\/+|\/+$/g, '');
  const sub = String(relPath || '').replace(/^\/+|\/+$/g, '');
  const joined = [root, sub].filter(Boolean).join('/');
  const encodedSegments = joined
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const targetUrl = encodedSegments ? `${base}/${encodedSegments}/` : `${base}/`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(targetUrl, {
      method: 'PROPFIND',
      signal: controller.signal,
      headers: {
        Depth: '1',
        'User-Agent': 'Melo/1.1.0',
        ...buildWebdavAuthHeader(srv),
      },
    });
    if (!res.ok && res.status !== 207) {
      throw new Error(`WebDAV 请求失败: HTTP ${res.status}`);
    }
    const xml = await res.text();
    const all = parseWebdavPropfindXml(xml, base);
    let targetPathname = '';
    try {
      targetPathname = decodeURIComponent(new URL(targetUrl).pathname).replace(/\/+$/, '');
    } catch {}

    // Filter out self directory entry
    const children = all.filter((item) => {
      const p = item.path.replace(/\/+$/, '');
      if (p === targetPathname) return false;
      if (item.name.startsWith('._') || item.name.startsWith('.')) return false;
      return true;
    });

    const dirs = [];
    const tracks = [];
    for (const item of children) {
      if (item.isDir) {
        const nextRel = sub ? `${sub}/${item.name}` : item.name;
        dirs.push({ name: item.name, path: nextRel });
      } else {
        const ext = path.extname(item.name).toLowerCase();
        if (!AUDIO_EXTS.has(ext)) continue;
        const stem = item.name.slice(0, -ext.length);
        let artist = '未知艺术家';
        let title = stem;
        const dash = stem.split(/\s*[-–—]\s*/);
        if (dash.length >= 2 && dash[0].trim() && dash[1].trim()) {
          artist = dash[0].trim();
          title = dash.slice(1).join(' - ').trim();
        }
        const trackId = `cloud_${srv.id}_${crypto
          .createHash('sha1')
          .update(item.fullUrl)
          .digest('hex')
          .slice(0, 14)}`;
        const fmt = ext.slice(1).toUpperCase();
        const lossless = ['FLAC', 'WAV', 'ALAC', 'AIFF', 'WV', 'APE'].includes(fmt);
        tracks.push({
          id: trackId,
          rawId: item.fullUrl,
          source: 'cloud',
          cloudServerId: srv.id,
          cloudServerName: srv.name,
          title,
          artist,
          album: sub ? sub.split('/').pop() || srv.name : srv.name,
          durationMs: 0,
          coverUrl: '',
          format: fmt,
          lossless,
          audioUrl: appendSidecarToken(
            `http://127.0.0.1:41920/api/cloud/stream?serverId=${encodeURIComponent(
              srv.id
            )}&target=${encodeURIComponent(item.fullUrl)}`
          ),
        });
      }
    }

    dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    tracks.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
    return { dirs, tracks, currentPath: sub };
  } finally {
    clearTimeout(timer);
  }
}

function mapSubsonicSong(srv, s, port) {
  const id = String(s.id || '');
  const suffix = String(s.suffix || 'mp3').toUpperCase();
  const lossless = ['FLAC', 'WAV', 'ALAC', 'AIFF', 'WV', 'APE'].includes(suffix);
  const coverUrl = s.coverArt
    ? appendSidecarToken(
        `http://127.0.0.1:${port}/api/cloud/cover?serverId=${encodeURIComponent(
          srv.id
        )}&coverId=${encodeURIComponent(String(s.coverArt))}`
      )
    : '';
  return {
    id: `cloud_${srv.id}_${id}`,
    rawId: id,
    source: 'cloud',
    cloudServerId: srv.id,
    cloudServerName: srv.name,
    title: String(s.title || '未知歌曲'),
    artist: String(s.artist || '未知艺术家'),
    album: String(s.album || srv.name),
    albumId: s.albumId ? String(s.albumId) : undefined,
    durationMs: Math.max(0, Number(s.duration || 0) * 1000),
    coverUrl,
    format: suffix,
    bitrateKbps: Number(s.bitRate || 0) || undefined,
    sampleRateHz: Number(s.samplingRate || 0) || undefined,
    bitDepth: Number(s.bitDepth || 0) || undefined,
    lossless,
    audioUrl: appendSidecarToken(
      `http://127.0.0.1:${port}/api/cloud/stream?serverId=${encodeURIComponent(
        srv.id
      )}&songId=${encodeURIComponent(id)}`
    ),
  };
}

export function registerCloudLibraryRoutes(app, port = 41920) {
  app.get('/api/cloud/servers', (_req, res) => {
    const servers = readServers();
    res.json({ servers: servers.map(sanitizeServerForClient) });
  });

  app.post('/api/cloud/servers', (req, res) => {
    try {
      const { id, name, type, url, username = '', password = '', rootPath = '/' } = req.body || {};
      if (!url || !/^https?:\/\//i.test(String(url).trim())) {
        return res.status(400).json({ error: '请填写有效的 http:// 或 https:// 服务器地址' });
      }
      if (type !== 'subsonic' && type !== 'webdav') {
        return res.status(400).json({ error: '服务器类型仅支持 subsonic（含 Navidrome）或 webdav' });
      }
      const servers = readServers();
      const existingIdx = id ? servers.findIndex((s) => s.id === id) : -1;
      const entry = {
        id: existingIdx >= 0 ? servers[existingIdx].id : `cs_${Date.now()}`,
        name: String(name || '').trim() || (type === 'subsonic' ? 'Navidrome / Subsonic' : 'WebDAV 音乐库'),
        type,
        url: normalizeBaseUrl(url),
        username: String(username || '').trim(),
        password:
          existingIdx >= 0 && !password ? servers[existingIdx].password || '' : String(password || ''),
        rootPath: String(rootPath || '/').trim() || '/',
        createdAt: existingIdx >= 0 ? servers[existingIdx].createdAt : Date.now(),
      };
      if (existingIdx >= 0) servers[existingIdx] = entry;
      else servers.unshift(entry);
      writeServers(servers);
      res.json({ ok: true, server: sanitizeServerForClient(entry), servers: servers.map(sanitizeServerForClient) });
    } catch (err) {
      res.status(500).json({ error: err?.message || '保存服务器失败' });
    }
  });

  app.delete('/api/cloud/servers/:id', (req, res) => {
    const id = String(req.params.id || '');
    const next = readServers().filter((s) => s.id !== id);
    writeServers(next);
    res.json({ ok: true, servers: next.map(sanitizeServerForClient) });
  });

  app.post('/api/cloud/test', async (req, res) => {
    try {
      const { serverId, type, url, username, password, rootPath } = req.body || {};
      let srv = serverId ? readServers().find((s) => s.id === serverId) : null;
      if (!srv) {
        srv = {
          id: 'test',
          name: 'Test',
          type,
          url: normalizeBaseUrl(url),
          username: username || '',
          password: password || '',
          rootPath: rootPath || '/',
        };
      }
      if (!srv.url) return res.status(400).json({ ok: false, error: '服务器地址为空' });

      if (srv.type === 'subsonic') {
        const body = await subsonicRequest(srv, 'ping');
        return res.json({
          ok: true,
          message: `连接成功 (${body.type || 'Subsonic'} ${body.serverVersion || body.version || ''})`.trim(),
        });
      }
      const listing = await webdavListDir(srv, '');
      res.json({
        ok: true,
        message: `WebDAV 连接成功（根目录发现 ${listing.dirs.length} 个文件夹、${listing.tracks.length} 首音频）`,
      });
    } catch (err) {
      res.status(400).json({ ok: false, error: err?.message || '连接测试失败' });
    }
  });

  app.get('/api/cloud/browse', async (req, res) => {
    try {
      const serverId = String(req.query.serverId || '');
      const relPath = String(req.query.path || '');
      const query = String(req.query.q || '').trim();
      const srv = readServers().find((s) => s.id === serverId);
      if (!srv) return res.status(404).json({ error: '服务器不存在' });

      if (srv.type === 'webdav') {
        const listing = await webdavListDir(srv, relPath);
        const filteredTracks = query
          ? listing.tracks.filter(
              (t) =>
                t.title.toLowerCase().includes(query.toLowerCase()) ||
                t.artist.toLowerCase().includes(query.toLowerCase())
            )
          : listing.tracks;
        return res.json({
          type: 'webdav',
          dirs: listing.dirs,
          tracks: filteredTracks,
          currentPath: listing.currentPath,
        });
      }

      // Subsonic / Navidrome
      if (query) {
        const body = await subsonicRequest(srv, 'search3', {
          query,
          songCount: 80,
          albumCount: 0,
          artistCount: 0,
        });
        const songs = body?.searchResult3?.song || [];
        return res.json({
          type: 'subsonic',
          dirs: [],
          tracks: songs.map((s) => mapSubsonicSong(srv, s, port)),
          currentPath: '',
        });
      }

      // Default: pull recent/random songs + playlists via search3 empty query (Navidrome supports "" -> all songs)
      let songs = [];
      try {
        const body = await subsonicRequest(srv, 'search3', {
          query: '',
          songCount: 200,
          albumCount: 0,
          artistCount: 0,
        });
        songs = body?.searchResult3?.song || [];
      } catch {}
      if (songs.length === 0) {
        const rand = await subsonicRequest(srv, 'getRandomSongs', { size: 120 });
        songs = rand?.randomSongs?.song || [];
      }
      res.json({
        type: 'subsonic',
        dirs: [],
        tracks: songs.map((s) => mapSubsonicSong(srv, s, port)),
        currentPath: '',
      });
    } catch (err) {
      res.status(500).json({ error: err?.message || '读取私有云曲库失败' });
    }
  });

  app.get('/api/cloud/cover', async (req, res) => {
    try {
      const serverId = String(req.query.serverId || '');
      const coverId = String(req.query.coverId || '');
      const srv = readServers().find((s) => s.id === serverId);
      if (!srv || !coverId || srv.type !== 'subsonic') return res.status(404).end();
      const qs = buildSubsonicAuthQuery(srv);
      qs.set('id', coverId);
      qs.set('size', '500');
      const upstream = await fetch(`${normalizeBaseUrl(srv.url)}/rest/getCoverArt?${qs.toString()}`);
      if (!upstream.ok) return res.status(upstream.status).end();
      res.setHeader('Content-Type', upstream.headers.get('content-type') || 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(Buffer.from(await upstream.arrayBuffer()));
    } catch {
      res.status(502).end();
    }
  });

  app.get('/api/cloud/stream', async (req, res) => {
    try {
      const serverId = String(req.query.serverId || '');
      const songId = String(req.query.songId || '');
      const target = String(req.query.target || '');
      const srv = readServers().find((s) => s.id === serverId);
      if (!srv) return res.status(404).end();

      let upstreamUrl = '';
      const headers = { 'User-Agent': 'Melo/1.1.0' };
      if (req.headers.range) headers.Range = String(req.headers.range);

      if (srv.type === 'subsonic' && songId) {
        const qs = buildSubsonicAuthQuery(srv);
        qs.set('id', songId);
        upstreamUrl = `${normalizeBaseUrl(srv.url)}/rest/stream?${qs.toString()}`;
      } else if (srv.type === 'webdav' && target) {
        // Strict origin check: never send WebDAV Basic credentials to any host other than the configured server
        let parsedSrv;
        let parsedTarget;
        try {
          parsedSrv = new URL(normalizeBaseUrl(srv.url));
          parsedTarget = new URL(target);
        } catch {
          return res.status(400).end();
        }
        if (parsedTarget.origin !== parsedSrv.origin) {
          return res.status(403).end();
        }
        upstreamUrl = parsedTarget.toString();
        Object.assign(headers, buildWebdavAuthHeader(srv));
      } else {
        return res.status(400).end();
      }

      // Do not auto-follow redirects with Authorization header to prevent credential leak
      const upstream = await fetch(upstreamUrl, { headers, redirect: 'manual' });
      applyCorsHeaders(req, res);
      for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
        const v = upstream.headers.get(h);
        if (v) res.setHeader(h, v);
      }
      res.status(upstream.status);
      if (!upstream.body) return res.end();
      const reader = upstream.body.getReader();
      req.on('close', () => reader.cancel().catch(() => {}));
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
    } catch {
      if (!res.headersSent) res.status(502).end();
      else res.end();
    }
  });
}
