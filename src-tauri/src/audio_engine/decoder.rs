use super::source::{open_media_source_cancellable, AudioSourceSpec};
use rubato::{FftFixedIn, Resampler};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{Decoder, DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::units::Time;

const RESAMPLER_CHUNK_FRAMES: usize = 1024;

pub struct RubatoResampler {
    in_rate: u32,
    out_rate: u32,
    channels: usize,
    inner: FftFixedIn<f32>,
    in_planar: Vec<Vec<f32>>,
    out_planar: Vec<Vec<f32>>,
}

impl RubatoResampler {
    pub fn new(in_rate: u32, out_rate: u32, channels: usize) -> Result<Self, String> {
        let inner = FftFixedIn::<f32>::new(
            in_rate as usize,
            out_rate as usize,
            RESAMPLER_CHUNK_FRAMES,
            2,
            channels,
        )
        .map_err(|e| format!("初始化 rubato 重采样器失败: {e}"))?;
        let out_max = inner.output_frames_max();
        let in_planar = vec![Vec::with_capacity(RESAMPLER_CHUNK_FRAMES * 2); channels];
        let out_planar = vec![vec![0.0f32; out_max]; channels];
        Ok(Self {
            in_rate,
            out_rate,
            channels,
            inner,
            in_planar,
            out_planar,
        })
    }

    pub fn reset(&mut self) {
        self.inner.reset();
        for ch_buf in &mut self.in_planar {
            ch_buf.clear();
        }
    }

    /// Push interleaved f32 samples and append resampled interleaved frames to `out`.
    pub fn process(&mut self, interleaved_in: &[f32], out: &mut Vec<f32>) {
        let ch = self.channels;
        if ch == 0 || interleaved_in.is_empty() {
            return;
        }
        let frames = interleaved_in.len() / ch;
        for f in 0..frames {
            let base = f * ch;
            for c in 0..ch {
                self.in_planar[c].push(interleaved_in[base + c]);
            }
        }
        loop {
            let needed = self.inner.input_frames_next();
            if self.in_planar[0].len() < needed {
                break;
            }
            let in_slices: Vec<&[f32]> = self.in_planar.iter().map(|v| &v[..needed]).collect();
            match self.inner.process_into_buffer(&in_slices, &mut self.out_planar, None) {
                Ok((_, out_frames)) => {
                    out.reserve(out_frames * ch);
                    for f in 0..out_frames {
                        for c in 0..ch {
                            out.push(self.out_planar[c][f]);
                        }
                    }
                }
                Err(_) => break,
            }
            for ch_buf in &mut self.in_planar {
                ch_buf.drain(0..needed);
            }
        }
    }

    /// Flush remaining buffered frames at EOF without truncating the track tail.
    pub fn flush(&mut self, out: &mut Vec<f32>) {
        let rem = self.in_planar[0].len();
        if rem == 0 {
            return;
        }
        let ch = self.channels;
        let needed = self.inner.input_frames_next();
        let expected_out =
            ((rem as f64 * self.out_rate as f64) / self.in_rate as f64).ceil() as usize;
        for ch_buf in &mut self.in_planar {
            ch_buf.resize(needed, 0.0);
        }
        let in_slices: Vec<&[f32]> = self.in_planar.iter().map(|v| &v[..needed]).collect();
        if let Ok((_, out_frames)) =
            self.inner.process_into_buffer(&in_slices, &mut self.out_planar, None)
        {
            let keep = expected_out.min(out_frames);
            out.reserve(keep * ch);
            for f in 0..keep {
                for c in 0..ch {
                    out.push(self.out_planar[c][f]);
                }
            }
        }
        for ch_buf in &mut self.in_planar {
            ch_buf.clear();
        }
    }
}

pub struct OpenedMedia {
    pub format: Box<dyn FormatReader>,
    pub decoder: Box<dyn Decoder>,
    pub track_id: u32,
    pub source_sr: u32,
    pub source_ch: u16,
    pub source_bits: u16,
    pub full_duration_ms: u64,
}

pub fn open_symphonia(spec: &AudioSourceSpec) -> Result<OpenedMedia, String> {
    open_symphonia_cancellable(spec, None)
}

pub fn open_symphonia_cancellable(
    spec: &AudioSourceSpec,
    cancel: Option<Arc<AtomicBool>>,
) -> Result<OpenedMedia, String> {
    let probing = Arc::new(AtomicBool::new(true));
    let (source, hint) =
        open_media_source_cancellable(spec, cancel, Arc::clone(&probing))?;
    let mss = MediaSourceStream::new(source, Default::default());
    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions {
                enable_gapless: true,
                ..Default::default()
            },
            &MetadataOptions::default(),
        )
        .map_err(|e| format!("无法识别音频格式: {e}"))?;
    probing.store(false, Ordering::Relaxed);

    let format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or_else(|| "音频中未找到可解码音轨".to_string())?;
    let track_id = track.id;
    let params = track.codec_params.clone();
    let source_sr = params.sample_rate.unwrap_or(44100);
    let source_ch = params.channels.map(|c| c.count() as u16).unwrap_or(2).clamp(1, 8);
    let source_bits = params
        .bits_per_sample
        .or(params.bits_per_coded_sample)
        .unwrap_or(16) as u16;
    let full_duration_ms = match (params.n_frames, params.time_base) {
        (Some(frames), Some(tb)) => {
            let t = tb.calc_time(frames);
            (t.seconds * 1000) + ((t.frac * 1000.0).round() as u64)
        }
        (Some(frames), None) if source_sr > 0 => {
            (frames as f64 * 1000.0 / source_sr as f64).round() as u64
        }
        _ => 0,
    };

    let decoder = symphonia::default::get_codecs()
        .make(&params, &DecoderOptions::default())
        .map_err(|e| format!("无法创建音频解码器: {e}"))?;

    Ok(OpenedMedia {
        format,
        decoder,
        track_id,
        source_sr,
        source_ch,
        source_bits,
        full_duration_ms,
    })
}

pub struct AudioDeckDecoder {
    pub track_id_label: String,
    format: Box<dyn FormatReader>,
    decoder: Box<dyn Decoder>,
    symphonia_track_id: u32,
    pub source_sr: u32,
    pub out_sr: u32,
    pub out_ch: u16,
    pub source_bits: u16,
    pub duration_ms: u64,
    pub cue_start_ms: u64,
    pub cue_end_ms: Option<u64>,
    pub position_frames: u64,
    eof: bool,
    resampler: Option<RubatoResampler>,
    sample_buf: Option<SampleBuffer<f32>>,
    decode_tmp: Vec<f32>,
    fifo: Vec<f32>,
    fifo_read_idx: usize,
}

impl AudioDeckDecoder {
    pub fn from_opened(
        opened: OpenedMedia,
        track_id_label: String,
        out_sr: u32,
        out_ch: u16,
        cue_start_ms: Option<u64>,
        cue_end_ms: Option<u64>,
        start_offset_ms: u64,
    ) -> Result<Self, String> {
        let cs = cue_start_ms.unwrap_or(0);
        let ce = cue_end_ms.filter(|&v| v > cs);
        let eff_duration = if let Some(end_ms) = ce {
            end_ms.saturating_sub(cs)
        } else {
            opened.full_duration_ms.saturating_sub(cs)
        };
        let resampler = if opened.source_sr != out_sr {
            Some(RubatoResampler::new(opened.source_sr, out_sr, out_ch as usize)?)
        } else {
            None
        };

        let mut deck = Self {
            track_id_label,
            format: opened.format,
            decoder: opened.decoder,
            symphonia_track_id: opened.track_id,
            source_sr: opened.source_sr,
            out_sr,
            out_ch,
            source_bits: opened.source_bits,
            duration_ms: eff_duration,
            cue_start_ms: cs,
            cue_end_ms: ce,
            position_frames: 0,
            eof: false,
            resampler,
            sample_buf: None,
            decode_tmp: Vec::with_capacity(4096),
            fifo: Vec::with_capacity(out_sr as usize / 2),
            fifo_read_idx: 0,
        };

        if cs > 0 || start_offset_ms > 200 {
            deck.seek_ms(start_offset_ms);
        }
        Ok(deck)
    }

    pub fn position_ms(&self) -> u64 {
        if self.out_sr == 0 {
            return 0;
        }
        (self.position_frames * 1000) / self.out_sr as u64
    }

    pub fn seek_ms(&mut self, relative_pos_ms: u64) {
        let clamped = if self.duration_ms > 0 {
            relative_pos_ms.min(self.duration_ms)
        } else {
            relative_pos_ms
        };
        let abs_ms = self.cue_start_ms + clamped;
        let secs = abs_ms / 1000;
        let frac = (abs_ms % 1000) as f64 / 1000.0;
        let _ = self.format.seek(
            SeekMode::Coarse,
            SeekTo::Time {
                time: Time::new(secs, frac),
                track_id: Some(self.symphonia_track_id),
            },
        );
        self.decoder.reset();
        if let Some(ref mut rs) = self.resampler {
            rs.reset();
        }
        self.fifo.clear();
        self.fifo_read_idx = 0;
        self.eof = false;
        self.position_frames = (clamped * self.out_sr as u64) / 1000;
    }

    /// Decode and append up to `needed_frames` interleaved samples into `out`.
    /// Returns `(frames_written, reached_eof)`.
    pub fn read_frames(&mut self, needed_frames: usize, out: &mut Vec<f32>) -> (usize, bool) {
        let ch = self.out_ch as usize;
        let needed_samples = needed_frames * ch;

        if self.fifo_read_idx > 0 && self.fifo_read_idx >= self.fifo.len() / 2 {
            self.fifo.drain(0..self.fifo_read_idx);
            self.fifo_read_idx = 0;
        }

        while !self.eof && (self.fifo.len() - self.fifo_read_idx) < needed_samples {
            let packet = match self.format.next_packet() {
                Ok(p) => p,
                Err(SymphoniaError::IoError(ref io_err))
                    if io_err.kind() == std::io::ErrorKind::UnexpectedEof =>
                {
                    self.eof = true;
                    if let Some(ref mut rs) = self.resampler {
                        rs.flush(&mut self.fifo);
                    }
                    break;
                }
                Err(SymphoniaError::ResetRequired) => {
                    self.decoder.reset();
                    continue;
                }
                Err(_) => {
                    self.eof = true;
                    if let Some(ref mut rs) = self.resampler {
                        rs.flush(&mut self.fifo);
                    }
                    break;
                }
            };
            if packet.track_id() != self.symphonia_track_id {
                continue;
            }
            let decoded = match self.decoder.decode(&packet) {
                Ok(d) => d,
                Err(SymphoniaError::DecodeError(_)) => continue,
                Err(_) => {
                    self.eof = true;
                    break;
                }
            };
            let spec = *decoded.spec();
            let in_ch = spec.channels.count();
            let frames = decoded.frames();
            if frames == 0 || in_ch == 0 {
                continue;
            }
            let sbuf = self
                .sample_buf
                .get_or_insert_with(|| SampleBuffer::<f32>::new(frames as u64, spec));
            if sbuf.capacity() < frames * in_ch {
                *sbuf = SampleBuffer::<f32>::new(frames as u64, spec);
            }
            sbuf.copy_interleaved_ref(decoded);
            let interleaved = sbuf.samples();

            self.decode_tmp.clear();
            if in_ch == ch {
                self.decode_tmp.extend_from_slice(interleaved);
            } else if ch == 2 && in_ch == 1 {
                self.decode_tmp.reserve(frames * 2);
                for &s in interleaved {
                    self.decode_tmp.push(s);
                    self.decode_tmp.push(s);
                }
            } else {
                self.decode_tmp.reserve(frames * ch);
                for f in 0..frames {
                    for c in 0..ch {
                        self.decode_tmp.push(interleaved[f * in_ch + c.min(in_ch - 1)]);
                    }
                }
            }

            if let Some(ref mut rs) = self.resampler {
                rs.process(&self.decode_tmp, &mut self.fifo);
            } else {
                self.fifo.extend_from_slice(&self.decode_tmp);
            }
        }

        let avail_samples = self.fifo.len() - self.fifo_read_idx;
        let mut take_samples = avail_samples.min(needed_samples);
        let mut hit_cue_end = false;

        if let Some(end_ms) = self.cue_end_ms {
            let max_frames = (end_ms.saturating_sub(self.cue_start_ms) * self.out_sr as u64) / 1000;
            let rem_frames = max_frames.saturating_sub(self.position_frames) as usize;
            let rem_samples = rem_frames * ch;
            if take_samples >= rem_samples {
                take_samples = rem_samples;
                hit_cue_end = true;
                self.eof = true;
            }
        }

        let take_frames = take_samples / ch;
        let actual_samples = take_frames * ch;
        if actual_samples > 0 {
            out.extend_from_slice(&self.fifo[self.fifo_read_idx..self.fifo_read_idx + actual_samples]);
            self.fifo_read_idx += actual_samples;
            self.position_frames += take_frames as u64;
        }

        let done = self.eof && (hit_cue_end || self.fifo_read_idx >= self.fifo.len());
        (take_frames, done)
    }
}

/// Extract normalized waveform peaks in `[0.0, 1.0]` natively via symphonia.
pub fn extract_waveform_peaks(spec: &AudioSourceSpec, bins: usize) -> Result<Vec<f32>, String> {
    let target_bins = bins.clamp(16, 512);
    let opened = open_symphonia(spec)?;
    let mut format = opened.format;
    let mut decoder = opened.decoder;
    let track_id = opened.track_id;
    let cs = spec.cue_start_ms.unwrap_or(0);
    let ce = spec.cue_end_ms.filter(|&v| v > cs);
    let eff_ms = ce
        .map(|e| e - cs)
        .unwrap_or_else(|| opened.full_duration_ms.saturating_sub(cs))
        .max(1);
    let sr = opened.source_sr.max(1) as u64;
    let total_est_frames = ((eff_ms * sr) / 1000).max(target_bins as u64);

    if cs > 0 {
        let _ = format.seek(
            SeekMode::Coarse,
            SeekTo::Time {
                time: Time::new(cs / 1000, (cs % 1000) as f64 / 1000.0),
                track_id: Some(track_id),
            },
        );
        decoder.reset();
    }

    let mut peaks = vec![0.0f32; target_bins];
    let mut sample_buf: Option<SampleBuffer<f32>> = None;
    let mut frames_seen: u64 = 0;
    let mut packet_idx: u64 = 0;

    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(_) => break,
        };
        if packet.track_id() != track_id {
            continue;
        }
        packet_idx += 1;
        // Subsample very long lossless tracks to keep waveform extraction instant
        if total_est_frames > sr * 180 && packet_idx % 2 == 0 {
            continue;
        }
        let Ok(decoded) = decoder.decode(&packet) else {
            continue;
        };
        let dspec = *decoded.spec();
        let ch = dspec.channels.count().max(1);
        let frames = decoded.frames();
        if frames == 0 {
            continue;
        }
        let sbuf = sample_buf.get_or_insert_with(|| SampleBuffer::<f32>::new(frames as u64, dspec));
        if sbuf.capacity() < frames * ch {
            *sbuf = SampleBuffer::<f32>::new(frames as u64, dspec);
        }
        sbuf.copy_interleaved_ref(decoded);
        let samples = sbuf.samples();
        let bin_idx = (((frames_seen as f64 / total_est_frames as f64) * target_bins as f64)
            as usize)
            .min(target_bins - 1);
        let mut local_max = peaks[bin_idx];
        for s in samples.iter().step_by(ch.max(1) * 4) {
            let a = s.abs();
            if a > local_max {
                local_max = a;
            }
        }
        peaks[bin_idx] = local_max;
        frames_seen += frames as u64;
        if ce.is_some() && frames_seen >= total_est_frames {
            break;
        }
    }

    let max_peak = peaks.iter().copied().fold(0.0f32, f32::max);
    if max_peak > 1e-4 {
        for p in &mut peaks {
            *p = (*p / max_peak).clamp(0.0, 1.0);
        }
    }
    Ok(peaks)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rubato_resampler_converts_44100_to_48000_cleanly() {
        let mut rs = RubatoResampler::new(44100, 48000, 2).expect("rubato init");
        // Feed 0.25s of stereo 440Hz sine at 44.1kHz
        let in_frames = 11025;
        let mut input = Vec::with_capacity(in_frames * 2);
        for i in 0..in_frames {
            let v = (2.0 * std::f32::consts::PI * 440.0 * i as f32 / 44100.0).sin() * 0.5;
            input.push(v);
            input.push(v);
        }
        let mut output = Vec::new();
        rs.process(&input, &mut output);
        rs.flush(&mut output);
        let out_frames = output.len() / 2;
        // Expected ~12000 frames at 48kHz (allow FFT delay tolerance)
        assert!(
            (11400..=12600).contains(&out_frames),
            "unexpected out_frames={out_frames}"
        );
        let peak = output.iter().map(|v| v.abs()).fold(0.0f32, f32::max);
        assert!(peak > 0.45 && peak < 0.60, "unexpected peak={peak}");
    }
}
