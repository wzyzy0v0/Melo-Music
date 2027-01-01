use crate::audio_engine::decoder::open_symphonia;
use crate::audio_engine::source::AudioSourceSpec;
use crate::security;
use realfft::RealFftPlanner;
use rubato::{FftFixedInOut, Resampler};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::f32::consts::PI;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use symphonia::core::audio::SampleBuffer;
use tauri::{AppHandle, Emitter};

pub const CLAP_SAMPLE_RATE: u32 = 48_000;
pub const CLAP_WINDOW_SAMPLES: usize = 480_000; // 10 seconds at 48 kHz
pub const CLAP_N_FFT: usize = 1024;
pub const CLAP_HOP_LENGTH: usize = 480;
pub const CLAP_N_MELS: usize = 64;
pub const CLAP_FRAMES: usize = 1001; // floor(480000 / 480) + 1
pub const CLAP_FMIN: f32 = 50.0;
pub const CLAP_FMAX: f32 = 14_000.0;
pub const CLAP_DIM: usize = 512;

const MODEL_FILENAME: &str = "clap_audio.onnx";
const ORT_DLL_FILENAME: &str = "onnxruntime.dll";
const FP_CACHE_FILENAME: &str = "fingerprints_v1.bin";
const FP_MAGIC: &[u8; 8] = b"MELOCLP1";

const DEFAULT_PRIMARY_MODEL_URL: &str =
    "https://dl.wzy0v0.fun/melo/components/clap/clap_audio.onnx";
const DEFAULT_BACKUP_MODEL_URL: &str =
    "https://hf-mirror.com/Xenova/clap-htsat-unfused/resolve/main/onnx/audio_model.onnx";
const DEFAULT_PRIMARY_ORT_URL: &str =
    "https://dl.wzy0v0.fun/melo/components/clap/onnxruntime.dll";
const DEFAULT_BACKUP_ORT_ZIP_GHPROXY: &str =
    "https://gh-proxy.com/https://github.com/microsoft/onnxruntime/releases/download/v1.22.0/onnxruntime-win-x64-1.22.0.zip";
const DEFAULT_BACKUP_ORT_ZIP_GITHUB: &str =
    "https://github.com/microsoft/onnxruntime/releases/download/v1.22.0/onnxruntime-win-x64-1.22.0.zip";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClapComponentStatus {
    pub installed: bool,
    pub model_ready: bool,
    pub runtime_ready: bool,
    pub enabled: bool,
    pub downloading: bool,
    pub download_percent: u32,
    pub download_message: String,
    pub extracting: bool,
    pub extract_paused: bool,
    pub extract_done: usize,
    pub extract_total: usize,
    pub cached_count: usize,
    pub disk_bytes: u64,
    pub component_dir: String,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClapDownloadConfig {
    pub model_url: Option<String>,
    pub model_sha256: Option<String>,
    pub ort_dll_url: Option<String>,
    pub ort_dll_sha256: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClapExtractTrackItem {
    pub track_id: String,
    pub local_path: String,
}

#[derive(Debug, Clone)]
pub struct StoredFingerprint {
    pub track_id: String,
    pub file_path: String,
    pub modified_secs: u64,
    pub file_size: u64,
    pub emb: [f32; CLAP_DIM],
    pub head: [f32; CLAP_DIM],
    pub tail: [f32; CLAP_DIM],
}

struct ClapState {
    enabled: bool,
    downloading: bool,
    download_percent: u32,
    download_message: String,
    extracting: bool,
    extract_done: usize,
    extract_total: usize,
    last_error: Option<String>,
    fingerprints: HashMap<String, StoredFingerprint>,
    center_mean: [f32; CLAP_DIM],
    ort_env: Option<ort::environment::Environment>,
    session: Option<ort::session::Session>,
}

struct ClapManager {
    dir: PathBuf,
    state: Mutex<ClapState>,
    extract_pause: Arc<AtomicBool>,
    extract_cancel: Arc<AtomicBool>,
    download_cancel: Arc<AtomicBool>,
}

static CLAP_MGR: OnceLock<ClapManager> = OnceLock::new();

fn component_dir() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir());
    base.join("Melo").join("components").join("clap")
}

fn manager() -> &'static ClapManager {
    CLAP_MGR.get_or_init(|| {
        let dir = component_dir();
        let _ = fs::create_dir_all(&dir);
        let fingerprints = load_fingerprint_cache(&dir.join(FP_CACHE_FILENAME));
        let center_mean = compute_center_mean(&fingerprints);
        ClapManager {
            dir,
            state: Mutex::new(ClapState {
                enabled: false,
                downloading: false,
                download_percent: 0,
                download_message: String::new(),
                extracting: false,
                extract_done: 0,
                extract_total: 0,
                last_error: None,
                fingerprints,
                center_mean,
                ort_env: None,
                session: None,
            }),
            extract_pause: Arc::new(AtomicBool::new(false)),
            extract_cancel: Arc::new(AtomicBool::new(false)),
            download_cancel: Arc::new(AtomicBool::new(false)),
        }
    })
}

fn compute_center_mean(map: &HashMap<String, StoredFingerprint>) -> [f32; CLAP_DIM] {
    let mut mean = [0.0f32; CLAP_DIM];
    if map.is_empty() {
        return mean;
    }
    let inv = 1.0 / map.len() as f32;
    for fp in map.values() {
        for (m, &v) in mean.iter_mut().zip(fp.emb.iter()) {
            *m += v * inv;
        }
    }
    mean
}

fn l2_normalize_512(v: &mut [f32; CLAP_DIM]) {
    let norm = v.iter().map(|&x| (x as f64) * (x as f64)).sum::<f64>().sqrt() as f32;
    if norm > 1e-8 {
        let inv = 1.0 / norm;
        for x in v.iter_mut() {
            *x *= inv;
        }
    }
}

fn center_and_normalize(raw: &[f32; CLAP_DIM], mean: &[f32; CLAP_DIM]) -> Vec<f32> {
    let mut out = [0.0f32; CLAP_DIM];
    for i in 0..CLAP_DIM {
        out[i] = raw[i] - mean[i];
    }
    l2_normalize_512(&mut out);
    out.to_vec()
}

/// Returns centered & L2-normalized `(emb, head, tail)` for FlowRank when CLAP is enabled
/// and this track has a cached fingerprint.
pub fn get_centered_fingerprints(track_id: &str) -> Option<(Vec<f32>, Vec<f32>, Vec<f32>)> {
    let mgr = manager();
    let g = mgr.state.lock().ok()?;
    if !g.enabled {
        return None;
    }
    let fp = g.fingerprints.get(track_id)?;
    let use_center = g.fingerprints.len() >= 4;
    if use_center {
        Some((
            center_and_normalize(&fp.emb, &g.center_mean),
            center_and_normalize(&fp.head, &g.center_mean),
            center_and_normalize(&fp.tail, &g.center_mean),
        ))
    } else {
        Some((fp.emb.to_vec(), fp.head.to_vec(), fp.tail.to_vec()))
    }
}

pub fn get_status() -> ClapComponentStatus {
    let mgr = manager();
    let model_path = mgr.dir.join(MODEL_FILENAME);
    let dll_path = mgr.dir.join(ORT_DLL_FILENAME);
    let model_ready = model_path.is_file() && fs::metadata(&model_path).map(|m| m.len() > 1_000_000).unwrap_or(false);
    let runtime_ready = dll_path.is_file() && fs::metadata(&dll_path).map(|m| m.len() > 500_000).unwrap_or(false);
    let disk_bytes = [&model_path, &dll_path, &mgr.dir.join(FP_CACHE_FILENAME)]
        .iter()
        .filter_map(|p| fs::metadata(p).ok().map(|m| m.len()))
        .sum();

    let g = mgr.state.lock().unwrap();
    ClapComponentStatus {
        installed: model_ready && runtime_ready,
        model_ready,
        runtime_ready,
        enabled: g.enabled && model_ready && runtime_ready,
        downloading: g.downloading,
        download_percent: g.download_percent,
        download_message: g.download_message.clone(),
        extracting: g.extracting,
        extract_paused: mgr.extract_pause.load(Ordering::Relaxed),
        extract_done: g.extract_done,
        extract_total: g.extract_total,
        cached_count: g.fingerprints.len(),
        disk_bytes,
        component_dir: mgr.dir.to_string_lossy().to_string(),
        last_error: g.last_error.clone(),
    }
}

pub fn set_enabled(enabled: bool) -> ClapComponentStatus {
    let mgr = manager();
    {
        let mut g = mgr.state.lock().unwrap();
        g.enabled = enabled;
        if !enabled {
            g.session = None;
        }
    }
    get_status()
}

pub fn import_local_file(source_path: &str) -> Result<ClapComponentStatus, String> {
    let mgr = manager();
    let src = Path::new(source_path);
    if !src.is_file() {
        return Err("所选文件不存在".to_string());
    }
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let dest = match ext.as_str() {
        "onnx" => mgr.dir.join(MODEL_FILENAME),
        "dll" => mgr.dir.join(ORT_DLL_FILENAME),
        _ => return Err("仅支持导入 .onnx 模型文件或 onnxruntime.dll".to_string()),
    };
    let _ = fs::create_dir_all(&mgr.dir);
    fs::copy(src, &dest).map_err(|e| format!("复制组件文件失败: {e}"))?;
    {
        let mut g = mgr.state.lock().unwrap();
        g.session = None;
        g.last_error = None;
    }
    Ok(get_status())
}

pub fn uninstall() -> Result<ClapComponentStatus, String> {
    let mgr = manager();
    mgr.extract_cancel.store(true, Ordering::SeqCst);
    mgr.download_cancel.store(true, Ordering::SeqCst);
    {
        let mut g = mgr.state.lock().unwrap();
        g.enabled = false;
        g.session = None;
        g.fingerprints.clear();
        g.center_mean = [0.0; CLAP_DIM];
        g.last_error = None;
    }
    for name in [MODEL_FILENAME, ORT_DLL_FILENAME, FP_CACHE_FILENAME] {
        let p = mgr.dir.join(name);
        if p.exists() {
            let _ = fs::remove_file(&p);
        }
    }
    Ok(get_status())
}

pub fn pause_extraction(paused: bool) -> ClapComponentStatus {
    manager().extract_pause.store(paused, Ordering::SeqCst);
    get_status()
}

pub fn cancel_download() -> ClapComponentStatus {
    manager().download_cancel.store(true, Ordering::SeqCst);
    get_status()
}

/// Resumable download with optional SHA-256 verification and primary/backup mirror fallback.
async fn download_resumable_with_fallback(
    app: &AppHandle,
    urls: &[String],
    dest: &Path,
    expected_sha256: Option<&str>,
    label: &str,
    progress_base: u32,
    progress_span: u32,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let part = dest.with_extension("part");
    let mut last_err = String::from("下载地址不可用");

    for url in urls {
        if cancel.load(Ordering::SeqCst) {
            return Err("已取消下载".to_string());
        }
        if let Err(e) = security::validate_remote_url_ssrf(url, true).await {
            last_err = format!("{label}源校验跳过: {e}");
            continue;
        }
        let existing_len = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
        let client = reqwest::Client::builder()
            .user_agent("Melo/2.1")
            .connect_timeout(std::time::Duration::from_secs(12))
            .timeout(std::time::Duration::from_secs(600))
            .build()
            .map_err(|e| e.to_string())?;

        let mut req = client.get(url);
        if existing_len > 0 {
            req = req.header(reqwest::header::RANGE, format!("bytes={existing_len}-"));
        }
        let mut resp = match req.send().await {
            Ok(r) => r,
            Err(e) => {
                last_err = format!("{label}连接失败: {e}");
                continue;
            }
        };

        let status = resp.status();
        let append = status == reqwest::StatusCode::PARTIAL_CONTENT;
        if !status.is_success() && !append {
            if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
                let _ = fs::remove_file(&part);
            }
            last_err = format!("{label}下载失败: HTTP {status}");
            continue;
        }

        let content_len = resp.content_length().unwrap_or(0);
        let total = if append { existing_len + content_len } else { content_len };
        let mut file = fs::OpenOptions::new()
            .create(true)
            .write(true)
            .append(append)
            .truncate(!append)
            .open(&part)
            .map_err(|e| e.to_string())?;

        let mut written = if append { existing_len } else { 0 };
        let mut last_emit = std::time::Instant::now() - std::time::Duration::from_millis(300);

        let mut stream_err: Option<String> = None;
        loop {
            if cancel.load(Ordering::SeqCst) {
                stream_err = Some("已取消下载".to_string());
                break;
            }
            match resp.chunk().await {
                Ok(Some(chunk)) => {
                    if let Err(e) = file.write_all(&chunk) {
                        stream_err = Some(format!("写入磁盘失败: {e}"));
                        break;
                    }
                    written += chunk.len() as u64;
                    if last_emit.elapsed() >= std::time::Duration::from_millis(120) {
                        last_emit = std::time::Instant::now();
                        let frac = if total > 0 {
                            (written as f64 / total as f64).clamp(0.0, 1.0)
                        } else {
                            0.0
                        };
                        let pct = (progress_base + (frac * progress_span as f64) as u32).min(99);
                        if let Ok(mut g) = manager().state.lock() {
                            g.download_percent = pct;
                            g.download_message = format!(
                                "{label} {:.1} / {:.1} MB",
                                written as f64 / 1_048_576.0,
                                total as f64 / 1_048_576.0
                            );
                        }
                        let _ = app.emit("clap-status", get_status());
                    }
                }
                Ok(None) => break,
                Err(e) => {
                    stream_err = Some(format!("下载中断: {e}"));
                    break;
                }
            }
        }
        drop(file);
        if let Some(err) = stream_err {
            last_err = err;
            if cancel.load(Ordering::SeqCst) {
                return Err(last_err);
            }
            continue;
        }

        if let Some(expect) = expected_sha256.map(str::trim).filter(|s| s.len() == 64) {
            let mut hasher = Sha256::new();
            let mut f = fs::File::open(&part).map_err(|e| e.to_string())?;
            let mut buf = vec![0u8; 256 * 1024];
            loop {
                let n = f.read(&mut buf).map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                hasher.update(&buf[..n]);
            }
            let got = hex::encode(hasher.finalize());
            if !got.eq_ignore_ascii_case(expect) {
                let _ = fs::remove_file(&part);
                last_err = format!("{label} SHA-256 校验失败");
                continue;
            }
        }

        if url.to_ascii_lowercase().ends_with(".zip") {
            let zip_file = fs::File::open(&part).map_err(|e| format!("打开运行时压缩包失败: {e}"))?;
            let mut archive = zip::ZipArchive::new(zip_file)
                .map_err(|e| format!("解析运行时压缩包失败: {e}"))?;
            let mut extracted_main = false;
            let parent_dir = dest.parent().unwrap_or_else(|| Path::new("."));
            for i in 0..archive.len() {
                if let Ok(mut entry) = archive.by_index(i) {
                    let name = entry.name().replace('\\', "/");
                    if name.ends_with("/onnxruntime.dll") || name == "onnxruntime.dll" {
                        let mut out_f = fs::File::create(dest).map_err(|e| e.to_string())?;
                        std::io::copy(&mut entry, &mut out_f).map_err(|e| e.to_string())?;
                        extracted_main = true;
                    } else if name.ends_with("/onnxruntime_providers_shared.dll") {
                        let shared_dest = parent_dir.join("onnxruntime_providers_shared.dll");
                        if let Ok(mut out_f) = fs::File::create(&shared_dest) {
                            let _ = std::io::copy(&mut entry, &mut out_f);
                        }
                    }
                }
            }
            let _ = fs::remove_file(&part);
            if !extracted_main {
                last_err = "运行时压缩包中未找到 onnxruntime.dll".to_string();
                continue;
            }
            return Ok(());
        }

        fs::rename(&part, dest).map_err(|e| format!("保存{label}失败: {e}"))?;
        return Ok(());
    }

    Err(last_err)
}

pub async fn download_component(
    app: AppHandle,
    cfg: Option<ClapDownloadConfig>,
) -> Result<ClapComponentStatus, String> {
    let mgr = manager();
    let _ = fs::create_dir_all(&mgr.dir);
    mgr.download_cancel.store(false, Ordering::SeqCst);
    {
        let mut g = mgr.state.lock().unwrap();
        if g.downloading {
            return Ok(get_status());
        }
        g.downloading = true;
        g.download_percent = 0;
        g.download_message = "准备下载组件".to_string();
        g.last_error = None;
    }
    let _ = app.emit("clap-status", get_status());

    let model_urls: Vec<String> = if let Some(u) = cfg
        .as_ref()
        .and_then(|c| c.model_url.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        vec![u.to_string()]
    } else {
        vec![
            DEFAULT_PRIMARY_MODEL_URL.to_string(),
            DEFAULT_BACKUP_MODEL_URL.to_string(),
        ]
    };

    let ort_urls: Vec<String> = if let Some(u) = cfg
        .as_ref()
        .and_then(|c| c.ort_dll_url.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        vec![u.to_string()]
    } else {
        vec![
            DEFAULT_PRIMARY_ORT_URL.to_string(),
            DEFAULT_BACKUP_ORT_ZIP_GHPROXY.to_string(),
            DEFAULT_BACKUP_ORT_ZIP_GITHUB.to_string(),
        ]
    };

    let dll_path = mgr.dir.join(ORT_DLL_FILENAME);
    let model_path = mgr.dir.join(MODEL_FILENAME);

    let res: Result<(), String> = async {
        if !dll_path.is_file() {
            download_resumable_with_fallback(
                &app,
                &ort_urls,
                &dll_path,
                cfg.as_ref().and_then(|c| c.ort_dll_sha256.as_deref()),
                "推理运行时",
                0,
                18,
                &mgr.download_cancel,
            )
            .await?;
        }
        if !model_path.is_file() {
            download_resumable_with_fallback(
                &app,
                &model_urls,
                &model_path,
                cfg.as_ref().and_then(|c| c.model_sha256.as_deref()),
                "CLAP 模型",
                18,
                82,
                &mgr.download_cancel,
            )
            .await?;
        }
        Ok(())
    }
    .await;

    {
        let mut g = mgr.state.lock().unwrap();
        g.downloading = false;
        match &res {
            Ok(_) => {
                g.download_percent = 100;
                g.download_message = "组件已就绪".to_string();
                g.enabled = true;
                g.session = None;
                g.last_error = None;
            }
            Err(e) => {
                g.last_error = Some(e.clone());
                g.download_message = String::new();
            }
        }
    }
    let st = get_status();
    let _ = app.emit("clap-status", st.clone());
    res.map(|_| st)
}

// ============================================================================
// Slaney Log-Mel Spectrogram (Exact ClapFeatureExtractor alignment:
// 48 kHz, n_fft=1024, hop=480, 64 mels, 50..14000 Hz, Slaney norm, power_to_db)
// ============================================================================

fn hz_to_mel_slaney(freq: f32) -> f32 {
    let f_min = 0.0f32;
    let f_sp = 200.0f32 / 3.0;
    let min_log_hz = 1000.0f32;
    let min_log_mel = (min_log_hz - f_min) / f_sp;
    let logstep = (6.4f32).ln() / 27.0;
    if freq >= min_log_hz {
        min_log_mel + (freq / min_log_hz).ln() / logstep
    } else {
        (freq - f_min) / f_sp
    }
}

fn mel_to_hz_slaney(mel: f32) -> f32 {
    let f_min = 0.0f32;
    let f_sp = 200.0f32 / 3.0;
    let min_log_hz = 1000.0f32;
    let min_log_mel = (min_log_hz - f_min) / f_sp;
    let logstep = (6.4f32).ln() / 27.0;
    if mel >= min_log_mel {
        min_log_hz * (logstep * (mel - min_log_mel)).exp()
    } else {
        f_min + f_sp * mel
    }
}

fn build_slaney_mel_filterbank() -> Vec<Vec<(usize, f32)>> {
    let n_freqs = CLAP_N_FFT / 2 + 1;
    let mel_min = hz_to_mel_slaney(CLAP_FMIN);
    let mel_max = hz_to_mel_slaney(CLAP_FMAX);
    let mut mel_pts = Vec::with_capacity(CLAP_N_MELS + 2);
    for i in 0..(CLAP_N_MELS + 2) {
        let m = mel_min + (mel_max - mel_min) * (i as f32 / (CLAP_N_MELS + 1) as f32);
        mel_pts.push(mel_to_hz_slaney(m));
    }

    let fft_freqs: Vec<f32> = (0..n_freqs)
        .map(|k| k as f32 * (CLAP_SAMPLE_RATE as f32 / CLAP_N_FFT as f32))
        .collect();

    let mut bank = Vec::with_capacity(CLAP_N_MELS);
    for m in 0..CLAP_N_MELS {
        let f_left = mel_pts[m];
        let f_center = mel_pts[m + 1];
        let f_right = mel_pts[m + 2];
        // Slaney area normalization: 2 / (f_right - f_left)
        let enorm = 2.0 / (f_right - f_left).max(1e-9);
        let mut weights = Vec::new();
        for (k, &f) in fft_freqs.iter().enumerate() {
            let lower = (f - f_left) / (f_center - f_left).max(1e-9);
            let upper = (f_right - f) / (f_right - f_center).max(1e-9);
            let w = lower.min(upper).max(0.0) * enorm;
            if w > 0.0 {
                weights.push((k, w));
            }
        }
        bank.push(weights);
    }
    bank
}

fn repeat_pad_window(samples: &[f32], target_len: usize) -> Vec<f32> {
    if samples.is_empty() {
        return vec![0.0; target_len];
    }
    if samples.len() >= target_len {
        return samples[..target_len].to_vec();
    }
    let mut out = Vec::with_capacity(target_len);
    while out.len() < target_len {
        let take = (target_len - out.len()).min(samples.len());
        out.extend_from_slice(&samples[..take]);
    }
    out
}

/// Compute `[1, 1, 1001, 64]` Slaney log-mel features matching `ClapFeatureExtractor`.
pub fn compute_clap_log_mel(window_48k: &[f32]) -> Vec<f32> {
    static MEL_BANK: OnceLock<Vec<Vec<(usize, f32)>>> = OnceLock::new();
    let bank = MEL_BANK.get_or_init(build_slaney_mel_filterbank);

    let sig = repeat_pad_window(window_48k, CLAP_WINDOW_SAMPLES);
    let pad = CLAP_N_FFT / 2;
    let mut padded = Vec::with_capacity(sig.len() + pad * 2);
    // Reflect padding on left
    for i in (1..=pad).rev() {
        padded.push(sig[i.min(sig.len() - 1)]);
    }
    padded.extend_from_slice(&sig);
    // Reflect padding on right
    for i in 1..=pad {
        padded.push(sig[sig.len().saturating_sub(1 + i)]);
    }

    let hann: Vec<f32> = (0..CLAP_N_FFT)
        .map(|i| 0.5 * (1.0 - (2.0 * PI * i as f32 / CLAP_N_FFT as f32).cos()))
        .collect();

    let mut planner = RealFftPlanner::<f32>::new();
    let r2c = planner.plan_fft_forward(CLAP_N_FFT);
    let mut frame_buf = vec![0.0f32; CLAP_N_FFT];
    let mut spectrum = r2c.make_output_vec();
    let mut power = vec![0.0f32; CLAP_N_FFT / 2 + 1];

    let mut out = vec![0.0f32; CLAP_FRAMES * CLAP_N_MELS];
    let mut max_db = f32::NEG_INFINITY;

    for t in 0..CLAP_FRAMES {
        let start = t * CLAP_HOP_LENGTH;
        for i in 0..CLAP_N_FFT {
            frame_buf[i] = padded.get(start + i).copied().unwrap_or(0.0) * hann[i];
        }
        if r2c.process(&mut frame_buf, &mut spectrum).is_ok() {
            for (k, c) in spectrum.iter().enumerate() {
                power[k] = c.re * c.re + c.im * c.im;
            }
            let row_offset = t * CLAP_N_MELS;
            for (m, weights) in bank.iter().enumerate() {
                let mut e = 0.0f32;
                for &(k, w) in weights {
                    e += power[k] * w;
                }
                let db = 10.0 * e.max(1e-10).log10();
                out[row_offset + m] = db;
                if db > max_db {
                    max_db = db;
                }
            }
        }
    }

    // top_db = 80.0 clamp (matching librosa.power_to_db)
    let floor_db = max_db - 80.0;
    for v in &mut out {
        if *v < floor_db {
            *v = floor_db;
        }
    }
    out
}

fn decode_mono_48k(local_path: &str) -> Result<Vec<f32>, String> {
    let spec = AudioSourceSpec {
        track_id: local_path.to_string(),
        local_path: Some(local_path.to_string()),
        url: None,
        ram_preload: false,
        cue_start_ms: None,
        cue_end_ms: None,
        replay_gain_db: None,
    };
    let opened = open_symphonia(&spec)?;
    let src_sr = opened.source_sr.max(8000);
    let max_src_samples = (src_sr as usize) * 60 * 12; // cap at 12 min
    let mut mono = Vec::new();
    let mut sample_buf: Option<SampleBuffer<f32>> = None;

    if let crate::audio_engine::decoder::OpenedKind::Symphonia {
        mut format,
        mut decoder,
        track_id,
    } = opened.backend_kind
    {
        while mono.len() < max_src_samples {
            let packet = match format.next_packet() {
                Ok(p) => p,
                Err(_) => break,
            };
            if packet.track_id() != track_id {
                continue;
            }
            let decoded = match decoder.decode(&packet) {
                Ok(d) => d,
                Err(_) => continue,
            };
            let dspec = *decoded.spec();
            let ch = dspec.channels.count().max(1);
            let frames = decoded.frames();
            if frames == 0 {
                continue;
            }
            let sbuf = sample_buf
                .get_or_insert_with(|| SampleBuffer::<f32>::new(frames as u64, dspec));
            if sbuf.capacity() < frames * ch {
                *sbuf = SampleBuffer::<f32>::new(frames as u64, dspec);
            }
            sbuf.copy_interleaved_ref(decoded);
            let samples = sbuf.samples();
            for f in 0..frames {
                let base = f * ch;
                let v = if ch >= 2 {
                    0.5 * (samples[base] + samples[base + 1])
                } else {
                    samples[base]
                };
                mono.push(v);
                if mono.len() >= max_src_samples {
                    break;
                }
            }
        }
    } else {
        return Err("暂不支持该解码器的 CLAP 指纹提取".to_string());
    }

    if mono.is_empty() {
        return Err("音频内容为空".to_string());
    }
    if src_sr == CLAP_SAMPLE_RATE {
        return Ok(mono);
    }

    // Resample mono to 48 kHz using Rubato
    let chunk_size = 4096usize;
    let mut resampler = FftFixedInOut::<f32>::new(
        src_sr as usize,
        CLAP_SAMPLE_RATE as usize,
        chunk_size,
        1,
    )
    .map_err(|e| format!("重采样初始化失败: {e}"))?;
    let mut out = Vec::with_capacity((mono.len() as u64 * CLAP_SAMPLE_RATE as u64 / src_sr as u64) as usize + 4096);
    let mut pos = 0usize;
    while pos < mono.len() {
        let need = resampler.input_frames_next();
        let mut block = vec![0.0f32; need];
        let take = (mono.len() - pos).min(need);
        block[..take].copy_from_slice(&mono[pos..pos + take]);
        pos += take;
        if let Ok(resampled) = resampler.process(&[block], None) {
            if let Some(ch0) = resampled.first() {
                out.extend_from_slice(ch0);
            }
        }
    }
    Ok(out)
}

fn slice_three_windows(mono_48k: &[f32]) -> (Vec<f32>, Vec<f32>, Vec<f32>) {
    let min_30s = CLAP_WINDOW_SAMPLES * 3;
    let full = if mono_48k.len() < min_30s {
        repeat_pad_window(mono_48k, min_30s)
    } else {
        mono_48k.to_vec()
    };
    let head = full[0..CLAP_WINDOW_SAMPLES].to_vec();
    let mid_start = (full.len().saturating_sub(CLAP_WINDOW_SAMPLES)) / 2;
    let mid = full[mid_start..mid_start + CLAP_WINDOW_SAMPLES].to_vec();
    let tail_start = full.len().saturating_sub(CLAP_WINDOW_SAMPLES);
    let tail = full[tail_start..].to_vec();
    (head, mid, tail)
}

fn run_clap_window(session: &mut ort::session::Session, mel: Vec<f32>) -> Result<[f32; CLAP_DIM], String> {
    let tensor = ort::value::Tensor::from_array(([1usize, 1, CLAP_FRAMES, CLAP_N_MELS], mel))
        .map_err(|e| format!("构造 CLAP 张量失败: {e}"))?;
    let outputs = session
        .run(ort::inputs!["input_features" => tensor])
        .map_err(|e| format!("CLAP 推理失败: {e}"))?;
    let (_, slice) = outputs[0]
        .try_extract_tensor::<f32>()
        .map_err(|e| format!("读取 CLAP 输出失败: {e}"))?;
    if slice.len() < CLAP_DIM {
        return Err(format!("CLAP 输出维度不符: {}", slice.len()));
    }
    let mut emb = [0.0f32; CLAP_DIM];
    emb.copy_from_slice(&slice[..CLAP_DIM]);
    l2_normalize_512(&mut emb);
    Ok(emb)
}

fn ensure_session_locked(mgr: &ClapManager, g: &mut ClapState) -> Result<(), String> {
    if g.session.is_some() {
        return Ok(());
    }
    let dll_path = mgr.dir.join(ORT_DLL_FILENAME);
    let model_path = mgr.dir.join(MODEL_FILENAME);
    if !dll_path.is_file() || !model_path.is_file() {
        return Err("CLAP 组件尚未下载完整".to_string());
    }
    if g.ort_env.is_none() {
        let env = ort::init_from(&dll_path)
            .map_err(|e| format!("加载 onnxruntime.dll 失败: {e}"))?
            .build()
            .map_err(|e| format!("初始化 ORT 运行时失败: {e}"))?;
        g.ort_env = Some(env);
    }
    let env = g.ort_env.as_ref().unwrap();
    let sess = ort::session::Session::builder(env)
        .map_err(|e| format!("创建 ORT Session 失败: {e}"))?
        .with_intra_threads(2)
        .map_err(|e| e.to_string())?
        .commit_from_file(&model_path)
        .map_err(|e| format!("加载 CLAP 模型失败: {e}"))?;
    g.session = Some(sess);
    Ok(())
}

/// Start low-priority background batch fingerprint extraction for local tracks.
pub fn start_batch_extraction(app: AppHandle, tracks: Vec<ClapExtractTrackItem>) -> Result<ClapComponentStatus, String> {
    let mgr = manager();
    let st = get_status();
    if !st.installed {
        return Err("请先下载或导入 CLAP 组件".to_string());
    }
    mgr.extract_pause.store(false, Ordering::SeqCst);
    mgr.extract_cancel.store(false, Ordering::SeqCst);
    {
        let mut g = mgr.state.lock().unwrap();
        if g.extracting {
            return Ok(get_status());
        }
        g.extracting = true;
        g.extract_done = 0;
        g.extract_total = tracks.len();
        g.last_error = None;
    }
    let _ = app.emit("clap-status", get_status());

    std::thread::Builder::new()
        .name("melo-clap-extract".to_string())
        .spawn(move || {
            let mgr = manager();
            let mut dirty = false;
            for (idx, item) in tracks.iter().enumerate() {
                if mgr.extract_cancel.load(Ordering::SeqCst) {
                    break;
                }
                while mgr.extract_pause.load(Ordering::Relaxed)
                    && !mgr.extract_cancel.load(Ordering::SeqCst)
                {
                    std::thread::sleep(std::time::Duration::from_millis(200));
                }
                if mgr.extract_cancel.load(Ordering::SeqCst) {
                    break;
                }

                let meta = match fs::metadata(&item.local_path) {
                    Ok(m) if m.is_file() => m,
                    _ => continue,
                };
                let fsize = meta.len();
                let mtime = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs())
                    .unwrap_or(0);

                // Skip up-to-date cached fingerprint
                let already_fresh = mgr
                    .state
                    .lock()
                    .ok()
                    .and_then(|g| g.fingerprints.get(&item.track_id).cloned())
                    .is_some_and(|fp| {
                        fp.file_path == item.local_path
                            && fp.modified_secs == mtime
                            && fp.file_size == fsize
                    });
                if !already_fresh {
                    if let Ok(mono48) = decode_mono_48k(&item.local_path) {
                        let (w_head, w_mid, w_tail) = slice_three_windows(&mono48);
                        let m_head = compute_clap_log_mel(&w_head);
                        let m_mid = compute_clap_log_mel(&w_mid);
                        let m_tail = compute_clap_log_mel(&w_tail);

                        let infer_res = {
                            let mut g = mgr.state.lock().unwrap();
                            if let Err(e) = ensure_session_locked(mgr, &mut g) {
                                g.last_error = Some(e.clone());
                                Err(e)
                            } else if let Some(ref mut sess) = g.session {
                                let rh = run_clap_window(sess, m_head);
                                let rm = run_clap_window(sess, m_mid);
                                let rt = run_clap_window(sess, m_tail);
                                match (rh, rm, rt) {
                                    (Ok(h), Ok(m), Ok(t)) => Ok((h, m, t)),
                                    (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => Err(e),
                                }
                            } else {
                                Err("CLAP 会话未就绪".to_string())
                            }
                        };

                        if let Ok((head, mid, tail)) = infer_res {
                            let mut emb = [0.0f32; CLAP_DIM];
                            for i in 0..CLAP_DIM {
                                emb[i] = (head[i] + mid[i] + tail[i]) / 3.0;
                            }
                            l2_normalize_512(&mut emb);
                            let mut g = mgr.state.lock().unwrap();
                            g.fingerprints.insert(
                                item.track_id.clone(),
                                StoredFingerprint {
                                    track_id: item.track_id.clone(),
                                    file_path: item.local_path.clone(),
                                    modified_secs: mtime,
                                    file_size: fsize,
                                    emb,
                                    head,
                                    tail,
                                },
                            );
                            g.center_mean = compute_center_mean(&g.fingerprints);
                            dirty = true;
                        }
                    }
                    // Yield CPU gently to keep playback completely unaffected
                    std::thread::sleep(std::time::Duration::from_millis(40));
                }

                {
                    let mut g = mgr.state.lock().unwrap();
                    g.extract_done = idx + 1;
                }
                if dirty && (idx + 1).is_multiple_of(8) {
                    let snapshot: Vec<StoredFingerprint> = mgr
                        .state
                        .lock()
                        .unwrap()
                        .fingerprints
                        .values()
                        .cloned()
                        .collect();
                    let _ = save_fingerprint_cache(&mgr.dir.join(FP_CACHE_FILENAME), &snapshot);
                    dirty = false;
                }
                let _ = app.emit("clap-status", get_status());
            }

            if dirty {
                let snapshot: Vec<StoredFingerprint> = mgr
                    .state
                    .lock()
                    .unwrap()
                    .fingerprints
                    .values()
                    .cloned()
                    .collect();
                let _ = save_fingerprint_cache(&mgr.dir.join(FP_CACHE_FILENAME), &snapshot);
            }
            {
                let mut g = mgr.state.lock().unwrap();
                g.extracting = false;
            }
            let _ = app.emit("clap-status", get_status());
        })
        .map_err(|e| format!("无法启动指纹提取线程: {e}"))?;

    Ok(get_status())
}

// ============================================================================
// Compact Binary Fingerprint Cache (~6 KB / track)
// ============================================================================

fn write_str(buf: &mut Vec<u8>, s: &str) {
    let b = s.as_bytes();
    buf.extend_from_slice(&(b.len() as u32).to_le_bytes());
    buf.extend_from_slice(b);
}

fn read_str(data: &[u8], cursor: &mut usize) -> Option<String> {
    if *cursor + 4 > data.len() {
        return None;
    }
    let len = u32::from_le_bytes(data[*cursor..*cursor + 4].try_into().ok()?) as usize;
    *cursor += 4;
    if *cursor + len > data.len() {
        return None;
    }
    let s = std::str::from_utf8(&data[*cursor..*cursor + len]).ok()?.to_string();
    *cursor += len;
    Some(s)
}

fn read_f32_512(data: &[u8], cursor: &mut usize) -> Option<[f32; CLAP_DIM]> {
    let bytes = CLAP_DIM * 4;
    if *cursor + bytes > data.len() {
        return None;
    }
    let mut arr = [0.0f32; CLAP_DIM];
    for (i, slot) in arr.iter_mut().enumerate() {
        let off = *cursor + i * 4;
        *slot = f32::from_le_bytes(data[off..off + 4].try_into().ok()?);
    }
    *cursor += bytes;
    Some(arr)
}

fn save_fingerprint_cache(path: &Path, items: &[StoredFingerprint]) -> Result<(), String> {
    let mut buf = Vec::with_capacity(16 + items.len() * 6300);
    buf.extend_from_slice(FP_MAGIC);
    buf.extend_from_slice(&(items.len() as u32).to_le_bytes());
    for item in items {
        write_str(&mut buf, &item.track_id);
        write_str(&mut buf, &item.file_path);
        buf.extend_from_slice(&item.modified_secs.to_le_bytes());
        buf.extend_from_slice(&item.file_size.to_le_bytes());
        for v in item.emb.iter().chain(item.head.iter()).chain(item.tail.iter()) {
            buf.extend_from_slice(&v.to_le_bytes());
        }
    }
    let tmp = path.with_extension("bin.tmp");
    fs::write(&tmp, &buf).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())?;
    Ok(())
}

fn load_fingerprint_cache(path: &Path) -> HashMap<String, StoredFingerprint> {
    let mut out = HashMap::new();
    let Ok(data) = fs::read(path) else {
        return out;
    };
    if data.len() < 12 || &data[0..8] != FP_MAGIC {
        return out;
    }
    let count = u32::from_le_bytes(data[8..12].try_into().unwrap_or([0; 4])) as usize;
    let mut cursor = 12usize;
    for _ in 0..count {
        let Some(track_id) = read_str(&data, &mut cursor) else {
            break;
        };
        let Some(file_path) = read_str(&data, &mut cursor) else {
            break;
        };
        if cursor + 16 > data.len() {
            break;
        }
        let modified_secs = u64::from_le_bytes(data[cursor..cursor + 8].try_into().unwrap());
        let file_size = u64::from_le_bytes(data[cursor + 8..cursor + 16].try_into().unwrap());
        cursor += 16;
        let Some(emb) = read_f32_512(&data, &mut cursor) else {
            break;
        };
        let Some(head) = read_f32_512(&data, &mut cursor) else {
            break;
        };
        let Some(tail) = read_f32_512(&data, &mut cursor) else {
            break;
        };
        out.insert(
            track_id.clone(),
            StoredFingerprint {
                track_id,
                file_path,
                modified_secs,
                file_size,
                emb,
                head,
                tail,
            },
        );
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slaney_log_mel_produces_exact_1001x64_finite_tensor() {
        // 440Hz + 880Hz deterministic 10s signal
        let mut wav = vec![0.0f32; CLAP_WINDOW_SAMPLES];
        for (i, s) in wav.iter_mut().enumerate() {
            let t = i as f32 / CLAP_SAMPLE_RATE as f32;
            *s = 0.5 * (2.0 * PI * 440.0 * t).sin() + 0.25 * (2.0 * PI * 880.0 * t).sin();
        }
        let mel = compute_clap_log_mel(&wav);
        assert_eq!(mel.len(), CLAP_FRAMES * CLAP_N_MELS);
        assert!(mel.iter().all(|v| v.is_finite()));
        let min_v = mel.iter().copied().fold(f32::INFINITY, f32::min);
        let max_v = mel.iter().copied().fold(f32::NEG_INFINITY, f32::max);
        assert!(max_v - min_v <= 80.01, "top_db=80 clamp violated: {min_v}..{max_v}");
        assert!(max_v > min_v + 10.0, "mel should have clear tonal peak");
    }

    #[test]
    fn fingerprint_cache_round_trips_and_centers_correctly() {
        let tmp = std::env::temp_dir().join(format!(
            "melo_clap_test_{}.bin",
            std::process::id()
        ));
        let mut emb1 = [0.0f32; CLAP_DIM];
        emb1[0] = 0.8;
        emb1[1] = 0.6;
        let mut emb2 = [0.0f32; CLAP_DIM];
        emb2[0] = 0.8;
        emb2[1] = -0.6;

        let items = vec![
            StoredFingerprint {
                track_id: "t1".into(),
                file_path: "a.flac".into(),
                modified_secs: 1234,
                file_size: 5678,
                emb: emb1,
                head: emb1,
                tail: emb1,
            },
            StoredFingerprint {
                track_id: "t2".into(),
                file_path: "b.flac".into(),
                modified_secs: 2345,
                file_size: 6789,
                emb: emb2,
                head: emb2,
                tail: emb2,
            },
        ];
        save_fingerprint_cache(&tmp, &items).unwrap();
        let loaded = load_fingerprint_cache(&tmp);
        let _ = fs::remove_file(&tmp);
        assert_eq!(loaded.len(), 2);
        let mean = compute_center_mean(&loaded);
        assert!((mean[0] - 0.8).abs() < 1e-5);
        assert!(mean[1].abs() < 1e-5);
        let c1 = center_and_normalize(&emb1, &mean);
        let c2 = center_and_normalize(&emb2, &mean);
        // After centering, opposite y-components become -1 cosine instead of saturated positive cosine
        let dot: f32 = c1.iter().zip(c2.iter()).map(|(a, b)| a * b).sum();
        assert!(dot < -0.99, "expected centered dot ~ -1, got {dot}");
    }
}
