mod config;
pub use config::*;

#[cfg(target_os = "windows")]
mod win32_impl;

use std::sync::{mpsc, Mutex};
use tauri::{AppHandle, Emitter, Manager};

enum WorkerMsg {
    SetConfig(DesktopLyricsConfig),
    SetTimeline(TrackTimelineData),
    SyncClock(PlaybackClock),
    SetCoverAccent((u8, u8, u8)),
    SetCoverBitmap(Option<(u32, u32, Vec<u8>)>),
    Shutdown,
}

pub struct DesktopLyricsManager {
    app: AppHandle,
    inner: Mutex<InnerState>,
}

struct InnerState {
    config: DesktopLyricsConfig,
    timeline: TrackTimelineData,
    clock: PlaybackClock,
    cover_accent: Option<(u8, u8, u8)>,
    cover_bitmap: Option<(u32, u32, Vec<u8>)>,
    tx: Option<mpsc::Sender<WorkerMsg>>,
    #[cfg(target_os = "windows")]
    hwnd_raw: isize,
}

impl DesktopLyricsManager {
    pub fn new(app: AppHandle) -> Self {
        Self {
            app,
            inner: Mutex::new(InnerState {
                config: DesktopLyricsConfig::default(),
                timeline: TrackTimelineData::default(),
                clock: PlaybackClock::default(),
                cover_accent: None,
                cover_bitmap: None,
                tx: None,
                #[cfg(target_os = "windows")]
                hwnd_raw: 0,
            }),
        }
    }

    fn ensure_worker_locked(app: &AppHandle, guard: &mut InnerState) {
        #[cfg(target_os = "windows")]
        {
            if guard.tx.is_some() {
                return;
            }
            let (tx, rx) = mpsc::channel::<WorkerMsg>();
            let (hwnd_tx, hwnd_rx) = mpsc::channel::<isize>();
            let init_cfg = guard.config.clone();
            let init_tl = guard.timeline.clone();
            let init_clk = guard.clock;
            let app_clone = app.clone();
            std::thread::Builder::new()
                .name("melo-lyrics-native".into())
                .spawn(move || {
                    win32_impl::run_lyrics_window(
                        app_clone, init_cfg, init_tl, init_clk, rx, hwnd_tx,
                    );
                })
                .ok();
            if let Ok(hwnd_val) = hwnd_rx.recv_timeout(std::time::Duration::from_secs(2)) {
                if let Some(acc) = guard.cover_accent {
                    let _ = tx.send(WorkerMsg::SetCoverAccent(acc));
                }
                if let Some(bm) = guard.cover_bitmap.clone() {
                    let _ = tx.send(WorkerMsg::SetCoverBitmap(Some(bm)));
                }
                guard.hwnd_raw = hwnd_val;
                guard.tx = Some(tx);
                win32_impl::notify_hwnd(hwnd_val);
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = (app, guard);
        }
    }

    pub fn update_config(&self, config: DesktopLyricsConfig) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        let should_spawn = (config.enabled || config.global_hotkeys) && guard.tx.is_none();
        guard.config = config.clone();

        if should_spawn {
            Self::ensure_worker_locked(&self.app, &mut guard);
            return;
        }

        if let Some(tx) = &guard.tx {
            let _ = tx.send(WorkerMsg::SetConfig(config));
            #[cfg(target_os = "windows")]
            win32_impl::notify_hwnd(guard.hwnd_raw);
        }
    }

    pub fn set_timeline(
        &self,
        fallback_title: String,
        fallback_sub: String,
        lines: Vec<SyncLyricLine>,
    ) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        let tl = TrackTimelineData {
            fallback_title,
            fallback_sub,
            lines,
        };
        guard.timeline = tl.clone();
        if let Some(tx) = &guard.tx {
            let _ = tx.send(WorkerMsg::SetTimeline(tl));
            #[cfg(target_os = "windows")]
            win32_impl::notify_hwnd(guard.hwnd_raw);
        }
    }

    pub fn sync_clock(&self, position_ms: u64, is_playing: bool) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        let clk = PlaybackClock {
            position_ms,
            is_playing,
        };
        guard.clock = clk;
        if let Some(tx) = &guard.tx {
            let _ = tx.send(WorkerMsg::SyncClock(clk));
            #[cfg(target_os = "windows")]
            win32_impl::notify_hwnd(guard.hwnd_raw);
        }
    }

    pub fn set_cover_accent(&self, r: u8, g: u8, b: u8) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        guard.cover_accent = Some((r, g, b));
        if let Some(tx) = &guard.tx {
            let _ = tx.send(WorkerMsg::SetCoverAccent((r, g, b)));
            #[cfg(target_os = "windows")]
            win32_impl::notify_hwnd(guard.hwnd_raw);
        }
    }

    pub fn set_cover_bitmap(&self, width: u32, height: u32, bgra: Vec<u8>) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        let payload = if width > 0 && height > 0 && bgra.len() == (width * height * 4) as usize {
            Some((width, height, bgra))
        } else {
            None
        };
        guard.cover_bitmap = payload.clone();
        if let Some(tx) = &guard.tx {
            let _ = tx.send(WorkerMsg::SetCoverBitmap(payload));
            #[cfg(target_os = "windows")]
            win32_impl::notify_hwnd(guard.hwnd_raw);
        }
    }

    pub fn update_line(&self, text: String, translation: String) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        if !guard.timeline.lines.is_empty() {
            return;
        }
        if guard.timeline.fallback_title == text && guard.timeline.fallback_sub == translation {
            return;
        }
        guard.timeline.fallback_title = text;
        guard.timeline.fallback_sub = translation;
        let tl = guard.timeline.clone();
        if let Some(tx) = &guard.tx {
            let _ = tx.send(WorkerMsg::SetTimeline(tl));
            #[cfg(target_os = "windows")]
            win32_impl::notify_hwnd(guard.hwnd_raw);
        }
    }

    pub fn get_config(&self) -> DesktopLyricsConfig {
        self.inner
            .lock()
            .map(|g| g.config.clone())
            .unwrap_or_default()
    }

    pub fn shutdown(&self) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        if let Some(tx) = guard.tx.take() {
            let _ = tx.send(WorkerMsg::Shutdown);
            #[cfg(target_os = "windows")]
            win32_impl::notify_hwnd(guard.hwnd_raw);
        }
        #[cfg(target_os = "windows")]
        {
            guard.hwnd_raw = 0;
        }
    }
}

