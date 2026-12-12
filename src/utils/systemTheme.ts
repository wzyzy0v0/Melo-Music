import {
  createDarkTheme,
  createLightTheme,
  type BrandVariants,
  type Theme,
} from '@fluentui/react-components';
import type { SystemThemeColors } from '../services/api';

function clampByte(n: number) {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function mixHex(hexA: string, hexB: string, ratio: number): string {
  const parse = (h: string) => {
    const clean = h.replace('#', '');
    return [
      parseInt(clean.slice(0, 2), 16) || 0,
      parseInt(clean.slice(2, 4), 16) || 0,
      parseInt(clean.slice(4, 6), 16) || 0,
    ];
  };
  const [r1, g1, b1] = parse(hexA);
  const [r2, g2, b2] = parse(hexB);
  const r = clampByte(r1 + (r2 - r1) * ratio);
  const g = clampByte(g1 + (g2 - g1) * ratio);
  const b = clampByte(b1 + (b2 - b1) * ratio);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b
    .toString(16)
    .padStart(2, '0')}`;
}

export function buildFluentThemeFromSystem(
  colors: SystemThemeColors,
  darkMode: boolean
): Theme {
  const brand: BrandVariants = {
    10: mixHex(colors.accentDark3, '#000000', 0.65),
    20: mixHex(colors.accentDark3, '#000000', 0.45),
    30: mixHex(colors.accentDark3, '#000000', 0.2),
    40: colors.accentDark3,
    50: colors.accentDark2,
    60: colors.accentDark1,
    70: mixHex(colors.accentDark1, colors.accent, 0.5),
    80: colors.accent,
    90: mixHex(colors.accent, colors.accentLight1, 0.5),
    100: colors.accentLight1,
    110: mixHex(colors.accentLight1, colors.accentLight2, 0.45),
    120: colors.accentLight2,
    130: mixHex(colors.accentLight2, colors.accentLight3, 0.5),
    140: colors.accentLight3,
    150: mixHex(colors.accentLight3, '#FFFFFF', 0.42),
    160: mixHex(colors.accentLight3, '#FFFFFF', 0.72),
  };

  return darkMode ? createDarkTheme(brand) : createLightTheme(brand);
}

export function applySystemAccentCss(colors: SystemThemeColors, darkMode: boolean) {
  const root = document.documentElement;
  const activeAccent = darkMode ? colors.accentLight2 : colors.accent;
  if (darkMode) {
    root.style.setProperty('--win-accent', colors.accentLight2);
    root.style.setProperty('--win-accent-light', colors.accentLight3);
    root.style.setProperty('--win-logo-color', colors.accentLight2);
  } else {
    root.style.setProperty('--win-accent', colors.accentDark1);
    root.style.setProperty('--win-accent-light', colors.accentLight1);
    root.style.setProperty('--win-logo-color', colors.accent);
  }
  try {
    localStorage.setItem('melo_accent_cache', activeAccent);
  } catch {}
}
