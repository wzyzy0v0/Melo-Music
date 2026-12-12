import React, { useEffect, useState } from 'react';
import { Button } from '@fluentui/react-components';
import {
  ChevronRight16Regular,
  Cloud20Regular,
  Folder20Regular,
  MusicNote120Regular,
  MusicNote220Regular,
  Play20Filled,
  PlugConnected20Regular,
} from '@fluentui/react-icons';
import { neteaseApi } from '../../services/api';
import { audioEngine } from '../../services/audioEngine';
import { usePlayerStore } from '../../store/playerStore';
import { TrackTable } from '../TrackTable';

export const HomeView: React.FC = () => {
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const localTracks = usePlayerStore((s) => s.localTracks);
  const recentTracks = usePlayerStore((s) => s.recentTracks);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const neteaseProfile = usePlayerStore((s) => s.neteaseProfile);
  const neteaseDailySongs = usePlayerStore((s) => s.neteaseDailySongs);
  const setNeteaseDailySongs = usePlayerStore((s) => s.setNeteaseDailySongs);
  const neteaseRecommendPlaylists = usePlayerStore((s) => s.neteaseRecommendPlaylists);
  const setNeteaseRecommendPlaylists = usePlayerStore((s) => s.setNeteaseRecommendPlaylists);
  const qqProfile = usePlayerStore((s) => s.qqProfile);
  const visibleSources = usePlayerStore((s) => s.visibleSources);
  const appleStatus = usePlayerStore((s) => s.appleStatus);
  const lxSources = usePlayerStore((s) => s.lxSources);
  const activeLxSourceId = usePlayerStore((s) => s.activeLxSourceId);
  const sidecarOnline = usePlayerStore((s) => s.sidecarOnline);

  const [showAllDaily, setShowAllDaily] = useState(false);

  const activeLx = lxSources.find((s) => s.id === activeLxSourceId);
  const todayDay = new Date().getDate();

  useEffect(() => {
    if (!sidecarOnline) return;
    if (neteaseRecommendPlaylists.length === 0) {
      neteaseApi
        .recommendPlaylists()
        .then((list) => setNeteaseRecommendPlaylists(list))
        .catch(() => {});
    }
    if (neteaseProfile && neteaseDailySongs.length === 0) {
      neteaseApi
        .recommendSongs()
        .then((res) => setNeteaseDailySongs(res.songs || []))
        .catch(() => {});
    }
  }, [sidecarOnline, neteaseProfile]);

  return (
    <div>
      <div className="win-page-header" style={{ marginBottom: 16 }}>
        <h1 className="win-page-title">主页</h1>
        {(currentTrack || recentTracks.length > 0) && (
          <Button
            appearance="primary"
            icon={<Play20Filled />}
            onClick={() => {
              if (currentTrack) {
                audioEngine.play();
              } else if (recentTracks.length > 0) {
                audioEngine.playTrack(recentTracks[0], recentTracks);
              }
            }}
          >
            继续播放
          </Button>
        )}
      </div>

      {/* Bento Hero: Daily Recommend Banner + 2x2 Source Tiles */}
      <div className="home-bento-grid">
        <div
          className="home-daily-hero"
          onClick={() => {
            if (neteaseDailySongs.length > 0) {
              audioEngine.playTrack(neteaseDailySongs[0], neteaseDailySongs);
            } else {
              setActiveTab('netease');
            }
          }}
        >
          <div className="home-daily-bg">
            {neteaseDailySongs[0]?.coverUrl && (
              <img src={neteaseDailySongs[0].coverUrl} alt="" />
            )}
          </div>
          <div className="home-daily-content">
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <div className="home-date-badge">
                <span style={{ fontSize: 10, opacity: 0.8 }}>TODAY</span>
                <span style={{ fontSize: 26, fontWeight: 800, lineHeight: 1 }}>{todayDay}</span>
              </div>
              <div>
                <div style={{ fontSize: 20, fontWeight: 700 }}>每日推荐</div>
                <div style={{ fontSize: 12.5, opacity: 0.82, marginTop: 2 }}>
                  {neteaseDailySongs.length > 0
                    ? `网易云为你挑选 ${neteaseDailySongs.length} 首好歌`
                    : neteaseProfile
                    ? '正在获取今日推荐…'
                    : '登录网易云解锁每日推荐'}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 18 }}>
              <div style={{ display: 'flex', gap: 6 }}>
                {neteaseDailySongs.slice(0, 4).map((s) => (
                  <img
                    key={s.id}
                    src={s.coverUrl}
                    alt={s.title}
                    style={{
                      width: 40,
                      height: 40,
                      borderRadius: 7,
                      objectFit: 'cover',
                      border: '1px solid rgba(255,255,255,0.28)',
                    }}
                  />
                ))}
              </div>
              <Button
                appearance="primary"
                size="small"
                icon={<Play20Filled />}
                onClick={(e) => {
                  e.stopPropagation();
                  if (neteaseDailySongs.length > 0) {
                    audioEngine.playTrack(neteaseDailySongs[0], neteaseDailySongs);
                  } else {
                    setActiveTab('netease');
                  }
                }}
              >
                {neteaseDailySongs.length > 0 ? '播放日推' : '去登录'}
              </Button>
            </div>
          </div>
        </div>

        {/* Source Cards (auto-adapt to visibleSources) */}
        <div className="home-source-grid">
          <div className="win-card win-card-interactive" onClick={() => setActiveTab('local')}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <Folder20Regular style={{ color: 'var(--win-accent)' }} />
              <span style={{ fontWeight: 600 }}>本地音乐</span>
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--win-text-secondary)' }}>
              {localTracks.length} 首无损曲目
            </div>
          </div>

          {visibleSources.netease && (
            <div className="win-card win-card-interactive" onClick={() => setActiveTab('netease')}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                <Cloud20Regular style={{ color: '#ff6b6b' }} />
                <span style={{ fontWeight: 600 }}>网易云音乐</span>
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--win-text-secondary)' }}>
                {neteaseProfile ? neteaseProfile.nickname : '未登录'}
              </div>
            </div>
          )}

          {visibleSources.qq && (
            <div className="win-card win-card-interactive" onClick={() => setActiveTab('qq')}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                <MusicNote120Regular style={{ color: '#10b981' }} />
                <span style={{ fontWeight: 600 }}>QQ 音乐</span>
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--win-text-secondary)' }}>
                {qqProfile ? qqProfile.nickname : '未登录'}
              </div>
            </div>
          )}

          {visibleSources.apple && (
            <div className="win-card win-card-interactive" onClick={() => setActiveTab('apple')}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                <MusicNote220Regular style={{ color: '#ff4d67' }} />
                <span style={{ fontWeight: 600 }}>Apple Music</span>
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--win-text-secondary)' }}>
                {appleStatus?.authorized
                  ? '已登录'
                  : appleStatus?.bridgeConnected
                  ? '已连接'
                  : '未登录'}
              </div>
            </div>
          )}

          {visibleSources.lx && (
            <div className="win-card win-card-interactive" onClick={() => setActiveTab('lx')}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                <PlugConnected20Regular style={{ color: '#34d399' }} />
                <span style={{ fontWeight: 600 }}>LX 音源</span>
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--win-text-secondary)' }}>
                {activeLx ? activeLx.name : '未导入'}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* NetEase Daily Recommend Inline Section */}
      {neteaseDailySongs.length > 0 && (
        <section style={{ marginBottom: 26 }}>
          <div className="home-sec-head">
            <h2>今日推荐</h2>
            <Button
              appearance="subtle"
              size="small"
              iconPosition="after"
              icon={<ChevronRight16Regular />}
              onClick={() => setShowAllDaily((v) => !v)}
            >
              {showAllDaily ? '收起' : `查看全部 (${neteaseDailySongs.length})`}
            </Button>
          </div>
          <TrackTable
            tracks={showAllDaily ? neteaseDailySongs : neteaseDailySongs.slice(0, 6)}
          />
        </section>
      )}

      {/* Recent Tracks */}
      {recentTracks.length > 0 && (
        <section style={{ marginBottom: 26 }}>
          <div className="home-sec-head">
            <h2>最近播放</h2>
          </div>
          <TrackTable tracks={recentTracks.slice(0, 5)} />
        </section>
      )}

      {/* Recommended Playlists */}
      <section>
        <div className="home-sec-head">
          <h2>精选歌单</h2>
        </div>

        {neteaseRecommendPlaylists.length > 0 ? (
          <div className="win-grid-cards">
            {neteaseRecommendPlaylists.map((pl) => (
              <div
                key={pl.id}
                className="win-playlist-card"
                onClick={() =>
                  openDetail({
                    type: 'playlist',
                    id: pl.id,
                    name: pl.name,
                    coverUrl: pl.coverUrl,
                    source: 'netease',
                  })
                }
              >
                <img
                  className="win-playlist-cover"
                  src={pl.coverUrl}
                  alt={pl.name}
                  loading="lazy"
                />
                <div className="win-playlist-name">{pl.name}</div>
                <div className="win-playlist-meta">
                  {pl.trackCount ? `${pl.trackCount} 首` : '歌单'}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="win-card" style={{ color: 'var(--win-text-secondary)', fontSize: 13 }}>
            {sidecarOnline ? '暂无推荐歌单' : '正在连接本地服务…'}
          </div>
        )}
      </section>
    </div>
  );
};
