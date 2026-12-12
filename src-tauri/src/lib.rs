mod apple_music;
mod desktop_lyrics;
mod discord_rpc;
mod external_smtc;
mod local_library;
mod qq_music;
mod smtc;
mod theme;

use apple_music::AppleBridgeStore;
use desktop_lyrics::{DesktopLyricsConfig, DesktopLyricsManager, SyncLyricLine};
use discord_rpc::DiscordRpcManager;
use external_smtc::ExternalSmtcWatcher;
use local_library::LocalTrack;
use smtc::{SmtcManager, SmtcStatus, SmtcTrackMetadata};
use theme::{build_tinted_logo_icon, get_system_theme_colors, SystemThemeColors};
use std::path::PathBuf;
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State};

struct AppState {
    smtc: SmtcManager,
    desktop_lyrics: DesktopLyricsManager,
    external_smtc: ExternalSmtcWatcher,
    discord_rpc: DiscordRpcManager,
    apple: AppleBridgeStore,
    cover_cache_dir: PathBuf,
    sidecar_child: Mutex<Option<Child>>,
    close_to_tray: AtomicBool,
    is_quitting: AtomicBool,
    tray_toggle_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    tray_lyrics_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    tray_lyrics_lock_item: Mutex<Option<MenuItem<tauri::Wry>>>,
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn cleanup_and_exit(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.is_quitting.store(true, Ordering::SeqCst);
    state.smtc.clear();
    state.desktop_lyrics.shutdown();
    state.discord_rpc.clear();
    if let Ok(mut guard) = state.sidecar_child.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
        }
    };
    for (_, win) in app.webview_windows() {
        let _ = win.destroy();
    }
    app.exit(0);
}

fn update_tray_playback_label(state: &AppState, is_playing: bool) {
    if let Ok(guard) = state.tray_toggle_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_text(if is_playing { "暂停播放" } else { "继续播放" });
        }
    }
}

#[tauri::command]
fn get_system_theme(app: AppHandle) -> SystemThemeColors {
    let colors = get_system_theme_colors();
    let icon = build_tinted_logo_icon(colors.r, colors.g, colors.b);
    if let Some(tray) = app.tray_by_id("melo-tray") {
        let _ = tray.set_icon(Some(icon.clone()));
    }
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_icon(icon);
    }
    colors
}

#[tauri::command]
fn set_desktop_lyrics_config(state: State<'_, AppState>, config: DesktopLyricsConfig) {
    if let Ok(guard) = state.tray_lyrics_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_text(if config.enabled {
                "关闭桌面 / 状态栏歌词"
            } else {
                "开启桌面 / 状态栏歌词"
            });
        }
    }
    if let Ok(guard) = state.tray_lyrics_lock_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_text(if config.locked {
                "解锁悬浮歌词拖拽"
            } else {
                "锁定悬浮歌词穿透"
            });
        }
    }
    state.desktop_lyrics.update_config(config);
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
fn set_desktop_lyrics_cover(state: State<'_, AppState>, width: u32, height: u32, bgra: Vec<u8>) {
    state.desktop_lyrics.set_cover_bitmap(width, height, bgra);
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
    update_tray_playback_label(&state, metadata.is_playing);
    state.smtc.update_metadata(metadata);
}

#[tauri::command]
fn smtc_update_playback(
    state: State<'_, AppState>,
    is_playing: bool,
    position_ms: u64,
    duration_ms: u64,
) {
    update_tray_playback_label(&state, is_playing);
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
    update_tray_playback_label(&state, false);
    state.smtc.clear();
}

#[tauri::command]
fn smtc_get_status(state: State<'_, AppState>) -> SmtcStatus {
    state.smtc.status()
}

#[tauri::command]
async fn scan_local_music(
    state: State<'_, AppState>,
    directories: Vec<String>,
) -> Result<Vec<LocalTrack>, String> {
    let cache_dir = state.cover_cache_dir.clone();
    tokio::task::spawn_blocking(move || local_library::scan_directories(&directories, &cache_dir))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_local_lyrics(audio_path: String) -> Option<String> {
    local_library::read_local_lyrics(&audio_path)
}

#[tauri::command]
async fn download_audio_file(url: String, filename: String) -> Result<String, String> {
    let music_dir = std::env::var("USERPROFILE")
        .map(|p| PathBuf::from(p).join("Music").join("MeloMusic"))
        .unwrap_or_else(|_| std::env::temp_dir().join("MeloMusic"));
    tokio::fs::create_dir_all(&music_dir)
        .await
        .map_err(|e| e.to_string())?;

    let safe_name: String = filename
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            _ => c,
        })
        .collect();
    let target = music_dir.join(if safe_name.trim().is_empty() {
        "track.mp3".to_string()
    } else {
        safe_name
    });

    let client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client.get(&url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("下载失败: HTTP {}", resp.status()));
    }
    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    tokio::fs::write(&target, &bytes)
        .await
        .map_err(|e| e.to_string())?;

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
fn open_download_folder() -> Result<String, String> {
    let music_dir = std::env::var("USERPROFILE")
        .map(|p| PathBuf::from(p).join("Music").join("MeloMusic"))
        .unwrap_or_else(|_| std::env::temp_dir().join("MeloMusic"));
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
fn get_cache_info(app: AppHandle) -> Result<serde_json::Value, String> {
    let app_data_dir = app
        .path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("AuraMusic"));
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
    let download_dir = std::env::var("USERPROFILE")
        .map(|p| PathBuf::from(p).join("Music").join("MeloMusic"))
        .unwrap_or_else(|_| std::env::temp_dir().join("MeloMusic"));
    Ok(serde_json::json!({
        "cacheBytes": total_bytes,
        "cacheFiles": file_count,
        "downloadDir": download_dir.to_string_lossy().to_string()
    }))
}

#[tauri::command]
fn clear_cover_cache(app: AppHandle) -> Result<(), String> {
    let app_data_dir = app
        .path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("AuraMusic"));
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
async fn open_qq_music_login(app: AppHandle) -> Result<String, String> {
    qq_music::open_qq_login_window(&app)
}

#[tauri::command]
fn close_qq_music_login(app: AppHandle) -> Result<(), String> {
    qq_music::close_qq_login_window(&app)
}

#[tauri::command]
async fn open_apple_music_window(
    app: AppHandle,
    state: State<'_, AppState>,
    show: bool,
) -> Result<String, String> {
    apple_music::open_or_focus_apple_music(&app, &state.apple, show)
}

#[tauri::command]
fn hide_apple_music_window(app: AppHandle) -> Result<(), String> {
    apple_music::hide_apple_music(&app)
}

#[tauri::command]
async fn reset_apple_music_window(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    apple_music::reset_apple_music(&app, &state.apple)
}

#[tauri::command]
fn apple_music_exec(app: AppHandle, command: serde_json::Value) -> Result<(), String> {
    apple_music::eval_apple_command(&app, &command.to_string())
}

#[tauri::command]
fn get_apple_music_window_open(app: AppHandle) -> bool {
    apple_music::is_apple_music_window_open(&app)
}

#[tauri::command]
fn set_window_backdrop(app: AppHandle, mode: String, dark: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use window_vibrancy::{
            apply_acrylic, apply_mica, apply_tabbed, clear_acrylic, clear_mica, clear_tabbed,
        };
        if let Some(window) = app.get_webview_window("main") {
            let _ = clear_mica(&window);
            let _ = clear_tabbed(&window);
            let _ = clear_acrylic(&window);
            match mode.as_str() {
                "mica" => {
                    if apply_mica(&window, Some(dark)).is_err() {
                        let _ = apply_acrylic(&window, Some((18, 18, 18, 160)));
                    }
                }
                "mica-alt" => {
                    if apply_tabbed(&window, Some(dark)).is_err() {
                        let _ = apply_mica(&window, Some(dark));
                    }
                }
                "acrylic" => {
                    let tint = if dark {
                        (24, 24, 28, 165)
                    } else {
                        (245, 245, 248, 175)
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

fn try_spawn_node_sidecar() -> Option<Child> {
    // Check if sidecar is already listening on 127.0.0.1:41920
    if std::net::TcpStream::connect("127.0.0.1:41920").is_ok() {
        return None;
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("sidecar").join("server.mjs"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("sidecar").join("server.mjs"));
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("sidecar").join("server.mjs"));
            candidates.push(dir.join("resources").join("sidecar").join("server.mjs"));
        }
    }

    let script = candidates.into_iter().find(|p| p.exists())?;
    let mut cmd = Command::new("node");
    cmd.arg(&script);

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    cmd.spawn().ok()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_local_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("AuraMusic"));
            let smtc_cache = app_data_dir.join("smtc_covers");
            let local_cover_cache = app_data_dir.join("local_covers");

            let smtc = SmtcManager::new(app.handle().clone(), smtc_cache);
            let desktop_lyrics = DesktopLyricsManager::new(app.handle().clone());
            let external_smtc = ExternalSmtcWatcher::new(app.handle().clone());
            let discord_rpc = DiscordRpcManager::new();
            let sidecar_child = try_spawn_node_sidecar();

            let show_item = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let toggle_item = MenuItem::with_id(app, "toggle", "播放 / 暂停", true, None::<&str>)?;
            let prev_item = MenuItem::with_id(app, "prev", "上一首", true, None::<&str>)?;
            let next_item = MenuItem::with_id(app, "next", "下一首", true, None::<&str>)?;
            let sep_lrc = PredefinedMenuItem::separator(app)?;
            let lyrics_toggle_item =
                MenuItem::with_id(app, "lyrics_toggle", "开启桌面 / 状态栏歌词", true, None::<&str>)?;
            let lyrics_mode_item =
                MenuItem::with_id(app, "lyrics_mode", "切换歌词模式（任务栏/悬浮/停靠）", true, None::<&str>)?;
            let lyrics_lock_item =
                MenuItem::with_id(app, "lyrics_lock", "锁定悬浮歌词穿透", true, None::<&str>)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出 Melo", true, None::<&str>)?;
            let tray_menu = Menu::with_items(
                app,
                &[
                    &show_item,
                    &sep1,
                    &toggle_item,
                    &prev_item,
                    &next_item,
                    &sep_lrc,
                    &lyrics_toggle_item,
                    &lyrics_mode_item,
                    &lyrics_lock_item,
                    &sep2,
                    &quit_item,
                ],
            )?;

            let tray_builder = TrayIconBuilder::with_id("melo-tray")
                .menu(&tray_menu)
                .tooltip("Melo")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main_window(app),
                    "toggle" => {
                        let _ = app.emit("smtc-action", serde_json::json!({ "action": "toggle" }));
                    }
                    "prev" => {
                        let _ =
                            app.emit("smtc-action", serde_json::json!({ "action": "previous" }));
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
                    "quit" => cleanup_and_exit(app),
                    _ => {}
                })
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
                        show_main_window(tray.app_handle());
                    }
                    _ => {}
                });

            let sys_theme = get_system_theme_colors();
            let tinted_icon = build_tinted_logo_icon(sys_theme.r, sys_theme.g, sys_theme.b);
            let _tray = tray_builder.icon(tinted_icon.clone()).build(app)?;

            app.manage(AppState {
                smtc,
                desktop_lyrics,
                external_smtc,
                discord_rpc,
                apple: AppleBridgeStore::default(),
                cover_cache_dir: local_cover_cache,
                sidecar_child: Mutex::new(sidecar_child),
                close_to_tray: AtomicBool::new(true),
                is_quitting: AtomicBool::new(false),
                tray_toggle_item: Mutex::new(Some(toggle_item)),
                tray_lyrics_item: Mutex::new(Some(lyrics_toggle_item)),
                tray_lyrics_lock_item: Mutex::new(Some(lyrics_lock_item)),
            });

            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_icon(tinted_icon);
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
            if window.label() == "main" {
                match event {
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        let state = window.state::<AppState>();
                        let quitting = state.is_quitting.load(Ordering::SeqCst);
                        let to_tray = state.close_to_tray.load(Ordering::SeqCst);
                        if !quitting && to_tray {
                            api.prevent_close();
                            let _ = window.hide();
                        } else {
                            state.is_quitting.store(true, Ordering::SeqCst);
                            state.smtc.clear();
                            state.desktop_lyrics.shutdown();
                            if let Ok(mut guard) = state.sidecar_child.lock() {
                                if let Some(mut child) = guard.take() {
                                    let _ = child.kill();
                                }
                            };
                            for (label, win) in window.app_handle().webview_windows() {
                                if label != "main" {
                                    let _ = win.destroy();
                                }
                            }
                        }
                    }
                    tauri::WindowEvent::Destroyed => {
                        let state = window.state::<AppState>();
                        state.smtc.clear();
                        state.desktop_lyrics.shutdown();
                        if let Ok(mut guard) = state.sidecar_child.lock() {
                            if let Some(mut child) = guard.take() {
                                let _ = child.kill();
                            }
                        };
                    }
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_system_theme,
            set_desktop_lyrics_config,
            update_desktop_lyrics_line,
            set_desktop_lyrics_timeline,
            sync_desktop_lyrics_clock,
            set_desktop_lyrics_accent,
            set_desktop_lyrics_cover,
            set_external_smtc_enabled,
            set_discord_rpc_config,
            update_discord_rpc_activity,
            get_desktop_lyrics_config,
            set_close_to_tray,
            quit_app,
            smtc_update_metadata,
            smtc_update_playback,
            smtc_clear,
            smtc_get_status,
            scan_local_music,
            get_local_lyrics,
            download_audio_file,
            reveal_in_explorer,
            open_download_folder,
            get_cache_info,
            clear_cover_cache,
            open_apple_music_window,
            hide_apple_music_window,
            reset_apple_music_window,
            apple_music_exec,
            get_apple_music_window_open,
            open_qq_music_login,
            close_qq_music_login,
            set_window_backdrop,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Aura Music");
}
