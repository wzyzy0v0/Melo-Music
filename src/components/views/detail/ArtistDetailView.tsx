import React, { useMemo, useState } from 'react';
import {
  ArrowDownload20Regular,
  ArrowLeft20Regular,
  ArrowShuffle20Regular,
  ChevronRight16Regular,
  Dismiss16Regular,
  MusicNote224Regular,
  Play16Filled,
  Search16Regular,
} from '@fluentui/react-icons';
import { neteaseApi } from '../../../services/api';
import { audioEngine } from '../../../services/audioEngine';
import { downloadTracksBatch } from '../../../services/trackActions';
import { usePlayerStore } from '../../../store/playerStore';
import type { Track } from '../../../types/music';
import { TrackTable } from '../../TrackTable';

export interface ArtistAlbumItem {
  id: string;
  name: string;
  coverUrl: string;
  publishTime: number;
  size: number;
  type?: string;
  subType?: string;
  artistName?: string;
}

export interface SimilarArtistItem {
  id: string;
  name: string;
  avatarUrl: string;
  albumSize: number;
  musicSize: number;
}

export interface ArtistDetailViewProps {
  loading: boolean;
  title: string;
  coverUrl: string;
  bannerUrl?: string;
  alias?: string[];
  identities?: string[];
  musicSize?: number;
  albumSize?: number;
  subtitle: string;
  desc: string;
  artistIntro: Array<{ title: string; text: string }>;
  songs: Track[];
  albums: ArtistAlbumItem[];
  similarArtists: SimilarArtistItem[];
  onBack: () => void;
}

function formatDurationShort(ms?: number): string {
  if (!ms || ms <= 0) return '--:--';
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function isSingleOrEp(al: ArtistAlbumItem): boolean {
  const t = `${al.type || ''} ${al.subType || ''}`.toLowerCase();
  if (/single|ep|单曲|mini/.test(t)) return true;
  if (al.size > 0 && al.size <= 5) return true;
  return false;
}

export const ArtistDetailView: React.FC<ArtistDetailViewProps> = ({
  loading,
  title,
  coverUrl,
  bannerUrl,
  alias = [],
  musicSize = 0,
  albumSize = 0,
  subtitle,
  desc,
  artistIntro,
  songs,
  albums,
  similarArtists,
  onBack,
}) => {
  const openDetail = usePlayerStore((s) => s.openDetail);
  const setPlayMode = usePlayerStore((s) => s.setPlayMode);

  const [tab, setTab] = useState<'overview' | 'songs' | 'albums' | 'about'>('overview');
  const [albumFilter, setAlbumFilter] = useState<'all' | 'album' | 'single'>('all');
  const [songQuery, setSongQuery] = useState('');

  const topSongs = useMemo(() => songs.slice(0, 5), [songs]);

  const filteredSongs = useMemo(() => {
    const q = songQuery.trim().toLowerCase();
    if (!q) return songs;
    return songs.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.album.toLowerCase().includes(q) ||
        s.artist.toLowerCase().includes(q)
    );
  }, [songs, songQuery]);

  const filteredAlbums = useMemo(() => {
    if (albumFilter === 'all') return albums;
    if (albumFilter === 'single') return albums.filter(isSingleOrEp);
    return albums.filter((a) => !isSingleOrEp(a));
  }, [albums, albumFilter]);

  const overviewAlbums = useMemo(() => albums.slice(0, 10), [albums]);
  const overviewSimilar = useMemo(() => similarArtists.slice(0, 10), [similarArtists]);

  const washUrl = coverUrl || bannerUrl || '';

  const metaParts: string[] = [];
  if (alias.length > 0 && alias[0]) metaParts.push(alias[0]);
  if (musicSize > 0 || songs.length > 0) metaParts.push(`${musicSize || songs.length} 首歌曲`);
  if (albumSize > 0 || albums.length > 0) metaParts.push(`${albumSize || albums.length} 张专辑`);
  const statLine = metaParts.length > 0 ? metaParts.join(' · ') : subtitle;

  const playAlbumDirect = async (al: ArtistAlbumItem, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const data = await neteaseApi.albumDetail({ id: al.id, name: al.name });
      if (data.songs?.length) {
        audioEngine.playTrack(data.songs[0], data.songs);
      }
    } catch {
      openDetail({ type: 'album', id: al.id, name: al.name, coverUrl: al.coverUrl, source: 'netease' });
    }
  };

  return (
    <div className="ambient-page-shell">
      {washUrl && (
        <div className="ambient-page-wash" aria-hidden="true">
          <div
            className="ambient-page-wash-img"
            style={{ backgroundImage: `url("${washUrl}")` }}
          />
        </div>
      )}

      <div className="ambient-page-inner">
        <button type="button" className="win-detail-back" onClick={onBack}>
          <ArrowLeft20Regular />
          <span>返回</span>
        </button>

        {/* Borderless Large Circle Portrait Hero  */}
        <div className="detail-open-hero">
          <div className="detail-open-artist-avatar">
            {coverUrl ? (
              <img src={coverUrl} alt={title} />
            ) : (
              <MusicNote224Regular style={{ fontSize: 64, opacity: 0.45 }} />
            )}
          </div>

          <div className="detail-open-hero-info">
            <h1 className="detail-open-artist-title">{title || '歌手详情'}</h1>
            {statLine && <div className="detail-open-meta">{statLine}</div>}

            <div className="win-detail-actions" style={{ marginTop: 18 }}>
              <button
                type="button"
                className="win-detail-play-primary"
                disabled={songs.length === 0}
                onClick={() => {
                  setPlayMode('loop');
                  audioEngine.playTrack(songs[0], songs);
                }}
              >
                <Play16Filled />
                <span>播放全部</span>
              </button>
              <button
                type="button"
                className="win-detail-hero-pill"
                disabled={songs.length === 0}
                onClick={() => {
                  setPlayMode('shuffle');
                  const rand = Math.floor(Math.random() * songs.length);
                  audioEngine.playTrack(songs[rand], songs);
                }}
              >
                <ArrowShuffle20Regular />
                <span>随机播放</span>
              </button>
              <button
                type="button"
                className="win-detail-hero-pill"
                disabled={songs.length === 0}
                onClick={() => downloadTracksBatch(songs, { collectionName: title })}
              >
                <ArrowDownload20Regular />
                <span>下载全部</span>
              </button>
            </div>
          </div>
        </div>

        {/* Minimal Pill Tabs */}
        <div className="detail-toolbar">
          <div className="win-detail-seg" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'overview'}
              className={tab === 'overview' ? 'is-active' : ''}
              onClick={() => setTab('overview')}
            >
              概览
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'songs'}
              className={tab === 'songs' ? 'is-active' : ''}
              onClick={() => setTab('songs')}
            >
              全部歌曲 ({songs.length})
            </button>
            {albums.length > 0 && (
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'albums'}
                className={tab === 'albums' ? 'is-active' : ''}
                onClick={() => setTab('albums')}
              >
                专辑 ({albums.length})
              </button>
            )}
            {(desc || artistIntro.length > 0) && (
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'about'}
                className={tab === 'about' ? 'is-active' : ''}
                onClick={() => setTab('about')}
              >
                歌手详情
              </button>
            )}
          </div>
        </div>

        {tab === 'overview' && (
          <div className="detail-artist-overview">
            {/* Clean 5-song Popular Table */}
            <section className="detail-section">
              <div className="detail-section-head">
                <h2>热门歌曲</h2>
                {songs.length > topSongs.length && (
                  <button
                    type="button"
                    className="detail-section-more"
                    onClick={() => setTab('songs')}
                  >
                    显示更多 <ChevronRight16Regular />
                  </button>
                )}
              </div>

              {topSongs.length === 0 ? (
                <div className="win-card detail-comments-empty">
                  {loading ? '正在加载热门曲目…' : '暂无曲目'}
                </div>
              ) : (
                <div className="detail-clean-tracklist">
                  <div className="detail-clean-tracklist-head">
                    <span className="col-idx">#</span>
                    <span className="col-title">歌曲</span>
                    <span className="col-album">专辑</span>
                    <span className="col-dur">时长</span>
                  </div>
                  {topSongs.map((track, idx) => (
                    <div
                      key={track.id}
                      className="detail-clean-track-row"
                      onClick={() => audioEngine.playTrack(track, songs)}
                    >
                      <span className="col-idx">
                        <span className="idx-num">{idx + 1}</span>
                        <span className="idx-play">
                          <Play16Filled />
                        </span>
                      </span>
                      <div className="col-title">
                        <div className="detail-clean-cover">
                          {track.coverUrl ? (
                            <img
                              src={track.coverUrl}
                              alt={track.title}
                              loading="lazy"
                              decoding="async"
                            />
                          ) : (
                            <MusicNote224Regular style={{ width: 18, height: 18, opacity: 0.45 }} />
                          )}
                        </div>
                        <div className="detail-clean-title-wrap">
                          <div className="detail-clean-title win-ellipsis">{track.title}</div>
                          <div className="detail-clean-artist win-ellipsis">{track.artist}</div>
                        </div>
                      </div>
                      <div
                        className="col-album win-ellipsis"
                        onClick={(e) => {
                          if (!track.album) return;
                          e.stopPropagation();
                          openDetail({
                            type: 'album',
                            id: track.albumId || '',
                            name: track.album,
                            coverUrl: track.coverUrl,
                            source: 'netease',
                          });
                        }}
                      >
                        {track.album || '—'}
                      </div>
                      <span className="col-dur">{formatDurationShort(track.durationMs)}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 5-Column Flat Grid: Albums (NO horizontal scrollbar) */}
            {overviewAlbums.length > 0 && (
              <section className="detail-section">
                <div className="detail-section-head">
                  <h2>专辑</h2>
                  {albums.length > 0 && (
                    <button
                      type="button"
                      className="detail-section-more"
                      onClick={() => setTab('albums')}
                    >
                      查看全部 ({albums.length}) <ChevronRight16Regular />
                    </button>
                  )}
                </div>
                <div className="detail-grid-5">
                  {overviewAlbums.map((al) => (
                    <div
                      key={al.id}
                      className="win-album-card"
                      onClick={() =>
                        openDetail({
                          type: 'album',
                          id: al.id,
                          name: al.name,
                          coverUrl: al.coverUrl,
                          source: 'netease',
                        })
                      }
                    >
                      <div className="win-album-cover-wrap">
                        <img src={al.coverUrl} alt={al.name} loading="lazy" decoding="async" />
                        <button
                          type="button"
                          className="win-album-play-btn"
                          aria-label={`播放专辑 ${al.name}`}
                          onClick={(e) => playAlbumDirect(al, e)}
                        >
                          <Play16Filled style={{ marginLeft: 1 }} />
                        </button>
                      </div>
                      <div className="win-album-name win-ellipsis">{al.name}</div>
                      <div className="win-album-meta">
                        {al.publishTime ? `${new Date(al.publishTime).getFullYear()} · ` : ''}
                        {al.size} 首
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* 5-Column Flat Grid: Similar Artists (NO horizontal scrollbar) */}
            {overviewSimilar.length > 0 && (
              <section className="detail-section">
                <div className="detail-section-head">
                  <h2>相似艺人</h2>
                </div>
                <div className="detail-artist-grid-5">
                  {overviewSimilar.map((ar) => (
                    <div
                      key={ar.id}
                      className="detail-simi-flat-card"
                      onClick={() =>
                        openDetail({
                          type: 'artist',
                          id: ar.id,
                          name: ar.name,
                          coverUrl: ar.avatarUrl,
                          source: 'netease',
                        })
                      }
                    >
                      <div className="detail-simi-flat-avatar">
                        {ar.avatarUrl ? (
                          <img src={ar.avatarUrl} alt={ar.name} loading="lazy" decoding="async" />
                        ) : (
                          <MusicNote224Regular style={{ fontSize: 34, opacity: 0.4 }} />
                        )}
                      </div>
                      <div className="detail-simi-flat-name win-ellipsis">{ar.name}</div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* About Excerpt */}
            {desc && (
              <section className="detail-section">
                <div className="detail-section-head">
                  <h2>关于 {title}</h2>
                  {(desc.length > 120 || artistIntro.length > 0) && (
                    <button
                      type="button"
                      className="detail-section-more"
                      onClick={() => setTab('about')}
                    >
                      阅读完整百科 <ChevronRight16Regular />
                    </button>
                  )}
                </div>
                <div className="win-wiki-card detail-artist-bio-card" onClick={() => setTab('about')}>
                  <div className="detail-artist-bio-excerpt">{desc}</div>
                </div>
              </section>
            )}
          </div>
        )}

        {tab === 'songs' && (
          <div className="detail-section">
            <div className="detail-inline-filter">
              <div className="detail-search-box">
                <Search16Regular className="detail-search-icon" />
                <input
                  type="text"
                  placeholder="筛选歌名或专辑…"
                  value={songQuery}
                  onChange={(e) => setSongQuery(e.target.value)}
                />
                {songQuery && (
                  <button
                    type="button"
                    className="detail-search-clear"
                    aria-label="清空筛选"
                    onClick={() => setSongQuery('')}
                  >
                    <Dismiss16Regular />
                  </button>
                )}
              </div>
              {songQuery && (
                <span className="detail-filter-count">
                  匹配 {filteredSongs.length} / {songs.length} 首
                </span>
              )}
            </div>
            <TrackTable
              tracks={filteredSongs}
              emptyText={loading ? '加载中…' : songQuery ? '没有匹配的歌曲' : '暂无曲目'}
            />
          </div>
        )}

        {tab === 'albums' && (
          <div className="detail-section">
            <div className="detail-chip-row">
              {(
                [
                  ['all', `全部 (${albums.length})`],
                  ['album', `录音室专辑 (${albums.filter((a) => !isSingleOrEp(a)).length})`],
                  ['single', `单曲与 EP (${albums.filter(isSingleOrEp).length})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`detail-filter-chip ${albumFilter === key ? 'is-active' : ''}`}
                  onClick={() => setAlbumFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
            {filteredAlbums.length === 0 ? (
              <div className="win-card detail-comments-empty">该分类暂无发行作品</div>
            ) : (
              <div className="detail-grid-5">
                {filteredAlbums.map((al) => (
                  <div
                    key={al.id}
                    className="win-album-card"
                    onClick={() =>
                      openDetail({
                        type: 'album',
                        id: al.id,
                        name: al.name,
                        coverUrl: al.coverUrl,
                        source: 'netease',
                      })
                    }
                  >
                    <div className="win-album-cover-wrap">
                      <img src={al.coverUrl} alt={al.name} loading="lazy" decoding="async" />
                      <button
                        type="button"
                        className="win-album-play-btn"
                        aria-label={`播放专辑 ${al.name}`}
                        onClick={(e) => playAlbumDirect(al, e)}
                      >
                        <Play16Filled style={{ marginLeft: 1 }} />
                      </button>
                    </div>
                    <div className="win-album-name win-ellipsis">{al.name}</div>
                    <div className="win-album-meta">
                      {al.publishTime ? `${new Date(al.publishTime).getFullYear()} · ` : ''}
                      {al.size} 首
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'about' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, paddingBottom: 28 }}>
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
        )}
      </div>
    </div>
  );
};
