use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExternalMediaSnapshot {
    pub active: bool,
    pub source_app: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub is_playing: bool,
    pub position_ms: u64,
    pub duration_ms: u64,
}

pub struct ExternalSmtcWatcher {
    enabled: Arc<AtomicBool>,
    started: AtomicBool,
    app: AppHandle,
}

impl ExternalSmtcWatcher {
    pub fn new(app: AppHandle) -> Self {
        Self {
            enabled: Arc::new(AtomicBool::new(false)),
            started: AtomicBool::new(false),
            app,
        }
    }

    pub fn set_enabled(&self, enable: bool) {
        self.enabled.store(enable, Ordering::SeqCst);
        if enable && !self.started.swap(true, Ordering::SeqCst) {
            let flag = self.enabled.clone();
            let app = self.app.clone();
            std::thread::Builder::new()
                .name("melo-ext-smtc".into())
                .spawn(move || {
                    #[cfg(target_os = "windows")]
                    winrt_watch_loop(app, flag);
                    #[cfg(not(target_os = "windows"))]
                    {
                        let _ = (app, flag);
                    }
                })
                .ok();
        }
    }
}

#[cfg(target_os = "windows")]
fn winrt_watch_loop(app: AppHandle, enabled: Arc<AtomicBool>) {
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    };
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }

    let mut last_sent = ExternalMediaSnapshot::default();
    let mut last_tick_pos: u64 = 0;

    loop {
        if !enabled.load(Ordering::SeqCst) {
            if last_sent.active {
                last_sent = ExternalMediaSnapshot::default();
                let _ = app.emit("external-smtc-update", &last_sent);
            }
            std::thread::sleep(std::time::Duration::from_millis(800));
            continue;
        }

        let snap = poll_once().unwrap_or_default();
        let pos_jump = snap.position_ms.abs_diff(last_tick_pos) > 1500;
        let meta_changed = snap.active != last_sent.active
            || snap.title != last_sent.title
            || snap.artist != last_sent.artist
            || snap.is_playing != last_sent.is_playing
            || snap.source_app != last_sent.source_app;

        if meta_changed || (snap.active && pos_jump) {
            last_tick_pos = snap.position_ms;
            last_sent = snap.clone();
            let _ = app.emit("external-smtc-update", &snap);
        } else if snap.active {
            last_tick_pos = snap.position_ms;
        }

        std::thread::sleep(std::time::Duration::from_millis(if snap.active { 700 } else { 1500 }));
    }

    fn poll_once() -> Option<ExternalMediaSnapshot> {
        let mgr = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .ok()?
            .get()
            .ok()?;

        // Pick first playing external session (skip Melo itself)
        let sessions = mgr.GetSessions().ok()?;
        let count = sessions.Size().ok()?;
        let mut chosen = None;

        for i in 0..count {
            let Ok(s) = sessions.GetAt(i) else { continue };
            let app_id = s
                .SourceAppUserModelId()
                .map(|h| h.to_string_lossy())
                .unwrap_or_default();
            let lower = app_id.to_lowercase();
            if lower.contains("aura-music") || lower.contains("melo") {
                continue;
            }
            let playing = s
                .GetPlaybackInfo()
                .ok()
                .and_then(|pi| pi.PlaybackStatus().ok())
                .map(|st| st == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
                .unwrap_or(false);
            if playing {
                chosen = Some((s, app_id, true));
                break;
            }
            if chosen.is_none() {
                chosen = Some((s, app_id, false));
            }
        }

        let (session, source_app, is_playing) = chosen?;
        let props = session.TryGetMediaPropertiesAsync().ok()?.get().ok()?;
        let title = props.Title().map(|h| h.to_string_lossy()).unwrap_or_default();
        if title.trim().is_empty() {
            return None;
        }
        let artist = props.Artist().map(|h| h.to_string_lossy()).unwrap_or_default();
        let album = props.AlbumTitle().map(|h| h.to_string_lossy()).unwrap_or_default();

        let (mut position_ms, duration_ms) = session
            .GetTimelineProperties()
            .ok()
            .map(|tl| {
                let pos = tl.Position().map(|t| (t.Duration.max(0) / 10_000) as u64).unwrap_or(0);
                let dur = tl.EndTime().map(|t| (t.Duration.max(0) / 10_000) as u64).unwrap_or(0);
                (pos, dur)
            })
            .unwrap_or((0, 0));

        if duration_ms > 0 && position_ms > duration_ms {
            position_ms = duration_ms;
        }

        Some(ExternalMediaSnapshot {
            active: true,
            source_app,
            title,
            artist,
            album,
            is_playing,
            position_ms,
            duration_ms,
        })
    }
}
