use crate::security;
use crate::server::paths::MeloPaths;
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha1::{Digest, Sha1};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::AsyncWriteExt;

const DEFAULT_MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GB
const MIN_PRUNE_BUDGET_BYTES: u64 = 128 * 1024 * 1024; // 128 MB
const MAX_SINGLE_AUDIO_CACHE_BYTES: u64 = 120 * 1024 * 1024; // 120 MB
const MIN_VALID_AUDIO_BYTES: u64 = 8192;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheConfig {
    pub max_bytes: u64,
    pub audio_cache_enabled: bool,
}

impl Default for CacheConfig {
    fn default() -> Self {
        Self {
            max_bytes: DEFAULT_MAX_BYTES,
            audio_cache_enabled: true,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    pub bytes: u64,
    pub files: u64,
}

#[derive(Clone)]
pub struct AudioCacheService {
    pub paths: MeloPaths,
    active_downloads: Arc<Mutex<HashSet<String>>>,
}

impl AudioCacheService {
    pub fn new(paths: MeloPaths) -> Self {
        Self {
            paths,
            active_downloads: Arc::new(Mutex::new(HashSet::new())),
        }
    }

    pub fn cache_hash(cache_key: &str) -> String {
        let mut hasher = Sha1::new();
        hasher.update(cache_key.as_bytes());
        hex::encode(hasher.finalize())
    }

    pub fn audio_file_for_key(&self, cache_key: &str) -> PathBuf {
        self.paths
            .audio_cache_dir
            .join(format!("{}.audio", Self::cache_hash(cache_key)))
    }

    pub fn meta_file_for_key(&self, cache_key: &str) -> PathBuf {
        self.paths
            .audio_cache_dir
            .join(format!("{}.json", Self::cache_hash(cache_key)))
    }

    pub fn part_file_for_key(&self, cache_key: &str) -> PathBuf {
        self.paths
            .audio_cache_dir
            .join(format!("{}.part", Self::cache_hash(cache_key)))
    }

    pub fn read_config(&self) -> CacheConfig {
        let Ok(raw) = fs::read_to_string(&self.paths.cache_config_path) else {
            return CacheConfig::default();
        };
        let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
            return CacheConfig::default();
        };
        let max_bytes = val
            .get("maxBytes")
            .and_then(|v| v.as_u64())
            .unwrap_or(DEFAULT_MAX_BYTES);
        let enabled = val
            .get("audioCacheEnabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(true);
        CacheConfig {
            max_bytes,
            audio_cache_enabled: enabled,
        }
    }

    pub fn write_config(&self, cfg: CacheConfig) -> Result<CacheConfig, String> {
        fs::create_dir_all(&self.paths.data_dir).map_err(|e| e.to_string())?;
        let text = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
        let tmp = self.paths.cache_config_path.with_extension("json.tmp");
        fs::write(&tmp, text).map_err(|e| e.to_string())?;
        fs::rename(&tmp, &self.paths.cache_config_path).map_err(|e| e.to_string())?;
        Ok(cfg)
    }

    pub fn stats(&self) -> CacheStats {
        let mut bytes: u64 = 0;
        let mut files: u64 = 0;
        if let Ok(entries) = fs::read_dir(&self.paths.audio_cache_dir) {
            for ent in entries.flatten() {
                let p = ent.path();
                if p.extension().and_then(|e| e.to_str()) != Some("audio") {
                    continue;
                }
                if let Ok(meta) = fs::metadata(&p) {
                    if meta.is_file() {
                        bytes += meta.len();
                        files += 1;
                    }
                }
            }
        }
        CacheStats { bytes, files }
    }

    pub fn has_cached(&self, cache_key: &str) -> bool {
        let key = cache_key.trim();
        if key.is_empty() {
            return false;
        }
        self.audio_file_for_key(key).is_file()
    }

    pub fn cached_content_type(&self, cache_key: &str) -> String {
        let meta_path = self.meta_file_for_key(cache_key);
        if let Ok(raw) = fs::read_to_string(meta_path) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(ct) = val.get("contentType").and_then(|v| v.as_str()) {
                    if !ct.trim().is_empty() {
                        return ct.to_string();
                    }
                }
            }
        }
        "audio/mpeg".to_string()
    }

    pub fn prune(&self, max_bytes_override: Option<u64>) {
        let cfg = self.read_config();
        let limit = max_bytes_override.unwrap_or(cfg.max_bytes);
        if limit == 0 || !self.paths.audio_cache_dir.exists() {
            return;
        }
        let budget = ((limit as f64) * 0.7) as u64;
        let audio_limit = budget.max(MIN_PRUNE_BUDGET_BYTES);

        let Ok(entries) = fs::read_dir(&self.paths.audio_cache_dir) else {
            return;
        };
        let mut items: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
        let mut total: u64 = 0;

        for ent in entries.flatten() {
            let p = ent.path();
            if p.extension().and_then(|e| e.to_str()) != Some("audio") {
                continue;
            }
            if let Ok(meta) = fs::metadata(&p) {
                if meta.is_file() {
                    let mtime = meta.modified().unwrap_or(UNIX_EPOCH);
                    total += meta.len();
                    items.push((p, meta.len(), mtime));
                }
            }
        }

        if total <= audio_limit {
            return;
        }
        items.sort_by_key(|(_, _, mtime)| *mtime);
        for (audio_path, size, _) in items {
            if total <= audio_limit {
                break;
            }
            if fs::remove_file(&audio_path).is_ok() {
                let meta_path = audio_path.with_extension("json");
                let _ = fs::remove_file(meta_path);
                total = total.saturating_sub(size);
            }
        }
    }

    fn try_claim_download(&self, cache_key: &str) -> bool {
        self.active_downloads
            .lock()
            .map(|mut g| g.insert(cache_key.to_string()))
            .unwrap_or(false)
    }

    fn release_download(&self, cache_key: &str) {
        if let Ok(mut g) = self.active_downloads.lock() {
            g.remove(cache_key);
        }
    }

    /// Download and atomically commit an audio cache entry.
    /// Returns `Ok(true)` if cached (newly or already), `Err` if download/validation fails.
    pub async fn fetch_and_store(
        &self,
        cache_key: &str,
        url: &str,
        timeout: Duration,
    ) -> Result<bool, String> {
        let key = cache_key.trim();
        let trimmed_url = url.trim();
        if key.is_empty()
            || (!trimmed_url.starts_with("http://") && !trimmed_url.starts_with("https://"))
        {
            return Err("Invalid cacheKey or URL".to_string());
        }

        let cfg = self.read_config();
        if !cfg.audio_cache_enabled {
            return Err("Audio cache is disabled".to_string());
        }

        let audio_file = self.audio_file_for_key(key);
        if audio_file.is_file() {
            return Ok(true);
        }

        // Deduplicate concurrent downloads for the same cacheKey
        if !self.try_claim_download(key) {
            return Ok(false);
        }

        let result = self.do_download(key, trimmed_url, &audio_file, timeout).await;
        self.release_download(key);
        result
    }

    async fn do_download(
        &self,
        cache_key: &str,
        url: &str,
        audio_file: &Path,
        timeout: Duration,
    ) -> Result<bool, String> {
        fs::create_dir_all(&self.paths.audio_cache_dir).map_err(|e| e.to_string())?;
        let part_file = self.part_file_for_key(cache_key);
        let meta_file = self.meta_file_for_key(cache_key);

        let normalized_url = crate::audio_engine::source::normalize_netease_cdn_url(url);
        let mut resp =
            security::safe_get_following_redirects(&normalized_url, false, timeout).await?;
        if !resp.status().is_success() {
            return Err(format!("Upstream returned HTTP {}", resp.status()));
        }

        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("audio/mpeg")
            .to_string();
        let content_len = resp.content_length().unwrap_or(0);
        if content_len > MAX_SINGLE_AUDIO_CACHE_BYTES {
            return Err("Audio stream exceeds 120 MB cache limit".to_string());
        }

        let mut file = tokio::fs::File::create(&part_file)
            .await
            .map_err(|e| e.to_string())?;
        let mut written: u64 = 0;

        let write_res: Result<(), String> = async {
            while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
                written += chunk.len() as u64;
                if written > MAX_SINGLE_AUDIO_CACHE_BYTES {
                    return Err("Audio stream exceeds 120 MB cache limit".to_string());
                }
                file.write_all(&chunk).await.map_err(|e| e.to_string())?;
            }
            file.flush().await.map_err(|e| e.to_string())?;
            Ok(())
        }
        .await;
        drop(file);

        if let Err(err) = write_res {
            let _ = tokio::fs::remove_file(&part_file).await;
            return Err(err);
        }

        if written < MIN_VALID_AUDIO_BYTES
            || (content_len > 0 && (written as f64) < (content_len as f64) * 0.98)
        {
            let _ = tokio::fs::remove_file(&part_file).await;
            return Err("Downloaded audio incomplete or too small".to_string());
        }

        fs::rename(&part_file, audio_file).map_err(|e| e.to_string())?;
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let meta = json!({
            "contentType": content_type,
            "size": written,
            "key": cache_key,
            "cachedAt": now_ms,
        });
        let _ = fs::write(&meta_file, meta.to_string());
        self.prune(None);
        Ok(true)
    }

    pub fn spawn_background_cache(&self, cache_key: String, url: String) {
        if cache_key.trim().is_empty() || self.has_cached(&cache_key) {
            return;
        }
        let svc = self.clone();
        tokio::spawn(async move {
            let _ = svc
                .fetch_and_store(&cache_key, &url, Duration::from_secs(90))
                .await;
        });
    }
}

pub async fn stats_handler(State(cache): State<AudioCacheService>) -> impl IntoResponse {
    let cfg = cache.read_config();
    let st = cache.stats();
    Json(json!({
        "ok": true,
        "maxBytes": cfg.max_bytes,
        "audioCacheEnabled": cfg.audio_cache_enabled,
        "audioBytes": st.bytes,
        "audioFiles": st.files,
        "audioCacheDir": cache.paths.audio_cache_dir.to_string_lossy(),
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateConfigReq {
    pub max_bytes: Option<u64>,
    pub audio_cache_enabled: Option<bool>,
}

pub async fn config_handler(
    State(cache): State<AudioCacheService>,
    Json(body): Json<UpdateConfigReq>,
) -> Response {
    let cur = cache.read_config();
    let next_cfg = CacheConfig {
        max_bytes: body.max_bytes.unwrap_or(cur.max_bytes),
        audio_cache_enabled: body.audio_cache_enabled.unwrap_or(cur.audio_cache_enabled),
    };
    match cache.write_config(next_cfg.clone()) {
        Ok(_) => {
            cache.prune(Some(next_cfg.max_bytes));
            let st = cache.stats();
            Json(json!({
                "ok": true,
                "maxBytes": next_cfg.max_bytes,
                "audioCacheEnabled": next_cfg.audio_cache_enabled,
                "audioBytes": st.bytes,
                "audioFiles": st.files,
            }))
            .into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": e })),
        )
            .into_response(),
    }
}

pub async fn clear_handler(State(cache): State<AudioCacheService>) -> Response {
    let dir = &cache.paths.audio_cache_dir;
    if dir.exists() {
        if let Err(e) = fs::remove_dir_all(dir) {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "ok": false, "error": e.to_string() })),
            )
                .into_response();
        }
    }
    if let Err(e) = fs::create_dir_all(dir) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": e.to_string() })),
        )
            .into_response();
    }
    Json(json!({ "ok": true })).into_response()
}

#[derive(Debug, Deserialize)]
pub struct HasQuery {
    pub key: Option<String>,
}

pub async fn has_handler(
    State(cache): State<AudioCacheService>,
    Query(q): Query<HasQuery>,
) -> impl IntoResponse {
    let cached = q
        .key
        .as_deref()
        .map(|k| cache.has_cached(k))
        .unwrap_or(false);
    Json(json!({ "cached": cached }))
}

#[derive(Debug, Deserialize)]
pub struct CheckReq {
    pub keys: Option<Vec<String>>,
}

pub async fn check_handler(
    State(cache): State<AudioCacheService>,
    Json(body): Json<CheckReq>,
) -> impl IntoResponse {
    let cached_keys: Vec<String> = body
        .keys
        .unwrap_or_default()
        .into_iter()
        .take(500)
        .filter(|k| cache.has_cached(k))
        .collect();
    Json(json!({ "ok": true, "cachedKeys": cached_keys }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrefetchReq {
    pub cache_key: Option<String>,
    pub url: Option<String>,
}

/// Truthful prefetch: only returns `{ ok: true, cached: true }` once the audio is actually
/// verified & committed to disk (fixes legacy issue where failed prefetch counted as success).
pub async fn prefetch_handler(
    State(cache): State<AudioCacheService>,
    Json(body): Json<PrefetchReq>,
) -> Response {
    let key = body.cache_key.unwrap_or_default().trim().to_string();
    let url = body.url.unwrap_or_default().trim().to_string();
    if key.is_empty() || (!url.starts_with("http://") && !url.starts_with("https://")) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "cached": false, "error": "Invalid cacheKey or URL" })),
        )
            .into_response();
    }
    if cache.has_cached(&key) {
        return Json(json!({ "ok": true, "cached": true })).into_response();
    }
    match cache
        .fetch_and_store(&key, &url, Duration::from_secs(45))
        .await
    {
        Ok(true) => Json(json!({ "ok": true, "cached": true })).into_response(),
        Ok(false) => Json(json!({ "ok": true, "cached": false, "inProgress": true })).into_response(),
        Err(err) => {
            let status = if err.contains("安全限制") || err.contains("内网") || err.contains("回环")
            {
                StatusCode::FORBIDDEN
            } else {
                StatusCode::BAD_GATEWAY
            };
            (
                status,
                Json(json!({ "ok": false, "cached": false, "error": err })),
            )
                .into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_cache(label: &str) -> AudioCacheService {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("melo-cache-test-{label}-{nanos}"));
        let paths = MeloPaths::from_root(root);
        paths.init_and_migrate(&[]);
        AudioCacheService::new(paths)
    }

    #[test]
    fn stats_has_config_and_clear_work_cleanly() {
        let svc = temp_cache("basic");
        assert!(!svc.has_cached("song:1"));

        let audio_path = svc.audio_file_for_key("song:1");
        fs::write(&audio_path, vec![0u8; 16384]).unwrap();
        assert!(svc.has_cached("song:1"));
        assert_eq!(svc.stats().files, 1);
        assert_eq!(svc.stats().bytes, 16384);

        let updated = svc
            .write_config(CacheConfig {
                max_bytes: 512 * 1024 * 1024,
                audio_cache_enabled: false,
            })
            .unwrap();
        assert!(!updated.audio_cache_enabled);
        assert_eq!(svc.read_config().max_bytes, 512 * 1024 * 1024);

        let _ = fs::remove_dir_all(&svc.paths.data_dir);
    }

    #[tokio::test]
    async fn prefetch_blocks_private_ip_instead_of_reporting_false_success() {
        let svc = temp_cache("ssrf");
        let res = svc
            .fetch_and_store("song:bad", "http://127.0.0.1:9/secret.mp3", Duration::from_secs(5))
            .await;
        assert!(res.is_err());
        assert!(!svc.has_cached("song:bad"));
        let _ = fs::remove_dir_all(&svc.paths.data_dir);
    }
}
