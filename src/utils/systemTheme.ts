import {
  createDarkTheme,
  createLightTheme,
  type BrandVariants,
  type Theme,
} from '@fluentui/react-components';
import type { FlowPalette, SystemThemeColors } from '../services/api';

function clampByte(n: number) {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function parseHex(hex: string): [number, number, number] {
  const clean = (hex || '#3A587A').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  return [
    parseInt(full.slice(0, 2), 16) || 58,
    parseInt(full.slice(2, 4), 16) || 88,
    parseInt(full.slice(4, 6), 16) || 122,
  ];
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
  fallbackSystem: SystemThemeColors | null
): string {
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
    // Softly desaturate Windows accent so idle UI stays calm & refined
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
  return buildFluentThemeFromHex(resolveSoftAccent(null, darkMode, colors), darkMode);
}

export function applySystemAccentCss(colors: SystemThemeColors, darkMode: boolean) {
  applyCoverAccentCss(null, darkMode, colors);
}

export function applyCoverAccentCss(
  palette: FlowPalette | null,
  darkMode: boolean,
  fallbackSystem: SystemThemeColors | null
) {
  const root = document.documentElement;
  const activeAccent = resolveSoftAccent(palette, darkMode, fallbackSystem);
  const accentLight = mixHex(activeAccent, '#FFFFFF', darkMode ? 0.18 : 0.25);

  root.style.setProperty('--win-accent', activeAccent);
  root.style.setProperty('--win-accent-light', accentLight);
  root.style.setProperty('--win-logo-color', activeAccent);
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
