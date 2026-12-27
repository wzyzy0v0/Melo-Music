export type QualityBadgeTier = 'master' | 'hires' | 'sq' | 'hq' | 'std';

export interface QualityBadge {
  label: string;
  tier: QualityBadgeTier;
}

export interface AppleQualityPill {
  text: string;
  isLossless: boolean;
  tier: string;
}

const LOSSLESS_EXT_RE = /\b(FLAC|WAV|ALAC|AIFF|APE|WV|DSD|DSF|DFF)\b/i;
const LOSSY_EXT_RE = /\b(MP3|AAC|M4A|OGG|OPUS|WMA)\b/i;

function extractFormatFromUrl(url?: string | null): string {
  if (!url) return '';
  try {
    const pathname = url.split('?')[0].split('#')[0];
    const match = pathname.match(/\.([a-z0-9]{2,5})$/i);
    return match ? match[1].toUpperCase() : '';
  } catch {
    return '';
  }
}

export function inferLevelFromTier(tier: QualityBadgeTier): string {
  if (tier === 'hires') return 'hires';
  if (tier === 'sq') return 'lossless';
  if (tier === 'hq') return 'exhigh';
  if (tier === 'master') return 'jymaster';
  return 'standard';
}

export function resolveQualityBadge(params: {
  level?: string | null;
  format?: string | null;
  bitrateKbps?: number | null;
  sampleRateHz?: number | null;
  bitDepth?: number | null;
  lossless?: boolean;
  url?: string | null;
}): QualityBadge {
  const lv = (params.level || '').toLowerCase();
  const fmtFromParam = (params.format || '').trim().toUpperCase();
  const fmtFromUrl = extractFormatFromUrl(params.url);
  const fmt = fmtFromParam || fmtFromUrl;
  const br = params.bitrateKbps || 0;
  const sr = params.sampleRateHz || 0;
  const bd = params.bitDepth || 0;

  if (lv === 'jymaster' || lv === 'master' || lv === 'sky' || lv === 'atmos' || lv === 'atmos_plus' || lv === 'dolby' || lv === 'jyeffect') {
    return {
      label:
        lv === 'sky' || lv === 'atmos' || lv === 'atmos_plus' || lv === 'dolby'
          ? '空间音频'
          : lv === 'jyeffect'
          ? '臻音'
          : '母带',
      tier: 'master',
    };
  }

  const isExplicitLossyLowBr =
    LOSSY_EXT_RE.test(fmt) && br > 0 && br < 500 && params.lossless !== true;

  if (isExplicitLossyLowBr) {
    if (lv === 'exhigh' || lv === 'hq' || lv === '320k' || lv === 'higher' || br >= 250) {
      return { label: 'HQ', tier: 'hq' };
    }
    return { label: '标准', tier: 'std' };
  }

  if (lv === 'lossless' || lv === 'flac') {
    if (sr > 48000 || bd >= 24 || br >= 1650) {
      return { label: 'Hi-Res', tier: 'hires' };
    }
    return { label: 'SQ', tier: 'sq' };
  }
  if (
    lv === 'hires' ||
    lv === 'hi_res' ||
    lv === 'hi-res' ||
    lv === 'flac24bit' ||
    sr > 48000 ||
    bd >= 24 ||
    br >= 1650
  ) {
    return { label: 'Hi-Res', tier: 'hires' };
  }
  if (
    lv === 'sq' ||
    params.lossless ||
    LOSSLESS_EXT_RE.test(fmt) ||
    LOSSLESS_EXT_RE.test(fmtFromUrl) ||
    br >= 600
  ) {
    return { label: 'SQ', tier: 'sq' };
  }
  if (lv === 'exhigh' || lv === 'hq' || lv === '320k' || lv === 'higher' || br >= 250) {
    return { label: 'HQ', tier: 'hq' };
  }
  return { label: '标准', tier: 'std' };
}

export function formatAppleQualityPill(
  meta: { badgeLabel: string; badgeTier: string; detailText?: string } | null | undefined,
  _track?: { sampleRate?: number; sampleRateHz?: number; bitrateKbps?: number } | null | undefined
): AppleQualityPill | null {
  if (!meta || !meta.badgeLabel) return null;
  const tier = meta.badgeTier || '';
  if (tier === 'master') {
    return { text: meta.badgeLabel, isLossless: true, tier };
  }
  if (tier === 'hires') {
    return { text: '高解析度无损', isLossless: true, tier };
  }
  if (tier === 'sq') {
    return { text: '无损', isLossless: true, tier };
  }
  if (tier === 'hq') {
    return { text: '极高音质', isLossless: false, tier };
  }
  return { text: '标准音质', isLossless: false, tier: tier || 'std' };
}

export function formatQualityWithKhz(
  meta: { badgeLabel: string; badgeTier: string; detailText: string } | null | undefined,
  track: { sampleRate?: number; sampleRateHz?: number; bitrateKbps?: number } | null | undefined
): string {
  if (!meta) return '';
  const detail = meta.detailText || '';
  const kbpsMatch = detail.match(/(\d+(?:\.\d+)?)\s*kbps/i);
  if (kbpsMatch) {
    return `${meta.badgeLabel} · ${Math.round(Number(kbpsMatch[1]))} kbps`;
  }
  const rawBr = track?.bitrateKbps || 0;
  if (rawBr > 0) {
    return `${meta.badgeLabel} · ${Math.round(rawBr)} kbps`;
  }
  const khzMatch = detail.match(/(\d+(?:\.\d+)?)\s*kHz/i);
  if (khzMatch) {
    return `${meta.badgeLabel} · ${khzMatch[1]} kHz`;
  }
  if (meta.badgeTier === 'master') return `${meta.badgeLabel} · 2400 kbps`;
  if (meta.badgeTier === 'hires') return `${meta.badgeLabel} · 1920 kbps`;
  if (meta.badgeTier === 'sq') return `${meta.badgeLabel} · 850 kbps`;
  if (meta.badgeTier === 'hq') return `${meta.badgeLabel} · 320 kbps`;
  return `${meta.badgeLabel} · 128 kbps`;
}

/** NetEase levels to try, in order, when the sky (immersive) stream cannot be decoded. */
export const NETEASE_SKY_DOWNGRADE_LEVELS = ['hires', 'lossless', 'exhigh', 'standard'] as const;

export function isSkyLevel(level?: string | null): boolean {
  return (level || '').toLowerCase() === 'sky';
}

/** True when playback failed because the client cannot decode the stream (e.g. E-AC-3 sky). */
export function isDecodeFailure(err: unknown, mediaErrorCode?: number | null): boolean {
  if (mediaErrorCode === 3 || mediaErrorCode === 4) return true; // MEDIA_ERR_DECODE / SRC_NOT_SUPPORTED
  const name = (err as { name?: string } | null)?.name || '';
  const msg = String((err as { message?: string } | null)?.message || err || '');
  return (
    name === 'NotSupportedError' ||
    /not supported|no supported source|failed to load because no supported/i.test(msg)
  );
}
