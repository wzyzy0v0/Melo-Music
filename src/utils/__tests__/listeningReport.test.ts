import { describe, expect, it } from 'vitest';
import type { ListeningStats } from '../../types/music';
import { computeLocalReport, formatLocalDateKey, mergeNeteaseRecord } from '../listeningReport';

function makeLocalTs(daysAgo: number, hour: number): number {
  const d = new Date('2026-12-27T12:00:00');
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, 15, 0, 0);
  return d.getTime();
}

describe('computeLocalReport', () => {
  const nowMs = new Date('2026-12-27T15:00:00').getTime();

  it('兼容没有 events 数组的老持久化数据', () => {
    const legacy: ListeningStats = {
      totalPlays: 12,
      totalSec: 2400,
      tracks: {
        ncm_1: {
          id: 'ncm_1',
          title: '太聪明',
          artist: '陈绮贞',
          album: 'Groupies吉他手',
          coverUrl: 'https://example.com/1.jpg',
          source: 'netease',
          playCount: 8,
          totalSec: 1600,
          lastPlayedAt: nowMs,
        },
        ncm_2: {
          id: 'ncm_2',
          title: '旅行的意义',
          artist: '陈绮贞',
          album: '华丽的冒险',
          coverUrl: 'https://example.com/2.jpg',
          source: 'netease',
          playCount: 4,
          totalSec: 800,
          lastPlayedAt: nowMs - 86400_000,
        },
      },
      artists: {
        陈绮贞: { name: '陈绮贞', playCount: 12, totalSec: 2400 },
      },
      sources: { netease: 12 },
    };

    const report = computeLocalReport(legacy, 'all', nowMs);
    expect(report.totalPlays).toBe(12);
    expect(report.totalSec).toBe(2400);
    expect(report.uniqueAlbums).toBe(2);
    expect(report.topTracks[0].title).toBe('太聪明');
    expect(report.topAlbums.length).toBe(2);
    expect(report.heatmap.length).toBe(112);
    expect(report.weekdays.length).toBe(7);
    expect(report.dailyTrend.length).toBe(12);
    expect(report.discoveryMetrics.nextMilestone.target).toBe(20);
    expect(report.persona.badge).toBe('单曲循环控');
  });

  it('按周期过滤 events 并准确计算连续天数与深夜人格', () => {
    const daily: Record<string, { plays: number; sec: number }> = {
      [formatLocalDateKey(makeLocalTs(0, 1))]: { plays: 2, sec: 400 },
      [formatLocalDateKey(makeLocalTs(1, 2))]: { plays: 2, sec: 400 },
      [formatLocalDateKey(makeLocalTs(2, 1))]: { plays: 1, sec: 200 },
      [formatLocalDateKey(makeLocalTs(10, 1))]: { plays: 1, sec: 200 },
    };

    const stats: ListeningStats = {
      totalPlays: 6,
      totalSec: 1200,
      tracks: {},
      artists: {},
      sources: {},
      daily,
      events: [
        {
          id: 'ncm_1',
          rawId: '1',
          title: '夜曲',
          artist: '周杰伦',
          album: '十一月的萧邦',
          coverUrl: '',
          source: 'netease',
          ts: makeLocalTs(0, 1),
          durationSec: 200,
        },
        {
          id: 'ncm_1',
          rawId: '1',
          title: '夜曲',
          artist: '周杰伦',
          album: '十一月的萧邦',
          coverUrl: '',
          source: 'netease',
          ts: makeLocalTs(2, 2),
          durationSec: 200,
        },
        {
          id: 'ncm_2',
          rawId: '2',
          title: '旧歌',
          artist: '林俊杰',
          album: '曹操',
          coverUrl: '',
          source: 'netease',
          ts: makeLocalTs(20, 14),
          durationSec: 220,
        },
      ],
    };

    const r7 = computeLocalReport(stats, '7d', nowMs);
    expect(r7.totalPlays).toBe(2);
    expect(r7.totalSec).toBe(400);
    expect(r7.uniqueTracks).toBe(1);
    expect(r7.currentStreak).toBe(3);
    expect(r7.longestStreak).toBe(3);
    expect(r7.persona.badge).toBe('深夜漫游者');
    expect(r7.daypartShares.find((d) => d.key === 'night')?.pct).toBe(100);

    const r30 = computeLocalReport(stats, '30d', nowMs);
    expect(r30.totalPlays).toBe(3);
    expect(r30.uniqueTracks).toBe(2);
  });

  it('老数据无 daily/events 时自动按 lastPlayedAt 回填趋势并支持网易云排行融合', () => {
    const legacy: ListeningStats = {
      totalPlays: 5,
      totalSec: 900,
      tracks: {
        ncm_1: {
          id: 'ncm_1',
          title: '晴天',
          artist: '周杰伦',
          album: '叶惠美',
          coverUrl: '',
          source: 'netease',
          playCount: 5,
          totalSec: 900,
          lastPlayedAt: nowMs,
        },
      },
      artists: { 周杰伦: { name: '周杰伦', playCount: 5, totalSec: 900 } },
      sources: { netease: 5 },
    };

    const r30 = computeLocalReport(legacy, '30d', nowMs);
    expect(r30.totalPlays).toBe(5);
    expect(r30.dailyTrend.some((p) => p.plays > 0)).toBe(true);

    const merged = mergeNeteaseRecord(r30, [
      {
        playCount: 12,
        score: 100,
        track: {
          id: 'ncm_1',
          rawId: '1',
          source: 'netease',
          title: '晴天',
          artist: '周杰伦',
          artists: [{ id: '6452', name: '周杰伦' }],
          album: '叶惠美',
          albumId: '18905',
          durationMs: 269000,
          coverUrl: 'https://example.com/c.jpg',
        },
      },
      {
        playCount: 6,
        score: 80,
        track: {
          id: 'ncm_9',
          rawId: '9',
          source: 'netease',
          title: '稻香',
          artist: '周杰伦',
          artists: [{ id: '6452', name: '周杰伦' }],
          album: '魔杰座',
          albumId: '18918',
          durationMs: 223000,
          coverUrl: 'https://example.com/d.jpg',
        },
      },
    ]);

    expect(merged.mergedNetease).toBe(true);
    expect(merged.topTracks.length).toBe(2);
    expect(merged.topTracks[0].playCount).toBe(12);
    expect(merged.topTracks[0].artistId).toBe('6452');
    expect(merged.topAlbums.length).toBe(2);
  });
});
