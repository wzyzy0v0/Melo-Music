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
