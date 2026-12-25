//! Rust engine for Melo Now Playing & adaptive UI theming:
//! - Extracts 5 harmonious Dynamic Flow palette colors + light/dark UI accents from album art
//!   using deterministic Oklab K-Means++ clustering, MCU-inspired scoring, and OKLCH gamut mapping.
//! - Prevents RGB/HSL complementary muddiness and preserves warm yellow/amber luminance.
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

// ==================== sRGB <-> Linear <-> Oklab / OKLCH ====================

#[inline]
fn srgb_to_linear(v: f32) -> f32 {
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}

#[inline]
fn linear_to_srgb(v: f32) -> f32 {
    if v <= 0.003_130_8 {
        v * 12.92
    } else {
        1.055 * v.powf(1.0 / 2.4) - 0.055
    }
}

/// Björn Ottosson standard sRGB-linear to Oklab conversion.
#[inline]
fn linear_rgb_to_oklab(r: f32, g: f32, b: f32) -> (f32, f32, f32) {
    let l = 0.412_221_46 * r + 0.536_332_55 * g + 0.051_445_995 * b;
    let m = 0.211_903_5 * r + 0.680_699_5 * g + 0.107_396_96 * b;
    let s = 0.088_302_46 * r + 0.281_718_85 * g + 0.629_978_7 * b;

    let l_ = l.max(0.0).cbrt();
    let m_ = m.max(0.0).cbrt();
    let s_ = s.max(0.0).cbrt();

    let ok_l = 0.210_454_26 * l_ + 0.793_617_8 * m_ - 0.004_072_047 * s_;
    let ok_a = 1.977_998_5 * l_ - 2.428_592_2 * m_ + 0.450_593_7 * s_;
    let ok_b = 0.025_904_037 * l_ + 0.782_771_77 * m_ - 0.808_675_77 * s_;
    (ok_l, ok_a, ok_b)
}

#[inline]
fn oklab_to_linear_rgb(ok_l: f32, ok_a: f32, ok_b: f32) -> (f32, f32, f32) {
    let l_ = ok_l + 0.396_337_78 * ok_a + 0.215_803_76 * ok_b;
    let m_ = ok_l - 0.105_561_346 * ok_a - 0.063_854_17 * ok_b;
    let s_ = ok_l - 0.089_484_18 * ok_a - 1.291_485_5 * ok_b;

    let l = l_ * l_ * l_;
    let m = m_ * m_ * m_;
    let s = s_ * s_ * s_;

    let r = 4.076_741_7 * l - 3.307_711_6 * m + 0.230_969_94 * s;
    let g = -1.268_438 * l + 2.609_757_4 * m - 0.341_319_38 * s;
    let b = -0.004_196_086_3 * l - 0.703_418_6 * m + 1.707_614_7 * s;
    (r, g, b)
}

#[inline]
fn in_srgb_gamut(r: f32, g: f32, b: f32) -> bool {
    const EPS: f32 = 0.0001;
    (-EPS..=1.0 + EPS).contains(&r)
        && (-EPS..=1.0 + EPS).contains(&g)
        && (-EPS..=1.0 + EPS).contains(&b)
}

/// Converts OKLCH (L in 0..1, C >= 0, H in radians) to sRGB via 12-step chroma binary search gamut mapping.
fn oklch_to_srgb_gamut_mapped(ok_l: f32, chroma: f32, hue_rad: f32) -> (u8, u8, u8) {
    let l = ok_l.clamp(0.0, 1.0);
    let c_target = chroma.max(0.0);
    let cos_h = hue_rad.cos();
    let sin_h = hue_rad.sin();

    let (r0, g0, b0) = oklab_to_linear_rgb(l, c_target * cos_h, c_target * sin_h);
    let (lin_r, lin_g, lin_b) = if in_srgb_gamut(r0, g0, b0) {
        (r0, g0, b0)
    } else {
        let mut lo = 0.0f32;
        let mut hi = c_target;
        let mut best = oklab_to_linear_rgb(l, 0.0, 0.0);
        for _ in 0..12 {
            let mid = (lo + hi) * 0.5;
            let cand = oklab_to_linear_rgb(l, mid * cos_h, mid * sin_h);
            if in_srgb_gamut(cand.0, cand.1, cand.2) {
                best = cand;
                lo = mid;
            } else {
                hi = mid;
            }
        }
        best
    };

    let r = (linear_to_srgb(lin_r.clamp(0.0, 1.0)) * 255.0)
        .round()
        .clamp(0.0, 255.0) as u8;
    let g = (linear_to_srgb(lin_g.clamp(0.0, 1.0)) * 255.0)
        .round()
        .clamp(0.0, 255.0) as u8;
    let b = (linear_to_srgb(lin_b.clamp(0.0, 1.0)) * 255.0)
        .round()
        .clamp(0.0, 255.0) as u8;
    (r, g, b)
}

#[inline]
fn to_hex(r: u8, g: u8, b: u8) -> String {
    format!("#{:02X}{:02X}{:02X}", r, g, b)
}

#[inline]
fn oklab_dist_sq(p: (f32, f32, f32), q: (f32, f32, f32)) -> f32 {
    let dl = p.0 - q.0;
    let da = p.1 - q.1;
    let db = p.2 - q.2;
    dl * dl + da * da + db * db
}

#[inline]
fn hue_deg_from_rad(h: f32) -> f32 {
    h.rem_euclid(std::f32::consts::TAU) * 360.0 / std::f32::consts::TAU
}

#[derive(Clone, Copy)]
struct Sample {
    l: f32,
    a: f32,
    b: f32,
    chroma: f32,
    weight: f32,
}

#[derive(Clone, Copy)]
struct OklabCluster {
    l: f32,
    a: f32,
    b: f32,
    chroma: f32,
    hue_rad: f32,
    share: f32,
}

fn build_achromatic_palette(mean_l: f32) -> FlowPalette {
    let base_l = (0.14 + mean_l * 0.08).clamp(0.14, 0.21);
    let (br, bg, bb) = oklch_to_srgb_gamut_mapped(base_l, 0.004, 0.0);
    let orb_ls = [
        (0.28 + mean_l * 0.08).clamp(0.26, 0.36),
        (0.35 + mean_l * 0.08).clamp(0.33, 0.44),
        (0.23 + mean_l * 0.06).clamp(0.22, 0.30),
        (0.41 + mean_l * 0.08).clamp(0.38, 0.50),
    ];
    let orbs = [
        {
            let (r, g, b) = oklch_to_srgb_gamut_mapped(orb_ls[0], 0.005, 0.0);
            to_hex(r, g, b)
        },
        {
            let (r, g, b) = oklch_to_srgb_gamut_mapped(orb_ls[1], 0.005, 0.0);
            to_hex(r, g, b)
        },
        {
            let (r, g, b) = oklch_to_srgb_gamut_mapped(orb_ls[2], 0.004, 0.0);
            to_hex(r, g, b)
        },
        {
            let (r, g, b) = oklch_to_srgb_gamut_mapped(orb_ls[3], 0.005, 0.0);
            to_hex(r, g, b)
        },
    ];
    let (ar, ag, ab) = oklch_to_srgb_gamut_mapped(0.87, 0.006, 0.0);
    let (lr, lg, lb) = oklch_to_srgb_gamut_mapped(0.39, 0.006, 0.0);
    let (dr, dg, db) = oklch_to_srgb_gamut_mapped(0.82, 0.006, 0.0);
    FlowPalette {
        base: to_hex(br, bg, bb),
        orbs,
        accent: to_hex(ar, ag, ab),
        glass_tint: format!("rgba({}, {}, {}, 0.14)", ar, ag, ab),
        ui_accent_light: to_hex(lr, lg, lb),
        ui_accent_dark: to_hex(dr, dg, db),
        is_achromatic: true,
    }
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

    let mut samples: Vec<Sample> = Vec::with_capacity(1680);
    let mut total_weight = 0.0f32;
    let mut chromatic_weight = 0.0f32;
    let mut weighted_c_sum = 0.0f32;
    let mut weighted_l_sum = 0.0f32;

    for y in (0..h).step_by(step_y) {
        let ny = y as f32 / (h.max(1) as f32);
        let edge_y = ny < 0.08 || ny > 0.92;
        let center_y = (0.15..=0.85).contains(&ny);
        for x in (0..w).step_by(step_x) {
            let idx = (y * w + x) * 4;
            let a = bgra[idx + 3];
            if a < 180 {
                continue;
            }
            let inv_a = 255.0 / (a as f32);
            let b = (bgra[idx] as f32 * inv_a).clamp(0.0, 255.0) / 255.0;
            let g = (bgra[idx + 1] as f32 * inv_a).clamp(0.0, 255.0) / 255.0;
            let r = (bgra[idx + 2] as f32 * inv_a).clamp(0.0, 255.0) / 255.0;

            let nx = x as f32 / (w.max(1) as f32);
            let edge_x = nx < 0.08 || nx > 0.92;
            let center_x = (0.15..=0.85).contains(&nx);
            let spatial_w = if edge_x || edge_y {
                0.45
            } else if center_x && center_y {
                1.25
            } else {
                1.0
            };

            let (ok_l, ok_a, ok_b) = linear_rgb_to_oklab(
                srgb_to_linear(r),
                srgb_to_linear(g),
                srgb_to_linear(b),
            );
            let chroma = (ok_a * ok_a + ok_b * ok_b).sqrt();

            total_weight += spatial_w;
            weighted_c_sum += chroma * spatial_w;
            weighted_l_sum += ok_l * spatial_w;

            if (0.06..=0.96).contains(&ok_l) && chroma > 0.045 {
                chromatic_weight += spatial_w;
            }

            // Skip pure clipped black/white for clustering so colorful tones stay clean
            if !(0.04..=0.97).contains(&ok_l) {
                continue;
            }

            samples.push(Sample {
                l: ok_l,
                a: ok_a,
                b: ok_b,
                chroma,
                weight: spatial_w,
            });
        }
    }

    let mean_c = if total_weight > 0.0 {
        weighted_c_sum / total_weight
    } else {
        0.0
    };
    let mean_l = if total_weight > 0.0 {
        weighted_l_sum / total_weight
    } else {
        0.4
    };
    let chromatic_ratio = if total_weight > 0.0 {
        chromatic_weight / total_weight
    } else {
        0.0
    };

    if samples.is_empty() || chromatic_ratio < 0.06 || mean_c < 0.020 {
        let palette = build_achromatic_palette(mean_l);
        if let Ok(mut g) = store().lock() {
            *g = palette.clone();
        }
        return palette;
    }

    // Deterministic Oklab K-Means++ (K = 8, 10 iterations)
    let k = 8usize.min(samples.len());
    let mut centers: Vec<(f32, f32, f32)> = Vec::with_capacity(k);

    // Seed 0: pick sample with highest local weighted prominence (weight * (0.5 + chroma * 3.0))
    let mut best_seed = 0usize;
    let mut best_seed_score = -1.0f32;
    for (i, s) in samples.iter().enumerate() {
        let score = s.weight * (0.5 + s.chroma * 3.0);
        if score > best_seed_score {
            best_seed_score = score;
            best_seed = i;
        }
    }
    centers.push((samples[best_seed].l, samples[best_seed].a, samples[best_seed].b));

    // Seeds 1..K: pick farthest weighted-chroma sample deterministically
    let mut min_dists = vec![f32::MAX; samples.len()];
    while centers.len() < k {
        let last = *centers.last().unwrap();
        let mut next_idx = 0usize;
        let mut max_val = -1.0f32;
        for (i, s) in samples.iter().enumerate() {
            let d = oklab_dist_sq((s.l, s.a, s.b), last);
            if d < min_dists[i] {
                min_dists[i] = d;
            }
            let val = min_dists[i] * s.weight * (0.4 + s.chroma * 4.0);
            if val > max_val {
                max_val = val;
                next_idx = i;
            }
        }
        if max_val <= 1e-6 {
            break;
        }
        let s = samples[next_idx];
        centers.push((s.l, s.a, s.b));
    }

    let num_k = centers.len();
    let mut assign = vec![0usize; samples.len()];
    for _iter in 0..10 {
        let mut sum_l = vec![0.0f32; num_k];
        let mut sum_a = vec![0.0f32; num_k];
        let mut sum_b = vec![0.0f32; num_k];
        let mut sum_w = vec![0.0f32; num_k];

        for (i, s) in samples.iter().enumerate() {
            let mut best_c = 0usize;
            let mut best_d = f32::MAX;
            for (ci, c) in centers.iter().enumerate() {
                let d = oklab_dist_sq((s.l, s.a, s.b), *c);
                if d < best_d {
                    best_d = d;
                    best_c = ci;
                }
            }
            assign[i] = best_c;
            sum_l[best_c] += s.l * s.weight;
            sum_a[best_c] += s.a * s.weight;
            sum_b[best_c] += s.b * s.weight;
            sum_w[best_c] += s.weight;
        }

        let mut moved = 0.0f32;
        for ci in 0..num_k {
            if sum_w[ci] > 1e-5 {
                let nl = sum_l[ci] / sum_w[ci];
                let na = sum_a[ci] / sum_w[ci];
                let nb = sum_b[ci] / sum_w[ci];
                moved = moved.max(oklab_dist_sq(centers[ci], (nl, na, nb)));
                centers[ci] = (nl, na, nb);
            }
        }
        if moved < 1e-6 {
            break;
        }
    }

    // Aggregate cluster statistics
    let mut c_l = vec![0.0f32; num_k];
    let mut c_a = vec![0.0f32; num_k];
    let mut c_b = vec![0.0f32; num_k];
    let mut c_w = vec![0.0f32; num_k];
    let mut cluster_total_w = 0.0f32;

    for (i, s) in samples.iter().enumerate() {
        let ci = assign[i];
        c_l[ci] += s.l * s.weight;
        c_a[ci] += s.a * s.weight;
        c_b[ci] += s.b * s.weight;
        c_w[ci] += s.weight;
        cluster_total_w += s.weight;
    }

    let mut clusters: Vec<OklabCluster> = Vec::with_capacity(num_k);
    for ci in 0..num_k {
        if c_w[ci] <= 1e-5 {
            continue;
        }
        let l = c_l[ci] / c_w[ci];
        let a = c_a[ci] / c_w[ci];
        let b = c_b[ci] / c_w[ci];
        let chroma = (a * a + b * b).sqrt();
        let hue_rad = b.atan2(a).rem_euclid(std::f32::consts::TAU);
        clusters.push(OklabCluster {
            l,
            a,
            b,
            chroma,
            hue_rad,
            share: (c_w[ci] / cluster_total_w.max(1e-5)).clamp(0.0, 1.0),
        });
    }

    if clusters.is_empty() {
        let palette = build_achromatic_palette(mean_l);
        if let Ok(mut g) = store().lock() {
            *g = palette.clone();
        }
        return palette;
    }

    // Base color: largest cluster with L <= 0.85 (fallback to largest overall)
    let base_cluster = clusters
        .iter()
        .filter(|c| c.l <= 0.85)
        .max_by(|x, y| x.share.partial_cmp(&y.share).unwrap_or(std::cmp::Ordering::Equal))
        .or_else(|| {
            clusters
                .iter()
                .max_by(|x, y| x.share.partial_cmp(&y.share).unwrap_or(std::cmp::Ordering::Equal))
        })
        .copied()
        .unwrap();

    // Rank clusters for ambient orbs: balance prominence & chroma
    let mut ranked = clusters.clone();
    ranked.sort_by(|x, y| {
        let sx = x.share * (0.55 + x.chroma * 3.8);
        let sy = y.share * (0.55 + y.chroma * 3.8);
        sy.partial_cmp(&sx).unwrap_or(std::cmp::Ordering::Equal)
    });

    // Lock primary largest atmospheric cluster first, then pick distinct real clusters (ΔE_OK >= 0.12)
    let mut picked: Vec<OklabCluster> = Vec::with_capacity(4);
    let dominant = clusters
        .iter()
        .max_by(|x, y| {
            let sx = x.share * (0.85 + x.chroma * 1.4);
            let sy = y.share * (0.85 + y.chroma * 1.4);
            sx.partial_cmp(&sy).unwrap_or(std::cmp::Ordering::Equal)
        })
        .copied()
        .unwrap();
    picked.push(dominant);

    for cand in &ranked {
        if picked.len() >= 4 {
            break;
        }
        if picked
            .iter()
            .all(|p| oklab_dist_sq((p.l, p.a, p.b), (cand.l, cand.a, cand.b)).sqrt() >= 0.12)
        {
            picked.push(*cand);
        }
    }

    // Minimalist/monochrome covers: gently fan out analogous OKLCH tones around real picked hues
    let analogous_shifts: [(f32, f32, f32); 3] = [
        (10.0_f32.to_radians(), 0.08, 0.96),
        (-10.0_f32.to_radians(), -0.07, 0.92),
        (18.0_f32.to_radians(), 0.04, 0.88),
    ];
    let mut shift_idx = 0usize;
    while picked.len() < 4 {
        let src = picked[shift_idx % picked.len()];
        let (dh, dl, cmul) = analogous_shifts[shift_idx % analogous_shifts.len()];
        let h_new = (src.hue_rad + dh).rem_euclid(std::f32::consts::TAU);
        let l_new = (src.l + dl).clamp(0.32, 0.68);
        let c_new = (src.chroma * cmul).clamp(0.025, 0.18);
        picked.push(OklabCluster {
            l: l_new,
            a: c_new * h_new.cos(),
            b: c_new * h_new.sin(),
            chroma: c_new,
            hue_rad: h_new,
            share: src.share * 0.5,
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
        let h_deg = hue_deg_from_rad(c.hue_rad);
        let is_yellow = (68.0..=115.0).contains(&h_deg);
        let tuned_h = if is_yellow {
            // Slight warm-amber nudge prevents darkening yellow into olive/brown
            let nudge = if h_deg > 88.0 { -8.0 } else { -3.0 };
            (h_deg + nudge).to_radians()
        } else {
            c.hue_rad
        };
        let tuned_l = if is_yellow {
            c.l.clamp(0.50, 0.68)
        } else {
            c.l.clamp(0.36, 0.62)
        };
        let tuned_c = (c.chroma * 1.06).clamp(0.03, 0.185);
        let (or, og, ob) = oklch_to_srgb_gamut_mapped(tuned_l, tuned_c, tuned_h);
        orbs[i] = to_hex(or, og, ob);
    }

    let base_h_deg = hue_deg_from_rad(base_cluster.hue_rad);
    let base_hue = if (68.0..=115.0).contains(&base_h_deg) {
        (base_h_deg - 10.0).to_radians()
    } else {
        base_cluster.hue_rad
    };
    let (br, bg, bb) = oklch_to_srgb_gamut_mapped(
        (base_cluster.l * 0.42).clamp(0.18, 0.27),
        (base_cluster.chroma * 0.65).clamp(0.015, 0.075),
        base_hue,
    );
    let base = to_hex(br, bg, bb);

    // MCU-inspired Score for dynamic UI accent
    let accent_cluster = clusters
        .iter()
        .filter(|c| c.share >= 0.015)
        .max_by(|x, y| {
            let score = |c: &OklabCluster| {
                let chroma_fit = 1.0 - ((c.chroma - 0.14).abs() / 0.18).min(0.85);
                let l_fit = if (0.25..=0.82).contains(&c.l) { 1.0 } else { 0.55 };
                let pop_fit = 0.35 + c.share.sqrt() * 0.9;
                let vibrant_bonus = if c.chroma >= 0.08 { 1.25 } else { 0.65 };
                chroma_fit * l_fit * pop_fit * vibrant_bonus * (0.4 + c.chroma * 6.0)
            };
            score(x)
                .partial_cmp(&score(y))
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .copied()
        .unwrap_or(picked[0]);

    let acc_h_deg = hue_deg_from_rad(accent_cluster.hue_rad);
    let acc_is_yellow_green = (68.0..=125.0).contains(&acc_h_deg);

    let (ar, ag, ab) = oklch_to_srgb_gamut_mapped(
        0.80,
        accent_cluster.chroma.clamp(0.08, 0.17),
        accent_cluster.hue_rad,
    );
    let accent = to_hex(ar, ag, ab);
    let glass_tint = format!("rgba({}, {}, {}, 0.14)", ar, ag, ab);

    let (lr, lg, lb) = oklch_to_srgb_gamut_mapped(
        if acc_is_yellow_green { 0.42 } else { 0.47 },
        (accent_cluster.chroma * 0.90).clamp(0.075, 0.15),
        accent_cluster.hue_rad,
    );
    let ui_accent_light = to_hex(lr, lg, lb);

    let (dr, dg, db) = oklch_to_srgb_gamut_mapped(
        0.76,
        (accent_cluster.chroma * 0.92).clamp(0.075, 0.145),
        accent_cluster.hue_rad,
    );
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

    fn parse_hex_oklch(hex: &str) -> (f32, f32, f32) {
        let clean = hex.trim_start_matches('#');
        let r = u8::from_str_radix(&clean[0..2], 16).unwrap() as f32 / 255.0;
        let g = u8::from_str_radix(&clean[2..4], 16).unwrap() as f32 / 255.0;
        let b = u8::from_str_radix(&clean[4..6], 16).unwrap() as f32 / 255.0;
        let (l, a, ok_b) = linear_rgb_to_oklab(
            srgb_to_linear(r),
            srgb_to_linear(g),
            srgb_to_linear(b),
        );
        let c = (a * a + ok_b * ok_b).sqrt();
        let h_deg = hue_deg_from_rad(ok_b.atan2(a));
        (l, c, h_deg)
    }

    fn circular_deg_dist(a: f32, b: f32) -> f32 {
        let d = (a - b).abs().rem_euclid(360.0);
        d.min(360.0 - d)
    }

    #[test]
    fn half_red_half_blue_yields_distinct_red_and_blue_orbs() {
        let w = 40u32;
        let h = 40u32;
        let mut bgra = Vec::with_capacity((w * h * 4) as usize);
        for _y in 0..h {
            for x in 0..w {
                if x < w / 2 {
                    bgra.extend_from_slice(&[20, 20, 230, 255]);
                } else {
                    bgra.extend_from_slice(&[230, 50, 20, 255]);
                }
            }
        }
        let pal = update_from_cover(w, h, &bgra);
        assert!(!pal.is_achromatic);
        let (_, c0, h0) = parse_hex_oklch(&pal.orbs[0]);
        let (_, c1, h1) = parse_hex_oklch(&pal.orbs[1]);
        assert!(c0 > 0.08 && c1 > 0.08, "orbs should stay vivid, got c0={c0}, c1={c1}");
        let sep = circular_deg_dist(h0, h1);
        assert!(sep > 120.0, "expected red & blue separation, got {sep} deg ({:?})", pal.orbs);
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
            let (_, c, _) = parse_hex_oklch(orb);
            assert!(c < 0.02, "neutral orb should have minimal chroma, got c={c} ({orb})");
        }
    }

    #[test]
    fn warm_yellow_cover_stays_clean_amber_not_muddy_green() {
        let w = 40u32;
        let h = 40u32;
        let mut bgra = Vec::with_capacity((w * h * 4) as usize);
        for _y in 0..h {
            for _x in 0..w {
                // Bright Cyberpunk-like yellow (BGRA)
                bgra.extend_from_slice(&[20, 215, 240, 255]);
            }
        }
        let pal = update_from_cover(w, h, &bgra);
        assert!(!pal.is_achromatic);
        let (l0, c0, h0) = parse_hex_oklch(&pal.orbs[0]);
        assert!(l0 >= 0.48, "yellow orb should stay bright & clean, got l0={l0} ({})", pal.orbs[0]);
        assert!(c0 >= 0.08, "yellow orb should preserve warmth, got c0={c0}");
        assert!(h0 >= 45.0 && h0 <= 105.0, "expected warm amber/yellow hue, got h0={h0}");
        let (ll, _, _) = parse_hex_oklch(&pal.ui_accent_light);
        assert!(ll <= 0.48, "light UI yellow accent must stay readable on white, got ll={ll}");
    }

    #[test]
    fn dark_cover_with_vivid_focal_picks_clean_ui_accent() {
        let w = 40u32;
        let h = 40u32;
        let mut bgra = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h {
            for x in 0..w {
                if (12..28).contains(&x) && (12..28).contains(&y) {
                    // Vivid teal-cyan focal center (BGRA)
                    bgra.extend_from_slice(&[215, 195, 25, 255]);
                } else {
                    // Deep charcoal dark background
                    bgra.extend_from_slice(&[28, 26, 26, 255]);
                }
            }
        }
        let pal = update_from_cover(w, h, &bgra);
        assert!(!pal.is_achromatic);
        let (la, ca, ha) = parse_hex_oklch(&pal.accent);
        assert!(ca >= 0.08, "accent should pick vivid focal cluster, got ca={ca} ({})", pal.accent);
        assert!(la >= 0.72, "immersive accent should stay luminous, got la={la}");
        assert!(ha >= 170.0 && ha <= 245.0, "expected teal-cyan hue, got ha={ha}");
    }
}
