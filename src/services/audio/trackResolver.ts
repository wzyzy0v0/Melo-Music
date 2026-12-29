import {
  cacheApi,
  initSidecarToken,
  invalidateLxUrlCache,
  invalidateSongUrlCache,
  isTauri,
  lxApi,
  neteaseApi,
  SIDECAR_BASE,
  withSidecarToken,
} from '../api';
import {
  inferLevelFromTier,
  isSkyLevel,
  NETEASE_SKY_DOWNGRADE_LEVELS,
  resolveQualityBadge,
} from '../../utils/quality';
import type { PlaybackMetaBadge, Track } from '../../types/music';
import type { AudioSourceSpec } from './rustAudioBridge';

export { NETEASE_SKY_DOWNGRADE_LEVELS };

export interface ResolveContext {
  neteaseQuality: string;
  lxQuality: string;
  ramPreloadEnabled: boolean;
  audioCacheEnabled: boolean;
  autoLxFallback: boolean;
  activeLxSourceId: string | null;
  forceFresh?: boolean;
  forceDowngrade?: boolean;
  overrideNeteaseLevel?: string;
  overrideLxSourceId?: string;
  overrideLxPlatform?: string;
}

export interface ResolvedTrackSource {
  spec: AudioSourceSpec;
  playbackMeta: PlaybackMetaBadge;
  rawUrl: string;
  isCached: boolean;
  downgradedTo?: string;
  fallbackUsedLx?: boolean;
}

export const qualityRankMap: Record<string, number> = {
  standard: 1,
  higher: 2,
  exhigh: 3,
  lossless: 4,
  hires: 5,
  jyeffect: 6,
  sky: 7,
  jymaster: 8,
  '128k': 1,
  '320k': 3,
  flac: 4,
  flac24bit: 5,
};

export function buildQualityMeta(
  sourceName: string,
  activeEngine: PlaybackMetaBadge['activeEngine'],
  opts: {
    level?: string | null;
    format?: string;
    bitrateKbps?: number;
    sampleRateHz?: number;
    bitDepth?: number;
    lossless?: boolean;
    url?: string;
    lxSourceId?: string;
    lxPlatform?: string;
  }
): PlaybackMetaBadge {
  const badge = resolveQualityBadge({
    level: opts.level,
    format: opts.format,
    bitrateKbps: opts.bitrateKbps,
    sampleRateHz: opts.sampleRateHz,
    bitDepth: opts.bitDepth,
    lossless: opts.lossless,
    url: opts.url,
  });

  const detail =
    activeEngine === 'local' || activeEngine === 'cloud'
      ? [
          opts.format,
          opts.bitrateKbps ? `${opts.bitrateKbps}kbps` : '',
          opts.sampleRateHz ? `${(opts.sampleRateHz / 1000).toFixed(1)}kHz` : '',
        ]
          .filter(Boolean)
          .join(' ')
      : activeEngine === 'lx'
        ? (opts.level || '').toUpperCase()
        : [
            opts.format ? opts.format.toUpperCase() : '',
            opts.bitrateKbps ? `${opts.bitrateKbps} kbps` : '',
          ]
            .filter(Boolean)
            .join(' · ');

  return {
    sourceName,
    badgeLabel: badge.label,
    badgeTier: badge.tier,
    detailText: detail,
    level: opts.level || inferLevelFromTier(badge.tier),
    activeEngine,
    lxSourceId: opts.lxSourceId,
    lxPlatform: opts.lxPlatform,
  };
}

function buildAudioProxyUrl(rawUrl: string, cacheKey?: string): string {
  const q = new URLSearchParams({ url: rawUrl });
  if (cacheKey) q.set('cacheKey', cacheKey);
  return withSidecarToken(`${SIDECAR_BASE}/api/audio-proxy?${q.toString()}`);
}

async function resolveFromLx(
  track: Track,
  platform: string,
  quality: string,
  sourceId?: string | null,
  forceFresh = false
): Promise<ResolvedTrackSource> {
  if (forceFresh) {
    invalidateLxUrlCache();
  }
  const res = await lxApi.resolveMusicUrl({
    sourceId: sourceId || undefined,
    platform,
    quality,
    musicInfo: {
      songmid: track.rawId || track.id,
      id: track.rawId || track.id,
      name: track.title,
      singer: track.artist,
      albumName: track.album,
      interval: track.durationMs,
    },
  });
  if (!res.url) {
    throw new Error('未获取到有效播放链接');
  }
  const meta = buildQualityMeta(
    sourceId && platform === 'wy' ? `LX·${res.sourceName}` : res.sourceName,
    'lx',
    {
      level: res.quality,
      url: res.url,
      lxSourceId: sourceId || undefined,
      lxPlatform: platform,
    }
  );
  return {
    spec: {
      trackId: track.id,
      url: res.url,
    },
    playbackMeta: meta,
    rawUrl: res.url,
    isCached: false,
  };
}

/**
 * Resolve any Melo track (local / cloud / netease / lx) into a Rust AudioSourceSpec.
 * Local files pass localPath directly to symphonia (bypassing HTTP completely).
 */
export async function resolveTrackSource(
  track: Track,
  ctx: ResolveContext
): Promise<ResolvedTrackSource> {
  if (track.source === 'local' && track.localPath) {
    const meta = buildQualityMeta('本地', 'local', {
      format: track.format,
      bitrateKbps: track.bitrateKbps,
      sampleRateHz: track.sampleRateHz,
      bitDepth: track.bitDepth,
      lossless: track.lossless,
    });
    return {
      spec: {
        trackId: track.id,
        localPath: track.localPath,
        ramPreload: ctx.ramPreloadEnabled,
        cueStartMs: track.cueStartMs ?? null,
        cueEndMs: track.cueEndMs ?? null,
      },
      playbackMeta: meta,
      rawUrl: track.localPath,
      isCached: true,
    };
  }

  if (track.source === 'cloud' && track.audioUrl) {
    const meta = buildQualityMeta(track.cloudServerName || '私有云', 'cloud', {
      format: track.format,
      bitrateKbps: track.bitrateKbps,
      sampleRateHz: track.sampleRateHz,
      bitDepth: track.bitDepth,
      lossless: track.lossless,
    });
    return {
      spec: {
        trackId: track.id,
        url: track.audioUrl,
      },
      playbackMeta: meta,
      rawUrl: track.audioUrl,
      isCached: false,
    };
  }

  if (isTauri()) {
    await initSidecarToken();
  }

  if (track.source === 'lx') {
    const platform = ctx.overrideLxPlatform || track.lxPlatform || 'wy';
    const sourceId = ctx.overrideLxSourceId ?? ctx.activeLxSourceId;
    const quality = ctx.lxQuality;
    try {
      return await resolveFromLx(track, platform, quality, sourceId, Boolean(ctx.forceFresh));
    } catch (firstErr) {
      if (ctx.forceFresh) throw firstErr;
      return await resolveFromLx(track, platform, quality, sourceId, true);
    }
  }

  if (track.source === 'netease' && track.rawId) {
    const reqLevel = ctx.overrideNeteaseLevel || ctx.neteaseQuality;
    const cacheKey = `netease:${track.rawId}:${reqLevel}`;

    if (ctx.forceFresh) {
      invalidateSongUrlCache(track.rawId);
    }

    if (!ctx.forceDowngrade) {
      const checkCache =
        !ctx.forceFresh && ctx.audioCacheEnabled
          ? cacheApi.hasAudioCache(cacheKey).catch(() => ({ cached: false }))
          : Promise.resolve({ cached: false });
      const [hit, res] = await Promise.all([
        checkCache,
        neteaseApi.songUrl(track.rawId, reqLevel, Boolean(ctx.forceFresh)),
      ]);
      if (hit?.cached) {
        const proxyUrl = buildAudioProxyUrl('https://music.126.net/', cacheKey);
        return {
          spec: { trackId: track.id, url: proxyUrl },
          playbackMeta: buildQualityMeta('网易云·缓存', 'netease', { level: reqLevel }),
          rawUrl: proxyUrl,
          isCached: true,
        };
      }
      if (res.url && !res.isTrial && !isSkyLevel(res.level)) {
        return {
          spec: { trackId: track.id, url: res.url },
          playbackMeta: buildQualityMeta('网易云', 'netease', {
            level: res.level,
            format: res.type,
            bitrateKbps: res.bitrate,
            url: res.url,
          }),
          rawUrl: res.url,
          isCached: false,
        };
      }

      // Trial or sky (E-AC-3): try downgrade chain first
      if (res.url && isSkyLevel(res.level)) {
        for (const fbLevel of NETEASE_SKY_DOWNGRADE_LEVELS) {
          try {
            const fb = await neteaseApi.songUrl(track.rawId, fbLevel, true);
            if (fb.url && !fb.isTrial && !isSkyLevel(fb.level)) {
              return {
                spec: { trackId: track.id, url: fb.url },
                playbackMeta: buildQualityMeta('网易云', 'netease', {
                  level: fb.level || fbLevel,
                  format: fb.type,
                  bitrateKbps: fb.bitrate,
                  url: fb.url,
                }),
                rawUrl: fb.url,
                isCached: false,
                downgradedTo: fb.level || fbLevel,
              };
            }
          } catch {}
        }
      }

      if (ctx.autoLxFallback && ctx.activeLxSourceId) {
        try {
          const lx = await resolveFromLx(track, 'wy', ctx.lxQuality, ctx.activeLxSourceId, false);
          return { ...lx, fallbackUsedLx: true };
        } catch {}
      }

      if (res.url) {
        return {
          spec: { trackId: track.id, url: res.url },
          playbackMeta: buildQualityMeta(res.isTrial ? '网易云·试听' : '网易云', 'netease', {
            level: res.level,
            format: res.type,
            bitrateKbps: res.bitrate,
            url: res.url,
          }),
          rawUrl: res.url,
          isCached: false,
        };
      }
    } else {
      // Explicit downgrade chain (e.g. after decode failure)
      for (const fbLevel of NETEASE_SKY_DOWNGRADE_LEVELS) {
        try {
          const fb = await neteaseApi.songUrl(track.rawId, fbLevel, true);
          if (fb.url && !fb.isTrial && !isSkyLevel(fb.level)) {
            return {
              spec: { trackId: track.id, url: fb.url },
              playbackMeta: buildQualityMeta('网易云', 'netease', {
                level: fb.level || fbLevel,
                format: fb.type,
                bitrateKbps: fb.bitrate,
                url: fb.url,
              }),
              rawUrl: fb.url,
              isCached: false,
              downgradedTo: fb.level || fbLevel,
            };
          }
        } catch {}
      }
      if (ctx.autoLxFallback && ctx.activeLxSourceId) {
        const lx = await resolveFromLx(track, 'wy', ctx.lxQuality, ctx.activeLxSourceId, false);
        return { ...lx, fallbackUsedLx: true };
      }
    }
  }

  throw new Error('未获取到有效播放链接');
}

/**
 * Lightweight preload resolver for Rust gapless next-track buffering.
 * Never throws or triggers UI toasts.
 */
export async function resolveNextTrackForPreload(
  track: Track,
  ctx: ResolveContext
): Promise<AudioSourceSpec | null> {
  try {
    const resolved = await resolveTrackSource(track, {
      ...ctx,
      forceFresh: false,
      forceDowngrade: false,
    });
    return resolved.spec;
  } catch {
    return null;
  }
}
