import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarLtr20Filled,
  ChevronLeft16Regular,
  ChevronRight16Regular,
  ChevronRight20Regular,
  Headphones16Regular,
  HeartPulse20Filled,
  MusicNote220Filled,
  Play16Filled,
  Play20Filled,
  RadioButton20Filled,
  Sparkle20Filled,
  Star20Filled,
} from '@fluentui/react-icons';
import { neteaseApi } from '../../services/api';
import { audioEngine } from '../../services/audioEngine';
import { usePlayerStore } from '../../store/playerStore';
import type { PlaylistSummary, Track } from '../../types/music';
import { TrackTable } from '../TrackTable';

interface HeroCardSpec {
  id: string;
  title: string;
  subtitle: string;
  coverUrl?: string;
  fallbackGrad: string;
  icon: React.ReactNode;
  onClick: () => void;
}

function formatPlayCount(count?: number): string {
  const n = Number(count || 0);
  if (n <= 0) return '';
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1)}亿`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)}万`;
  return String(n);
}

export const HomeView: React.FC = () => {
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const primarySource = usePlayerStore((s) => s.primarySource);
  const localTracks = usePlayerStore((s) => s.localTracks);
  const recentTracks = usePlayerStore((s) => s.recentTracks);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);
  const localPlaylists = usePlayerStore((s) => s.localPlaylists);
  const neteaseProfile = usePlayerStore((s) => s.neteaseProfile);
  const neteaseDailySongs = usePlayerStore((s) => s.neteaseDailySongs);
  const setNeteaseDailySongs = usePlayerStore((s) => s.setNeteaseDailySongs);
  const neteaseRecommendPlaylists = usePlayerStore((s) => s.neteaseRecommendPlaylists);
  const setNeteaseRecommendPlaylists = usePlayerStore((s) => s.setNeteaseRecommendPlaylists);
  const qqPlaylists = usePlayerStore((s) => s.qqPlaylists);
  const sidecarOnline = usePlayerStore((s) => s.sidecarOnline);
  const showToast = usePlayerStore((s) => s.showToast);

  const [fmSongs, setFmSongs] = useState<Track[]>([]);
  const [simiSongs, setSimiSongs] = useState<Track[]>([]);
  const [styleCard, setStyleCard] = useState<{
    tagId: string;
    tagName: string;
    title: string;
    songs: Track[];
  } | null>(null);
  const [radarPlaylist, setRadarPlaylist] = useState<PlaylistSummary | null>(null);
  const [showAllDaily, setShowAllDaily] = useState(false);

  const heroStripRef = useRef<HTMLDivElement | null>(null);
  const plStripRef = useRef<HTMLDivElement | null>(null);

  const scrollStrip = (ref: React.RefObject<HTMLDivElement | null>, dir: -1 | 1) => {
    const el = ref.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(320, el.clientWidth * 0.72), behavior: 'smooth' });
  };

  useEffect(() => {
    if (!sidecarOnline) return;
    let cancelled = false;

    const seed = currentTrack?.source === 'netease' ? currentTrack.rawId : undefined;
    neteaseApi
      .homeFeed(seed)
      .then((feed) => {
        if (cancelled) return;
        if (feed.dailySongs.length > 0) setNeteaseDailySongs(feed.dailySongs);
        if (feed.playlists.length > 0) setNeteaseRecommendPlaylists(feed.playlists);
        setFmSongs(feed.fmSongs);
        setSimiSongs(feed.simiSongs);
        setStyleCard(feed.styleCard);
        setRadarPlaylist(feed.radarPlaylist);
      })
      .catch(() => {
        if (cancelled) return;
        if (neteaseRecommendPlaylists.length === 0) {
          neteaseApi
            .recommendPlaylists()
            .then((list) => !cancelled && setNeteaseRecommendPlaylists(list))
            .catch(() => {});
        }
        if (neteaseProfile && neteaseDailySongs.length === 0) {
          neteaseApi
            .recommendSongs()
            .then((res) => !cancelled && setNeteaseDailySongs(res.songs || []))
            .catch(() => {});
        }
      });

    return () => {
      cancelled = true;
    };
  }, [sidecarOnline, neteaseProfile?.userId]);

  const likedPool = useMemo(() => {
    const idSet = new Set(likedTrackIds);
    const pool: Track[] = [];
    for (const t of [...neteaseDailySongs, ...recentTracks, ...localTracks]) {
      if (idSet.has(t.id) && !pool.some((x) => x.id === t.id)) pool.push(t);
    }
    return pool;
  }, [likedTrackIds, neteaseDailySongs, recentTracks, localTracks]);

  const localLossless = useMemo(
    () => localTracks.filter((t) => t.lossless || /flac|wav|alac|ape|dsd/i.test(t.format || '')),
    [localTracks]
  );

  const playPlaylistDirect = async (
    e: React.MouseEvent,
    pl: { id: string; name: string; coverUrl?: string; source: 'netease' | 'qq' | 'apple' | 'local' }
  ) => {
    e.stopPropagation();
    if (pl.source === 'local') {
      const localPl = localPlaylists.find((p) => p.id === pl.id);
      if (localPl?.tracks?.length) {
        audioEngine.playTrack(localPl.tracks[0], localPl.tracks);
        return;
      }
    }
    if (pl.source === 'netease') {
      try {
        const res = await neteaseApi.playlistTracks(pl.id);
        if (res.songs?.length) {
          audioEngine.playTrack(res.songs[0], res.songs);
          return;
        }
      } catch {}
    }
    openDetail({
      type: 'playlist',
      id: pl.id,
      name: pl.name,
      coverUrl: pl.coverUrl,
      source: pl.source,
    });
  };

  const uniqueFallbackCovers = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of [
      ...recentTracks,
      ...localTracks,
      ...neteaseDailySongs,
      ...neteaseRecommendPlaylists,
    ]) {
      const url = item.coverUrl?.trim();
      if (url && !seen.has(url)) {
        seen.add(url);
        out.push(url);
        if (out.length >= 12) break;
      }
    }
    return out;
  }, [recentTracks, localTracks, neteaseDailySongs, neteaseRecommendPlaylists]);

  const pickCover = (preferred: string | undefined, slot: number, used: Set<string>) => {
    const clean = preferred?.trim();
    if (clean && !used.has(clean)) {
      used.add(clean);
      return clean;
    }
    for (let i = 0; i < uniqueFallbackCovers.length; i++) {
      const cand = uniqueFallbackCovers[(slot + i) % uniqueFallbackCovers.length];
      if (!used.has(cand)) {
        used.add(cand);
        return cand;
      }
    }
    return clean || uniqueFallbackCovers[slot % Math.max(1, uniqueFallbackCovers.length)];
  };

  const dailyFirst = neteaseDailySongs[0];
  const fmFirst = fmSongs[0];
  const simiFirst = simiSongs[0];
  const localPick = localLossless[0] || localTracks[0];
  const usedCovers = new Set<string>();

  const heroCards: HeroCardSpec[] = [
    {
      id: 'daily',
      title: '每日推荐',
      subtitle: dailyFirst
        ? `从「${dailyFirst.title}」听起`
        : neteaseProfile
        ? '为你挑选每日好歌'
        : '登录网易云解锁每日推荐',
      coverUrl: pickCover(dailyFirst?.coverUrl, 0, usedCovers),
      fallbackGrad: 'linear-gradient(135deg, #3c3a47, #1c1d24)',
      icon: <CalendarLtr20Filled />,
      onClick: () => {
        if (neteaseDailySongs.length > 0) {
          audioEngine.playTrack(neteaseDailySongs[0], neteaseDailySongs);
        } else {
          setActiveTab('netease');
        }
      },
    },
    {
      id: 'heartbeat',
      title: '心动模式',
      subtitle: likedPool.length > 0
        ? `红心与相似推荐 · ${likedPool.length} 首已喜欢`
        : '你的红心歌曲和更多相似推荐',
      coverUrl: pickCover(likedPool[0]?.coverUrl, 1, usedCovers),
      fallbackGrad: 'linear-gradient(135deg, #52525b, #27272a)',
      icon: <HeartPulse20Filled />,
      onClick: () => {
        audioEngine.startHeartbeatMode().catch(() => {});
      },
    },
    {
      id: 'fm',
      title: '私人漫游',
      subtitle: fmFirst
        ? `从「${fmFirst.title}」开启无限漫游`
        : '随心漫游你的音乐偏好',
      coverUrl: pickCover(fmFirst?.coverUrl, 2, usedCovers),
      fallbackGrad: 'linear-gradient(135deg, #4b5563, #1f2937)',
      icon: <RadioButton20Filled />,
      onClick: () => {
        if (fmSongs.length > 0) {
          audioEngine.playTrack(fmSongs[0], fmSongs);
        } else if (localTracks.length > 0) {
          const shuffled = [...localTracks].sort(() => Math.random() - 0.5).slice(0, 30);
          audioEngine.playTrack(shuffled[0], shuffled);
          showToast('已从本地曲库开启漫游播放');
        } else {
          setActiveTab('netease');
        }
      },
    },
    styleCard && styleCard.songs.length > 0
      ? {
          id: 'style',
          title: styleCard.title,
          subtitle: `从「${styleCard.songs[0].title}」开始探索`,
          coverUrl: pickCover(styleCard.songs[0].coverUrl, 3, usedCovers),
          fallbackGrad: 'linear-gradient(135deg, #4c5a67, #222a33)',
          icon: <Sparkle20Filled />,
          onClick: () => audioEngine.playTrack(styleCard.songs[0], styleCard.songs),
        }
      : {
          id: 'local-hires',
          title: '无损精选',
          subtitle: localPick
            ? `从「${localPick.title}」听起 · ${localLossless.length || localTracks.length} 首本地`
            : '添加本地文件夹开启无损播放',
          coverUrl: pickCover(localPick?.coverUrl, 3, usedCovers),
          fallbackGrad: 'linear-gradient(135deg, #3b4a5a, #1d2630)',
          icon: <Sparkle20Filled />,
          onClick: () => {
            const list = localLossless.length > 0 ? localLossless : localTracks;
            if (list.length > 0) audioEngine.playTrack(list[0], list);
            else setActiveTab('local');
          },
        },
    {
      id: 'simi',
      title: '相似歌曲',
      subtitle: simiFirst
        ? `从「${simiFirst.title}」延续情绪`
        : '从你喜欢的歌听起',
      coverUrl: pickCover(simiFirst?.coverUrl || likedPool[1]?.coverUrl, 4, usedCovers),
      fallbackGrad: 'linear-gradient(135deg, #6b4b3e, #2f201a)',
      icon: <MusicNote220Filled />,
      onClick: () => {
        if (simiSongs.length > 0) {
          audioEngine.playTrack(simiSongs[0], simiSongs);
        } else if (recentTracks.length > 0) {
          audioEngine.playTrack(recentTracks[0], recentTracks);
        } else {
          setActiveTab('search');
        }
      },
    },
    {
      id: 'radar',
      title: '私人雷达',
      subtitle: radarPlaylist
        ? `今天从《${radarPlaylist.name}》听起`
        : localPlaylists[0]
        ? `打开「${localPlaylists[0].name}」`
        : '发现更多常听与新鲜旋律',
      coverUrl: pickCover(
        radarPlaylist?.coverUrl || neteaseRecommendPlaylists[0]?.coverUrl || localPlaylists[0]?.coverUrl,
        5,
        usedCovers
      ),
      fallbackGrad: 'linear-gradient(135deg, #2d3a4b, #161d26)',
      icon: <Star20Filled />,
      onClick: () => {
        if (radarPlaylist) {
          openDetail({
            type: 'playlist',
            id: radarPlaylist.id,
            name: radarPlaylist.name,
            coverUrl: radarPlaylist.coverUrl,
            source: radarPlaylist.source,
          });
        } else if (localPlaylists.length > 0) {
          setActiveTab('playlists');
        } else {
          setActiveTab('netease');
        }
      },
    },
  ];

  const displayPlaylists = useMemo(() => {
    if (primarySource === 'qq' && qqPlaylists.length > 0) return qqPlaylists;
    if (primarySource === 'local' && localPlaylists.length > 0) {
      return localPlaylists.map((pl) => ({
        id: pl.id,
        name: pl.name,
        coverUrl: pl.coverUrl || pl.tracks[0]?.coverUrl || '',
        trackCount: pl.tracks.length,
        playCount: 0,
        source: 'local' as const,
      }));
    }
    return neteaseRecommendPlaylists;
  }, [primarySource, qqPlaylists, localPlaylists, neteaseRecommendPlaylists]);

  const playlistSectionTitle =
    primarySource === 'qq' && qqPlaylists.length > 0
      ? 'QQ 音乐歌单'
      : primarySource === 'local' && localPlaylists.length > 0
      ? '我的跨源歌单'
      : '推荐歌单';

  const playlistSectionTab =
    primarySource === 'qq' && qqPlaylists.length > 0
      ? 'qq'
      : primarySource === 'local' && localPlaylists.length > 0
      ? 'playlists'
      : 'netease';

  const todayList = showAllDaily ? neteaseDailySongs : neteaseDailySongs.slice(0, 8);

  return (
    <div className="home-gallery">
      {/* Section 1: 6 Tall Cover Personalized Hero Cards */}
      <section className="home-carousel-wrap">
        <button
          className="home-carousel-nav left"
          aria-label="向左滚动推荐卡片"
          onClick={() => scrollStrip(heroStripRef, -1)}
        >
          <ChevronLeft16Regular />
        </button>
        <div ref={heroStripRef} className="home-hero-strip">
          {heroCards.map((card) => (
            <div
              key={card.id}
              className="home-hero-card"
              onClick={card.onClick}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  card.onClick();
                }
              }}
            >
              <div className="home-hero-art" style={{ background: card.fallbackGrad }}>
                {card.coverUrl && <img src={card.coverUrl} alt={card.title} loading="lazy" decoding="async" />}
                <div className="home-hero-art-scrim" />
                <div className="home-hero-badge">
                  <span style={{ display: 'inline-flex', opacity: 0.96 }}>{card.icon}</span>
                  <span className="win-ellipsis">{card.title}</span>
                </div>
                <span className="home-hero-play-btn" aria-hidden="true">
                  <Play16Filled />
                </span>
              </div>
              <div className="home-hero-caption">
                {card.coverUrl ? (
                  <div
                    className="home-hero-caption-bg"
                    style={{ backgroundImage: `url(${JSON.stringify(card.coverUrl)})` }}
                  />
                ) : (
                  <div
                    className="home-hero-caption-bg"
                    style={{ background: card.fallbackGrad, filter: 'brightness(0.78)' }}
                  />
                )}
                <span className="home-hero-caption-text">{card.subtitle}</span>
              </div>
            </div>
          ))}
        </div>
        <button
          className="home-carousel-nav right"
          aria-label="向右滚动推荐卡片"
          onClick={() => scrollStrip(heroStripRef, 1)}
        >
          <ChevronRight16Regular />
        </button>
      </section>

      {/* Section 2: Primary Source Recommended Playlists Horizontal Carousel */}
      <section>
        <div className="home-sec-head">
          <button
            className="home-sec-title-btn"
            onClick={() => setActiveTab(playlistSectionTab)}
          >
            <span>{playlistSectionTitle}</span>
            <ChevronRight20Regular style={{ opacity: 0.7 }} />
          </button>
        </div>

        {displayPlaylists.length > 0 ? (
          <div className="home-carousel-wrap">
            <button
              className="home-carousel-nav left"
              aria-label="向左滚动推荐歌单"
              onClick={() => scrollStrip(plStripRef, -1)}
            >
              <ChevronLeft16Regular />
            </button>
            <div ref={plStripRef} className="home-playlist-strip">
              {displayPlaylists.map((pl) => {
                const playLabel = formatPlayCount(pl.playCount);
                return (
                  <div
                    key={pl.id}
                    className="home-pl-card"
                    onClick={() =>
                      openDetail({
                        type: 'playlist',
                        id: pl.id,
                        name: pl.name,
                        coverUrl: pl.coverUrl,
                        source: pl.source,
                      })
                    }
                  >
                    <div className="home-pl-cover-wrap">
                      <img src={pl.coverUrl} alt={pl.name} loading="lazy" decoding="async" />
                      {playLabel && (
                        <span className="home-pl-playcount">
                          <Headphones16Regular style={{ width: 12, height: 12 }} />
                          <span>{playLabel}</span>
                        </span>
                      )}
                      <button
                        className="home-pl-play-btn"
                        aria-label={`播放 ${pl.name}`}
                        onClick={(e) => playPlaylistDirect(e, pl)}
                      >
                        <Play20Filled style={{ marginLeft: 2 }} />
                      </button>
                    </div>
                    <div className="home-pl-name">{pl.name}</div>
                  </div>
                );
              })}
            </div>
            <button
              className="home-carousel-nav right"
              aria-label="向右滚动推荐歌单"
              onClick={() => scrollStrip(plStripRef, 1)}
            >
              <ChevronRight16Regular />
            </button>
          </div>
        ) : (
          <div className="win-card" style={{ color: 'var(--win-text-secondary)', fontSize: 13 }}>
            {sidecarOnline ? '暂无推荐歌单' : '正在连接本地服务…'}
          </div>
        )}
      </section>

      {/* Section 3: Recent Listening (Clean Hover-Action Track List) */}
      {recentTracks.length > 0 && (
        <section>
          <div className="home-sec-head">
            <h2 style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>最近播放</h2>
          </div>
          <TrackTable tracks={recentTracks.slice(0, 6)} />
        </section>
      )}

      {/* Section 4: Daily Recommended Songs */}
      {neteaseDailySongs.length > 0 && (
        <section>
          <div className="home-sec-head">
            <button
              className="home-sec-title-btn"
              style={{ fontSize: 18 }}
              onClick={() => setShowAllDaily((v) => !v)}
            >
              <span>今日推荐</span>
              <ChevronRight16Regular style={{ opacity: 0.65 }} />
            </button>
            <button
              className="win-lyric-pill-btn"
              style={{ fontWeight: 500, fontSize: 12 }}
              onClick={() => setShowAllDaily((v) => !v)}
            >
              {showAllDaily ? '收起' : `查看全部 (${neteaseDailySongs.length})`}
            </button>
          </div>
          <TrackTable tracks={todayList} />
        </section>
      )}
    </div>
  );
};
