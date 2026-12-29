use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, Cursor, Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use stream_download::http::reqwest as sd_reqwest;
use stream_download::http::HttpStream;
use stream_download::storage::temp::TempStorageProvider;
use stream_download::{Settings, StreamDownload};
use symphonia::core::io::MediaSource;
use symphonia::core::probe::Hint;

const MAX_RAM_PRELOAD_BYTES: u64 = 160 * 1024 * 1024;
const STREAM_PREFETCH_BYTES: u64 = 128 * 1024;
const STREAM_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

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
    #[serde(default)]
    pub replay_gain_db: Option<f32>,
}

fn build_sd_client(no_proxy: bool, referer: Option<&str>, local_token: Option<&str>) -> sd_reqwest::Client {
    let mut headers = sd_reqwest::header::HeaderMap::new();
    headers.insert(
        sd_reqwest::header::ACCEPT,
        sd_reqwest::header::HeaderValue::from_static("*/*"),
    );
    headers.insert(
        sd_reqwest::header::ACCEPT_LANGUAGE,
        sd_reqwest::header::HeaderValue::from_static("zh-CN,zh;q=0.9"),
    );
    if let Some(ref_val) = referer {
        if let Ok(hv) = sd_reqwest::header::HeaderValue::from_str(ref_val) {
            headers.insert(sd_reqwest::header::REFERER, hv);
        }
    }
    if let Some(tok) = local_token {
        if !tok.is_empty() {
            if let Ok(hv) = sd_reqwest::header::HeaderValue::from_str(tok) {
                headers.insert("X-Melo-Token", hv);
            }
        }
    }

    let mut builder = sd_reqwest::Client::builder()
        .user_agent(STREAM_USER_AGENT)
        .default_headers(headers)
        .pool_idle_timeout(Duration::from_secs(90))
        .pool_max_idle_per_host(8)
        .tcp_keepalive(Duration::from_secs(30))
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(30));
    if no_proxy {
        builder = builder.no_proxy();
    }
    builder.build().unwrap_or_else(|_| sd_reqwest::Client::new())
}

fn get_cached_sd_client(
    no_proxy: bool,
    referer: Option<&str>,
    is_local: bool,
) -> sd_reqwest::Client {
    static POOL: OnceLock<Mutex<HashMap<(bool, String, String), sd_reqwest::Client>>> =
        OnceLock::new();
    let tok = if is_local {
        crate::sidecar::current_sidecar_token()
    } else {
        String::new()
    };
    let ref_key = referer.unwrap_or("").to_string();
    let key = (no_proxy, ref_key, tok.clone());
    let pool = POOL.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(g) = pool.lock() {
        if let Some(c) = g.get(&key) {
            return c.clone();
        }
    }
    let client = build_sd_client(no_proxy, referer, if is_local { Some(&tok) } else { None });
    if let Ok(mut g) = pool.lock() {
        if g.len() > 24 {
            g.clear();
        }
        g.insert(key, client.clone());
    }
    client
}

pub fn extract_host(raw_url: &str) -> String {
    url::Url::parse(raw_url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.trim_end_matches('.').to_ascii_lowercase()))
        .unwrap_or_default()
}

fn host_matches(host: &str, domain: &str) -> bool {
    host == domain || host.ends_with(&format!(".{domain}"))
}

pub fn is_local_gateway_url(raw_url: &str) -> bool {
    raw_url.starts_with(&format!("http://127.0.0.1:{}/", crate::sidecar::GATEWAY_PORT))
        || raw_url.starts_with(&format!("http://localhost:{}/", crate::sidecar::GATEWAY_PORT))
}

pub fn is_cn_or_local_direct_host(host: &str) -> bool {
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
        "qpic.cn",
        "kugou.com",
        "kuwo.cn",
        "migu.cn",
        "bilivideo.com",
        "hdslb.com",
        "bilibili.com",
    ];
    CN_DOMAINS.iter().any(|d| host_matches(host, d))
}

pub fn infer_referer_for_url(raw_url: &str) -> Option<&'static str> {
    let host = extract_host(raw_url);
    if host_matches(&host, "music.126.net") || host_matches(&host, "163.com") {
        Some("https://music.163.com/")
    } else if host_matches(&host, "qq.com") || host_matches(&host, "gtimg.cn") {
        Some("https://y.qq.com/")
    } else if host_matches(&host, "bilivideo.com")
        || host_matches(&host, "hdslb.com")
        || host_matches(&host, "bilibili.com")
    {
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

pub fn netease_http_fallback_url(raw_url: &str) -> Option<String> {
    let rest = raw_url.strip_prefix("https://")?;
    let host = extract_host(raw_url);
    if host_matches(&host, "music.126.net") {
        Some(format!("http://{rest}"))
    } else {
        None
    }
}

pub fn normalize_netease_cdn_url(raw_url: &str) -> String {
    let Ok(mut parsed) = url::Url::parse(raw_url) else {
        return raw_url.to_string();
    };
    let host = parsed
        .host_str()
        .map(|h| h.trim_end_matches('.').to_ascii_lowercase())
        .unwrap_or_default();
    let replacement = match host.as_str() {
        "m704.music.126.net" => Some("m701.music.126.net"),
        "m804.music.126.net" => Some("m801.music.126.net"),
        _ => None,
    };
    if let Some(new_host) = replacement {
        if parsed.set_host(Some(new_host)).is_ok() {
            return parsed.to_string();
        }
    }
    raw_url.to_string()
}

pub fn netease_alternate_edge_urls(raw_url: &str) -> Vec<String> {
    let normalized = normalize_netease_cdn_url(raw_url);
    let Ok(mut parsed) = url::Url::parse(&normalized) else {
        return Vec::new();
    };
    let host = parsed
        .host_str()
        .map(|h| h.trim_end_matches('.').to_ascii_lowercase())
        .unwrap_or_default();
    let alt_host = match host.as_str() {
        "m801.music.126.net" => Some("m701.music.126.net"),
        "m701.music.126.net" => Some("m801.music.126.net"),
        _ => None,
    };
    if let Some(new_host) = alt_host {
        if parsed.set_host(Some(new_host)).is_ok() {
            return vec![parsed.to_string()];
        }
    }
    Vec::new()
}

fn summarize_stream_error(raw: &str) -> String {
    match raw.split_once(" for url (") {
        Some((head, _)) => head.trim().to_string(),
        None => raw.trim().to_string(),
    }
}

pub struct StreamDownloadMediaSource {
    inner: StreamDownload<TempStorageProvider>,
    external_cancel: Option<Arc<AtomicBool>>,
    content_len: Option<u64>,
}

impl StreamDownloadMediaSource {
    fn is_cancelled(&self) -> bool {
        self.external_cancel
            .as_ref()
            .map(|c| c.load(Ordering::Relaxed))
            .unwrap_or(false)
    }

    pub fn open_url_cancellable(
        url: String,
        external_cancel: Option<Arc<AtomicBool>>,
    ) -> Result<Self, String> {
        let primary_url = normalize_netease_cdn_url(&url);
        let host = extract_host(&primary_url);
        let is_local = is_local_gateway_url(&primary_url);
        let prefer_direct = is_local || is_cn_or_local_direct_host(&host);
        let inferred_ref = infer_referer_for_url(&primary_url);
        let http_alt = netease_http_fallback_url(&primary_url);
        let alt_edges = netease_alternate_edge_urls(&primary_url);

        let mut attempts: Vec<(bool, String, Option<&'static str>)> = Vec::with_capacity(10);
        let mut push_attempt = |no_proxy: bool, target_url: String, referer: Option<&'static str>| {
            if !attempts
                .iter()
                .any(|(np, u, r)| *np == no_proxy && u == &target_url && *r == referer)
            {
                attempts.push((no_proxy, target_url, referer));
            }
        };

        push_attempt(prefer_direct, primary_url.clone(), inferred_ref);
        if inferred_ref.is_some() {
            push_attempt(prefer_direct, primary_url.clone(), None);
        }
        if let Some(ref alt) = http_alt {
            push_attempt(prefer_direct, alt.clone(), inferred_ref);
            if inferred_ref.is_some() {
                push_attempt(prefer_direct, alt.clone(), None);
            }
        }
        for edge_url in alt_edges {
            push_attempt(prefer_direct, edge_url.clone(), inferred_ref);
            if let Some(edge_http) = netease_http_fallback_url(&edge_url) {
                push_attempt(prefer_direct, edge_http, inferred_ref);
            }
        }
        if !is_local {
            push_attempt(!prefer_direct, primary_url.clone(), inferred_ref);
        }

        let cancel_check = external_cancel.clone();
        let opened = tauri::async_runtime::block_on(async move {
            let mut last_err = String::new();
            for (no_proxy, target_url, referer) in attempts {
                if cancel_check
                    .as_ref()
                    .map(|c| c.load(Ordering::Relaxed))
                    .unwrap_or(false)
                {
                    return Err("已取消旧曲目加载".to_string());
                }
                let Ok(parsed_url) = target_url.parse::<sd_reqwest::Url>() else {
                    last_err = "无效的音频 URL".to_string();
                    continue;
                };
                let client = get_cached_sd_client(no_proxy, referer, is_local);
                match HttpStream::new(client, parsed_url).await {
                    Ok(stream) => {
                        let settings = Settings::default()
                            .prefetch_bytes(STREAM_PREFETCH_BYTES)
                            .cancel_on_drop(true);
                        match StreamDownload::from_stream(
                            stream,
                            TempStorageProvider::new(),
                            settings,
                        )
                        .await
                        {
                            Ok(reader) => {
                                let len = reader.content_length();
                                return Ok((reader, len));
                            }
                            Err(e) => {
                                let host_label = extract_host(&target_url);
                                let err_msg = summarize_stream_error(&e.to_string());
                                last_err = if host_label.is_empty() {
                                    format!("音频流初始化失败: {err_msg}")
                                } else {
                                    format!("音频流初始化失败 ({host_label}): {err_msg}")
                                };
                            }
                        }
                    }
                    Err(e) => {
                        let host_label = extract_host(&target_url);
                        let err_msg = summarize_stream_error(&e.to_string());
                        last_err = if host_label.is_empty() {
                            format!("音频流拉取失败: {err_msg}")
                        } else {
                            format!("音频流返回错误 ({host_label}): {err_msg}")
                        };
                    }
                }
            }
            Err(last_err)
        })?;

        // Disarm external_cancel once stream open + initial prefetch succeed so
        // switching to a new track never interrupts the currently playing deck's
        // Read::read and triggers a spurious EOF -> track-skip cascade.
        Ok(Self {
            inner: opened.0,
            external_cancel: None,
            content_len: opened.1,
        })
    }
}

impl Read for StreamDownloadMediaSource {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.is_cancelled() {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
        }
        self.inner.read(buf)
    }
}

impl Seek for StreamDownloadMediaSource {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        if self.is_cancelled() {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
        }
        self.inner.seek(pos)
    }
}

impl MediaSource for StreamDownloadMediaSource {
    fn is_seekable(&self) -> bool {
        true
    }

    fn byte_len(&self) -> Option<u64> {
        self.content_len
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
    open_media_source_cancellable(spec, None)
}

pub fn open_media_source_cancellable(
    spec: &AudioSourceSpec,
    cancel: Option<Arc<AtomicBool>>,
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
            let src =
                StreamDownloadMediaSource::open_url_cancellable(trimmed.to_string(), cancel)?;
            return Ok((Box::new(src), hint));
        }
    }

    Err("未提供有效的本地路径或播放地址".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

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

    #[test]
    fn hint_parses_extension_ignoring_query() {
        let _h = hint_from_path_or_url("https://m7.music.126.net/abc/song.flac?vuutv=xyz");
        assert_eq!(
            netease_http_fallback_url("https://m704.music.126.net/a.flac"),
            Some("http://m704.music.126.net/a.flac".to_string())
        );
        assert_eq!(netease_http_fallback_url("https://example.com/a.mp3"), None);
    }

    #[test]
    fn rewrites_restricted_netease_edges_and_provides_alternate() {
        assert_eq!(
            normalize_netease_cdn_url("http://m804.music.126.net/path/song.flac?vuutv=abc&authSecret=1"),
            "http://m801.music.126.net/path/song.flac?vuutv=abc&authSecret=1"
        );
        assert_eq!(
            normalize_netease_cdn_url("https://m704.music.126.net/path/song.flac?vuutv=abc"),
            "https://m701.music.126.net/path/song.flac?vuutv=abc"
        );
        assert_eq!(
            normalize_netease_cdn_url("https://m801.music.126.net/path/song.flac"),
            "https://m801.music.126.net/path/song.flac"
        );
        assert_eq!(
            normalize_netease_cdn_url("https://cdn.example.org/song.mp3"),
            "https://cdn.example.org/song.mp3"
        );

        assert_eq!(
            netease_alternate_edge_urls("https://m804.music.126.net/a.flac?k=1"),
            vec!["https://m701.music.126.net/a.flac?k=1".to_string()]
        );
        assert_eq!(
            netease_alternate_edge_urls("http://m701.music.126.net/a.flac?k=1"),
            vec!["http://m801.music.126.net/a.flac?k=1".to_string()]
        );
        assert!(netease_alternate_edge_urls("https://cdn.example.org/song.mp3").is_empty());
    }

    #[test]
    fn summarizes_stream_error_without_leaking_signed_url() {
        let raw = "Failed to get response: Failed to fetch: HTTP status client error (403 Forbidden) for url (http://m804.music.126.net/a.flac?vuutv=secret&authSecret=123)";
        assert_eq!(
            summarize_stream_error(raw),
            "Failed to get response: Failed to fetch: HTTP status client error (403 Forbidden)"
        );
        assert_eq!(summarize_stream_error("connection reset"), "connection reset");
    }
}
