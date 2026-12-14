//! Windows Taskbar Thumbnail Preview & Toolbar Buttons
//!
//! Implements:
//! - Square album-art iconic thumbnail in the Windows taskbar hover card
//!   via `DWMWA_FORCE_ICONIC_REPRESENTATION` + `DwmSetIconicThumbnail`.
//! - 4 native taskbar thumbnail toolbar buttons via `ITaskbarList3`:
//!   Previous | Play/Pause | Next | Favorite (Red Heart).

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

#[cfg(target_os = "windows")]
mod win_impl {
    use super::*;
    use std::ffi::c_void;
    use std::mem::size_of;
    use windows::core::w;
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows::Win32::Graphics::Dwm::{
        DwmInvalidateIconicBitmaps, DwmSetIconicLivePreviewBitmap, DwmSetIconicThumbnail,
        DwmSetWindowAttribute, DWMWA_FORCE_ICONIC_REPRESENTATION, DWMWA_HAS_ICONIC_BITMAP,
    };
    use windows::Win32::Graphics::Gdi::{
        CreateBitmap, CreateDIBSection, DeleteObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
        DIB_RGB_COLORS, HBITMAP,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::{
        DefSubclassProc, ITaskbarList3, SetWindowSubclass, TaskbarList, THBF_ENABLED, THB_FLAGS,
        THB_ICON, THB_TOOLTIP, THUMBBUTTON,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateIconIndirect, DestroyIcon, GetClientRect, GetWindowLongPtrW, PostMessageW,
        RegisterWindowMessageW, SetForegroundWindow, SetWindowLongPtrW, ShowWindow, GWL_STYLE,
        HICON, ICONINFO, SW_RESTORE, SW_SHOW, WM_APP, WM_COMMAND,
        WM_DWMSENDICONICLIVEPREVIEWBITMAP, WM_DWMSENDICONICTHUMBNAIL, WS_MAXIMIZEBOX,
        WS_MINIMIZEBOX, WS_SYSMENU,
    };

    const SUBCLASS_ID: usize = 0x4D45_4C4F; // 'MELO'
    const WM_MELO_SYNC_TASKBAR: u32 = WM_APP + 0x55;
    const THBN_CLICKED: u16 = 0x1800;

    const BTN_PREV: u32 = 4001;
    const BTN_TOGGLE: u32 = 4002;
    const BTN_NEXT: u32 = 4003;
    const BTN_LIKE: u32 = 4004;

    struct CoverBuffer {
        width: u32,
        height: u32,
        bgra: Vec<u8>,
    }

    struct SharedThumbState {
        hwnd: isize,
        app: Option<AppHandle>,
        is_playing: bool,
        is_liked: bool,
        has_track: bool,
        cover: Option<CoverBuffer>,
        buttons_added: bool,
        icons: Option<ThumbIcons>,
    }

    static TASKBAR_MSG: AtomicU32 = AtomicU32::new(0);
    static ACTIVATE_MSG: AtomicU32 = AtomicU32::new(0);

    struct ThumbIcons {
        prev: isize,
        play: isize,
        pause: isize,
        next: isize,
        heart_empty: isize,
        heart_filled: isize,
    }

    static STATE: OnceLock<Mutex<SharedThumbState>> = OnceLock::new();

    fn state() -> &'static Mutex<SharedThumbState> {
        STATE.get_or_init(|| {
            Mutex::new(SharedThumbState {
                hwnd: 0,
                app: None,
                is_playing: false,
                is_liked: false,
                has_track: false,
                cover: None,
                buttons_added: false,
                icons: None,
            })
        })
    }

    fn set_pixel(buf: &mut [u8], size: i32, x: i32, y: i32, b: u8, g: u8, r: u8, a: u8) {
        if x < 0 || y < 0 || x >= size || y >= size {
            return;
        }
        let idx = ((y * size + x) * 4) as usize;
        // Alpha blend over existing pixel
        let src_a = a as f32 / 255.0;
        let dst_a = buf[idx + 3] as f32 / 255.0;
        let out_a = src_a + dst_a * (1.0 - src_a);
        if out_a <= 0.001 {
            return;
        }
        buf[idx] = ((b as f32 * src_a + buf[idx] as f32 * dst_a * (1.0 - src_a)) / out_a)
            .clamp(0.0, 255.0) as u8;
        buf[idx + 1] = ((g as f32 * src_a + buf[idx + 1] as f32 * dst_a * (1.0 - src_a)) / out_a)
            .clamp(0.0, 255.0) as u8;
        buf[idx + 2] = ((r as f32 * src_a + buf[idx + 2] as f32 * dst_a * (1.0 - src_a)) / out_a)
            .clamp(0.0, 255.0) as u8;
        buf[idx + 3] = (out_a * 255.0).clamp(0.0, 255.0) as u8;
    }

    fn create_hicon_from_bgra(size: i32, pixels: &[u8]) -> HICON {
        unsafe {
            let bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: size,
                    biHeight: -size, // top-down
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bits: *mut c_void = std::ptr::null_mut();
            let hbm_color = CreateDIBSection(None, &bmi, DIB_RGB_COLORS, &mut bits, None, 0);
            let Ok(hbm_color) = hbm_color else {
                return HICON::default();
            };
            if !bits.is_null() {
                std::ptr::copy_nonoverlapping(pixels.as_ptr(), bits as *mut u8, pixels.len());
            }
            let mask_bytes = vec![0u8; ((size * size) / 8) as usize];
            let hbm_mask = CreateBitmap(size, size, 1, 1, Some(mask_bytes.as_ptr() as *const c_void));
            let info = ICONINFO {
                fIcon: BOOL(1),
                xHotspot: 0,
                yHotspot: 0,
                hbmMask: hbm_mask,
                hbmColor: hbm_color,
            };
            let hicon = CreateIconIndirect(&info).unwrap_or_default();
            let _ = DeleteObject(hbm_color);
            let _ = DeleteObject(hbm_mask);
            hicon
        }
    }

    fn draw_prev_icon() -> HICON {
        let s = 32i32;
        let mut buf = vec![0u8; (s * s * 4) as usize];
        // Vertical bar on left (x: 8..10, y: 8..24)
        for y in 8..24 {
            for x in 8..11 {
                set_pixel(&mut buf, s, x, y, 255, 255, 255, 245);
            }
        }
        // Left-pointing triangle (x: 12..23)
        for y in 8..24 {
            let dy = (y as f32 - 15.5).abs();
            let span = ((8.0 - dy) * 1.4).max(0.0);
            let x_start = 12.0 + (11.0 - span);
            for x in 12..24 {
                let d = x as f32 - x_start;
                if d >= 0.0 {
                    let a = ((d + 0.6).min(1.0) * 245.0) as u8;
                    set_pixel(&mut buf, s, x, y, 255, 255, 255, a);
                }
            }
        }
        create_hicon_from_bgra(s, &buf)
    }

    fn draw_next_icon() -> HICON {
        let s = 32i32;
        let mut buf = vec![0u8; (s * s * 4) as usize];
        // Right-pointing triangle (x: 8..20)
        for y in 8..24 {
            let dy = (y as f32 - 15.5).abs();
            let span = ((8.0 - dy) * 1.4).max(0.0);
            let x_end = 8.0 + span;
            for x in 8..20 {
                let d = x_end - x as f32;
                if d >= 0.0 {
                    let a = ((d + 0.6).min(1.0) * 245.0) as u8;
                    set_pixel(&mut buf, s, x, y, 255, 255, 255, a);
                }
            }
        }
        // Vertical bar on right (x: 21..24, y: 8..24)
        for y in 8..24 {
            for x in 21..24 {
                set_pixel(&mut buf, s, x, y, 255, 255, 255, 245);
            }
        }
        create_hicon_from_bgra(s, &buf)
    }

    fn draw_play_icon() -> HICON {
        let s = 32i32;
        let mut buf = vec![0u8; (s * s * 4) as usize];
        for y in 7..25 {
            let dy = (y as f32 - 15.5).abs();
            let span = ((9.0 - dy) * 1.48).max(0.0);
            let x_end = 10.0 + span;
            for x in 10..24 {
                let d = x_end - x as f32;
                if d >= 0.0 {
                    let a = ((d + 0.6).min(1.0) * 245.0) as u8;
                    set_pixel(&mut buf, s, x, y, 255, 255, 255, a);
                }
            }
        }
        create_hicon_from_bgra(s, &buf)
    }

    fn draw_pause_icon() -> HICON {
        let s = 32i32;
        let mut buf = vec![0u8; (s * s * 4) as usize];
        for y in 8..24 {
            for x in 10..14 {
                set_pixel(&mut buf, s, x, y, 255, 255, 255, 245);
            }
            for x in 18..22 {
                set_pixel(&mut buf, s, x, y, 255, 255, 255, 245);
            }
        }
        create_hicon_from_bgra(s, &buf)
    }

    /// Exact 2D signed distance to a crisp classic heart (IQ sdHeart, unit gradient everywhere)
    fn sd_heart(mut x: f32, y: f32) -> f32 {
        x = x.abs();
        let dot2 = |a: f32, b: f32| a * a + b * b;
        if y + x > 1.0 {
            return (dot2(x - 0.25, y - 0.75)).sqrt() - (2.0f32).sqrt() / 4.0;
        }
        let d1 = dot2(x, y - 1.0);
        let m = 0.5 * (x + y).max(0.0);
        let d2 = dot2(x - m, y - m);
        d1.min(d2).sqrt() * (x - y).signum()
    }

    fn draw_heart_icon(filled: bool) -> HICON {
        let s = 32i32;
        let mut buf = vec![0u8; (s * s * 4) as usize];
        let (b, g, r) = if filled { (94u8, 72u8, 255u8) } else { (255, 255, 255) };
        let scale = 17.5f32;
        let stroke_half = 0.068f32;
        let aa = 0.045f32;

        for py in 0..s {
            for px in 0..s {
                // 2x2 supersampling for crisp edges at Windows taskbar DPI
                let mut cov = 0.0f32;
                for sy in 0..2 {
                    for sx in 0..2 {
                        let fx = px as f32 + 0.25 + sx as f32 * 0.5;
                        let fy = py as f32 + 0.25 + sy as f32 * 0.5;
                        let x = (fx - 16.0) / scale;
                        let y = (24.4 - fy) / scale;
                        let d = sd_heart(x, y);
                        let c = if filled {
                            ((aa - d) / (2.0 * aa)).clamp(0.0, 1.0)
                        } else {
                            let ring = d.abs() - stroke_half;
                            ((aa - ring) / (2.0 * aa)).clamp(0.0, 1.0)
                        };
                        cov += c;
                    }
                }
                cov *= 0.25;
                if cov > 0.01 {
                    let a = (cov * 248.0).clamp(0.0, 255.0) as u8;
                    set_pixel(&mut buf, s, px, py, b, g, r, a);
                }
            }
        }
        create_hicon_from_bgra(s, &buf)
    }

    fn ensure_icons(st: &mut SharedThumbState) {
        if st.icons.is_none() {
            st.icons = Some(ThumbIcons {
                prev: draw_prev_icon().0 as isize,
                play: draw_play_icon().0 as isize,
                pause: draw_pause_icon().0 as isize,
                next: draw_next_icon().0 as isize,
                heart_empty: draw_heart_icon(false).0 as isize,
                heart_filled: draw_heart_icon(true).0 as isize,
            });
        }
    }

    fn write_tip(dst: &mut [u16; 260], text: &str) {
        dst.fill(0);
        for (i, ch) in text.encode_utf16().take(259).enumerate() {
            dst[i] = ch;
        }
    }

    fn build_buttons(st: &SharedThumbState) -> Option<[THUMBBUTTON; 4]> {
        let icons = st.icons.as_ref()?;
        let mut b0 = THUMBBUTTON {
            dwMask: THB_ICON | THB_TOOLTIP | THB_FLAGS,
            iId: BTN_PREV,
            hIcon: HICON(icons.prev as *mut c_void),
            dwFlags: THBF_ENABLED,
            ..Default::default()
        };
        write_tip(&mut b0.szTip, "上一首");

        let mut b1 = THUMBBUTTON {
            dwMask: THB_ICON | THB_TOOLTIP | THB_FLAGS,
            iId: BTN_TOGGLE,
            hIcon: HICON(if st.is_playing { icons.pause } else { icons.play } as *mut c_void),
            dwFlags: THBF_ENABLED,
            ..Default::default()
        };
        write_tip(&mut b1.szTip, if st.is_playing { "暂停" } else { "播放" });

        let mut b2 = THUMBBUTTON {
            dwMask: THB_ICON | THB_TOOLTIP | THB_FLAGS,
            iId: BTN_NEXT,
            hIcon: HICON(icons.next as *mut c_void),
            dwFlags: THBF_ENABLED,
            ..Default::default()
        };
        write_tip(&mut b2.szTip, "下一首");

        let mut b3 = THUMBBUTTON {
            dwMask: THB_ICON | THB_TOOLTIP | THB_FLAGS,
            iId: BTN_LIKE,
            hIcon: HICON(
                if st.is_liked { icons.heart_filled } else { icons.heart_empty } as *mut c_void,
            ),
            dwFlags: THBF_ENABLED,
            ..Default::default()
        };
        write_tip(&mut b3.szTip, if st.is_liked { "取消喜欢" } else { "喜欢" });

        Some([b0, b1, b2, b3])
    }

    fn apply_taskbar_on_ui_thread(hwnd: HWND, force_readd: bool) {
        let (has_cover, buttons, already_added) = {
            let Ok(mut st) = state().lock() else { return };
            ensure_icons(&mut st);
            if force_readd {
                st.buttons_added = false;
            }
            (
                st.has_track && st.cover.is_some(),
                build_buttons(&st),
                st.buttons_added,
            )
        };

        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);

            // 1. Update thumbnail toolbar buttons
            if let Some(btns) = buttons {
                if let Ok(tb) = CoCreateInstance::<_, ITaskbarList3>(&TaskbarList, None, CLSCTX_ALL) {
                    if tb.HrInit().is_ok() {
                        if !already_added {
                            if tb.ThumbBarAddButtons(hwnd, &btns).is_ok() {
                                if let Ok(mut st) = state().lock() {
                                    st.buttons_added = true;
                                }
                            } else {
                                let _ = tb.ThumbBarUpdateButtons(hwnd, &btns);
                            }
                        } else {
                            let _ = tb.ThumbBarUpdateButtons(hwnd, &btns);
                        }
                    }
                }
            }

            // 2. Toggle custom iconic thumbnail when track artwork is available
            let enable = BOOL(if has_cover { 1 } else { 0 });
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_FORCE_ICONIC_REPRESENTATION,
                &enable as *const BOOL as *const c_void,
                size_of::<BOOL>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_HAS_ICONIC_BITMAP,
                &enable as *const BOOL as *const c_void,
                size_of::<BOOL>() as u32,
            );
            if has_cover {
                let _ = DwmInvalidateIconicBitmaps(hwnd);
            }
        }
    }

    fn build_scaled_square_dib(cover: &CoverBuffer, max_w: i32, max_h: i32) -> Option<HBITMAP> {
        if cover.width == 0 || cover.height == 0 || max_w <= 0 || max_h <= 0 {
            return None;
        }
        let side = max_w.min(max_h).max(16);
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: side,
                biHeight: -side, // top-down
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let mut bits: *mut c_void = std::ptr::null_mut();
        let hbmp = unsafe { CreateDIBSection(None, &bmi, DIB_RGB_COLORS, &mut bits, None, 0) }.ok()?;
        if bits.is_null() {
            unsafe { let _ = DeleteObject(hbmp); }
            return None;
        }

        let dst = unsafe { std::slice::from_raw_parts_mut(bits as *mut u8, (side * side * 4) as usize) };
        let sw = cover.width as usize;
        let sh = cover.height as usize;
        let src = &cover.bgra;
        if src.len() < sw * sh * 4 {
            unsafe { let _ = DeleteObject(hbmp); }
            return None;
        }

        // Bilinear scaling to crisp square album art
        let sx_scale = sw as f32 / side as f32;
        let sy_scale = sh as f32 / side as f32;
        let r_corner = (side as f32 * 0.04).max(2.0);
        for y in 0..side as usize {
            let fy = ((y as f32 + 0.5) * sy_scale - 0.5).clamp(0.0, (sh - 1) as f32);
            let y0 = fy.floor() as usize;
            let y1 = (y0 + 1).min(sh - 1);
            let wy = fy - y0 as f32;

            for x in 0..side as usize {
                let fx = ((x as f32 + 0.5) * sx_scale - 0.5).clamp(0.0, (sw - 1) as f32);
                let x0 = fx.floor() as usize;
                let x1 = (x0 + 1).min(sw - 1);
                let wx = fx - x0 as f32;

                let i00 = (y0 * sw + x0) * 4;
                let i10 = (y0 * sw + x1) * 4;
                let i01 = (y1 * sw + x0) * 4;
                let i11 = (y1 * sw + x1) * 4;

                let di = (y * side as usize + x) * 4;
                for c in 0..3 {
                    let top = src[i00 + c] as f32 * (1.0 - wx) + src[i10 + c] as f32 * wx;
                    let bot = src[i01 + c] as f32 * (1.0 - wx) + src[i11 + c] as f32 * wx;
                    dst[di + c] = (top * (1.0 - wy) + bot * wy).clamp(0.0, 255.0) as u8;
                }
                // Subtle rounded corners via alpha
                let mut alpha = 255u8;
                let cx = (x as f32 + 0.5).min(side as f32 - (x as f32 + 0.5));
                let cy = (y as f32 + 0.5).min(side as f32 - (y as f32 + 0.5));
                if cx < r_corner && cy < r_corner {
                    let dx = r_corner - cx;
                    let dy = r_corner - cy;
                    let dist = (dx * dx + dy * dy).sqrt();
                    if dist > r_corner {
                        alpha = ((1.0 - (dist - r_corner)).clamp(0.0, 1.0) * 255.0) as u8;
                    }
                }
                dst[di + 3] = alpha;
            }
        }
        Some(hbmp)
    }

    unsafe extern "system" fn subclass_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _uid: usize,
        _ref_data: usize,
    ) -> LRESULT {
        let taskbar_msg = TASKBAR_MSG.load(Ordering::Relaxed);
        let activate_msg = ACTIVATE_MSG.load(Ordering::Relaxed);

        if activate_msg != 0 && msg == activate_msg {
            // Clone AppHandle and DROP the mutex BEFORE calling any window APIs
            // (ShowWindow / win.show synchronously re-enter subclass_proc on this UI thread!)
            let app_opt = state().lock().ok().and_then(|st| st.app.clone());
            unsafe {
                let _ = ShowWindow(hwnd, SW_SHOW);
                let _ = ShowWindow(hwnd, SW_RESTORE);
                let _ = SetForegroundWindow(hwnd);
            }
            if let Some(app) = app_opt {
                use tauri::Manager;
                let _ = app.emit("window-background-changed", serde_json::json!({ "hidden": false }));
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.show();
                    let _ = win.unminimize();
                    let _ = win.set_focus();
                }
            }
            return LRESULT(0);
        }

        if taskbar_msg != 0 && msg == taskbar_msg {
            apply_taskbar_on_ui_thread(hwnd, true);
            return DefSubclassProc(hwnd, msg, wparam, lparam);
        }

        if msg == WM_MELO_SYNC_TASKBAR {
            apply_taskbar_on_ui_thread(hwnd, false);
            return LRESULT(0);
        }

        if msg == WM_COMMAND {
            let code = ((wparam.0 >> 16) & 0xFFFF) as u16;
            let id = (wparam.0 & 0xFFFF) as u32;
            if code == THBN_CLICKED {
                let action = match id {
                    BTN_PREV => Some("previous"),
                    BTN_TOGGLE => Some("toggle"),
                    BTN_NEXT => Some("next"),
                    BTN_LIKE => Some("toggleLike"),
                    _ => None,
                };
                if let Some(act) = action {
                    let app_opt = state().lock().ok().and_then(|st| st.app.clone());
                    if let Some(app) = app_opt {
                        let _ = app.emit("smtc-action", serde_json::json!({ "action": act }));
                    }
                    return LRESULT(0);
                }
            }
        }

        if msg == WM_DWMSENDICONICTHUMBNAIL {
            let max_w = ((lparam.0 >> 16) & 0xFFFF) as i32;
            let max_h = (lparam.0 & 0xFFFF) as i32;
            let hbmp = state()
                .lock()
                .ok()
                .and_then(|st| st.cover.as_ref().and_then(|c| build_scaled_square_dib(c, max_w, max_h)));
            if let Some(hbmp) = hbmp {
                let _ = DwmSetIconicThumbnail(hwnd, hbmp, 0);
                let _ = DeleteObject(hbmp);
                return LRESULT(0);
            }
        }

        if msg == WM_DWMSENDICONICLIVEPREVIEWBITMAP {
            let mut rc = RECT::default();
            let _ = GetClientRect(hwnd, &mut rc);
            let w = (rc.right - rc.left).max(200);
            let h = (rc.bottom - rc.top).max(200);
            let side = w.min(h).min(480);
            let hbmp = state()
                .lock()
                .ok()
                .and_then(|st| st.cover.as_ref().and_then(|c| build_scaled_square_dib(c, side, side)));
            if let Some(hbmp) = hbmp {
                let pt = POINT {
                    x: (w - side) / 2,
                    y: (h - side) / 2,
                };
                let _ = DwmSetIconicLivePreviewBitmap(hwnd, hbmp, Some(&pt), 0);
                let _ = DeleteObject(hbmp);
                return LRESULT(0);
            }
        }

        DefSubclassProc(hwnd, msg, wparam, lparam)
    }

    pub fn init(hwnd_raw: isize, app: AppHandle) {
        if hwnd_raw == 0 {
            return;
        }
        let hwnd = HWND(hwnd_raw as *mut c_void);
        let msg = unsafe { RegisterWindowMessageW(w!("TaskbarButtonCreated")) };
        let act_msg = unsafe { RegisterWindowMessageW(w!("MeloMusicActivateExistingWindow")) };
        TASKBAR_MSG.store(msg, Ordering::Relaxed);
        ACTIVATE_MSG.store(act_msg, Ordering::Relaxed);
        if let Ok(mut st) = state().lock() {
            st.hwnd = hwnd_raw;
            st.app = Some(app);
        }
        // Record main HWND + PID so secondary launches can wake a hidden tray window directly
        let pid = std::process::id();
        let marker = std::env::temp_dir().join("melo_main_hwnd.txt");
        let _ = std::fs::write(marker, format!("{hwnd_raw}:{pid}"));
        unsafe {
            // Ensure frameless window still exposes standard Windows taskbar right-click system menu
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
            let desired = style
                | (WS_SYSMENU.0 as isize)
                | (WS_MINIMIZEBOX.0 as isize)
                | (WS_MAXIMIZEBOX.0 as isize);
            if desired != style {
                SetWindowLongPtrW(hwnd, GWL_STYLE, desired);
            }
            let _ = SetWindowSubclass(hwnd, Some(subclass_proc), SUBCLASS_ID, 0);
            let _ = PostMessageW(hwnd, WM_MELO_SYNC_TASKBAR, WPARAM(0), LPARAM(0));
        }
    }

    pub fn update_state(is_playing: bool, is_liked: bool, has_track: bool) {
        let hwnd_raw = {
            let Ok(mut st) = state().lock() else { return };
            st.is_playing = is_playing;
            st.is_liked = is_liked;
            st.has_track = has_track;
            if !has_track {
                st.cover = None;
            }
            st.hwnd
        };
        if hwnd_raw != 0 {
            unsafe {
                let _ = PostMessageW(
                    HWND(hwnd_raw as *mut c_void),
                    WM_MELO_SYNC_TASKBAR,
                    WPARAM(0),
                    LPARAM(0),
                );
            }
        }
    }

    pub fn update_cover(width: u32, height: u32, bgra: Vec<u8>) {
        if width == 0 || height == 0 || bgra.len() < (width * height * 4) as usize {
            return;
        }
        let hwnd_raw = {
            let Ok(mut st) = state().lock() else { return };
            st.cover = Some(CoverBuffer { width, height, bgra });
            st.has_track = true;
            st.hwnd
        };
        if hwnd_raw != 0 {
            unsafe {
                let _ = PostMessageW(
                    HWND(hwnd_raw as *mut c_void),
                    WM_MELO_SYNC_TASKBAR,
                    WPARAM(0),
                    LPARAM(0),
                );
            }
        }
    }

    pub fn cleanup() {
        if let Ok(mut st) = state().lock() {
            if let Some(icons) = st.icons.take() {
                unsafe {
                    let _ = DestroyIcon(HICON(icons.prev as *mut c_void));
                    let _ = DestroyIcon(HICON(icons.play as *mut c_void));
                    let _ = DestroyIcon(HICON(icons.pause as *mut c_void));
                    let _ = DestroyIcon(HICON(icons.next as *mut c_void));
                    let _ = DestroyIcon(HICON(icons.heart_empty as *mut c_void));
                    let _ = DestroyIcon(HICON(icons.heart_filled as *mut c_void));
                }
            }
        }
    }
}

pub fn init(hwnd_raw: isize, app: AppHandle) {
    #[cfg(target_os = "windows")]
    win_impl::init(hwnd_raw, app);
    #[cfg(not(target_os = "windows"))]
    let _ = (hwnd_raw, app);
}

pub fn update_state(is_playing: bool, is_liked: bool, has_track: bool) {
    #[cfg(target_os = "windows")]
    win_impl::update_state(is_playing, is_liked, has_track);
    #[cfg(not(target_os = "windows"))]
    let _ = (is_playing, is_liked, has_track);
}

pub fn update_cover(width: u32, height: u32, bgra: Vec<u8>) {
    #[cfg(target_os = "windows")]
    win_impl::update_cover(width, height, bgra);
    #[cfg(not(target_os = "windows"))]
    let _ = (width, height, bgra);
}

pub fn cleanup() {
    #[cfg(target_os = "windows")]
    win_impl::cleanup();
}
