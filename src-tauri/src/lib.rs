mod apple_music;
mod local_library;
mod smtc;

use apple_music::AppleBridgeStore;
use local_library::LocalTrack;
use smtc::{SmtcManager, SmtcStatus, SmtcTrackMetadata};
use std::path::PathBuf;
use std::process::{Child, Command};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};

struct AppState {
    smtc: SmtcManager,
    apple: AppleBridgeStore,
    cover_cache_dir: PathBuf,
    sidecar_child: Mutex<Option<Child>>,
}

#[tauri::command]
fn smtc_update_metadata(state: State<'_, AppState>, metadata: SmtcTrackMetadata) {
    state.smtc.update_metadata(metadata);
}

#[tauri::command]
fn smtc_update_playback(
    state: State<'_, AppState>,
    is_playing: bool,
    position_ms: u64,
    duration_ms: u64,
) {
    state
        .smtc
        .update_playback(is_playing, position_ms, duration_ms);
}

#[tauri::command]
fn smtc_clear(state: State<'_, AppState>) {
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
            let sidecar_child = try_spawn_node_sidecar();

            app.manage(AppState {
                smtc,
                apple: AppleBridgeStore::default(),
                cover_cache_dir: local_cover_cache,
                sidecar_child: Mutex::new(sidecar_child),
            });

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
                if let tauri::WindowEvent::Destroyed = event {
                    let state = window.state::<AppState>();
                    state.smtc.clear();
                    if let Ok(mut guard) = state.sidecar_child.lock() {
                        if let Some(mut child) = guard.take() {
                            let _ = child.kill();
                        }
                    };
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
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
            set_window_backdrop,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Aura Music");
}
