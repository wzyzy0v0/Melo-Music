#![allow(unused_imports, dead_code)]
use super::*;

pub(super) fn matrix_scale_translate(cx: f32, cy: f32, scale: f32, dx: f32, dy: f32) -> Matrix3x2 {
    Matrix3x2 {
        M11: scale,
        M12: 0.0,
        M21: 0.0,
        M22: scale,
        M31: cx - cx * scale + dx,
        M32: cy - cy * scale + dy,
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum HoverBtn {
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

pub(super) fn is_system_taskbar_light() -> bool {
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

/// Detect whether Windows 11 taskbar icons are centered (true) or left-aligned (false).
pub(super) fn is_win11_taskbar_centered() -> bool {
    unsafe {
        let mut value: u32 = 1;
        let mut size: u32 = std::mem::size_of::<u32>() as u32;
        let status = RegGetValueW(
            HKEY_CURRENT_USER,
            w!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced"),
            w!("TaskbarAl"),
            RRF_RT_REG_DWORD,
            None,
            Some(&mut value as *mut u32 as *mut c_void),
            Some(&mut size),
        );
        if status.is_ok() {
            value != 0
        } else {
            true
        }
    }
}

/// Determine light vs dark environment safely without getting fooled by Melo's own light window.
pub(super) fn sample_environment_is_light(_x: i32, _y: i32, _w: i32, _h: i32, is_taskbar: bool) -> bool {
    if is_taskbar {
        is_system_taskbar_light()
    } else {
        false
    }
}

pub(super) fn is_foreground_fullscreen(self_hwnd: HWND) -> bool {
    unsafe {
        let fg = GetForegroundWindow();
        if fg.0.is_null() || fg == self_hwnd {
            return false;
        }
        let mut cls_buf = [0u16; 128];
        let len = GetClassNameW(fg, &mut cls_buf);
        if len > 0 {
            let cls = String::from_utf16_lossy(&cls_buf[..len as usize]);
            if matches!(
                cls.as_str(),
                "Progman"
                    | "WorkerW"
                    | "Shell_TrayWnd"
                    | "Shell_SecondaryTrayWnd"
                    | "NotifyIconOverflowWindow"
                    | "XamlExplorerHostIslandWindow"
                    | "Windows.UI.Core.CoreWindow"
            ) {
                return false;
            }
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

pub(super) struct DibCanvas {
    pub(super) mem_dc: HDC,
    pub(super) bmp: HBITMAP,
    pub(super) old_obj: HGDIOBJ,
    pub(super) bits: *mut u8,
    pub(super) width: i32,
    pub(super) height: i32,
}

impl DibCanvas {
    pub(super) fn new() -> Self {
        Self {
            mem_dc: HDC(std::ptr::null_mut()),
            bmp: HBITMAP(std::ptr::null_mut()),
            old_obj: HGDIOBJ(std::ptr::null_mut()),
            bits: std::ptr::null_mut(),
            width: 0,
            height: 0,
        }
    }

    pub(super) fn ensure_size(&mut self, w: i32, h: i32) -> bool {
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
            self.bits = bits as *mut u8;
            self.width = w;
            self.height = h;
            true
        }
    }

    pub(super) fn byte_len(&self) -> usize {
        if self.width <= 0 || self.height <= 0 || self.bits.is_null() {
            0
        } else {
            (self.width as usize) * (self.height as usize) * 4
        }
    }

    pub(super) fn as_bytes(&self) -> &[u8] {
        let len = self.byte_len();
        if len == 0 {
            &[]
        } else {
            unsafe { std::slice::from_raw_parts(self.bits, len) }
        }
    }

    pub(super) fn as_bytes_mut(&mut self) -> &mut [u8] {
        let len = self.byte_len();
        if len == 0 {
            &mut []
        } else {
            unsafe { std::slice::from_raw_parts_mut(self.bits, len) }
        }
    }

    pub(super) fn release(&mut self) {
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
        self.bits = std::ptr::null_mut();
        self.width = 0;
        self.height = 0;
    }
}

impl Drop for DibCanvas {
    fn drop(&mut self) {
        self.release();
    }
}

pub(super) struct RenderResources {
    _d2d_factory: ID2D1Factory,
    pub(super) dwrite_factory: IDWriteFactory,
    pub(super) dc_target: ID2D1DCRenderTarget,
    pub(super) rt: ID2D1RenderTarget,
}

impl RenderResources {
    pub(super) fn new() -> Option<Self> {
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

