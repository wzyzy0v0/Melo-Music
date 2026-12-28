import React, { useEffect, useState } from 'react';
import { neteaseApi } from '../../services/api';
import { usePlayerStore } from '../../store/playerStore';
import type { MusicSource, Track } from '../../types/music';
import { AlbumDetailView } from './detail/AlbumDetailView';
import {
  ArtistDetailView,
  type ArtistAlbumItem,
  type SimilarArtistItem,
} from './detail/ArtistDetailView';
import { PlaylistDetailView } from './detail/PlaylistDetailView';

interface DetailCacheEntry {
  ts: number;
  title: string;
  subtitle: string;
  desc: string;
  coverUrl: string;
  songs: Track[];
  // Playlist fields
  creator?: string;
  creatorAvatar?: string;
  tags?: string[];
  playCount?: number;
  subscribedCount?: number;
  updateTime?: number;
  commentCount?: number;
  // Artist fields
  bannerUrl?: string;
  alias?: string[];
  identities?: string[];
  musicSize?: number;
  albumSize?: number;
  artistIntro: Array<{ title: string; text: string }>;
  albums: ArtistAlbumItem[];
  similarArtists: SimilarArtistItem[];
  // Album fields
  albumMeta: {
    artistName?: string;
    artistId?: string;
    artistAvatar?: string;
    publishTime?: number;
    company?: string;
    subType?: string;
    commentCount?: number;
  };
  moreAlbums: ArtistAlbumItem[];
}

const DETAIL_CACHE_MAX = 40;
const DETAIL_CACHE_TTL_MS = 5 * 60 * 1000;
const DETAIL_REFRESH_AFTER_MS = 60 * 1000;
const detailCache = new Map<string, DetailCacheEntry>();
const inflightDetailRequests = new Map<string, Promise<Omit<DetailCacheEntry, 'ts'> | null>>();

type DetailTargetLike = {
  type: 'playlist' | 'artist' | 'album';
  id?: string;
  name: string;
  coverUrl?: string;
  source: MusicSource;
};

function makeDetailCacheKey(target: DetailTargetLike): string {
  return `${target.type}:${target.source}:${target.id || target.name}`;
}

function setDetailCache(key: string, entry: Omit<DetailCacheEntry, 'ts'>) {
  if (detailCache.has(key)) detailCache.delete(key);
  detailCache.set(key, { ...entry, ts: Date.now() });
  if (detailCache.size > DETAIL_CACHE_MAX) {
    const oldest = detailCache.keys().next().value;
    if (oldest) detailCache.delete(oldest);
  }
}

async function fetchDetailEntry(
  target: DetailTargetLike
): Promise<Omit<DetailCacheEntry, 'ts'> | null> {
  const cacheKey = makeDetailCacheKey(target);
  const existing = inflightDetailRequests.get(cacheKey);
  if (existing) return existing;

  const task = (async (): Promise<Omit<DetailCacheEntry, 'ts'> | null> => {
    if (target.type === 'playlist') {
      if (target.source === 'local' || !target.id) return null;
      const res = await neteaseApi.playlistTracks(target.id);
      const pl = res.playlist;
      const nextEntry: Omit<DetailCacheEntry, 'ts'> = {
        ...EMPTY_ENTRY,
        title: pl?.name || target.name,
        coverUrl: pl?.coverUrl || target.coverUrl || '',
        subtitle: pl
          ? `${pl.creator ? `${pl.creator} · ` : ''}${res.songs.length} 首`
          : `${res.songs.length} 首`,
        desc: pl?.description || '',
        songs: res.songs || [],
        creator: pl?.creator || '',
        creatorAvatar: pl?.creatorAvatar || '',
        tags: pl?.tags || [],
        playCount: pl?.playCount || 0,
        subscribedCount: pl?.subscribedCount || 0,
        updateTime: pl?.updateTime || 0,
        commentCount: pl?.commentCount || 0,
      };
      setDetailCache(cacheKey, nextEntry);
      return nextEntry;
    }

    if (target.type === 'artist') {
      const res = await neteaseApi.artistDetail({
        id: target.id,
        name: target.name,
      });
      const nextEntry: Omit<DetailCacheEntry, 'ts'> = {
        ...EMPTY_ENTRY,
        title: res.artist.name || target.name,
        coverUrl: res.artist.avatarUrl || target.coverUrl || '',
        bannerUrl: res.artist.bannerUrl || '',
        alias: res.artist.alias || [],
        identities: res.artist.identities || [],
        musicSize: res.artist.musicSize || 0,
        albumSize: res.artist.albumSize || 0,
        subtitle: `单曲 ${res.artist.musicSize} · 专辑 ${res.artist.albumSize}`,
        desc: res.artist.briefDesc || '',
        artistIntro: res.artist.introduction || [],
        songs: res.songs || [],
        albums: res.albums || [],
        similarArtists: res.similarArtists || [],
      };
      setDetailCache(cacheKey, nextEntry);
      return nextEntry;
    }

    const res = await neteaseApi.albumDetail({
      id: target.id,
      name: target.name,
    });
    const year = res.album.publishTime ? new Date(res.album.publishTime).getFullYear() : '';
    const nextEntry: Omit<DetailCacheEntry, 'ts'> = {
      ...EMPTY_ENTRY,
      title: res.album.name || target.name,
      coverUrl: res.album.coverUrl || target.coverUrl || '',
      subtitle: [res.album.artistName || '', year ? `${year} 年发行` : '', `${res.songs.length} 首`]
        .filter(Boolean)
        .join(' · '),
      desc: res.album.description || '',
      songs: res.songs || [],
      albumMeta: {
        artistName: res.album.artistName || '',
        artistId: res.album.artistId,
        artistAvatar: res.album.artistAvatar,
        publishTime: res.album.publishTime,
        company: res.album.company,
        subType: res.album.subType,
        commentCount: res.album.commentCount,
      },
      moreAlbums: res.moreAlbums || [],
    };
    setDetailCache(cacheKey, nextEntry);
    return nextEntry;
  })().finally(() => {
    inflightDetailRequests.delete(cacheKey);
  });

  inflightDetailRequests.set(cacheKey, task);
  return task;
}

export function prefetchDetailTarget(target: DetailTargetLike): void {
  if (!target.id && !target.name) return;
  if (target.type === 'playlist' && target.source === 'local') return;
  const cacheKey = makeDetailCacheKey(target);
  const cached = detailCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < DETAIL_REFRESH_AFTER_MS) return;
  if (inflightDetailRequests.has(cacheKey)) return;
  fetchDetailEntry(target).catch(() => {});
}

const EMPTY_ENTRY: Omit<DetailCacheEntry, 'ts'> = {
  title: '',
  subtitle: '',
  desc: '',
  coverUrl: '',
  songs: [],
  artistIntro: [],
  albums: [],
  similarArtists: [],
  albumMeta: {},
  moreAlbums: [],
};

export const DetailView: React.FC = () => {
  const detailTarget = usePlayerStore((s) => s.detailTarget);
  const closeDetail = usePlayerStore((s) => s.closeDetail);
  const localTracks = usePlayerStore((s) => s.localTracks);
  const localPlaylists = usePlayerStore((s) => s.localPlaylists);
  const showToast = usePlayerStore((s) => s.showToast);

  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<Omit<DetailCacheEntry, 'ts'>>(EMPTY_ENTRY);

  useEffect(() => {
    if (!detailTarget) return;
    let cancelled = false;
    const cacheKey = `${detailTarget.type}:${detailTarget.source}:${detailTarget.id || detailTarget.name}`;
    const isLocalPlaylist = detailTarget.type === 'playlist' && detailTarget.source === 'local';
    const cached = !isLocalPlaylist ? detailCache.get(cacheKey) : undefined;
    const cacheValid = Boolean(cached && Date.now() - cached.ts < DETAIL_CACHE_TTL_MS);

    if (cacheValid && cached) {
      setData(cached);
      setLoading(false);
      if (Date.now() - cached.ts < DETAIL_REFRESH_AFTER_MS) {
        return;
      }
    }

    const load = async () => {
      if (!cacheValid) {
        setLoading(true);
        setData({
          ...EMPTY_ENTRY,
          title: detailTarget.name,
          coverUrl: detailTarget.coverUrl || '',
        });
      }

      try {
        if (detailTarget.type === 'playlist') {
          if (detailTarget.source === 'local') {
            const localPl = usePlayerStore
              .getState()
              .localPlaylists.find((p) => p.id === detailTarget.id);
            if (localPl) {
              setData({
                ...EMPTY_ENTRY,
                title: localPl.name,
                coverUrl: localPl.tracks[0]?.coverUrl || detailTarget.coverUrl || '',
                subtitle: `跨源歌单 · ${localPl.tracks.length} 首`,
                desc: localPl.description || '',
                songs: localPl.tracks,
                updateTime: localPl.updatedAt,
              });
            } else {
              setData({
                ...EMPTY_ENTRY,
                title: detailTarget.name,
                subtitle: '歌单不存在',
              });
            }
            return;
          }

          const nextEntry = await fetchDetailEntry(detailTarget);
          if (cancelled || !nextEntry) return;
          setData(nextEntry);
          return;
        }

        if (detailTarget.type === 'artist') {
          let fallbackSongs: Track[] = [];
          let fallbackCover = detailTarget.coverUrl || '';
          if (detailTarget.source === 'local' && !cacheValid) {
            const matched = localTracks.filter((t) =>
              t.artist.toLowerCase().includes(detailTarget.name.toLowerCase())
            );
            fallbackSongs = matched;
            fallbackCover = matched[0]?.coverUrl || fallbackCover;
            setData({
              ...EMPTY_ENTRY,
              title: detailTarget.name,
              coverUrl: fallbackCover,
              subtitle: `本地曲库 · ${matched.length} 首`,
              songs: matched,
            });
          }

          try {
            const nextEntry = await fetchDetailEntry(detailTarget);
            if (cancelled || !nextEntry) return;
            setData({
              ...nextEntry,
              coverUrl: nextEntry.coverUrl || fallbackCover,
              songs: nextEntry.songs.length > 0 ? nextEntry.songs : fallbackSongs,
            });
          } catch {
            if (detailTarget.source !== 'local' && !cacheValid) {
              showToast('未获取到在线歌手信息');
            }
          }
          return;
        }

        if (detailTarget.type === 'album') {
          let fallbackSongs: Track[] = [];
          let fallbackCover = detailTarget.coverUrl || '';
          let fallbackArtist = '';
          if (detailTarget.source === 'local' && !cacheValid) {
            const matched = localTracks.filter(
              (t) => t.album.toLowerCase() === detailTarget.name.toLowerCase()
            );
            fallbackSongs = matched;
            fallbackCover = matched[0]?.coverUrl || fallbackCover;
            fallbackArtist = matched[0]?.artist || '';
            setData({
              ...EMPTY_ENTRY,
              title: detailTarget.name,
              coverUrl: fallbackCover,
              subtitle: `${fallbackArtist} · ${matched.length} 首`,
              songs: matched,
              albumMeta: { artistName: fallbackArtist },
            });
          }

          try {
            const nextEntry = await fetchDetailEntry(detailTarget);
            if (cancelled || !nextEntry) return;
            const artistName = nextEntry.albumMeta.artistName || fallbackArtist;
            const year = nextEntry.albumMeta.publishTime
              ? new Date(nextEntry.albumMeta.publishTime).getFullYear()
              : '';
            setData({
              ...nextEntry,
              coverUrl: nextEntry.coverUrl || fallbackCover,
              subtitle: [artistName, year ? `${year} 年发行` : '', `${nextEntry.songs.length} 首`]
                .filter(Boolean)
                .join(' · '),
              songs: nextEntry.songs.length > 0 ? nextEntry.songs : fallbackSongs,
              albumMeta: {
                ...nextEntry.albumMeta,
                artistName,
              },
            });
          } catch {
            if (detailTarget.source !== 'local' && !cacheValid) {
              showToast('未获取到在线专辑信息');
            }
          }
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, [detailTarget, localPlaylists]);

  if (!detailTarget) return null;

  const viewKey = `${detailTarget.type}:${detailTarget.source}:${detailTarget.id || detailTarget.name}`;

  if (detailTarget.type === 'artist') {
    return (
      <ArtistDetailView
        key={viewKey}
        loading={loading}
        title={data.title || detailTarget.name}
        coverUrl={data.coverUrl || detailTarget.coverUrl || ''}
        bannerUrl={data.bannerUrl}
        alias={data.alias}
        identities={data.identities}
        musicSize={data.musicSize}
        albumSize={data.albumSize}
        subtitle={data.subtitle}
        desc={data.desc}
        artistIntro={data.artistIntro}
        songs={data.songs}
        albums={data.albums}
        similarArtists={data.similarArtists}
        onBack={closeDetail}
      />
    );
  }

  if (detailTarget.type === 'album') {
    return (
      <AlbumDetailView
        key={viewKey}
        loading={loading}
        id={detailTarget.id || ''}
        source={detailTarget.source}
        title={data.title || detailTarget.name}
        coverUrl={data.coverUrl || detailTarget.coverUrl || ''}
        artistName={data.albumMeta.artistName || ''}
        artistId={data.albumMeta.artistId}
        artistAvatar={data.albumMeta.artistAvatar}
        publishTime={data.albumMeta.publishTime}
        company={data.albumMeta.company}
        subType={data.albumMeta.subType}
        desc={data.desc}
        commentCount={data.albumMeta.commentCount}
        songs={data.songs}
        moreAlbums={data.moreAlbums}
        onBack={closeDetail}
      />
    );
  }

  return (
    <PlaylistDetailView
      key={viewKey}
      loading={loading}
      id={detailTarget.id}
      source={detailTarget.source}
      title={data.title || detailTarget.name}
      coverUrl={data.coverUrl || detailTarget.coverUrl || ''}
      creator={data.creator}
      creatorAvatar={data.creatorAvatar}
      tags={data.tags}
      playCount={data.playCount}
      subscribedCount={data.subscribedCount}
      updateTime={data.updateTime}
      commentCount={data.commentCount}
      subtitle={data.subtitle}
      desc={data.desc}
      songs={data.songs}
      onBack={closeDetail}
    />
  );
};
