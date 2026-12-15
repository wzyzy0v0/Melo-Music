use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

const APPLE_WINDOW_LABEL: &str = "apple-music";
const TITLE_PREFIX: &str = "__MELO_AM__:";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AppleNowPlaying {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_ms: u64,
    pub cover_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AppleBridgeSnapshot {
    pub bridge_connected: bool,
    pub authorized: bool,
    pub is_playing: bool,
    pub current_time_ms: u64,
    pub duration_ms: u64,
    pub now_playing: Option<AppleNowPlaying>,
    pub developer_token: Option<String>,
    pub music_user_token: Option<String>,
    pub updated_at: u64,
}

#[derive(Default)]
pub struct AppleBridgeStore {
    pub state: Arc<Mutex<AppleBridgeSnapshot>>,
}

/// Runs inside `music.apple.com` and pushes state back to Rust via `document.title`
/// (which triggers WebView2's native DocumentTitleChanged event, 100% bypassing HTTPS CSP & PNA).
const APPLE_BRIDGE_INIT_SCRIPT: &str = r#"
(function() {
  if (window.__MELO_AM_BRIDGE__) return;
  window.__MELO_AM_BRIDGE__ = true;

  const PREFIX = '__MELO_AM__:';
  let lastSent = '';
  let cachedDevToken = null;
  let cachedUserToken = null;

  // Hook fetch & XHR to immediately capture Apple Music's real Authorization Bearer developerToken!
  try {
    const origFetch = window.fetch;
    window.fetch = function(input, init) {
      try {
        const hdrs = (init && init.headers) || (input && input.headers);
        let auth = '';
        if (hdrs) {
          if (typeof hdrs.get === 'function') auth = hdrs.get('authorization') || hdrs.get('Authorization') || '';
          else auth = hdrs.Authorization || hdrs.authorization || '';
        }
        if (auth && auth.startsWith('Bearer eyJ')) {
          cachedDevToken = auth.slice(7).trim();
        }
        let mut = '';
        if (hdrs) {
          if (typeof hdrs.get === 'function') mut = hdrs.get('music-user-token') || hdrs.get('Music-User-Token') || '';
          else mut = hdrs['Music-User-Token'] || hdrs['music-user-token'] || '';
        }
        if (mut && mut.length > 20) cachedUserToken = mut.trim();
      } catch (_) {}
      return origFetch.apply(this, arguments);
    };
  } catch (_) {}

  try {
    const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    XMLHttpRequest.prototype.setRequestHeader = function(name, value) {
      try {
        const lower = String(name || '').toLowerCase();
        const val = String(value || '');
        if (lower === 'authorization' && val.startsWith('Bearer eyJ')) {
          cachedDevToken = val.slice(7).trim();
        } else if (lower === 'music-user-token' && val.length > 20) {
          cachedUserToken = val.trim();
        }
      } catch (_) {}
      return origSetHeader.apply(this, arguments);
    };
  } catch (_) {}

  function getMK() {
    try {
      if (window.MusicKit && typeof window.MusicKit.getInstance === 'function') {
        return window.MusicKit.getInstance();
      }
    } catch (_) {}
    return null;
  }

  function findDevTokenFromMeta() {
    if (cachedDevToken) return cachedDevToken;
    try {
      const meta = document.querySelector('meta[name="desktop-music-app/config/environment"]');
      if (meta && meta.content) {
        const cfg = JSON.parse(decodeURIComponent(meta.content));
        if (cfg && cfg.MEDIA_API && cfg.MEDIA_API.token) {
          cachedDevToken = cfg.MEDIA_API.token;
          return cachedDevToken;
        }
      }
    } catch (_) {}
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i) || '';
        if (k.includes('developer-token') || k.includes('media-api-token')) {
          const v = localStorage.getItem(k);
          if (v && v.length > 40) {
            cachedDevToken = v.replace(/^"|"$/g, '');
            return cachedDevToken;
          }
        }
      }
    } catch (_) {}
    return null;
  }

  function findUserToken() {
    try {
      const mk = getMK();
      if (mk && mk.musicUserToken) {
        cachedUserToken = mk.musicUserToken;
        return cachedUserToken;
      }
    } catch (_) {}
    try {
      const m = document.cookie.match(/(?:^|;\s*)media-user-token=([^;]+)/);
      if (m && m[1]) {
        cachedUserToken = decodeURIComponent(m[1]);
        return cachedUserToken;
      }
    } catch (_) {}
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i) || '';
        if (k.includes('media-user-token') || k.includes('music-user-token')) {
          const v = localStorage.getItem(k);
          if (v && v.length > 20) {
            cachedUserToken = v.replace(/^"|"$/g, '');
            return cachedUserToken;
          }
        }
      }
    } catch (_) {}
    return cachedUserToken;
  }

  function detectLoggedInFromDom() {
    try {
      const text = document.body ? document.body.innerText : '';
      if (!text) return false;
      // Signed-in Apple Music sidebar displays Library sections
      return (
        text.includes('最近添加') ||
        text.includes('Recently Added') ||
        text.includes('所有播放列表') ||
        text.includes('All Playlists') ||
        !!document.querySelector('[data-testid="library-section"], .navigation-items__list--library')
      );
    } catch (_) {
      return false;
    }
  }

  function extractArtwork(item) {
    try {
      const art = item && item.attributes && item.attributes.artwork;
      if (!art || !art.url) return '';
      return art.url.replace('{w}', '1200').replace('{h}', '1200');
    } catch (_) {
      return '';
    }
  }

  function collectSnapshot() {
    const mk = getMK();
    const devToken = (mk && mk.developerToken) || findDevTokenFromMeta();
    const userToken = findUserToken();
    const authorized = Boolean((mk && mk.isAuthorized) || userToken || detectLoggedInFromDom());

    let isPlaying = false;
    let currentTimeMs = 0;
    let durationMs = 0;
    let nowPlaying = null;

    if (mk) {
      isPlaying = Boolean(mk.isPlaying);
      currentTimeMs = Math.floor((mk.currentPlaybackTime || 0) * 1000);
      durationMs = Math.floor((mk.currentPlaybackDuration || 0) * 1000);
      const item = mk.nowPlayingItem || null;
      const attrs = item && item.attributes ? item.attributes : null;
      if (attrs) {
        nowPlaying = {
          id: String(item.id || (attrs.playParams && attrs.playParams.id) || ''),
          title: attrs.name || '',
          artist: attrs.artistName || '',
          album: attrs.albumName || '',
          durationMs: attrs.durationInMillis || durationMs,
          coverUrl: extractArtwork(item),
        };
      }
    } else {
      // Fallback: inspect native audio/video tag if MusicKit global is scoped
      const media = document.querySelector('audio, video');
      if (media) {
        isPlaying = !media.paused;
        currentTimeMs = Math.floor((media.currentTime || 0) * 1000);
        durationMs = Number.isFinite(media.duration) ? Math.floor(media.duration * 1000) : 0;
      }
    }

    return {
      bridgeConnected: true,
      authorized,
      isPlaying,
      currentTimeMs,
      durationMs,
      nowPlaying,
      developerToken: devToken || null,
      musicUserToken: userToken || null,
    };
  }

  function pushToHost() {
    try {
      const snap = collectSnapshot();
      const json = JSON.stringify(snap);
      if (json === lastSent) return;
      lastSent = json;
      const prevTitle = document.title && !document.title.startsWith(PREFIX)
        ? document.title
        : 'Apple Music - Melo 觅乐';
      document.title = PREFIX + json;
      setTimeout(() => {
        if (document.title.startsWith(PREFIX)) {
          document.title = prevTitle;
        }
      }, 30);
    } catch (_) {}
  }

  window.__MELO_AM_EXEC__ = async function(cmd) {
    try {
      const mk = getMK();
      if (!mk) return;
      if (cmd.type === 'play') await mk.play();
      else if (cmd.type === 'pause') await mk.pause();
      else if (cmd.type === 'next') await mk.skipToNextItem();
      else if (cmd.type === 'previous') await mk.skipToPreviousItem();
      else if (cmd.type === 'seek' && typeof cmd.positionSec === 'number') {
        await mk.seekToTime(cmd.positionSec);
      } else if (cmd.type === 'volume' && typeof cmd.volume === 'number') {
        mk.volume = Math.max(0, Math.min(1, cmd.volume));
      } else if (cmd.type === 'playSong' && cmd.songId) {
        await mk.setQueue({ song: cmd.songId, startPlaying: true });
      } else if (cmd.type === 'playPlaylist' && cmd.playlistId) {
        await mk.setQueue({ playlist: cmd.playlistId, startPlaying: true });
      }
      lastSent = '';
      setTimeout(pushToHost, 120);
    } catch (err) {
      console.warn('[Melo AM Exec]', err);
    }
  };

  setInterval(pushToHost, 800);
  setTimeout(pushToHost, 1200);
})();
"#;

fn now_epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Forward latest Apple Music snapshot (including extracted tokens) to local Node sidecar from Rust (no CSP!)
fn sync_snapshot_to_sidecar(snapshot: AppleBridgeSnapshot) {
    tauri::async_runtime::spawn(async move {
        let client = reqwest::Client::new();
        let token = crate::sidecar::current_sidecar_token();
        let mut req = client
            .post("http://127.0.0.1:41920/api/apple/bridge/state")
            .json(&snapshot);
        if !token.is_empty() {
            req = req.header("X-Melo-Token", token);
        }
        let _ = req.send().await;
    });
}

/// Inspect WebView2 cookies directly via Tauri API to capture HttpOnly `media-user-token`
fn extract_cookie_token(win: &tauri::WebviewWindow) -> Option<String> {
    let url = tauri::Url::parse("https://music.apple.com/").ok()?;
    let cookies = win.cookies_for_url(url).ok()?;
    for c in cookies {
        if c.name() == "media-user-token" && !c.value().is_empty() {
            return Some(c.value().to_string());
        }
    }
    None
}

pub fn open_or_focus_apple_music(
    app: &AppHandle,
    store: &AppleBridgeStore,
    show_window: bool,
) -> Result<String, String> {
    if let Some(existing) = app.get_webview_window(APPLE_WINDOW_LABEL) {
        if show_window {
            let _ = existing.show();
            let _ = existing.unminimize();
            let _ = existing.set_focus();
        }
        // Also refresh cookie token immediately
        if let Some(tok) = extract_cookie_token(&existing) {
            if let Ok(mut guard) = store.state.lock() {
                guard.music_user_token = Some(tok);
                guard.authorized = true;
                guard.bridge_connected = true;
                guard.updated_at = now_epoch_ms();
                sync_snapshot_to_sidecar(guard.clone());
            }
        }
        return Ok("focused".to_string());
    }

    let data_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("apple_music_webview");
    let _ = std::fs::create_dir_all(&data_dir);

    let url = WebviewUrl::External(
        tauri::Url::parse("https://music.apple.com/cn/home").map_err(|e| e.to_string())?,
    );

    let state_arc = store.state.clone();

    let builder = WebviewWindowBuilder::new(app, APPLE_WINDOW_LABEL, url)
        .title("Apple Music - Melo")
        .inner_size(1120.0, 760.0)
        .center()
        .visible(show_window)
        .data_directory(data_dir)
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0")
        .initialization_script(APPLE_BRIDGE_INIT_SCRIPT)
        .on_document_title_changed(move |window, title| {
            if let Some(json_str) = title.strip_prefix(TITLE_PREFIX) {
                if let Ok(mut snap) = serde_json::from_str::<AppleBridgeSnapshot>(json_str) {
                    if snap.music_user_token.is_none() {
                        if let Some(cookie_tok) = extract_cookie_token(&window) {
                            snap.music_user_token = Some(cookie_tok);
                            snap.authorized = true;
                        }
                    }
                    snap.bridge_connected = true;
                    snap.updated_at = now_epoch_ms();
                    if let Ok(mut guard) = state_arc.lock() {
                        // Preserve previously captured non-empty tokens
                        if snap.developer_token.is_none() {
                            snap.developer_token = guard.developer_token.clone();
                        }
                        if snap.music_user_token.is_none() {
                            snap.music_user_token = guard.music_user_token.clone();
                        }
                        *guard = snap.clone();
                    }
                    sync_snapshot_to_sidecar(snap);
                }
            }
        });

    let win = builder.build().map_err(|e| e.to_string())?;

    // Mark connected immediately and check existing cookies
    let initial_cookie = extract_cookie_token(&win);
    if let Ok(mut guard) = store.state.lock() {
        guard.bridge_connected = true;
        guard.updated_at = now_epoch_ms();
        if let Some(tok) = initial_cookie {
            guard.music_user_token = Some(tok);
            guard.authorized = true;
        }
        sync_snapshot_to_sidecar(guard.clone());
    }

    // Background periodic cookie refresh while window exists
    let app_poll = app.clone();
    let state_poll = store.state.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
            let Some(w) = app_poll.get_webview_window(APPLE_WINDOW_LABEL) else {
                break;
            };
            let cookie_tok = extract_cookie_token(&w);
            let snap_to_send = if let Ok(mut guard) = state_poll.lock() {
                guard.bridge_connected = true;
                guard.updated_at = now_epoch_ms();
                if let Some(tok) = cookie_tok {
                    guard.music_user_token = Some(tok);
                    guard.authorized = true;
                }
                Some(guard.clone())
            } else {
                None
            };
            if let Some(s) = snap_to_send {
                sync_snapshot_to_sidecar(s);
            }
        }
    });

    let win_clone = win.clone();
    win.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = win_clone.hide();
        }
    });

    Ok("created".to_string())
}

pub fn eval_apple_command(app: &AppHandle, cmd_json: &str) -> Result<(), String> {
    let win = app
        .get_webview_window(APPLE_WINDOW_LABEL)
        .ok_or_else(|| "Apple Music 窗口未打开".to_string())?;
    let script = format!(
        "window.__MELO_AM_EXEC__ && window.__MELO_AM_EXEC__({});",
        cmd_json
    );
    win.eval(&script).map_err(|e| e.to_string())
}

pub fn hide_apple_music(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(APPLE_WINDOW_LABEL) {
        win.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn reset_apple_music(app: &AppHandle, store: &AppleBridgeStore) -> Result<String, String> {
    if let Some(win) = app.get_webview_window(APPLE_WINDOW_LABEL) {
        let _ = win.destroy();
    }
    open_or_focus_apple_music(app, store, true)
}

pub fn is_apple_music_window_open(app: &AppHandle) -> bool {
    app.get_webview_window(APPLE_WINDOW_LABEL).is_some()
}
