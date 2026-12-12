/// Pure-Rust, zero-dependency visual effects & physics helpers for Melo's native lyrics engine.
/// All pixel operations work in-place on premultiplied BGRA buffers (D2D / UpdateLayeredWindow format).

#[derive(Debug, Clone, Copy)]
pub struct SpringState {
    pub value: f32,
    pub velocity: f32,
    pub target: f32,
}

impl Default for SpringState {
    fn default() -> Self {
        Self {
            value: 0.0,
            velocity: 0.0,
            target: 0.0,
        }
    }
}

impl SpringState {
    pub fn snap(&mut self, v: f32) {
        self.value = v;
        self.target = v;
        self.velocity = 0.0;
    }

    pub fn set_target(&mut self, target: f32) {
        self.target = target;
    }

    /// Critically-to-slightly-underdamped spring step tuned to BetterLyrics / Apple Music lyric scrolling.
    pub fn step(&mut self, dt_sec: f32, duration_ms: i32) -> bool {
        let dt = dt_sec.clamp(0.001, 0.05);
        let dur = (duration_ms as f32 / 1000.0).clamp(0.18, 1.2);
        // Natural angular frequency omega scales inversely with duration
        let omega = 4.6 / dur;
        // Slight underdamping (zeta = 0.86) gives a gentle organic settle without jitter
        let zeta = 0.86;
        let stiffness = omega * omega;
        let damping = 2.0 * zeta * omega;

        let disp = self.value - self.target;
        let accel = -stiffness * disp - damping * self.velocity;
        self.velocity += accel * dt;
        self.value += self.velocity * dt;

        if disp.abs() < 0.08 && self.velocity.abs() < 0.25 {
            self.value = self.target;
            self.velocity = 0.0;
            false
        } else {
            true
        }
    }
}

/// Standard easing functions matching BetterLyrics scroll easing options.
pub fn ease_value(t: f32, mode: &str) -> f32 {
    let x = t.clamp(0.0, 1.0);
    match mode {
        "sine" => (x * std::f32::consts::FRAC_PI_2).sin(),
        "cubic" => {
            let inv = 1.0 - x;
            1.0 - inv * inv * inv
        }
        // Spring-like smooth overshoot settle for single-parameter transitions
        _ => {
            if x >= 1.0 {
                1.0
            } else {
                let c = (-6.5 * x).exp();
                (1.0 - c * (6.2 * x).cos()).clamp(0.0, 1.03)
            }
        }
    }
}

/// Smoothstep helper.
#[inline]
pub fn smoothstep(t: f32) -> f32 {
    let x = t.clamp(0.0, 1.0);
    x * x * (3.0 - 2.0 * x)
}

/// Parse `#RRGGBB` hex string to normalized `(r, g, b)` in `[0.0, 1.0]`.
pub fn parse_hex_rgb(hex: &str, fallback: (f32, f32, f32)) -> (f32, f32, f32) {
    let s = hex.trim().trim_start_matches('#');
    if s.len() != 6 {
        return fallback;
    }
    let r = u8::from_str_radix(&s[0..2], 16).ok();
    let g = u8::from_str_radix(&s[2..4], 16).ok();
    let b = u8::from_str_radix(&s[4..6], 16).ok();
    match (r, g, b) {
        (Some(r), Some(g), Some(b)) => (r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0),
        _ => fallback,
    }
}

/// Fast 3-pass separable box blur approximating a true Gaussian blur on premultiplied BGRA pixels.
/// Reuses `scratch` to avoid per-frame allocations.
pub fn blur_premul_bgra(
    buf: &mut [u8],
    scratch: &mut Vec<u8>,
    width: usize,
    height: usize,
    radius: usize,
) {
    if width < 2 || height < 2 || radius == 0 {
        return;
    }
    let expected = width * height * 4;
    if buf.len() < expected {
        return;
    }
    if scratch.len() < expected {
        scratch.resize(expected, 0);
    }

    // 3 passes with effective box radius for smooth Gaussian bell curve
    let r = radius.min(24);
    let r_pass = ((r as f32) * 0.62).round().max(1.0) as usize;
    for _ in 0..3 {
        box_blur_h(buf, &mut scratch[..expected], width, height, r_pass);
        box_blur_v(&scratch[..expected], buf, width, height, r_pass);
    }
}

fn box_blur_h(src: &[u8], dst: &mut [u8], w: usize, h: usize, r: usize) {
    let diam = (r * 2 + 1) as u32;
    let half = diam / 2;
    for y in 0..h {
        let row = y * w * 4;
        let mut sb: u32 = 0;
        let mut sg: u32 = 0;
        let mut sr: u32 = 0;
        let mut sa: u32 = 0;

        // Initial window centered at x = 0 (clamped edges)
        let f_idx = row;
        let fb = src[f_idx] as u32;
        let fg = src[f_idx + 1] as u32;
        let fr = src[f_idx + 2] as u32;
        let fa = src[f_idx + 3] as u32;
        sb += fb * (r as u32 + 1);
        sg += fg * (r as u32 + 1);
        sr += fr * (r as u32 + 1);
        sa += fa * (r as u32 + 1);
        for dx in 1..=r {
            let ix = dx.min(w - 1);
            let p = row + ix * 4;
            sb += src[p] as u32;
            sg += src[p + 1] as u32;
            sr += src[p + 2] as u32;
            sa += src[p + 3] as u32;
        }

        for x in 0..w {
            let out = row + x * 4;
            dst[out] = ((sb + half) / diam) as u8;
            dst[out + 1] = ((sg + half) / diam) as u8;
            dst[out + 2] = ((sr + half) / diam) as u8;
            dst[out + 3] = ((sa + half) / diam) as u8;

            let rem_x = x.saturating_sub(r);
            let add_x = (x + r + 1).min(w - 1);
            let pr = row + rem_x * 4;
            let pa = row + add_x * 4;
            sb = sb + src[pa] as u32 - src[pr] as u32;
            sg = sg + src[pa + 1] as u32 - src[pr + 1] as u32;
            sr = sr + src[pa + 2] as u32 - src[pr + 2] as u32;
            sa = sa + src[pa + 3] as u32 - src[pr + 3] as u32;
        }
    }
}

fn box_blur_v(src: &[u8], dst: &mut [u8], w: usize, h: usize, r: usize) {
    let diam = (r * 2 + 1) as u32;
    let half = diam / 2;
    let stride = w * 4;
    for x in 0..w {
        let col = x * 4;
        let mut sb: u32 = 0;
        let mut sg: u32 = 0;
        let mut sr: u32 = 0;
        let mut sa: u32 = 0;

        let fb = src[col] as u32;
        let fg = src[col + 1] as u32;
        let fr = src[col + 2] as u32;
        let fa = src[col + 3] as u32;
        sb += fb * (r as u32 + 1);
        sg += fg * (r as u32 + 1);
        sr += fr * (r as u32 + 1);
        sa += fa * (r as u32 + 1);
        for dy in 1..=r {
            let iy = dy.min(h - 1);
            let p = iy * stride + col;
            sb += src[p] as u32;
            sg += src[p + 1] as u32;
            sr += src[p + 2] as u32;
            sa += src[p + 3] as u32;
        }

        for y in 0..h {
            let out = y * stride + col;
            dst[out] = ((sb + half) / diam) as u8;
            dst[out + 1] = ((sg + half) / diam) as u8;
            dst[out + 2] = ((sr + half) / diam) as u8;
            dst[out + 3] = ((sa + half) / diam) as u8;

            let rem_y = y.saturating_sub(r);
            let add_y = (y + r + 1).min(h - 1);
            let pr = rem_y * stride + col;
            let pa = add_y * stride + col;
            sb = sb + src[pa] as u32 - src[pr] as u32;
            sg = sg + src[pa + 1] as u32 - src[pr + 1] as u32;
            sr = sr + src[pa + 2] as u32 - src[pr + 2] as u32;
            sa = sa + src[pa + 3] as u32 - src[pr + 3] as u32;
        }
    }
}

/// Alpha-blend a premultiplied BGRA source buffer onto a premultiplied BGRA destination buffer
/// with optional uniform tint and alpha multiplier.
#[allow(dead_code)]
pub fn composite_premul_bgra(
    dst: &mut [u8],
    src: &[u8],
    alpha_scale: f32,
) {
    let a_mul = (alpha_scale.clamp(0.0, 1.5) * 256.0) as u32;
    if a_mul == 0 {
        return;
    }
    let len = dst.len().min(src.len()) & !3;
    let mut i = 0;
    while i < len {
        let sa_raw = src[i + 3] as u32;
        if sa_raw > 0 {
            let sb = ((src[i] as u32 * a_mul) >> 8).min(255);
            let sg = ((src[i + 1] as u32 * a_mul) >> 8).min(255);
            let sr = ((src[i + 2] as u32 * a_mul) >> 8).min(255);
            let sa = ((sa_raw * a_mul) >> 8).min(255);
            let inv = 255 - sa;
            dst[i] = (sb + ((dst[i] as u32 * inv + 127) / 255)).min(255) as u8;
            dst[i + 1] = (sg + ((dst[i + 1] as u32 * inv + 127) / 255)).min(255) as u8;
            dst[i + 2] = (sr + ((dst[i + 2] as u32 * inv + 127) / 255)).min(255) as u8;
            dst[i + 3] = (sa + ((dst[i + 3] as u32 * inv + 127) / 255)).min(255) as u8;
        }
        i += 4;
    }
}

/// Apply smooth edge alpha feathering to a premultiplied BGRA canvas in-place.
pub fn apply_edge_feathering(
    buf: &mut [u8],
    width: usize,
    height: usize,
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
) {
    if width < 2 || height < 2 {
        return;
    }
    let fl = left.min(width / 2);
    let fr = right.min(width / 2);
    let ft = top.min(height / 2);
    let fb = bottom.min(height / 2);
    if fl == 0 && fr == 0 && ft == 0 && fb == 0 {
        return;
    }

    for y in 0..height {
        let fy = if ft > 0 && y < ft {
            smoothstep(y as f32 / ft as f32)
        } else if fb > 0 && y >= height - fb {
            smoothstep((height - 1 - y) as f32 / fb as f32)
        } else {
            1.0
        };
        let row = y * width * 4;
        if fy < 0.999 {
            for x in 0..width {
                let fx = if fl > 0 && x < fl {
                    smoothstep(x as f32 / fl as f32)
                } else if fr > 0 && x >= width - fr {
                    smoothstep((width - 1 - x) as f32 / fr as f32)
                } else {
                    1.0
                };
                let f = ((fx * fy) * 256.0) as u32;
                let p = row + x * 4;
                buf[p] = ((buf[p] as u32 * f) >> 8) as u8;
                buf[p + 1] = ((buf[p + 1] as u32 * f) >> 8) as u8;
                buf[p + 2] = ((buf[p + 2] as u32 * f) >> 8) as u8;
                buf[p + 3] = ((buf[p + 3] as u32 * f) >> 8) as u8;
            }
        } else {
            // Fast path: only touch left and right feather strips
            for x in 0..fl {
                let f = (smoothstep(x as f32 / fl as f32) * 256.0) as u32;
                let p = row + x * 4;
                buf[p] = ((buf[p] as u32 * f) >> 8) as u8;
                buf[p + 1] = ((buf[p + 1] as u32 * f) >> 8) as u8;
                buf[p + 2] = ((buf[p + 2] as u32 * f) >> 8) as u8;
                buf[p + 3] = ((buf[p + 3] as u32 * f) >> 8) as u8;
            }
            for x in (width - fr)..width {
                let f = (smoothstep((width - 1 - x) as f32 / fr as f32) * 256.0) as u32;
                let p = row + x * 4;
                buf[p] = ((buf[p] as u32 * f) >> 8) as u8;
                buf[p + 1] = ((buf[p + 1] as u32 * f) >> 8) as u8;
                buf[p + 2] = ((buf[p + 2] as u32 * f) >> 8) as u8;
                buf[p + 3] = ((buf[p + 3] as u32 * f) >> 8) as u8;
            }
        }
    }
}
