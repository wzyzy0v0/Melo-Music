import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { LYRICS_CACHE_DIR, ensureDir } from './paths.mjs';

const LYRICS_CACHE_MAX_FILES = 800;
const LYRICS_CACHE_MAX_BYTES = 512 * 1024;

function pruneLyricsDiskCache() {
  try {
    if (!fs.existsSync(LYRICS_CACHE_DIR)) return;
    const files = fs
      .readdirSync(LYRICS_CACHE_DIR, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.json'))
      .map((e) => {
        const full = path.join(LYRICS_CACHE_DIR, e.name);
        try {
          return { full, mtime: fs.statSync(full).mtimeMs };
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    if (files.length <= LYRICS_CACHE_MAX_FILES) return;
    files.sort((a, b) => a.mtime - b.mtime);
    const removeCount = files.length - LYRICS_CACHE_MAX_FILES;
    for (let i = 0; i < removeCount; i++) {
      try {
        fs.unlinkSync(files[i].full);
      } catch {}
    }
  } catch {}
}

function getLyricsDiskFile(key) {
  const hash = crypto.createHash('sha1').update(String(key)).digest('hex');
  return path.join(LYRICS_CACHE_DIR, `${hash}.json`);
}

const TTML_DB_MIRRORS = [
  'https://amlldb.bikonoo.com',
  'https://amll-ttml-db.gbclstudio.cn',
  'https://fastly.jsdelivr.net/gh/amll-dev/amll-ttml-db@main',
  'https://cdn.jsdelivr.net/gh/amll-dev/amll-ttml-db@main',
];

const TTML_PLATFORM_DIRS = {
  ncm: 'ncm-lyrics',
  qq: 'qq-lyrics',
};

const TTML_CACHE_MAX = 300;
const TTML_HIT_TTL_MS = 20 * 60 * 1000;
const TTML_MISS_TTL_MS = 5 * 60 * 1000;
const ttmlCache = new Map();

function setTtmlCache(key, value, ttlMs) {
  if (ttmlCache.has(key)) ttmlCache.delete(key);
  ttmlCache.set(key, { value, expiresAt: Date.now() + ttlMs });
  if (ttmlCache.size > TTML_CACHE_MAX) {
    const oldest = ttmlCache.keys().next().value;
    if (oldest) ttmlCache.delete(oldest);
  }
}

async function fetchTtmlFromDb(platform, id) {
  const dir = TTML_PLATFORM_DIRS[platform];
  if (!dir || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
    return { ttml: '', mirror: '' };
  }
  const cacheKey = `${platform}:${id}`;
  const cached = ttmlCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  try {
    const hit = await Promise.any(
      TTML_DB_MIRRORS.map(async (base) => {
        const url = `${base}/${dir}/${encodeURIComponent(id)}.ttml`;
        const res = await fetch(url, {
          headers: { 'User-Agent': 'Melo/2.0 (https://github.com/wzyzy0v0/Melo-Music)' },
          signal: AbortSignal.timeout(2200),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = (await res.text()).replace(/^\uFEFF/, '').trim();
        if (!text.includes('<tt') || !text.includes('</tt>')) {
          throw new Error('Invalid TTML payload');
        }
        return { ttml: text, mirror: base };
      })
    );
    setTtmlCache(cacheKey, hit, TTML_HIT_TTL_MS);
    return hit;
  } catch {
    const miss = { ttml: '', mirror: '' };
    setTtmlCache(cacheKey, miss, TTML_MISS_TTL_MS);
    return miss;
  }
}

async function fetchLrclibExact(title, artist, album, durationSec) {
  const qs = new URLSearchParams();
  if (title) qs.set('track_name', title);
  if (artist) qs.set('artist_name', artist);
  if (album) qs.set('album_name', album);
  if (durationSec > 0) qs.set('duration', String(Math.round(durationSec)));
  const res = await fetch(`https://lrclib.net/api/get?${qs.toString()}`, {
    headers: { 'User-Agent': 'Melo/0.3.0 (https://github.com/wzyzy0v0/Melo-Music)' },
  });
  if (!res.ok) return null;
  const data = await res.json();
  const lrc = data?.syncedLyrics || data?.plainLyrics || '';
  if (!lrc) return null;
  return {
    id: String(data.id || ''),
    title: data.trackName || title,
    artist: data.artistName || artist,
    album: data.albumName || album || '',
    duration: Number(data.duration || 0),
    synced: Boolean(data.syncedLyrics),
    lrc,
  };
}

async function searchLrclib(query) {
  const res = await fetch(
    `https://lrclib.net/api/search?q=${encodeURIComponent(query)}`,
    {
      headers: { 'User-Agent': 'Melo/1.1.0 (https://github.com/wzyzy0v0/Melo-Music)' },
    }
  );
  if (!res.ok) return [];
  const list = await res.json();
  if (!Array.isArray(list)) return [];
  return list
    .filter((x) => x.syncedLyrics || x.plainLyrics)
    .slice(0, 8)
    .map((x) => ({
      id: String(x.id || ''),
      title: x.trackName || '',
      artist: x.artistName || '',
      album: x.albumName || '',
      duration: Number(x.duration || 0),
      synced: Boolean(x.syncedLyrics),
      lrc: x.syncedLyrics || x.plainLyrics || '',
    }));
}

function normStr(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s\-_()（）【】[\].,·'"!?！？/\\]+/g, '');
}

function pickBestKugouCandidate(candidates, title, artist, durationMs) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const nTitle = normStr(title);
  const nArtist = normStr(artist);
  let best = null;
  let bestScore = -1e9;
  for (const c of candidates) {
    if (!c?.id || !c?.accesskey) continue;
    let score = Number(c.score || 0) * 0.4;
    const cTitle = normStr(c.song);
    const cSinger = normStr(c.singer);
    if (nTitle && cTitle === nTitle) score += 60;
    else if (nTitle && (cTitle.includes(nTitle) || nTitle.includes(cTitle))) score += 28;
    else if (nTitle) score -= 45;

    if (nArtist && cSinger) {
      if (cSinger === nArtist || cSinger.includes(nArtist) || nArtist.includes(cSinger)) {
        score += 45;
      } else {
        score -= 30;
      }
    }
    const cDur = Number(c.duration || 0);
    if (durationMs > 10000 && cDur > 10000) {
      const diffMs = Math.abs(cDur - durationMs);
      if (diffMs <= 2500) score += 50;
      else if (diffMs <= 6000) score += 20;
      else if (diffMs <= 12000) score -= 25;
      else score -= 90;
    }
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return bestScore > -10 ? best : null;
}

async function fetchKugouLyric(title, artist, durationMs = 0) {
  const kw = `${title} ${artist}`.trim();
  const durParam = durationMs > 10000 ? String(Math.round(durationMs)) : '';
  const searchUrl = `http://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(
    kw
  )}&duration=${durParam}&hash=`;
  const sr = await fetch(searchUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
  });
  const sj = await sr.json();
  const cand = pickBestKugouCandidate(sj?.candidates || [], title, artist, durationMs);
  if (!cand || !cand.id || !cand.accesskey) return null;

  const dlUrl = `http://lyrics.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(
    cand.id
  )}&accesskey=${encodeURIComponent(cand.accesskey)}&fmt=lrc&charset=utf8`;
  const dr = await fetch(dlUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
  });
  const dj = await dr.json();
  if (!dj?.content) return null;
  const lrc = Buffer.from(dj.content, 'base64').toString('utf8');
  return {
    id: String(cand.id),
    title: cand.song || title,
    artist: cand.singer || artist,
    durationMs: Number(cand.duration || 0),
    lrc,
  };
}

function signLastFm(params, secret) {
  const keys = Object.keys(params)
    .filter((k) => k !== 'format' && k !== 'callback')
    .sort();
  let str = '';
  for (const k of keys) {
    str += `${k}${params[k]}`;
  }
  str += secret;
  return crypto.createHash('md5').update(str, 'utf8').digest('hex');
}

export function registerExtraLyricsRoutes(app) {
  app.get('/api/lyrics/cache', (req, res) => {
    try {
      const key = String(req.query.key || '').trim();
      if (!key) return res.json({ hit: false });
      const file = getLyricsDiskFile(key);
      if (!fs.existsSync(file)) return res.json({ hit: false });
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Array.isArray(parsed?.lines) || parsed.lines.length === 0) {
        return res.json({ hit: false });
      }
      try {
        const now = new Date();
        fs.utimesSync(file, now, now);
      } catch {}
      res.json({
        hit: true,
        lines: parsed.lines,
        label: String(parsed.label || ''),
        savedAt: Number(parsed.savedAt || 0),
        meta: parsed.meta && typeof parsed.meta === 'object' ? parsed.meta : undefined,
      });
    } catch {
      res.json({ hit: false });
    }
  });

  app.post('/api/lyrics/cache', (req, res) => {
    try {
      const key = String(req.body?.key || '').trim();
      const lines = req.body?.lines;
      const label = String(req.body?.label || '').trim();
      const meta = req.body?.meta && typeof req.body.meta === 'object' ? req.body.meta : undefined;
      if (!key || !Array.isArray(lines) || lines.length === 0) {
        return res.json({ ok: false });
      }
      const payload = JSON.stringify({ lines, label, savedAt: Date.now(), meta });
      if (Buffer.byteLength(payload, 'utf8') > LYRICS_CACHE_MAX_BYTES) {
        return res.json({ ok: false });
      }
      ensureDir(LYRICS_CACHE_DIR);
      fs.writeFileSync(getLyricsDiskFile(key), payload, 'utf8');
      pruneLyricsDiskCache();
      res.json({ ok: true });
    } catch {
      res.json({ ok: false });
    }
  });

  app.delete('/api/lyrics/cache', (req, res) => {
    try {
      const key = String(req.query.key || '').trim();
      if (!key) return res.json({ ok: false });
      const file = getLyricsDiskFile(key);
      if (fs.existsSync(file)) {
        fs.unlinkSync(file);
      }
      res.json({ ok: true });
    } catch {
      res.json({ ok: false });
    }
  });

  app.get('/api/lyrics/ttml', async (req, res) => {
    try {
      const platform = String(req.query.platform || 'ncm').trim().toLowerCase();
      const id = String(req.query.id || '').trim();
      if (!id || !TTML_PLATFORM_DIRS[platform]) {
        return res.json({ ttml: '', mirror: '' });
      }
      const hit = await fetchTtmlFromDb(platform, id);
      res.json(hit);
    } catch (err) {
      res.json({ ttml: '', mirror: '', error: err.message });
    }
  });

  app.get('/api/lyrics/lrclib', async (req, res) => {
    try {
      const title = String(req.query.title || '').trim();
      const artist = String(req.query.artist || '').trim();
      const album = String(req.query.album || '').trim();
      const duration = Number(req.query.duration || 0);
      if (!title) return res.json({ lrc: '', candidates: [] });

      let exact = await fetchLrclibExact(title, artist, album, duration).catch(() => null);
      if (exact) {
        return res.json({ lrc: exact.lrc, item: exact, candidates: [exact] });
      }
      const list = await searchLrclib(`${title} ${artist}`.trim()).catch(() => []);
      const best = list.find((x) => x.synced) || list[0] || null;
      res.json({ lrc: best?.lrc || '', item: best, candidates: list });
    } catch (err) {
      res.json({ lrc: '', candidates: [], error: err.message });
    }
  });

  app.get('/api/lyrics/kugou', async (req, res) => {
    try {
      const title = String(req.query.title || '').trim();
      const artist = String(req.query.artist || '').trim();
      const durationMs = Number(req.query.durationMs || 0);
      if (!title) return res.json({ lrc: '' });
      const item = await fetchKugouLyric(title, artist, durationMs);
      res.json({ lrc: item?.lrc || '', item });
    } catch (err) {
      res.json({ lrc: '', error: err.message });
    }
  });

  app.post('/api/lastfm/scrobble', async (req, res) => {
    try {
      const { apiKey, apiSecret, sessionKey, artist, track, album, method = 'track.scrobble' } =
        req.body || {};
      if (!apiKey || !apiSecret || !sessionKey || !artist || !track) {
        return res.status(400).json({ ok: false, error: '参数不完整' });
      }
      const params = {
        method,
        api_key: String(apiKey).trim(),
        sk: String(sessionKey).trim(),
        artist: String(artist).trim(),
        track: String(track).trim(),
      };
      if (album) params.album = String(album).trim();
      if (method === 'track.scrobble') {
        params.timestamp = String(Math.floor(Date.now() / 1000));
      }
      params.api_sig = signLastFm(params, String(apiSecret).trim());
      params.format = 'json';

      const body = new URLSearchParams(params);
      const r = await fetch('https://ws.audioscrobbler.com/2.0/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const json = await r.json().catch(() => ({}));
      if (json.error) {
        return res.status(400).json({ ok: false, error: json.message || `Last.fm error ${json.error}` });
      }
      res.json({ ok: true, data: json });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });
}
