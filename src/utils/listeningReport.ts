import type { ListeningEvent, ListeningStats, MusicSource, Track } from '../types/music';

export type ReportPeriod = '7d' | '30d' | '90d' | 'year' | 'all';

export const REPORT_PERIOD_LABELS: Record<ReportPeriod, string> = {
  '7d': '近 7 天',
  '30d': '近 30 天',
  '90d': '近 90 天',
  year: '今年',
  all: '全部时间',
};

export interface ReportTrackItem {
  id: string;
  rawId: string;
  title: string;
  artist: string;
  artistId?: string;
  album: string;
  albumId?: string;
  coverUrl: string;
  source: MusicSource;
  playCount: number;
  totalSec: number;
}

export interface ReportArtistItem {
  name: string;
  artistId?: string;
  playCount: number;
  totalSec: number;
  coverUrl?: string;
}

export interface ReportAlbumItem {
  key: string;
  name: string;
  artist: string;
  albumId?: string;
  coverUrl: string;
  source: MusicSource;
  playCount: number;
  totalSec: number;
}

export interface HeatmapCell {
  date: string;
  plays: number;
  sec: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface ListeningPersona {
  badge: string;
  title: string;
  summary: string;
  highlightFact: string;
}

export interface WeekdayStat {
  day: number; // 0 = Mon ... 6 = Sun
  label: string;
  plays: number;
  sec: number;
}

export interface TrendPoint {
  date: string;
  shortLabel: string;
  plays: number;
  sec: number;
}

export interface DiscoveryMetrics {
  repeatIndex: number;
  top3ArtistSharePct: number;
  diversityScore: number;
  albumsEquivalent: number;
  nextMilestone: {
    label: string;
    current: number;
    target: number;
    pct: number;
  };
}

export interface LocalReportResult {
  period: ReportPeriod;
  totalPlays: number;
  totalSec: number;
  uniqueTracks: number;
  uniqueArtists: number;
  uniqueAlbums: number;
  avgDailySec: number;
  currentStreak: number;
  longestStreak: number;
  peakHour: number;
  peakWeekday: number;
  hours: number[];
  weekdays: WeekdayStat[];
  dailyTrend: TrendPoint[];
  discoveryMetrics: DiscoveryMetrics;
  daypartShares: Array<{ key: 'night' | 'morning' | 'afternoon' | 'evening'; label: string; range: string; pct: number; plays: number }>;
  heatmap: HeatmapCell[];
  persona: ListeningPersona;
  topTracks: ReportTrackItem[];
  topArtists: ReportArtistItem[];
  topAlbums: ReportAlbumItem[];
  sourceBreakdown: Array<{ source: string; count: number; pct: number }>;
  recentEvents: ListeningEvent[];
}

export function formatLocalDateKey(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatDurationHuman(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  if (h > 0) return `${h} 小时 ${m} 分钟`;
  if (m > 0) return `${m} 分钟`;
  return `${safe} 秒`;
}

export function formatRelativeTime(ts: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const days = Math.floor(diffSec / 86400);
  if (days < 30) return `${days} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function getPeriodStartMs(period: ReportPeriod, nowMs: number): number {
  if (period === 'all') return 0;
  const d = new Date(nowMs);
  if (period === 'year') {
    return new Date(d.getFullYear(), 0, 1, 0, 0, 0, 0).getTime();
  }
  const days = period === '7d' ? 7 : period === '30d' ? 30 : 90;
  return nowMs - days * 86400 * 1000;
}

function computeStreaks(dailyMap: Record<string, { plays: number; sec: number }>, nowMs: number): {
  currentStreak: number;
  longestStreak: number;
} {
  const activeDates = Object.entries(dailyMap)
    .filter(([, v]) => (v.plays || 0) > 0 || (v.sec || 0) > 0)
    .map(([k]) => k)
    .sort();

  if (activeDates.length === 0) return { currentStreak: 0, longestStreak: 0 };

  const activeSet = new Set(activeDates);

  // Current streak ending today or yesterday
  let currentStreak = 0;
  const today = new Date(nowMs);
  today.setHours(12, 0, 0, 0);
  let cursor = new Date(today);
  if (!activeSet.has(formatLocalDateKey(cursor.getTime()))) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (activeSet.has(formatLocalDateKey(cursor.getTime()))) {
    currentStreak++;
    cursor.setDate(cursor.getDate() - 1);
  }

  // Longest streak across all active dates
  let longestStreak = 1;
  let run = 1;
  for (let i = 1; i < activeDates.length; i++) {
    const prev = new Date(`${activeDates[i - 1]}T12:00:00`).getTime();
    const curr = new Date(`${activeDates[i]}T12:00:00`).getTime();
    const diffDays = Math.round((curr - prev) / 86400000);
    if (diffDays === 1) {
      run++;
      if (run > longestStreak) longestStreak = run;
    } else if (diffDays > 1) {
      run = 1;
    }
  }

  return { currentStreak, longestStreak };
}

function buildHeatmap(
  dailyMap: Record<string, { plays: number; sec: number }>,
  nowMs: number,
  weeks = 16
): HeatmapCell[] {
  const totalDays = weeks * 7;
  const end = new Date(nowMs);
  end.setHours(12, 0, 0, 0);

  const raw: Array<{ date: string; plays: number; sec: number }> = [];
  let maxPlays = 0;
  for (let i = totalDays - 1; i >= 0; i--) {
    const d = new Date(end);
    d.setDate(end.getDate() - i);
    const key = formatLocalDateKey(d.getTime());
    const entry = dailyMap[key] || { plays: 0, sec: 0 };
    if (entry.plays > maxPlays) maxPlays = entry.plays;
    raw.push({ date: key, plays: entry.plays, sec: entry.sec });
  }

  return raw.map((cell) => {
    let level: 0 | 1 | 2 | 3 | 4 = 0;
    if (cell.plays > 0 && maxPlays > 0) {
      const ratio = cell.plays / maxPlays;
      if (ratio >= 0.75) level = 4;
      else if (ratio >= 0.5) level = 3;
      else if (ratio >= 0.25) level = 2;
      else level = 1;
    }
    return { ...cell, level };
  });
}

function buildPersona(args: {
  totalPlays: number;
  uniqueTracks: number;
  uniqueArtists: number;
  uniqueAlbums: number;
  peakHour: number;
  hasHourData: boolean;
  daypartShares: LocalReportResult['daypartShares'];
  topTrack?: ReportTrackItem;
  topArtist?: ReportArtistItem;
  currentStreak: number;
}): ListeningPersona {
  const {
    totalPlays,
    uniqueTracks,
    uniqueArtists,
    uniqueAlbums,
    peakHour,
    hasHourData,
    daypartShares,
    topTrack,
    topArtist,
    currentStreak,
  } = args;

  if (totalPlays === 0) {
    return {
      badge: '等待开声',
      title: '你的音乐故事刚刚开始',
      summary: '播放几首喜欢的歌，这里会自动记录你的听歌节律与偏爱画像。',
      highlightFact: '支持按时间维度统计与生成高清分享海报',
    };
  }

  const nightPct = daypartShares.find((d) => d.key === 'night')?.pct || 0;
  const morningPct = daypartShares.find((d) => d.key === 'morning')?.pct || 0;
  const repeatRatio = uniqueTracks > 0 ? totalPlays / uniqueTracks : 1;
  const topArtistRatio = topArtist && totalPlays > 0 ? topArtist.playCount / totalPlays : 0;

  let badge = '自由漫游者';
  let title = '随心切歌的氛围收藏家';
  let summary = '你的歌单跨越不同情绪与流派，跟着当下感觉去听音乐。';

  if (hasHourData && (nightPct >= 32 || (peakHour >= 0 && peakHour < 5))) {
    badge = '深夜漫游者';
    title = '越夜越清醒的旋律同行者';
    summary = `你的播放高峰落在 ${String(peakHour).padStart(2, '0')}:00 左右，安静夜晚是最适合戴上耳机的时刻。`;
  } else if (repeatRatio >= 2.8 && topTrack) {
    badge = '单曲循环控';
    title = `把「${topTrack.title}」听出了专属记忆`;
    summary = `单曲「${topTrack.title}」已陪伴你 ${topTrack.playCount} 次，一首好歌足以抵过整片喧嚣。`;
  } else if (topArtistRatio >= 0.3 && topArtist) {
    badge = '头号乐迷';
    title = `${topArtist.name} 是你的本命声线`;
    summary = `这一阶段有 ${Math.round(topArtistRatio * 100)}% 的播放献给了 ${topArtist.name}，偏爱非常鲜明。`;
  } else if (uniqueAlbums >= 6 && totalPlays / Math.max(1, uniqueAlbums) >= 2.2) {
    badge = '完整专辑控';
    title = '喜欢从头听到尾的唱片玩家';
    summary = `你深度聆听了 ${uniqueAlbums} 张不同专辑，尊重作品原本的叙事顺序。`;
  } else if (uniqueArtists >= 12 && repeatRatio < 1.8) {
    badge = '声音探索家';
    title = '持续拓荒的新声发现者';
    summary = `你探索了 ${uniqueArtists} 位不同歌手，耳朵总是渴望下一首未知的惊喜。`;
  } else if (hasHourData && morningPct >= 35) {
    badge = '晨间唤醒师';
    title = '用第一缕旋律开启每一天';
    summary = '清晨与上午是你最活跃的听歌时段，节奏轻快地把日常调成好心情。';
  }

  const highlightFact =
    currentStreak >= 3
      ? `已连续听歌 ${currentStreak} 天`
      : topArtist
      ? `最常听歌手：${topArtist.name}（${topArtist.playCount} 次）`
      : `累计探索 ${uniqueTracks} 首曲目`;

  return { badge, title, summary, highlightFact };
}

function stripRawId(id: string): string {
  return id.replace(/^(ncm_|qq_|am_|lx_tx_|lx_kw_|lx_kg_|lx_)/, '');
}

function buildWeekdays(
  useEvents: boolean,
  scopedEvents: ListeningEvent[],
  dailyMap: Record<string, { plays: number; sec: number }>
): { weekdays: WeekdayStat[]; peakWeekday: number } {
  const labels = ['一', '二', '三', '四', '五', '六', '日'];
  const buckets: WeekdayStat[] = labels.map((label, day) => ({ day, label, plays: 0, sec: 0 }));

  const toMonIdx = (jsDay: number) => (jsDay + 6) % 7;

  if (useEvents) {
    for (const ev of scopedEvents) {
      const idx = toMonIdx(new Date(ev.ts).getDay());
      buckets[idx].plays += 1;
      buckets[idx].sec += Math.max(0, Number(ev.durationSec || 0));
    }
  } else {
    for (const [dateStr, val] of Object.entries(dailyMap)) {
      const dt = new Date(`${dateStr}T12:00:00`);
      if (Number.isNaN(dt.getTime())) continue;
      const idx = toMonIdx(dt.getDay());
      buckets[idx].plays += Number(val.plays || 0);
      buckets[idx].sec += Number(val.sec || 0);
    }
  }

  let peakWeekday = 0;
  let peakVal = -1;
  for (const b of buckets) {
    if (b.plays > peakVal) {
      peakVal = b.plays;
      peakWeekday = b.day;
    }
  }

  return { weekdays: buckets, peakWeekday };
}

function buildTrendSeries(
  period: ReportPeriod,
  dailyMap: Record<string, { plays: number; sec: number }>,
  nowMs: number
): TrendPoint[] {
  const end = new Date(nowMs);
  end.setHours(12, 0, 0, 0);

  if (period === '7d' || period === '30d') {
    const days = period === '7d' ? 7 : 30;
    const pts: TrendPoint[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(end);
      d.setDate(end.getDate() - i);
      const key = formatLocalDateKey(d.getTime());
      const entry = dailyMap[key] || { plays: 0, sec: 0 };
      pts.push({
        date: key,
        shortLabel: `${d.getMonth() + 1}/${d.getDate()}`,
        plays: Number(entry.plays || 0),
        sec: Number(entry.sec || 0),
      });
    }
    return pts;
  }

  if (period === '90d') {
    // Aggregate into 13 weekly points
    const pts: TrendPoint[] = [];
    for (let w = 12; w >= 0; w--) {
      let plays = 0;
      let sec = 0;
      const wkEnd = new Date(end);
      wkEnd.setDate(end.getDate() - w * 7);
      for (let dOff = 6; dOff >= 0; dOff--) {
        const d = new Date(wkEnd);
        d.setDate(wkEnd.getDate() - dOff);
        const entry = dailyMap[formatLocalDateKey(d.getTime())];
        if (entry) {
          plays += Number(entry.plays || 0);
          sec += Number(entry.sec || 0);
        }
      }
      pts.push({
        date: formatLocalDateKey(wkEnd.getTime()),
        shortLabel: `${wkEnd.getMonth() + 1}/${wkEnd.getDate()}`,
        plays,
        sec,
      });
    }
    return pts;
  }

  // year or all -> last 12 months
  const pts: TrendPoint[] = [];
  for (let m = 11; m >= 0; m--) {
    const ref = new Date(end.getFullYear(), end.getMonth() - m, 1);
    const prefix = `${ref.getFullYear()}-${String(ref.getMonth() + 1).padStart(2, '0')}`;
    let plays = 0;
    let sec = 0;
    for (const [key, val] of Object.entries(dailyMap)) {
      if (key.startsWith(prefix)) {
        plays += Number(val.plays || 0);
        sec += Number(val.sec || 0);
      }
    }
    pts.push({
      date: prefix,
      shortLabel: `${ref.getMonth() + 1}月`,
      plays,
      sec,
    });
  }
  return pts;
}

function buildDiscoveryMetrics(args: {
  totalPlays: number;
  totalSec: number;
  uniqueTracks: number;
  uniqueArtists: number;
  topArtists: ReportArtistItem[];
}): DiscoveryMetrics {
  const { totalPlays, totalSec, uniqueTracks, uniqueArtists, topArtists } = args;
  const repeatIndex = uniqueTracks > 0 ? Number((totalPlays / uniqueTracks).toFixed(1)) : 0;
  const top3Plays = topArtists.slice(0, 3).reduce((s, a) => s + a.playCount, 0);
  const top3ArtistSharePct = totalPlays > 0 ? Math.min(100, Math.round((top3Plays / totalPlays) * 100)) : 0;

  const trackRatio = totalPlays > 0 ? uniqueTracks / totalPlays : 0;
  const artistRatio = totalPlays > 0 ? uniqueArtists / totalPlays : 0;
  const diversityScore =
    totalPlays === 0
      ? 0
      : Math.max(8, Math.min(100, Math.round((trackRatio * 0.65 + artistRatio * 0.35) * 120)));

  const albumsEquivalent = Number((totalSec / (42 * 60)).toFixed(1));

  const thresholds = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
  const target = thresholds.find((t) => t > totalPlays) || Math.ceil((totalPlays + 1) / 5000) * 5000;
  const pct = Math.min(100, Math.round((totalPlays / target) * 100));

  return {
    repeatIndex,
    top3ArtistSharePct,
    diversityScore,
    albumsEquivalent,
    nextMilestone: {
      label: `下一站 · ${target.toLocaleString()} 次播放`,
      current: totalPlays,
      target,
      pct,
    },
  };
}

function buildEffectiveDailyMap(
  stats: ListeningStats
): Record<string, { plays: number; sec: number }> {
  const existing: Record<string, { plays: number; sec: number }> = {};
  for (const [k, v] of Object.entries(stats.daily || {})) {
    existing[k] = { plays: Number(v.plays || 0), sec: Number(v.sec || 0) };
  }
  const hasExisting = (k: string) => Boolean(existing[k] && (existing[k].plays > 0 || existing[k].sec > 0));

  const backfill: Record<string, { plays: number; sec: number }> = {};
  for (const tr of Object.values(stats.tracks || {})) {
    if (!tr.lastPlayedAt || tr.lastPlayedAt <= 0) continue;
    const key = formatLocalDateKey(tr.lastPlayedAt);
    if (hasExisting(key)) continue;
    if (!backfill[key]) backfill[key] = { plays: 0, sec: 0 };
    backfill[key].plays += Number(tr.playCount || 0);
    backfill[key].sec += Number(tr.totalSec || 0);
  }

  for (const [k, v] of Object.entries(backfill)) {
    existing[k] = v;
  }
  return existing;
}

export function computeLocalReport(
  stats: ListeningStats,
  period: ReportPeriod,
  nowMs = Date.now()
): LocalReportResult {
  const allEvents = Array.isArray(stats.events) ? stats.events : [];
  const startMs = getPeriodStartMs(period, nowMs);
  const dailyAll = buildEffectiveDailyMap(stats);

  // Use event-level aggregation when filtered by period and events exist
  const useEvents = period !== 'all' && allEvents.length > 0;
  const scopedEvents = useEvents
    ? allEvents.filter((ev) => ev.ts >= startMs && ev.ts <= nowMs + 60_000)
    : allEvents;

  let totalPlays = 0;
  let totalSec = 0;
  const trackMap = new Map<string, ReportTrackItem>();
  const artistMap = new Map<string, ReportArtistItem>();
  const albumMap = new Map<string, ReportAlbumItem>();
  const sourceMap = new Map<string, number>();
  const hours = Array(24).fill(0) as number[];

  if (useEvents) {
    for (const ev of scopedEvents) {
      totalPlays += 1;
      const evSec = Math.max(0, Number(ev.durationSec || 0));
      totalSec += evSec;

      const prevT = trackMap.get(ev.id);
      if (prevT) {
        prevT.playCount += 1;
        prevT.totalSec += evSec;
        if (!prevT.coverUrl && ev.coverUrl) prevT.coverUrl = ev.coverUrl;
      } else {
        trackMap.set(ev.id, {
          id: ev.id,
          rawId: ev.rawId || stripRawId(ev.id),
          title: ev.title,
          artist: ev.artist,
          album: ev.album || '',
          albumId: ev.albumId,
          coverUrl: ev.coverUrl || '',
          source: ev.source,
          playCount: 1,
          totalSec: evSec,
        });
      }

      const artistKey = ev.artist.split(/\s*[/、]\s*/)[0]?.trim() || '未知歌手';
      const prevA = artistMap.get(artistKey);
      if (prevA) {
        prevA.playCount += 1;
        prevA.totalSec += evSec;
        if (!prevA.coverUrl && ev.coverUrl) prevA.coverUrl = ev.coverUrl;
      } else {
        artistMap.set(artistKey, {
          name: artistKey,
          playCount: 1,
          totalSec: evSec,
          coverUrl: ev.coverUrl || '',
        });
      }

      const albumName = (ev.album || '').trim();
      if (albumName) {
        const aKey = `${albumName}::${artistKey}`;
        const prevAl = albumMap.get(aKey);
        if (prevAl) {
          prevAl.playCount += 1;
          prevAl.totalSec += evSec;
          if (!prevAl.coverUrl && ev.coverUrl) prevAl.coverUrl = ev.coverUrl;
          if (!prevAl.albumId && ev.albumId) prevAl.albumId = ev.albumId;
        } else {
          albumMap.set(aKey, {
            key: aKey,
            name: albumName,
            artist: artistKey,
            albumId: ev.albumId,
            coverUrl: ev.coverUrl || '',
            source: ev.source,
            playCount: 1,
            totalSec: evSec,
          });
        }
      }

      sourceMap.set(ev.source, (sourceMap.get(ev.source) || 0) + 1);
      const h = new Date(ev.ts).getHours();
      if (h >= 0 && h < 24) hours[h] += 1;
    }
  } else if (period !== 'all' && allEvents.length === 0) {
    // Legacy data without events[]: filter tracks by lastPlayedAt so period tabs remain useful
    for (const tr of Object.values(stats.tracks || {})) {
      if (tr.lastPlayedAt && tr.lastPlayedAt < startMs) continue;
      const plays = Number(tr.playCount || 0);
      const sec = Number(tr.totalSec || 0);
      totalPlays += plays;
      totalSec += sec;
      trackMap.set(tr.id, {
        id: tr.id,
        rawId: stripRawId(tr.id),
        title: tr.title,
        artist: tr.artist,
        album: tr.album || '',
        coverUrl: tr.coverUrl || '',
        source: tr.source,
        playCount: plays,
        totalSec: sec,
      });

      const artistKey = tr.artist.split(/\s*[/、]\s*/)[0]?.trim() || '未知歌手';
      const prevA = artistMap.get(artistKey);
      if (prevA) {
        prevA.playCount += plays;
        prevA.totalSec += sec;
        if (!prevA.coverUrl && tr.coverUrl) prevA.coverUrl = tr.coverUrl;
      } else {
        artistMap.set(artistKey, {
          name: artistKey,
          playCount: plays,
          totalSec: sec,
          coverUrl: tr.coverUrl || '',
        });
      }

      const albumName = (tr.album || '').trim();
      if (albumName) {
        const aKey = `${albumName}::${artistKey}`;
        const prevAl = albumMap.get(aKey);
        if (prevAl) {
          prevAl.playCount += plays;
          prevAl.totalSec += sec;
          if (!prevAl.coverUrl && tr.coverUrl) prevAl.coverUrl = tr.coverUrl;
        } else {
          albumMap.set(aKey, {
            key: aKey,
            name: albumName,
            artist: artistKey,
            coverUrl: tr.coverUrl || '',
            source: tr.source,
            playCount: plays,
            totalSec: sec,
          });
        }
      }

      sourceMap.set(tr.source, (sourceMap.get(tr.source) || 0) + plays);
    }

    if (Array.isArray(stats.hours)) {
      for (let i = 0; i < 24; i++) {
        hours[i] = Number(stats.hours[i] || 0);
      }
    }
  } else {
    // Full stats aggregation (also seamlessly supports legacy data without events[])
    totalPlays = stats.totalPlays || 0;
    totalSec = stats.totalSec || 0;

    for (const tr of Object.values(stats.tracks || {})) {
      const item: ReportTrackItem = {
        id: tr.id,
        rawId: stripRawId(tr.id),
        title: tr.title,
        artist: tr.artist,
        album: tr.album || '',
        coverUrl: tr.coverUrl || '',
        source: tr.source,
        playCount: tr.playCount || 0,
        totalSec: tr.totalSec || 0,
      };
      trackMap.set(tr.id, item);

      const artistKey = tr.artist.split(/\s*[/、]\s*/)[0]?.trim() || '未知歌手';
      if (!artistMap.has(artistKey) && stats.artists?.[artistKey]) {
        const ar = stats.artists[artistKey];
        artistMap.set(artistKey, {
          name: ar.name,
          playCount: ar.playCount || 0,
          totalSec: ar.totalSec || 0,
          coverUrl: tr.coverUrl || '',
        });
      }

      // Synthesize album map from tracks if stats.albums is empty (legacy migration)
      const albumName = (tr.album || '').trim();
      if (albumName && (!stats.albums || Object.keys(stats.albums).length === 0)) {
        const aKey = `${albumName}::${artistKey}`;
        const prevAl = albumMap.get(aKey);
        if (prevAl) {
          prevAl.playCount += tr.playCount || 0;
          prevAl.totalSec += tr.totalSec || 0;
          if (!prevAl.coverUrl && tr.coverUrl) prevAl.coverUrl = tr.coverUrl;
        } else {
          albumMap.set(aKey, {
            key: aKey,
            name: albumName,
            artist: artistKey,
            coverUrl: tr.coverUrl || '',
            source: tr.source,
            playCount: tr.playCount || 0,
            totalSec: tr.totalSec || 0,
          });
        }
      }
    }

    for (const ar of Object.values(stats.artists || {})) {
      if (!artistMap.has(ar.name)) {
        artistMap.set(ar.name, {
          name: ar.name,
          playCount: ar.playCount || 0,
          totalSec: ar.totalSec || 0,
        });
      }
    }

    if (stats.albums && Object.keys(stats.albums).length > 0) {
      for (const al of Object.values(stats.albums)) {
        albumMap.set(al.key, {
          key: al.key,
          name: al.name,
          artist: al.artist,
          albumId: al.albumId,
          coverUrl: al.coverUrl || '',
          source: al.source,
          playCount: al.playCount || 0,
          totalSec: al.totalSec || 0,
        });
      }
    }

    for (const [src, cnt] of Object.entries(stats.sources || {})) {
      sourceMap.set(src, Number(cnt || 0));
    }

    if (Array.isArray(stats.hours)) {
      for (let i = 0; i < 24; i++) {
        hours[i] = Number(stats.hours[i] || 0);
      }
    }
  }

  const topTracks = Array.from(trackMap.values()).sort(
    (a, b) => b.playCount - a.playCount || b.totalSec - a.totalSec
  );
  const topArtists = Array.from(artistMap.values()).sort(
    (a, b) => b.playCount - a.playCount || b.totalSec - a.totalSec
  );
  const topAlbums = Array.from(albumMap.values()).sort(
    (a, b) => b.playCount - a.playCount || b.totalSec - a.totalSec
  );

  const totalSrcPlays = Array.from(sourceMap.values()).reduce((s, n) => s + n, 0) || 1;
  const sourceBreakdown = Array.from(sourceMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([source, count]) => ({
      source,
      count,
      pct: Math.round((count / totalSrcPlays) * 100),
    }));

  // Peak hour & daypart distribution
  let peakHour = 21;
  let peakVal = 0;
  const totalHourPlays = hours.reduce((s, n) => s + n, 0);
  if (totalHourPlays > 0) {
    for (let i = 0; i < 24; i++) {
      if (hours[i] > peakVal) {
        peakVal = hours[i];
        peakHour = i;
      }
    }
  }

  const sumRange = (from: number, to: number) => {
    let s = 0;
    for (let i = from; i <= to; i++) s += hours[i] || 0;
    return s;
  };
  const denom = totalHourPlays || 1;
  const daypartShares: LocalReportResult['daypartShares'] = [
    {
      key: 'night',
      label: '凌晨',
      range: '00–05',
      plays: sumRange(0, 5),
      pct: totalHourPlays ? Math.round((sumRange(0, 5) / denom) * 100) : 0,
    },
    {
      key: 'morning',
      label: '上午',
      range: '06–11',
      plays: sumRange(6, 11),
      pct: totalHourPlays ? Math.round((sumRange(6, 11) / denom) * 100) : 0,
    },
    {
      key: 'afternoon',
      label: '下午',
      range: '12–17',
      plays: sumRange(12, 17),
      pct: totalHourPlays ? Math.round((sumRange(12, 17) / denom) * 100) : 0,
    },
    {
      key: 'evening',
      label: '夜晚',
      range: '18–23',
      plays: sumRange(18, 23),
      pct: totalHourPlays ? Math.round((sumRange(18, 23) / denom) * 100) : 0,
    },
  ];

  const { currentStreak, longestStreak } = computeStreaks(dailyAll, nowMs);
  const heatmap = buildHeatmap(dailyAll, nowMs, 16);
  const { weekdays, peakWeekday } = buildWeekdays(useEvents, scopedEvents, dailyAll);
  const dailyTrend = buildTrendSeries(period, dailyAll, nowMs);
  const discoveryMetrics = buildDiscoveryMetrics({
    totalPlays,
    totalSec,
    uniqueTracks: trackMap.size,
    uniqueArtists: artistMap.size,
    topArtists,
  });

  const daysDivisor =
    period === '7d'
      ? 7
      : period === '30d'
      ? 30
      : period === '90d'
      ? 90
      : period === 'year'
      ? Math.max(
          1,
          Math.ceil((nowMs - new Date(new Date(nowMs).getFullYear(), 0, 1).getTime()) / 86400000)
        )
      : Math.max(1, Object.keys(dailyAll).length);

  const avgDailySec = totalSec / daysDivisor;

  const persona = buildPersona({
    totalPlays,
    uniqueTracks: trackMap.size,
    uniqueArtists: artistMap.size,
    uniqueAlbums: albumMap.size,
    peakHour,
    hasHourData: totalHourPlays > 0,
    daypartShares,
    topTrack: topTracks[0],
    topArtist: topArtists[0],
    currentStreak,
  });

  return {
    period,
    totalPlays,
    totalSec,
    uniqueTracks: trackMap.size,
    uniqueArtists: artistMap.size,
    uniqueAlbums: albumMap.size,
    avgDailySec,
    currentStreak,
    longestStreak,
    peakHour,
    peakWeekday,
    hours,
    weekdays,
    dailyTrend,
    discoveryMetrics,
    daypartShares,
    heatmap,
    persona,
    topTracks,
    topArtists,
    topAlbums,
    sourceBreakdown,
    recentEvents: scopedEvents.slice(0, 40),
  };
}

export interface MergedReportResult extends LocalReportResult {
  mergedNetease: boolean;
  ncmCount: number;
}

export function mergeNeteaseRecord(
  local: LocalReportResult,
  ncmItems: Array<{ playCount: number; score: number; track: Track }>
): MergedReportResult {
  if (!Array.isArray(ncmItems) || ncmItems.length === 0) {
    return { ...local, mergedNetease: false, ncmCount: 0 };
  }

  const normKey = (title: string, artist: string) =>
    `${title.trim().toLowerCase()}::${(artist.split(/\s*[/、]\s*/)[0] || '').trim().toLowerCase()}`;

  const trackByKey = new Map<string, ReportTrackItem>();
  const trackIdAlias = new Map<string, string>();
  for (const t of local.topTracks) {
    const k = normKey(t.title, t.artist);
    trackByKey.set(k, { ...t });
    trackIdAlias.set(t.id, k);
  }

  const artistMap = new Map<string, ReportArtistItem>();
  for (const a of local.topArtists) {
    artistMap.set(a.name.trim().toLowerCase(), { ...a });
  }

  const albumMap = new Map<string, ReportAlbumItem>();
  for (const al of local.topAlbums) {
    albumMap.set(normKey(al.name, al.artist), { ...al });
  }

  let ncmPlaySum = 0;
  for (const it of ncmItems) {
    const tr = it.track;
    if (!tr || !tr.title) continue;
    const count = Math.max(0, Number(it.playCount || 0));
    const fallbackWeight = Math.max(1, count || Math.round(Number(it.score || 0) / 2) || 1);
    ncmPlaySum += count;

    const firstAr = tr.artists?.[0];
    const arName = firstAr?.name || tr.artist.split(/\s*[/、]\s*/)[0]?.trim() || '未知歌手';
    const tk = trackIdAlias.get(tr.id) || normKey(tr.title, arName);

    const prevT = trackByKey.get(tk);
    if (prevT) {
      prevT.playCount = Math.max(prevT.playCount, fallbackWeight);
      if (!prevT.coverUrl && tr.coverUrl) prevT.coverUrl = tr.coverUrl;
      if (!prevT.albumId && tr.albumId) prevT.albumId = tr.albumId;
      if (!prevT.artistId && firstAr?.id) prevT.artistId = firstAr.id;
    } else {
      trackByKey.set(tk, {
        id: tr.id,
        rawId: tr.rawId || stripRawId(tr.id),
        title: tr.title,
        artist: tr.artist,
        artistId: firstAr?.id,
        album: tr.album || '',
        albumId: tr.albumId,
        coverUrl: tr.coverUrl || '',
        source: tr.source,
        playCount: fallbackWeight,
        totalSec: 0,
      });
    }

    const ak = arName.trim().toLowerCase();
    const prevA = artistMap.get(ak);
    if (prevA) {
      prevA.playCount = Math.max(prevA.playCount, fallbackWeight);
      if (!prevA.artistId && firstAr?.id) prevA.artistId = firstAr.id;
      if (!prevA.coverUrl && tr.coverUrl) prevA.coverUrl = tr.coverUrl;
    } else {
      artistMap.set(ak, {
        name: arName,
        artistId: firstAr?.id,
        playCount: fallbackWeight,
        totalSec: 0,
        coverUrl: tr.coverUrl || '',
      });
    }

    const alName = (tr.album || '').trim();
    if (alName) {
      const alk = normKey(alName, arName);
      const prevAl = albumMap.get(alk);
      if (prevAl) {
        prevAl.playCount = Math.max(prevAl.playCount, fallbackWeight);
        if (!prevAl.albumId && tr.albumId) prevAl.albumId = tr.albumId;
        if (!prevAl.coverUrl && tr.coverUrl) prevAl.coverUrl = tr.coverUrl;
      } else {
        albumMap.set(alk, {
          key: `${alName}::${arName}`,
          name: alName,
          artist: arName,
          albumId: tr.albumId,
          coverUrl: tr.coverUrl || '',
          source: tr.source,
          playCount: fallbackWeight,
          totalSec: 0,
        });
      }
    }
  }

  const topTracks = Array.from(trackByKey.values()).sort(
    (a, b) => b.playCount - a.playCount || b.totalSec - a.totalSec
  );
  const topArtists = Array.from(artistMap.values()).sort(
    (a, b) => b.playCount - a.playCount || b.totalSec - a.totalSec
  );
  const topAlbums = Array.from(albumMap.values()).sort(
    (a, b) => b.playCount - a.playCount || b.totalSec - a.totalSec
  );

  // If local stats are empty, hydrate top-level KPIs and persona from NetEase cloud ranking
  if (local.totalPlays === 0) {
    const derivedPlays = ncmPlaySum > 0 ? ncmPlaySum : ncmItems.length;
    const discoveryMetrics = buildDiscoveryMetrics({
      totalPlays: derivedPlays,
      totalSec: local.totalSec,
      uniqueTracks: topTracks.length,
      uniqueArtists: topArtists.length,
      topArtists,
    });
    const persona = buildPersona({
      totalPlays: derivedPlays,
      uniqueTracks: topTracks.length,
      uniqueArtists: topArtists.length,
      uniqueAlbums: topAlbums.length,
      peakHour: local.peakHour,
      hasHourData: false,
      daypartShares: local.daypartShares,
      topTrack: topTracks[0],
      topArtist: topArtists[0],
      currentStreak: local.currentStreak,
    });

    return {
      ...local,
      totalPlays: derivedPlays,
      uniqueTracks: topTracks.length,
      uniqueArtists: topArtists.length,
      uniqueAlbums: topAlbums.length,
      topTracks,
      topArtists,
      topAlbums,
      discoveryMetrics,
      persona,
      mergedNetease: true,
      ncmCount: ncmItems.length,
    };
  }

  return {
    ...local,
    uniqueTracks: Math.max(local.uniqueTracks, topTracks.length),
    uniqueArtists: Math.max(local.uniqueArtists, topArtists.length),
    uniqueAlbums: Math.max(local.uniqueAlbums, topAlbums.length),
    topTracks,
    topArtists,
    topAlbums,
    mergedNetease: true,
    ncmCount: ncmItems.length,
  };
}
