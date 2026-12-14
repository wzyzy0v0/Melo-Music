import crypto from 'node:crypto';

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
