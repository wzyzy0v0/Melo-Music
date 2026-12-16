//! Native Rust DSP Chain — 1:1 port of `src/services/audio/dspChain.ts`.

use std::f32::consts::PI;

pub const EQ_FREQUENCIES: [f32; 10] = [
    31.0, 62.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0,
];
pub const TARGET_LOUDNESS_RMS: f32 = 0.145;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum CrossfeedMode {
    Off = 0,
    Gentle = 1,
    Standard = 2,
    Spatial = 3,
}

impl CrossfeedMode {
    pub fn from_i32(v: i32) -> Self {
        match v {
            1 => Self::Gentle,
            2 => Self::Standard,
            3 => Self::Spatial,
            _ => Self::Off,
        }
    }
}

pub fn eq_preset_gains(name: &str) -> Option<[f32; 10]> {
    match name {
        "flat" => Some([0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
        "pop" => Some([-1.0, 1.5, 3.0, 2.0, 0.5, 0.0, 1.5, 2.5, 2.0, 1.0]),
        "vocal" => Some([-2.0, -1.5, 0.0, 2.5, 3.5, 3.5, 2.0, 0.5, -0.5, -1.0]),
        "bass" => Some([5.5, 4.5, 3.5, 1.5, 0.0, 0.0, 0.0, 0.5, 1.0, 1.0]),
        "classical" => Some([2.5, 1.5, 0.5, 0.0, -0.5, 0.0, 1.0, 2.0, 3.0, 2.5]),
        "rock" => Some([3.5, 2.5, 1.0, -1.0, -1.5, 0.5, 2.5, 3.5, 3.0, 2.0]),
        "studio" => Some([0.5, 0.0, -0.5, 0.0, 0.5, 0.5, 0.0, 0.5, 1.0, 0.5]),
        _ => None,
    }
}

#[derive(Debug, Clone, Copy)]
pub enum BiquadKind { LowShelf, Peaking, HighShelf, LowPass, HighPass, BandPass }

#[derive(Debug, Clone)]
pub struct Biquad {
    b0: f32, b1: f32, b2: f32, a1: f32, a2: f32,
    z1: [f32; 2], z2: [f32; 2],
}

impl Biquad {
    pub fn bypass() -> Self {
        Self { b0: 1.0, b1: 0.0, b2: 0.0, a1: 0.0, a2: 0.0, z1: [0.0; 2], z2: [0.0; 2] }
    }

    pub fn set_params(&mut self, kind: BiquadKind, sample_rate: f32, freq: f32, q: f32, gain_db: f32) {
        let clamped = freq.clamp(10.0, sample_rate * 0.45);
        let w0 = 2.0 * PI * clamped / sample_rate;
        let (cos_w0, sin_w0) = (w0.cos(), w0.sin());
        let alpha = sin_w0 / (2.0 * q.max(0.1));
        let a = 10.0_f32.powf(gain_db / 40.0);

        let (b0, b1, b2, a0, a1, a2) = match kind {
            BiquadKind::Peaking => (1.0 + alpha * a, -2.0 * cos_w0, 1.0 - alpha * a, 1.0 + alpha / a, -2.0 * cos_w0, 1.0 - alpha / a),
            BiquadKind::LowShelf => {
                let s = 2.0 * a.sqrt() * alpha;
                (a * ((a + 1.0) - (a - 1.0) * cos_w0 + s), 2.0 * a * ((a - 1.0) - (a + 1.0) * cos_w0), a * ((a + 1.0) - (a - 1.0) * cos_w0 - s),
                 (a + 1.0) + (a - 1.0) * cos_w0 + s, -2.0 * ((a - 1.0) + (a + 1.0) * cos_w0), (a + 1.0) + (a - 1.0) * cos_w0 - s)
            }
            BiquadKind::HighShelf => {
                let s = 2.0 * a.sqrt() * alpha;
                (a * ((a + 1.0) + (a - 1.0) * cos_w0 + s), -2.0 * a * ((a - 1.0) + (a + 1.0) * cos_w0), a * ((a + 1.0) + (a - 1.0) * cos_w0 - s),
                 (a + 1.0) - (a - 1.0) * cos_w0 + s, 2.0 * ((a - 1.0) - (a + 1.0) * cos_w0), (a + 1.0) - (a - 1.0) * cos_w0 - s)
            }
            BiquadKind::LowPass => ((1.0 - cos_w0) * 0.5, 1.0 - cos_w0, (1.0 - cos_w0) * 0.5, 1.0 + alpha, -2.0 * cos_w0, 1.0 - alpha),
            BiquadKind::HighPass => ((1.0 + cos_w0) * 0.5, -(1.0 + cos_w0), (1.0 + cos_w0) * 0.5, 1.0 + alpha, -2.0 * cos_w0, 1.0 - alpha),
            BiquadKind::BandPass => (alpha, 0.0, -alpha, 1.0 + alpha, -2.0 * cos_w0, 1.0 - alpha),
        };
        let inv = 1.0 / a0;
        self.b0 = b0 * inv; self.b1 = b1 * inv; self.b2 = b2 * inv; self.a1 = a1 * inv; self.a2 = a2 * inv;
    }

    #[inline]
    pub fn process_sample(&mut self, ch: usize, x: f32) -> f32 {
        let y = self.b0 * x + self.z1[ch];
        self.z1[ch] = self.b1 * x - self.a1 * y + self.z2[ch];
        self.z2[ch] = self.b2 * x - self.a2 * y;
        y
    }

    pub fn reset(&mut self) { self.z1 = [0.0; 2]; self.z2 = [0.0; 2]; }
}

struct DelayLine { buf: Vec<f32>, write_pos: usize, delay_samples: usize }
impl DelayLine {
    fn new(max_samples: usize) -> Self { Self { buf: vec![0.0; max_samples.max(16)], write_pos: 0, delay_samples: 0 } }
    fn set_delay_seconds(&mut self, sr: f32, sec: f32) { self.delay_samples = ((sr * sec).round() as usize).min(self.buf.len().saturating_sub(1)); }
    #[inline]
    fn process(&mut self, input: f32) -> f32 {
        let len = self.buf.len();
        self.buf[self.write_pos] = input;
        let out = self.buf[(self.write_pos + len - self.delay_samples) % len];
        self.write_pos = (self.write_pos + 1) % len;
        out
    }
    fn reset(&mut self) { self.buf.fill(0.0); self.write_pos = 0; }
}

pub struct DspChain {
    sample_rate: f32,
    eq_enabled: bool,
    eq_gains: [f32; 10],
    eq_filters: Vec<Biquad>,
    crossfeed_mode: CrossfeedMode,
    direct_gain: f32,
    cross_gain: f32,
    lp_cross: Biquad,
    delay_l: DelayLine,
    delay_r: DelayLine,
    loudness_gain: f32,
}

impl DspChain {
    pub fn new(sample_rate: f32) -> Self {
        let max_d = ((sample_rate * 0.01) as usize).max(64);
        let mut c = Self {
            sample_rate, eq_enabled: false, eq_gains: [0.0; 10],
            eq_filters: (0..10).map(|_| Biquad::bypass()).collect(),
            crossfeed_mode: CrossfeedMode::Off, direct_gain: 1.0, cross_gain: 0.0,
            lp_cross: Biquad::bypass(), delay_l: DelayLine::new(max_d), delay_r: DelayLine::new(max_d), loudness_gain: 1.0,
        };
        c.rebuild_eq();
        c.set_crossfeed(CrossfeedMode::Off);
        c
    }

    pub fn is_transparent(&self) -> bool {
        !self.eq_enabled && self.crossfeed_mode == CrossfeedMode::Off && (self.loudness_gain - 1.0).abs() < 1e-4
    }

    pub fn set_sample_rate(&mut self, sr: f32) {
        if (self.sample_rate - sr).abs() < 1.0 { return; }
        self.sample_rate = sr;
        let max_d = ((sr * 0.01) as usize).max(64);
        self.delay_l = DelayLine::new(max_d);
        self.delay_r = DelayLine::new(max_d);
        self.rebuild_eq();
        let m = self.crossfeed_mode;
        self.set_crossfeed(m);
    }

    pub fn set_eq(&mut self, enabled: bool, gains: [f32; 10]) {
        self.eq_enabled = enabled;
        for i in 0..10 { self.eq_gains[i] = gains[i].clamp(-12.0, 12.0); }
        self.rebuild_eq();
    }

    fn rebuild_eq(&mut self) {
        for (idx, &freq) in EQ_FREQUENCIES.iter().enumerate() {
            let g = if self.eq_enabled { self.eq_gains[idx] } else { 0.0 };
            let kind = if idx == 0 { BiquadKind::LowShelf } else if idx == 9 { BiquadKind::HighShelf } else { BiquadKind::Peaking };
            self.eq_filters[idx].set_params(kind, self.sample_rate, freq, 1.4, g);
        }
    }

    pub fn set_crossfeed(&mut self, mode: CrossfeedMode) {
        self.crossfeed_mode = mode;
        match mode {
            CrossfeedMode::Off => { self.direct_gain = 1.0; self.cross_gain = 0.0; }
            CrossfeedMode::Gentle => {
                self.lp_cross.set_params(BiquadKind::LowPass, self.sample_rate, 650.0, 0.707, 0.0);
                self.delay_l.set_delay_seconds(self.sample_rate, 0.00026);
                self.delay_r.set_delay_seconds(self.sample_rate, 0.00026);
                self.direct_gain = 0.88; self.cross_gain = 0.22;
            }
            CrossfeedMode::Standard => {
                self.lp_cross.set_params(BiquadKind::LowPass, self.sample_rate, 700.0, 0.707, 0.0);
                self.delay_l.set_delay_seconds(self.sample_rate, 0.00026);
                self.delay_r.set_delay_seconds(self.sample_rate, 0.00026);
                self.direct_gain = 0.82; self.cross_gain = 0.36;
            }
            CrossfeedMode::Spatial => {
                self.lp_cross.set_params(BiquadKind::LowPass, self.sample_rate, 1400.0, 0.707, 0.0);
                self.delay_l.set_delay_seconds(self.sample_rate, 0.00055);
                self.delay_r.set_delay_seconds(self.sample_rate, 0.00072);
                self.direct_gain = 0.92; self.cross_gain = 0.28;
            }
        }
    }

    pub fn reset_state(&mut self) {
        for f in &mut self.eq_filters { f.reset(); }
        self.lp_cross.reset(); self.delay_l.reset(); self.delay_r.reset();
    }

    pub fn process_interleaved_stereo(&mut self, interleaved: &mut [f32]) {
        if self.is_transparent() { return; }
        for frame in interleaved.chunks_exact_mut(2) {
            let mut l = frame[0] * self.loudness_gain;
            let mut r = frame[1] * self.loudness_gain;
            if self.eq_enabled {
                for f in &mut self.eq_filters {
                    l = f.process_sample(0, l);
                    r = f.process_sample(1, r);
                }
            }
            if self.crossfeed_mode != CrossfeedMode::Off {
                let lp_l = self.lp_cross.process_sample(0, l);
                let lp_r = self.lp_cross.process_sample(1, r);
                let d_l = self.delay_l.process(lp_l);
                let d_r = self.delay_r.process(lp_r);
                l = l * self.direct_gain + d_r * self.cross_gain;
                r = r * self.direct_gain + d_l * self.cross_gain;
            }
            frame[0] = l.clamp(-1.0, 1.0);
            frame[1] = r.clamp(-1.0, 1.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transparent_bypass_is_bit_exact() {
        let mut dsp = DspChain::new(48000.0);
        assert!(dsp.is_transparent());
        let mut buf = [0.123456_f32, -0.654321];
        let orig = buf;
        dsp.process_interleaved_stereo(&mut buf);
        assert_eq!(buf, orig);
    }

    #[test]
    fn crossfeed_bleeds_left_to_right() {
        let mut dsp = DspChain::new(48000.0);
        dsp.set_crossfeed(CrossfeedMode::Standard);
        let mut buf = vec![0.0_f32; 200];
        for f in buf.chunks_exact_mut(2) { f[0] = 0.5; }
        dsp.process_interleaved_stereo(&mut buf);
        assert!(buf[199].abs() > 0.05);
    }
}
