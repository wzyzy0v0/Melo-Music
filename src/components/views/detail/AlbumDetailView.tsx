import React, { useMemo, useState } from 'react';
import {
  ArrowDownload20Regular,
  ArrowLeft20Regular,
  ArrowShuffle20Regular,
  ArrowSortDownLines20Regular,
  Cloud20Regular,
  MusicNote224Regular,
  Play16Filled,
} from '@fluentui/react-icons';
import { neteaseApi } from '../../../services/api';
import { audioEngine } from '../../../services/audioEngine';
import { formatCommentBadge } from '../../../services/commentCount';
import { cacheTracksOffline, downloadTracksBatch } from '../../../services/trackActions';
import { usePlayerStore } from '../../../store/playerStore';
import type { Track } from '../../../types/music';
import { TrackTable } from '../../TrackTable';
import type { ArtistAlbumItem } from './ArtistDetailView';
import { DetailCommentsPanel } from './DetailCommentsPanel';

export interface AlbumDetailViewProps {
  loading: boolean;
  id: string;
  source: string;
  title: string;
  coverUrl: string;
  artistName: string;
  artistId?: string;
  artistAvatar?: string;
  publishTime?: number;
  company?: string;
  subType?: string;
  desc: string;
  commentCount?: number;
  songs: Track[];
  moreAlbums: ArtistAlbumItem[];
  onBack: () => void;
}

function formatDateCn(ms?: number): string {
  if (!ms || ms <= 0) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

function formatDurationTotal(songs: Track[]): string {
  const totalSec = Math.floor(songs.reduce((acc, s) => acc + (s.durationMs || 0), 0) / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  if (h > 0) return `${h} 小时 ${m} 分钟`;
  if (m > 0) return `${m} 分钟`;
  return `${totalSec} 秒`;
}

export const AlbumDetailView: React.FC<AlbumDetailViewProps> = ({
  loading,
  id,
  source,
  title,
  coverUrl,
  artistName,
  artistId,
  artistAvatar,
  publishTime,
  company,
  subType,
  desc,
  commentCount = 0,
  songs,
  moreAlbums,
  onBack,
}) => {
  const openDetail = usePlayerStore((s) => s.openDetail);
  const setPlayMode = usePlayerStore((s) => s.setPlayMode);
  const showToast = usePlayerStore((s) => s.showToast);

  const [tab, setTab] = useState<'tracks' | 'comments' | 'story'>('tracks');
  const [liveCommentTotal, setLiveCommentTotal] = useState<number>(commentCount);
  const [descExpanded, setDescExpanded] = useState(false);
  const [offlineCaching, setOfflineCaching] = useState(false);
  const [offlineProgress, setOfflineProgress] = useState<{ done: number; total: number } | null>(null);
  const [offlineDoneKey, setOfflineDoneKey] = useState('');

  const displayCommentCount = liveCommentTotal || commentCount;

  const discGroups = useMemo(() => {
    const map = new Map<string, Track[]>();
    for (const s of songs) {
      const key = (s.disc || '1').trim() || '1';
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(s);
    }
    const entries = Array.from(map.entries()).map(([disc, list]) => ({
      disc,
      tracks: [...list].sort((a, b) => (a.trackNo || 9999) - (b.trackNo || 9999)),
    }));
    entries.sort((a, b) => a.disc.localeCompare(b.disc, undefined, { numeric: true }));
    return entries;
  }, [songs]);

  const isMultiDisc = discGroups.length > 1;
  const yearText = publishTime ? String(new Date(publishTime).getFullYear()) : '';
  const totalDuration = songs.length > 0 ? formatDurationTotal(songs) : '';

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
      {coverUrl && (
        <div className="ambient-page-wash" aria-hidden="true">
          <div
            className="ambient-page-wash-img"
            style={{ backgroundImage: `url("${coverUrl}")` }}
          />
        </div>
      )}

      <div className="ambient-page-inner">
        <button type="button" className="win-detail-back" onClick={onBack}>
          <ArrowLeft20Regular />
          <span>返回</span>
        </button>

        {/* Borderless Ambient Album Hero */}
        <div className="detail-open-hero">
          <div className="detail-open-album-art">
            {coverUrl ? (
              <img src={coverUrl} alt={title} />
            ) : (
              <MusicNote224Regular style={{ fontSize: 60, opacity: 0.45 }} />
            )}
          </div>

          <div className="detail-open-hero-info">
            <div className="win-detail-eyebrow">
              <span>专辑</span>
              {subType && <span> · {subType}</span>}
            </div>
            <h1 className="detail-album-title">{title}</h1>

            <div className="detail-album-artist-row">
              {artistName && (
                <button
                  type="button"
                  className="detail-album-artist-link"
                  onClick={() =>
                    openDetail({
                      type: 'artist',
                      id: artistId || '',
                      name: artistName,
                      coverUrl: artistAvatar,
                      source: artistId ? 'netease' : 'local',
                    })
                  }
                >
                  {artistAvatar && (
                    <img
                      className="detail-album-artist-avatar"
                      src={artistAvatar}
                      alt=""
                    />
                  )}
                  <span>{artistName}</span>
                </button>
              )}
              {yearText && (
                <>
                  <span className="win-detail-meta-dot">•</span>
                  <span>{yearText}</span>
                </>
              )}
              <span className="win-detail-meta-dot">•</span>
              <span>{songs.length} 首歌曲</span>
              {totalDuration && (
                <>
                  <span className="win-detail-meta-dot">•</span>
                  <span>{totalDuration}</span>
                </>
              )}
            </div>

            {desc && (
              <div
                className={`win-detail-desc ${descExpanded ? 'is-expanded' : ''}`}
                title={descExpanded ? '点击收起' : '点击展开完整简介'}
                onClick={() => setDescExpanded((v) => !v)}
              >
                {desc}
              </div>
            )}

            <div className="win-detail-actions">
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
                <span>播放专辑</span>
              </button>
              <button
                type="button"
                className="win-detail-hero-pill"
                style={{ width: 38, padding: 0 }}
                disabled={songs.length === 0}
                title="随机播放"
                aria-label="随机播放"
                onClick={() => {
                  setPlayMode('shuffle');
                  const rand = Math.floor(Math.random() * songs.length);
                  audioEngine.playTrack(songs[rand], songs);
                }}
              >
                <ArrowShuffle20Regular />
              </button>
              <button
                type="button"
                className="win-detail-hero-pill"
                style={{ width: 38, padding: 0 }}
                disabled={songs.length === 0}
                title="顺序播放"
                aria-label="顺序播放"
                onClick={() => {
                  setPlayMode('sequence');
                  audioEngine.playTrack(songs[0], songs);
                }}
              >
                <ArrowSortDownLines20Regular />
              </button>
              {songs.some((t) => t.source !== 'local') && (
                <>
                  <button
                    type="button"
                    className="win-detail-hero-pill"
                    disabled={songs.length === 0}
                    onClick={() => downloadTracksBatch(songs, { collectionName: title })}
                  >
                    <ArrowDownload20Regular />
                    <span>全部下载</span>
                  </button>
                  <button
                    type="button"
                    className="win-detail-hero-pill"
                    disabled={offlineCaching || songs.length === 0}
                    onClick={async () => {
                      const key = `album:${id || title}`;
                      setOfflineCaching(true);
                      setOfflineProgress({ done: 0, total: songs.length });
                      try {
                        const res = await cacheTracksOffline(songs, (done, total) => {
                          setOfflineProgress({ done, total });
                        });
                        setOfflineDoneKey(key);
                        showToast(`已启动离线缓存：${res.cached} / ${res.total} 首`);
                      } catch (err: unknown) {
                        showToast(err instanceof Error ? err.message : '离线缓存失败');
                      } finally {
                        setOfflineCaching(false);
                      }
                    }}
                  >
                    <Cloud20Regular />
                    <span>
                      {offlineCaching && offlineProgress
                        ? `缓存中 ${offlineProgress.done}/${offlineProgress.total}`
                        : offlineDoneKey === `album:${id || title}`
                        ? '已缓存'
                        : '离线缓存'}
                    </span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Tabs */}
        <div className="detail-toolbar">
          <div className="win-detail-seg" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'tracks'}
              className={tab === 'tracks' ? 'is-active' : ''}
              onClick={() => setTab('tracks')}
            >
              曲目列表 ({songs.length})
            </button>
            {source === 'netease' && id && (
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'comments'}
                className={tab === 'comments' ? 'is-active' : ''}
                onClick={() => setTab('comments')}
              >
                专辑评论{displayCommentCount > 0 ? ` (${formatCommentBadge(displayCommentCount)})` : ''}
              </button>
            )}
            {desc && (
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'story'}
                className={tab === 'story' ? 'is-active' : ''}
                onClick={() => setTab('story')}
              >
                专辑故事
              </button>
            )}
          </div>
        </div>

        {tab === 'tracks' && (
          <div className="detail-section">
            {isMultiDisc ? (
              discGroups.map((grp) => (
                <div key={grp.disc} className="detail-disc-group">
                  <div className="detail-disc-header">
                    <span>Disc {grp.disc}</span>
                    <span className="detail-disc-count">{grp.tracks.length} 首</span>
                  </div>
                  <TrackTable tracks={grp.tracks} collectionName={title} emptyText="暂无曲目" />
                </div>
              ))
            ) : (
              <TrackTable
                tracks={songs}
                collectionName={title}
                emptyText={loading ? '加载中…' : '暂无曲目'}
              />
            )}

            {(publishTime || company || totalDuration) && (
              <div className="detail-album-footnote">
                {publishTime ? <div>发行日期：{formatDateCn(publishTime)}</div> : null}
                {company ? <div>版权发行：{company}</div> : null}
                <div>
                  共 {songs.length} 首曲目{totalDuration ? ` · ${totalDuration}` : ''}
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'comments' && (
          <DetailCommentsPanel
            type="album"
            id={id}
            source={source}
            onTotalChange={setLiveCommentTotal}
          />
        )}

        {tab === 'story' && desc && (
          <div className="win-wiki-card" style={{ marginBottom: 24 }}>
            <div className="win-wiki-title">专辑简介与故事</div>
            <div className="win-wiki-text">{desc}</div>
          </div>
        )}

        {/* More by Artist - 5-column flat grid (NO horizontal scrollbar) */}
        {moreAlbums.length > 0 && (
          <section className="detail-section" style={{ marginTop: 28 }}>
            <div className="detail-section-head">
              <h2>{artistName ? `${artistName} 的更多专辑` : '更多专辑'}</h2>
            </div>
            <div className="detail-grid-5">
              {moreAlbums.slice(0, 10).map((al) => (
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
      </div>
    </div>
  );
};
