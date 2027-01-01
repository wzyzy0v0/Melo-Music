use crate::audio_engine::decoder::open_symphonia;
use crate::audio_engine::mixer::{TransitionPlan, TransitionStrategy};
use crate::audio_engine::source::AudioSourceSpec;
use realfft::RealFftPlanner;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::f32::consts::PI;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use symphonia::core::audio::SampleBuffer;
use tract_onnx::prelude::*;

type RunnableModel = SimplePlan<TypedFact, Box<dyn TypedOp>, Graph<TypedFact, Box<dyn TypedOp>>>;

const MELOFLUX_MODEL_FILE: &str = "meloflux_max.onnx";
const FLOWRANK_MODEL_FILE: &str = "flowrank_max.onnx";
const PROFILE_CACHE_LIMIT: usize = 128;

// Krumhansl-Schmuckler major / minor tonal profiles (C..B)
const KS_MAJOR: [f32; 12] = [
    6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];
const KS_MINOR: [f32; 12] = [
    6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];

// Circle-of-fifths index for pitch class 0..11 (C, C#, D, ..., B)
const PC_TO_FIFTHS: [i32; 12] = [0, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10, 5];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeloMlStatus {
    pub meloflux_loaded: bool,
    pub meloflux_path: Option<String>,
    pub meloflux_error: Option<String>,
    pub flowrank_loaded: bool,
    pub flowrank_path: Option<String>,
    pub flowrank_error: Option<String>,
    pub flowrank_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackAcousticProfile {
    pub track_id: String,
    pub duration_sec: f32,
    pub bpm: f32,
    pub bpm_confidence: f32,
    pub key_pc: u8,
    pub key_is_minor: bool,
    pub key_known: bool,
    pub lufs: f32,
    pub intro_sec: f32,
    pub outro_cue_sec: f32,
    pub silence_beats: f32,
    pub ending_decay: f32,
    pub ending_cut: f32,
    pub ending_full: f32,
    pub in_full: f32,
    pub vocal_tail: f32,
    pub vocal_head: f32,
    pub drum_tail: f32,
    pub drum_head: f32,
    pub bass_tail: f32,
    pub bass_head: f32,
    pub energy_tail: f32,
    pub energy_head: f32,
}

impl TrackAcousticProfile {
    pub fn fallback(track_id: String, duration_sec: f32) -> Self {
        let dur = duration_sec.max(10.0);
        Self {
            track_id,
            duration_sec: dur,
            bpm: 112.0,
            bpm_confidence: 0.25,
            key_pc: 0,
            key_is_minor: false,
            key_known: false,
            lufs: -14.0,
            intro_sec: 1.5,
            outro_cue_sec: (dur - 5.0).max(dur * 0.75),
            silence_beats: 0.5,
            ending_decay: 1.0,
            ending_cut: 0.0,
            ending_full: 0.0,
            in_full: 0.5,
            vocal_tail: 0.35,
            vocal_head: 0.35,
            drum_tail: 0.35,
            drum_head: 0.35,
            bass_tail: 0.35,
            bass_head: 0.35,
            energy_tail: 0.45,
            energy_head: 0.5,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeloFluxPlanResult {
    pub plan: TransitionPlan,
    pub strategy_probs: [f32; 4],
    pub confidence: f32,
    pub engine: String,
    pub summary: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowRankCandidateInput {
    pub track_id: String,
    pub artist: Option<String>,
    pub profile: Option<TrackAcousticProfile>,
    pub clap_emb: Option<Vec<f32>>,
    pub clap_head: Option<Vec<f32>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowRankRequest {
    pub current_track_id: String,
    pub current_artist: Option<String>,
    pub current_profile: Option<TrackAcousticProfile>,
    pub current_clap_emb: Option<Vec<f32>>,
    pub current_clap_tail: Option<Vec<f32>>,
    pub candidates: Vec<FlowRankCandidateInput>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowRankScoredItem {
    pub track_id: String,
    pub score: f32,
    pub engine: String,
    pub tempo_score: f32,
    pub key_score: f32,
    pub energy_score: f32,
    pub same_artist: bool,
}

struct LoadedModelSlot {
    model: Option<RunnableModel>,
    path: Option<PathBuf>,
    error: Option<String>,
}

struct MeloMlRuntime {
    meloflux: LoadedModelSlot,
    flowrank: LoadedModelSlot,
    profile_cache: Mutex<HashMap<String, TrackAcousticProfile>>,
}

static ML_RUNTIME: OnceLock<MeloMlRuntime> = OnceLock::new();

fn candidate_model_paths(filename: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    // 1. User override directory: %LOCALAPPDATA%\Melo\models
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        out.push(
            PathBuf::from(local_app_data)
                .join("Melo")
                .join("models")
                .join(filename),
        );
    }
    // 2. Installed binary side-by-side resources/models (Inno Setup / Portable / Tauri bundle)
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            out.push(dir.join("resources").join("models").join(filename));
            out.push(dir.join("models").join(filename));
        }
    }
    // 3. Development / cargo test fallback
    out.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("models")
            .join(filename),
    );
    out
}

fn find_model_path(filename: &str) -> Option<PathBuf> {
    candidate_model_paths(filename)
        .into_iter()
        .find(|p| p.is_file())
}

fn load_onnx_mlp(path: &Path, input_dim: usize) -> Result<RunnableModel, String> {
    tract_onnx::onnx()
        .model_for_path(path)
        .map_err(|e| format!("读取 ONNX 失败: {e}"))?
        .with_input_fact(0, InferenceFact::dt_shape(f32::datum_type(), tvec!(1, input_dim)))
        .map_err(|e| format!("绑定 ONNX 输入维度失败: {e}"))?
        .into_optimized()
        .map_err(|e| format!("优化 ONNX 计算图失败: {e}"))?
        .into_runnable()
        .map_err(|e| format!("编译 ONNX 执行计划失败: {e}"))
}

fn init_slot(filename: &str, input_dim: usize) -> LoadedModelSlot {
    match find_model_path(filename) {
        Some(path) => match load_onnx_mlp(&path, input_dim) {
            Ok(model) => LoadedModelSlot {
                model: Some(model),
                path: Some(path),
                error: None,
            },
            Err(err) => LoadedModelSlot {
                model: None,
                path: Some(path),
                error: Some(err),
            },
        },
        None => LoadedModelSlot {
            model: None,
            path: None,
            error: Some(format!("未找到模型文件 {filename}")),
        },
    }
}

fn runtime() -> &'static MeloMlRuntime {
    ML_RUNTIME.get_or_init(|| MeloMlRuntime {
        meloflux: init_slot(MELOFLUX_MODEL_FILE, 24),
        flowrank: init_slot(FLOWRANK_MODEL_FILE, 1030),
        profile_cache: Mutex::new(HashMap::new()),
    })
}

pub fn get_status() -> MeloMlStatus {
    let rt = runtime();
    MeloMlStatus {
        meloflux_loaded: rt.meloflux.model.is_some(),
        meloflux_path: rt
            .meloflux
            .path
            .as_ref()
            .map(|p| p.to_string_lossy().to_string()),
        meloflux_error: rt.meloflux.error.clone(),
        flowrank_loaded: rt.flowrank.model.is_some(),
        flowrank_path: rt
            .flowrank
            .path
            .as_ref()
            .map(|p| p.to_string_lossy().to_string()),
        flowrank_error: rt.flowrank.error.clone(),
        flowrank_mode: if rt.flowrank.model.is_some() {
            "onnx_with_rule_fallback".to_string()
        } else {
            "rule_fallback_only".to_string()
        },
    }
}

pub fn get_cached_profile(track_id: &str) -> Option<TrackAcousticProfile> {
    runtime()
        .profile_cache
        .lock()
        .ok()
        .and_then(|g| g.get(track_id).cloned())
}

fn cache_profile(profile: TrackAcousticProfile) {
    if let Ok(mut g) = runtime().profile_cache.lock() {
        if g.len() >= PROFILE_CACHE_LIMIT && !g.contains_key(&profile.track_id) {
            if let Some(first_key) = g.keys().next().cloned() {
                g.remove(&first_key);
            }
        }
        g.insert(profile.track_id.clone(), profile);
    }
}

/// Analyze a track's acoustic features natively in Rust using Symphonia + RealFFT.
/// Only decodes local files on disk — never re-downloads remote HTTP streams while playing.
pub fn analyze_track_profile(spec: &AudioSourceSpec) -> Result<TrackAcousticProfile, String> {
    if let Some(cached) = get_cached_profile(&spec.track_id) {
        return Ok(cached);
    }

    // Never open a duplicate remote HTTP download stream in the background while audio is playing
    let has_local_file = spec
        .local_path
        .as_deref()
        .map(|p| !p.trim().is_empty() && Path::new(p).is_file())
        .unwrap_or(false);
    if !has_local_file {
        return Err("仅对本地文件执行后台全曲声学分析".to_string());
    }

    let opened = open_symphonia(spec)?;
    let src_sr = opened.source_sr.max(8000);
    let decimate = (src_sr / 11025).max(1) as usize;
    let eff_sr = src_sr as f32 / decimate as f32;

    let mut mono: Vec<f32> = Vec::with_capacity((eff_sr * 240.0) as usize);
    let mut sample_buf: Option<SampleBuffer<f32>> = None;
    let max_decimated_samples = (eff_sr * 600.0) as usize; // Cap at 10 minutes
    let mut frame_cursor: usize = 0;

    match opened.backend_kind {
        crate::audio_engine::decoder::OpenedKind::Symphonia {
            mut format,
            mut decoder,
            track_id,
        } => {
            while mono.len() < max_decimated_samples {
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
                    if frame_cursor.is_multiple_of(decimate) {
                        let base = f * ch;
                        let v = if ch >= 2 {
                            0.5 * (samples[base] + samples[base + 1])
                        } else {
                            samples[base]
                        };
                        mono.push(v);
                        if mono.len() >= max_decimated_samples {
                            break;
                        }
                    }
                    frame_cursor += 1;
                }
            }
        }
        _ => {
            // MediaFoundation / FfmpegPipe fallback streams skip full-track decode to stay lightweight
        }
    }

    if mono.len() < (eff_sr * 2.0) as usize {
        let fb = TrackAcousticProfile::fallback(
            spec.track_id.clone(),
            (opened.full_duration_ms as f32 / 1000.0).max(10.0),
        );
        cache_profile(fb.clone());
        return Ok(fb);
    }

    let profile = compute_profile_from_mono(&spec.track_id, &mono, eff_sr);
    cache_profile(profile.clone());
    Ok(profile)
}

pub fn compute_profile_from_mono(track_id: &str, mono: &[f32], sr: f32) -> TrackAcousticProfile {
    let duration_sec = (mono.len() as f32 / sr).max(1.0);

    // 1. 50ms RMS envelope
    let win = (sr * 0.05).round().max(1.0) as usize;
    let num_frames = mono.len() / win;
    let mut rms_env = Vec::with_capacity(num_frames);
    let mut non_silent = Vec::with_capacity(num_frames);
    for f in 0..num_frames {
        let slice = &mono[f * win..(f + 1) * win];
        let sq: f32 = slice.iter().map(|&x| x * x).sum();
        let r = (sq / slice.len() as f32).sqrt();
        rms_env.push(r);
        if r > 0.004 {
            non_silent.push(r);
        }
    }
    non_silent.sort_by(|a, b| a.total_cmp(b));
    let body_rms = if non_silent.is_empty() {
        0.12
    } else {
        non_silent[((non_silent.len() as f32 * 0.65) as usize).min(non_silent.len() - 1)]
    };
    let lufs = (-23.0 + 20.0 * (body_rms.max(1e-5) / 0.07).log10()).clamp(-40.0, -3.0);

    // 2. Intro entry point (first sustained energy within first 30s)
    let intro_thresh = (body_rms * 0.22).max(0.015);
    let max_intro_frame = num_frames.saturating_sub(2).min((30.0 / 0.05) as usize);
    let mut intro_sec = 0.0f32;
    for f in 0..max_intro_frame {
        if rms_env[f] >= intro_thresh && rms_env[f + 1] >= intro_thresh * 0.85 {
            intro_sec = (f as f32 * 0.05 - 0.12).max(0.0);
            break;
        }
    }
    intro_sec = intro_sec.clamp(0.0, 30.0);

    // 3. Trailing silence & outro classification
    let silence_thresh = (body_rms * 0.08).max(0.006);
    let mut trailing_silent_frames = 0usize;
    for &r in rms_env.iter().rev() {
        if r < silence_thresh {
            trailing_silent_frames += 1;
        } else {
            break;
        }
    }
    let trailing_silence_sec = trailing_silent_frames as f32 * 0.05;

    let outro_thresh = (body_rms * 0.42).max(0.02);
    let min_outro_frame = num_frames.saturating_sub((32.0 / 0.05) as usize);
    let mut last_strong_frame = num_frames.saturating_sub(1);
    for f in (min_outro_frame..num_frames).rev() {
        if rms_env[f] >= outro_thresh {
            last_strong_frame = f;
            break;
        }
    }
    let raw_outro_sec = last_strong_frame as f32 * 0.05;
    let outro_cue_sec = raw_outro_sec
        .sub_clamped(1.5)
        .clamp((duration_sec - 24.0).max(duration_sec * 0.65), (duration_sec - 3.0).max(1.0));

    // Tail last 6s energy profile for ending_decay / ending_cut / ending_full
    let tail_frames = (6.0 / 0.05) as usize;
    let tail_start_f = num_frames.saturating_sub(tail_frames);
    let tail_mid_f = (tail_start_f + num_frames) / 2;
    let tail_early = mean_slice(&rms_env[tail_start_f..tail_mid_f]);
    let tail_late = mean_slice(&rms_env[tail_mid_f..num_frames]);
    let tail_ratio_body = (tail_late / body_rms.max(1e-4)).clamp(0.0, 1.5);
    let (ending_decay, ending_cut, ending_full) = if tail_ratio_body >= 0.55 {
        (0.0, 0.0, 1.0)
    } else if tail_early > 1e-4 && tail_late / tail_early < 0.55 {
        (1.0, 0.0, 0.0)
    } else {
        (0.0, 1.0, 0.0)
    };

    // Head first 4s fullness
    let head_end_f = num_frames.min((4.0 / 0.05) as usize);
    let head_mean = mean_slice(&rms_env[0..head_end_f]);
    let in_full = if head_mean >= body_rms * 0.55 { 1.0 } else { 0.0 };

    // 4. BPM estimation (core 32s slice)
    let core_start = ((duration_sec * 0.22).max(8.0).min((duration_sec - 32.0).max(0.0)) * sr) as usize;
    let core_len = ((32.0 * sr) as usize).min(mono.len().saturating_sub(core_start));
    let (bpm, bpm_confidence) = estimate_bpm(&mono[core_start..core_start + core_len], sr);

    let beat_sec = if bpm > 40.0 { 60.0 / bpm } else { 0.55 };
    let silence_beats = (trailing_silence_sec / beat_sec).clamp(0.0, 4.0);

    // 5. Key estimation (Krumhansl-Schmuckler chroma on core slice)
    let (key_pc, key_is_minor, key_known) =
        estimate_key(&mono[core_start..core_start + core_len], sr);

    // 6. Head & Tail band features (first 10s & last 10s)
    let seg_samples = ((10.0 * sr) as usize).min(mono.len());
    let head_seg = &mono[0..seg_samples];
    let tail_seg = &mono[mono.len().saturating_sub(seg_samples)..];
    let head_bands = analyze_segment_bands(head_seg, sr, body_rms);
    let tail_bands = analyze_segment_bands(tail_seg, sr, body_rms);

    TrackAcousticProfile {
        track_id: track_id.to_string(),
        duration_sec,
        bpm,
        bpm_confidence,
        key_pc,
        key_is_minor,
        key_known,
        lufs,
        intro_sec,
        outro_cue_sec,
        silence_beats,
        ending_decay,
        ending_cut,
        ending_full,
        in_full,
        vocal_tail: tail_bands.vocal,
        vocal_head: head_bands.vocal,
        drum_tail: tail_bands.drum,
        drum_head: head_bands.drum,
        bass_tail: tail_bands.bass,
        bass_head: head_bands.bass,
        energy_tail: tail_bands.energy,
        energy_head: head_bands.energy,
    }
}

trait SubClamped {
    fn sub_clamped(self, v: Self) -> Self;
}
impl SubClamped for f32 {
    fn sub_clamped(self, v: Self) -> Self {
        (self - v).max(0.0)
    }
}

fn mean_slice(s: &[f32]) -> f32 {
    if s.is_empty() {
        return 0.0;
    }
    s.iter().sum::<f32>() / s.len() as f32
}

fn estimate_bpm(samples: &[f32], sr: f32) -> (f32, f32) {
    let hop = ((sr * 0.023).round() as usize).max(64);
    if samples.len() < hop * 32 {
        return (112.0, 0.2);
    }
    let frames = samples.len() / hop;
    let mut energies = Vec::with_capacity(frames);
    for i in 0..frames {
        let s = &samples[i * hop..(i + 1) * hop];
        let e: f32 = s.iter().map(|&x| x * x).sum::<f32>() / s.len() as f32;
        energies.push(e.sqrt());
    }
    let mut flux = vec![0.0f32; frames];
    for i in 1..frames {
        flux[i] = (energies[i] - energies[i - 1]).max(0.0);
    }
    let mean_flux = mean_slice(&flux);
    for v in &mut flux {
        *v = (*v - mean_flux).max(0.0);
    }

    let fps = sr / hop as f32;
    let min_lag = ((fps * 60.0 / 180.0).round() as usize).max(4);
    let max_lag = ((fps * 60.0 / 68.0).round() as usize).min(frames / 2);
    if max_lag <= min_lag {
        return (112.0, 0.2);
    }

    let mut best_lag = min_lag;
    let mut best_corr = 0.0f32;
    let mut sum_corr = 0.0f32;
    let mut count = 0usize;
    for lag in min_lag..=max_lag {
        let mut corr = 0.0f32;
        let len = frames - lag;
        for i in 0..len {
            corr += flux[i] * flux[i + lag];
        }
        corr /= len.max(1) as f32;
        sum_corr += corr;
        count += 1;
        if corr > best_corr {
            best_corr = corr;
            best_lag = lag;
        }
    }

    let avg_corr = sum_corr / count.max(1) as f32;
    let mut bpm = (60.0 * fps) / best_lag as f32;
    while bpm < 72.0 {
        bpm *= 2.0;
    }
    while bpm > 176.0 {
        bpm *= 0.5;
    }
    let conf = if avg_corr > 1e-9 {
        ((best_corr / avg_corr - 1.0) / 3.0).clamp(0.05, 0.98)
    } else {
        0.15
    };
    (bpm.clamp(68.0, 180.0), conf)
}

fn estimate_key(samples: &[f32], sr: f32) -> (u8, bool, bool) {
    let n = 2048usize;
    if samples.len() < n {
        return (0, false, false);
    }
    let mut planner = RealFftPlanner::<f32>::new();
    let r2c = planner.plan_fft_forward(n);
    let mut input = vec![0.0f32; n];
    let mut spectrum = r2c.make_output_vec();
    let window: Vec<f32> = (0..n)
        .map(|i| 0.5 * (1.0 - (2.0 * PI * i as f32 / (n - 1) as f32).cos()))
        .collect();

    let mut chroma = [0.0f64; 12];
    let hop = n * 2;
    let mut offset = 0usize;
    let mut frames = 0usize;
    while offset + n <= samples.len() && frames < 96 {
        for i in 0..n {
            input[i] = samples[offset + i] * window[i];
        }
        if r2c.process(&mut input, &mut spectrum).is_ok() {
            for (bin, c) in spectrum.iter().enumerate().skip(1) {
                let freq = bin as f32 * sr / n as f32;
                if !(65.0..=2200.0).contains(&freq) {
                    continue;
                }
                let mag = (c.re * c.re + c.im * c.im).sqrt() as f64;
                let midi = 69.0 + 12.0 * (freq as f64 / 440.0).log2();
                let pc = ((midi.round() as i32).rem_euclid(12)) as usize;
                chroma[pc] += mag;
            }
            frames += 1;
        }
        offset += hop;
    }

    let sum: f64 = chroma.iter().sum();
    if sum <= 1e-6 {
        return (0, false, false);
    }
    let norm: [f32; 12] = std::array::from_fn(|i| (chroma[i] / sum) as f32);

    let mut best_pc = 0u8;
    let mut best_minor = false;
    let mut best_corr = -2.0f32;
    for pc in 0..12 {
        let c_maj = pearson_rotated(&norm, &KS_MAJOR, pc);
        if c_maj > best_corr {
            best_corr = c_maj;
            best_pc = pc as u8;
            best_minor = false;
        }
        let c_min = pearson_rotated(&norm, &KS_MINOR, pc);
        if c_min > best_corr {
            best_corr = c_min;
            best_pc = pc as u8;
            best_minor = true;
        }
    }
    (best_pc, best_minor, best_corr > 0.35)
}

fn pearson_rotated(chroma: &[f32; 12], tmpl: &[f32; 12], shift: usize) -> f32 {
    let mean_x: f32 = chroma.iter().sum::<f32>() / 12.0;
    let mean_y: f32 = tmpl.iter().sum::<f32>() / 12.0;
    let mut num = 0.0f32;
    let mut dx2 = 0.0f32;
    let mut dy2 = 0.0f32;
    for i in 0..12 {
        let x = chroma[(i + shift) % 12] - mean_x;
        let y = tmpl[i] - mean_y;
        num += x * y;
        dx2 += x * x;
        dy2 += y * y;
    }
    let denom = (dx2 * dy2).sqrt();
    if denom <= 1e-9 {
        0.0
    } else {
        num / denom
    }
}

struct BandFeatures {
    bass: f32,
    vocal: f32,
    drum: f32,
    energy: f32,
}

fn analyze_segment_bands(samples: &[f32], sr: f32, body_rms: f32) -> BandFeatures {
    let n = 1024usize;
    if samples.len() < n {
        return BandFeatures {
            bass: 0.3,
            vocal: 0.3,
            drum: 0.3,
            energy: 0.4,
        };
    }
    let seg_rms = (samples.iter().map(|&x| x * x).sum::<f32>() / samples.len() as f32).sqrt();
    let energy = (seg_rms / (body_rms * 1.2).max(1e-4)).clamp(0.0, 1.0);

    let mut planner = RealFftPlanner::<f32>::new();
    let r2c = planner.plan_fft_forward(n);
    let mut input = vec![0.0f32; n];
    let mut spectrum = r2c.make_output_vec();
    let window: Vec<f32> = (0..n)
        .map(|i| 0.5 * (1.0 - (2.0 * PI * i as f32 / (n - 1) as f32).cos()))
        .collect();

    let hop = n;
    let mut bass_sum = 0.0f64;
    let mut vocal_sum = 0.0f64;
    let mut total_sum = 0.0f64;
    let mut prev_spec = vec![0.0f32; spectrum.len()];
    let mut flux_sum = 0.0f64;
    let mut frames = 0usize;
    let mut offset = 0usize;

    while offset + n <= samples.len() && frames < 64 {
        for i in 0..n {
            input[i] = samples[offset + i] * window[i];
        }
        if r2c.process(&mut input, &mut spectrum).is_ok() {
            let mut frame_flux = 0.0f64;
            let mut frame_mag = 0.0f64;
            for (bin, c) in spectrum.iter().enumerate().skip(1) {
                let freq = bin as f32 * sr / n as f32;
                let mag = (c.re * c.re + c.im * c.im).sqrt();
                let m64 = mag as f64;
                total_sum += m64;
                frame_mag += m64;
                if (20.0..=250.0).contains(&freq) {
                    bass_sum += m64;
                } else if (300.0..=3400.0).contains(&freq) {
                    vocal_sum += m64;
                }
                if frames > 0 {
                    let diff = (mag - prev_spec[bin]).max(0.0);
                    frame_flux += diff as f64;
                }
                prev_spec[bin] = mag;
            }
            if frames > 0 && frame_mag > 1e-6 {
                flux_sum += frame_flux / frame_mag;
            }
            frames += 1;
        }
        offset += hop;
    }

    let bass = if total_sum > 1e-6 {
        ((bass_sum / total_sum) as f32 * 1.8).clamp(0.0, 1.0)
    } else {
        0.3
    };
    let vocal = if total_sum > 1e-6 {
        ((vocal_sum / total_sum) as f32 * 1.35).clamp(0.0, 1.0)
    } else {
        0.3
    };
    let drum = if frames > 1 {
        ((flux_sum / (frames - 1) as f64) as f32 * 2.2).clamp(0.0, 1.0)
    } else {
        0.3
    };

    BandFeatures {
        bass,
        vocal,
        drum,
        energy,
    }
}

fn circle_of_fifths_distance(pc_a: u8, minor_a: bool, pc_b: u8, minor_b: bool) -> i32 {
    // Map minor key to its relative major pitch class (+3 semitones) for harmonic proximity
    let rel_a = ((pc_a as i32) + if minor_a { 3 } else { 0 }).rem_euclid(12) as usize;
    let rel_b = ((pc_b as i32) + if minor_b { 3 } else { 0 }).rem_euclid(12) as usize;
    let diff = (PC_TO_FIFTHS[rel_a] - PC_TO_FIFTHS[rel_b]).abs();
    diff.min(12 - diff)
}

/// Build the exact 24-dim input vector specified by `输入契约.json`.
pub fn build_meloflux_features(
    a: &TrackAcousticProfile,
    b: &TrackAcousticProfile,
    same_artist: bool,
) -> [f32; 24] {
    let bpm_a = a.bpm.clamp(40.0, 220.0);
    let bpm_b = b.bpm.clamp(40.0, 220.0);
    let log2_ratio = (bpm_b / bpm_a).log2().clamp(-1.0, 1.0);

    let key_unknown = !(a.key_known && b.key_known);
    let fifths = if key_unknown {
        3.0
    } else {
        circle_of_fifths_distance(a.key_pc, a.key_is_minor, b.key_pc, b.key_is_minor) as f32
    };
    let mode_same = if !key_unknown && a.key_is_minor == b.key_is_minor {
        1.0
    } else {
        0.0
    };

    [
        bpm_a / 200.0,
        bpm_b / 200.0,
        log2_ratio,
        fifths / 6.0,
        mode_same,
        if key_unknown { 1.0 } else { 0.0 },
        ((b.lufs - a.lufs) / 24.0).clamp(-1.0, 1.0),
        a.ending_decay.clamp(0.0, 1.0),
        a.ending_cut.clamp(0.0, 1.0),
        a.ending_full.clamp(0.0, 1.0),
        b.in_full.clamp(0.0, 1.0),
        (b.intro_sec / 30.0).clamp(0.0, 1.0),
        (a.silence_beats / 4.0).clamp(0.0, 1.0),
        a.vocal_tail.clamp(0.0, 1.0),
        b.vocal_head.clamp(0.0, 1.0),
        a.drum_tail.clamp(0.0, 1.0),
        b.drum_head.clamp(0.0, 1.0),
        a.bass_tail.clamp(0.0, 1.0),
        b.bass_head.clamp(0.0, 1.0),
        a.energy_tail.clamp(0.0, 1.0),
        b.energy_head.clamp(0.0, 1.0),
        a.bpm_confidence.clamp(0.0, 1.0),
        b.bpm_confidence.clamp(0.0, 1.0),
        if same_artist { 1.0 } else { 0.0 },
    ]
}

fn softmax4(logits: [f32; 4]) -> [f32; 4] {
    let max_v = logits
        .iter()
        .copied()
        .fold(f32::NEG_INFINITY, f32::max);
    let exps = logits.map(|x| (x - max_v).exp());
    let sum: f32 = exps.iter().sum::<f32>().max(1e-9);
    exps.map(|e| e / sum)
}

/// Run `meloflux_max.onnx` to produce a full `TransitionPlan`.
pub fn plan_meloflux_transition(
    a: &TrackAcousticProfile,
    b: &TrackAcousticProfile,
    same_artist: bool,
    fallback_crossfade_sec: f32,
) -> MeloFluxPlanResult {
    let feats = build_meloflux_features(a, b, same_artist);
    let rt = runtime();

    if let Some(ref model) = rt.meloflux.model {
        if let Ok(input_tensor) = tract_ndarray::Array2::from_shape_vec((1, 24), feats.to_vec()) {
            let tv: Tensor = input_tensor.into();
            if let Ok(outputs) = model.run(tvec!(tv.into())) {
                if let Ok(view) = outputs[0].to_array_view::<f32>() {
                    let slice = view.as_slice().unwrap_or(&[]);
                    if slice.len() >= 8 && slice.iter().all(|v| v.is_finite()) {
                        let logits = [slice[0], slice[1], slice[2], slice[3]];
                        let probs = softmax4(logits);
                        let (best_idx, &best_prob) = probs
                            .iter()
                            .enumerate()
                            .max_by(|x, y| x.1.total_cmp(y.1))
                            .unwrap_or((3, &0.5));

                        // Contract order: ["beatCut", "bassSwap", "tailRide", "plainBlend"]
                        let strategy = match best_idx {
                            0 => TransitionStrategy::BeatCut,
                            1 => TransitionStrategy::BassSwap,
                            2 => TransitionStrategy::TailRide,
                            _ => TransitionStrategy::PlainBlend,
                        };
                        let strategy_name = match strategy {
                            TransitionStrategy::BeatCut => "BeatCut",
                            TransitionStrategy::BassSwap => "BassSwap",
                            TransitionStrategy::TailRide => "TailRide",
                            TransitionStrategy::PlainBlend => "PlainBlend",
                        };

                        let length_sec = (slice[4] * 25.0).clamp(2.0, 7.0);
                        let duration_ms = (length_sec * 1000.0).round() as u32;
                        let tempo_ratio = (slice[5] + 1.0).clamp(0.92, 1.08);
                        let platform = slice[6].clamp(0.0, 1.0);
                        let echo_send = slice[7].clamp(0.0, 1.0);

                        let in_entry_ms = if b.intro_sec > 0.35 && b.intro_sec < 12.0 {
                            Some((b.intro_sec * 1000.0).round() as u64)
                        } else {
                            None
                        };
                        let out_cue_ms = Some((a.outro_cue_sec * 1000.0).round() as u64);

                        let plan = TransitionPlan {
                            strategy,
                            out_cue_ms,
                            in_entry_ms,
                            duration_ms,
                            tempo_ratio: Some(tempo_ratio),
                            bass_swap_hz: if strategy == TransitionStrategy::BassSwap {
                                Some(180.0)
                            } else {
                                None
                            },
                            platform: Some(platform),
                            echo_send: Some(echo_send),
                        };

                        return MeloFluxPlanResult {
                            plan,
                            strategy_probs: probs,
                            confidence: best_prob,
                            engine: "meloflux_onnx".to_string(),
                            summary: format!("MeloFlux · {strategy_name} {:.1}s", length_sec),
                        };
                    }
                }
            }
        }
    }

    // Safe fallback if ONNX model is unavailable
    let dur_ms = (fallback_crossfade_sec.clamp(1.0, 12.0) * 1000.0).round() as u32;
    MeloFluxPlanResult {
        plan: TransitionPlan {
            strategy: TransitionStrategy::PlainBlend,
            out_cue_ms: Some((a.outro_cue_sec * 1000.0).round() as u64),
            in_entry_ms: None,
            duration_ms: dur_ms,
            tempo_ratio: Some(1.0),
            bass_swap_hz: None,
            platform: None,
            echo_send: None,
        },
        strategy_probs: [0.0, 0.0, 0.0, 1.0],
        confidence: 1.0,
        engine: "plain_fallback".to_string(),
        summary: format!("平滑交叉淡化 {:.1}s", dur_ms as f32 / 1000.0),
    }
}

fn cosine_sim(a: &[f32], b: &[f32]) -> f32 {
    let mut dot = 0.0f64;
    let mut na = 0.0f64;
    let mut nb = 0.0f64;
    for (&x, &y) in a.iter().zip(b.iter()) {
        let xf = x as f64;
        let yf = y as f64;
        dot += xf * yf;
        na += xf * xf;
        nb += yf * yf;
    }
    let denom = (na * nb).sqrt();
    if denom <= 1e-12 {
        0.5
    } else {
        ((dot / denom) as f32 * 0.5 + 0.5).clamp(0.0, 1.0)
    }
}

fn compute_tempo_compat(bpm_a: f32, bpm_b: f32) -> f32 {
    if bpm_a <= 20.0 || bpm_b <= 20.0 {
        return 0.5;
    }
    let ratios = [bpm_b / bpm_a, (bpm_b * 2.0) / bpm_a, (bpm_b * 0.5) / bpm_a];
    let min_diff = ratios
        .iter()
        .map(|r| (r - 1.0).abs())
        .fold(f32::INFINITY, f32::min);
    (1.0 - (min_diff / 0.25)).clamp(0.0, 1.0)
}

fn compute_key_compat(a: &TrackAcousticProfile, b: &TrackAcousticProfile) -> f32 {
    if !(a.key_known && b.key_known) {
        return 0.5;
    }
    let d = circle_of_fifths_distance(a.key_pc, a.key_is_minor, b.key_pc, b.key_is_minor) as f32;
    (1.0 - d / 6.0).clamp(0.0, 1.0)
}

fn compute_energy_compat(a: &TrackAcousticProfile, b: &TrackAcousticProfile) -> f32 {
    (1.0 - (a.energy_tail - b.energy_head).abs()).clamp(0.0, 1.0)
}

fn artists_match(a: Option<&str>, b: Option<&str>) -> bool {
    let na = a.unwrap_or("").trim().to_ascii_lowercase();
    let nb = b.unwrap_or("").trim().to_ascii_lowercase();
    !na.is_empty() && !nb.is_empty() && na == nb
}

/// Rank candidate next tracks using `flowrank_max.onnx` when real 512-dim CLAP vectors are provided,
/// or using the rule-teacher scalar formula (never feeding OOD zero vectors into the MLP) when CLAP is absent.
pub fn rank_flow_candidates(req: &FlowRankRequest) -> Vec<FlowRankScoredItem> {
    let rt = runtime();
    let cur_prof = req
        .current_profile
        .clone()
        .or_else(|| get_cached_profile(&req.current_track_id))
        .unwrap_or_else(|| TrackAcousticProfile::fallback(req.current_track_id.clone(), 210.0));

    // Auto-inject cached centered CLAP fingerprints when CLAP component is enabled
    let cached_cur_clap = crate::audio_engine::clap_engine::get_centered_fingerprints(&req.current_track_id);
    let cur_emb_opt = req
        .current_clap_emb
        .as_ref()
        .filter(|v| v.len() == 512)
        .cloned()
        .or_else(|| cached_cur_clap.as_ref().map(|c| c.0.clone()));
    let cur_tail_opt = req
        .current_clap_tail
        .as_ref()
        .filter(|v| v.len() == 512)
        .cloned()
        .or_else(|| cached_cur_clap.as_ref().map(|c| c.2.clone()));
    let cur_clap_ok = cur_emb_opt.is_some() && cur_tail_opt.is_some();

    let mut results = Vec::with_capacity(req.candidates.len());

    for cand in &req.candidates {
        let cand_prof = cand
            .profile
            .clone()
            .or_else(|| get_cached_profile(&cand.track_id))
            .unwrap_or_else(|| TrackAcousticProfile::fallback(cand.track_id.clone(), 210.0));

        let tempo_score = compute_tempo_compat(cur_prof.bpm, cand_prof.bpm);
        let key_score = compute_key_compat(&cur_prof, &cand_prof);
        let energy_score = compute_energy_compat(&cur_prof, &cand_prof);
        let same_artist = artists_match(req.current_artist.as_deref(), cand.artist.as_deref());
        let same_artist_f = if same_artist { 1.0f32 } else { 0.0f32 };

        let cached_cand_clap = if cur_clap_ok {
            crate::audio_engine::clap_engine::get_centered_fingerprints(&cand.track_id)
        } else {
            None
        };
        let cand_emb_opt = cand
            .clap_emb
            .as_ref()
            .filter(|v| v.len() == 512)
            .cloned()
            .or_else(|| cached_cand_clap.as_ref().map(|c| c.0.clone()));
        let cand_head_opt = cand
            .clap_head
            .as_ref()
            .filter(|v| v.len() == 512)
            .cloned()
            .or_else(|| cached_cand_clap.as_ref().map(|c| c.1.clone()));

        let mut onnx_score: Option<f32> = None;
        if let (Some(ref model), Some(ea), Some(ta), Some(eb), Some(hb)) = (
            &rt.flowrank.model,
            &cur_emb_opt,
            &cur_tail_opt,
            &cand_emb_opt,
            &cand_head_opt,
        ) {
                let mut input_vec = Vec::with_capacity(1030);
                for i in 0..512 {
                    input_vec.push(ea[i] * eb[i]);
                }
                for i in 0..512 {
                    input_vec.push(ta[i] * hb[i]);
                }
                let sim = cosine_sim(ea, eb);
                let seam = cosine_sim(ta, hb);
                input_vec.push(sim);
                input_vec.push(seam);
                input_vec.push(tempo_score);
                input_vec.push(key_score);
                input_vec.push(energy_score);
                input_vec.push(same_artist_f);

                if let Ok(arr) = tract_ndarray::Array2::from_shape_vec((1, 1030), input_vec) {
                    let tv: Tensor = arr.into();
                    if let Ok(out) = model.run(tvec!(tv.into())) {
                        if let Ok(view) = out[0].to_array_view::<f32>() {
                            if let Some(&s) = view.as_slice().and_then(|s| s.first()) {
                                if s.is_finite() {
                                    onnx_score = Some(s.clamp(0.0, 1.0));
                                }
                            }
                        }
                    }
                }
        }

        let (score, engine) = if let Some(s) = onnx_score {
            (s, "flowrank_onnx".to_string())
        } else {
            // Rule-teacher scalar fallback (neutral 0.5 for missing sim & seam, exact teacher weights):
            // sim/seam neutral 0.5 * 0.56 + tempo*0.18 + key*0.12 + energy*0.14 - same_artist*0.18
            let rule_score = (0.5 * 0.56
                + tempo_score * 0.18
                + key_score * 0.12
                + energy_score * 0.14
                - same_artist_f * 0.18)
                .clamp(0.0, 1.0);
            (rule_score, "rule_teacher_fallback".to_string())
        };

        results.push(FlowRankScoredItem {
            track_id: cand.track_id.clone(),
            score,
            engine,
            tempo_score,
            key_score,
            energy_score,
            same_artist,
        });
    }

    results.sort_by(|a, b| b.score.total_cmp(&a.score));
    results
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_and_runs_real_meloflux_onnx_model() {
        let status = get_status();
        assert!(
            status.meloflux_loaded,
            "meloflux_max.onnx should load: {:?}",
            status.meloflux_error
        );

        let mut a = TrackAcousticProfile::fallback("a".into(), 210.0);
        a.bpm = 124.0;
        a.bpm_confidence = 0.9;
        a.key_pc = 0;
        a.key_known = true;
        a.ending_full = 1.0;
        a.ending_decay = 0.0;
        a.drum_tail = 0.85;
        a.bass_tail = 0.8;

        let mut b = TrackAcousticProfile::fallback("b".into(), 220.0);
        b.bpm = 126.0;
        b.bpm_confidence = 0.9;
        b.key_pc = 7; // fifth away
        b.key_known = true;
        b.in_full = 1.0;
        b.drum_head = 0.85;
        b.bass_head = 0.8;

        let res = plan_meloflux_transition(&a, &b, false, 4.0);
        assert_eq!(res.engine, "meloflux_onnx");
        assert!(res.plan.duration_ms >= 1200 && res.plan.duration_ms <= 24000);
        let ratio = res.plan.tempo_ratio.unwrap_or(1.0);
        assert!((0.92..=1.08).contains(&ratio));
        let prob_sum: f32 = res.strategy_probs.iter().sum();
        assert!((prob_sum - 1.0).abs() < 1e-3);
    }

    #[test]
    fn loads_real_flowrank_onnx_and_falls_back_cleanly_without_clap() {
        let status = get_status();
        assert!(
            status.flowrank_loaded,
            "flowrank_max.onnx should load: {:?}",
            status.flowrank_error
        );

        let mut cur = TrackAcousticProfile::fallback("cur".into(), 200.0);
        cur.bpm = 120.0;
        cur.key_pc = 0;
        cur.key_known = true;
        cur.energy_tail = 0.7;

        let mut good = TrackAcousticProfile::fallback("good".into(), 200.0);
        good.bpm = 121.0;
        good.key_pc = 0;
        good.key_known = true;
        good.energy_head = 0.7;

        let mut same_ar = good.clone();
        same_ar.track_id = "same_ar".into();

        // 1. Without CLAP -> must use rule_teacher_fallback (no zero-vector OOD input)
        let req_no_clap = FlowRankRequest {
            current_track_id: "cur".into(),
            current_artist: Some("Artist A".into()),
            current_profile: Some(cur.clone()),
            current_clap_emb: None,
            current_clap_tail: None,
            candidates: vec![
                FlowRankCandidateInput {
                    track_id: "same_ar".into(),
                    artist: Some("Artist A".into()),
                    profile: Some(same_ar),
                    clap_emb: None,
                    clap_head: None,
                },
                FlowRankCandidateInput {
                    track_id: "good".into(),
                    artist: Some("Artist B".into()),
                    profile: Some(good.clone()),
                    clap_emb: None,
                    clap_head: None,
                },
            ],
        };
        let ranked = rank_flow_candidates(&req_no_clap);
        assert_eq!(ranked.len(), 2);
        assert_eq!(ranked[0].engine, "rule_teacher_fallback");
        assert_eq!(ranked[0].track_id, "good");
        assert!(ranked[0].score > ranked[1].score);

        // 2. With 512-dim CLAP vectors -> must run real flowrank_max.onnx
        let unit = vec![(1.0f32 / 512.0f32).sqrt(); 512];
        let req_with_clap = FlowRankRequest {
            current_track_id: "cur".into(),
            current_artist: Some("Artist A".into()),
            current_profile: Some(cur),
            current_clap_emb: Some(unit.clone()),
            current_clap_tail: Some(unit.clone()),
            candidates: vec![FlowRankCandidateInput {
                track_id: "good".into(),
                artist: Some("Artist B".into()),
                profile: Some(good),
                clap_emb: Some(unit.clone()),
                clap_head: Some(unit),
            }],
        };
        let ranked_onnx = rank_flow_candidates(&req_with_clap);
        assert_eq!(ranked_onnx.len(), 1);
        assert_eq!(ranked_onnx[0].engine, "flowrank_onnx");
        assert!((0.0..=1.0).contains(&ranked_onnx[0].score));
    }
}
