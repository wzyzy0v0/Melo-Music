import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const DATA_DIR = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), '.aura-music'),
  'AuraMusic'
);
const LX_DIR = path.join(DATA_DIR, 'lx_sources');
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

  fetch(url, {
    method,
    headers,
    body: ['GET', 'HEAD'].includes(method) ? undefined : body,
    signal: controller.signal,
  })
    .then(async (res) => {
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

class LxSourceRuntime {
  constructor(id, rawScript, meta) {
    this.id = id;
    this.rawScript = rawScript;
    this.meta = meta;
    this.status = 'loading';
    this.error = null;
    this.sources = {};
    this.requestHandler = null;
    this.updateAlert = null;
  }

  async init() {
    this.status = 'loading';
    this.error = null;
    this.sources = {};
    this.requestHandler = null;

    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve(this.summary());
        }
      };

      const initTimeout = setTimeout(() => {
        if (this.status === 'loading') {
          this.status = 'error';
          this.error = '音源脚本初始化超时（未触发 lx.send(EVENT_NAMES.inited)）';
        }
        done();
      }, 10000);

      const lxObject = {
        EVENT_NAMES,
        env: 'desktop',
        version: '2.0.0',
        currentScriptInfo: {
          ...this.meta,
          rawScript: this.rawScript,
        },
        request: lxRequest,
        utils: createLxUtils(),
        on: (eventName, handler) => {
          if (eventName === EVENT_NAMES.request && typeof handler === 'function') {
            this.requestHandler = handler;
          }
        },
        send: (eventName, data) => {
          if (eventName === EVENT_NAMES.inited) {
            clearTimeout(initTimeout);
            if (data?.status === false) {
              this.status = 'error';
              this.error = data.message || '音源脚本返回初始化失败';
            } else {
              this.status = 'ready';
              this.sources = data?.sources || {};
            }
            done();
          } else if (eventName === EVENT_NAMES.updateAlert) {
            this.updateAlert = data;
          }
        },
      };

      const sandbox = {
        globalThis: null,
        window: null,
        lx: lxObject,
        console: {
          log: (...a) => console.log(`[LX:${this.meta.name}]`, ...a),
          warn: (...a) => console.warn(`[LX:${this.meta.name}]`, ...a),
          error: (...a) => console.error(`[LX:${this.meta.name}]`, ...a),
        },
        Buffer,
        URL,
        URLSearchParams,
        TextEncoder,
        TextDecoder,
        atob,
        btoa,
        setTimeout,
        clearTimeout,
        Promise,
      };
      sandbox.globalThis = sandbox;
      sandbox.window = sandbox;

      try {
        const context = vm.createContext(sandbox);
        const script = new vm.Script(this.rawScript, {
          filename: `${this.id}.js`,
          timeout: 8000,
        });
        script.runInContext(context);
      } catch (err) {
        clearTimeout(initTimeout);
        this.status = 'error';
        this.error = `脚本执行异常: ${err.message}`;
        done();
      }
    });
  }

  async resolveMusicUrl(source, quality, musicInfo) {
    if (this.status !== 'ready' || !this.requestHandler) {
      throw new Error(this.error || '当前 LX 音源未就绪');
    }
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
        const url = await this.requestHandler({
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
      for (const item of data.items || []) {
        const scriptPath = path.join(LX_DIR, `${item.id}.js`);
        if (fs.existsSync(scriptPath)) {
          const raw = fs.readFileSync(scriptPath, 'utf-8');
          const rt = new LxSourceRuntime(item.id, raw, item.meta || parseScriptHeader(raw));
          this.runtimes.set(item.id, rt);
          rt.init().catch(() => {});
        }
      }
    } catch (err) {
      console.warn('[LX] Failed to load registry:', err.message);
    }
  }

  persist() {
    const items = [...this.runtimes.values()].map((rt) => ({
      id: rt.id,
      meta: rt.meta,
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
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`下载音源失败: HTTP ${res.status}`);
      const text = await res.text();
      if (/^\s*<!doctype html|^\s*<html/i.test(text)) {
        throw new Error('该链接返回的是网页 HTML 而非 .js 音源脚本（请使用 Raw 直链）');
      }
      const filename = url.split('/').pop()?.split('?')[0] || 'remote-source.js';
      return this.importScript(text, filename);
    } catch (err) {
      clearTimeout(timer);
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
