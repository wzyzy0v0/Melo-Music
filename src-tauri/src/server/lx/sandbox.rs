use crate::security;
use aes::Aes128;
use base64::engine::general_purpose::{STANDARD as B64, STANDARD_NO_PAD as B64_NO_PAD};
use base64::Engine;
use cbc::cipher::{block_padding::Pkcs7, BlockEncryptMut, KeyInit, KeyIvInit};
use flate2::read::{ZlibDecoder, ZlibEncoder};
use flate2::Compression;
use md5::{Digest, Md5};
use rand::RngCore;
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::redirect::Policy;
use rquickjs::function::Func;
use rquickjs::{AsyncContext, AsyncRuntime, CatchResultExt, Ctx, Error as JsError};
use rsa::pkcs1::DecodeRsaPublicKey;
use rsa::pkcs8::DecodePublicKey;
use rsa::traits::PublicKeyParts;
use rsa::{BigUint, RsaPublicKey};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::Read;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const DEFAULT_LX_MEM_MB: usize = 128;
const MIN_LX_MEM_MB: usize = 32;
const MAX_LX_MEM_MB: usize = 512;
const MAX_STACK_BYTES: usize = 2 * 1024 * 1024;
const MAX_LX_HTTP_RESP_BYTES: usize = 10 * 1024 * 1024;
const MAX_REDIRECT_HOPS: usize = 5;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScriptMeta {
    pub name: String,
    pub description: String,
    pub version: String,
    pub author: String,
    pub homepage: String,
}

#[derive(Debug, Clone)]
pub struct LxInitResult {
    pub sources: Value,
    pub update_alert: Option<Value>,
}

pub fn configured_memory_limit_bytes() -> usize {
    let mb = std::env::var("MELO_LX_MEM_MB")
        .ok()
        .and_then(|v| v.trim().parse::<usize>().ok())
        .unwrap_or(DEFAULT_LX_MEM_MB)
        .clamp(MIN_LX_MEM_MB, MAX_LX_MEM_MB);
    mb * 1024 * 1024
}

pub fn parse_script_header(raw_script: &str, fallback_name: &str) -> ScriptMeta {
    let block = Regex::new(r"(?s)/\*.*?\*/")
        .ok()
        .and_then(|re| re.find(raw_script))
        .map(|m| m.as_str())
        .unwrap_or("");
    let extract = |tag: &str| -> String {
        Regex::new(&format!(r"(?m)@{tag}\s+(.+)"))
            .ok()
            .and_then(|re| re.captures(block))
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().trim().to_string())
            .unwrap_or_default()
    };
    let name = extract("name");
    let description = extract("description");
    let version = extract("version");
    let author = extract("author");
    let homepage = extract("homepage");
    ScriptMeta {
        name: if name.is_empty() {
            fallback_name.to_string()
        } else {
            name
        },
        description: if description.is_empty() {
            "兼容 lx-music-desktop 自定义源脚本".to_string()
        } else {
            description
        },
        version: if version.is_empty() {
            "1.0.0".to_string()
        } else {
            version
        },
        author: if author.is_empty() {
            "社区作者".to_string()
        } else {
            author
        },
        homepage,
    }
}

fn decode_bytes(input: &str, encoding: &str) -> Vec<u8> {
    match encoding.to_ascii_lowercase().as_str() {
        "base64" => B64
            .decode(input.trim())
            .or_else(|_| B64_NO_PAD.decode(input.trim()))
            .unwrap_or_default(),
        "hex" => hex::decode(input.trim()).unwrap_or_default(),
        "binary" | "latin1" => input.chars().map(|c| (c as u32 & 0xff) as u8).collect(),
        _ => input.as_bytes().to_vec(),
    }
}

fn encode_bytes(bytes: &[u8], encoding: &str) -> String {
    match encoding.to_ascii_lowercase().as_str() {
        "base64" => B64.encode(bytes),
        "hex" => hex::encode(bytes),
        "binary" | "latin1" => bytes.iter().map(|b| *b as char).collect(),
        _ => String::from_utf8_lossy(bytes).to_string(),
    }
}

fn aes_encrypt_b64(
    data_b64: String,
    mode: String,
    key_b64: String,
    iv_b64: String,
) -> Result<String, String> {
    let data = B64.decode(data_b64.trim()).map_err(|e| format!("data b64: {e}"))?;
    let key = B64.decode(key_b64.trim()).map_err(|e| format!("key b64: {e}"))?;
    let iv = B64.decode(iv_b64.trim()).map_err(|e| format!("iv b64: {e}"))?;
    let m = mode.to_ascii_lowercase();
    let out = match m.as_str() {
        "aes-128-ecb" => {
            let cipher = ecb::Encryptor::<Aes128>::new_from_slice(&key)
                .map_err(|e| format!("aes-128-ecb key: {e}"))?;
            cipher.encrypt_padded_vec_mut::<Pkcs7>(&data)
        }
        "aes-256-ecb" => {
            let cipher = ecb::Encryptor::<aes::Aes256>::new_from_slice(&key)
                .map_err(|e| format!("aes-256-ecb key: {e}"))?;
            cipher.encrypt_padded_vec_mut::<Pkcs7>(&data)
        }
        "aes-128-cbc" => {
            let cipher = cbc::Encryptor::<Aes128>::new_from_slices(&key, &iv)
                .map_err(|e| format!("aes-128-cbc key/iv: {e}"))?;
            cipher.encrypt_padded_vec_mut::<Pkcs7>(&data)
        }
        "aes-256-cbc" => {
            let cipher = cbc::Encryptor::<aes::Aes256>::new_from_slices(&key, &iv)
                .map_err(|e| format!("aes-256-cbc key/iv: {e}"))?;
            cipher.encrypt_padded_vec_mut::<Pkcs7>(&data)
        }
        other => return Err(format!("unsupported aes mode: {other}")),
    };
    Ok(B64.encode(out))
}

fn rsa_encrypt_b64(data_b64: String, pem: String) -> Result<String, String> {
    let data = B64.decode(data_b64.trim()).map_err(|e| format!("rsa data b64: {e}"))?;
    let pub_key = RsaPublicKey::from_public_key_pem(&pem)
        .or_else(|_| RsaPublicKey::from_pkcs1_pem(&pem))
        .map_err(|e| format!("rsa pem: {e}"))?;
    let k = pub_key.size();
    if data.len() > k {
        return Err("rsa input too large".to_string());
    }
    let mut padded = vec![0u8; k];
    padded[k - data.len()..].copy_from_slice(&data);
    let m = BigUint::from_bytes_be(&padded);
    let c = m.modpow(pub_key.e(), pub_key.n());
    let mut out = c.to_bytes_be();
    if out.len() < k {
        let mut full = vec![0u8; k - out.len()];
        full.extend_from_slice(&out);
        out = full;
    }
    Ok(B64.encode(out))
}

fn zlib_inflate_b64(data_b64: String) -> Result<String, String> {
    let data = B64.decode(data_b64.trim()).map_err(|e| format!("inflate b64: {e}"))?;
    let mut dec = ZlibDecoder::new(&data[..]);
    let mut out = Vec::new();
    dec.read_to_end(&mut out)
        .map_err(|e| format!("inflate err: {e}"))?;
    Ok(B64.encode(out))
}

fn zlib_deflate_b64(data_b64: String) -> Result<String, String> {
    let data = B64.decode(data_b64.trim()).map_err(|e| format!("deflate b64: {e}"))?;
    let mut enc = ZlibEncoder::new(&data[..], Compression::default());
    let mut out = Vec::new();
    enc.read_to_end(&mut out)
        .map_err(|e| format!("deflate err: {e}"))?;
    Ok(B64.encode(out))
}

#[derive(Default)]
struct SharedState {
    inited_data: Option<Value>,
    update_alert: Option<Value>,
    request_handler_ready: bool,
}

const POLYFILL_JS: &str = r#"
(function(g) {
  g.globalThis = g;
  g.window = g;
  g.self = g;

  const _timers = new Map();
  let _timerSeq = 1;
  g.setTimeout = function(fn, ms) {
    const id = _timerSeq++;
    const handle = { cancelled: false };
    _timers.set(id, handle);
    __host_sleep_ms(Number(ms) || 0).then(() => {
      if (!handle.cancelled) {
        _timers.delete(id);
        try { if (typeof fn === 'function') fn(); } catch (_) {}
      }
    });
    return id;
  };
  g.clearTimeout = function(id) {
    const h = _timers.get(id);
    if (h) { h.cancelled = true; _timers.delete(id); }
  };
  g.setInterval = function(fn, ms) {
    const id = _timerSeq++;
    const handle = { cancelled: false };
    _timers.set(id, handle);
    function tick() {
      if (handle.cancelled) return;
      __host_sleep_ms(Math.max(10, Number(ms) || 10)).then(() => {
        if (!handle.cancelled) {
          try { if (typeof fn === 'function') fn(); } catch (_) {}
          tick();
        }
      });
    }
    tick();
    return id;
  };
  g.clearInterval = g.clearTimeout;
  g.queueMicrotask = function(fn) { Promise.resolve().then(fn); };

  g.console = {
    log: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
  };

  g.atob = function(str) {
    return __host_decode_to_str(String(str || ''), 'base64', 'binary');
  };
  g.btoa = function(str) {
    return __host_encode_str(String(str || ''), 'binary', 'base64');
  };

  class MiniBuffer extends Uint8Array {
    constructor(arg, encoding) {
      if (typeof arg === 'number') {
        super(arg);
      } else if (typeof arg === 'string') {
        const b64 = __host_encode_str(arg, encoding || 'utf8', 'base64');
        const bin = g.atob(b64);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        super(arr);
      } else if (arg instanceof ArrayBuffer) {
        super(arg);
      } else if (ArrayBuffer.isView(arg)) {
        super(arg.buffer, arg.byteOffset, arg.byteLength);
      } else if (Array.isArray(arg)) {
        super(arg);
      } else {
        super(0);
      }
    }
    toString(encoding = 'utf8', start = 0, end = this.length) {
      const slice = this.subarray(start, end);
      let bin = '';
      for (let i = 0; i < slice.length; i++) bin += String.fromCharCode(slice[i]);
      const enc = (encoding || 'utf8').toLowerCase();
      if (enc === 'binary' || enc === 'latin1') return bin;
      const b64 = g.btoa(bin);
      return __host_decode_to_str(b64, 'base64', enc);
    }
    static from(value, encoding) {
      return new MiniBuffer(value, encoding);
    }
    static alloc(size, fill = 0) {
      const b = new MiniBuffer(size);
      if (fill) b.fill(fill);
      return b;
    }
    static isBuffer(x) {
      return x instanceof Uint8Array;
    }
    static concat(list, totalLength) {
      const len = totalLength !== undefined ? totalLength : list.reduce((s, x) => s + x.length, 0);
      const out = new MiniBuffer(len);
      let offset = 0;
      for (const item of list) {
        out.set(item, offset);
        offset += item.length;
      }
      return out;
    }
  }
  g.Buffer = MiniBuffer;

  function toB64(input) {
    if (typeof input === 'string') return __host_encode_str(input, 'utf8', 'base64');
    if (input instanceof Uint8Array) {
      let bin = '';
      for (let i = 0; i < input.length; i++) bin += String.fromCharCode(input[i]);
      return g.btoa(bin);
    }
    if (input instanceof ArrayBuffer) return toB64(new Uint8Array(input));
    return __host_encode_str(String(input ?? ''), 'utf8', 'base64');
  }
  function fromB64(b64) {
    const bin = g.atob(b64);
    const out = new MiniBuffer(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  g.TextEncoder = class TextEncoder {
    encode(str = '') { return MiniBuffer.from(String(str), 'utf8'); }
  };
  g.TextDecoder = class TextDecoder {
    decode(buf) {
      if (!buf) return '';
      const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
      return MiniBuffer.from(u8).toString('utf8');
    }
  };

  g.URLSearchParams = class URLSearchParams {
    constructor(init) {
      this._pairs = [];
      if (typeof init === 'string') {
        const s = init.replace(/^\?/, '');
        if (s) {
          for (const part of s.split('&')) {
            if (!part) continue;
            const eq = part.indexOf('=');
            if (eq >= 0) {
              this._pairs.push([decodeURIComponent(part.slice(0, eq).replace(/\+/g, ' ')), decodeURIComponent(part.slice(eq + 1).replace(/\+/g, ' '))]);
            } else {
              this._pairs.push([decodeURIComponent(part.replace(/\+/g, ' ')), '']);
            }
          }
        }
      } else if (init && typeof init === 'object') {
        for (const k of Object.keys(init)) this._pairs.push([k, String(init[k])]);
      }
    }
    append(k, v) { this._pairs.push([String(k), String(v)]); }
    set(k, v) { this._pairs = this._pairs.filter(([pk]) => pk !== k); this._pairs.push([String(k), String(v)]); }
    get(k) { const f = this._pairs.find(([pk]) => pk === k); return f ? f[1] : null; }
    has(k) { return this._pairs.some(([pk]) => pk === k); }
    toString() { return this._pairs.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&'); }
  };

  g.URL = class URL {
    constructor(href, base) {
      const resolved = __host_parse_url(String(href), base ? String(base) : '');
      const obj = JSON.parse(resolved);
      if (obj.error) throw new TypeError(obj.error);
      this.href = obj.href;
      this.protocol = obj.protocol;
      this.hostname = obj.hostname;
      this.host = obj.host;
      this.port = obj.port;
      this.pathname = obj.pathname;
      this.search = obj.search;
      this.hash = obj.hash;
      this.origin = obj.origin;
      this.searchParams = new URLSearchParams(obj.search);
    }
    toString() { return this.href; }
  };

  const EVENT_NAMES = { request: 'request', inited: 'inited', updateAlert: 'updateAlert' };
  let _requestHandler = null;

  g.__lx_invoke_request = async function(payloadJson) {
    if (typeof _requestHandler !== 'function') throw new Error('音源未注册 request 处理器');
    const payload = JSON.parse(payloadJson);
    const res = await _requestHandler(payload);
    return typeof res === 'string' ? res : JSON.stringify(res);
  };

  g.lx = {
    EVENT_NAMES,
    env: 'desktop',
    version: '2.0.0',
    currentScriptInfo: JSON.parse(__host_script_info_json()),
    on(eventName, handler) {
      if (eventName === EVENT_NAMES.request && typeof handler === 'function') {
        _requestHandler = handler;
        try { __host_request_ready(); } catch (_) {}
      }
    },
    send(eventName, data) {
      __host_send(String(eventName), JSON.stringify(data ?? null));
    },
    request(url, options, callback) {
      let opts = options;
      let cb = callback;
      if (typeof options === 'function') { cb = options; opts = {}; }
      opts = opts || {};
      let cancelled = false;
      const reqJson = JSON.stringify({
        url: String(url),
        method: String(opts.method || 'GET').toUpperCase(),
        headers: opts.headers || {},
        body: opts.body,
        form: opts.form,
        timeout: Number(opts.timeout || 15000),
      });
      __host_http_request(reqJson).then((respJson) => {
        if (cancelled) return;
        const parsed = JSON.parse(respJson);
        if (parsed.error) {
          if (typeof cb === 'function') cb(new Error(parsed.error), null, null);
          return;
        }
        if (parsed.isBinary && parsed.rawB64) {
          const buf = fromB64(parsed.rawB64);
          const resp = {
            statusCode: parsed.statusCode,
            statusMessage: parsed.statusMessage || '',
            headers: parsed.headers || {},
            raw: buf.toString('binary'),
            body: buf,
          };
          if (typeof cb === 'function') cb(null, resp, buf);
          return;
        }
        let parsedBody = parsed.raw;
        try { parsedBody = JSON.parse(parsed.raw); } catch {}
        const resp = {
          statusCode: parsed.statusCode,
          statusMessage: parsed.statusMessage || '',
          headers: parsed.headers || {},
          raw: parsed.raw,
          body: parsedBody,
        };
        if (typeof cb === 'function') cb(null, resp, parsedBody);
      }).catch((e) => {
        if (cancelled) return;
        if (typeof cb === 'function') cb(e instanceof Error ? e : new Error(String(e)), null, null);
      });
      return () => { cancelled = true; };
    },
    utils: {
      buffer: {
        from: (...args) => MiniBuffer.from(...args),
        bufToString: (buf, format) => {
          if (typeof buf === 'string') return MiniBuffer.from(buf, 'binary').toString(format || 'utf8');
          return MiniBuffer.from(buf).toString(format || 'utf8');
        },
      },
      crypto: {
        aesEncrypt(buffer, mode, key, iv) {
          const outB64 = __host_aes_encrypt(toB64(buffer), String(mode), toB64(key), iv ? toB64(iv) : '');
          if (outB64.startsWith('ERR:')) throw new Error(outB64.slice(4));
          return fromB64(outB64);
        },
        rsaEncrypt(buffer, key) {
          const outB64 = __host_rsa_encrypt(toB64(buffer), String(key));
          if (outB64.startsWith('ERR:')) throw new Error(outB64.slice(4));
          return fromB64(outB64);
        },
        randomBytes(size) {
          return fromB64(__host_random_bytes(Number(size) || 0));
        },
        md5(str) {
          return __host_md5(typeof str === 'string' ? str : toB64(str), typeof str === 'string');
        },
      },
      zlib: {
        inflate(buf) {
          const res = __host_zlib_inflate(toB64(buf));
          if (res.startsWith('ERR:')) return Promise.reject(new Error(res.slice(4)));
          return Promise.resolve(fromB64(res));
        },
        deflate(data) {
          const res = __host_zlib_deflate(toB64(data));
          if (res.startsWith('ERR:')) return Promise.reject(new Error(res.slice(4)));
          return Promise.resolve(fromB64(res));
        },
      },
    },
  };
})(globalThis);
"#;

/// SSRF-hardened HTTP client for untrusted community LX scripts.
/// Validates EVERY redirect hop against private/loopback/link-local IPs.
async fn perform_safe_lx_http(req_json: String) -> String {
    let val: Value = match serde_json::from_str(&req_json) {
        Ok(v) => v,
        Err(e) => return json!({ "error": format!("bad req json: {e}") }).to_string(),
    };
    let raw_url = val.get("url").and_then(|v| v.as_str()).unwrap_or("").trim();
    let method_str = val.get("method").and_then(|v| v.as_str()).unwrap_or("GET");
    let timeout_ms = val
        .get("timeout")
        .and_then(|v| v.as_u64())
        .unwrap_or(15000)
        .clamp(500, 30000);
    let method = match reqwest::Method::from_bytes(method_str.as_bytes()) {
        Ok(m) => m,
        Err(e) => return json!({ "error": format!("bad method: {e}") }).to_string(),
    };

    let mut headers = HeaderMap::new();
    let mut has_range_header = false;
    if let Some(obj) = val.get("headers").and_then(|v| v.as_object()) {
        for (k, v) in obj {
            if k.eq_ignore_ascii_case("range") {
                has_range_header = true;
            }
            let val_str = v
                .as_str()
                .map(|s| s.to_string())
                .unwrap_or_else(|| v.to_string());
            if let (Ok(hn), Ok(hv)) = (
                HeaderName::from_bytes(k.as_bytes()),
                HeaderValue::from_str(&val_str),
            ) {
                headers.insert(hn, hv);
            }
        }
    }

    let host = crate::audio_engine::source::extract_host(raw_url);
    let mut builder = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
        .redirect(Policy::none())
        .timeout(Duration::from_millis(timeout_ms));
    if crate::audio_engine::source::is_cn_or_local_direct_host(&host) {
        builder = builder.no_proxy();
    }
    let client = match builder.build() {
        Ok(c) => c,
        Err(e) => return json!({ "error": e.to_string() }).to_string(),
    };

    let mut current = match security::validate_remote_url_ssrf(raw_url, false).await {
        Ok(u) => u,
        Err(e) => return json!({ "error": e }).to_string(),
    };

    let mut current_method = method;
    let body_val = val.get("body").filter(|v| !v.is_null()).cloned();
    let form_val = val.get("form").and_then(|v| v.as_object()).cloned();

    for _ in 0..=MAX_REDIRECT_HOPS {
        let mut req = client.request(current_method.clone(), current.clone()).headers(headers.clone());
        if current_method != reqwest::Method::GET && current_method != reqwest::Method::HEAD {
            if let Some(ref b) = body_val {
                if let Some(s) = b.as_str() {
                    req = req.body(s.to_string());
                } else {
                    if !headers.contains_key("content-type") {
                        req = req.header("Content-Type", "application/json");
                    }
                    req = req.body(b.to_string());
                }
            } else if let Some(ref f) = form_val {
                let pairs: Vec<(String, String)> = f
                    .iter()
                    .map(|(k, v)| {
                        (
                            k.clone(),
                            v.as_str()
                                .map(|s| s.to_string())
                                .unwrap_or_else(|| v.to_string()),
                        )
                    })
                    .collect();
                req = req.form(&pairs);
            }
        }

        let mut resp = match req.send().await {
            Ok(r) => r,
            Err(e) => return json!({ "error": e.to_string() }).to_string(),
        };

        if resp.status().is_redirection() {
            let Some(loc) = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
            else {
                return json!({ "error": "重定向响应缺少 Location 头" }).to_string();
            };
            let next_url = match current.join(loc) {
                Ok(u) => u,
                Err(_) => return json!({ "error": "重定向目标地址无效" }).to_string(),
            };
            current = match security::validate_remote_url_ssrf(next_url.as_str(), false).await {
                Ok(u) => u,
                Err(e) => return json!({ "error": e }).to_string(),
            };
            if matches!(resp.status().as_u16(), 301 | 302 | 303) {
                current_method = reqwest::Method::GET;
            }
            continue;
        }

        let status = resp.status();
        let mut resp_headers = serde_json::Map::new();
        for (k, v) in resp.headers() {
            if let Ok(vs) = v.to_str() {
                resp_headers.insert(k.as_str().to_string(), Value::String(vs.to_string()));
            }
        }

        let mut bytes = Vec::new();
        while let Ok(Some(chunk)) = resp.chunk().await {
            if bytes.len() + chunk.len() > MAX_LX_HTTP_RESP_BYTES {
                return json!({ "error": "上游响应体超出 10 MB 限制" }).to_string();
            }
            bytes.extend_from_slice(&chunk);
        }
        let ct_lower = resp_headers
            .get("content-type")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let is_binary_ct = ct_lower.starts_with("audio/")
            || ct_lower.starts_with("video/")
            || ct_lower.starts_with("image/")
            || ct_lower.starts_with("application/octet-stream");
        let is_binary = has_range_header || is_binary_ct || std::str::from_utf8(&bytes).is_err();
        if is_binary {
            return json!({
                "statusCode": status.as_u16(),
                "statusMessage": status.canonical_reason().unwrap_or(""),
                "headers": resp_headers,
                "isBinary": true,
                "rawB64": B64.encode(&bytes),
                "raw": "",
            })
            .to_string();
        }
        let raw = String::from_utf8_lossy(&bytes).to_string();
        return json!({
            "statusCode": status.as_u16(),
            "statusMessage": status.canonical_reason().unwrap_or(""),
            "headers": resp_headers,
            "isBinary": false,
            "raw": raw,
        })
        .to_string();
    }
    json!({ "error": "重定向次数超过安全上限" }).to_string()
}

async fn setup_runtime_and_eval(
    raw_script: &str,
    meta: &ScriptMeta,
    mem_limit_bytes: usize,
    require_inited_event: bool,
) -> Result<(AsyncRuntime, AsyncContext, Arc<Mutex<SharedState>>, Arc<Mutex<Instant>>), String> {
    let runtime = AsyncRuntime::new().map_err(|e| format!("初始化 QuickJS 运行时失败: {e}"))?;
    runtime.set_memory_limit(mem_limit_bytes).await;
    runtime.set_max_stack_size(MAX_STACK_BYTES).await;

    let deadline = Arc::new(Mutex::new(Instant::now() + Duration::from_secs(12)));
    let deadline_cb = deadline.clone();
    let timed_out = Arc::new(AtomicBool::new(false));
    let timed_out_cb = timed_out.clone();
    runtime
        .set_interrupt_handler(Some(Box::new(move || {
            let dl = *deadline_cb.lock().unwrap();
            if Instant::now() > dl {
                timed_out_cb.store(true, Ordering::SeqCst);
                true
            } else {
                false
            }
        })))
        .await;

    let context = AsyncContext::full(&runtime)
        .await
        .map_err(|e| format!("创建 QuickJS 上下文失败: {e}"))?;
    let shared = Arc::new(Mutex::new(SharedState::default()));
    let init_notify = Arc::new(tokio::sync::Notify::new());
    let script_info_json = json!({
        "name": meta.name,
        "description": meta.description,
        "version": meta.version,
        "author": meta.author,
        "homepage": meta.homepage,
        "rawScript": raw_script,
    })
    .to_string();

    let eval_res: Result<(), String> = context
        .with(|ctx: Ctx<'_>| {
            let globals = ctx.globals();
            let si_clone = script_info_json.clone();
            globals
                .set("__host_script_info_json", Func::from(move || si_clone.clone()))
                .map_err(|e| e.to_string())?;

            let shared_ready = shared.clone();
            let notify_ready = init_notify.clone();
            globals
                .set(
                    "__host_request_ready",
                    Func::from(move || {
                        let mut st = shared_ready.lock().unwrap();
                        st.request_handler_ready = true;
                        notify_ready.notify_waiters();
                    }),
                )
                .map_err(|e| e.to_string())?;

            let shared_send = shared.clone();
            let notify_send = init_notify.clone();
            globals
                .set(
                    "__host_send",
                    Func::from(move |event: String, data_json: String| {
                        let parsed =
                            serde_json::from_str::<Value>(&data_json).unwrap_or(Value::Null);
                        let mut st = shared_send.lock().unwrap();
                        if event == "inited" {
                            st.inited_data = Some(parsed);
                            notify_send.notify_waiters();
                        } else if event == "updateAlert" {
                            st.update_alert = Some(parsed);
                            notify_send.notify_waiters();
                        }
                    }),
                )
                .map_err(|e| e.to_string())?;

            globals
                .set(
                    "__host_encode_str",
                    Func::from(|s: String, from_enc: String, to_enc: String| {
                        encode_bytes(&decode_bytes(&s, &from_enc), &to_enc)
                    }),
                )
                .map_err(|e| e.to_string())?;

            globals
                .set(
                    "__host_decode_to_str",
                    Func::from(|s: String, from_enc: String, to_enc: String| {
                        encode_bytes(&decode_bytes(&s, &from_enc), &to_enc)
                    }),
                )
                .map_err(|e| e.to_string())?;

            globals
                .set(
                    "__host_aes_encrypt",
                    Func::from(|data_b64: String, mode: String, key_b64: String, iv_b64: String| {
                        aes_encrypt_b64(data_b64, mode, key_b64, iv_b64)
                            .unwrap_or_else(|e| format!("ERR:{e}"))
                    }),
                )
                .map_err(|e| e.to_string())?;

            globals
                .set(
                    "__host_rsa_encrypt",
                    Func::from(|data_b64: String, pem: String| {
                        rsa_encrypt_b64(data_b64, pem).unwrap_or_else(|e| format!("ERR:{e}"))
                    }),
                )
                .map_err(|e| e.to_string())?;

            globals
                .set(
                    "__host_random_bytes",
                    Func::from(|n: u32| {
                        let mut buf = vec![0u8; (n as usize).min(4096)];
                        rand::thread_rng().fill_bytes(&mut buf);
                        B64.encode(buf)
                    }),
                )
                .map_err(|e| e.to_string())?;

            globals
                .set(
                    "__host_md5",
                    Func::from(|input: String, is_utf8: bool| {
                        let bytes = if is_utf8 {
                            input.into_bytes()
                        } else {
                            B64.decode(input.trim()).unwrap_or_default()
                        };
                        let mut h = Md5::new();
                        h.update(&bytes);
                        hex::encode(h.finalize())
                    }),
                )
                .map_err(|e| e.to_string())?;

            globals
                .set(
                    "__host_zlib_inflate",
                    Func::from(|b64: String| {
                        zlib_inflate_b64(b64).unwrap_or_else(|e| format!("ERR:{e}"))
                    }),
                )
                .map_err(|e| e.to_string())?;

            globals
                .set(
                    "__host_zlib_deflate",
                    Func::from(|b64: String| {
                        zlib_deflate_b64(b64).unwrap_or_else(|e| format!("ERR:{e}"))
                    }),
                )
                .map_err(|e| e.to_string())?;

            globals
                .set(
                    "__host_parse_url",
                    Func::from(|href: String, base: String| {
                        let parsed = if base.is_empty() {
                            url::Url::parse(&href)
                        } else {
                            url::Url::parse(&base).and_then(|b| b.join(&href))
                        };
                        match parsed {
                            Ok(u) => {
                                let port = u.port().map(|p| p.to_string()).unwrap_or_default();
                                let host = if port.is_empty() {
                                    u.host_str().unwrap_or("").to_string()
                                } else {
                                    format!("{}:{}", u.host_str().unwrap_or(""), port)
                                };
                                let search = u.query().map(|q| format!("?{q}")).unwrap_or_default();
                                let hash = u.fragment().map(|f| format!("#{f}")).unwrap_or_default();
                                json!({
                                    "href": u.as_str(),
                                    "protocol": format!("{}:", u.scheme()),
                                    "hostname": u.host_str().unwrap_or(""),
                                    "host": host,
                                    "port": port,
                                    "pathname": u.path(),
                                    "search": search,
                                    "hash": hash,
                                    "origin": u.origin().ascii_serialization(),
                                })
                                .to_string()
                            }
                            Err(e) => json!({ "error": e.to_string() }).to_string(),
                        }
                    }),
                )
                .map_err(|e| e.to_string())?;

            globals
                .set(
                    "__host_sleep_ms",
                    Func::from(rquickjs::function::Async(|ms: f64| async move {
                        let capped = ms.max(0.0).min(10000.0) as u64;
                        tokio::time::sleep(Duration::from_millis(capped)).await;
                        Ok::<(), JsError>(())
                    })),
                )
                .map_err(|e| e.to_string())?;

            globals
                .set(
                    "__host_http_request",
                    Func::from(rquickjs::function::Async(|req_json: String| async move {
                        Ok::<String, JsError>(perform_safe_lx_http(req_json).await)
                    })),
                )
                .map_err(|e| e.to_string())?;

            ctx.eval::<(), _>(POLYFILL_JS)
                .catch(&ctx)
                .map_err(|e| format!("polyfill eval error: {e}"))?;
            ctx.eval::<(), _>(raw_script)
                .catch(&ctx)
                .map_err(|e| format!("脚本执行异常: {e}"))?;
            Ok(())
        })
        .await;

    eval_res?;

    let wait_start = Instant::now();
    let wait_deadline = wait_start + Duration::from_secs(10);
    loop {
        let (has_inited, has_alert, handler_ready) = {
            let st = shared.lock().unwrap();
            (
                st.inited_data.is_some(),
                st.update_alert.is_some(),
                st.request_handler_ready,
            )
        };
        if has_inited {
            break;
        }
        let elapsed = wait_start.elapsed();
        if !require_inited_event && handler_ready && (has_alert || elapsed >= Duration::from_millis(2500)) {
            break;
        }
        if Instant::now() > wait_deadline {
            if require_inited_event && has_alert {
                return Err("音源脚本提示需要更新，未完成初始化".to_string());
            }
            return Err("音源脚本初始化超时（未触发 lx.send(EVENT_NAMES.inited)）".to_string());
        }
        let next_tick = if !require_inited_event && handler_ready {
            (wait_start + Duration::from_millis(2500)).min(wait_deadline)
        } else {
            wait_deadline
        };
        // Drive QuickJS AsyncRuntime futures (including __host_http_request & __host_sleep_ms)
        tokio::select! {
            _ = runtime.idle() => {
                let (has_inited2, has_alert2, handler_ready2) = {
                    let st = shared.lock().unwrap();
                    (st.inited_data.is_some(), st.update_alert.is_some(), st.request_handler_ready)
                };
                if has_inited2 || (!require_inited_event && handler_ready2) {
                    break;
                }
                if require_inited_event && has_alert2 {
                    return Err("音源脚本提示需要更新，未完成初始化".to_string());
                }
                return Err("音源脚本未触发 lx.send(EVENT_NAMES.inited)".to_string());
            }
            _ = init_notify.notified() => {}
            _ = tokio::time::sleep_until(tokio::time::Instant::from_std(next_tick)) => {}
        }
    }

    Ok((runtime, context, shared, deadline))
}

pub async fn init_lx_script(
    raw_script: &str,
    meta: &ScriptMeta,
    mem_limit_bytes: usize,
) -> Result<LxInitResult, String> {
    let raw_owned = raw_script.to_string();
    let meta_owned = meta.clone();
    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::Builder::new()
        .name("melo-lx-init".to_string())
        .spawn(move || {
            let res = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|e| format!("创建 LX 沙箱运行时失败: {e}"))
                .and_then(|rt| {
                    rt.block_on(async move {
                        let (_qjs_rt, _ctx, shared, _dl) =
                            setup_runtime_and_eval(&raw_owned, &meta_owned, mem_limit_bytes, true).await?;
                        let st = shared.lock().unwrap();
                        let inited = st
                            .inited_data
                            .clone()
                            .ok_or_else(|| "音源脚本未返回初始化信息".to_string())?;
                        if inited.get("status").and_then(|b| b.as_bool()) == Some(false) {
                            let msg = inited
                                .get("message")
                                .and_then(|v| v.as_str())
                                .unwrap_or("音源脚本返回初始化失败");
                            return Err(msg.to_string());
                        }
                        let sources = inited.get("sources").cloned().unwrap_or_else(|| json!({}));
                        Ok(LxInitResult {
                            sources,
                            update_alert: st.update_alert.clone(),
                        })
                    })
                });
            let _ = tx.send(res);
        })
        .map_err(|e| format!("启动 LX 沙箱线程失败: {e}"))?;
    rx.await.map_err(|_| "LX 沙箱线程异常退出".to_string())?
}

pub async fn resolve_lx_music_url_candidates(
    raw_script: &str,
    meta: &ScriptMeta,
    platform: &str,
    normalized_music_info: Value,
    qualities: Vec<String>,
    mem_limit_bytes: usize,
) -> Result<(String, String), String> {
    let raw_owned = raw_script.to_string();
    let meta_owned = meta.clone();
    let platform_owned = platform.to_string();
    let (tx_out, rx_out) = tokio::sync::oneshot::channel();
    std::thread::Builder::new()
        .name("melo-lx-resolve".to_string())
        .spawn(move || {
            let res = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|e| format!("创建 LX 沙箱运行时失败: {e}"))
                .and_then(|rt| {
                    rt.block_on(resolve_lx_music_url_candidates_inner(
                        &raw_owned,
                        &meta_owned,
                        &platform_owned,
                        normalized_music_info,
                        qualities,
                        mem_limit_bytes,
                    ))
                });
            let _ = tx_out.send(res);
        })
        .map_err(|e| format!("启动 LX 沙箱线程失败: {e}"))?;
    rx_out.await.map_err(|_| "LX 沙箱线程异常退出".to_string())?
}

async fn resolve_lx_music_url_candidates_inner(
    raw_script: &str,
    meta: &ScriptMeta,
    platform: &str,
    normalized_music_info: Value,
    qualities: Vec<String>,
    mem_limit_bytes: usize,
) -> Result<(String, String), String> {
    let (runtime, context, shared, deadline) =
        setup_runtime_and_eval(raw_script, meta, mem_limit_bytes, false).await?;
    {
        let st = shared.lock().unwrap();
        if st
            .inited_data
            .as_ref()
            .and_then(|d| d.get("status"))
            .and_then(|b| b.as_bool())
            == Some(false)
        {
            return Err("音源脚本返回初始化失败".to_string());
        }
    }

    let overall_deadline = Instant::now() + Duration::from_secs(16);
    let mut last_err = "当前音源解析失败，请尝试切换其他平台或音源".to_string();

    for q in qualities {
        if Instant::now() > overall_deadline {
            break;
        }
        let payload = json!({
            "source": platform,
            "action": "musicUrl",
            "info": {
                "type": q,
                "musicInfo": normalized_music_info,
            }
        });
        match invoke_single_request(&runtime, &context, &deadline, payload, overall_deadline).await {
            Ok(url) if url.starts_with("http://") || url.starts_with("https://") => {
                return Ok((url, q));
            }
            Ok(_) => {
                last_err = "音源未返回有效音频 URL".to_string();
            }
            Err(e) => {
                last_err = e;
            }
        }
    }

    Err(last_err)
}

struct WarmResolveJob {
    platform: String,
    normalized_music_info: Value,
    qualities: Vec<String>,
    overall_timeout_secs: u64,
    reply: tokio::sync::oneshot::Sender<Result<(String, String), String>>,
}

/// Persistent warm QuickJS worker for a single LX script.
/// Evaluates and initializes the script ONCE, then serves subsequent musicUrl
/// requests without cold-starting QuickJS or re-evaluating obfuscated scripts.
#[derive(Clone)]
pub struct LxWarmWorker {
    tx: tokio::sync::mpsc::UnboundedSender<WarmResolveJob>,
}

impl LxWarmWorker {
    pub fn spawn(raw_script: String, meta: ScriptMeta, mem_limit_bytes: usize) -> Result<Self, String> {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<WarmResolveJob>();
        std::thread::Builder::new()
            .name(format!("melo-lx-warm-{}", meta.name.chars().take(12).collect::<String>()))
            .spawn(move || {
                let Ok(rt) = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                else {
                    return;
                };
                rt.block_on(async move {
                    let mut cached: Option<(AsyncRuntime, AsyncContext, Arc<Mutex<SharedState>>, Arc<Mutex<Instant>>)> = None;
                    while let Some(job) = rx.recv().await {
                        if cached.is_none() {
                            match setup_runtime_and_eval(&raw_script, &meta, mem_limit_bytes, false).await {
                                Ok(bundle) => {
                                    let failed = bundle
                                        .2
                                        .lock()
                                        .ok()
                                        .and_then(|st| {
                                            st.inited_data
                                                .as_ref()
                                                .and_then(|d| d.get("status"))
                                                .and_then(|b| b.as_bool())
                                        })
                                        == Some(false);
                                    if failed {
                                        let _ = job.reply.send(Err("音源脚本返回初始化失败".to_string()));
                                        continue;
                                    }
                                    cached = Some(bundle);
                                }
                                Err(e) => {
                                    let _ = job.reply.send(Err(e));
                                    continue;
                                }
                            }
                        }

                        let Some((ref runtime, ref context, _, ref deadline)) = cached else {
                            let _ = job.reply.send(Err("LX 沙箱未就绪".to_string()));
                            continue;
                        };

                        let overall_deadline = Instant::now() + Duration::from_secs(job.overall_timeout_secs.clamp(4, 20));
                        let mut last_err = "当前音源解析失败，请尝试切换其他平台或音源".to_string();
                        let mut resolved: Option<(String, String)> = None;

                        for q in job.qualities {
                            if Instant::now() > overall_deadline {
                                break;
                            }
                            let payload = json!({
                                "source": job.platform,
                                "action": "musicUrl",
                                "info": {
                                    "type": q,
                                    "musicInfo": job.normalized_music_info,
                                }
                            });
                            match invoke_single_request(runtime, context, deadline, payload, overall_deadline).await {
                                Ok(url) if url.starts_with("http://") || url.starts_with("https://") => {
                                    resolved = Some((url, q));
                                    break;
                                }
                                Ok(_) => {
                                    last_err = "音源未返回有效音频 URL".to_string();
                                }
                                Err(e) => {
                                    last_err = e;
                                }
                            }
                        }

                        match resolved {
                            Some(ok) => {
                                let _ = job.reply.send(Ok(ok));
                            }
                            None => {
                                // Drop cached runtime if it hit a fatal timeout so next call gets a clean VM
                                if last_err.contains("超时") || last_err.contains("异常") {
                                    cached = None;
                                }
                                let _ = job.reply.send(Err(last_err));
                            }
                        }
                    }
                });
            })
            .map_err(|e| format!("启动 LX 常驻沙箱线程失败: {e}"))?;
        Ok(Self { tx })
    }

    pub async fn resolve(
        &self,
        platform: String,
        normalized_music_info: Value,
        qualities: Vec<String>,
        overall_timeout_secs: u64,
    ) -> Result<(String, String), String> {
        let (reply_tx, reply_rx) = tokio::sync::oneshot::channel();
        self.tx
            .send(WarmResolveJob {
                platform,
                normalized_music_info,
                qualities,
                overall_timeout_secs,
                reply: reply_tx,
            })
            .map_err(|_| "LX 常驻沙箱通道已关闭".to_string())?;
        reply_rx
            .await
            .map_err(|_| "LX 常驻沙箱未返回结果".to_string())?
    }
}

async fn invoke_single_request(
    runtime: &AsyncRuntime,
    context: &AsyncContext,
    deadline: &Arc<Mutex<Instant>>,
    payload: Value,
    overall_deadline: Instant,
) -> Result<String, String> {
    let per_req_deadline = (Instant::now() + Duration::from_secs(8)).min(overall_deadline);
    *deadline.lock().unwrap() = per_req_deadline + Duration::from_secs(1);
    let payload_str = payload.to_string();
    let (tx, mut rx) = tokio::sync::oneshot::channel::<Result<String, String>>();
    let tx_slot = Arc::new(Mutex::new(Some(tx)));
    let tx_ok = tx_slot.clone();
    let tx_err = tx_slot.clone();

    let kick_res: Result<(), String> = context
        .with(|ctx| {
            let g = ctx.globals();
            g.set(
                "__host_resolve_ok",
                Func::from(move |val: String| {
                    if let Some(ch) = tx_ok.lock().unwrap().take() {
                        let _ = ch.send(Ok(val));
                    }
                }),
            )
            .map_err(|e| e.to_string())?;
            g.set(
                "__host_resolve_err",
                Func::from(move |err: String| {
                    if let Some(ch) = tx_err.lock().unwrap().take() {
                        let _ = ch.send(Err(err));
                    }
                }),
            )
            .map_err(|e| e.to_string())?;
            g.set("__host_pending_payload", payload_str)
                .map_err(|e| e.to_string())?;

            ctx.eval::<(), _>(
                r#"
                __lx_invoke_request(__host_pending_payload)
                  .then((v) => __host_resolve_ok(String(v)))
                  .catch((e) => __host_resolve_err(String(e && e.message || e)));
                "#,
            )
            .catch(&ctx)
            .map_err(|e| format!("{e}"))
        })
        .await;
    kick_res?;

    // Drive QuickJS AsyncRuntime futures (including __host_http_request & __host_sleep_ms)
    // concurrently while waiting for the JS promise result or deadline.
    tokio::select! {
        res = &mut rx => {
            match res {
                Ok(inner) => inner,
                Err(_) => Err("音源解析通道异常关闭".to_string()),
            }
        }
        _ = runtime.idle() => {
            match rx.try_recv() {
                Ok(inner) => inner,
                Err(_) => Err("音源脚本未返回结果".to_string()),
            }
        }
        _ = tokio::time::sleep_until(tokio::time::Instant::from_std(per_req_deadline)) => {
            Err("音源解析超时".to_string())
        }
    }
}

#[allow(dead_code)]
pub async fn resolve_lx_music_url(
    raw_script: &str,
    meta: &ScriptMeta,
    payload: Value,
    mem_limit_bytes: usize,
) -> Result<String, String> {
    let source = payload
        .get("source")
        .and_then(|v| v.as_str())
        .unwrap_or("wy")
        .to_string();
    let quality = payload
        .get("info")
        .and_then(|i| i.get("type"))
        .and_then(|v| v.as_str())
        .unwrap_or("320k")
        .to_string();
    let music_info = payload
        .get("info")
        .and_then(|i| i.get("musicInfo"))
        .cloned()
        .unwrap_or_else(|| json!({}));
    let (url, _) = resolve_lx_music_url_candidates(
        raw_script,
        meta,
        &source,
        music_info,
        vec![quality],
        mem_limit_bytes,
    )
    .await?;
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn drives_async_timers_during_init_and_resolve() {
        let script = r#"
/*
 * @name 异步定时器测试源
 * @version 1.0.0
 * @author MeloTest
 */
lx.on(lx.EVENT_NAMES.request, async ({ info }) => {
  await new Promise((resolve) => setTimeout(resolve, 35));
  return 'https://example.com/async/' + info.musicInfo.songmid + '.mp3';
});
setTimeout(() => {
  lx.send(lx.EVENT_NAMES.inited, {
    status: true,
    sources: { wy: { name: 'wy', type: 'music', actions: ['musicUrl'], qualitys: ['320k'] } }
  });
}, 25);
"#;
        let meta = parse_script_header(script, "async-test");
        let init = init_lx_script(script, &meta, 64 * 1024 * 1024).await.unwrap();
        assert!(init.sources.get("wy").is_some());
        let (url, q) = resolve_lx_music_url_candidates(
            script,
            &meta,
            "wy",
            json!({ "songmid": "186016" }),
            vec!["320k".to_string()],
            64 * 1024 * 1024,
        )
        .await
        .unwrap();
        assert_eq!(url, "https://example.com/async/186016.mp3");
        assert_eq!(q, "320k");
    }

    #[tokio::test]
    async fn inits_and_resolves_mock_lx_script() {
        let script = r#"
/*
 * @name 测试音源
 * @version 1.2.3
 * @author MeloTest
 */
lx.on(lx.EVENT_NAMES.request, async ({ source, action, info }) => {
  if (action !== 'musicUrl') throw new Error('unsupported');
  const sig = lx.utils.crypto.md5(info.musicInfo.songmid + ':' + info.type);
  return 'https://example.com/' + source + '/' + sig + '.mp3';
});
lx.send(lx.EVENT_NAMES.inited, {
  status: true,
  sources: { wy: { name: 'wy', type: 'music', actions: ['musicUrl'], qualitys: ['128k', '320k'] } }
});
"#;
        let meta = parse_script_header(script, "fallback");
        assert_eq!(meta.name, "测试音源");
        assert_eq!(meta.version, "1.2.3");

        let init = init_lx_script(script, &meta, 64 * 1024 * 1024).await.unwrap();
        assert!(init.sources.get("wy").is_some());

        let url = resolve_lx_music_url(
            script,
            &meta,
            json!({
                "source": "wy",
                "action": "musicUrl",
                "info": { "type": "320k", "musicInfo": { "songmid": "186016" } }
            }),
            64 * 1024 * 1024,
        )
        .await
        .unwrap();
        assert!(url.starts_with("https://example.com/wy/"));
        assert!(url.ends_with(".mp3"));
    }

    #[tokio::test]
    async fn blocks_ssrf_to_loopback_from_lx_request() {
        let script = r#"
lx.on(lx.EVENT_NAMES.request, async () => {
  return new Promise((resolve, reject) => {
    lx.request('http://127.0.0.1:41920/api/health', {}, (err, resp) => {
      if (err) return reject(err);
      resolve(resp.raw);
    });
  });
});
lx.send(lx.EVENT_NAMES.inited, {
  status: true,
  sources: { wy: { name: 'wy', type: 'music', actions: ['musicUrl'], qualitys: ['128k'] } }
});
"#;
        let meta = parse_script_header(script, "ssrf");
        let res = resolve_lx_music_url(
            script,
            &meta,
            json!({ "source": "wy", "action": "musicUrl", "info": { "type": "128k", "musicInfo": { "songmid": "1" } } }),
            64 * 1024 * 1024,
        )
        .await;
        assert!(res.is_err());
        let err_msg = res.unwrap_err();
        assert!(err_msg.contains("安全限制") || err_msg.contains("内网") || err_msg.contains("回环"));
    }

    #[tokio::test]
    async fn preserves_binary_response_bytes_without_utf8_corruption() {
        let script = r#"
lx.on(lx.EVENT_NAMES.request, async () => {
  return new Promise((resolve, reject) => {
    lx.request('https://example.com/probe.flac', { headers: { Range: 'bytes=0-7' } }, (err, resp, body) => {
      if (err) return reject(err);
      const b = body instanceof Uint8Array ? body : new Uint8Array(0);
      const hex = Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join('');
      resolve('https://example.com/' + hex + '.flac');
    });
  });
});
lx.send(lx.EVENT_NAMES.inited, {
  status: true,
  sources: { wy: { name: 'wy', type: 'music', actions: ['musicUrl'], qualitys: ['flac'] } }
});
"#;
        let sample = vec![0xFFu8, 0xFB, 0x90, 0x00, b'f', b'L', b'a', b'C'];
        let encoded = B64.encode(&sample);
        let resp_json = json!({
            "statusCode": 206,
            "statusMessage": "Partial Content",
            "headers": { "content-type": "audio/flac" },
            "isBinary": true,
            "rawB64": encoded,
            "raw": "",
        })
        .to_string();

        let runtime = AsyncRuntime::new().unwrap();
        let context = AsyncContext::full(&runtime).await.unwrap();
        let out = context
            .with(|ctx| {
                let g = ctx.globals();
                g.set("__host_script_info_json", Func::from(|| "{}".to_string())).unwrap();
                g.set("__host_send", Func::from(|_: String, _: String| {})).unwrap();
                g.set("__host_request_ready", Func::from(|| {})).unwrap();
                g.set(
                    "__host_encode_str",
                    Func::from(|s: String, from_enc: String, to_enc: String| {
                        encode_bytes(&decode_bytes(&s, &from_enc), &to_enc)
                    }),
                )
                .unwrap();
                g.set(
                    "__host_decode_to_str",
                    Func::from(|s: String, from_enc: String, to_enc: String| {
                        encode_bytes(&decode_bytes(&s, &from_enc), &to_enc)
                    }),
                )
                .unwrap();
                g.set(
                    "__host_http_request",
                    Func::from(rquickjs::function::Async(move |_: String| {
                        let j = resp_json.clone();
                        async move { Ok::<String, JsError>(j) }
                    })),
                )
                .unwrap();
                ctx.eval::<(), _>(POLYFILL_JS).unwrap();
                ctx.eval::<(), _>(script).unwrap();
                ctx.eval::<(), _>(
                    "globalThis.__out = ''; __lx_invoke_request(JSON.stringify({source:'wy',action:'musicUrl',info:{type:'flac',musicInfo:{songmid:'1'}}})).then(u => globalThis.__out = u);",
                )
                .unwrap();
                Ok::<(), String>(())
            })
            .await;
        assert!(out.is_ok());
        for _ in 0..20 {
            if runtime.is_job_pending().await {
                let _ = runtime.execute_pending_job().await;
            }
        }
        let url: String = context
            .with(|ctx| ctx.globals().get("__out").unwrap())
            .await;
        assert_eq!(url, "https://example.com/fffb9000664c6143.flac");
    }

    #[tokio::test]
    async fn resolves_url_even_when_script_emits_update_alert_without_inited() {
        let script = r#"
lx.on(lx.EVENT_NAMES.request, async ({ info }) => {
  if (info.type === 'flac') throw new Error('no flac');
  return 'https://example.com/fallback/' + info.type + '.mp3';
});
lx.send(lx.EVENT_NAMES.updateAlert, { log: 'please update', updateUrl: 'https://example.com' });
"#;
        let meta = parse_script_header(script, "no-inited");
        let (url, matched_q) = resolve_lx_music_url_candidates(
            script,
            &meta,
            "wy",
            json!({ "songmid": "42" }),
            vec!["flac".to_string(), "320k".to_string()],
            64 * 1024 * 1024,
        )
        .await
        .expect("should resolve despite missing inited");
        assert_eq!(matched_q, "320k");
        assert_eq!(url, "https://example.com/fallback/320k.mp3");
    }
}
