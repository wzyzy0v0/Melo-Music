use serde::{Deserialize, Serialize};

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

/// Complete 1:1 native lyrics window & renderer configuration.
/// Every field carries a safe default via `#[serde(default)]` for seamless upgrades.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DesktopLyricsConfig {
    // ── Window ─────────────────────────────────────────────────────────────
    pub enabled: bool,
    /// "taskbar" | "floating" | "dock-top" | "dock-bottom" | "dock-left" | "dock-right" | "wallpaper"
    pub mode: String,
    /// "auto" | "left" | "center" | "right"
    pub taskbar_align: String,
    pub taskbar_offset_x: i32,
    pub taskbar_width: i32,
    pub dock_height: i32,
    pub always_on_top: bool,
    pub locked: bool,
    pub show_hover_controls: bool,
    pub adapt_to_environment: bool,
    pub auto_hide_when_paused: bool,
    pub auto_hide_delay_ms: i32,
    pub edge_feathering_enabled: bool,
    pub edge_feathering_left: i32,
    pub edge_feathering_top: i32,
    pub edge_feathering_right: i32,
    pub edge_feathering_bottom: i32,
    /// 30 | 60 | 120
    pub fps: u32,
    pub global_hotkeys: bool,
    pub floating_x: Option<i32>,
    pub floating_y: Option<i32>,

    // ── Layout ─────────────────────────────────────────────────────────────
    pub show_album_art: bool,
    /// Corner radius percentage of album art (0..50)
    pub album_art_radius: i32,
    pub album_art_shadow: bool,
    /// "auto" | "translation" | "roman" | "next" | "none"
    pub sub_line_mode: String,
    /// "auto" | "left" | "center" | "right"
    pub text_align: String,
    pub auto_wrap: bool,
    pub line_spacing: f32,
    /// Vertical anchor percentage for active line in multi-line modes (15..85)
    pub playing_line_anchor: i32,

    // ── Lyrics Style ───────────────────────────────────────────────────────
    pub font_family: String,
    pub font_size: f32,
    pub sub_font_size: f32,
    /// 300 | 400 | 500 | 600 | 700
    pub font_weight: u16,
    /// 10..100
    pub played_opacity: i32,
    /// 10..100
    pub unplayed_opacity: i32,
    /// 10..100
    pub sub_opacity: i32,
    /// "adaptive-gray" | "accent" | "chameleon" | "white" | "dark" | "custom"
    pub color_mode: String,
    pub custom_played_color: String,
    pub custom_unplayed_color: String,
    /// 0.0..3.0
    pub stroke_width: f32,
    pub stroke_color: String,

    // ── Lyrics Effect ──────────────────────────────────────────────────────
    /// "auto" | "always" | "never"
    pub word_by_word_mode: String,
    pub blur_inactive_lines: bool,
    pub fade_inactive_lines: bool,
    pub glow_effect: bool,
    /// "long-syllable" | "all"
    pub glow_scope: String,
    pub glow_long_syllable_ms: i32,
    /// 2..20
    pub glow_amount: i32,
    pub shadow_effect: bool,
    /// 2..16
    pub shadow_amount: i32,
    pub scale_effect: bool,
    /// 100..130 (%)
    pub scale_amount: i32,
    pub float_animation: bool,
    /// 2..14 (px)
    pub float_amount: i32,
    /// "spring" | "sine" | "cubic"
    pub scroll_easing: String,
    /// 200..900 (ms)
    pub scroll_duration_ms: i32,
    pub gap_dots_enabled: bool,
    pub gap_dots_min_ms: i32,

    // ── Background Layers ──────────────────────────────────────────────────
    pub bg_pure_enabled: bool,
    /// 0..90 (%)
    pub bg_pure_opacity: i32,
    pub bg_pure_color: String,
    pub bg_cover_enabled: bool,
    /// 0..100 (%)
    pub bg_cover_opacity: i32,
    /// 2..24
    pub bg_cover_blur: i32,
    pub bg_fluid_enabled: bool,
    /// 0..100 (%)
    pub bg_fluid_opacity: i32,
    /// 20..200 (%)
    pub bg_fluid_speed: i32,
    pub bg_spectrum_enabled: bool,
    /// "bar" | "curve"
    pub bg_spectrum_style: String,
    /// 10..100 (%)
    pub bg_spectrum_opacity: i32,
    /// "none" | "snow" | "rain" | "fog"
    pub bg_ambient: String,

    // ── Timing ─────────────────────────────────────────────────────────────
    pub lyric_offset_ms: i32,

    // ── Legacy compatibility aliases (ignored when new fields are used) ────
    pub karaoke_sweep: bool,
    pub text_stroke: bool,
    pub line_transition: bool,
    pub bg_opacity: f32,
}

impl Default for DesktopLyricsConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            mode: "taskbar".to_string(),
            taskbar_align: "auto".to_string(),
            taskbar_offset_x: 0,
            taskbar_width: 420,
            dock_height: 54,
            always_on_top: true,
            locked: false,
            show_hover_controls: true,
            adapt_to_environment: true,
            auto_hide_when_paused: false,
            auto_hide_delay_ms: 250,
            edge_feathering_enabled: true,
            edge_feathering_left: 14,
            edge_feathering_top: 0,
            edge_feathering_right: 18,
            edge_feathering_bottom: 0,
            fps: 60,
            global_hotkeys: true,
            floating_x: None,
            floating_y: None,

            show_album_art: true,
            album_art_radius: 18,
            album_art_shadow: true,
            sub_line_mode: "auto".to_string(),
            text_align: "auto".to_string(),
            auto_wrap: false,
            line_spacing: 0.45,
            playing_line_anchor: 50,

            font_family: "Microsoft YaHei UI".to_string(),
            font_size: 14.0,
            sub_font_size: 11.0,
            font_weight: 600,
            played_opacity: 100,
            unplayed_opacity: 35,
            sub_opacity: 65,
            color_mode: "adaptive-gray".to_string(),
            custom_played_color: "#FFFFFF".to_string(),
            custom_unplayed_color: "#FFFFFF".to_string(),
            stroke_width: 0.0,
            stroke_color: "#000000".to_string(),

            word_by_word_mode: "auto".to_string(),
            blur_inactive_lines: true,
            fade_inactive_lines: true,
            glow_effect: true,
            glow_scope: "long-syllable".to_string(),
            glow_long_syllable_ms: 700,
            glow_amount: 7,
            shadow_effect: false,
            shadow_amount: 6,
            scale_effect: true,
            scale_amount: 112,
            float_animation: true,
            float_amount: 4,
            scroll_easing: "spring".to_string(),
            scroll_duration_ms: 480,
            gap_dots_enabled: true,
            gap_dots_min_ms: 6000,

            bg_pure_enabled: false,
            bg_pure_opacity: 42,
            bg_pure_color: "#14141A".to_string(),
            bg_cover_enabled: false,
            bg_cover_opacity: 55,
            bg_cover_blur: 14,
            bg_fluid_enabled: false,
            bg_fluid_opacity: 65,
            bg_fluid_speed: 100,
            bg_spectrum_enabled: false,
            bg_spectrum_style: "bar".to_string(),
            bg_spectrum_opacity: 55,
            bg_ambient: "none".to_string(),

            lyric_offset_ms: 0,

            karaoke_sweep: true,
            text_stroke: false,
            line_transition: true,
            bg_opacity: 0.42,
        }
    }
}

impl DesktopLyricsConfig {
    /// Tolerant JSON deserializer: merges incoming fields onto defaults, ignores nulls/bad types,
    /// and coerces floats to integers so legacy/partial localStorage never breaks native lyrics.
    pub fn from_json_tolerant(val: serde_json::Value) -> Self {
        let mut base = serde_json::to_value(Self::default()).unwrap_or(serde_json::json!({}));
        if let (Some(base_map), Some(in_map)) = (base.as_object_mut(), val.as_object()) {
            for (k, v) in in_map {
                let Some(def_v) = base_map.get(k) else {
                    continue;
                };
                if v.is_null() {
                    // Only allow null for optional floating coordinates
                    if k == "floatingX" || k == "floatingY" {
                        base_map.insert(k.clone(), serde_json::Value::Null);
                    }
                    continue;
                }
                if def_v.is_boolean() {
                    if let Some(b) = v.as_bool() {
                        base_map.insert(k.clone(), serde_json::Value::Bool(b));
                    }
                } else if def_v.is_string() {
                    if let Some(s) = v.as_str() {
                        base_map.insert(k.clone(), serde_json::Value::String(s.to_string()));
                    }
                } else if def_v.is_i64() || def_v.is_u64() {
                    if let Some(n) = v.as_i64() {
                        base_map.insert(k.clone(), serde_json::json!(n));
                    } else if let Some(f) = v.as_f64() {
                        base_map.insert(k.clone(), serde_json::json!(f.round() as i64));
                    }
                } else if def_v.is_f64() {
                    if let Some(f) = v.as_f64() {
                        base_map.insert(k.clone(), serde_json::json!(f));
                    }
                } else if def_v.is_null() {
                    if let Some(n) = v.as_i64() {
                        base_map.insert(k.clone(), serde_json::json!(n));
                    } else if let Some(f) = v.as_f64() {
                        base_map.insert(k.clone(), serde_json::json!(f.round() as i64));
                    }
                }
            }
        }
        serde_json::from_value(base).unwrap_or_default()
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

