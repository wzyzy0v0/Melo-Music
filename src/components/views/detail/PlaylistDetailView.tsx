import React, { useMemo, useState } from 'react';
import {
  ArrowDownload20Regular,
  ArrowExportUp20Regular,
  ArrowLeft20Regular,
  ArrowShuffle20Regular,
  ArrowSortDownLines20Regular,
  Cloud20Regular,
  Dismiss16Regular,
  MusicNote224Regular,
  Pin20Filled,
  Pin20Regular,
  Play16Filled,
  Search16Regular,
} from '@fluentui/react-icons';
import { audioEngine } from '../../../services/audioEngine';
import { formatCommentBadge, formatCompactCount } from '../../../services/commentCount';
import { cacheTracksOffline, downloadTracksBatch } from '../../../services/trackActions';
import { usePlayerStore } from '../../../store/playerStore';
import type { Track } from '../../../types/music';
import { TrackTable } from '../../TrackTable';
import { DetailCommentsPanel } from './DetailCommentsPanel';

type PlaylistSortKey = 'default' | 'title' | 'artist' | 'dur-asc' | 'dur-desc';

export interface PlaylistDetailViewProps {
  loading: boolean;
  id: string;
  source: 'netease' | 'local';
  title: string;
  coverUrl: string;
  creator?: string;
  creatorAvatar?: string;
  tags?: string[];
  playCount?: number;
  subscribedCount?: number;
  updateTime?: number;
  commentCount?: number;
  subtitle: string;
  desc: string;
  songs: Track[];
  onBack: () => void;
}

function formatTotalDuration(songs: Track[]): string {
  const totalSec = Math.floor(songs.reduce((acc, s) => acc + (s.durationMs || 0), 0) / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const sec = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (h > 0) return `${h}:${pad(m)}:${pad(sec)}`;
  return `${m}:${pad(sec)}`;
}

function formatUpdateDate(ms?: number): string {
  if (!ms || ms <= 0) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

export const PlaylistDetailView: React.FC<PlaylistDetailViewProps> = ({
  loading,
  id,
  source,
  title,
  coverUrl,
  creator,
  creatorAvatar,
  tags = [],
  playCount = 0,
  subscribedCount = 0,
  updateTime,
  commentCount = 0,
  subtitle,
  desc,
  songs,
  onBack,
}) => {
  const pinnedPlaylists = usePlayerStore((s) => s.pinnedPlaylists);
  const togglePinPlaylist = usePlayerStore((s) => s.togglePinPlaylist);
  const importCrossPlaylist = usePlayerStore((s) => s.importCrossPlaylist);
  const setPlayMode = usePlayerStore((s) => s.setPlayMode);
  const showToast = usePlayerStore((s) => s.showToast);

  const [tab, setTab] = useState<'songs' | 'comments'>('songs');
  const [liveCommentTotal, setLiveCommentTotal] = useState<number>(commentCount);
  const [descExpanded, setDescExpanded] = useState(false);
  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState<PlaylistSortKey>('default');
  const [offlineCaching, setOfflineCaching] = useState(false);
  const [offlineProgress, setOfflineProgress] = useState<{ done: number; total: number } | null>(null);
  const [offlineDoneKey, setOfflineDoneKey] = useState('');

  const isPinned = pinnedPlaylists.some((p) => p.id === id && p.source === source);
  const displayCommentCount = liveCommentTotal || commentCount;
  const sourceLabel = source === 'netease' ? '网易云' : '跨源歌单';

  const displaySongs = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = q
      ? songs.filter(
          (s) =>
            s.title.toLowerCase().includes(q) ||
            s.artist.toLowerCase().includes(q) ||
            s.album.toLowerCase().includes(q)
        )
      : songs;

    if (sortKey !== 'default') {
      list = [...list].sort((a, b) => {
        if (sortKey === 'title') return a.title.localeCompare(b.title, 'zh-CN');
        if (sortKey === 'artist') return a.artist.localeCompare(b.artist, 'zh-CN');
        if (sortKey === 'dur-asc') return (a.durationMs || 0) - (b.durationMs || 0);
        if (sortKey === 'dur-desc') return (b.durationMs || 0) - (a.durationMs || 0);
        return 0;
      });
    }
    return list;
  }, [songs, query, sortKey]);

  const totalDur = songs.length > 0 ? formatTotalDuration(songs) : '';
  const updateStr = formatUpdateDate(updateTime);

  return (
    <div className="ambient-page-shell">
      {/* Full-page seamless cover ambient wash (extends fig.7 mood to entire page) */}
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

        {/* Borderless Ambient Playlist Hero */}
        <div className="detail-open-hero">
          <div className="detail-open-album-art detail-open-playlist-art">
            {coverUrl ? (
              <img src={coverUrl} alt={title} />
            ) : (
              <MusicNote224Regular style={{ fontSize: 56, opacity: 0.45 }} />
            )}
          </div>

          <div className="detail-open-hero-info">
            <div className="detail-playlist-top-row">
              <span className="win-detail-eyebrow">{sourceLabel}</span>
              {tags.slice(0, 4).map((tag) => (
                <span key={tag} className="detail-playlist-tag">
                  #{tag}
                </span>
              ))}
            </div>

            <h1 className="detail-album-title">{title}</h1>

            <div className="detail-playlist-meta-line">
              {creator ? (
                <span className="detail-playlist-creator">
                  {creatorAvatar && (
                    <img
                      className="detail-playlist-creator-avatar"
                      src={creatorAvatar}
                      alt=""
                    />
                  )}
                  <span>{creator}</span>
                </span>
              ) : subtitle ? (
                <span>{subtitle.split('·')[0].trim()}</span>
              ) : null}
              <span className="win-detail-meta-dot">•</span>
              <span>{songs.length} 首歌曲</span>
              {totalDur && (
                <>
                  <span className="win-detail-meta-dot">•</span>
                  <span>{totalDur}</span>
                </>
              )}
              {playCount > 0 && (
                <>
                  <span className="win-detail-meta-dot">•</span>
                  <span>{formatCompactCount(playCount)} 次播放</span>
                </>
              )}
              {subscribedCount > 0 && (
                <>
                  <span className="win-detail-meta-dot">•</span>
                  <span>{formatCompactCount(subscribedCount)} 收藏</span>
                </>
              )}
              {updateStr && (
                <>
                  <span className="win-detail-meta-dot">•</span>
                  <span>更新于 {updateStr}</span>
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
                disabled={displaySongs.length === 0}
                onClick={() => {
                  setPlayMode('loop');
                  audioEngine.playTrack(displaySongs[0], displaySongs);
                }}
              >
                <Play16Filled />
                <span>播放全部</span>
              </button>
              <button
                type="button"
                className="win-detail-hero-pill"
                style={{ width: 38, padding: 0 }}
                disabled={displaySongs.length === 0}
                title="智能随机播放"
                aria-label="智能随机播放"
                onClick={() => {
                  setPlayMode('shuffle');
                  const rand = Math.floor(Math.random() * displaySongs.length);
                  audioEngine.playTrack(displaySongs[rand], displaySongs);
                }}
              >
                <ArrowShuffle20Regular />
              </button>
              <button
                type="button"
                className="win-detail-hero-pill"
                style={{ width: 38, padding: 0 }}
                disabled={displaySongs.length === 0}
                title="顺序播放"
                aria-label="顺序播放"
                onClick={() => {
                  setPlayMode('sequence');
                  audioEngine.playTrack(displaySongs[0], displaySongs);
                }}
              >
                <ArrowSortDownLines20Regular />
              </button>
              <button
                type="button"
                className="win-detail-hero-pill"
                onClick={() => {
                  const pinned = togglePinPlaylist({
                    id,
                    name: title,
                    coverUrl,
                    source,
                  });
                  showToast(pinned ? '已固定到侧栏' : '已取消侧栏固定');
                }}
              >
                {isPinned ? <Pin20Filled /> : <Pin20Regular />}
                <span>{isPinned ? '已固定' : '固定'}</span>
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
                      const key = `playlist:${id || title}`;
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
                        : offlineDoneKey === `playlist:${id || title}`
                        ? '已缓存'
                        : '离线缓存'}
                    </span>
                  </button>
                </>
              )}
              {source !== 'local' && songs.length > 0 && (
                <button
                  type="button"
                  className="win-detail-hero-pill"
                  onClick={() => {
                    const saved = importCrossPlaylist({
                      name: title,
                      tracks: songs,
                      coverUrl,
                      description: desc || subtitle,
                      sourcePlatform: sourceLabel,
                    });
                    showToast(`已导出到跨源歌单「${saved.name}」（共 ${saved.tracks.length} 首）`);
                  }}
                >
                  <ArrowExportUp20Regular />
                  <span>转存跨源</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Toolbar */}
        <div className="detail-toolbar detail-playlist-toolbar">
          <div className="win-detail-seg" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'songs'}
              className={tab === 'songs' ? 'is-active' : ''}
              onClick={() => setTab('songs')}
            >
              歌曲列表 ({songs.length})
            </button>
            {source === 'netease' && id && (
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'comments'}
                className={tab === 'comments' ? 'is-active' : ''}
                onClick={() => setTab('comments')}
              >
                歌单评论{displayCommentCount > 0 ? ` (${formatCommentBadge(displayCommentCount)})` : ''}
              </button>
            )}
          </div>

          {tab === 'songs' && (
            <div className="detail-playlist-controls">
              <div className="detail-search-box">
                <Search16Regular className="detail-search-icon" />
                <input
                  type="text"
                  placeholder="搜索歌单内歌曲…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {query && (
                  <button
                    type="button"
                    className="detail-search-clear"
                    aria-label="清空搜索"
                    onClick={() => setQuery('')}
                  >
                    <Dismiss16Regular />
                  </button>
                )}
              </div>
              {query && (
                <span className="detail-filter-count">
                  {displaySongs.length} / {songs.length}
                </span>
              )}
              <select
                className="detail-sort-select"
                value={sortKey}
                onChange={(e) => setSortKey(e.target.value as PlaylistSortKey)}
                aria-label="歌单排序"
              >
                <option value="default">默认顺序</option>
                <option value="title">按歌名 A–Z</option>
                <option value="artist">按歌手 A–Z</option>
                <option value="dur-asc">时长从短到长</option>
                <option value="dur-desc">时长从长到短</option>
              </select>
            </div>
          )}
        </div>

        {tab === 'songs' ? (
          <TrackTable
            tracks={displaySongs}
            collectionName={title}
            emptyText={loading ? '加载中…' : query ? '没有找到匹配的歌曲' : '暂无曲目'}
          />
        ) : (
          <DetailCommentsPanel
            type="playlist"
            id={id}
            source={source}
            onTotalChange={setLiveCommentTotal}
          />
        )}
      </div>
    </div>
  );
};
