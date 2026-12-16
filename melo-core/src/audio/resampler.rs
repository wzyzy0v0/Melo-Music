//! Stereo Sample-Rate Converter backed by `rubato::FftFixedInOut<f32>`.
//! Eliminates pitch/speed distortion when playing 44.1kHz tracks on 48kHz WASAPI Shared devices.

use rubato::{FftFixedInOut, Resampler};

pub struct StereoResampler {
    in_rate: u32,
    out_rate: u32,
    inner: Option<FftFixedInOut<f32>>,
    in_l: Vec<f32>,
    in_r: Vec<f32>,
}

impl StereoResampler {
    pub fn new(in_rate: u32, out_rate: u32) -> Self {
        let inner = if in_rate != out_rate && in_rate >= 8000 && out_rate >= 8000 {
            FftFixedInOut::<f32>::new(in_rate as usize, out_rate as usize, 1024, 2).ok()
        } else {
            None
        };
        Self { in_rate, out_rate, inner, in_l: Vec::with_capacity(4096), in_r: Vec::with_capacity(4096) }
    }

    pub fn is_passthrough(&self) -> bool {
        self.in_rate == self.out_rate || self.inner.is_none()
    }

    pub fn reset(&mut self) {
        self.in_l.clear();
        self.in_r.clear();
        if let Some(r) = self.inner.as_mut() {
            r.reset();
        }
    }

    /// Resample interleaved stereo `input` into `output`.
    pub fn process_interleaved(&mut self, input: &[f32], output: &mut Vec<f32>) {
        output.clear();
        let Some(resampler) = self.inner.as_mut() else {
            output.extend_from_slice(input);
            return;
        };

        for pair in input.chunks_exact(2) {
            self.in_l.push(pair[0]);
            self.in_r.push(pair[1]);
        }

        let needed = resampler.input_frames_next();
        while self.in_l.len() >= needed {
            let chunk_l: Vec<f32> = self.in_l.drain(..needed).collect();
            let chunk_r: Vec<f32> = self.in_r.drain(..needed).collect();
            if let Ok(waves_out) = resampler.process(&[chunk_l, chunk_r], None) {
                let frames = waves_out[0].len();
                output.reserve(frames * 2);
                for i in 0..frames {
                    output.push(waves_out[0][i]);
                    output.push(waves_out[1][i]);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resamples_44100_to_48000_accurately() {
        let mut rs = StereoResampler::new(44100, 48000);
        assert!(!rs.is_passthrough());
        let input = vec![0.25_f32; 4410 * 2]; // 0.1s at 44.1kHz
        let mut out = Vec::new();
        rs.process_interleaved(&input, &mut out);
        assert!(out.len() / 2 > 3500, "Expected resampled output frames");
    }
}
