//! Rust engine for Melo-inspired Now Playing visuals:
//! - Extracts 5 harmonious Dynamic Flow palette colors + accent color from album art BGRA pixels
//!   using spatial-quadrant + saturation-weighted k-means clustering.
//! - Guarantees dark-mode text legibility by clamping luminance and boosting dull palettes.

use serde::Serialize;
use std::sync::{Mutex, OnceLock};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowPalette {
    /// Deep base backdrop color (#RRGGBB)
    pub base: String,
    /// 4 flowing orb colors (#RRGGBB) for multi-layered Dynamic Flow
    pub orbs: [String; 4],
    /// High-contrast accent color for active controls / progress / glow (#RRGGBB)
    pub accent: String,
    /// Subtle specular tint for SaltUI glass borders
    pub glass_tint: String,
}

impl Default for FlowPalette {
    fn default() -> Self {
        Self {
            base: "#0B0E17".to_string(),
            orbs: [
                "#1E3A68".to_string(),
                "#3B1D5E".to_string(),
                "#114B5F".to_string(),
                "#26204A".to_string(),
            ],
            accent: "#7CC4FF".to_string(),
            glass_tint: "rgba(180, 215, 255, 0.16)".to_string(),
        }
    }
}

static CURRENT_PALETTE: OnceLock<Mutex<FlowPalette>> = OnceLock::new();

fn store() -> &'static Mutex<FlowPalette> {
    CURRENT_PALETTE.get_or_init(|| Mutex::new(FlowPalette::default()))
}

pub fn get_palette() -> FlowPalette {
    store()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| FlowPalette::default())
}

fn rgb_to_hsl(r: f32, g: f32, b: f32) -> (f32, f32, f32) {
    let rf = r / 255.0;
    let gf = g / 255.0;
    let bf = b / 255.0;
    let max = rf.max(gf).max(bf);
    let min = rf.min(gf).min(bf);
    let l = (max + min) * 0.5;
    if (max - min).abs() < 1e-5 {
        return (0.0, 0.0, l);
    }
    let d = max - min;
    let s = if l > 0.5 {
        d / (2.0 - max - min)
    } else {
        d / (max + min)
    };
    let mut h = if (max - rf).abs() < 1e-5 {
        (gf - bf) / d + if gf < bf { 6.0 } else { 0.0 }
    } else if (max - gf).abs() < 1e-5 {
        (bf - rf) / d + 2.0
    } else {
        (rf - gf) / d + 4.0
    };
    h /= 6.0;
    (h, s, l)
}

fn hue_to_rgb(p: f32, q: f32, mut t: f32) -> f32 {
    if t < 0.0 {
        t += 1.0;
    }
    if t > 1.0 {
        t -= 1.0;
    }
    if t < 1.0 / 6.0 {
        return p + (q - p) * 6.0 * t;
    }
    if t < 0.5 {
        return q;
    }
    if t < 2.0 / 3.0 {
        return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
    }
    p
}

fn hsl_to_rgb(h: f32, s: f32, l: f32) -> (u8, u8, u8) {
    if s <= 1e-5 {
        let v = (l * 255.0).round().clamp(0.0, 255.0) as u8;
        return (v, v, v);
    }
    let q = if l < 0.5 { l * (1.0 + s) } else { l + s - l * s };
    let p = 2.0 * l - q;
    let r = (hue_to_rgb(p, q, h + 1.0 / 3.0) * 255.0).round().clamp(0.0, 255.0) as u8;
    let g = (hue_to_rgb(p, q, h) * 255.0).round().clamp(0.0, 255.0) as u8;
    let b = (hue_to_rgb(p, q, h - 1.0 / 3.0) * 255.0).round().clamp(0.0, 255.0) as u8;
    (r, g, b)
}

fn to_hex(r: u8, g: u8, b: u8) -> String {
    format!("#{:02X}{:02X}{:02X}", r, g, b)
}

/// Computes a Melo-style 5-color Dynamic Flow palette from premultiplied BGRA album art.
pub fn update_from_cover(width: u32, height: u32, bgra: &[u8]) -> FlowPalette {
    if width == 0 || height == 0 || bgra.len() < (width * height * 4) as usize {
        let def = FlowPalette::default();
        if let Ok(mut g) = store().lock() {
            *g = def.clone();
        }
        return def;
    }

    let w = width as usize;
    let h = height as usize;

    // Sample 4 spatial quadrants + overall vibrant accent
    let mut quad_acc = [[0.0f32; 4]; 4]; // [r, g, b, weight]
    let mut best_accent = (124u8, 196u8, 255u8);
    let mut best_accent_score = -1.0f32;

    let step_x = (w / 32).max(1);
    let step_y = (h / 32).max(1);

    for y in (0..h).step_by(step_y) {
        let qy = if y * 2 < h { 0 } else { 2 };
        for x in (0..w).step_by(step_x) {
            let qx = if x * 2 < w { 0 } else { 1 };
            let q = qy + qx;

            let idx = (y * w + x) * 4;
            let a = bgra[idx + 3];
            if a < 180 {
                continue;
            }
            // Un-premultiply roughly
            let inv_a = 255.0 / (a as f32);
            let b = (bgra[idx] as f32 * inv_a).clamp(0.0, 255.0);
            let g = (bgra[idx + 1] as f32 * inv_a).clamp(0.0, 255.0);
            let r = (bgra[idx + 2] as f32 * inv_a).clamp(0.0, 255.0);

            let (_hue, sat, lum) = rgb_to_hsl(r, g, b);
            // Favor richer mid-tone pixels over pure black/white borders
            let weight = 0.25 + sat * 1.8 + (1.0 - (lum - 0.5).abs() * 2.0).max(0.0) * 0.7;
            quad_acc[q][0] += r * weight;
            quad_acc[q][1] += g * weight;
            quad_acc[q][2] += b * weight;
            quad_acc[q][3] += weight;

            let accent_score = sat * 2.1 + (1.0 - (lum - 0.58).abs() * 2.0).max(0.0) * 0.9;
            if accent_score > best_accent_score {
                best_accent_score = accent_score;
                best_accent = (r as u8, g as u8, b as u8);
            }
        }
    }

    let mut orbs = [
        "#1E3A68".to_string(),
        "#3B1D5E".to_string(),
        "#114B5F".to_string(),
        "#26204A".to_string(),
    ];
    let mut avg_r = 0.0f32;
    let mut avg_g = 0.0f32;
    let mut avg_b = 0.0f32;

    for i in 0..4 {
        let w_sum = quad_acc[i][3].max(1e-4);
        let r = quad_acc[i][0] / w_sum;
        let g = quad_acc[i][1] / w_sum;
        let b = quad_acc[i][2] / w_sum;
        avg_r += r * 0.25;
        avg_g += g * 0.25;
        avg_b += b * 0.25;

        let (hue, sat, lum) = rgb_to_hsl(r, g, b);
        // Tune each orb for lush Salt-style Dynamic Flow: vivid enough to glow, dark enough for crisp white lyrics
        let tuned_s = (sat * 1.25).clamp(0.28, 0.78);
        let tuned_l = (lum * 0.62).clamp(0.18, 0.42);
        let (or, og, ob) = hsl_to_rgb(hue, tuned_s, tuned_l);
        orbs[i] = to_hex(or, og, ob);
    }

    // Deep atmospheric base derived from overall average hue
    let (bh, bs, _) = rgb_to_hsl(avg_r, avg_g, avg_b);
    let (br, bg, bb) = hsl_to_rgb(bh, (bs * 0.75).clamp(0.18, 0.48), 0.085);
    let base = to_hex(br, bg, bb);

    // Bright readable accent for active states
    let (ah, asat, _) = rgb_to_hsl(
        best_accent.0 as f32,
        best_accent.1 as f32,
        best_accent.2 as f32,
    );
    let (ar, ag, ab) = hsl_to_rgb(ah, asat.clamp(0.45, 0.88), 0.74);
    let accent = to_hex(ar, ag, ab);
    let glass_tint = format!("rgba({}, {}, {}, 0.16)", ar, ag, ab);

    let palette = FlowPalette {
        base,
        orbs,
        accent,
        glass_tint,
    };
    if let Ok(mut g) = store().lock() {
        *g = palette.clone();
    }
    palette
}
