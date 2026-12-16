//! Real 512-point Hann-windowed Radix-2 FFT mapped to 32 logarithmic frequency bands (30Hz..16kHz).

use std::f32::consts::PI;

pub const FFT_SIZE: usize = 512;

pub struct SpectrumAnalyzer {
    ring: [f32; FFT_SIZE],
    write_pos: usize,
    window: [f32; FFT_SIZE],
    bands: [f32; 32],
}

impl SpectrumAnalyzer {
    pub fn new() -> Self {
        let mut window = [0.0_f32; FFT_SIZE];
        for (i, w) in window.iter_mut().enumerate() {
            *w = 0.5 * (1.0 - (2.0 * PI * i as f32 / (FFT_SIZE - 1) as f32).cos());
        }
        Self { ring: [0.0; FFT_SIZE], write_pos: 0, window, bands: [0.0; 32] }
    }

    pub fn push_interleaved_stereo(&mut self, stereo: &[f32], sample_rate: u32) {
        for pair in stereo.chunks_exact(2) {
            self.ring[self.write_pos] = (pair[0] + pair[1]) * 0.5;
            self.write_pos = (self.write_pos + 1) % FFT_SIZE;
        }
        self.recompute_bands(sample_rate.max(8000) as f32);
    }

    fn recompute_bands(&mut self, sr: f32) {
        let mut re = [0.0_f32; FFT_SIZE];
        let mut im = [0.0_f32; FFT_SIZE];
        for i in 0..FFT_SIZE {
            let idx = (self.write_pos + i) % FFT_SIZE;
            re[i] = self.ring[idx] * self.window[i];
        }

        // Bit-reversal permutation
        let mut j = 0usize;
        for i in 1..FFT_SIZE {
            let mut bit = FFT_SIZE >> 1;
            while j & bit != 0 {
                j ^= bit;
                bit >>= 1;
            }
            j ^= bit;
            if i < j {
                re.swap(i, j);
                im.swap(i, j);
            }
        }

        // Iterative Cooley-Tukey butterflies
        let mut len = 2usize;
        while len <= FFT_SIZE {
            let ang = -2.0 * PI / len as f32;
            let wlen_r = ang.cos();
            let wlen_i = ang.sin();
            for i in (0..FFT_SIZE).step_by(len) {
                let (mut wr, mut wi) = (1.0_f32, 0.0_f32);
                for k in 0..(len / 2) {
                    let u_r = re[i + k];
                    let u_i = im[i + k];
                    let v_r = re[i + k + len / 2] * wr - im[i + k + len / 2] * wi;
                    let v_i = re[i + k + len / 2] * wi + im[i + k + len / 2] * wr;
                    re[i + k] = u_r + v_r;
                    im[i + k] = u_i + v_i;
                    re[i + k + len / 2] = u_r - v_r;
                    im[i + k + len / 2] = u_i - v_i;
                    let next_wr = wr * wlen_r - wi * wlen_i;
                    wi = wr * wlen_i + wi * wlen_r;
                    wr = next_wr;
                }
            }
            len <<= 1;
        }

        // Map FFT bins [1..FFT_SIZE/2] onto 32 logarithmic bands from 30Hz to min(16000Hz, Nyquist)
        let f_min = 30.0_f32;
        let f_max = 16000.0_f32.min(sr * 0.48);
        let ratio = (f_max / f_min).powf(1.0 / 32.0);
        let hz_per_bin = sr / FFT_SIZE as f32;

        for b in 0..32 {
            let f0 = f_min * ratio.powi(b as i32);
            let f1 = f0 * ratio;
            let bin0 = ((f0 / hz_per_bin).floor() as usize).clamp(1, FFT_SIZE / 2 - 1);
            let bin1 = ((f1 / hz_per_bin).ceil() as usize).clamp(bin0 + 1, FFT_SIZE / 2);

            let mut mag_sum = 0.0_f32;
            for bin in bin0..bin1 {
                mag_sum += (re[bin] * re[bin] + im[bin] * im[bin]).sqrt();
            }
            let avg_mag = mag_sum / (bin1 - bin0) as f32 / (FFT_SIZE as f32 * 0.25);
            let db = 20.0 * (avg_mag.max(1e-6)).log10();
            let norm = ((db + 60.0) / 60.0).clamp(0.0, 1.0);
            self.bands[b] = self.bands[b] * 0.62 + norm * 0.38;
        }
    }

    pub fn copy_to(&self, out: &mut [f32]) {
        let n = out.len().min(32);
        out[..n].copy_from_slice(&self.bands[..n]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fft_detects_1khz_sine_in_mid_bands() {
        let mut sa = SpectrumAnalyzer::new();
        let sr = 48000u32;
        let mut stereo = Vec::with_capacity(FFT_SIZE * 2);
        for i in 0..FFT_SIZE {
            let s = (2.0 * PI * 1000.0 * i as f32 / sr as f32).sin();
            stereo.push(s);
            stereo.push(s);
        }
        sa.push_interleaved_stereo(&stereo, sr);
        let mut bands = [0.0_f32; 32];
        sa.copy_to(&mut bands);
        let peak_band = bands.iter().enumerate().max_by(|a, b| a.1.total_cmp(b.1)).unwrap().0;
        // 1kHz lies around band 16..19 on a 30Hz..16kHz log scale
        assert!((15..=20).contains(&peak_band), "Unexpected peak band: {peak_band}");
    }
}
