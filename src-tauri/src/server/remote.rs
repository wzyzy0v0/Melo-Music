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
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover" />
<title>Melo Remote</title>
<style>
  :root { --accent: #60a5fa; }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body { height: 100%; margin: 0; overflow: hidden; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI Variable", "Segoe UI", sans-serif;
    background: #090b11; color: #f8fafc;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
  }
  .bg-wrap { position: fixed; inset: -30px; z-index: 0; overflow: hidden; pointer-events: none; }
  .bg-img {
    position: absolute; inset: 0; background-size: cover; background-position: center;
    filter: blur(52px) saturate(1.55) brightness(0.45); transform: scale(1.18);
    transition: background-image 0.8s ease;
  }
  .bg-glow {
    position: absolute; inset: 0;
    background: radial-gradient(circle at 25% 20%, color-mix(in srgb, var(--accent) 32%, transparent), transparent 60%),
                radial-gradient(circle at 80% 85%, color-mix(in srgb, var(--accent) 22%, transparent), transparent 55%),
                linear-gradient(180deg, rgba(8,10,16,0.35), rgba(8,10,16,0.82));
  }
  .shell {
    position: relative; z-index: 1; width: 100%; max-width: 410px; height: 100%;
    padding: max(18px, env(safe-area-inset-top)) 22px max(20px, env(safe-area-inset-bottom));
    display: flex; flex-direction: column; justify-content: space-between;
  }
  .topbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .brand { display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 15px; letter-spacing: 0.04em; }
  .brand-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 12px var(--accent); }
  .q-pill {
    font-size: 10.5px; font-weight: 600; padding: 3px 9px; border-radius: 999px;
    background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.16);
    color: rgba(255,255,255,0.88); backdrop-filter: blur(12px);
  }
  .icon-btn {
    border: 1px solid rgba(255,255,255,0.14); background: rgba(255,255,255,0.08);
    color: #fff; border-radius: 10px; padding: 6px 11px; font-size: 12px; font-weight: 500;
    cursor: pointer; backdrop-filter: blur(12px);
  }
  .cover-box {
    width: min(64vw, 250px); height: min(64vw, 250px); margin: 12px auto 14px;
    border-radius: 18px; overflow: hidden; background: rgba(255,255,255,0.08);
    box-shadow: 0 20px 48px rgba(0,0,0,0.48), 0 0 0 1px rgba(255,255,255,0.12);
    transition: transform 0.35s cubic-bezier(.22,1,.36,1);
  }
  .cover-box.paused { transform: scale(0.93); }
  .cover-box img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .meta { text-align: center; margin-bottom: 10px; }
  .title { font-size: 20px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .artist { font-size: 13.5px; color: rgba(255,255,255,0.7); margin-top: 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .lyrics-box {
    min-height: 74px; display: flex; flex-direction: column; align-items: center; justify-content: center;
    text-align: center; gap: 4px; padding: 4px 6px;
  }
  .lyr-dim { font-size: 12px; color: rgba(255,255,255,0.38); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
  .lyr-cur { font-size: 15px; font-weight: 600; color: #fff; line-height: 1.38; text-shadow: 0 2px 12px rgba(0,0,0,0.4); }
  .lyr-trans { font-size: 12px; color: rgba(255,255,255,0.68); }
  .prog-wrap { margin: 8px 0 12px; }
  .prog-row { display: flex; justify-content: space-between; font-size: 11px; color: rgba(255,255,255,0.58); font-variant-numeric: tabular-nums; margin-top: 4px; }
  input[type=range] {
    width: 100%; height: 4px; border-radius: 999px; accent-color: var(--accent); cursor: pointer;
  }
  .controls { display: flex; align-items: center; justify-content: space-between; margin: 4px 4px 14px; }
  .c-btn {
    width: 44px; height: 44px; border-radius: 50%; border: none; background: rgba(255,255,255,0.08);
    color: rgba(255,255,255,0.92); cursor: pointer; display: flex; align-items: center; justify-content: center;
    transition: transform 0.12s ease, background 0.15s ease, color 0.15s ease;
  }
  .c-btn:active { transform: scale(0.92); }
  .c-btn svg, .vol-icon svg { display: block; pointer-events: none; }
  .c-btn.active { color: var(--accent); background: color-mix(in srgb, var(--accent) 20%, transparent); }
  .c-btn.liked { color: #fb7185; }
  .c-btn.main {
    width: 62px; height: 62px; background: #fff; color: #0b0d14;
    box-shadow: 0 8px 26px rgba(0,0,0,0.35);
  }
  .vol-row { display: flex; align-items: center; gap: 10px; font-size: 12px; color: rgba(255,255,255,0.72); }
  .vol-icon { width: 18px; height: 18px; display: inline-flex; align-items: center; justify-content: center; color: rgba(255,255,255,0.76); flex-shrink: 0; }
  .status { text-align: center; margin-top: 8px; font-size: 11px; color: rgba(255,255,255,0.42); }
  .drawer {
    position: fixed; inset: 0; z-index: 10; background: rgba(0,0,0,0.5); backdrop-filter: blur(8px);
    display: none; align-items: flex-end; justify-content: center;
  }
  .drawer.open { display: flex; }
  .sheet {
    width: 100%; max-width: 430px; max-height: 70vh; background: rgba(18,21,30,0.94);
    border-top: 1px solid rgba(255,255,255,0.14); border-radius: 20px 20px 0 0;
    padding: 16px 18px max(18px, env(safe-area-inset-bottom)); display: flex; flex-direction: column;
  }
  .sheet-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; font-weight: 600; }
  .q-list { overflow-y: auto; display: flex; flex-direction: column; gap: 4px; }
  .q-item {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 10px 10px; border-radius: 10px; background: transparent; border: none; color: #fff; text-align: left; cursor: pointer;
  }
  .q-item.active { background: color-mix(in srgb, var(--accent) 22%, transparent); color: var(--accent); }
  .q-t { font-size: 14px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .q-a { font-size: 12px; opacity: 0.65; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
</head>
<body>
  <div class="bg-wrap"><div id="bgImg" class="bg-img"></div><div class="bg-glow"></div></div>
  <div class="shell">
    <div class="topbar">
      <div class="brand"><span class="brand-dot"></span><span>Melo</span><span id="qPill" class="q-pill" style="display:none"></span></div>
      <button class="icon-btn" onclick="toggleDrawer(true)">队列</button>
    </div>

    <div>
      <div id="coverBox" class="cover-box"><img id="cover" alt="" /></div>
      <div class="meta">
        <div id="title" class="title">连接中…</div>
        <div id="artist" class="artist">Melo</div>
      </div>
      <div class="lyrics-box">
        <div id="prevLyr" class="lyr-dim"></div>
        <div id="curLyr" class="lyr-cur"></div>
        <div id="transLyr" class="lyr-trans"></div>
        <div id="nextLyr" class="lyr-dim"></div>
      </div>
    </div>

    <div>
      <div class="prog-wrap">
        <input id="seek" type="range" min="0" max="1000" value="0"
          oninput="seeking=true; updateSeekPreview(this.value)"
          onchange="seeking=false; send('seek', Number(this.value))" />
        <div class="prog-row"><span id="curTime">0:00</span><span id="totTime">0:00</span></div>
      </div>
      <div class="controls">
        <button class="c-btn" id="modeBtn" onclick="send('cyclePlayMode')" title="播放模式" aria-label="播放模式"></button>
        <button class="c-btn" id="prevBtn" onclick="send('previous')" aria-label="上一首"></button>
        <button class="c-btn main" id="playBtn" onclick="send('togglePlay')" aria-label="播放或暂停"></button>
        <button class="c-btn" id="nextBtn" onclick="send('next')" aria-label="下一首"></button>
        <button class="c-btn" id="likeBtn" onclick="send('toggleLike')" title="喜欢" aria-label="喜欢"></button>
      </div>
      <div class="vol-row">
        <span id="volIcon" class="vol-icon" aria-hidden="true"></span>
        <input id="vol" type="range" min="0" max="100" value="80" oninput="send('volume', this.value / 100)" />
        <span id="volPct" style="width:34px;text-align:right">80%</span>
      </div>
      <div class="status" id="status">Melo 局域网直连</div>
    </div>
  </div>

  <div id="drawer" class="drawer" onclick="toggleDrawer(false)">
    <div class="sheet" onclick="event.stopPropagation()">
      <div class="sheet-head"><span>播放队列</span><button class="icon-btn" onclick="toggleDrawer(false)">关闭</button></div>
      <div id="qList" class="q-list"></div>
    </div>
  </div>

<script>
  const urlParams = new URLSearchParams(location.search);
  const pin = urlParams.get('pin') || sessionStorage.getItem('melo_remote_pin') || '';
  if (pin) {
    sessionStorage.setItem('melo_remote_pin', pin);
    if (urlParams.has('pin')) history.replaceState({}, '', '/');
  }
  const authHeaders = (extra = {}) => ({ 'X-Melo-Remote-Pin': pin, ...extra });
  let seeking = false, lastState = null, lastSyncAt = 0;

  const ICONS = {
    play: '<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l11.1-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14Z"/></svg>',
    pause: '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4.5" width="4.2" height="15" rx="1.4"/><rect x="13.8" y="4.5" width="4.2" height="15" rx="1.4"/></svg>',
    prev: '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><rect x="4.5" y="5" width="2.4" height="14" rx="1.2"/><path d="M19.5 6.4v11.2a1 1 0 0 1-1.56.83l-8.4-5.6a1 1 0 0 1 0-1.66l8.4-5.6a1 1 0 0 1 1.56.83Z"/></svg>',
    next: '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><rect x="17.1" y="5" width="2.4" height="14" rx="1.2"/><path d="M4.5 6.4v11.2a1 1 0 0 0 1.56.83l8.4-5.6a1 1 0 0 0 0-1.66l-8.4-5.6a1 1 0 0 0-1.56.83Z"/></svg>',
    heart: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78L12 21.23l8.84-8.84a5.5 5.5 0 0 0 0-7.78Z"/></svg>',
    heartFilled: '<svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78L12 21.23l8.84-8.84a5.5 5.5 0 0 0 0-7.78Z"/></svg>',
    loop: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>',
    single: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/><path d="M11 10h1v4"/></svg>',
    shuffle: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22"/><path d="m18 2 4 4-4 4"/><path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2"/><path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8"/><path d="m18 14 4 4-4 4"/></svg>',
    sequence: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h14"/><path d="m15 4 3 3-3 3"/><path d="M4 17h14"/><path d="m15 14 3 3-3 3"/></svg>',
    volHigh: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>',
    volLow: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>',
    volMute: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>',
  };
  document.getElementById('prevBtn').innerHTML = ICONS.prev;
  document.getElementById('nextBtn').innerHTML = ICONS.next;
  document.getElementById('playBtn').innerHTML = ICONS.play;
  document.getElementById('modeBtn').innerHTML = ICONS.loop;
  document.getElementById('likeBtn').innerHTML = ICONS.heart;
  document.getElementById('volIcon').innerHTML = ICONS.volHigh;

  function fmt(ms) {
    const s = Math.max(0, Math.floor((ms || 0) / 1000));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  function toggleDrawer(open) {
    document.getElementById('drawer').classList.toggle('open', open);
  }
  function updateSeekPreview(val) {
    document.getElementById('curTime').textContent = fmt(Number(val));
  }
  async function send(action, value) {
    await fetch('/remote/cmd', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ action, value })
    }).catch(() => {});
    setTimeout(poll, 140);
  }
  function renderQueue(items) {
    const host = document.getElementById('qList');
    if (!Array.isArray(items) || items.length === 0) {
      host.innerHTML = '<div style="text-align:center;opacity:.5;padding:24px">队列为空</div>';
      return;
    }
    host.innerHTML = items.map(it =>
      `<button class="q-item ${it.active ? 'active' : ''}" onclick="send('playQueueIndex', ${it.index});toggleDrawer(false)">
        <div style="min-width:0;flex:1"><div class="q-t">${(it.title||'').replace(/</g,'&lt;')}</div><div class="q-a">${(it.artist||'').replace(/</g,'&lt;')}</div></div>
        ${it.active ? '<span style="font-size:12px">播放中</span>' : ''}
      </button>`
    ).join('');
  }
  async function poll() {
    try {
      const r = await fetch('/remote/state', { headers: authHeaders() });
      if (!r.ok) { document.getElementById('status').textContent = '配对码失效，请重新扫码'; return; }
      const s = await r.json();
      lastState = s; lastSyncAt = Date.now();
      if (s.accentHex) document.documentElement.style.setProperty('--accent', s.accentHex);
      document.getElementById('title').textContent = s.title || '未播放';
      document.getElementById('artist').textContent = s.artist || 'Melo';
      document.getElementById('prevLyr').textContent = s.prevLyric || '';
      document.getElementById('curLyr').textContent = s.lyricLine || '';
      document.getElementById('transLyr').textContent = s.lyricTrans || '';
      document.getElementById('nextLyr').textContent = s.nextLyric || '';
      document.getElementById('playBtn').innerHTML = s.isPlaying ? ICONS.pause : ICONS.play;
      document.getElementById('coverBox').classList.toggle('paused', !s.isPlaying);
      const qPill = document.getElementById('qPill');
      if (s.qualityLabel) { qPill.textContent = s.qualityLabel; qPill.style.display = 'inline-block'; }
      else qPill.style.display = 'none';
      const likeBtn = document.getElementById('likeBtn');
      likeBtn.innerHTML = s.isLiked ? ICONS.heartFilled : ICONS.heart;
      likeBtn.classList.toggle('liked', !!s.isLiked);
      const modeMap = { shuffle: ICONS.shuffle, single: ICONS.single, loop: ICONS.loop, sequence: ICONS.sequence };
      const modeBtn = document.getElementById('modeBtn');
      modeBtn.innerHTML = modeMap[s.playMode] || ICONS.loop;
      modeBtn.classList.toggle('active', s.playMode === 'shuffle' || s.playMode === 'single');
      const cov = document.getElementById('cover');
      const bg = document.getElementById('bgImg');
      if (s.coverUrl && /^https?:\/\//i.test(s.coverUrl)) {
        if (cov.src !== s.coverUrl) { cov.src = s.coverUrl; bg.style.backgroundImage = `url("${s.coverUrl}")`; }
        cov.style.visibility = 'visible';
      } else {
        cov.style.visibility = 'hidden';
      }
      const dur = Math.max(1000, s.durationMs || 0);
      const seek = document.getElementById('seek');
      seek.max = dur;
      if (!seeking) {
        seek.value = Math.min(dur, s.currentTimeMs || 0);
        document.getElementById('curTime').textContent = fmt(s.currentTimeMs);
      }
      document.getElementById('totTime').textContent = fmt(s.durationMs);
      const v = Math.round((s.volume ?? 0.8) * 100);
      document.getElementById('vol').value = v;
      document.getElementById('volPct').textContent = v + '%';
      document.getElementById('volIcon').innerHTML = v === 0 ? ICONS.volMute : v < 50 ? ICONS.volLow : ICONS.volHigh;
      renderQueue(s.queue);
      document.getElementById('status').textContent = 'Melo 局域网直连';
    } catch {}
  }
  setInterval(() => {
    if (!lastState || !lastState.isPlaying || seeking) return;
    const est = Math.min(lastState.durationMs || 0, (lastState.currentTimeMs || 0) + (Date.now() - lastSyncAt));
    document.getElementById('seek').value = est;
    document.getElementById('curTime').textContent = fmt(est);
  }, 250);
  poll();
  setInterval(poll, 1000);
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
