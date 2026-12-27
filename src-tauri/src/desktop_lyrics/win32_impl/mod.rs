#![allow(unused_imports, dead_code)]
mod canvas;
mod render;
pub use canvas::notify_hwnd;
use canvas::*;

use super::*;
use crate::lyrics_fx::{
    apply_edge_feathering, blur_premul_bgra, ease_value, parse_hex_rgb, smoothstep,
    SpringState,
};
use crate::theme::get_system_theme_colors;
use std::ffi::c_void;
use std::time::Instant;
use windows::core::{w, Interface, PCWSTR};
use windows::Foundation::Numerics::Matrix3x2;
use windows::Win32::Foundation::{
    COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM,
};
use windows::Win32::Graphics::Direct2D::Common::{
    D2D1_ALPHA_MODE_PREMULTIPLIED, D2D1_COLOR_F, D2D1_GRADIENT_STOP, D2D1_PIXEL_FORMAT,
    D2D_POINT_2F, D2D_RECT_F, D2D_SIZE_U,
};
use windows::Win32::Graphics::Direct2D::{
    D2D1CreateFactory, ID2D1Bitmap, ID2D1Brush, ID2D1DCRenderTarget, ID2D1Factory,
    ID2D1RenderTarget, D2D1_ANTIALIAS_MODE_PER_PRIMITIVE, D2D1_BITMAP_INTERPOLATION_MODE_LINEAR,
    D2D1_BITMAP_PROPERTIES, D2D1_DRAW_TEXT_OPTIONS_CLIP, D2D1_ELLIPSE, D2D1_EXTEND_MODE_CLAMP,
    D2D1_FACTORY_TYPE_SINGLE_THREADED, D2D1_GAMMA_2_2, D2D1_LINEAR_GRADIENT_BRUSH_PROPERTIES,
    D2D1_RENDER_TARGET_PROPERTIES, D2D1_RENDER_TARGET_TYPE_DEFAULT, D2D1_ROUNDED_RECT,
    D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE,
};
use windows::Win32::Graphics::DirectWrite::{
    DWriteCreateFactory, IDWriteFactory, IDWriteTextFormat, IDWriteTextLayout,
    DWRITE_FACTORY_TYPE_SHARED, DWRITE_FONT_STRETCH_NORMAL, DWRITE_FONT_STYLE_NORMAL,
    DWRITE_FONT_WEIGHT, DWRITE_HIT_TEST_METRICS, DWRITE_MEASURING_MODE_NATURAL,
    DWRITE_PARAGRAPH_ALIGNMENT_CENTER, DWRITE_TEXT_ALIGNMENT, DWRITE_TEXT_ALIGNMENT_CENTER,
    DWRITE_TEXT_ALIGNMENT_LEADING, DWRITE_TEXT_ALIGNMENT_TRAILING, DWRITE_TEXT_METRICS,
    DWRITE_WORD_WRAPPING_NO_WRAP, DWRITE_WORD_WRAPPING_WRAP,
};
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC,
    ScreenToClient, SelectObject, AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER,
    BI_RGB, BLENDFUNCTION, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ,
};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    RegisterHotKey, TrackMouseEvent, UnregisterHotKey, HOT_KEY_MODIFIERS, MOD_ALT,
    MOD_CONTROL, MOD_NOREPEAT, TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT, VK_LEFT, VK_RIGHT,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, FindWindowExW,
    FindWindowW, GetClassNameW, GetForegroundWindow, GetMessageW, GetSystemMetrics,
    GetWindowLongPtrW, GetWindowRect, IsWindowVisible, KillTimer, PostMessageW,
    GetParent, PostQuitMessage, RegisterClassExW, SetParent, SetTimer, SetWindowLongPtrW, SetWindowPos,
    ShowWindow, TranslateMessage, UpdateLayeredWindow, CS_HREDRAW, CS_VREDRAW,
    GWLP_HWNDPARENT, GWLP_USERDATA, GWL_EXSTYLE, GWL_STYLE, HTCAPTION, HTCLIENT, HWND_BOTTOM,
    HWND_NOTOPMOST, HWND_TOPMOST, MSG, SM_CXSCREEN, SM_CYSCREEN, SWP_FRAMECHANGED,
    SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, SW_HIDE,
    SW_SHOWNOACTIVATE, ULW_ALPHA, WM_APP, WM_DESTROY, WM_ENTERSIZEMOVE, WM_EXITSIZEMOVE,
    WM_HOTKEY, WM_LBUTTONUP, WM_MOVE, WM_MOUSEMOVE, WM_NCHITTEST, WM_NCMOUSELEAVE,
    WM_NCMOUSEMOVE, WM_TIMER,
    WNDCLASSEXW, WS_CHILD, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
    WS_EX_TRANSPARENT, WS_POPUP,
};

const WM_APP_UPDATE: u32 = WM_APP + 101;
const WM_MOUSELEAVE: u32 = 0x02A3;
const TIMER_ANIMATION: usize = 1;
const TIMER_WATCH: usize = 2;

const HK_TOGGLE_SHOW: i32 = 101;
const HK_TOGGLE_LOCK: i32 = 102;
const HK_SWITCH_MODE: i32 = 103;
const HK_PLAY_PAUSE: i32 = 104;
const HK_PREV_TRACK: i32 = 105;
const HK_NEXT_TRACK: i32 = 106;

const IDENTITY_MATRIX: Matrix3x2 = Matrix3x2 {
    M11: 1.0,
    M12: 0.0,
    M21: 0.0,
    M22: 1.0,
    M31: 0.0,
    M32: 0.0,
};


struct CachedLayout {
    text: String,
    font_family: String,
    font_size_bits: u32,
    font_weight: u16,
    max_w_bits: u32,
    wrap: bool,
    layout: IDWriteTextLayout,
    text_width: f32,
    text_height: f32,
    char_count: usize,
}

struct ActiveSyllable {
    u16_start: u32,
    u16_len: u32,
    progress: f32,
    duration_ms: u64,
}

struct GapInfo {
    start_ms: u64,
    end_ms: u64,
}

struct WindowState {
    app: AppHandle,
    hwnd: HWND,
    rx: mpsc::Receiver<WorkerMsg>,
    config: DesktopLyricsConfig,
    timeline: TrackTimelineData,
    clock: PlaybackClock,
    clock_synced_at: Instant,
    started_at: Instant,
    last_frame_at: Instant,
    hovered: bool,
    hovered_btn: Option<HoverBtn>,
    tracking_mouse: bool,
    width: i32,
    height: i32,
    pos_x: i32,
    pos_y: i32,
    is_dragging: bool,
    hidden_by_fullscreen: bool,
    env_is_light: bool,
    hotkeys_registered: bool,
    anim_timer_active: bool,
    anim_timer_ms: u32,
    watch_timer_active: bool,
    last_tray_rect: RECT,
    active_line_idx: Option<usize>,
    prev_text: String,
    transition_at: Instant,
    line_spring: SpringState,
    scroll_spring: SpringState,
    paused_since: Option<Instant>,
    cover_accent: (u8, u8, u8),
    cover_raw: Option<(u32, u32, Vec<u8>)>,
    cover_bitmap: Option<ID2D1Bitmap>,
    cover_blur_bitmap: Option<ID2D1Bitmap>,
    cover_blur_radius_cached: i32,
    attached_to_taskbar: bool,
    attached_taskbar_hwnd: isize,
    attached_to_wallpaper: bool,
    canvas: DibCanvas,
    fx_canvas: DibCanvas,
    blur_scratch: Vec<u8>,
    res: Option<RenderResources>,
    cached_main_layout: Option<CachedLayout>,
}

impl WindowState {
    fn current_position_ms(&self) -> u64 {
        let raw = if self.clock.is_playing {
            self.clock
                .position_ms
                .saturating_add(self.clock_synced_at.elapsed().as_millis() as u64)
        } else {
            self.clock.position_ms
        };
        let shifted = (raw as i64) + (self.config.lyric_offset_ms as i64);
        shifted.max(0) as u64
    }

    fn should_be_visible(&self) -> bool {
        if !self.config.enabled || self.hidden_by_fullscreen {
            return false;
        }
        if self.config.auto_hide_when_paused && !self.clock.is_playing {
            if let Some(since) = self.paused_since {
                let delay = self.config.auto_hide_delay_ms.clamp(150, 8000) as u128;
                if since.elapsed().as_millis() >= delay {
                    return false;
                }
            }
        }
        true
    }

    fn scale_factor(&self) -> f32 {
        unsafe {
            let dpi = GetDpiForWindow(self.hwnd);
            if dpi == 0 {
                1.0
            } else {
                (dpi as f32) / 96.0
            }
        }
    }

    fn sync_global_hotkeys(&mut self) {
        unsafe {
            let want = self.config.global_hotkeys;
            if want == self.hotkeys_registered {
                return;
            }
            if want {
                let mods = HOT_KEY_MODIFIERS((MOD_CONTROL | MOD_ALT | MOD_NOREPEAT).0);
                let _ = RegisterHotKey(self.hwnd, HK_TOGGLE_SHOW, mods, b'H' as u32);
                let _ = RegisterHotKey(self.hwnd, HK_TOGGLE_LOCK, mods, b'C' as u32);
                let _ = RegisterHotKey(self.hwnd, HK_SWITCH_MODE, mods, b'M' as u32);
                let _ = RegisterHotKey(self.hwnd, HK_PLAY_PAUSE, mods, b'P' as u32);
                let _ = RegisterHotKey(self.hwnd, HK_PREV_TRACK, mods, VK_LEFT.0 as u32);
                let _ = RegisterHotKey(self.hwnd, HK_NEXT_TRACK, mods, VK_RIGHT.0 as u32);
                self.hotkeys_registered = true;
            } else {
                let _ = UnregisterHotKey(self.hwnd, HK_TOGGLE_SHOW);
                let _ = UnregisterHotKey(self.hwnd, HK_TOGGLE_LOCK);
                let _ = UnregisterHotKey(self.hwnd, HK_SWITCH_MODE);
                let _ = UnregisterHotKey(self.hwnd, HK_PLAY_PAUSE);
                let _ = UnregisterHotKey(self.hwnd, HK_PREV_TRACK);
                let _ = UnregisterHotKey(self.hwnd, HK_NEXT_TRACK);
                self.hotkeys_registered = false;
            }
        }
    }

    fn update_timers(&mut self) {
        let visible = self.should_be_visible();
        let animating_transition =
            self.transition_at.elapsed().as_millis() < (self.config.scroll_duration_ms.max(250) as u128 + 180);
        let ambient_active = self.config.bg_ambient != "none" || self.config.bg_fluid_enabled;
        let need_anim = visible && (self.clock.is_playing || animating_transition || ambient_active);

        let target_ms = match self.config.fps {
            120 => 8u32,
            30 => 33u32,
            _ => 16u32,
        };

        unsafe {
            if need_anim && (!self.anim_timer_active || self.anim_timer_ms != target_ms) {
                let _ = SetTimer(self.hwnd, TIMER_ANIMATION, target_ms, None);
                self.anim_timer_active = true;
                self.anim_timer_ms = target_ms;
            } else if !need_anim && self.anim_timer_active {
                let _ = KillTimer(self.hwnd, TIMER_ANIMATION);
                self.anim_timer_active = false;
            }

            let mode = self.config.mode.as_str();
            let need_watch = self.config.enabled
                && (mode == "taskbar"
                    || mode == "dock-top"
                    || mode == "dock-bottom"
                    || mode == "dock-left"
                    || mode == "dock-right"
                    || self.config.adapt_to_environment
                    || self.config.auto_hide_when_paused);
            if need_watch && !self.watch_timer_active {
                let _ = SetTimer(self.hwnd, TIMER_WATCH, 220, None);
                self.watch_timer_active = true;
            } else if !need_watch && self.watch_timer_active {
                let _ = KillTimer(self.hwnd, TIMER_WATCH);
                self.watch_timer_active = false;
            }
        }
    }

    fn compute_taskbar_geometry(&mut self) -> (i32, i32, i32, i32) {
        unsafe {
            let sw = GetSystemMetrics(SM_CXSCREEN).max(1280);
            let sh = GetSystemMetrics(SM_CYSCREEN).max(720);
            let scale = self.scale_factor();

            let mut tray_rect = RECT {
                left: 0,
                top: sh - (48.0 * scale) as i32,
                right: sw,
                bottom: sh,
            };
            if let Ok(tray) = FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null()) {
                if !tray.0.is_null() {
                    let mut r = RECT::default();
                    if GetWindowRect(tray, &mut r).is_ok() && r.right > r.left {
                        tray_rect = r;
                        self.last_tray_rect = r;
                    }
                }
            }

            let mut notify_left = tray_rect.right - (240.0 * scale) as i32;
            if let Ok(tray) = FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null()) {
                if let Ok(notify) = FindWindowExW(
                    tray,
                    HWND(std::ptr::null_mut()),
                    w!("TrayNotifyWnd"),
                    PCWSTR::null(),
                ) {
                    let mut nr = RECT::default();
                    if !notify.0.is_null()
                        && GetWindowRect(notify, &mut nr).is_ok()
                        && nr.left > tray_rect.left
                    {
                        notify_left = nr.left;
                    }
                }
            }

            let tray_h = (tray_rect.bottom - tray_rect.top).max((40.0 * scale) as i32);
            let win_h = (tray_h - (4.0 * scale) as i32).max((34.0 * scale) as i32);
            let win_w = ((self.config.taskbar_width as f32) * scale)
                .clamp(190.0 * scale, (sw as f32) * 0.48) as i32;

            let effective_align = if self.config.taskbar_align == "auto" {
                if is_win11_taskbar_centered() {
                    "left"
                } else {
                    "right"
                }
            } else {
                self.config.taskbar_align.as_str()
            };

            let base_x = match effective_align {
                "right" => notify_left - win_w - (14.0 * scale) as i32,
                "center" => tray_rect.left + ((tray_rect.right - tray_rect.left) - win_w) / 2,
                _ => tray_rect.left + (14.0 * scale) as i32,
            };
            let offset = (self.config.taskbar_offset_x as f32 * scale) as i32;
            let x = (base_x + offset).clamp(tray_rect.left + 4, (tray_rect.right - win_w - 4).max(4));
            let y = tray_rect.top + (tray_h - win_h) / 2;
            (x, y, win_w, win_h)
        }
    }

    fn compute_floating_geometry(&self) -> (i32, i32, i32, i32) {
        unsafe {
            let sw = GetSystemMetrics(SM_CXSCREEN).max(1280);
            let sh = GetSystemMetrics(SM_CYSCREEN).max(720);
            let scale = self.scale_factor();
            let font_scale = (self.config.font_size / 20.0).clamp(0.85, 1.85);
            let win_w = (680.0 * scale * font_scale.min(1.35)).min(sw as f32 * 0.85) as i32;
            let has_sub = self.config.sub_line_mode != "none";
            let base_h = if has_sub { 108.0 } else { 82.0 };
            let win_h = (base_h * scale * font_scale) as i32;
            let default_x = (sw - win_w) / 2;
            let default_y = sh - win_h - (84.0 * scale) as i32;
            let x = self
                .config
                .floating_x
                .unwrap_or(default_x)
                .clamp(-win_w / 2, sw - win_w / 2);
            let y = self
                .config
                .floating_y
                .unwrap_or(default_y)
                .clamp(0, sh - win_h / 2);
            (x, y, win_w, win_h)
        }
    }

    fn compute_dock_geometry(&self, side: &str) -> (i32, i32, i32, i32) {
        unsafe {
            let sw = GetSystemMetrics(SM_CXSCREEN).max(1280);
            let sh = GetSystemMetrics(SM_CYSCREEN).max(720);
            let scale = self.scale_factor();
            let dock_h = (self.config.dock_height.clamp(36, 128) as f32 * scale) as i32;
            match side {
                "dock-bottom" => (0, sh - dock_h - (48.0 * scale) as i32, sw, dock_h),
                "dock-left" => {
                    let w = (360.0 * scale) as i32;
                    let h = (sh - (140.0 * scale) as i32).max((260.0 * scale) as i32);
                    ((16.0 * scale) as i32, (64.0 * scale) as i32, w, h)
                }
                "dock-right" => {
                    let w = (360.0 * scale) as i32;
                    let h = (sh - (140.0 * scale) as i32).max((260.0 * scale) as i32);
                    (sw - w - (16.0 * scale) as i32, (64.0 * scale) as i32, w, h)
                }
                _ => (0, 0, sw, dock_h),
            }
        }
    }

    fn compute_wallpaper_geometry(&self) -> (i32, i32, i32, i32) {
        unsafe {
            let sw = GetSystemMetrics(SM_CXSCREEN).max(1280);
            let sh = GetSystemMetrics(SM_CYSCREEN).max(720);
            let scale = self.scale_factor();
            let win_w = ((sw as f32) * 0.64).min(960.0 * scale) as i32;
            let win_h = ((sh as f32) * 0.44).clamp(240.0 * scale, 460.0 * scale) as i32;
            ((sw - win_w) / 2, (sh - win_h) / 2, win_w, win_h)
        }
    }

    fn apply_layout_and_style(&mut self) {
        self.sync_global_hotkeys();
        let mode = self.config.mode.clone();
        let is_taskbar = mode == "taskbar";
        let is_floating = mode == "floating";
        let is_wallpaper = mode == "wallpaper";

        let (screen_x, screen_y, w, h) = match mode.as_str() {
            "floating" => self.compute_floating_geometry(),
            "dock-top" | "dock-bottom" | "dock-left" | "dock-right" => {
                self.compute_dock_geometry(&mode)
            }
            "wallpaper" => self.compute_wallpaper_geometry(),
            _ => self.compute_taskbar_geometry(),
        };

        // BetterLyrics TaskbarHook 1:1 approach: attach directly as WS_CHILD of Shell_TrayWnd
        // so Windows 11 taskbar / desktop click / Win+D can NEVER cover or hide the lyrics!
        let mut dst_x = screen_x;
        let mut dst_y = screen_y;
        unsafe {
            if self.attached_to_wallpaper {
                let _ = SetParent(self.hwnd, HWND(std::ptr::null_mut()));
                SetWindowLongPtrW(self.hwnd, GWLP_HWNDPARENT, 0);
                self.attached_to_wallpaper = false;
            }

            if is_taskbar {
                let tray = FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null())
                    .unwrap_or(HWND(std::ptr::null_mut()));
                let mut attached_ok = false;
                if !tray.0.is_null() {
                    if !self.attached_to_taskbar || self.attached_taskbar_hwnd != tray.0 as isize {
                        let mut st = GetWindowLongPtrW(self.hwnd, GWL_STYLE) as u32;
                        st = (st & !WS_POPUP.0) | WS_CHILD.0;
                        SetWindowLongPtrW(self.hwnd, GWL_STYLE, st as isize);
                        let _ = SetParent(self.hwnd, tray);
                    }
                    // Verify Windows actually accepted Shell_TrayWnd as parent (WS_EX_LAYERED child can fail on Win11)
                    let actual_parent = GetParent(self.hwnd).unwrap_or(HWND(std::ptr::null_mut()));
                    if actual_parent == tray {
                        self.attached_to_taskbar = true;
                        self.attached_taskbar_hwnd = tray.0 as isize;
                        attached_ok = true;
                        let mut tr = RECT::default();
                        if GetWindowRect(tray, &mut tr).is_ok() {
                            self.last_tray_rect = tr;
                            dst_x = screen_x - tr.left;
                            dst_y = screen_y - tr.top;
                        }
                    } else {
                        // Revert cleanly to top-level popup using screen coordinates so it never jumps to (14, 2)
                        let mut st = GetWindowLongPtrW(self.hwnd, GWL_STYLE) as u32;
                        st = (st & !WS_CHILD.0) | WS_POPUP.0;
                        SetWindowLongPtrW(self.hwnd, GWL_STYLE, st as isize);
                        let _ = SetParent(self.hwnd, HWND(std::ptr::null_mut()));
                        self.attached_to_taskbar = false;
                        self.attached_taskbar_hwnd = 0;
                    }
                }
                if !attached_ok {
                    dst_x = screen_x;
                    dst_y = screen_y;
                }
            } else if self.attached_to_taskbar {
                let _ = SetParent(self.hwnd, HWND(std::ptr::null_mut()));
                let mut st = GetWindowLongPtrW(self.hwnd, GWL_STYLE) as u32;
                st = (st & !WS_CHILD.0) | WS_POPUP.0;
                SetWindowLongPtrW(self.hwnd, GWL_STYLE, st as isize);
                SetWindowLongPtrW(self.hwnd, GWLP_HWNDPARENT, 0);
                self.attached_to_taskbar = false;
                self.attached_taskbar_hwnd = 0;
            }
        }

        self.pos_x = dst_x;
        self.pos_y = dst_y;
        self.width = w;
        self.height = h;

        if self.config.adapt_to_environment {
            self.env_is_light = sample_environment_is_light(screen_x, screen_y, w, h, is_taskbar);
        }

        let is_bar_interactive = (is_taskbar || mode == "dock-top" || mode == "dock-bottom")
            && self.config.show_hover_controls;
        let click_through = if is_floating {
            self.config.locked
        } else {
            !is_bar_interactive
        };
        unsafe {
            let mut ex = GetWindowLongPtrW(self.hwnd, GWL_EXSTYLE) as u32;
            ex |= WS_EX_LAYERED.0 | WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0;
            if is_wallpaper || self.attached_to_taskbar {
                ex &= !WS_EX_TOPMOST.0;
            } else if self.config.always_on_top {
                ex |= WS_EX_TOPMOST.0;
            } else {
                ex &= !WS_EX_TOPMOST.0;
            }
            if click_through {
                ex |= WS_EX_TRANSPARENT.0;
            } else {
                ex &= !WS_EX_TRANSPARENT.0;
            }
            SetWindowLongPtrW(self.hwnd, GWL_EXSTYLE, ex as isize);

            if !self.should_be_visible() {
                let _ = ShowWindow(self.hwnd, SW_HIDE);
                self.update_timers();
                return;
            }

            if self.attached_to_taskbar {
                let _ = SetWindowPos(
                    self.hwnd,
                    HWND_TOPMOST,
                    dst_x,
                    dst_y,
                    w,
                    h,
                    SWP_NOACTIVATE | SWP_NOZORDER | SWP_FRAMECHANGED | SWP_SHOWWINDOW,
                );
            } else {
                let z_order = if is_wallpaper {
                    HWND_BOTTOM
                } else if self.config.always_on_top {
                    HWND_TOPMOST
                } else {
                    HWND_NOTOPMOST
                };
                let _ = SetWindowPos(
                    self.hwnd,
                    z_order,
                    dst_x,
                    dst_y,
                    w,
                    h,
                    SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_SHOWWINDOW,
                );
            }
            let _ = ShowWindow(self.hwnd, SW_SHOWNOACTIVATE);
        }

        self.update_timers();
        self.render();
    }

    fn interactive_btn_rects(&self) -> Vec<(HoverBtn, D2D_RECT_F)> {
        if !self.config.show_hover_controls || !self.hovered {
            return Vec::new();
        }
        let scale = self.scale_factor();
        let mode = self.config.mode.as_str();
        if mode == "floating" && !self.config.locked {
            let bw = 24.0 * scale;
            let bh = 20.0 * scale;
            let gap = 6.0 * scale;
            let total_w = bw * 5.0 + gap * 4.0;
            let start_x = ((self.width as f32) - total_w) * 0.5;
            let top = 5.0 * scale;
            let btns = [
                HoverBtn::Prev,
                HoverBtn::PlayPause,
                HoverBtn::Next,
                HoverBtn::Lock,
                HoverBtn::Close,
            ];
            return btns
                .iter()
                .enumerate()
                .map(|(i, b)| {
                    let x0 = start_x + (i as f32) * (bw + gap);
                    (
                        *b,
                        D2D_RECT_F {
                            left: x0,
                            top,
                            right: x0 + bw,
                            bottom: top + bh,
                        },
                    )
                })
                .collect();
        }
        if mode == "taskbar" || mode == "dock-top" || mode == "dock-bottom" {
            let bw = 26.0 * scale;
            let bh = (26.0 * scale).min((self.height as f32) - 6.0 * scale).max(20.0 * scale);
            let gap = 4.0 * scale;
            let pad_r = 8.0 * scale;
            let total_w = bw * 3.0 + gap * 2.0;
            let start_x = (self.width as f32) - pad_r - total_w;
            let top = ((self.height as f32) - bh) * 0.5;
            let btns = [HoverBtn::Prev, HoverBtn::PlayPause, HoverBtn::Next];
            return btns
                .iter()
                .enumerate()
                .map(|(i, b)| {
                    let x0 = start_x + (i as f32) * (bw + gap);
                    (
                        *b,
                        D2D_RECT_F {
                            left: x0,
                            top,
                            right: x0 + bw,
                            bottom: top + bh,
                        },
                    )
                })
                .collect();
        }
        Vec::new()
    }

    fn hit_test_hover_btn(&self, cx: f32, cy: f32) -> Option<HoverBtn> {
        for (btn, r) in self.interactive_btn_rects() {
            if cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom {
                return Some(btn);
            }
        }
        None
    }

    /// Check if current timestamp falls inside a musical interlude / intro gap.

    fn handle_watch_timer(&mut self) {
        if !self.config.enabled {
            return;
        }
        if !self.should_be_visible() {
            unsafe {
                let _ = ShowWindow(self.hwnd, SW_HIDE);
            }
            self.update_timers();
            return;
        }

        let mode = self.config.mode.clone();
        if self.config.adapt_to_environment {
            let sampled = sample_environment_is_light(
                self.pos_x,
                self.pos_y,
                self.width,
                self.height,
                mode == "taskbar",
            );
            if sampled != self.env_is_light {
                self.env_is_light = sampled;
                self.render();
            }
        }

        // When embedded as WS_CHILD inside Shell_TrayWnd, taskbar automatically handles
        // fullscreen hiding & Z-order — only re-attach if explorer.exe restarted or resized!
        if mode == "taskbar" && self.attached_to_taskbar {
            unsafe {
                let tray = FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null())
                    .unwrap_or(HWND(std::ptr::null_mut()));
                if !tray.0.is_null() {
                    let mut r = RECT::default();
                    if tray.0 as isize != self.attached_taskbar_hwnd
                        || (GetWindowRect(tray, &mut r).is_ok() && r != self.last_tray_rect)
                    {
                        self.apply_layout_and_style();
                    } else if !IsWindowVisible(self.hwnd).as_bool() && self.should_be_visible() {
                        let _ = ShowWindow(self.hwnd, SW_SHOWNOACTIVATE);
                        self.render();
                    }
                }
            }
            return;
        }

        if mode != "taskbar"
            && mode != "dock-top"
            && mode != "dock-bottom"
            && mode != "dock-left"
            && mode != "dock-right"
        {
            return;
        }
        let fs = is_foreground_fullscreen(self.hwnd);
        if fs != self.hidden_by_fullscreen {
            self.hidden_by_fullscreen = fs;
            unsafe {
                if fs {
                    let _ = ShowWindow(self.hwnd, SW_HIDE);
                } else if self.should_be_visible() {
                    let _ = SetWindowPos(
                        self.hwnd,
                        HWND_TOPMOST,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
                    );
                    self.render();
                }
            }
            self.update_timers();
            return;
        }
        if !fs && mode == "taskbar" && self.should_be_visible() {
            unsafe {
                let tray = FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null())
                    .unwrap_or(HWND(std::ptr::null_mut()));
                if !tray.0.is_null() {
                    let mut r = RECT::default();
                    if GetWindowRect(tray, &mut r).is_ok() && r != self.last_tray_rect {
                        self.apply_layout_and_style();
                    } else {
                        let mut flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
                        if !IsWindowVisible(self.hwnd).as_bool() {
                            flags |= SWP_SHOWWINDOW;
                        }
                        let _ = SetWindowPos(self.hwnd, HWND_TOPMOST, 0, 0, 0, 0, flags);
                    }
                }
            }
        }
    }

    fn drain_messages(&mut self) -> bool {
        let mut need_layout = false;
        let mut need_render = false;
        while let Ok(msg) = self.rx.try_recv() {
            match msg {
                WorkerMsg::SetConfig(cfg) => {
                    self.config = cfg;
                    need_layout = true;
                }
                WorkerMsg::SetTimeline(tl) => {
                    self.timeline = tl;
                    self.active_line_idx = None;
                    self.prev_text.clear();
                    self.cached_main_layout = None;
                    self.line_spring.snap(0.0);
                    self.scroll_spring.snap(0.0);
                    self.transition_at = Instant::now();
                    need_render = true;
                }
                WorkerMsg::SyncClock(clk) => {
                    let was_playing = self.clock.is_playing;
                    let state_changed = was_playing != clk.is_playing;
                    if was_playing && clk.is_playing {
                        // Smooth drift absorption: never hard-snap or reset timers during continuous playback
                        let predicted = self
                            .clock
                            .position_ms
                            .saturating_add(self.clock_synced_at.elapsed().as_millis() as u64);
                        let diff = (clk.position_ms as i64) - (predicted as i64);
                        if diff.abs() > 180 {
                            self.clock = clk;
                            self.clock_synced_at = Instant::now();
                            need_render = true;
                        } else if diff.abs() > 24 {
                            let nudged = ((predicted as i64) + diff / 4).max(0) as u64;
                            self.clock.position_ms = nudged;
                            self.clock_synced_at = Instant::now();
                        }
                    } else {
                        self.clock = clk;
                        self.clock_synced_at = Instant::now();
                        need_render = true;
                    }

                    if state_changed {
                        if !clk.is_playing {
                            if was_playing || self.paused_since.is_none() {
                                self.paused_since = Some(Instant::now());
                            }
                        } else {
                            self.paused_since = None;
                            if self.config.enabled && !self.hidden_by_fullscreen && !self.is_dragging {
                                unsafe {
                                    if self.attached_to_taskbar {
                                        let _ = ShowWindow(self.hwnd, SW_SHOWNOACTIVATE);
                                    } else {
                                        let z_order = if self.config.mode == "wallpaper" {
                                            HWND_BOTTOM
                                        } else if self.config.always_on_top {
                                            HWND_TOPMOST
                                        } else {
                                            HWND_NOTOPMOST
                                        };
                                        let _ = SetWindowPos(
                                            self.hwnd,
                                            z_order,
                                            self.pos_x,
                                            self.pos_y,
                                            self.width,
                                            self.height,
                                            SWP_NOACTIVATE | SWP_SHOWWINDOW,
                                        );
                                        let _ = ShowWindow(self.hwnd, SW_SHOWNOACTIVATE);
                                    }
                                }
                            }
                        }
                        self.update_timers();
                    }
                }
                WorkerMsg::SetCoverAccent(rgb) => {
                    self.cover_accent = rgb;
                    if self.config.color_mode == "chameleon" || self.config.bg_fluid_enabled {
                        need_render = true;
                    }
                }
                WorkerMsg::SetCoverBitmap(raw) => {
                    self.cover_raw = raw;
                    self.cover_bitmap = None;
                    self.cover_blur_bitmap = None;
                    need_render = true;
                }
                WorkerMsg::Shutdown => {
                    unsafe {
                        if self.hotkeys_registered {
                            let _ = UnregisterHotKey(self.hwnd, HK_TOGGLE_SHOW);
                            let _ = UnregisterHotKey(self.hwnd, HK_TOGGLE_LOCK);
                            let _ = UnregisterHotKey(self.hwnd, HK_SWITCH_MODE);
                            let _ = UnregisterHotKey(self.hwnd, HK_PLAY_PAUSE);
                            let _ = UnregisterHotKey(self.hwnd, HK_PREV_TRACK);
                            let _ = UnregisterHotKey(self.hwnd, HK_NEXT_TRACK);
                            self.hotkeys_registered = false;
                        }
                        let _ = DestroyWindow(self.hwnd);
                    }
                    return false;
                }
            }
        }
        if need_layout {
            self.apply_layout_and_style();
        } else if need_render {
            self.render();
        }
        true
    }
}

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut WindowState;
    if !ptr.is_null() {
        let state = &mut *ptr;
        match msg {
            WM_APP_UPDATE => {
                state.drain_messages();
                return LRESULT(0);
            }
            WM_TIMER => {
                if wparam.0 == TIMER_ANIMATION {
                    state.render();
                    let ambient_active =
                        state.config.bg_ambient != "none" || state.config.bg_fluid_enabled;
                    if !state.clock.is_playing
                        && !ambient_active
                        && state.transition_at.elapsed().as_millis()
                            >= (state.config.scroll_duration_ms.max(250) as u128 + 180)
                    {
                        state.update_timers();
                    }
                } else if wparam.0 == TIMER_WATCH {
                    state.handle_watch_timer();
                }
                return LRESULT(0);
            }
            WM_HOTKEY => {
                match wparam.0 as i32 {
                    HK_TOGGLE_SHOW => {
                        let _ = state.app.emit(
                            "lyrics-tray-action",
                            serde_json::json!({ "action": "toggle" }),
                        );
                    }
                    HK_TOGGLE_LOCK => {
                        let _ = state.app.emit(
                            "lyrics-tray-action",
                            serde_json::json!({ "action": "toggleLock" }),
                        );
                    }
                    HK_SWITCH_MODE => {
                        let _ = state.app.emit(
                            "lyrics-tray-action",
                            serde_json::json!({ "action": "switchMode" }),
                        );
                    }
                    HK_PLAY_PAUSE => {
                        let _ = state.app.emit(
                            "smtc-action",
                            serde_json::json!({ "action": "toggle" }),
                        );
                    }
                    HK_PREV_TRACK => {
                        let _ = state.app.emit(
                            "smtc-action",
                            serde_json::json!({ "action": "previous" }),
                        );
                    }
                    HK_NEXT_TRACK => {
                        let _ = state.app.emit(
                            "smtc-action",
                            serde_json::json!({ "action": "next" }),
                        );
                    }
                    _ => {}
                }
                return LRESULT(0);
            }
            WM_NCHITTEST => {
                let mode = state.config.mode.as_str();
                if mode == "floating" && !state.config.locked {
                    let sx = (lparam.0 & 0xFFFF) as i16 as i32;
                    let sy = ((lparam.0 >> 16) & 0xFFFF) as i16 as i32;
                    let mut pt = POINT { x: sx, y: sy };
                    let _ = ScreenToClient(hwnd, &mut pt);
                    if state.hit_test_hover_btn(pt.x as f32, pt.y as f32).is_some() {
                        return LRESULT(HTCLIENT as isize);
                    }
                    return LRESULT(HTCAPTION as isize);
                }
                if (mode == "taskbar" || mode == "dock-top" || mode == "dock-bottom")
                    && state.config.show_hover_controls
                {
                    return LRESULT(HTCLIENT as isize);
                }
            }
            WM_MOUSEMOVE | WM_NCMOUSEMOVE => {
                let mode = state.config.mode.as_str();
                let can_interact = (mode == "floating" && !state.config.locked)
                    || ((mode == "taskbar" || mode == "dock-top" || mode == "dock-bottom")
                        && state.config.show_hover_controls);
                if can_interact {
                    if !state.tracking_mouse {
                        let flags = if msg == WM_NCMOUSEMOVE {
                            TME_LEAVE | TME_NONCLIENT
                        } else {
                            TME_LEAVE
                        };
                        let mut tme = TRACKMOUSEEVENT {
                            cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                            dwFlags: flags,
                            hwndTrack: hwnd,
                            dwHoverTime: 0,
                        };
                        let _ = TrackMouseEvent(&mut tme);
                        state.tracking_mouse = true;
                    }
                    let mut need_redraw = false;
                    if !state.hovered {
                        state.hovered = true;
                        need_redraw = true;
                    }
                    if msg == WM_MOUSEMOVE {
                        let cx = (lparam.0 & 0xFFFF) as i16 as f32;
                        let cy = ((lparam.0 >> 16) & 0xFFFF) as i16 as f32;
                        let hit = state.hit_test_hover_btn(cx, cy);
                        if hit != state.hovered_btn {
                            state.hovered_btn = hit;
                            need_redraw = true;
                        }
                    } else if state.hovered_btn.is_some() {
                        state.hovered_btn = None;
                        need_redraw = true;
                    }
                    if need_redraw {
                        state.render();
                    }
                }
            }
            WM_LBUTTONUP => {
                let mode = state.config.mode.as_str();
                let is_bar = mode == "taskbar" || mode == "dock-top" || mode == "dock-bottom";
                let can_interact = (mode == "floating" && !state.config.locked)
                    || (is_bar && state.config.show_hover_controls);
                if can_interact {
                    let cx = (lparam.0 & 0xFFFF) as i16 as f32;
                    let cy = ((lparam.0 >> 16) & 0xFFFF) as i16 as f32;
                    if let Some(btn) = state.hit_test_hover_btn(cx, cy) {
                        match btn {
                            HoverBtn::Prev => {
                                let _ = state.app.emit(
                                    "smtc-action",
                                    serde_json::json!({ "action": "previous" }),
                                );
                            }
                            HoverBtn::PlayPause => {
                                let _ = state.app.emit(
                                    "smtc-action",
                                    serde_json::json!({ "action": "toggle" }),
                                );
                            }
                            HoverBtn::Next => {
                                let _ = state.app.emit(
                                    "smtc-action",
                                    serde_json::json!({ "action": "next" }),
                                );
                            }
                            HoverBtn::Lock => {
                                let _ = state.app.emit(
                                    "lyrics-tray-action",
                                    serde_json::json!({ "action": "toggleLock" }),
                                );
                            }
                            HoverBtn::Close => {
                                let _ = state.app.emit(
                                    "lyrics-tray-action",
                                    serde_json::json!({ "action": "toggle" }),
                                );
                            }
                        }
                        return LRESULT(0);
                    } else if is_bar {
                        // Clicking cover or lyric body brings Melo main window to front
                        if let Some(win) = state.app.get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                        return LRESULT(0);
                    }
                }
            }
            WM_MOUSELEAVE | WM_NCMOUSELEAVE => {
                state.tracking_mouse = false;
                if state.hovered || state.hovered_btn.is_some() {
                    state.hovered = false;
                    state.hovered_btn = None;
                    state.render();
                }
            }
            WM_ENTERSIZEMOVE => {
                state.is_dragging = true;
            }
            WM_MOVE => {
                if state.is_dragging
                    && !state.attached_to_taskbar
                    && state.config.mode == "floating"
                {
                    let mut r = RECT::default();
                    if GetWindowRect(hwnd, &mut r).is_ok() {
                        state.pos_x = r.left;
                        state.pos_y = r.top;
                    }
                }
            }
            WM_EXITSIZEMOVE => {
                state.is_dragging = false;
                if !state.attached_to_taskbar && state.config.mode == "floating" {
                    let mut r = RECT::default();
                    if GetWindowRect(hwnd, &mut r).is_ok() {
                        state.pos_x = r.left;
                        state.pos_y = r.top;
                        state.config.floating_x = Some(r.left);
                        state.config.floating_y = Some(r.top);
                        let _ = state.app.emit(
                            "desktop-lyrics-moved",
                            serde_json::json!({ "x": r.left, "y": r.top }),
                        );
                    }
                }
            }
            WM_DESTROY => {
                let _ = KillTimer(hwnd, TIMER_ANIMATION);
                let _ = KillTimer(hwnd, TIMER_WATCH);
                if state.hotkeys_registered {
                    let _ = UnregisterHotKey(hwnd, HK_TOGGLE_SHOW);
                    let _ = UnregisterHotKey(hwnd, HK_TOGGLE_LOCK);
                    let _ = UnregisterHotKey(hwnd, HK_SWITCH_MODE);
                    let _ = UnregisterHotKey(hwnd, HK_PLAY_PAUSE);
                    let _ = UnregisterHotKey(hwnd, HK_PREV_TRACK);
                    let _ = UnregisterHotKey(hwnd, HK_NEXT_TRACK);
                    state.hotkeys_registered = false;
                }
                PostQuitMessage(0);
                return LRESULT(0);
            }
            _ => {}
        }
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

pub fn run_lyrics_window(
    app: AppHandle,
    init_cfg: DesktopLyricsConfig,
    init_tl: TrackTimelineData,
    init_clk: PlaybackClock,
    rx: mpsc::Receiver<WorkerMsg>,
    hwnd_tx: mpsc::Sender<isize>,
) {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let hinst = GetModuleHandleW(None).unwrap_or_default();
        let class_name = w!("MeloNativeLyricsClass");

        let wc = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(wnd_proc),
            hInstance: hinst.into(),
            lpszClassName: class_name,
            ..Default::default()
        };
        let _ = RegisterClassExW(&wc);

        let hwnd = match CreateWindowExW(
            WS_EX_LAYERED
                | WS_EX_TOOLWINDOW
                | WS_EX_NOACTIVATE
                | WS_EX_TOPMOST
                | WS_EX_TRANSPARENT,
            class_name,
            w!("Melo Lyrics"),
            WS_POPUP,
            0,
            0,
            420,
            44,
            None,
            None,
            hinst,
            None,
        ) {
            Ok(h) => h,
            Err(_) => {
                let _ = hwnd_tx.send(0);
                return;
            }
        };

        let now = Instant::now();
        let mut state = Box::new(WindowState {
            app,
            hwnd,
            rx,
            config: init_cfg,
            timeline: init_tl,
            clock: init_clk,
            clock_synced_at: now,
            started_at: now,
            last_frame_at: now,
            hovered: false,
            hovered_btn: None,
            tracking_mouse: false,
            width: 420,
            height: 44,
            pos_x: 0,
            pos_y: 0,
            is_dragging: false,
            hidden_by_fullscreen: false,
            env_is_light: is_system_taskbar_light(),
            hotkeys_registered: false,
            anim_timer_active: false,
            anim_timer_ms: 16,
            watch_timer_active: false,
            last_tray_rect: RECT::default(),
            active_line_idx: None,
            prev_text: String::new(),
            transition_at: now,
            line_spring: SpringState::default(),
            scroll_spring: SpringState::default(),
            paused_since: if init_clk.is_playing { None } else { Some(now) },
            cover_accent: (96, 205, 255),
            cover_raw: None,
            cover_bitmap: None,
            cover_blur_bitmap: None,
            cover_blur_radius_cached: 0,
            attached_to_taskbar: false,
            attached_taskbar_hwnd: 0,
            attached_to_wallpaper: false,
            canvas: DibCanvas::new(),
            fx_canvas: DibCanvas::new(),
            blur_scratch: Vec::new(),
            res: RenderResources::new(),
            cached_main_layout: None,
        });

        let state_ptr = &mut *state as *mut WindowState;
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, state_ptr as isize);
        let _ = hwnd_tx.send(hwnd.0 as isize);

        state.apply_layout_and_style();

        let mut msg = MSG::default();
        while GetMessageW(&mut msg, HWND(std::ptr::null_mut()), 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
        drop(state);
    }
}
