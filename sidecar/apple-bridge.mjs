import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const DATA_DIR = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), '.aura-music'),
  'AuraMusic'
);
const APPLE_CONFIG_FILE = path.join(DATA_DIR, 'apple_music_config.json');

fs.mkdirSync(DATA_DIR, { recursive: true });

let manualConfig = {
  developerToken: '',
  musicUserToken: '',
  storefront: 'cn',
};

try {
  if (fs.existsSync(APPLE_CONFIG_FILE)) {
    manualConfig = {
      ...manualConfig,
      ...JSON.parse(fs.readFileSync(APPLE_CONFIG_FILE, 'utf-8')),
    };
  }
} catch {}

let bridgeState = {
  ready: false,
  authorized: false,
  isPlaying: false,
  currentTimeMs: 0,
  durationMs: 0,
  nowPlaying: null,
  developerToken: null,
  musicUserToken: null,
  updatedAt: 0,
};

let scrapedDevToken = '';
let scrapingPromise = null;

/**
 * Fallback: scrape Apple Music's public web ES256 developer JWT from music.apple.com JS bundle
 * when the page hasn't exposed it yet.
 */
async function ensureWebDeveloperToken() {
  if (manualConfig.developerToken || bridgeState.developerToken || scrapedDevToken) {
    return manualConfig.developerToken || bridgeState.developerToken || scrapedDevToken;
  }
  if (scrapingPromise) return scrapingPromise;
  scrapingPromise = (async () => {
    try {
      const homeRes = await fetch('https://music.apple.com/cn/browse', {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        },
      });
      const html = await homeRes.text();
      const jwtRegex = /eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}/g;
      const scriptMatches = [...html.matchAll(/src="(\/assets\/index[^"]+\.js)"/g)].map((m) => m[1]);
      for (const rel of scriptMatches.slice(0, 3)) {
        const jsRes = await fetch(`https://music.apple.com${rel}`);
        const jsText = await jsRes.text();
        const jwts = jsText.match(jwtRegex) || [];
        // Prefer WebPlayKid ES256 JWT (verified HTTP 200 on amp-api.music.apple.com)
        const preferred = jwts.find((tok) => {
          try {
            const hdr = Buffer.from(tok.split('.')[0], 'base64url').toString('utf8');
            return hdr.includes('WebPlayKid') || hdr.includes('ES256');
          } catch {
            return false;
          }
        });
        if (preferred) {
          scrapedDevToken = preferred;
          console.log('[Apple] Web Developer Token acquired OK');
          return scrapedDevToken;
        }
      }
    } catch (err) {
      console.warn('[Apple] Fallback dev token scrape failed:', err.message);
    } finally {
      scrapingPromise = null;
    }
    return '';
  })();
  return scrapingPromise;
}

// Pre-warm Apple Music web developer token on sidecar startup
ensureWebDeveloperToken().catch(() => {});

const pendingCommands = [];

function getActiveTokens() {
  const developerToken =
    manualConfig.developerToken || bridgeState.developerToken || scrapedDevToken || '';
  const musicUserToken = manualConfig.musicUserToken || bridgeState.musicUserToken || '';
  return {
    developerToken,
    musicUserToken,
    storefront: manualConfig.storefront || 'cn',
  };
}

function formatAppleArtwork(artwork) {
  if (!artwork?.url) return '';
  return artwork.url.replace('{w}', '1200').replace('{h}', '1200');
}

function normalizeAppleTrack(item) {
  const attrs = item?.attributes || {};
  return {
    id: `am_${item.id}`,
    rawId: String(attrs.playParams?.catalogId || item.id),
    libraryId: String(item.id),
    source: 'apple',
    title: attrs.name || '未知歌曲',
    artist: attrs.artistName || '未知艺术家',
    album: attrs.albumName || '',
    durationMs: attrs.durationInMillis || 0,
    coverUrl: formatAppleArtwork(attrs.artwork),
    previewUrl: attrs.previews?.[0]?.url || '',
  };
}

async function fetchAppleApi(apiPath, requireUserToken = false) {
  let { developerToken, musicUserToken } = getActiveTokens();
  if (!developerToken) {
    developerToken = await ensureWebDeveloperToken();
  }
  if (!developerToken) {
    throw new Error('尚未获取到 Apple Music API 凭证，请在窗口内任意浏览或点击同步重试');
  }
  if (requireUserToken && !musicUserToken) {
    throw new Error('尚未获取到 Apple Music 用户登录凭证，请先完成 Apple ID 登录');
  }
  const headers = {
    Authorization: `Bearer ${developerToken}`,
    Origin: 'https://music.apple.com',
    Referer: 'https://music.apple.com/',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  };
  if (musicUserToken) {
    headers['Music-User-Token'] = musicUserToken;
    headers['Media-User-Token'] = musicUserToken;
  }
  const base = manualConfig.developerToken
    ? 'https://api.music.apple.com'
    : 'https://amp-api.music.apple.com';
  const res = await fetch(`${base}${apiPath}`, { headers });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Apple Music API HTTP ${res.status}: ${text.slice(0, 160)}`);
  }
  return res.json();
}

export function registerAppleRoutes(app) {
  // Endpoints called by the injected script inside Apple Music WebView2
  app.post('/api/apple/bridge/state', (req, res) => {
    bridgeState = {
      ...bridgeState,
      ...(req.body || {}),
      updatedAt: Date.now(),
    };
    res.json({ ok: true });
  });

  app.get('/api/apple/bridge/commands', (_req, res) => {
    const commands = pendingCommands.splice(0, pendingCommands.length);
    res.json({ commands });
  });

  // Endpoints called by Aura Music Main UI
  app.get('/api/apple/status', (_req, res) => {
    const alive = Date.now() - bridgeState.updatedAt < 12000;
    const tokens = getActiveTokens();
    if (!tokens.developerToken && (alive || tokens.musicUserToken)) {
      ensureWebDeveloperToken().catch(() => {});
    }
    res.json({
      bridgeConnected: alive && Boolean(bridgeState.bridgeConnected || bridgeState.ready),
      authorized: (alive && bridgeState.authorized) || Boolean(tokens.developerToken && tokens.musicUserToken),
      isPlaying: alive ? bridgeState.isPlaying : false,
      currentTimeMs: alive ? bridgeState.currentTimeMs : 0,
      durationMs: alive ? bridgeState.durationMs : 0,
      nowPlaying: alive ? bridgeState.nowPlaying : null,
      hasDeveloperToken: Boolean(tokens.developerToken),
      hasUserToken: Boolean(tokens.musicUserToken),
      storefront: tokens.storefront,
      hasManualConfig: Boolean(manualConfig.developerToken),
    });
  });

  app.post('/api/apple/command', (req, res) => {
    const cmd = req.body;
    if (!cmd?.type) return res.status(400).json({ error: 'missing command type' });
    pendingCommands.push(cmd);
    res.json({ ok: true });
  });

  app.get('/api/apple/config', (_req, res) => {
    res.json({
      developerToken: manualConfig.developerToken ? '••••••••(已配置)' : '',
      musicUserToken: manualConfig.musicUserToken ? '••••••••(已配置)' : '',
      storefront: manualConfig.storefront || 'cn',
      configured: Boolean(manualConfig.developerToken),
    });
  });

  app.post('/api/apple/config', (req, res) => {
    const { developerToken, musicUserToken, storefront } = req.body || {};
    if (typeof developerToken === 'string' && !developerToken.startsWith('••••')) {
      manualConfig.developerToken = developerToken.trim();
    }
    if (typeof musicUserToken === 'string' && !musicUserToken.startsWith('••••')) {
      manualConfig.musicUserToken = musicUserToken.trim();
    }
    if (typeof storefront === 'string' && storefront.trim()) {
      manualConfig.storefront = storefront.trim().toLowerCase();
    }
    fs.writeFileSync(APPLE_CONFIG_FILE, JSON.stringify(manualConfig, null, 2), 'utf-8');
    res.json({ ok: true });
  });

  app.get('/api/apple/library/songs', async (req, res) => {
    try {
      const limit = Number(req.query.limit) || 50;
      const data = await fetchAppleApi(`/v1/me/library/songs?limit=${limit}`, true);
      res.json({ songs: (data?.data || []).map(normalizeAppleTrack) });
    } catch (err) {
      res.status(500).json({ error: err.message, songs: [] });
    }
  });

  app.get('/api/apple/library/playlists', async (_req, res) => {
    try {
      const data = await fetchAppleApi('/v1/me/library/playlists?limit=50', true);
      const playlists = (data?.data || []).map((p) => ({
        id: p.id,
        name: p.attributes?.name || '未命名歌单',
        coverUrl: formatAppleArtwork(p.attributes?.artwork),
        description: p.attributes?.description?.standard || '',
      }));
      res.json({ playlists });
    } catch (err) {
      res.status(500).json({ error: err.message, playlists: [] });
    }
  });

  app.get('/api/apple/library/recent', async (_req, res) => {
    try {
      const data = await fetchAppleApi('/v1/me/recent/played/tracks?limit=30', true);
      res.json({ songs: (data?.data || []).map(normalizeAppleTrack) });
    } catch (err) {
      res.status(500).json({ error: err.message, songs: [] });
    }
  });

  app.get('/api/apple/search', async (req, res) => {
    try {
      const term = String(req.query.term || '').trim();
      if (!term) return res.json({ songs: [] });
      const { storefront } = getActiveTokens();
      const data = await fetchAppleApi(
        `/v1/catalog/${storefront}/search?term=${encodeURIComponent(term)}&types=songs&limit=25`,
        false
      );
      const songs = (data?.results?.songs?.data || []).map(normalizeAppleTrack);
      res.json({ songs });
    } catch (err) {
      res.status(500).json({ error: err.message, songs: [] });
    }
  });
}
