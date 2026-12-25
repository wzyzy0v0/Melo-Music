//! Rust engine for Melo Now Playing & adaptive UI theming:
//! - Extracts 5 harmonious Dynamic Flow palette colors + light/dark muted UI accents from album art
//!   using 24-bin HSL hue histogram clustering with circular hue separation.
//! - Prevents complementary RGB muddiness (e.g. red + blue never averages to brown).
//! - Guards achromatic / B&W covers so they remain crisp neutral graphite/silver with zero color cast.

use serde::Serialize;
use std::sync::{Mutex, OnceLock};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowPalette {
    /// Deep base backdrop color (#RRGGBB)
    pub base: String,
    /// 4 flowing orb colors (#RRGGBB) for multi-layered Dynamic Flow
    pub orbs: [String; 4],
    /// High-contrast accent color for immersive dark canvas controls / glow (#RRGGBB)
    pub accent: String,
    /// Subtle specular tint for glass borders
    pub glass_tint: String,
    /// Readable muted cover accent for light WinUI 3 surfaces (#RRGGBB)
    pub ui_accent_light: String,
    /// Soft luminous cover accent for dark WinUI 3 surfaces (#RRGGBB)
    pub ui_accent_dark: String,
    /// True when the cover is black-and-white / neutral grayscale
    pub is_achromatic: bool,
}

impl Default for FlowPalette {
    fn default() -> Self {
        Self {
            base: "#121318".to_string(),
            orbs: [
                "#243957".to_string(),
                "#33284B".to_string(),
                "#1C3F4D".to_string(),
                "#292D3E".to_string(),
            ],
            accent: "#8EC5F6".to_string(),
            glass_tint: "rgba(180, 215, 255, 0.14)".to_string(),
            ui_accent_light: "#3A587A".to_string(),
            ui_accent_dark: "#9BB8D8".to_string(),
            is_achromatic: false,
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
    let hn = h.rem_euclid(1.0);
    let sc = s.clamp(0.0, 1.0);
    let lc = l.clamp(0.0, 1.0);
    if sc <= 1e-5 {
        let v = (lc * 255.0).round().clamp(0.0, 255.0) as u8;
        return (v, v, v);
    }
    let q = if lc < 0.5 {
        lc * (1.0 + sc)
    } else {
        lc + sc - lc * sc
    };
    let p = 2.0 * lc - q;
    let r = (hue_to_rgb(p, q, hn + 1.0 / 3.0) * 255.0)
        .round()
        .clamp(0.0, 255.0) as u8;
    let g = (hue_to_rgb(p, q, hn) * 255.0).round().clamp(0.0, 255.0) as u8;
    let b = (hue_to_rgb(p, q, hn - 1.0 / 3.0) * 255.0)
        .round()
        .clamp(0.0, 255.0) as u8;
    (r, g, b)
}

fn to_hex(r: u8, g: u8, b: u8) -> String {
    format!("#{:02X}{:02X}{:02X}", r, g, b)
}

fn circular_hue_dist_deg(a: f32, b: f32) -> f32 {
    let d = (a - b).abs().rem_euclid(1.0);
    d.min(1.0 - d) * 360.0
}

#[derive(Clone, Copy, Default)]
struct HueBin {
    sin_sum: f32,
    cos_sum: f32,
    sat_sum: f32,
    lum_sum: f32,
    weight_sum: f32,
}

#[derive(Clone, Copy)]
struct HueCluster {
    hue: f32,
    sat: f32,
    lum: f32,
    score: f32,
}

/// Computes a harmonious 5-color Dynamic Flow palette + light/dark UI accents from premultiplied BGRA album art.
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
    let step_x = (w / 40).max(1);
    let step_y = (h / 40).max(1);

    const BINS: usize = 24;
    let mut bins = [HueBin::default(); BINS];
    let mut sampled_count: usize = 0;
    let mut chromatic_count: usize = 0;

    for y in (0..h).step_by(step_y) {
        for x in (0..w).step_by(step_x) {
            let idx = (y * w + x) * 4;
            let a = bgra[idx + 3];
            if a < 180 {
                continue;
            }
            let inv_a = 255.0 / (a as f32);
            let b = (bgra[idx] as f32 * inv_a).clamp(0.0, 255.0);
            let g = (bgra[idx + 1] as f32 * inv_a).clamp(0.0, 255.0);
            let r = (bgra[idx + 2] as f32 * inv_a).clamp(0.0, 255.0);

            let (hue, sat, lum) = rgb_to_hsl(r, g, b);
            if !(0.06..=0.94).contains(&lum) {
                continue;
            }
            sampled_count += 1;
            if sat < 0.14 {
                continue;
            }
            chromatic_count += 1;

            let bin_idx = ((hue * BINS as f32).floor() as usize).min(BINS - 1);
            let mid_tone = (1.0 - (lum - 0.5).abs() * 1.6).max(0.0);
            let weight = 0.35 + sat * 1.9 + mid_tone * 0.8;
            let rad = hue * std::f32::consts::TAU;

            let bin = &mut bins[bin_idx];
            bin.sin_sum += rad.sin() * weight;
            bin.cos_sum += rad.cos() * weight;
            bin.sat_sum += sat * weight;
            bin.lum_sum += lum * weight;
            bin.weight_sum += weight;
        }
    }

    // Achromatic / black-and-white cover guard: never inject fake saturation
    let chromatic_ratio = if sampled_count > 0 {
        chromatic_count as f32 / sampled_count as f32
    } else {
        0.0
    };
    if sampled_count == 0 || chromatic_ratio < 0.08 {
        let palette = FlowPalette {
            base: "#121316".to_string(),
            orbs: [
                "#2A2C32".to_string(),
                "#3B3E47".to_string(),
                "#1F2127".to_string(),
                "#4A4E59".to_string(),
            ],
            accent: "#D8DCE6".to_string(),
            glass_tint: "rgba(216, 220, 230, 0.14)".to_string(),
            ui_accent_light: "#3F424A".to_string(),
            ui_accent_dark: "#C8CCD6".to_string(),
            is_achromatic: true,
        };
        if let Ok(mut g) = store().lock() {
            *g = palette.clone();
        }
        return palette;
    }

    let mut ranked: Vec<HueCluster> = bins
        .iter()
        .filter(|b| b.weight_sum > 0.01)
        .map(|b| {
            let avg_hue = b.sin_sum.atan2(b.cos_sum).rem_euclid(std::f32::consts::TAU)
                / std::f32::consts::TAU;
            let avg_sat = (b.sat_sum / b.weight_sum).clamp(0.0, 1.0);
            let avg_lum = (b.lum_sum / b.weight_sum).clamp(0.0, 1.0);
            let score = b.weight_sum * (0.65 + avg_sat);
            HueCluster {
                hue: avg_hue,
                sat: avg_sat,
                lum: avg_lum,
                score,
            }
        })
        .collect();

    ranked.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));

    // Pick up to 4 distinct hue clusters separated by >= 22 degrees
    let mut picked: Vec<HueCluster> = Vec::with_capacity(4);
    for cand in &ranked {
        if picked
            .iter()
            .all(|p| circular_hue_dist_deg(p.hue, cand.hue) >= 22.0)
        {
            picked.push(*cand);
            if picked.len() == 4 {
                break;
            }
        }
    }

    let primary = picked.first().copied().unwrap_or(HueCluster {
        hue: 0.58,
        sat: 0.45,
        lum: 0.45,
        score: 1.0,
    });

    // Fill remaining orb slots with harmonious analogous / tonal variants around picked hues
    if picked.is_empty() {
        picked.push(primary);
    }
    let fallback_shifts: [(f32, f32, f32); 3] = [
        (16.0 / 360.0, 0.92, -0.07),
        (-16.0 / 360.0, 0.88, 0.06),
        (28.0 / 360.0, 0.82, -0.11),
    ];
    let mut shift_idx = 0;
    while picked.len() < 4 {
        let base_c = picked[shift_idx % picked.len()];
        let (dh, smul, dl) = fallback_shifts[shift_idx % fallback_shifts.len()];
        picked.push(HueCluster {
            hue: (base_c.hue + dh).rem_euclid(1.0),
            sat: (base_c.sat * smul).clamp(0.18, 0.85),
            lum: (base_c.lum + dl).clamp(0.18, 0.65),
            score: base_c.score * 0.5,
        });
        shift_idx += 1;
    }

    let mut orbs = [
        "#243957".to_string(),
        "#33284B".to_string(),
        "#1C3F4D".to_string(),
        "#292D3E".to_string(),
    ];
    for (i, c) in picked.iter().take(4).enumerate() {
        let tuned_s = (c.sat * 1.12).clamp(0.24, 0.78);
        let tuned_l = (c.lum * 0.78).clamp(0.24, 0.48);
        let (or, og, ob) = hsl_to_rgb(c.hue, tuned_s, tuned_l);
        orbs[i] = to_hex(or, og, ob);
    }

    let (br, bg, bb) = hsl_to_rgb(primary.hue, (primary.sat * 0.55).clamp(0.14, 0.36), 0.105);
    let base = to_hex(br, bg, bb);

    let (ar, ag, ab) = hsl_to_rgb(primary.hue, primary.sat.clamp(0.42, 0.82), 0.76);
    let accent = to_hex(ar, ag, ab);
    let glass_tint = format!("rgba({}, {}, {}, 0.14)", ar, ag, ab);

    let (lr, lg, lb) = hsl_to_rgb(primary.hue, primary.sat.clamp(0.32, 0.64), 0.41);
    let ui_accent_light = to_hex(lr, lg, lb);

    let (dr, dg, db) = hsl_to_rgb(primary.hue, primary.sat.clamp(0.36, 0.68), 0.72);
    let ui_accent_dark = to_hex(dr, dg, db);

    let palette = FlowPalette {
        base,
        orbs,
        accent,
        glass_tint,
        ui_accent_light,
        ui_accent_dark,
        is_achromatic: false,
    };
    if let Ok(mut g) = store().lock() {
        *g = palette.clone();
    }
    palette
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse_hex(hex: &str) -> (f32, f32, f32) {
        let clean = hex.trim_start_matches('#');
        let r = u8::from_str_radix(&clean[0..2], 16).unwrap() as f32;
        let g = u8::from_str_radix(&clean[2..4], 16).unwrap() as f32;
        let b = u8::from_str_radix(&clean[4..6], 16).unwrap() as f32;
        (r, g, b)
    }

    #[test]
    fn half_red_half_blue_yields_distinct_red_and_blue_orbs() {
        let w = 40u32;
        let h = 40u32;
        let mut bgra = Vec::with_capacity((w * h * 4) as usize);
        for _y in 0..h {
            for x in 0..w {
                if x < w / 2 {
                    // Pure vivid red (BGRA)
                    bgra.extend_from_slice(&[20, 20, 230, 255]);
                } else {
                    // Pure vivid blue (BGRA)
                    bgra.extend_from_slice(&[230, 50, 20, 255]);
                }
            }
        }
        let pal = update_from_cover(w, h, &bgra);
        assert!(!pal.is_achromatic);
        let orb0 = parse_hex(&pal.orbs[0]);
        let orb1 = parse_hex(&pal.orbs[1]);
        let (h0, s0, _) = rgb_to_hsl(orb0.0, orb0.1, orb0.2);
        let (h1, s1, _) = rgb_to_hsl(orb1.0, orb1.1, orb1.2);
        assert!(s0 > 0.35 && s1 > 0.35, "orbs should remain vivid, got s0={s0}, s1={s1}");
        let hue_sep = circular_hue_dist_deg(h0, h1);
        assert!(hue_sep > 120.0, "expected red & blue separation, got {hue_sep} deg ({:?})", pal.orbs);
    }

    #[test]
    fn grayscale_cover_stays_achromatic_without_color_cast() {
        let w = 32u32;
        let h = 32u32;
        let mut bgra = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h {
            let v = (40 + (y * 180 / h)) as u8;
            for _x in 0..w {
                bgra.extend_from_slice(&[v, v, v, 255]);
            }
        }
        let pal = update_from_cover(w, h, &bgra);
        assert!(pal.is_achromatic);
        for orb in &pal.orbs {
            let (r, g, b) = parse_hex(orb);
            let (_, s, _) = rgb_to_hsl(r, g, b);
            assert!(s < 0.16, "neutral orb should have low saturation, got s={s} ({orb})");
        }
    }
}
