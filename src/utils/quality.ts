export type QualityBadgeTier = 'master' | 'hires' | 'sq' | 'hq' | 'std';

export interface QualityBadge {
  label: string;
  tier: QualityBadgeTier;
}

export function resolveQualityBadge(params: {
  level?: string | null;
  format?: string | null;
  bitrateKbps?: number | null;
  sampleRateHz?: number | null;
  bitDepth?: number | null;
  lossless?: boolean;
}): QualityBadge {
  const lv = (params.level || '').toLowerCase();
  const fmt = (params.format || '').toUpperCase();
  const br = params.bitrateKbps || 0;
  const sr = params.sampleRateHz || 0;
  const bd = params.bitDepth || 0;

  if (lv === 'jymaster' || lv === 'sky' || lv === 'jyeffect') {
    return {
      label: lv === 'sky' ? '空间音频' : lv === 'jyeffect' ? '臻音' : '母带',
      tier: 'master',
    };
  }
  // Standard CD lossless FLAC is 16bit/44.1kHz (~700-1411kbps) -> SQ, NOT Hi-Res
  if (lv === 'lossless' || lv === 'flac') {
    return { label: 'SQ', tier: 'sq' };
  }
  if (
    lv === 'hires' ||
    lv === 'flac24bit' ||
    sr > 48000 ||
    bd >= 24 ||
    br >= 1650
  ) {
    return { label: 'Hi-Res', tier: 'hires' };
  }
  if (
    params.lossless ||
    ['FLAC', 'WAV', 'ALAC', 'AIFF', 'APE', 'WV'].includes(fmt) ||
    br >= 600
  ) {
    return { label: 'SQ', tier: 'sq' };
  }
  if (lv === 'exhigh' || lv === '320k' || lv === 'higher' || br >= 250) {
    return { label: 'HQ', tier: 'hq' };
  }
  return { label: '标准', tier: 'std' };
}

export function formatQualityWithKhz(
  meta: { badgeLabel: string; badgeTier: string; detailText: string } | null | undefined,
  track: { sampleRate?: number; sampleRateHz?: number } | null | undefined
): string {
  if (!meta) return '';
  const detail = meta.detailText || '';
  const khzMatch = detail.match(/(\d+(?:\.\d+)?)\s*kHz/i);
  if (khzMatch) {
    return `${meta.badgeLabel} · ${khzMatch[1]}kHz`;
  }
  const rawSr = track?.sampleRate || track?.sampleRateHz || 0;
  if (rawSr > 0) {
    const khz = Number((rawSr / 1000).toFixed(1));
    return `${meta.badgeLabel} · ${khz}kHz`;
  }
  if (meta.badgeTier === 'master') return `${meta.badgeLabel} · 192kHz`;
  if (meta.badgeTier === 'hires') return `${meta.badgeLabel} · 96kHz`;
  if (meta.badgeTier === 'sq') return `${meta.badgeLabel} · 44.1kHz`;
  if (meta.badgeTier === 'hq') return `${meta.badgeLabel} · 44.1kHz`;
  return meta.badgeLabel;
}
