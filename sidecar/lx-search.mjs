/**
 * LX multi-platform catalog search (tx / kw / kg).
 * This is an LX source feature, separate from the removed QQ Music account,
 * library and playback integration.
 */

import { searchQqSongs } from './qq-lyrics.mjs';

async function searchKuwoSongs(keywords, limit = 30) {
  const url = `http://search.kuwo.cn/r.s?client=kt&all=${encodeURIComponent(
    keywords
  )}&pn=0&rn=${limit}&vipver=1&ft=music&encoding=utf8&rformat=json&mobi=1`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
  });
  const text = await res.text();
  const data = JSON.parse(text.replace(/'/g, '"'));
  const list = data?.abslist || [];
  return list.map((item) => {
    const rid = String(item.DC_TARGETID || item.MUSICRID || '').replace(/^MUSIC_/, '');
    const pic = item.web_albumpic_short
      ? item.web_albumpic_short.startsWith('http')
        ? item.web_albumpic_short
        : `https://img4.kuwo.cn/star/albumcover/${item.web_albumpic_short.replace(/^120\//, '500/')}`
      : '';
    return {
      id: `lx_kw_${rid}`,
      rawId: rid,
      source: 'lx',
      lxPlatform: 'kw',
      title: String(item.SONGNAME || item.NAME || '未知歌曲').replace(/&nbsp;/g, ' '),
      artist: String(item.ARTIST || '未知歌手').replace(/&/g, ' / '),
      album: String(item.ALBUM || '').replace(/&nbsp;/g, ' '),
      durationMs: Number(item.DURATION || 0) * 1000,
      coverUrl: pic,
      format: '酷我 · LX',
    };
  });
}

async function searchKugouSongs(keywords, limit = 30) {
  const url = `http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=${encodeURIComponent(
    keywords
  )}&page=1&pagesize=${limit}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
  });
  const data = await res.json();
  const list = data?.data?.info || [];
  return list.map((item) => {
    const hash = item.hash || item.sqhash || item['320hash'] || '';
    return {
      id: `lx_kg_${hash}`,
      rawId: hash,
      source: 'lx',
      lxPlatform: 'kg',
      title: item.songname || '未知歌曲',
      artist: item.singername || '未知歌手',
      album: item.album_name || '',
      durationMs: Number(item.duration || 0) * 1000,
      coverUrl: '',
      format: item.sqhash ? '酷狗 · SQ' : '酷狗 · LX',
      lossless: Boolean(item.sqhash),
    };
  });
}

export function registerLxSearchRoutes(app) {
  app.get('/api/lx/search', async (req, res) => {
    try {
      const keywords = String(req.query.keywords || '').trim();
      const platform = String(req.query.platform || 'tx');
      const limit = Number(req.query.limit) || 30;
      if (!keywords) return res.json({ songs: [] });

      if (platform === 'kw') {
        const songs = await searchKuwoSongs(keywords, limit);
        return res.json({ songs });
      }
      if (platform === 'kg') {
        const songs = await searchKugouSongs(keywords, limit);
        return res.json({ songs });
      }
      const qqSongs = await searchQqSongs(keywords, limit);
      const songs = qqSongs.map((s) => ({
        ...s,
        id: `lx_tx_${s.rawId}`,
        source: 'lx',
        lxPlatform: 'tx',
        format: s.lossless ? 'QQ · SQ' : 'QQ · LX',
      }));
      res.json({ songs });
    } catch (err) {
      res.status(500).json({ error: err.message, songs: [] });
    }
  });
}
