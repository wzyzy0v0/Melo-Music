import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { getSidecarToken } from './paths.mjs';

export const ALLOWED_ORIGINS = new Set([
  'http://tauri.localhost',
  'https://tauri.localhost',
  'tauri://localhost',
  'http://localhost:1420',
  'http://127.0.0.1:1420',
]);

/** Routes that may be requested by <audio> / <img> elements where custom headers cannot be attached */
const QUERY_TOKEN_ROUTES = new Set([
  '/api/local-audio',
  '/api/audio-proxy',
  '/api/cover-proxy',
  '/api/cloud/stream',
  '/api/cloud/cover',
  '/api/automix/stem-file',
]);

export function isOriginAllowed(origin) {
  if (!origin) return true;
  return ALLOWED_ORIGINS.has(origin);
}

export function applyCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
}

function safeTokenEqual(a, b) {
  if (!a || !b) return false;
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function isAllowedLocalHost(hostHeader) {
  const raw = String(hostHeader || '').trim().toLowerCase();
  if (!raw) return false;
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(raw);
}

/**
 * Express middleware enforcing local Host check + X-Melo-Token (or ?token= for GET media/image endpoints).
 * Fail-closed by default: when MELO_SIDECAR_TOKEN is unset, requests are rejected unless
 * MELO_ALLOW_INSECURE_DEV=1 is explicitly provided for standalone local debugging.
 */
export function sidecarAuthMiddleware(req, res, next) {
  if (!isAllowedLocalHost(req.headers.host)) {
    return res.status(403).json({ ok: false, error: 'Forbidden: invalid Host header' });
  }
  if (req.method === 'OPTIONS') return next();
  if (req.path === '/api/health') return next();

  const expected = getSidecarToken();
  if (!expected) {
    if (process.env.MELO_ALLOW_INSECURE_DEV === '1') return next();
    return res.status(403).json({ ok: false, error: 'Forbidden: sidecar token not configured' });
  }

  const headerToken = req.headers['x-melo-token'];
  if (typeof headerToken === 'string' && safeTokenEqual(headerToken.trim(), expected)) {
    return next();
  }

  if (req.method === 'GET' && QUERY_TOKEN_ROUTES.has(req.path)) {
    const queryToken = typeof req.query?.token === 'string' ? req.query.token.trim() : '';
    if (queryToken && safeTokenEqual(queryToken, expected)) {
      return next();
    }
  }

  return res.status(403).json({ ok: false, error: 'Forbidden: invalid sidecar token' });
}

/** Allowed cover art CDN suffixes (exact host or subdomain match) */
const COVER_HOST_ALLOWLIST = [
  'music.126.net',
  '126.net',
  'gtimg.cn',
  'qpic.cn',
  'y.qq.com',
  'mzstatic.com',
  'kugou.com',
  'kuwo.cn',
  'migu.cn',
  'hdslb.com',
  'bilivideo.com',
  'scdn.co',
  'dzcdn.net',
  'last.fm',
  'fastly.net',
  'coverartarchive.org',
  'archive.org',
  'googleusercontent.com',
  'ggpht.com',
  'ytimg.com',
];

export function isAllowedCoverHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  if (net.isIP(host)) return false;
  return COVER_HOST_ALLOWLIST.some(
    (allowed) => host === allowed || host.endsWith(`.${allowed}`)
  );
}

export function isPrivateOrReservedIp(ip) {
  const clean = String(ip || '').trim().toLowerCase();
  if (!clean) return true;

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1
  if (clean.startsWith('::ffff:')) {
    return isPrivateOrReservedIp(clean.slice(7));
  }

  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map((n) => parseInt(n, 10));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true; // fc00::/7 ULA
    if (clean.startsWith('fe8') || clean.startsWith('fe9') || clean.startsWith('fea') || clean.startsWith('feb')) {
      return true; // fe80::/10 link-local
    }
    if (clean.startsWith('ff')) return true; // multicast
    return false;
  }

  return true;
}

export async function validateSafeRemoteUrl(rawUrl, { requireCoverHost = true } = {}) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Unsupported protocol');
  }
  if (requireCoverHost && !isAllowedCoverHost(parsed.hostname)) {
    throw new Error(`Host not allowed: ${parsed.hostname}`);
  }
  if (net.isIP(parsed.hostname)) {
    if (isPrivateOrReservedIp(parsed.hostname)) {
      throw new Error('Private IP blocked');
    }
    return parsed;
  }
  const records = await dns.lookup(parsed.hostname, { all: true });
  if (!records || records.length === 0) {
    throw new Error('DNS resolution failed');
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error(`Resolved private IP blocked: ${rec.address}`);
    }
  }
  return parsed;
}

const MAX_COVER_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_REDIRECTS = 3;

/**
 * Generic SSRF-hardened remote fetch:
 * - Validates http/https protocol
 * - DNS resolves & blocks all private/loopback/link-local/reserved IPs on every redirect hop
 * - Enforces total timeout across headers & redirects
 */
export async function safeFetchRemote(
  rawUrl,
  {
    requireCoverHost = false,
    headers = {},
    method = 'GET',
    body = undefined,
    timeoutMs = 12000,
    maxRedirects = MAX_REDIRECTS,
  } = {}
) {
  let currentUrl = rawUrl;
  const deadline = Date.now() + timeoutMs;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    await validateSafeRemoteUrl(currentUrl, { requireCoverHost });
    const remaining = Math.max(500, deadline - Date.now());
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    let upstream;
    try {
      upstream = await fetch(currentUrl, {
        method,
        headers,
        body,
        signal: controller.signal,
        redirect: 'manual',
      });
    } finally {
      clearTimeout(timer);
    }

    if (upstream.status >= 300 && upstream.status < 400) {
      const location = upstream.headers.get('location');
      if (!location || hop === maxRedirects) {
        throw new Error('Too many redirects');
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    return { upstream, finalUrl: currentUrl };
  }
  throw new Error('Too many redirects');
}

export async function fetchSafeCoverImage(rawUrl) {
  const deadline = Date.now() + 8000;
  let upstream;
  try {
    const res = await safeFetchRemote(rawUrl, {
      requireCoverHost: true,
      timeoutMs: 6000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
    });
    upstream = res.upstream;
  } catch (err) {
    const msg = String(err?.message || '');
    if (
      msg.includes('not allowed') ||
      msg.includes('blocked') ||
      msg.includes('Invalid') ||
      msg.includes('Unsupported')
    ) {
      throw err;
    }
    return { status: 502 };
  }

  if (!upstream.ok) {
    return { status: upstream.status };
  }

  const ct = (upstream.headers.get('content-type') || '').toLowerCase().split(';')[0].trim();
  // Explicitly disallow SVG to prevent embedded script XSS
  if (!ct.startsWith('image/') || ct === 'image/svg+xml') {
    return { status: 415 };
  }

  const contentLength = Number(upstream.headers.get('content-length') || '0');
  if (contentLength > MAX_COVER_BYTES) {
    return { status: 413 };
  }

  if (!upstream.body) {
    return { status: 502 };
  }

  const chunks = [];
  let total = 0;
  const reader = upstream.body.getReader();
  try {
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        reader.cancel().catch(() => {});
        return { status: 504 };
      }
      const readRes = await Promise.race([
        reader.read(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Body timeout')), remaining)),
      ]);
      const { done, value } = readRes;
      if (done) break;
      total += value.byteLength;
      if (total > MAX_COVER_BYTES) {
        reader.cancel().catch(() => {});
        return { status: 413 };
      }
      chunks.push(Buffer.from(value));
    }
  } catch {
    reader.cancel().catch(() => {});
    return { status: 504 };
  }

  return {
    status: 200,
    contentType: ct || 'image/jpeg',
    buffer: Buffer.concat(chunks, total),
  };
}
