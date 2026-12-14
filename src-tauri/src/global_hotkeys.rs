use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyBinding {
    pub action: String,
    pub shortcut: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyApplyResult {
    pub registered: Vec<String>,
    pub failed: Vec<String>,
}

struct SharedHotkeyState {
    enabled: bool,
    bindings: Vec<HotkeyBinding>,
    #[cfg(target_os = "windows")]
    thread_id: u32,
}

pub struct GlobalHotkeyManager {
    state: Arc<Mutex<SharedHotkeyState>>,
}

#[cfg(target_os = "windows")]
const WM_RELOAD_HOTKEYS: u32 = 0x0400 + 77;
#[cfg(target_os = "windows")]
const WM_SHUTDOWN_HOTKEYS: u32 = 0x0400 + 78;

#[cfg(target_os = "windows")]
fn parse_shortcut_win(shortcut: &str) -> Option<(u32, u32)> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT, MOD_WIN,
    };

    let mut mods: u32 = MOD_NOREPEAT.0;
    let mut vk: Option<u32> = None;

    for raw_part in shortcut.split('+') {
        let part = raw_part.trim().to_ascii_uppercase();
        if part.is_empty() {
            continue;
        }
        match part.as_str() {
            "CTRL" | "CONTROL" => mods |= MOD_CONTROL.0,
            "ALT" => mods |= MOD_ALT.0,
            "SHIFT" => mods |= MOD_SHIFT.0,
            "WIN" | "META" | "SUPER" => mods |= MOD_WIN.0,
            "SPACE" => vk = Some(0x20),
            "LEFT" | "ARROWLEFT" => vk = Some(0x25),
            "UP" | "ARROWUP" => vk = Some(0x26),
            "RIGHT" | "ARROWRIGHT" => vk = Some(0x27),
            "DOWN" | "ARROWDOWN" => vk = Some(0x28),
            "ENTER" | "RETURN" => vk = Some(0x0D),
            "ESC" | "ESCAPE" => vk = Some(0x1B),
            "PLUS" | "=" | "EQUAL" => vk = Some(0xBB),
            "MINUS" | "-" => vk = Some(0xBD),
            "[" | "BRACKETLEFT" => vk = Some(0xDB),
            "]" | "BRACKETRIGHT" => vk = Some(0xDD),
            "COMMA" | "," => vk = Some(0xBC),
            "PERIOD" | "." => vk = Some(0xBE),
            "SLASH" | "/" => vk = Some(0xBF),
            s if s.starts_with('F') && s.len() <= 3 => {
                if let Ok(n) = s[1..].parse::<u32>() {
                    if (1..=12).contains(&n) {
                        vk = Some(0x70 + n - 1);
                    }
                }
            }
            s if s.len() == 1 => {
                let b = s.as_bytes()[0];
                if b.is_ascii_alphanumeric() {
                    vk = Some(b as u32);
                }
            }
            _ => {}
        }
    }

    let key = vk?;
    // Require at least one modifier key so normal typing is never stolen
    if (mods & !MOD_NOREPEAT.0) == 0 {
        return None;
    }
    Some((mods, key))
}

impl GlobalHotkeyManager {
    pub fn new(app: AppHandle) -> Self {
        let state = Arc::new(Mutex::new(SharedHotkeyState {
            enabled: false,
            bindings: Vec::new(),
            #[cfg(target_os = "windows")]
            thread_id: 0,
        }));

        #[cfg(target_os = "windows")]
        {
            let st_clone = Arc::clone(&state);
            std::thread::spawn(move || {
                use windows::Win32::Foundation::HWND;
                use windows::Win32::System::Threading::GetCurrentThreadId;
                use windows::Win32::UI::Input::KeyboardAndMouse::{
                    RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS,
                };
                use windows::Win32::UI::WindowsAndMessaging::{
                    GetMessageW, PeekMessageW, MSG, PM_NOREMOVE, WM_HOTKEY,
                };

                unsafe {
                    // Force Windows to create a message queue for this thread immediately
                    let mut dummy = MSG::default();
                    let _ = PeekMessageW(&mut dummy, HWND(std::ptr::null_mut()), 0, 0, PM_NOREMOVE);

                    let tid = GetCurrentThreadId();
                    if let Ok(mut guard) = st_clone.lock() {
                        guard.thread_id = tid;
                    }

                    let mut active_ids: HashMap<i32, String> = HashMap::new();
                    let reload_all = |active: &mut HashMap<i32, String>| {
                        for &id in active.keys() {
                            let _ = UnregisterHotKey(HWND(std::ptr::null_mut()), id);
                        }
                        active.clear();

                        let (enabled, bindings) = match st_clone.lock() {
                            Ok(g) => (g.enabled, g.bindings.clone()),
                            Err(_) => (false, Vec::new()),
                        };
                        if !enabled {
                            return;
                        }
                        let mut next_id = 100i32;
                        for b in bindings {
                            let trimmed = b.shortcut.trim();
                            if trimmed.is_empty() {
                                continue;
                            }
                            if let Some((mods, vk)) = parse_shortcut_win(trimmed) {
                                if RegisterHotKey(
                                    HWND(std::ptr::null_mut()),
                                    next_id,
                                    HOT_KEY_MODIFIERS(mods),
                                    vk,
                                )
                                .is_ok()
                                {
                                    active.insert(next_id, b.action);
                                    next_id += 1;
                                }
                            }
                        }
                    };

                    let mut msg = MSG::default();
                    while GetMessageW(&mut msg, HWND(std::ptr::null_mut()), 0, 0).as_bool() {
                        match msg.message {
                            WM_HOTKEY => {
                                let id = msg.wParam.0 as i32;
                                if let Some(action) = active_ids.get(&id) {
                                    let _ = app.emit(
                                        "global-hotkey",
                                        serde_json::json!({ "action": action }),
                                    );
                                }
                            }
                            WM_RELOAD_HOTKEYS => {
                                reload_all(&mut active_ids);
                            }
                            WM_SHUTDOWN_HOTKEYS => {
                                for &id in active_ids.keys() {
                                    let _ = UnregisterHotKey(HWND(std::ptr::null_mut()), id);
                                }
                                active_ids.clear();
                                break;
                            }
                            _ => {}
                        }
                    }
                }
            });
        }

        #[cfg(not(target_os = "windows"))]
        let _ = app;

        Self { state }
    }

    pub fn update(&self, enabled: bool, bindings: Vec<HotkeyBinding>) -> HotkeyApplyResult {
        let mut registered = Vec::new();
        let mut failed = Vec::new();
        #[cfg(target_os = "windows")]
        {
            for b in &bindings {
                if !enabled || b.shortcut.trim().is_empty() {
                    continue;
                }
                if parse_shortcut_win(&b.shortcut).is_some() {
                    registered.push(b.action.clone());
                } else {
                    failed.push(b.action.clone());
                }
            }
            let tid = if let Ok(mut guard) = self.state.lock() {
                guard.enabled = enabled;
                guard.bindings = bindings;
                guard.thread_id
            } else {
                0
            };
            if tid != 0 {
                use windows::Win32::Foundation::{LPARAM, WPARAM};
                use windows::Win32::UI::WindowsAndMessaging::PostThreadMessageW;
                unsafe {
                    let _ = PostThreadMessageW(tid, WM_RELOAD_HOTKEYS, WPARAM(0), LPARAM(0));
                }
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = (enabled, bindings);
        }
        HotkeyApplyResult { registered, failed }
    }

    pub fn shutdown(&self) {
        #[cfg(target_os = "windows")]
        {
            let tid = self.state.lock().map(|g| g.thread_id).unwrap_or(0);
            if tid != 0 {
                use windows::Win32::Foundation::{LPARAM, WPARAM};
                use windows::Win32::UI::WindowsAndMessaging::PostThreadMessageW;
                unsafe {
                    let _ = PostThreadMessageW(tid, WM_SHUTDOWN_HOTKEYS, WPARAM(0), LPARAM(0));
                }
            }
        }
    }
}
