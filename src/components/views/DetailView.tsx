import React, { useEffect, useState } from 'react';
import { Button, Tab, TabList } from '@fluentui/react-components';
import {
  ArrowExportUp20Regular,
  ArrowLeft20Regular,
  ArrowRepeatAll20Regular,
  ArrowShuffle20Regular,
  ArrowSortDownLines20Regular,
  MusicNote224Regular,
  Pin20Filled,
  Pin20Regular,
} from '@fluentui/react-icons';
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
  const importCrossPlaylist = usePlayerStore((s) => s.importCrossPlaylist);
  const setPlayMode = usePlayerStore((s) => s.setPlayMode);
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
  const [artistIntro, setArtistIntro] = useState<Array<{ title: string; text: string }>>([]);
  const [albumMeta, setAlbumMeta] = useState<{ company?: string; subType?: string }>({});
  const [descExpanded, setDescExpanded] = useState(false);
  const [artistTab, setArtistTab] = useState<'songs' | 'albums' | 'about'>('songs');

  useEffect(() => {
    if (!detailTarget) return;
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      setSongs([]);
      setAlbums([]);
      setArtistIntro([]);
      setAlbumMeta({});
      setDesc('');
      setDescExpanded(false);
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
            setArtistIntro(data.artist.introduction || []);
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
            setAlbumMeta({ company: data.album.company, subType: data.album.subType });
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
  const isAlbum = detailTarget.type === 'album';
  const isPlaylist = detailTarget.type === 'playlist';
  const isPinned =
    isPlaylist &&
    pinnedPlaylists.some(
      (p) => p.id === detailTarget.id && p.source === detailTarget.source
    );

  const totalDurationText = (() => {
    const totalSec = Math.floor(songs.reduce((acc, s) => acc + (s.durationMs || 0), 0) / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const sec = totalSec % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(h)}:${pad(m)}:${pad(sec)}`;
  })();

  const thirdStatValue = (() => {
    const yearMatch = subtitle.match(/(\d{4})\s*年/);
    if (yearMatch) return yearMatch[1];
    if (detailTarget.source === 'netease') return '网易云';
    if (detailTarget.source === 'qq') return 'QQ 音乐';
    if (detailTarget.source === 'apple') return 'Apple';
    return '本地';
  })();
  const thirdStatLabel = subtitle.includes('年发行') ? '年份' : '来源';

  const pillBtnStyle: React.CSSProperties = {
    height: 36,
    padding: '0 14px',
    borderRadius: 999,
    border: '1px solid var(--win-stroke-strong)',
    background: 'var(--win-nav-hover)',
    color: 'var(--win-text-primary)',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    fontSize: 13,
    fontWeight: 500,
    cursor: 'pointer',
  };

  return (
    <div>
      <div style={{ marginBottom: 14 }}>
        <Button appearance="subtle" icon={<ArrowLeft20Regular />} onClick={closeDetail}>
          返回
        </Button>
      </div>

      {/* Theme-Adaptive Atmospheric Hero Header */}
      <div className="win-detail-hero">
        {coverUrl && (
          <div
            className="win-detail-hero-bg"
            style={{ backgroundImage: `url("${coverUrl}")` }}
          />
        )}

        <div
          style={{
            position: 'relative',
            zIndex: 1,
            display: 'flex',
            gap: 26,
            alignItems: 'center',
            flexWrap: 'wrap',
          }}
        >
          <div
            style={{
              width: 164,
              height: 164,
              borderRadius: isArtist ? '50%' : 12,
              overflow: 'hidden',
              flexShrink: 0,
              background: 'var(--win-nav-active)',
              boxShadow: '0 10px 28px rgba(0,0,0,0.18)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {coverUrl ? (
              <img
                src={coverUrl}
                alt={title}
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
              />
            ) : (
              <MusicNote224Regular style={{ fontSize: 48, opacity: 0.5 }} />
            )}
          </div>

          <div style={{ flex: 1, minWidth: 240 }}>
            <h1
              style={{
                margin: '0 0 6px',
                fontSize: 28,
                fontWeight: 700,
                lineHeight: 1.24,
              }}
            >
              {title}
            </h1>
            {subtitle && (
              <div className="win-detail-hero-sub" style={{ fontSize: 13.5, marginBottom: 16 }}>
                {subtitle.split('·')[0].trim()}
              </div>
            )}

            {/* 3-Column Metrics Row (Count | Duration | Year/Source) */}
            <div style={{ display: 'flex', gap: 28, marginBottom: 18, alignItems: 'flex-end' }}>
              <div>
                <div style={{ fontSize: 17, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                  {songs.length}
                </div>
                <div className="win-detail-hero-label">歌曲</div>
              </div>
              <div>
                <div style={{ fontSize: 17, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                  {totalDurationText}
                </div>
                <div className="win-detail-hero-label">时长</div>
              </div>
              <div>
                <div style={{ fontSize: 17, fontWeight: 700 }}>{thirdStatValue}</div>
                <div className="win-detail-hero-label">{thirdStatLabel}</div>
              </div>
            </div>

            {/* Capsule Action Pills */}
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                style={pillBtnStyle}
                disabled={songs.length === 0}
                onClick={() => {
                  setPlayMode('loop');
                  audioEngine.playTrack(songs[0], songs);
                }}
              >
                <ArrowRepeatAll20Regular />
                <span>列表循环</span>
              </button>
              <button
                style={{ ...pillBtnStyle, width: 38, padding: 0 }}
                disabled={songs.length === 0}
                title="顺序播放"
                onClick={() => {
                  setPlayMode('sequence');
                  audioEngine.playTrack(songs[0], songs);
                }}
              >
                <ArrowSortDownLines20Regular />
              </button>
              <button
                style={{ ...pillBtnStyle, width: 38, padding: 0 }}
                disabled={songs.length === 0}
                title="智能随机播放"
                onClick={() => {
                  setPlayMode('shuffle');
                  const rand = Math.floor(Math.random() * songs.length);
                  audioEngine.playTrack(songs[rand], songs);
                }}
              >
                <ArrowShuffle20Regular />
              </button>
              {isPlaylist && (
                <button
                  style={pillBtnStyle}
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
                  {isPinned ? <Pin20Filled /> : <Pin20Regular />}
                  <span>{isPinned ? '已固定' : '固定到侧栏'}</span>
                </button>
              )}
              {isPlaylist && detailTarget.source !== 'local' && songs.length > 0 && (
                <button
                  style={pillBtnStyle}
                  onClick={() => {
                    const platformLabel =
                      detailTarget.source === 'netease'
                        ? '网易云'
                        : detailTarget.source === 'qq'
                        ? 'QQ 音乐'
                        : detailTarget.source === 'apple'
                        ? 'Apple Music'
                        : '跨源';
                    const saved = importCrossPlaylist({
                      name: title || detailTarget.name,
                      tracks: songs,
                      coverUrl: coverUrl || detailTarget.coverUrl,
                      description: desc || subtitle,
                      sourcePlatform: platformLabel,
                    });
                    showToast(`已导出到跨源歌单「${saved.name}」（共 ${saved.tracks.length} 首）`);
                  }}
                >
                  <ArrowExportUp20Regular />
                  <span>导出到跨源歌单</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {isAlbum && (desc || albumMeta.company || albumMeta.subType) && (
        <div className="win-wiki-card" style={{ marginBottom: 18 }}>
          {(albumMeta.company || albumMeta.subType) && (
            <div className="win-wiki-tags" style={{ marginBottom: desc ? 10 : 0 }}>
              {albumMeta.subType && <span className="win-wiki-tag">类型：{albumMeta.subType}</span>}
              {albumMeta.company && <span className="win-wiki-tag">发行：{albumMeta.company}</span>}
            </div>
          )}
          {desc && (
            <>
              <div
                className="win-wiki-text"
                style={
                  descExpanded
                    ? undefined
                    : {
                        display: '-webkit-box',
                        WebkitLineClamp: 3,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                      }
                }
              >
                {desc}
              </div>
              {desc.length > 120 && (
                <button
                  type="button"
                  className="win-desc-toggle"
                  onClick={() => setDescExpanded((v) => !v)}
                >
                  {descExpanded ? '收起简介' : '展开全部简介'}
                </button>
              )}
            </>
          )}
        </div>
      )}

      {isArtist && (albums.length > 0 || desc || artistIntro.length > 0) && (
        <div style={{ marginBottom: 14 }}>
          <TabList
            selectedValue={artistTab}
            onTabSelect={(_, d) => setArtistTab(d.value as 'songs' | 'albums' | 'about')}
          >
            <Tab value="songs">热门单曲 ({songs.length})</Tab>
            {albums.length > 0 && <Tab value="albums">专辑 ({albums.length})</Tab>}
            {(desc || artistIntro.length > 0) && <Tab value="about">歌手介绍</Tab>}
          </TabList>
        </div>
      )}

      {isArtist && artistTab === 'about' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, paddingBottom: 24 }}>
          {desc && (
            <div className="win-wiki-card">
              <div className="win-wiki-title">歌手简介</div>
              <div className="win-wiki-text">{desc}</div>
            </div>
          )}
          {artistIntro.map((sec, idx) => (
            <div key={`${sec.title}_${idx}`} className="win-wiki-card">
              {sec.title && <div className="win-wiki-title">{sec.title}</div>}
              <div className="win-wiki-text">{sec.text}</div>
            </div>
          ))}
        </div>
      ) : isArtist && artistTab === 'albums' ? (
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
