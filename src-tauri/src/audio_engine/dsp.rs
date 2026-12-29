use serde::{Deserialize, Serialize};
use std::f32::consts::PI;

pub const EQ_FREQUENCIES: [f32; 10] = [
    31.0, 62.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CrossfeedMode {
    #[default]
    Off,
    Gentle,
    Standard,
    Spatial,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DspConfig {
    #[serde(default)]
    pub eq_enabled: bool,
    #[serde(default)]
    pub eq_gains: [f32; 10],
    #[serde(default)]
    pub crossfeed_mode: CrossfeedMode,
    #[serde(default)]
    pub loudness_normalization: bool,
    #[serde(default = "default_rate")]
    pub playback_rate: f32,
    #[serde(default = "default_true")]
    pub preserve_pitch: bool,
    #[serde(default = "default_one")]
    pub volume: f32,
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub spectrum_enabled: bool,
}

fn default_rate() -> f32 {
    1.0
}
fn default_true() -> bool {
    true
}
fn default_one() -> f32 {
    1.0
}

impl Default for DspConfig {
    fn default() -> Self {
        Self {
            eq_enabled: false,
            eq_gains: [0.0; 10],
            crossfeed_mode: CrossfeedMode::Off,
            loudness_normalization: false,
            playback_rate: 1.0,
            preserve_pitch: true,
            volume: 1.0,
            muted: false,
            spectrum_enabled: false,
        }
    }
}

impl DspConfig {
    pub fn is_bit_perfect_bypass(&self) -> bool {
        !self.eq_enabled
            && self.crossfeed_mode == CrossfeedMode::Off
            && !self.loudness_normalization
            && (self.playback_rate - 1.0).abs() < 0.005
            && !self.muted
            && (self.volume - 1.0).abs() < 0.001
    }

    pub fn has_audible_dsp(&self) -> bool {
        self.eq_enabled
            || self.crossfeed_mode != CrossfeedMode::Off
            || self.loudness_normalization
            || (self.playback_rate - 1.0).abs() >= 0.005
    }
}

#[derive(Clone, Copy)]
struct BiquadCoeffs {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
}

impl BiquadCoeffs {
    fn identity() -> Self {
        Self {
            b0: 1.0,
            b1: 0.0,
            b2: 0.0,
            a1: 0.0,
            a2: 0.0,
        }
    }

    fn peaking(sr: f32, freq: f32, q: f32, gain_db: f32) -> Self {
        if gain_db.abs() < 0.01 || freq >= sr * 0.48 {
            return Self::identity();
        }
        let a = 10.0_f32.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * freq / sr;
        let alpha = w0.sin() / (2.0 * q);
        let cos_w0 = w0.cos();
        let b0 = 1.0 + alpha * a;
        let b1 = -2.0 * cos_w0;
        let b2 = 1.0 - alpha * a;
        let a0 = 1.0 + alpha / a;
        let a1 = -2.0 * cos_w0;
        let a2 = 1.0 - alpha / a;
        Self {
            b0: b0 / a0,
            b1: b1 / a0,
            b2: b2 / a0,
            a1: a1 / a0,
            a2: a2 / a0,
        }
    }

    fn low_shelf(sr: f32, freq: f32, gain_db: f32) -> Self {
        if gain_db.abs() < 0.01 || freq >= sr * 0.48 {
            return Self::identity();
        }
        let a = 10.0_f32.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * freq / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 * 0.5 * (2.0_f32).sqrt();
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        let b0 = a * ((a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha);
        let b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cos_w0);
        let b2 = a * ((a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha);
        let a0 = (a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha;
        let a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cos_w0);
        let a2 = (a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha;
        Self {
            b0: b0 / a0,
            b1: b1 / a0,
            b2: b2 / a0,
            a1: a1 / a0,
            a2: a2 / a0,
        }
    }

    fn high_shelf(sr: f32, freq: f32, gain_db: f32) -> Self {
        if gain_db.abs() < 0.01 || freq >= sr * 0.48 {
            return Self::identity();
        }
        let a = 10.0_f32.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * freq / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 * 0.5 * (2.0_f32).sqrt();
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        let b0 = a * ((a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha);
        let b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cos_w0);
        let b2 = a * ((a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha);
        let a0 = (a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha;
        let a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cos_w0);
        let a2 = (a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha;
        Self {
            b0: b0 / a0,
            b1: b1 / a0,
            b2: b2 / a0,
            a1: a1 / a0,
            a2: a2 / a0,
        }
    }
}

#[derive(Clone, Copy, Default)]
struct BiquadState {
    z1: f32,
    z2: f32,
}

impl BiquadState {
    #[inline]
    fn process(&mut self, x: f32, c: BiquadCoeffs) -> f32 {
        let y = c.b0 * x + self.z1;
        self.z1 = c.b1 * x - c.a1 * y + self.z2;
        self.z2 = c.b2 * x - c.a2 * y;
        y
    }
}

struct ParametricEq {
    sr: f32,
    channels: usize,
    coeffs: [BiquadCoeffs; 10],
    states: Vec<[BiquadState; 10]>,
}

impl ParametricEq {
    fn new(sr: u32, channels: usize) -> Self {
        Self {
            sr: sr.max(8000) as f32,
            channels,
            coeffs: [BiquadCoeffs::identity(); 10],
            states: vec![[BiquadState::default(); 10]; channels],
        }
    }

    fn update(&mut self, enabled: bool, gains: &[f32; 10]) {
        for i in 0..10 {
            let g = if enabled {
                gains[i].clamp(-12.0, 12.0)
            } else {
                0.0
            };
            self.coeffs[i] = match i {
                0 => BiquadCoeffs::low_shelf(self.sr, EQ_FREQUENCIES[i], g),
                9 => BiquadCoeffs::high_shelf(self.sr, EQ_FREQUENCIES[i], g),
                _ => BiquadCoeffs::peaking(self.sr, EQ_FREQUENCIES[i], 1.4, g),
            };
        }
    }

    fn process_in_place(&mut self, interleaved: &mut [f32]) {
        let ch = self.channels;
        if ch == 0 {
            return;
        }
        for frame in interleaved.chunks_exact_mut(ch) {
            for (c, sample) in frame.iter_mut().enumerate() {
                let mut v = *sample;
                for b in 0..10 {
                    v = self.states[c][b].process(v, self.coeffs[b]);
                }
                *sample = v;
            }
        }
    }
}

struct Bs2bCrossfeed {
    lp_l: f32,
    lp_r: f32,
    delay_l: Vec<f32>,
    delay_r: Vec<f32>,
    delay_idx: usize,
    lp_alpha: f32,
    direct_gain: f32,
    cross_gain: f32,
    enabled: bool,
}

impl Bs2bCrossfeed {
    fn new(sr: u32) -> Self {
        let delay_len = ((sr as f32 * 0.00026).round() as usize).clamp(4, 128);
        Self {
            lp_l: 0.0,
            lp_r: 0.0,
            delay_l: vec![0.0; delay_len],
            delay_r: vec![0.0; delay_len],
            delay_idx: 0,
            lp_alpha: (2.0 * PI * 700.0 / sr.max(8000) as f32).clamp(0.01, 0.9),
            direct_gain: 1.0,
            cross_gain: 0.0,
            enabled: false,
        }
    }

    fn update(&mut self, mode: CrossfeedMode, sr: u32) {
        let sr_f = sr.max(8000) as f32;
        match mode {
            CrossfeedMode::Off => {
                self.enabled = false;
                self.direct_gain = 1.0;
                self.cross_gain = 0.0;
            }
            CrossfeedMode::Gentle => {
                self.enabled = true;
                self.lp_alpha = (2.0 * PI * 650.0 / sr_f).clamp(0.01, 0.9);
                self.direct_gain = 0.90;
                self.cross_gain = 0.16;
            }
            CrossfeedMode::Standard => {
                self.enabled = true;
                self.lp_alpha = (2.0 * PI * 700.0 / sr_f).clamp(0.01, 0.9);
                self.direct_gain = 0.82;
                self.cross_gain = 0.25;
            }
            CrossfeedMode::Spatial => {
                self.enabled = true;
                self.lp_alpha = (2.0 * PI * 820.0 / sr_f).clamp(0.01, 0.9);
                self.direct_gain = 0.78;
                self.cross_gain = 0.34;
            }
        }
    }

    fn process_in_place(&mut self, interleaved: &mut [f32]) {
        if !self.enabled || interleaved.len() < 2 {
            return;
        }
        let dlen = self.delay_l.len();
        for frame in interleaved.chunks_exact_mut(2) {
            let l = frame[0];
            let r = frame[1];
            self.lp_l += self.lp_alpha * (l - self.lp_l);
            self.lp_r += self.lp_alpha * (r - self.lp_r);

            let dl_out = self.delay_l[self.delay_idx];
            let dr_out = self.delay_r[self.delay_idx];
            self.delay_l[self.delay_idx] = self.lp_l;
            self.delay_r[self.delay_idx] = self.lp_r;
            self.delay_idx = (self.delay_idx + 1) % dlen;

            frame[0] = l * self.direct_gain + dr_out * self.cross_gain;
            frame[1] = r * self.direct_gain + dl_out * self.cross_gain;
        }
    }
}

struct LoudnessNormalizer {
    rms_sq: f32,
    gain: f32,
    target_rms: f32,
}

impl Default for LoudnessNormalizer {
    fn default() -> Self {
        Self {
            rms_sq: 0.145 * 0.145,
            gain: 1.0,
            target_rms: 0.145,
        }
    }
}

impl LoudnessNormalizer {
    fn process_in_place(&mut self, interleaved: &mut [f32]) {
        if interleaved.is_empty() {
            return;
        }
        let mut sum_sq = 0.0f32;
        for &s in interleaved.iter() {
            sum_sq += s * s;
        }
        let block_rms_sq = sum_sq / interleaved.len() as f32;
        self.rms_sq = self.rms_sq * 0.92 + block_rms_sq * 0.08;
        let rms = self.rms_sq.sqrt().max(0.01);
        let desired = (self.target_rms / rms).clamp(0.5, 2.2);
        // Smooth transition to avoid pumping
        self.gain = self.gain * 0.85 + desired * 0.15;
        let g = self.gain;
        for s in interleaved.iter_mut() {
            *s *= g;
        }
    }
}

/// Lightweight time-domain WSOLA pitch-preserving time stretcher (0.5x - 2.0x).
pub struct WsolaStretcher {
    channels: usize,
    win_frames: usize,
    syn_hop: usize,
    search_frames: usize,
    window: Vec<f32>,
    in_fifo: Vec<f32>,
    out_fifo: Vec<f32>,
    ola_tail: Vec<f32>,
    prev_seek_offset: usize,
    first_frame: bool,
}

impl WsolaStretcher {
    pub fn new(sr: u32, channels: usize) -> Self {
        let win_frames = ((sr as f32 * 0.022).round() as usize).clamp(256, 2048) & !1;
        let syn_hop = win_frames / 2;
        let search_frames = ((sr as f32 * 0.005).round() as usize).clamp(32, 320);
        let mut window = Vec::with_capacity(win_frames);
        for i in 0..win_frames {
            // Complementary Hann window with 50% overlap sums to 1.0
            let w = 0.5 * (1.0 - (2.0 * PI * i as f32 / win_frames as f32).cos());
            window.push(w);
        }
        Self {
            channels,
            win_frames,
            syn_hop,
            search_frames,
            window,
            in_fifo: Vec::with_capacity(win_frames * channels * 4),
            out_fifo: Vec::with_capacity(win_frames * channels * 4),
            ola_tail: vec![0.0; syn_hop * channels],
            prev_seek_offset: 0,
            first_frame: true,
        }
    }

    pub fn reset(&mut self) {
        self.in_fifo.clear();
        self.out_fifo.clear();
        self.ola_tail.fill(0.0);
        self.prev_seek_offset = 0;
        self.first_frame = true;
    }

    pub fn process(&mut self, input: &[f32], rate: f32, out: &mut Vec<f32>) {
        let ch = self.channels;
        if ch == 0 {
            return;
        }
        let clamped_rate = rate.clamp(0.5, 2.0);
        self.in_fifo.extend_from_slice(input);

        let ana_hop = ((self.syn_hop as f32 * clamped_rate).round() as usize).max(16);
        let min_needed_frames = self.win_frames + ana_hop + self.search_frames;

        while self.in_fifo.len() / ch >= min_needed_frames {
            let best_offset = if self.first_frame {
                self.first_frame = false;
                0
            } else {
                // Cross-correlate candidate windows against the natural continuation tail
                let ref_start = self.prev_seek_offset + self.syn_hop;
                let mut best_off = 0usize;
                let mut best_score = f32::NEG_INFINITY;
                let step = 4usize;
                for off in (0..=self.search_frames).step_by(2) {
                    let mut score = 0.0f32;
                    for f in (0..self.syn_hop).step_by(step) {
                        let ref_idx = (ref_start + f) * ch;
                        let cand_idx = (off + f) * ch;
                        if ref_idx < self.in_fifo.len() && cand_idx < self.in_fifo.len() {
                            score += self.in_fifo[ref_idx] * self.in_fifo[cand_idx];
                        }
                    }
                    if score > best_score {
                        best_score = score;
                        best_off = off;
                    }
                }
                best_off
            };

            // Overlap-add first half with previous tail
            for f in 0..self.syn_hop {
                let w = self.window[f];
                for c in 0..ch {
                    let src_s = self.in_fifo[(best_offset + f) * ch + c];
                    let mixed = self.ola_tail[f * ch + c] + src_s * w;
                    self.out_fifo.push(mixed);
                }
            }
            // Store second half into overlap tail
            for f in 0..self.syn_hop {
                let w = self.window[self.syn_hop + f];
                for c in 0..ch {
                    self.ola_tail[f * ch + c] =
                        self.in_fifo[(best_offset + self.syn_hop + f) * ch + c] * w;
                }
            }

            let consume_frames = ana_hop.min(self.in_fifo.len() / ch);
            self.in_fifo.drain(0..consume_frames * ch);
            self.prev_seek_offset = best_offset.saturating_sub(consume_frames);
        }

        out.append(&mut self.out_fifo);
    }
}

/// Pure-Rust 256-point Radix-2 FFT mapped to 64 logarithmic u8 bins for spectrum visualization.
pub struct SpectrumAnalyzer {
    ring: [f32; 256],
    write_pos: usize,
    re: [f32; 256],
    im: [f32; 256],
    hann: [f32; 256],
}

impl Default for SpectrumAnalyzer {
    fn default() -> Self {
        let mut hann = [0.0f32; 256];
        for (i, h) in hann.iter_mut().enumerate() {
            *h = 0.5 * (1.0 - (2.0 * PI * i as f32 / 255.0).cos());
        }
        Self {
            ring: [0.0; 256],
            write_pos: 0,
            re: [0.0; 256],
            im: [0.0; 256],
            hann,
        }
    }
}

impl SpectrumAnalyzer {
    pub fn push_interleaved(&mut self, interleaved: &[f32], channels: usize) {
        if channels == 0 {
            return;
        }
        for frame in interleaved.chunks_exact(channels) {
            let mono = if channels >= 2 {
                0.5 * (frame[0] + frame[1])
            } else {
                frame[0]
            };
            self.ring[self.write_pos] = mono;
            self.write_pos = (self.write_pos + 1) & 255;
        }
    }

    pub fn compute_bins_64(&mut self) -> Vec<u8> {
        for i in 0..256 {
            let idx = (self.write_pos + i) & 255;
            self.re[i] = self.ring[idx] * self.hann[i];
            self.im[i] = 0.0;
        }
        fft_256_in_place(&mut self.re, &mut self.im);

        let mut bins = Vec::with_capacity(64);
        for b in 0..64 {
            let start = ((1.0 + (b as f32 / 64.0).powf(1.65) * 124.0).floor() as usize).min(126);
            let end = ((1.0 + ((b + 1) as f32 / 64.0).powf(1.65) * 124.0).ceil() as usize)
                .clamp(start + 1, 127);
            let mut max_mag = 0.0f32;
            for k in start..end {
                let mag = (self.re[k] * self.re[k] + self.im[k] * self.im[k]).sqrt();
                if mag > max_mag {
                    max_mag = mag;
                }
            }
            // Convert magnitude to perceptually pleasing 0..=255 range
            let db = 20.0 * (max_mag / 64.0).max(1e-5).log10();
            let norm = ((db + 66.0) / 60.0).clamp(0.0, 1.0);
            bins.push((norm * 255.0).round() as u8);
        }
        bins
    }
}

fn fft_256_in_place(re: &mut [f32; 256], im: &mut [f32; 256]) {
    let n = 256usize;
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while (j & bit) != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2usize;
    while len <= n {
        let ang = -2.0 * PI / len as f32;
        let wlen_re = ang.cos();
        let wlen_im = ang.sin();
        let half = len >> 1;
        let mut i = 0;
        while i < n {
            let mut wr = 1.0f32;
            let mut wi = 0.0f32;
            for k in 0..half {
                let u_re = re[i + k];
                let u_im = im[i + k];
                let v_re = re[i + k + half] * wr - im[i + k + half] * wi;
                let v_im = re[i + k + half] * wi + im[i + k + half] * wr;
                re[i + k] = u_re + v_re;
                im[i + k] = u_im + v_im;
                re[i + k + half] = u_re - v_re;
                im[i + k + half] = u_im - v_im;
                let next_wr = wr * wlen_re - wi * wlen_im;
                wi = wr * wlen_im + wi * wlen_re;
                wr = next_wr;
            }
            i += len;
        }
        len <<= 1;
    }
}

#[inline]
pub fn soft_limit(x: f32) -> f32 {
    let a = x.abs();
    if a <= 0.95 {
        x
    } else {
        let sign = x.signum();
        let excess = (a - 0.95) / 0.05;
        sign * (0.95 + 0.05 * excess.tanh())
    }
}

pub struct DspChain {
    sr: u32,
    channels: usize,
    pub config: DspConfig,
    eq: ParametricEq,
    crossfeed: Bs2bCrossfeed,
    loudness: LoudnessNormalizer,
    pub spectrum: SpectrumAnalyzer,
}

impl DspChain {
    pub fn new(sr: u32, channels: usize, initial: DspConfig) -> Self {
        let mut eq = ParametricEq::new(sr, channels);
        eq.update(initial.eq_enabled, &initial.eq_gains);
        let mut crossfeed = Bs2bCrossfeed::new(sr);
        crossfeed.update(initial.crossfeed_mode, sr);
        Self {
            sr,
            channels,
            config: initial,
            eq,
            crossfeed,
            loudness: LoudnessNormalizer::default(),
            spectrum: SpectrumAnalyzer::default(),
        }
    }

    pub fn update_config(&mut self, cfg: DspConfig) {
        self.eq.update(cfg.eq_enabled, &cfg.eq_gains);
        self.crossfeed.update(cfg.crossfeed_mode, self.sr);
        self.config = cfg;
    }

    /// Process interleaved samples in place. Returns `true` if bit-perfect bypass occurred.
    pub fn process_in_place(&mut self, interleaved: &mut [f32]) -> bool {
        if self.config.is_bit_perfect_bypass() {
            if self.config.spectrum_enabled {
                self.spectrum.push_interleaved(interleaved, self.channels);
            }
            return true;
        }

        if self.config.eq_enabled {
            self.eq.process_in_place(interleaved);
        }
        if self.config.crossfeed_mode != CrossfeedMode::Off && self.channels == 2 {
            self.crossfeed.process_in_place(interleaved);
        }
        if self.config.loudness_normalization {
            self.loudness.process_in_place(interleaved);
        }

        let gain = if self.config.muted {
            0.0
        } else {
            self.config.volume.clamp(0.0, 1.0)
        };
        let apply_gain = (gain - 1.0).abs() >= 0.001;
        for s in interleaved.iter_mut() {
            if apply_gain {
                *s *= gain;
            }
            *s = soft_limit(*s);
        }

        if self.config.spectrum_enabled {
            self.spectrum.push_interleaved(interleaved, self.channels);
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eq_flat_is_identity_and_boost_increases_energy() {
        let mut eq = ParametricEq::new(48000, 2);
        eq.update(true, &[0.0; 10]);
        let mut flat_buf: Vec<f32> = (0..1024)
            .map(|i| (2.0 * PI * 1000.0 * (i / 2) as f32 / 48000.0).sin() * 0.25)
            .collect();
        let orig = flat_buf.clone();
        eq.process_in_place(&mut flat_buf);
        for (a, b) in flat_buf.iter().zip(orig.iter()) {
            assert!((a - b).abs() < 1e-5);
        }

        let mut gains = [0.0; 10];
        gains[5] = 9.0; // +9 dB at 1 kHz
        eq.update(true, &gains);
        let mut boosted = orig.clone();
        eq.process_in_place(&mut boosted);
        let e_orig: f32 = orig.iter().map(|v| v * v).sum();
        let e_boost: f32 = boosted.iter().map(|v| v * v).sum();
        assert!(e_boost > e_orig * 2.0, "expected boost energy {e_boost} > 2x {e_orig}");
    }

    #[test]
    fn crossfeed_bleeds_left_signal_into_right_channel() {
        let mut cf = Bs2bCrossfeed::new(48000);
        cf.update(CrossfeedMode::Standard, 48000);
        let mut buf = vec![0.0f32; 400];
        for f in 0..200 {
            buf[f * 2] = 0.5;
            buf[f * 2 + 1] = 0.0;
        }
        cf.process_in_place(&mut buf);
        let right_energy: f32 = (0..200).map(|f| buf[f * 2 + 1].abs()).sum();
        assert!(right_energy > 1.0, "expected crossfeed bleed, got {right_energy}");
    }

    #[test]
    fn loudness_and_soft_limiter_bound_output() {
        let mut chain = DspChain::new(
            48000,
            2,
            DspConfig {
                loudness_normalization: true,
                volume: 1.0,
                ..Default::default()
            },
        );
        let mut loud = vec![3.0f32; 512];
        let bypassed = chain.process_in_place(&mut loud);
        assert!(!bypassed);
        for &s in &loud {
            assert!(s.abs() <= 1.0, "sample exceeded +-1.0: {s}");
        }
    }

    #[test]
    fn wsola_stretcher_scales_output_length() {
        let mut ws = WsolaStretcher::new(48000, 2);
        let in_frames = 12000;
        let mut input = Vec::with_capacity(in_frames * 2);
        for i in 0..in_frames {
            let v = (2.0 * PI * 440.0 * i as f32 / 48000.0).sin() * 0.4;
            input.push(v);
            input.push(v);
        }
        let mut out = Vec::new();
        ws.process(&input, 1.5, &mut out);
        let out_frames = out.len() / 2;
        assert!(
            out_frames > 4500 && out_frames < 9000,
            "unexpected stretched frames={out_frames}"
        );
    }

    #[test]
    fn fft_spectrum_detects_single_tone_peak() {
        let mut sp = SpectrumAnalyzer::default();
        let mut buf = Vec::with_capacity(512);
        for i in 0..256 {
            let v = (2.0 * PI * 2000.0 * i as f32 / 48000.0).sin() * 0.8;
            buf.push(v);
            buf.push(v);
        }
        sp.push_interleaved(&buf, 2);
        let bins = sp.compute_bins_64();
        assert_eq!(bins.len(), 64);
        let max_val = *bins.iter().max().unwrap_or(&0);
        assert!(max_val > 180, "expected strong FFT peak, got {max_val}");
    }

    #[test]
    fn bit_perfect_bypass_matrix() {
        let clean = DspConfig::default();
        assert!(clean.is_bit_perfect_bypass());

        let with_eq = DspConfig {
            eq_enabled: true,
            ..Default::default()
        };
        assert!(!with_eq.is_bit_perfect_bypass());

        let with_vol = DspConfig {
            volume: 0.8,
            ..Default::default()
        };
        assert!(!with_vol.is_bit_perfect_bypass());
    }
}
