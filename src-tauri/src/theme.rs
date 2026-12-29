use serde::Serialize;

const LOGO_ALPHA_64: &[u8] = include_bytes!("../icons/logo-alpha-64.bin");

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemThemeColors {
    pub accent: String,
    pub accent_light1: String,
    pub accent_light2: String,
    pub accent_light3: String,
    pub accent_dark1: String,
    pub accent_dark2: String,
    pub accent_dark3: String,
    pub is_dark: bool,
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

fn to_hex(r: u8, g: u8, b: u8) -> String {
    format!("#{:02X}{:02X}{:02X}", r, g, b)
}

impl Default for SystemThemeColors {
    fn default() -> Self {
        Self {
            accent: "#0078D4".to_string(),
            accent_light1: "#2B88D8".to_string(),
            accent_light2: "#60CDFF".to_string(),
            accent_light3: "#99EBFF".to_string(),
            accent_dark1: "#0067C0".to_string(),
            accent_dark2: "#004E8C".to_string(),
            accent_dark3: "#003966".to_string(),
            is_dark: false,
            r: 0,
            g: 120,
            b: 212,
        }
    }
}

#[cfg(target_os = "windows")]
pub fn get_system_theme_colors() -> SystemThemeColors {
    use windows::UI::ViewManagement::{UIColorType, UISettings};

    let Ok(settings) = UISettings::new() else {
        return SystemThemeColors::default();
    };

    let Ok(accent) = settings.GetColorValue(UIColorType::Accent) else {
        return SystemThemeColors::default();
    };
    let light1 = settings
        .GetColorValue(UIColorType::AccentLight1)
        .unwrap_or(accent);
    let light2 = settings
        .GetColorValue(UIColorType::AccentLight2)
        .unwrap_or(light1);
    let light3 = settings
        .GetColorValue(UIColorType::AccentLight3)
        .unwrap_or(light2);
    let dark1 = settings
        .GetColorValue(UIColorType::AccentDark1)
        .unwrap_or(accent);
    let dark2 = settings
        .GetColorValue(UIColorType::AccentDark2)
        .unwrap_or(dark1);
    let dark3 = settings
        .GetColorValue(UIColorType::AccentDark3)
        .unwrap_or(dark2);
    let bg = settings
        .GetColorValue(UIColorType::Background)
        .ok();
    let is_dark = bg.map(|c| c.R < 128).unwrap_or(true);

    SystemThemeColors {
        accent: to_hex(accent.R, accent.G, accent.B),
        accent_light1: to_hex(light1.R, light1.G, light1.B),
        accent_light2: to_hex(light2.R, light2.G, light2.B),
        accent_light3: to_hex(light3.R, light3.G, light3.B),
        accent_dark1: to_hex(dark1.R, dark1.G, dark1.B),
        accent_dark2: to_hex(dark2.R, dark2.G, dark2.B),
        accent_dark3: to_hex(dark3.R, dark3.G, dark3.B),
        is_dark,
        r: accent.R,
        g: accent.G,
        b: accent.B,
    }
}

#[cfg(not(target_os = "windows"))]
pub fn get_system_theme_colors() -> SystemThemeColors {
    SystemThemeColors::default()
}

fn srgb_luminance(r: u8, g: u8, b: u8) -> f32 {
    let to_lin = |v: u8| {
        let s = v as f32 / 255.0;
        if s <= 0.03928 {
            s / 12.92
        } else {
            ((s + 0.055) / 1.055).powf(2.4)
        }
    };
    0.2126 * to_lin(r) + 0.7152 * to_lin(g) + 0.0722 * to_lin(b)
}

fn mix_rgb(c1: (u8, u8, u8), c2: (u8, u8, u8), ratio: f32) -> (u8, u8, u8) {
    let t = ratio.clamp(0.0, 1.0);
    let mix = |a: u8, b: u8| (a as f32 + (b as f32 - a as f32) * t).round().clamp(0.0, 255.0) as u8;
    (mix(c1.0, c2.0), mix(c1.1, c2.1), mix(c1.2, c2.2))
}

pub(crate) fn adaptive_logo_rgb(base: (u8, u8, u8), taskbar_dark: bool) -> (u8, u8, u8) {
    let lum = srgb_luminance(base.0, base.1, base.2);
    if taskbar_dark {
        if lum < 0.56 {
            let ratio = ((0.64 - lum) / 0.64).clamp(0.45, 0.88);
            mix_rgb(base, (234, 243, 255), ratio)
        } else {
            base
        }
    } else if lum > 0.32 {
        let ratio = ((lum - 0.24) / 0.76).clamp(0.32, 0.80);
        mix_rgb(base, (28, 42, 66), ratio)
    } else {
        base
    }
}

pub fn build_adaptive_logo_icon(colors: &SystemThemeColors) -> tauri::image::Image<'static> {
    let (r, g, b) = adaptive_logo_rgb((colors.r, colors.g, colors.b), is_windows_taskbar_dark());
    build_tinted_logo_icon(r, g, b)
}

pub fn build_tinted_logo_icon(r: u8, g: u8, b: u8) -> tauri::image::Image<'static> {
    let mut rgba = Vec::with_capacity(64 * 64 * 4);
    for &a in LOGO_ALPHA_64 {
        rgba.push(r);
        rgba.push(g);
        rgba.push(b);
        rgba.push(a);
    }
    tauri::image::Image::new_owned(rgba, 64, 64)
}

#[cfg(target_os = "windows")]
pub fn is_windows_taskbar_dark() -> bool {
    use windows::core::w;
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};

    let mut value: u32 = 0;
    let mut size: u32 = std::mem::size_of::<u32>() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"),
            w!("SystemUsesLightTheme"),
            RRF_RT_REG_DWORD,
            None,
            Some((&mut value as *mut u32).cast()),
            Some(&mut size),
        )
    };
    if status.is_ok() {
        value == 0
    } else {
        get_system_theme_colors().is_dark
    }
}

#[cfg(not(target_os = "windows"))]
pub fn is_windows_taskbar_dark() -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adaptive_logo_stays_high_contrast_on_dark_and_light_taskbars() {
        let dark_accent = (0x1B, 0x2A, 0x4A); // very dark navy
        let on_dark = adaptive_logo_rgb(dark_accent, true);
        assert!(
            srgb_luminance(on_dark.0, on_dark.1, on_dark.2) > 0.50,
            "dark taskbar logo too dim: {on_dark:?}"
        );

        let bright_accent = (0xE0, 0xF2, 0xFE);
        let on_light = adaptive_logo_rgb(bright_accent, false);
        assert!(
            srgb_luminance(on_light.0, on_light.1, on_light.2) < 0.35,
            "light taskbar logo too pale: {on_light:?}"
        );
    }
}
