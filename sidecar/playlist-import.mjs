/**
 * Cross-platform playlist importer for Melo Sidecar.
 * Supports:
 * - NetEase Cloud Music (web / mobile / 163cn.tv shortlink)
 * - QQ Music (web / mobile / c6.y.qq.com shortlink)
 * - Kugou Music (kugou.com / t1.kugou.com shortlink)
 * - Kuwo Music (kuwo.cn / m.kuwo.cn)
 * - Apple Music (music.apple.com share link)
 * - Plain text lines ("Title - Artist")
 */

import { getSidecarToken } from './paths.mjs';
import { safeFetchRemote } from './security.mjs';

const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const UA_MOBILE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

async function fetchWithTimeout(url, options = {}, timeoutMs = 12000) {
  // Allow loopback only for internal sidecar calls (already protected by X-Melo-Token)
  if (/^http:\/\/127\.0\.0\.1:\d+\//i.test(String(url))) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, {
        redirect: 'manual',
        ...options,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }
  const { upstream } = await safeFetchRemote(url, {
    requireCoverHost: false,
    timeoutMs,
    method: options.method || 'GET',
    headers: options.headers || {},
    body: options.body,
  });
  return upstream;
}

function extractFirstUrl(text) {
  const match = String(text || '').match(/https?:\/\/[^\s<>"'，。！？；）】]+/i);
  return match ? match[0].replace(/[.,;!?)]+$/, '') : '';
}

async function resolveFinalUrl(rawUrl) {
  try {
    const res = await fetchWithTimeout(
      rawUrl,
      {
        method: 'GET',
        headers: { 'User-Agent': UA_MOBILE },
      },
      10000
    );
    const finalUrl = res.url || rawUrl;
    const html = await res.text().catch(() => '');
    return { finalUrl, html };
  } catch {
    return { finalUrl: rawUrl, html: '' };
  }
}

async function importNetease(id, localPort) {
  const token = getSidecarToken();
  const res = await fetchWithTimeout(
    `http://127.0.0.1:${localPort}/api/netease/playlist/tracks?id=${encodeURIComponent(id)}&limit=300`,
    token ? { headers: { 'X-Melo-Token': token } } : {}
  );
  const data = await res.json();
  if (!res.ok || !Array.isArray(data?.tracks) || data.tracks.length === 0) {
    throw new Error(data?.error || '未获取到网易云歌单曲目，请确认歌单为公开状态');
  }
  return {
    platform: 'netease',
    platformLabel: '网易云音乐',
    sourcePlaylistId: String(id),
    name: data.playlist?.name || `网易云歌单 ${id}`,
    coverUrl: data.playlist?.coverUrl || data.tracks[0]?.coverUrl || '',
    description: data.playlist?.description || '',
    tracks: data.tracks,
  };
}

async function importQq(id, localPort) {
  const token = getSidecarToken();
  const res = await fetchWithTimeout(
    `http://127.0.0.1:${localPort}/api/qq/playlist/tracks?id=${encodeURIComponent(id)}`,
    token ? { headers: { 'X-Melo-Token': token } } : {}
  );
  const data = await res.json();
  if (!res.ok || !Array.isArray(data?.tracks) || data.tracks.length === 0) {
    throw new Error(data?.error || '未获取到 QQ 音乐歌单曲目，请确认歌单为公开状态');
  }
  return {
    platform: 'qq',
    platformLabel: 'QQ 音乐',
    sourcePlaylistId: String(id),
    name: data.playlist?.name || `QQ 音乐歌单 ${id}`,
    coverUrl: data.playlist?.coverUrl || data.tracks[0]?.coverUrl || '',
    description: data.playlist?.description || '',
    tracks: data.tracks,
  };
}

async function importKugou(url, html) {
  let specialId =
    url.match(/special\/single\/(\d+)/i)?.[1] ||
    url.match(/[?&]specialid=(\d+)/i)?.[1] ||
    html.match(/specialid["']?\s*[:=]\s*["']?(\d+)/i)?.[1] ||
    html.match(/global_specialid["']?\s*[:=]\s*["']?(\d+)/i)?.[1];

  const gcid =
    url.match(/gcid[_=]([a-zA-Z0-9]+)/i)?.[1] ||
    html.match(/global_collection_id["']?\s*[:=]\s*["']([a-zA-Z0-9_]+)["']/i)?.[1];

  let name = '';
  let coverUrl = '';
  let tracks = [];

  if (gcid) {
    try {
      const infoRes = await fetchWithTimeout(
        `http://mobilecdnbj.kugou.com/api/v5/special/info?global_collection_id=${encodeURIComponent(gcid)}`,
        { headers: { 'User-Agent': UA_MOBILE } }
      );
      const infoJson = await infoRes.json().catch(() => ({}));
      if (infoJson?.data?.specialname) name = infoJson.data.specialname;
      if (infoJson?.data?.imgurl) coverUrl = String(infoJson.data.imgurl).replace('{size}', '400');
      if (!specialId && infoJson?.data?.specialid) specialId = String(infoJson.data.specialid);

      const listRes = await fetchWithTimeout(
        `http://mobilecdnbj.kugou.com/api/v5/special/song?global_collection_id=${encodeURIComponent(gcid)}&page=1&pagesize=200`,
        { headers: { 'User-Agent': UA_MOBILE } }
      );
      const listJson = await listRes.json().catch(() => ({}));
      const items = listJson?.data?.info || [];
      tracks = items.map((item, idx) => {
        const rawName = String(item.filename || item.songname || '');
        const parts = rawName.split(/\s*-\s*/);
        const artist = parts.length >= 2 ? parts[0].trim() : String(item.singername || '未知歌手');
        const title = parts.length >= 2 ? parts.slice(1).join(' - ').trim() : rawName.trim() || '未知歌曲';
        return {
          id: `lx_kg_${item.hash || idx}`,
          rawId: String(item.hash || `${gcid}_${idx}`),
          source: 'lx',
          lxPlatform: 'kg',
          title,
          artist,
          album: String(item.remark || item.album_name || ''),
          durationMs: Number(item.duration || 0) * 1000,
          coverUrl: coverUrl || '',
        };
      });
    } catch {}
  }

  if (tracks.length === 0 && specialId) {
    const res = await fetchWithTimeout(
      `http://m.kugou.com/plist/list/${encodeURIComponent(specialId)}?json=true`,
      { headers: { 'User-Agent': UA_MOBILE } }
    );
    const json = await res.json().catch(() => ({}));
    const info = json?.info?.list;
    if (info?.specialname) name = info.specialname;
    if (info?.imgurl) coverUrl = String(info.imgurl).replace('{size}', '400');
    const items = json?.list?.list?.info || [];
    tracks = items.map((item, idx) => {
      const rawName = String(item.filename || '');
      const parts = rawName.split(/\s*-\s*/);
      const artist = parts.length >= 2 ? parts[0].trim() : '未知歌手';
      const title = parts.length >= 2 ? parts.slice(1).join(' - ').trim() : rawName.trim() || '未知歌曲';
      return {
        id: `lx_kg_${item.hash || idx}`,
        rawId: String(item.hash || `${specialId}_${idx}`),
        source: 'lx',
        lxPlatform: 'kg',
        title,
        artist,
        album: String(item.remark || ''),
        durationMs: Number(item.duration || 0) * 1000,
        coverUrl: coverUrl || '',
      };
    });
  }

  if (tracks.length === 0) {
    throw new Error('未能解析该酷狗歌单，可能是私密歌单或短链已失效');
  }

  return {
    platform: 'kugou',
    platformLabel: '酷狗音乐',
    sourcePlaylistId: String(specialId || gcid || Date.now()),
    name: name || '酷狗导入歌单',
    coverUrl,
    description: '',
    tracks,
  };
}

async function importKuwo(url) {
  const pid =
    url.match(/playlist_detail\/(\d+)/i)?.[1] ||
    url.match(/[?&](?:pid|id)=(\d+)/i)?.[1];
  if (!pid) {
    throw new Error('未在链接中识别到酷我歌单 ID');
  }

  const res = await fetchWithTimeout(
    `http://nplserver.kuwo.cn/pl.svc?op=getlistinfo&pid=${encodeURIComponent(pid)}&pn=0&rn=200&encode=utf8&keyset=pl2012&identity=kuwo&pcmp4=1&vipver=MUSIC_9.0.5.0_W1`,
    { headers: { 'User-Agent': UA_DESKTOP } }
  );
  const json = await res.json().catch(() => ({}));
  const list = Array.isArray(json?.musiclist) ? json.musiclist : [];
  if (list.length === 0) {
    throw new Error('未能获取酷我歌单内容，请确认链接有效');
  }

  const tracks = list.map((item, idx) => ({
    id: `lx_kw_${item.id || idx}`,
    rawId: String(item.id || `${pid}_${idx}`),
    source: 'lx',
    lxPlatform: 'kw',
    title: String(item.name || '未知歌曲').replace(/&nbsp;/g, ' '),
    artist: String(item.artist || '未知歌手').replace(/&nbsp;/g, ' ').replace(/&/g, ' / '),
    album: String(item.album || '').replace(/&nbsp;/g, ' '),
    durationMs: Number(item.duration || 0) * 1000,
    coverUrl: item.pic || json.pic || '',
  }));

  return {
    platform: 'kuwo',
    platformLabel: '酷我音乐',
    sourcePlaylistId: String(pid),
    name: String(json.title || `酷我歌单 ${pid}`),
    coverUrl: json.pic || tracks[0]?.coverUrl || '',
    description: String(json.info || ''),
    tracks,
  };
}

async function importAppleMusic(url, html) {
  const pageHtml =
    html ||
    (await (
      await fetchWithTimeout(url, {
        headers: {
          'User-Agent': UA_DESKTOP,
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        },
      })
    ).text());

  const playlistId = url.match(/(pl\.[a-zA-Z0-9._-]+)/)?.[1] || String(Date.now());
  let name = '';
  let coverUrl = '';
  const tracks = [];

  // Extract from JSON-LD schema.org MusicPlaylist
  const ldMatches = [...pageHtml.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const m of ldMatches) {
    try {
      const parsed = JSON.parse(m[1].trim());
      const nodes = Array.isArray(parsed) ? parsed : [parsed];
      for (const node of nodes) {
        if (node?.['@type'] === 'MusicPlaylist' || Array.isArray(node?.track)) {
          if (node.name && !name) name = String(node.name);
          if (node.image && !coverUrl) {
            coverUrl = typeof node.image === 'string' ? node.image : node.image?.url || '';
          }
          const arr = Array.isArray(node.track) ? node.track : [];
          for (let i = 0; i < arr.length; i++) {
            const t = arr[i];
            const title = String(t?.name || '').trim();
            if (!title) continue;
            const by = Array.isArray(t?.byArtist)
              ? t.byArtist.map((a) => a?.name).filter(Boolean).join(' / ')
              : t?.byArtist?.name || '';
            const album = t?.inAlbum?.name || '';
            let durationMs = 0;
            if (typeof t?.duration === 'string') {
              const dm = t.duration.match(/PT(?:(\d+)M)?(?:(\d+)S)?/i);
              if (dm) durationMs = (Number(dm[1] || 0) * 60 + Number(dm[2] || 0)) * 1000;
            }
            tracks.push({
              id: `lx_am_${playlistId}_${i}`,
              rawId: `${playlistId}_${i}`,
              source: 'lx',
              lxPlatform: 'wy',
              title,
              artist: by || '未知歌手',
              album,
              durationMs,
              coverUrl,
            });
          }
        }
      }
    } catch {}
  }

  if (!name) {
    const ogTitle = pageHtml.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1];
    if (ogTitle) name = ogTitle.replace(/\s*-\s*Apple Music.*$/i, '').trim();
  }
  if (!coverUrl) {
    const ogImg = pageHtml.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1];
    if (ogImg) coverUrl = ogImg;
  }

  if (tracks.length === 0) {
    throw new Error('未能从该 Apple Music 链接提取到曲目，请确认歌单已公开分享');
  }

  return {
    platform: 'apple',
    platformLabel: 'Apple Music',
    sourcePlaylistId: playlistId,
    name: name || 'Apple Music 导入歌单',
    coverUrl,
    description: '',
    tracks,
  };
}

function importPlainText(rawText, customName) {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^https?:\/\//i.test(l));

  const tracks = [];
  for (let i = 0; i < lines.length; i++) {
    const cleaned = lines[i].replace(/^\d+[\.、\)\s]+/, '').trim();
    if (!cleaned) continue;
    let title = cleaned;
    let artist = '未知歌手';
    const sep = cleaned.match(/^(.+?)\s+[-—–]\s+(.+)$/);
    if (sep) {
      title = sep[1].trim();
      artist = sep[2].trim();
    }
    tracks.push({
      id: `lx_txt_${Date.now()}_${i}`,
      rawId: `txt_${i}`,
      source: 'lx',
      lxPlatform: 'wy',
      title,
      artist,
      album: '',
      durationMs: 0,
      coverUrl: '',
    });
  }

  if (tracks.length === 0) {
    throw new Error('未识别到可导入的链接或「歌名 - 歌手」文本');
  }

  return {
    platform: 'text',
    platformLabel: '文本导入',
    sourcePlaylistId: `text_${Date.now()}`,
    name: customName || `导入歌单 (${tracks.length} 首)`,
    coverUrl: '',
    description: '',
    tracks,
  };
}

export function registerPlaylistImportRoutes(app, localPort) {
  app.post('/api/playlist/import', async (req, res) => {
    try {
      const rawInput = String(req.body?.input || '').trim();
      const customName = String(req.body?.name || '').trim();
      if (!rawInput) {
        return res.status(400).json({ error: '请输入歌单链接或分享文案' });
      }

      const rawUrl = extractFirstUrl(rawInput);

      // Plain text mode when no URL present
      if (!rawUrl) {
        const result = importPlainText(rawInput, customName);
        return res.json(result);
      }

      // Resolve shortlinks (163cn.tv / c6.y.qq.com / t1.kugou.com / etc.)
      let finalUrl = rawUrl;
      let html = '';
      if (
        /163cn\.tv|c6\.y\.qq\.com|t1\.kugou\.com|music\.apple\.com|kugou\.com|dwz\./i.test(rawUrl)
      ) {
        const resolved = await resolveFinalUrl(rawUrl);
        finalUrl = resolved.finalUrl || rawUrl;
        html = resolved.html || '';
      }

      let result;

      // 1. NetEase Cloud Music
      if (/music\.163\.com|163cn\.tv/i.test(finalUrl)) {
        const id =
          finalUrl.match(/[?&]id=(\d+)/i)?.[1] ||
          finalUrl.match(/playlist\/(\d+)/i)?.[1];
        if (!id) throw new Error('未在网易云链接中找到歌单 ID');
        result = await importNetease(id, localPort);
      }
      // 2. QQ Music
      else if (/y\.qq\.com|qq\.com/i.test(finalUrl)) {
        const id =
          finalUrl.match(/playlist\/(\d+)/i)?.[1] ||
          finalUrl.match(/[?&](?:id|disstid|tid)=(\d+)/i)?.[1];
        if (!id) throw new Error('未在 QQ 音乐链接中找到歌单 ID');
        result = await importQq(id, localPort);
      }
      // 3. Kugou Music
      else if (/kugou\.com/i.test(finalUrl)) {
        result = await importKugou(finalUrl, html);
      }
      // 4. Kuwo Music
      else if (/kuwo\.cn/i.test(finalUrl)) {
        result = await importKuwo(finalUrl);
      }
      // 5. Apple Music
      else if (/music\.apple\.com/i.test(finalUrl)) {
        result = await importAppleMusic(finalUrl, html);
      } else {
        throw new Error('暂不支持该链接格式，目前支持网易云、QQ 音乐、酷狗、酷我、Apple Music 及「歌名 - 歌手」文本');
      }

      if (customName) {
        result.name = customName;
      }
      result.sourceUrl = rawUrl;
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err?.message || '歌单导入失败' });
    }
  });
}
