mod audio_devices;
mod audio_engine;
mod desktop_lyrics;
mod discord_rpc;
mod dpapi;
mod external_smtc;
mod global_hotkeys;
mod local_library;
mod lyrics_fx;
mod flow_palette;
mod security;
mod server;
mod sidecar;
mod smtc;
mod taskbar_thumb;
mod theme;
mod wasapi_exclusive;

use audio_devices::AudioOutputDevice;
use desktop_lyrics::{DesktopLyricsConfig, DesktopLyricsManager, SyncLyricLine};
use discord_rpc::DiscordRpcManager;
use external_smtc::ExternalSmtcWatcher;
use global_hotkeys::{GlobalHotkeyManager, HotkeyApplyResult, HotkeyBinding};
use local_library::LocalTrack;
use security::AccessRegistry;
use sidecar::{SidecarManager, SidecarStatus};
use smtc::{SmtcManager, SmtcStatus, SmtcTrackMetadata};
use theme::{build_adaptive_logo_icon, get_system_theme_colors, SystemThemeColors};
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, State};

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct TrayMenuState {
    title: String,
    artist: String,
    is_playing: bool,
    lyrics_enabled: bool,
    lyrics_locked: bool,
    lyrics_mode: String,
    is_dark: bool,
}

impl Default for TrayMenuState {
    fn default() -> Self {
        Self {
            title: String::new(),
            artist: String::new(),
            is_playing: false,
            lyrics_enabled: false,
            lyrics_locked: false,
            lyrics_mode: "taskbar".to_string(),
            is_dark: true,
        }
    }
}

struct AppState {
    smtc: SmtcManager,
    desktop_lyrics: DesktopLyricsManager,
    external_smtc: ExternalSmtcWatcher,
    discord_rpc: DiscordRpcManager,
    global_hotkeys: GlobalHotkeyManager,
    cover_cache_dir: PathBuf,
    access: AccessRegistry,
    sidecar: SidecarManager,
    close_to_tray: AtomicBool,
    is_quitting: AtomicBool,
    tray_state: Mutex<TrayMenuState>,
    tray_shown_at: Mutex<Option<std::time::Instant>>,
    mini_restore_bounds: Mutex<Option<(i32, i32, u32, u32)>>,
    download_cancels: Mutex<
        std::collections::HashMap<String, std::sync::Arc<(AtomicBool, tokio::sync::Notify)>>,
    >,
}

#[cfg(target_os = "windows")]
fn set_webview_memory_low(window: &tauri::WebviewWindow, low: bool) {
    let _ = window.with_webview(move |webview| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        };
        use windows_core_wv2::Interface as _;
        if let Ok(core) = webview.controller().CoreWebView2() {
            if let Ok(v19) = core.cast::<ICoreWebView2_19>() {
                let level = if low {
                    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
                } else {
                    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
                };
                let _ = v19.SetMemoryUsageTargetLevel(level);
            }
        }
    });
}

#[cfg(target_os = "windows")]
fn trim_process_tree_working_set() {
    use std::collections::HashSet;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::ProcessStatus::EmptyWorkingSet;
    use windows::Win32::System::Threading::{
        GetCurrentProcess, GetCurrentProcessId, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        PROCESS_SET_QUOTA,
    };

    unsafe {
        let _ = EmptyWorkingSet(GetCurrentProcess());
        let my_pid = GetCurrentProcessId();
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return;
        };
        let mut all_procs: Vec<(u32, u32)> = Vec::new();
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        if Process32FirstW(snap, &mut entry).is_ok() {
            loop {
                all_procs.push((entry.th32ProcessID, entry.th32ParentProcessID));
                if Process32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);

        // Collect all descendant PIDs (msedgewebview2.exe browser/gpu/renderer/utility + sidecar)
        let mut targets = HashSet::new();
        targets.insert(my_pid);
        let mut grew = true;
        while grew {
            grew = false;
            for &(pid, ppid) in &all_procs {
                if targets.contains(&ppid) && !targets.contains(&pid) {
                    targets.insert(pid);
                    grew = true;
                }
            }
        }
        targets.remove(&my_pid);

        for pid in targets {
            if let Ok(h) = OpenProcess(
                PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION,
                false,
                pid,
            ) {
                let _ = EmptyWorkingSet(h);
                let _ = CloseHandle(h);
            }
        }
    }
}

fn enter_background_low_memory(app: &AppHandle) {
    let _ = app.emit("window-background-changed", serde_json::json!({ "hidden": true }));
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(target_os = "windows")]
        set_webview_memory_low(&window, true);
    }
    #[cfg(target_os = "windows")]
    {
        let app_clone = app.clone();
        std::thread::spawn(move || {
            for delay_ms in [1200u64, 5000u64] {
                std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                let still_hidden = app_clone
                    .get_webview_window("main")
                    .map(|w| !w.is_visible().unwrap_or(true) || w.is_minimized().unwrap_or(false))
                    .unwrap_or(false);
                if !still_hidden {
                    break;
                }
                trim_process_tree_working_set();
            }
        });
    }
}

fn leave_background_low_memory(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(target_os = "windows")]
        set_webview_memory_low(&window, false);
    }
    let _ = app.emit("window-background-changed", serde_json::json!({ "hidden": false }));
}

fn show_main_window(app: &AppHandle) {
    leave_background_low_memory(app);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn cleanup_and_exit(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.is_quitting.store(true, Ordering::SeqCst);
    audio_engine::stop_global();
    state.smtc.clear();
    state.desktop_lyrics.shutdown();
    state.discord_rpc.clear();
    state.sidecar.shutdown();
    taskbar_thumb::cleanup();
    for (_, win) in app.webview_windows() {
        let _ = win.destroy();
    }
    app.exit(0);
}

const TRAY_MENU_W: f64 = 224.0;
const TRAY_MENU_H: f64 = 308.0;

fn emit_tray_menu_state(app: &AppHandle, snap: &TrayMenuState) {
    let _ = app.emit_to("tray-menu", "tray-menu-state", snap);
}

#[cfg(target_os = "windows")]
fn apply_tray_menu_vibrancy(win: &tauri::WebviewWindow, is_dark: bool) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{
        DwmExtendFrameIntoClientArea, DwmSetWindowAttribute, DWMWA_SYSTEMBACKDROP_TYPE,
        DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
        DWM_SYSTEMBACKDROP_TYPE, DWM_WINDOW_CORNER_PREFERENCE,
    };
    use windows::Win32::UI::Controls::MARGINS;
    use window_vibrancy::{apply_acrylic, clear_acrylic, clear_mica};

    let _ = clear_acrylic(win);
    let _ = clear_mica(win);

    let mut applied_dwm = false;
    if let Ok(raw_hwnd) = win.hwnd() {
        let hwnd = HWND(raw_hwnd.0);
        unsafe {
            let margins = MARGINS {
                cxLeftWidth: -1,
                cxRightWidth: -1,
                cyTopHeight: -1,
                cyBottomHeight: -1,
            };
            let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);

            let corner: DWM_WINDOW_CORNER_PREFERENCE = DWMWCP_ROUND;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                std::ptr::from_ref(&corner).cast(),
                std::mem::size_of_val(&corner) as u32,
            );
            let dark_val: i32 = if is_dark { 1 } else { 0 };
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                std::ptr::from_ref(&dark_val).cast(),
                std::mem::size_of_val(&dark_val) as u32,
            );
            // 3 = DWMSBT_TRANSIENTWINDOW (official Win11 MenuFlyout / TranslucentTB backdrop)
            let backdrop = DWM_SYSTEMBACKDROP_TYPE(3);
            if DwmSetWindowAttribute(
                hwnd,
                DWMWA_SYSTEMBACKDROP_TYPE,
                std::ptr::from_ref(&backdrop).cast(),
                std::mem::size_of_val(&backdrop) as u32,
            )
            .is_ok()
            {
                applied_dwm = true;
            }
        }
    }
    if !applied_dwm {
        let tint = if is_dark {
            Some((36, 36, 40, 210))
        } else {
            Some((244, 244, 246, 220))
        };
        let _ = apply_acrylic(win, tint);
    }
}

#[cfg(target_os = "windows")]
fn compute_tray_menu_position(click_pos: PhysicalPosition<f64>, scale: f64) -> (i32, i32) {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };

    let win_w = (TRAY_MENU_W * scale).round() as i32;
    let win_h = (TRAY_MENU_H * scale).round() as i32;
    let margin = (8.0 * scale).round() as i32;

    let pt = POINT {
        x: click_pos.x.round() as i32,
        y: click_pos.y.round() as i32,
    };
    let hmon = unsafe { MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST) };
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    if unsafe { GetMonitorInfoW(hmon, &mut info).as_bool() } {
        let work = info.rcWork;
        let x = (pt.x - win_w / 2)
            .clamp(work.left + margin, (work.right - win_w - margin).max(work.left + margin));
        let y = if pt.y >= work.bottom {
            (work.bottom - win_h - margin).max(work.top + margin)
        } else if pt.y < work.top {
            work.top + margin
        } else {
            (pt.y - win_h)
                .clamp(work.top + margin, (work.bottom - win_h - margin).max(work.top + margin))
        };
        return (x, y);
    }
    (pt.x - win_w / 2, pt.y - win_h - margin)
}

#[cfg(not(target_os = "windows"))]
fn compute_tray_menu_position(click_pos: PhysicalPosition<f64>, scale: f64) -> (i32, i32) {
    let win_w = (TRAY_MENU_W * scale).round() as i32;
    let win_h = (TRAY_MENU_H * scale).round() as i32;
    (
        click_pos.x.round() as i32 - win_w / 2,
        click_pos.y.round() as i32 - win_h - 8,
    )
}

fn resolve_tray_click_point(click_pos: PhysicalPosition<f64>) -> PhysicalPosition<f64> {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::POINT;
        use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
        let mut pt = POINT::default();
        if unsafe { GetCursorPos(&mut pt).is_ok() } {
            return PhysicalPosition::new(pt.x as f64, pt.y as f64);
        }
    }
    click_pos
}

fn toggle_or_show_tray_menu(app: &AppHandle, click_pos: PhysicalPosition<f64>) {
    let Some(win) = app.get_webview_window("tray-menu") else {
        return;
    };
    if win.is_visible().unwrap_or(false) {
        let _ = win.hide();
        return;
    }

    let is_dark = get_system_theme_colors().is_dark;
    let snap = {
        let state = app.state::<AppState>();
        if let Ok(mut ts) = state.tray_shown_at.lock() {
            *ts = Some(std::time::Instant::now());
        }
        let mut g = state.tray_state.lock().unwrap_or_else(|e| e.into_inner());
        g.is_dark = is_dark;
        g.clone()
    };

    #[cfg(target_os = "windows")]
    apply_tray_menu_vibrancy(&win, is_dark);

    let effective_pos = resolve_tray_click_point(click_pos);
    let scale = win
        .current_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .unwrap_or(1.0);
    let (x, y) = compute_tray_menu_position(effective_pos, scale);
    let _ = win.set_position(PhysicalPosition::new(x, y));
    emit_tray_menu_state(app, &snap);
    let _ = win.unminimize();
    let _ = win.show();
    #[cfg(target_os = "windows")]
    if let Ok(raw_hwnd) = win.hwnd() {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            SetForegroundWindow, SetWindowPos, HWND_TOPMOST, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
        };
        unsafe {
            let hwnd = HWND(raw_hwnd.0);
            let _ = SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
            );
            let _ = SetForegroundWindow(hwnd);
        }
    }
    let _ = win.set_focus();
}

fn hide_tray_menu_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("tray-menu") {
        let _ = win.hide();
    }
}

#[tauri::command]
fn get_tray_menu_state(state: State<'_, AppState>) -> TrayMenuState {
    let mut g = state.tray_state.lock().unwrap_or_else(|e| e.into_inner());
    g.is_dark = get_system_theme_colors().is_dark;
    g.clone()
}

#[tauri::command]
fn hide_tray_menu(app: AppHandle) {
    hide_tray_menu_window(&app);
}

#[tauri::command]
fn tray_menu_action(app: AppHandle, action: String) {
    hide_tray_menu_window(&app);
    match action.as_str() {
        "show" => show_main_window(&app),
        "toggle" => {
            let _ = app.emit("smtc-action", serde_json::json!({ "action": "toggle" }));
        }
        "prev" => {
            let _ = app.emit("smtc-action", serde_json::json!({ "action": "previous" }));
        }
        "next" => {
            let _ = app.emit("smtc-action", serde_json::json!({ "action": "next" }));
        }
        "lyrics_toggle" => {
            let _ = app.emit(
                "lyrics-tray-action",
                serde_json::json!({ "action": "toggle" }),
            );
        }
        "lyrics_mode" => {
            let _ = app.emit(
                "lyrics-tray-action",
                serde_json::json!({ "action": "switchMode" }),
            );
        }
        "lyrics_lock" => {
            let _ = app.emit(
                "lyrics-tray-action",
                serde_json::json!({ "action": "toggleLock" }),
            );
        }
        "quit" => cleanup_and_exit(&app),
        _ => {}
    }
}

fn update_tray_playback_label(app: &AppHandle, state: &AppState, is_playing: bool) {
    let snap = {
        let mut g = state.tray_state.lock().unwrap_or_else(|e| e.into_inner());
        g.is_playing = is_playing;
        g.clone()
    };
    emit_tray_menu_state(app, &snap);
}

#[tauri::command]
fn get_system_theme(app: AppHandle) -> SystemThemeColors {
    let colors = get_system_theme_colors();
    let icon = build_adaptive_logo_icon(&colors);
    if let Some(tray) = app.tray_by_id("melo-tray") {
        let _ = tray.set_icon(Some(icon.clone()));
    }
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_icon(icon);
    }
    colors
}

#[tauri::command]
fn set_desktop_lyrics_config(app: AppHandle, state: State<'_, AppState>, config: serde_json::Value) {
    let parsed = DesktopLyricsConfig::from_json_tolerant(config);
    let snap = {
        let mut g = state.tray_state.lock().unwrap_or_else(|e| e.into_inner());
        g.lyrics_enabled = parsed.enabled;
        g.lyrics_locked = parsed.locked;
        g.lyrics_mode = parsed.mode.clone();
        g.clone()
    };
    emit_tray_menu_state(&app, &snap);
    state.desktop_lyrics.update_config(parsed);
}

#[tauri::command]
fn update_desktop_lyrics_line(state: State<'_, AppState>, text: String, translation: String) {
    state.desktop_lyrics.update_line(text, translation);
}

#[tauri::command]
fn set_desktop_lyrics_timeline(
    state: State<'_, AppState>,
    fallback_title: String,
    fallback_sub: String,
    lines: Vec<SyncLyricLine>,
) {
    state
        .desktop_lyrics
        .set_timeline(fallback_title, fallback_sub, lines);
}

#[tauri::command]
fn sync_desktop_lyrics_clock(state: State<'_, AppState>, position_ms: u64, is_playing: bool) {
    state.desktop_lyrics.sync_clock(position_ms, is_playing);
}

#[tauri::command]
fn set_desktop_lyrics_accent(state: State<'_, AppState>, r: u8, g: u8, b: u8) {
    state.desktop_lyrics.set_cover_accent(r, g, b);
}

#[tauri::command]
fn set_desktop_lyrics_cover(
    app: AppHandle,
    state: State<'_, AppState>,
    width: u32,
    height: u32,
    bgra: Vec<u8>,
) {
    let palette = flow_palette::update_from_cover(width, height, &bgra);
    let _ = app.emit("melo-flow-palette", &palette);
    taskbar_thumb::update_cover(width, height, bgra.clone());
    state.desktop_lyrics.set_cover_bitmap(width, height, bgra);
}

#[tauri::command]
fn get_flow_palette() -> flow_palette::FlowPalette {
    flow_palette::get_palette()
}

#[tauri::command]
fn update_taskbar_thumbnail_state(
    app: AppHandle,
    title: String,
    artist: String,
    is_playing: bool,
    is_liked: bool,
    has_track: bool,
) {
    if let Some(window) = app.get_webview_window("main") {
        let win_title = if has_track && !title.trim().is_empty() {
            if artist.trim().is_empty() {
                title
            } else {
                format!("{} - {}", title, artist)
            }
        } else {
            "Melo".to_string()
        };
        let _ = window.set_title(&win_title);
    }
    taskbar_thumb::update_state(is_playing, is_liked, has_track);
}

#[tauri::command]
fn set_external_smtc_enabled(state: State<'_, AppState>, enabled: bool) {
    state.external_smtc.set_enabled(enabled);
}

#[tauri::command]
fn set_discord_rpc_config(state: State<'_, AppState>, enabled: bool, client_id: Option<String>) {
    state.discord_rpc.set_config(enabled, client_id);
}

#[tauri::command]
fn update_discord_rpc_activity(
    state: State<'_, AppState>,
    title: String,
    artist: String,
    album: String,
    is_playing: bool,
    remaining_sec: u64,
) {
    state
        .discord_rpc
        .update_activity(title, artist, album, is_playing, remaining_sec);
}

#[tauri::command]
fn get_desktop_lyrics_config(state: State<'_, AppState>) -> DesktopLyricsConfig {
    state.desktop_lyrics.get_config()
}

#[tauri::command]
fn set_close_to_tray(state: State<'_, AppState>, enabled: bool) {
    state.close_to_tray.store(enabled, Ordering::SeqCst);
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    cleanup_and_exit(&app);
}

#[tauri::command]
fn smtc_update_metadata(app: AppHandle, state: State<'_, AppState>, metadata: SmtcTrackMetadata) {
    let tooltip = if metadata.artist.trim().is_empty() {
        format!("Melo · {}", metadata.title)
    } else {
        format!("Melo · {} - {}", metadata.title, metadata.artist)
    };
    if let Some(tray) = app.tray_by_id("melo-tray") {
        let _ = tray.set_tooltip(Some(tooltip));
    }
    let snap = {
        let mut g = state.tray_state.lock().unwrap_or_else(|e| e.into_inner());
        g.title = metadata.title.clone();
        g.artist = metadata.artist.clone();
        g.is_playing = metadata.is_playing;
        g.clone()
    };
    emit_tray_menu_state(&app, &snap);
    state.smtc.update_metadata(metadata);
}

#[tauri::command]
fn smtc_update_playback(
    app: AppHandle,
    state: State<'_, AppState>,
    is_playing: bool,
    position_ms: u64,
    duration_ms: u64,
) {
    update_tray_playback_label(&app, &state, is_playing);
    state.desktop_lyrics.sync_clock(position_ms, is_playing);
    state
        .smtc
        .update_playback(is_playing, position_ms, duration_ms);
}

#[tauri::command]
fn smtc_clear(app: AppHandle, state: State<'_, AppState>) {
    if let Some(tray) = app.tray_by_id("melo-tray") {
        let _ = tray.set_tooltip(Some("Melo"));
    }
    let snap = {
        let mut g = state.tray_state.lock().unwrap_or_else(|e| e.into_inner());
        g.title.clear();
        g.artist.clear();
        g.is_playing = false;
        g.clone()
    };
    emit_tray_menu_state(&app, &snap);
    state.smtc.clear();
}

#[tauri::command]
fn smtc_get_status(state: State<'_, AppState>) -> SmtcStatus {
    state.smtc.status()
}

#[tauri::command]
async fn scan_local_music(
    app: AppHandle,
    state: State<'_, AppState>,
    directories: Vec<String>,
) -> Result<Vec<LocalTrack>, String> {
    let scope = app.asset_protocol_scope();
    let (added, removed) = state.access.replace_library_dirs(&directories);
    for old_dir in removed {
        let _ = scope.forbid_directory(&old_dir, true);
    }
    for new_dir in added {
        let _ = scope.allow_directory(&new_dir, true);
    }
    // Ensure current canonical library dirs remain allowed
    if let Ok(guard) = state.access.library_dirs.read() {
        for dir in guard.iter() {
            let _ = scope.allow_directory(dir, true);
        }
    }
    let cache_dir = state.cover_cache_dir.clone();
    let tracks = tokio::task::spawn_blocking(move || {
        local_library::scan_directories(&directories, &cache_dir)
    })
    .await
    .map_err(|e| e.to_string())?;
    state.access.replace_library_files(
        tracks.iter().map(|t| PathBuf::from(&t.path)),
    );
    Ok(tracks)
}

#[tauri::command]
fn get_local_lyrics(state: State<'_, AppState>, audio_path: String) -> Option<String> {
    let valid = state.access.validate_library_audio(&audio_path).ok()?;
    local_library::read_local_lyrics(&valid.to_string_lossy())
}

#[tauri::command]
async fn write_local_track_tags(
    state: State<'_, AppState>,
    audio_path: String,
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    cover_source: Option<String>,
) -> Result<LocalTrack, String> {
    let valid_audio = state.access.validate_library_audio(&audio_path)?;

    let cover_bytes = if let Some(src) = cover_source.filter(|s| !s.trim().is_empty()) {
        let trimmed = src.trim().to_string();
        if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
            Some(security::safe_fetch_cover_image(&trimmed).await?)
        } else if trimmed.starts_with("data:") && trimmed.contains("base64,") {
            let bytes = local_library::decode_cover_base64(&trimmed)?;
            if bytes.len() > security::MAX_COVER_BYTES {
                return Err("封面大小超出 15 MB 上限".to_string());
            }
            if security::sniff_image_mime(&bytes).is_none() {
                return Err("封面数据不是有效的图片格式".to_string());
            }
            Some(bytes)
        } else {
            let valid_cover = state.access.validate_local_cover(&trimmed)?;
            let bytes =
                std::fs::read(&valid_cover).map_err(|e| format!("读取本地封面失败: {}", e))?;
            if bytes.len() > security::MAX_COVER_BYTES {
                return Err("封面大小超出 15 MB 上限".to_string());
            }
            if security::sniff_image_mime(&bytes).is_none() {
                return Err("所选本地文件不是有效的图片格式".to_string());
            }
            Some(bytes)
        }
    } else {
        None
    };

    let cache_dir = state.cover_cache_dir.clone();
    let audio_str = valid_audio.to_string_lossy().to_string();
    tokio::task::spawn_blocking(move || {
        local_library::write_local_tags(&audio_str, title, artist, album, cover_bytes, &cache_dir)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn sanitize_single_path_segment(raw: &str, max_chars: usize) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' | '\0'..='\x1f' => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return String::new();
    }
    trimmed.chars().take(max_chars).collect()
}

#[tauri::command]
async fn cancel_audio_download(state: State<'_, AppState>, task_id: String) -> Result<bool, String> {
    let token = {
        let map = state.download_cancels.lock().unwrap();
        map.get(&task_id).cloned()
    };
    if let Some(cancel) = token {
        cancel.0.store(true, Ordering::SeqCst);
        cancel.1.notify_waiters();
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
async fn save_downloaded_lyrics(
    state: State<'_, AppState>,
    audio_path: String,
    lrc_content: String,
) -> Result<String, String> {
    if lrc_content.trim().is_empty() {
        return Err("歌词内容为空".to_string());
    }
    if lrc_content.len() > security::MAX_TEXT_FILE_BYTES {
        return Err("歌词内容超出大小上限".to_string());
    }
    let raw = PathBuf::from(&audio_path);
    if raw
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("路径包含非法上层目录引用".to_string());
    }
    let canon_audio = std::fs::canonicalize(&raw).map_err(|e| format!("音频文件不存在: {}", e))?;
    let dl_dir = state.access.canonical_download_dir();
    if !canon_audio.starts_with(&dl_dir) || !canon_audio.is_file() {
        return Err("安全限制：仅允许为下载目录内的音频保存歌词".to_string());
    }
    let ext = canon_audio
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !security::is_allowed_audio_ext(&ext) {
        return Err("目标文件不是受支持的音频格式".to_string());
    }
    let lrc_path = canon_audio.with_extension("lrc");
    tokio::fs::write(&lrc_path, lrc_content.as_bytes())
        .await
        .map_err(|e| format!("保存歌词文件失败: {}", e))?;
    Ok(lrc_path.to_string_lossy().to_string())
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct DownloadMetadata {
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    cover_url: Option<String>,
    track_number: Option<u32>,
    lyrics: Option<String>,
    embed_metadata: Option<bool>,
}

fn detect_audio_ext_from_magic(buf: &[u8]) -> Option<&'static str> {
    if buf.len() >= 4 && &buf[0..4] == b"fLaC" {
        return Some("flac");
    }
    if buf.len() >= 3 && &buf[0..3] == b"ID3" {
        return Some("mp3");
    }
    if buf.len() >= 2 && buf[0] == 0xFF && (buf[1] & 0xE0) == 0xE0 {
        let layer = (buf[1] >> 1) & 0x03;
        if layer == 0x01 || layer == 0x02 || layer == 0x03 {
            return Some("mp3");
        }
    }
    if buf.len() >= 12 && &buf[4..8] == b"ftyp" {
        return Some("m4a");
    }
    if buf.len() >= 4 && &buf[0..4] == b"OggS" {
        return Some("ogg");
    }
    if buf.len() >= 12 && &buf[0..4] == b"RIFF" && &buf[8..12] == b"WAVE" {
        return Some("wav");
    }
    None
}

fn build_download_candidates(raw_url: &str) -> Vec<(String, Option<&'static str>)> {
    let primary = audio_engine::source::normalize_netease_cdn_url(raw_url);
    let referer = audio_engine::source::infer_referer_for_url(&primary);
    let http_alt = audio_engine::source::netease_http_fallback_url(&primary);
    let alt_edges = audio_engine::source::netease_alternate_edge_urls(&primary);

    let mut out: Vec<(String, Option<&'static str>)> = Vec::with_capacity(8);
    let mut push = |u: String, r: Option<&'static str>| {
        if !out.iter().any(|(eu, er)| eu == &u && *er == r) {
            out.push((u, r));
        }
    };

    push(primary.clone(), referer);
    if referer.is_some() {
        push(primary.clone(), None);
    }
    if let Some(http_u) = http_alt {
        push(http_u.clone(), referer);
        if referer.is_some() {
            push(http_u, None);
        }
    }
    for edge in alt_edges {
        push(edge.clone(), referer);
        if let Some(edge_http) = audio_engine::source::netease_http_fallback_url(&edge) {
            push(edge_http, referer);
        }
    }
    out
}

fn deterministic_part_path(target_dir: &std::path::Path, final_name: &str) -> PathBuf {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(final_name.as_bytes());
    let digest = hex::encode(hasher.finalize());
    target_dir.join(format!(".melo-dl-{}.part", &digest[..16]))
}

async fn fetch_cover_bytes_for_tag(cover_url: &str) -> Option<Vec<u8>> {
    let trimmed = cover_url.trim();
    if trimmed.is_empty() || (!trimmed.starts_with("http://") && !trimmed.starts_with("https://")) {
        return None;
    }
    let mut headers = reqwest::header::HeaderMap::new();
    if let Some(r) = audio_engine::source::infer_referer_for_url(trimmed) {
        if let Ok(hv) = reqwest::header::HeaderValue::from_str(r) {
            headers.insert(reqwest::header::REFERER, hv);
        }
    }
    let resp = security::safe_get_following_redirects_with_headers(
        trimmed,
        false,
        std::time::Duration::from_secs(15),
        if headers.is_empty() {
            None
        } else {
            Some(&headers)
        },
    )
    .await
    .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    if resp.content_length().unwrap_or(0) > 5 * 1024 * 1024 {
        return None;
    }
    let bytes = resp.bytes().await.ok()?;
    if bytes.len() <= 256 || bytes.len() > 5 * 1024 * 1024 {
        return None;
    }
    Some(bytes.to_vec())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn download_audio_file(
    app: AppHandle,
    state: State<'_, AppState>,
    task_id: Option<String>,
    url: String,
    filename: String,
    subfolder: Option<String>,
    skip_existing: Option<bool>,
    metadata: Option<DownloadMetadata>,
) -> Result<String, String> {
    use tokio::io::AsyncWriteExt;

    let music_dir = state.access.canonical_download_dir();
    tokio::fs::create_dir_all(&music_dir)
        .await
        .map_err(|e| e.to_string())?;

    let target_dir = if let Some(raw_sub) = subfolder {
        let safe_sub = sanitize_single_path_segment(&raw_sub, 80);
        if safe_sub.is_empty() {
            music_dir.clone()
        } else {
            let sub_path = music_dir.join(&safe_sub);
            tokio::fs::create_dir_all(&sub_path)
                .await
                .map_err(|e| format!("创建下载子目录失败: {}", e))?;
            let canon_sub = std::fs::canonicalize(&sub_path)
                .map_err(|e| format!("校验下载子目录失败: {}", e))?;
            if !canon_sub.starts_with(&music_dir) {
                return Err("安全限制：下载子目录越界".to_string());
            }
            canon_sub
        }
    } else {
        music_dir.clone()
    };

    let safe_name = sanitize_single_path_segment(&filename, 160);
    let final_name = if safe_name.is_empty() {
        "track.mp3".to_string()
    } else {
        safe_name
    };

    // Strict audio extension allowlist (reject .exe, .bat, .ps1, etc.)
    let req_ext = PathBuf::from(&final_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !security::is_allowed_audio_ext(&req_ext) {
        return Err(format!("安全限制：拒绝下载非音频扩展名 (.{})", req_ext));
    }

    if skip_existing.unwrap_or(false) {
        let direct_target = target_dir.join(&final_name);
        if let Ok(meta) = tokio::fs::metadata(&direct_target).await {
            if meta.is_file() && meta.len() > 1024 {
                if let Some(ref tid) = task_id {
                    let _ = app.emit(
                        "download-progress",
                        serde_json::json!({
                            "taskId": tid,
                            "downloadedBytes": meta.len(),
                            "totalBytes": meta.len(),
                            "percent": 100,
                        }),
                    );
                }
                return Ok(direct_target.to_string_lossy().to_string());
            }
        }
    }

    let cancel_token = std::sync::Arc::new((AtomicBool::new(false), tokio::sync::Notify::new()));
    if let Some(ref tid) = task_id {
        let mut map = state.download_cancels.lock().unwrap();
        map.insert(tid.clone(), cancel_token.clone());
    }
    struct CancelGuard<'a> {
        state: &'a AppState,
        task_id: Option<String>,
    }
    impl<'a> Drop for CancelGuard<'a> {
        fn drop(&mut self) {
            if let Some(ref tid) = self.task_id {
                if let Ok(mut map) = self.state.download_cancels.lock() {
                    map.remove(tid);
                }
            }
        }
    }
    let _cancel_guard = CancelGuard {
        state: &state,
        task_id: task_id.clone(),
    };

    let part_path = deterministic_part_path(&target_dir, &final_name);
    let existing_part_len = tokio::fs::metadata(&part_path)
        .await
        .ok()
        .filter(|m| m.is_file() && m.len() > 0 && m.len() < security::MAX_AUDIO_DOWNLOAD_BYTES)
        .map(|m| m.len())
        .unwrap_or(0);

    if cancel_token.0.load(Ordering::SeqCst) {
        let _ = tokio::fs::remove_file(&part_path).await;
        return Err("已取消下载".to_string());
    }

    let candidates = build_download_candidates(&url);
    let mut last_err = String::from("下载请求失败");
    let mut chosen_resp: Option<reqwest::Response> = None;

    'outer: for (cand_url, referer) in &candidates {
        for attempt in 0..2u8 {
            if cancel_token.0.load(Ordering::SeqCst) {
                let _ = tokio::fs::remove_file(&part_path).await;
                return Err("已取消下载".to_string());
            }

            let mut headers = reqwest::header::HeaderMap::new();
            if let Some(r) = referer {
                if let Ok(hv) = reqwest::header::HeaderValue::from_str(r) {
                    headers.insert(reqwest::header::REFERER, hv);
                }
            }
            if existing_part_len > 0 {
                if let Ok(hv) =
                    reqwest::header::HeaderValue::from_str(&format!("bytes={}-", existing_part_len))
                {
                    headers.insert(reqwest::header::RANGE, hv);
                }
            }

            let resp_res = tokio::select! {
                res = security::safe_get_following_redirects_with_headers(
                    cand_url,
                    false,
                    std::time::Duration::from_secs(180),
                    if headers.is_empty() { None } else { Some(&headers) },
                ) => res,
                _ = cancel_token.1.notified() => {
                    let _ = tokio::fs::remove_file(&part_path).await;
                    return Err("已取消下载".to_string());
                }
            };

            match resp_res {
                Ok(resp) => {
                    let status = resp.status();
                    if status.is_success() {
                        chosen_resp = Some(resp);
                        break 'outer;
                    }
                    if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE && existing_part_len > 0 {
                        let _ = tokio::fs::remove_file(&part_path).await;
                        last_err = "断点续传偏移无效，请重试".to_string();
                        break;
                    }
                    last_err = format!("下载失败: HTTP {}", status.as_u16());
                    if (status == reqwest::StatusCode::TOO_MANY_REQUESTS || status.is_server_error())
                        && attempt == 0
                    {
                        let backoff = std::time::Duration::from_millis(800);
                        tokio::select! {
                            _ = tokio::time::sleep(backoff) => {},
                            _ = cancel_token.1.notified() => {
                                let _ = tokio::fs::remove_file(&part_path).await;
                                return Err("已取消下载".to_string());
                            }
                        }
                        continue;
                    }
                    break;
                }
                Err(e) => {
                    last_err = e;
                    if attempt == 0 {
                        let backoff = std::time::Duration::from_millis(500);
                        tokio::select! {
                            _ = tokio::time::sleep(backoff) => {},
                            _ = cancel_token.1.notified() => {
                                let _ = tokio::fs::remove_file(&part_path).await;
                                return Err("已取消下载".to_string());
                            }
                        }
                        continue;
                    }
                    break;
                }
            }
        }
    }

    let mut resp = chosen_resp.ok_or(last_err)?;

    if let Some(ct) = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
    {
        let low = ct.to_ascii_lowercase();
        let ok_ct = low.starts_with("audio/")
            || low.starts_with("application/octet-stream")
            || low.starts_with("binary/octet-stream")
            || low.starts_with("video/mp4");
        if !ok_ct {
            return Err(format!("响应类型与音频文件不符，已拒绝落盘 ({})", ct));
        }
    }

    let is_resuming = existing_part_len > 0 && resp.status() == reqwest::StatusCode::PARTIAL_CONTENT;
    let remaining_len = resp.content_length().unwrap_or(0);
    let total_bytes = if is_resuming && remaining_len > 0 {
        existing_part_len.saturating_add(remaining_len)
    } else {
        remaining_len
    };
    if total_bytes > security::MAX_AUDIO_DOWNLOAD_BYTES {
        return Err("音频文件超出单文件大小上限 (500 MB)".to_string());
    }

    let mut file = if is_resuming {
        tokio::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&part_path)
            .await
            .map_err(|e| e.to_string())?
    } else {
        tokio::fs::File::create(&part_path)
            .await
            .map_err(|e| e.to_string())?
    };

    let mut downloaded: u64 = if is_resuming { existing_part_len } else { 0 };
    let mut first_chunk_checked = is_resuming;
    let mut detected_ext: Option<&'static str> = None;
    let mut last_emit = std::time::Instant::now() - std::time::Duration::from_millis(200);

    let download_result: Result<(), String> = async {
        loop {
            if cancel_token.0.load(Ordering::SeqCst) {
                return Err("已取消下载".to_string());
            }
            let next_chunk = tokio::select! {
                chunk = resp.chunk() => chunk.map_err(|e| e.to_string())?,
                _ = cancel_token.1.notified() => return Err("已取消下载".to_string()),
            };
            let Some(chunk) = next_chunk else {
                break;
            };
            if !first_chunk_checked && !chunk.is_empty() {
                first_chunk_checked = true;
                if security::looks_like_html_or_executable(&chunk) {
                    return Err("检测到非音频内容（HTML 或可执行文件头），已中止下载".to_string());
                }
                detected_ext = detect_audio_ext_from_magic(&chunk);
            }
            downloaded += chunk.len() as u64;
            if downloaded > security::MAX_AUDIO_DOWNLOAD_BYTES {
                return Err("下载体积超出上限 (500 MB)，已中止".to_string());
            }
            file.write_all(&chunk).await.map_err(|e| e.to_string())?;
            if let Some(ref tid) = task_id {
                if last_emit.elapsed() >= std::time::Duration::from_millis(80) {
                    last_emit = std::time::Instant::now();
                    let percent = if total_bytes > 0 {
                        ((downloaded as f64 / total_bytes as f64) * 100.0).min(99.0) as u32
                    } else {
                        0
                    };
                    let _ = app.emit(
                        "download-progress",
                        serde_json::json!({
                            "taskId": tid,
                            "downloadedBytes": downloaded,
                            "totalBytes": total_bytes,
                            "percent": percent,
                        }),
                    );
                }
            }
        }
        if downloaded == 0 {
            return Err("下载响应为空".to_string());
        }
        file.flush().await.map_err(|e| e.to_string())?;
        Ok(())
    }
    .await;

    drop(file);
    if let Err(err) = download_result {
        // Explicit cancel or invalid content removes .part; transient network errors keep .part for resume
        let should_cleanup = cancel_token.0.load(Ordering::SeqCst)
            || err.contains("已取消下载")
            || err.contains("非音频内容")
            || err.contains("超出上限")
            || err.contains("响应为空");
        if should_cleanup {
            let _ = tokio::fs::remove_file(&part_path).await;
        }
        return Err(err);
    }

    // If resumed, inspect the beginning of the completed .part file for magic-byte extension correction
    if detected_ext.is_none() {
        if let Ok(mut f) = tokio::fs::File::open(&part_path).await {
            use tokio::io::AsyncReadExt;
            let mut head = [0u8; 16];
            if let Ok(n) = f.read(&mut head).await {
                detected_ext = detect_audio_ext_from_magic(&head[..n]);
            }
        }
    }

    let resolved_name = if let Some(real_ext) = detected_ext {
        if real_ext != req_ext && security::is_allowed_audio_ext(real_ext) {
            let stem = PathBuf::from(&final_name)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("track")
                .to_string();
            format!("{}.{}", stem, real_ext)
        } else {
            final_name
        }
    } else {
        final_name
    };

    let target = security::unique_non_overwriting_path(&target_dir, &resolved_name);
    if let Err(e) = tokio::fs::rename(&part_path, &target).await {
        let _ = tokio::fs::remove_file(&part_path).await;
        return Err(format!("保存音频文件失败: {}", e));
    }

    // Optionally embed audio metadata tags & cover art (best-effort; never fails the download)
    if let Some(meta) = metadata {
        if meta.embed_metadata.unwrap_or(true) {
            let cover_bytes = match meta.cover_url.as_deref() {
                Some(cu) if !cu.trim().is_empty() => fetch_cover_bytes_for_tag(cu).await,
                _ => None,
            };
            let target_for_tag = target.clone();
            let _ = tokio::task::spawn_blocking(move || {
                if let Err(e) = local_library::embed_downloaded_tags(
                    &target_for_tag,
                    meta.title.as_deref(),
                    meta.artist.as_deref(),
                    meta.album.as_deref(),
                    meta.track_number,
                    meta.lyrics.as_deref(),
                    cover_bytes,
                ) {
                    log::warn!("embed_downloaded_tags skipped for {:?}: {}", target_for_tag, e);
                }
            })
            .await;
        }
    }

    if let Some(ref tid) = task_id {
        let _ = app.emit(
            "download-progress",
            serde_json::json!({
                "taskId": tid,
                "downloadedBytes": downloaded,
                "totalBytes": if total_bytes > 0 { total_bytes } else { downloaded },
                "percent": 100,
            }),
        );
    }

    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
async fn download_and_verify_installer(
    url: String,
    filename: String,
    expected_sha256: String,
) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    use tokio::io::AsyncWriteExt;

    let expected = expected_sha256.trim().to_ascii_lowercase();
    if expected.len() != 64 || !expected.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("缺少有效的 SHA256 校验值，已拒绝下载安装包".to_string());
    }

    let parsed = security::validate_remote_url_ssrf(&url, true).await?;
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    if host != "github.com" || !parsed.path().starts_with("/wzyzy0v0/Melo-Music/releases/download/") {
        return Err("安全限制：仅允许从官方 GitHub Releases 下载安装包".to_string());
    }

    let safe_name: String = filename
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        .collect();
    if !safe_name.to_ascii_lowercase().ends_with(".exe") {
        return Err("安装包文件名不合法".to_string());
    }

    let update_dir = std::env::temp_dir().join("MeloUpdates");
    tokio::fs::create_dir_all(&update_dir)
        .await
        .map_err(|e| e.to_string())?;
    let target = update_dir.join(&safe_name);
    let part = update_dir.join(format!("{}.part", safe_name));

    let mut resp = security::safe_get_following_redirects(
        &url,
        true,
        std::time::Duration::from_secs(300),
    )
    .await?;
    if !resp.status().is_success() {
        return Err(format!("下载安装包失败: HTTP {}", resp.status()));
    }

    let mut file = tokio::fs::File::create(&part)
        .await
        .map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut total: u64 = 0;

    let res: Result<(), String> = async {
        while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
            total += chunk.len() as u64;
            if total > security::MAX_INSTALLER_DOWNLOAD_BYTES {
                return Err("安装包体积超出预期上限".to_string());
            }
            hasher.update(&chunk);
            file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        }
        file.flush().await.map_err(|e| e.to_string())?;
        Ok(())
    }
    .await;
    drop(file);

    if let Err(err) = res {
        let _ = tokio::fs::remove_file(&part).await;
        return Err(err);
    }

    let actual = hex::encode(hasher.finalize());
    if actual != expected {
        let _ = tokio::fs::remove_file(&part).await;
        return Err(format!(
            "安装包 SHA256 校验失败，已自动删除并阻止打开（预期 {}，实际 {}）",
            &expected[..12],
            &actual[..12]
        ));
    }

    let _ = tokio::fs::remove_file(&target).await;
    tokio::fs::rename(&part, &target)
        .await
        .map_err(|e| format!("保存校验后的安装包失败: {}", e))?;

    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
fn reveal_in_explorer(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(format!("/select,{}", path))
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
    }
    Ok(())
}

#[tauri::command]
fn open_download_folder(state: State<'_, AppState>) -> Result<String, String> {
    let music_dir = state.access.canonical_download_dir();
    let _ = std::fs::create_dir_all(&music_dir);
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(&music_dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(music_dir.to_string_lossy().to_string())
}

#[tauri::command]
fn set_download_dir(
    app: AppHandle,
    state: State<'_, AppState>,
    dir: String,
) -> Result<String, String> {
    let trimmed = dir.trim();
    if trimmed.is_empty() {
        return Err("下载目录不能为空".to_string());
    }
    let canon = state.access.set_download_dir(PathBuf::from(trimmed))?;
    let _ = app.asset_protocol_scope().allow_directory(&canon, true);

    let app_data_dir = app
        .path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("Melo"));
    let _ = std::fs::create_dir_all(&app_data_dir);
    let _ = std::fs::write(
        app_data_dir.join("download_dir.txt"),
        canon.to_string_lossy().as_bytes(),
    );
    Ok(canon.to_string_lossy().to_string())
}

#[tauri::command]
fn get_cache_info(app: AppHandle, state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    let app_data_dir = app
        .path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("Melo"));
    let mut total_bytes: u64 = 0;
    let mut file_count: u64 = 0;
    for sub in ["smtc_covers", "local_covers"] {
        let dir = app_data_dir.join(sub);
        if dir.exists() {
            for entry in walkdir::WalkDir::new(dir).into_iter().filter_map(|e| e.ok()) {
                if entry.path().is_file() {
                    file_count += 1;
                    total_bytes += entry.metadata().map(|m| m.len()).unwrap_or(0);
                }
            }
        }
    }
    let download_dir = state.access.canonical_download_dir();
    let display_dir = download_dir.to_string_lossy();
    let clean_dir = display_dir.strip_prefix(r"\\?\").unwrap_or(&display_dir);
    Ok(serde_json::json!({
        "cacheBytes": total_bytes,
        "cacheFiles": file_count,
        "downloadDir": clean_dir
    }))
}

#[tauri::command]
fn clear_cover_cache(app: AppHandle) -> Result<(), String> {
    let app_data_dir = app
        .path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("Melo"));
    for sub in ["smtc_covers", "local_covers"] {
        let dir = app_data_dir.join(sub);
        if dir.exists() {
            let _ = std::fs::remove_dir_all(&dir);
            let _ = std::fs::create_dir_all(&dir);
        }
    }
    Ok(())
}

#[tauri::command]
fn prune_cover_cache(app: AppHandle, max_bytes: u64) -> Result<(), String> {
    if max_bytes == 0 {
        return Ok(());
    }
    let cover_limit = (max_bytes / 10).max(64 * 1024 * 1024);
    let app_data_dir = app
        .path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("Melo"));
    let mut entries: Vec<(PathBuf, u64, std::time::SystemTime)> = Vec::new();
    let mut total: u64 = 0;
    for sub in ["smtc_covers", "local_covers"] {
        let dir = app_data_dir.join(sub);
        if dir.exists() {
            for entry in walkdir::WalkDir::new(dir).into_iter().filter_map(|e| e.ok()) {
                if entry.path().is_file() {
                    if let Ok(meta) = entry.metadata() {
                        let sz = meta.len();
                        let mtime = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                        total += sz;
                        entries.push((entry.path().to_path_buf(), sz, mtime));
                    }
                }
            }
        }
    }
    if total <= cover_limit {
        return Ok(());
    }
    entries.sort_by_key(|e| e.2);
    for (p, sz, _) in entries {
        if total <= cover_limit {
            break;
        }
        if std::fs::remove_file(p).is_ok() {
            total = total.saturating_sub(sz);
        }
    }
    Ok(())
}

#[tauri::command]
fn list_audio_output_devices() -> Vec<AudioOutputDevice> {
    audio_devices::list_audio_output_devices()
}

#[tauri::command]
fn set_audio_output_device(device_id: String) -> Result<(), String> {
    audio_devices::set_default_audio_output_device(&device_id)
}

#[tauri::command]
fn set_global_hotkeys(
    state: State<'_, AppState>,
    enabled: bool,
    bindings: Vec<HotkeyBinding>,
) -> HotkeyApplyResult {
    state.global_hotkeys.update(enabled, bindings)
}

#[tauri::command]
fn move_file_to_trash(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let p = state.access.validate_trash_target(&path)?;
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::Shell::{
            SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_SILENT, FO_DELETE,
            SHFILEOPSTRUCTW,
        };
        let mut wide: Vec<u16> = p.as_os_str().encode_wide().collect();
        wide.push(0);
        wide.push(0); // Double null-terminated as required by SHFileOperationW
        let mut op = SHFILEOPSTRUCTW {
            hwnd: HWND(std::ptr::null_mut()),
            wFunc: FO_DELETE,
            pFrom: PCWSTR(wide.as_ptr()),
            pTo: PCWSTR::null(),
            fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT).0 as u16,
            fAnyOperationsAborted: Default::default(),
            hNameMappings: std::ptr::null_mut(),
            lpszProgressTitle: PCWSTR::null(),
        };
        let rc = unsafe { SHFileOperationW(&mut op) };
        if rc != 0 {
            return Err(format!("移入回收站失败 (错误码 {})", rc));
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::fs::remove_file(&p).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn write_text_file(state: State<'_, AppState>, path: String, content: String) -> Result<(), String> {
    let valid = state.access.validate_text_write(&path, content.len())?;
    std::fs::write(&valid, content.as_bytes()).map_err(|e| format!("写入文件失败: {}", e))
}

#[tauri::command]
fn write_text_file_in_dir(
    state: State<'_, AppState>,
    dir: String,
    filename: String,
    content: String,
) -> Result<String, String> {
    if content.len() > security::MAX_TEXT_FILE_BYTES {
        return Err("写入内容超出大小上限 (20 MB)".to_string());
    }
    let valid = state.access.validate_batch_export_target(&dir, &filename)?;
    std::fs::write(&valid, content.as_bytes()).map_err(|e| format!("写入文件失败: {}", e))?;
    Ok(valid.to_string_lossy().to_string())
}

#[tauri::command]
fn read_text_file(state: State<'_, AppState>, path: String) -> Result<String, String> {
    let valid = state.access.validate_text_read(&path)?;
    std::fs::read_to_string(&valid).map_err(|e| format!("读取文件失败: {}", e))
}

#[tauri::command]
async fn pick_text_file_for_read(
    app: AppHandle,
    state: State<'_, AppState>,
    title: Option<String>,
    extensions: Option<Vec<String>>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let exts = extensions.unwrap_or_else(|| vec!["json".to_string()]);
    let ext_refs: Vec<&str> = exts.iter().map(|s| s.as_str()).collect();
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut builder = app.dialog().file();
    if let Some(t) = title {
        builder = builder.set_title(&t);
    }
    if !ext_refs.is_empty() {
        builder = builder.add_filter("受支持文件", &ext_refs);
    }
    builder.pick_file(move |file_path| {
        let _ = tx.send(file_path.and_then(|fp| fp.into_path().ok()));
    });
    match rx.await.map_err(|e| e.to_string())? {
        Some(p) => {
            let canon = state.access.approve_read_file(&p)?;
            Ok(Some(canon.to_string_lossy().to_string()))
        }
        None => Ok(None),
    }
}

#[tauri::command]
async fn pick_text_file_for_write(
    app: AppHandle,
    state: State<'_, AppState>,
    title: Option<String>,
    default_name: Option<String>,
    extensions: Option<Vec<String>>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let exts = extensions.unwrap_or_else(|| vec!["json".to_string()]);
    let ext_refs: Vec<&str> = exts.iter().map(|s| s.as_str()).collect();
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut builder = app.dialog().file();
    if let Some(t) = title {
        builder = builder.set_title(&t);
    }
    if let Some(name) = default_name {
        builder = builder.set_file_name(&name);
    }
    if !ext_refs.is_empty() {
        builder = builder.add_filter("受支持文件", &ext_refs);
    }
    builder.save_file(move |file_path| {
        let _ = tx.send(file_path.and_then(|fp| fp.into_path().ok()));
    });
    match rx.await.map_err(|e| e.to_string())? {
        Some(p) => {
            let canon = state.access.approve_write_file(&p)?;
            Ok(Some(canon.to_string_lossy().to_string()))
        }
        None => Ok(None),
    }
}

#[tauri::command]
async fn pick_dir_for_export(
    app: AppHandle,
    state: State<'_, AppState>,
    title: Option<String>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut builder = app.dialog().file();
    if let Some(t) = title {
        builder = builder.set_title(&t);
    }
    builder.pick_folder(move |dir_path| {
        let _ = tx.send(dir_path.and_then(|fp| fp.into_path().ok()));
    });
    match rx.await.map_err(|e| e.to_string())? {
        Some(p) => {
            let canon = state.access.approve_write_dir(&p)?;
            Ok(Some(canon.to_string_lossy().to_string()))
        }
        None => Ok(None),
    }
}

#[tauri::command]
async fn pick_cover_image_file(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("选择专辑封面图片")
        .add_filter("图片文件", &["jpg", "jpeg", "png", "webp", "gif", "bmp"])
        .pick_file(move |file_path| {
            let _ = tx.send(file_path.and_then(|fp| fp.into_path().ok()));
        });
    match rx.await.map_err(|e| e.to_string())? {
        Some(p) => {
            let canon = state.access.approve_cover_file(&p)?;
            let _ = app.asset_protocol_scope().allow_file(&canon);
            Ok(Some(canon.to_string_lossy().to_string()))
        }
        None => Ok(None),
    }
}

#[tauri::command]
fn set_mini_mode(app: AppHandle, state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };
    if enabled {
        let _ = window.unmaximize();
        if let (Ok(pos), Ok(size)) = (window.outer_position(), window.inner_size()) {
            if let Ok(mut guard) = state.mini_restore_bounds.lock() {
                if guard.is_none() {
                    *guard = Some((pos.x, pos.y, size.width, size.height));
                }
            }
        }
        let _ = window.set_min_size(Some(tauri::LogicalSize::new(300.0, 96.0)));
        let _ = window.set_size(tauri::LogicalSize::new(360.0, 126.0));
        let _ = window.set_always_on_top(true);
    } else {
        let _ = window.set_always_on_top(false);
        let _ = window.set_min_size(Some(tauri::LogicalSize::new(980.0, 660.0)));
        let saved = state.mini_restore_bounds.lock().ok().and_then(|mut g| g.take());
        if let Some((x, y, w, h)) = saved {
            let _ = window.set_size(tauri::PhysicalSize::new(w.max(980), h.max(660)));
            let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
        } else {
            let _ = window.set_size(tauri::LogicalSize::new(1280.0, 820.0));
        }
    }
    Ok(())
}

#[tauri::command]
fn set_window_backdrop(app: AppHandle, mode: String, dark: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use window_vibrancy::{
            apply_acrylic, apply_mica, apply_tabbed, clear_acrylic, clear_mica, clear_tabbed,
        };
        if let Some(window) = app.get_webview_window("main") {
            if let Ok(hwnd) = window.hwnd() {
                use windows::Win32::Foundation::HWND;
                use windows::Win32::Graphics::Dwm::DwmSetWindowAttribute;
                let use_dark: u32 = if dark { 1 } else { 0 };
                unsafe {
                    let _ = DwmSetWindowAttribute(
                        HWND(hwnd.0),
                        windows::Win32::Graphics::Dwm::DWMWA_USE_IMMERSIVE_DARK_MODE,
                        &use_dark as *const u32 as *const std::ffi::c_void,
                        std::mem::size_of::<u32>() as u32,
                    );
                }
            }
            let _ = clear_mica(&window);
            let _ = clear_tabbed(&window);
            let _ = clear_acrylic(&window);
            match mode.as_str() {
                "mica" => {
                    if apply_mica(&window, Some(dark)).is_err() {
                        let _ = apply_acrylic(&window, Some((18, 18, 22, 200)));
                    }
                }
                "mica-alt" => {
                    if apply_tabbed(&window, Some(dark)).is_err() {
                        let _ = apply_mica(&window, Some(dark));
                    }
                }
                "acrylic" => {
                    let tint = if dark {
                        (20, 20, 24, 195)
                    } else {
                        (245, 245, 248, 190)
                    };
                    let _ = apply_acrylic(&window, Some(tint));
                }
                _ => {}
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, mode, dark);
    }
    Ok(())
}

#[tauri::command]
fn probe_wasapi_exclusive(
    device_id: Option<String>,
    sample_rate_hz: Option<u32>,
    bit_depth: Option<u16>,
) -> wasapi_exclusive::WasapiExclusiveProbe {
    wasapi_exclusive::probe_wasapi_exclusive(device_id, sample_rate_hz, bit_depth)
}

#[tauri::command]
async fn audio_engine_play(
    app: AppHandle,
    spec: audio_engine::source::AudioSourceSpec,
    device_id: Option<String>,
    output_mode: Option<audio_engine::wasapi_out::EngineOutputMode>,
    start_ms: Option<u64>,
    transition: Option<audio_engine::mixer::TransitionPlan>,
) -> Result<audio_engine::AudioEngineStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        audio_engine::controller().play(
            &app,
            spec,
            device_id,
            output_mode.unwrap_or(audio_engine::wasapi_out::EngineOutputMode::Shared),
            start_ms.unwrap_or(0),
            transition,
        )
    })
    .await
    .map_err(|e| format!("音频播放任务异常: {e}"))?
}

#[tauri::command]
fn audio_engine_preload_next(spec: audio_engine::source::AudioSourceSpec) {
    audio_engine::controller().preload_next(spec);
}

#[tauri::command]
async fn audio_ml_status() -> Result<audio_engine::melo_ml::MeloMlStatus, String> {
    tauri::async_runtime::spawn_blocking(audio_engine::melo_ml::get_status)
        .await
        .map_err(|e| format!("读取模型状态异常: {e}"))
}

#[tauri::command]
async fn audio_ml_analyze_track(
    spec: audio_engine::source::AudioSourceSpec,
) -> Result<audio_engine::melo_ml::TrackAcousticProfile, String> {
    tauri::async_runtime::spawn_blocking(move || audio_engine::melo_ml::analyze_track_profile(&spec))
        .await
        .map_err(|e| format!("音频特征分析异常: {e}"))?
}

#[tauri::command]
async fn audio_ml_plan_transition(
    current_spec: Option<audio_engine::source::AudioSourceSpec>,
    next_spec: Option<audio_engine::source::AudioSourceSpec>,
    current_track_id: String,
    next_track_id: String,
    current_duration_sec: Option<f32>,
    next_duration_sec: Option<f32>,
    same_artist: bool,
    fallback_crossfade_sec: Option<f32>,
) -> Result<audio_engine::melo_ml::MeloFluxPlanResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let prof_a = audio_engine::melo_ml::get_cached_profile(&current_track_id)
            .or_else(|| {
                current_spec
                    .as_ref()
                    .and_then(|s| audio_engine::melo_ml::analyze_track_profile(s).ok())
            })
            .unwrap_or_else(|| {
                audio_engine::melo_ml::TrackAcousticProfile::fallback(
                    current_track_id,
                    current_duration_sec.unwrap_or(210.0),
                )
            });

        let prof_b = audio_engine::melo_ml::get_cached_profile(&next_track_id)
            .or_else(|| {
                next_spec
                    .as_ref()
                    .and_then(|s| audio_engine::melo_ml::analyze_track_profile(s).ok())
            })
            .unwrap_or_else(|| {
                audio_engine::melo_ml::TrackAcousticProfile::fallback(
                    next_track_id,
                    next_duration_sec.unwrap_or(210.0),
                )
            });

        audio_engine::melo_ml::plan_meloflux_transition(
            &prof_a,
            &prof_b,
            same_artist,
            fallback_crossfade_sec.unwrap_or(4.0),
        )
    })
    .await
    .map_err(|e| format!("MeloFlux 过渡规划异常: {e}"))
}

#[tauri::command]
async fn audio_ml_rank_flow(
    req: audio_engine::melo_ml::FlowRankRequest,
) -> Result<Vec<audio_engine::melo_ml::FlowRankScoredItem>, String> {
    tauri::async_runtime::spawn_blocking(move || audio_engine::melo_ml::rank_flow_candidates(&req))
        .await
        .map_err(|e| format!("FlowRank 排序异常: {e}"))
}

#[tauri::command]
fn clap_get_status() -> audio_engine::clap_engine::ClapComponentStatus {
    audio_engine::clap_engine::get_status()
}

#[tauri::command]
fn clap_set_enabled(enabled: bool) -> audio_engine::clap_engine::ClapComponentStatus {
    audio_engine::clap_engine::set_enabled(enabled)
}

#[tauri::command]
async fn clap_download_component(
    app: AppHandle,
    config: Option<audio_engine::clap_engine::ClapDownloadConfig>,
) -> Result<audio_engine::clap_engine::ClapComponentStatus, String> {
    audio_engine::clap_engine::download_component(app, config).await
}

#[tauri::command]
fn clap_cancel_download() -> audio_engine::clap_engine::ClapComponentStatus {
    audio_engine::clap_engine::cancel_download()
}

#[tauri::command]
fn clap_import_local_file(
    source_path: String,
) -> Result<audio_engine::clap_engine::ClapComponentStatus, String> {
    audio_engine::clap_engine::import_local_file(&source_path)
}

#[tauri::command]
fn clap_start_extraction(
    app: AppHandle,
    tracks: Vec<audio_engine::clap_engine::ClapExtractTrackItem>,
) -> Result<audio_engine::clap_engine::ClapComponentStatus, String> {
    audio_engine::clap_engine::start_batch_extraction(app, tracks)
}

#[tauri::command]
fn clap_pause_extraction(paused: bool) -> audio_engine::clap_engine::ClapComponentStatus {
    audio_engine::clap_engine::pause_extraction(paused)
}

#[tauri::command]
fn clap_uninstall() -> Result<audio_engine::clap_engine::ClapComponentStatus, String> {
    audio_engine::clap_engine::uninstall()
}

#[tauri::command]
async fn cloud_sync_push(
    config: server::components_ext::CloudSyncConfig,
    payload_json: String,
) -> Result<server::components_ext::CloudSyncPushResult, String> {
    server::components_ext::cloud_sync_push(config, payload_json).await
}

#[tauri::command]
async fn cloud_sync_pull(
    config: server::components_ext::CloudSyncConfig,
) -> Result<String, String> {
    server::components_ext::cloud_sync_pull(config).await
}

#[tauri::command]
async fn lighting_push_color(
    config: server::components_ext::AmbientLightingConfig,
    r: u8,
    g: u8,
    b: u8,
) -> Result<Vec<String>, String> {
    server::components_ext::lighting_push_color(config, r, g, b).await
}

#[tauri::command]
fn read_font_file_data_url(path: String) -> Result<String, String> {
    use base64::Engine as _;
    let p = std::path::Path::new(path.trim());
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let mime = match ext.as_str() {
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        _ => return Err("仅支持 .ttf / .otf / .woff2 / .woff 字体文件".to_string()),
    };
    let meta = std::fs::metadata(p).map_err(|e| format!("无法读取字体文件: {e}"))?;
    if meta.len() > 36 * 1024 * 1024 {
        return Err("字体文件过大（上限 36 MB）".to_string());
    }
    let bytes = std::fs::read(p).map_err(|e| format!("读取字体失败: {e}"))?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:{mime};base64,{b64}"))
}

#[tauri::command]
fn audio_engine_pause() {
    audio_engine::controller().pause();
}

#[tauri::command]
fn audio_engine_resume() {
    audio_engine::controller().resume();
}

#[tauri::command]
fn audio_engine_seek(position_ms: u64) {
    audio_engine::controller().seek(position_ms);
}

#[tauri::command]
fn audio_engine_set_volume(volume: f32) {
    audio_engine::controller().set_volume(volume);
}

#[tauri::command]
fn audio_engine_set_muted(muted: bool) {
    audio_engine::controller().set_muted(muted);
}

#[tauri::command]
fn audio_engine_set_dsp(config: audio_engine::dsp::DspConfig) {
    audio_engine::controller().set_dsp(config);
}

#[tauri::command]
fn audio_engine_set_playback_rate(rate: f32, preserve_pitch: bool) {
    audio_engine::controller().set_playback_rate(rate, preserve_pitch);
}

#[tauri::command]
fn audio_engine_set_ab_loop(loop_range: Option<audio_engine::mixer::AbLoopRange>) {
    audio_engine::controller().set_ab_loop(loop_range);
}

#[tauri::command]
async fn audio_engine_set_output_device(
    device_id: Option<String>,
    output_mode: Option<audio_engine::wasapi_out::EngineOutputMode>,
) -> Result<Option<audio_engine::AudioEngineStatus>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        audio_engine::controller().set_output(
            device_id,
            output_mode.unwrap_or(audio_engine::wasapi_out::EngineOutputMode::Shared),
        )
    })
    .await
    .map_err(|e| format!("切换输出设备异常: {e}"))?
}

#[tauri::command]
async fn audio_engine_set_exclusive(
    enabled: bool,
    device_id: Option<String>,
) -> Result<Option<audio_engine::AudioEngineStatus>, String> {
    let mode = if enabled {
        audio_engine::wasapi_out::EngineOutputMode::Exclusive
    } else {
        audio_engine::wasapi_out::EngineOutputMode::Shared
    };
    tauri::async_runtime::spawn_blocking(move || audio_engine::controller().set_output(device_id, mode))
        .await
        .map_err(|e| format!("切换独占模式异常: {e}"))?
}

#[tauri::command]
fn audio_engine_set_spectrum_enabled(enabled: bool) {
    audio_engine::controller().set_spectrum_enabled(enabled);
}

#[tauri::command]
async fn audio_engine_extract_waveform(
    spec: audio_engine::source::AudioSourceSpec,
    bins: Option<usize>,
) -> Result<Vec<f32>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        audio_engine::controller().extract_waveform(spec, bins.unwrap_or(96))
    })
    .await
    .map_err(|e| format!("波形提取任务异常: {e}"))?
}

#[tauri::command]
fn audio_engine_stop() {
    audio_engine::stop_global();
}

#[tauri::command]
fn open_windows_sound_settings() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("rundll32.exe")
            .args(["shell32.dll,Control_RunDLL", "mmsys.cpl,,0"])
            .spawn()
            .map_err(|e| format!("无法打开 Windows 声音设置: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
fn get_sidecar_status(state: State<'_, AppState>) -> SidecarStatus {
    state.sidecar.status()
}

#[tauri::command]
fn get_sidecar_token() -> String {
    sidecar::current_sidecar_token()
}

#[tauri::command]
fn get_terms_accepted_version() -> Option<String> {
    dpapi::load_terms_accepted_version()
}

#[tauri::command]
fn save_terms_accepted_version(version: String) -> Result<(), String> {
    dpapi::save_terms_accepted_version(&version)
}

#[cfg(target_os = "windows")]
fn ensure_single_instance() -> Option<isize> {
    use std::ffi::c_void;
    use windows::core::w;
    use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS, HWND, LPARAM, WPARAM};
    use windows::Win32::System::Threading::CreateMutexW;
    use windows::Win32::UI::WindowsAndMessaging::{
        AllowSetForegroundWindow, IsWindow, PostMessageW, RegisterWindowMessageW, HWND_BROADCAST,
    };

    unsafe {
        let Ok(handle) = CreateMutexW(None, false, w!("Local\\MeloMusicSingleInstanceMutex")) else {
            return Some(0);
        };
        if GetLastError() == ERROR_ALREADY_EXISTS {
            let msg = RegisterWindowMessageW(w!("MeloMusicActivateExistingWindow"));
            let marker = std::env::temp_dir().join("melo_main_hwnd.txt");
            let mut woke_direct = false;
            if let Ok(text) = std::fs::read_to_string(&marker) {
                let mut parts = text.trim().split(':');
                if let (Some(h_str), Some(p_str)) = (parts.next(), parts.next()) {
                    if let (Ok(h_raw), Ok(pid)) = (h_str.parse::<isize>(), p_str.parse::<u32>()) {
                        let target = HWND(h_raw as *mut c_void);
                        if h_raw != 0 && IsWindow(target).as_bool() {
                            let _ = AllowSetForegroundWindow(pid);
                            if msg != 0 {
                                let _ = PostMessageW(target, msg, WPARAM(0), LPARAM(0));
                            }
                            woke_direct = true;
                        }
                    }
                }
            }
            if !woke_direct && msg != 0 {
                let _ = PostMessageW(HWND_BROADCAST, msg, WPARAM(0), LPARAM(0));
            }
            let _ = windows::Win32::Foundation::CloseHandle(handle);
            return None;
        }
        Some(handle.0 as isize)
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "windows")]
    let _single_instance_guard = match ensure_single_instance() {
        Some(h) => h,
        None => return,
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_local_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("Melo"));
            // Spawn sidecar immediately so Node cold-start runs in parallel with tray/window/Mica setup
            let sidecar = SidecarManager::spawn(&app_data_dir);
            let smtc_cache = app_data_dir.join("smtc_covers");
            let local_cover_cache = app_data_dir.join("local_covers");
            let default_download_dir = std::env::var("USERPROFILE")
                .map(|p| PathBuf::from(p).join("Music").join("MeloMusic"))
                .unwrap_or_else(|_| std::env::temp_dir().join("MeloMusic"));
            let download_dir = std::fs::read_to_string(app_data_dir.join("download_dir.txt"))
                .ok()
                .map(|s| PathBuf::from(s.trim()))
                .filter(|p| !p.as_os_str().is_empty() && p.parent().is_some())
                .unwrap_or(default_download_dir);
            let _ = std::fs::create_dir_all(&local_cover_cache);
            let _ = std::fs::create_dir_all(&download_dir);
            // Minimal assetProtocol grants: only cover cache & download folder (never app_data_dir credentials)
            let asset_scope = app.asset_protocol_scope();
            if let Ok(canon_covers) = std::fs::canonicalize(&local_cover_cache) {
                let _ = asset_scope.allow_directory(&canon_covers, true);
            }
            if let Ok(canon_dl) = std::fs::canonicalize(&download_dir) {
                let _ = asset_scope.allow_directory(&canon_dl, true);
            }
            let access = AccessRegistry::new(download_dir, local_cover_cache.clone());

            let smtc = SmtcManager::new(app.handle().clone(), smtc_cache);
            let desktop_lyrics = DesktopLyricsManager::new(app.handle().clone());
            let external_smtc = ExternalSmtcWatcher::new(app.handle().clone());
            let discord_rpc = DiscordRpcManager::new();
            let global_hotkeys = GlobalHotkeyManager::new(app.handle().clone());

            let tray_builder = TrayIconBuilder::with_id("melo-tray")
                .tooltip("Melo")
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| match event {
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    }
                    | TrayIconEvent::DoubleClick {
                        button: MouseButton::Left,
                        ..
                    } => {
                        let app_handle = tray.app_handle().clone();
                        let app_for_cb = app_handle.clone();
                        let _ = app_handle.run_on_main_thread(move || {
                            hide_tray_menu_window(&app_for_cb);
                            show_main_window(&app_for_cb);
                        });
                    }
                    TrayIconEvent::Click {
                        button: MouseButton::Right,
                        button_state: MouseButtonState::Up,
                        position,
                        ..
                    } => {
                        let app_handle = tray.app_handle().clone();
                        let app_for_cb = app_handle.clone();
                        let _ = app_handle.run_on_main_thread(move || {
                            toggle_or_show_tray_menu(&app_for_cb, position);
                        });
                    }
                    _ => {}
                });

            let sys_theme = get_system_theme_colors();
            let tinted_icon = build_adaptive_logo_icon(&sys_theme);
            let _tray = tray_builder.icon(tinted_icon.clone()).build(app)?;

            app.manage(AppState {
                smtc,
                desktop_lyrics,
                external_smtc,
                discord_rpc,
                global_hotkeys,
                cover_cache_dir: local_cover_cache,
                access,
                sidecar,
                close_to_tray: AtomicBool::new(true),
                is_quitting: AtomicBool::new(false),
                tray_state: Mutex::new(TrayMenuState {
                    is_dark: sys_theme.is_dark,
                    ..Default::default()
                }),
                tray_shown_at: Mutex::new(None),
                mini_restore_bounds: Mutex::new(None),
                download_cancels: Mutex::new(std::collections::HashMap::new()),
            });

            #[cfg(target_os = "windows")]
            if let Some(tray_win) = app.get_webview_window("tray-menu") {
                apply_tray_menu_vibrancy(&tray_win, sys_theme.is_dark);
            }

            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_icon(tinted_icon);
                #[cfg(target_os = "windows")]
                if let Ok(hwnd) = window.hwnd() {
                    taskbar_thumb::init(hwnd.0 as isize, app.handle().clone());
                }
            }

            // Apply Windows 11 Mica material on startup
            #[cfg(target_os = "windows")]
            {
                use window_vibrancy::{apply_acrylic, apply_mica};
                if let Some(window) = app.get_webview_window("main") {
                    if apply_mica(&window, Some(true)).is_err() {
                        let _ = apply_acrylic(&window, Some((24, 24, 28, 175)));
                    }
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "tray-menu" {
                match event {
                    tauri::WindowEvent::Focused(false) => {
                        let state = window.state::<AppState>();
                        let recently_shown = state
                            .tray_shown_at
                            .lock()
                            .ok()
                            .and_then(|g| *g)
                            .map(|t| t.elapsed() < std::time::Duration::from_millis(400))
                            .unwrap_or(false);
                        if !recently_shown {
                            let _ = window.hide();
                        }
                    }
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        let state = window.state::<AppState>();
                        if !state.is_quitting.load(Ordering::SeqCst) {
                            api.prevent_close();
                            let _ = window.hide();
                        }
                    }
                    _ => {}
                }
                return;
            }
            if window.label() == "main" {
                match event {
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        let state = window.state::<AppState>();
                        let quitting = state.is_quitting.load(Ordering::SeqCst);
                        let to_tray = state.close_to_tray.load(Ordering::SeqCst);
                        if !quitting && to_tray {
                            api.prevent_close();
                            let _ = window.hide();
                            enter_background_low_memory(window.app_handle());
                        } else {
                            state.is_quitting.store(true, Ordering::SeqCst);
                            audio_engine::stop_global();
                            state.smtc.clear();
                            state.desktop_lyrics.shutdown();
                            state.discord_rpc.clear();
                            state.global_hotkeys.shutdown();
                            state.sidecar.shutdown();
                            taskbar_thumb::cleanup();
                            for (label, win) in window.app_handle().webview_windows() {
                                if label != "main" {
                                    let _ = win.destroy();
                                }
                            }
                        }
                    }
                    tauri::WindowEvent::Focused(focused) => {
                        if *focused {
                            leave_background_low_memory(window.app_handle());
                        }
                    }
                    tauri::WindowEvent::Resized(_) => {
                        if window.is_minimized().unwrap_or(false) {
                            enter_background_low_memory(window.app_handle());
                        }
                    }
                    tauri::WindowEvent::Destroyed => {
                        let state = window.state::<AppState>();
                        audio_engine::stop_global();
                        state.smtc.clear();
                        state.desktop_lyrics.shutdown();
                        state.discord_rpc.clear();
                        state.sidecar.shutdown();
                        taskbar_thumb::cleanup();
                    }
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_system_theme,
            get_sidecar_status,
            get_sidecar_token,
            get_terms_accepted_version,
            save_terms_accepted_version,
            probe_wasapi_exclusive,
            audio_engine_play,
            audio_engine_preload_next,
            audio_ml_status,
            audio_ml_analyze_track,
            audio_ml_plan_transition,
            audio_ml_rank_flow,
            clap_get_status,
            clap_set_enabled,
            clap_download_component,
            clap_cancel_download,
            clap_import_local_file,
            clap_start_extraction,
            clap_pause_extraction,
            clap_uninstall,
            cloud_sync_push,
            cloud_sync_pull,
            lighting_push_color,
            read_font_file_data_url,
            audio_engine_pause,
            audio_engine_resume,
            audio_engine_seek,
            audio_engine_set_volume,
            audio_engine_set_muted,
            audio_engine_set_dsp,
            audio_engine_set_playback_rate,
            audio_engine_set_ab_loop,
            audio_engine_set_output_device,
            audio_engine_set_exclusive,
            audio_engine_set_spectrum_enabled,
            audio_engine_extract_waveform,
            audio_engine_stop,
            open_windows_sound_settings,
            set_desktop_lyrics_config,
            update_desktop_lyrics_line,
            set_desktop_lyrics_timeline,
            sync_desktop_lyrics_clock,
            set_desktop_lyrics_accent,
            set_desktop_lyrics_cover,
            get_flow_palette,
            update_taskbar_thumbnail_state,
            set_external_smtc_enabled,
            set_discord_rpc_config,
            update_discord_rpc_activity,
            get_desktop_lyrics_config,
            set_close_to_tray,
            get_tray_menu_state,
            hide_tray_menu,
            tray_menu_action,
            quit_app,
            smtc_update_metadata,
            smtc_update_playback,
            smtc_clear,
            smtc_get_status,
            scan_local_music,
            get_local_lyrics,
            write_local_track_tags,
            download_audio_file,
            cancel_audio_download,
            save_downloaded_lyrics,
            download_and_verify_installer,
            reveal_in_explorer,
            open_download_folder,
            set_download_dir,
            get_cache_info,
            clear_cover_cache,
            prune_cover_cache,
            set_mini_mode,
            list_audio_output_devices,
            set_audio_output_device,
            set_global_hotkeys,
            move_file_to_trash,
            write_text_file,
            write_text_file_in_dir,
            read_text_file,
            pick_text_file_for_read,
            pick_text_file_for_write,
            pick_dir_for_export,
            pick_cover_image_file,
            set_window_backdrop,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Melo");
}

#[cfg(test)]
mod download_tests {
    use super::*;

    #[test]
    fn detects_audio_magic_bytes() {
        assert_eq!(detect_audio_ext_from_magic(b"fLaC\x00\x00\x00\x22"), Some("flac"));
        assert_eq!(detect_audio_ext_from_magic(b"ID3\x04\x00"), Some("mp3"));
        assert_eq!(detect_audio_ext_from_magic(&[0xFF, 0xFB, 0x90, 0x00]), Some("mp3"));
        assert_eq!(
            detect_audio_ext_from_magic(b"\x00\x00\x00\x18ftypM4A "),
            Some("m4a")
        );
        assert_eq!(detect_audio_ext_from_magic(b"OggS\x00\x02"), Some("ogg"));
        assert_eq!(
            detect_audio_ext_from_magic(b"RIFF\x24\x00\x00\x00WAVEfmt "),
            Some("wav")
        );
        assert_eq!(detect_audio_ext_from_magic(b"<html>nope"), None);
    }

    #[test]
    fn builds_netease_edge_rewrite_and_fallback_candidates() {
        let cands = build_download_candidates("https://m804.music.126.net/abc/song.flac?k=1");
        assert!(!cands.is_empty());
        assert_eq!(cands[0].0, "https://m801.music.126.net/abc/song.flac?k=1");
        assert_eq!(cands[0].1, Some("https://music.163.com/"));
        assert!(cands.iter().any(|(u, _)| u == "http://m801.music.126.net/abc/song.flac?k=1"));
        assert!(cands.iter().any(|(u, _)| u == "https://m701.music.126.net/abc/song.flac?k=1"));
    }

    #[test]
    fn deterministic_part_path_is_stable() {
        let dir = PathBuf::from("C:\\tmp");
        let a = deterministic_part_path(&dir, "Artist - Song.flac");
        let b = deterministic_part_path(&dir, "Artist - Song.flac");
        let c = deterministic_part_path(&dir, "Artist - Other.flac");
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert!(a.to_string_lossy().ends_with(".part"));
    }
}
