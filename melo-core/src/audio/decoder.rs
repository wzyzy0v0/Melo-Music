//! Multi-format Native Audio Decoder (`symphonia`) with Progressive HTTP File-Backed Streaming,
//! Dynamic SampleBuffer Reallocation, and Proper Multi-Channel Downmix.

use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;

use symphonia::core::audio::{AudioBufferRef, SampleBuffer, SignalSpec};
use symphonia::core::codecs::{Decoder, DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;

struct StreamSharedState {
    written: u64,
    total_len: Option<u64>,
    finished: bool,
    error: Option<String>,
}

/// File-backed progressive HTTP stream so playback starts after initial ~128KB instead of full download.
struct ProgressiveHttpSource {
    reader: Option<File>,
    pos: u64,
    temp_path: PathBuf,
    cancel: Arc<std::sync::atomic::AtomicBool>,
    shared: Arc<(Mutex<StreamSharedState>, Condvar)>,
}

impl ProgressiveHttpSource {
    fn open(url: &str, sidecar_token: Option<&str>) -> Result<Self, String> {
        let temp_path = std::env::temp_dir().join(format!(
            "melo_stream_{}_{}.tmp",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));

        let mut writer = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&temp_path)
            .map_err(|e| format!("Failed to create stream cache file: {e}"))?;
        let reader = File::open(&temp_path).map_err(|e| format!("Failed to open stream cache reader: {e}"))?;

        let shared = Arc::new((
            Mutex::new(StreamSharedState { written: 0, total_len: None, finished: false, error: None }),
            Condvar::new(),
        ));

        let shared_bg = Arc::clone(&shared);
        let url_owned = url.to_string();
        let token_owned = sidecar_token.map(|s| s.to_string());

        thread::Builder::new()
            .name("melo-http-stream".into())
            .spawn(move || {
                let client = match reqwest::blocking::Client::builder()
                    .timeout(std::time::Duration::from_secs(60))
                    .build()
                {
                    Ok(c) => c,
                    Err(e) => {
                        let (lock, cv) = &*shared_bg;
                        if let Ok(mut s) = lock.lock() { s.error = Some(e.to_string()); s.finished = true; }
                        cv.notify_all();
                        return;
                    }
                };
                let mut req = client.get(&url_owned);
                if let Some(tok) = token_owned.as_deref() {
                    if !tok.is_empty() && url_owned.starts_with("http://127.0.0.1:") {
                        req = req.header("X-Melo-Token", tok);
                    }
                }
                match req.send().and_then(|r| r.error_for_status()) {
                    Ok(mut resp) => {
                        let total = resp.content_length();
                        {
                            let (lock, cv) = &*shared_bg;
                            if let Ok(mut s) = lock.lock() { s.total_len = total; }
                            cv.notify_all();
                        }
                        let mut buf = [0u8; 32 * 1024];
                        loop {
                            match resp.read(&mut buf) {
                                Ok(0) => break,
                                Ok(n) => {
                                    if writer.write_all(&buf[..n]).is_err() { break; }
                                    let (lock, cv) = &*shared_bg;
                                    if let Ok(mut s) = lock.lock() { s.written += n as u64; }
                                    cv.notify_all();
                                }
                                Err(e) => {
                                    let (lock, cv) = &*shared_bg;
                                    if let Ok(mut s) = lock.lock() { s.error = Some(e.to_string()); }
                                    break;
                                }
                            }
                        }
                    }
                    Err(e) => {
                        let (lock, cv) = &*shared_bg;
                        if let Ok(mut s) = lock.lock() { s.error = Some(e.to_string()); }
                    }
                }
                let (lock, cv) = &*shared_bg;
                if let Ok(mut s) = lock.lock() { s.finished = true; }
                cv.notify_all();
            })
            .map_err(|e| format!("Failed to spawn HTTP stream thread: {e}"))?;

        // Wait for initial header/buffer (~64KB or finish) so Symphonia probe succeeds immediately
        let (lock, cv) = &*shared;
        let mut st = lock.lock().unwrap();
        while !st.finished && st.written < 64 * 1024 {
            st = cv.wait(st).unwrap();
        }
        if let Some(err) = st.error.clone() {
            if st.written == 0 {
                return Err(format!("HTTP stream error: {err}"));
            }
        }
        drop(st);

        Ok(Self { reader: Some(reader), pos: 0, temp_path, cancel: Arc::new(std::sync::atomic::AtomicBool::new(false)), shared })
    }
}

impl Drop for ProgressiveHttpSource {
    fn drop(&mut self) {
        self.cancel.store(true, std::sync::atomic::Ordering::SeqCst);
        self.reader.take(); // Close Windows file handle BEFORE unlinking temp file
        let (_, cv) = &*self.shared;
        cv.notify_all();
        let _ = std::fs::remove_file(&self.temp_path);
    }
}

impl Read for ProgressiveHttpSource {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let (lock, cv) = &*self.shared;
        let mut st = lock.lock().unwrap();
        while !st.finished && st.written <= self.pos {
            if self.cancel.load(std::sync::atomic::Ordering::Relaxed) {
                return Err(std::io::Error::new(std::io::ErrorKind::Interrupted, "Stream cancelled"));
            }
            let (guard, _) = cv.wait_timeout(st, std::time::Duration::from_millis(80)).unwrap();
            st = guard;
        }
        drop(st);
        let r = self.reader.as_mut().ok_or_else(|| std::io::Error::new(std::io::ErrorKind::BrokenPipe, "Reader closed"))?;
        r.seek(SeekFrom::Start(self.pos))?;
        let n = r.read(buf)?;
        self.pos += n as u64;
        Ok(n)
    }
}

impl Seek for ProgressiveHttpSource {
    fn seek(&mut self, style: SeekFrom) -> std::io::Result<u64> {
        let (lock, cv) = &*self.shared;
        let target: i64 = match style {
            SeekFrom::Start(o) => o as i64,
            SeekFrom::Current(d) => self.pos as i64 + d,
            SeekFrom::End(d) => {
                let st = lock.lock().unwrap();
                let len = st.total_len.unwrap_or(st.written) as i64;
                len + d
            }
        };
        let clamped = target.max(0) as u64;
        let mut st = lock.lock().unwrap();
        while !st.finished && st.written < clamped {
            if self.cancel.load(std::sync::atomic::Ordering::Relaxed) {
                return Err(std::io::Error::new(std::io::ErrorKind::Interrupted, "Seek cancelled"));
            }
            let (guard, _) = cv.wait_timeout(st, std::time::Duration::from_millis(80)).unwrap();
            st = guard;
        }
        drop(st);
        let r = self.reader.as_mut().ok_or_else(|| std::io::Error::new(std::io::ErrorKind::BrokenPipe, "Reader closed"))?;
        self.pos = r.seek(SeekFrom::Start(clamped))?;
        Ok(self.pos)
    }
}

impl MediaSource for ProgressiveHttpSource {
    fn is_seekable(&self) -> bool { true }
    fn byte_len(&self) -> Option<u64> {
        let (lock, _) = &*self.shared;
        lock.lock().ok().and_then(|s| s.total_len)
    }
}

pub struct SymphoniaTrack {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn Decoder>,
    track_id: u32,
    pub sample_rate: u32,
    pub channels: usize,
    pub bit_depth: u16,
    pub duration_sec: f64,
    sample_buf: Option<SampleBuffer<f32>>,
    last_spec: Option<SignalSpec>,
    last_cap: usize,
}

impl SymphoniaTrack {
    pub fn open(source: &str, sidecar_token: Option<&str>) -> Result<Self, String> {
        let mut hint = Hint::new();
        let media_src: Box<dyn MediaSource> = if source.starts_with("http://") || source.starts_with("https://") {
            Box::new(ProgressiveHttpSource::open(source, sidecar_token)?)
        } else {
            let path = Path::new(source);
            if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
                hint.with_extension(ext);
            }
            Box::new(File::open(path).map_err(|e| format!("Cannot open file: {e}"))?)
        };

        let mss = MediaSourceStream::new(media_src, Default::default());
        let probed = symphonia::default::get_probe()
            .format(&hint, mss, &FormatOptions::default(), &MetadataOptions::default())
            .map_err(|e| format!("Unsupported format: {e}"))?;

        let format = probed.format;
        let track = format
            .tracks()
            .iter()
            .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
            .ok_or_else(|| "No playable audio track found".to_string())?;

        let track_id = track.id;
        let sample_rate = track.codec_params.sample_rate.unwrap_or(44100);
        let channels = track.codec_params.channels.map(|c| c.count()).unwrap_or(2);
        let bit_depth = track.codec_params.bits_per_sample.unwrap_or(16) as u16;
        let duration_sec = track.codec_params.n_frames.map(|n| n as f64 / sample_rate as f64).unwrap_or(0.0);

        let decoder = symphonia::default::get_codecs()
            .make(&track.codec_params, &DecoderOptions::default())
            .map_err(|e| format!("Decoder init failed: {e}"))?;

        Ok(Self {
            format, decoder, track_id, sample_rate, channels, bit_depth, duration_sec,
            sample_buf: None, last_spec: None, last_cap: 0,
        })
    }

    pub fn seek(&mut self, seconds: f64) -> Result<(), String> {
        let secs = seconds.max(0.0);
        self.format
            .seek(SeekMode::Accurate, SeekTo::Time { time: Time::new(secs.trunc() as u64, secs.fract()), track_id: Some(self.track_id) })
            .map_err(|e| format!("Seek failed: {e}"))?;
        self.decoder.reset();
        Ok(())
    }

    fn ensure_buf(&mut self, decoded: &AudioBufferRef<'_>) {
        let spec = *decoded.spec();
        let cap = decoded.capacity();
        if self.sample_buf.is_none() || self.last_spec != Some(spec) || cap > self.last_cap {
            self.sample_buf = Some(SampleBuffer::<f32>::new(cap as u64, spec));
            self.last_spec = Some(spec);
            self.last_cap = cap;
        }
    }

    pub fn next_stereo_packet(&mut self, out_stereo: &mut Vec<f32>) -> Result<Option<usize>, String> {
        out_stereo.clear();
        loop {
            let packet = match self.format.next_packet() {
                Ok(p) => p,
                Err(SymphoniaError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
                Err(SymphoniaError::ResetRequired) => { self.decoder.reset(); continue; }
                Err(e) => return Err(format!("Packet error: {e}")),
            };
            if packet.track_id() != self.track_id { continue; }

            let decoded = match self.decoder.decode(&packet) {
                Ok(d) => d,
                Err(SymphoniaError::DecodeError(_)) => continue,
                Err(e) => return Err(format!("Decode error: {e}")),
            };

            let spec = *decoded.spec();
            let ch = spec.channels.count().max(1);
            self.ensure_buf(&decoded);
            let sbuf = self.sample_buf.as_mut().unwrap();
            sbuf.copy_interleaved_ref(decoded);
            let samples = sbuf.samples();

            match ch {
                2 => out_stereo.extend_from_slice(samples),
                1 => {
                    out_stereo.reserve(samples.len() * 2);
                    for &s in samples { out_stereo.push(s); out_stereo.push(s); }
                }
                6 => {
                    // ITU-R BS.775 5.1 downmix (FL, FR, FC, LFE, SL, SR)
                    out_stereo.reserve((samples.len() / 6) * 2);
                    for f in samples.chunks_exact(6) {
                        let l = (f[0] + 0.707 * f[2] + 0.707 * f[4]).clamp(-1.0, 1.0);
                        let r = (f[1] + 0.707 * f[2] + 0.707 * f[5]).clamp(-1.0, 1.0);
                        out_stereo.push(l); out_stereo.push(r);
                    }
                }
                8 => {
                    // 7.1 downmix (FL, FR, FC, LFE, BL, BR, SL, SR)
                    out_stereo.reserve((samples.len() / 8) * 2);
                    for f in samples.chunks_exact(8) {
                        let l = (f[0] + 0.707 * f[2] + 0.5 * f[4] + 0.5 * f[6]).clamp(-1.0, 1.0);
                        let r = (f[1] + 0.707 * f[2] + 0.5 * f[5] + 0.5 * f[7]).clamp(-1.0, 1.0);
                        out_stereo.push(l); out_stereo.push(r);
                    }
                }
                _ => {
                    out_stereo.reserve((samples.len() / ch) * 2);
                    for f in samples.chunks_exact(ch) { out_stereo.push(f[0]); out_stereo.push(f[1]); }
                }
            }
            return Ok(Some(out_stereo.len() / 2));
        }
    }

    pub fn decode_all_mono(source: &str) -> Result<(Vec<f32>, u32), String> {
        let mut track = Self::open(source, None)?;
        let sr = track.sample_rate;
        let stride = if sr >= 44100 { 2 } else { 1 };
        let eff_sr = sr / stride as u32;
        let mut mono = Vec::with_capacity((track.duration_sec * eff_sr as f64) as usize);
        let mut pkt = Vec::with_capacity(8192);
        let mut idx = 0usize;
        while let Some(_) = track.next_stereo_packet(&mut pkt)? {
            for pair in pkt.chunks_exact(2) {
                if idx % stride == 0 { mono.push((pair[0] + pair[1]) * 0.5); }
                idx += 1;
            }
        }
        Ok((mono, eff_sr))
    }
}
