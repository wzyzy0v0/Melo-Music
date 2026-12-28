use crate::security;
use crate::server::media::MediaService;
use crate::server::paths::MeloPaths;
use axum::{
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use walkdir::WalkDir;

const MAX_CACHED_STEMS: usize = 14;
const UV_RELEASE_URLS: &[&str] = &[
    "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip",
    "https://gh-proxy.com/https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip",
];

const WORKER_PYTHON_SOURCE: &str = r#"import json
import os
import subprocess
import sys
from pathlib import Path

def run_beat_this(audio_path: str):
    result = {"bpm": 0.0, "beats": [], "downbeats": [], "beatEngine": "none"}
    try:
        from beat_this.inference import File2Beats
        f2b = File2Beats(checkpoint_path="final0", device="cpu", dbn=False)
        beats, downbeats = f2b(audio_path)
        beats_list = [round(float(x), 3) for x in beats] if beats is not None else []
        downbeats_list = [round(float(x), 3) for x in downbeats] if downbeats is not None else []
        bpm = 0.0
        if len(beats_list) >= 4:
            diffs = [beats_list[i+1] - beats_list[i] for i in range(len(beats_list)-1)]
            diffs = [d for d in diffs if 0.25 <= d <= 1.2]
            if diffs:
                diffs.sort()
                med = diffs[len(diffs)//2]
                if med > 0:
                    bpm = round(60.0 / med, 1)
        result = {
            "bpm": bpm,
            "beats": beats_list,
            "downbeats": downbeats_list,
            "beatEngine": "beat_this",
        }
    except Exception as e:
        result["beatError"] = str(e)[:160]
    return result

def run_demucs_4stem(audio_path: str, out_dir: str):
    cmd = [
        sys.executable, "-m", "demucs",
        "-n", "htdemucs",
        "--out", out_dir,
        audio_path,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError((proc.stderr or proc.stdout or f"demucs exit {proc.returncode}")[-300:])

def main():
    if len(sys.argv) < 4:
        print("usage: melo_ultra_worker.py <audio_path> <out_dir> <meta_json_out>", file=sys.stderr)
        sys.exit(2)
    audio_path = sys.argv[1]
    out_dir = sys.argv[2]
    meta_out = sys.argv[3]
    os.makedirs(out_dir, exist_ok=True)
    beat_info = run_beat_this(audio_path)
    run_demucs_4stem(audio_path, out_dir)
    Path(meta_out).write_text(json.dumps(beat_info, ensure_ascii=False), encoding="utf-8")

if __name__ == "__main__":
    main()
"#;

#[derive(Debug, Clone, Default)]
struct SetupState {
    installing: bool,
    progress: u32,
    stage: String,
    last_log: String,
    error: String,
}

#[derive(Clone)]
pub struct AiStemService {
    base_dir: PathBuf,
    ai_bin_dir: PathBuf,
    ai_env_dir: PathBuf,
    stems_cache_dir: PathBuf,
    worker_script_path: PathBuf,
    gateway_port: u16,
    auth_token: Arc<str>,
    setup: Arc<Mutex<SetupState>>,
    active_jobs: Arc<Mutex<HashSet<String>>>,
}

fn sanitized_cmd(program: &str) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(program);
    cmd.env_remove("MELO_VAULT_KEY")
        .env_remove("MELO_SIDECAR_TOKEN");
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x08000000);
    }
    cmd
}

async fn run_probe(program: &str, args: &[&str], timeout_secs: u64) -> Option<String> {
    let out = tokio::time::timeout(
        Duration::from_secs(timeout_secs),
        sanitized_cmd(program).args(args).output(),
    )
    .await
    .ok()?
    .ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() {
        Some(String::from_utf8_lossy(&out.stderr).trim().to_string())
    } else {
        Some(s)
    }
}

pub fn sanitize_stem_key(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_hexdigit())
        .collect::<String>()
        .to_ascii_lowercase()
}

pub fn resolve_stem_filename(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "vocals" => "vocals.wav",
        "drums" => "drums.wav",
        "bass" => "bass.wav",
        _ => "other.wav",
    }
}

impl AiStemService {
    pub fn new(paths: &MeloPaths, gateway_port: u16, auth_token: String) -> Self {
        let base_dir = paths.data_dir.clone();
        Self {
            ai_bin_dir: base_dir.join("ai-bin"),
            ai_env_dir: base_dir.join("ai-env"),
            stems_cache_dir: paths.stem_cache_dir.clone(),
            worker_script_path: base_dir.join("melo_ultra_worker.py"),
            base_dir,
            gateway_port,
            auth_token: Arc::<str>::from(auth_token),
            setup: Arc::new(Mutex::new(SetupState::default())),
            active_jobs: Arc::new(Mutex::new(HashSet::new())),
        }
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

    fn cache_stats(&self) -> (usize, u64) {
        if !self.stems_cache_dir.exists() {
            return (0, 0);
        }
        let mut count = 0usize;
        let mut bytes = 0u64;
        if let Ok(entries) = fs::read_dir(&self.stems_cache_dir) {
            for ent in entries.flatten() {
                let p = ent.path();
                if p.is_dir() && p.join("vocals.wav").is_file() {
                    count += 1;
                    for sub in WalkDir::new(&p).into_iter().flatten() {
                        if let Ok(m) = sub.metadata() {
                            if m.is_file() {
                                bytes += m.len();
                            }
                        }
                    }
                }
            }
        }
        (count, bytes)
    }

    fn prune_old_stems(&self) {
        let Ok(entries) = fs::read_dir(&self.stems_cache_dir) else {
            return;
        };
        let mut dirs: Vec<(PathBuf, SystemTime)> = entries
            .flatten()
            .filter_map(|e| {
                let p = e.path();
                if !p.is_dir() {
                    return None;
                }
                let mtime = fs::metadata(&p).ok()?.modified().unwrap_or(UNIX_EPOCH);
                Some((p, mtime))
            })
            .collect();
        if dirs.len() <= MAX_CACHED_STEMS {
            return;
        }
        dirs.sort_by_key(|(_, t)| *t);
        let drop_n = dirs.len() - MAX_CACHED_STEMS;
        for (d, _) in dirs.into_iter().take(drop_n) {
            let _ = fs::remove_dir_all(d);
        }
    }

    async fn resolve_uv(&self) -> Option<String> {
        let local_uv = self.ai_bin_dir.join("uv.exe");
        if local_uv.is_file() {
            return Some(local_uv.to_string_lossy().to_string());
        }
        if run_probe("uv", &["--version"], 3).await.is_some() {
            return Some("uv".to_string());
        }
        None
    }

    async fn probe_python_packages(py_cmd: &str) -> (bool, bool) {
        let code = r#"import importlib.util as u; print("D=" + str(bool(u.find_spec("demucs"))) + ";B=" + str(bool(u.find_spec("beat_this"))))"#;
        let Some(out) = run_probe(py_cmd, &["-c", code], 6).await else {
            return (false, false);
        };
        (out.contains("D=True"), out.contains("B=True"))
    }

    async fn detect_env(&self) -> (Value, Option<String>, bool) {
        let venv_python = self.ai_env_dir.join("Scripts").join("python.exe");
        let mut worker_python: Option<String> = None;
        let mut has_demucs = false;
        let mut has_beat_this = false;
        let mut engine = String::new();
        let mut python_found = false;
        let mut python_version = String::new();

        if venv_python.is_file() {
            let py_str = venv_python.to_string_lossy().to_string();
            python_found = true;
            if let Some(v) = run_probe(&py_str, &["--version"], 4).await {
                python_version = v;
            }
            let (d, b) = Self::probe_python_packages(&py_str).await;
            if d {
                has_demucs = true;
                has_beat_this = b;
                worker_python = Some(py_str);
                engine = if b {
                    "htdemucs + beat_this".to_string()
                } else {
                    "htdemucs".to_string()
                };
            }
        }

        if worker_python.is_none() {
            if let Some(v) = run_probe("python", &["--version"], 4).await {
                python_found = true;
                python_version = v;
                let (d, b) = Self::probe_python_packages("python").await;
                if d {
                    has_demucs = true;
                    has_beat_this = b;
                    worker_python = Some("python".to_string());
                    engine = if b {
                        "htdemucs + beat_this (system)".to_string()
                    } else {
                        "htdemucs (system)".to_string()
                    };
                }
            }
        }

        let uv_ready = self.resolve_uv().await.is_some();
        let ffmpeg_found = run_probe("ffmpeg", &["-version"], 4).await.is_some();
        let (cache_count, cache_bytes) = self.cache_stats();
        let st = self.setup.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let ready = has_demucs && worker_python.is_some();

        let status = json!({
            "ready": ready,
            "hasDemucs": has_demucs,
            "hasBeatThis": has_beat_this,
            "engine": engine,
            "model": "htdemucs",
            "pythonFound": python_found,
            "pythonVersion": python_version,
            "uvReady": uv_ready,
            "ffmpegFound": ffmpeg_found,
            "cacheCount": cache_count,
            "cacheBytes": cache_bytes,
            "installing": st.installing,
            "progress": st.progress,
            "stage": st.stage,
            "lastLog": st.last_log,
            "error": st.error,
        });
        (status, worker_python, ffmpeg_found)
    }

    fn set_setup(&self, progress: u32, stage: &str, last_log: &str, error: &str) {
        if let Ok(mut st) = self.setup.lock() {
            st.progress = progress;
            st.stage = stage.to_string();
            if !last_log.is_empty() {
                st.last_log = last_log.chars().take(140).collect();
            }
            st.error = error.to_string();
        }
    }

    async fn run_setup(&self) {
        {
            let mut st = self.setup.lock().unwrap_or_else(|e| e.into_inner());
            if st.installing {
                return;
            }
            st.installing = true;
            st.progress = 3;
            st.stage = "正在准备可选外部运行时 uv…".to_string();
            st.last_log.clear();
            st.error.clear();
        }

        let res: Result<(), String> = async {
            let uv_cmd = if let Some(existing) = self.resolve_uv().await {
                existing
            } else {
                fs::create_dir_all(&self.ai_bin_dir).map_err(|e| e.to_string())?;
                let zip_path = self.ai_bin_dir.join("uv.zip");
                let mut ok = false;
                let mut last_err = String::new();
                for &url in UV_RELEASE_URLS {
                    match security::safe_get_following_redirects(url, true, Duration::from_secs(60))
                        .await
                    {
                        Ok(resp) if resp.status().is_success() => {
                            if let Ok(bytes) = resp.bytes().await {
                                if bytes.len() > 512 * 1024 && fs::write(&zip_path, &bytes).is_ok() {
                                    ok = true;
                                    break;
                                }
                            }
                        }
                        Ok(resp) => last_err = format!("HTTP {}", resp.status()),
                        Err(e) => last_err = e,
                    }
                }
                if !ok {
                    return Err(format!("无法拉取便携运行时管理器 uv：{last_err}"));
                }
                self.set_setup(22, "正在解压 uv…", "", "");
                let expand = format!(
                    "Expand-Archive -Path '{}' -DestinationPath '{}' -Force",
                    zip_path.to_string_lossy().replace('\'', "''"),
                    self.ai_bin_dir.to_string_lossy().replace('\'', "''")
                );
                let out = sanitized_cmd("powershell")
                    .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &expand])
                    .output()
                    .await
                    .map_err(|e| format!("解压 uv 失败: {e}"))?;
                let _ = fs::remove_file(&zip_path);
                if !out.status.success() {
                    return Err("解压 uv.exe 失败".to_string());
                }
                let local_uv = self.ai_bin_dir.join("uv.exe");
                if !local_uv.is_file() {
                    return Err("未在压缩包中找到 uv.exe".to_string());
                }
                local_uv.to_string_lossy().to_string()
            };

            self.set_setup(30, "正在创建隔离 Python 3.11 环境…", "", "");
            let env_str = self.ai_env_dir.to_string_lossy().to_string();
            let venv_out = sanitized_cmd(&uv_cmd)
                .args(["venv", &env_str, "--python", "3.11"])
                .output()
                .await
                .map_err(|e| format!("创建 venv 失败: {e}"))?;
            if !venv_out.status.success() {
                let err_txt = String::from_utf8_lossy(&venv_out.stderr);
                return Err(format!("创建 Python 环境失败: {}", err_txt.trim()));
            }

            let venv_py = self
                .ai_env_dir
                .join("Scripts")
                .join("python.exe")
                .to_string_lossy()
                .to_string();

            self.set_setup(55, "正在安装 demucs 音轨分离组件…", "", "");
            let demucs_out = sanitized_cmd(&uv_cmd)
                .args(["pip", "install", "--python", &venv_py, "demucs"])
                .output()
                .await
                .map_err(|e| format!("安装 demucs 失败: {e}"))?;
            if !demucs_out.status.success() {
                let err_txt = String::from_utf8_lossy(&demucs_out.stderr);
                return Err(format!("安装 demucs 失败: {}", err_txt.trim()));
            }

            self.set_setup(82, "正在安装 beat_this 节拍分析组件…", "", "");
            let _ = sanitized_cmd(&uv_cmd)
                .args(["pip", "install", "--python", &venv_py, "beat_this"])
                .output()
                .await;

            self.set_setup(100, "组件已就绪", "", "");
            Ok(())
        }
        .await;

        if let Err(err) = res {
            self.set_setup(0, "安装失败", "", &err);
        }
        if let Ok(mut st) = self.setup.lock() {
            st.installing = false;
        }
    }

    fn build_stems_payload(&self, key: &str, meta: &Value) -> Value {
        json!({
            "ok": true,
            "ready": true,
            "key": key,
            "offsetSec": meta.get("offsetSec").and_then(|v| v.as_f64()).unwrap_or(0.0),
            "bpm": meta.get("bpm").and_then(|v| v.as_f64()).unwrap_or(0.0),
            "beats": meta.get("beats").cloned().unwrap_or_else(|| json!([])),
            "downbeats": meta.get("downbeats").cloned().unwrap_or_else(|| json!([])),
            "beatEngine": meta.get("beatEngine").and_then(|v| v.as_str()).unwrap_or("none"),
            "vocalsUrl": self.append_token(format!("http://127.0.0.1:{}/api/automix/stem-file?key={key}&stem=vocals", self.gateway_port)),
            "drumsUrl": self.append_token(format!("http://127.0.0.1:{}/api/automix/stem-file?key={key}&stem=drums", self.gateway_port)),
            "bassUrl": self.append_token(format!("http://127.0.0.1:{}/api/automix/stem-file?key={key}&stem=bass", self.gateway_port)),
            "otherUrl": self.append_token(format!("http://127.0.0.1:{}/api/automix/stem-file?key={key}&stem=other", self.gateway_port)),
        })
    }
}

pub fn router(svc: AiStemService) -> Router {
    Router::new()
        .route("/api/automix/ai-status", get(status_handler))
        .route("/api/automix/ai-setup", post(setup_handler))
        .route("/api/automix/clear-cache", post(clear_cache_handler))
        .route("/api/automix/stem-file", get(stem_file_handler))
        .route("/api/automix/stems", post(stems_handler))
        .with_state(svc)
}

async fn status_handler(State(svc): State<AiStemService>) -> impl IntoResponse {
    let (status, _, _) = svc.detect_env().await;
    Json(status)
}

async fn setup_handler(State(svc): State<AiStemService>) -> impl IntoResponse {
    let already = svc
        .setup
        .lock()
        .map(|st| st.installing)
        .unwrap_or(false);
    if !already {
        let cloned = svc.clone();
        tokio::spawn(async move {
            cloned.run_setup().await;
        });
    }
    Json(json!({ "ok": true, "installing": true }))
}

async fn clear_cache_handler(State(svc): State<AiStemService>) -> Response {
    if svc.stems_cache_dir.exists() {
        if let Err(e) = fs::remove_dir_all(&svc.stems_cache_dir) {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "ok": false, "error": e.to_string() })),
            )
                .into_response();
        }
    }
    let _ = fs::create_dir_all(&svc.stems_cache_dir);
    Json(json!({ "ok": true })).into_response()
}

#[derive(Debug, Deserialize)]
struct StemFileQuery {
    key: Option<String>,
    stem: Option<String>,
}

async fn stem_file_handler(
    State(svc): State<AiStemService>,
    Query(q): Query<StemFileQuery>,
    headers: HeaderMap,
) -> Response {
    let key = sanitize_stem_key(q.key.as_deref().unwrap_or(""));
    if key.is_empty() {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let stem_file = resolve_stem_filename(q.stem.as_deref().unwrap_or("other"));
    let path = svc.stems_cache_dir.join(&key).join(stem_file);
    if !path.is_file() {
        return StatusCode::NOT_FOUND.into_response();
    }
    MediaService::stream_file_with_range(&path, "audio/wav", &headers).await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StemsReq {
    track_id: Option<String>,
    audio_url: Option<String>,
    local_path: Option<String>,
    mode: Option<String>,
    duration_sec: Option<f64>,
}

async fn stems_handler(State(svc): State<AiStemService>, Json(body): Json<StemsReq>) -> Response {
    let track_id = body.track_id.unwrap_or_default().trim().to_string();
    if track_id.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "Missing trackId" })),
        )
            .into_response();
    }
    let mode = body.mode.unwrap_or_else(|| "outro".to_string());
    let (_, worker_py_opt, ffmpeg_found) = svc.detect_env().await;
    let Some(worker_py) = worker_py_opt else {
        return Json(json!({
            "ok": false,
            "ready": false,
            "error": "Ultra AI 分轨组件未安装（可选外部 Python 组件）",
        }))
        .into_response();
    };

    let mut hasher = Sha1::new();
    hasher.update(format!("4stem|{track_id}|{mode}").as_bytes());
    let key = hex::encode(hasher.finalize())[..16].to_string();
    let cache_target = svc.stems_cache_dir.join(&key);
    let meta_path = cache_target.join("meta.json");

    let all_ready = ["vocals.wav", "drums.wav", "bass.wav", "other.wav"]
        .iter()
        .all(|f| cache_target.join(f).is_file());
    if all_ready {
        let meta = fs::read_to_string(&meta_path)
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .unwrap_or_else(|| json!({}));
        return Json(svc.build_stems_payload(&key, &meta)).into_response();
    }

    let claimed = svc
        .active_jobs
        .lock()
        .map(|mut g| g.insert(key.clone()))
        .unwrap_or(false);
    if !claimed {
        return Json(json!({ "ok": false, "busy": true, "error": "该曲目分轨任务正在进行中" }))
            .into_response();
    }

    let work_dir = svc.base_dir.join("ai-work").join(&key);
    let res: Result<Value, String> = async {
        let _ = fs::remove_dir_all(&work_dir);
        fs::create_dir_all(&work_dir).map_err(|e| e.to_string())?;
        fs::create_dir_all(&cache_target).map_err(|e| e.to_string())?;
        fs::write(&svc.worker_script_path, WORKER_PYTHON_SOURCE).map_err(|e| e.to_string())?;

        // Prepare input audio
        let raw_audio_path = if let Some(lp) = body.local_path.filter(|p| Path::new(p).is_file()) {
            PathBuf::from(lp)
        } else if let Some(url) = body
            .audio_url
            .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
        {
            let resp =
                security::safe_get_following_redirects(&url, false, Duration::from_secs(60))
                    .await?;
            if !resp.status().is_success() {
                return Err(format!("下载音频失败: HTTP {}", resp.status()));
            }
            let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
            let dst = work_dir.join("source.audio");
            fs::write(&dst, bytes).map_err(|e| e.to_string())?;
            dst
        } else {
            return Err("Missing audio source".to_string());
        };

        let mut offset_sec = 0.0f64;
        let input_path = if ffmpeg_found {
            let sliced = work_dir.join("slice.wav");
            let dur = body.duration_sec.unwrap_or(0.0);
            let mut cmd = sanitized_cmd("ffmpeg");
            cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
            if mode == "outro" && dur > 32.0 {
                offset_sec = (dur - 28.0).max(0.0);
                cmd.args(["-ss", &format!("{offset_sec:.2}"), "-i"])
                    .arg(&raw_audio_path)
                    .args(["-t", "28"]);
            } else if mode == "intro" {
                cmd.arg("-i").arg(&raw_audio_path).args(["-t", "26"]);
            } else {
                cmd.arg("-i").arg(&raw_audio_path);
            }
            cmd.args(["-ac", "2", "-ar", "44100"]).arg(&sliced);
            let ff_out = cmd.output().await.map_err(|e| format!("ffmpeg 切片失败: {e}"))?;
            if !ff_out.status.success() {
                return Err("ffmpeg 切片失败".to_string());
            }
            sliced
        } else {
            raw_audio_path
        };

        let out_dir = work_dir.join("out");
        let meta_out = work_dir.join("meta.json");
        let py_out = sanitized_cmd(&worker_py)
            .arg(&svc.worker_script_path)
            .arg(&input_path)
            .arg(&out_dir)
            .arg(&meta_out)
            .output()
            .await
            .map_err(|e| format!("执行分轨脚本失败: {e}"))?;
        if !py_out.status.success() {
            let err_s = String::from_utf8_lossy(&py_out.stderr);
            return Err(format!("音轨分离失败: {}", err_s.trim()));
        }

        // Locate 4 separated wav files
        let mut found: [Option<PathBuf>; 4] = [None, None, None, None];
        for ent in WalkDir::new(&out_dir).into_iter().flatten() {
            if !ent.file_type().is_file() {
                continue;
            }
            let name = ent.file_name().to_string_lossy().to_ascii_lowercase();
            match name.as_str() {
                "vocals.wav" => found[0] = Some(ent.path().to_path_buf()),
                "drums.wav" => found[1] = Some(ent.path().to_path_buf()),
                "bass.wav" => found[2] = Some(ent.path().to_path_buf()),
                "other.wav" => found[3] = Some(ent.path().to_path_buf()),
                _ => {}
            }
        }
        let targets = ["vocals.wav", "drums.wav", "bass.wav", "other.wav"];
        for (opt, target_name) in found.into_iter().zip(targets.iter()) {
            let src = opt.ok_or_else(|| format!("分轨输出缺少 {target_name}"))?;
            fs::copy(&src, cache_target.join(target_name)).map_err(|e| e.to_string())?;
        }

        let mut meta = fs::read_to_string(&meta_out)
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .unwrap_or_else(|| json!({}));
        meta["offsetSec"] = json!(offset_sec);
        let _ = fs::write(&meta_path, meta.to_string());
        svc.prune_old_stems();
        Ok(svc.build_stems_payload(&key, &meta))
    }
    .await;

    let _ = fs::remove_dir_all(&work_dir);
    if let Ok(mut g) = svc.active_jobs.lock() {
        g.remove(&key);
    }

    match res {
        Ok(payload) => Json(payload).into_response(),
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

    #[test]
    fn sanitizes_stem_key_and_resolves_allowed_filenames() {
        assert_eq!(sanitize_stem_key("../ab12cd!!34"), "ab12cd34");
        assert_eq!(resolve_stem_filename("vocals"), "vocals.wav");
        assert_eq!(resolve_stem_filename("DRUMS"), "drums.wav");
        assert_eq!(resolve_stem_filename("bass"), "bass.wav");
        assert_eq!(resolve_stem_filename("../../etc/passwd"), "other.wav");
    }

    #[test]
    fn computes_stem_cache_stats_accurately() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("melo-stem-test-{nanos}"));
        let paths = MeloPaths::from_root(root.clone());
        paths.init_and_migrate(&[]);
        let svc = AiStemService::new(&paths, 41920, "tok".to_string());

        let item_dir = paths.stem_cache_dir.join("abcdef0123456789");
        fs::create_dir_all(&item_dir).unwrap();
        fs::write(item_dir.join("vocals.wav"), vec![0u8; 1024]).unwrap();

        let (cnt, bytes) = svc.cache_stats();
        assert_eq!(cnt, 1);
        assert_eq!(bytes, 1024);

        let _ = fs::remove_dir_all(&root);
    }
}
