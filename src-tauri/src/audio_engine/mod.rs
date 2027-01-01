pub mod clap_engine;
pub mod decoder;
pub mod dsp;
pub mod melo_ml;
pub mod mixer;
pub mod source;
pub mod wasapi_out;

use decoder::{
    extract_waveform_peaks, open_symphonia, open_symphonia_cancellable, AudioDeckDecoder,
    OpenedMedia,
};
use dsp::{DspChain, DspConfig, WsolaStretcher};
use mixer::{AbLoopRange, CrossfadeState, TransitionPlan};
use serde::Serialize;
use source::AudioSourceSpec;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use wasapi_out::EngineOutputMode;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioEngineStatus {
    pub active: bool,
    pub output_mode: EngineOutputMode,
    pub requested_mode: EngineOutputMode,
    pub device_name: String,
    pub sample_rate_hz: u32,
    pub source_sample_rate_hz: u32,
    pub bit_depth: u16,
    pub channels: u16,
    pub bit_perfect: bool,
    pub dsp_active: bool,
    pub format_label: String,
    pub decoder_label: String,
    pub fallback_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioClockEvent {
    pub track_id: String,
    pub position_ms: u64,
    pub duration_ms: u64,
    pub is_playing: bool,
    pub playback_rate: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackAdvancedEvent {
    pub track_id: String,
    pub duration_ms: u64,
}

enum EngineCmd {
    Load {
        spec: AudioSourceSpec,
        opened: Option<OpenedMedia>,
        ready_deck: Option<AudioDeckDecoder>,
        device_id: Option<String>,
        mode: EngineOutputMode,
        start_ms: u64,
        transition: Option<TransitionPlan>,
        reply: mpsc::SyncSender<Result<AudioEngineStatus, String>>,
    },
    PreloadNext {
        spec: AudioSourceSpec,
    },
    Pause,
    Resume,
    Seek(u64),
    SetVolume(f32),
    SetMuted(bool),
    SetDsp(DspConfig),
    SetPlaybackRate {
        rate: f32,
        preserve_pitch: bool,
    },
    SetAbLoop(Option<AbLoopRange>),
    SetSpectrumEnabled(bool),
    SetOutput {
        device_id: Option<String>,
        mode: EngineOutputMode,
        reply: mpsc::SyncSender<Result<Option<AudioEngineStatus>, String>>,
    },
    Stop,
}

struct EngineHandle {
    tx: mpsc::Sender<EngineCmd>,
    cancel: Arc<AtomicBool>,
    join: Option<thread::JoinHandle<()>>,
}

impl EngineHandle {
    fn shutdown(mut self) {
        self.cancel.store(true, Ordering::Relaxed);
        let _ = self.tx.send(EngineCmd::Stop);
        if let Some(h) = self.join.take() {
            let _ = h.join();
        }
    }
}

#[derive(Default)]
pub struct AudioEngineController {
    handle: Mutex<Option<EngineHandle>>,
    cached_dsp: Mutex<DspConfig>,
    cached_device: Mutex<Option<String>>,
    cached_mode: Mutex<Option<EngineOutputMode>>,
    cached_output_format: Mutex<Option<(u32, u16)>>,
    load_seq: AtomicU64,
    active_load_cancel: Mutex<Option<Arc<AtomicBool>>>,
    preloaded_track_id: Mutex<Option<String>>,
}

static GLOBAL_ENGINE: OnceLock<AudioEngineController> = OnceLock::new();

pub fn controller() -> &'static AudioEngineController {
    GLOBAL_ENGINE.get_or_init(AudioEngineController::default)
}

pub fn stop_global() {
    controller().stop();
}

impl AudioEngineController {
    fn ensure_thread(&self, app: &AppHandle) -> Result<mpsc::Sender<EngineCmd>, String> {
        let mut guard = self.handle.lock().map_err(|_| "音频引擎锁损坏".to_string())?;
        if let Some(ref h) = *guard {
            if !h.cancel.load(Ordering::Relaxed) {
                return Ok(h.tx.clone());
            }
        }
        if let Some(old) = guard.take() {
            old.shutdown();
        }

        let (tx, rx) = mpsc::channel::<EngineCmd>();
        let cancel = Arc::new(AtomicBool::new(false));
        let cancel_bg = Arc::clone(&cancel);
        let app_bg = app.clone();
        let initial_dsp = self
            .cached_dsp
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let initial_dev = self
            .cached_device
            .lock()
            .map(|g| g.clone())
            .unwrap_or(None);
        let initial_mode = self
            .cached_mode
            .lock()
            .map(|g| g.unwrap_or(EngineOutputMode::Shared))
            .unwrap_or(EngineOutputMode::Shared);

        let default_dev_id = Arc::new(Mutex::new(
            wasapi_out::WasapiOutput::current_default_device_id().unwrap_or_default(),
        ));
        let default_dev_watch = Arc::clone(&default_dev_id);
        let cancel_watch = Arc::clone(&cancel);
        let _ = thread::Builder::new()
            .name("melo-dev-watch".to_string())
            .spawn(move || {
                while !cancel_watch.load(Ordering::Relaxed) {
                    thread::sleep(Duration::from_millis(1500));
                    if cancel_watch.load(Ordering::Relaxed) {
                        break;
                    }
                    if let Some(id) = wasapi_out::WasapiOutput::current_default_device_id() {
                        if let Ok(mut g) = default_dev_watch.lock() {
                            if *g != id {
                                *g = id;
                            }
                        }
                    }
                }
            });

        let join = thread::Builder::new()
            .name("melo-audio-engine".to_string())
            .spawn(move || {
                run_engine_loop(
                    app_bg,
                    rx,
                    cancel_bg,
                    initial_dsp,
                    initial_dev,
                    initial_mode,
                    default_dev_id,
                );
            })
            .map_err(|e| format!("无法启动原生音频渲染线程: {e}"))?;

        *guard = Some(EngineHandle {
            tx: tx.clone(),
            cancel,
            join: Some(join),
        });
        Ok(tx)
    }

    pub fn play(
        &self,
        app: &AppHandle,
        spec: AudioSourceSpec,
        device_id: Option<String>,
        mode: EngineOutputMode,
        start_ms: u64,
        transition: Option<TransitionPlan>,
    ) -> Result<AudioEngineStatus, String> {
        let my_seq = self.load_seq.fetch_add(1, Ordering::SeqCst) + 1;
        let cancel = Arc::new(AtomicBool::new(false));
        if let Ok(mut g) = self.active_load_cancel.lock() {
            if let Some(prev) = g.replace(Arc::clone(&cancel)) {
                prev.store(true, Ordering::SeqCst);
            }
        }

        if let Ok(mut g) = self.cached_device.lock() {
            *g = device_id.clone();
        }
        if let Ok(mut g) = self.cached_mode.lock() {
            *g = Some(mode);
        }
        let tx = self.ensure_thread(app)?;

        // Reuse already-preloaded gapless deck directly when track_id matches.
        let matches_preloaded = self
            .preloaded_track_id
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .map(|id| id == spec.track_id)
            .unwrap_or(false);

        let (opened, ready_deck) = if matches_preloaded {
            (None, None)
        } else {
            let media = open_symphonia_cancellable(&spec, Some(Arc::clone(&cancel)))?;
            if self.load_seq.load(Ordering::SeqCst) != my_seq || cancel.load(Ordering::Relaxed) {
                return Err("已切换至新曲目".to_string());
            }
            // Build and warm up decoder OFF the real-time audio render thread so active playback
            // & crossfade transitions never stall WASAPI (prevents stutter & catch-up speedups).
            let cached_fmt = self.cached_output_format.lock().ok().and_then(|g| *g);
            if let Some((out_sr, out_ch)) = cached_fmt {
                if mode == EngineOutputMode::Shared {
                    match AudioDeckDecoder::from_opened(
                        media,
                        spec.track_id.clone(),
                        out_sr,
                        out_ch,
                        spec.cue_start_ms,
                        spec.cue_end_ms,
                        start_ms,
                    ) {
                        Ok(mut deck) => {
                            deck.warmup_frames((out_sr as usize / 8).max(2048));
                            if self.load_seq.load(Ordering::SeqCst) != my_seq
                                || cancel.load(Ordering::Relaxed)
                            {
                                return Err("已切换至新曲目".to_string());
                            }
                            (None, Some(deck))
                        }
                        Err(e) => return Err(e),
                    }
                } else {
                    (Some(media), None)
                }
            } else {
                (Some(media), None)
            }
        };

        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        tx.send(EngineCmd::Load {
            spec,
            opened,
            ready_deck,
            device_id,
            mode,
            start_ms,
            transition,
            reply: reply_tx,
        })
        .map_err(|_| "音频渲染线程已退出".to_string())?;
        reply_rx
            .recv_timeout(Duration::from_secs(18))
            .map_err(|_| "原生音频加载超时".to_string())?
    }

    pub fn preload_next(&self, spec: AudioSourceSpec) {
        if let Ok(g) = self.handle.lock() {
            if let Some(ref h) = *g {
                let _ = h.tx.send(EngineCmd::PreloadNext { spec });
            }
        }
    }

    pub fn pause(&self) {
        if let Ok(g) = self.handle.lock() {
            if let Some(ref h) = *g {
                let _ = h.tx.send(EngineCmd::Pause);
            }
        }
    }

    pub fn resume(&self) {
        if let Ok(g) = self.handle.lock() {
            if let Some(ref h) = *g {
                let _ = h.tx.send(EngineCmd::Resume);
            }
        }
    }

    pub fn seek(&self, pos_ms: u64) {
        if let Ok(g) = self.handle.lock() {
            if let Some(ref h) = *g {
                let _ = h.tx.send(EngineCmd::Seek(pos_ms));
            }
        }
    }

    pub fn set_volume(&self, volume: f32) {
        let clamped = volume.clamp(0.0, 1.0);
        if let Ok(mut g) = self.cached_dsp.lock() {
            g.volume = clamped;
        }
        if let Ok(g) = self.handle.lock() {
            if let Some(ref h) = *g {
                let _ = h.tx.send(EngineCmd::SetVolume(clamped));
            }
        }
    }

    pub fn set_muted(&self, muted: bool) {
        if let Ok(mut g) = self.cached_dsp.lock() {
            g.muted = muted;
        }
        if let Ok(g) = self.handle.lock() {
            if let Some(ref h) = *g {
                let _ = h.tx.send(EngineCmd::SetMuted(muted));
            }
        }
    }

    pub fn set_dsp(&self, cfg: DspConfig) {
        if let Ok(mut g) = self.cached_dsp.lock() {
            *g = cfg.clone();
        }
        if let Ok(g) = self.handle.lock() {
            if let Some(ref h) = *g {
                let _ = h.tx.send(EngineCmd::SetDsp(cfg));
            }
        }
    }

    pub fn set_playback_rate(&self, rate: f32, preserve_pitch: bool) {
        let clamped = rate.clamp(0.5, 2.0);
        if let Ok(mut g) = self.cached_dsp.lock() {
            g.playback_rate = clamped;
            g.preserve_pitch = preserve_pitch;
        }
        if let Ok(g) = self.handle.lock() {
            if let Some(ref h) = *g {
                let _ = h.tx.send(EngineCmd::SetPlaybackRate {
                    rate: clamped,
                    preserve_pitch,
                });
            }
        }
    }

    pub fn set_ab_loop(&self, loop_range: Option<AbLoopRange>) {
        if let Ok(g) = self.handle.lock() {
            if let Some(ref h) = *g {
                let _ = h.tx.send(EngineCmd::SetAbLoop(loop_range));
            }
        }
    }

    pub fn set_spectrum_enabled(&self, enabled: bool) {
        if let Ok(mut g) = self.cached_dsp.lock() {
            g.spectrum_enabled = enabled;
        }
        if let Ok(g) = self.handle.lock() {
            if let Some(ref h) = *g {
                let _ = h.tx.send(EngineCmd::SetSpectrumEnabled(enabled));
            }
        }
    }

    pub fn set_output(
        &self,
        device_id: Option<String>,
        mode: EngineOutputMode,
    ) -> Result<Option<AudioEngineStatus>, String> {
        if let Ok(mut g) = self.cached_device.lock() {
            *g = device_id.clone();
        }
        if let Ok(mut g) = self.cached_mode.lock() {
            *g = Some(mode);
        }
        let guard = self.handle.lock().map_err(|_| "音频引擎锁损坏".to_string())?;
        let Some(ref h) = *guard else {
            return Ok(None);
        };
        if h.cancel.load(Ordering::Relaxed) {
            return Ok(None);
        }
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        h.tx.send(EngineCmd::SetOutput {
            device_id,
            mode,
            reply: reply_tx,
        })
        .map_err(|_| "音频渲染线程已退出".to_string())?;
        drop(guard);
        reply_rx
            .recv_timeout(Duration::from_secs(10))
            .map_err(|_| "切换输出设备超时".to_string())?
    }

    pub fn extract_waveform(
        &self,
        spec: AudioSourceSpec,
        bins: usize,
    ) -> Result<Vec<f32>, String> {
        extract_waveform_peaks(&spec, bins)
    }

    pub fn stop(&self) {
        let prev = self.handle.lock().ok().and_then(|mut g| g.take());
        if let Some(h) = prev {
            h.shutdown();
        }
    }
}

fn build_status(
    active: bool,
    requested_mode: EngineOutputMode,
    source_sr: u32,
    decoder_label: &str,
    dsp_cfg: &DspConfig,
    out_info: &wasapi_out::OutputNegotiated,
) -> AudioEngineStatus {
    let exact_sr = source_sr == out_info.sample_rate_hz;
    let bit_perfect = active
        && out_info.actual_mode == EngineOutputMode::Exclusive
        && exact_sr
        && dsp_cfg.is_bit_perfect_bypass();
    AudioEngineStatus {
        active,
        output_mode: out_info.actual_mode,
        requested_mode,
        device_name: out_info.device_name.clone(),
        sample_rate_hz: out_info.sample_rate_hz,
        source_sample_rate_hz: source_sr,
        bit_depth: out_info.format.valid_bits(),
        channels: out_info.channels,
        bit_perfect,
        dsp_active: dsp_cfg.has_audible_dsp() || !exact_sr,
        format_label: out_info.format.label().to_string(),
        decoder_label: decoder_label.to_string(),
        fallback_reason: out_info.fallback_reason.clone(),
    }
}

#[cfg(not(target_os = "windows"))]
fn run_engine_loop(
    _app: AppHandle,
    _rx: mpsc::Receiver<EngineCmd>,
    cancel: Arc<AtomicBool>,
    _dsp_cfg: DspConfig,
    _device_id: Option<String>,
    _requested_mode: EngineOutputMode,
    _watched_default_dev_id: Arc<Mutex<String>>,
) {
    cancel.store(true, Ordering::Relaxed);
}

#[cfg(target_os = "windows")]
fn run_engine_loop(
    app: AppHandle,
    rx: mpsc::Receiver<EngineCmd>,
    cancel: Arc<AtomicBool>,
    mut dsp_cfg: DspConfig,
    mut device_id: Option<String>,
    mut requested_mode: EngineOutputMode,
    watched_default_dev_id: Arc<Mutex<String>>,
) {
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
    use windows::Win32::System::Threading::{
        GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_TIME_CRITICAL,
    };

    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL);
    }

    let mut output: Option<wasapi_out::WasapiOutput> = None;
    let mut active_deck: Option<AudioDeckDecoder> = None;
    let mut active_spec: Option<AudioSourceSpec> = None;
    let mut outgoing_deck: Option<AudioDeckDecoder> = None;
    let mut crossfade: Option<CrossfadeState> = None;
    let mut preloaded: Option<(AudioDeckDecoder, AudioSourceSpec)> = None;
    let mut preload_rx: Option<mpsc::Receiver<Result<(AudioDeckDecoder, AudioSourceSpec), String>>> =
        None;
    let mut dsp: Option<DspChain> = None;
    let mut stretcher: Option<WsolaStretcher> = None;
    let mut ab_loop: Option<AbLoopRange> = None;
    let mut paused = false;

    let mut buf_a: Vec<f32> = Vec::with_capacity(8192);
    let mut buf_b: Vec<f32> = Vec::with_capacity(8192);
    let mut mix_buf: Vec<f32> = Vec::with_capacity(8192);
    let mut stretch_fifo: Vec<f32> = Vec::with_capacity(16384);
    let mut fade_in_frames_total: usize = 0;
    let mut fade_in_frames_done: usize = 0;

    let mut last_clock_emit = Instant::now();
    let mut last_spectrum_emit = Instant::now();
    let mut last_default_dev_check = Instant::now();
    let mut last_reopen_fail = Instant::now() - Duration::from_secs(10);

    let is_following_default = |dev: &Option<String>| -> bool {
        dev.as_deref()
            .map(str::trim)
            .map(|s| s.is_empty() || s.eq_ignore_ascii_case("default"))
            .unwrap_or(true)
    };

    let emit_clock = |app: &AppHandle, deck: &AudioDeckDecoder, playing: bool, rate: f32| {
        let _ = app.emit(
            "audio-engine-clock",
            AudioClockEvent {
                track_id: deck.track_id_label.clone(),
                position_ms: deck.position_ms(),
                duration_ms: deck.duration_ms,
                is_playing: playing,
                playback_rate: rate,
            },
        );
    };

    while !cancel.load(Ordering::Relaxed) {
        // Check completed background preload
        if let Some(ref prx) = preload_rx {
            if let Ok(res) = prx.try_recv() {
                preload_rx = None;
                if let Ok(pair) = res {
                    if let Ok(mut g) = controller().preloaded_track_id.lock() {
                        *g = Some(pair.1.track_id.clone());
                    }
                    preloaded = Some(pair);
                }
            }
        }

        // Drain pending commands without blocking while playing
        let next_cmd = if active_deck.is_some() && !paused {
            rx.try_recv().ok()
        } else {
            rx.recv_timeout(Duration::from_millis(40)).ok()
        };

        if let Some(cmd) = next_cmd {
            match cmd {
                EngineCmd::Stop => {
                    cancel.store(true, Ordering::Relaxed);
                    break;
                }
                EngineCmd::Pause => {
                    if !paused {
                        paused = true;
                        if let Some(ref o) = output {
                            o.stop();
                        }
                        if let Some(ref d) = active_deck {
                            emit_clock(&app, d, false, dsp_cfg.playback_rate);
                        }
                    }
                }
                EngineCmd::Resume => {
                    if paused {
                        paused = false;
                        // Force immediate default-device check on resume in case Windows output changed while paused
                        last_default_dev_check = Instant::now() - Duration::from_secs(2);
                        if let Some(ref o) = output {
                            let _ = o.start();
                        }
                        if let Some(ref d) = active_deck {
                            emit_clock(&app, d, true, dsp_cfg.playback_rate);
                        }
                    }
                }
                EngineCmd::Seek(pos_ms) => {
                    if let Some(ref mut d) = active_deck {
                        d.seek_ms(pos_ms);
                        stretch_fifo.clear();
                        if let Some(ref mut st) = stretcher {
                            st.reset();
                        }
                        if let Some(ref o) = output {
                            fade_in_frames_total = (o.info.sample_rate_hz as usize * 8) / 1000;
                            fade_in_frames_done = 0;
                            if !paused {
                                o.stop();
                                o.reset();
                                o.prime_silence();
                                let _ = o.start();
                            } else {
                                o.reset();
                            }
                        }
                        emit_clock(&app, d, !paused, dsp_cfg.playback_rate);
                    }
                }
                EngineCmd::SetVolume(v) => {
                    dsp_cfg.volume = v;
                    if let Some(ref mut ch) = dsp {
                        ch.update_config(dsp_cfg.clone());
                    }
                    if let (Some(ref o), Some(ref d)) = (&output, &active_deck) {
                        let _ = app.emit(
                            "audio-engine-status",
                            build_status(
                                true,
                                requested_mode,
                                d.source_sr,
                                &d.decoder_label,
                                &dsp_cfg,
                                &o.info,
                            ),
                        );
                    }
                }
                EngineCmd::SetMuted(m) => {
                    dsp_cfg.muted = m;
                    if let Some(ref mut ch) = dsp {
                        ch.update_config(dsp_cfg.clone());
                    }
                    if let (Some(ref o), Some(ref d)) = (&output, &active_deck) {
                        let _ = app.emit(
                            "audio-engine-status",
                            build_status(
                                true,
                                requested_mode,
                                d.source_sr,
                                &d.decoder_label,
                                &dsp_cfg,
                                &o.info,
                            ),
                        );
                    }
                }
                EngineCmd::SetDsp(mut cfg) => {
                    if !cfg.playback_rate.is_finite() || cfg.playback_rate < 0.5 || cfg.playback_rate > 2.0 {
                        cfg.playback_rate = 1.0;
                    }
                    dsp_cfg = cfg;
                    if (dsp_cfg.playback_rate - 1.0).abs() < 0.005 {
                        stretch_fifo.clear();
                        if let Some(ref mut st) = stretcher {
                            st.reset();
                        }
                    }
                    if let Some(ref mut ch) = dsp {
                        ch.update_config(dsp_cfg.clone());
                    }
                    if let (Some(ref o), Some(ref d)) = (&output, &active_deck) {
                        let _ = app.emit(
                            "audio-engine-status",
                            build_status(
                                true,
                                requested_mode,
                                d.source_sr,
                                &d.decoder_label,
                                &dsp_cfg,
                                &o.info,
                            ),
                        );
                    }
                }
                EngineCmd::SetPlaybackRate {
                    rate,
                    preserve_pitch,
                } => {
                    dsp_cfg.playback_rate = rate;
                    dsp_cfg.preserve_pitch = preserve_pitch;
                    if let Some(ref mut ch) = dsp {
                        ch.update_config(dsp_cfg.clone());
                    }
                    if (rate - 1.0).abs() < 0.005 {
                        stretch_fifo.clear();
                        if let Some(ref mut st) = stretcher {
                            st.reset();
                        }
                    }
                    if let (Some(ref o), Some(ref d)) = (&output, &active_deck) {
                        let _ = app.emit(
                            "audio-engine-status",
                            build_status(
                                true,
                                requested_mode,
                                d.source_sr,
                                &d.decoder_label,
                                &dsp_cfg,
                                &o.info,
                            ),
                        );
                    }
                }
                EngineCmd::SetAbLoop(lr) => {
                    ab_loop = lr;
                }
                EngineCmd::SetSpectrumEnabled(en) => {
                    dsp_cfg.spectrum_enabled = en;
                    if let Some(ref mut ch) = dsp {
                        ch.update_config(dsp_cfg.clone());
                    }
                }
                EngineCmd::PreloadNext { spec } => {
                    if let Some(ref o) = output {
                        let out_sr = o.info.sample_rate_hz;
                        let out_ch = o.info.channels;
                        let (ptx, prx) = mpsc::sync_channel(1);
                        preload_rx = Some(prx);
                        let _ = thread::Builder::new()
                            .name("melo-eng-preload".to_string())
                            .spawn(move || {
                                let res = open_symphonia(&spec).and_then(|opened| {
                                    let deck = AudioDeckDecoder::from_opened(
                                        opened,
                                        spec.track_id.clone(),
                                        out_sr,
                                        out_ch,
                                        spec.cue_start_ms,
                                        spec.cue_end_ms,
                                        0,
                                    )?;
                                    Ok((deck, spec))
                                });
                                let _ = ptx.send(res);
                            });
                    }
                }
                EngineCmd::SetOutput {
                    device_id: new_dev,
                    mode: new_mode,
                    reply,
                } => {
                    device_id = new_dev;
                    requested_mode = new_mode;
                    if let (Some(ref d), Some(ref sp)) = (&active_deck, &active_spec) {
                        let cur_ms = d.position_ms();
                        let sr = d.source_sr;
                        let ch = d.out_ch;
                        let bits = d.source_bits;
                        let was_paused = paused;
                        drop(output.take());
                        match wasapi_out::WasapiOutput::open(
                            device_id.as_deref(),
                            requested_mode,
                            sr,
                            ch,
                            bits,
                        ) {
                            Ok(new_out) => {
                                let out_sr = new_out.info.sample_rate_hz;
                                let out_ch = new_out.info.channels;
                                if let Ok(opened) = open_symphonia(sp) {
                                    if let Ok(rebuilt) = AudioDeckDecoder::from_opened(
                                        opened,
                                        sp.track_id.clone(),
                                        out_sr,
                                        out_ch,
                                        sp.cue_start_ms,
                                        sp.cue_end_ms,
                                        cur_ms,
                                    ) {
                                        active_deck = Some(rebuilt);
                                    }
                                }
                                dsp = Some(DspChain::new(out_sr, out_ch as usize, dsp_cfg.clone()));
                                stretcher = Some(WsolaStretcher::new(out_sr, out_ch as usize));
                                stretch_fifo.clear();
                                new_out.prime_silence();
                                if !was_paused {
                                    let _ = new_out.start();
                                }
                                let status = build_status(
                                    true,
                                    requested_mode,
                                    sr,
                                    active_deck
                                        .as_ref()
                                        .map(|d| d.decoder_label.as_str())
                                        .unwrap_or("Symphonia 原生解码"),
                                    &dsp_cfg,
                                    &new_out.info,
                                );
                                let _ = app.emit("audio-engine-status", status.clone());
                                output = Some(new_out);
                                let _ = reply.send(Ok(Some(status)));
                            }
                            Err(e) => {
                                let _ = reply.send(Err(e));
                            }
                        }
                    } else {
                        let _ = reply.send(Ok(None));
                    }
                }
                EngineCmd::Load {
                    spec,
                    opened: preopened,
                    ready_deck: prebuilt_deck,
                    device_id: new_dev,
                    mode: new_mode,
                    start_ms,
                    transition,
                    reply,
                } => {
                    let device_changed = device_id != new_dev;
                    device_id = new_dev;
                    requested_mode = new_mode;
                    dsp_cfg.track_replay_gain_db = spec.replay_gain_db;
                    if let Some(ref mut ch) = dsp {
                        ch.update_config(dsp_cfg.clone());
                    }
                    ab_loop = None;
                    stretch_fifo.clear();
                    if let Some(ref mut st) = stretcher {
                        st.reset();
                    }

                    // Reuse preloaded deck only when caller didn't pre-open and track_id matches
                    let reused_preloaded =
                        if device_changed || preopened.is_some() || prebuilt_deck.is_some() {
                            if device_changed {
                                preloaded = None;
                                if let Ok(mut g) = controller().preloaded_track_id.lock() {
                                    *g = None;
                                }
                            }
                            None
                        } else if let Some((pd, pspec)) = preloaded.take() {
                            if let Ok(mut g) = controller().preloaded_track_id.lock() {
                                *g = None;
                            }
                            if pspec.track_id == spec.track_id {
                                Some((pd, pspec))
                            } else {
                                None
                            }
                        } else {
                            None
                        };

                    let opened_res = if let Some(deck) = prebuilt_deck {
                        Ok((None, Some((deck, spec.clone()))))
                    } else if let Some((mut pd, pspec)) = reused_preloaded {
                        if start_ms > 200 {
                            pd.seek_ms(start_ms);
                        }
                        Ok((None, Some((pd, pspec))))
                    } else if let Some(media) = preopened {
                        Ok((Some(media), None))
                    } else {
                        open_symphonia(&spec).map(|o| (Some(o), None))
                    };

                    match opened_res {
                        Ok((maybe_opened, maybe_ready)) => {
                            let (source_sr, source_ch, source_bits) =
                                if let Some(ref o) = maybe_opened {
                                    (o.source_sr, o.source_ch, o.source_bits)
                                } else {
                                    let pd = &maybe_ready.as_ref().unwrap().0;
                                    (pd.source_sr, pd.out_ch, pd.source_bits)
                                };

                            let default_dev_drifted = is_following_default(&device_id)
                                && output.as_ref().is_some_and(|o| {
                                    watched_default_dev_id
                                        .try_lock()
                                        .ok()
                                        .is_some_and(|cur_id| {
                                            !cur_id.is_empty() && *cur_id != o.info.device_id
                                        })
                                });

                            let need_reopen = device_changed
                                || default_dev_drifted
                                || match &output {
                                    None => true,
                                    Some(o) => {
                                        o.info.actual_mode != requested_mode
                                            || (requested_mode == EngineOutputMode::Exclusive
                                                && o.info.sample_rate_hz != source_sr)
                                    }
                                };

                            if need_reopen {
                                preloaded = None;
                                if let Ok(mut g) = controller().preloaded_track_id.lock() {
                                    *g = None;
                                }
                                outgoing_deck = None;
                                crossfade = None;
                                drop(output.take());
                                match wasapi_out::WasapiOutput::open(
                                    device_id.as_deref(),
                                    requested_mode,
                                    source_sr,
                                    source_ch,
                                    source_bits,
                                ) {
                                    Ok(new_out) => {
                                        let out_sr = new_out.info.sample_rate_hz;
                                        let out_ch = new_out.info.channels;
                                        if let Ok(mut g) = controller().cached_output_format.lock()
                                        {
                                            *g = Some((out_sr, out_ch));
                                        }
                                        dsp = Some(DspChain::new(
                                            out_sr,
                                            out_ch as usize,
                                            dsp_cfg.clone(),
                                        ));
                                        stretcher =
                                            Some(WsolaStretcher::new(out_sr, out_ch as usize));
                                        // Delay prime_silence + start() until decoder is built & warmed up
                                        output = Some(new_out);
                                    }
                                    Err(e) => {
                                        let _ = reply.send(Err(e));
                                        continue;
                                    }
                                }
                            }

                            let out_ref = output.as_ref().unwrap();
                            let out_sr = out_ref.info.sample_rate_hz;
                            let out_ch = out_ref.info.channels;

                            let new_deck_res = if let Some((pd, _)) = maybe_ready {
                                if pd.out_sr == out_sr && pd.out_ch == out_ch {
                                    Ok((pd, true))
                                } else {
                                    open_symphonia(&spec).and_then(|o| {
                                        AudioDeckDecoder::from_opened(
                                            o,
                                            spec.track_id.clone(),
                                            out_sr,
                                            out_ch,
                                            spec.cue_start_ms,
                                            spec.cue_end_ms,
                                            start_ms,
                                        )
                                        .map(|d| (d, false))
                                    })
                                }
                            } else {
                                AudioDeckDecoder::from_opened(
                                    maybe_opened.unwrap(),
                                    spec.track_id.clone(),
                                    out_sr,
                                    out_ch,
                                    spec.cue_start_ms,
                                    spec.cue_end_ms,
                                    start_ms,
                                )
                                .map(|d| (d, false))
                            };

                            match new_deck_res {
                                Ok((mut new_deck, already_warmed)) => {
                                    // Only warm up inside render thread if not already warmed off-thread
                                    if !already_warmed {
                                        new_deck.warmup_frames((out_sr as usize / 8).max(2048));
                                    }

                                    if need_reopen {
                                        out_ref.prime_silence();
                                        let _ = out_ref.start();
                                    } else if transition.is_none() {
                                        out_ref.stop();
                                        out_ref.reset();
                                        out_ref.prime_silence();
                                        let _ = out_ref.start();
                                    } else if paused {
                                        let _ = out_ref.start();
                                    }

                                    if let Some(plan) = transition {
                                        if let Some(prev) = active_deck.take() {
                                            outgoing_deck = Some(prev);
                                            crossfade = Some(CrossfadeState::new(plan, out_sr));
                                        }
                                        fade_in_frames_total = 0;
                                        fade_in_frames_done = 0;
                                    } else {
                                        outgoing_deck = None;
                                        crossfade = None;
                                        fade_in_frames_total = (out_sr as usize * 8) / 1000;
                                        fade_in_frames_done = 0;
                                    }
                                    paused = false;
                                    let status = build_status(
                                        true,
                                        requested_mode,
                                        new_deck.source_sr,
                                        &new_deck.decoder_label,
                                        &dsp_cfg,
                                        &out_ref.info,
                                    );
                                    emit_clock(&app, &new_deck, true, dsp_cfg.playback_rate);
                                    let _ = app.emit("audio-engine-status", status.clone());
                                    active_deck = Some(new_deck);
                                    active_spec = Some(spec);
                                    last_clock_emit = Instant::now();
                                    let _ = reply.send(Ok(status));
                                }
                                Err(e) => {
                                    let _ = reply.send(Err(e));
                                }
                            }
                        }
                        Err(e) => {
                            let _ = reply.send(Err(e));
                        }
                    }
                }
            }
        }

        if cancel.load(Ordering::Relaxed) {
            break;
        }

        // Automatically follow Windows default playback device changes when using "default" output
        // (reads cached device ID from background watcher thread; zero COM/RPC calls on audio thread)
        if is_following_default(&device_id)
            && last_default_dev_check.elapsed() >= Duration::from_millis(500)
            && last_reopen_fail.elapsed() >= Duration::from_millis(1500)
        {
            last_default_dev_check = Instant::now();
            let drifted = output.as_ref().is_some_and(|o| {
                watched_default_dev_id
                    .try_lock()
                    .ok()
                    .is_some_and(|cur_id| !cur_id.is_empty() && *cur_id != o.info.device_id)
            });
            if drifted {
                if let (Some(ref d), Some(ref sp)) = (&active_deck, &active_spec) {
                    let prev_sr = output.as_ref().map(|o| o.info.sample_rate_hz).unwrap_or(0);
                    let prev_ch = output.as_ref().map(|o| o.info.channels).unwrap_or(0);
                    let cur_ms = d.position_ms();
                    let sr = d.source_sr;
                    let ch = d.out_ch;
                    let bits = d.source_bits;
                    let was_paused = paused;
                    drop(output.take());
                    match wasapi_out::WasapiOutput::open(None, requested_mode, sr, ch, bits) {
                        Ok(new_out) => {
                            let out_sr = new_out.info.sample_rate_hz;
                            let out_ch = new_out.info.channels;
                            if let Ok(mut g) = controller().cached_output_format.lock() {
                                *g = Some((out_sr, out_ch));
                            }
                            if out_sr != prev_sr || out_ch != prev_ch {
                                preloaded = None;
                                if let Ok(mut g) = controller().preloaded_track_id.lock() {
                                    *g = None;
                                }
                                outgoing_deck = None;
                                crossfade = None;
                                if let Ok(opened) = open_symphonia(sp) {
                                    if let Ok(rebuilt) = AudioDeckDecoder::from_opened(
                                        opened,
                                        sp.track_id.clone(),
                                        out_sr,
                                        out_ch,
                                        sp.cue_start_ms,
                                        sp.cue_end_ms,
                                        cur_ms,
                                    ) {
                                        active_deck = Some(rebuilt);
                                    }
                                }
                                dsp = Some(DspChain::new(out_sr, out_ch as usize, dsp_cfg.clone()));
                                stretcher = Some(WsolaStretcher::new(out_sr, out_ch as usize));
                                stretch_fifo.clear();
                            }
                            fade_in_frames_total = ((out_sr as usize) * 8 / 1000).max(64);
                            fade_in_frames_done = 0;
                            new_out.prime_silence();
                            if !was_paused {
                                let _ = new_out.start();
                            }
                            let status = build_status(
                                true,
                                requested_mode,
                                sr,
                                active_deck
                                    .as_ref()
                                    .map(|dk| dk.decoder_label.as_str())
                                    .unwrap_or("Symphonia 原生解码"),
                                &dsp_cfg,
                                &new_out.info,
                            );
                            let _ = app.emit("audio-engine-status", status);
                            output = Some(new_out);
                        }
                        Err(_) => {
                            last_reopen_fail = Instant::now();
                        }
                    }
                } else {
                    // Idle with stale output handle: drop so next track opens on the new default device
                    drop(output.take());
                }
            }
        }

        if paused || active_deck.is_none() || output.is_none() {
            continue;
        }

        let mut need_device_recover: Option<String> = None;
        let avail_frames = {
            let out_ref = output.as_mut().unwrap();
            if !out_ref.wait_ready(80) {
                continue;
            }
            match out_ref.available_frames() {
                Ok(f) => f as usize,
                Err(e) => {
                    need_device_recover = Some(e);
                    0
                }
            }
        };

        if let Some(err_msg) = need_device_recover {
            if last_reopen_fail.elapsed() >= Duration::from_millis(1500) {
                if let (Some(ref d), Some(ref sp)) = (&active_deck, &active_spec) {
                    let prev_sr = output.as_ref().map(|o| o.info.sample_rate_hz).unwrap_or(0);
                    let prev_ch = output.as_ref().map(|o| o.info.channels).unwrap_or(0);
                    let cur_ms = d.position_ms();
                    let sr = d.source_sr;
                    let ch = d.out_ch;
                    let bits = d.source_bits;
                    drop(output.take());
                    // Fallback to system default device if current endpoint was unplugged/invalidated
                    match wasapi_out::WasapiOutput::open(None, requested_mode, sr, ch, bits) {
                        Ok(new_out) => {
                            let out_sr = new_out.info.sample_rate_hz;
                            let out_ch = new_out.info.channels;
                            if let Ok(mut g) = controller().cached_output_format.lock() {
                                *g = Some((out_sr, out_ch));
                            }
                            if out_sr != prev_sr || out_ch != prev_ch {
                                outgoing_deck = None;
                                crossfade = None;
                                if let Ok(opened) = open_symphonia(sp) {
                                    if let Ok(rebuilt) = AudioDeckDecoder::from_opened(
                                        opened,
                                        sp.track_id.clone(),
                                        out_sr,
                                        out_ch,
                                        sp.cue_start_ms,
                                        sp.cue_end_ms,
                                        cur_ms,
                                    ) {
                                        active_deck = Some(rebuilt);
                                    }
                                }
                                dsp = Some(DspChain::new(out_sr, out_ch as usize, dsp_cfg.clone()));
                                stretcher = Some(WsolaStretcher::new(out_sr, out_ch as usize));
                                stretch_fifo.clear();
                            }
                            fade_in_frames_total = ((out_sr as usize) * 8 / 1000).max(64);
                            fade_in_frames_done = 0;
                            new_out.prime_silence();
                            let _ = new_out.start();
                            let status = build_status(
                                true,
                                requested_mode,
                                sr,
                                active_deck
                                    .as_ref()
                                    .map(|dk| dk.decoder_label.as_str())
                                    .unwrap_or("Symphonia 原生解码"),
                                &dsp_cfg,
                                &new_out.info,
                            );
                            let _ = app.emit("audio-engine-status", status);
                            output = Some(new_out);
                            continue;
                        }
                        Err(_) => {
                            last_reopen_fail = Instant::now();
                        }
                    }
                }
            }
            let _ = app.emit("audio-engine-error", err_msg);
            active_deck = None;
            continue;
        }

        if avail_frames == 0 {
            continue;
        }
        let out_ref = output.as_mut().unwrap();

        let out_ch = out_ref.info.channels as usize;
        let out_sr = out_ref.info.sample_rate_hz;
        let needed_samples = avail_frames * out_ch;

        let use_wsola = (dsp_cfg.playback_rate - 1.0).abs() >= 0.005 && dsp_cfg.preserve_pitch;
        let mut track_finished = false;
        let mut advanced_event: Option<TrackAdvancedEvent> = None;

        // Pull audio from active deck (and WSOLA stretcher when active)
        let mut pull_deck = |needed: usize, dst: &mut Vec<f32>| -> bool {
            dst.clear();
            let Some(ref mut d) = active_deck else {
                return true;
            };
            // Check AB loop boundary
            if let Some(ref lr) = ab_loop {
                if lr.end_ms > lr.start_ms && d.position_ms() >= lr.end_ms {
                    d.seek_ms(lr.start_ms);
                }
            }
            let (_, eof) = d.read_frames(needed, dst);
            if eof {
                if let Some((next_d, next_sp)) = preloaded.take() {
                    if next_d.out_sr == out_sr && next_d.out_ch as usize == out_ch {
                        let written_frames = dst.len() / out_ch;
                        let rem_frames = needed.saturating_sub(written_frames);
                        *d = next_d;
                        active_spec = Some(next_sp);
                        if rem_frames > 0 {
                            let _ = d.read_frames(rem_frames, dst);
                        }
                        advanced_event = Some(TrackAdvancedEvent {
                            track_id: d.track_id_label.clone(),
                            duration_ms: d.duration_ms,
                        });
                        return false;
                    } else {
                        preloaded = Some((next_d, next_sp));
                    }
                }
                return true;
            }
            false
        };

        if use_wsola {
            let st = stretcher.as_mut().unwrap();
            let mut eof_hit = false;
            while stretch_fifo.len() < needed_samples && !eof_hit {
                let raw_need = ((avail_frames as f32 * dsp_cfg.playback_rate).ceil() as usize).max(256);
                eof_hit = pull_deck(raw_need, &mut buf_a);
                if !buf_a.is_empty() {
                    st.process(&buf_a, dsp_cfg.playback_rate, &mut stretch_fifo);
                }
                if eof_hit {
                    break;
                }
            }
            let take = stretch_fifo.len().min(needed_samples);
            mix_buf.clear();
            mix_buf.extend_from_slice(&stretch_fifo[..take]);
            stretch_fifo.drain(0..take);
            if eof_hit && stretch_fifo.is_empty() {
                track_finished = true;
            }
        } else {
            track_finished = pull_deck(avail_frames, &mut buf_a);
            if let (Some(ref mut xf), Some(ref mut out_d)) = (&mut crossfade, &mut outgoing_deck) {
                buf_b.clear();
                let (_, out_eof) = out_d.read_frames(avail_frames, &mut buf_b);
                let done = xf.mix_buffers(&buf_b, &buf_a, out_ch, &mut mix_buf);
                if done || out_eof {
                    crossfade = None;
                    outgoing_deck = None;
                }
            } else {
                std::mem::swap(&mut mix_buf, &mut buf_a);
            }
        }

        if mix_buf.len() < needed_samples {
            mix_buf.resize(needed_samples, 0.0);
        }

        if let Some(ref mut ch) = dsp {
            ch.process_in_place(&mut mix_buf);
        }

        if fade_in_frames_done < fade_in_frames_total {
            let total = fade_in_frames_total.max(1) as f32;
            for frame in mix_buf.chunks_exact_mut(out_ch) {
                if fade_in_frames_done >= fade_in_frames_total {
                    break;
                }
                let gain = fade_in_frames_done as f32 / total;
                for s in frame.iter_mut() {
                    *s *= gain;
                }
                fade_in_frames_done += 1;
            }
        }

        if let Err(e) = out_ref.write_frames(avail_frames as u32, &mix_buf) {
            // Trigger immediate device re-open on next tick if endpoint became invalidated
            if last_reopen_fail.elapsed() >= Duration::from_millis(1500) {
                drop(output.take());
                if let (Some(ref d), Some(ref sp)) = (&active_deck, &active_spec) {
                    let cur_ms = d.position_ms();
                    let sr = d.source_sr;
                    let ch = d.out_ch;
                    let bits = d.source_bits;
                    if let Ok(new_out) =
                        wasapi_out::WasapiOutput::open(None, requested_mode, sr, ch, bits)
                    {
                        let out_sr = new_out.info.sample_rate_hz;
                        let out_ch = new_out.info.channels;
                        if let Ok(mut g) = controller().cached_output_format.lock() {
                            *g = Some((out_sr, out_ch));
                        }
                        if out_sr != d.out_sr || out_ch != d.out_ch {
                            outgoing_deck = None;
                            crossfade = None;
                            if let Ok(opened) = open_symphonia(sp) {
                                if let Ok(rebuilt) = AudioDeckDecoder::from_opened(
                                    opened,
                                    sp.track_id.clone(),
                                    out_sr,
                                    out_ch,
                                    sp.cue_start_ms,
                                    sp.cue_end_ms,
                                    cur_ms,
                                ) {
                                    active_deck = Some(rebuilt);
                                }
                            }
                            dsp = Some(DspChain::new(out_sr, out_ch as usize, dsp_cfg.clone()));
                            stretcher = Some(WsolaStretcher::new(out_sr, out_ch as usize));
                            stretch_fifo.clear();
                        }
                        fade_in_frames_total = ((out_sr as usize) * 8 / 1000).max(64);
                        fade_in_frames_done = 0;
                        new_out.prime_silence();
                        let _ = new_out.start();
                        let status = build_status(
                            true,
                            requested_mode,
                            sr,
                            active_deck
                                .as_ref()
                                .map(|dk| dk.decoder_label.as_str())
                                .unwrap_or("Symphonia 原生解码"),
                            &dsp_cfg,
                            &new_out.info,
                        );
                        let _ = app.emit("audio-engine-status", status);
                        output = Some(new_out);
                        continue;
                    }
                }
                last_reopen_fail = Instant::now();
            }
            let _ = app.emit("audio-engine-error", e);
            active_deck = None;
            continue;
        }

        if let Some(adv) = advanced_event {
            let _ = app.emit("audio-engine-track-advanced", adv);
            if let Some(ref d) = active_deck {
                emit_clock(&app, d, true, dsp_cfg.playback_rate);
            }
            last_clock_emit = Instant::now();
        } else if last_clock_emit.elapsed() >= Duration::from_millis(100) {
            if let Some(ref d) = active_deck {
                emit_clock(&app, d, true, dsp_cfg.playback_rate);
            }
            last_clock_emit = Instant::now();
        }

        if dsp_cfg.spectrum_enabled && last_spectrum_emit.elapsed() >= Duration::from_millis(33) {
            if let Some(ref mut ch) = dsp {
                let bins = ch.spectrum.compute_bins_64();
                let _ = app.emit("audio-engine-spectrum", bins);
            }
            last_spectrum_emit = Instant::now();
        }

        if track_finished {
            let ended_track_id = active_deck
                .as_ref()
                .map(|d| d.track_id_label.clone())
                .unwrap_or_default();
            if let Some(ref d) = active_deck {
                let _ = app.emit(
                    "audio-engine-clock",
                    AudioClockEvent {
                        track_id: d.track_id_label.clone(),
                        position_ms: d.duration_ms.max(d.position_ms()),
                        duration_ms: d.duration_ms,
                        is_playing: false,
                        playback_rate: dsp_cfg.playback_rate,
                    },
                );
            }
            let _ = app.emit("audio-engine-ended", ended_track_id);
            active_deck = None;
        }
    }

    drop(output);
}
