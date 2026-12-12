import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const DATA_DIR = path.join(
  process.env.LOCALAPPDATA || os.tmpdir(),
  'MeloSidecar'
);
const COOKIE_FILE = path.join(DATA_DIR, 'qq-cookie.json');

fs.mkdirSync(DATA_DIR, { recursive: true });

let qqState = {
  cookie: '',
  uin: '',
  keyst: '',
};

function parseCookieMap(cookieStr = '') {
  const map = {};
  for (const seg of String(cookieStr).split(';')) {
    const idx = seg.indexOf('=');
    if (idx <= 0) continue;
    const k = seg.slice(0, idx).trim();
    const v = seg.slice(idx + 1).trim();
    if (k && v) map[k] = v;
  }
  return map;
}

function cleanUin(raw = '') {
  return String(raw).replace(/^[oO]+/, '').replace(/\D/g, '') || String(raw).trim();
}

function loadSavedCookie() {
  try {
    if (fs.existsSync(COOKIE_FILE)) {
      const data = JSON.parse(fs.readFileSync(COOKIE_FILE, 'utf8'));
      if (data && data.cookie) {
        qqState = {
          cookie: data.cookie || '',
          uin: data.uin || '',
          keyst: data.keyst || '',
        };
      }
    }
  } catch {}
}

function saveCookie(cookieStr) {
  const map = parseCookieMap(cookieStr);
  const rawUin = map.uin || map.o_cookie || map.wxuin || map.p_uin || '';
  const keyst = map.qm_keyst || map.qqmusic_key || '';
  qqState = {
    cookie: cookieStr || '',
    uin: cleanUin(rawUin),
    keyst,
  };
  try {
    fs.writeFileSync(COOKIE_FILE, JSON.stringify(qqState, null, 2), 'utf8');
  } catch {}
}

loadSavedCookie();

function qqHeaders(extra = {}) {
  const h = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    Referer: 'https://y.qq.com/',
    Origin: 'https://y.qq.com',
    'Content-Type': 'application/json',
    ...extra,
  };
  if (qqState.cookie) {
    h.Cookie = qqState.cookie;
  }
  return h;
}

async function qqMusicu(payload) {
  const comm = {
    ct: 19,
    cv: 1859,
    format: 'json',
    inCharset: 'utf-8',
    outCharset: 'utf-8',
    uin: qqState.uin ? Number(qqState.uin) || qqState.uin : 0,
    ...(qqState.keyst ? { authst: qqState.keyst } : {}),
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

async function fetchQqProfileAndPlaylists() {
  if (!qqState.uin || !qqState.keyst) {
    return { loggedIn: false, profile: null, playlists: [] };
  }

  let profile = {
    uin: qqState.uin,
    nickname: `QQ 用户 ${qqState.uin}`,
    avatarUrl: `https://q1.qlogo.cn/g?b=qq&nk=${encodeURIComponent(qqState.uin)}&s=160`,
    isVip: false,
  };
  const playlists = [];

  try {
    const url = `https://c.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg?format=json&inCharset=utf-8&outCharset=utf-8&cid=205360838&userid=${encodeURIComponent(
      qqState.uin
    )}&reqfrom=1&reqtype=0`;
    const res = await fetch(url, { headers: qqHeaders() });
    const json = await res.json();
    const creator = json?.data?.creator;
    if (creator) {
      if (creator.nick) profile.nickname = creator.nick;
      if (creator.headpic) profile.avatarUrl = creator.headpic.replace(/^http:/, 'https:');
      if (creator.encrypt_uin) profile.euin = creator.encrypt_uin;
      const lv = creator.lvinfo || [];
      profile.isVip = Array.isArray(lv) ? lv.length > 0 : Boolean(creator.is_vip);
    }

    // "我喜欢" songlist (skip virtual non-playlist entries like id === "0" 已购音乐)
    const myMusic = json?.data?.mymusic || [];
    for (const m of myMusic) {
      const pid = String(m.id || '').trim();
      if (pid && pid !== '0' && m.title) {
        playlists.push({
          id: pid,
          name: m.title,
          coverUrl: (m.laypic || m.picurl || profile.avatarUrl || '').replace(/^http:/, 'https:'),
          trackCount: Number(m.num0 || 0),
          description: m.subtitle || '我喜欢的音乐',
          creator: profile.nickname,
          source: 'qq',
        });
      }
    }

    // Created playlists
    const created = json?.data?.mydiss?.list || [];
    for (const d of created) {
      if (d.dissid) {
        playlists.push({
          id: String(d.dissid),
          name: d.title || '未命名歌单',
          coverUrl: (d.picurl || '').replace(/^http:/, 'https:'),
          trackCount: Number(d.subtitle?.match(/\d+/)?.[0] || 0),
          description: d.subtitle || '',
          creator: profile.nickname,
          source: 'qq',
        });
      }
    }
  } catch {}

  // Also fetch user's collected playlists
  try {
    const url = `https://c.y.qq.com/fav/fcgi-bin/fcg_get_profile_order_asset.fcg?format=json&inCharset=utf-8&outCharset=utf-8&cid=205360956&userid=${encodeURIComponent(
      qqState.uin
    )}&reqtype=3&sin=0&ein=30`;
    const res = await fetch(url, { headers: qqHeaders() });
    const json = await res.json();
    const favs = json?.data?.cdlist || [];
    for (const d of favs) {
      const id = String(d.dissid || '');
      if (id && !playlists.some((p) => p.id === id)) {
        playlists.push({
          id,
          name: d.dissname || '收藏歌单',
          coverUrl: (d.logo || '').replace(/^http:/, 'https:'),
          trackCount: Number(d.songnum || 0),
          description: d.nickname ? `创建者：${d.nickname}` : '',
          creator: d.nickname || '',
          source: 'qq',
        });
      }
    }
  } catch {}

  return { loggedIn: true, profile, playlists };
}

export function registerQqRoutes(app) {
  app.get('/api/qq/account', async (_req, res) => {
    try {
      const data = await fetchQqProfileAndPlaylists();
      res.json(data);
    } catch (err) {
      res.json({ loggedIn: Boolean(qqState.uin && qqState.keyst), profile: null, playlists: [], error: err.message });
    }
  });

  app.post('/api/qq/login/cookie', async (req, res) => {
    try {
      const cookie = String(req.body?.cookie || '').trim();
      if (!cookie) return res.status(400).json({ error: 'Cookie 不能为空' });
      saveCookie(cookie);
      if (!qqState.uin || !qqState.keyst) {
        return res.status(400).json({
          error: 'Cookie 中缺少 uin 或 qm_keyst / qqmusic_key 字段',
        });
      }
      const data = await fetchQqProfileAndPlaylists();
      res.json({ ok: true, ...data });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/qq/logout', (_req, res) => {
    saveCookie('');
    res.json({ ok: true });
  });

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

  // Independent multi-platform search for LX Source tab (tx / kw / kg)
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
      // Default tx (QQ Music catalog, mapped for LX direct playback)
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

  app.get('/api/qq/toplists', async (_req, res) => {
    try {
      const data = await qqMusicu({
        toplist: {
          module: 'musicToplist.ToplistInfoServer',
          method: 'GetAll',
          param: {},
        },
      });
      const groups = data?.toplist?.data?.group || [];
      const playlists = [];
      for (const g of groups) {
        for (const t of g.toplist || []) {
          playlists.push({
            id: `top_${t.topId}`,
            name: t.title || 'QQ 榜单',
            coverUrl: (t.frontPicUrl || t.headPicUrl || '').replace(/^http:/, 'https:'),
            description: t.updateKey || t.intro || '',
            trackCount: Number(t.totalNum || 0),
            source: 'qq',
          });
        }
      }
      res.json({ playlists: playlists.slice(0, 24) });
    } catch (err) {
      res.status(500).json({ error: err.message, playlists: [] });
    }
  });

  app.get('/api/qq/playlist/tracks', async (req, res) => {
    try {
      const id = String(req.query.id || '').trim();
      if (!id) return res.status(400).json({ error: 'missing id' });

      // TopList format: top_<topId>
      if (id.startsWith('top_')) {
        const topId = Number(id.slice(4));
        const data = await qqMusicu({
          detail: {
            module: 'musicToplist.ToplistInfoServer',
            method: 'GetDetail',
            param: { topId, offset: 0, num: 100 },
          },
        });
        const info = data?.detail?.data?.data || {};
        const list = data?.detail?.data?.songInfoList || [];
        return res.json({
          playlist: {
            id,
            name: info.title || 'QQ 榜单',
            coverUrl: (info.frontPicUrl || info.headPicUrl || '').replace(/^http:/, 'https:'),
            description: info.intro || '',
            creator: 'QQ 音乐官方榜',
            trackCount: list.length,
            source: 'qq',
          },
          songs: list.map(normalizeQqSong),
        });
      }

      // Normal user/collected playlist
      const url = `https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&disstid=${encodeURIComponent(
        id
      )}&format=json&inCharset=utf8&outCharset=utf-8`;
      const resp = await fetch(url, { headers: qqHeaders() });
      const json = await resp.json();
      const cd = json?.cdlist?.[0];
      if (!cd) {
        return res.json({ playlist: null, songs: [] });
      }
      const songs = (cd.songlist || []).map(normalizeQqSong);
      res.json({
        playlist: {
          id,
          name: cd.dissname || 'QQ 歌单',
          coverUrl: (cd.logo || '').replace(/^http:/, 'https:'),
          description: (cd.desc || '').replace(/<[^>]+>/g, ''),
          creator: cd.nickname || '',
          trackCount: songs.length,
          source: 'qq',
        },
        songs,
      });
    } catch (err) {
      res.status(500).json({ error: err.message, playlist: null, songs: [] });
    }
  });

  app.get('/api/qq/song/url', async (req, res) => {
    try {
      const mid = String(req.query.mid || '').trim();
      const quality = String(req.query.quality || '320k');
      if (!mid) return res.status(400).json({ error: 'missing mid' });

      const tiers =
        quality === 'flac'
          ? [
              { prefix: 'F000', ext: '.flac', label: 'flac', bitrate: 999 },
              { prefix: 'M800', ext: '.mp3', label: '320k', bitrate: 320 },
              { prefix: 'M500', ext: '.mp3', label: '128k', bitrate: 128 },
              { prefix: 'C400', ext: '.m4a', label: '128k', bitrate: 128 },
            ]
          : quality === '320k'
          ? [
              { prefix: 'M800', ext: '.mp3', label: '320k', bitrate: 320 },
              { prefix: 'M500', ext: '.mp3', label: '128k', bitrate: 128 },
              { prefix: 'C400', ext: '.m4a', label: '128k', bitrate: 128 },
            ]
          : [
              { prefix: 'M500', ext: '.mp3', label: '128k', bitrate: 128 },
              { prefix: 'C400', ext: '.m4a', label: '128k', bitrate: 128 },
            ];

      for (const tier of tiers) {
        const filename = `${tier.prefix}${mid}${mid}${tier.ext}`;
        const data = await qqMusicu({
          req: {
            module: 'vkey.GetVkeyServer',
            method: 'CgiGetVkey',
            param: {
              guid: '1429839143',
              songmid: [mid],
              songtype: [0],
              filename: [filename],
              uin: qqState.uin || '0',
              loginflag: 1,
              platform: '20',
            },
          },
        });
        const info = data?.req?.data?.midurlinfo?.[0];
        const sip = data?.req?.data?.sip?.[0] || 'https://ws.stream.qqmusic.qq.com/';
        if (info && info.purl) {
          return res.json({
            url: `${sip.replace(/^http:/, 'https:')}${info.purl}`,
            quality: tier.label,
            bitrate: tier.bitrate,
            type: tier.ext.slice(1),
          });
        }
      }

      res.json({ url: null, quality: null, bitrate: 0, type: '' });
    } catch (err) {
      res.status(500).json({ error: err.message, url: null });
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
