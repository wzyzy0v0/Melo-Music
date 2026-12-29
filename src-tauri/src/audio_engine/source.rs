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

fn build_http_client(no_proxy: bool) -> reqwest::Client {
    let mut builder = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .pool_idle_timeout(Duration::from_secs(90))
        .pool_max_idle_per_host(8)
        .tcp_keepalive(Duration::from_secs(30))
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(30));
    if no_proxy {
        builder = builder.no_proxy();
    }
    builder.build().unwrap_or_else(|_| reqwest::Client::new())
}

fn direct_http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| build_http_client(true))
}

fn proxied_http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| build_http_client(false))
}

fn extract_host(raw_url: &str) -> String {
    url::Url::parse(raw_url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.trim_end_matches('.').to_ascii_lowercase()))
        .unwrap_or_default()
}

fn host_matches(host: &str, domain: &str) -> bool {
    host == domain || host.ends_with(&format!(".{domain}"))
}

fn is_local_gateway_url(raw_url: &str) -> bool {
    raw_url.starts_with(&format!("http://127.0.0.1:{}/", crate::sidecar::GATEWAY_PORT))
        || raw_url.starts_with(&format!("http://localhost:{}/", crate::sidecar::GATEWAY_PORT))
}

fn is_cn_or_local_direct_host(host: &str) -> bool {
    if host.is_empty() {
        return false;
    }
    if host == "127.0.0.1" || host == "localhost" || host == "::1" {
        return true;
    }
    const CN_DOMAINS: &[&str] = &[
        "music.126.net",
        "126.net",
        "163.com",
        "qq.com",
        "gtimg.cn",
        "kugou.com",
        "kuwo.cn",
        "migu.cn",
        "bilivideo.com",
        "hdslb.com",
        "bilibili.com",
    ];
    CN_DOMAINS.iter().any(|d| host_matches(host, d))
}

fn infer_referer_for_url(raw_url: &str) -> Option<&'static str> {
    let host = extract_host(raw_url);
    if host_matches(&host, "music.126.net") || host_matches(&host, "163.com") {
        Some("https://music.163.com/")
    } else if host_matches(&host, "qq.com") || host_matches(&host, "gtimg.cn") {
        Some("https://y.qq.com/")
    } else if host_matches(&host, "bilivideo.com") || host_matches(&host, "hdslb.com") || host_matches(&host, "bilibili.com") {
        Some("https://www.bilibili.com/")
    } else if host_matches(&host, "kugou.com") {
        Some("https://www.kugou.com/")
    } else if host_matches(&host, "kuwo.cn") {
        Some("https://www.kuwo.cn/")
    } else if host_matches(&host, "migu.cn") {
        Some("https://music.migu.cn/")
    } else {
        None
    }
}

fn netease_http_fallback_url(raw_url: &str) -> Option<String> {
    let rest = raw_url.strip_prefix("https://")?;
    let host = extract_host(raw_url);
    if host_matches(&host, "music.126.net") {
        Some(format!("http://{rest}"))
    } else {
        None
    }
}

async fn send_audio_attempt(
    client: &reqwest::Client,
    url: &str,
    referer: Option<&str>,
    is_local: bool,
) -> Result<reqwest::Response, reqwest::Error> {
    let mut req = client
        .get(url)
        .header(reqwest::header::ACCEPT, "*/*")
        .header(reqwest::header::ACCEPT_LANGUAGE, "zh-CN,zh;q=0.9");
    if let Some(ref_val) = referer {
        req = req.header(reqwest::header::REFERER, ref_val);
    }
    if is_local {
        let token = crate::sidecar::current_sidecar_token();
        if !token.is_empty() {
            req = req.header("X-Melo-Token", token);
        }
    }
    req.send().await
}

async fn fetch_audio_response(
    url: &str,
    dl_state: &ProgressiveState,
) -> Result<reqwest::Response, String> {
    let host = extract_host(url);
    let is_local = is_local_gateway_url(url);
    let prefer_direct = is_local || is_cn_or_local_direct_host(&host);
    let primary = if prefer_direct {
        direct_http_client()
    } else {
        proxied_http_client()
    };
    let secondary = if is_local {
        None
    } else if prefer_direct {
        Some(proxied_http_client())
    } else {
        Some(direct_http_client())
    };
    let inferred_ref = infer_referer_for_url(url);
    let http_alt = netease_http_fallback_url(url);

    let mut attempts: Vec<(&reqwest::Client, &str, Option<&str>)> = Vec::with_capacity(6);
    attempts.push((primary, url, inferred_ref));
    if inferred_ref.is_some() {
        attempts.push((primary, url, None));
    }
    if let Some(ref alt_url) = http_alt {
        attempts.push((primary, alt_url.as_str(), inferred_ref));
        if inferred_ref.is_some() {
            attempts.push((primary, alt_url.as_str(), None));
        }
    }
    if let Some(sec) = secondary {
        attempts.push((sec, url, inferred_ref));
        if let Some(ref alt_url) = http_alt {
            attempts.push((sec, alt_url.as_str(), None));
        }
    }

    let mut last_err = String::new();
    for (idx, (client, target_url, referer)) in attempts.into_iter().enumerate() {
        if dl_state.is_cancelled() {
            return Err("已取消旧曲目加载".to_string());
        }
        match send_audio_attempt(client, target_url, referer, is_local).await {
            Ok(resp) if resp.status().is_success() => return Ok(resp),
            Ok(resp) => {
                let status = resp.status();
                let host_label = extract_host(target_url);
                last_err = if host_label.is_empty() {
                    format!("音频流返回 HTTP {status}")
                } else {
                    format!("音频流返回 HTTP {status} ({host_label})")
                };
                // Retry on 403/400/5xx or when switching URL/proxy may recover
                let retryable = status == reqwest::StatusCode::FORBIDDEN
                    || status == reqwest::StatusCode::BAD_REQUEST
                    || status.is_server_error();
                if !retryable && idx > 0 {
                    break;
                }
            }
            Err(e) => {
                last_err = format!("音频拉取失败: {e}");
            }
        }
    }
    Err(last_err)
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
            let resp = match fetch_audio_response(&url, &dl_state).await {
                Ok(r) => r,
                Err(msg) => {
                    mark_dl_error(&dl_state, msg);
                    return;
                }
            };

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

    #[test]
    fn detects_direct_cn_hosts_and_infers_referer() {
        assert!(is_cn_or_local_direct_host("127.0.0.1"));
        assert!(is_cn_or_local_direct_host("m801.music.126.net"));
        assert!(is_cn_or_local_direct_host("isure.stream.qqmusic.qq.com"));
        assert!(!is_cn_or_local_direct_host("cdn.example.org"));

        assert_eq!(
            infer_referer_for_url("https://m801.music.126.net/a/b.flac?vuutv=1"),
            Some("https://music.163.com/")
        );
        assert_eq!(
            infer_referer_for_url("https://isure.stream.qqmusic.qq.com/test.m4a"),
            Some("https://y.qq.com/")
        );
        assert_eq!(
            infer_referer_for_url("https://upos-sz.bilivideo.com/x.m4s"),
            Some("https://www.bilibili.com/")
        );
        assert_eq!(infer_referer_for_url("https://cdn.example.org/song.mp3"), None);
    }
}
