import React, { useEffect, useState } from 'react';
import { Button, Tab, TabList } from '@fluentui/react-components';
import { ArrowLeft20Regular, Pin20Filled, Pin20Regular, Play20Filled } from '@fluentui/react-icons';
import { neteaseApi, qqApi } from '../../services/api';
import { audioEngine } from '../../services/audioEngine';
import { usePlayerStore } from '../../store/playerStore';
import type { Track } from '../../types/music';
import { TrackTable } from '../TrackTable';

export const DetailView: React.FC = () => {
  const detailTarget = usePlayerStore((s) => s.detailTarget);
  const closeDetail = usePlayerStore((s) => s.closeDetail);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const localTracks = usePlayerStore((s) => s.localTracks);
  const localPlaylists = usePlayerStore((s) => s.localPlaylists);
  const pinnedPlaylists = usePlayerStore((s) => s.pinnedPlaylists);
  const togglePinPlaylist = usePlayerStore((s) => s.togglePinPlaylist);
  const showToast = usePlayerStore((s) => s.showToast);

  const [loading, setLoading] = useState(false);
  const [title, setTitle] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [desc, setDesc] = useState('');
  const [coverUrl, setCoverUrl] = useState('');
  const [songs, setSongs] = useState<Track[]>([]);
  const [albums, setAlbums] = useState<
    Array<{ id: string; name: string; coverUrl: string; publishTime: number; size: number }>
  >([]);
  const [artistTab, setArtistTab] = useState<'songs' | 'albums'>('songs');

  useEffect(() => {
    if (!detailTarget) return;
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      setSongs([]);
      setAlbums([]);
      setDesc('');
      setCoverUrl('');
      setArtistTab('songs');

      try {
        if (detailTarget.type === 'playlist') {
          setTitle(detailTarget.name);
          setCoverUrl(detailTarget.coverUrl || '');
          if (detailTarget.source === 'local') {
            const localPl = usePlayerStore
              .getState()
              .localPlaylists.find((p) => p.id === detailTarget.id);
            if (localPl) {
              setTitle(localPl.name);
              setCoverUrl(localPl.tracks[0]?.coverUrl || detailTarget.coverUrl || '');
              setSubtitle(`跨源歌单 · ${localPl.tracks.length} 首`);
              setSongs(localPl.tracks);
            } else {
              setSubtitle('歌单不存在');
              setSongs([]);
            }
            return;
          }
          const data =
            detailTarget.source === 'qq'
              ? await qqApi.playlistTracks(detailTarget.id)
              : await neteaseApi.playlistTracks(detailTarget.id);
          if (cancelled) return;
          if (data.playlist) {
            setTitle(data.playlist.name);
            setCoverUrl(data.playlist.coverUrl || detailTarget.coverUrl || '');
            setSubtitle(
              `${data.playlist.creator ? `${data.playlist.creator} · ` : ''}${data.songs.length} 首`
            );
            setDesc(data.playlist.description || '');
          }
          setSongs(data.songs || []);
          return;
        }

        if (detailTarget.type === 'artist') {
          setTitle(detailTarget.name);
          if (detailTarget.source === 'local') {
            const matched = localTracks.filter((t) =>
              t.artist.toLowerCase().includes(detailTarget.name.toLowerCase())
            );
            setSongs(matched);
            setCoverUrl(matched[0]?.coverUrl || '');
            setSubtitle(`本地曲库 · ${matched.length} 首`);
          }
          // Try fetching rich online artist profile + albums
          try {
            const data = await neteaseApi.artistDetail({
              id: detailTarget.id,
              name: detailTarget.name,
            });
            if (cancelled) return;
            setTitle(data.artist.name || detailTarget.name);
            setCoverUrl(data.artist.avatarUrl || '');
            setSubtitle(`单曲 ${data.artist.musicSize} · 专辑 ${data.artist.albumSize}`);
            setDesc(data.artist.briefDesc || '');
            if (data.songs.length > 0) setSongs(data.songs);
            setAlbums(data.albums || []);
          } catch {
            if (detailTarget.source !== 'local') {
              showToast('未获取到在线歌手信息');
            }
          }
          return;
        }

        if (detailTarget.type === 'album') {
          setTitle(detailTarget.name);
          if (detailTarget.source === 'local') {
            const matched = localTracks.filter(
              (t) => t.album.toLowerCase() === detailTarget.name.toLowerCase()
            );
            setSongs(matched);
            setCoverUrl(matched[0]?.coverUrl || '');
            setSubtitle(`${matched[0]?.artist || ''} · ${matched.length} 首`);
          }
          try {
            const data = await neteaseApi.albumDetail({
              id: detailTarget.id,
              name: detailTarget.name,
            });
            if (cancelled) return;
            setTitle(data.album.name || detailTarget.name);
            setCoverUrl(data.album.coverUrl || '');
            const year = data.album.publishTime
              ? new Date(data.album.publishTime).getFullYear()
              : '';
            setSubtitle(
              [data.album.artistName, year ? `${year} 年发行` : '', `${data.songs.length} 首`]
                .filter(Boolean)
                .join(' · ')
            );
            setDesc(data.album.description || '');
            if (data.songs.length > 0) setSongs(data.songs);
          } catch {
            if (detailTarget.source !== 'local') {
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

  const isArtist = detailTarget.type === 'artist';
  const isPlaylist = detailTarget.type === 'playlist';
  const isPinned =
    isPlaylist &&
    pinnedPlaylists.some(
      (p) => p.id === detailTarget.id && p.source === detailTarget.source
    );

  return (
    <div>
      <div style={{ marginBottom: 14 }}>
        <Button appearance="subtle" icon={<ArrowLeft20Regular />} onClick={closeDetail}>
          返回
        </Button>
      </div>

      {/* Hero Header */}
      <div
        className="win-card"
        style={{
          display: 'flex',
          gap: 22,
          marginBottom: 20,
          alignItems: 'center',
          padding: '20px 22px',
        }}
      >
        {coverUrl && (
          <img
            src={coverUrl}
            alt={title}
            style={{
              width: 128,
              height: 128,
              borderRadius: isArtist ? '50%' : 12,
              objectFit: 'cover',
              flexShrink: 0,
              boxShadow: '0 8px 24px rgba(0,0,0,0.22)',
            }}
          />
        )}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 12, color: 'var(--win-accent)', fontWeight: 600, marginBottom: 4 }}>
            {detailTarget.type === 'artist'
              ? '歌手'
              : detailTarget.type === 'album'
              ? '专辑'
              : '歌单'}
          </div>
          <h1 style={{ margin: '0 0 6px', fontSize: 24, fontWeight: 700 }}>{title}</h1>
          {subtitle && (
            <div style={{ fontSize: 13, color: 'var(--win-text-secondary)', marginBottom: 8 }}>
              {subtitle}
            </div>
          )}
          {desc && (
            <div
              style={{
                fontSize: 12.5,
                color: 'var(--win-text-secondary)',
                display: '-webkit-box',
                WebkitLineClamp: 2,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
                marginBottom: 12,
              }}
            >
              {desc}
            </div>
          )}
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <Button
              appearance="primary"
              icon={<Play20Filled />}
              disabled={songs.length === 0}
              onClick={() => audioEngine.playTrack(songs[0], songs)}
            >
              播放全部
            </Button>
            {isPlaylist && (
              <Button
                appearance={isPinned ? 'subtle' : 'secondary'}
                icon={isPinned ? <Pin20Filled /> : <Pin20Regular />}
                onClick={() => {
                  const pinned = togglePinPlaylist({
                    id: detailTarget.id,
                    name: title || detailTarget.name,
                    coverUrl: coverUrl || detailTarget.coverUrl,
                    source: detailTarget.source,
                  });
                  showToast(pinned ? '已固定到侧栏' : '已取消侧栏固定');
                }}
              >
                {isPinned ? '已固定到侧栏' : '固定到侧栏'}
              </Button>
            )}
          </div>
        </div>
      </div>

      {isArtist && albums.length > 0 && (
        <div style={{ marginBottom: 14 }}>
          <TabList
            selectedValue={artistTab}
            onTabSelect={(_, d) => setArtistTab(d.value as 'songs' | 'albums')}
          >
            <Tab value="songs">热门单曲 ({songs.length})</Tab>
            <Tab value="albums">专辑 ({albums.length})</Tab>
          </TabList>
        </div>
      )}

      {isArtist && artistTab === 'albums' ? (
        <div className="win-grid-cards">
          {albums.map((al) => (
            <div
              key={al.id}
              className="win-playlist-card"
              onClick={() =>
                openDetail({
                  type: 'album',
                  id: al.id,
                  name: al.name,
                  source: 'netease',
                })
              }
            >
              <img className="win-playlist-cover" src={al.coverUrl} alt={al.name} loading="lazy" />
              <div className="win-playlist-name">{al.name}</div>
              <div className="win-playlist-meta">
                {al.publishTime ? `${new Date(al.publishTime).getFullYear()} · ` : ''}
                {al.size} 首
              </div>
            </div>
          ))}
        </div>
      ) : (
        <TrackTable tracks={songs} emptyText={loading ? '加载中…' : '暂无曲目'} />
      )}
    </div>
  );
};
