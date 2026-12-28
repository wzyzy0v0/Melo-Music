use crate::server::paths::MeloPaths;
use crate::server::vault;
use axum::{
    body::Body,
    extract::{Path as AxumPath, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use futures_util::TryStreamExt;
use md5::{Digest, Md5};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha1::Sha1;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const AUDIO_EXTS: &[&str] = &[
    "mp3", "flac", "wav", "m4a", "aac", "ogg", "opus", "wma", "aiff", "alac", "wv", "ape",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CloudServer {
    id: String,
    name: String,
    #[serde(rename = "type")]
    server_type: String,
    url: String,
    #[serde(default)]
    username: String,
    #[serde(default)]
    password: String,
    #[serde(default = "default_root_path")]
    root_path: String,
    #[serde(default)]
    created_at: u64,
}

fn default_root_path() -> String {
    "/".to_string()
}

fn normalize_base_url(raw: &str) -> String {
    raw.trim().trim_end_matches('/').to_string()
}

fn sanitize_server_for_client(srv: &CloudServer) -> Value {
    json!({
        "id": srv.id,
        "name": srv.name,
        "type": srv.server_type,
        "url": srv.url,
        "username": srv.username,
        "hasPassword": !srv.password.is_empty(),
        "rootPath": if srv.root_path.is_empty() { "/" } else { &srv.root_path },
        "createdAt": srv.created_at,
    })
}

/// Strictly validate a WebDAV relative path against traversal (`..`, `.`, `\`, control chars).
pub fn sanitize_webdav_rel_path(raw: &str) -> Result<String, String> {
    let decoded = url::form_urlencoded::parse(format!("p={raw}").as_bytes())
        .next()
        .map(|(_, v)| v.into_owned())
        .unwrap_or_else(|| raw.to_string());
    let normalized = decoded.trim();
    if normalized.is_empty() || normalized == "/" {
        return Ok(String::new());
    }
    if normalized.contains('\\') || normalized.chars().any(|c| (c as u32) < 0x20) {
        return Err("WebDAV 路径包含非法字符".to_string());
    }
    let mut parts = Vec::new();
    for seg in normalized.split('/') {
        let s = seg.trim();
        if s.is_empty() {
            continue;
        }
        if s == "." || s == ".." {
            return Err("安全限制：WebDAV 路径不允许包含上级目录引用".to_string());
        }
        parts.push(s.to_string());
    }
    Ok(parts.join("/"))
}

/// Ensure a WebDAV target URL stays on the exact same origin AND strictly under the configured `rootPath`.
pub fn is_webdav_target_contained(srv_url: &str, root_path: &str, target_url: &str) -> bool {
    let Ok(srv) = url::Url::parse(&normalize_base_url(srv_url)) else {
        return false;
    };
    let Ok(target) = url::Url::parse(target_url) else {
        return false;
    };
    if srv.scheme() != target.scheme()
        || srv.host_str() != target.host_str()
        || srv.port_or_known_default() != target.port_or_known_default()
    {
        return false;
    }
    let Ok(clean_root) = sanitize_webdav_rel_path(root_path) else {
        return false;
    };
    let decoded_path = url::form_urlencoded::parse(format!("p={}", target.path()).as_bytes())
        .next()
        .map(|(_, v)| v.into_owned())
        .unwrap_or_else(|| target.path().to_string());
    let Ok(clean_target) = sanitize_webdav_rel_path(&decoded_path) else {
        return false;
    };
    if clean_root.is_empty() {
        return true;
    }
    clean_target == clean_root || clean_target.starts_with(&format!("{clean_root}/"))
}

fn decode_xml_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
}

#[derive(Debug, Clone)]
pub struct WebdavItem {
    pub full_url: String,
    pub path: String,
    pub name: String,
    pub is_dir: bool,
}

pub fn parse_webdav_propfind_xml(xml: &str, base_url: &str) -> Vec<WebdavItem> {
    let resp_re =
        Regex::new(r"(?is)<(?:[a-z0-9_-]+:)?response\b[^>]*>(.*?)</(?:[a-z0-9_-]+:)?response>")
            .unwrap();
    let href_re =
        Regex::new(r"(?is)<(?:[a-z0-9_-]+:)?href\b[^>]*>(.*?)</(?:[a-z0-9_-]+:)?href>").unwrap();
    let coll_re = Regex::new(r"(?i)<(?:[a-z0-9_-]+:)?collection\b").unwrap();

    let base_origin = url::Url::parse(base_url)
        .ok()
        .map(|u| u.origin().ascii_serialization())
        .unwrap_or_default();

    let mut out = Vec::new();
    for caps in resp_re.captures_iter(xml) {
        let block = &caps[1];
        let Some(hcaps) = href_re.captures(block) else {
            continue;
        };
        let raw_href = decode_xml_entities(hcaps[1].trim());
        let is_dir = coll_re.is_match(block);
        let full_url = if raw_href.starts_with("http://") || raw_href.starts_with("https://") {
            raw_href.clone()
        } else if !base_origin.is_empty() {
            format!(
                "{}{}",
                base_origin,
                if raw_href.starts_with('/') {
                    raw_href.clone()
                } else {
                    format!("/{raw_href}")
                }
            )
        } else {
            raw_href.clone()
        };
        let raw_path = url::Url::parse(&full_url)
            .map(|u| u.path().to_string())
            .unwrap_or(raw_href);
        let decoded_path = url::form_urlencoded::parse(format!("p={raw_path}").as_bytes())
            .next()
            .map(|(_, v)| v.into_owned())
            .unwrap_or(raw_path);
        let trimmed = decoded_path.trim_end_matches('/');
        let name = trimmed
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("/")
            .to_string();
        out.push(WebdavItem {
            full_url,
            path: decoded_path,
            name,
            is_dir,
        });
    }
    out
}

#[derive(Clone)]
pub struct CloudLibraryService {
    config_path: PathBuf,
    vault_key: Option<[u8; 32]>,
    gateway_port: u16,
    auth_token: Arc<str>,
    http: reqwest::Client,
}

impl CloudLibraryService {
    pub fn new(
        paths: &MeloPaths,
        vault_key: Option<[u8; 32]>,
        gateway_port: u16,
        auth_token: String,
    ) -> Self {
        let http = reqwest::Client::builder()
            .user_agent("Melo/2.0")
            .timeout(Duration::from_secs(20))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            config_path: paths.data_dir.join("cloud-servers.json"),
            vault_key,
            gateway_port,
            auth_token: Arc::<str>::from(auth_token),
            http,
        }
    }

    fn read_servers(&self) -> Vec<CloudServer> {
        let raw = vault::read_secret_json(&self.config_path, self.vault_key.as_ref(), json!([]));
        serde_json::from_value::<Vec<CloudServer>>(raw).unwrap_or_default()
    }

    fn write_servers(&self, list: &[CloudServer]) -> Result<(), String> {
        let val = serde_json::to_value(list).map_err(|e| e.to_string())?;
        vault::write_secret_json(&self.config_path, &val, self.vault_key.as_ref())
    }

    fn append_token(&self, url: String) -> String {
        if self.auth_token.is_empty() {
            return url;
        }
        let sep = if url.contains('?') { '&' } else { '?' };
        let enc: String =
            url::form_urlencoded::byte_serialize(self.auth_token.as_bytes()).collect();
        format!("{url}{sep}token={enc}")
    }

    fn build_subsonic_query(&self, srv: &CloudServer) -> Vec<(String, String)> {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let salt = format!("{:012x}", nanos & 0xffff_ffff_ffff);
        let mut hasher = Md5::new();
        hasher.update(format!("{}{}", srv.password, salt).as_bytes());
        let token = hex::encode(hasher.finalize());
        vec![
            ("u".to_string(), srv.username.clone()),
            ("t".to_string(), token),
            ("s".to_string(), salt),
            ("v".to_string(), "1.16.1".to_string()),
            ("c".to_string(), "Melo".to_string()),
            ("f".to_string(), "json".to_string()),
        ]
    }

    async fn subsonic_request(
        &self,
        srv: &CloudServer,
        endpoint: &str,
        extra: &[(&str, String)],
    ) -> Result<Value, String> {
        let mut qs = self.build_subsonic_query(srv);
        for (k, v) in extra {
            if !v.is_empty() {
                qs.push(((*k).to_string(), v.clone()));
            }
        }
        let url = format!("{}/rest/{endpoint}", normalize_base_url(&srv.url));
        let resp = self
            .http
            .get(&url)
            .query(&qs)
            .send()
            .await
            .map_err(|e| format!("Subsonic 请求失败: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("HTTP {}", resp.status()));
        }
        let val: Value = resp.json().await.map_err(|e| format!("无效响应: {e}"))?;
        let body = val
            .get("subsonic-response")
            .cloned()
            .ok_or_else(|| "无效的 Subsonic 响应".to_string())?;
        if body.get("status").and_then(|v| v.as_str()) != Some("ok") {
            let msg = body
                .get("error")
                .and_then(|e| e.get("message"))
                .and_then(|v| v.as_str())
                .unwrap_or("Subsonic 错误");
            return Err(msg.to_string());
        }
        Ok(body)
    }

    fn webdav_auth_header(srv: &CloudServer) -> Option<HeaderValue> {
        if srv.username.is_empty() && srv.password.is_empty() {
            return None;
        }
        let token = B64.encode(format!("{}:{}", srv.username, srv.password).as_bytes());
        HeaderValue::from_str(&format!("Basic {token}")).ok()
    }

    async fn webdav_list_dir(
        &self,
        srv: &CloudServer,
        rel_path: &str,
    ) -> Result<(Vec<Value>, Vec<Value>, String), String> {
        let clean_root = sanitize_webdav_rel_path(&srv.root_path)?;
        let clean_sub = sanitize_webdav_rel_path(rel_path)?;
        let joined = match (clean_root.is_empty(), clean_sub.is_empty()) {
            (true, true) => String::new(),
            (true, false) => clean_sub.clone(),
            (false, true) => clean_root.clone(),
            (false, false) => format!("{clean_root}/{clean_sub}"),
        };
        let encoded_segs: String = joined
            .split('/')
            .filter(|s| !s.is_empty())
            .map(|s| url::form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>())
            .collect::<Vec<_>>()
            .join("/");
        let base = normalize_base_url(&srv.url);
        let target_url = if encoded_segs.is_empty() {
            format!("{base}/")
        } else {
            format!("{base}/{encoded_segs}/")
        };

        let method = reqwest::Method::from_bytes(b"PROPFIND").unwrap();
        let mut req = self.http.request(method, &target_url).header("Depth", "1");
        if let Some(auth) = Self::webdav_auth_header(srv) {
            req = req.header(header::AUTHORIZATION, auth);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| format!("WebDAV 请求失败: {e}"))?;
        if !resp.status().is_success() && resp.status().as_u16() != 207 {
            return Err(format!("WebDAV 请求失败: HTTP {}", resp.status()));
        }
        let xml = resp.text().await.unwrap_or_default();
        let items = parse_webdav_propfind_xml(&xml, &base);
        let target_pathname = url::Url::parse(&target_url)
            .ok()
            .and_then(|u| {
                url::form_urlencoded::parse(format!("p={}", u.path()).as_bytes())
                    .next()
                    .map(|(_, v)| v.into_owned().trim_end_matches('/').to_string())
            })
            .unwrap_or_default();

        let mut dirs: Vec<Value> = Vec::new();
        let mut tracks: Vec<Value> = Vec::new();
        for item in items {
            let p = item.path.trim_end_matches('/');
            if p == target_pathname || item.name.starts_with("._") || item.name.starts_with('.') {
                continue;
            }
            if !is_webdav_target_contained(&srv.url, &srv.root_path, &item.full_url) {
                continue;
            }
            if item.is_dir {
                let next_rel = if clean_sub.is_empty() {
                    item.name.clone()
                } else {
                    format!("{clean_sub}/{}", item.name)
                };
                dirs.push(json!({ "name": item.name, "path": next_rel }));
            } else {
                let Some(ext) = item.name.rsplit('.').next().map(|e| e.to_ascii_lowercase()) else {
                    continue;
                };
                if !AUDIO_EXTS.contains(&ext.as_str()) {
                    continue;
                }
                let stem = item
                    .name
                    .strip_suffix(&format!(".{ext}"))
                    .or_else(|| {
                        let idx = item.name.rfind('.')?;
                        Some(&item.name[..idx])
                    })
                    .unwrap_or(&item.name);
                let (artist, title) = if let Some((a, t)) = stem.split_once('-') {
                    if !a.trim().is_empty() && !t.trim().is_empty() {
                        (a.trim().to_string(), t.trim().to_string())
                    } else {
                        ("未知艺术家".to_string(), stem.to_string())
                    }
                } else {
                    ("未知艺术家".to_string(), stem.to_string())
                };
                let mut h = Sha1::new();
                h.update(item.full_url.as_bytes());
                let tid = format!("cloud_{}_{}", srv.id, &hex::encode(h.finalize())[..14]);
                let fmt = ext.to_ascii_uppercase();
                let lossless = matches!(
                    fmt.as_str(),
                    "FLAC" | "WAV" | "ALAC" | "AIFF" | "WV" | "APE"
                );
                let srv_enc: String =
                    url::form_urlencoded::byte_serialize(srv.id.as_bytes()).collect();
                let tgt_enc: String =
                    url::form_urlencoded::byte_serialize(item.full_url.as_bytes()).collect();
                let stream_url = self.append_token(format!(
                    "http://127.0.0.1:{}/api/cloud/stream?serverId={srv_enc}&target={tgt_enc}",
                    self.gateway_port
                ));
                let album = clean_sub
                    .rsplit('/')
                    .next()
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&srv.name);
                tracks.push(json!({
                    "id": tid,
                    "rawId": item.full_url,
                    "source": "cloud",
                    "cloudServerId": srv.id,
                    "cloudServerName": srv.name,
                    "title": title,
                    "artist": artist,
                    "album": album,
                    "durationMs": 0,
                    "coverUrl": "",
                    "format": fmt,
                    "lossless": lossless,
                    "audioUrl": stream_url,
                }));
            }
        }
        Ok((dirs, tracks, clean_sub))
    }

    fn map_subsonic_song(&self, srv: &CloudServer, s: &Value) -> Value {
        let id = s
            .get("id")
            .and_then(|v| v.as_str().map(|x| x.to_string()).or_else(|| v.as_i64().map(|n| n.to_string())))
            .unwrap_or_default();
        let suffix = s
            .get("suffix")
            .and_then(|v| v.as_str())
            .unwrap_or("mp3")
            .to_ascii_uppercase();
        let lossless = matches!(
            suffix.as_str(),
            "FLAC" | "WAV" | "ALAC" | "AIFF" | "WV" | "APE"
        );
        let srv_enc: String = url::form_urlencoded::byte_serialize(srv.id.as_bytes()).collect();
        let id_enc: String = url::form_urlencoded::byte_serialize(id.as_bytes()).collect();
        let cover_url = s
            .get("coverArt")
            .and_then(|v| v.as_str().map(|x| x.to_string()).or_else(|| v.as_i64().map(|n| n.to_string())))
            .filter(|x| !x.is_empty())
            .map(|cid| {
                let cid_enc: String =
                    url::form_urlencoded::byte_serialize(cid.as_bytes()).collect();
                self.append_token(format!(
                    "http://127.0.0.1:{}/api/cloud/cover?serverId={srv_enc}&coverId={cid_enc}",
                    self.gateway_port
                ))
            })
            .unwrap_or_default();
        let audio_url = self.append_token(format!(
            "http://127.0.0.1:{}/api/cloud/stream?serverId={srv_enc}&songId={id_enc}",
            self.gateway_port
        ));
        json!({
            "id": format!("cloud_{}_{id}", srv.id),
            "rawId": id,
            "source": "cloud",
            "cloudServerId": srv.id,
            "cloudServerName": srv.name,
            "title": s.get("title").and_then(|v| v.as_str()).unwrap_or("未知歌曲"),
            "artist": s.get("artist").and_then(|v| v.as_str()).unwrap_or("未知艺术家"),
            "album": s.get("album").and_then(|v| v.as_str()).unwrap_or(&srv.name),
            "albumId": s.get("albumId").and_then(|v| v.as_str()),
            "durationMs": s.get("duration").and_then(|v| v.as_u64()).unwrap_or(0) * 1000,
            "coverUrl": cover_url,
            "format": suffix,
            "bitrateKbps": s.get("bitRate").and_then(|v| v.as_u64()).filter(|n| *n > 0),
            "sampleRateHz": s.get("samplingRate").and_then(|v| v.as_u64()).filter(|n| *n > 0),
            "bitDepth": s.get("bitDepth").and_then(|v| v.as_u64()).filter(|n| *n > 0),
            "lossless": lossless,
            "audioUrl": audio_url,
        })
    }
}

pub fn router(svc: CloudLibraryService) -> Router {
    Router::new()
        .route("/api/cloud/servers", get(list_servers_handler).post(save_server_handler))
        .route("/api/cloud/servers/{id}", delete(delete_server_handler))
        .route("/api/cloud/test", post(test_server_handler))
        .route("/api/cloud/browse", get(browse_handler))
        .route("/api/cloud/cover", get(cover_handler))
        .route("/api/cloud/stream", get(stream_handler))
        .with_state(svc)
}

async fn list_servers_handler(State(svc): State<CloudLibraryService>) -> impl IntoResponse {
    let list: Vec<Value> = svc
        .read_servers()
        .iter()
        .map(sanitize_server_for_client)
        .collect();
    Json(json!({ "servers": list }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveServerReq {
    id: Option<String>,
    name: Option<String>,
    #[serde(rename = "type")]
    server_type: Option<String>,
    url: Option<String>,
    username: Option<String>,
    password: Option<String>,
    root_path: Option<String>,
}

async fn save_server_handler(
    State(svc): State<CloudLibraryService>,
    Json(body): Json<SaveServerReq>,
) -> Response {
    let raw_url = body.url.unwrap_or_default().trim().to_string();
    if !raw_url.starts_with("http://") && !raw_url.starts_with("https://") {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "请填写有效的 http:// 或 https:// 服务器地址" })),
        )
            .into_response();
    }
    let stype = body.server_type.unwrap_or_default().trim().to_string();
    if stype != "subsonic" && stype != "webdav" {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "服务器类型仅支持 subsonic（含 Navidrome）或 webdav" })),
        )
            .into_response();
    }
    let root_path_raw = body.root_path.unwrap_or_else(|| "/".to_string());
    let clean_root = match sanitize_webdav_rel_path(&root_path_raw) {
        Ok(p) if p.is_empty() => "/".to_string(),
        Ok(p) => format!("/{p}"),
        Err(e) => return (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    };

    let mut list = svc.read_servers();
    let existing_idx = body
        .id
        .as_deref()
        .filter(|s| !s.is_empty())
        .and_then(|id| list.iter().position(|s| s.id == id));
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let entry = CloudServer {
        id: existing_idx
            .map(|i| list[i].id.clone())
            .unwrap_or_else(|| format!("cs_{now_ms}")),
        name: {
            let n = body.name.unwrap_or_default().trim().to_string();
            if n.is_empty() {
                if stype == "subsonic" {
                    "Navidrome / Subsonic".to_string()
                } else {
                    "WebDAV 音乐库".to_string()
                }
            } else {
                n
            }
        },
        server_type: stype,
        url: normalize_base_url(&raw_url),
        username: body.username.unwrap_or_default().trim().to_string(),
        password: {
            let pw = body.password.unwrap_or_default();
            if pw.is_empty() {
                existing_idx.map(|i| list[i].password.clone()).unwrap_or_default()
            } else {
                pw
            }
        },
        root_path: clean_root,
        created_at: existing_idx.map(|i| list[i].created_at).unwrap_or(now_ms),
    };
    let sanitized = sanitize_server_for_client(&entry);
    if let Some(i) = existing_idx {
        list[i] = entry;
    } else {
        list.insert(0, entry);
    }
    if let Err(e) = svc.write_servers(&list) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e })),
        )
            .into_response();
    }
    let all: Vec<Value> = list.iter().map(sanitize_server_for_client).collect();
    Json(json!({ "ok": true, "server": sanitized, "servers": all })).into_response()
}

async fn delete_server_handler(
    State(svc): State<CloudLibraryService>,
    AxumPath(id): AxumPath<String>,
) -> impl IntoResponse {
    let next: Vec<CloudServer> = svc
        .read_servers()
        .into_iter()
        .filter(|s| s.id != id)
        .collect();
    let _ = svc.write_servers(&next);
    let all: Vec<Value> = next.iter().map(sanitize_server_for_client).collect();
    Json(json!({ "ok": true, "servers": all }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TestReq {
    server_id: Option<String>,
    #[serde(rename = "type")]
    server_type: Option<String>,
    url: Option<String>,
    username: Option<String>,
    password: Option<String>,
    root_path: Option<String>,
}

async fn test_server_handler(
    State(svc): State<CloudLibraryService>,
    Json(body): Json<TestReq>,
) -> Response {
    let existing = body
        .server_id
        .as_deref()
        .and_then(|sid| svc.read_servers().into_iter().find(|s| s.id == sid));
    let srv = existing.unwrap_or_else(|| CloudServer {
        id: "test".to_string(),
        name: "Test".to_string(),
        server_type: body.server_type.unwrap_or_default(),
        url: normalize_base_url(&body.url.unwrap_or_default()),
        username: body.username.unwrap_or_default(),
        password: body.password.unwrap_or_default(),
        root_path: body.root_path.unwrap_or_else(|| "/".to_string()),
        created_at: 0,
    });
    if srv.url.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "服务器地址为空" })),
        )
            .into_response();
    }
    if srv.server_type == "subsonic" {
        return match svc.subsonic_request(&srv, "ping", &[]).await {
            Ok(b) => {
                let kind = b.get("type").and_then(|v| v.as_str()).unwrap_or("Subsonic");
                let ver = b
                    .get("serverVersion")
                    .or_else(|| b.get("version"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                Json(json!({ "ok": true, "message": format!("连接成功 ({kind} {ver})").trim() }))
                    .into_response()
            }
            Err(e) => (
                StatusCode::BAD_REQUEST,
                Json(json!({ "ok": false, "error": e })),
            )
                .into_response(),
        };
    }
    match svc.webdav_list_dir(&srv, "").await {
        Ok((dirs, tracks, _)) => Json(json!({
            "ok": true,
            "message": format!("WebDAV 连接成功（根目录发现 {} 个文件夹、{} 首音频）", dirs.len(), tracks.len()),
        }))
        .into_response(),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": e })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BrowseQuery {
    server_id: Option<String>,
    path: Option<String>,
    q: Option<String>,
}

async fn browse_handler(
    State(svc): State<CloudLibraryService>,
    Query(q): Query<BrowseQuery>,
) -> Response {
    let server_id = q.server_id.unwrap_or_default();
    let Some(srv) = svc.read_servers().into_iter().find(|s| s.id == server_id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "服务器不存在" })),
        )
            .into_response();
    };
    let rel_path = q.path.unwrap_or_default();
    let query = q.q.unwrap_or_default().trim().to_string();

    if srv.server_type == "webdav" {
        return match svc.webdav_list_dir(&srv, &rel_path).await {
            Ok((dirs, tracks, current_path)) => {
                let filtered: Vec<Value> = if query.is_empty() {
                    tracks
                } else {
                    let low = query.to_ascii_lowercase();
                    tracks
                        .into_iter()
                        .filter(|t| {
                            t["title"].as_str().unwrap_or("").to_ascii_lowercase().contains(&low)
                                || t["artist"].as_str().unwrap_or("").to_ascii_lowercase().contains(&low)
                        })
                        .collect()
                };
                Json(json!({
                    "type": "webdav",
                    "dirs": dirs,
                    "tracks": filtered,
                    "currentPath": current_path,
                }))
                .into_response()
            }
            Err(e) => (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": e })),
            )
                .into_response(),
        };
    }

    if !query.is_empty() {
        return match svc
            .subsonic_request(
                &srv,
                "search3",
                &[
                    ("query", query),
                    ("songCount", "80".to_string()),
                    ("albumCount", "0".to_string()),
                    ("artistCount", "0".to_string()),
                ],
            )
            .await
        {
            Ok(b) => {
                let tracks: Vec<Value> = b
                    .get("searchResult3")
                    .and_then(|r| r.get("song"))
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().map(|s| svc.map_subsonic_song(&srv, s)).collect())
                    .unwrap_or_default();
                Json(json!({ "type": "subsonic", "dirs": [], "tracks": tracks, "currentPath": "" }))
                    .into_response()
            }
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": e })),
            )
                .into_response(),
        };
    }

    let mut tracks: Vec<Value> = svc
        .subsonic_request(
            &srv,
            "search3",
            &[
                ("query", String::new()),
                ("songCount", "200".to_string()),
                ("albumCount", "0".to_string()),
                ("artistCount", "0".to_string()),
            ],
        )
        .await
        .ok()
        .and_then(|b| {
            b.get("searchResult3")
                .and_then(|r| r.get("song"))
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().map(|s| svc.map_subsonic_song(&srv, s)).collect())
        })
        .unwrap_or_default();

    if tracks.is_empty() {
        if let Ok(b) = svc
            .subsonic_request(&srv, "getRandomSongs", &[("size", "120".to_string())])
            .await
        {
            tracks = b
                .get("randomSongs")
                .and_then(|r| r.get("song"))
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().map(|s| svc.map_subsonic_song(&srv, s)).collect())
                .unwrap_or_default();
        }
    }

    Json(json!({
        "type": "subsonic",
        "dirs": [],
        "tracks": tracks,
        "currentPath": "",
    }))
    .into_response()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CoverQuery {
    server_id: Option<String>,
    cover_id: Option<String>,
}

async fn cover_handler(
    State(svc): State<CloudLibraryService>,
    Query(q): Query<CoverQuery>,
) -> Response {
    let server_id = q.server_id.unwrap_or_default();
    let cover_id = q.cover_id.unwrap_or_default();
    let Some(srv) = svc.read_servers().into_iter().find(|s| s.id == server_id) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if cover_id.is_empty() || srv.server_type != "subsonic" {
        return StatusCode::NOT_FOUND.into_response();
    }
    let mut qs = svc.build_subsonic_query(&srv);
    qs.push(("id".to_string(), cover_id));
    qs.push(("size".to_string(), "500".to_string()));
    let url = format!("{}/rest/getCoverArt", normalize_base_url(&srv.url));
    match svc.http.get(&url).query(&qs).send().await {
        Ok(resp) if resp.status().is_success() => {
            let ct = resp
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("image/jpeg")
                .to_string();
            let bytes = resp.bytes().await.unwrap_or_default();
            let mut out = Response::new(Body::from(bytes));
            if let Ok(hv) = HeaderValue::from_str(&ct) {
                out.headers_mut().insert(header::CONTENT_TYPE, hv);
            }
            out.headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=3600"));
            out
        }
        Ok(resp) => resp.status().into_response(),
        Err(_) => StatusCode::BAD_GATEWAY.into_response(),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StreamQuery {
    server_id: Option<String>,
    song_id: Option<String>,
    target: Option<String>,
}

async fn stream_handler(
    State(svc): State<CloudLibraryService>,
    Query(q): Query<StreamQuery>,
    headers: HeaderMap,
) -> Response {
    let server_id = q.server_id.unwrap_or_default();
    let Some(srv) = svc.read_servers().into_iter().find(|s| s.id == server_id) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut req = if srv.server_type == "subsonic" {
        let song_id = q.song_id.unwrap_or_default();
        if song_id.is_empty() {
            return StatusCode::BAD_REQUEST.into_response();
        }
        let mut qs = svc.build_subsonic_query(&srv);
        qs.push(("id".to_string(), song_id));
        svc.http
            .get(format!("{}/rest/stream", normalize_base_url(&srv.url)))
            .query(&qs)
    } else if srv.server_type == "webdav" {
        let target = q.target.unwrap_or_default();
        if !is_webdav_target_contained(&srv.url, &srv.root_path, &target) {
            return StatusCode::FORBIDDEN.into_response();
        }
        let mut r = svc.http.get(&target);
        if let Some(auth) = CloudLibraryService::webdav_auth_header(&srv) {
            r = r.header(header::AUTHORIZATION, auth);
        }
        r
    } else {
        return StatusCode::BAD_REQUEST.into_response();
    };

    if let Some(range) = headers.get(header::RANGE) {
        req = req.header(header::RANGE, range.clone());
    }
    match req.send().await {
        Ok(resp) => {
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
            let stream = resp
                .bytes_stream()
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e));
            let mut out = Response::new(Body::from_stream(stream));
            *out.status_mut() = status;
            *out.headers_mut() = out_headers;
            out
        }
        Err(_) => StatusCode::BAD_GATEWAY.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_webdav_path_traversal_and_cross_origin_targets() {
        assert_eq!(sanitize_webdav_rel_path("/music/jazz").unwrap(), "music/jazz");
        assert!(sanitize_webdav_rel_path("../secret").is_err());
        assert!(sanitize_webdav_rel_path("music/../../etc").is_err());
        assert!(sanitize_webdav_rel_path("music\\..\\a").is_err());

        assert!(is_webdav_target_contained(
            "https://nas.example.com",
            "/music",
            "https://nas.example.com/music/a.flac"
        ));
        assert!(!is_webdav_target_contained(
            "https://nas.example.com",
            "/music",
            "https://nas.example.com/private/a.flac"
        ));
        assert!(!is_webdav_target_contained(
            "https://nas.example.com",
            "/music",
            "https://evil.example.com/music/a.flac"
        ));
    }

    #[test]
    fn parses_webdav_propfind_xml_entries() {
        let xml = r#"
<d:multistatus xmlns:d="DAV:">
  <d:response><d:href>/music/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>
  <d:response><d:href>/music/Jay%20-%20Sunny.flac</d:href><d:propstat><d:prop><d:resourcetype/></d:prop></d:propstat></d:response>
</d:multistatus>"#;
        let items = parse_webdav_propfind_xml(xml, "https://nas.example.com");
        assert_eq!(items.len(), 2);
        assert!(items[0].is_dir);
        assert!(!items[1].is_dir);
        assert!(items[1].full_url.ends_with("/music/Jay%20-%20Sunny.flac"));
    }
}
