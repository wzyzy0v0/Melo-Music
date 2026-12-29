import {
  createDarkTheme,
  createLightTheme,
  type BrandVariants,
  type Theme,
} from '@fluentui/react-components';
import type { FlowPalette, SystemThemeColors } from '../services/api';
import type { AccentColorMode } from '../types/music';

function clampByte(n: number) {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function normalizeHex(hex: string, fallback = '#0067C0'): string {
  const clean = String(hex || '').trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(clean)) return `#${clean.toUpperCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return `#${clean
      .split('')
      .map((c) => c + c)
      .join('')
      .toUpperCase()}`;
  }
  return fallback;
}

function parseHex(hex: string): [number, number, number] {
  const clean = normalizeHex(hex, '#3A587A').slice(1);
  return [
    parseInt(clean.slice(0, 2), 16) || 58,
    parseInt(clean.slice(2, 4), 16) || 88,
    parseInt(clean.slice(4, 6), 16) || 122,
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function mixHex(hexA: string, hexB: string, ratio: number): string {
  const [r1, g1, b1] = parseHex(hexA);
  const [r2, g2, b2] = parseHex(hexB);
  const r = clampByte(r1 + (r2 - r1) * ratio);
  const g = clampByte(g1 + (g2 - g1) * ratio);
  const b = clampByte(b1 + (b2 - b1) * ratio);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b
    .toString(16)
    .padStart(2, '0')}`;
}

export function buildFluentThemeFromHex(baseHex: string, darkMode: boolean): Theme {
  const brand: BrandVariants = {
    10: mixHex(baseHex, '#000000', 0.68),
    20: mixHex(baseHex, '#000000', 0.56),
    30: mixHex(baseHex, '#000000', 0.44),
    40: mixHex(baseHex, '#000000', 0.34),
    50: mixHex(baseHex, '#000000', 0.24),
    60: mixHex(baseHex, '#000000', 0.14),
    70: mixHex(baseHex, '#000000', 0.06),
    80: baseHex,
    90: mixHex(baseHex, '#FFFFFF', 0.14),
    100: mixHex(baseHex, '#FFFFFF', 0.26),
    110: mixHex(baseHex, '#FFFFFF', 0.38),
    120: mixHex(baseHex, '#FFFFFF', 0.5),
    130: mixHex(baseHex, '#FFFFFF', 0.62),
    140: mixHex(baseHex, '#FFFFFF', 0.72),
    150: mixHex(baseHex, '#FFFFFF', 0.82),
    160: mixHex(baseHex, '#FFFFFF', 0.9),
  };
  return darkMode ? createDarkTheme(brand) : createLightTheme(brand);
}

export function resolveSoftAccent(
  palette: FlowPalette | null,
  darkMode: boolean,
  fallbackSystem: SystemThemeColors | null,
  mode: AccentColorMode = 'cover',
  customHex = '#0067C0'
): string {
  if (mode === 'custom') {
    const clean = normalizeHex(customHex, '#0067C0');
    const lum = relativeLuminance(clean);
    if (darkMode && lum < 0.22) {
      return mixHex(clean, '#FFFFFF', Math.min(0.45, (0.28 - lum) * 1.45));
    }
    if (!darkMode && lum > 0.72) {
      return mixHex(clean, '#18181B', Math.min(0.48, (lum - 0.58) * 1.1));
    }
    return clean;
  }

  if (mode === 'system') {
    if (fallbackSystem) {
      return darkMode
        ? normalizeHex(fallbackSystem.accentLight2 || fallbackSystem.accent, '#4CC2FF')
        : normalizeHex(fallbackSystem.accentDark1 || fallbackSystem.accent, '#0067C0');
    }
    return darkMode ? '#4CC2FF' : '#0067C0';
  }

  // Default 'cover': Oklab extracted palette from current playing album cover
  if (palette) {
    if (darkMode && palette.uiAccentDark) return palette.uiAccentDark;
    if (!darkMode && palette.uiAccentLight) return palette.uiAccentLight;
    if (palette.accent) {
      return darkMode
        ? mixHex(palette.accent, '#FFFFFF', 0.12)
        : mixHex(palette.accent, '#18181B', 0.38);
    }
  }
  if (fallbackSystem) {
    return darkMode
      ? mixHex(fallbackSystem.accentLight2, '#D4D4DC', 0.42)
      : mixHex(fallbackSystem.accentDark1, '#2B303A', 0.42);
  }
  return darkMode ? '#9BB8D8' : '#3A587A';
}

export function buildFluentThemeFromSystem(
  colors: SystemThemeColors,
  darkMode: boolean
): Theme {
  return buildFluentThemeFromHex(resolveSoftAccent(null, darkMode, colors, 'system'), darkMode);
}

export function applySystemAccentCss(colors: SystemThemeColors, darkMode: boolean) {
  applyCoverAccentCss(null, darkMode, colors, 'system');
}

export function resolveLogoColor(accentHex: string, darkMode: boolean): string {
  const clean = normalizeHex(accentHex, darkMode ? '#C4D6EC' : '#3B5373');
  const lum = relativeLuminance(clean);
  if (darkMode) {
    if (lum < 0.42) {
      return mixHex(clean, '#F2F6FC', Math.min(0.82, Math.max(0.28, (0.48 - lum) * 1.45)));
    }
    return clean;
  }
  if (lum > 0.36) {
    return mixHex(clean, '#1E2634', Math.min(0.75, Math.max(0.25, (lum - 0.28) * 1.15)));
  }
  return clean;
}

export function applyCoverAccentCss(
  palette: FlowPalette | null,
  darkMode: boolean,
  fallbackSystem: SystemThemeColors | null,
  mode: AccentColorMode = 'cover',
  customHex = '#0067C0'
) {
  const root = document.documentElement;
  const activeAccent = resolveSoftAccent(palette, darkMode, fallbackSystem, mode, customHex);
  const accentLight = mixHex(activeAccent, '#FFFFFF', darkMode ? 0.18 : 0.25);
  const logoColor = resolveLogoColor(activeAccent, darkMode);

  root.style.setProperty('--win-accent', activeAccent);
  root.style.setProperty('--win-accent-light', accentLight);
  root.style.setProperty('--win-logo-color', logoColor);
  root.style.setProperty(
    '--win-accent-soft',
    `color-mix(in oklab, ${activeAccent} ${darkMode ? '16%' : '11%'}, transparent)`
  );
  root.style.setProperty(
    '--win-accent-glow',
    `color-mix(in oklab, ${activeAccent} ${darkMode ? '22%' : '14%'}, transparent)`
  );
  try {
    localStorage.setItem('melo_accent_cache', activeAccent);
  } catch {}
}
