//! Native Audio Playback Engine
//! Pipeline: SymphoniaTrack -> StereoResampler (Rubato) -> DspChain -> Volume -> AmbientMixer -> FFT -> WasapiOutput

use crossbeam_channel::{unbounded, Sender};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use super::ambient::{AmbientMixer, AmbientSoundId};
use super::decoder::SymphoniaTrack;
use super::dsp::{CrossfeedMode, DspChain};
use super::fft::SpectrumAnalyzer;
use super::resampler::StereoResampler;
use super::wasapi_out::WasapiOutput;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackSnapshot {
    pub is_playing: bool,
    pub track_ended: bool,
    pub position_sec: f64,
    pub duration_sec: f64,
    pub volume: f32,
    pub source_sample_rate: u32,
    pub output_sample_rate: u32,
    pub bit_depth: u16,
    pub exclusive_mode: bool,
    pub bit_perfect: bool,
    pub output_mode: String,
    pub current_source: String,
    pub error: Option<String>,
}

impl Default for PlaybackSnapshot {
    fn default() -> Self {
        Self {
            is_playing: false,
            track_ended: false,
            position_sec: 0.0,
            duration_sec: 0.0,
            volume: 0.85,
            source_sample_rate: 48000,
            output_sample_rate: 48000,
            bit_depth: 32,
            exclusive_mode: false,
            bit_perfect: false,
            output_mode: "shared_f32".into(),
            current_source: String::new(),
            error: None,
        }
    }
}

pub enum AudioCommand {
    Load { source: String, autoplay: bool, sidecar_token: Option<String> },
    Play,
    Pause,
    Seek(f64),
    SetVolume(f32),
    SetEq { enabled: bool, gains: [f32; 10] },
    SetCrossfeed(CrossfeedMode),
    SetAmbient { id: AmbientSoundId, volume: f32 },
    SetExclusiveMode(bool),
    Shutdown,
}

pub struct AudioEngine {
    tx: Sender<AudioCommand>,
    snapshot: Arc<Mutex<PlaybackSnapshot>>,
    spectrum: Arc<Mutex<[f32; 32]>>,
}

impl AudioEngine {
    pub fn start() -> Self {
        let (tx, rx) = unbounded::<AudioCommand>();
        let snapshot = Arc::new(Mutex::new(PlaybackSnapshot::default()));
        let spectrum = Arc::new(Mutex::new([0.0_f32; 32]));
        let (snap_w, spec_w) = (Arc::clone(&snapshot), Arc::clone(&spectrum));

        thread::Builder::new()
            .name("melo-audio-engine".into())
            .spawn(move || {
                let mut dsp = DspChain::new(48000.0);
                let mut ambient = AmbientMixer::new(48000.0);
                let mut fft = SpectrumAnalyzer::new();
                let mut resampler = StereoResampler::new(48000, 48000);
                let mut track: Option<SymphoniaTrack> = None;
                let mut wasapi: Option<WasapiOutput> = None;
                let mut is_playing = false;
                let mut prefer_exclusive = false;
                let mut volume = 0.85_f32;
                let mut raw_pcm = Vec::with_capacity(8192);
                let mut resampled_pcm = Vec::with_capacity(8192);
                let mut silence = vec![0.0_f32; 1024];

                let sync_bit_perfect = |snap_w: &Arc<Mutex<PlaybackSnapshot>>, wasapi: &Option<WasapiOutput>, track: &Option<SymphoniaTrack>, dsp: &DspChain, ambient: &AmbientMixer, vol: f32| {
                    if let Ok(mut s) = snap_w.lock() {
                        let (out_sr, ex, mode_lbl) = wasapi.as_ref().map(|w| (w.sample_rate, w.exclusive, w.format.label(w.exclusive))).unwrap_or((48000, false, "shared_f32"));
                        let src_sr = track.as_ref().map(|t| t.sample_rate).unwrap_or(out_sr);
                        s.output_sample_rate = out_sr;
                        s.exclusive_mode = ex;
                        s.output_mode = mode_lbl.to_string();
                        let (src_bits, out_bits, is_pcm) = match (track.as_ref(), wasapi.as_ref()) {
                            (Some(t), Some(w)) => (t.bit_depth, w.format.bits(), !matches!(w.format, super::wasapi_out::SampleFormat::Float32)),
                            _ => (16, 32, false),
                        };
                        s.bit_perfect = ex && is_pcm && src_sr == out_sr && src_bits == out_bits && dsp.is_transparent() && !ambient.is_any_active() && vol >= 0.999;
                    }
                };

                loop {
                    while let Ok(cmd) = rx.try_recv() {
                        match cmd {
                            AudioCommand::Load { source, autoplay, sidecar_token } => {
                                dsp.reset_state();
                                match SymphoniaTrack::open(&source, sidecar_token.as_deref()) {
                                    Ok(t) => {
                                        let out = WasapiOutput::open(t.sample_rate, t.bit_depth, prefer_exclusive).ok();
                                        let out_sr = out.as_ref().map(|w| w.sample_rate).unwrap_or(t.sample_rate);
                                        resampler = StereoResampler::new(t.sample_rate, out_sr);
                                        dsp.set_sample_rate(out_sr as f32);
                                        ambient.set_sample_rate(out_sr as f32);
                                        if let Ok(mut s) = snap_w.lock() {
                                            s.current_source = source;
                                            s.source_sample_rate = t.sample_rate;
                                            s.bit_depth = t.bit_depth;
                                            s.duration_sec = t.duration_sec;
                                            s.position_sec = 0.0;
                                            s.is_playing = autoplay;
                                            s.track_ended = false;
                                            s.error = None;
                                        }
                                        wasapi = out;
                                        track = Some(t);
                                        is_playing = autoplay;
                                        sync_bit_perfect(&snap_w, &wasapi, &track, &dsp, &ambient, volume);
                                    }
                                    Err(err) => {
                                        track = None;
                                        is_playing = false;
                                        if let Ok(mut s) = snap_w.lock() { s.is_playing = false; s.error = Some(err); }
                                    }
                                }
                            }
                            AudioCommand::Play => {
                                is_playing = true;
                                if let Ok(mut s) = snap_w.lock() { s.is_playing = true; s.track_ended = false; }
                            }
                            AudioCommand::Pause => {
                                is_playing = false;
                                if let Ok(mut s) = snap_w.lock() { s.is_playing = false; }
                            }
                            AudioCommand::Seek(pos) => {
                                if let Some(t) = track.as_mut() {
                                    if t.seek(pos).is_ok() {
                                        dsp.reset_state();
                                        resampler.reset();
                                        if let Ok(mut s) = snap_w.lock() { s.position_sec = pos.max(0.0); s.track_ended = false; }
                                    }
                                }
                            }
                            AudioCommand::SetVolume(v) => {
                                volume = v.clamp(0.0, 1.0);
                                if let Ok(mut s) = snap_w.lock() { s.volume = volume; }
                                sync_bit_perfect(&snap_w, &wasapi, &track, &dsp, &ambient, volume);
                            }
                            AudioCommand::SetEq { enabled, gains } => {
                                dsp.set_eq(enabled, gains);
                                sync_bit_perfect(&snap_w, &wasapi, &track, &dsp, &ambient, volume);
                            }
                            AudioCommand::SetCrossfeed(m) => {
                                dsp.set_crossfeed(m);
                                sync_bit_perfect(&snap_w, &wasapi, &track, &dsp, &ambient, volume);
                            }
                            AudioCommand::SetAmbient { id, volume: av } => {
                                ambient.set_volume(id, av);
                                sync_bit_perfect(&snap_w, &wasapi, &track, &dsp, &ambient, volume);
                            }
                            AudioCommand::SetExclusiveMode(ex) => {
                                prefer_exclusive = ex;
                                if let Some(t) = track.as_ref() {
                                    wasapi = WasapiOutput::open(t.sample_rate, t.bit_depth, prefer_exclusive).ok();
                                    let out_sr = wasapi.as_ref().map(|w| w.sample_rate).unwrap_or(t.sample_rate);
                                    resampler = StereoResampler::new(t.sample_rate, out_sr);
                                    dsp.set_sample_rate(out_sr as f32);
                                    ambient.set_sample_rate(out_sr as f32);
                                }
                                sync_bit_perfect(&snap_w, &wasapi, &track, &dsp, &ambient, volume);
                            }
                            AudioCommand::Shutdown => return,
                        }
                    }

                    if is_playing {
                        if let Some(t) = track.as_mut() {
                            match t.next_stereo_packet(&mut raw_pcm) {
                                Ok(Some(src_frames)) => {
                                    resampler.process_interleaved(&raw_pcm, &mut resampled_pcm);
                                    if !resampled_pcm.is_empty() {
                                        dsp.process_interleaved_stereo(&mut resampled_pcm);
                                        if volume < 0.999 {
                                            for s in &mut resampled_pcm { *s *= volume; }
                                        }
                                        ambient.mix_into_stereo(&mut resampled_pcm);
                                        let out_sr = wasapi.as_ref().map(|w| w.sample_rate).unwrap_or(t.sample_rate);
                                        fft.push_interleaved_stereo(&resampled_pcm, out_sr);
                                        if let Ok(mut sp) = spec_w.lock() { fft.copy_to(&mut *sp); }
                                        if let Some(out) = wasapi.as_ref() {
                                            let _ = out.write_stereo_frames(&resampled_pcm);
                                        }
                                    }
                                    if let Ok(mut s) = snap_w.lock() {
                                        s.position_sec += src_frames as f64 / t.sample_rate.max(1) as f64;
                                    }
                                    continue;
                                }
                                Ok(None) => {
                                    is_playing = false;
                                    if let Ok(mut s) = snap_w.lock() { s.is_playing = false; s.track_ended = true; }
                                }
                                Err(err) => {
                                    is_playing = false;
                                    if let Ok(mut s) = snap_w.lock() { s.is_playing = false; s.error = Some(err); }
                                }
                            }
                        }
                    } else if ambient.is_any_active() {
                        silence.fill(0.0);
                        ambient.mix_into_stereo(&mut silence);
                        if wasapi.is_none() { wasapi = WasapiOutput::open(48000, 32, false).ok(); }
                        if let Some(out) = wasapi.as_ref() { let _ = out.write_stereo_frames(&silence); }
                        continue;
                    }
                    thread::sleep(Duration::from_millis(12));
                }
            })
            .expect("Failed to spawn melo-audio-engine");

        Self { tx, snapshot, spectrum }
    }

    pub fn send(&self, cmd: AudioCommand) -> bool { self.tx.send(cmd).is_ok() }
    pub fn snapshot(&self) -> PlaybackSnapshot { self.snapshot.lock().map(|g| g.clone()).unwrap_or_default() }
    pub fn copy_spectrum(&self, out: &mut [f32]) {
        if let Ok(g) = self.spectrum.lock() {
            let n = out.len().min(32);
            out[..n].copy_from_slice(&g[..n]);
        }
    }
}
