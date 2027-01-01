use serde::{Deserialize, Serialize};
use std::f32::consts::{FRAC_PI_2, PI};

/// Reserved transition strategies for MeloFlux ONNX distilled model (Melo 2.2).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TransitionStrategy {
    PlainBlend,
    BeatCut,
    TailRide,
    BassSwap,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransitionPlan {
    pub strategy: TransitionStrategy,
    pub out_cue_ms: Option<u64>,
    pub in_entry_ms: Option<u64>,
    pub duration_ms: u32,
    pub tempo_ratio: Option<f32>,
    pub bass_swap_hz: Option<f32>,
    #[serde(default)]
    pub platform: Option<f32>,
    #[serde(default)]
    pub echo_send: Option<f32>,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AbLoopRange {
    pub start_ms: u64,
    pub end_ms: u64,
}

/// 4th-order Linkwitz-Riley (LR4, 24 dB/oct) high-pass filter
/// built from two cascaded 2nd-order Butterworth high-pass biquads.
#[derive(Clone, Copy)]
struct Lr4HighPass {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    // Two cascaded biquad stages per channel (stereo)
    z1: [[f32; 2]; 2],
    z2: [[f32; 2]; 2],
}

impl Lr4HighPass {
    fn new(cutoff_hz: f32, sample_rate: u32) -> Self {
        let sr = sample_rate.max(8000) as f32;
        let fc = cutoff_hz.clamp(40.0, sr * 0.4).clamp(40.0, 600.0);
        let w0 = 2.0 * PI * fc / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let q = std::f32::consts::FRAC_1_SQRT_2; // Butterworth Q = 0.7071
        let alpha = sin_w0 / (2.0 * q);
        let a0 = 1.0 + alpha;
        Self {
            b0: ((1.0 + cos_w0) * 0.5) / a0,
            b1: (-(1.0 + cos_w0)) / a0,
            b2: ((1.0 + cos_w0) * 0.5) / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
            z1: [[0.0; 2]; 2],
            z2: [[0.0; 2]; 2],
        }
    }

    #[inline]
    fn process_sample(&mut self, x: f32, ch: usize) -> f32 {
        let c = ch.min(1);
        let y1 = self.b0 * x + self.z1[c][0];
        self.z1[c][0] = self.b1 * x - self.a1 * y1 + self.z2[c][0];
        self.z2[c][0] = self.b2 * x - self.a2 * y1;

        let y2 = self.b0 * y1 + self.z1[c][1];
        self.z1[c][1] = self.b1 * y1 - self.a1 * y2 + self.z2[c][1];
        self.z2[c][1] = self.b2 * y1 - self.a2 * y2;
        y2
    }
}

pub struct CrossfadeState {
    pub plan: TransitionPlan,
    pub total_frames: u64,
    pub elapsed_frames: u64,
    lr4_hp: Lr4HighPass,
    echo_buf: Vec<f32>,
    echo_pos: usize,
    echo_send: f32,
    platform: f32,
}

impl CrossfadeState {
    pub fn new(plan: TransitionPlan, sample_rate: u32) -> Self {
        let dur_ms = plan.duration_ms.max(100) as u64;
        let sr = sample_rate.max(8000);
        let total_frames = ((dur_ms * sr as u64) / 1000).max(1);
        let swap_hz = plan.bass_swap_hz.unwrap_or(180.0).clamp(60.0, 400.0);
        let echo_send = plan.echo_send.unwrap_or(0.0).clamp(0.0, 0.75);
        let platform = plan.platform.unwrap_or(0.0).clamp(0.0, 0.6);
        // ~280ms stereo delay buffer for gentle echo-out tail when MeloFlux requests echo_send
        let echo_frames = ((sr as f32 * 0.28).round() as usize).max(1);
        let echo_buf = if echo_send > 0.02 {
            vec![0.0f32; echo_frames * 2]
        } else {
            Vec::new()
        };
        Self {
            plan,
            total_frames,
            elapsed_frames: 0,
            lr4_hp: Lr4HighPass::new(swap_hz, sr),
            echo_buf,
            echo_pos: 0,
            echo_send,
            platform,
        }
    }

    /// Equal-power cos/sin crossfade gains at progress `t ∈ [0, 1]`.
    #[inline]
    pub fn equal_power_gains(t: f32) -> (f32, f32) {
        let clamped = t.clamp(0.0, 1.0);
        let angle = clamped * FRAC_PI_2;
        (angle.cos(), angle.sin())
    }

    /// Mix `outgoing` and `incoming` interleaved frames into `out`.
    /// Returns `true` when crossfade completes.
    pub fn mix_buffers(
        &mut self,
        outgoing: &[f32],
        incoming: &[f32],
        channels: usize,
        out: &mut Vec<f32>,
    ) -> bool {
        let ch = channels.max(1);
        let frames = (incoming.len() / ch).max(outgoing.len() / ch);
        out.clear();
        out.reserve(frames * ch);
        let is_bass_swap = self.plan.strategy == TransitionStrategy::BassSwap;

        for f in 0..frames {
            let raw_t = (self.elapsed_frames as f32 / self.total_frames as f32).clamp(0.0, 1.0);
            // Apply MeloFlux platform plateau: hold overlap smoothly around midpoint when platform > 0
            let t = if self.platform > 0.02 {
                let p = self.platform * 0.45;
                if raw_t < p {
                    (raw_t / p) * 0.5
                } else if raw_t > 1.0 - p {
                    0.5 + ((raw_t - (1.0 - p)) / p) * 0.5
                } else {
                    0.5
                }
            } else {
                raw_t
            };
            let (out_gain, in_gain) = match self.plan.strategy {
                TransitionStrategy::BeatCut => {
                    if raw_t < 0.5 {
                        (1.0, 0.0)
                    } else {
                        (0.0, 1.0)
                    }
                }
                TransitionStrategy::TailRide => {
                    let og = (1.0 - raw_t * raw_t).clamp(0.0, 1.0);
                    let ig = (t * FRAC_PI_2).sin();
                    (og, ig)
                }
                TransitionStrategy::PlainBlend | TransitionStrategy::BassSwap => {
                    Self::equal_power_gains(t)
                }
            };

            let bass_cut_mix = if is_bass_swap {
                (1.0 - raw_t * 2.0).clamp(0.0, 1.0)
            } else {
                0.0
            };

            let use_echo = !self.echo_buf.is_empty() && self.echo_send > 0.02;
            let echo_frames = if use_echo { self.echo_buf.len() / 2 } else { 0 };

            for c in 0..ch {
                let o_s = outgoing.get(f * ch + c).copied().unwrap_or(0.0);
                let mut i_s = incoming.get(f * ch + c).copied().unwrap_or(0.0);
                if is_bass_swap && bass_cut_mix > 0.01 && c < 2 {
                    let hp = self.lr4_hp.process_sample(i_s, c);
                    i_s = i_s * (1.0 - bass_cut_mix) + hp * bass_cut_mix;
                }
                let mut mixed = o_s * out_gain + i_s * in_gain;
                if use_echo && c < 2 {
                    let idx = self.echo_pos * 2 + c;
                    let delayed = self.echo_buf[idx];
                    self.echo_buf[idx] = o_s * self.echo_send * (1.0 - raw_t * 0.6) + delayed * 0.35;
                    mixed += delayed * 0.45 * (1.0 - raw_t * 0.35);
                }
                out.push(mixed);
            }
            if use_echo && echo_frames > 0 {
                self.echo_pos = (self.echo_pos + 1) % echo_frames;
            }
            self.elapsed_frames = self.elapsed_frames.saturating_add(1);
        }

        self.elapsed_frames >= self.total_frames
    }
}

#[cfg(test)]
pub fn gapless_concat(
    active_tail: &[f32],
    next_head: &[f32],
    needed_samples: usize,
    out: &mut Vec<f32>,
) -> usize {
    out.clear();
    let take_a = active_tail.len().min(needed_samples);
    if take_a > 0 {
        out.extend_from_slice(&active_tail[..take_a]);
    }
    let rem = needed_samples.saturating_sub(take_a);
    let take_b = next_head.len().min(rem);
    if take_b > 0 {
        out.extend_from_slice(&next_head[..take_b]);
    }
    take_b
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn equal_power_crossfade_conserves_energy() {
        for i in 0..=20 {
            let t = i as f32 / 20.0;
            let (g_out, g_in) = CrossfadeState::equal_power_gains(t);
            let power = g_out * g_out + g_in * g_in;
            assert!((power - 1.0).abs() < 1e-5, "t={t} power={power}");
        }
    }

    #[test]
    fn transition_plan_round_trips_meloflux_strategies() {
        let plan = TransitionPlan {
            strategy: TransitionStrategy::BassSwap,
            out_cue_ms: Some(182_000),
            in_entry_ms: Some(1_500),
            duration_ms: 4_000,
            tempo_ratio: Some(1.02),
            bass_swap_hz: Some(160.0),
            platform: Some(0.25),
            echo_send: Some(0.18),
        };
        let raw = serde_json::to_string(&plan).expect("serialize");
        assert!(raw.contains("\"bassSwap\""));
        let decoded: TransitionPlan = serde_json::from_str(&raw).expect("deserialize");
        assert_eq!(decoded.strategy, TransitionStrategy::BassSwap);
        assert_eq!(decoded.duration_ms, 4_000);
    }

    #[test]
    fn gapless_concat_joins_exact_sample_boundary_with_zero_silence() {
        let tail = [0.2f32, 0.3, 0.4, 0.5];
        let next = [0.6f32, 0.7, 0.8, 0.9];
        let mut out = Vec::new();
        let pulled = gapless_concat(&tail, &next, 8, &mut out);
        assert_eq!(pulled, 4);
        assert_eq!(out, vec![0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]);
    }

    #[test]
    fn lr4_highpass_attenuates_sub_bass_and_preserves_highs() {
        let mut hp = Lr4HighPass::new(180.0, 48000);
        let mut sub_energy = 0.0f32;
        let mut hi_energy = 0.0f32;
        for i in 0..4800 {
            let s_sub = (2.0 * PI * 45.0 * i as f32 / 48000.0).sin();
            let y_sub = hp.process_sample(s_sub, 0);
            if i >= 2400 {
                sub_energy += y_sub * y_sub;
            }
        }
        let mut hp2 = Lr4HighPass::new(180.0, 48000);
        for i in 0..4800 {
            let s_hi = (2.0 * PI * 2000.0 * i as f32 / 48000.0).sin();
            let y_hi = hp2.process_sample(s_hi, 0);
            if i >= 2400 {
                hi_energy += y_hi * y_hi;
            }
        }
        assert!(sub_energy < 5.0, "expected strong 45Hz attenuation, got {sub_energy}");
        assert!(hi_energy > 1100.0, "expected 2kHz preserved, got {hi_energy}");
    }
}
