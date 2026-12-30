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
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const LX_URL_CACHE_TTL: Duration = Duration::from_secs(5 * 60);
const LX_URL_CACHE_MAX: usize = 120;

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
    warm_workers: Arc<Mutex<HashMap<String, sandbox::LxWarmWorker>>>,
    url_cache: Arc<RwLock<HashMap<String, (Instant, String, String, String)>>>,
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
            warm_workers: Arc::new(Mutex::new(HashMap::new())),
            url_cache: Arc::new(RwLock::new(HashMap::new())),
        };
        mgr.load_saved();
        mgr
    }

    fn invalidate_runtime_for(&self, id: &str) {
        if let Ok(mut w) = self.warm_workers.lock() {
            w.remove(id);
        }
        if let Ok(mut c) = self.url_cache.write() {
            let prefix = format!("{id}:");
            c.retain(|k, _| !k.starts_with(&prefix));
        }
    }

    fn get_or_spawn_worker(&self, entry: &LxEntry) -> Result<sandbox::LxWarmWorker, String> {
        let mut guard = self.warm_workers.lock().map_err(|_| "沙箱池锁异常".to_string())?;
        if let Some(existing) = guard.get(&entry.id) {
            return Ok(existing.clone());
        }
        let worker = sandbox::LxWarmWorker::spawn(
            entry.raw_script.clone(),
            entry.meta.clone(),
            self.mem_limit_bytes,
        )?;
        guard.insert(entry.id.clone(), worker.clone());
        Ok(worker)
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
        self.invalidate_runtime_for(id);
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
        self.invalidate_runtime_for(id);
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

        let cache_key = format!("{}:{}:{}:{}", entry.id, platform, raw_id, quality);
        if !raw_id.is_empty() {
            if let Ok(c) = self.url_cache.read() {
                if let Some((exp, cached_url, cached_q, cached_name)) = c.get(&cache_key) {
                    if *exp > Instant::now() {
                        return Ok((cached_url.clone(), cached_q.clone(), cached_name.clone()));
                    }
                }
            }
        }

        let worker = self.get_or_spawn_worker(&entry)?;
        let resolved = match worker
            .resolve(platform.to_string(), normalized.clone(), ordered.clone(), 16)
            .await
        {
            Ok(ok) => Ok(ok),
            Err(e) if e.contains("通道已关闭") || e.contains("未返回结果") => {
                self.invalidate_runtime_for(&entry.id);
                let fresh = self.get_or_spawn_worker(&entry)?;
                fresh.resolve(platform.to_string(), normalized, ordered, 16).await
            }
            Err(e) => Err(e),
        };

        match resolved {
            Ok((url, matched_q)) => {
                let normalized_url = crate::audio_engine::source::normalize_netease_cdn_url(&url);
                if !raw_id.is_empty() {
                    if let Ok(mut c) = self.url_cache.write() {
                        if c.len() >= LX_URL_CACHE_MAX && !c.contains_key(&cache_key) {
                            if let Some(oldest) = c
                                .iter()
                                .min_by_key(|(_, (exp, _, _, _))| *exp)
                                .map(|(k, _)| k.clone())
                            {
                                c.remove(&oldest);
                            }
                        }
                        c.insert(
                            cache_key,
                            (
                                Instant::now() + LX_URL_CACHE_TTL,
                                normalized_url.clone(),
                                matched_q.clone(),
                                entry.meta.name.clone(),
                            ),
                        );
                    }
                }
                Ok((normalized_url, matched_q, entry.meta.name))
            }
            Err(e) => Err(e),
        }
    }

    pub async fn probe_source(&self, id: &str) -> Value {
        let started = Instant::now();
        let entry = match self.get_entry_snapshot(Some(id)) {
            Ok(e) => e,
            Err(e) => {
                return json!({
                    "id": id,
                    "name": id,
                    "reachable": false,
                    "latencyMs": 0,
                    "platform": "",
                    "quality": "",
                    "reason": e,
                });
            }
        };

        let probe_targets: &[(&str, &str, &str, &str)] = &[
            ("wy", "186016", "晴天", "周杰伦"),
            ("tx", "0039MnYb0qxYhV", "晴天", "周杰伦"),
            ("kw", "228908", "晴天", "周杰伦"),
            ("kg", "C4F3A3D587B47F97E8D05B9D64579A5A", "晴天", "周杰伦"),
            ("mg", "60054701923", "晴天", "周杰伦"),
        ];
        let picked = probe_targets
            .iter()
            .find(|(p, _, _, _)| entry.sources.get(*p).is_some())
            .copied()
            .unwrap_or(("wy", "186016", "晴天", "周杰伦"));

        let (platform, song_id, title, singer) = picked;
        let music_info = json!({
            "name": title,
            "singer": singer,
            "albumName": "叶惠美",
            "songmid": song_id,
            "id": song_id,
            "hash": song_id,
            "strMediaMid": song_id,
            "interval": "04:29",
        });

        let qualitys: Vec<String> = entry
            .sources
            .get(platform)
            .and_then(|s| s.get("qualitys"))
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        let mut probe_tiers: Vec<String> = Vec::new();
        for cand in ["flac24bit", "flac", "320k", "128k"] {
            if qualitys.is_empty() || qualitys.iter().any(|q| q == cand) {
                probe_tiers.push(cand.to_string());
            }
        }
        if probe_tiers.is_empty() {
            probe_tiers.push("128k".to_string());
        }

        let worker = match self.get_or_spawn_worker(&entry) {
            Ok(w) => w,
            Err(e) => {
                return json!({
                    "id": entry.id,
                    "name": entry.meta.name,
                    "reachable": false,
                    "latencyMs": started.elapsed().as_millis() as u64,
                    "platform": platform,
                    "quality": "",
                    "verifiedQualities": [],
                    "reason": e,
                });
            }
        };

        let mut verified_qualities: Vec<Value> = Vec::new();
        let mut best_latency_ms: Option<u64> = None;
        let mut highest_ok_quality = String::new();
        let mut last_err = "上游音源无可用档位".to_string();
        let mut ok_summaries: Vec<String> = Vec::new();

        for tier in &probe_tiers {
            let tier_start = Instant::now();
            match worker
                .resolve(
                    platform.to_string(),
                    music_info.clone(),
                    vec![tier.clone()],
                    7,
                )
                .await
            {
                Ok((raw_url, _)) => {
                    let url = crate::audio_engine::source::normalize_netease_cdn_url(&raw_url);
                    match probe_audio_stream_meta(&url).await {
                        Ok(meta) => {
                            let ms = tier_start.elapsed().as_millis() as u64;
                            let is_lossless_req = tier == "flac" || tier == "flac24bit";
                            let fake_lossless = is_lossless_req
                                && (meta.format == "MP3"
                                    || (meta.size_mb > 0.0 && meta.size_mb < 12.0));
                            if best_latency_ms.map(|b| ms < b).unwrap_or(true) {
                                best_latency_ms = Some(ms);
                            }
                            if highest_ok_quality.is_empty() {
                                highest_ok_quality = tier.clone();
                            }
                            let label = if meta.size_mb > 0.0 {
                                if fake_lossless {
                                    format!("{tier}→{}(伪无损 {:.1}MB)", meta.format, meta.size_mb)
                                } else {
                                    format!("{tier}({} {:.1}MB)", meta.format, meta.size_mb)
                                }
                            } else {
                                format!("{tier}({})", meta.format)
                            };
                            ok_summaries.push(label);
                            verified_qualities.push(json!({
                                "quality": tier,
                                "ok": true,
                                "format": meta.format,
                                "sizeMB": (meta.size_mb * 10.0).round() / 10.0,
                                "latencyMs": ms,
                                "fakeLossless": fake_lossless,
                            }));
                        }
                        Err(reason) => {
                            last_err = reason.clone();
                            verified_qualities.push(json!({
                                "quality": tier,
                                "ok": false,
                                "format": "",
                                "sizeMB": 0.0,
                                "latencyMs": tier_start.elapsed().as_millis() as u64,
                                "fakeLossless": false,
                                "reason": reason,
                            }));
                        }
                    }
                }
                Err(e) => {
                    last_err = e.clone();
                    verified_qualities.push(json!({
                        "quality": tier,
                        "ok": false,
                        "format": "",
                        "sizeMB": 0.0,
                        "latencyMs": tier_start.elapsed().as_millis() as u64,
                        "fakeLossless": false,
                        "reason": e,
                    }));
                    // If the highest tier timed out or all upstreams failed, skip lower tiers quickly
                    if e.contains("all ") || e.contains("所有音源") {
                        break;
                    }
                }
            }
        }

        let reachable = !ok_summaries.is_empty();
        let latency_ms = best_latency_ms.unwrap_or_else(|| started.elapsed().as_millis() as u64);
        json!({
            "id": entry.id,
            "name": entry.meta.name,
            "reachable": reachable,
            "latencyMs": latency_ms,
            "platform": platform,
            "quality": highest_ok_quality,
            "verifiedQualities": verified_qualities,
            "reason": if reachable { ok_summaries.join(" · ") } else { last_err },
        })
    }

    pub async fn probe_all(&self) -> Vec<Value> {
        let ids: Vec<String> = self
            .state
            .read()
            .map(|st| st.entries.iter().map(|e| e.id.clone()).collect())
            .unwrap_or_default();
        let mut handles = Vec::with_capacity(ids.len());
        for id in ids {
            let mgr = self.clone();
            handles.push(tokio::spawn(async move { mgr.probe_source(&id).await }));
        }
        let mut results = Vec::with_capacity(handles.len());
        for h in handles {
            if let Ok(v) = h.await {
                results.push(v);
            }
        }
        results
    }
}

struct AudioProbeMeta {
    format: String,
    size_mb: f64,
}

fn sniff_audio_format(bytes: &[u8], ct: &str, url: &str) -> String {
    if bytes.len() >= 4 && &bytes[0..4] == b"fLaC" {
        return "FLAC".to_string();
    }
    if bytes.len() >= 8 && &bytes[4..8] == b"ftyp" {
        return "M4A".to_string();
    }
    if bytes.len() >= 4 && &bytes[0..4] == b"OggS" {
        return "OGG".to_string();
    }
    if bytes.len() >= 4 && &bytes[0..4] == b"RIFF" {
        return "WAV".to_string();
    }
    if (bytes.len() >= 3 && &bytes[0..3] == b"ID3")
        || (bytes.len() >= 2 && bytes[0] == 0xFF && (bytes[1] & 0xE0) == 0xE0)
    {
        return "MP3".to_string();
    }
    if ct.contains("flac") || url.to_ascii_lowercase().contains(".flac") {
        return "FLAC".to_string();
    }
    if ct.contains("mpeg") || url.to_ascii_lowercase().contains(".mp3") {
        return "MP3".to_string();
    }
    if ct.contains("mp4") || ct.contains("aac") || url.to_ascii_lowercase().contains(".m4a") {
        return "M4A".to_string();
    }
    "AUDIO".to_string()
}

fn parse_total_bytes_from_headers(headers: &reqwest::header::HeaderMap) -> u64 {
    if let Some(cr) = headers
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
    {
        if let Some((_, total_str)) = cr.rsplit_once('/') {
            if let Ok(total) = total_str.trim().parse::<u64>() {
                return total;
            }
        }
    }
    headers
        .get(reqwest::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
        .unwrap_or(0)
}

async fn probe_audio_stream_meta(url: &str) -> Result<AudioProbeMeta, String> {
    let valid_url = security::validate_remote_url_ssrf(url, false).await?;
    let host = crate::audio_engine::source::extract_host(valid_url.as_str());
    let mut builder = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
        .timeout(Duration::from_secs(5));
    if crate::audio_engine::source::is_cn_or_local_direct_host(&host) {
        builder = builder.no_proxy();
    }
    let client = builder.build().map_err(|e| format!("探测客户端错误: {e}"))?;
    let mut req = client
        .get(valid_url.clone())
        .header(reqwest::header::RANGE, "bytes=0-63");
    if let Some(referer) = crate::audio_engine::source::infer_referer_for_url(valid_url.as_str()) {
        req = req.header(reqwest::header::REFERER, referer);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("音频直链无法连接: {}", e.without_url()))?;
    let status = resp.status();
    if !(status.is_success() || status == StatusCode::PARTIAL_CONTENT) {
        return Err(format!("音频直链返回 HTTP {}", status.as_u16()));
    }
    let ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ct.contains("text/html") || ct.contains("application/json") || ct.contains("text/plain") {
        return Err("直链返回非音频页面/错误响应".to_string());
    }
    let total_bytes = parse_total_bytes_from_headers(resp.headers());
    let head = resp.bytes().await.unwrap_or_default();
    let format = sniff_audio_format(&head, &ct, valid_url.as_str());
    let size_mb = if total_bytes > 0 {
        total_bytes as f64 / (1024.0 * 1024.0)
    } else {
        0.0
    };
    Ok(AudioProbeMeta { format, size_mb })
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
        .route("/api/lx/probe", post(probe_handler))
        .route("/api/lx/music-url", post(music_url_handler))
        .route("/api/lx/search", get(search::search_handler))
        .with_state(mgr)
}

#[derive(Debug, Deserialize)]
struct ProbeReq {
    #[serde(rename = "sourceId")]
    source_id: Option<String>,
}

async fn probe_handler(
    State(mgr): State<LxManager>,
    body: Option<Json<ProbeReq>>,
) -> impl IntoResponse {
    let target = body
        .and_then(|b| b.0.source_id)
        .filter(|s| !s.trim().is_empty());
    let results = match target {
        Some(id) => vec![mgr.probe_source(&id).await],
        None => mgr.probe_all().await,
    };
    Json(json!({
        "ok": true,
        "results": results,
    }))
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
