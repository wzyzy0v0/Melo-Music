#![allow(unused_imports, dead_code, clippy::approx_constant)]
use super::*;

impl WindowState {
    pub(super) fn detect_gap(&self, now_ms: u64) -> Option<GapInfo> {
        if !self.config.gap_dots_enabled || self.timeline.lines.is_empty() {
            return None;
        }
        let min_gap = self.config.gap_dots_min_ms.clamp(2000, 20000) as u64;
        let lines = &self.timeline.lines;
        // Intro gap before first line
        if now_ms < lines[0].start_ms && lines[0].start_ms >= min_gap {
            return Some(GapInfo {
                start_ms: 0,
                end_ms: lines[0].start_ms,
            });
        }
        // Interlude gap between lines
        for i in 0..lines.len().saturating_sub(1) {
            let end_i = lines[i].end_ms;
            let start_next = lines[i + 1].start_ms;
            if start_next > end_i
                && (start_next - end_i) >= min_gap
                && now_ms >= end_i
                && now_ms < start_next
            {
                return Some(GapInfo {
                    start_ms: end_i,
                    end_ms: start_next,
                });
            }
        }
        None
    }

    fn resolve_active_state(
        &mut self,
        now_ms: u64,
    ) -> (String, String, f32, Option<f32>, Option<ActiveSyllable>, bool) {
        if self.timeline.lines.is_empty() {
            let main = if self.timeline.fallback_title.is_empty() {
                "Melo".to_string()
            } else {
                self.timeline.fallback_title.clone()
            };
            return (main, self.timeline.fallback_sub.clone(), 1.0, None, None, false);
        }

        let lines = &self.timeline.lines;
        let mut idx = 0usize;
        if now_ms < lines[0].start_ms {
            idx = 0;
        } else {
            for (i, line) in lines.iter().enumerate() {
                if now_ms >= line.start_ms {
                    idx = i;
                } else {
                    break;
                }
            }
        }

        if self.active_line_idx != Some(idx) {
            if let Some(old_i) = self.active_line_idx {
                if let Some(old_line) = lines.get(old_i) {
                    self.prev_text = old_line.text.clone();
                }
                // Trigger spring kick from +1 line height back to 0
                self.line_spring.value = 1.0;
                self.line_spring.target = 0.0;
                self.line_spring.velocity = 0.0;
            } else {
                self.line_spring.snap(0.0);
            }
            self.scroll_spring.snap(0.0);
            self.active_line_idx = Some(idx);
            self.transition_at = Instant::now();
        }

        let line = &lines[idx];
        let main = line.text.clone();
        let sub = match self.config.sub_line_mode.as_str() {
            "none" => String::new(),
            "translation" => line.translation.clone(),
            "roman" => line.roman.clone(),
            "next" => lines.get(idx + 1).map(|l| l.text.clone()).unwrap_or_default(),
            _ => {
                if !line.translation.is_empty() {
                    line.translation.clone()
                } else if !line.roman.is_empty() {
                    line.roman.clone()
                } else {
                    String::new()
                }
            }
        };

        let has_real_syllables = line.words.len() > 1;
        let wbw_enabled = match self.config.word_by_word_mode.as_str() {
            "never" => false,
            "always" => true,
            _ => has_real_syllables,
        };

        if !wbw_enabled {
            let p = if now_ms < line.start_ms { 0.0 } else { 1.0 };
            return (main, sub, p, None, None, false);
        }

        let mut u16_prog: Option<f32> = None;
        let mut active_syl: Option<ActiveSyllable> = None;
        let frac_prog;

        if !line.words.is_empty() {
            let total_u16: f32 = line
                .words
                .iter()
                .map(|w| w.text.encode_utf16().count() as f32)
                .sum::<f32>()
                .max(1.0);
            let mut acc = 0.0f32;
            let mut offset_u16 = 0u32;
            for w in &line.words {
                let w_len = w.text.encode_utf16().count() as u32;
                let w_len_f = w_len as f32;
                if now_ms >= w.end_ms {
                    acc += w_len_f;
                } else if now_ms >= w.start_ms {
                    let dur = w.end_ms.saturating_sub(w.start_ms).max(1);
                    let p = ((now_ms - w.start_ms) as f32 / dur as f32).clamp(0.0, 1.0);
                    acc += w_len_f * p;
                    active_syl = Some(ActiveSyllable {
                        u16_start: offset_u16,
                        u16_len: w_len,
                        progress: p,
                        duration_ms: dur,
                    });
                    break;
                } else {
                    break;
                }
                offset_u16 += w_len;
            }
            u16_prog = Some(acc);
            frac_prog = (acc / total_u16).clamp(0.0, 1.0);
        } else {
            let dur = line.end_ms.saturating_sub(line.start_ms).max(1) as f32;
            frac_prog = if now_ms <= line.start_ms {
                0.0
            } else {
                ((now_ms - line.start_ms) as f32 / dur).clamp(0.0, 1.0)
            };
        }

        (main, sub, frac_prog, u16_prog, active_syl, true)
    }

    fn resolve_colors(
        &self,
        is_taskbar: bool,
    ) -> (D2D1_COLOR_F, D2D1_COLOR_F, D2D1_COLOR_F) {
        let light_bg = if self.config.adapt_to_environment {
            self.env_is_light
        } else if is_taskbar {
            is_system_taskbar_light()
        } else {
            false
        };

        let played_a = (self.config.played_opacity.clamp(10, 100) as f32) / 100.0;
        let unplayed_a = (self.config.unplayed_opacity.clamp(10, 100) as f32) / 100.0;
        let sub_a = (self.config.sub_opacity.clamp(10, 100) as f32) / 100.0;

        let (pr, pg, pb, ur, ug, ub) = match self.config.color_mode.as_str() {
            "white" => (1.0, 1.0, 1.0, 1.0, 1.0, 1.0),
            "dark" => (0.10, 0.10, 0.13, 0.10, 0.10, 0.13),
            "accent" => {
                let sys = get_system_theme_colors();
                let r = sys.r as f32 / 255.0;
                let g = sys.g as f32 / 255.0;
                let b = sys.b as f32 / 255.0;
                let (base_r, base_g, base_b) = if light_bg {
                    (r * 0.80, g * 0.80, b * 0.80)
                } else {
                    ((r + 0.30).min(1.0), (g + 0.30).min(1.0), (b + 0.30).min(1.0))
                };
                let u = if light_bg { 0.12 } else { 1.0 };
                (base_r, base_g, base_b, u, u, u)
            }
            "chameleon" => {
                let (cr, cg, cb) = self.cover_accent;
                let r = cr as f32 / 255.0;
                let g = cg as f32 / 255.0;
                let b = cb as f32 / 255.0;
                let (pr, pg, pb) = if light_bg {
                    (r * 0.72, g * 0.72, b * 0.72)
                } else {
                    ((r + 0.32).min(1.0), (g + 0.32).min(1.0), (b + 0.32).min(1.0))
                };
                let u = if light_bg { 0.12 } else { 1.0 };
                (pr, pg, pb, u, u, u)
            }
            "custom" => {
                let (pr, pg, pb) = parse_hex_rgb(&self.config.custom_played_color, (1.0, 1.0, 1.0));
                let (ur, ug, ub) = parse_hex_rgb(&self.config.custom_unplayed_color, (1.0, 1.0, 1.0));
                (pr, pg, pb, ur, ug, ub)
            }
            // "adaptive-gray" / "auto" — authentic BetterLyrics signature look:
            // crisp 100% pure white (or deep charcoal on light surfaces) vs soft 35% unplayed!
            _ => {
                if light_bg {
                    (0.08, 0.08, 0.11, 0.08, 0.08, 0.11)
                } else {
                    (1.0, 1.0, 1.0, 1.0, 1.0, 1.0)
                }
            }
        };

        let played = D2D1_COLOR_F { r: pr, g: pg, b: pb, a: played_a };
        let unplayed = D2D1_COLOR_F { r: ur, g: ug, b: ub, a: unplayed_a };
        let sub = D2D1_COLOR_F { r: ur, g: ug, b: ub, a: sub_a };
        (played, unplayed, sub)
    }

    fn scale_alpha(c: D2D1_COLOR_F, mult: f32) -> D2D1_COLOR_F {
        D2D1_COLOR_F {
            r: c.r,
            g: c.g,
            b: c.b,
            a: (c.a * mult).clamp(0.0, 1.0),
        }
    }

    fn create_text_format(
        factory: &IDWriteFactory,
        family: &str,
        size: f32,
        weight: u16,
        align: DWRITE_TEXT_ALIGNMENT,
        wrap: bool,
    ) -> Option<IDWriteTextFormat> {
        unsafe {
            let fam_w: Vec<u16> = family.encode_utf16().chain(std::iter::once(0)).collect();
            let locale: Vec<u16> = "zh-CN".encode_utf16().chain(std::iter::once(0)).collect();
            let fmt = factory
                .CreateTextFormat(
                    PCWSTR(fam_w.as_ptr()),
                    None,
                    DWRITE_FONT_WEIGHT(weight as i32),
                    DWRITE_FONT_STYLE_NORMAL,
                    DWRITE_FONT_STRETCH_NORMAL,
                    size,
                    PCWSTR(locale.as_ptr()),
                )
                .ok()?;
            let _ = fmt.SetTextAlignment(align);
            let _ = fmt.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER);
            let _ = fmt.SetWordWrapping(if wrap {
                DWRITE_WORD_WRAPPING_WRAP
            } else {
                DWRITE_WORD_WRAPPING_NO_WRAP
            });
            Some(fmt)
        }
    }

    fn get_or_build_main_layout(
        &mut self,
        text: &str,
        family: &str,
        font_size: f32,
        weight: u16,
        max_w: f32,
        max_h: f32,
        wrap: bool,
    ) -> Option<(IDWriteTextLayout, f32, f32, usize)> {
        let fs_bits = font_size.to_bits();
        let mw_bits = if wrap { max_w.to_bits() } else { 0u32 };
        if let Some(ref c) = self.cached_main_layout {
            if c.text == text
                && c.font_family == family
                && c.font_size_bits == fs_bits
                && c.font_weight == weight
                && c.max_w_bits == mw_bits
                && c.wrap == wrap
            {
                return Some((c.layout.clone(), c.text_width, c.text_height, c.char_count));
            }
        }
        let res = self.res.as_ref()?;
        let fmt = Self::create_text_format(
            &res.dwrite_factory,
            family,
            font_size,
            weight,
            DWRITE_TEXT_ALIGNMENT_LEADING,
            wrap,
        )?;
        let wide: Vec<u16> = text.encode_utf16().collect();
        let char_count = text.chars().count().max(1);
        let layout_w = if wrap { max_w.max(60.0) } else { 10000.0 };
        unsafe {
            let layout = res
                .dwrite_factory
                .CreateTextLayout(&wide, &fmt, layout_w, max_h.max(20.0))
                .ok()?;
            let mut metrics = DWRITE_TEXT_METRICS::default();
            let _ = layout.GetMetrics(&mut metrics);
            let tw = metrics.widthIncludingTrailingWhitespace.max(metrics.width);
            let th = metrics.height.max(font_size);
            self.cached_main_layout = Some(CachedLayout {
                text: text.to_string(),
                font_family: family.to_string(),
                font_size_bits: fs_bits,
                font_weight: weight,
                max_w_bits: mw_bits,
                wrap,
                layout: layout.clone(),
                text_width: tw,
                text_height: th,
                char_count,
            });
            Some((layout, tw, th, char_count))
        }
    }

    fn measure_sweep_px(
        layout: &IDWriteTextLayout,
        text_w: f32,
        frac_prog: f32,
        u16_prog: Option<f32>,
    ) -> f32 {
        let Some(pos_f) = u16_prog else {
            return text_w * frac_prog.clamp(0.0, 1.0);
        };
        if pos_f <= 0.0 {
            return 0.0;
        }
        let idx = pos_f.floor() as u32;
        let frac = pos_f - (idx as f32);
        unsafe {
            let mut px = 0.0f32;
            let mut py = 0.0f32;
            let mut metrics = DWRITE_HIT_TEST_METRICS::default();
            if layout
                .HitTestTextPosition(idx, false, &mut px, &mut py, &mut metrics)
                .is_ok()
            {
                (px + metrics.width * frac).clamp(0.0, text_w)
            } else {
                text_w * frac_prog.clamp(0.0, 1.0)
            }
        }
    }

    fn measure_u16_span(
        layout: &IDWriteTextLayout,
        start_u16: u32,
        len_u16: u32,
        text_w: f32,
    ) -> Option<(f32, f32)> {
        if len_u16 == 0 {
            return None;
        }
        unsafe {
            let mut x0 = 0.0f32;
            let mut y0 = 0.0f32;
            let mut m0 = DWRITE_HIT_TEST_METRICS::default();
            layout
                .HitTestTextPosition(start_u16, false, &mut x0, &mut y0, &mut m0)
                .ok()?;
            let end_idx = start_u16.saturating_add(len_u16.saturating_sub(1));
            let mut x1 = 0.0f32;
            let mut y1 = 0.0f32;
            let mut m1 = DWRITE_HIT_TEST_METRICS::default();
            layout
                .HitTestTextPosition(end_idx, true, &mut x1, &mut y1, &mut m1)
                .ok()?;
            let left = x0.clamp(0.0, text_w);
            let right = x1.max(x0 + m0.width).clamp(left, text_w);
            Some((left, right))
        }
    }

    pub(super) fn ensure_cover_bitmaps(&mut self) {
        let Some(ref res) = self.res else { return };
        let Some((cw, ch, ref data)) = self.cover_raw else {
            self.cover_bitmap = None;
            self.cover_blur_bitmap = None;
            return;
        };
        unsafe {
            let props = D2D1_BITMAP_PROPERTIES {
                pixelFormat: D2D1_PIXEL_FORMAT {
                    format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED,
                },
                dpiX: 96.0,
                dpiY: 96.0,
            };
            if self.cover_bitmap.is_none() {
                if let Ok(bm) = res.rt.CreateBitmap(
                    D2D_SIZE_U { width: cw, height: ch },
                    Some(data.as_ptr() as *const c_void),
                    cw * 4,
                    &props,
                ) {
                    self.cover_bitmap = Some(bm);
                }
            }
            let want_blur = self.config.bg_cover_blur.clamp(2, 24);
            if self.config.bg_cover_enabled
                && (self.cover_blur_bitmap.is_none() || self.cover_blur_radius_cached != want_blur)
            {
                let mut blurred = data.clone();
                let r = (want_blur as usize / 2).max(2);
                blur_premul_bgra(&mut blurred, &mut self.blur_scratch, cw as usize, ch as usize, r);
                if let Ok(bm) = res.rt.CreateBitmap(
                    D2D_SIZE_U { width: cw, height: ch },
                    Some(blurred.as_ptr() as *const c_void),
                    cw * 4,
                    &props,
                ) {
                    self.cover_blur_bitmap = Some(bm);
                    self.cover_blur_radius_cached = want_blur;
                }
            }
        }
    }

    /// Draw Apple Music / BetterLyrics exact 3-dot breathing gap indicator.
    fn draw_gap_dots(
        rt: &ID2D1RenderTarget,
        gap: &GapInfo,
        now_ms: u64,
        center_x: f32,
        center_y: f32,
        line_h: f32,
        base_col: D2D1_COLOR_F,
        scale: f32,
    ) {
        let elapsed = now_ms.saturating_sub(gap.start_ms) as f32;
        let remain = gap.end_ms.saturating_sub(now_ms) as f32;
        let fade_in = (elapsed / 300.0).clamp(0.0, 1.0);
        let fade_out = (remain / 250.0).clamp(0.0, 1.0);
        let opacity = fade_in.min(fade_out);
        if opacity <= 0.005 {
            return;
        }
        let radius = (line_h * 0.15).clamp(3.2 * scale, 11.0 * scale);
        let spacing = radius * 3.0;
        let phase = elapsed / 2000.0;
        unsafe {
            for i in 0..3 {
                let wave =
                    0.5 - 0.5 * (std::f32::consts::TAU * (phase - (i as f32) / 6.0)).cos();
                let a = (0.30 + 0.70 * wave) * opacity * base_col.a;
                let r = radius * (0.70 + 0.30 * wave);
                let dx = ((i as f32) - 1.0) * spacing;
                let col = D2D1_COLOR_F {
                    r: base_col.r,
                    g: base_col.g,
                    b: base_col.b,
                    a: a.clamp(0.0, 1.0),
                };
                if let Ok(br) = rt.CreateSolidColorBrush(&col, None) {
                    rt.FillEllipse(
                        &D2D1_ELLIPSE {
                            point: D2D_POINT_2F {
                                x: center_x + dx,
                                y: center_y,
                            },
                            radiusX: r,
                            radiusY: r,
                        },
                        &br,
                    );
                }
            }
        }
    }

    /// Draw optional background layers (Pure Color, Blurred Cover, Fluid Gradient, Spectrum, Ambient Particles).
    fn draw_background_layers(
        &self,
        rt: &ID2D1RenderTarget,
        w: f32,
        h: f32,
        scale: f32,
        t_sec: f32,
        is_taskbar: bool,
        is_floating: bool,
        is_wallpaper: bool,
        played_col: D2D1_COLOR_F,
    ) {
        let corner_r = if is_taskbar || is_wallpaper {
            8.0 * scale
        } else {
            14.0 * scale
        };
        let bg_rect = D2D_RECT_F {
            left: 1.5,
            top: 1.5,
            right: w - 1.5,
            bottom: h - 1.5,
        };
        let rr = D2D1_ROUNDED_RECT {
            rect: bg_rect,
            radiusX: corner_r,
            radiusY: corner_r,
        };

        unsafe {
            // 1. Pure color layer (also subtle Win11 hover pill for taskbar/dock/floating)
            let is_bar_hover = (is_taskbar
                || self.config.mode == "dock-top"
                || self.config.mode == "dock-bottom")
                && self.hovered
                && self.config.show_hover_controls;
            let pure_alpha = if self.config.bg_pure_enabled {
                (self.config.bg_pure_opacity.clamp(0, 92) as f32) / 100.0
            } else if is_floating && self.hovered && !self.config.locked {
                0.46
            } else {
                0.0
            };
            if pure_alpha > 0.01 {
                let (pr, pg, pb) = parse_hex_rgb(&self.config.bg_pure_color, (0.08, 0.08, 0.11));
                let col = D2D1_COLOR_F {
                    r: pr,
                    g: pg,
                    b: pb,
                    a: pure_alpha,
                };
                if let Ok(br) = rt.CreateSolidColorBrush(&col, None) {
                    rt.FillRoundedRectangle(&rr, &br);
                }
                let bd_col = D2D1_COLOR_F {
                    r: 1.0,
                    g: 1.0,
                    b: 1.0,
                    a: (pure_alpha * 0.25).clamp(0.06, 0.22),
                };
                if let Ok(br) = rt.CreateSolidColorBrush(&bd_col, None) {
                    rt.DrawRoundedRectangle(&rr, &br, 1.0 * scale, None);
                }
            } else if is_bar_hover {
                let light = self.env_is_light;
                let fill_col = if light {
                    D2D1_COLOR_F { r: 0.0, g: 0.0, b: 0.0, a: 0.07 }
                } else {
                    D2D1_COLOR_F { r: 1.0, g: 1.0, b: 1.0, a: 0.09 }
                };
                let bd_col = if light {
                    D2D1_COLOR_F { r: 0.0, g: 0.0, b: 0.0, a: 0.10 }
                } else {
                    D2D1_COLOR_F { r: 1.0, g: 1.0, b: 1.0, a: 0.14 }
                };
                if let Ok(br) = rt.CreateSolidColorBrush(&fill_col, None) {
                    rt.FillRoundedRectangle(&rr, &br);
                }
                if let Ok(br) = rt.CreateSolidColorBrush(&bd_col, None) {
                    rt.DrawRoundedRectangle(&rr, &br, 0.8 * scale, None);
                }
            }

            // 2. Blurred album cover background layer
            if self.config.bg_cover_enabled && !is_taskbar {
                if let Some(ref bm) = self.cover_blur_bitmap {
                    let a = (self.config.bg_cover_opacity.clamp(5, 100) as f32) / 100.0;
                    rt.PushAxisAlignedClip(&bg_rect, D2D1_ANTIALIAS_MODE_PER_PRIMITIVE);
                    rt.DrawBitmap(
                        bm,
                        Some(&bg_rect),
                        a * 0.72,
                        D2D1_BITMAP_INTERPOLATION_MODE_LINEAR,
                        None,
                    );
                    rt.PopAxisAlignedClip();
                }
            }

            // 3. Fluid animated gradient background layer
            if self.config.bg_fluid_enabled && !is_taskbar {
                let speed = (self.config.bg_fluid_speed.clamp(20, 200) as f32) / 100.0;
                let a = (self.config.bg_fluid_opacity.clamp(5, 100) as f32) / 100.0;
                let (cr, cg, cb) = self.cover_accent;
                let r1 = cr as f32 / 255.0;
                let g1 = cg as f32 / 255.0;
                let b1 = cb as f32 / 255.0;
                let phase = t_sec * 0.35 * speed;
                let stops = [
                    D2D1_GRADIENT_STOP {
                        position: 0.0,
                        color: D2D1_COLOR_F {
                            r: r1 * 0.52,
                            g: g1 * 0.52,
                            b: b1 * 0.52,
                            a: a * 0.78,
                        },
                    },
                    D2D1_GRADIENT_STOP {
                        position: 0.5,
                        color: D2D1_COLOR_F {
                            r: (b1 * 0.45 + 0.08).min(0.8),
                            g: (r1 * 0.35 + 0.06).min(0.8),
                            b: (g1 * 0.50 + 0.14).min(0.85),
                            a: a * 0.74,
                        },
                    },
                    D2D1_GRADIENT_STOP {
                        position: 1.0,
                        color: D2D1_COLOR_F {
                            r: r1 * 0.25 + 0.06,
                            g: g1 * 0.28 + 0.06,
                            b: b1 * 0.42 + 0.10,
                            a: a * 0.80,
                        },
                    },
                ];
                if let Ok(sc) = rt.CreateGradientStopCollection(
                    &stops,
                    D2D1_GAMMA_2_2,
                    D2D1_EXTEND_MODE_CLAMP,
                ) {
                    let cx = w * 0.5;
                    let cy = h * 0.5;
                    let dx = phase.cos() * w * 0.48;
                    let dy = phase.sin() * h * 0.45;
                    let props = D2D1_LINEAR_GRADIENT_BRUSH_PROPERTIES {
                        startPoint: D2D_POINT_2F { x: cx - dx, y: cy - dy },
                        endPoint: D2D_POINT_2F { x: cx + dx, y: cy + dy },
                    };
                    if let Ok(br) = rt.CreateLinearGradientBrush(&props, None, &sc) {
                        let base_br: ID2D1Brush = br.cast().unwrap();
                        rt.FillRoundedRectangle(&rr, &base_br);
                    }
                }
            }

            // 4. Audio-rhythm spectrum overlay
            if self.config.bg_spectrum_enabled {
                let count = if is_taskbar { 18 } else { 32 };
                let op = (self.config.bg_spectrum_opacity.clamp(10, 100) as f32) / 100.0;
                let col = D2D1_COLOR_F {
                    r: played_col.r,
                    g: played_col.g,
                    b: played_col.b,
                    a: op * 0.45,
                };
                if let Ok(br) = rt.CreateSolidColorBrush(&col, None) {
                    let pad = 10.0 * scale;
                    let avail = (w - pad * 2.0).max(20.0);
                    let step = avail / (count as f32);
                    let max_h = if is_taskbar { h * 0.28 } else { h * 0.22 };
                    let energy = if self.clock.is_playing { 1.0 } else { 0.12 };
                    let mut prev_pt: Option<D2D_POINT_2F> = None;
                    for i in 0..count {
                        let fi = i as f32;
                        let v = ((t_sec * 3.8 + fi * 0.57).sin() * 0.45
                            + (t_sec * 6.3 - fi * 0.91).cos() * 0.35
                            + 0.55)
                            .clamp(0.08, 1.0)
                            * energy;
                        let bh = (v * max_h).max(2.0 * scale);
                        let x = pad + fi * step + step * 0.2;
                        if self.config.bg_spectrum_style == "curve" {
                            let pt = D2D_POINT_2F {
                                x: x + step * 0.3,
                                y: h - 3.0 * scale - bh,
                            };
                            if let Some(p0) = prev_pt {
                                rt.DrawLine(p0, pt, &br, 1.8 * scale, None);
                            }
                            prev_pt = Some(pt);
                        } else {
                            let bw = (step * 0.56).max(2.0 * scale);
                            let bar = D2D1_ROUNDED_RECT {
                                rect: D2D_RECT_F {
                                    left: x,
                                    top: h - 3.0 * scale - bh,
                                    right: x + bw,
                                    bottom: h - 3.0 * scale,
                                },
                                radiusX: bw * 0.45,
                                radiusY: bw * 0.45,
                            };
                            rt.FillRoundedRectangle(&bar, &br);
                        }
                    }
                }
            }

            // 5. Ambient weather layer (snow / rain / fog)
            match self.config.bg_ambient.as_str() {
                "snow" => {
                    let col = D2D1_COLOR_F { r: 1.0, g: 1.0, b: 1.0, a: 0.45 };
                    if let Ok(br) = rt.CreateSolidColorBrush(&col, None) {
                        let n = if is_taskbar { 10 } else { 22 };
                        for i in 0..n {
                            let seed = (i as f32) * 1.618034;
                            let px = (seed * 317.3 + (t_sec * 0.7 + seed).sin() * 14.0)
                                .rem_euclid(w.max(1.0));
                            let py = (seed * 193.7 + t_sec * (18.0 + (i % 4) as f32 * 7.0))
                                .rem_euclid(h.max(1.0));
                            let r = (1.3 + (i % 3) as f32 * 0.65) * scale;
                            rt.FillEllipse(
                                &D2D1_ELLIPSE {
                                    point: D2D_POINT_2F { x: px, y: py },
                                    radiusX: r,
                                    radiusY: r,
                                },
                                &br,
                            );
                        }
                    }
                }
                "rain" => {
                    let col = D2D1_COLOR_F { r: 0.85, g: 0.93, b: 1.0, a: 0.34 };
                    if let Ok(br) = rt.CreateSolidColorBrush(&col, None) {
                        let n = if is_taskbar { 12 } else { 28 };
                        for i in 0..n {
                            let seed = (i as f32) * 2.317;
                            let px = (seed * 271.1 - t_sec * 42.0).rem_euclid(w.max(1.0));
                            let py = (seed * 157.3 + t_sec * (120.0 + (i % 3) as f32 * 35.0))
                                .rem_euclid(h.max(1.0));
                            let len = (7.0 + (i % 3) as f32 * 3.0) * scale;
                            rt.DrawLine(
                                D2D_POINT_2F { x: px, y: py },
                                D2D_POINT_2F { x: px - len * 0.25, y: py + len },
                                &br,
                                1.0 * scale,
                                None,
                            );
                        }
                    }
                }
                "fog" => {
                    let col = D2D1_COLOR_F { r: 1.0, g: 1.0, b: 1.0, a: 0.08 };
                    if let Ok(br) = rt.CreateSolidColorBrush(&col, None) {
                        for i in 0..4 {
                            let fi = i as f32;
                            let cx = ((t_sec * (12.0 + fi * 5.0) + fi * w * 0.32)
                                .rem_euclid((w + 180.0).max(1.0)))
                                - 90.0;
                            let cy = h * (0.25 + fi * 0.20);
                            rt.FillEllipse(
                                &D2D1_ELLIPSE {
                                    point: D2D_POINT_2F { x: cx, y: cy },
                                    radiusX: 90.0 * scale,
                                    radiusY: 22.0 * scale,
                                },
                                &br,
                            );
                        }
                    }
                }
                _ => {}
            }
        }
    }

    pub(super) fn render(&mut self) {
        if !self.should_be_visible() {
            return;
        }
        let w = self.width;
        let h = self.height;
        if w <= 0 || h <= 0 {
            return;
        }
        if !self.canvas.ensure_size(w, h) {
            return;
        }
        if self.res.is_none() {
            self.res = RenderResources::new();
        }
        self.ensure_cover_bitmaps();

        let dt_sec = self.last_frame_at.elapsed().as_secs_f32();
        self.last_frame_at = Instant::now();
        let t_sec = self.started_at.elapsed().as_secs_f32();

        let now_ms = self.current_position_ms();
        let gap_info = self.detect_gap(now_ms);
        let (main_text, sub_text, frac_prog, u16_prog, active_syl, wbw_on) =
            self.resolve_active_state(now_ms);

        // Step spring physics for smooth line transitions
        let scroll_dur = self.config.scroll_duration_ms.clamp(180, 1000);
        let _ = self.line_spring.step(dt_sec, scroll_dur);

        let mode = self.config.mode.clone();
        let is_taskbar = mode == "taskbar";
        let is_floating = mode == "floating";
        let is_wallpaper = mode == "wallpaper";
        let is_multiline = mode == "dock-left" || mode == "dock-right" || is_wallpaper;
        let scale = self.scale_factor();

        let (played_col, unplayed_col, sub_col) = self.resolve_colors(is_taskbar);
        let has_sub = !sub_text.is_empty() && gap_info.is_none();

        let btn_rects = self.interactive_btn_rects();
        let top_reserve = if is_floating && !btn_rects.is_empty() {
            26.0 * scale
        } else {
            0.0
        };
        let right_btn_reserve = if !is_floating && !btn_rects.is_empty() {
            96.0 * scale
        } else {
            0.0
        };
        let content_h = (h as f32 - top_reserve).max(20.0);

        // Album art layout (BetterLyrics LeftAlbumArtRightLyricsCompact)
        let show_art =
            self.config.show_album_art && self.cover_bitmap.is_some() && !is_multiline;
        let art_size = if !show_art {
            0.0
        } else if is_taskbar {
            (content_h - 6.0 * scale).clamp(24.0 * scale, 36.0 * scale)
        } else {
            (content_h - 14.0 * scale).clamp(32.0 * scale, 56.0 * scale)
        };
        let base_pad = if is_taskbar { 8.0 * scale } else { 18.0 * scale };
        let art_gap = if show_art { 10.0 * scale } else { 0.0 };
        let pad_left = base_pad + art_size + art_gap;
        let pad_right = base_pad + right_btn_reserve;
        let avail_w = (w as f32 - pad_left - pad_right).max(40.0);

        let base_font = if is_taskbar {
            let raw = self.config.font_size.clamp(12.0, 20.0) * scale;
            if has_sub {
                raw.min(content_h * 0.42).max(11.5 * scale)
            } else {
                raw.min(content_h * 0.56).max(12.5 * scale)
            }
        } else if is_multiline {
            self.config.font_size.clamp(14.0, 32.0) * scale
        } else {
            self.config.font_size.clamp(14.0, 42.0) * scale
        };
        let sub_font = if is_taskbar {
            self.config.sub_font_size.clamp(9.5, 14.0) * scale
        } else {
            self.config.sub_font_size.clamp(10.0, 26.0) * scale
        };
        let weight = self.config.font_weight.clamp(300, 700);
        let fam = if self.config.font_family.trim().is_empty() {
            "Microsoft YaHei UI".to_string()
        } else {
            self.config.font_family.clone()
        };

        let wrap_enabled = self.config.auto_wrap && !is_taskbar;
        let main_h = (base_font * 1.38).max(18.0 * scale);
        let sub_h = if has_sub {
            (sub_font * 1.32).max(14.0 * scale)
        } else {
            0.0
        };
        let block_h = main_h + sub_h;
        let anchor_frac = if is_multiline {
            (self.config.playing_line_anchor.clamp(15, 85) as f32) / 100.0
        } else {
            0.5
        };
        let main_top = if is_multiline {
            top_reserve + content_h * anchor_frac - block_h * 0.5
        } else {
            top_reserve + (content_h - block_h) * 0.5
        };
        let sub_top = main_top + main_h - (if is_taskbar { 1.5 * scale } else { 1.0 * scale });

        let layout_info = self.get_or_build_main_layout(
            &main_text,
            &fam,
            base_font,
            weight,
            avail_w,
            main_h * if wrap_enabled { 2.4 } else { 1.1 },
            wrap_enabled,
        );

        // Compute transition curve (spring or eased)
        let trans_raw = (self.transition_at.elapsed().as_secs_f32()
            / (scroll_dur as f32 / 1000.0))
            .clamp(0.0, 1.0);
        let trans_t = ease_value(trans_raw, &self.config.scroll_easing);
        let spring_offset_y = if self.config.scroll_easing == "spring" {
            self.line_spring.value * (base_font * 0.85)
        } else {
            (1.0 - trans_t) * (base_font * 0.72)
        };

        // Determine horizontal text alignment
        let eff_align = if self.config.text_align != "auto" {
            self.config.text_align.as_str()
        } else if show_art || mode == "dock-left" {
            "left"
        } else if mode == "dock-right" {
            "right"
        } else if is_taskbar {
            match self.config.taskbar_align.as_str() {
                "right" => "right",
                "center" => "center",
                _ => "left",
            }
        } else {
            "center"
        };

        // Precompute origin_x, sweep_px & active syllable metrics
        let (origin_x, sweep_px, active_span_opt) =
            if let Some((ref layout, text_w, _, _)) = layout_info {
                let sw_px = Self::measure_sweep_px(layout, text_w, frac_prog, u16_prog);
                let target_scroll = if text_w > avail_w && !wrap_enabled {
                    let max_scroll = (text_w - avail_w).max(0.0);
                    (sw_px - avail_w * 0.42).clamp(0.0, max_scroll)
                } else {
                    0.0
                };
                self.scroll_spring.set_target(target_scroll);
                let _ = self.scroll_spring.step(dt_sec, 320);

                let ox = if text_w <= avail_w {
                    match eff_align {
                        "right" => w as f32 - pad_right - text_w,
                        "center" => pad_left + (avail_w - text_w) * 0.5,
                        _ => pad_left,
                    }
                } else {
                    pad_left - self.scroll_spring.value
                };
                let span = active_syl.as_ref().and_then(|s| {
                    Self::measure_u16_span(layout, s.u16_start, s.u16_len, text_w)
                        .map(|(x0, x1)| (x0, x1, s.progress, s.duration_ms))
                });
                (ox, sw_px, span)
            } else {
                (pad_left, 0.0, None)
            };

        let origin_y = main_top + spring_offset_y;

        // Check whether Gaussian glow / shadow pass is needed this frame
        let need_shadow_pass = gap_info.is_none() && self.config.shadow_effect && layout_info.is_some();
        let glow_long_ms = self.config.glow_long_syllable_ms.clamp(200, 3000) as u64;
        let glow_trigger = if !self.config.glow_effect || gap_info.is_some() || layout_info.is_none() {
            false
        } else if self.config.glow_scope == "all" {
            true
        } else {
            active_span_opt
                .map(|(_, _, p, dur)| dur >= glow_long_ms && p > 0.02 && p < 0.98)
                .unwrap_or(false)
        };

        let need_fx_buf = need_shadow_pass || glow_trigger;
        if need_fx_buf {
            let _ = self.fx_canvas.ensure_size(w, h);
        }

        let Some(ref res) = self.res else { return };

        unsafe {
            let bind_rect = RECT {
                left: 0,
                top: 0,
                right: w,
                bottom: h,
            };
            let full_rect = D2D_RECT_F {
                left: 0.0,
                top: 0.0,
                right: w as f32,
                bottom: h as f32,
            };
            let bm_props = D2D1_BITMAP_PROPERTIES {
                pixelFormat: D2D1_PIXEL_FORMAT {
                    format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED,
                },
                dpiX: 96.0,
                dpiY: 96.0,
            };

            // ═══════════════════════════════════════════════════════════
            // PRE-PASS: Compute offscreen Gaussian blur bitmaps on fx_canvas
            //           (main canvas is NEVER bound twice!)
            // ═══════════════════════════════════════════════════════════
            let mut shadow_bm: Option<ID2D1Bitmap> = None;
            let mut glow_bm: Option<(ID2D1Bitmap, f32)> = None;

            if need_shadow_pass {
                if let Some((ref layout, _, _, _)) = layout_info {
                    if res.dc_target.BindDC(self.fx_canvas.mem_dc, &bind_rect).is_ok() {
                        res.rt.BeginDraw();
                        res.rt.SetTransform(&IDENTITY_MATRIX);
                        res.rt.Clear(Some(&D2D1_COLOR_F {
                            r: 0.0,
                            g: 0.0,
                            b: 0.0,
                            a: 0.0,
                        }));
                        let clip_main = D2D_RECT_F {
                            left: pad_left,
                            top: top_reserve,
                            right: w as f32 - pad_right,
                            bottom: (h as f32).min(main_top + main_h + 12.0 * scale),
                        };
                        res.rt.PushAxisAlignedClip(&clip_main, D2D1_ANTIALIAS_MODE_PER_PRIMITIVE);
                        let sh_c = D2D1_COLOR_F {
                            r: 0.0,
                            g: 0.0,
                            b: 0.0,
                            a: 0.72 * trans_t.min(1.0),
                        };
                        if let Ok(sh_br) = res.rt.CreateSolidColorBrush(&sh_c, None) {
                            let y_off = (self.config.shadow_amount as f32 * 0.25) * scale;
                            res.rt.DrawTextLayout(
                                D2D_POINT_2F {
                                    x: origin_x,
                                    y: origin_y + y_off,
                                },
                                layout,
                                &sh_br,
                                D2D1_DRAW_TEXT_OPTIONS_CLIP,
                            );
                        }
                        res.rt.PopAxisAlignedClip();
                        let _ = res.rt.EndDraw(None, None);

                        let r = (self.config.shadow_amount.clamp(2, 16) as f32 * 0.55 * scale)
                            .round()
                            .max(1.0) as usize;
                        blur_premul_bgra(
                            self.fx_canvas.as_bytes_mut(),
                            &mut self.blur_scratch,
                            w as usize,
                            h as usize,
                            r,
                        );
                        if let Ok(bm) = res.rt.CreateBitmap(
                            D2D_SIZE_U {
                                width: w as u32,
                                height: h as u32,
                            },
                            Some(self.fx_canvas.as_bytes().as_ptr() as *const c_void),
                            (w as u32) * 4,
                            &bm_props,
                        ) {
                            shadow_bm = Some(bm);
                        }
                    }
                }
            }

            if glow_trigger {
                if let Some((ref layout, _, _, _)) = layout_info {
                    if res.dc_target.BindDC(self.fx_canvas.mem_dc, &bind_rect).is_ok() {
                        res.rt.BeginDraw();
                        res.rt.SetTransform(&IDENTITY_MATRIX);
                        res.rt.Clear(Some(&D2D1_COLOR_F {
                            r: 0.0,
                            g: 0.0,
                            b: 0.0,
                            a: 0.0,
                        }));
                        let glow_clip = if self.config.glow_scope == "all" {
                            D2D_RECT_F {
                                left: pad_left,
                                top: top_reserve,
                                right: (origin_x + sweep_px).clamp(pad_left, w as f32 - pad_right),
                                bottom: (h as f32).min(main_top + main_h + 12.0 * scale),
                            }
                        } else if let Some((x0, x1, _, _)) = active_span_opt {
                            D2D_RECT_F {
                                left: (origin_x + x0 - 2.0).max(pad_left),
                                top: top_reserve,
                                right: (origin_x + x1 + 2.0).min(w as f32 - pad_right),
                                bottom: (h as f32).min(main_top + main_h + 12.0 * scale),
                            }
                        } else {
                            D2D_RECT_F::default()
                        };

                        if glow_clip.right > glow_clip.left {
                            res.rt.PushAxisAlignedClip(
                                &glow_clip,
                                D2D1_ANTIALIAS_MODE_PER_PRIMITIVE,
                            );
                            let gc = Self::scale_alpha(played_col, trans_t.min(1.0));
                            if let Ok(gb) = res.rt.CreateSolidColorBrush(&gc, None) {
                                res.rt.DrawTextLayout(
                                    D2D_POINT_2F {
                                        x: origin_x,
                                        y: origin_y,
                                    },
                                    layout,
                                    &gb,
                                    D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                );
                            }
                            res.rt.PopAxisAlignedClip();
                        }
                        let _ = res.rt.EndDraw(None, None);

                        let glow_strength = if let Some((_, _, p, _)) = active_span_opt {
                            if self.config.glow_scope == "all" {
                                0.58
                            } else {
                                (p * std::f32::consts::PI).sin().clamp(0.0, 1.0) * 0.78
                            }
                        } else {
                            0.55
                        };
                        let r = (self.config.glow_amount.clamp(2, 20) as f32 * 0.60 * scale)
                            .round()
                            .max(2.0) as usize;
                        blur_premul_bgra(
                            self.fx_canvas.as_bytes_mut(),
                            &mut self.blur_scratch,
                            w as usize,
                            h as usize,
                            r,
                        );
                        if let Ok(bm) = res.rt.CreateBitmap(
                            D2D_SIZE_U {
                                width: w as u32,
                                height: h as u32,
                            },
                            Some(self.fx_canvas.as_bytes().as_ptr() as *const c_void),
                            (w as u32) * 4,
                            &bm_props,
                        ) {
                            glow_bm = Some((bm, glow_strength));
                        }
                    }
                }
            }

            // ═══════════════════════════════════════════════════════════
            // SINGLE MAIN PASS: BindDC once -> Clear -> All Layers -> EndDraw
            // ═══════════════════════════════════════════════════════════
            if res.dc_target.BindDC(self.canvas.mem_dc, &bind_rect).is_err() {
                return;
            }
            res.rt.BeginDraw();
            res.rt.SetTransform(&IDENTITY_MATRIX);
            res.rt.Clear(Some(&D2D1_COLOR_F {
                r: 0.0,
                g: 0.0,
                b: 0.0,
                a: 0.0,
            }));

            self.draw_background_layers(
                &res.rt,
                w as f32,
                h as f32,
                scale,
                t_sec,
                is_taskbar,
                is_floating,
                is_wallpaper,
                played_col,
            );

            // Hover mini-controls for floating / taskbar / dock-top / dock-bottom
            if !btn_rects.is_empty() {
                if let Some(icon_fmt) = Self::create_text_format(
                    &res.dwrite_factory,
                    "Segoe UI Symbol",
                    11.5 * scale,
                    600,
                    DWRITE_TEXT_ALIGNMENT_CENTER,
                    false,
                ) {
                    for &(btn, r) in &btn_rects {
                        let is_hot = self.hovered_btn == Some(btn);
                        if is_hot {
                            let hot_col = if self.env_is_light && !is_floating {
                                D2D1_COLOR_F { r: 0.0, g: 0.0, b: 0.0, a: 0.14 }
                            } else {
                                D2D1_COLOR_F { r: 1.0, g: 1.0, b: 1.0, a: 0.22 }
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
                        let col = if self.env_is_light && !is_floating {
                            D2D1_COLOR_F {
                                r: 0.08,
                                g: 0.08,
                                b: 0.11,
                                a: if is_hot { 1.0 } else { 0.85 },
                            }
                        } else {
                            D2D1_COLOR_F {
                                r: 1.0,
                                g: 1.0,
                                b: 1.0,
                                a: if is_hot { 1.0 } else { 0.88 },
                            }
                        };
                        if let Ok(tb) = res.rt.CreateSolidColorBrush(&col, None) {
                            res.rt.DrawText(
                                &gw,
                                &icon_fmt,
                                &r,
                                &tb,
                                D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                DWRITE_MEASURING_MODE_NATURAL,
                            );
                        }
                    }
                }
            }

            // Rounded album art cover on left
            if show_art {
                if let Some(ref bm) = self.cover_bitmap {
                    let art_y = top_reserve + (content_h - art_size) * 0.5;
                    let art_rect = D2D_RECT_F {
                        left: base_pad,
                        top: art_y,
                        right: base_pad + art_size,
                        bottom: art_y + art_size,
                    };
                    let r_px = (art_size * (self.config.album_art_radius.clamp(0, 50) as f32)
                        / 100.0)
                        .max(2.0 * scale);
                    if self.config.album_art_shadow {
                        let sh_col = D2D1_COLOR_F {
                            r: 0.0,
                            g: 0.0,
                            b: 0.0,
                            a: 0.28,
                        };
                        if let Ok(sb) = res.rt.CreateSolidColorBrush(&sh_col, None) {
                            let sh_rr = D2D1_ROUNDED_RECT {
                                rect: D2D_RECT_F {
                                    left: art_rect.left,
                                    top: art_rect.top + 1.5 * scale,
                                    right: art_rect.right,
                                    bottom: art_rect.bottom + 1.5 * scale,
                                },
                                radiusX: r_px,
                                radiusY: r_px,
                            };
                            res.rt.FillRoundedRectangle(&sh_rr, &sb);
                        }
                    }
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
                            radiusX: r_px,
                            radiusY: r_px,
                        };
                        res.rt.DrawRoundedRectangle(&rr, &rim_br, 0.8 * scale, None);
                    }
                }
            }

            // Multi-line spatial context lines (dock-left / dock-right / wallpaper)
            if is_multiline {
                if let Some(cur_i) = self.active_line_idx {
                    let step_h = (base_font * (1.28 + self.config.line_spacing.clamp(0.15, 1.2)))
                        .max(24.0 * scale);
                    let align_ctx = match eff_align {
                        "right" => DWRITE_TEXT_ALIGNMENT_TRAILING,
                        "center" => DWRITE_TEXT_ALIGNMENT_CENTER,
                        _ => DWRITE_TEXT_ALIGNMENT_LEADING,
                    };
                    for delta in [-3i32, -2, -1, 1, 2, 3] {
                        let target_i = cur_i as i32 + delta;
                        if target_i < 0 || target_i >= self.timeline.lines.len() as i32 {
                            continue;
                        }
                        let ctx_line = &self.timeline.lines[target_i as usize];
                        let dist = delta.abs() as f32;
                        let fade = if self.config.fade_inactive_lines {
                            (0.50 - dist * 0.12).clamp(0.12, 0.45)
                        } else {
                            0.45
                        };
                        let f_sz = (base_font * (0.90 - dist * 0.04)).max(11.0 * scale);
                        let y_base = if delta < 0 {
                            main_top + spring_offset_y + (delta as f32) * step_h
                        } else {
                            main_top
                                + spring_offset_y
                                + main_h
                                + sub_h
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
                            false,
                        ) {
                            let wtxt: Vec<u16> = ctx_line.text.encode_utf16().collect();
                            let r_ctx = D2D_RECT_F {
                                left: pad_left,
                                top: y_base,
                                right: w as f32 - pad_right,
                                bottom: y_base + step_h,
                            };
                            let col_ctx = Self::scale_alpha(unplayed_col, fade / unplayed_col.a.max(0.1));
                            if let Ok(br) = res.rt.CreateSolidColorBrush(&col_ctx, None) {
                                res.rt.DrawText(
                                    &wtxt,
                                    &fmt_ctx,
                                    &r_ctx,
                                    &br,
                                    D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                    DWRITE_MEASURING_MODE_NATURAL,
                                );
                            }
                        }
                    }
                }
            }

            // Outgoing line smooth upward fade-out during transition
            if trans_raw < 0.95 && !self.prev_text.is_empty() && gap_info.is_none() {
                let out_alpha = (1.0 - smoothstep(trans_raw)) * 0.55;
                let out_y = main_top - (base_font * 0.65 * smoothstep(trans_raw));
                let out_align = match eff_align {
                    "right" => DWRITE_TEXT_ALIGNMENT_TRAILING,
                    "center" => DWRITE_TEXT_ALIGNMENT_CENTER,
                    _ => DWRITE_TEXT_ALIGNMENT_LEADING,
                };
                if let Some(fmt_out) = Self::create_text_format(
                    &res.dwrite_factory,
                    &fam,
                    base_font,
                    weight,
                    out_align,
                    false,
                ) {
                    let wide_prev: Vec<u16> = self.prev_text.encode_utf16().collect();
                    let out_rect = D2D_RECT_F {
                        left: pad_left,
                        top: out_y,
                        right: w as f32 - pad_right,
                        bottom: out_y + main_h,
                    };
                    let out_col = Self::scale_alpha(played_col, out_alpha);
                    if let Ok(br) = res.rt.CreateSolidColorBrush(&out_col, None) {
                        res.rt.DrawText(
                            &wide_prev,
                            &fmt_out,
                            &out_rect,
                            &br,
                            D2D1_DRAW_TEXT_OPTIONS_CLIP,
                            DWRITE_MEASURING_MODE_NATURAL,
                        );
                    }
                }
            }

            // Composite pre-blurred Gaussian shadow & glow bitmaps directly inside single D2D pass
            if let Some(ref sbm) = shadow_bm {
                res.rt.DrawBitmap(
                    sbm,
                    Some(&full_rect),
                    0.85,
                    D2D1_BITMAP_INTERPOLATION_MODE_LINEAR,
                    None,
                );
            }
            if let Some((ref gbm, g_alpha)) = glow_bm {
                res.rt.DrawBitmap(
                    gbm,
                    Some(&full_rect),
                    g_alpha,
                    D2D1_BITMAP_INTERPOLATION_MODE_LINEAR,
                    None,
                );
            }

            // Foreground Lyrics (3-Stage Feathered Linear Gradient + Float/Scale + Gap Dots + Sub Line)
            if let Some(ref gap) = gap_info {
                    let dot_cx = match eff_align {
                        "right" => w as f32 - pad_right - 28.0 * scale,
                        "center" => pad_left + avail_w * 0.5,
                        _ => pad_left + 26.0 * scale,
                    };
                    let dot_cy = top_reserve + content_h * 0.5;
                    Self::draw_gap_dots(
                        &res.rt,
                        gap,
                        now_ms,
                        dot_cx,
                        dot_cy,
                        main_h,
                        played_col,
                        scale,
                    );
                } else if let Some((ref layout, text_w, _, char_count)) = layout_info {
                    let clip_all = D2D_RECT_F {
                        left: pad_left,
                        top: top_reserve,
                        right: w as f32 - pad_right,
                        bottom: (h as f32).min(main_top + main_h + 12.0 * scale),
                    };
                    res.rt.PushAxisAlignedClip(&clip_all, D2D1_ANTIALIAS_MODE_PER_PRIMITIVE);

                    // Optional clean stroke outline
                    if self.config.stroke_width > 0.1 {
                        let (sr, sg, sb) =
                            parse_hex_rgb(&self.config.stroke_color, (0.0, 0.0, 0.0));
                        let st_c = D2D1_COLOR_F {
                            r: sr,
                            g: sg,
                            b: sb,
                            a: 0.72 * trans_t.min(1.0),
                        };
                        if let Ok(st_br) = res.rt.CreateSolidColorBrush(&st_c, None) {
                            let d = self.config.stroke_width.clamp(0.4, 3.0) * 0.65 * scale;
                            for (dx, dy) in [
                                (-d, 0.0),
                                (d, 0.0),
                                (0.0, -d),
                                (0.0, d),
                                (-d * 0.7, -d * 0.7),
                                (d * 0.7, d * 0.7),
                            ] {
                                res.rt.DrawTextLayout(
                                    D2D_POINT_2F {
                                        x: origin_x + dx,
                                        y: origin_y + dy,
                                    },
                                    layout,
                                    &st_br,
                                    D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                );
                            }
                        }
                    }

                    // Build BetterLyrics 3-stage feathered linear gradient brush:
                    // [0 .. progress] = played 100%, [progress .. progress + fade] = smooth fade, [.. 1] = unplayed 35%
                    let played_c = Self::scale_alpha(played_col, trans_t.min(1.0));
                    let unplayed_c = Self::scale_alpha(unplayed_col, trans_t.min(1.0));
                    let text_brush: Option<ID2D1Brush> = if !wbw_on || text_w <= 1.0 {
                        let c = if frac_prog >= 0.5 { played_c } else { unplayed_c };
                        res.rt
                            .CreateSolidColorBrush(&c, None)
                            .ok()
                            .and_then(|b| b.cast().ok())
                    } else {
                        let p = (sweep_px / text_w.max(1.0)).clamp(0.0, 1.0);
                        let fade_w = (0.5 / (char_count as f32)).clamp(0.025, 0.14);
                        let p_fade_end = (p + fade_w).min(1.0);
                        let stops = [
                            D2D1_GRADIENT_STOP {
                                position: 0.0,
                                color: played_c,
                            },
                            D2D1_GRADIENT_STOP {
                                position: p,
                                color: played_c,
                            },
                            D2D1_GRADIENT_STOP {
                                position: p_fade_end,
                                color: unplayed_c,
                            },
                            D2D1_GRADIENT_STOP {
                                position: 1.0,
                                color: unplayed_c,
                            },
                        ];
                        res.rt
                            .CreateGradientStopCollection(
                                &stops,
                                D2D1_GAMMA_2_2,
                                D2D1_EXTEND_MODE_CLAMP,
                            )
                            .ok()
                            .and_then(|sc| {
                                let props = D2D1_LINEAR_GRADIENT_BRUSH_PROPERTIES {
                                    startPoint: D2D_POINT_2F {
                                        x: origin_x,
                                        y: origin_y,
                                    },
                                    endPoint: D2D_POINT_2F {
                                        x: origin_x + text_w,
                                        y: origin_y,
                                    },
                                };
                                res.rt
                                    .CreateLinearGradientBrush(&props, None, &sc)
                                    .ok()
                                    .and_then(|b| b.cast().ok())
                            })
                    };

                    if let Some(ref br) = text_brush {
                        // Check if active syllable has float or scale animation
                        let syl_anim = active_span_opt.and_then(|(x0, x1, p, dur)| {
                            let wave = (p * std::f32::consts::PI).sin().clamp(0.0, 1.0);
                            let dy = if self.config.float_animation {
                                let amp = (self.config.float_amount.clamp(1, 14) as f32)
                                    * if is_taskbar { 0.45 } else { 0.85 }
                                    * scale;
                                -wave * amp
                            } else {
                                0.0
                            };
                            let sc = if self.config.scale_effect && dur >= glow_long_ms {
                                let extra =
                                    ((self.config.scale_amount.clamp(100, 130) - 100) as f32)
                                        / 100.0;
                                1.0 + wave * extra * if is_taskbar { 0.55 } else { 1.0 }
                            } else {
                                1.0
                            };
                            if dy.abs() > 0.15 || (sc - 1.0).abs() > 0.005 {
                                Some((x0, x1, dy, sc))
                            } else {
                                None
                            }
                        });

                        if let Some((sx0, sx1, dy, sc)) = syl_anim {
                            let gx0 = (origin_x + sx0).clamp(pad_left, w as f32 - pad_right);
                            let gx1 = (origin_x + sx1).clamp(gx0, w as f32 - pad_right);
                            // Left segment before active syllable
                            if gx0 > pad_left {
                                res.rt.PushAxisAlignedClip(
                                    &D2D_RECT_F {
                                        left: pad_left,
                                        top: clip_all.top,
                                        right: gx0,
                                        bottom: clip_all.bottom,
                                    },
                                    D2D1_ANTIALIAS_MODE_PER_PRIMITIVE,
                                );
                                res.rt.DrawTextLayout(
                                    D2D_POINT_2F { x: origin_x, y: origin_y },
                                    layout,
                                    br,
                                    D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                );
                                res.rt.PopAxisAlignedClip();
                            }
                            // Right segment after active syllable
                            if gx1 < w as f32 - pad_right {
                                res.rt.PushAxisAlignedClip(
                                    &D2D_RECT_F {
                                        left: gx1,
                                        top: clip_all.top,
                                        right: w as f32 - pad_right,
                                        bottom: clip_all.bottom,
                                    },
                                    D2D1_ANTIALIAS_MODE_PER_PRIMITIVE,
                                );
                                res.rt.DrawTextLayout(
                                    D2D_POINT_2F { x: origin_x, y: origin_y },
                                    layout,
                                    br,
                                    D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                );
                                res.rt.PopAxisAlignedClip();
                            }
                            // Active syllable with smooth float + scale transform around its center
                            if gx1 > gx0 {
                                let cx = (gx0 + gx1) * 0.5;
                                let cy = origin_y + main_h * 0.5;
                                res.rt.SetTransform(&matrix_scale_translate(cx, cy, sc, 0.0, dy));
                                res.rt.PushAxisAlignedClip(
                                    &D2D_RECT_F {
                                        left: gx0 - 1.0,
                                        top: clip_all.top - 10.0,
                                        right: gx1 + 1.0,
                                        bottom: clip_all.bottom + 10.0,
                                    },
                                    D2D1_ANTIALIAS_MODE_PER_PRIMITIVE,
                                );
                                res.rt.DrawTextLayout(
                                    D2D_POINT_2F { x: origin_x, y: origin_y },
                                    layout,
                                    br,
                                    D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                );
                                res.rt.PopAxisAlignedClip();
                                res.rt.SetTransform(&IDENTITY_MATRIX);
                            }
                        } else {
                            res.rt.DrawTextLayout(
                                D2D_POINT_2F { x: origin_x, y: origin_y },
                                layout,
                                br,
                                D2D1_DRAW_TEXT_OPTIONS_CLIP,
                            );
                        }
                    }

                    res.rt.PopAxisAlignedClip();
                }

                // Sub line (translation / roman / next line)
                if has_sub {
                    let sub_align = match eff_align {
                        "right" => DWRITE_TEXT_ALIGNMENT_TRAILING,
                        "center" => DWRITE_TEXT_ALIGNMENT_CENTER,
                        _ => DWRITE_TEXT_ALIGNMENT_LEADING,
                    };
                    if let Some(fmt_sub) = Self::create_text_format(
                        &res.dwrite_factory,
                        &fam,
                        sub_font,
                        400,
                        sub_align,
                        false,
                    ) {
                        let wide_sub: Vec<u16> = sub_text.encode_utf16().collect();
                        let sy = sub_top + spring_offset_y * 0.72;
                        let sub_rect = D2D_RECT_F {
                            left: pad_left,
                            top: sy,
                            right: w as f32 - pad_right,
                            bottom: sy + sub_h,
                        };
                        let sc = Self::scale_alpha(sub_col, trans_t.min(1.0));
                        if let Ok(sub_br) = res.rt.CreateSolidColorBrush(&sc, None) {
                            res.rt.DrawText(
                                &wide_sub,
                                &fmt_sub,
                                &sub_rect,
                                &sub_br,
                                D2D1_DRAW_TEXT_OPTIONS_CLIP,
                                DWRITE_MEASURING_MODE_NATURAL,
                            );
                        }
                    }
                }

            let _ = res.rt.EndDraw(None, None);

            // ═══════════════════════════════════════════════════════════
            // PASS 4: Edge Feathering + UpdateLayeredWindow commit
            // ═══════════════════════════════════════════════════════════
            if self.config.edge_feathering_enabled {
                let fl = if show_art {
                    0
                } else {
                    (self.config.edge_feathering_left.max(0) as f32 * scale) as usize
                };
                let ft = (self.config.edge_feathering_top.max(0) as f32 * scale) as usize;
                let fr = (self.config.edge_feathering_right.max(0) as f32 * scale) as usize;
                let fb = (self.config.edge_feathering_bottom.max(0) as f32 * scale) as usize;
                apply_edge_feathering(
                    self.canvas.as_bytes_mut(),
                    w as usize,
                    h as usize,
                    fl,
                    ft,
                    fr,
                    fb,
                );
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

            let keep_live_pos =
                self.is_dragging || self.config.mode == "floating" || self.attached_to_taskbar;
            let _ = UpdateLayeredWindow(
                self.hwnd,
                screen_dc,
                if keep_live_pos { None } else { Some(&dst_pt) },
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

}
