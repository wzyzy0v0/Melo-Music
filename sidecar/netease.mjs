import path from 'node:path';
import neteaseApi from '@neteasecloudmusicapienhanced/api';
import { initDataDir } from './paths.mjs';
import { readSecretJson, writeSecretJson } from './secret-store.mjs';

const DATA_DIR = initDataDir();
const SESSION_FILE = path.join(DATA_DIR, 'netease_session.json');

let savedCookie = String(readSecretJson(SESSION_FILE, {})?.cookie || '');

const HOME_FEED_CACHE_TTL_MS = 3 * 60 * 1000;
const HOME_FEED_CACHE_MAX = 8;
const homeFeedCache = new Map();

const SONG_URL_CACHE_TTL_MS = 10 * 60 * 1000;
const SONG_URL_CACHE_MAX = 200;
const songUrlCache = new Map();

function clearNeteaseCaches() {
  homeFeedCache.clear();
  songUrlCache.clear();
}

function getCookieTag() {
  return savedCookie ? savedCookie.slice(-16) : 'anon';
}

function saveCookie(cookie) {
  savedCookie = cookie || '';
  clearNeteaseCaches();
  try {
    writeSecretJson(SESSION_FILE, { cookie: savedCookie });
  } catch (err) {
    console.warn('[Netease] Failed to persist cookie:', err.message);
  }
}

function upgradeCoverUrl(url) {
  if (!url) return '';
  const clean = url.replace(/^http:\/\//i, 'https://').split('?param=')[0];
  return `${clean}?param=1080y1080`;
}

function normalizeSong(raw) {
  const ar = raw.ar || raw.artists || [];
  const al = raw.al || raw.album || {};
  const discRaw = raw.cd ? String(raw.cd).trim() : raw.disc ? String(raw.disc).trim() : '';
  return {
    id: `ncm_${raw.id}`,
    rawId: String(raw.id),
    source: 'netease',
    title: raw.name || '未知歌曲',
    artist: ar.map((a) => a.name).filter(Boolean).join(' / ') || '未知艺术家',
    artists: ar
      .filter((a) => a && a.name)
      .map((a) => ({ id: a.id ? String(a.id) : undefined, name: a.name })),
    album: al.name || '',
    albumId: al.id ? String(al.id) : undefined,
    disc: discRaw || undefined,
    trackNo: typeof raw.no === 'number' && raw.no > 0 ? raw.no : undefined,
    durationMs: raw.dt || raw.duration || 0,
    coverUrl: upgradeCoverUrl(al.picUrl || raw.picUrl || ''),
    fee: raw.fee ?? 0,
    mv: raw.mv || 0,
    privilege: raw.privilege || null,
  };
}

async function callApi(fnName, params = {}) {
  const fn = neteaseApi[fnName];
  if (typeof fn !== 'function') {
    throw new Error(`Netease API method not found: ${fnName}`);
  }
  const result = await fn({
    ...params,
    cookie: params.cookie ?? savedCookie,
  });
  return result?.body || result;
}

export function registerNeteaseRoutes(app) {
  app.get('/api/netease/account', async (_req, res) => {
    try {
      if (!savedCookie) {
        return res.json({ loggedIn: false, profile: null });
      }
      const status = await callApi('login_status');
      const profile = status?.data?.profile || null;
      const account = status?.data?.account || null;
      if (!profile) {
        return res.json({ loggedIn: false, profile: null });
      }
      res.json({
        loggedIn: true,
        profile: {
          userId: profile.userId,
          nickname: profile.nickname,
          avatarUrl: upgradeCoverUrl(profile.avatarUrl),
          signature: profile.signature || '',
          vipType: profile.vipType || account?.vipType || 0,
        },
      });
    } catch (err) {
      res.status(500).json({ error: err.message, loggedIn: false });
    }
  });

  app.post('/api/netease/login/qr/create', async (_req, res) => {
    try {
      const keyRes = await callApi('login_qr_key', { timestamp: Date.now() });
      const key = keyRes?.data?.unikey;
      if (!key) throw new Error('无法获取网易云二维码 key');
      const qrRes = await callApi('login_qr_create', {
        key,
        qrimg: true,
        timestamp: Date.now(),
      });
      res.json({
        key,
        qrurl: qrRes?.data?.qrurl || '',
        qrimg: qrRes?.data?.qrimg || '',
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/netease/login/qr/check', async (req, res) => {
    try {
      const key = String(req.query.key || '');
      if (!key) return res.status(400).json({ error: 'missing key' });
      const checkRes = await callApi('login_qr_check', {
        key,
        timestamp: Date.now(),
      });
      if (checkRes?.code === 803 && checkRes.cookie) {
        saveCookie(checkRes.cookie);
      }
      res.json({
        code: checkRes?.code,
        message: checkRes?.message || '',
        nickname: checkRes?.nickname || '',
        avatarUrl: checkRes?.avatarUrl || '',
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/netease/login/cookie', async (req, res) => {
    try {
      const cookie = String(req.body?.cookie || '').trim();
      if (!cookie) return res.status(400).json({ error: 'Cookie 不能为空' });
      saveCookie(cookie);
      const status = await callApi('login_status');
      const profile = status?.data?.profile || null;
      res.json({ ok: Boolean(profile), profile });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/netease/logout', async (_req, res) => {
    try {
      if (savedCookie) {
        await callApi('logout').catch(() => {});
      }
      saveCookie('');
      res.json({ ok: true });
    } catch (err) {
      saveCookie('');
      res.json({ ok: true, warning: err.message });
    }
  });

  app.get('/api/netease/recommend/songs', async (_req, res) => {
    try {
      const data = await callApi('recommend_songs');
      const list = data?.data?.dailySongs || [];
      res.json({ songs: list.map(normalizeSong) });
    } catch (err) {
      res.status(500).json({ error: err.message, songs: [] });
    }
  });

  app.get('/api/netease/recommend/playlists', async (req, res) => {
    try {
      const limit = Number(req.query.limit) || 18;
      const [resData, persData] = await Promise.all([
        callApi('recommend_resource').catch(() => null),
        callApi('personalized', { limit }).catch(() => null),
      ]);
      const seen = new Set();
      const playlists = [];
      for (const p of resData?.recommend || []) {
        const id = String(p.id || '');
        if (!id || seen.has(id)) continue;
        seen.add(id);
        playlists.push({
          id,
          name: p.name,
          coverUrl: upgradeCoverUrl(p.picUrl || p.coverImgUrl),
          playCount: p.playcount || p.playCount || 0,
          trackCount: p.trackCount || 0,
          description: p.copywriter || '',
        });
      }
      for (const p of persData?.result || []) {
        const id = String(p.id || '');
        if (!id || seen.has(id)) continue;
        seen.add(id);
        playlists.push({
          id,
          name: p.name,
          coverUrl: upgradeCoverUrl(p.picUrl || p.coverImgUrl),
          playCount: p.playCount || p.playcount || 0,
          trackCount: p.trackCount || 0,
          description: p.copywriter || '',
        });
      }
      res.json({ playlists });
    } catch (err) {
      res.status(500).json({ error: err.message, playlists: [] });
    }
  });

  app.get('/api/netease/home/feed', async (req, res) => {
    const seedIdParam = String(req.query.seedId || '').trim();
    const fresh = String(req.query.fresh || '') === '1';
    const feedCacheKey = `${getCookieTag()}:${seedIdParam || 'default'}`;
    if (!fresh) {
      const cached = homeFeedCache.get(feedCacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return res.json(cached.payload);
      }
    }
    const mapPlaylist = (p) => ({
      id: String(p.id),
      name: p.name || '',
      coverUrl: upgradeCoverUrl(p.picUrl || p.coverImgUrl),
      playCount: p.playcount || p.playCount || 0,
      trackCount: p.trackCount || 0,
      description: p.copywriter || '',
    });

    try {
      const [dailyData, fmData, resourceData, persData, stylePrefData, earlySimiData] =
        await Promise.all([
          callApi('recommend_songs').catch(() => null),
          callApi('personal_fm').catch(() => null),
          callApi('recommend_resource').catch(() => null),
          callApi('personalized', { limit: 18 }).catch(() => null),
          callApi('style_preference').catch(() => null),
          seedIdParam
            ? callApi('simi_song', { id: seedIdParam }).catch(() => null)
            : Promise.resolve(null),
        ]);

      const dailySongs = (dailyData?.data?.dailySongs || []).map(normalizeSong);
      const fmSongs = (fmData?.data || []).map(normalizeSong);

      const seen = new Set();
      const playlists = [];
      const personalizedRecs = (resourceData?.recommend || []).map(mapPlaylist);
      for (const pl of personalizedRecs) {
        if (!seen.has(pl.id)) {
          seen.add(pl.id);
          playlists.push(pl);
        }
      }
      for (const p of persData?.result || []) {
        const pl = mapPlaylist(p);
        if (!seen.has(pl.id)) {
          seen.add(pl.id);
          playlists.push(pl);
        }
      }

      const radarPlaylist =
        playlists.find((p) => /私人雷达|雷达/.test(p.name)) ||
        personalizedRecs[0] ||
        playlists[0] ||
        null;

      const simiSeedId = seedIdParam || dailySongs[0]?.rawId || fmSongs[0]?.rawId || '';
      const rawTags = stylePrefData?.data?.tagPreferenceVos || [];
      const topStyle = rawTags.find((t) => t?.tagId && t?.tagName) || null;

      const [simiData, styleSongsData] = await Promise.all([
        seedIdParam
          ? Promise.resolve(earlySimiData)
          : simiSeedId
          ? callApi('simi_song', { id: simiSeedId }).catch(() => null)
          : Promise.resolve(null),
        topStyle
          ? callApi('style_song', { tagId: topStyle.tagId, size: 20, cursor: 0 }).catch(() => null)
          : Promise.resolve(null),
      ]);

      const simiSongs = (simiData?.songs || []).map(normalizeSong);
      const styleSongsRaw = styleSongsData?.data?.songs || [];
      const styleCard =
        topStyle && styleSongsRaw.length > 0
          ? {
              tagId: String(topStyle.tagId),
              tagName: String(topStyle.tagName),
              title: `${topStyle.tagName}日推`,
              songs: styleSongsRaw.map(normalizeSong),
            }
          : null;

      const payload = {
        dailySongs,
        fmSongs,
        simiSongs,
        styleCard,
        radarPlaylist,
        playlists,
      };
      if (dailySongs.length > 0 || playlists.length > 0) {
        if (homeFeedCache.has(feedCacheKey)) homeFeedCache.delete(feedCacheKey);
        homeFeedCache.set(feedCacheKey, {
          payload,
          expiresAt: Date.now() + HOME_FEED_CACHE_TTL_MS,
        });
        if (homeFeedCache.size > HOME_FEED_CACHE_MAX) {
          const oldest = homeFeedCache.keys().next().value;
          if (oldest) homeFeedCache.delete(oldest);
        }
      }
      res.json(payload);
    } catch (err) {
      res.status(500).json({
        error: err.message,
        dailySongs: [],
        fmSongs: [],
        simiSongs: [],
        styleCard: null,
        radarPlaylist: null,
        playlists: [],
      });
    }
  });

  app.get('/api/netease/user/playlists', async (req, res) => {
    try {
      const uid = String(req.query.uid || '');
      if (!uid) return res.status(400).json({ error: 'missing uid' });
      const data = await callApi('user_playlist', { uid, limit: 60 });
      const playlists = (data?.playlist || []).map((p) => ({
        id: String(p.id),
        name: p.name,
        coverUrl: upgradeCoverUrl(p.coverImgUrl),
        playCount: p.playCount || 0,
        trackCount: p.trackCount || 0,
        description: p.description || '',
        creator: p.creator?.nickname || '',
      }));
      res.json({ playlists });
    } catch (err) {
      res.status(500).json({ error: err.message, playlists: [] });
    }
  });

  app.get('/api/netease/playlist/tracks', async (req, res) => {
    try {
      const id = String(req.query.id || '');
      const limit = Number(req.query.limit) || 200;
      const offset = Number(req.query.offset) || 0;
      if (!id) return res.status(400).json({ error: 'missing id' });
      const [detail, trackRes] = await Promise.all([
        callApi('playlist_detail', { id }).catch(() => null),
        callApi('playlist_track_all', { id, limit, offset }),
      ]);
      const songs = (trackRes?.songs || []).map(normalizeSong);
      const pl = detail?.playlist;
      res.json({
        playlist: pl
          ? {
              id: String(pl.id),
              name: pl.name,
              coverUrl: upgradeCoverUrl(pl.coverImgUrl),
              description: pl.description || '',
              trackCount: pl.trackCount || songs.length,
              creator: pl.creator?.nickname || '',
              creatorAvatar: upgradeCoverUrl(pl.creator?.avatarUrl || ''),
              tags: Array.isArray(pl.tags) ? pl.tags.filter(Boolean) : [],
              playCount: Number(pl.playCount || 0),
              subscribedCount: Number(pl.subscribedCount || 0),
              updateTime: Number(pl.trackUpdateTime || pl.updateTime || 0),
              commentCount: Number(pl.commentCount || 0),
            }
          : null,
        songs,
      });
    } catch (err) {
      res.status(500).json({ error: err.message, songs: [] });
    }
  });

  app.get('/api/netease/search', async (req, res) => {
    try {
      const keywords = String(req.query.keywords || '').trim();
      const limit = Number(req.query.limit) || 30;
      const offset = Number(req.query.offset) || 0;
      if (!keywords) return res.json({ songs: [], total: 0 });
      const data = await callApi('cloudsearch', { keywords, type: 1, limit, offset });
      const songs = (data?.result?.songs || []).map(normalizeSong);
      res.json({
        songs,
        total: data?.result?.songCount || songs.length,
      });
    } catch (err) {
      res.status(500).json({ error: err.message, songs: [] });
    }
  });

  app.get('/api/netease/song/url', async (req, res) => {
    try {
      const id = String(req.query.id || '');
      const level = String(req.query.level || 'exhigh');
      const fresh = String(req.query.fresh || '') === '1';
      if (!id) return res.status(400).json({ error: 'missing id' });
      const urlCacheKey = `${id}:${level}:${getCookieTag()}`;
      if (!fresh) {
        const cached = songUrlCache.get(urlCacheKey);
        if (cached && cached.expiresAt > Date.now()) {
          return res.json(cached.payload);
        }
      }
      const data = await callApi('song_url_v1', { id, level });
      const item = data?.data?.[0];
      if (!item || !item.url) {
        return res.json({ url: null, isTrial: false, level: null, bitrate: 0 });
      }
      const payload = {
        url: item.url.replace(/^http:\/\//i, 'https://'),
        level: item.level || null,
        bitrate: Math.round((item.br || 0) / 1000),
        type: item.type || 'mp3',
        isTrial: Boolean(item.freeTrialInfo),
        freeTrialInfo: item.freeTrialInfo || null,
      };
      if (!payload.isTrial && payload.url) {
        if (songUrlCache.has(urlCacheKey)) songUrlCache.delete(urlCacheKey);
        songUrlCache.set(urlCacheKey, {
          payload,
          expiresAt: Date.now() + SONG_URL_CACHE_TTL_MS,
        });
        if (songUrlCache.size > SONG_URL_CACHE_MAX) {
          const oldest = songUrlCache.keys().next().value;
          if (oldest) songUrlCache.delete(oldest);
        }
      }
      res.json(payload);
    } catch (err) {
      res.status(500).json({ error: err.message, url: null });
    }
  });

  // Query real available qualities for a NetEase track (only returns qualities this song actually has!)
  app.get('/api/netease/song/qualities', async (req, res) => {
    try {
      const id = String(req.query.id || '');
      if (!id) return res.status(400).json({ error: 'missing id', qualities: [] });
      const data = await callApi('song_music_detail', { id });
      const d = data?.data || {};
      const fmtSize = (bytes) =>
        bytes ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : '';
      const fmtSr = (sr) => (sr ? `${(sr / 1000).toFixed(1).replace(/\.0$/, '')}kHz` : '');

      const candidates = [
        { key: 'l', id: 'standard', label: '标准', tag: '标准', tier: 'std' },
        { key: 'h', id: 'exhigh', label: '极高', tag: 'HQ', tier: 'hq' },
        { key: 'sq', id: 'lossless', label: '无损 FLAC', tag: 'SQ', tier: 'sq' },
        { key: 'hr', id: 'hires', label: 'Hi-Res', tag: 'Hi-Res', tier: 'hires' },
        { key: 'je', id: 'jyeffect', label: '高清臻音', tag: '臻音', tier: 'master' },
        { key: 'sk', id: 'sky', label: '沉浸环绕声 (杜比/空间)', tag: '空间', tier: 'master' },
        { key: 'jm', id: 'jymaster', label: '超清母带', tag: '母带', tier: 'master' },
      ];

      const qualities = [];
      for (const c of candidates) {
        const info = d[c.key];
        if (info && (info.br || info.size)) {
          const br = info.br ? `${Math.round(info.br / 1000)}kbps` : '';
          const desc = [fmtSr(info.sr), br, fmtSize(info.size)].filter(Boolean).join(' · ');
          qualities.push({
            id: c.id,
            label: c.label,
            tag: c.tag,
            tier: c.tier,
            desc,
          });
        }
      }

      res.json({ qualities });
    } catch (err) {
      res.status(500).json({ error: err.message, qualities: [] });
    }
  });

  app.get('/api/netease/lyric', async (req, res) => {
    try {
      const id = String(req.query.id || '');
      if (!id) return res.status(400).json({ error: 'missing id' });
      const data = await callApi('lyric_new', { id });
      res.json({
        lrc: data?.lrc?.lyric || '',
        yrc: data?.yrc?.lyric || '',
        tlyric: data?.tlyric?.lyric || '',
        ytlrc: data?.ytlrc?.lyric || '',
        romalrc: data?.romalrc?.lyric || '',
        yromalrc: data?.yromalrc?.lyric || '',
      });
    } catch (err) {
      res.status(500).json({ error: err.message, lrc: '', yrc: '' });
    }
  });

  app.get('/api/netease/artist/detail', async (req, res) => {
    try {
      const id = String(req.query.id || '');
      const name = String(req.query.name || '').trim();
      let artistId = id;
      if (!artistId && name) {
        const sr = await callApi('cloudsearch', { keywords: name, type: 100, limit: 1 });
        artistId = sr?.result?.artists?.[0]?.id ? String(sr.result.artists[0].id) : '';
      }
      if (!artistId) return res.status(404).json({ error: '未找到该歌手' });

      const [artistRes, albumsRes, descRes, detailRes, simiRes] = await Promise.all([
        callApi('artists', { id: artistId }),
        callApi('artist_album', { id: artistId, limit: 36 }).catch(() => ({ hotAlbums: [] })),
        callApi('artist_desc', { id: artistId }).catch(() => null),
        callApi('artist_detail', { id: artistId }).catch(() => null),
        callApi('simi_artist', { id: artistId }).catch(() => null),
      ]);
      const ar = artistRes?.artist || {};
      const detailArtist = detailRes?.data?.artist || {};
      const identifyDesc = String(detailRes?.data?.identify?.imageDesc || '').trim();
      const secondaryIds = Array.isArray(detailRes?.data?.secondaryExpertIdentiy)
        ? detailRes.data.secondaryExpertIdentiy
            .map((it) => String(it?.expertIdentiyName || '').trim())
            .filter(Boolean)
        : [];
      const identities = [identifyDesc, ...secondaryIds].filter(Boolean).slice(0, 4);
      const alias = Array.isArray(ar.alias)
        ? ar.alias.filter(Boolean).map(String)
        : Array.isArray(detailArtist.alias)
        ? detailArtist.alias.filter(Boolean).map(String)
        : [];
      const bannerRaw = detailArtist.cover || detailArtist.avatar || '';
      const bannerUrl = bannerRaw ? upgradeCoverUrl(bannerRaw) : '';
      const introduction = Array.isArray(descRes?.introduction)
        ? descRes.introduction
            .map((item) => ({
              title: String(item?.ti || '').trim(),
              text: String(item?.txt || '').trim(),
            }))
            .filter((item) => item.title || item.text)
        : [];
      const similarArtists = Array.isArray(simiRes?.artists)
        ? simiRes.artists.slice(0, 12).map((s) => ({
            id: String(s.id),
            name: String(s.name || ''),
            avatarUrl: upgradeCoverUrl(s.img1v1Url || s.picUrl || ''),
            albumSize: Number(s.albumSize || 0),
            musicSize: Number(s.musicSize || 0),
          }))
        : [];
      res.json({
        artist: {
          id: String(ar.id || artistId),
          name: ar.name || detailArtist.name || name,
          avatarUrl: upgradeCoverUrl(ar.img1v1Url || ar.picUrl || detailArtist.avatar || ''),
          bannerUrl,
          alias,
          identities,
          briefDesc: String(descRes?.briefDesc || ar.briefDesc || detailArtist.briefDesc || '').trim(),
          introduction,
          musicSize: ar.musicSize || detailArtist.musicSize || 0,
          albumSize: ar.albumSize || detailArtist.albumSize || 0,
        },
        songs: (artistRes?.hotSongs || []).map(normalizeSong),
        albums: (albumsRes?.hotAlbums || []).map((al) => ({
          id: String(al.id),
          name: al.name,
          coverUrl: upgradeCoverUrl(al.picUrl),
          publishTime: al.publishTime || 0,
          size: al.size || 0,
          type: al.type || '',
          subType: al.subType || '',
          artistName: al.artist?.name || ar.name || '',
        })),
        similarArtists,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/netease/album/detail', async (req, res) => {
    try {
      const id = String(req.query.id || '');
      const name = String(req.query.name || '').trim();
      let albumId = id;
      if (!albumId && name) {
        const sr = await callApi('cloudsearch', { keywords: name, type: 10, limit: 1 });
        albumId = sr?.result?.albums?.[0]?.id ? String(sr.result.albums[0].id) : '';
      }
      if (!albumId) return res.status(404).json({ error: '未找到该专辑' });

      const data = await callApi('album', { id: albumId });
      const al = data?.album || {};
      const artistIdForMore = al.artist?.id ? String(al.artist.id) : '';
      let moreAlbums = [];
      if (artistIdForMore) {
        try {
          const moreRes = await callApi('artist_album', { id: artistIdForMore, limit: 12 });
          moreAlbums = (moreRes?.hotAlbums || [])
            .filter((item) => String(item.id) !== String(al.id || albumId))
            .slice(0, 8)
            .map((item) => ({
              id: String(item.id),
              name: item.name,
              coverUrl: upgradeCoverUrl(item.picUrl),
              publishTime: item.publishTime || 0,
              size: item.size || 0,
              type: item.type || '',
              subType: item.subType || '',
              artistName: item.artist?.name || al.artist?.name || '',
            }));
        } catch {}
      }
      res.json({
        album: {
          id: String(al.id || albumId),
          name: al.name || name,
          coverUrl: upgradeCoverUrl(al.picUrl || ''),
          artistName: al.artist?.name || '',
          artistId: artistIdForMore || undefined,
          artistAvatar: upgradeCoverUrl(al.artist?.img1v1Url || al.artist?.picUrl || ''),
          publishTime: al.publishTime || 0,
          company: al.company || '',
          subType: al.subType || '',
          description: al.description || '',
          commentCount: Number(al.info?.commentCount || 0),
        },
        songs: (data?.songs || []).map(normalizeSong),
        moreAlbums,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  async function resolveNeteaseSongId(id, keyword) {
    const cleanId = String(id || '').trim();
    if (/^\d+$/.test(cleanId)) return cleanId;
    const kw = String(keyword || '').trim();
    if (!kw) return '';
    try {
      const sr = await callApi('cloudsearch', { keywords: kw, type: 1, limit: 1 });
      const firstId = sr?.result?.songs?.[0]?.id;
      return firstId ? String(firstId) : '';
    } catch {
      return '';
    }
  }

  function normalizeComment(c) {
    const u = c?.user || {};
    const rep = Array.isArray(c?.beReplied) && c.beReplied[0] ? c.beReplied[0] : null;
    return {
      id: String(c?.commentId || `${u.userId || ''}_${c?.time || ''}`),
      content: String(c?.content || ''),
      time: Number(c?.time || 0),
      timeStr: String(c?.timeStr || ''),
      likedCount: Number(c?.likedCount || 0),
      user: {
        nickname: String(u.nickname || '网易云用户'),
        avatarUrl: upgradeCoverUrl(u.avatarUrl || ''),
        vipType: Number(u.vipType || 0),
      },
      beReplied: rep
        ? {
            user: String(rep.user?.nickname || '网易云用户'),
            content: String(rep.content || ''),
          }
        : undefined,
    };
  }

  app.get('/api/netease/song/comments', async (req, res) => {
    try {
      const songId = await resolveNeteaseSongId(req.query.id, req.query.keyword);
      if (!songId) {
        return res.json({ songId: '', total: 0, more: false, hotComments: [], comments: [] });
      }
      const limit = Math.min(50, Math.max(5, Number(req.query.limit || 20)));
      const offset = Math.max(0, Number(req.query.offset || 0));
      const data = await callApi('comment_music', { id: songId, limit, offset });
      res.json({
        songId,
        total: Number(data?.total || 0),
        more: Boolean(data?.more),
        hotComments: Array.isArray(data?.hotComments)
          ? data.hotComments.map(normalizeComment)
          : [],
        comments: Array.isArray(data?.comments) ? data.comments.map(normalizeComment) : [],
      });
    } catch (err) {
      res.status(500).json({
        error: err.message,
        songId: '',
        total: 0,
        more: false,
        hotComments: [],
        comments: [],
      });
    }
  });

  app.get('/api/netease/resource/comments', async (req, res) => {
    try {
      const type = String(req.query.type || '').trim();
      const id = String(req.query.id || '').trim();
      if (!id || (type !== 'album' && type !== 'playlist')) {
        return res.status(400).json({ error: '参数错误', total: 0, more: false, hotComments: [], comments: [] });
      }
      const limit = Math.min(50, Math.max(5, Number(req.query.limit || 20)));
      const offset = Math.max(0, Number(req.query.offset || 0));
      const data =
        type === 'album'
          ? await callApi('comment_album', { id, limit, offset })
          : await callApi('comment_playlist', { id, limit, offset });
      res.json({
        total: Number(data?.total || 0),
        more: Boolean(data?.more),
        hotComments: Array.isArray(data?.hotComments)
          ? data.hotComments.map(normalizeComment)
          : [],
        comments: Array.isArray(data?.comments) ? data.comments.map(normalizeComment) : [],
      });
    } catch (err) {
      res.status(500).json({
        error: err.message,
        total: 0,
        more: false,
        hotComments: [],
        comments: [],
      });
    }
  });

  app.get('/api/netease/user/record', async (req, res) => {
    try {
      const type = String(req.query.type || '1') === '0' ? 0 : 1;
      let uid = String(req.query.uid || '').trim();
      if (!uid) {
        if (!savedCookie) {
          return res.json({ loggedIn: false, type, items: [] });
        }
        const status = await callApi('login_status').catch(() => null);
        const profile = status?.data?.profile || null;
        if (!profile?.userId) {
          return res.json({ loggedIn: false, type, items: [] });
        }
        uid = String(profile.userId);
      }
      const data = await callApi('user_record', { uid, type });
      const rawList = type === 1 ? data?.weekData : data?.allData;
      const items = (Array.isArray(rawList) ? rawList : [])
        .filter((it) => it && it.song && it.song.id)
        .slice(0, 50)
        .map((it) => ({
          playCount: Number(it.playCount || 0),
          score: Number(it.score || 0),
          track: normalizeSong(it.song),
        }));
      res.json({ loggedIn: true, uid, type, items });
    } catch (err) {
      res.status(500).json({ loggedIn: Boolean(savedCookie), error: err.message, items: [] });
    }
  });

  app.get('/api/netease/song/wiki', async (req, res) => {
    try {
      const songId = await resolveNeteaseSongId(req.query.id, req.query.keyword);
      if (!songId) {
        return res.json({
          songId: '',
          title: '',
          artist: '',
          album: '',
          albumId: '',
          publishTime: 0,
          company: '',
          albumDesc: '',
          redCount: 0,
          redCountDesc: '',
          bpm: 0,
          language: '',
          genres: [],
          moodTags: [],
          maxQualityLabel: '',
          availableTiers: [],
          creators: [],
          awards: [],
          similarSongs: [],
          relatedPlaylists: [],
          tags: [],
          blocks: [],
        });
      }
      const [
        wikiRes,
        wikiInfoRes,
        detailRes,
        creatorsRes,
        redCountRes,
        musicDetailRes,
        simiSongRes,
        simiPlaylistRes,
      ] = await Promise.all([
        callApi('song_wiki_summary', { id: songId }).catch(() => null),
        callApi('song_wiki_info', { id: songId }).catch(() => null),
        callApi('song_detail', { ids: songId }).catch(() => null),
        callApi('song_creators', { id: songId }).catch(() => null),
        callApi('song_red_count', { id: songId }).catch(() => null),
        callApi('song_music_detail', { id: songId }).catch(() => null),
        callApi('simi_song', { id: songId }).catch(() => null),
        callApi('simi_playlist', { id: songId }).catch(() => null),
      ]);

      const song = detailRes?.songs?.[0] || {};
      const albumId = song?.al?.id ? String(song.al.id) : '';
      let albumDesc = '';
      let company = '';
      let publishTime = Number(song?.publishTime || 0);
      if (albumId) {
        const albRes = await callApi('album', { id: albumId }).catch(() => null);
        const alb = albRes?.album || {};
        albumDesc = String(alb.description || '').trim();
        company = String(alb.company || '').trim();
        if (!publishTime && alb.publishTime) publishTime = Number(alb.publishTime);
      }

      const tags = [];
      const blocks = [];
      let bpm = 0;
      let language = '';
      const genres = [];
      const moodTags = [];

      const rawBlocks = Array.isArray(wikiRes?.data?.blocks) ? wikiRes.data.blocks : [];
      for (const blk of rawBlocks) {
        const blkCode = String(blk?.code || '');
        const blockTitle = String(blk?.uiElement?.mainTitle?.title || blk?.title || '').trim();
        // Skip blocks that are returned via dedicated structured fields
        if (blkCode === 'SONG_PLAY_ABOUT_SIMILAR_SONG' || blkCode === 'SONG_PLAY_ABOUT_RELATED_PLAYLIST') {
          continue;
        }
        const creatives = Array.isArray(blk?.creatives) ? blk.creatives : [];
        const items = [];
        for (const cr of creatives) {
          const crType = String(cr?.creativeType || '');
          const label = String(cr?.uiElement?.mainTitle?.title || '').trim();
          const texts = [];
          if (Array.isArray(cr?.uiElement?.textLinks)) {
            for (const tl of cr.uiElement.textLinks) {
              if (tl?.text) texts.push(String(tl.text).trim());
            }
          }
          if (Array.isArray(cr?.uiElement?.descriptions)) {
            for (const d of cr.uiElement.descriptions) {
              if (d?.description) texts.push(String(d.description).trim());
            }
          }
          if (Array.isArray(cr?.resources)) {
            for (const rs of cr.resources) {
              const t = rs?.uiElement?.mainTitle?.title;
              if (t) texts.push(String(t).trim());
            }
          }
          if (crType === 'songTag' || label === '曲风') {
            for (const t of texts) if (t && !genres.includes(t)) genres.push(t);
            continue;
          }
          if (crType === 'songBizTag' || label === '推荐标签' || label === '情绪') {
            for (const t of texts) if (t && !moodTags.includes(t)) moodTags.push(t);
            continue;
          }
          if (crType === 'language' || label === '语种') {
            if (!language && texts[0]) language = texts[0];
            continue;
          }
          if (crType === 'bpm' || label === 'BPM') {
            const parsedBpm = Number.parseInt(String(texts[0] || ''), 10);
            if (!bpm && Number.isFinite(parsedBpm) && parsedBpm > 0) bpm = parsedBpm;
            continue;
          }
          if (crType === 'sheet' || label === '乐谱') {
            continue;
          }
          const value = texts.filter(Boolean).join(' · ');
          if (label && value) {
            if (value.length <= 28 && !value.includes('\n')) {
              tags.push({ label, value });
            }
            items.push(`${label}：${value}`);
          } else if (value) {
            items.push(value);
          } else if (label) {
            items.push(label);
          }
        }
        if (items.length > 0 && blockTitle) {
          blocks.push({ title: blockTitle, items });
        }
      }

      // Structured creators from song_creators (with fallback from song_wiki_info)
      const creators = [];
      const seenCreator = new Set();
      const pushCreator = (role, id, name, avatarUrl, signature) => {
        const cleanName = String(name || '').trim();
        const cleanRole = String(role || '').trim();
        if (!cleanName || !cleanRole) return;
        const key = `${cleanRole}|${cleanName}`;
        if (seenCreator.has(key) || creators.length >= 12) return;
        seenCreator.add(key);
        const cleanId = id && String(id) !== '0' ? String(id) : '';
        creators.push({
          role: cleanRole,
          id: cleanId || undefined,
          name: cleanName,
          avatarUrl: avatarUrl ? upgradeCoverUrl(String(avatarUrl)) : undefined,
          signature: signature ? String(signature).trim() : undefined,
        });
      };

      const roleVos = Array.isArray(creatorsRes?.data?.songCreatorsRoleVos)
        ? creatorsRes.data.songCreatorsRoleVos
        : [];
      for (const rv of roleVos) {
        const role = rv?.roleName || '';
        const list = Array.isArray(rv?.creatorMetaVOS) ? rv.creatorMetaVOS : [];
        for (const c of list) {
          const msg = Array.isArray(c?.artistMessage)
            ? c.artistMessage.find((m) => String(m).includes('代表作')) || ''
            : '';
          const sig = msg ? String(msg).replace(/^代表作[:：]\s*/, '').replace(/[「」]/g, '') : '';
          pushCreator(role, c?.artistId, c?.artistName, c?.artistPic, sig);
        }
      }

      const awards = [];
      const rnBlocks = Array.isArray(wikiInfoRes?.data?.blocks?.[0]?.rnData?.blocks)
        ? wikiInfoRes.data.blocks[0].rnData.blocks
        : [];
      for (const rb of rnBlocks) {
        const code = String(rb?.blockCode || '');
        const info = rb?.blockInfo;
        if (!info) continue;
        if (code === 'wikiSubBlockSongInfoVo' && creators.length === 0) {
          for (const el of info.wikiSubElementVos || []) {
            const role = el?.title || '';
            for (const m of el?.wikiSubMetaVos || []) {
              pushCreator(role, m?.id, m?.text, m?.imgUrl, '');
            }
          }
        }
        if (code === 'wikiSubBlockAwardRecordVo' || code === 'wikiSubBlockAlbumAwardRecordVo') {
          for (const el of info.wikiSubElementVos || []) {
            const t = String(el?.title || el?.content || '').trim();
            if (t && !awards.includes(t) && awards.length < 8) awards.push(t);
          }
        }
      }

      // Red heart count
      const redCount = Number(redCountRes?.data?.count || 0);
      const redCountDesc = String(redCountRes?.data?.countDesc || '').trim();

      // Audio quality tiers from song_music_detail
      const md = musicDetailRes?.data || {};
      const availableTiers = [];
      let maxQualityLabel = '';
      const tierDefs = [
        ['jm', '超清母带', (x) => (x?.sr ? `超清母带 ${Math.round(x.sr / 1000)}kHz` : '超清母带')],
        ['je', '沉浸环绕', (x) => (x?.sr ? `沉浸环绕 ${Math.round(x.sr / 1000)}kHz` : '沉浸环绕')],
        ['hr', 'Hi-Res', (x) => (x?.sr ? `Hi-Res ${Math.round(x.sr / 1000)}kHz` : 'Hi-Res')],
        ['sq', 'SQ 无损', (x) => (x?.br ? `SQ 无损 ${Math.round(x.br / 1000)}k` : 'SQ 无损')],
        ['h', 'HQ 320k', () => '极高 320kbps'],
        ['m', '标准 192k', () => '标准 192kbps'],
        ['l', '标准 128k', () => '标准 128kbps'],
      ];
      for (const [k, shortLabel, labelFn] of tierDefs) {
        if (md?.[k]) {
          availableTiers.push(shortLabel);
          if (!maxQualityLabel) maxQualityLabel = labelFn(md[k]);
        }
      }

      // Similar songs & related playlists
      const similarSongs = (Array.isArray(simiSongRes?.songs) ? simiSongRes.songs : [])
        .slice(0, 6)
        .map(normalizeSong)
        .filter((s) => s && s.id);

      const relatedPlaylists = (Array.isArray(simiPlaylistRes?.playlists) ? simiPlaylistRes.playlists : [])
        .slice(0, 4)
        .map((p) => ({
          id: String(p.id),
          name: String(p.name || ''),
          coverUrl: upgradeCoverUrl(p.coverImgUrl || ''),
          playCount: Number(p.playCount || 0),
          trackCount: Number(p.trackCount || 0),
          creator: String(p.creator?.nickname || ''),
        }))
        .filter((p) => p.id && p.name);

      res.json({
        songId,
        title: String(song?.name || ''),
        artist: Array.isArray(song?.ar)
          ? song.ar.map((a) => a.name).filter(Boolean).join(' / ')
          : '',
        album: String(song?.al?.name || ''),
        albumId,
        publishTime,
        company,
        albumDesc,
        redCount,
        redCountDesc,
        bpm,
        language,
        genres,
        moodTags,
        maxQualityLabel,
        availableTiers,
        creators,
        awards,
        similarSongs,
        relatedPlaylists,
        tags,
        blocks,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/netease/toplists', async (_req, res) => {
    try {
      const data = await callApi('toplist');
      const lists = (data?.list || []).slice(0, 16).map((p) => ({
        id: String(p.id),
        name: p.name,
        coverUrl: upgradeCoverUrl(p.coverImgUrl),
        description: p.updateFrequency || p.description || '',
        trackCount: p.trackCount || 0,
        playCount: p.playCount || 0,
      }));
      res.json({ playlists: lists });
    } catch (err) {
      res.status(500).json({ error: err.message, playlists: [] });
    }
  });

  app.get('/api/netease/cloud', async (req, res) => {
    try {
      const limit = Math.min(200, Math.max(10, Number(req.query.limit || 200)));
      const offset = Math.max(0, Number(req.query.offset || 0));
      const data = await callApi('user_cloud', { limit, offset });
      if (Number(data?.code) !== 200) {
        const expired = Number(data?.code) === 301;
        return res.status(expired ? 401 : 502).json({
          error: expired
            ? '网易云登录已失效，请重新登录后再试'
            : data?.message || `音乐云盘加载失败（错误码 ${data?.code ?? 'unknown'}）`,
          songs: [],
          count: 0,
        });
      }
      const rawList = Array.isArray(data?.data) ? data.data : [];
      const songs = rawList.map((item) => {
        const s = item.simpleSong || {};
        const rawId = String(item.songId || s.id || '');
        const arList = Array.isArray(s.ar) && s.ar.length > 0
          ? s.ar
          : [{ id: '', name: item.artist || '未知艺术家' }];
        const cover = upgradeCoverUrl(s.al?.picUrl || '');
        const dur = Number(s.dt || 0);
        return {
          id: `netease_${rawId}`,
          rawId,
          source: 'netease',
          title: item.songName || s.name || '未命名云盘歌曲',
          artist: arList.map((a) => a.name).filter(Boolean).join(' / ') || item.artist || '未知艺术家',
          artists: arList.map((a) => ({ id: a.id ? String(a.id) : undefined, name: a.name || '' })),
          album: item.album || s.al?.name || '音乐云盘',
          albumId: s.al?.id ? String(s.al.id) : undefined,
          coverUrl: cover,
          durationMs: dur,
          bitrateKbps: item.bitrate ? Math.round(Number(item.bitrate)) : undefined,
          lossless: (item.fileName || '').toLowerCase().endsWith('.flac') || (item.fileName || '').toLowerCase().endsWith('.wav'),
          format: (item.fileName || '').split('.').pop()?.toUpperCase() || undefined,
        };
      });
      res.json({
        songs,
        count: Number(data?.count || songs.length),
        size: String(data?.size || ''),
        maxSize: String(data?.maxSize || ''),
      });
    } catch (err) {
      res.status(500).json({ error: err.message, songs: [], count: 0 });
    }
  });

  app.get('/api/netease/personal_fm', async (req, res) => {
    try {
      const rawBatches = Number.parseInt(String(req.query.batches || '1'), 10);
      const batches = Number.isFinite(rawBatches) ? Math.max(1, Math.min(5, rawBatches)) : 1;
      const seen = new Set();
      const songs = [];
      let lastErr = null;
      let okCount = 0;

      for (let i = 0; i < batches; i++) {
        try {
          const data = await callApi('personal_fm', { timestamp: Date.now() + i * 17 });
          okCount += 1;
          for (const raw of data?.data || []) {
            const norm = normalizeSong(raw);
            if (!norm?.id || seen.has(norm.id)) continue;
            seen.add(norm.id);
            songs.push(norm);
          }
        } catch (err) {
          lastErr = err;
        }
      }

      // NetEase personal_fm often returns only 3-4 cached tracks per short window.
      // When callers request multiple batches, seamlessly enrich with similar songs
      // and daily recommendations so infinite FM starts rich and never dries up.
      const targetMin = batches >= 2 ? 12 : 0;
      if (songs.length > 0 && songs.length < targetMin) {
        const seedIds = songs.slice(0, 2).map((s) => s.rawId).filter(Boolean);
        const enrichTasks = seedIds.map((sid) =>
          callApi('simi_song', { id: sid }).catch(() => null)
        );
        enrichTasks.push(callApi('recommend_songs').catch(() => null));
        const results = await Promise.all(enrichTasks);
        const pool = [];
        for (const r of results) {
          const list = r?.songs || r?.data?.dailySongs || [];
          for (const raw of list) {
            const norm = normalizeSong(raw);
            if (!norm?.id || seen.has(norm.id)) continue;
            seen.add(norm.id);
            pool.push(norm);
          }
        }
        // Shuffle enrichment pool gently so consecutive refills feel fresh
        for (let i = pool.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          const tmp = pool[i];
          pool[i] = pool[j];
          pool[j] = tmp;
        }
        songs.push(...pool.slice(0, Math.max(0, 15 - songs.length)));
      }

      if (okCount === 0 && lastErr) {
        return res.status(500).json({ error: lastErr.message, songs: [] });
      }
      res.json({ songs });
    } catch (err) {
      res.status(500).json({ error: err.message, songs: [] });
    }
  });

  app.get('/api/netease/likelist', async (req, res) => {
    try {
      const uid = String(req.query.uid || '');
      if (!uid) return res.json({ ids: [] });
      const data = await callApi('likelist', { uid });
      res.json({ ids: (data?.ids || []).map((x) => String(x)) });
    } catch (err) {
      res.status(500).json({ error: err.message, ids: [] });
    }
  });

  app.post('/api/netease/like', async (req, res) => {
    try {
      const { id, like = true } = req.body || {};
      if (!id) return res.status(400).json({ error: 'missing id' });
      const data = await callApi('like', { id: String(id), like: Boolean(like) });
      res.json({ ok: data?.code === 200, code: data?.code });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/netease/playlist/add', async (req, res) => {
    try {
      const { pid, trackId, op = 'add' } = req.body || {};
      if (!pid || !trackId) return res.status(400).json({ error: 'missing pid or trackId' });
      const data = await callApi('playlist_tracks', {
        op,
        pid: String(pid),
        tracks: String(trackId),
      });
      res.json({
        ok: data?.body?.code === 200 || data?.status === 200 || data?.code === 200,
        message: data?.body?.message || '',
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.get('/api/netease/heartbeat', async (req, res) => {
    try {
      let id = String(req.query.id || '').trim();
      let pid = String(req.query.pid || '').trim();
      const keyword = String(req.query.keyword || '').trim();
      let tracks = [];

      // 0. Auto-resolve a seed song id from pid playlist if caller didn't pass one
      if (!id && pid) {
        try {
          const plData = await callApi('playlist_track_all', { id: pid, limit: 12, offset: 0 });
          const plSongs = Array.isArray(plData?.songs) ? plData.songs : [];
          if (plSongs.length > 0) {
            const pick = plSongs[Math.floor(Math.random() * Math.min(plSongs.length, 6))];
            if (pick?.id) id = String(pick.id);
          }
        } catch {}
      }

      // 1. Official NetEase Heartbeat Mode (playmode_intelligence_list) when song id + pid available
      if (id && pid) {
        try {
          const data = await callApi('playmode_intelligence_list', { id, pid, sid: id });
          const raw = Array.isArray(data?.data) ? data.data : [];
          tracks = raw
            .map((item) => item?.songInfo || item)
            .filter((s) => s && s.id)
            .map(normalizeSong);
        } catch {}
      }

      // 2. Fallback to similar songs for the given track id
      if (tracks.length === 0 && id) {
        try {
          const simi = await callApi('simi_song', { id });
          const raw = Array.isArray(simi?.songs) ? simi.songs : [];
          tracks = raw.map(normalizeSong);
        } catch {}
      }

      // 3. Fallback to daily recommendations when logged in
      if (tracks.length === 0) {
        try {
          const daily = await callApi('recommend_songs');
          const raw = Array.isArray(daily?.data?.dailySongs) ? daily.data.dailySongs : [];
          tracks = raw.map(normalizeSong);
        } catch {}
      }

      // 4. Cross-source fallback: search by seed keyword (artist / title)
      if (tracks.length === 0 && keyword) {
        try {
          const sr = await callApi('cloudsearch', { keywords: keyword, limit: 25, type: 1 });
          const raw = Array.isArray(sr?.result?.songs) ? sr.result.songs : [];
          tracks = raw.map(normalizeSong);
        } catch {}
      }

      res.json({ tracks });
    } catch (err) {
      res.status(500).json({ tracks: [], error: err.message });
    }
  });
}
