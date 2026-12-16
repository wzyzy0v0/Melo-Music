//! Native Rust FlowMix Analyzer (BPM / intro onset / outro cue / beat-sync rate).
//! Note: Dual-deck crossfade execution is scheduled for Milestone 3.

use serde::Serialize;
use std::f32::consts::PI;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackMixProfile {
    pub track_id: String,
    pub duration_sec: f64,
    pub bpm: f64,
    pub bpm_confidence: f64,
    pub intro_entry_sec: f64,
    pub outro_cue_sec: f64,
    pub body_rms: f64,
}

pub fn analyze_mono_samples(track_id: &str, mono: &[f32], sample_rate: u32) -> TrackMixProfile {
    let sr = sample_rate.max(8000) as f64;
    let total = mono.len();
    let dur = total as f64 / sr;
    let win50 = ((sr * 0.05) as usize).max(1);
    let num_frames = total / win50;
    let mut rms_env = vec![0.0_f32; num_frames];
    let mut sorted = Vec::with_capacity(num_frames);

    for f in 0..num_frames {
        let s = f * win50;
        let sq: f64 = mono[s..s + win50].iter().map(|&v| (v as f64) * (v as f64)).sum();
        let r = (sq / win50 as f64).sqrt() as f32;
        rms_env[f] = r;
        if r > 0.004 { sorted.push(r); }
    }
    sorted.sort_by(|a, b| a.total_cmp(b));
    let body_rms = if !sorted.is_empty() { sorted[((sorted.len() as f64 * 0.65) as usize).min(sorted.len() - 1)] as f64 } else { 0.12 };

    let intro_th = (body_rms * 0.22).max(0.015) as f32;
    let mut intro = 0.0_f64;
    for f in 0..num_frames.saturating_sub(2).min(440) {
        if rms_env[f] >= intro_th && rms_env[f + 1] >= intro_th * 0.85 {
            intro = (f as f64 * 0.05 - 0.12).max(0.0);
            break;
        }
    }
    intro = intro.min(12.0);

    let outro_th = (body_rms * 0.42).max(0.02) as f32;
    let mut last_strong = num_frames.saturating_sub(1);
    for f in (num_frames.saturating_sub(640)..num_frames).rev() {
        if rms_env[f] >= outro_th { last_strong = f; break; }
    }
    let outro = (last_strong as f64 * 0.05 - 1.5).max(dur - 24.0).min(dur - 3.5).max((dur * 0.65).max(10.0));

    let slice_start = (dur * 0.22).max(12.0).min((dur - 34.0).max(0.0));
    let slice_dur = (dur - slice_start - 2.0).max(8.0).min(32.0);
    let (bpm, conf) = estimate_bpm(mono, sr, slice_start, slice_dur);

    TrackMixProfile {
        track_id: track_id.into(), duration_sec: dur, bpm, bpm_confidence: conf,
        intro_entry_sec: (intro * 100.0).round() / 100.0,
        outro_cue_sec: (outro * 100.0).round() / 100.0,
        body_rms: (body_rms * 10000.0).round() / 10000.0,
    }
}

fn estimate_bpm(mono: &[f32], sr: f64, start_sec: f64, dur_sec: f64) -> (f64, f64) {
    let start = (start_sec * sr) as usize;
    let end = mono.len().min(start + (dur_sec * sr) as usize);
    if end.saturating_sub(start) < (sr * 6.0) as usize { return (0.0, 0.0); }

    let alpha = ((1.0 / sr) / (1.0 / (2.0 * PI as f64 * 180.0) + 1.0 / sr)) as f32;
    let hop = ((sr * 0.01) as usize).max(1);
    let env_rate = sr / hop as f64;
    let frames = (end - start) / hop;
    let mut env = vec![0.0_f32; frames];
    let mut lp = 0.0_f32;
    for f in 0..frames {
        let base = start + f * hop;
        let mut sum = 0.0_f32;
        for j in 0..hop { lp += alpha * (mono[base + j] - lp); sum += lp * lp; }
        env[f] = (sum / hop as f32).sqrt();
    }

    let mut flux = vec![0.0_f32; frames];
    let mut mean = 0.0_f32;
    for f in 1..frames { flux[f] = (env[f] - env[f - 1]).max(0.0); mean += flux[f]; }
    mean /= frames.max(1) as f32;
    for v in &mut flux { *v = (*v - mean * 0.5).max(0.0); }

    let min_lag = ((60.0 / 160.0) * env_rate).floor().max(1.0) as usize;
    let max_lag = (((60.0 / 70.0) * env_rate).ceil() as usize).min(frames / 3);
    if max_lag <= min_lag { return (0.0, 0.0); }

    let (mut best_lag, mut best_score, mut sum_scores, mut count) = (min_lag, -1.0_f64, 0.0_f64, 0usize);
    for lag in min_lag..=max_lag {
        let limit = frames - lag;
        let corr: f64 = (0..limit).map(|i| (flux[i] * flux[i + lag]) as f64).sum();
        let cand = (60.0 * env_rate) / lag as f64;
        let prior = (1.0 - (cand - 116.0).abs() / 140.0).max(0.0);
        let w = (corr / limit as f64) * (0.85 + 0.15 * prior);
        sum_scores += w; count += 1;
        if w > best_score { best_score = w; best_lag = lag; }
    }
    let avg = sum_scores / count.max(1) as f64;
    let ratio = if avg > 1e-9 { best_score / avg } else { 0.0 };
    let bpm = (((60.0 * env_rate) / best_lag as f64) * 10.0).round() / 10.0;
    let conf = ((ratio - 1.08) / 0.85).clamp(0.0, 1.0);
    if conf < 0.18 || !bpm.is_finite() { (0.0, 0.0) } else { (bpm, conf) }
}

pub fn compute_beat_sync_rate(out_bpm: f64, in_bpm: f64) -> f64 {
    if out_bpm < 50.0 || in_bpm < 50.0 { return 1.0; }
    let candidates = [out_bpm / in_bpm, (out_bpm * 2.0) / in_bpm, out_bpm / (in_bpm * 2.0)];
    let (mut best, mut dist) = (1.0, f64::INFINITY);
    for r in candidates {
        let d = (r - 1.0).abs();
        if d < dist { dist = d; best = r; }
    }
    if dist > 0.12 { 1.0 } else { ((best * 10000.0).round() / 10000.0).clamp(0.9, 1.1) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn beat_sync_handles_half_time() {
        let r = compute_beat_sync_rate(140.0, 72.0);
        assert!((r - (140.0 / 144.0)).abs() < 0.01);
    }
}
