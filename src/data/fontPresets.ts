import { invoke } from '@tauri-apps/api/core';

export type UiFontPresetId = 'modern' | 'serif' | 'custom';

export interface UiFontPreset {
  id: UiFontPresetId;
  label: string;
  sansStack: string;
  lyricStack: string;
}

export const UI_FONT_PRESETS: UiFontPreset[] = [
  {
    id: 'modern',
    label: '默认',
    sansStack:
      '"Inter Variable", "Noto Sans SC Variable", system-ui, -apple-system, sans-serif',
    lyricStack:
      '"Inter Variable", "Noto Sans SC Variable", system-ui, -apple-system, sans-serif',
  },
  {
    id: 'serif',
    label: '衬线',
    sansStack:
      '"Inter Variable", "Source Han Serif SC", "Noto Serif SC", "Songti SC", "STSong", Georgia, serif',
    lyricStack:
      '"Source Han Serif SC", "Noto Serif SC", "Songti SC", "STSong", Georgia, serif',
  },
  {
    id: 'custom',
    label: '自定义',
    sansStack: '"Inter Variable", "Noto Sans SC Variable", system-ui, sans-serif',
    lyricStack: '"Inter Variable", "Noto Sans SC Variable", system-ui, sans-serif',
  },
];

let loadedCustomPath = '';
let loadedCustomFace: FontFace | null = null;

function isFontFilePath(val: string): boolean {
  return /\.(ttf|otf|woff2|woff)$/i.test(val.trim());
}

export function getCustomFontFileName(val?: string): string {
  const s = (val || '').trim();
  if (!s) return '';
  const parts = s.split(/[\\/]/);
  return parts[parts.length - 1] || s;
}

export function resolveUiFontStacks(
  presetId: string,
  customFont?: string
): { sans: string; lyric: string } {
  if (presetId === 'custom') {
    const clean = (customFont || '').trim();
    if (clean) {
      if (isFontFilePath(clean)) {
        return {
          sans: '"MeloCustomFont", "Inter Variable", "Noto Sans SC Variable", system-ui, sans-serif',
          lyric: '"MeloCustomFont", "Inter Variable", "Noto Sans SC Variable", system-ui, sans-serif',
        };
      }
      const safeName = clean.replace(/["';{}<>]/g, '');
      return {
        sans: `"${safeName}", "Inter Variable", "Noto Sans SC Variable", system-ui, sans-serif`,
        lyric: `"${safeName}", "Inter Variable", "Noto Sans SC Variable", system-ui, sans-serif`,
      };
    }
  }
  const found = UI_FONT_PRESETS.find((p) => p.id === presetId) || UI_FONT_PRESETS[0];
  return { sans: found.sansStack, lyric: found.lyricStack };
}

function setRootFontVars(sans: string, lyric: string): void {
  const root = document.documentElement;
  root.style.setProperty('--melo-font-sans', sans);
  root.style.setProperty('--melo-font-lyric', lyric);
  root.style.setProperty('--fontFamilyBase', sans);
}

export function applyUiFontToDocument(presetId: string, customFont?: string): void {
  const trimmed = (customFont || '').trim();
  if (presetId === 'custom' && isFontFilePath(trimmed)) {
    if (loadedCustomPath === trimmed && loadedCustomFace) {
      const { sans, lyric } = resolveUiFontStacks(presetId, trimmed);
      setRootFontVars(sans, lyric);
      return;
    }
    invoke<string>('read_font_file_data_url', { path: trimmed })
      .then(async (dataUrl) => {
        const face = new FontFace('MeloCustomFont', `url("${dataUrl}")`);
        await face.load();
        if (loadedCustomFace) {
          document.fonts.delete(loadedCustomFace);
        }
        document.fonts.add(face);
        loadedCustomFace = face;
        loadedCustomPath = trimmed;
        const { sans, lyric } = resolveUiFontStacks(presetId, trimmed);
        setRootFontVars(sans, lyric);
      })
      .catch(() => {
        const fallback = UI_FONT_PRESETS[0];
        setRootFontVars(fallback.sansStack, fallback.lyricStack);
      });
    return;
  }
  const { sans, lyric } = resolveUiFontStacks(presetId, trimmed);
  setRootFontVars(sans, lyric);
}
