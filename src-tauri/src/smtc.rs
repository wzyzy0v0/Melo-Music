use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::sync::mpsc;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmtcTrackMetadata {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub cover_url: Option<String>,
    pub local_cover_path: Option<String>,
    pub duration_ms: Option<u64>,
    pub position_ms: Option<u64>,
    pub is_playing: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SmtcActionEvent {
    pub action: String,
    pub position_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SmtcStatus {
    pub enabled: bool,
    pub last_cover_bytes: usize,
    pub last_cover_source: String,
}

enum SmtcCommand {
    UpdateMetadata {
        meta: SmtcTrackMetadata,
        cover_bytes: Option<Vec<u8>>,
        seq: u64,
    },
    UpdatePlayback {
        is_playing: bool,
        position_ms: u64,
        duration_ms: u64,
    },
    UpdateCoverOnly {
        cover_bytes: Vec<u8>,
        seq: u64,
    },
    Clear,
}

pub struct SmtcManager {
    tx: mpsc::UnboundedSender<SmtcCommand>,
    cover_seq: Arc<AtomicU64>,
    http: reqwest::Client,
    cache_dir: PathBuf,
    last_cover_bytes: Arc<AtomicU64>,
}

impl SmtcManager {
    pub fn new(app: AppHandle, cache_dir: PathBuf) -> Self {
        let _ = std::fs::create_dir_all(&cache_dir);
        let (tx, rx) = mpsc::unbounded_channel();
        let cover_seq = Arc::new(AtomicU64::new(0));
        let last_cover_bytes = Arc::new(AtomicU64::new(0));

        #[cfg(target_os = "windows")]
        {
            let seq_clone = cover_seq.clone();
            let last_bytes_clone = last_cover_bytes.clone();
            std::thread::Builder::new()
                .name("melo-smtc-winrt".to_string())
                .spawn(move || {
                    win_impl::run_smtc_loop(app, rx, seq_clone, last_bytes_clone);
                })
                .expect("failed to spawn SMTC WinRT thread");
        }

        #[cfg(not(target_os = "windows"))]
        {
            let _ = (app, rx);
        }

        let http = reqwest::Client::builder()
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
            .timeout(std::time::Duration::from_secs(12))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            tx,
            cover_seq,
            http,
            cache_dir,
            last_cover_bytes,
        }
    }

    pub fn update_metadata(&self, meta: SmtcTrackMetadata) {
        let seq = self.cover_seq.fetch_add(1, Ordering::SeqCst) + 1;

        // 1. Check if we already have local cover bytes immediately (zero-latency HD cover)
        let immediate_bytes = meta
            .local_cover_path
            .as_ref()
            .and_then(|p| std::fs::read(p).ok())
            .filter(|b| !b.is_empty());

        let need_remote = immediate_bytes.is_none()
            && meta
                .cover_url
                .as_ref()
                .map(|u| u.starts_with("http://") || u.starts_with("https://"))
                .unwrap_or(false);

        let cover_url = meta.cover_url.clone();

        let _ = self.tx.send(SmtcCommand::UpdateMetadata {
            meta,
            cover_bytes: immediate_bytes,
            seq,
        });

        // 2. Fetch full-resolution remote cover asynchronously without blocking UI
        if need_remote {
            if let Some(url) = cover_url {
                let upgraded_url = upgrade_cover_url_to_hd(&url);
                let tx = self.tx.clone();
                let http = self.http.clone();
                let cache_dir = self.cache_dir.clone();
                let current_seq = self.cover_seq.clone();

                tauri::async_runtime::spawn(async move {
                    if let Some(bytes) = fetch_or_load_cached_cover(&http, &cache_dir, &upgraded_url).await {
                        if current_seq.load(Ordering::SeqCst) == seq {
                            let _ = tx.send(SmtcCommand::UpdateCoverOnly {
                                cover_bytes: bytes,
                                seq,
                            });
                        }
                    }
                });
            }
        }
    }

    pub fn update_playback(&self, is_playing: bool, position_ms: u64, duration_ms: u64) {
        let _ = self.tx.send(SmtcCommand::UpdatePlayback {
            is_playing,
            position_ms,
            duration_ms,
        });
    }

    pub fn clear(&self) {
        self.cover_seq.fetch_add(1, Ordering::SeqCst);
        let _ = self.tx.send(SmtcCommand::Clear);
    }

    pub fn status(&self) -> SmtcStatus {
        SmtcStatus {
            enabled: cfg!(target_os = "windows"),
            last_cover_bytes: self.last_cover_bytes.load(Ordering::Relaxed) as usize,
            last_cover_source: if self.last_cover_bytes.load(Ordering::Relaxed) > 0 {
                "WinRT InMemoryRandomAccessStream (Original HD)".to_string()
            } else {
                "Waiting for track".to_string()
            },
        }
    }
}

/// Upgrade known music provider cover URLs to lossless/high-res originals (1000px+)
fn upgrade_cover_url_to_hd(url: &str) -> String {
    // NetEase Cloud Music: strip `?param=130y130` style thumbnail query to get full original art
    if (url.contains("music.126.net") || url.contains("netease")) && url.contains("?param=") {
        if let Some((base, _)) = url.split_once("?param=") {
            return format!("{base}?param=1080y1080");
        }
    }
    // Artwork template URLs from external media sessions
    if url.contains("{w}x{h}") {
        return url.replace("{w}x{h}", "1200x1200");
    }
    if url.contains("mzstatic.com") {
        // Upgrade small sizes like 100x100bb.jpg or 300x300bb.jpg to 1200x1200bb.jpg
        for small in ["60x60", "100x100", "200x200", "300x300", "400x400", "500x500", "600x600"] {
            if url.contains(small) {
                return url.replace(small, "1200x1200");
            }
        }
    }
    url.to_string()
}

async fn fetch_or_load_cached_cover(
    http: &reqwest::Client,
    cache_dir: &PathBuf,
    url: &str,
) -> Option<Vec<u8>> {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(url.as_bytes());
    let key = hex::encode(hasher.finalize());
    let path = cache_dir.join(format!("{key}.img"));

    if let Ok(existing) = tokio::fs::read(&path).await {
        if existing.len() > 256 {
            return Some(existing);
        }
    }

    let resp = http.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let bytes = resp.bytes().await.ok()?.to_vec();
    if bytes.len() > 256 {
        let _ = tokio::fs::write(&path, &bytes).await;
        Some(bytes)
    } else {
        None
    }
}

#[cfg(target_os = "windows")]
mod win_impl {
    use super::*;
    use windows::core::HSTRING;
    use windows::Foundation::{TimeSpan, TypedEventHandler};
    use windows::Media::Playback::MediaPlayer;
    use windows::Media::{
        MediaPlaybackStatus, MediaPlaybackType, PlaybackPositionChangeRequestedEventArgs,
        SystemMediaTransportControls, SystemMediaTransportControlsButton,
        SystemMediaTransportControlsButtonPressedEventArgs,
        SystemMediaTransportControlsTimelineProperties,
    };
    use windows::Storage::Streams::{
        DataWriter, InMemoryRandomAccessStream, RandomAccessStreamReference,
    };
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

    fn apply_hd_thumbnail(
        smtc: &SystemMediaTransportControls,
        bytes: &[u8],
        last_cover_bytes: &Arc<AtomicU64>,
    ) -> windows::core::Result<()> {
        let stream = InMemoryRandomAccessStream::new()?;
        let out_stream = stream.GetOutputStreamAt(0)?;
        let writer = DataWriter::CreateDataWriter(&out_stream)?;
        writer.WriteBytes(bytes)?;
        writer.StoreAsync()?.get()?;
        writer.FlushAsync()?.get()?;
        let _ = writer.DetachStream();
        stream.Seek(0)?;

        let thumb_ref = RandomAccessStreamReference::CreateFromStream(&stream)?;
        let updater = smtc.DisplayUpdater()?;
        updater.SetThumbnail(&thumb_ref)?;
        updater.Update()?;
        last_cover_bytes.store(bytes.len() as u64, Ordering::Relaxed);
        Ok(())
    }

    fn apply_timeline(
        smtc: &SystemMediaTransportControls,
        position_ms: u64,
        duration_ms: u64,
    ) {
        if duration_ms == 0 {
            return;
        }
        if let Ok(timeline) = SystemMediaTransportControlsTimelineProperties::new() {
            // WinRT TimeSpan uses 100-nanosecond ticks (1 ms = 10_000 ticks)
            let end_ticks = (duration_ms as i64).saturating_mul(10_000);
            let pos_ticks = (position_ms.min(duration_ms) as i64).saturating_mul(10_000);
            let _ = timeline.SetStartTime(TimeSpan { Duration: 0 });
            let _ = timeline.SetMinSeekTime(TimeSpan { Duration: 0 });
            let _ = timeline.SetEndTime(TimeSpan { Duration: end_ticks });
            let _ = timeline.SetMaxSeekTime(TimeSpan { Duration: end_ticks });
            let _ = timeline.SetPosition(TimeSpan { Duration: pos_ticks });
            let _ = smtc.UpdateTimelineProperties(&timeline);
        }
    }

    pub fn run_smtc_loop(
        app: AppHandle,
        mut rx: mpsc::UnboundedReceiver<SmtcCommand>,
        cover_seq: Arc<AtomicU64>,
        last_cover_bytes: Arc<AtomicU64>,
    ) {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }

        let player = match MediaPlayer::new() {
            Ok(p) => p,
            Err(e) => {
                eprintln!("[SMTC] Failed to initialize WinRT MediaPlayer: {e}");
                return;
            }
        };

        if let Ok(cmd_mgr) = player.CommandManager() {
            let _ = cmd_mgr.SetIsEnabled(false);
        }

        let smtc = match player.SystemMediaTransportControls() {
            Ok(s) => s,
            Err(e) => {
                eprintln!("[SMTC] Failed to acquire SystemMediaTransportControls: {e}");
                return;
            }
        };

        let _ = smtc.SetIsEnabled(true);
        let _ = smtc.SetIsPlayEnabled(true);
        let _ = smtc.SetIsPauseEnabled(true);
        let _ = smtc.SetIsNextEnabled(true);
        let _ = smtc.SetIsPreviousEnabled(true);
        let _ = smtc.SetIsStopEnabled(true);
        let _ = smtc.SetPlaybackStatus(MediaPlaybackStatus::Closed);

        // Register hardware/system media button handler
        let app_btn = app.clone();
        let _btn_token = smtc.ButtonPressed(&TypedEventHandler::<
            SystemMediaTransportControls,
            SystemMediaTransportControlsButtonPressedEventArgs,
        >::new(move |_, args| {
            if let Some(args) = args {
                if let Ok(btn) = args.Button() {
                    let action = match btn {
                        SystemMediaTransportControlsButton::Play => "play",
                        SystemMediaTransportControlsButton::Pause => "pause",
                        SystemMediaTransportControlsButton::Next => "next",
                        SystemMediaTransportControlsButton::Previous => "previous",
                        SystemMediaTransportControlsButton::Stop => "stop",
                        _ => return Ok(()),
                    };
                    let _ = app_btn.emit(
                        "smtc-action",
                        SmtcActionEvent {
                            action: action.to_string(),
                            position_ms: None,
                        },
                    );
                }
            }
            Ok(())
        }));

        // Register Windows 11 media flyout seek bar handler
        let app_seek = app.clone();
        let _seek_token = smtc.PlaybackPositionChangeRequested(&TypedEventHandler::<
            SystemMediaTransportControls,
            PlaybackPositionChangeRequestedEventArgs,
        >::new(move |_, args| {
            if let Some(args) = args {
                if let Ok(ts) = args.RequestedPlaybackPosition() {
                    let ms = (ts.Duration / 10_000).max(0) as u64;
                    let _ = app_seek.emit(
                        "smtc-action",
                        SmtcActionEvent {
                            action: "seek".to_string(),
                            position_ms: Some(ms),
                        },
                    );
                }
            }
            Ok(())
        }));

        while let Some(cmd) = rx.blocking_recv() {
            match cmd {
                SmtcCommand::UpdateMetadata {
                    meta,
                    cover_bytes,
                    seq,
                } => {
                    if cover_seq.load(Ordering::SeqCst) != seq {
                        continue;
                    }
                    let _ = smtc.SetIsEnabled(true);
                    let _ = smtc.SetPlaybackStatus(if meta.is_playing {
                        MediaPlaybackStatus::Playing
                    } else {
                        MediaPlaybackStatus::Paused
                    });

                    if let Ok(updater) = smtc.DisplayUpdater() {
                        let _ = updater.ClearAll();
                        let _ = updater.SetType(MediaPlaybackType::Music);
                        if let Ok(music) = updater.MusicProperties() {
                            let _ = music.SetTitle(&HSTRING::from(&meta.title));
                            let _ = music.SetArtist(&HSTRING::from(&meta.artist));
                            let _ = music.SetAlbumTitle(&HSTRING::from(&meta.album));
                            let _ = music.SetAlbumArtist(&HSTRING::from(&meta.artist));
                        }
                        let _ = updater.Update();
                    }

                    if let Some(bytes) = cover_bytes {
                        if let Err(e) = apply_hd_thumbnail(&smtc, &bytes, &last_cover_bytes) {
                            eprintln!("[SMTC] Thumbnail error: {e}");
                        }
                    }

                    if let Some(dur) = meta.duration_ms {
                        apply_timeline(&smtc, meta.position_ms.unwrap_or(0), dur);
                    }
                }
                SmtcCommand::UpdateCoverOnly { cover_bytes, seq } => {
                    if cover_seq.load(Ordering::SeqCst) != seq {
                        continue;
                    }
                    if let Err(e) = apply_hd_thumbnail(&smtc, &cover_bytes, &last_cover_bytes) {
                        eprintln!("[SMTC] Async HD thumbnail error: {e}");
                    }
                }
                SmtcCommand::UpdatePlayback {
                    is_playing,
                    position_ms,
                    duration_ms,
                } => {
                    let _ = smtc.SetPlaybackStatus(if is_playing {
                        MediaPlaybackStatus::Playing
                    } else {
                        MediaPlaybackStatus::Paused
                    });
                    apply_timeline(&smtc, position_ms, duration_ms);
                }
                SmtcCommand::Clear => {
                    let _ = smtc.SetPlaybackStatus(MediaPlaybackStatus::Stopped);
                    if let Ok(updater) = smtc.DisplayUpdater() {
                        let _ = updater.ClearAll();
                        let _ = updater.Update();
                    }
                    last_cover_bytes.store(0, Ordering::Relaxed);
                }
            }
        }
    }
}
