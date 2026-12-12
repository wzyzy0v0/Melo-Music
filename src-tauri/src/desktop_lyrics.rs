use serde::{Deserialize, Serialize};
use std::sync::{mpsc, Mutex};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncLyricWord {
    pub text: String,
    pub start_ms: u64,
    pub end_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncLyricLine {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
    pub translation: String,
    pub roman: String,
    pub words: Vec<SyncLyricWord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DesktopLyricsConfig {
    pub enabled: bool,
    /// "taskbar" | "floating" | "dock-top" | "dock-bottom" | "dock-left" | "dock-right" | "wallpaper"
    pub mode: String,
    /// "left" | "center" | "right"
    pub taskbar_align: String,
    pub taskbar_offset_x: i32,
    pub taskbar_width: i32,
    pub locked: bool,
    /// "auto" | "translation" | "roman" | "next" | "none"
    pub sub_line_mode: String,
    pub font_family: String,
    pub font_size: f32,
    /// 400 | 500 | 600 | 700
    pub font_weight: u16,
    /// "auto" | "accent" | "chameleon" | "white" | "dark"
    pub color_mode: String,
    pub show_album_art: bool,
    pub karaoke_sweep: bool,
    pub glow_effect: bool,
    pub text_stroke: bool,
    pub line_transition: bool,
    pub auto_hide_when_paused: bool,
    pub bg_opacity: f32,
    /// Offset in milliseconds (-3000 .. +3000)
    pub lyric_offset_ms: i32,
    pub global_hotkeys: bool,
    pub floating_x: Option<i32>,
    pub floating_y: Option<i32>,
}

impl Default for DesktopLyricsConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            mode: "taskbar".to_string(),
            taskbar_align: "left".to_string(),
            taskbar_offset_x: 0,
            taskbar_width: 400,
            locked: false,
            sub_line_mode: "auto".to_string(),
            font_family: "Microsoft YaHei UI".to_string(),
            font_size: 14.0,
            font_weight: 500,
            color_mode: "auto".to_string(),
            show_album_art: true,
            karaoke_sweep: true,
            glow_effect: false,
            text_stroke: false,
            line_transition: true,
            auto_hide_when_paused: false,
            bg_opacity: 0.42,
            lyric_offset_ms: 0,
            global_hotkeys: true,
            floating_x: None,
            floating_y: None,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct TrackTimelineData {
    pub fallback_title: String,
    pub fallback_sub: String,
    pub lines: Vec<SyncLyricLine>,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct PlaybackClock {
    pub position_ms: u64,
    pub is_playing: bool,
}

enum WorkerMsg {
    SetConfig(DesktopLyricsConfig),
    SetTimeline(TrackTimelineData),
    SyncClock(PlaybackClock),
    SetCoverAccent((u8, u8, u8)),
    SetCoverBitmap(Option<(u32, u32, Vec<u8>)>),
    Shutdown,
}

pub struct DesktopLyricsManager {
    app: AppHandle,
    inner: Mutex<InnerState>,
}

struct InnerState {
    config: DesktopLyricsConfig,
    timeline: TrackTimelineData,
    clock: PlaybackClock,
    cover_accent: Option<(u8, u8, u8)>,
    cover_bitmap: Option<(u32, u32, Vec<u8>)>,
    tx: Option<mpsc::Sender<WorkerMsg>>,
    #[cfg(target_os = "windows")]
    hwnd_raw: isize,
}

impl DesktopLyricsManager {
    pub fn new(app: AppHandle) -> Self {
        Self {
            app,
            inner: Mutex::new(InnerState {
                config: DesktopLyricsConfig::default(),
                timeline: TrackTimelineData::default(),
                clock: PlaybackClock::default(),
                cover_accent: None,
                cover_bitmap: None,
                tx: None,
                #[cfg(target_os = "windows")]
                hwnd_raw: 0,
            }),
        }
    }

    fn ensure_worker_locked(app: &AppHandle, guard: &mut InnerState) {
        #[cfg(target_os = "windows")]
        {
            if guard.tx.is_some() {
                return;
            }
            let (tx, rx) = mpsc::channel::<WorkerMsg>();
            let (hwnd_tx, hwnd_rx) = mpsc::channel::<isize>();
            let init_cfg = guard.config.clone();
            let init_tl = guard.timeline.clone();
            let init_clk = guard.clock;
            let app_clone = app.clone();
            std::thread::Builder::new()
                .name("melo-lyrics-native".into())
                .spawn(move || {
                    win32_impl::run_lyrics_window(
                        app_clone, init_cfg, init_tl, init_clk, rx, hwnd_tx,
                    );
                })
                .ok();
            if let Ok(hwnd_val) = hwnd_rx.recv_timeout(std::time::Duration::from_secs(2)) {
                if let Some(acc) = guard.cover_accent {
                    let _ = tx.send(WorkerMsg::SetCoverAccent(acc));
                }
                if let Some(bm) = guard.cover_bitmap.clone() {
                    let _ = tx.send(WorkerMsg::SetCoverBitmap(Some(bm)));
                }
                guard.hwnd_raw = hwnd_val;
                guard.tx = Some(tx);
                win32_impl::notify_hwnd(hwnd_val);
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = (app, guard);
        }
    }

    pub fn update_config(&self, config: DesktopLyricsConfig) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        let should_spawn = (config.enabled || config.global_hotkeys) && guard.tx.is_none();
        guard.config = config.clone();

        if should_spawn {
            Self::ensure_worker_locked(&self.app, &mut guard);
            return;
        }

        if let Some(tx) = &guard.tx {
            let _ = tx.send(WorkerMsg::SetConfig(config));
            #[cfg(target_os = "windows")]
            win32_impl::notify_hwnd(guard.hwnd_raw);
        }
    }

    pub fn set_timeline(
        &self,
        fallback_title: String,
        fallback_sub: String,
        lines: Vec<SyncLyricLine>,
    ) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        let tl = TrackTimelineData {
            fallback_title,
            fallback_sub,
            lines,
        };
        guard.timeline = tl.clone();
        if let Some(tx) = &guard.tx {
            let _ = tx.send(WorkerMsg::SetTimeline(tl));
            #[cfg(target_os = "windows")]
            win32_impl::notify_hwnd(guard.hwnd_raw);
        }
    }

    pub fn sync_clock(&self, position_ms: u64, is_playing: bool) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        let clk = PlaybackClock {
            position_ms,
            is_playing,
        };
        guard.clock = clk;
        if let Some(tx) = &guard.tx {
            let _ = tx.send(WorkerMsg::SyncClock(clk));
            #[cfg(target_os = "windows")]
            win32_impl::notify_hwnd(guard.hwnd_raw);
        }
    }

    pub fn set_cover_accent(&self, r: u8, g: u8, b: u8) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        guard.cover_accent = Some((r, g, b));
        if let Some(tx) = &guard.tx {
            let _ = tx.send(WorkerMsg::SetCoverAccent((r, g, b)));
            #[cfg(target_os = "windows")]
            win32_impl::notify_hwnd(guard.hwnd_raw);
        }
    }

    pub fn set_cover_bitmap(&self, width: u32, height: u32, bgra: Vec<u8>) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        let payload = if width > 0 && height > 0 && bgra.len() == (width * height * 4) as usize {
            Some((width, height, bgra))
        } else {
            None
        };
        guard.cover_bitmap = payload.clone();
        if let Some(tx) = &guard.tx {
            let _ = tx.send(WorkerMsg::SetCoverBitmap(payload));
            #[cfg(target_os = "windows")]
            win32_impl::notify_hwnd(guard.hwnd_raw);
        }
    }

    pub fn update_line(&self, text: String, translation: String) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        if !guard.timeline.lines.is_empty() {
            return;
        }
        if guard.timeline.fallback_title == text && guard.timeline.fallback_sub == translation {
            return;
        }
        guard.timeline.fallback_title = text;
        guard.timeline.fallback_sub = translation;
        let tl = guard.timeline.clone();
        if let Some(tx) = &guard.tx {
            let _ = tx.send(WorkerMsg::SetTimeline(tl));
            #[cfg(target_os = "windows")]
            win32_impl::notify_hwnd(guard.hwnd_raw);
        }
    }

    pub fn get_config(&self) -> DesktopLyricsConfig {
        self.inner
            .lock()
            .map(|g| g.config.clone())
            .unwrap_or_default()
    }

    pub fn shutdown(&self) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        if let Some(tx) = guard.tx.take() {
            let _ = tx.send(WorkerMsg::Shutdown);
            #[cfg(target_os = "windows")]
            win32_impl::notify_hwnd(guard.hwnd_raw);
        }
        #[cfg(target_os = "windows")]
        {
            guard.hwnd_raw = 0;
        }
    }
}

#[cfg(target_os = "windows")]
mod win32_impl {
    use super::*;
    use crate::theme::get_system_theme_colors;
    use std::ffi::c_void;
    use std::time::Instant;
    use windows::core::{w, Interface, PCWSTR};
    use windows::Win32::Foundation::{BOOL, COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
    use windows::Win32::Graphics::Direct2D::Common::{
        D2D1_ALPHA_MODE_PREMULTIPLIED, D2D1_COLOR_F, D2D1_PIXEL_FORMAT, D2D_POINT_2F, D2D_RECT_F,
        D2D_SIZE_U,
    };
    use windows::Win32::Graphics::Direct2D::{
        D2D1CreateFactory, ID2D1Bitmap, ID2D1DCRenderTarget, ID2D1Factory, ID2D1RenderTarget,
        D2D1_ANTIALIAS_MODE_PER_PRIMITIVE, D2D1_BITMAP_INTERPOLATION_MODE_LINEAR,
        D2D1_BITMAP_PROPERTIES, D2D1_DRAW_TEXT_OPTIONS_CLIP, D2D1_FACTORY_TYPE_SINGLE_THREADED,
        D2D1_RENDER_TARGET_PROPERTIES, D2D1_RENDER_TARGET_TYPE_DEFAULT, D2D1_ROUNDED_RECT,
        D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE,
    };
    use windows::Win32::Graphics::DirectWrite::{
        DWriteCreateFactory, IDWriteFactory, IDWriteTextFormat, IDWriteTextLayout,
        DWRITE_FACTORY_TYPE_SHARED, DWRITE_FONT_STRETCH_NORMAL, DWRITE_FONT_STYLE_NORMAL,
        DWRITE_FONT_WEIGHT, DWRITE_HIT_TEST_METRICS, DWRITE_PARAGRAPH_ALIGNMENT_CENTER,
        DWRITE_TEXT_ALIGNMENT, DWRITE_TEXT_ALIGNMENT_CENTER, DWRITE_TEXT_ALIGNMENT_LEADING,
        DWRITE_TEXT_ALIGNMENT_TRAILING, DWRITE_TEXT_METRICS, DWRITE_WORD_WRAPPING_NO_WRAP,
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
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, EnumWindows,
        FindWindowExW, FindWindowW, GetForegroundWindow, GetMessageW, GetSystemMetrics,
        GetWindowLongPtrW, GetWindowRect, KillTimer, PostMessageW, PostQuitMessage,
        RegisterClassExW, SendMessageTimeoutW, SetParent, SetTimer, SetWindowLongPtrW,
        SetWindowPos, ShowWindow, TranslateMessage, UpdateLayeredWindow, CS_HREDRAW, CS_VREDRAW,
        GWLP_HWNDPARENT, GWLP_USERDATA, GWL_EXSTYLE, HTCAPTION, HTCLIENT, HWND_BOTTOM,
        HWND_TOPMOST, MSG, SMTO_NORMAL, SM_CXSCREEN, SM_CYSCREEN, SWP_NOACTIVATE, SWP_NOMOVE,
        SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE, SW_SHOWNOACTIVATE, ULW_ALPHA, WM_APP, WM_DESTROY,
        WM_EXITSIZEMOVE, WM_HOTKEY, WM_LBUTTONUP, WM_MOUSEMOVE, WM_NCHITTEST, WM_NCMOUSELEAVE,
        WM_NCMOUSEMOVE, WM_TIMER, WNDCLASSEXW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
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

    /// Locate Windows desktop WorkerW layer right behind desktop icons for Wallpaper Mode
    fn find_desktop_workerw() -> Option<HWND> {
        unsafe {
            let progman = FindWindowW(w!("Progman"), PCWSTR::null()).ok()?;
            let mut result: usize = 0;
            let _ = SendMessageTimeoutW(
                progman,
                0x052C,
                WPARAM(0),
                LPARAM(0),
                SMTO_NORMAL,
                500,
                Some(&mut result),
            );

            let mut target_workerw = HWND(std::ptr::null_mut());
            unsafe extern "system" fn enum_proc(top: HWND, lparam: LPARAM) -> BOOL {
                if let Ok(defview) = FindWindowExW(
                    top,
                    HWND(std::ptr::null_mut()),
                    w!("SHELLDLL_DefView"),
                    PCWSTR::null(),
                ) {
                    if !defview.0.is_null() {
                        if let Ok(worker) = FindWindowExW(
                            HWND(std::ptr::null_mut()),
                            top,
                            w!("WorkerW"),
                            PCWSTR::null(),
                        ) {
                            if !worker.0.is_null() {
                                let out = lparam.0 as *mut HWND;
                                *out = worker;
                                return BOOL(0);
                            }
                        }
                    }
                }
                BOOL(1)
            }
            let _ = EnumWindows(Some(enum_proc), LPARAM(&mut target_workerw as *mut HWND as isize));
            if !target_workerw.0.is_null() {
                Some(target_workerw)
            } else {
                Some(progman)
            }
        }
    }

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum HoverBtn {
        Prev,
        PlayPause,
        Next,
        Lock,
        Close,
    }

    pub fn notify_hwnd(hwnd_raw: isize) {
        if hwnd_raw != 0 {
            unsafe {
                let _ = PostMessageW(
                    HWND(hwnd_raw as *mut c_void),
                    WM_APP_UPDATE,
                    WPARAM(0),
                    LPARAM(0),
                );
            }
        }
    }

    fn is_system_taskbar_light() -> bool {
        unsafe {
            let mut value: u32 = 0;
            let mut size: u32 = std::mem::size_of::<u32>() as u32;
            let status = RegGetValueW(
                HKEY_CURRENT_USER,
                w!(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"),
                w!("SystemUsesLightTheme"),
                RRF_RT_REG_DWORD,
                None,
                Some(&mut value as *mut u32 as *mut c_void),
                Some(&mut size),
            );
            status.is_ok() && value == 1
        }
    }

    fn is_foreground_fullscreen(self_hwnd: HWND) -> bool {
        unsafe {
            let fg = GetForegroundWindow();
            if fg.0.is_null() || fg == self_hwnd {
                return false;
            }
            let tray = FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null())
                .unwrap_or(HWND(std::ptr::null_mut()));
            if fg == tray {
                return false;
            }
            let mut r = RECT::default();
            if GetWindowRect(fg, &mut r).is_err() {
                return false;
            }
            let sw = GetSystemMetrics(SM_CXSCREEN);
            let sh = GetSystemMetrics(SM_CYSCREEN);
            r.left <= 0 && r.top <= 0 && r.right >= sw && r.bottom >= sh
        }
    }

    struct DibCanvas {
        mem_dc: HDC,
        bmp: HBITMAP,
        old_obj: HGDIOBJ,
        width: i32,
        height: i32,
    }

    impl DibCanvas {
        fn new() -> Self {
            Self {
                mem_dc: HDC(std::ptr::null_mut()),
                bmp: HBITMAP(std::ptr::null_mut()),
                old_obj: HGDIOBJ(std::ptr::null_mut()),
                width: 0,
                height: 0,
            }
        }

        fn ensure_size(&mut self, w: i32, h: i32) -> bool {
            if w <= 0 || h <= 0 {
                return false;
            }
            if !self.mem_dc.0.is_null() && self.width == w && self.height == h {
                return true;
            }
            self.release();
            unsafe {
                let screen_dc = GetDC(HWND(std::ptr::null_mut()));
                let mem_dc = CreateCompatibleDC(screen_dc);
                if mem_dc.0.is_null() {
                    ReleaseDC(HWND(std::ptr::null_mut()), screen_dc);
                    return false;
                }
                let bmi = BITMAPINFO {
                    bmiHeader: BITMAPINFOHEADER {
                        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                        biWidth: w,
                        biHeight: -h,
                        biPlanes: 1,
                        biBitCount: 32,
                        biCompression: BI_RGB.0,
                        ..Default::default()
                    },
                    ..Default::default()
                };
                let mut bits: *mut c_void = std::ptr::null_mut();
                let bmp = match CreateDIBSection(mem_dc, &bmi, DIB_RGB_COLORS, &mut bits, None, 0) {
                    Ok(b) => b,
                    Err(_) => {
                        let _ = DeleteDC(mem_dc);
                        ReleaseDC(HWND(std::ptr::null_mut()), screen_dc);
                        return false;
                    }
                };
                let old_obj = SelectObject(mem_dc, bmp);
                ReleaseDC(HWND(std::ptr::null_mut()), screen_dc);
                self.mem_dc = mem_dc;
                self.bmp = bmp;
                self.old_obj = old_obj;
                self.width = w;
                self.height = h;
                true
            }
        }

        fn release(&mut self) {
            unsafe {
                if !self.mem_dc.0.is_null() {
                    if !self.old_obj.0.is_null() {
                        SelectObject(self.mem_dc, self.old_obj);
                    }
                    if !self.bmp.0.is_null() {
                        let _ = DeleteObject(self.bmp);
                    }
                    let _ = DeleteDC(self.mem_dc);
                }
            }
            self.mem_dc = HDC(std::ptr::null_mut());
            self.bmp = HBITMAP(std::ptr::null_mut());
            self.old_obj = HGDIOBJ(std::ptr::null_mut());
            self.width = 0;
            self.height = 0;
        }
    }

    impl Drop for DibCanvas {
        fn drop(&mut self) {
            self.release();
        }
    }

    struct RenderResources {
        _d2d_factory: ID2D1Factory,
        dwrite_factory: IDWriteFactory,
        dc_target: ID2D1DCRenderTarget,
        rt: ID2D1RenderTarget,
    }

    impl RenderResources {
        fn new() -> Option<Self> {
            unsafe {
                let d2d_factory: ID2D1Factory =
                    D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None).ok()?;
                let dwrite_factory: IDWriteFactory =
                    DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED).ok()?;
                let props = D2D1_RENDER_TARGET_PROPERTIES {
                    r#type: D2D1_RENDER_TARGET_TYPE_DEFAULT,
                    pixelFormat: D2D1_PIXEL_FORMAT {
                        format: DXGI_FORMAT_B8G8R8A8_UNORM,
                        alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED,
                    },
                    dpiX: 96.0,
                    dpiY: 96.0,
                    ..Default::default()
                };
                let dc_target = d2d_factory.CreateDCRenderTarget(&props).ok()?;
                let rt: ID2D1RenderTarget = dc_target.cast().ok()?;
                rt.SetAntialiasMode(D2D1_ANTIALIAS_MODE_PER_PRIMITIVE);
                rt.SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
                Some(Self {
                    _d2d_factory: d2d_factory,
                    dwrite_factory,
                    dc_target,
                    rt,
                })
            }
        }
    }

    struct CachedLayout {
        key: String,
        layout: IDWriteTextLayout,
        text_width: f32,
        text_height: f32,
    }

    struct WindowState {
        app: AppHandle,
        hwnd: HWND,
        rx: mpsc::Receiver<WorkerMsg>,
        config: DesktopLyricsConfig,
        timeline: TrackTimelineData,
        clock: PlaybackClock,
        clock_synced_at: Instant,
        hovered: bool,
        hovered_btn: Option<HoverBtn>,
        tracking_mouse: bool,
        width: i32,
        height: i32,
        pos_x: i32,
        pos_y: i32,
        hidden_by_fullscreen: bool,
        hotkeys_registered: bool,
        anim_timer_active: bool,
        watch_timer_active: bool,
        last_tray_rect: RECT,
        active_line_idx: Option<usize>,
        prev_text: String,
        transition_at: Instant,
        paused_since: Option<Instant>,
        cover_accent: (u8, u8, u8),
        cover_raw: Option<(u32, u32, Vec<u8>)>,
        cover_bitmap: Option<ID2D1Bitmap>,
        attached_to_wallpaper: bool,
        canvas: DibCanvas,
        res: Option<RenderResources>,
        cached_main_layout: Option<CachedLayout>,
    }

    impl WindowState {
        fn dpi_scale(&self) -> f32 {
            unsafe {
                let dpi = GetDpiForWindow(self.hwnd);
                if dpi == 0 {
                    1.0
                } else {
                    dpi as f32 / 96.0
                }
            }
        }

        fn current_pos_ms(&self) -> u64 {
            let raw = if self.clock.is_playing {
                self.clock.position_ms + self.clock_synced_at.elapsed().as_millis() as u64
            } else {
                self.clock.position_ms
            };
            let shifted = raw as i64 + self.config.lyric_offset_ms as i64;
            shifted.max(0) as u64
        }

        fn floating_btn_rects(&self) -> [(HoverBtn, D2D_RECT_F); 5] {
            let scale = self.dpi_scale();
            let btn_w = 28.0 * scale;
            let btn_h = 22.0 * scale;
            let gap = 6.0 * scale;
            let total_w = btn_w * 5.0 + gap * 4.0;
            let start_x = (self.width as f32 - total_w) * 0.5;
            let top = 5.0 * scale;
            let btns = [
                HoverBtn::Prev,
                HoverBtn::PlayPause,
                HoverBtn::Next,
                HoverBtn::Lock,
                HoverBtn::Close,
            ];
            let mut out = [(HoverBtn::Prev, D2D_RECT_F::default()); 5];
            for (i, b) in btns.iter().enumerate() {
                let x = start_x + (btn_w + gap) * i as f32;
                out[i] = (
                    *b,
                    D2D_RECT_F {
                        left: x,
                        top,
                        right: x + btn_w,
                        bottom: top + btn_h,
                    },
                );
            }
            out
        }

        fn hit_test_floating_btn(&self, cx: f32, cy: f32) -> Option<HoverBtn> {
            if self.config.mode != "floating" || self.config.locked || !self.hovered {
                return None;
            }
            for (btn, r) in self.floating_btn_rects() {
                if cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom {
                    return Some(btn);
                }
            }
            None
        }

        fn sync_hotkeys(&mut self) {
            unsafe {
                if self.config.global_hotkeys && !self.hotkeys_registered {
                    let mods = HOT_KEY_MODIFIERS(MOD_CONTROL.0 | MOD_ALT.0 | MOD_NOREPEAT.0);
                    let _ = RegisterHotKey(self.hwnd, HK_TOGGLE_SHOW, mods, 'H' as u32);
                    let _ = RegisterHotKey(self.hwnd, HK_TOGGLE_LOCK, mods, 'C' as u32);
                    let _ = RegisterHotKey(self.hwnd, HK_SWITCH_MODE, mods, 'M' as u32);
                    let _ = RegisterHotKey(self.hwnd, HK_PLAY_PAUSE, mods, 'P' as u32);
                    let _ = RegisterHotKey(self.hwnd, HK_PREV_TRACK, mods, VK_LEFT.0 as u32);
                    let _ = RegisterHotKey(self.hwnd, HK_NEXT_TRACK, mods, VK_RIGHT.0 as u32);
                    self.hotkeys_registered = true;
                } else if !self.config.global_hotkeys && self.hotkeys_registered {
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
            let need_anim = visible
                && (self.clock.is_playing
                    || (self.config.line_transition
                        && self.transition_at.elapsed().as_millis() < 320));
            let need_watch = self.config.enabled
                && (self.config.mode == "taskbar"
                    || self.config.mode == "dock-top"
                    || self.config.mode == "dock-bottom"
                    || self.config.mode == "dock-left"
                    || self.config.mode == "dock-right"
                    || self.config.auto_hide_when_paused);

            unsafe {
                if need_anim && !self.anim_timer_active {
                    let _ = SetTimer(self.hwnd, TIMER_ANIMATION, 33, None);
                    self.anim_timer_active = true;
                } else if !need_anim && self.anim_timer_active {
                    let _ = KillTimer(self.hwnd, TIMER_ANIMATION);
                    self.anim_timer_active = false;
                }

                if need_watch && !self.watch_timer_active {
                    let _ = SetTimer(self.hwnd, TIMER_WATCH, 280, None);
                    self.watch_timer_active = true;
                } else if !need_watch && self.watch_timer_active {
                    let _ = KillTimer(self.hwnd, TIMER_WATCH);
                    self.watch_timer_active = false;
                }
            }
        }

        fn should_be_visible(&self) -> bool {
            if !self.config.enabled || self.hidden_by_fullscreen {
                return false;
            }
            if self.config.auto_hide_when_paused && !self.clock.is_playing {
                if let Some(since) = self.paused_since {
                    if since.elapsed().as_millis() >= 900 {
                        return false;
                    }
                } else {
                    return false;
                }
            }
            true
        }

        fn apply_layout_and_style(&mut self) {
            self.sync_hotkeys();
            self.cached_main_layout = None;

            unsafe {
                if !self.config.enabled {
                    let _ = ShowWindow(self.hwnd, SW_HIDE);
                    self.hovered = false;
                    self.hovered_btn = None;
                    self.update_timers();
                    self.canvas.release();
                    return;
                }

                let scale = self.dpi_scale();
                let mode = self.config.mode.as_str();
                let is_taskbar = mode == "taskbar";
                let is_dock_h = mode == "dock-top" || mode == "dock-bottom";
                let is_dock_side = mode == "dock-left" || mode == "dock-right";
                let is_wallpaper = mode == "wallpaper";

                if !is_wallpaper && self.attached_to_wallpaper {
                    let _ = SetParent(self.hwnd, HWND(std::ptr::null_mut()));
                    self.attached_to_wallpaper = false;
                }

                let mut ex = GetWindowLongPtrW(self.hwnd, GWL_EXSTYLE) as u32;
                ex |= WS_EX_LAYERED.0 | WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0;
                if is_wallpaper {
                    ex &= !WS_EX_TOPMOST.0;
                    ex |= WS_EX_TRANSPARENT.0;
                } else {
                    ex |= WS_EX_TOPMOST.0;
                    if is_taskbar || is_dock_h || is_dock_side || self.config.locked {
                        ex |= WS_EX_TRANSPARENT.0;
                    } else {
                        ex &= !WS_EX_TRANSPARENT.0;
                    }
                }
                SetWindowLongPtrW(self.hwnd, GWL_EXSTYLE, ex as isize);

                let sw = GetSystemMetrics(SM_CXSCREEN);
                let sh = GetSystemMetrics(SM_CYSCREEN);

                let tray = FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null())
                    .unwrap_or(HWND(std::ptr::null_mut()));
                let mut tray_rect = RECT::default();
                let has_tray = !tray.0.is_null() && GetWindowRect(tray, &mut tray_rect).is_ok();
                if !has_tray {
                    tray_rect = RECT {
                        left: 0,
                        top: sh - (48.0 * scale) as i32,
                        right: sw,
                        bottom: sh,
                    };
                }
                self.last_tray_rect = tray_rect;

                if is_taskbar {
                    self.hovered = false;
                    self.hovered_btn = None;
                    if !tray.0.is_null() {
                        SetWindowLongPtrW(self.hwnd, GWLP_HWNDPARENT, tray.0 as isize);
                    }

                    let tray_h = (tray_rect.bottom - tray_rect.top).max(32);
                    let target_w =
                        ((self.config.taskbar_width.clamp(220, 760) as f32) * scale) as i32;
                    let target_h = (tray_h - 4).max(28);

                    let mut notify_left = tray_rect.right - (220.0 * scale) as i32;
                    if !tray.0.is_null() {
                        if let Ok(notify) = FindWindowExW(
                            tray,
                            HWND(std::ptr::null_mut()),
                            w!("TrayNotifyWnd"),
                            PCWSTR::null(),
                        ) {
                            let mut nr = RECT::default();
                            if !notify.0.is_null() && GetWindowRect(notify, &mut nr).is_ok() {
                                notify_left = nr.left - (12.0 * scale) as i32;
                            }
                        }
                    }

                    let offset_px = (self.config.taskbar_offset_x as f32 * scale) as i32;
                    let x = match self.config.taskbar_align.as_str() {
                        "right" => notify_left - target_w + offset_px,
                        "center" => {
                            let mid = (tray_rect.left + tray_rect.right) / 2;
                            mid - target_w / 2 + offset_px
                        }
                        _ => tray_rect.left + (14.0 * scale) as i32 + offset_px,
                    };
                    let y = tray_rect.top + (tray_h - target_h) / 2;

                    self.width = target_w;
                    self.height = target_h;
                    self.pos_x = x.clamp(
                        tray_rect.left,
                        (tray_rect.right - target_w).max(tray_rect.left),
                    );
                    self.pos_y = y;
                    self.hidden_by_fullscreen = is_foreground_fullscreen(self.hwnd);
                } else if is_dock_h {
                    self.hovered = false;
                    self.hovered_btn = None;
                    SetWindowLongPtrW(self.hwnd, GWLP_HWNDPARENT, 0);
                    let target_w =
                        ((sw as f32 * 0.62).clamp(520.0 * scale, 1180.0 * scale)) as i32;
                    let target_h =
                        ((self.config.font_size.clamp(14.0, 34.0) * 3.1 + 20.0) * scale) as i32;
                    self.width = target_w;
                    self.height = target_h.clamp((54.0 * scale) as i32, (132.0 * scale) as i32);
                    self.pos_x = (sw - self.width) / 2;
                    self.pos_y = if mode == "dock-bottom" {
                        (tray_rect.top - self.height - (8.0 * scale) as i32).max(0)
                    } else {
                        (8.0 * scale) as i32
                    };
                    self.hidden_by_fullscreen = is_foreground_fullscreen(self.hwnd);
                } else if is_dock_side {
                    // Left / Right multi-line docked sidebar
                    self.hovered = false;
                    self.hovered_btn = None;
                    SetWindowLongPtrW(self.hwnd, GWLP_HWNDPARENT, 0);
                    let target_w = (360.0 * scale) as i32;
                    let target_h = ((tray_rect.top as f32) * 0.62).clamp(300.0 * scale, 640.0 * scale) as i32;
                    self.width = target_w;
                    self.height = target_h;
                    self.pos_x = if mode == "dock-left" {
                        (14.0 * scale) as i32
                    } else {
                        (sw - self.width - (14.0 * scale) as i32).max(0)
                    };
                    self.pos_y = ((tray_rect.top - self.height) / 2).max(16);
                    self.hidden_by_fullscreen = is_foreground_fullscreen(self.hwnd);
                } else if is_wallpaper {
                    // Desktop Wallpaper Mode embedded behind desktop icons
                    self.hovered = false;
                    self.hovered_btn = None;
                    self.hidden_by_fullscreen = false;
                    SetWindowLongPtrW(self.hwnd, GWLP_HWNDPARENT, 0);
                    if let Some(workerw) = find_desktop_workerw() {
                        let _ = SetParent(self.hwnd, workerw);
                        self.attached_to_wallpaper = true;
                    }
                    let target_w = ((sw as f32 * 0.68).clamp(620.0 * scale, 1280.0 * scale)) as i32;
                    let target_h = ((sh as f32 * 0.44).clamp(300.0 * scale, 540.0 * scale)) as i32;
                    self.width = target_w;
                    self.height = target_h;
                    self.pos_x = (sw - self.width) / 2;
                    self.pos_y = ((tray_rect.top - self.height) / 2).max(20);
                } else {
                    self.hidden_by_fullscreen = false;
                    SetWindowLongPtrW(self.hwnd, GWLP_HWNDPARENT, 0);

                    let target_w = (720.0 * scale) as i32;
                    let target_h =
                        ((self.config.font_size.clamp(14.0, 34.0) * 3.6 + 46.0) * scale) as i32;
                    self.width = target_w;
                    self.height = target_h.clamp((84.0 * scale) as i32, (190.0 * scale) as i32);

                    let fx = self
                        .config
                        .floating_x
                        .unwrap_or_else(|| (sw - self.width) / 2)
                        .clamp(-self.width / 2, sw - 60);
                    let fy = self
                        .config
                        .floating_y
                        .unwrap_or_else(|| tray_rect.top - self.height - (28.0 * scale) as i32)
                        .clamp(0, sh - 40);
                    self.pos_x = fx;
                    self.pos_y = fy;
                }

                if !self.should_be_visible() {
                    let _ = ShowWindow(self.hwnd, SW_HIDE);
                    self.update_timers();
                    return;
                }

                let z_hwnd = if is_wallpaper { HWND_BOTTOM } else { HWND_TOPMOST };
                let _ = SetWindowPos(
                    self.hwnd,
                    z_hwnd,
                    self.pos_x,
                    self.pos_y,
                    self.width,
                    self.height,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
                let _ = ShowWindow(self.hwnd, SW_SHOWNOACTIVATE);
                self.update_timers();
                self.render();
            }
        }

        fn pick_sub_text(&self, lines: &[SyncLyricLine], idx: usize) -> String {
            let line = &lines[idx];
            match self.config.sub_line_mode.as_str() {
                "none" => String::new(),
                "translation" => line.translation.trim().to_string(),
                "roman" => line.roman.trim().to_string(),
                "next" => lines
                    .get(idx + 1)
                    .map(|n| n.text.trim().to_string())
                    .unwrap_or_default(),
                _ => {
                    // "auto": translation -> roman -> next line preview
                    if !line.translation.trim().is_empty() {
                        line.translation.trim().to_string()
                    } else if !line.roman.trim().is_empty() {
                        line.roman.trim().to_string()
                    } else {
                        String::new()
                    }
                }
            }
        }

        fn compute_active_lyric(&mut self) -> (String, String, f32, f32) {
            let pos = self.current_pos_ms();
            let lines = &self.timeline.lines;
            if lines.is_empty() {
                let main = if self.timeline.fallback_title.trim().is_empty() {
                    "Melo".to_string()
                } else {
                    self.timeline.fallback_title.clone()
                };
                return (main, self.timeline.fallback_sub.clone(), 1.0, -1.0);
            }

            let mut idx: Option<usize> = None;
            for (i, line) in lines.iter().enumerate() {
                if line.start_ms <= pos + 80 {
                    idx = Some(i);
                } else {
                    break;
                }
            }

            if idx != self.active_line_idx {
                if let Some(old_i) = self.active_line_idx {
                    if let Some(old_line) = lines.get(old_i) {
                        self.prev_text = old_line.text.clone();
                    }
                }
                self.active_line_idx = idx;
                self.transition_at = Instant::now();
            }

            let Some(cur_i) = idx else {
                let main = if self.timeline.fallback_title.trim().is_empty() {
                    "Melo".to_string()
                } else {
                    self.timeline.fallback_title.clone()
                };
                return (main, self.timeline.fallback_sub.clone(), 1.0, -1.0);
            };

            let line = &lines[cur_i];
            let main = line.text.clone();
            let sub = self.pick_sub_text(lines, cur_i);

            let mut utf16_progress = -1.0f32;
            let mut frac_progress = 1.0f32;
            if self.config.karaoke_sweep && !line.words.is_empty() {
                let mut acc_u16: usize = 0;
                let mut computed = None;
                for w in &line.words {
                    let w_len = w.text.encode_utf16().count();
                    if pos <= w.start_ms {
                        computed = Some(acc_u16 as f32);
                        break;
                    } else if pos >= w.end_ms || w.end_ms <= w.start_ms {
                        acc_u16 += w_len;
                    } else {
                        let span = (w.end_ms - w.start_ms).max(1) as f32;
                        let ratio = ((pos - w.start_ms) as f32 / span).clamp(0.0, 1.0);
                        computed = Some(acc_u16 as f32 + w_len as f32 * ratio);
                        break;
                    }
                }
                let total_u16 = main.encode_utf16().count().max(1) as f32;
                let u16_pos = computed.unwrap_or(total_u16).clamp(0.0, total_u16);
                utf16_progress = u16_pos;
                frac_progress = (u16_pos / total_u16).clamp(0.0, 1.0);
            } else if self.config.karaoke_sweep && line.end_ms > line.start_ms {
                let span = (line.end_ms - line.start_ms).max(1) as f32;
                frac_progress = ((pos.saturating_sub(line.start_ms)) as f32 / span).clamp(0.0, 1.0);
            }

            (main, sub, frac_progress, utf16_progress)
        }

        fn resolve_palette(&self) -> (D2D1_COLOR_F, D2D1_COLOR_F, D2D1_COLOR_F, D2D1_COLOR_F, D2D1_COLOR_F) {
            let is_taskbar = self.config.mode == "taskbar";
            let light_bar = is_system_taskbar_light();
            let accent = get_system_theme_colors();
            let accent_col = D2D1_COLOR_F {
                r: accent.r as f32 / 255.0,
                g: accent.g as f32 / 255.0,
                b: accent.b as f32 / 255.0,
                a: 1.0,
            };

            let chameleon_col = D2D1_COLOR_F {
                r: self.cover_accent.0 as f32 / 255.0,
                g: self.cover_accent.1 as f32 / 255.0,
                b: self.cover_accent.2 as f32 / 255.0,
                a: 1.0,
            };

            match self.config.color_mode.as_str() {
                "chameleon" => (
                    chameleon_col,
                    D2D1_COLOR_F {
                        r: if is_taskbar && light_bar { 0.14 } else { 0.96 },
                        g: if is_taskbar && light_bar { 0.14 } else { 0.96 },
                        b: if is_taskbar && light_bar { 0.18 } else { 0.98 },
                        a: 0.44,
                    },
                    D2D1_COLOR_F {
                        r: if is_taskbar && light_bar { 0.14 } else { 0.96 },
                        g: if is_taskbar && light_bar { 0.14 } else { 0.96 },
                        b: if is_taskbar && light_bar { 0.18 } else { 0.98 },
                        a: 0.80,
                    },
                    D2D1_COLOR_F {
                        r: chameleon_col.r,
                        g: chameleon_col.g,
                        b: chameleon_col.b,
                        a: 0.42,
                    },
                    D2D1_COLOR_F {
                        r: 0.0,
                        g: 0.0,
                        b: 0.0,
                        a: if is_taskbar && light_bar { 0.16 } else { 0.62 },
                    },
                ),
                "accent" => (
                    accent_col,
                    D2D1_COLOR_F {
                        r: if is_taskbar && light_bar { 0.12 } else { 0.94 },
                        g: if is_taskbar && light_bar { 0.12 } else { 0.95 },
                        b: if is_taskbar && light_bar { 0.15 } else { 0.98 },
                        a: 0.45,
                    },
                    D2D1_COLOR_F {
                        r: if is_taskbar && light_bar { 0.14 } else { 0.95 },
                        g: if is_taskbar && light_bar { 0.14 } else { 0.95 },
                        b: if is_taskbar && light_bar { 0.18 } else { 0.98 },
                        a: 0.78,
                    },
                    D2D1_COLOR_F {
                        r: accent_col.r,
                        g: accent_col.g,
                        b: accent_col.b,
                        a: 0.14,
                    },
                    D2D1_COLOR_F {
                        r: 0.0,
                        g: 0.0,
                        b: 0.0,
                        a: if is_taskbar { 0.0 } else { 0.34 },
                    },
                ),
                "white" => (
                    D2D1_COLOR_F { r: 1.0, g: 1.0, b: 1.0, a: 0.99 },
                    D2D1_COLOR_F { r: 1.0, g: 1.0, b: 1.0, a: 0.44 },
                    D2D1_COLOR_F { r: 1.0, g: 1.0, b: 1.0, a: 0.72 },
                    D2D1_COLOR_F { r: 1.0, g: 1.0, b: 1.0, a: 0.12 },
                    D2D1_COLOR_F { r: 0.0, g: 0.0, b: 0.0, a: if is_taskbar { 0.0 } else { 0.38 } },
                ),
                "dark" => (
                    D2D1_COLOR_F { r: 0.08, g: 0.08, b: 0.11, a: 0.96 },
                    D2D1_COLOR_F { r: 0.08, g: 0.08, b: 0.11, a: 0.38 },
                    D2D1_COLOR_F { r: 0.08, g: 0.08, b: 0.11, a: 0.68 },
                    D2D1_COLOR_F { r: 0.08, g: 0.08, b: 0.11, a: 0.08 },
                    D2D1_COLOR_F { r: 1.0, g: 1.0, b: 1.0, a: if is_taskbar { 0.0 } else { 0.25 } },
                ),
                _ => {
                    if is_taskbar && light_bar {
                        (
                            D2D1_COLOR_F { r: 0.08, g: 0.08, b: 0.11, a: 0.96 },
                            D2D1_COLOR_F { r: 0.08, g: 0.08, b: 0.11, a: 0.38 },
                            D2D1_COLOR_F { r: 0.12, g: 0.12, b: 0.16, a: 0.68 },
                            D2D1_COLOR_F { r: 0.0, g: 0.0, b: 0.0, a: 0.08 },
                            D2D1_COLOR_F { r: 1.0, g: 1.0, b: 1.0, a: 0.0 },
                        )
                    } else {
                        (
                            D2D1_COLOR_F { r: 1.0, g: 1.0, b: 1.0, a: 0.98 },
                            D2D1_COLOR_F { r: 1.0, g: 1.0, b: 1.0, a: 0.44 },
                            D2D1_COLOR_F { r: 1.0, g: 1.0, b: 1.0, a: 0.72 },
                            D2D1_COLOR_F { r: 1.0, g: 1.0, b: 1.0, a: 0.12 },
                            D2D1_COLOR_F { r: 0.0, g: 0.0, b: 0.0, a: if is_taskbar { 0.0 } else { 0.36 } },
                        )
                    }
                }
            }
        }

        fn create_text_format(
            dwrite: &IDWriteFactory,
            family: &str,
            size: f32,
            weight_val: u16,
            align: DWRITE_TEXT_ALIGNMENT,
        ) -> Option<IDWriteTextFormat> {
            let fam = if family.trim().is_empty() {
                "Microsoft YaHei UI"
            } else {
                family.trim()
            };
            let fam_w: Vec<u16> = fam.encode_utf16().chain(std::iter::once(0)).collect();
            unsafe {
                let fmt = dwrite
                    .CreateTextFormat(
                        PCWSTR::from_raw(fam_w.as_ptr()),
                        None,
                        DWRITE_FONT_WEIGHT(weight_val as i32),
                        DWRITE_FONT_STYLE_NORMAL,
                        DWRITE_FONT_STRETCH_NORMAL,
                        size,
                        w!("zh-CN"),
                    )
                    .ok()?;
                let _ = fmt.SetTextAlignment(align);
                let _ = fmt.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER);
                let _ = fmt.SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP);
                Some(fmt)
            }
        }

        fn get_or_build_main_layout(
            &mut self,
            dwrite: &IDWriteFactory,
            text: &str,
            font_size: f32,
            weight: u16,
            line_h: f32,
        ) -> Option<(IDWriteTextLayout, f32, f32)> {
            let fam = self.config.font_family.clone();
            let key = format!("{}|{}|{:.1}|{}|{:.1}", text, fam, font_size, weight, line_h);
            if let Some(cached) = &self.cached_main_layout {
                if cached.key == key {
                    return Some((cached.layout.clone(), cached.text_width, cached.text_height));
                }
            }
            let fmt =
                Self::create_text_format(dwrite, &fam, font_size, weight, DWRITE_TEXT_ALIGNMENT_LEADING)?;
            let wide: Vec<u16> = text.encode_utf16().collect();
            unsafe {
                let layout = dwrite.CreateTextLayout(&wide, &fmt, 4096.0, line_h).ok()?;
                let mut metrics = DWRITE_TEXT_METRICS::default();
                let _ = layout.GetMetrics(&mut metrics);
                let tw = metrics.widthIncludingTrailingWhitespace.max(metrics.width);
                let th = metrics.height.max(line_h);
                self.cached_main_layout = Some(CachedLayout {
                    key,
                    layout: layout.clone(),
                    text_width: tw,
                    text_height: th,
                });
                Some((layout, tw, th))
            }
        }

        fn measure_sweep_px(
            layout: &IDWriteTextLayout,
            text_width: f32,
            frac_progress: f32,
            utf16_progress: f32,
        ) -> f32 {
            if utf16_progress < 0.0 {
                return text_width * frac_progress.clamp(0.0, 1.0);
            }
            let idx = utf16_progress.floor().max(0.0) as u32;
            let frac = (utf16_progress - utf16_progress.floor()).clamp(0.0, 1.0);
            unsafe {
                let mut pt_x = 0.0f32;
                let mut pt_y = 0.0f32;
                let mut htm = DWRITE_HIT_TEST_METRICS::default();
                if layout
                    .HitTestTextPosition(idx, false, &mut pt_x, &mut pt_y, &mut htm)
                    .is_ok()
                {
                    return (pt_x + htm.width * frac).clamp(0.0, text_width);
                }
            }
            text_width * frac_progress.clamp(0.0, 1.0)
        }

        fn scale_alpha(c: D2D1_COLOR_F, factor: f32) -> D2D1_COLOR_F {
            D2D1_COLOR_F {
                r: c.r,
                g: c.g,
                b: c.b,
                a: (c.a * factor).clamp(0.0, 1.0),
            }
        }

        fn render(&mut self) {
            if !self.should_be_visible() || self.width <= 0 || self.height <= 0 {
                return;
            }
            if self.res.is_none() {
                self.res = RenderResources::new();
            }
            if !self.canvas.ensure_size(self.width, self.height) {
                return;
            }

            let (main_text, sub_text, frac_prog, u16_prog) = self.compute_active_lyric();
            let has_sub = !sub_text.is_empty();
            let (sung_col, unsung_col, sub_col, glow_col, shadow_col) = self.resolve_palette();

            let w = self.width;
            let h = self.height;
            let scale = self.dpi_scale();
            let mode = self.config.mode.clone();
            let is_taskbar = mode == "taskbar";
            let is_floating = mode == "floating";
            let is_multiline = mode == "dock-left" || mode == "dock-right" || mode == "wallpaper";
            let show_hover_bar = is_floating && !self.config.locked && self.hovered;

            let trans_t = if self.config.line_transition {
                let elapsed = self.transition_at.elapsed().as_secs_f32() / 0.26;
                let clamped = elapsed.clamp(0.0, 1.0);
                1.0 - (1.0 - clamped).powi(3)
            } else {
                1.0
            };

            let top_reserve = if is_floating && show_hover_bar {
                26.0 * scale
            } else if is_floating {
                12.0 * scale
            } else {
                0.0
            };
            let content_h = (h as f32 - top_reserve - if is_floating { 10.0 * scale } else { 0.0 }).max(24.0);

            let base_font = if is_taskbar {
                let max_px = if has_sub {
                    (content_h * 0.34).max(11.0)
                } else {
                    (content_h * 0.38).max(12.0)
                };
                (self.config.font_size.clamp(11.0, 20.0) * scale).min(max_px)
            } else {
                self.config.font_size.clamp(14.0, 34.0) * scale
            };
            let sub_font = (base_font * 0.80).max(10.0 * scale);
            let weight = self.config.font_weight.clamp(400, 700);

            // Album art geometry (Taskbar / Floating / Top-Bottom Dock)
            let show_art =
                self.config.show_album_art && !is_multiline && self.cover_raw.is_some();
            let art_size = if is_taskbar {
                (content_h - 6.0 * scale).clamp(24.0 * scale, 34.0 * scale)
            } else {
                (content_h - 10.0 * scale).clamp(36.0 * scale, 52.0 * scale)
            };
            let base_pad = if is_taskbar { 8.0 * scale } else { 18.0 * scale };
            let pad_left = if show_art {
                base_pad + art_size + (10.0 * scale)
            } else {
                base_pad
            };
            let pad_right = base_pad;
            let avail_w = (w as f32 - pad_left - pad_right).max(20.0);

            let (main_top, main_h, sub_top, sub_h) = if is_multiline {
                let center_h = base_font * 1.48;
                let mid_y = (h as f32 - center_h - if has_sub { sub_font * 1.35 } else { 0.0 }) * 0.48;
                (
                    mid_y.max(8.0),
                    center_h,
                    mid_y.max(8.0) + center_h - 2.0,
                    sub_font * 1.35,
                )
            } else if has_sub {
                let split = content_h * 0.54;
                (top_reserve + 1.0, split, top_reserve + split - 1.0, content_h - split)
            } else {
                (top_reserve, content_h, 0.0f32, 0.0f32)
            };

            let dwrite = match self.res.as_ref() {
                Some(r) => r.dwrite_factory.clone(),
                None => return,
            };
            let fam = self.config.font_family.clone();
            let layout_info =
                self.get_or_build_main_layout(&dwrite, &main_text, base_font, weight, main_h);

            let btn_rects = if show_hover_bar {
                Some(self.floating_btn_rects())
            } else {
                None
            };

            // Lazily upload 64x64 cover RGBA bytes to ID2D1Bitmap (16 KB) when needed
            if show_art && self.cover_bitmap.is_none() {
                if let (Some(res), Some((cw, ch, ref bytes))) = (self.res.as_ref(), self.cover_raw.as_ref()) {
                    let props = D2D1_BITMAP_PROPERTIES {
                        pixelFormat: D2D1_PIXEL_FORMAT {
                            format: DXGI_FORMAT_B8G8R8A8_UNORM,
                            alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED,
                        },
                        dpiX: 96.0,
                        dpiY: 96.0,
                    };
                    unsafe {
                        if let Ok(bm) = res.rt.CreateBitmap(
                            D2D_SIZE_U { width: *cw, height: *ch },
                            Some(bytes.as_ptr() as *const c_void),
                            cw * 4,
                            &props,
                        ) {
                            self.cover_bitmap = Some(bm);
                        }
                    }
                }
            }

            let Some(res) = self.res.as_ref() else {
                return;
            };

            unsafe {
                let bind_rect = RECT {
                    left: 0,
                    top: 0,
                    right: w,
                    bottom: h,
                };
                if res.dc_target.BindDC(self.canvas.mem_dc, &bind_rect).is_ok() {
                    res.rt.BeginDraw();
                    res.rt.Clear(Some(&D2D1_COLOR_F {
                        r: 0.0,
                        g: 0.0,
                        b: 0.0,
                        a: 0.0,
                    }));

                    // Capsule background for floating/dock
                    let eff_bg_alpha = if is_taskbar {
                        0.0
                    } else if show_hover_bar {
                        self.config.bg_opacity.max(0.60)
                    } else {
                        self.config.bg_opacity
                    };

                    if eff_bg_alpha > 0.01 {
                        let bg_col = D2D1_COLOR_F {
                            r: 0.08,
                            g: 0.08,
                            b: 0.11,
                            a: eff_bg_alpha.clamp(0.0, 0.88),
                        };
                        let bd_col = D2D1_COLOR_F {
                            r: 1.0,
                            g: 1.0,
                            b: 1.0,
                            a: (eff_bg_alpha * 0.28).clamp(0.06, 0.24),
                        };
                        let rr = D2D1_ROUNDED_RECT {
                            rect: D2D_RECT_F {
                                left: 2.0,
                                top: 2.0,
                                right: w as f32 - 2.0,
                                bottom: h as f32 - 2.0,
                            },
                            radiusX: 14.0 * scale,
                            radiusY: 14.0 * scale,
                        };
                        if let Ok(b) = res.rt.CreateSolidColorBrush(&bg_col, None) {
                            res.rt.FillRoundedRectangle(&rr, &b);
                        }
                        if let Ok(b) = res.rt.CreateSolidColorBrush(&bd_col, None) {
                            res.rt.DrawRoundedRectangle(&rr, &b, 1.0 * scale, None);
                        }
                    }

                    // Native hover mini-controls for floating mode (Prev / Play-Pause / Next / Lock / Close)
                    if let Some(rects) = btn_rects {
                        if let Some(icon_fmt) = Self::create_text_format(
                            &res.dwrite_factory,
                            "Segoe UI Symbol",
                            11.5 * scale,
                            600,
                            DWRITE_TEXT_ALIGNMENT_CENTER,
                        ) {
                            for (btn, r) in rects {
                                let is_hot = self.hovered_btn == Some(btn);
                                if is_hot {
                                    let hot_col = D2D1_COLOR_F {
                                        r: 1.0,
                                        g: 1.0,
                                        b: 1.0,
                                        a: 0.18,
                                    };
                                    if let Ok(hb) = res.rt.CreateSolidColorBrush(&hot_col, None) {
                                        res.rt.FillRoundedRectangle(
                                            &D2D1_ROUNDED_RECT {
                                                rect: r,
                                                radiusX: 5.0 * scale,
                                                radiusY: 5.0 * scale,
                                            },
                                            &hb,
                                        );
                                    }
                                }
                                let glyph = match btn {
                                    HoverBtn::Prev => "⏮",
                                    HoverBtn::PlayPause => {
                                        if self.clock.is_playing {
                                            "⏸"
                                        } else {
                                            "▶"
                                        }
                                    }
                                    HoverBtn::Next => "⏭",
                                    HoverBtn::Lock => "🔒",
                                    HoverBtn::Close => "✕",
                                };
                                let gw: Vec<u16> = glyph.encode_utf16().collect();
                                let col = D2D1_COLOR_F {
                                    r: 1.0,
                                    g: 1.0,
                                    b: 1.0,
                                    a: if is_hot { 1.0 } else { 0.82 },
                                };
                                if let Ok(tb) = res.rt.CreateSolidColorBrush(&col, None) {
                                    res.rt.DrawText(
                                        &gw,
                                        &icon_fmt,
                                        &r,
                                        &tb,
                                        D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                        windows::Win32::Graphics::DirectWrite::DWRITE_MEASURING_MODE_NATURAL,
                                    );
                                }
                            }
                        }
                    }

                    // Draw rounded album art cover on left (BetterLyrics Taskbar / Widget look)
                    if show_art {
                        if let Some(ref bm) = self.cover_bitmap {
                            let art_y = top_reserve + (content_h - art_size) * 0.5;
                            let art_rect = D2D_RECT_F {
                                left: base_pad,
                                top: art_y,
                                right: base_pad + art_size,
                                bottom: art_y + art_size,
                            };
                            res.rt.DrawBitmap(
                                bm,
                                Some(&art_rect),
                                1.0,
                                D2D1_BITMAP_INTERPOLATION_MODE_LINEAR,
                                None,
                            );
                            let rim_col = D2D1_COLOR_F {
                                r: 1.0,
                                g: 1.0,
                                b: 1.0,
                                a: 0.16,
                            };
                            if let Ok(rim_br) = res.rt.CreateSolidColorBrush(&rim_col, None) {
                                let rr = D2D1_ROUNDED_RECT {
                                    rect: art_rect,
                                    radiusX: 6.0 * scale,
                                    radiusY: 6.0 * scale,
                                };
                                res.rt.DrawRoundedRectangle(&rr, &rim_br, 0.8 * scale, None);
                            }
                        }
                    }

                    // Outgoing line transition
                    if trans_t < 0.99 && !self.prev_text.is_empty() {
                        let out_alpha = (1.0 - trans_t) * 0.65;
                        let out_y = main_top - (7.0 * scale * trans_t);
                        let out_align = if is_taskbar || show_art {
                            if is_taskbar && self.config.taskbar_align == "right" && !show_art {
                                DWRITE_TEXT_ALIGNMENT_TRAILING
                            } else {
                                DWRITE_TEXT_ALIGNMENT_LEADING
                            }
                        } else {
                            DWRITE_TEXT_ALIGNMENT_CENTER
                        };
                        if let Some(fmt_out) = Self::create_text_format(
                            &res.dwrite_factory,
                            &fam,
                            base_font,
                            weight,
                            out_align,
                        ) {
                            let wide_prev: Vec<u16> = self.prev_text.encode_utf16().collect();
                            let out_rect = D2D_RECT_F {
                                left: pad_left,
                                top: out_y,
                                right: w as f32 - pad_right,
                                bottom: out_y + main_h,
                            };
                            let out_col = Self::scale_alpha(sung_col, out_alpha);
                            if let Ok(br) = res.rt.CreateSolidColorBrush(&out_col, None) {
                                res.rt.DrawText(
                                    &wide_prev,
                                    &fmt_out,
                                    &out_rect,
                                    &br,
                                    D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                    windows::Win32::Graphics::DirectWrite::DWRITE_MEASURING_MODE_NATURAL,
                                );
                            }
                        }
                    }

                    // Draw surrounding spatial-perspective context lines for side-dock & wallpaper modes
                    if is_multiline {
                        if let Some(cur_i) = self.active_line_idx {
                            let step_h = (base_font * 1.45).max(26.0 * scale);
                            let align_ctx = if mode == "dock-left" {
                                DWRITE_TEXT_ALIGNMENT_LEADING
                            } else if mode == "dock-right" {
                                DWRITE_TEXT_ALIGNMENT_TRAILING
                            } else {
                                DWRITE_TEXT_ALIGNMENT_CENTER
                            };
                            for delta in [-3i32, -2, -1, 1, 2, 3] {
                                let target_i = cur_i as i32 + delta;
                                if target_i < 0 || target_i >= self.timeline.lines.len() as i32 {
                                    continue;
                                }
                                let ctx_line = &self.timeline.lines[target_i as usize];
                                let dist = delta.abs() as f32;
                                let fade = (0.50 - dist * 0.12).clamp(0.14, 0.46);
                                let f_sz = (base_font * (0.90 - dist * 0.05)).max(11.0 * scale);
                                let y_base = if delta < 0 {
                                    main_top + (delta as f32) * step_h
                                } else {
                                    main_top
                                        + main_h
                                        + if has_sub { sub_h } else { 0.0 }
                                        + ((delta - 1) as f32) * step_h
                                };
                                if y_base < 4.0 || y_base + step_h > h as f32 - 4.0 {
                                    continue;
                                }
                                if let Some(fmt_ctx) = Self::create_text_format(
                                    &res.dwrite_factory,
                                    &fam,
                                    f_sz,
                                    400,
                                    align_ctx,
                                ) {
                                    let wtxt: Vec<u16> = ctx_line.text.encode_utf16().collect();
                                    let r_ctx = D2D_RECT_F {
                                        left: pad_left,
                                        top: y_base,
                                        right: w as f32 - pad_right,
                                        bottom: y_base + step_h,
                                    };
                                    let col_ctx = Self::scale_alpha(sung_col, fade);
                                    if let Ok(br) = res.rt.CreateSolidColorBrush(&col_ctx, None) {
                                        res.rt.DrawText(
                                            &wtxt,
                                            &fmt_ctx,
                                            &r_ctx,
                                            &br,
                                            D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                            windows::Win32::Graphics::DirectWrite::DWRITE_MEASURING_MODE_NATURAL,
                                        );
                                    }
                                }
                            }
                        }
                    }

                    // Main active line: ultra-clean crisp rendering with optional karaoke sweep & subtle glow
                    if let Some((layout, text_w, _text_h)) = layout_info {
                        let sweep_px =
                            Self::measure_sweep_px(&layout, text_w, frac_prog, u16_prog);

                        let origin_x = if text_w <= avail_w {
                            if mode == "dock-left" || show_art {
                                pad_left
                            } else if mode == "dock-right" {
                                w as f32 - pad_right - text_w
                            } else if is_taskbar {
                                match self.config.taskbar_align.as_str() {
                                    "right" => w as f32 - pad_right - text_w,
                                    "center" => pad_left + (avail_w - text_w) * 0.5,
                                    _ => pad_left,
                                }
                            } else {
                                pad_left + (avail_w - text_w) * 0.5
                            }
                        } else {
                            let max_scroll = (text_w - avail_w).max(0.0);
                            let scroll = (sweep_px - avail_w * 0.42).clamp(0.0, max_scroll);
                            pad_left - scroll
                        };

                        let slide_y = (1.0 - trans_t) * 7.0 * scale;
                        let origin_y = main_top + slide_y;

                        let clip_all = D2D_RECT_F {
                            left: pad_left,
                            top: top_reserve,
                            right: w as f32 - pad_right,
                            bottom: main_top + main_h + 6.0,
                        };
                        res.rt.PushAxisAlignedClip(&clip_all, D2D1_ANTIALIAS_MODE_PER_PRIMITIVE);

                        if self.config.text_stroke {
                            let st_c = D2D1_COLOR_F {
                                r: 0.0,
                                g: 0.0,
                                b: 0.0,
                                a: 0.55 * trans_t,
                            };
                            if let Ok(st_br) = res.rt.CreateSolidColorBrush(&st_c, None) {
                                let d = 0.85 * scale;
                                for (dx, dy) in [(-d, 0.0), (d, 0.0), (0.0, -d), (0.0, d)] {
                                    res.rt.DrawTextLayout(
                                        D2D_POINT_2F {
                                            x: origin_x + dx,
                                            y: origin_y + dy,
                                        },
                                        &layout,
                                        &st_br,
                                        D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                    );
                                }
                            }
                        }

                        // Subtle drop shadow only on floating/dock (never muddy taskbar text)
                        if shadow_col.a > 0.01 {
                            let sh_off = 1.0 * scale;
                            let sh_c = Self::scale_alpha(shadow_col, trans_t);
                            if let Ok(sh_br) = res.rt.CreateSolidColorBrush(&sh_c, None) {
                                res.rt.DrawTextLayout(
                                    D2D_POINT_2F {
                                        x: origin_x,
                                        y: origin_y + sh_off,
                                    },
                                    &layout,
                                    &sh_br,
                                    D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                );
                            }
                        }

                        if self.config.karaoke_sweep {
                            let base_c = Self::scale_alpha(unsung_col, trans_t);
                            if let Ok(base_br) = res.rt.CreateSolidColorBrush(&base_c, None) {
                                res.rt.DrawTextLayout(
                                    D2D_POINT_2F {
                                        x: origin_x,
                                        y: origin_y,
                                    },
                                    &layout,
                                    &base_br,
                                    D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                );
                            }

                            let sung_right = (origin_x + sweep_px).clamp(pad_left, w as f32 - pad_right);
                            if sung_right > pad_left {
                                let clip_sung = D2D_RECT_F {
                                    left: pad_left,
                                    top: top_reserve,
                                    right: sung_right,
                                    bottom: main_top + main_h + 6.0,
                                };
                                res.rt.PushAxisAlignedClip(
                                    &clip_sung,
                                    D2D1_ANTIALIAS_MODE_PER_PRIMITIVE,
                                );

                                if self.config.glow_effect {
                                    let gc = Self::scale_alpha(glow_col, trans_t);
                                    if let Ok(glow_br) = res.rt.CreateSolidColorBrush(&gc, None) {
                                        let g_off = 0.7 * scale;
                                        for (dx, dy) in [(-g_off, 0.0), (g_off, 0.0)] {
                                            res.rt.DrawTextLayout(
                                                D2D_POINT_2F {
                                                    x: origin_x + dx,
                                                    y: origin_y + dy,
                                                },
                                                &layout,
                                                &glow_br,
                                                D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                            );
                                        }
                                    }
                                }

                                let fg_c = Self::scale_alpha(sung_col, trans_t);
                                if let Ok(fg_br) = res.rt.CreateSolidColorBrush(&fg_c, None) {
                                    res.rt.DrawTextLayout(
                                        D2D_POINT_2F {
                                            x: origin_x,
                                            y: origin_y,
                                        },
                                        &layout,
                                        &fg_br,
                                        D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                    );
                                }
                                res.rt.PopAxisAlignedClip();
                            }
                        } else {
                            if self.config.glow_effect {
                                let gc = Self::scale_alpha(glow_col, trans_t);
                                if let Ok(glow_br) = res.rt.CreateSolidColorBrush(&gc, None) {
                                    let g_off = 0.7 * scale;
                                    for (dx, dy) in [(-g_off, 0.0), (g_off, 0.0)] {
                                        res.rt.DrawTextLayout(
                                            D2D_POINT_2F {
                                                x: origin_x + dx,
                                                y: origin_y + dy,
                                            },
                                            &layout,
                                            &glow_br,
                                            D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                        );
                                    }
                                }
                            }
                            let fg_c = Self::scale_alpha(sung_col, trans_t);
                            if let Ok(fg_br) = res.rt.CreateSolidColorBrush(&fg_c, None) {
                                res.rt.DrawTextLayout(
                                    D2D_POINT_2F {
                                        x: origin_x,
                                        y: origin_y,
                                    },
                                    &layout,
                                    &fg_br,
                                    D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                );
                            }
                        }

                        res.rt.PopAxisAlignedClip();
                    }

                    // Sub line (translation / roman / next line preview)
                    if has_sub {
                        let sub_align = if mode == "dock-left" || show_art {
                            DWRITE_TEXT_ALIGNMENT_LEADING
                        } else if mode == "dock-right" {
                            DWRITE_TEXT_ALIGNMENT_TRAILING
                        } else if is_taskbar {
                            match self.config.taskbar_align.as_str() {
                                "right" => DWRITE_TEXT_ALIGNMENT_TRAILING,
                                "center" => DWRITE_TEXT_ALIGNMENT_CENTER,
                                _ => DWRITE_TEXT_ALIGNMENT_LEADING,
                            }
                        } else {
                            DWRITE_TEXT_ALIGNMENT_CENTER
                        };
                        if let Some(fmt_sub) =
                            Self::create_text_format(&res.dwrite_factory, &fam, sub_font, 400, sub_align)
                        {
                            let wide_sub: Vec<u16> = sub_text.encode_utf16().collect();
                            let sy = sub_top + (1.0 - trans_t) * 5.0 * scale;
                            let sub_rect = D2D_RECT_F {
                                left: pad_left,
                                top: sy,
                                right: w as f32 - pad_right,
                                bottom: sy + sub_h,
                            };
                            if shadow_col.a > 0.01 {
                                let sh_c = Self::scale_alpha(shadow_col, trans_t * 0.8);
                                if let Ok(sh_br) = res.rt.CreateSolidColorBrush(&sh_c, None) {
                                    let sh_off = 0.9 * scale;
                                    let sh_rect = D2D_RECT_F {
                                        left: sub_rect.left,
                                        top: sub_rect.top + sh_off,
                                        right: sub_rect.right,
                                        bottom: sub_rect.bottom + sh_off,
                                    };
                                    res.rt.DrawText(
                                        &wide_sub,
                                        &fmt_sub,
                                        &sh_rect,
                                        &sh_br,
                                        D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                        windows::Win32::Graphics::DirectWrite::DWRITE_MEASURING_MODE_NATURAL,
                                    );
                                }
                            }
                            let sc = Self::scale_alpha(sub_col, trans_t);
                            if let Ok(sub_br) = res.rt.CreateSolidColorBrush(&sc, None) {
                                res.rt.DrawText(
                                    &wide_sub,
                                    &fmt_sub,
                                    &sub_rect,
                                    &sub_br,
                                    D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                    windows::Win32::Graphics::DirectWrite::DWRITE_MEASURING_MODE_NATURAL,
                                );
                            }
                        }
                    }

                    let _ = res.rt.EndDraw(None, None);
                }

                let screen_dc = GetDC(HWND(std::ptr::null_mut()));
                let dst_pt = POINT {
                    x: self.pos_x,
                    y: self.pos_y,
                };
                let src_pt = POINT { x: 0, y: 0 };
                let size = SIZE { cx: w, cy: h };
                let blend = BLENDFUNCTION {
                    BlendOp: AC_SRC_OVER as u8,
                    BlendFlags: 0,
                    SourceConstantAlpha: 255,
                    AlphaFormat: AC_SRC_ALPHA as u8,
                };

                let _ = UpdateLayeredWindow(
                    self.hwnd,
                    screen_dc,
                    Some(&dst_pt),
                    Some(&size),
                    self.canvas.mem_dc,
                    Some(&src_pt),
                    COLORREF(0),
                    Some(&blend),
                    ULW_ALPHA,
                );
                ReleaseDC(HWND(std::ptr::null_mut()), screen_dc);
            }
        }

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

            let mode = self.config.mode.as_str();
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
                            let _ = SetWindowPos(
                                self.hwnd,
                                HWND_TOPMOST,
                                0,
                                0,
                                0,
                                0,
                                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                            );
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
                        self.transition_at = Instant::now();
                        need_render = true;
                    }
                    WorkerMsg::SyncClock(clk) => {
                        let was_playing = self.clock.is_playing;
                        self.clock = clk;
                        self.clock_synced_at = Instant::now();
                        if !clk.is_playing {
                            if was_playing || self.paused_since.is_none() {
                                self.paused_since = Some(Instant::now());
                            }
                        } else {
                            self.paused_since = None;
                            if self.config.enabled && !self.hidden_by_fullscreen {
                                unsafe {
                                    let _ = SetWindowPos(
                                        self.hwnd,
                                        HWND_TOPMOST,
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
                        self.update_timers();
                        need_render = true;
                    }
                    WorkerMsg::SetCoverAccent(rgb) => {
                        self.cover_accent = rgb;
                        if self.config.color_mode == "chameleon" {
                            need_render = true;
                        }
                    }
                    WorkerMsg::SetCoverBitmap(raw) => {
                        self.cover_raw = raw;
                        self.cover_bitmap = None;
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
                        if !state.clock.is_playing && state.transition_at.elapsed().as_millis() >= 320 {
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
                    if state.config.mode == "floating" && !state.config.locked {
                        let sx = (lparam.0 & 0xFFFF) as i16 as i32;
                        let sy = ((lparam.0 >> 16) & 0xFFFF) as i16 as i32;
                        let mut pt = POINT { x: sx, y: sy };
                        let _ = ScreenToClient(hwnd, &mut pt);
                        if state.hit_test_floating_btn(pt.x as f32, pt.y as f32).is_some() {
                            return LRESULT(HTCLIENT as isize);
                        }
                        return LRESULT(HTCAPTION as isize);
                    }
                }
                WM_MOUSEMOVE | WM_NCMOUSEMOVE => {
                    if state.config.mode == "floating" && !state.config.locked {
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
                            let hit = state.hit_test_floating_btn(cx, cy);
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
                    if state.config.mode == "floating" && !state.config.locked {
                        let cx = (lparam.0 & 0xFFFF) as i16 as f32;
                        let cy = ((lparam.0 >> 16) & 0xFFFF) as i16 as f32;
                        if let Some(btn) = state.hit_test_floating_btn(cx, cy) {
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
                WM_EXITSIZEMOVE => {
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
                400,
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

            let mut state = Box::new(WindowState {
                app,
                hwnd,
                rx,
                config: init_cfg,
                timeline: init_tl,
                clock: init_clk,
                clock_synced_at: Instant::now(),
                hovered: false,
                hovered_btn: None,
                tracking_mouse: false,
                width: 400,
                height: 44,
                pos_x: 0,
                pos_y: 0,
                hidden_by_fullscreen: false,
                hotkeys_registered: false,
                anim_timer_active: false,
                watch_timer_active: false,
                last_tray_rect: RECT::default(),
                active_line_idx: None,
                prev_text: String::new(),
                transition_at: Instant::now(),
                paused_since: if init_clk.is_playing {
                    None
                } else {
                    Some(Instant::now())
                },
                cover_accent: (96, 205, 255),
                cover_raw: None,
                cover_bitmap: None,
                attached_to_wallpaper: false,
                canvas: DibCanvas::new(),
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
}
