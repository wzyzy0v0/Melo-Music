use serde::Serialize;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, SeekMode, SeekTo};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativePlaybackStatus {
    pub active: bool,
    pub device_name: String,
    pub sample_rate_hz: u32,
    pub source_sample_rate_hz: u32,
    pub bit_depth: u16,
    pub channels: u16,
    pub bit_perfect: bool,
    pub format_label: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeProgressPayload {
    pub position_ms: u64,
    pub duration_ms: u64,
    pub is_playing: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PcmSampleFormat {
    I16,
    I24Packed,
    I24In32,
    I32,
}

impl PcmSampleFormat {
    pub fn container_bits(self) -> u16 {
        match self {
            Self::I16 => 16,
            Self::I24Packed => 24,
            Self::I24In32 => 32,
            Self::I32 => 32,
        }
    }

    pub fn valid_bits(self) -> u16 {
        match self {
            Self::I16 => 16,
            Self::I24Packed | Self::I24In32 => 24,
            Self::I32 => 32,
        }
    }

    pub fn bytes_per_sample(self) -> usize {
        (self.container_bits() / 8) as usize
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::I16 => "PCM 16-bit",
            Self::I24Packed => "PCM 24-bit",
            Self::I24In32 => "PCM 24/32-bit",
            Self::I32 => "PCM 32-bit",
        }
    }
}

/// Pack normalized interleaved f32 samples ([-1.0, 1.0]) into WASAPI target PCM bytes.
/// When `gain == 1.0` and no resampling occurred, values map losslessly to the target integer grid.
pub fn pack_pcm_samples(
    interleaved_f32: &[f32],
    fmt: PcmSampleFormat,
    gain: f32,
    out: &mut Vec<u8>,
) {
    out.clear();
    out.reserve(interleaved_f32.len() * fmt.bytes_per_sample());
    let apply_gain = (gain - 1.0).abs() > 1e-4;
    for &raw in interleaved_f32 {
        let s = if apply_gain {
            (raw * gain).clamp(-1.0, 1.0)
        } else {
            raw.clamp(-1.0, 1.0)
        };
        match fmt {
            PcmSampleFormat::I16 => {
                let v = (s * 32767.0).round().clamp(-32768.0, 32767.0) as i16;
                out.extend_from_slice(&v.to_le_bytes());
            }
            PcmSampleFormat::I24Packed => {
                let v = (s * 8_388_607.0).round().clamp(-8_388_608.0, 8_388_607.0) as i32;
                let b = v.to_le_bytes();
                out.extend_from_slice(&b[0..3]);
            }
            PcmSampleFormat::I24In32 => {
                // 24-bit valid MSB-aligned inside 32-bit container (low 8 bits zero)
                let v = (s * 8_388_607.0).round().clamp(-8_388_608.0, 8_388_607.0) as i32;
                let shifted = v << 8;
                out.extend_from_slice(&shifted.to_le_bytes());
            }
            PcmSampleFormat::I32 => {
                let v = (s as f64 * 2_147_483_647.0)
                    .round()
                    .clamp(-2_147_483_648.0, 2_147_483_647.0) as i32;
                out.extend_from_slice(&v.to_le_bytes());
            }
        }
    }
}

/// Simple stateful linear resampler for fallback when hardware rejects exact source sample rate.
pub struct LinearResampler {
    in_rate: u32,
    out_rate: u32,
    channels: usize,
    phase: f64,
    prev_frame: Vec<f32>,
    has_prev: bool,
}

impl LinearResampler {
    pub fn new(in_rate: u32, out_rate: u32, channels: usize) -> Self {
        Self {
            in_rate,
            out_rate,
            channels,
            phase: 0.0,
            prev_frame: vec![0.0; channels],
            has_prev: false,
        }
    }

    pub fn reset(&mut self) {
        self.phase = 0.0;
        self.prev_frame.fill(0.0);
        self.has_prev = false;
    }

    pub fn process(&mut self, input: &[f32], output: &mut Vec<f32>) {
        let ch = self.channels;
        if ch == 0 || input.is_empty() {
            return;
        }
        if self.in_rate == self.out_rate {
            output.extend_from_slice(input);
            return;
        }
        let in_frames = input.len() / ch;
        if in_frames == 0 {
            return;
        }
        let step = self.in_rate as f64 / self.out_rate as f64;
        if !self.has_prev {
            self.prev_frame.copy_from_slice(&input[0..ch]);
            self.has_prev = true;
        }
        // Frame index 0 corresponds to self.prev_frame; 1..=in_frames corresponds to input frames
        let max_pos = in_frames as f64;
        while self.phase < max_pos {
            let idx0 = self.phase.floor() as usize;
            let frac = (self.phase - idx0 as f64) as f32;
            let idx1 = (idx0 + 1).min(in_frames);
            for c in 0..ch {
                let s0 = if idx0 == 0 {
                    self.prev_frame[c]
                } else {
                    input[(idx0 - 1) * ch + c]
                };
                let s1 = if idx1 == 0 {
                    self.prev_frame[c]
                } else {
                    input[(idx1 - 1) * ch + c]
                };
                output.push(s0 + (s1 - s0) * frac);
            }
            self.phase += step;
        }
        self.phase -= max_pos;
        let last_off = (in_frames - 1) * ch;
        self.prev_frame.copy_from_slice(&input[last_off..last_off + ch]);
    }
}

struct SharedDownloadState {
    written: u64,
    total_len: Option<u64>,
    done: bool,
    error: Option<String>,
}

struct ProgressiveState {
    lock: Mutex<SharedDownloadState>,
    cvar: Condvar,
    cancel: AtomicBool,
    temp_path: PathBuf,
}

impl Drop for ProgressiveState {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Relaxed);
        self.cvar.notify_all();
        let _ = fs::remove_file(&self.temp_path);
    }
}

struct ProgressiveFileSource {
    file: File,
    pos: u64,
    state: Arc<ProgressiveState>,
}

static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

impl ProgressiveFileSource {
    fn open_url(url: String) -> Result<Self, String> {
        let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let temp_path = std::env::temp_dir().join(format!(
            "melo_excl_{}_{}.tmp",
            std::process::id(),
            seq
        ));
        let mut writer = File::create(&temp_path)
            .map_err(|e| format!("无法创建独占播放临时缓冲: {e}"))?;
        let reader = File::open(&temp_path)
            .map_err(|e| format!("无法打开独占播放临时缓冲: {e}"))?;

        let state = Arc::new(ProgressiveState {
            lock: Mutex::new(SharedDownloadState {
                written: 0,
                total_len: None,
                done: false,
                error: None,
            }),
            cvar: Condvar::new(),
            cancel: AtomicBool::new(false),
            temp_path,
        });

        let dl_state = Arc::clone(&state);
        thread::Builder::new()
            .name("melo-excl-dl".to_string())
            .spawn(move || {
                let rt = match tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                {
                    Ok(r) => r,
                    Err(e) => {
                        if let Ok(mut g) = dl_state.lock.lock() {
                            g.error = Some(format!("网络线程初始化失败: {e}"));
                            g.done = true;
                        }
                        dl_state.cvar.notify_all();
                        return;
                    }
                };
                rt.block_on(async move {
                    let client = reqwest::Client::builder()
                        .timeout(Duration::from_secs(30))
                        .build()
                        .unwrap_or_else(|_| reqwest::Client::new());
                    let mut req = client.get(&url);
                    if url.starts_with(&format!(
                        "http://127.0.0.1:{}/",
                        crate::sidecar::GATEWAY_PORT
                    )) {
                        let token = crate::sidecar::current_sidecar_token();
                        if !token.is_empty() {
                            req = req.header("X-Melo-Token", token);
                        }
                    }
                    let resp = match req.send().await {
                        Ok(r) => r,
                        Err(e) => {
                            if let Ok(mut g) = dl_state.lock.lock() {
                                g.error = Some(format!("音频拉取失败: {e}"));
                                g.done = true;
                            }
                            dl_state.cvar.notify_all();
                            return;
                        }
                    };
                    if !resp.status().is_success() {
                        let status = resp.status();
                        if let Ok(mut g) = dl_state.lock.lock() {
                            g.error = Some(format!("音频流返回 HTTP {status}"));
                            g.done = true;
                        }
                        dl_state.cvar.notify_all();
                        return;
                    }
                    if let Ok(mut g) = dl_state.lock.lock() {
                        g.total_len = resp.content_length();
                    }
                    dl_state.cvar.notify_all();

                    use futures_util::StreamExt;
                    let mut stream = resp.bytes_stream();
                    while let Some(chunk_res) = stream.next().await {
                        if dl_state.cancel.load(Ordering::Relaxed) {
                            break;
                        }
                        match chunk_res {
                            Ok(bytes) => {
                                if bytes.is_empty() {
                                    continue;
                                }
                                if let Err(e) = writer.write_all(&bytes) {
                                    if let Ok(mut g) = dl_state.lock.lock() {
                                        g.error = Some(format!("写入临时缓冲失败: {e}"));
                                        g.done = true;
                                    }
                                    dl_state.cvar.notify_all();
                                    return;
                                }
                                if let Ok(mut g) = dl_state.lock.lock() {
                                    g.written += bytes.len() as u64;
                                }
                                dl_state.cvar.notify_all();
                            }
                            Err(e) => {
                                if let Ok(mut g) = dl_state.lock.lock() {
                                    g.error = Some(format!("音频流中断: {e}"));
                                    g.done = true;
                                }
                                dl_state.cvar.notify_all();
                                return;
                            }
                        }
                    }
                    let _ = writer.flush();
                    if let Ok(mut g) = dl_state.lock.lock() {
                        if g.total_len.is_none() {
                            g.total_len = Some(g.written);
                        }
                        g.done = true;
                    }
                    dl_state.cvar.notify_all();
                });
            })
            .map_err(|e| format!("无法启动音频下载线程: {e}"))?;

        // Wait briefly for initial header bytes (or immediate error)
        let deadline = Instant::now() + Duration::from_secs(12);
        let mut g = state
            .lock
            .lock()
            .map_err(|_| "下载状态锁损坏".to_string())?;
        while g.written < 16384 && !g.done {
            let now = Instant::now();
            if now >= deadline {
                return Err("音频首包缓冲超时".to_string());
            }
            let (ng, _) = state
                .cvar
                .wait_timeout(g, deadline - now)
                .map_err(|_| "等待缓冲异常".to_string())?;
            g = ng;
        }
        if g.written == 0 {
            if let Some(ref e) = g.error {
                return Err(e.clone());
            }
            return Err("未收到任何音频数据".to_string());
        }
        drop(g);

        Ok(Self {
            file: reader,
            pos: 0,
            state,
        })
    }
}

impl Read for ProgressiveFileSource {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        let mut g = self
            .state
            .lock
            .lock()
            .map_err(|_| std::io::Error::new(std::io::ErrorKind::Other, "lock poisoned"))?;
        loop {
            if self.state.cancel.load(Ordering::Relaxed) {
                return Ok(0);
            }
            if g.written > self.pos {
                break;
            }
            if g.done {
                if let Some(ref e) = g.error {
                    return Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, e.clone()));
                }
                return Ok(0);
            }
            let (ng, _) = self
                .state
                .cvar
                .wait_timeout(g, Duration::from_millis(50))
                .map_err(|_| std::io::Error::new(std::io::ErrorKind::Other, "wait failed"))?;
            g = ng;
        }
        let available = (g.written - self.pos) as usize;
        drop(g);
        let to_read = buf.len().min(available);
        self.file.seek(SeekFrom::Start(self.pos))?;
        let n = self.file.read(&mut buf[..to_read])?;
        self.pos += n as u64;
        Ok(n)
    }
}

impl Seek for ProgressiveFileSource {
    fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
        let target = match pos {
            SeekFrom::Start(v) => v as i128,
            SeekFrom::Current(d) => self.pos as i128 + d as i128,
            SeekFrom::End(d) => {
                let len = {
                    let g = self
                        .state
                        .lock
                        .lock()
                        .map_err(|_| std::io::Error::new(std::io::ErrorKind::Other, "lock poisoned"))?;
                    g.total_len.unwrap_or(g.written)
                };
                len as i128 + d as i128
            }
        };
        if target < 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "invalid seek before start",
            ));
        }
        let target_u64 = target as u64;
        // Wait briefly if seeking slightly ahead while streaming
        let deadline = Instant::now() + Duration::from_secs(6);
        let mut g = self
            .state
            .lock
            .lock()
            .map_err(|_| std::io::Error::new(std::io::ErrorKind::Other, "lock poisoned"))?;
        while g.written < target_u64 && !g.done && !self.state.cancel.load(Ordering::Relaxed) {
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            let (ng, _) = self
                .state
                .cvar
                .wait_timeout(g, deadline - now)
                .map_err(|_| std::io::Error::new(std::io::ErrorKind::Other, "wait failed"))?;
            g = ng;
        }
        self.pos = target_u64.min(g.written);
        Ok(self.pos)
    }
}

impl MediaSource for ProgressiveFileSource {
    fn is_seekable(&self) -> bool {
        true
    }

    fn byte_len(&self) -> Option<u64> {
        self.state.lock.lock().ok().and_then(|g| g.total_len)
    }
}

enum ControlMsg {
    Pause,
    Resume,
    Seek(u64),
    SetVolume(f32),
    SetMuted(bool),
    Stop,
}

struct ActiveSession {
    tx: mpsc::Sender<ControlMsg>,
    cancel: Arc<AtomicBool>,
    join: Option<thread::JoinHandle<()>>,
}

impl ActiveSession {
    fn shutdown(mut self) {
        self.cancel.store(true, Ordering::Relaxed);
        let _ = self.tx.send(ControlMsg::Stop);
        if let Some(handle) = self.join.take() {
            let _ = handle.join();
        }
    }
}

#[derive(Default)]
pub struct NativeAudioController {
    session: Mutex<Option<ActiveSession>>,
}

static GLOBAL_CONTROLLER: OnceLock<NativeAudioController> = OnceLock::new();

pub fn controller() -> &'static NativeAudioController {
    GLOBAL_CONTROLLER.get_or_init(NativeAudioController::default)
}

pub fn stop_global() {
    controller().stop();
}

impl NativeAudioController {
    pub fn stop(&self) {
        let prev = self.session.lock().ok().and_then(|mut g| g.take());
        if let Some(sess) = prev {
            sess.shutdown();
        }
    }

    pub fn pause(&self) {
        if let Ok(g) = self.session.lock() {
            if let Some(ref s) = *g {
                let _ = s.tx.send(ControlMsg::Pause);
            }
        }
    }

    pub fn resume(&self) {
        if let Ok(g) = self.session.lock() {
            if let Some(ref s) = *g {
                let _ = s.tx.send(ControlMsg::Resume);
            }
        }
    }

    pub fn seek(&self, position_ms: u64) {
        if let Ok(g) = self.session.lock() {
            if let Some(ref s) = *g {
                let _ = s.tx.send(ControlMsg::Seek(position_ms));
            }
        }
    }

    pub fn set_volume(&self, volume: f32) {
        if let Ok(g) = self.session.lock() {
            if let Some(ref s) = *g {
                let _ = s.tx.send(ControlMsg::SetVolume(volume.clamp(0.0, 1.0)));
            }
        }
    }

    pub fn set_muted(&self, muted: bool) {
        if let Ok(g) = self.session.lock() {
            if let Some(ref s) = *g {
                let _ = s.tx.send(ControlMsg::SetMuted(muted));
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn play(
        &self,
        app: AppHandle,
        local_path: Option<String>,
        url: Option<String>,
        device_id: Option<String>,
        start_sec: f64,
        volume: f32,
        muted: bool,
    ) -> Result<NativePlaybackStatus, String> {
        self.stop();

        #[cfg(not(target_os = "windows"))]
        {
            let _ = (app, local_path, url, device_id, start_sec, volume, muted);
            return Err("仅 Windows 平台支持 WASAPI 独占直通".to_string());
        }

        #[cfg(target_os = "windows")]
        {
            let (cmd_tx, cmd_rx) = mpsc::channel::<ControlMsg>();
            let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<NativePlaybackStatus, String>>(1);
            let cancel = Arc::new(AtomicBool::new(false));
            let cancel_thread = Arc::clone(&cancel);

            let join = thread::Builder::new()
                .name("melo-wasapi-excl".to_string())
                .spawn(move || {
                    win_exclusive::run_exclusive_session(
                        app,
                        local_path,
                        url,
                        device_id,
                        start_sec,
                        volume.clamp(0.0, 1.0),
                        muted,
                        cmd_rx,
                        ready_tx,
                        cancel_thread,
                    );
                })
                .map_err(|e| format!("无法启动 WASAPI 独占渲染线程: {e}"))?;

            match ready_rx.recv_timeout(Duration::from_secs(18)) {
                Ok(Ok(status)) => {
                    if let Ok(mut g) = self.session.lock() {
                        *g = Some(ActiveSession {
                            tx: cmd_tx,
                            cancel,
                            join: Some(join),
                        });
                    }
                    Ok(status)
                }
                Ok(Err(err)) => {
                    cancel.store(true, Ordering::Relaxed);
                    let _ = join.join();
                    Err(err)
                }
                Err(_) => {
                    cancel.store(true, Ordering::Relaxed);
                    Err("WASAPI 独占初始化超时".to_string())
                }
            }
        }
    }
}

#[cfg(target_os = "windows")]
mod win_exclusive {
    use super::*;
    use std::ffi::c_void;
    use windows::core::{GUID, PCWSTR};
    use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
    use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, IAudioClient, IAudioRenderClient, IMMDevice, IMMDeviceEnumerator,
        MMDeviceEnumerator, AUDCLNT_SHAREMODE_EXCLUSIVE, AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
        WAVEFORMATEX, WAVE_FORMAT_PCM,
    };
    use windows::Win32::System::Com::StructuredStorage::PropVariantToStringAlloc;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL, COINIT_MULTITHREADED,
        STGM_READ,
    };
    use windows::Win32::System::Threading::{
        CreateEventW, GetCurrentThread, SetThreadPriority, WaitForSingleObject,
        THREAD_PRIORITY_TIME_CRITICAL,
    };

    const AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED_HR: i32 = 0x8889_0019u32 as i32;
    const KSDATAFORMAT_SUBTYPE_PCM: GUID =
        GUID::from_u128(0x00000001_0000_0010_8000_00aa00389b71);
    const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;
    const SPEAKER_STEREO: u32 = 0x3;

    #[repr(C, packed)]
    struct WaveFormatExtensible {
        format: WAVEFORMATEX,
        valid_bits_per_sample: u16,
        channel_mask: u32,
        sub_format: GUID,
    }

    fn channel_mask_for(channels: u16) -> u32 {
        match channels {
            1 => 0x4,
            2 => SPEAKER_STEREO,
            _ => (1u32 << channels.min(8)) - 1,
        }
    }

    fn build_extensible_format(
        sample_rate: u32,
        channels: u16,
        fmt: PcmSampleFormat,
    ) -> WaveFormatExtensible {
        let container_bits = fmt.container_bits();
        let valid_bits = fmt.valid_bits();
        let block_align = channels * (container_bits / 8);
        WaveFormatExtensible {
            format: WAVEFORMATEX {
                wFormatTag: WAVE_FORMAT_EXTENSIBLE,
                nChannels: channels,
                nSamplesPerSec: sample_rate,
                nAvgBytesPerSec: sample_rate * block_align as u32,
                nBlockAlign: block_align,
                wBitsPerSample: container_bits,
                cbSize: 22,
            },
            valid_bits_per_sample: valid_bits,
            channel_mask: channel_mask_for(channels),
            sub_format: KSDATAFORMAT_SUBTYPE_PCM,
        }
    }

    fn read_device_friendly_name(device: &IMMDevice) -> String {
        unsafe {
            let Ok(store) = device.OpenPropertyStore(STGM_READ) else {
                return "当前音频输出设备".to_string();
            };
            let Ok(prop) = store.GetValue(&PKEY_Device_FriendlyName) else {
                return "当前音频输出设备".to_string();
            };
            if let Ok(pw) = PropVariantToStringAlloc(&prop) {
                let s = pw.to_string().unwrap_or_default();
                CoTaskMemFree(Some(pw.0 as *const c_void));
                if !s.trim().is_empty() {
                    return s;
                }
            }
            "当前音频输出设备".to_string()
        }
    }

    unsafe fn negotiate_format(
        client: &IAudioClient,
        source_sr: u32,
        channels: u16,
        prefer_24_or_higher: bool,
    ) -> Option<(u32, PcmSampleFormat, bool)> {
        let mut native_sr = 48000u32;
        if let Ok(mix_ptr) = client.GetMixFormat() {
            if !mix_ptr.is_null() {
                let mix = *mix_ptr;
                if mix.nSamplesPerSec >= 44100 {
                    native_sr = mix.nSamplesPerSec;
                }
                CoTaskMemFree(Some(mix_ptr as *const c_void));
            }
        }

        let mut sr_candidates = vec![source_sr];
        for fb in [native_sr, 48000u32, 44100u32] {
            if !sr_candidates.contains(&fb) {
                sr_candidates.push(fb);
            }
        }

        let fmt_candidates: &[PcmSampleFormat] = if prefer_24_or_higher {
            &[
                PcmSampleFormat::I24In32,
                PcmSampleFormat::I32,
                PcmSampleFormat::I24Packed,
                PcmSampleFormat::I16,
            ]
        } else {
            &[
                PcmSampleFormat::I16,
                PcmSampleFormat::I24In32,
                PcmSampleFormat::I32,
                PcmSampleFormat::I24Packed,
            ]
        };

        for &sr in &sr_candidates {
            for &pf in fmt_candidates {
                let ext = build_extensible_format(sr, channels, pf);
                let ptr = (&ext as *const WaveFormatExtensible) as *const WAVEFORMATEX;
                if client
                    .IsFormatSupported(AUDCLNT_SHAREMODE_EXCLUSIVE, ptr, None)
                    .is_ok()
                {
                    return Some((sr, pf, sr == source_sr));
                }
            }
            // Classic WAVE_FORMAT_PCM 16-bit fallback
            if channels <= 2 {
                let block_align = channels * 2;
                let pcm = WAVEFORMATEX {
                    wFormatTag: WAVE_FORMAT_PCM as u16,
                    nChannels: channels,
                    nSamplesPerSec: sr,
                    nAvgBytesPerSec: sr * block_align as u32,
                    nBlockAlign: block_align,
                    wBitsPerSample: 16,
                    cbSize: 0,
                };
                if client
                    .IsFormatSupported(AUDCLNT_SHAREMODE_EXCLUSIVE, &pcm, None)
                    .is_ok()
                {
                    return Some((sr, PcmSampleFormat::I16, sr == source_sr));
                }
            }
        }
        None
    }

    unsafe fn init_exclusive_client(
        device: &IMMDevice,
        sr: u32,
        channels: u16,
        pf: PcmSampleFormat,
    ) -> Result<(IAudioClient, u32), String> {
        let ext = build_extensible_format(sr, channels, pf);
        let fmt_ptr = (&ext as *const WaveFormatExtensible) as *const WAVEFORMATEX;

        let client: IAudioClient = device
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("无法激活 WASAPI 客户端: {e}"))?;

        let mut default_period: i64 = 0;
        let mut min_period: i64 = 0;
        let _ = client.GetDevicePeriod(Some(&mut default_period), Some(&mut min_period));
        let mut hns_period = if default_period > 0 {
            default_period
        } else {
            100_000 // 10ms fallback
        };

        let mut res = client.Initialize(
            AUDCLNT_SHAREMODE_EXCLUSIVE,
            AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
            hns_period,
            hns_period,
            fmt_ptr,
            None,
        );

        if let Err(ref e) = res {
            if e.code().0 == AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED_HR {
                let aligned_frames = client
                    .GetBufferSize()
                    .map_err(|e2| format!("读取硬件对齐缓冲失败: {e2}"))?;
                hns_period = ((10_000_000.0 * aligned_frames as f64) / sr as f64 + 0.5) as i64;
                drop(client);
                let client2: IAudioClient = device
                    .Activate(CLSCTX_ALL, None)
                    .map_err(|e2| format!("重激活 WASAPI 客户端失败: {e2}"))?;
                res = client2.Initialize(
                    AUDCLNT_SHAREMODE_EXCLUSIVE,
                    AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
                    hns_period,
                    hns_period,
                    fmt_ptr,
                    None,
                );
                res.map_err(|e2| format!("设备拒绝独占初始化（缓冲对齐重试后）: {e2}"))?;
                let frames = client2
                    .GetBufferSize()
                    .map_err(|e2| format!("读取硬件缓冲大小失败: {e2}"))?;
                return Ok((client2, frames));
            }
        }

        res.map_err(|e| {
            format!("当前设备拒绝独占初始化（可能正被其他应用占用或不支持独占模式）: {e}")
        })?;
        let frames = client
            .GetBufferSize()
            .map_err(|e| format!("读取硬件缓冲大小失败: {e}"))?;
        Ok((client, frames))
    }

    fn open_symphonia(
        local_path: Option<String>,
        url: Option<String>,
    ) -> Result<
        (
            Box<dyn symphonia::core::formats::FormatReader>,
            Box<dyn symphonia::core::codecs::Decoder>,
            u32,
            u32,
            u16,
            u16,
            u64,
        ),
        String,
    > {
        let mut hint = Hint::new();
        let source: Box<dyn MediaSource> = if let Some(ref p) = local_path {
            if let Some(ext) = std::path::Path::new(p)
                .extension()
                .and_then(|e| e.to_str())
            {
                hint.with_extension(ext);
            }
            let file = File::open(p).map_err(|e| format!("无法打开本地音频文件: {e}"))?;
            Box::new(file)
        } else if let Some(u) = url {
            if let Some(path_part) = u.split('?').next() {
                if let Some(ext) = path_part.rsplit('.').next() {
                    if matches!(
                        ext.to_ascii_lowercase().as_str(),
                        "flac" | "mp3" | "wav" | "m4a" | "aac" | "ogg" | "opus" | "alac"
                    ) {
                        hint.with_extension(ext);
                    }
                }
            }
            Box::new(ProgressiveFileSource::open_url(u)?)
        } else {
            return Err("未提供音频路径或 URL".to_string());
        };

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
            .map_err(|e| format!("无法识别音频格式（独占模式不支持该封装）: {e}"))?;

        let format = probed.format;
        let track = format
            .tracks()
            .iter()
            .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
            .ok_or_else(|| "音频文件中未找到可解码音轨".to_string())?;
        let track_id = track.id;
        let codec_params = track.codec_params.clone();
        let source_sr = codec_params.sample_rate.unwrap_or(44100);
        let source_ch = codec_params
            .channels
            .map(|c| c.count() as u16)
            .unwrap_or(2)
            .clamp(1, 8);
        let source_bits = codec_params
            .bits_per_sample
            .or(codec_params.bits_per_coded_sample)
            .unwrap_or(16) as u16;
        let duration_ms = match (codec_params.n_frames, codec_params.time_base) {
            (Some(frames), Some(tb)) => {
                let t = tb.calc_time(frames);
                (t.seconds as u64 * 1000) + ((t.frac * 1000.0).round() as u64)
            }
            (Some(frames), None) if source_sr > 0 => {
                (frames as f64 * 1000.0 / source_sr as f64).round() as u64
            }
            _ => 0,
        };

        let decoder = symphonia::default::get_codecs()
            .make(&codec_params, &DecoderOptions::default())
            .map_err(|e| format!("无法创建原生音频解码器: {e}"))?;

        Ok((
            format,
            decoder,
            track_id,
            source_sr,
            source_ch,
            source_bits,
            duration_ms,
        ))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn run_exclusive_session(
        app: AppHandle,
        local_path: Option<String>,
        url: Option<String>,
        device_id: Option<String>,
        start_sec: f64,
        mut volume: f32,
        mut muted: bool,
        cmd_rx: mpsc::Receiver<ControlMsg>,
        ready_tx: mpsc::SyncSender<Result<NativePlaybackStatus, String>>,
        cancel: Arc<AtomicBool>,
    ) {
        let (mut format, mut decoder, track_id, source_sr, source_ch, source_bits, duration_ms) =
            match open_symphonia(local_path, url) {
                Ok(v) => v,
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                    return;
                }
            };

        if start_sec > 0.2 {
            let secs = start_sec.floor() as u64;
            let frac = start_sec - secs as f64;
            let _ = format.seek(
                SeekMode::Coarse,
                SeekTo::Time {
                    time: Time::new(secs, frac),
                    track_id: Some(track_id),
                },
            );
            decoder.reset();
        }

        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL);

            let enumerator: IMMDeviceEnumerator =
                match CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) {
                    Ok(e) => e,
                    Err(e) => {
                        let _ = ready_tx.send(Err(format!("无法初始化 Core Audio: {e}")));
                        return;
                    }
                };

            let device = if let Some(ref id) = device_id {
                if !id.is_empty() && id != "default" {
                    let wide: Vec<u16> = id.encode_utf16().chain(std::iter::once(0)).collect();
                    enumerator
                        .GetDevice(PCWSTR(wide.as_ptr()))
                        .or_else(|_| enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia))
                } else {
                    enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia)
                }
            } else {
                enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia)
            };
            let device = match device {
                Ok(d) => d,
                Err(e) => {
                    let _ = ready_tx.send(Err(format!("未找到可用输出设备: {e}")));
                    return;
                }
            };
            let device_name = read_device_friendly_name(&device);

            let probe_client: IAudioClient = match device.Activate(CLSCTX_ALL, None) {
                Ok(c) => c,
                Err(e) => {
                    let _ = ready_tx.send(Err(format!("无法激活 WASAPI 音频客户端: {e}")));
                    return;
                }
            };

            let out_ch = if source_ch == 1 { 1 } else { 2 };
            let Some((out_sr, pcm_fmt, exact_sr)) =
                negotiate_format(&probe_client, source_sr, out_ch, source_bits >= 24)
            else {
                let _ = ready_tx.send(Err(
                    "当前设备不支持 WASAPI 独占模式，已自动回退至系统共享输出".to_string(),
                ));
                return;
            };
            drop(probe_client);

            let (client, buffer_frames) =
                match init_exclusive_client(&device, out_sr, out_ch, pcm_fmt) {
                    Ok(v) => v,
                    Err(e) => {
                        let _ = ready_tx.send(Err(e));
                        return;
                    }
                };

            let event: HANDLE = match CreateEventW(None, false, false, None) {
                Ok(h) => h,
                Err(e) => {
                    let _ = ready_tx.send(Err(format!("创建 WASAPI 回调事件失败: {e}")));
                    return;
                }
            };
            if let Err(e) = client.SetEventHandle(event) {
                let _ = CloseHandle(event);
                let _ = ready_tx.send(Err(format!("绑定 WASAPI 事件失败: {e}")));
                return;
            }
            let render_client: IAudioRenderClient = match client.GetService() {
                Ok(rc) => rc,
                Err(e) => {
                    let _ = CloseHandle(event);
                    let _ = ready_tx.send(Err(format!("获取 IAudioRenderClient 失败: {e}")));
                    return;
                }
            };

            let frame_bytes = out_ch as usize * pcm_fmt.bytes_per_sample();
            // Prime hardware buffer with silence before Start()
            if let Ok(buf_ptr) = render_client.GetBuffer(buffer_frames) {
                std::ptr::write_bytes(buf_ptr, 0, buffer_frames as usize * frame_bytes);
                let _ = render_client.ReleaseBuffer(buffer_frames, 0);
            }
            if let Err(e) = client.Start() {
                let _ = CloseHandle(event);
                let _ = ready_tx.send(Err(format!("启动 WASAPI 独占流失败: {e}")));
                return;
            }

            let is_bit_perfect = exact_sr && !muted && (volume - 1.0).abs() < 0.001;
            let status = NativePlaybackStatus {
                active: true,
                device_name,
                sample_rate_hz: out_sr,
                source_sample_rate_hz: source_sr,
                bit_depth: pcm_fmt.valid_bits(),
                channels: out_ch,
                bit_perfect: is_bit_perfect,
                format_label: pcm_fmt.label().to_string(),
            };
            let _ = ready_tx.send(Ok(status));

            let mut resampler = LinearResampler::new(source_sr, out_sr, out_ch as usize);
            let mut decoded_fifo: Vec<f32> = Vec::with_capacity(buffer_frames as usize * out_ch as usize * 8);
            let mut fifo_read_idx: usize = 0;
            let mut decode_tmp: Vec<f32> = Vec::new();
            let mut pcm_bytes: Vec<u8> = Vec::with_capacity(buffer_frames as usize * frame_bytes);
            let mut eof = false;
            let mut paused = false;
            let mut frames_rendered: u64 = (start_sec.max(0.0) * out_sr as f64).round() as u64;
            let mut last_emit = Instant::now();
            let mut sample_buf: Option<SampleBuffer<f32>> = None;

            let _ = app.emit(
                "native-audio-progress",
                NativeProgressPayload {
                    position_ms: (frames_rendered * 1000) / out_sr as u64,
                    duration_ms,
                    is_playing: true,
                },
            );

            loop {
                if cancel.load(Ordering::Relaxed) {
                    break;
                }

                // Drain control commands
                while let Ok(msg) = cmd_rx.try_recv() {
                    match msg {
                        ControlMsg::Stop => {
                            cancel.store(true, Ordering::Relaxed);
                        }
                        ControlMsg::Pause => {
                            if !paused {
                                paused = true;
                                let _ = client.Stop();
                                let _ = app.emit(
                                    "native-audio-progress",
                                    NativeProgressPayload {
                                        position_ms: (frames_rendered * 1000) / out_sr as u64,
                                        duration_ms,
                                        is_playing: false,
                                    },
                                );
                            }
                        }
                        ControlMsg::Resume => {
                            if paused {
                                paused = false;
                                let _ = client.Start();
                                let _ = app.emit(
                                    "native-audio-progress",
                                    NativeProgressPayload {
                                        position_ms: (frames_rendered * 1000) / out_sr as u64,
                                        duration_ms,
                                        is_playing: true,
                                    },
                                );
                            }
                        }
                        ControlMsg::Seek(pos_ms) => {
                            let secs = pos_ms / 1000;
                            let frac = (pos_ms % 1000) as f64 / 1000.0;
                            let _ = format.seek(
                                SeekMode::Coarse,
                                SeekTo::Time {
                                    time: Time::new(secs, frac),
                                    track_id: Some(track_id),
                                },
                            );
                            decoder.reset();
                            resampler.reset();
                            decoded_fifo.clear();
                            fifo_read_idx = 0;
                            eof = false;
                            frames_rendered = (pos_ms * out_sr as u64) / 1000;
                            if !paused {
                                let _ = client.Stop();
                                let _ = client.Reset();
                                if let Ok(buf_ptr) = render_client.GetBuffer(buffer_frames) {
                                    std::ptr::write_bytes(
                                        buf_ptr,
                                        0,
                                        buffer_frames as usize * frame_bytes,
                                    );
                                    let _ = render_client.ReleaseBuffer(buffer_frames, 0);
                                }
                                let _ = client.Start();
                            } else {
                                let _ = client.Reset();
                            }
                            let _ = app.emit(
                                "native-audio-progress",
                                NativeProgressPayload {
                                    position_ms: pos_ms,
                                    duration_ms,
                                    is_playing: !paused,
                                },
                            );
                        }
                        ControlMsg::SetVolume(v) => {
                            volume = v;
                        }
                        ControlMsg::SetMuted(m) => {
                            muted = m;
                        }
                    }
                }

                if cancel.load(Ordering::Relaxed) {
                    break;
                }

                if paused {
                    thread::sleep(Duration::from_millis(20));
                    continue;
                }

                // Wait for DAC buffer-ready event
                let wait = WaitForSingleObject(event, 100);
                if wait != WAIT_OBJECT_0 {
                    continue;
                }

                let needed_samples = buffer_frames as usize * out_ch as usize;
                // Compact FIFO if read index grew large
                if fifo_read_idx > 0 && fifo_read_idx >= decoded_fifo.len() / 2 {
                    decoded_fifo.drain(0..fifo_read_idx);
                    fifo_read_idx = 0;
                }

                // Decode ahead until FIFO has at least one hardware period
                while !eof && (decoded_fifo.len() - fifo_read_idx) < needed_samples {
                    if cancel.load(Ordering::Relaxed) {
                        break;
                    }
                    let packet = match format.next_packet() {
                        Ok(p) => p,
                        Err(SymphoniaError::IoError(ref io_err))
                            if io_err.kind() == std::io::ErrorKind::UnexpectedEof =>
                        {
                            eof = true;
                            break;
                        }
                        Err(SymphoniaError::ResetRequired) => {
                            decoder.reset();
                            continue;
                        }
                        Err(_) => {
                            eof = true;
                            break;
                        }
                    };
                    if packet.track_id() != track_id {
                        continue;
                    }
                    let decoded = match decoder.decode(&packet) {
                        Ok(d) => d,
                        Err(SymphoniaError::DecodeError(_)) => continue,
                        Err(_) => {
                            eof = true;
                            break;
                        }
                    };
                    let spec = *decoded.spec();
                    let in_ch = spec.channels.count();
                    let frames = decoded.frames();
                    if frames == 0 || in_ch == 0 {
                        continue;
                    }
                    let sbuf = sample_buf.get_or_insert_with(|| {
                        SampleBuffer::<f32>::new(frames as u64, spec)
                    });
                    if sbuf.capacity() < frames * in_ch {
                        *sbuf = SampleBuffer::<f32>::new(frames as u64, spec);
                    }
                    sbuf.copy_interleaved_ref(decoded);
                    let interleaved = sbuf.samples();

                    decode_tmp.clear();
                    if in_ch == out_ch as usize {
                        decode_tmp.extend_from_slice(interleaved);
                    } else if out_ch == 2 && in_ch == 1 {
                        decode_tmp.reserve(frames * 2);
                        for &s in interleaved {
                            decode_tmp.push(s);
                            decode_tmp.push(s);
                        }
                    } else {
                        decode_tmp.reserve(frames * out_ch as usize);
                        for f in 0..frames {
                            for c in 0..out_ch as usize {
                                decode_tmp.push(interleaved[f * in_ch + c.min(in_ch - 1)]);
                            }
                        }
                    }

                    if out_sr == source_sr {
                        decoded_fifo.extend_from_slice(&decode_tmp);
                    } else {
                        resampler.process(&decode_tmp, &mut decoded_fifo);
                    }
                }

                let avail = decoded_fifo.len() - fifo_read_idx;
                let copy_samples = avail.min(needed_samples);
                let gain = if muted { 0.0 } else { volume };

                let mut render_slice: Vec<f32>;
                let slice_ref = if copy_samples == needed_samples {
                    &decoded_fifo[fifo_read_idx..fifo_read_idx + needed_samples]
                } else {
                    render_slice = vec![0.0; needed_samples];
                    if copy_samples > 0 {
                        render_slice[..copy_samples]
                            .copy_from_slice(&decoded_fifo[fifo_read_idx..fifo_read_idx + copy_samples]);
                    }
                    &render_slice
                };
                fifo_read_idx += copy_samples;

                pack_pcm_samples(slice_ref, pcm_fmt, gain, &mut pcm_bytes);

                match render_client.GetBuffer(buffer_frames) {
                    Ok(buf_ptr) => {
                        let byte_len = pcm_bytes.len().min(buffer_frames as usize * frame_bytes);
                        std::ptr::copy_nonoverlapping(pcm_bytes.as_ptr(), buf_ptr, byte_len);
                        if byte_len < buffer_frames as usize * frame_bytes {
                            std::ptr::write_bytes(
                                buf_ptr.add(byte_len),
                                0,
                                buffer_frames as usize * frame_bytes - byte_len,
                            );
                        }
                        let _ = render_client.ReleaseBuffer(buffer_frames, 0);
                    }
                    Err(e) => {
                        let _ = app.emit("native-audio-error", format!("WASAPI 写入缓冲失败: {e}"));
                        break;
                    }
                }

                frames_rendered += (copy_samples / out_ch as usize) as u64;
                if last_emit.elapsed() >= Duration::from_millis(120) {
                    last_emit = Instant::now();
                    let _ = app.emit(
                        "native-audio-progress",
                        NativeProgressPayload {
                            position_ms: (frames_rendered * 1000) / out_sr as u64,
                            duration_ms,
                            is_playing: true,
                        },
                    );
                }

                if eof && fifo_read_idx >= decoded_fifo.len() {
                    let _ = app.emit(
                        "native-audio-progress",
                        NativeProgressPayload {
                            position_ms: duration_ms.max((frames_rendered * 1000) / out_sr as u64),
                            duration_ms,
                            is_playing: false,
                        },
                    );
                    let _ = app.emit("native-audio-ended", ());
                    break;
                }
            }

            let _ = client.Stop();
            let _ = CloseHandle(event);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packs_pcm_losslessly_for_bit_perfect_targets() {
        let samples = [0.0f32, 1.0, -1.0];
        let mut out = Vec::new();

        pack_pcm_samples(&samples, PcmSampleFormat::I16, 1.0, &mut out);
        assert_eq!(out.len(), 6);
        assert_eq!(i16::from_le_bytes([out[0], out[1]]), 0);
        assert_eq!(i16::from_le_bytes([out[2], out[3]]), 32767);
        assert_eq!(i16::from_le_bytes([out[4], out[5]]), -32767);

        pack_pcm_samples(&samples, PcmSampleFormat::I24In32, 1.0, &mut out);
        assert_eq!(out.len(), 12);
        // Low 8 bits are strictly zero padding in 24-in-32 container
        assert_eq!(out[4], 0);
        assert_eq!(i32::from_le_bytes([out[4], out[5], out[6], out[7]]) >> 8, 8_388_607);
        assert_eq!(i32::from_le_bytes([out[8], out[9], out[10], out[11]]) >> 8, -8_388_607);

        pack_pcm_samples(&samples, PcmSampleFormat::I24Packed, 1.0, &mut out);
        assert_eq!(out.len(), 9);

        pack_pcm_samples(&samples, PcmSampleFormat::I32, 0.5, &mut out);
        assert_eq!(out.len(), 12);
        let half = i32::from_le_bytes([out[4], out[5], out[6], out[7]]);
        assert!((half as f64 / 2_147_483_647.0 - 0.5).abs() < 1e-6);
    }

    #[test]
    fn linear_resampler_scales_frame_count_and_preserves_dc() {
        let mut rs = LinearResampler::new(44100, 88200, 2);
        let input = vec![0.25f32; 200]; // 100 stereo frames
        let mut out = Vec::new();
        rs.process(&input, &mut out);
        // 100 frames at 2x rate => ~200 stereo frames (400 samples)
        assert!(out.len() >= 398 && out.len() <= 402);
        for &v in &out {
            assert!((v - 0.25).abs() < 1e-5);
        }
    }
}
