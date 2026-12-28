import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarLtr20Filled,
  ChevronLeft16Regular,
  ChevronRight16Regular,
  ChevronRight20Regular,
  Headphones16Regular,
  HeartPulse20Filled,
  MoreHorizontal20Regular,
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
import { prefetchDetailTarget } from './DetailView';

let homeHoverPrefetchTimer: number | null = null;
function scheduleHomePlaylistPrefetch(pl: {
  id: string;
  name: string;
  coverUrl?: string;
  source: 'netease' | 'local';
}) {
  if (pl.source !== 'netease') return;
  if (homeHoverPrefetchTimer) window.clearTimeout(homeHoverPrefetchTimer);
  homeHoverPrefetchTimer = window.setTimeout(() => {
    homeHoverPrefetchTimer = null;
    prefetchDetailTarget({ type: 'playlist', id: pl.id, name: pl.name, coverUrl: pl.coverUrl, source: 'netease' });
  }, 90);
}
function cancelHomePlaylistPrefetch() {
  if (homeHoverPrefetchTimer) {
    window.clearTimeout(homeHoverPrefetchTimer);
    homeHoverPrefetchTimer = null;
  }
}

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

const HOME_FEED_CACHE_KEY = 'melo_home_feed_cache_v1';

const RADAR_PLAYLISTS: Array<{
  id: string;
  name: string;
  enTag: string;
  subtitle: string;
  gradient: string;
  orb: string;
  motif: React.ReactNode;
}> = [
  {
    id: '3136952023',
    name: '私人雷达',
    enTag: 'PERSONAL',
    subtitle: '每天更新你的专属口味',
    gradient: 'linear-gradient(145deg, #2B4F78 0%, #3F76A8 52%, #76A9C9 100%)',
    orb: 'radial-gradient(circle at 18% 82%, rgba(164, 219, 255, 0.45), transparent 58%), radial-gradient(circle at 86% 18%, rgba(255, 255, 255, 0.22), transparent 52%)',
    motif: (
      <svg className="home-radar-motif" viewBox="0 0 120 120" fill="none" stroke="currentColor" strokeWidth="2.5">
        <path d="M22 98 C22 52 52 22 98 22" />
        <path d="M44 98 C44 64 64 44 98 44" />
        <path d="M66 98 C66 76 76 66 98 66" />
      </svg>
    ),
  },
  {
    id: '5320167908',
    name: '时光雷达',
    enTag: 'MEMORY',
    subtitle: '重温记忆里的经典老歌',
    gradient: 'linear-gradient(145deg, #8F5A3E 0%, #C68358 54%, #E6B58B 100%)',
    orb: 'radial-gradient(circle at 20% 80%, rgba(255, 224, 186, 0.46), transparent 56%), radial-gradient(circle at 82% 20%, rgba(255, 240, 220, 0.25), transparent 50%)',
    motif: (
      <svg className="home-radar-motif" viewBox="0 0 120 120" fill="none" stroke="currentColor" strokeWidth="2.5">
        <circle cx="72" cy="48" r="34" />
        <circle cx="72" cy="48" r="22" opacity="0.65" />
        <line x1="72" y1="48" x2="72" y2="28" strokeLinecap="round" />
        <line x1="72" y1="48" x2="88" y2="54" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    id: '5362359247',
    name: '宝藏雷达',
    enTag: 'TREASURE',
    subtitle: '发掘你没听过的宝藏旋律',
    gradient: 'linear-gradient(145deg, #285C5E 0%, #3E8E8C 55%, #7FC5BC 100%)',
    orb: 'radial-gradient(circle at 22% 82%, rgba(182, 245, 232, 0.44), transparent 58%), radial-gradient(circle at 85% 22%, rgba(255, 255, 255, 0.22), transparent 50%)',
    motif: (
      <svg className="home-radar-motif" viewBox="0 0 120 120" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round">
        <polygon points="74,16 104,46 74,76 44,46" />
        <polygon points="74,28 92,46 74,64 56,46" opacity="0.65" />
      </svg>
    ),
  },
  {
    id: '5300458264',
    name: '新歌雷达',
    enTag: 'NEW WAVE',
    subtitle: '紧跟近期新歌与风格新品',
    gradient: 'linear-gradient(145deg, #43497A 0%, #6A73B4 55%, #A3ABDC 100%)',
    orb: 'radial-gradient(circle at 24% 80%, rgba(210, 216, 255, 0.46), transparent 58%), radial-gradient(circle at 80% 18%, rgba(255, 255, 255, 0.24), transparent 50%)',
    motif: (
      <svg className="home-radar-motif" viewBox="0 0 120 120" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
        <path d="M18 64 Q44 26 70 64 T112 64" />
        <path d="M18 48 Q44 10 70 48 T112 48" opacity="0.6" />
      </svg>
    ),
  },
  {
    id: '5327906368',
    name: '乐迷雷达',
    enTag: 'ARTIST',
    subtitle: '聚焦你常听歌手的精选作品',
    gradient: 'linear-gradient(145deg, #624678 0%, #8F69A8 54%, #C7A8DB 100%)',
    orb: 'radial-gradient(circle at 20% 84%, rgba(235, 210, 255, 0.44), transparent 56%), radial-gradient(circle at 84% 20%, rgba(255, 255, 255, 0.22), transparent 50%)',
    motif: (
      <svg className="home-radar-motif" viewBox="0 0 120 120" fill="none" stroke="currentColor" strokeWidth="2.4">
        <rect x="34" y="18" width="66" height="66" rx="18" />
        <rect x="48" y="32" width="38" height="38" rx="10" opacity="0.65" />
      </svg>
    ),
  },
  {
    id: '8402996200',
    name: '会员雷达',
    enTag: 'TRENDING',
    subtitle: '高人气热歌与精选歌单',
    gradient: 'linear-gradient(145deg, #7C4456 0%, #B4687E 54%, #E2A3B4 100%)',
    orb: 'radial-gradient(circle at 22% 82%, rgba(255, 210, 224, 0.46), transparent 56%), radial-gradient(circle at 84% 20%, rgba(255, 255, 255, 0.24), transparent 50%)',
    motif: (
      <svg className="home-radar-motif" viewBox="0 0 120 120" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
        <line x1="42" y1="68" x2="42" y2="44" />
        <line x1="58" y1="74" x2="58" y2="28" />
        <line x1="74" y1="66" x2="74" y2="36" />
        <line x1="90" y1="62" x2="90" y2="22" />
      </svg>
    ),
  },
];
const HOME_FEED_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

interface HomeFeedCacheData {
  ts: number;
  dailySongs: Track[];
  playlists: PlaylistSummary[];
  fmSongs: Track[];
  simiSongs: Track[];
  styleCard: {
    tagId: string;
    tagName: string;
    title: string;
    songs: Track[];
  } | null;
  radarPlaylist: PlaylistSummary | null;
}

function readHomeFeedCache(): HomeFeedCacheData | null {
  try {
    const raw = localStorage.getItem(HOME_FEED_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as HomeFeedCacheData;
    if (!parsed || typeof parsed.ts !== 'number' || Date.now() - parsed.ts > HOME_FEED_CACHE_TTL_MS) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeHomeFeedCache(data: Omit<HomeFeedCacheData, 'ts'>) {
  try {
    localStorage.setItem(HOME_FEED_CACHE_KEY, JSON.stringify({ ...data, ts: Date.now() }));
  } catch {}
}

export const HomeView: React.FC = () => {
  const initialCache = useMemo(() => readHomeFeedCache(), []);
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const openContextMenu = usePlayerStore((s) => s.openContextMenu);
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
  const sidecarOnline = usePlayerStore((s) => s.sidecarOnline);
  const showToast = usePlayerStore((s) => s.showToast);

  const [fmSongs, setFmSongs] = useState<Track[]>(() => initialCache?.fmSongs || []);
  const [simiSongs, setSimiSongs] = useState<Track[]>(() => initialCache?.simiSongs || []);
  const [styleCard, setStyleCard] = useState<{
    tagId: string;
    tagName: string;
    title: string;
    songs: Track[];
  } | null>(() => initialCache?.styleCard || null);
  const [radarPlaylist, setRadarPlaylist] = useState<PlaylistSummary | null>(
    () => initialCache?.radarPlaylist || null
  );
  const [showAllDaily, setShowAllDaily] = useState(false);

  const heroStripRef = useRef<HTMLDivElement | null>(null);
  const plStripRef = useRef<HTMLDivElement | null>(null);
  const forYouStripRef = useRef<HTMLDivElement | null>(null);
  const radarStripRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!initialCache) return;
    if (neteaseDailySongs.length === 0 && initialCache.dailySongs?.length) {
      setNeteaseDailySongs(initialCache.dailySongs);
    }
    if (neteaseRecommendPlaylists.length === 0 && initialCache.playlists?.length) {
      setNeteaseRecommendPlaylists(initialCache.playlists);
    }
  }, [initialCache]);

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
        if (feed.dailySongs.length > 0 || feed.playlists.length > 0) {
          writeHomeFeedCache({
            dailySongs: feed.dailySongs,
            playlists: feed.playlists,
            fmSongs: feed.fmSongs,
            simiSongs: feed.simiSongs,
            styleCard: feed.styleCard,
            radarPlaylist: feed.radarPlaylist,
          });
        }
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
    pl: { id: string; name: string; coverUrl?: string; source: 'netease' | 'local' }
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
        if (localTracks.length > 0 && !neteaseProfile) {
          const shuffled = [...localTracks].sort(() => Math.random() - 0.5).slice(0, 30);
          audioEngine.playTrack(shuffled[0], shuffled);
          showToast('已从本地曲库开启漫游播放');
          return;
        }
        audioEngine.startPersonalFm(fmSongs.length > 0 ? fmSongs : undefined);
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
  }, [primarySource, localPlaylists, neteaseRecommendPlaylists]);

  const playlistSectionTitle =
    primarySource === 'local' && localPlaylists.length > 0
      ? '我的跨源歌单'
      : '推荐歌单';

  const playlistSectionTab =
    primarySource === 'local' && localPlaylists.length > 0
      ? 'playlists'
      : 'netease';

  const todayList = showAllDaily ? neteaseDailySongs : neteaseDailySongs.slice(0, 8);

  const forYouTracks = useMemo(() => {
    const seen = new Set<string>();
    const out: Track[] = [];
    for (const t of [
      ...simiSongs,
      ...fmSongs,
      ...neteaseDailySongs.slice(2),
      ...likedPool,
      ...localTracks,
    ]) {
      if (!t?.id || seen.has(t.id)) continue;
      seen.add(t.id);
      out.push(t);
      if (out.length >= 12) break;
    }
    return out;
  }, [simiSongs, fmSongs, neteaseDailySongs, likedPool, localTracks]);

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
                    onMouseEnter={() => scheduleHomePlaylistPrefetch(pl)}
                    onMouseLeave={cancelHomePlaylistPrefetch}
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

      {/* Section 2.5: 3-Row Horizontal Personalized Song Picks */}
      {forYouTracks.length > 0 && (
        <section>
          <div className="home-sec-head">
            <h2 style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>根据你喜爱的歌曲推荐</h2>
            <button
              type="button"
              className="win-lyric-pill-btn"
              style={{ fontWeight: 500, fontSize: 12 }}
              onClick={() => audioEngine.playTrack(forYouTracks[0], forYouTracks)}
            >
              播放全部
            </button>
          </div>
          <div className="home-carousel-wrap">
            <button
              type="button"
              className="home-carousel-nav left"
              aria-label="向左滚动推荐歌曲"
              onClick={() => scrollStrip(forYouStripRef, -1)}
            >
              <ChevronLeft16Regular />
            </button>
            <div ref={forYouStripRef} className="home-mini-tracks-grid">
              {forYouTracks.map((track) => (
                <div
                  key={track.id}
                  className="home-mini-track-row"
                  onClick={() => audioEngine.playTrack(track, forYouTracks)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    openContextMenu(e.clientX, e.clientY, track);
                  }}
                >
                  <div className="home-mini-track-cover">
                    {track.coverUrl && (
                      <img src={track.coverUrl} alt={track.title} loading="lazy" decoding="async" />
                    )}
                    <span className="home-mini-track-play" aria-hidden="true">
                      <Play16Filled />
                    </span>
                  </div>
                  <div className="home-mini-track-info">
                    <div className="home-mini-track-title">{track.title}</div>
                    <div className="home-mini-track-artist">{track.artist}</div>
                  </div>
                  <button
                    type="button"
                    className="home-mini-track-more"
                    aria-label={`更多操作：${track.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      openContextMenu(e.clientX, e.clientY, track);
                    }}
                  >
                    <MoreHorizontal20Regular />
                  </button>
                </div>
              ))}
            </div>
            <button
              type="button"
              className="home-carousel-nav right"
              aria-label="向右滚动推荐歌曲"
              onClick={() => scrollStrip(forYouStripRef, 1)}
            >
              <ChevronRight16Regular />
            </button>
          </div>
        </section>
      )}

      {/* Section 2.8: Official Radar Playlists Strip */}
      <section>
        <div className="home-sec-head">
          <h2 style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>雷达歌单 | 丰富你的每日推荐</h2>
        </div>
        <div className="home-carousel-wrap">
          <button
            type="button"
            className="home-carousel-nav left"
            aria-label="向左滚动雷达歌单"
            onClick={() => scrollStrip(radarStripRef, -1)}
          >
            <ChevronLeft16Regular />
          </button>
          <div ref={radarStripRef} className="home-radar-strip">
            {RADAR_PLAYLISTS.map((r) => (
              <div
                key={r.id}
                className="home-radar-card"
                onMouseEnter={() =>
                  scheduleHomePlaylistPrefetch({ id: r.id, name: r.name, source: 'netease' })
                }
                onMouseLeave={cancelHomePlaylistPrefetch}
                onClick={() =>
                  openDetail({
                    type: 'playlist',
                    id: r.id,
                    name: r.name,
                    source: 'netease',
                  })
                }
              >
                <div className="home-radar-art" style={{ background: r.gradient }}>
                  <div className="home-radar-orb" style={{ background: r.orb }} />
                  <span className="home-radar-tag">{r.enTag}</span>
                  {r.motif}
                  <span className="home-radar-art-title">{r.name}</span>
                  <button
                    type="button"
                    className="home-radar-play-btn"
                    aria-label={`播放 ${r.name}`}
                    onClick={(e) =>
                      playPlaylistDirect(e, { id: r.id, name: r.name, source: 'netease' })
                    }
                  >
                    <Play16Filled style={{ marginLeft: 1 }} />
                  </button>
                </div>
                <div className="home-radar-title">{r.name}</div>
                <div className="home-radar-sub">{r.subtitle}</div>
              </div>
            ))}
          </div>
          <button
            type="button"
            className="home-carousel-nav right"
            aria-label="向右滚动雷达歌单"
            onClick={() => scrollStrip(radarStripRef, 1)}
          >
            <ChevronRight16Regular />
          </button>
        </div>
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
