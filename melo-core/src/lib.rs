//! Melo-Music v2.0-alpha Rust Core C-ABI FFI Surface (`csbindgen`)

pub mod audio;
pub mod native;
pub mod storage;

use std::ffi::{CStr, CString};
use std::os::raw::c_char;
use std::path::PathBuf;
use std::sync::Mutex;

use once_cell::sync::Lazy;

use crate::audio::ambient::AmbientSoundId;
use crate::audio::decoder::SymphoniaTrack;
use crate::audio::dsp::{eq_preset_gains, CrossfeedMode};
use crate::audio::engine::{AudioCommand, AudioEngine};
use crate::audio::flowmix::{analyze_mono_samples, compute_beat_sync_rate};
use crate::native::sidecar::{current_sidecar_token, SidecarManager};
use crate::storage::MeloStorage;

static ENGINE: Lazy<Mutex<Option<AudioEngine>>> = Lazy::new(|| Mutex::new(None));
static SIDECAR: Lazy<Mutex<Option<SidecarManager>>> = Lazy::new(|| Mutex::new(None));
static STORAGE: Lazy<Mutex<Option<MeloStorage>>> = Lazy::new(|| Mutex::new(None));

unsafe fn cstr_to_string(ptr: *const c_char) -> String {
    if ptr.is_null() { return String::new(); }
    CStr::from_ptr(ptr).to_string_lossy().into_owned()
}

fn string_to_cptr(s: String) -> *mut c_char {
    CString::new(s).unwrap_or_else(|_| CString::new("{}").unwrap()).into_raw()
}

#[no_mangle]
pub unsafe extern "C" fn melo_free_string(ptr: *mut c_char) {
    if !ptr.is_null() { drop(CString::from_raw(ptr)); }
}

#[no_mangle]
pub unsafe extern "C" fn melo_engine_init(app_data_dir_utf8: *const c_char) -> i32 {
    let dir_str = cstr_to_string(app_data_dir_utf8);
    let data_dir = if dir_str.is_empty() { std::env::temp_dir().join("melo-music-v2") } else { PathBuf::from(dir_str) };
    if let Ok(mut g) = ENGINE.lock() { if g.is_none() { *g = Some(AudioEngine::start()); } }
    if let Ok(mut g) = STORAGE.lock() { if g.is_none() { *g = MeloStorage::open(&data_dir.join("melo.db")).ok(); } }
    if let Ok(mut g) = SIDECAR.lock() { if g.is_none() { *g = Some(SidecarManager::spawn(&data_dir)); } }
    0
}

#[no_mangle]
pub extern "C" fn melo_engine_shutdown() {
    if let Ok(mut g) = ENGINE.lock() { if let Some(e) = g.take() { e.send(AudioCommand::Shutdown); } }
    // Verified method name on SidecarManager is `shutdown(&self)`
    if let Ok(mut g) = SIDECAR.lock() { if let Some(s) = g.take() { s.shutdown(); } }
}

#[no_mangle]
pub unsafe extern "C" fn melo_audio_load(source_utf8: *const c_char, autoplay: bool) -> i32 {
    let source = cstr_to_string(source_utf8);
    let tok = current_sidecar_token();
    let token_opt = if tok.is_empty() { None } else { Some(tok) };
    ENGINE.lock().ok().and_then(|g| g.as_ref().map(|e| if e.send(AudioCommand::Load { source, autoplay, sidecar_token: token_opt }) { 0 } else { -1 })).unwrap_or(-1)
}

#[no_mangle]
pub extern "C" fn melo_audio_play() -> i32 {
    ENGINE.lock().ok().and_then(|g| g.as_ref().map(|e| if e.send(AudioCommand::Play) { 0 } else { -1 })).unwrap_or(-1)
}

#[no_mangle]
pub extern "C" fn melo_audio_pause() -> i32 {
    ENGINE.lock().ok().and_then(|g| g.as_ref().map(|e| if e.send(AudioCommand::Pause) { 0 } else { -1 })).unwrap_or(-1)
}

#[no_mangle]
pub extern "C" fn melo_audio_seek(position_sec: f64) -> i32 {
    ENGINE.lock().ok().and_then(|g| g.as_ref().map(|e| if e.send(AudioCommand::Seek(position_sec)) { 0 } else { -1 })).unwrap_or(-1)
}

#[no_mangle]
pub extern "C" fn melo_audio_set_volume(volume_0_to_1: f32) -> i32 {
    ENGINE.lock().ok().and_then(|g| g.as_ref().map(|e| if e.send(AudioCommand::SetVolume(volume_0_to_1)) { 0 } else { -1 })).unwrap_or(-1)
}

#[no_mangle]
pub extern "C" fn melo_audio_get_state_json() -> *mut c_char {
    let snap = ENGINE.lock().ok().and_then(|g| g.as_ref().map(|e| e.snapshot())).unwrap_or_default();
    string_to_cptr(serde_json::to_string(&snap).unwrap_or_else(|_| "{}".into()))
}

#[no_mangle]
pub unsafe extern "C" fn melo_audio_get_spectrum(out_ptr: *mut f32, len: i32) -> i32 {
    if out_ptr.is_null() || len <= 0 { return -2; }
    let slice = std::slice::from_raw_parts_mut(out_ptr, (len as usize).min(32));
    if let Ok(g) = ENGINE.lock() { if let Some(e) = g.as_ref() { e.copy_spectrum(slice); return slice.len() as i32; } }
    0
}

#[no_mangle]
pub unsafe extern "C" fn melo_dsp_set_eq(enabled: bool, gains_ptr: *const f32) -> i32 {
    if gains_ptr.is_null() { return -2; }
    let mut gains = [0.0_f32; 10];
    gains.copy_from_slice(std::slice::from_raw_parts(gains_ptr, 10));
    ENGINE.lock().ok().and_then(|g| g.as_ref().map(|e| if e.send(AudioCommand::SetEq { enabled, gains }) { 0 } else { -1 })).unwrap_or(-1)
}

#[no_mangle]
pub unsafe extern "C" fn melo_dsp_apply_preset(preset_utf8: *const c_char) -> i32 {
    let name = cstr_to_string(preset_utf8);
    let Some(gains) = eq_preset_gains(&name) else { return -2; };
    let enabled = name != "flat";
    ENGINE.lock().ok().and_then(|g| g.as_ref().map(|e| if e.send(AudioCommand::SetEq { enabled, gains }) { 0 } else { -1 })).unwrap_or(-1)
}

#[no_mangle]
pub extern "C" fn melo_dsp_set_crossfeed(mode: i32) -> i32 {
    ENGINE.lock().ok().and_then(|g| g.as_ref().map(|e| if e.send(AudioCommand::SetCrossfeed(CrossfeedMode::from_i32(mode))) { 0 } else { -1 })).unwrap_or(-1)
}

#[no_mangle]
pub extern "C" fn melo_dsp_set_ambient(sound_id: i32, volume_0_to_1: f32) -> i32 {
    let Some(id) = AmbientSoundId::from_i32(sound_id) else { return -2; };
    ENGINE.lock().ok().and_then(|g| g.as_ref().map(|e| if e.send(AudioCommand::SetAmbient { id, volume: volume_0_to_1 }) { 0 } else { -1 })).unwrap_or(-1)
}

#[no_mangle]
pub extern "C" fn melo_wasapi_set_exclusive(enabled: bool) -> i32 {
    ENGINE.lock().ok().and_then(|g| g.as_ref().map(|e| if e.send(AudioCommand::SetExclusiveMode(enabled)) { 0 } else { -1 })).unwrap_or(-1)
}

#[no_mangle]
pub extern "C" fn melo_wasapi_list_devices_json() -> *mut c_char {
    let devs = native::audio_devices::list_audio_output_devices();
    string_to_cptr(serde_json::to_string(&devs).unwrap_or_else(|_| "[]".into()))
}

#[no_mangle]
pub unsafe extern "C" fn melo_wasapi_probe_exclusive_json(device_id_utf8: *const c_char, sample_rate: u32, bit_depth: u16) -> *mut c_char {
    let dev = cstr_to_string(device_id_utf8);
    let dev_opt = if dev.is_empty() { None } else { Some(dev) };
    let res = native::wasapi_exclusive::probe_wasapi_exclusive(dev_opt, Some(sample_rate), Some(bit_depth));
    string_to_cptr(serde_json::to_string(&res).unwrap_or_else(|_| "{}".into()))
}

#[no_mangle]
pub unsafe extern "C" fn melo_flowmix_analyze_json(track_id_utf8: *const c_char, path_utf8: *const c_char) -> *mut c_char {
    let tid = cstr_to_string(track_id_utf8);
    let path = cstr_to_string(path_utf8);
    match SymphoniaTrack::decode_all_mono(&path) {
        Ok((mono, sr)) => string_to_cptr(serde_json::to_string(&analyze_mono_samples(&tid, &mono, sr)).unwrap_or_else(|_| "{}".into())),
        Err(e) => string_to_cptr(serde_json::json!({ "error": e }).to_string()),
    }
}

#[no_mangle]
pub extern "C" fn melo_flowmix_beat_sync_rate(out_bpm: f64, in_bpm: f64) -> f64 {
    compute_beat_sync_rate(out_bpm, in_bpm)
}

#[no_mangle]
pub unsafe extern "C" fn melo_library_scan_json(dirs_json_utf8: *const c_char, cover_cache_dir_utf8: *const c_char) -> *mut c_char {
    let dirs: Vec<String> = serde_json::from_str(&cstr_to_string(dirs_json_utf8)).unwrap_or_default();
    let cache_dir = PathBuf::from(cstr_to_string(cover_cache_dir_utf8));
    let tracks = native::local_library::scan_directories(&dirs, &cache_dir);
    string_to_cptr(serde_json::to_string(&tracks).unwrap_or_else(|_| "[]".into()))
}

#[no_mangle]
pub unsafe extern "C" fn melo_library_read_lyrics(audio_path_utf8: *const c_char) -> *mut c_char {
    let path = cstr_to_string(audio_path_utf8);
    string_to_cptr(native::local_library::read_local_lyrics(&path).unwrap_or_default())
}

#[no_mangle]
pub extern "C" fn melo_flow_palette_get_json() -> *mut c_char {
    string_to_cptr(serde_json::to_string(&native::flow_palette::get_palette()).unwrap_or_else(|_| "{}".into()))
}

#[no_mangle]
pub extern "C" fn melo_sidecar_get_token() -> *mut c_char {
    string_to_cptr(current_sidecar_token())
}

#[no_mangle]
pub extern "C" fn melo_sidecar_get_status_json() -> *mut c_char {
    let json = SIDECAR.lock().ok().and_then(|g| g.as_ref().map(|s| serde_json::to_string(&s.status()).unwrap_or_else(|_| "{}".into()))).unwrap_or_else(|| "{}".into());
    string_to_cptr(json)
}

#[no_mangle]
pub unsafe extern "C" fn melo_storage_kv_get(key_utf8: *const c_char) -> *mut c_char {
    let key = cstr_to_string(key_utf8);
    string_to_cptr(STORAGE.lock().ok().and_then(|g| g.as_ref().and_then(|s| s.kv_get(&key))).unwrap_or_default())
}

#[no_mangle]
pub unsafe extern "C" fn melo_storage_kv_set(key_utf8: *const c_char, val_utf8: *const c_char) -> i32 {
    let key = cstr_to_string(key_utf8);
    let val = cstr_to_string(val_utf8);
    STORAGE.lock().ok().and_then(|g| g.as_ref().map(|s| if s.kv_set(&key, &val).is_ok() { 0 } else { -1 })).unwrap_or(-1)
}
