use super::source::{infer_referer_for_url, is_cn_or_local_direct_host, extract_host, normalize_netease_cdn_url, open_media_source_cancellable, AudioSourceSpec};
use rubato::{FftFixedIn, Resampler};
use std::io::Read;
use std::path::PathBuf;
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{Decoder, DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::units::Time;

const RESAMPLER_CHUNK_FRAMES: usize = 1024;
const STREAM_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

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

pub enum DecoderBackend {
    Symphonia {
        format: Box<dyn FormatReader>,
        decoder: Box<dyn Decoder>,
        track_id: u32,
        sample_buf: Option<SampleBuffer<f32>>,
        resampler: Option<RubatoResampler>,
        decode_tmp: Vec<f32>,
    },
    #[cfg(target_os = "windows")]
    MediaFoundation {
        reader: mf_impl::MfReader,
        resampler: Option<RubatoResampler>,
    },
    FfmpegPipe {
        ffmpeg_path: PathBuf,
        input_target: String,
        is_remote: bool,
        child: Option<Child>,
        stdout: Option<ChildStdout>,
        byte_buf: Vec<u8>,
        pending_seek_ms: u64,
        out_sr: u32,
        out_ch: u16,
    },
}

pub struct OpenedMedia {
    pub backend_kind: OpenedKind,
    pub source_sr: u32,
    pub source_ch: u16,
    pub source_bits: u16,
    pub full_duration_ms: u64,
    pub decoder_label: String,
}

pub enum OpenedKind {
    Symphonia {
        format: Box<dyn FormatReader>,
        decoder: Box<dyn Decoder>,
        track_id: u32,
    },
    #[cfg(target_os = "windows")]
    MediaFoundation(mf_impl::MfReader),
    FfmpegPipe {
        ffmpeg_path: PathBuf,
        input_target: String,
        is_remote: bool,
    },
}

fn should_try_fallback_decoder(err: &str) -> bool {
    let low = err.to_ascii_lowercase();
    if err.contains("已取消")
        || err.contains("HTTP 403")
        || err.contains("HTTP 404")
        || err.contains("HTTP 401")
        || err.contains("音频流返回")
        || err.contains("音频流拉取失败")
        || err.contains("无效的音频")
        || low.contains("forbidden")
        || low.contains("unauthorized")
    {
        return false;
    }
    true
}

pub fn find_ffmpeg_binary() -> Option<PathBuf> {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let p = PathBuf::from(local).join("Melo").join("bin").join("ffmpeg.exe");
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let p = dir.join("ffmpeg.exe");
            if p.is_file() {
                return Some(p);
            }
        }
    }
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" });
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn spawn_ffmpeg_pcm_pipe(
    ffmpeg_path: &PathBuf,
    input_target: &str,
    is_remote: bool,
    start_ms: u64,
    out_sr: u32,
    out_ch: u16,
) -> Result<(Child, ChildStdout), String> {
    let mut cmd = Command::new(ffmpeg_path);
    cmd.args(["-hide_banner", "-loglevel", "error", "-nostdin"]);
    if is_remote {
        let host = extract_host(input_target);
        if is_cn_or_local_direct_host(&host) {
            cmd.args(["-http_proxy", ""]);
        }
        let mut hdrs = format!("User-Agent: {STREAM_USER_AGENT}\r\n");
        if let Some(r) = infer_referer_for_url(input_target) {
            hdrs.push_str(&format!("Referer: {r}\r\n"));
        }
        cmd.args(["-headers", &hdrs]);
        cmd.args(["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "2"]);
    }
    if start_ms > 200 {
        let sec = format!("{:.3}", start_ms as f64 / 1000.0);
        cmd.args(["-ss", &sec]);
    }
    cmd.args([
        "-i",
        input_target,
        "-vn",
        "-sn",
        "-dn",
        "-f",
        "f32le",
        "-ac",
        &out_ch.to_string(),
        "-ar",
        &out_sr.to_string(),
        "pipe:1",
    ]);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 FFmpeg 解码管道失败: {e}"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法打开 FFmpeg 标准输出管道".to_string())?;
    Ok((child, stdout))
}

#[cfg(target_os = "windows")]
mod mf_impl {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::Media::MediaFoundation::{
        IMFSourceReader, MFAudioFormat_Float, MFCreateMediaType, MFCreateSourceReaderFromURL,
        MFMediaType_Audio, MFStartup, MF_MT_AUDIO_BITS_PER_SAMPLE, MF_MT_AUDIO_NUM_CHANNELS,
        MF_MT_AUDIO_SAMPLES_PER_SECOND, MF_MT_MAJOR_TYPE, MF_MT_SUBTYPE, MF_SOURCE_READER_FIRST_AUDIO_STREAM,
        MF_SOURCE_READERF_ENDOFSTREAM, MF_VERSION, MFSTARTUP_LITE,
    };
    use windows::core::PROPVARIANT;
    use std::sync::Once;

    static MF_INIT: Once = Once::new();

    fn ensure_mf_startup() {
        MF_INIT.call_once(|| unsafe {
            let _ = MFStartup(MF_VERSION, MFSTARTUP_LITE);
        });
    }

    pub struct MfReader {
        reader: IMFSourceReader,
        pub source_sr: u32,
        pub source_ch: u16,
    }

    // Safety: AudioDeckDecoder owns MfReader exclusively and accesses it from a single render thread.
    unsafe impl Send for MfReader {}

    impl MfReader {
        pub fn open(target: &str) -> Result<Self, String> {
            ensure_mf_startup();
            let h_url = HSTRING::from(target);
            let reader: IMFSourceReader = unsafe {
                MFCreateSourceReaderFromURL(PCWSTR(h_url.as_ptr()), None)
                    .map_err(|e| format!("Media Foundation 打开失败: {e}"))?
            };

            let req_type = unsafe {
                MFCreateMediaType().map_err(|e| format!("MF 创建媒体类型失败: {e}"))?
            };
            unsafe {
                req_type
                    .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)
                    .map_err(|e| format!("MF 设置主类型失败: {e}"))?;
                req_type
                    .SetGUID(&MF_MT_SUBTYPE, &MFAudioFormat_Float)
                    .map_err(|e| format!("MF 设置 Float 输出失败: {e}"))?;
                reader
                    .SetCurrentMediaType(
                        MF_SOURCE_READER_FIRST_AUDIO_STREAM.0 as u32,
                        None,
                        &req_type,
                    )
                    .map_err(|e| format!("MF 不支持解码该音轨: {e}"))?;
            }

            let cur_type = unsafe {
                reader
                    .GetCurrentMediaType(MF_SOURCE_READER_FIRST_AUDIO_STREAM.0 as u32)
                    .map_err(|e| format!("MF 读取输出格式失败: {e}"))?
            };
            let source_sr = unsafe {
                cur_type
                    .GetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND)
                    .unwrap_or(48000)
            };
            let source_ch = unsafe {
                cur_type
                    .GetUINT32(&MF_MT_AUDIO_NUM_CHANNELS)
                    .unwrap_or(2) as u16
            };
            let _bits = unsafe {
                cur_type
                    .GetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE)
                    .unwrap_or(32)
            };

            Ok(Self {
                reader,
                source_sr: source_sr.max(8000),
                source_ch: source_ch.clamp(1, 8),
            })
        }

        pub fn seek_ms(&mut self, abs_ms: u64) {
            let hns = (abs_ms as i64).saturating_mul(10_000);
            let prop = PROPVARIANT::from(hns);
            unsafe {
                let _ = self.reader.SetCurrentPosition(&windows::core::GUID::zeroed(), &prop);
            }
        }

        pub fn read_chunk(&mut self, out: &mut Vec<f32>) -> Result<bool, String> {
            let mut flags = 0u32;
            let mut ts = 0i64;
            let sample_opt = unsafe {
                let mut sample = None;
                self.reader
                    .ReadSample(
                        MF_SOURCE_READER_FIRST_AUDIO_STREAM.0 as u32,
                        0,
                        None,
                        Some(&mut flags),
                        Some(&mut ts),
                        Some(&mut sample),
                    )
                    .map_err(|e| format!("MF 读取样本失败: {e}"))?;
                sample
            };
            if (flags & (MF_SOURCE_READERF_ENDOFSTREAM.0 as u32)) != 0 {
                return Ok(true);
            }
            let Some(sample) = sample_opt else {
                return Ok(false);
            };
            let buf = unsafe {
                sample
                    .ConvertToContiguousBuffer()
                    .map_err(|e| format!("MF 转换连续缓冲失败: {e}"))?
            };
            let mut ptr = std::ptr::null_mut();
            let mut cur_len = 0u32;
            unsafe {
                buf.Lock(&mut ptr, None, Some(&mut cur_len))
                    .map_err(|e| format!("MF 锁定缓冲失败: {e}"))?;
                let bytes = std::slice::from_raw_parts(ptr, cur_len as usize);
                out.reserve(bytes.len() / 4);
                for chunk in bytes.chunks_exact(4) {
                    out.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
                }
                let _ = buf.Unlock();
            }
            Ok(false)
        }
    }
}

fn open_symphonia_only(
    spec: &AudioSourceSpec,
    cancel: Option<Arc<AtomicBool>>,
) -> Result<OpenedMedia, String> {
    let (source, hint) = open_media_source_cancellable(spec, cancel)?;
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
        backend_kind: OpenedKind::Symphonia {
            format,
            decoder,
            track_id,
        },
        source_sr,
        source_ch,
        source_bits,
        full_duration_ms,
        decoder_label: "Symphonia 原生解码".to_string(),
    })
}

pub fn open_symphonia(spec: &AudioSourceSpec) -> Result<OpenedMedia, String> {
    open_symphonia_cancellable(spec, None)
}

/// Three-tier decoder chain:
/// 1. Pure-Rust Symphonia (FLAC/ALAC/MP3/AAC/WAV/OGG)
/// 2. Windows Media Foundation (zero-footprint Dolby E-AC-3/AC-3/WMA fallback)
/// 3. External FFmpeg pipe (universal Dolby/APE/DSD/DTS/WMA fallback if installed)
pub fn open_symphonia_cancellable(
    spec: &AudioSourceSpec,
    cancel: Option<Arc<AtomicBool>>,
) -> Result<OpenedMedia, String> {
    let first_err = match open_symphonia_only(spec, cancel) {
        Ok(opened) => return Ok(opened),
        Err(e) => e,
    };

    if !should_try_fallback_decoder(&first_err) {
        return Err(first_err);
    }

    let (input_target, is_remote) = if let Some(ref p) = spec.local_path {
        let t = p.trim();
        if !t.is_empty() {
            (t.to_string(), false)
        } else {
            return Err(first_err);
        }
    } else if let Some(ref u) = spec.url {
        let t = u.trim();
        if !t.is_empty() {
            (normalize_netease_cdn_url(t), true)
        } else {
            return Err(first_err);
        }
    } else {
        return Err(first_err);
    };

    // Tier 2: Windows native Media Foundation (handles Dolby E-AC-3 on systems with OS decoder)
    #[cfg(target_os = "windows")]
    {
        if !is_remote {
            if let Ok(mf) = mf_impl::MfReader::open(&input_target) {
                let sr = mf.source_sr;
                let ch = mf.source_ch;
                return Ok(OpenedMedia {
                    backend_kind: OpenedKind::MediaFoundation(mf),
                    source_sr: sr,
                    source_ch: ch,
                    source_bits: 32,
                    full_duration_ms: 0,
                    decoder_label: "Media Foundation (系统解码)".to_string(),
                });
            }
        }
    }

    // Tier 3: FFmpeg pipe fallback (handles Dolby sky E-AC-3, APE, DSD, DTS, WMA, etc.)
    if let Some(ffmpeg_path) = find_ffmpeg_binary() {
        return Ok(OpenedMedia {
            backend_kind: OpenedKind::FfmpegPipe {
                ffmpeg_path,
                input_target,
                is_remote,
            },
            source_sr: 48000,
            source_ch: 2,
            source_bits: 32,
            full_duration_ms: 0,
            decoder_label: "FFmpeg (Dolby / 全格式)".to_string(),
        });
    }

    Err(first_err)
}

pub struct AudioDeckDecoder {
    pub track_id_label: String,
    pub decoder_label: String,
    backend: DecoderBackend,
    pub source_sr: u32,
    pub out_sr: u32,
    pub out_ch: u16,
    pub source_bits: u16,
    pub duration_ms: u64,
    pub cue_start_ms: u64,
    pub cue_end_ms: Option<u64>,
    pub position_frames: u64,
    eof: bool,
    fifo: Vec<f32>,
    fifo_read_idx: usize,
}

impl Drop for AudioDeckDecoder {
    fn drop(&mut self) {
        if let DecoderBackend::FfmpegPipe { ref mut child, ref mut stdout, .. } = self.backend {
            *stdout = None;
            if let Some(mut c) = child.take() {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
    }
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

        let backend = match opened.backend_kind {
            OpenedKind::Symphonia { format, decoder, track_id } => {
                let resampler = if opened.source_sr != out_sr {
                    Some(RubatoResampler::new(opened.source_sr, out_sr, out_ch as usize)?)
                } else {
                    None
                };
                DecoderBackend::Symphonia {
                    format,
                    decoder,
                    track_id,
                    sample_buf: None,
                    resampler,
                    decode_tmp: Vec::with_capacity(4096),
                }
            }
            #[cfg(target_os = "windows")]
            OpenedKind::MediaFoundation(mf) => {
                let resampler = if mf.source_sr != out_sr {
                    Some(RubatoResampler::new(mf.source_sr, out_sr, out_ch as usize)?)
                } else {
                    None
                };
                DecoderBackend::MediaFoundation {
                    reader: mf,
                    resampler,
                }
            }
            OpenedKind::FfmpegPipe { ffmpeg_path, input_target, is_remote } => {
                let (child, stdout) = spawn_ffmpeg_pcm_pipe(
                    &ffmpeg_path,
                    &input_target,
                    is_remote,
                    cs + start_offset_ms,
                    out_sr,
                    out_ch,
                )?;
                DecoderBackend::FfmpegPipe {
                    ffmpeg_path,
                    input_target,
                    is_remote,
                    child: Some(child),
                    stdout: Some(stdout),
                    byte_buf: Vec::with_capacity(16384),
                    pending_seek_ms: cs + start_offset_ms,
                    out_sr,
                    out_ch,
                }
            }
        };

        let is_ffmpeg = matches!(backend, DecoderBackend::FfmpegPipe { .. });
        let mut deck = Self {
            track_id_label,
            decoder_label: opened.decoder_label,
            backend,
            source_sr: opened.source_sr,
            out_sr,
            out_ch,
            source_bits: opened.source_bits,
            duration_ms: eff_duration,
            cue_start_ms: cs,
            cue_end_ms: ce,
            position_frames: if is_ffmpeg {
                (start_offset_ms * out_sr as u64) / 1000
            } else {
                0
            },
            eof: false,
            fifo: Vec::with_capacity(out_sr as usize / 2),
            fifo_read_idx: 0,
        };

        if !is_ffmpeg && (cs > 0 || start_offset_ms > 200) {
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
        match &mut self.backend {
            DecoderBackend::Symphonia { format, decoder, track_id, resampler, .. } => {
                let secs = abs_ms / 1000;
                let frac = (abs_ms % 1000) as f64 / 1000.0;
                let _ = format.seek(
                    SeekMode::Coarse,
                    SeekTo::Time {
                        time: Time::new(secs, frac),
                        track_id: Some(*track_id),
                    },
                );
                decoder.reset();
                if let Some(ref mut rs) = resampler {
                    rs.reset();
                }
            }
            #[cfg(target_os = "windows")]
            DecoderBackend::MediaFoundation { reader, resampler } => {
                reader.seek_ms(abs_ms);
                if let Some(ref mut rs) = resampler {
                    rs.reset();
                }
            }
            DecoderBackend::FfmpegPipe {
                ffmpeg_path,
                input_target,
                is_remote,
                child,
                stdout,
                byte_buf,
                pending_seek_ms,
                out_sr,
                out_ch,
            } => {
                *stdout = None;
                if let Some(mut c) = child.take() {
                    let _ = c.kill();
                    let _ = c.wait();
                }
                byte_buf.clear();
                *pending_seek_ms = abs_ms;
                if let Ok((new_c, new_out)) = spawn_ffmpeg_pcm_pipe(
                    ffmpeg_path,
                    input_target,
                    *is_remote,
                    abs_ms,
                    *out_sr,
                    *out_ch,
                ) {
                    *child = Some(new_c);
                    *stdout = Some(new_out);
                }
            }
        }
        self.fifo.clear();
        self.fifo_read_idx = 0;
        self.eof = false;
        self.position_frames = (clamped * self.out_sr as u64) / 1000;
    }

    pub fn warmup_frames(&mut self, target_frames: usize) {
        let ch = self.out_ch as usize;
        if ch == 0 || target_frames == 0 {
            return;
        }
        self.fill_fifo_until(target_frames * ch);
    }

    pub fn read_frames(&mut self, needed_frames: usize, out: &mut Vec<f32>) -> (usize, bool) {
        let ch = self.out_ch as usize;
        let needed_samples = needed_frames * ch;

        if self.fifo_read_idx > 0 && self.fifo_read_idx >= self.fifo.len() / 2 {
            self.fifo.drain(0..self.fifo_read_idx);
            self.fifo_read_idx = 0;
        }

        self.fill_fifo_until(needed_samples);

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

    fn fill_fifo_until(&mut self, needed_samples: usize) {
        let ch = self.out_ch as usize;
        while !self.eof && (self.fifo.len() - self.fifo_read_idx) < needed_samples {
            match &mut self.backend {
                DecoderBackend::Symphonia {
                    format,
                    decoder,
                    track_id,
                    sample_buf,
                    resampler,
                    decode_tmp,
                } => {
                    let packet = match format.next_packet() {
                        Ok(p) => p,
                        Err(SymphoniaError::IoError(ref io_err))
                            if io_err.kind() == std::io::ErrorKind::UnexpectedEof =>
                        {
                            self.eof = true;
                            if let Some(ref mut rs) = resampler {
                                rs.flush(&mut self.fifo);
                            }
                            break;
                        }
                        Err(SymphoniaError::ResetRequired) => {
                            decoder.reset();
                            continue;
                        }
                        Err(_) => {
                            self.eof = true;
                            if let Some(ref mut rs) = resampler {
                                rs.flush(&mut self.fifo);
                            }
                            break;
                        }
                    };
                    if packet.track_id() != *track_id {
                        continue;
                    }
                    let decoded = match decoder.decode(&packet) {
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
                    // Self-heal if container header sample rate was missing/wrong or stream rate changed
                    if spec.rate > 0 && spec.rate != self.source_sr {
                        self.source_sr = spec.rate;
                        *resampler = if spec.rate != self.out_sr {
                            RubatoResampler::new(spec.rate, self.out_sr, ch).ok()
                        } else {
                            None
                        };
                    }
                    let sbuf = sample_buf
                        .get_or_insert_with(|| SampleBuffer::<f32>::new(frames as u64, spec));
                    if sbuf.capacity() < frames * in_ch {
                        *sbuf = SampleBuffer::<f32>::new(frames as u64, spec);
                    }
                    sbuf.copy_interleaved_ref(decoded);
                    let interleaved = sbuf.samples();

                    decode_tmp.clear();
                    if in_ch == ch {
                        decode_tmp.extend_from_slice(interleaved);
                    } else if ch == 2 && in_ch == 1 {
                        decode_tmp.reserve(frames * 2);
                        for &s in interleaved {
                            decode_tmp.push(s);
                            decode_tmp.push(s);
                        }
                    } else {
                        decode_tmp.reserve(frames * ch);
                        for f in 0..frames {
                            for c in 0..ch {
                                decode_tmp.push(interleaved[f * in_ch + c.min(in_ch - 1)]);
                            }
                        }
                    }

                    if let Some(ref mut rs) = resampler {
                        rs.process(decode_tmp, &mut self.fifo);
                    } else {
                        self.fifo.extend_from_slice(decode_tmp);
                    }
                }
                #[cfg(target_os = "windows")]
                DecoderBackend::MediaFoundation { reader, resampler } => {
                    let mut chunk = Vec::with_capacity(4096);
                    match reader.read_chunk(&mut chunk) {
                        Ok(is_eof) => {
                            if !chunk.is_empty() {
                                let in_ch = reader.source_ch as usize;
                                let mapped = if in_ch == ch {
                                    chunk
                                } else {
                                    let frames = chunk.len() / in_ch.max(1);
                                    let mut tmp = Vec::with_capacity(frames * ch);
                                    for f in 0..frames {
                                        for c in 0..ch {
                                            tmp.push(chunk[f * in_ch + c.min(in_ch - 1)]);
                                        }
                                    }
                                    tmp
                                };
                                if let Some(ref mut rs) = resampler {
                                    rs.process(&mapped, &mut self.fifo);
                                } else {
                                    self.fifo.extend_from_slice(&mapped);
                                }
                            }
                            if is_eof {
                                self.eof = true;
                                if let Some(ref mut rs) = resampler {
                                    rs.flush(&mut self.fifo);
                                }
                                break;
                            }
                        }
                        Err(_) => {
                            self.eof = true;
                            break;
                        }
                    }
                }
                DecoderBackend::FfmpegPipe { stdout, byte_buf, .. } => {
                    let Some(ref mut out_stream) = stdout else {
                        self.eof = true;
                        break;
                    };
                    let mut tmp = [0u8; 8192];
                    match out_stream.read(&mut tmp) {
                        Ok(0) => {
                            self.eof = true;
                            break;
                        }
                        Ok(n) => {
                            byte_buf.extend_from_slice(&tmp[..n]);
                            let frame_bytes = ch * 4;
                            let complete_bytes = (byte_buf.len() / frame_bytes) * frame_bytes;
                            if complete_bytes > 0 {
                                for chunk in byte_buf[..complete_bytes].chunks_exact(4) {
                                    self.fifo.push(f32::from_le_bytes([
                                        chunk[0], chunk[1], chunk[2], chunk[3],
                                    ]));
                                }
                                byte_buf.drain(0..complete_bytes);
                            }
                        }
                        Err(ref e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                        Err(_) => {
                            self.eof = true;
                            break;
                        }
                    }
                }
            }
        }
    }
}

/// Extract normalized waveform peaks in `[0.0, 1.0]` natively via symphonia.
pub fn extract_waveform_peaks(spec: &AudioSourceSpec, bins: usize) -> Result<Vec<f32>, String> {
    let target_bins = bins.clamp(16, 512);
    let opened = open_symphonia_only(spec, None)?;
    let OpenedKind::Symphonia { mut format, mut decoder, track_id } = opened.backend_kind else {
        return Err("波形提取暂仅支持主解码器".to_string());
    };
    let mut peaks = vec![0.0f32; target_bins];
    let mut total_samples: u64 = 0;
    let mut bucket_max: Vec<f32> = Vec::with_capacity(4096);
    let mut sample_buf: Option<SampleBuffer<f32>> = None;
    let mut packet_count = 0usize;

    while packet_count < 12000 {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(_) => break,
        };
        if packet.track_id() != track_id {
            continue;
        }
        packet_count += 1;
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(_) => continue,
        };
        let dspec = *decoded.spec();
        let ch = dspec.channels.count().max(1);
        let frames = decoded.frames();
        if frames == 0 {
            continue;
        }
        let sbuf = sample_buf
            .get_or_insert_with(|| SampleBuffer::<f32>::new(frames as u64, dspec));
        if sbuf.capacity() < frames * ch {
            *sbuf = SampleBuffer::<f32>::new(frames as u64, dspec);
        }
        sbuf.copy_interleaved_ref(decoded);
        let samples = sbuf.samples();
        let mut p = 0.0f32;
        for &s in samples.iter().step_by(ch.max(1) * 4) {
            let a = s.abs();
            if a > p {
                p = a;
            }
        }
        bucket_max.push(p);
        total_samples += frames as u64;
        if total_samples > 48000 * 60 * 15 {
            break;
        }
    }

    if bucket_max.is_empty() {
        return Ok(peaks);
    }

    let mut global_max = 0.01f32;
    for (i, peak) in peaks.iter_mut().enumerate() {
        let start = (i * bucket_max.len()) / target_bins;
        let end = (((i + 1) * bucket_max.len()) / target_bins).max(start + 1).min(bucket_max.len());
        let mut m = 0.0f32;
        for &v in &bucket_max[start..end] {
            if v > m {
                m = v;
            }
        }
        *peak = m;
        if m > global_max {
            global_max = m;
        }
    }

    for p in &mut peaks {
        *p = (*p / global_max).clamp(0.06, 1.0);
    }
    Ok(peaks)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::PI;

    #[test]
    fn rubato_resampler_converts_44100_to_48000_cleanly() {
        let mut rs = RubatoResampler::new(44100, 48000, 2).expect("rubato init");
        let in_frames = 11025;
        let mut input = Vec::with_capacity(in_frames * 2);
        for i in 0..in_frames {
            let s = (2.0 * PI * 440.0 * i as f32 / 44100.0).sin() * 0.5;
            input.push(s);
            input.push(s);
        }
        let mut out = Vec::new();
        rs.process(&input, &mut out);
        rs.flush(&mut out);
        let out_frames = out.len() / 2;
        assert!(
            (11400..=12600).contains(&out_frames),
            "unexpected resampled frames={out_frames}"
        );
        let peak = out.iter().map(|v| v.abs()).fold(0.0f32, f32::max);
        assert!(peak > 0.45 && peak < 0.60, "unexpected peak={peak}");
    }

    #[test]
    fn classifies_fallback_errors_accurately() {
        assert!(should_try_fallback_decoder("无法识别音频格式: unsupported"));
        assert!(should_try_fallback_decoder("无法创建音频解码器: eac3"));
        assert!(!should_try_fallback_decoder("音频流返回错误 (m704.music.126.net): 403 Forbidden"));
        assert!(!should_try_fallback_decoder("已取消旧曲目加载"));
    }
}
