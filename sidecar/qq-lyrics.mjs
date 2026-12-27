/**
 * QQ Music lyrics-only bridge.
 * QQ account, library, playlist and playback routes were removed; search is
 * retained solely to match tracks for QQ lyrics (and AMLL qq-lyrics lookup).
 */

function qqHeaders(extra = {}) {
  return {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    Referer: 'https://y.qq.com/',
    Origin: 'https://y.qq.com',
    'Content-Type': 'application/json',
    ...extra,
  };
}

async function qqMusicu(payload) {
  const comm = {
    ct: 19,
    cv: 1859,
    format: 'json',
    inCharset: 'utf-8',
    outCharset: 'utf-8',
    uin: 0,
    ...(payload.comm || {}),
  };
  const res = await fetch('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    headers: qqHeaders(),
    body: JSON.stringify({ ...payload, comm }),
  });
  if (!res.ok) throw new Error(`QQ Music API HTTP ${res.status}`);
  return res.json();
}

function qqCoverUrl(albumMid) {
  if (!albumMid || albumMid === '000000000000000') return '';
  return `https://y.gtimg.cn/music/photo_new/T002R800x800M000${albumMid}.jpg`;
}

function normalizeQqSong(item) {
  const mid = item.mid || item.songmid || String(item.id || item.songid || '');
  const title = item.title || item.name || item.songname || '未知歌曲';
  const singers = Array.isArray(item.singer) ? item.singer : [];
  const artists = singers.map((s) => ({
    id: s.mid || String(s.id || ''),
    name: s.name || s.title || '',
  }));
  const artist = artists.map((a) => a.name).filter(Boolean).join(' / ') || '未知歌手';
  const albumMid = item.album?.mid || item.albummid || '';
  const albumName = item.album?.name || item.album?.title || item.albumname || '';
  const durationMs = Number(item.interval || 0) * 1000;
  const file = item.file || {};
  const hasHires = Number(file.size_hires || 0) > 0;
  const hasFlac = Number(file.size_flac || 0) > 0 || Number(item.sizeflac || 0) > 0;
  const has320 = Number(file.size_320mp3 || 0) > 0 || Number(item.size320 || 0) > 0;
  const format = hasHires ? 'Hi-Res' : hasFlac ? 'FLAC' : has320 ? 'HQ' : 'QQ';

  return {
    id: `qq_${mid}`,
    rawId: mid,
    source: 'qq',
    lxPlatform: 'tx',
    title,
    artist,
    artists,
    album: albumName,
    albumId: albumMid,
    durationMs,
    coverUrl: qqCoverUrl(albumMid),
    format,
    lossless: hasFlac || hasHires,
    fee: item.pay?.pay_play ?? item.pay?.payplay ?? 0,
  };
}

export async function searchQqSongs(keywords, limit = 30) {
  const data = await qqMusicu({
    req: {
      module: 'music.search.SearchCgiService',
      method: 'DoSearchForQQMusicDesktop',
      param: {
        grp: 1,
        num_per_page: limit,
        page_num: 1,
        query: keywords,
        search_type: 0,
      },
    },
  });
  const list = data?.req?.data?.body?.song?.list || [];
  return list.map(normalizeQqSong);
}

export function registerQqLyricRoutes(app) {
  app.get('/api/qq/search', async (req, res) => {
    try {
      const keywords = String(req.query.keywords || '').trim();
      const limit = Number(req.query.limit) || 30;
      if (!keywords) return res.json({ songs: [] });
      const songs = await searchQqSongs(keywords, limit);
      res.json({ songs });
    } catch (err) {
      res.status(500).json({ error: err.message, songs: [] });
    }
  });

  app.get('/api/qq/lyric', async (req, res) => {
    try {
      const mid = String(req.query.mid || '').trim();
      if (!mid) return res.json({ lrc: '', tlyric: '' });
      const url = `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?format=json&nobase64=1&songmid=${encodeURIComponent(
        mid
      )}`;
      const resp = await fetch(url, { headers: qqHeaders() });
      const data = await resp.json();
      res.json({
        lrc: data.lyric || '',
        tlyric: data.trans || '',
      });
    } catch (err) {
      res.json({ lrc: '', tlyric: '' });
    }
  });
}
