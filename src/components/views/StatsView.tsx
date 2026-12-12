import React, { useMemo } from 'react';
import { Button } from '@fluentui/react-components';
import { Delete16Regular, Play16Filled } from '@fluentui/react-icons';
import { audioEngine } from '../../services/audioEngine';
import { usePlayerStore } from '../../store/playerStore';
import type { Track } from '../../types/music';

function formatDurationHuman(totalSec: number): string {
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  if (h > 0) return `${h} 小时 ${m} 分钟`;
  if (m > 0) return `${m} 分钟`;
  return `${Math.max(0, Math.floor(totalSec))} 秒`;
}

const SOURCE_LABELS: Record<string, string> = {
  local: '本地音乐',
  netease: '网易云音乐',
  qq: 'QQ 音乐',
  apple: 'Apple Music',
  lx: 'LX 音源',
};

export const StatsView: React.FC = () => {
  const stats = usePlayerStore((s) => s.listeningStats);
  const clearListeningStats = usePlayerStore((s) => s.clearListeningStats);
  const showToast = usePlayerStore((s) => s.showToast);

  const topTracks = useMemo(
    () =>
      Object.values(stats.tracks)
        .sort((a, b) => b.playCount - a.playCount || b.totalSec - a.totalSec)
        .slice(0, 15),
    [stats.tracks]
  );

  const topArtists = useMemo(
    () =>
      Object.values(stats.artists)
        .sort((a, b) => b.playCount - a.playCount || b.totalSec - a.totalSec)
        .slice(0, 10),
    [stats.artists]
  );

  const sourceEntries = useMemo(
    () => Object.entries(stats.sources).sort((a, b) => b[1] - a[1]),
    [stats.sources]
  );

  const maxTrackPlays = topTracks[0]?.playCount || 1;
  const maxArtistPlays = topArtists[0]?.playCount || 1;
  const totalSourcePlays = sourceEntries.reduce((sum, [, c]) => sum + c, 0) || 1;

  const handlePlayStatTrack = (entry: (typeof topTracks)[number]) => {
    const t: Track = {
      id: entry.id,
      rawId: entry.id.replace(/^(ncm_|qq_|am_|lx_tx_|lx_kw_|lx_kg_|lx_)/, ''),
      source: entry.source,
      title: entry.title,
      artist: entry.artist,
      album: entry.album,
      durationMs: 0,
      coverUrl: entry.coverUrl,
    };
    audioEngine.playTrack(t);
  };

  return (
    <div style={{ maxWidth: 960 }}>
      <div className="win-page-header">
        <h1 className="win-page-title">听歌统计</h1>
        {stats.totalPlays > 0 && (
          <Button
            appearance="subtle"
            size="small"
            icon={<Delete16Regular />}
            onClick={() => {
              clearListeningStats();
              showToast('已清空听歌统计');
            }}
          >
            清空记录
          </Button>
        )}
      </div>

      {/* Overview Cards */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: 12,
          marginBottom: 20,
        }}
      >
        <div className="win-card">
          <div style={{ fontSize: 12, color: 'var(--win-text-secondary)' }}>累计听歌时长</div>
          <div style={{ fontSize: 22, fontWeight: 700, marginTop: 6 }}>
            {formatDurationHuman(stats.totalSec)}
          </div>
        </div>
        <div className="win-card">
          <div style={{ fontSize: 12, color: 'var(--win-text-secondary)' }}>累计播放次数</div>
          <div style={{ fontSize: 22, fontWeight: 700, marginTop: 6 }}>{stats.totalPlays}</div>
        </div>
        <div className="win-card">
          <div style={{ fontSize: 12, color: 'var(--win-text-secondary)' }}>听过曲目</div>
          <div style={{ fontSize: 22, fontWeight: 700, marginTop: 6 }}>
            {Object.keys(stats.tracks).length}
          </div>
        </div>
        <div className="win-card">
          <div style={{ fontSize: 12, color: 'var(--win-text-secondary)' }}>最常听歌手</div>
          <div className="win-ellipsis" style={{ fontSize: 20, fontWeight: 700, marginTop: 6 }}>
            {topArtists[0]?.name || '—'}
          </div>
        </div>
      </div>

      {stats.totalPlays === 0 ? (
        <div className="win-card" style={{ textAlign: 'center', padding: 40, color: 'var(--win-text-secondary)' }}>
          暂无播放记录
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: '1.35fr 1fr', gap: 16 }}>
          {/* Top Tracks */}
          <section className="win-card">
            <h3 style={{ margin: '0 0 14px', fontSize: 15 }}>最常听单曲</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {topTracks.map((tr, i) => (
                <div
                  key={tr.id}
                  style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}
                  onClick={() => handlePlayStatTrack(tr)}
                >
                  <span style={{ width: 20, fontSize: 12, color: 'var(--win-text-tertiary)', textAlign: 'right' }}>
                    {i + 1}
                  </span>
                  {tr.coverUrl && (
                    <img
                      src={tr.coverUrl}
                      alt=""
                      style={{ width: 34, height: 34, borderRadius: 6, objectFit: 'cover', flexShrink: 0 }}
                    />
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="win-ellipsis" style={{ fontSize: 13, fontWeight: 600 }}>
                      {tr.title}
                    </div>
                    <div className="win-ellipsis" style={{ fontSize: 11.5, color: 'var(--win-text-secondary)' }}>
                      {tr.artist}
                    </div>
                    <div
                      style={{
                        height: 3,
                        borderRadius: 99,
                        background: 'var(--win-stroke)',
                        marginTop: 4,
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          height: '100%',
                          width: `${(tr.playCount / maxTrackPlays) * 100}%`,
                          background: 'var(--win-accent)',
                        }}
                      />
                    </div>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', flexShrink: 0 }}>
                    {tr.playCount} 次
                  </div>
                  <Play16Filled style={{ color: 'var(--win-accent)', flexShrink: 0 }} />
                </div>
              ))}
            </div>
          </section>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Top Artists */}
            <section className="win-card">
              <h3 style={{ margin: '0 0 14px', fontSize: 15 }}>最常听歌手</h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {topArtists.map((ar) => (
                  <div key={ar.name}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                      <span className="win-ellipsis">{ar.name}</span>
                      <span style={{ color: 'var(--win-text-secondary)' }}>{ar.playCount} 次</span>
                    </div>
                    <div
                      style={{
                        height: 4,
                        borderRadius: 99,
                        background: 'var(--win-stroke)',
                        marginTop: 4,
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          height: '100%',
                          width: `${(ar.playCount / maxArtistPlays) * 100}%`,
                          background: 'var(--win-accent)',
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* Source Distribution */}
            <section className="win-card">
              <h3 style={{ margin: '0 0 14px', fontSize: 15 }}>音源分布</h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {sourceEntries.map(([src, count]) => (
                  <div key={src}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                      <span>{SOURCE_LABELS[src] || src}</span>
                      <span style={{ color: 'var(--win-text-secondary)' }}>
                        {Math.round((count / totalSourcePlays) * 100)}% ({count})
                      </span>
                    </div>
                    <div
                      style={{
                        height: 4,
                        borderRadius: 99,
                        background: 'var(--win-stroke)',
                        marginTop: 4,
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          height: '100%',
                          width: `${(count / totalSourcePlays) * 100}%`,
                          background: 'var(--win-accent)',
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
};
