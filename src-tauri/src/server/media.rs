use crate::security;
use crate::server::cache::AudioCacheService;
use axum::{
    body::Body,
    extract::{Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use futures_util::TryStreamExt;
use serde::Deserialize;
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

const COVER_HOST_ALLOWLIST: &[&str] = &[
    "music.126.net",
    "126.net",
    "gtimg.cn",
    "qpic.cn",
    "y.qq.com",
    "mzstatic.com",
    "kugou.com",
    "kuwo.cn",
    "migu.cn",
    "hdslb.com",
    "bilivideo.com",
    "scdn.co",
    "dzcdn.net",
    "last.fm",
    "fastly.net",
    "coverartarchive.org",
    "archive.org",
    "googleusercontent.com",
    "ggpht.com",
    "ytimg.com",
];

const COVER_CACHE_MAX_ENTRIES: usize = 60;
const COVER_CACHE_MAX_BYTES: usize = 18 * 1024 * 1024;
const COVER_CACHE_MAX_SINGLE_BYTES: usize = 4 * 1024 * 1024;
const COVER_CACHE_TTL: Duration = Duration::from_secs(15 * 60);

#[derive(Clone)]
struct CachedCover {
    bytes: Vec<u8>,
    content_type: String,
    expires_at: Instant,
    last_used: Instant,
}

#[derive(Default)]
struct CoverMemoryCache {
    entries: HashMap<String, CachedCover>,
    total_bytes: usize,
}

impl CoverMemoryCache {
    fn get(&mut self, url: &str) -> Option<(Vec<u8>, String)> {
        let now = Instant::now();
        if let Some(entry) = self.entries.get_mut(url) {
            if entry.expires_at <= now {
                let removed = self.entries.remove(url);
                if let Some(r) = removed {
                    self.total_bytes = self.total_bytes.saturating_sub(r.bytes.len());
                }
                return None;
            }
            entry.last_used = now;
            return Some((entry.bytes.clone(), entry.content_type.clone()));
        }
        None
    }

    fn insert(&mut self, url: String, bytes: Vec<u8>, content_type: String) {
        if bytes.is_empty() || bytes.len() > COVER_CACHE_MAX_SINGLE_BYTES {
            return;
        }
        if let Some(prev) = self.entries.remove(&url) {
            self.total_bytes = self.total_bytes.saturating_sub(prev.bytes.len());
        }
        while !self.entries.is_empty()
            && (self.entries.len() >= COVER_CACHE_MAX_ENTRIES
                || self.total_bytes + bytes.len() > COVER_CACHE_MAX_BYTES)
        {
            let oldest_key = self
                .entries
                .iter()
                .min_by_key(|(_, v)| v.last_used)
                .map(|(k, _)| k.clone());
            let Some(k) = oldest_key else { break };
            if let Some(r) = self.entries.remove(&k) {
                self.total_bytes = self.total_bytes.saturating_sub(r.bytes.len());
            }
        }
        let now = Instant::now();
        self.total_bytes += bytes.len();
        self.entries.insert(
            url,
            CachedCover {
                bytes,
                content_type,
                expires_at: now + COVER_CACHE_TTL,
                last_used: now,
            },
        );
    }
}

#[derive(Clone)]
pub struct MediaService {
    allowed_local_dirs: Arc<RwLock<HashSet<PathBuf>>>,
    cover_cache: Arc<Mutex<CoverMemoryCache>>,
    audio_cache: AudioCacheService,
}

impl MediaService {
    pub fn new(audio_cache: AudioCacheService) -> Self {
        Self {
            allowed_local_dirs: Arc::new(RwLock::new(HashSet::new())),
            cover_cache: Arc::new(Mutex::new(CoverMemoryCache::default())),
            audio_cache,
        }
    }

    pub fn is_allowed_cover_host(raw_url: &str) -> bool {
        let Ok(parsed) = url::Url::parse(raw_url) else {
            return false;
        };
        if !matches!(parsed.scheme(), "http" | "https") {
            return false;
        }
        let Some(host) = parsed.host_str() else {
            return false;
        };
        let clean = host.trim_end_matches('.').to_ascii_lowercase();
        if clean.is_empty() || clean.parse::<std::net::IpAddr>().is_ok() {
            return false;
        }
        COVER_HOST_ALLOWLIST
            .iter()
            .any(|allowed| clean == *allowed || clean.ends_with(&format!(".{allowed}")))
    }

    fn audio_mime_for_path(path: &Path) -> Option<&'static str> {
        let ext = path.extension()?.to_str()?.to_ascii_lowercase();
        audio_mime_for_ext(&ext)
    }

    pub fn infer_audio_mime_from_url(raw_url: &str) -> Option<&'static str> {
        let parsed = url::Url::parse(raw_url).ok()?;
        let path = parsed.path();
        let ext = Path::new(path).extension()?.to_str()?.to_ascii_lowercase();
        audio_mime_for_ext(&ext)
    }

    fn parse_byte_range(header_val: &str, total: u64) -> Option<(u64, u64)> {
        let trimmed = header_val.trim();
        let rest = trimmed.strip_prefix("bytes=")?;
        let (start_s, end_s) = rest.split_once('-')?;
        if start_s.is_empty() && end_s.is_empty() {
            return None;
        }
        if start_s.is_empty() {
            let suffix = end_s.parse::<u64>().ok()?;
            if suffix == 0 {
                return None;
            }
            let start = total.saturating_sub(suffix);
            return Some((start, total.saturating_sub(1)));
        }
        let start = start_s.parse::<u64>().ok()?;
        let end = if end_s.is_empty() {
            total.saturating_sub(1)
        } else {
            end_s.parse::<u64>().ok()?
        };
        if start >= total || end >= total || start > end {
            return None;
        }
        Some((start, end))
    }

    pub(crate) async fn stream_file_with_range(
        path: &Path,
        content_type: &str,
        req_headers: &HeaderMap,
    ) -> Response {
        let Ok(meta) = tokio::fs::metadata(path).await else {
            return StatusCode::NOT_FOUND.into_response();
        };
        if !meta.is_file() || meta.len() == 0 {
            return StatusCode::NOT_FOUND.into_response();
        }
        let total = meta.len();

        let Ok(mut file) = tokio::fs::File::open(path).await else {
            return StatusCode::NOT_FOUND.into_response();
        };

        let range_header = req_headers
            .get(header::RANGE)
            .and_then(|v| v.to_str().ok());

        let (status, start, end) = if let Some(rh) = range_header {
            match Self::parse_byte_range(rh, total) {
                Some((s, e)) => (StatusCode::PARTIAL_CONTENT, s, e),
                None => {
                    let mut resp = StatusCode::RANGE_NOT_SATISFIABLE.into_response();
                    if let Ok(hv) = HeaderValue::from_str(&format!("bytes */{total}")) {
                        resp.headers_mut().insert(header::CONTENT_RANGE, hv);
                    }
                    return resp;
                }
            }
        } else {
            (StatusCode::OK, 0, total - 1)
        };

        let chunk_len = end - start + 1;
        if start > 0 && file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }

        let limited = file.take(chunk_len);
        let stream = ReaderStream::with_capacity(limited, 64 * 1024);
        let mut resp = Response::new(Body::from_stream(stream));
        *resp.status_mut() = status;
        let headers = resp.headers_mut();
        headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
        if let Ok(hv) = HeaderValue::from_str(content_type) {
            headers.insert(header::CONTENT_TYPE, hv);
        }
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        if let Ok(hv) = HeaderValue::from_str(&chunk_len.to_string()) {
            headers.insert(header::CONTENT_LENGTH, hv);
        }
        if status == StatusCode::PARTIAL_CONTENT {
            if let Ok(hv) = HeaderValue::from_str(&format!("bytes {start}-{end}/{total}")) {
                headers.insert(header::CONTENT_RANGE, hv);
            }
        }
        resp
    }
}

#[derive(Debug, Deserialize)]
pub struct LocalDirsReq {
    pub dirs: Option<Vec<String>>,
    pub replace: Option<bool>,
}

pub async fn local_dirs_handler(
    State(media): State<MediaService>,
    Json(body): Json<LocalDirsReq>,
) -> impl IntoResponse {
    let mut set = media
        .allowed_local_dirs
        .write()
        .unwrap_or_else(|e| e.into_inner());
    if body.replace.unwrap_or(false) {
        set.clear();
    }
    for raw in body.dirs.unwrap_or_default().into_iter().take(64) {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(canon) = std::fs::canonicalize(trimmed) {
            if canon.is_dir() {
                set.insert(canon);
            }
        }
    }
    Json(json!({ "ok": true, "count": set.len() }))
}

#[derive(Debug, Deserialize)]
pub struct LocalAudioQuery {
    pub path: Option<String>,
}

pub async fn local_audio_handler(
    State(media): State<MediaService>,
    Query(q): Query<LocalAudioQuery>,
    headers: HeaderMap,
) -> Response {
    let raw = q.path.unwrap_or_default().trim().to_string();
    if raw.is_empty() {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let p = Path::new(&raw);
    let Some(mime) = MediaService::audio_mime_for_path(p) else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let Ok(canon) = std::fs::canonicalize(p) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let allowed = media
        .allowed_local_dirs
        .read()
        .map(|dirs| dirs.iter().any(|base| canon != *base && canon.starts_with(base)))
        .unwrap_or(false);
    if !allowed {
        return StatusCode::FORBIDDEN.into_response();
    }
    MediaService::stream_file_with_range(&canon, mime, &headers).await
}

#[derive(Debug, Deserialize)]
pub struct CoverProxyQuery {
    pub url: Option<String>,
}

pub async fn cover_proxy_handler(
    State(media): State<MediaService>,
    Query(q): Query<CoverProxyQuery>,
) -> Response {
    let url = q.url.unwrap_or_default().trim().to_string();
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return StatusCode::BAD_REQUEST.into_response();
    }
    if !MediaService::is_allowed_cover_host(&url) {
        return StatusCode::FORBIDDEN.into_response();
    }

    if let Ok(mut cache) = media.cover_cache.lock() {
        if let Some((bytes, ct)) = cache.get(&url) {
            return build_cover_response(bytes, &ct);
        }
    }

    match security::safe_fetch_cover_image(&url).await {
        Ok(bytes) => {
            let ct = security::sniff_image_mime(&bytes)
                .unwrap_or("image/jpeg")
                .to_string();
            if let Ok(mut cache) = media.cover_cache.lock() {
                cache.insert(url, bytes.clone(), ct.clone());
            }
            build_cover_response(bytes, &ct)
        }
        Err(err) => {
            if err.contains("安全限制") || err.contains("内网") || err.contains("回环") {
                StatusCode::FORBIDDEN.into_response()
            } else {
                StatusCode::BAD_GATEWAY.into_response()
            }
        }
    }
}

fn build_cover_response(bytes: Vec<u8>, content_type: &str) -> Response {
    let mut resp = Response::new(Body::from(bytes));
    *resp.status_mut() = StatusCode::OK;
    if let Ok(hv) = HeaderValue::from_str(content_type) {
        resp.headers_mut().insert(header::CONTENT_TYPE, hv);
    }
    resp.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=3600"),
    );
    resp
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioProxyQuery {
    pub url: Option<String>,
    pub cache_key: Option<String>,
}

pub async fn audio_proxy_handler(
    State(media): State<MediaService>,
    Query(q): Query<AudioProxyQuery>,
    headers: HeaderMap,
) -> Response {
    let cache_key = q.cache_key.unwrap_or_default().trim().to_string();
    if !cache_key.is_empty() && media.audio_cache.has_cached(&cache_key) {
        let audio_file = media.audio_cache.audio_file_for_key(&cache_key);
        let ct = media.audio_cache.cached_content_type(&cache_key);
        return MediaService::stream_file_with_range(&audio_file, &ct, &headers).await;
    }

    let url = q.url.unwrap_or_default().trim().to_string();
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let url = crate::audio_engine::source::normalize_netease_cdn_url(&url);

    if !cache_key.is_empty() {
        media
            .audio_cache
            .spawn_background_cache(cache_key.clone(), url.clone());
    }

    let mut extra = reqwest::header::HeaderMap::new();
    if let Some(range) = headers.get(header::RANGE) {
        extra.insert(reqwest::header::RANGE, range.clone());
    }

    let resp = match security::safe_get_following_redirects_with_headers(
        &url,
        false,
        Duration::from_secs(25),
        Some(&extra),
    )
    .await
    {
        Ok(r) => r,
        Err(err) => {
            if let Some(rest) = url.strip_prefix("https://") {
                if rest.contains(".music.126.net/") || rest.starts_with("music.126.net/") {
                    let http_url = format!("http://{rest}");
                    if let Ok(r2) = security::safe_get_following_redirects_with_headers(
                        &http_url,
                        false,
                        Duration::from_secs(25),
                        Some(&extra),
                    )
                    .await
                    {
                        r2
                    } else {
                        if err.contains("安全限制") || err.contains("内网") || err.contains("回环") {
                            return StatusCode::FORBIDDEN.into_response();
                        }
                        return StatusCode::BAD_GATEWAY.into_response();
                    }
                } else {
                    if err.contains("安全限制") || err.contains("内网") || err.contains("回环") {
                        return StatusCode::FORBIDDEN.into_response();
                    }
                    return StatusCode::BAD_GATEWAY.into_response();
                }
            } else {
                if err.contains("安全限制") || err.contains("内网") || err.contains("回环") {
                    return StatusCode::FORBIDDEN.into_response();
                }
                return StatusCode::BAD_GATEWAY.into_response();
            }
        }
    };

    let status = resp.status();
    let mut out_headers = HeaderMap::new();
    for h in [
        header::CONTENT_TYPE,
        header::CONTENT_LENGTH,
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
    ] {
        if let Some(v) = resp.headers().get(&h) {
            out_headers.insert(h, v.clone());
        }
    }
    let needs_mime_fix = out_headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| {
            let low = s.trim().to_ascii_lowercase();
            low.is_empty() || low.starts_with("application/octet-stream")
        })
        .unwrap_or(true);
    if needs_mime_fix {
        let inferred = MediaService::infer_audio_mime_from_url(&url).unwrap_or("audio/mpeg");
        if let Ok(hv) = HeaderValue::from_str(inferred) {
            out_headers.insert(header::CONTENT_TYPE, hv);
        }
    }
    let stream = resp
        .bytes_stream()
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e));
    let mut out = Response::new(Body::from_stream(stream));
    *out.status_mut() = status;
    *out.headers_mut() = out_headers;
    out
}

fn audio_mime_for_ext(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "m4a" | "mp4" | "alac" => "audio/mp4",
        "aac" => "audio/aac",
        "ogg" => "audio/ogg",
        "opus" => "audio/opus",
        "wma" => "audio/x-ms-wma",
        "aiff" => "audio/aiff",
        "wv" => "audio/wavpack",
        "ape" => "audio/ape",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_cover_cdn_allowlist_and_byte_ranges() {
        assert!(MediaService::is_allowed_cover_host("https://p1.music.126.net/a.jpg"));
        assert!(MediaService::is_allowed_cover_host("https://y.gtimg.cn/a.jpg"));
        assert!(!MediaService::is_allowed_cover_host("http://127.0.0.1/a.jpg"));
        assert!(!MediaService::is_allowed_cover_host("https://evil.example/a.jpg"));

        assert_eq!(MediaService::parse_byte_range("bytes=0-3", 16), Some((0, 3)));
        assert_eq!(MediaService::parse_byte_range("bytes=10-", 16), Some((10, 15)));
        assert_eq!(MediaService::parse_byte_range("bytes=-4", 16), Some((12, 15)));
        assert_eq!(MediaService::parse_byte_range("bytes=20-25", 16), None);
        assert_eq!(MediaService::parse_byte_range("bytes=5-2", 16), None);
    }

    #[test]
    fn infers_audio_mime_from_urls_with_query_params() {
        assert_eq!(
            MediaService::infer_audio_mime_from_url("https://m801.music.126.net/abc/test.flac?vuutv=123"),
            Some("audio/flac")
        );
        assert_eq!(
            MediaService::infer_audio_mime_from_url("https://example.com/path/song.m4a?token=xyz"),
            Some("audio/mp4")
        );
        assert_eq!(
            MediaService::infer_audio_mime_from_url("https://example.com/path/song.mp3?a=1&b=2"),
            Some("audio/mpeg")
        );
        assert_eq!(
            MediaService::infer_audio_mime_from_url("https://example.com/path/noext?a=1"),
            None
        );
    }
}
