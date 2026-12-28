pub mod sandbox;
pub mod search;

use crate::security;
use crate::server::paths::MeloPaths;
use axum::{
    extract::{Path as AxumPath, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use md5::{Digest, Md5};
use sandbox::{configured_memory_limit_bytes, parse_script_header, ScriptMeta};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RegistryFile {
    #[serde(rename = "activeId")]
    active_id: Option<String>,
    items: Vec<RegistryItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RegistryItem {
    id: String,
    meta: ScriptMeta,
    sources: Value,
}

#[derive(Debug, Clone)]
struct LxEntry {
    id: String,
    raw_script: String,
    meta: ScriptMeta,
    status: String,
    error: Option<String>,
    sources: Value,
    update_alert: Option<Value>,
}

impl LxEntry {
    fn summary(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.meta.name,
            "description": self.meta.description,
            "version": self.meta.version,
            "author": self.meta.author,
            "homepage": self.meta.homepage,
            "status": self.status,
            "error": self.error,
            "sources": self.sources,
            "updateAlert": self.update_alert,
        })
    }
}

struct LxState {
    active_id: Option<String>,
    entries: Vec<LxEntry>,
}

#[derive(Clone)]
pub struct LxManager {
    lx_dir: PathBuf,
    meta_file: PathBuf,
    mem_limit_bytes: usize,
    state: Arc<RwLock<LxState>>,
}

impl LxManager {
    pub fn new(paths: &MeloPaths) -> Self {
        let lx_dir = paths.lx_sources_dir.clone();
        let meta_file = lx_dir.join("registry.json");
        let _ = fs::create_dir_all(&lx_dir);
        let mgr = Self {
            lx_dir,
            meta_file,
            mem_limit_bytes: configured_memory_limit_bytes(),
            state: Arc::new(RwLock::new(LxState {
                active_id: None,
                entries: Vec::new(),
            })),
        };
        mgr.load_saved();
        mgr
    }

    fn load_saved(&self) {
        let Ok(raw) = fs::read_to_string(&self.meta_file) else {
            return;
        };
        let Ok(reg) = serde_json::from_str::<RegistryFile>(&raw) else {
            return;
        };
        let mut entries = Vec::new();
        for item in reg.items {
            let script_path = self.lx_dir.join(format!("{}.js", item.id));
            if let Ok(script) = fs::read_to_string(&script_path) {
                let has_cached = item
                    .sources
                    .as_object()
                    .map(|o| !o.is_empty())
                    .unwrap_or(false);
                entries.push(LxEntry {
                    id: item.id,
                    raw_script: script,
                    meta: item.meta,
                    status: if has_cached { "ready" } else { "idle" }.to_string(),
                    error: None,
                    sources: if item.sources.is_object() {
                        item.sources
                    } else {
                        json!({})
                    },
                    update_alert: None,
                });
            }
        }
        if let Ok(mut st) = self.state.write() {
            st.active_id = reg.active_id;
            st.entries = entries;
        }
    }

    fn persist(&self) {
        let Ok(st) = self.state.read() else {
            return;
        };
        let reg = RegistryFile {
            active_id: st.active_id.clone(),
            items: st
                .entries
                .iter()
                .map(|e| RegistryItem {
                    id: e.id.clone(),
                    meta: e.meta.clone(),
                    sources: e.sources.clone(),
                })
                .collect(),
        };
        if let Ok(text) = serde_json::to_string_pretty(&reg) {
            let tmp = self.meta_file.with_extension("json.tmp");
            if fs::write(&tmp, text).is_ok() {
                let _ = fs::rename(&tmp, &self.meta_file);
            }
        }
    }

    pub fn list(&self) -> Value {
        let st = self.state.read().unwrap_or_else(|e| e.into_inner());
        json!({
            "activeId": st.active_id,
            "sources": st.entries.iter().map(|e| e.summary()).collect::<Vec<_>>(),
        })
    }

    pub fn sanitize_filename(name: &str) -> String {
        let cleaned: String = name
            .chars()
            .map(|c| match c {
                '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
                c if (c as u32) < 0x20 => '_',
                other => other,
            })
            .collect();
        let trimmed = cleaned.trim().trim_end_matches('.');
        if trimmed.is_empty() {
            "lx-source".to_string()
        } else {
            trimmed.to_string()
        }
    }

    pub async fn import_script(&self, raw_script: &str, filename: &str) -> Result<Value, String> {
        if raw_script.trim().is_empty() {
            return Err("音源脚本内容不能为空".to_string());
        }
        let fallback = filename
            .trim()
            .strip_suffix(".js")
            .or_else(|| filename.trim().strip_suffix(".JS"))
            .unwrap_or("自定义 LX 音源");
        let meta = parse_script_header(raw_script, if fallback.is_empty() { "自定义 LX 音源" } else { fallback });
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let mut hasher = Md5::new();
        hasher.update(format!("{}_{ts}", meta.name).as_bytes());
        let id = format!("lx_{}", &hex::encode(hasher.finalize())[..10]);

        let _ = fs::create_dir_all(&self.lx_dir);
        fs::write(self.lx_dir.join(format!("{id}.js")), raw_script)
            .map_err(|e| format!("保存音源脚本失败: {e}"))?;

        let (status, error, sources, update_alert) =
            match sandbox::init_lx_script(raw_script, &meta, self.mem_limit_bytes).await {
                Ok(res) => ("ready".to_string(), None, res.sources, res.update_alert),
                Err(err) => ("error".to_string(), Some(err), json!({}), None),
            };

        let entry = LxEntry {
            id: id.clone(),
            raw_script: raw_script.to_string(),
            meta,
            status: status.clone(),
            error,
            sources,
            update_alert,
        };
        let summary = entry.summary();

        if let Ok(mut st) = self.state.write() {
            st.entries.push(entry);
            if st.active_id.is_none() || status == "ready" {
                st.active_id = Some(id);
            }
        }
        self.persist();
        Ok(summary)
    }

    pub async fn import_from_url(&self, url: &str) -> Result<Value, String> {
        let trimmed = url.trim();
        if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
            return Err("请输入以 http:// 或 https:// 开头的有效 .js 音源链接".to_string());
        }
        let resp = security::safe_get_following_redirects(trimmed, false, Duration::from_secs(15)).await?;
        if !resp.status().is_success() {
            return Err(format!("下载音源失败: HTTP {}", resp.status()));
        }
        let text = resp.text().await.map_err(|e| e.to_string())?;
        let head = text.trim_start().to_ascii_lowercase();
        if head.starts_with("<!doctype html") || head.starts_with("<html") {
            return Err("该链接返回的是网页 HTML 而非 .js 音源脚本（请使用 Raw 直链）".to_string());
        }
        let filename = trimmed
            .rsplit('/')
            .next()
            .and_then(|s| s.split('?').next())
            .unwrap_or("remote-source.js");
        self.import_script(&text, filename).await
    }

    pub fn set_active(&self, id: Option<String>) -> Result<(), String> {
        let mut st = self.state.write().map_err(|_| "状态锁异常".to_string())?;
        if let Some(ref target) = id {
            if !st.entries.iter().any(|e| &e.id == target) {
                return Err("目标音源不存在".to_string());
            }
        }
        st.active_id = id;
        drop(st);
        self.persist();
        Ok(())
    }

    pub fn remove(&self, id: &str) {
        if let Ok(mut st) = self.state.write() {
            st.entries.retain(|e| e.id != id);
            if st.active_id.as_deref() == Some(id) {
                st.active_id = st.entries.first().map(|e| e.id.clone());
            }
        }
        let p = self.lx_dir.join(format!("{id}.js"));
        let _ = fs::remove_file(p);
        self.persist();
    }

    fn get_entry_snapshot(&self, source_id: Option<&str>) -> Result<LxEntry, String> {
        let st = self.state.read().map_err(|_| "状态锁异常".to_string())?;
        let target_id = source_id
            .filter(|s| !s.trim().is_empty())
            .or(st.active_id.as_deref())
            .ok_or_else(|| "尚未导入或启用任何 LX 音源脚本".to_string())?;
        st.entries
            .iter()
            .find(|e| e.id == target_id)
            .cloned()
            .ok_or_else(|| "指定的 LX 音源不存在".to_string())
    }

    pub fn export_source(&self, id: &str) -> Result<Value, String> {
        let entry = self.get_entry_snapshot(Some(id))?;
        let disk_path = self.lx_dir.join(format!("{}.js", entry.id));
        let script = fs::read_to_string(&disk_path).unwrap_or(entry.raw_script);
        if script.trim().is_empty() {
            return Err("音源脚本内容为空".to_string());
        }
        let base = Self::sanitize_filename(&entry.meta.name);
        let filename = if base.to_ascii_lowercase().ends_with(".js") {
            base
        } else {
            format!("{base}.js")
        };
        Ok(json!({
            "id": entry.id,
            "name": entry.meta.name,
            "version": entry.meta.version,
            "filename": filename,
            "script": script,
        }))
    }

    pub fn export_all(&self) -> Vec<Value> {
        let ids: Vec<String> = self
            .state
            .read()
            .map(|st| st.entries.iter().map(|e| e.id.clone()).collect())
            .unwrap_or_default();
        let mut used: HashMap<String, usize> = HashMap::new();
        let mut out = Vec::new();
        for id in ids {
            if let Ok(mut item) = self.export_source(&id) {
                let filename = item["filename"].as_str().unwrap_or("lx-source.js").to_string();
                let key = filename.to_ascii_lowercase();
                let count = used.entry(key).or_insert(0);
                *count += 1;
                if *count > 1 {
                    let stem = filename
                        .strip_suffix(".js")
                        .or_else(|| filename.strip_suffix(".JS"))
                        .unwrap_or(&filename);
                    item["filename"] = Value::String(format!("{stem}-{count}.js"));
                }
                out.push(item);
            }
        }
        out
    }

    pub async fn reinit(&self, id: &str) -> Result<Value, String> {
        let entry = self.get_entry_snapshot(Some(id))?;
        let (status, error, sources, update_alert) =
            match sandbox::init_lx_script(&entry.raw_script, &entry.meta, self.mem_limit_bytes).await
            {
                Ok(res) => ("ready".to_string(), None, res.sources, res.update_alert),
                Err(err) => ("error".to_string(), Some(err), json!({}), None),
            };

        let mut summary = json!({});
        if let Ok(mut st) = self.state.write() {
            if let Some(target) = st.entries.iter_mut().find(|e| e.id == id) {
                target.status = status;
                target.error = error;
                target.sources = sources;
                target.update_alert = update_alert;
                summary = target.summary();
            }
        }
        self.persist();
        Ok(summary)
    }

    pub async fn resolve_music_url(
        &self,
        source_id: Option<&str>,
        platform: &str,
        quality: &str,
        music_info: &Value,
    ) -> Result<(String, String, String), String> {
        let entry = self.get_entry_snapshot(source_id)?;
        let source_cfg = entry
            .sources
            .get(platform)
            .ok_or_else(|| format!("音源「{}」不支持平台: {platform}", entry.meta.name))?;

        let qualitys: Vec<String> = source_cfg
            .get("qualitys")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .filter(|v: &Vec<String>| !v.is_empty())
            .unwrap_or_else(|| vec!["128k".to_string(), "320k".to_string()]);

        let raw_id = music_info
            .get("songmid")
            .or_else(|| music_info.get("hash"))
            .or_else(|| music_info.get("id"))
            .and_then(|v| {
                v.as_str()
                    .map(|s| s.to_string())
                    .or_else(|| v.as_i64().map(|n| n.to_string()))
            })
            .unwrap_or_default();

        let interval_str = match music_info.get("interval") {
            Some(Value::String(s)) if s.contains(':') => s.clone(),
            Some(v) => {
                let ms = v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())).unwrap_or(0);
                if ms > 0 {
                    format!("{:02}:{:02}", ms / 60000, (ms % 60000) / 1000)
                } else {
                    String::new()
                }
            }
            None => String::new(),
        };

        let mut normalized = music_info.clone();
        if let Some(obj) = normalized.as_object_mut() {
            obj.insert("songmid".to_string(), Value::String(raw_id.clone()));
            obj.insert("id".to_string(), Value::String(raw_id.clone()));
            let hash_val = obj
                .get("hash")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .unwrap_or_else(|| raw_id.clone());
            obj.insert("hash".to_string(), Value::String(hash_val));
            let media_mid = obj
                .get("strMediaMid")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .unwrap_or_else(|| raw_id.clone());
            obj.insert("strMediaMid".to_string(), Value::String(media_mid));
            obj.insert("interval".to_string(), Value::String(interval_str));
        }

        let descending = ["flac24bit", "flac", "320k", "128k"];
        let mut ordered: Vec<String> = Vec::new();
        if qualitys.iter().any(|q| q == quality) {
            ordered.push(quality.to_string());
        }
        if let Some(start_idx) = descending.iter().position(|&q| q == quality) {
            for &cand in &descending[start_idx + 1..] {
                if qualitys.iter().any(|q| q == cand) && !ordered.iter().any(|o| o == cand) {
                    ordered.push(cand.to_string());
                }
            }
        }
        for q in qualitys.iter().rev() {
            if !ordered.iter().any(|o| o == q) {
                ordered.push(q.clone());
            }
        }

        let mut last_err = "当前音源解析失败，请尝试切换其他平台或音源".to_string();
        for q in ordered {
            let payload = json!({
                "source": platform,
                "action": "musicUrl",
                "info": {
                    "type": q,
                    "musicInfo": normalized,
                }
            });
            match sandbox::resolve_lx_music_url(
                &entry.raw_script,
                &entry.meta,
                payload,
                self.mem_limit_bytes,
            )
            .await
            {
                Ok(url) if url.starts_with("http") => {
                    return Ok((url, q, entry.meta.name));
                }
                Ok(_) => last_err = "音源未返回有效音频 URL".to_string(),
                Err(e) => last_err = e,
            }
        }
        Err(last_err)
    }
}

pub fn router(mgr: LxManager) -> Router {
    Router::new()
        .route("/api/lx/sources", get(list_handler))
        .route("/api/lx/import", post(import_handler))
        .route("/api/lx/active", post(active_handler))
        .route("/api/lx/sources/{id}", delete(remove_handler))
        .route("/api/lx/sources/{id}/export", get(export_handler))
        .route("/api/lx/export-all", get(export_all_handler))
        .route("/api/lx/reinit/{id}", post(reinit_handler))
        .route("/api/lx/music-url", post(music_url_handler))
        .route("/api/lx/search", get(search::search_handler))
        .with_state(mgr)
}

async fn list_handler(State(mgr): State<LxManager>) -> impl IntoResponse {
    Json(mgr.list())
}

#[derive(Debug, Deserialize)]
struct ImportReq {
    script: Option<String>,
    url: Option<String>,
    filename: Option<String>,
}

async fn import_handler(State(mgr): State<LxManager>, Json(body): Json<ImportReq>) -> Response {
    let res = if let Some(url) = body.url.filter(|u| !u.trim().is_empty()) {
        mgr.import_from_url(&url).await
    } else {
        mgr.import_script(
            body.script.as_deref().unwrap_or(""),
            body.filename.as_deref().unwrap_or(""),
        )
        .await
    };
    match res {
        Ok(source) => {
            let mut out = mgr.list();
            out["ok"] = Value::Bool(true);
            out["source"] = source;
            Json(out).into_response()
        }
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": e })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
struct ActiveReq {
    id: Option<String>,
}

async fn active_handler(State(mgr): State<LxManager>, Json(body): Json<ActiveReq>) -> Response {
    match mgr.set_active(body.id.filter(|s| !s.trim().is_empty())) {
        Ok(()) => {
            let mut out = mgr.list();
            out["ok"] = Value::Bool(true);
            Json(out).into_response()
        }
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": e })),
        )
            .into_response(),
    }
}

async fn remove_handler(
    State(mgr): State<LxManager>,
    AxumPath(id): AxumPath<String>,
) -> impl IntoResponse {
    mgr.remove(&id);
    let mut out = mgr.list();
    out["ok"] = Value::Bool(true);
    Json(out)
}

async fn export_handler(
    State(mgr): State<LxManager>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    match mgr.export_source(&id) {
        Ok(mut data) => {
            data["ok"] = Value::Bool(true);
            Json(data).into_response()
        }
        Err(e) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "ok": false, "error": e })),
        )
            .into_response(),
    }
}

async fn export_all_handler(State(mgr): State<LxManager>) -> impl IntoResponse {
    Json(json!({ "ok": true, "sources": mgr.export_all() }))
}

async fn reinit_handler(
    State(mgr): State<LxManager>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    match mgr.reinit(&id).await {
        Ok(source) => {
            let mut out = mgr.list();
            out["ok"] = Value::Bool(true);
            out["source"] = source;
            Json(out).into_response()
        }
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": e })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MusicUrlReq {
    source_id: Option<String>,
    platform: Option<String>,
    quality: Option<String>,
    music_info: Option<Value>,
}

async fn music_url_handler(State(mgr): State<LxManager>, Json(body): Json<MusicUrlReq>) -> Response {
    let Some(music_info) = body.music_info else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "missing musicInfo" })),
        )
            .into_response();
    };
    let platform = body.platform.unwrap_or_else(|| "wy".to_string());
    let quality = body.quality.unwrap_or_else(|| "320k".to_string());
    match mgr
        .resolve_music_url(body.source_id.as_deref(), &platform, &quality, &music_info)
        .await
    {
        Ok((url, resolved_q, source_name)) => Json(json!({
            "ok": true,
            "url": url,
            "quality": resolved_q,
            "sourceName": source_name,
        }))
        .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": e })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn imports_activates_exports_and_removes_sources() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("melo-lx-mgr-test-{nanos}"));
        let paths = MeloPaths::from_root(root.clone());
        paths.init_and_migrate(&[]);
        let mgr = LxManager::new(&paths);

        let script = r#"/*
 * @name 同名源
 */
lx.send(lx.EVENT_NAMES.inited, { status: true, sources: { wy: { name: 'wy', qualitys: ['128k'] } } });"#;
        let s1 = mgr.import_script(script, "a.js").await.unwrap();
        let id1 = s1["id"].as_str().unwrap().to_string();
        assert_eq!(s1["status"], "ready");

        tokio::time::sleep(Duration::from_millis(5)).await;
        let s2 = mgr.import_script(script, "b.js").await.unwrap();
        let id2 = s2["id"].as_str().unwrap().to_string();

        let exported = mgr.export_all();
        assert_eq!(exported.len(), 2);
        assert_eq!(exported[0]["filename"], "同名源.js");
        assert_eq!(exported[1]["filename"], "同名源-2.js");

        mgr.set_active(Some(id1.clone())).unwrap();
        assert_eq!(mgr.list()["activeId"], id1);

        mgr.remove(&id1);
        assert_eq!(mgr.list()["activeId"], id2);
        assert_eq!(mgr.list()["sources"].as_array().unwrap().len(), 1);

        let _ = fs::remove_dir_all(&root);
    }
}
