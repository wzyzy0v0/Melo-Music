import React, { useEffect, useMemo, useState } from 'react';
import { Button } from '@fluentui/react-components';
import {
  CloudCheckmark16Regular,
  Delete16Regular,
  Image16Regular,
  MusicNote224Regular,
  Play16Filled,
} from '@fluentui/react-icons';
import { neteaseApi } from '../../services/api';
import { audioEngine } from '../../services/audioEngine';
import { usePlayerStore } from '../../store/playerStore';
import type { Track } from '../../types/music';
import {
  REPORT_PERIOD_LABELS,
  computeLocalReport,
  formatDurationHuman,
  formatRelativeTime,
  mergeNeteaseRecord,
  type ReportPeriod,
} from '../../utils/listeningReport';
import { exportListeningPosterPng } from '../../utils/reportExport';
import {
  ListeningClockSvg,
  MetricRingSvg,
  TrendAreaChartSvg,
  WeekdayBarsSvg,
} from './report/ReportCharts';

const SOURCE_LABELS: Record<string, string> = {
  local: '本地音乐',
  netease: '网易云音乐',
  lx: 'LX 音源',
};

const PERIOD_KEYS: ReportPeriod[] = ['7d', '30d', '90d', 'year', 'all'];

interface NeteaseRecordItem {
  playCount: number;
  score: number;
  track: Track;
}

export const StatsView: React.FC = () => {
  const stats = usePlayerStore((s) => s.listeningStats);
  const clearListeningStats = usePlayerStore((s) => s.clearListeningStats);
  const neteaseProfile = usePlayerStore((s) => s.neteaseProfile);
  const sidecarOnline = usePlayerStore((s) => s.sidecarOnline);
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const showToast = usePlayerStore((s) => s.showToast);

  const [period, setPeriod] = useState<ReportPeriod>('30d');
  const [activityTab, setActivityTab] = useState<'trend' | 'heatmap'>('trend');
  const [listTab, setListTab] = useState<'tracks' | 'albums'>('tracks');
  const [exportingPoster, setExportingPoster] = useState(false);
  const [hoverCell, setHoverCell] = useState<{ date: string; plays: number; sec: number } | null>(
    null
  );

  // Silently merge NetEase listening record when logged in (7d -> week, others -> all-time)
  const [ncmWeek, setNcmWeek] = useState<NeteaseRecordItem[]>([]);
  const [ncmAll, setNcmAll] = useState<NeteaseRecordItem[]>([]);

  useEffect(() => {
    if (!neteaseProfile || !sidecarOnline) {
      setNcmWeek([]);
      setNcmAll([]);
      return;
    }
    let cancelled = false;
    Promise.all([
      neteaseApi.userRecord({ uid: neteaseProfile.userId, type: 1 }).catch(() => ({ items: [] })),
      neteaseApi.userRecord({ uid: neteaseProfile.userId, type: 0 }).catch(() => ({ items: [] })),
    ]).then(([weekRes, allRes]) => {
      if (cancelled) return;
      setNcmWeek(weekRes.items || []);
      setNcmAll(allRes.items || []);
    });
    return () => {
      cancelled = true;
    };
  }, [neteaseProfile?.userId, sidecarOnline]);

  const localReport = useMemo(() => computeLocalReport(stats, period), [stats, period]);
  const ncmForPeriod = period === '7d' ? ncmWeek : ncmAll;
  const report = useMemo(
    () => mergeNeteaseRecord(localReport, ncmForPeriod),
    [localReport, ncmForPeriod]
  );

  const washCoverUrl =
    report.topTracks[0]?.coverUrl ||
    report.topAlbums[0]?.coverUrl ||
    neteaseProfile?.avatarUrl ||
    '';

  const canExport = report.totalPlays > 0 || report.topTracks.length > 0;

  const handleExportPoster = async () => {
    if (exportingPoster || !canExport) return;
    setExportingPoster(true);
    try {
      await exportListeningPosterPng({
        periodLabel: REPORT_PERIOD_LABELS[period],
        sourceLabel: report.mergedNetease ? 'Melo · 已融合网易云' : 'Melo 听歌报告',
        persona: report.persona,
        kpis: [
          {
            label: '聆听时长',
            value: report.totalSec > 0 ? formatDurationHuman(report.totalSec) : '统计中',
          },
          { label: '播放次数', value: `${report.totalPlays} 次` },
          { label: '连续听歌', value: `${report.currentStreak} 天` },
          { label: '曲目 / 歌手', value: `${report.uniqueTracks} / ${report.uniqueArtists}` },
        ],
        topTracks: report.topTracks.slice(0, 3),
        topArtists: report.topArtists.slice(0, 5),
        coverUrl: report.topTracks[0]?.coverUrl,
      });
      showToast('已导出听歌报告海报 PNG');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : '导出海报失败');
    } finally {
      setExportingPoster(false);
    }
  };

  const handlePlayReportTrack = (t: {
    id: string;
    rawId: string;
    source: Track['source'];
    title: string;
    artist: string;
    album: string;
    albumId?: string;
    coverUrl: string;
  }) => {
    audioEngine.playTrack({
      id: t.id,
      rawId: t.rawId,
      source: t.source,
      title: t.title,
      artist: t.artist,
      album: t.album,
      albumId: t.albumId,
      durationMs: 0,
      coverUrl: t.coverUrl,
    });
  };

  const heatmapCols = useMemo(() => {
    const cols: Array<typeof report.heatmap> = [];
    for (let i = 0; i < report.heatmap.length; i += 7) {
      cols.push(report.heatmap.slice(i, i + 7));
    }
    return cols;
  }, [report.heatmap]);

  const maxTrackPlays = report.topTracks[0]?.playCount || 1;
  const maxAlbumPlays = report.topAlbums[0]?.playCount || 1;
  const topTrack = report.topTracks[0];
  const topArtist = report.topArtists[0];
  const dm = report.discoveryMetrics;
  const weekdayNames = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

  return (
    <div className="ambient-page-shell">
      {washCoverUrl && (
        <div className="ambient-page-wash" aria-hidden="true">
          <div
            className="ambient-page-wash-img"
            style={{ backgroundImage: `url("${washCoverUrl}")` }}
          />
        </div>
      )}

      <div className="ambient-page-inner report-page-wide">
        {/* Unified Single Header */}
        <div className="report-header">
          <div className="report-header-left">
            <h1 className="win-page-title" style={{ margin: 0 }}>
              听歌报告
            </h1>
            {report.mergedNetease ? (
              <span className="report-sync-badge">
                <CloudCheckmark16Regular />
                已融合网易云排行
              </span>
            ) : !neteaseProfile ? (
              <button
                type="button"
                className="report-sync-link"
                onClick={() => setActiveTab('netease')}
              >
                登录网易云同步排行
              </button>
            ) : null}
          </div>

          <div className="report-header-actions">
            <Button
              appearance="subtle"
              size="small"
              icon={<Image16Regular />}
              disabled={!canExport || exportingPoster}
              onClick={handleExportPoster}
            >
              {exportingPoster ? '生成中…' : '导出报告海报'}
            </Button>
            {stats.totalPlays > 0 && (
              <Button
                appearance="subtle"
                size="small"
                icon={<Delete16Regular />}
                onClick={() => {
                  clearListeningStats();
                  showToast('已清空本地听歌记录');
                }}
              >
                清空记录
              </Button>
            )}
          </div>
        </div>

        <div className="report-period-row">
          {PERIOD_KEYS.map((key) => (
            <button
              key={key}
              type="button"
              className={`detail-filter-chip ${period === key ? 'is-active' : ''}`}
              onClick={() => setPeriod(key)}
            >
              {REPORT_PERIOD_LABELS[key]}
            </button>
          ))}
        </div>

        {/* Bento Hero Row: Persona Card + Dual Spotlight Cards */}
        <div className="bento-hero-grid">
          <section className="report-glass-card bento-persona-card">
            <div className="bento-persona-top">
              <span className="bento-badge">{report.persona.badge}</span>
              <span className="bento-period-tag">{REPORT_PERIOD_LABELS[period]}</span>
            </div>
            <h2 className="bento-persona-title">{report.persona.title}</h2>
            <p className="bento-persona-summary">
              {report.persona.summary}
              {dm.albumsEquivalent >= 0.5 && (
                <span>
                  {' '}
                  累计时长相当于完整听完 <strong>{dm.albumsEquivalent}</strong> 张专辑。
                </span>
              )}
            </p>

            {/* Milestone Progress Bar */}
            <div className="bento-milestone">
              <div className="bento-milestone-head">
                <span>{dm.nextMilestone.label}</span>
                <span>
                  {dm.nextMilestone.current} / {dm.nextMilestone.target} ({dm.nextMilestone.pct}%)
                </span>
              </div>
              <div className="bento-milestone-track">
                <div style={{ width: `${dm.nextMilestone.pct}%` }} />
              </div>
            </div>

            {/* 4 Big Numeric KPIs */}
            <div className="bento-kpi-strip">
              <div>
                <div className="bento-kpi-val">
                  {report.totalSec > 0 ? formatDurationHuman(report.totalSec) : '—'}
                </div>
                <div className="bento-kpi-lbl">聆听时长</div>
              </div>
              <div>
                <div className="bento-kpi-val">{report.totalPlays}</div>
                <div className="bento-kpi-lbl">播放次数</div>
              </div>
              <div>
                <div className="bento-kpi-val">{report.currentStreak} 天</div>
                <div className="bento-kpi-lbl">
                  连续听歌
                  {report.longestStreak > report.currentStreak
                    ? ` · 最长 ${report.longestStreak}`
                    : ''}
                </div>
              </div>
              <div>
                <div className="bento-kpi-val">
                  {report.uniqueTracks} / {report.uniqueArtists}
                </div>
                <div className="bento-kpi-lbl">曲目 / 歌手</div>
              </div>
            </div>
          </section>

          <div className="bento-spotlight-col">
            <section
              className={`report-glass-card bento-spotlight-card ${topTrack ? 'is-clickable' : ''}`}
              onClick={() => topTrack && handlePlayReportTrack(topTrack)}
            >
              <div className="bento-spot-cover">
                {topTrack?.coverUrl ? (
                  <img src={topTrack.coverUrl} alt={topTrack.title} />
                ) : (
                  <MusicNote224Regular style={{ fontSize: 28, opacity: 0.4 }} />
                )}
                {topTrack && (
                  <span className="bento-spot-play">
                    <Play16Filled />
                  </span>
                )}
              </div>
              <div className="bento-spot-info">
                <span className="bento-spot-label">本期最爱单曲</span>
                <div className="bento-spot-title win-ellipsis">
                  {topTrack ? topTrack.title : '等待播放'}
                </div>
                <div className="bento-spot-sub win-ellipsis">
                  {topTrack
                    ? `${topTrack.artist} · ${topTrack.playCount} 次`
                    : '播放几首歌后自动生成'}
                </div>
              </div>
            </section>

            <section
              className={`report-glass-card bento-spotlight-card ${topArtist ? 'is-clickable' : ''}`}
              onClick={() =>
                topArtist &&
                openDetail({
                  type: 'artist',
                  id: topArtist.artistId || '',
                  name: topArtist.name,
                  coverUrl: topArtist.coverUrl,
                  source: 'netease',
                })
              }
            >
              <div className="bento-spot-cover is-round">
                {topArtist?.coverUrl ? (
                  <img src={topArtist.coverUrl} alt={topArtist.name} />
                ) : (
                  <MusicNote224Regular style={{ fontSize: 28, opacity: 0.4 }} />
                )}
              </div>
              <div className="bento-spot-info">
                <span className="bento-spot-label">本期本命歌手</span>
                <div className="bento-spot-title win-ellipsis">
                  {topArtist ? topArtist.name : '等待发现'}
                </div>
                <div className="bento-spot-sub win-ellipsis">
                  {topArtist
                    ? topArtist.totalSec > 0
                      ? `${topArtist.playCount} 次 · ${formatDurationHuman(topArtist.totalSec)}`
                      : `${topArtist.playCount} 次`
                    : '点击进入歌手主页'}
                </div>
              </div>
            </section>
          </div>
        </div>

        {/* Activity Timeline: Crisp Trend Area Chart / 16-Week Heatmap */}
        <section className="report-glass-card report-block">
          <div className="report-card-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
              <h3>聆听活跃轨迹</h3>
              <div className="win-detail-seg" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activityTab === 'trend'}
                  className={activityTab === 'trend' ? 'is-active' : ''}
                  onClick={() => setActivityTab('trend')}
                >
                  趋势曲线
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activityTab === 'heatmap'}
                  className={activityTab === 'heatmap' ? 'is-active' : ''}
                  onClick={() => setActivityTab('heatmap')}
                >
                  16 周日历热力图
                </button>
              </div>
            </div>
            <span className="report-card-meta">
              {activityTab === 'heatmap' && hoverCell
                ? `${hoverCell.date} · ${hoverCell.plays} 次 · ${formatDurationHuman(hoverCell.sec)}`
                : report.avgDailySec > 0
                ? `日均 ${formatDurationHuman(report.avgDailySec)}`
                : '自动按日记录'}
            </span>
          </div>

          {activityTab === 'trend' ? (
            <TrendAreaChartSvg data={report.dailyTrend} />
          ) : (
            <div className="report-heatmap-wrap">
              <div className="report-heatmap-grid">
                {heatmapCols.map((col, ci) => (
                  <div key={ci} className="report-heatmap-col">
                    {col.map((cell) => (
                      <div
                        key={cell.date}
                        className={`report-heatmap-cell lvl-${cell.level}`}
                        title={`${cell.date}：${cell.plays} 次`}
                        onMouseEnter={() =>
                          setHoverCell({
                            date: cell.date,
                            plays: cell.plays,
                            sec: cell.sec,
                          })
                        }
                        onMouseLeave={() => setHoverCell(null)}
                      />
                    ))}
                  </div>
                ))}
              </div>
              <div className="report-heatmap-legend">
                <span>少</span>
                <i className="report-heatmap-cell lvl-0" />
                <i className="report-heatmap-cell lvl-1" />
                <i className="report-heatmap-cell lvl-2" />
                <i className="report-heatmap-cell lvl-3" />
                <i className="report-heatmap-cell lvl-4" />
                <span>多</span>
              </div>
            </div>
          )}
        </section>

        {/* 3-Column Deep Insights */}
        <div className="report-insights-3">
          <section className="report-glass-card">
            <div className="report-card-head">
              <h3>24 小时听歌时钟</h3>
              <span className="report-card-meta">
                峰值 {String(report.peakHour).padStart(2, '0')}:00
              </span>
            </div>
            <ListeningClockSvg hours={report.hours} peakHour={report.peakHour} />
            <div className="report-daypart-row">
              {report.daypartShares.map((dp) => (
                <div key={dp.key} className="report-daypart-item">
                  <span className="report-daypart-label">{dp.label}</span>
                  <span className="report-daypart-pct">{dp.pct}%</span>
                </div>
              ))}
            </div>
          </section>

          <section className="report-glass-card report-flex-col">
            <div className="report-card-head">
              <h3>每周听歌节律</h3>
              <span className="report-card-meta">
                最爱 {weekdayNames[report.peakWeekday]}
              </span>
            </div>
            <WeekdayBarsSvg weekdays={report.weekdays} peakWeekday={report.peakWeekday} />
          </section>

          <section className="report-glass-card report-flex-col">
            <div className="report-card-head">
              <h3>口味 DNA 与来源</h3>
            </div>
            <div className="report-rings-row">
              <MetricRingSvg
                pct={dm.diversityScore}
                label="探索度"
                valueText={`${dm.diversityScore}`}
              />
              <MetricRingSvg
                pct={dm.top3ArtistSharePct}
                label="Top3 集中度"
                valueText={`${dm.top3ArtistSharePct}%`}
                accentColor="#8B5CF6"
              />
              <MetricRingSvg
                pct={Math.min(100, Math.round(dm.repeatIndex * 22))}
                label="复听倍数"
                valueText={`${dm.repeatIndex}×`}
                accentColor="#10B981"
              />
            </div>
            {report.sourceBreakdown.length > 0 && (
              <div className="report-source-list" style={{ marginTop: 14 }}>
                {report.sourceBreakdown.map((item) => (
                  <div key={item.source}>
                    <div className="report-source-row">
                      <span>{SOURCE_LABELS[item.source] || item.source}</span>
                      <span className="report-card-meta">
                        {item.pct}% ({item.count})
                      </span>
                    </div>
                    <div className="report-rank-bar" style={{ marginTop: 4 }}>
                      <div style={{ width: `${item.pct}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Top Artists 5-column flat circle grid */}
        {report.topArtists.length > 0 && (
          <section className="detail-section report-block">
            <div className="detail-section-head">
              <h2>最爱歌手</h2>
            </div>
            <div className="detail-artist-grid-5">
              {report.topArtists.slice(0, 10).map((ar) => (
                <div
                  key={ar.name}
                  className="detail-simi-flat-card"
                  onClick={() =>
                    openDetail({
                      type: 'artist',
                      id: ar.artistId || '',
                      name: ar.name,
                      coverUrl: ar.coverUrl,
                      source: 'netease',
                    })
                  }
                >
                  <div className="detail-simi-flat-avatar">
                    {ar.coverUrl ? (
                      <img src={ar.coverUrl} alt={ar.name} loading="lazy" decoding="async" />
                    ) : (
                      <MusicNote224Regular style={{ fontSize: 34, opacity: 0.4 }} />
                    )}
                  </div>
                  <div className="detail-simi-flat-name win-ellipsis">{ar.name}</div>
                  <div className="detail-simi-flat-meta">{ar.playCount} 次</div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Bottom 2-Column: Ranked Tracks / Albums + Recent Timeline */}
        <div className="report-main-grid">
          <section className="report-glass-card">
            <div className="report-card-head">
              <div className="win-detail-seg" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={listTab === 'tracks'}
                  className={listTab === 'tracks' ? 'is-active' : ''}
                  onClick={() => setListTab('tracks')}
                >
                  热门单曲 ({Math.min(15, report.topTracks.length)})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={listTab === 'albums'}
                  className={listTab === 'albums' ? 'is-active' : ''}
                  onClick={() => setListTab('albums')}
                >
                  最爱专辑 ({Math.min(15, report.topAlbums.length)})
                </button>
              </div>
            </div>

            {listTab === 'tracks' ? (
              report.topTracks.length === 0 ? (
                <div className="detail-comments-empty">暂无单曲排行数据</div>
              ) : (
                <div className="report-rank-list">
                  {report.topTracks.slice(0, 15).map((tr, i) => (
                    <div
                      key={`${tr.id}_${i}`}
                      className="report-rank-row"
                      onClick={() => handlePlayReportTrack(tr)}
                    >
                      <span className={`report-rank-idx ${i < 3 ? 'is-top' : ''}`}>
                        {i + 1}
                      </span>
                      {tr.coverUrl ? (
                        <img className="report-rank-cover" src={tr.coverUrl} alt="" />
                      ) : (
                        <div className="report-rank-cover report-rank-cover-empty" />
                      )}
                      <div className="report-rank-body">
                        <div className="report-rank-title win-ellipsis">{tr.title}</div>
                        <div className="report-rank-sub win-ellipsis">
                          <span
                            className="report-inline-link"
                            onClick={(e) => {
                              e.stopPropagation();
                              openDetail({
                                type: 'artist',
                                id: tr.artistId || '',
                                name: tr.artist.split('/')[0].trim(),
                                source: 'netease',
                              });
                            }}
                          >
                            {tr.artist}
                          </span>
                          {tr.album && (
                            <>
                              {' · '}
                              <span
                                className="report-inline-link"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openDetail({
                                    type: 'album',
                                    id: tr.albumId || '',
                                    name: tr.album,
                                    coverUrl: tr.coverUrl,
                                    source: tr.albumId ? 'netease' : 'local',
                                  });
                                }}
                              >
                                {tr.album}
                              </span>
                            </>
                          )}
                        </div>
                        <div className="report-rank-bar">
                          <div style={{ width: `${(tr.playCount / maxTrackPlays) * 100}%` }} />
                        </div>
                      </div>
                      <div className="report-rank-val">{tr.playCount} 次</div>
                      <Play16Filled className="report-rank-play" />
                    </div>
                  ))}
                </div>
              )
            ) : report.topAlbums.length === 0 ? (
              <div className="detail-comments-empty">暂无专辑排行数据</div>
            ) : (
              <div className="report-rank-list">
                {report.topAlbums.slice(0, 15).map((al, i) => (
                  <div
                    key={al.key}
                    className="report-rank-row"
                    onClick={() =>
                      openDetail({
                        type: 'album',
                        id: al.albumId || '',
                        name: al.name,
                        coverUrl: al.coverUrl,
                        source: al.albumId ? 'netease' : 'local',
                      })
                    }
                  >
                    <span className={`report-rank-idx ${i < 3 ? 'is-top' : ''}`}>
                      {i + 1}
                    </span>
                    {al.coverUrl ? (
                      <img className="report-rank-cover" src={al.coverUrl} alt="" />
                    ) : (
                      <div className="report-rank-cover report-rank-cover-empty" />
                    )}
                    <div className="report-rank-body">
                      <div className="report-rank-title win-ellipsis">{al.name}</div>
                      <div className="report-rank-sub win-ellipsis">{al.artist}</div>
                      <div className="report-rank-bar">
                        <div style={{ width: `${(al.playCount / maxAlbumPlays) * 100}%` }} />
                      </div>
                    </div>
                    <div className="report-rank-val">{al.playCount} 次</div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="report-glass-card">
            <div className="report-card-head">
              <h3>最近播放时间轴</h3>
            </div>
            {report.recentEvents.length === 0 ? (
              <div className="detail-comments-empty">
                {report.totalPlays > 0
                  ? '播放新曲目后将在此记录精确播放时间轴'
                  : '暂无最近播放明细'}
              </div>
            ) : (
              <div className="report-timeline-list">
                {report.recentEvents.slice(0, 14).map((ev, i) => (
                  <div
                    key={`${ev.id}_${ev.ts}_${i}`}
                    className="report-timeline-item"
                    onClick={() => handlePlayReportTrack(ev)}
                  >
                    <div className="report-timeline-dot" />
                    <div className="report-timeline-main">
                      <div className="win-ellipsis report-timeline-title">{ev.title}</div>
                      <div className="win-ellipsis report-timeline-sub">{ev.artist}</div>
                    </div>
                    <span className="report-timeline-time">{formatRelativeTime(ev.ts)}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
