use crate::server::lx::search::search_tx;
use crate::server::paths::MeloPaths;
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use md5::{Digest, Md5};
use serde::Deserialize;
use serde_json::{json, Value};
use sha1::Sha1;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const LYRICS_CACHE_MAX_FILES: usize = 800;
const LYRICS_CACHE_MAX_BYTES: usize = 512 * 1024;
const TTML_CACHE_MAX: usize = 300;
const TTML_HIT_TTL: Duration = Duration::from_secs(20 * 60);
const TTML_MISS_TTL: Duration = Duration::from_secs(60);

const TTML_DB_MIRRORS: &[&str] = &[
    "https://amll-ttml-db.gbclstudio.cn",
    "https://cdn.jsdelivr.net/gh/Steve-xmh/amll-ttml-db@main",
    "https://cdn.jsdelivr.net/gh/amll-dev/amll-ttml-db@main",
    "https://amlldb.bikonoo.com",
    "https://raw.githubusercontent.com/Steve-xmh/amll-ttml-db/main",
    "https://raw.githubusercontent.com/amll-dev/amll-ttml-db/main",
];

#[derive(Clone)]
pub struct LyricsService {
    lyrics_dir: PathBuf,
    http: reqwest::Client,
    ttml_cache: Arc<Mutex<HashMap<String, (Instant, Value)>>>,
}

impl LyricsService {
    pub fn new(paths: &MeloPaths) -> Self {
        let _ = fs::create_dir_all(&paths.lyrics_cache_dir);
        let http = reqwest::Client::builder()
            .user_agent("Melo/2.0 (https://github.com/wzyzy0v0/Melo-Music)")
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            lyrics_dir: paths.lyrics_cache_dir.clone(),
            http,
            ttml_cache: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn cache_file_for_key(&self, key: &str) -> PathBuf {
        let mut h = Sha1::new();
        h.update(key.as_bytes());
        self.lyrics_dir
            .join(format!("{}.json", hex::encode(h.finalize())))
    }

    fn prune_disk_cache(&self) {
        let Ok(entries) = fs::read_dir(&self.lyrics_dir) else {
            return;
        };
        let mut files: Vec<(PathBuf, SystemTime)> = entries
            .flatten()
            .filter_map(|e| {
                let p = e.path();
                if p.extension().and_then(|x| x.to_str()) != Some("json") {
                    return None;
                }
                let mtime = fs::metadata(&p).ok()?.modified().unwrap_or(UNIX_EPOCH);
                Some((p, mtime))
            })
            .collect();
        if files.len() <= LYRICS_CACHE_MAX_FILES {
            return;
        }
        files.sort_by_key(|(_, t)| *t);
        let remove_count = files.len() - LYRICS_CACHE_MAX_FILES;
        for (path, _) in files.into_iter().take(remove_count) {
            let _ = fs::remove_file(path);
        }
    }

    fn get_ttml_cache(&self, key: &str) -> Option<Value> {
        let mut g = self.ttml_cache.lock().ok()?;
        let (exp, val) = g.get(key)?;
        if *exp > Instant::now() {
            Some(val.clone())
        } else {
            g.remove(key);
            None
        }
    }

    fn set_ttml_cache(&self, key: String, val: Value, ttl: Duration) {
        if let Ok(mut g) = self.ttml_cache.lock() {
            if g.len() >= TTML_CACHE_MAX && !g.contains_key(&key) {
                if let Some(oldest) = g
                    .iter()
                    .min_by_key(|(_, (exp, _))| *exp)
                    .map(|(k, _)| k.clone())
                {
                    g.remove(&oldest);
                }
            }
            g.insert(key, (Instant::now() + ttl, val));
        }
    }
}

pub fn router(svc: LyricsService) -> Router {
    Router::new()
        .route("/api/lyrics/cache", get(get_cache_handler).post(post_cache_handler).delete(delete_cache_handler))
        .route("/api/lyrics/ttml", get(ttml_handler))
        .route("/api/lyrics/lrclib", get(lrclib_handler))
        .route("/api/lyrics/kugou", get(kugou_handler))
        .route("/api/lastfm/scrobble", post(lastfm_scrobble_handler))
        .route("/api/qq/search", get(qq_search_handler))
        .route("/api/qq/lyric", get(qq_lyric_handler))
        .with_state(svc)
}

#[derive(Debug, Deserialize)]
struct CacheKeyQuery {
    key: Option<String>,
}

async fn get_cache_handler(
    State(svc): State<LyricsService>,
    Query(q): Query<CacheKeyQuery>,
) -> impl IntoResponse {
    let key = q.key.unwrap_or_default().trim().to_string();
    if key.is_empty() {
        return Json(json!({ "hit": false }));
    }
    let file = svc.cache_file_for_key(&key);
    let Ok(raw) = fs::read_to_string(&file) else {
        return Json(json!({ "hit": false }));
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return Json(json!({ "hit": false }));
    };
    let Some(lines) = parsed.get("lines").and_then(|v| v.as_array()) else {
        return Json(json!({ "hit": false }));
    };
    if lines.is_empty() {
        return Json(json!({ "hit": false }));
    }
    let mut out = json!({
        "hit": true,
        "lines": lines,
        "label": parsed.get("label").and_then(|v| v.as_str()).unwrap_or(""),
        "savedAt": parsed.get("savedAt").and_then(|v| v.as_u64()).unwrap_or(0),
    });
    if let Some(meta) = parsed.get("meta").filter(|v| v.is_object()) {
        out["meta"] = meta.clone();
    }
    Json(out)
}

#[derive(Debug, Deserialize)]
struct SaveCacheReq {
    key: Option<String>,
    lines: Option<Value>,
    label: Option<String>,
    meta: Option<Value>,
}

async fn post_cache_handler(
    State(svc): State<LyricsService>,
    Json(body): Json<SaveCacheReq>,
) -> impl IntoResponse {
    let key = body.key.unwrap_or_default().trim().to_string();
    let Some(lines) = body.lines.filter(|v| v.as_array().map(|a| !a.is_empty()).unwrap_or(false))
    else {
        return Json(json!({ "ok": false }));
    };
    if key.is_empty() {
        return Json(json!({ "ok": false }));
    }
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let mut payload = json!({
        "lines": lines,
        "label": body.label.unwrap_or_default().trim(),
        "savedAt": now_ms,
    });
    if let Some(meta) = body.meta.filter(|v| v.is_object()) {
        payload["meta"] = meta;
    }
    let Ok(text) = serde_json::to_string(&payload) else {
        return Json(json!({ "ok": false }));
    };
    if text.len() > LYRICS_CACHE_MAX_BYTES {
        return Json(json!({ "ok": false }));
    }
    let _ = fs::create_dir_all(&svc.lyrics_dir);
    let target = svc.cache_file_for_key(&key);
    let tmp = target.with_extension("json.tmp");
    if fs::write(&tmp, text).is_ok() && fs::rename(&tmp, &target).is_ok() {
        svc.prune_disk_cache();
        Json(json!({ "ok": true }))
    } else {
        let _ = fs::remove_file(&tmp);
        Json(json!({ "ok": false }))
    }
}

async fn delete_cache_handler(
    State(svc): State<LyricsService>,
    Query(q): Query<CacheKeyQuery>,
) -> impl IntoResponse {
    let key = q.key.unwrap_or_default().trim().to_string();
    if key.is_empty() {
        return Json(json!({ "ok": false }));
    }
    let file = svc.cache_file_for_key(&key);
    if file.exists() {
        let _ = fs::remove_file(file);
    }
    Json(json!({ "ok": true }))
}

#[derive(Debug, Deserialize)]
struct TtmlQuery {
    platform: Option<String>,
    id: Option<String>,
}

async fn ttml_handler(
    State(svc): State<LyricsService>,
    Query(q): Query<TtmlQuery>,
) -> impl IntoResponse {
    let platform = q
        .platform
        .unwrap_or_else(|| "ncm".to_string())
        .trim()
        .to_ascii_lowercase();
    let dir = match platform.as_str() {
        "ncm" => "ncm-lyrics",
        "qq" => "qq-lyrics",
        _ => return Json(json!({ "ttml": "", "mirror": "" })),
    };
    let id = q.id.unwrap_or_default().trim().to_string();
    let valid_id = !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    if !valid_id {
        return Json(json!({ "ttml": "", "mirror": "" }));
    }

    let cache_key = format!("{platform}:{id}");
    if let Some(hit) = svc.get_ttml_cache(&cache_key) {
        return Json(hit);
    }

    let (tx, mut rx) = tokio::sync::mpsc::channel::<Option<(String, String)>>(TTML_DB_MIRRORS.len());
    for &mirror in TTML_DB_MIRRORS {
        let http = svc.http.clone();
        let tx = tx.clone();
        let url = format!("{mirror}/{dir}/{id}.ttml");
        let mirror_s = mirror.to_string();
        tokio::spawn(async move {
            let res = http.get(&url).timeout(Duration::from_millis(5500)).send().await;
            let hit = match res {
                Ok(resp) if resp.status().is_success() => match resp.text().await {
                    Ok(raw) => {
                        let text = raw.trim_start_matches('\u{feff}').trim();
                        if text.contains("<tt") && text.contains("</tt>") {
                            Some((text.to_string(), mirror_s))
                        } else {
                            None
                        }
                    }
                    Err(_) => None,
                },
                _ => None,
            };
            let _ = tx.send(hit).await;
        });
    }
    drop(tx);

    let mut found: Option<(String, String)> = None;
    while let Some(item) = rx.recv().await {
        if let Some(pair) = item {
            found = Some(pair);
            break;
        }
    }

    let result = match found {
        Some((ttml, mirror)) => {
            let val = json!({ "ttml": ttml, "mirror": mirror });
            svc.set_ttml_cache(cache_key, val.clone(), TTML_HIT_TTL);
            val
        }
        None => {
            let val = json!({ "ttml": "", "mirror": "" });
            svc.set_ttml_cache(cache_key, val.clone(), TTML_MISS_TTL);
            val
        }
    };
    Json(result)
}

#[derive(Debug, Deserialize)]
struct LrclibQuery {
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    duration: Option<f64>,
}

fn map_lrclib_item(d: &Value, fallback_title: &str, fallback_artist: &str) -> Option<Value> {
    let synced = d.get("syncedLyrics").and_then(|v| v.as_str()).unwrap_or("");
    let plain = d.get("plainLyrics").and_then(|v| v.as_str()).unwrap_or("");
    let lrc = if !synced.is_empty() { synced } else { plain };
    if lrc.is_empty() {
        return None;
    }
    let id = d
        .get("id")
        .and_then(|v| v.as_i64().map(|n| n.to_string()).or_else(|| v.as_str().map(|s| s.to_string())))
        .unwrap_or_default();
    Some(json!({
        "id": id,
        "title": d.get("trackName").and_then(|v| v.as_str()).unwrap_or(fallback_title),
        "artist": d.get("artistName").and_then(|v| v.as_str()).unwrap_or(fallback_artist),
        "album": d.get("albumName").and_then(|v| v.as_str()).unwrap_or(""),
        "duration": d.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0),
        "synced": !synced.is_empty(),
        "lrc": lrc,
    }))
}

async fn lrclib_handler(
    State(svc): State<LyricsService>,
    Query(q): Query<LrclibQuery>,
) -> impl IntoResponse {
    let title = q.title.unwrap_or_default().trim().to_string();
    let artist = q.artist.unwrap_or_default().trim().to_string();
    let album = q.album.unwrap_or_default().trim().to_string();
    let duration = q.duration.unwrap_or(0.0);
    if title.is_empty() {
        return Json(json!({ "lrc": "", "candidates": [] }));
    }

    let mut params: Vec<(&str, String)> = vec![("track_name", title.clone())];
    if !artist.is_empty() {
        params.push(("artist_name", artist.clone()));
    }
    if !album.is_empty() {
        params.push(("album_name", album.clone()));
    }
    if duration > 0.0 {
        params.push(("duration", (duration.round() as u64).to_string()));
    }

    if let Ok(resp) = svc.http.get("https://lrclib.net/api/get").query(&params).send().await {
        if resp.status().is_success() {
            if let Ok(data) = resp.json::<Value>().await {
                if let Some(item) = map_lrclib_item(&data, &title, &artist) {
                    return Json(json!({
                        "lrc": item["lrc"],
                        "item": item.clone(),
                        "candidates": [item],
                    }));
                }
            }
        }
    }

    let query_str = format!("{title} {artist}").trim().to_string();
    let candidates: Vec<Value> = match svc
        .http
        .get("https://lrclib.net/api/search")
        .query(&[("q", query_str)])
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => resp
            .json::<Value>()
            .await
            .ok()
            .and_then(|v| {
                v.as_array().map(|arr| {
                    arr.iter()
                        .filter_map(|x| map_lrclib_item(x, "", ""))
                        .take(8)
                        .collect()
                })
            })
            .unwrap_or_default(),
        _ => Vec::new(),
    };
    let best = candidates
        .iter()
        .find(|x| x.get("synced").and_then(|b| b.as_bool()) == Some(true))
        .or_else(|| candidates.first())
        .cloned();
    let lrc = best
        .as_ref()
        .and_then(|b| b.get("lrc").and_then(|v| v.as_str()))
        .unwrap_or("")
        .to_string();
    Json(json!({
        "lrc": lrc,
        "item": best.unwrap_or(Value::Null),
        "candidates": candidates,
    }))
}

fn norm_match_str(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .filter(|c| {
            !c.is_whitespace()
                && !matches!(
                    c,
                    '-' | '_' | '(' | ')' | '（' | '）' | '【' | '】' | '[' | ']' | '.' | ',' | '·' | '\'' | '"' | '!' | '?' | '！' | '？' | '/' | '\\'
                )
        })
        .collect()
}

pub fn pick_best_kugou_candidate<'a>(
    candidates: &'a [Value],
    title: &str,
    artist: &str,
    duration_ms: f64,
) -> Option<&'a Value> {
    let n_title = norm_match_str(title);
    let n_artist = norm_match_str(artist);
    let mut best: Option<&'a Value> = None;
    let mut best_score = f64::NEG_INFINITY;

    for c in candidates {
        let id_ok = c.get("id").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false)
            || c.get("id").and_then(|v| v.as_i64()).is_some();
        let ak_ok = c.get("accesskey").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
        if !id_ok || !ak_ok {
            continue;
        }
        let mut score = c.get("score").and_then(|v| v.as_f64()).unwrap_or(0.0) * 0.4;
        let c_title = norm_match_str(c.get("song").and_then(|v| v.as_str()).unwrap_or(""));
        let c_singer = norm_match_str(c.get("singer").and_then(|v| v.as_str()).unwrap_or(""));
        if !n_title.is_empty() {
            if c_title == n_title {
                score += 60.0;
            } else if c_title.contains(&n_title) || n_title.contains(&c_title) {
                score += 28.0;
            } else {
                score -= 45.0;
            }
        }
        if !n_artist.is_empty() && !c_singer.is_empty() {
            if c_singer == n_artist || c_singer.contains(&n_artist) || n_artist.contains(&c_singer) {
                score += 45.0;
            } else {
                score -= 30.0;
            }
        }
        let c_dur = c.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
        if duration_ms > 10000.0 && c_dur > 10000.0 {
            let diff = (c_dur - duration_ms).abs();
            if diff <= 2500.0 {
                score += 50.0;
            } else if diff <= 6000.0 {
                score += 20.0;
            } else if diff <= 12000.0 {
                score -= 25.0;
            } else {
                score -= 90.0;
            }
        }
        if score > best_score {
            best_score = score;
            best = Some(c);
        }
    }
    if best_score > -10.0 {
        best
    } else {
        None
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct KugouLyricQuery {
    title: Option<String>,
    artist: Option<String>,
    duration_ms: Option<f64>,
}

async fn kugou_handler(
    State(svc): State<LyricsService>,
    Query(q): Query<KugouLyricQuery>,
) -> impl IntoResponse {
    let title = q.title.unwrap_or_default().trim().to_string();
    let artist = q.artist.unwrap_or_default().trim().to_string();
    let duration_ms = q.duration_ms.unwrap_or(0.0);
    if title.is_empty() {
        return Json(json!({ "lrc": "" }));
    }

    let kw = format!("{title} {artist}").trim().to_string();
    let dur_param = if duration_ms > 10000.0 {
        (duration_ms.round() as u64).to_string()
    } else {
        String::new()
    };
    let sj: Value = match svc
        .http
        .get("http://lyrics.kugou.com/search")
        .query(&[
            ("ver", "1"),
            ("man", "yes"),
            ("client", "pc"),
            ("keyword", &kw),
            ("duration", &dur_param),
            ("hash", ""),
        ])
        .send()
        .await
    {
        Ok(r) => r.json().await.unwrap_or_else(|_| json!({})),
        Err(e) => return Json(json!({ "lrc": "", "error": e.to_string() })),
    };

    let cands = sj
        .get("candidates")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let Some(best) = pick_best_kugou_candidate(&cands, &title, &artist, duration_ms) else {
        return Json(json!({ "lrc": "", "item": Value::Null }));
    };
    let id = best
        .get("id")
        .and_then(|v| v.as_str().map(|s| s.to_string()).or_else(|| v.as_i64().map(|n| n.to_string())))
        .unwrap_or_default();
    let ak = best
        .get("accesskey")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let dj: Value = match svc
        .http
        .get("http://lyrics.kugou.com/download")
        .query(&[
            ("ver", "1"),
            ("client", "pc"),
            ("id", &id),
            ("accesskey", &ak),
            ("fmt", "lrc"),
            ("charset", "utf8"),
        ])
        .send()
        .await
    {
        Ok(r) => r.json().await.unwrap_or_else(|_| json!({})),
        Err(e) => return Json(json!({ "lrc": "", "error": e.to_string() })),
    };
    let Some(content_b64) = dj.get("content").and_then(|v| v.as_str()) else {
        return Json(json!({ "lrc": "", "item": Value::Null }));
    };
    let lrc_bytes = B64.decode(content_b64.trim()).unwrap_or_default();
    let lrc = String::from_utf8_lossy(&lrc_bytes).to_string();
    let item = json!({
        "id": id,
        "title": best.get("song").and_then(|v| v.as_str()).unwrap_or(&title),
        "artist": best.get("singer").and_then(|v| v.as_str()).unwrap_or(&artist),
        "durationMs": best.get("duration").and_then(|v| v.as_u64()).unwrap_or(0),
        "lrc": lrc,
    });
    Json(json!({ "lrc": item["lrc"], "item": item }))
}

pub fn sign_lastfm(params: &BTreeMap<String, String>, secret: &str) -> String {
    let mut raw = String::new();
    for (k, v) in params {
        if k == "format" || k == "callback" {
            continue;
        }
        raw.push_str(k);
        raw.push_str(v);
    }
    raw.push_str(secret);
    let mut hasher = Md5::new();
    hasher.update(raw.as_bytes());
    hex::encode(hasher.finalize())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LastFmReq {
    api_key: Option<String>,
    api_secret: Option<String>,
    session_key: Option<String>,
    artist: Option<String>,
    track: Option<String>,
    album: Option<String>,
    method: Option<String>,
}

async fn lastfm_scrobble_handler(
    State(svc): State<LyricsService>,
    Json(body): Json<LastFmReq>,
) -> Response {
    let api_key = body.api_key.unwrap_or_default().trim().to_string();
    let api_secret = body.api_secret.unwrap_or_default().trim().to_string();
    let session_key = body.session_key.unwrap_or_default().trim().to_string();
    let artist = body.artist.unwrap_or_default().trim().to_string();
    let track = body.track.unwrap_or_default().trim().to_string();
    if api_key.is_empty()
        || api_secret.is_empty()
        || session_key.is_empty()
        || artist.is_empty()
        || track.is_empty()
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "参数不完整" })),
        )
            .into_response();
    }
    let method = body
        .method
        .unwrap_or_else(|| "track.scrobble".to_string());
    let mut params: BTreeMap<String, String> = BTreeMap::new();
    params.insert("method".to_string(), method.clone());
    params.insert("api_key".to_string(), api_key);
    params.insert("sk".to_string(), session_key);
    params.insert("artist".to_string(), artist);
    params.insert("track".to_string(), track);
    if let Some(album) = body.album.filter(|a| !a.trim().is_empty()) {
        params.insert("album".to_string(), album.trim().to_string());
    }
    if method == "track.scrobble" {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        params.insert("timestamp".to_string(), ts.to_string());
    }
    let sig = sign_lastfm(&params, &api_secret);
    let mut form: Vec<(String, String)> = params.into_iter().collect();
    form.push(("api_sig".to_string(), sig));
    form.push(("format".to_string(), "json".to_string()));

    match svc
        .http
        .post("https://ws.audioscrobbler.com/2.0/")
        .form(&form)
        .send()
        .await
    {
        Ok(resp) => {
            let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
            if let Some(err_code) = data.get("error") {
                let msg = data
                    .get("message")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| format!("Last.fm error {err_code}"));
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "ok": false, "error": msg })),
                )
                    .into_response();
            }
            Json(json!({ "ok": true, "data": data })).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": e.to_string() })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
struct QqSearchQuery {
    keywords: Option<String>,
    limit: Option<u32>,
}

async fn qq_search_handler(
    State(svc): State<LyricsService>,
    Query(q): Query<QqSearchQuery>,
) -> Response {
    let keywords = q.keywords.unwrap_or_default().trim().to_string();
    if keywords.is_empty() {
        return Json(json!({ "songs": [] })).into_response();
    }
    let limit = q.limit.unwrap_or(30).clamp(1, 60);
    match search_tx(&svc.http, &keywords, limit).await {
        Ok(list) => {
            let songs: Vec<Value> = list
                .into_iter()
                .map(|mut s| {
                    let mid = s.get("rawId").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    s["id"] = Value::String(format!("qq_{mid}"));
                    s["source"] = Value::String("qq".to_string());
                    s
                })
                .collect();
            Json(json!({ "songs": songs })).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e, "songs": [] })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
struct QqLyricQuery {
    mid: Option<String>,
}

async fn qq_lyric_handler(
    State(svc): State<LyricsService>,
    Query(q): Query<QqLyricQuery>,
) -> Response {
    let mid = q.mid.unwrap_or_default().trim().to_string();
    if mid.is_empty() {
        return Json(json!({ "lrc": "", "tlyric": "" })).into_response();
    }
    match svc
        .http
        .get("https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg")
        .header("Referer", "https://y.qq.com/")
        .header("Origin", "https://y.qq.com")
        .query(&[("format", "json"), ("nobase64", "1"), ("songmid", &mid)])
        .send()
        .await
    {
        Ok(resp) => {
            let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
            Json(json!({
                "lrc": data.get("lyric").and_then(|v| v.as_str()).unwrap_or(""),
                "tlyric": data.get("trans").and_then(|v| v.as_str()).unwrap_or(""),
            }))
            .into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e.to_string(), "lrc": "", "tlyric": "" })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signs_lastfm_params_sorted_excluding_format() {
        let mut p = BTreeMap::new();
        p.insert("method".to_string(), "track.scrobble".to_string());
        p.insert("artist".to_string(), "Jay".to_string());
        p.insert("track".to_string(), "Sunny".to_string());
        p.insert("format".to_string(), "json".to_string());
        let expected_raw = "artistJaymethodtrack.scrobbletrackSunnySECRET";
        let mut h = Md5::new();
        h.update(expected_raw.as_bytes());
        assert_eq!(sign_lastfm(&p, "SECRET"), hex::encode(h.finalize()));
    }

    #[test]
    fn picks_best_kugou_lyric_candidate_by_title_artist_and_duration() {
        let cands = vec![
            json!({ "id": "1", "accesskey": "a", "song": "晴天 (Live)", "singer": "周杰伦", "duration": 310000, "score": 90 }),
            json!({ "id": "2", "accesskey": "b", "song": "晴天", "singer": "周杰伦", "duration": 269000, "score": 60 }),
        ];
        let picked = pick_best_kugou_candidate(&cands, "晴天", "周杰伦", 269500.0).unwrap();
        assert_eq!(picked["id"], "2");
    }
}
