import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { initDataDir, LX_SOURCES_DIR, getSanitizedChildEnv } from './paths.mjs';
import { safeFetchRemote } from './security.mjs';

const MODULE_URL =
  typeof __filename === 'string' ? pathToFileURL(__filename).href : import.meta.url;

initDataDir();
const LX_DIR = LX_SOURCES_DIR;
const META_FILE = path.join(LX_DIR, 'registry.json');

fs.mkdirSync(LX_DIR, { recursive: true });

const EVENT_NAMES = {
  request: 'request',
  inited: 'inited',
  updateAlert: 'updateAlert',
};

function parseScriptHeader(rawScript, fallbackName = '自定义 LX 音源') {
  const match = rawScript.match(/\/\*[\s\S]*?\*\//);
  const block = match ? match[0] : '';
  const extract = (tag) => {
    const m = block.match(new RegExp(`@${tag}\\s+(.+)`));
    return m ? m[1].trim() : '';
  };
  return {
    name: extract('name') || fallbackName,
    description: extract('description') || '兼容 lx-music-desktop 自定义源脚本',
    version: extract('version') || '1.0.0',
    author: extract('author') || '社区作者',
    homepage: extract('homepage') || '',
  };
}

function createLxUtils() {
  return {
    buffer: {
      from: (...args) => Buffer.from(...args),
      bufToString: (buf, format) => Buffer.from(buf).toString(format),
    },
    crypto: {
      aesEncrypt(buffer, mode, key, iv) {
        const cipher = crypto.createCipheriv(mode, key, iv);
        return Buffer.concat([cipher.update(buffer), cipher.final()]);
      },
      rsaEncrypt(buffer, key) {
        buffer = Buffer.concat([Buffer.alloc(128 - buffer.length), buffer]);
        return crypto.publicEncrypt({ key, padding: crypto.constants.RSA_NO_PADDING }, buffer);
      },
      randomBytes(size) {
        return crypto.randomBytes(size);
      },
      md5(str) {
        return crypto.createHash('md5').update(String(str)).digest('hex');
      },
    },
    zlib: {
      inflate(buf) {
        return new Promise((resolve, reject) => {
          zlib.inflate(buf, (err, data) => (err ? reject(err) : resolve(data)));
        });
      },
      deflate(data) {
        return new Promise((resolve, reject) => {
          zlib.deflate(data, (err, buf) => (err ? reject(err) : resolve(buf)));
        });
      },
    },
  };
}

/**
 * Needle-compatible lx.request(url, options, callback) implementation
 */
function lxRequest(url, options = {}, callback) {
  let opts = options;
  let cb = callback;
  if (typeof options === 'function') {
    cb = options;
    opts = {};
  }

  const controller = new AbortController();
  const timeoutMs = Number(opts.timeout) || 15000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const method = (opts.method || 'GET').toUpperCase();
  const headers = { ...(opts.headers || {}) };
  let body;

  if (opts.body !== undefined) {
    if (typeof opts.body === 'object' && !(opts.body instanceof Uint8Array)) {
      body = JSON.stringify(opts.body);
      if (!headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/json';
      }
    } else {
      body = opts.body;
    }
  } else if (opts.form && typeof opts.form === 'object') {
    body = new URLSearchParams(opts.form).toString();
    if (!headers['Content-Type'] && !headers['content-type']) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }
  }

  safeFetchRemote(url, {
    requireCoverHost: false,
    method,
    headers,
    body: ['GET', 'HEAD'].includes(method) ? undefined : body,
    timeoutMs,
  })
    .then(async ({ upstream: res }) => {
      clearTimeout(timer);
      const rawText = await res.text();
      let parsedBody = rawText;
      try {
        parsedBody = JSON.parse(rawText);
      } catch {
        // keep text
      }
      const respHeaders = {};
      res.headers.forEach((v, k) => {
        respHeaders[k] = v;
      });
      const resp = {
        statusCode: res.status,
        statusMessage: res.statusText,
        headers: respHeaders,
        raw: rawText,
        body: parsedBody,
      };
      cb?.(null, resp, parsedBody);
    })
    .catch((err) => {
      clearTimeout(timer);
      cb?.(err, null, null);
    });

  return () => {
    clearTimeout(timer);
    controller.abort();
  };
}

const LX_ISOLATED_WORKER_CODE = `
const vm = require('node:vm');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const EVENT_NAMES = { request: 'request', inited: 'inited', updateAlert: 'updateAlert' };
let requestHandler = null;

function createLxUtils() {
  return {
    crypto: {
      aesEncrypt(buffer, mode, key, iv) {
        const cipher = crypto.createCipheriv(mode, key, iv);
        return Buffer.concat([cipher.update(buffer), cipher.final()]);
      },
      rsaEncrypt(buffer, key) {
        const padded = Buffer.concat([Buffer.alloc(128 - buffer.length), buffer]);
        return crypto.publicEncrypt({ key, padding: crypto.constants.RSA_NO_PADDING }, padded);
      },
      randomBytes: (size) => crypto.randomBytes(size),
      md5: (str) => crypto.createHash('md5').update(String(str)).digest('hex'),
    },
    buffer: {
      from: (...args) => Buffer.from(...args),
      bufToString: (buf, format) => Buffer.from(buf, 'binary').toString(format),
    },
    zlib: {
      inflate: (buf) => new Promise((res, rej) => zlib.inflate(buf, (e, d) => (e ? rej(e) : res(d)))),
      deflate: (data) => new Promise((res, rej) => zlib.deflate(data, (e, d) => (e ? rej(e) : res(d)))),
    },
  };
}

function lxRequest(url, options, callback) {
  let opts = options;
  let cb = callback;
  if (typeof options === 'function') { cb = options; opts = {}; }
  opts = opts || {};
  const method = (opts.method || 'GET').toUpperCase();
  const headers = { ...(opts.headers || {}) };
  const timeout = Number(opts.timeout || 15000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  let body;
  if (opts.body !== undefined && opts.body !== null) {
    if (typeof opts.body === 'string' || Buffer.isBuffer(opts.body)) body = opts.body;
    else {
      body = JSON.stringify(opts.body);
      if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
    }
  } else if (opts.form && typeof opts.form === 'object') {
    body = new URLSearchParams(opts.form).toString();
    if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  }
  import(process.env.MELO_SECURITY_URL)
    .then(({ safeFetchRemote }) => safeFetchRemote(url, { requireCoverHost: false, method, headers, body: ['GET', 'HEAD'].includes(method) ? undefined : body, timeoutMs: timeout }))
    .then(async ({ upstream: res }) => {
      clearTimeout(timer);
      const rawText = await res.text();
      let parsedBody = rawText;
      try { parsedBody = JSON.parse(rawText); } catch {}
      const respHeaders = {};
      res.headers.forEach((v, k) => { respHeaders[k] = v; });
      cb && cb(null, { statusCode: res.status, statusMessage: res.statusText, headers: respHeaders, raw: rawText, body: parsedBody }, parsedBody);
    })
    .catch((err) => { clearTimeout(timer); cb && cb(err, null, null); });
  return () => { clearTimeout(timer); controller.abort(); };
}

process.on('message', async (msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'init') {
    const lxObject = {
      EVENT_NAMES,
      env: 'desktop',
      version: '2.0.0',
      currentScriptInfo: { ...(msg.meta || {}), rawScript: msg.rawScript },
      request: lxRequest,
      utils: createLxUtils(),
      on(eventName, handler) {
        if (eventName === EVENT_NAMES.request && typeof handler === 'function') requestHandler = handler;
      },
      send(eventName, data) {
        if (eventName === EVENT_NAMES.inited) process.send({ type: 'inited', data });
        else if (eventName === EVENT_NAMES.updateAlert) process.send({ type: 'updateAlert', data });
      },
    };
    const sandbox = {
      globalThis: null, window: null, lx: lxObject,
      console: { log() {}, warn() {}, error() {} },
      Buffer, URL, URLSearchParams, TextEncoder, TextDecoder, atob, btoa, setTimeout, clearTimeout, Promise,
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    try {
      const ctx = vm.createContext(sandbox);
      new vm.Script(String(msg.rawScript || ''), { filename: String(msg.id || 'lx') + '.js', timeout: 8000 }).runInContext(ctx);
    } catch (err) {
      process.send({ type: 'initError', message: err && err.message ? err.message : String(err) });
    }
  } else if (msg.type === 'resolve') {
    const reqId = msg.reqId;
    if (!requestHandler) {
      process.send({ type: 'resolveResult', reqId, error: '音源未注册 request 处理器' });
      return;
    }
    try {
      const url = await requestHandler(msg.payload);
      process.send({ type: 'resolveResult', reqId, url });
    } catch (err) {
      process.send({ type: 'resolveResult', reqId, error: err && err.message ? err.message : String(err) });
    }
  }
});
`;

const WORKER_IDLE_TTL_MS = 120_000;

class LxSourceRuntime {
  constructor(id, rawScript, meta, cachedSources = null) {
    this.id = id;
    this.rawScript = rawScript;
    this.meta = meta;
    const hasCached =
      cachedSources && typeof cachedSources === 'object' && Object.keys(cachedSources).length > 0;
    this.status = hasCached ? 'ready' : 'idle';
    this.error = null;
    this.sources = hasCached ? cachedSources : {};
    this.updateAlert = null;
    this.worker = null;
    this.idleTimer = null;
    this.initPromise = null;
    this.pending = new Map();
    this.reqSeq = 0;
  }

  clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  scheduleIdleShutdown() {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.pending.size > 0) {
        this.scheduleIdleShutdown();
        return;
      }
      this.disposeWorkerOnly();
    }, WORKER_IDLE_TTL_MS);
    this.idleTimer.unref?.();
  }

  disposeWorkerOnly() {
    this.clearIdleTimer();
    if (this.worker) {
      const w = this.worker;
      this.worker = null;
      try { w.kill(); } catch {}
    }
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('音源进程已关闭'));
    }
    this.pending.clear();
  }

  dispose() {
    this.disposeWorkerOnly();
  }

  async ensureWorkerReady() {
    if (this.worker && this.worker.connected && this.status === 'ready') {
      this.scheduleIdleShutdown();
      return;
    }
    await this.init();
    if (this.status !== 'ready' || !this.worker) {
      throw new Error(this.error || '当前 LX 音源未就绪');
    }
    this.scheduleIdleShutdown();
  }

  async init() {
    if (this.initPromise) return this.initPromise;
    this.disposeWorkerOnly();
    this.status = 'loading';
    this.error = null;
    this.sources = {};

    this.initPromise = new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          this.initPromise = null;
          resolve(this.summary());
        }
      };

      const initTimeout = setTimeout(() => {
        if (this.status === 'loading') {
          this.status = 'error';
          this.error = '音源脚本初始化超时（未触发 lx.send(EVENT_NAMES.inited)）';
          this.disposeWorkerOnly();
        }
        done();
      }, 10000);

      // Run community LX script in an isolated child process with ALL Melo secrets stripped from env
      const child = spawn(process.execPath, ['--max-old-space-size=48', '-e', LX_ISOLATED_WORKER_CODE], {
        env: getSanitizedChildEnv({
          NODE_ENV: 'production',
          MELO_SECURITY_URL: new URL('./security.mjs', MODULE_URL).href,
        }),
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        windowsHide: true,
      });
      this.worker = child;

      child.on('message', (msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'inited') {
          clearTimeout(initTimeout);
          if (msg.data?.status === false) {
            this.status = 'error';
            this.error = msg.data.message || '音源脚本返回初始化失败';
            this.disposeWorkerOnly();
          } else {
            this.status = 'ready';
            this.sources = msg.data?.sources || {};
            this.scheduleIdleShutdown();
          }
          done();
        } else if (msg.type === 'initError') {
          clearTimeout(initTimeout);
          this.status = 'error';
          this.error = `脚本执行异常: ${msg.message}`;
          this.disposeWorkerOnly();
          done();
        } else if (msg.type === 'updateAlert') {
          this.updateAlert = msg.data;
        } else if (msg.type === 'resolveResult') {
          const p = this.pending.get(msg.reqId);
          if (p) {
            this.pending.delete(msg.reqId);
            clearTimeout(p.timer);
            if (msg.error) p.reject(new Error(msg.error));
            else p.resolve(msg.url);
          }
        }
      });

      child.on('exit', () => {
        clearTimeout(initTimeout);
        if (this.worker === child) {
          this.worker = null;
          this.clearIdleTimer();
        }
        if (this.status === 'loading') {
          this.status = 'error';
          this.error = '音源隔离进程异常退出';
          done();
        }
        for (const [, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error('音源隔离进程已退出'));
        }
        this.pending.clear();
      });

      try {
        child.send({ type: 'init', id: this.id, meta: this.meta, rawScript: this.rawScript });
      } catch (err) {
        clearTimeout(initTimeout);
        this.status = 'error';
        this.error = `启动隔离音源失败: ${err?.message || err}`;
        done();
      }
    });
    return this.initPromise;
  }

  invokeWorkerResolve(payload) {
    return new Promise((resolve, reject) => {
      if (!this.worker || !this.worker.connected) {
        return reject(new Error('当前 LX 音源隔离进程未就绪'));
      }
      const reqId = ++this.reqSeq;
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error('音源解析超时'));
      }, 16000);
      this.pending.set(reqId, { resolve, reject, timer });
      try {
        this.worker.send({ type: 'resolve', reqId, payload });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(reqId);
        reject(err);
      }
    });
  }

  async resolveMusicUrl(source, quality, musicInfo) {
    await this.ensureWorkerReady();
    try {
      const sourceCfg = this.sources[source];
      if (!sourceCfg) {
        throw new Error(`音源「${this.meta.name}」不支持平台: ${source}`);
      }
      const qualitys = Array.isArray(sourceCfg.qualitys) && sourceCfg.qualitys.length > 0
        ? sourceCfg.qualitys
        : ['128k', '320k'];

      // Normalize musicInfo so scripts across tx / kw / kg / wy all find expected fields
      const rawId = String(musicInfo?.songmid || musicInfo?.hash || musicInfo?.id || '').trim();
      const msVal = Number(musicInfo?.interval || 0);
      const fmtInterval =
        typeof musicInfo?.interval === 'string' && musicInfo.interval.includes(':')
          ? musicInfo.interval
          : msVal > 0
          ? `${String(Math.floor(msVal / 60000)).padStart(2, '0')}:${String(
              Math.floor((msVal % 60000) / 1000)
            ).padStart(2, '0')}`
          : '';

      const normalizedInfo = {
        ...musicInfo,
        songmid: rawId,
        id: rawId,
        hash: String(musicInfo?.hash || rawId),
        strMediaMid: String(musicInfo?.strMediaMid || rawId),
        interval: fmtInterval,
      };

      // Build graceful quality fallback list (e.g. flac24bit -> flac -> 320k -> 128k)
      const descending = ['flac24bit', 'flac', '320k', '128k'];
      const startIdx = descending.indexOf(quality);
      const orderedCandidates = [];
      if (qualitys.includes(quality)) orderedCandidates.push(quality);
      if (startIdx >= 0) {
        for (const q of descending.slice(startIdx + 1)) {
          if (qualitys.includes(q) && !orderedCandidates.includes(q)) orderedCandidates.push(q);
        }
      }
      for (const q of [...qualitys].reverse()) {
        if (!orderedCandidates.includes(q)) orderedCandidates.push(q);
      }

      let lastErr = null;
      for (const q of orderedCandidates) {
        try {
          const url = await this.invokeWorkerResolve({
            source,
            action: 'musicUrl',
            info: {
              type: q,
              musicInfo: normalizedInfo,
            },
          });
          if (typeof url === 'string' && url.startsWith('http')) {
            return { url, quality: q };
          }
          lastErr = new Error('音源未返回有效音频 URL');
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr || new Error('当前音源解析失败，请尝试切换其他平台或音源');
    } finally {
      if (this.worker) this.scheduleIdleShutdown();
    }
  }

  summary() {
    return {
      id: this.id,
      ...this.meta,
      status: this.status,
      error: this.error,
      sources: this.sources,
      updateAlert: this.updateAlert,
    };
  }
}

class LxSourceManager {
  constructor() {
    this.runtimes = new Map();
    this.activeId = null;
    this.loadSavedSources();
  }

  loadSavedSources() {
    try {
      if (!fs.existsSync(META_FILE)) return;
      const data = JSON.parse(fs.readFileSync(META_FILE, 'utf-8'));
      this.activeId = data.activeId || null;
      const needHydrate = [];
      for (const item of data.items || []) {
        const scriptPath = path.join(LX_DIR, `${item.id}.js`);
        if (fs.existsSync(scriptPath)) {
          const raw = fs.readFileSync(scriptPath, 'utf-8');
          const hasCached =
            item.sources && typeof item.sources === 'object' && Object.keys(item.sources).length > 0;
          const rt = new LxSourceRuntime(
            item.id,
            raw,
            item.meta || parseScriptHeader(raw),
            hasCached ? item.sources : null
          );
          this.runtimes.set(item.id, rt);
          if (!hasCached) needHydrate.push(rt);
        }
      }
      if (needHydrate.length > 0) {
        // Hydrate legacy entries sequentially and kill each worker right after caching sources
        (async () => {
          for (const rt of needHydrate) {
            if (!this.runtimes.has(rt.id)) continue;
            try {
              await rt.init();
              this.persist();
            } catch {}
            finally {
              rt.disposeWorkerOnly();
            }
          }
        })().catch(() => {});
      }
    } catch (err) {
      console.warn('[LX] Failed to load registry:', err.message);
    }
  }

  persist() {
    const items = [...this.runtimes.values()].map((rt) => ({
      id: rt.id,
      meta: rt.meta,
      sources: rt.sources,
    }));
    fs.writeFileSync(
      META_FILE,
      JSON.stringify({ activeId: this.activeId, items }, null, 2),
      'utf-8'
    );
  }

  async importScript(rawScript, filename = '') {
    if (!rawScript || !rawScript.trim()) {
      throw new Error('音源脚本内容不能为空');
    }
    const meta = parseScriptHeader(rawScript, filename.replace(/\.js$/i, '') || '自定义 LX 音源');
    const id = `lx_${crypto.createHash('md5').update(`${meta.name}_${Date.now()}`).digest('hex').slice(0, 10)}`;
    fs.writeFileSync(path.join(LX_DIR, `${id}.js`), rawScript, 'utf-8');

    const rt = new LxSourceRuntime(id, rawScript, meta);
    this.runtimes.set(id, rt);
    const summary = await rt.init();
    if (!this.activeId || summary.status === 'ready') {
      this.activeId = id;
    }
    this.persist();
    return summary;
  }

  async importFromUrl(url) {
    if (!/^https?:\/\//i.test(url)) {
      throw new Error('请输入以 http:// 或 https:// 开头的有效 .js 音源链接');
    }
    try {
      const { upstream: res } = await safeFetchRemote(url, {
        requireCoverHost: false,
        timeoutMs: 15000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
      });
      if (!res.ok) throw new Error(`下载音源失败: HTTP ${res.status}`);
      const text = await res.text();
      if (/^\s*<!doctype html|^\s*<html/i.test(text)) {
        throw new Error('该链接返回的是网页 HTML 而非 .js 音源脚本（请使用 Raw 直链）');
      }
      const filename = url.split('/').pop()?.split('?')[0] || 'remote-source.js';
      return this.importScript(text, filename);
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw new Error('下载音源超时（15秒），请检查网络或换用直链');
      }
      throw err;
    }
  }

  setActive(id) {
    if (id && !this.runtimes.has(id)) {
      throw new Error('目标音源不存在');
    }
    this.activeId = id || null;
    this.persist();
  }

  remove(id) {
    this.runtimes.get(id)?.dispose();
    this.runtimes.delete(id);
    const p = path.join(LX_DIR, `${id}.js`);
    if (fs.existsSync(p)) fs.unlinkSync(p);
    if (this.activeId === id) {
      this.activeId = [...this.runtimes.keys()][0] || null;
    }
    this.persist();
  }

  list() {
    return {
      activeId: this.activeId,
      sources: [...this.runtimes.values()].map((rt) => rt.summary()),
    };
  }

  getRuntime(sourceId) {
    const targetId = sourceId || this.activeId;
    if (!targetId) throw new Error('尚未导入或启用任何 LX 音源脚本');
    const rt = this.runtimes.get(targetId);
    if (!rt) throw new Error('指定的 LX 音源不存在');
    return rt;
  }

  sanitizeFilename(name) {
    const cleaned = String(name || 'lx-source')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\.+$/, '');
    return cleaned || 'lx-source';
  }

  exportSource(id) {
    const rt = this.getRuntime(id);
    const diskPath = path.join(LX_DIR, `${rt.id}.js`);
    const script = fs.existsSync(diskPath) ? fs.readFileSync(diskPath, 'utf-8') : rt.rawScript;
    if (!script || !script.trim()) {
      throw new Error('音源脚本内容为空');
    }
    const base = this.sanitizeFilename(rt.meta?.name || rt.id);
    const filename = base.toLowerCase().endsWith('.js') ? base : `${base}.js`;
    return {
      id: rt.id,
      name: rt.meta?.name || rt.id,
      version: rt.meta?.version || '1.0.0',
      filename,
      script,
    };
  }

  exportAll() {
    const used = new Map();
    return [...this.runtimes.values()].map((rt) => {
      const item = this.exportSource(rt.id);
      const key = item.filename.toLowerCase();
      const count = used.get(key) || 0;
      used.set(key, count + 1);
      if (count > 0) {
        const stem = item.filename.replace(/\.js$/i, '');
        return { ...item, filename: `${stem}-${count + 1}.js` };
      }
      return item;
    });
  }
}

export const lxManager = new LxSourceManager();

export function registerLxRoutes(app) {
  app.get('/api/lx/sources', (_req, res) => {
    res.json(lxManager.list());
  });

  app.post('/api/lx/import', async (req, res) => {
    try {
      const { script, url, filename } = req.body || {};
      const summary = url
        ? await lxManager.importFromUrl(String(url).trim())
        : await lxManager.importScript(String(script || ''), String(filename || ''));
      res.json({ ok: true, source: summary, ...lxManager.list() });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/lx/active', (req, res) => {
    try {
      lxManager.setActive(req.body?.id || null);
      res.json({ ok: true, ...lxManager.list() });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.delete('/api/lx/sources/:id', (req, res) => {
    lxManager.remove(req.params.id);
    res.json({ ok: true, ...lxManager.list() });
  });

  app.get('/api/lx/sources/:id/export', (req, res) => {
    try {
      const data = lxManager.exportSource(req.params.id);
      res.json({ ok: true, ...data });
    } catch (err) {
      res.status(404).json({ ok: false, error: err.message });
    }
  });

  app.get('/api/lx/export-all', (_req, res) => {
    try {
      const sources = lxManager.exportAll();
      res.json({ ok: true, sources });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message, sources: [] });
    }
  });

  app.post('/api/lx/reinit/:id', async (req, res) => {
    try {
      const rt = lxManager.getRuntime(req.params.id);
      const summary = await rt.init();
      res.json({ ok: true, source: summary, ...lxManager.list() });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/lx/music-url', async (req, res) => {
    try {
      const { sourceId, platform = 'wy', quality = '320k', musicInfo } = req.body || {};
      if (!musicInfo) return res.status(400).json({ error: 'missing musicInfo' });
      const rt = lxManager.getRuntime(sourceId);
      const result = await rt.resolveMusicUrl(platform, quality, musicInfo);
      res.json({ ok: true, ...result, sourceName: rt.meta.name });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });
}
