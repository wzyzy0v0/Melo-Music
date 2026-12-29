use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{Cursor, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};
use symphonia::core::io::MediaSource;
use symphonia::core::probe::Hint;

const MAX_RAM_PRELOAD_BYTES: u64 = 160 * 1024 * 1024;
const INITIAL_HTTP_PREBUFFER_BYTES: u64 = 12 * 1024;
const TAIL_SKIP_THRESHOLD_BYTES: u64 = 262_144;

fn shared_http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
            .pool_idle_timeout(Duration::from_secs(90))
            .pool_max_idle_per_host(8)
            .tcp_keepalive(Duration::from_secs(30))
            .connect_timeout(Duration::from_secs(6))
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioSourceSpec {
    pub track_id: String,
    pub local_path: Option<String>,
    pub url: Option<String>,
    #[serde(default)]
    pub ram_preload: bool,
    pub cue_start_ms: Option<u64>,
    pub cue_end_ms: Option<u64>,
}

struct SharedDownloadState {
    written: u64,
    total_len: Option<u64>,
    done: bool,
    error: Option<String>,
}

struct ProgressiveState {
    lock: Mutex<SharedDownloadState>,
    cvar: Condvar,
    cancel: AtomicBool,
    external_cancel: Option<Arc<AtomicBool>>,
    probing: Arc<AtomicBool>,
    is_mp4_like: bool,
    temp_path: PathBuf,
}

impl ProgressiveState {
    #[inline]
    fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
            || self
                .external_cancel
                .as_ref()
                .map(|c| c.load(Ordering::Relaxed))
                .unwrap_or(false)
    }
}

impl Drop for ProgressiveState {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Relaxed);
        self.cvar.notify_all();
        let _ = fs::remove_file(&self.temp_path);
    }
}

pub struct ProgressiveFileSource {
    file: File,
    pos: u64,
    state: Arc<ProgressiveState>,
}

static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

fn is_mp4_like_url(url: &str) -> bool {
    let clean = url.split('?').next().unwrap_or(url);
    matches!(
        Path::new(clean)
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("m4a" | "mp4" | "mov" | "alac")
    )
}

impl ProgressiveFileSource {
    #[allow(dead_code)]
    pub fn open_url(url: String) -> Result<Self, String> {
        Self::open_url_with_controls(url, None, Arc::new(AtomicBool::new(true)))
    }

    pub fn open_url_with_controls(
        url: String,
        external_cancel: Option<Arc<AtomicBool>>,
        probing: Arc<AtomicBool>,
    ) -> Result<Self, String> {
        let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let temp_path = std::env::temp_dir().join(format!(
            "melo_eng_{}_{}.tmp",
            std::process::id(),
            seq
        ));
        let mut writer =
            File::create(&temp_path).map_err(|e| format!("无法创建音频临时缓冲: {e}"))?;
        let reader =
            File::open(&temp_path).map_err(|e| format!("无法打开音频临时缓冲: {e}"))?;

        let state = Arc::new(ProgressiveState {
            lock: Mutex::new(SharedDownloadState {
                written: 0,
                total_len: None,
                done: false,
                error: None,
            }),
            cvar: Condvar::new(),
            cancel: AtomicBool::new(false),
            external_cancel,
            probing,
            is_mp4_like: is_mp4_like_url(&url),
            temp_path,
        });

        let dl_state = Arc::clone(&state);
        tauri::async_runtime::spawn(async move {
            let client = shared_http_client();
            let mut req = client.get(&url);
            if url.starts_with(&format!(
                "http://127.0.0.1:{}/",
                crate::sidecar::GATEWAY_PORT
            )) {
                let token = crate::sidecar::current_sidecar_token();
                if !token.is_empty() {
                    req = req.header("X-Melo-Token", token);
                }
            }

            if dl_state.is_cancelled() {
                mark_dl_error(&dl_state, "已取消旧曲目加载".to_string());
                return;
            }

            let resp = match req.send().await {
                Ok(r) => r,
                Err(e) => {
                    // Fallback HTTPS -> HTTP for music.126.net if TLS fails
                    if let Some(rest) = url.strip_prefix("https://") {
                        if rest.contains(".music.126.net/") || rest.starts_with("music.126.net/") {
                            let http_url = format!("http://{rest}");
                            match client.get(&http_url).send().await {
                                Ok(r2) => r2,
                                Err(_) => {
                                    mark_dl_error(&dl_state, format!("音频拉取失败: {e}"));
                                    return;
                                }
                            }
                        } else {
                            mark_dl_error(&dl_state, format!("音频拉取失败: {e}"));
                            return;
                        }
                    } else {
                        mark_dl_error(&dl_state, format!("音频拉取失败: {e}"));
                        return;
                    }
                }
            };

            if !resp.status().is_success() {
                mark_dl_error(&dl_state, format!("音频流返回 HTTP {}", resp.status()));
                return;
            }

            if let Ok(mut g) = dl_state.lock.lock() {
                g.total_len = resp.content_length();
            }
            dl_state.cvar.notify_all();

            use futures_util::StreamExt;
            let mut stream = resp.bytes_stream();
            while let Some(chunk_res) = stream.next().await {
                if dl_state.is_cancelled() {
                    mark_dl_error(&dl_state, "已取消旧曲目加载".to_string());
                    break;
                }
                match chunk_res {
                    Ok(bytes) => {
                        if bytes.is_empty() {
                            continue;
                        }
                        if let Err(e) = writer.write_all(&bytes) {
                            mark_dl_error(&dl_state, format!("写入临时缓冲失败: {e}"));
                            return;
                        }
                        if let Ok(mut g) = dl_state.lock.lock() {
                            g.written += bytes.len() as u64;
                        }
                        dl_state.cvar.notify_all();
                    }
                    Err(e) => {
                        mark_dl_error(&dl_state, format!("音频流中断: {e}"));
                        return;
                    }
                }
            }

            let _ = writer.flush();
            if let Ok(mut g) = dl_state.lock.lock() {
                if g.total_len.is_none() {
                    g.total_len = Some(g.written);
                }
                g.done = true;
            }
            dl_state.cvar.notify_all();
        });

        let deadline = Instant::now() + Duration::from_secs(12);
        let mut g = state
            .lock
            .lock()
            .map_err(|_| "下载状态锁损坏".to_string())?;
        while g.written < INITIAL_HTTP_PREBUFFER_BYTES && !g.done {
            if state.is_cancelled() {
                return Err("已取消旧曲目加载".to_string());
            }
            let now = Instant::now();
            if now >= deadline {
                return Err("音频首包缓冲超时".to_string());
            }
            let wait = (deadline - now).min(Duration::from_millis(60));
            let (ng, _) = state
                .cvar
                .wait_timeout(g, wait)
                .map_err(|_| "等待缓冲异常".to_string())?;
            g = ng;
        }
        if state.is_cancelled() {
            return Err("已取消旧曲目加载".to_string());
        }
        if g.written == 0 {
            if let Some(ref e) = g.error {
                return Err(e.clone());
            }
            return Err("未收到任何音频数据".to_string());
        }
        drop(g);

        Ok(Self {
            file: reader,
            pos: 0,
            state,
        })
    }
}

fn mark_dl_error(state: &ProgressiveState, msg: String) {
    if let Ok(mut g) = state.lock.lock() {
        g.error = Some(msg);
        g.done = true;
    }
    state.cvar.notify_all();
}

impl Read for ProgressiveFileSource {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        let mut g = self
            .state
            .lock
            .lock()
            .map_err(|_| std::io::Error::other("lock poisoned"))?;
        loop {
            if self.state.is_cancelled() {
                return Ok(0);
            }
            if g.written > self.pos {
                break;
            }
            if g.done {
                if let Some(ref e) = g.error {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::UnexpectedEof,
                        e.clone(),
                    ));
                }
                return Ok(0);
            }
            let (ng, _) = self
                .state
                .cvar
                .wait_timeout(g, Duration::from_millis(50))
                .map_err(|_| std::io::Error::other("wait failed"))?;
            g = ng;
        }
        let available = (g.written - self.pos) as usize;
        drop(g);
        let to_read = buf.len().min(available);
        self.file.seek(SeekFrom::Start(self.pos))?;
        let n = self.file.read(&mut buf[..to_read])?;
        self.pos += n as u64;
        Ok(n)
    }
}

impl Seek for ProgressiveFileSource {
    fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
        let is_from_end = matches!(pos, SeekFrom::End(_));
        let target = match pos {
            SeekFrom::Start(v) => v as i128,
            SeekFrom::Current(d) => self.pos as i128 + d as i128,
            SeekFrom::End(d) => {
                let len = {
                    let g = self
                        .state
                        .lock
                        .lock()
                        .map_err(|_| std::io::Error::other("lock poisoned"))?;
                    g.total_len.unwrap_or(g.written)
                };
                len as i128 + d as i128
            }
        };
        if target < 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "invalid seek before start",
            ));
        }
        let target_u64 = target as u64;
        let deadline = Instant::now() + Duration::from_secs(if is_from_end { 3 } else { 5 });
        let mut g = self
            .state
            .lock
            .lock()
            .map_err(|_| std::io::Error::other("lock poisoned"))?;

        // Fast-path: during symphonia header probing of non-MP4 streams (MP3/FLAC/OGG/WAV),
        // skip tail tag probes (ID3v1/APE) immediately instead of blocking for the whole file.
        if is_from_end
            && !g.done
            && target_u64 > g.written.saturating_add(TAIL_SKIP_THRESHOLD_BYTES)
            && self.state.probing.load(Ordering::Relaxed)
            && !self.state.is_mp4_like
        {
            return Err(std::io::Error::new(
                std::io::ErrorKind::Unsupported,
                "skip tail probe during streaming",
            ));
        }

        while g.written < target_u64 && !g.done {
            if self.state.is_cancelled() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::Interrupted,
                    "cancelled",
                ));
            }
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            let wait = (deadline - now).min(Duration::from_millis(60));
            let (ng, _) = self
                .state
                .cvar
                .wait_timeout(g, wait)
                .map_err(|_| std::io::Error::other("wait failed"))?;
            g = ng;
        }
        self.pos = target_u64.min(g.written);
        Ok(self.pos)
    }
}

impl MediaSource for ProgressiveFileSource {
    fn is_seekable(&self) -> bool {
        true
    }

    fn byte_len(&self) -> Option<u64> {
        self.state.lock.lock().ok().and_then(|g| g.total_len)
    }
}

pub fn hint_from_path_or_url(path_or_url: &str) -> Hint {
    let mut hint = Hint::new();
    let clean = path_or_url.split('?').next().unwrap_or(path_or_url);
    if let Some(ext) = Path::new(clean).extension().and_then(|e| e.to_str()) {
        let low = ext.to_ascii_lowercase();
        if matches!(
            low.as_str(),
            "flac" | "mp3" | "wav" | "m4a" | "mp4" | "aac" | "ogg" | "vorbis" | "alac" | "aiff"
        ) {
            hint.with_extension(&low);
        }
    }
    hint
}

#[allow(dead_code)]
pub fn open_media_source(spec: &AudioSourceSpec) -> Result<(Box<dyn MediaSource>, Hint), String> {
    open_media_source_cancellable(spec, None, Arc::new(AtomicBool::new(true)))
}

pub fn open_media_source_cancellable(
    spec: &AudioSourceSpec,
    cancel: Option<Arc<AtomicBool>>,
    probing: Arc<AtomicBool>,
) -> Result<(Box<dyn MediaSource>, Hint), String> {
    if let Some(ref p) = spec.local_path {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            let hint = hint_from_path_or_url(trimmed);
            let meta = fs::metadata(trimmed).map_err(|e| format!("无法访问本地音频文件: {e}"))?;
            if spec.ram_preload && meta.len() <= MAX_RAM_PRELOAD_BYTES {
                let bytes = fs::read(trimmed).map_err(|e| format!("读取音频到内存失败: {e}"))?;
                return Ok((Box::new(Cursor::new(bytes)), hint));
            }
            let file = File::open(trimmed).map_err(|e| format!("无法打开本地音频文件: {e}"))?;
            return Ok((Box::new(file), hint));
        }
    }

    if let Some(ref u) = spec.url {
        let trimmed = u.trim();
        if !trimmed.is_empty() {
            let hint = hint_from_path_or_url(trimmed);
            let src = ProgressiveFileSource::open_url_with_controls(
                trimmed.to_string(),
                cancel,
                probing,
            )?;
            return Ok((Box::new(src), hint));
        }
    }

    Err("未提供有效的本地路径或播放地址".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_mock_source(
        written: u64,
        total_len: u64,
        is_mp4_like: bool,
        probing: bool,
        external_cancel: Option<Arc<AtomicBool>>,
    ) -> ProgressiveFileSource {
        let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let temp_path = std::env::temp_dir().join(format!(
            "melo_eng_test_{}_{}.tmp",
            std::process::id(),
            seq
        ));
        File::create(&temp_path).unwrap();
        let reader = File::open(&temp_path).unwrap();
        let state = Arc::new(ProgressiveState {
            lock: Mutex::new(SharedDownloadState {
                written,
                total_len: Some(total_len),
                done: false,
                error: None,
            }),
            cvar: Condvar::new(),
            cancel: AtomicBool::new(false),
            external_cancel,
            probing: Arc::new(AtomicBool::new(probing)),
            is_mp4_like,
            temp_path,
        });
        ProgressiveFileSource {
            file: reader,
            pos: 0,
            state,
        }
    }

    #[test]
    fn skips_tail_probe_immediately_for_non_mp4_while_probing() {
        let mut src = make_mock_source(16 * 1024, 5 * 1024 * 1024, false, true, None);
        let start = Instant::now();
        let res = src.seek(SeekFrom::End(-128));
        assert!(start.elapsed() < Duration::from_millis(200));
        assert_eq!(res.unwrap_err().kind(), std::io::ErrorKind::Unsupported);
    }

    #[test]
    fn external_cancel_interrupts_seek_wait_immediately() {
        let cancel = Arc::new(AtomicBool::new(false));
        let mut src =
            make_mock_source(16 * 1024, 5 * 1024 * 1024, true, true, Some(Arc::clone(&cancel)));
        let cancel_bg = Arc::clone(&cancel);
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(40));
            cancel_bg.store(true, Ordering::Relaxed);
        });
        let start = Instant::now();
        let res = src.seek(SeekFrom::Start(2 * 1024 * 1024));
        assert!(start.elapsed() < Duration::from_millis(500));
        assert_eq!(res.unwrap_err().kind(), std::io::ErrorKind::Interrupted);
    }
}
