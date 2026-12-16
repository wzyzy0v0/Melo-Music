//! Procedural 4-Channel Ambient Noise Synthesizer (Rain / Vinyl / Fireplace / Cafe).

use std::f32::consts::PI;
use super::dsp::{Biquad, BiquadKind};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum AmbientSoundId { Rain = 0, Vinyl = 1, Fireplace = 2, Cafe = 3 }

impl AmbientSoundId {
    pub fn from_i32(v: i32) -> Option<Self> {
        match v { 0 => Some(Self::Rain), 1 => Some(Self::Vinyl), 2 => Some(Self::Fireplace), 3 => Some(Self::Cafe), _ => None }
    }
}

struct Rng(u64);
impl Rng {
    fn new(seed: u64) -> Self { Self(seed.max(1)) }
    #[inline]
    fn next_f32_01(&mut self) -> f32 {
        let mut x = self.0;
        x ^= x << 13; x ^= x >> 7; x ^= x << 17;
        self.0 = x;
        ((x >> 40) as f32) / ((1u64 << 24) as f32)
    }
    #[inline]
    fn next_white(&mut self) -> f32 { self.next_f32_01() * 2.0 - 1.0 }
}

#[derive(Default)]
struct ChannelState { b0: f32, b1: f32, b2: f32, b3: f32, b4: f32, b5: f32, b6: f32, last_out: f32 }

pub struct AmbientMixer {
    sample_rate: f32,
    sample_index: u64,
    volumes: [f32; 4],
    rng: Rng,
    rain: [ChannelState; 2], vinyl: [ChannelState; 2], fire: [ChannelState; 2], cafe: [ChannelState; 2],
    rain_f: Biquad, vinyl_f: Biquad, fire_f: Biquad, cafe_f: Biquad,
}

impl AmbientMixer {
    pub fn new(sample_rate: f32) -> Self {
        let mut m = Self {
            sample_rate, sample_index: 0, volumes: [0.0; 4], rng: Rng::new(0x5EED_CAFE_1234_5678),
            rain: [ChannelState::default(), ChannelState::default()],
            vinyl: [ChannelState::default(), ChannelState::default()],
            fire: [ChannelState::default(), ChannelState::default()],
            cafe: [ChannelState::default(), ChannelState::default()],
            rain_f: Biquad::bypass(), vinyl_f: Biquad::bypass(), fire_f: Biquad::bypass(), cafe_f: Biquad::bypass(),
        };
        m.rebuild_filters();
        m
    }

    pub fn set_sample_rate(&mut self, sr: f32) {
        if (self.sample_rate - sr).abs() < 1.0 { return; }
        self.sample_rate = sr;
        self.rebuild_filters();
    }

    fn rebuild_filters(&mut self) {
        self.rain_f.set_params(BiquadKind::LowPass, self.sample_rate, 3800.0, 0.707, 0.0);
        self.vinyl_f.set_params(BiquadKind::HighPass, self.sample_rate, 180.0, 0.707, 0.0);
        self.fire_f.set_params(BiquadKind::LowPass, self.sample_rate, 950.0, 0.707, 0.0);
        self.cafe_f.set_params(BiquadKind::BandPass, self.sample_rate, 620.0, 0.7, 0.0);
    }

    pub fn set_volume(&mut self, id: AmbientSoundId, vol: f32) { self.volumes[id as usize] = vol.clamp(0.0, 1.0); }
    pub fn is_any_active(&self) -> bool { self.volumes.iter().any(|&v| v > 0.005) }

    pub fn mix_into_stereo(&mut self, interleaved: &mut [f32]) {
        if !self.is_any_active() { return; }
        let sr = self.sample_rate;
        for frame in interleaved.chunks_exact_mut(2) {
            let idx = self.sample_index as f32;
            self.sample_index = self.sample_index.wrapping_add(1);
            for ch in 0..2 {
                let mut mix = 0.0_f32;
                if self.volumes[0] > 0.005 {
                    let w = self.rng.next_white();
                    let s = &mut self.rain[ch];
                    s.b0 = 0.99886 * s.b0 + w * 0.0555179; s.b1 = 0.99332 * s.b1 + w * 0.0750759;
                    s.b2 = 0.96900 * s.b2 + w * 0.1538520; s.b3 = 0.86650 * s.b3 + w * 0.3104856;
                    s.b4 = 0.55000 * s.b4 + w * 0.5329522; s.b5 = -0.7616 * s.b5 - w * 0.0168980;
                    let pink = (s.b0 + s.b1 + s.b2 + s.b3 + s.b4 + s.b5 + s.b6 + w * 0.5362) * 0.05;
                    s.b6 = w * 0.115926;
                    mix += self.rain_f.process_sample(ch, pink) * self.volumes[0] * 0.45;
                }
                if self.volumes[1] > 0.005 {
                    let w = self.rng.next_white();
                    let s = &mut self.vinyl[ch];
                    s.last_out = (s.last_out + 0.08 * w) / 1.08;
                    let crk = if self.rng.next_f32_01() < 0.00045 { self.rng.next_white() * 0.55 } else { 0.0 };
                    mix += self.vinyl_f.process_sample(ch, s.last_out * 0.22 + crk) * self.volumes[1] * 0.45;
                }
                if self.volumes[2] > 0.005 {
                    let w = self.rng.next_white();
                    let s = &mut self.fire[ch];
                    s.last_out = (s.last_out + 0.02 * w) / 1.02;
                    let pop = if self.rng.next_f32_01() < 0.00025 { self.rng.next_white() * 0.65 } else { 0.0 };
                    mix += self.fire_f.process_sample(ch, s.last_out * 1.6 + pop) * self.volumes[2] * 0.45;
                }
                if self.volumes[3] > 0.005 {
                    let w = self.rng.next_white();
                    let s = &mut self.cafe[ch];
                    s.b0 = 0.997 * s.b0 + w * 0.04; s.b1 = 0.985 * s.b1 + w * 0.09;
                    let env = 0.7 + 0.3 * ((2.0 * PI * idx) / (sr * 2.4) + (ch as f32) * 1.2).sin();
                    mix += self.cafe_f.process_sample(ch, (s.b0 + s.b1) * 0.22 * env) * self.volumes[3] * 0.45;
                }
                frame[ch] = (frame[ch] + mix).clamp(-1.0, 1.0);
            }
        }
    }
}
