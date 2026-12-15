import type { FlowPalette } from '../../services/api';

export type SwitcherTab = 'quality' | 'source' | 'lyrics';
export type CoverStyle = 'card' | 'vinyl';
export type LyricAnimStyle = 'smooth' | 'bounce' | 'glow' | 'minimal';

export interface QualityOption {
  id: string;
  label: string;
  tag: string;
  desc?: string;
}

export const DEFAULT_PALETTE: FlowPalette = {
  base: '#12101C',
  orbs: ['#2E528A', '#7A2E7A', '#1E6D82', '#4D2B78'],
  accent: '#7CC4FF',
  glassTint: 'rgba(180, 215, 255, 0.16)',
};

export const FALLBACK_NETEASE_QUALITIES: QualityOption[] = [
  { id: 'standard', label: '标准', tag: '标准', desc: '128kbps' },
  { id: 'exhigh', label: '极高', tag: 'HQ', desc: '320kbps' },
  { id: 'lossless', label: '无损 FLAC', tag: 'SQ', desc: '44.1kHz' },
];

export const LX_QUALITY_META: Record<string, { label: string; tag: string }> = {
  '128k': { label: '标准 128k', tag: '标准' },
  '320k': { label: '极高 320k', tag: 'HQ' },
  flac: { label: '无损 FLAC', tag: 'SQ' },
  flac24bit: { label: 'Hi-Res 24bit', tag: 'Hi-Res' },
};

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [40, 56, 92];
  return [
    parseInt(clean.slice(0, 2), 16) || 0,
    parseInt(clean.slice(2, 4), 16) || 0,
    parseInt(clean.slice(4, 6), 16) || 0,
  ];
}
