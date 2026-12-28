use axum::{
    extract::{ConnectInfo, Query, State},
    http::{HeaderMap, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::{SocketAddr, UdpSocket};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::oneshot;

const REMOTE_PORT: u16 = 41925;
const MAX_PIN_FAILURES: u32 = 5;
const LOCKOUT_DURATION: Duration = Duration::from_secs(5 * 60);

const MOBILE_HTML: &str = r#"<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
<title>Melo 手机遥控</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    background: radial-gradient(circle at top, #1f2937, #0b0d14 70%);
    color: #f8fafc; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 24px;
  }
  .card {
    width: 100%; max-width: 360px; background: rgba(255,255,255,0.06); backdrop-filter: blur(20px);
    border: 1px solid rgba(255,255,255,0.12); border-radius: 22px; padding: 24px 22px; text-align: center;
    box-shadow: 0 24px 60px rgba(0,0,0,0.45);
  }
  .cover {
    width: 220px; height: 220px; border-radius: 16px; object-fit: cover; margin: 0 auto 18px;
    background: rgba(255,255,255,0.08); display: block; box-shadow: 0 12px 30px rgba(0,0,0,0.4);
  }
  .title { font-size: 19px; font-weight: 700; margin-bottom: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .artist { font-size: 13px; color: rgba(255,255,255,0.68); margin-bottom: 12px; }
  .lyric {
    min-height: 38px; font-size: 13.5px; color: rgba(255,255,255,0.88);
    display: flex; align-items: center; justify-content: center; margin-bottom: 16px; line-height: 1.4;
  }
  .controls { display: flex; align-items: center; justify-content: center; gap: 22px; margin-bottom: 20px; }
  .btn {
    width: 48px; height: 48px; border-radius: 50%; border: 1px solid rgba(255,255,255,0.14);
    background: rgba(255,255,255,0.08); color: #fff; font-size: 18px; cursor: pointer;
  }
  .btn.main { width: 60px; height: 60px; background: #fff; color: #0f172a; font-size: 22px; border: none; }
  .vol-row { display: flex; align-items: center; gap: 10px; font-size: 12px; color: rgba(255,255,255,0.72); }
  input[type=range] { flex: 1; accent-color: #fff; }
  .status { margin-top: 12px; font-size: 11px; color: rgba(255,255,255,0.45); }
</style>
</head>
<body>
  <div class="card">
    <img id="cover" class="cover" alt="" />
    <div id="title" class="title">连接中…</div>
    <div id="artist" class="artist">Melo</div>
    <div id="lyric" class="lyric"></div>
    <div class="controls">
      <button class="btn" onclick="send('previous')">⏮</button>
      <button class="btn main" id="playBtn" onclick="send('togglePlay')">▶</button>
      <button class="btn" onclick="send('next')">⏭</button>
    </div>
    <div class="vol-row">
      <span>音量</span>
      <input id="vol" type="range" min="0" max="100" value="80" oninput="send('volume', this.value / 100)" />
      <span id="volPct">80%</span>
    </div>
    <div class="status" id="status">局域网直连 · 配对码已从地址栏清除</div>
  </div>
<script>
  const urlParams = new URLSearchParams(location.search);
  const pin = urlParams.get('pin') || sessionStorage.getItem('melo_remote_pin') || '';
  if (pin) {
    sessionStorage.setItem('melo_remote_pin', pin);
    if (urlParams.has('pin')) {
      history.replaceState({}, '', '/');
    }
  }
  const authHeaders = (extra = {}) => ({ 'X-Melo-Remote-Pin': pin, ...extra });
  async function send(action, value) {
    await fetch('/remote/cmd', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ action, value })
    }).catch(() => {});
    setTimeout(poll, 160);
  }
  async function poll() {
    try {
      const r = await fetch('/remote/state', { headers: authHeaders() });
      if (!r.ok) { document.getElementById('status').textContent = '配对码失效，请重新扫码'; return; }
      const s = await r.json();
      document.getElementById('title').textContent = s.title || '未播放';
      document.getElementById('artist').textContent = s.artist || 'Melo';
      document.getElementById('lyric').textContent = s.lyricLine || '';
      document.getElementById('playBtn').textContent = s.isPlaying ? '⏸' : '▶';
      const cov = document.getElementById('cover');
      if (s.coverUrl && /^https?:\/\//i.test(s.coverUrl)) {
        if (cov.src !== s.coverUrl) cov.src = s.coverUrl;
        cov.style.visibility = 'visible';
      } else {
        cov.style.visibility = 'hidden';
      }
      const v = Math.round((s.volume ?? 0.8) * 100);
      document.getElementById('vol').value = v;
      document.getElementById('volPct').textContent = v + '%';
    } catch {}
  }
  poll();
  setInterval(poll, 1200);
</script>
</body>
</html>"#;

#[derive(Default)]
struct FailRecord {
    count: u32,
    locked_until: Option<Instant>,
}

struct RemoteState {
    enabled: bool,
    pin: String,
    shutdown_tx: Option<oneshot::Sender<()>>,
    failures: HashMap<String, FailRecord>,
    latest_state: Value,
    pending_commands: Vec<Value>,
}

impl Default for RemoteState {
    fn default() -> Self {
        Self {
            enabled: false,
            pin: String::new(),
            shutdown_tx: None,
            failures: HashMap::new(),
            latest_state: json!({
                "title": "未播放",
                "artist": "Melo",
                "album": "",
                "coverUrl": "",
                "isPlaying": false,
                "currentTimeMs": 0,
                "durationMs": 0,
                "volume": 0.8,
                "lyricLine": "",
            }),
            pending_commands: Vec::new(),
        }
    }
}

#[derive(Clone, Default)]
pub struct RemoteControlService {
    inner: Arc<Mutex<RemoteState>>,
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.is_empty() || ab.len() != bb.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn get_lan_ip() -> String {
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("8.8.8.8:80").is_ok() {
            if let Ok(addr) = sock.local_addr() {
                if !addr.ip().is_loopback() {
                    return addr.ip().to_string();
                }
            }
        }
    }
    "127.0.0.1".to_string()
}

fn generate_pin() -> String {
    if let Ok(bytes) = crate::dpapi::generate_32_random_bytes() {
        return hex::encode(&bytes[..6]);
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{:012x}", nanos & 0xffff_ffff_ffff)
}

impl RemoteControlService {
    pub fn status_json(&self) -> Value {
        let st = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let ip = get_lan_ip();
        let url = if st.enabled {
            format!("http://{ip}:{REMOTE_PORT}/?pin={}", st.pin)
        } else {
            String::new()
        };
        json!({
            "enabled": st.enabled,
            "port": REMOTE_PORT,
            "pin": st.pin,
            "url": url,
            "clients": 0,
        })
    }

    pub fn verify_pin(&self, ip: &str, candidate: &str) -> StatusCode {
        let mut st = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        if let Some(rec) = st.failures.get(ip) {
            if let Some(until) = rec.locked_until {
                if now < until {
                    return StatusCode::TOO_MANY_REQUESTS;
                }
            }
        }
        if constant_time_eq(candidate.trim(), &st.pin) {
            st.failures.remove(ip);
            StatusCode::OK
        } else {
            let rec = st.failures.entry(ip.to_string()).or_default();
            if rec.locked_until.map(|u| now >= u).unwrap_or(false) {
                rec.count = 0;
                rec.locked_until = None;
            }
            rec.count += 1;
            if rec.count >= MAX_PIN_FAILURES {
                rec.locked_until = Some(now + LOCKOUT_DURATION);
            }
            StatusCode::FORBIDDEN
        }
    }

    pub fn start(&self) -> Result<Value, String> {
        {
            let st = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if st.enabled {
                drop(st);
                return Ok(self.status_json());
            }
        }
        let std_listener = std::net::TcpListener::bind(("0.0.0.0", REMOTE_PORT))
            .map_err(|e| format!("无法绑定遥控端口 {REMOTE_PORT}: {e}"))?;
        std_listener
            .set_nonblocking(true)
            .map_err(|e| e.to_string())?;
        let listener = tokio::net::TcpListener::from_std(std_listener)
            .map_err(|e| e.to_string())?;

        let (tx, rx) = oneshot::channel::<()>();
        {
            let mut st = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            st.enabled = true;
            st.pin = generate_pin();
            st.failures.clear();
            st.pending_commands.clear();
            st.shutdown_tx = Some(tx);
        }

        let svc = self.clone();
        tokio::spawn(async move {
            let app = Router::new()
                .route("/", get(mobile_index_handler))
                .route("/remote/state", get(remote_state_handler))
                .route("/remote/cmd", post(remote_cmd_handler))
                .with_state(svc);
            let _ = axum::serve(
                listener,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .with_graceful_shutdown(async move {
                let _ = rx.await;
            })
            .await;
        });

        Ok(self.status_json())
    }

    pub fn stop(&self) -> Value {
        let mut st = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(tx) = st.shutdown_tx.take() {
            let _ = tx.send(());
        }
        st.enabled = false;
        st.pin.clear();
        st.pending_commands.clear();
        drop(st);
        self.status_json()
    }
}

#[derive(Debug, Deserialize)]
struct PinQuery {
    pin: Option<String>,
}

async fn mobile_index_handler(
    State(svc): State<RemoteControlService>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<PinQuery>,
    headers: HeaderMap,
) -> Response {
    let candidate = headers
        .get("x-melo-remote-pin")
        .and_then(|v| v.to_str().ok())
        .or(q.pin.as_deref())
        .unwrap_or("");
    let code = svc.verify_pin(&addr.ip().to_string(), candidate);
    if code != StatusCode::OK {
        return (code, "Forbidden: invalid or locked PIN").into_response();
    }
    Html(MOBILE_HTML).into_response()
}

async fn remote_state_handler(
    State(svc): State<RemoteControlService>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    let candidate = headers
        .get("x-melo-remote-pin")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let code = svc.verify_pin(&addr.ip().to_string(), candidate);
    if code != StatusCode::OK {
        return (code, "Forbidden").into_response();
    }
    let state = svc
        .inner
        .lock()
        .map(|st| st.latest_state.clone())
        .unwrap_or_else(|_| json!({}));
    Json(state).into_response()
}

async fn remote_cmd_handler(
    State(svc): State<RemoteControlService>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let candidate = headers
        .get("x-melo-remote-pin")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let code = svc.verify_pin(&addr.ip().to_string(), candidate);
    if code != StatusCode::OK {
        return (code, "Forbidden").into_response();
    }
    if let Some(action) = body.get("action").and_then(|v| v.as_str()) {
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        if let Ok(mut st) = svc.inner.lock() {
            st.pending_commands.push(json!({
                "action": action,
                "value": body.get("value").cloned().unwrap_or(Value::Null),
                "at": now_ms,
            }));
            if st.pending_commands.len() > 20 {
                let drop_n = st.pending_commands.len() - 20;
                st.pending_commands.drain(0..drop_n);
            }
        }
    }
    Json(json!({ "ok": true })).into_response()
}

pub fn router(svc: RemoteControlService) -> Router {
    Router::new()
        .route("/api/remote/status", get(status_handler))
        .route("/api/remote/toggle", post(toggle_handler))
        .route("/api/remote/sync", post(sync_handler))
        .with_state(svc)
}

async fn status_handler(State(svc): State<RemoteControlService>) -> impl IntoResponse {
    let mut out = svc.status_json();
    out["ok"] = Value::Bool(true);
    Json(out)
}

#[derive(Debug, Deserialize)]
struct ToggleReq {
    enabled: Option<bool>,
}

async fn toggle_handler(
    State(svc): State<RemoteControlService>,
    Json(body): Json<ToggleReq>,
) -> Response {
    if body.enabled.unwrap_or(false) {
        match svc.start() {
            Ok(mut out) => {
                out["ok"] = Value::Bool(true);
                Json(out).into_response()
            }
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "ok": false, "error": e })),
            )
                .into_response(),
        }
    } else {
        let mut out = svc.stop();
        out["ok"] = Value::Bool(true);
        Json(out).into_response()
    }
}

async fn sync_handler(
    State(svc): State<RemoteControlService>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let mut st = svc.inner.lock().unwrap_or_else(|e| e.into_inner());
    if let (Some(dst), Some(src)) = (st.latest_state.as_object_mut(), body.as_object()) {
        for (k, v) in src {
            dst.insert(k.clone(), v.clone());
        }
    }
    let cmds = std::mem::take(&mut st.pending_commands);
    Json(json!({ "ok": true, "commands": cmds }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locks_ip_after_five_failed_pin_attempts() {
        let svc = RemoteControlService::default();
        svc.inner.lock().unwrap().pin = "abcdef123456".to_string();

        for _ in 0..5 {
            assert_eq!(svc.verify_pin("192.168.1.9", "wrong"), StatusCode::FORBIDDEN);
        }
        assert_eq!(
            svc.verify_pin("192.168.1.9", "abcdef123456"),
            StatusCode::TOO_MANY_REQUESTS
        );
        // Another IP is unaffected
        assert_eq!(
            svc.verify_pin("192.168.1.10", "abcdef123456"),
            StatusCode::OK
        );
    }
}
