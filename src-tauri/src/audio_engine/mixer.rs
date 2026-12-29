use serde::{Deserialize, Serialize};
use std::f32::consts::FRAC_PI_2;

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
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AbLoopRange {
    pub start_ms: u64,
    pub end_ms: u64,
}

pub struct CrossfadeState {
    pub plan: TransitionPlan,
    pub total_frames: u64,
    pub elapsed_frames: u64,
    /// One-pole lowpass state per channel for BassSwap low-end cut on incoming deck
    hp_lp_state: [f32; 2],
    hp_alpha: f32,
}

impl CrossfadeState {
    pub fn new(plan: TransitionPlan, sample_rate: u32) -> Self {
        let dur_ms = plan.duration_ms.max(100) as u64;
        let total_frames = ((dur_ms * sample_rate.max(8000) as u64) / 1000).max(1);
        let swap_hz = plan.bass_swap_hz.unwrap_or(180.0).clamp(60.0, 400.0);
        let hp_alpha =
            (2.0 * std::f32::consts::PI * swap_hz / sample_rate.max(8000) as f32).clamp(0.005, 0.3);
        Self {
            plan,
            total_frames,
            elapsed_frames: 0,
            hp_lp_state: [0.0; 2],
            hp_alpha,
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
            let t = (self.elapsed_frames as f32 / self.total_frames as f32).clamp(0.0, 1.0);
            let (out_gain, in_gain) = match self.plan.strategy {
                TransitionStrategy::BeatCut => {
                    if t < 0.5 {
                        (1.0, 0.0)
                    } else {
                        (0.0, 1.0)
                    }
                }
                TransitionStrategy::TailRide => {
                    // Hold outgoing longer while gently bringing incoming up
                    let og = (1.0 - t * t).clamp(0.0, 1.0);
                    let ig = (t * FRAC_PI_2).sin();
                    (og, ig)
                }
                TransitionStrategy::PlainBlend | TransitionStrategy::BassSwap => {
                    Self::equal_power_gains(t)
                }
            };

            // For BassSwap: attenuate sub-bass on incoming deck during first half of blend
            let bass_cut_mix = if is_bass_swap {
                (1.0 - t * 2.0).clamp(0.0, 1.0)
            } else {
                0.0
            };

            for c in 0..ch {
                let o_s = outgoing.get(f * ch + c).copied().unwrap_or(0.0);
                let mut i_s = incoming.get(f * ch + c).copied().unwrap_or(0.0);
                if is_bass_swap && bass_cut_mix > 0.01 && c < 2 {
                    self.hp_lp_state[c] += self.hp_alpha * (i_s - self.hp_lp_state[c]);
                    let hp = i_s - self.hp_lp_state[c];
                    i_s = i_s * (1.0 - bass_cut_mix) + hp * bass_cut_mix;
                }
                out.push(o_s * out_gain + i_s * in_gain);
            }
            self.elapsed_frames = self.elapsed_frames.saturating_add(1);
        }

        self.elapsed_frames >= self.total_frames
    }
}

/// Pure helper that performs gapless sample-exact concatenation from an active deck slice
/// and a preloaded next deck slice into `out`.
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
}
