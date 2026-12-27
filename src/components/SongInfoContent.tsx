import React, { useEffect, useState } from 'react';
import { Button } from '@fluentui/react-components';
import { Play16Filled, ThumbLike16Regular } from '@fluentui/react-icons';
import {
  neteaseApi,
  type SongCommentItem,
  type SongWikiResponse,
} from '../services/api';
import { audioEngine } from '../services/audioEngine';
import { formatCommentBadge, formatCompactCount } from '../services/commentCount';
import { usePlayerStore } from '../store/playerStore';
import type { Track } from '../types/music';

export type SongInfoTab = 'comments' | 'wiki';

export interface SongInfoContentProps {
  track: Track;
  variant: 'drawer' | 'immersive';
  activeTab: SongInfoTab;
  onTabChange?: (tab: SongInfoTab) => void;
  onCommentTotalChange?: (total: number) => void;
  onJumpDone?: () => void;
  headerRight?: React.ReactNode;
  hideTabs?: boolean;
}

function formatYear(ms: number): string {
  if (!ms || ms <= 0) return '';
  try {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    return String(d.getFullYear());
  } catch {
    return '';
  }
}

function formatFullDate(ms: number): string {
  if (!ms || ms <= 0) return '';
  try {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate()
    ).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

export const SongInfoContent: React.FC<SongInfoContentProps> = ({
  track,
  variant,
  activeTab,
  onTabChange,
  onCommentTotalChange,
  onJumpDone,
  headerRight,
  hideTabs = false,
}) => {
  const openDetail = usePlayerStore((s) => s.openDetail);
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen);

  const [loadingComments, setLoadingComments] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [total, setTotal] = useState(0);
  const [more, setMore] = useState(false);
  const [hotComments, setHotComments] = useState<SongCommentItem[]>([]);
  const [comments, setComments] = useState<SongCommentItem[]>([]);
  const [resolvedSongId, setResolvedSongId] = useState('');
  const [commentErr, setCommentErr] = useState<string | null>(null);

  const [loadingWiki, setLoadingWiki] = useState(false);
  const [wiki, setWiki] = useState<SongWikiResponse | null>(null);
  const [wikiErr, setWikiErr] = useState<string | null>(null);
  const [albumExpanded, setAlbumExpanded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const rawId = track.source === 'netease' ? track.rawId : undefined;
    const keyword = `${track.title} ${track.artist.split('/')[0] || ''}`.trim();

    setCommentErr(null);
    setWikiErr(null);
    setHotComments([]);
    setComments([]);
    setTotal(0);
    setMore(false);
    setResolvedSongId('');
    setWiki(null);
    setAlbumExpanded(false);

    setLoadingComments(true);
    neteaseApi
      .songComments({ id: rawId, keyword, limit: 20, offset: 0 })
      .then((res) => {
        if (cancelled) return;
        const nextTotal = res.total || 0;
        setResolvedSongId(res.songId || rawId || '');
        setTotal(nextTotal);
        onCommentTotalChange?.(nextTotal);
        setMore(Boolean(res.more));
        setHotComments(res.hotComments || []);
        setComments(res.comments || []);
      })
      .catch((err) => {
        if (!cancelled) setCommentErr(err?.message || '评论加载失败');
      })
      .finally(() => {
        if (!cancelled) setLoadingComments(false);
      });

    setLoadingWiki(true);
    neteaseApi
      .songWiki({ id: rawId, keyword })
      .then((res) => {
        if (!cancelled) setWiki(res);
      })
      .catch((err) => {
        if (!cancelled) setWikiErr(err?.message || '百科加载失败');
      })
      .finally(() => {
        if (!cancelled) setLoadingWiki(false);
      });

    return () => {
      cancelled = true;
    };
  }, [track.id]);

  const handleLoadMore = async () => {
    if (loadingMore || !more) return;
    setLoadingMore(true);
    try {
      const keyword = `${track.title} ${track.artist.split('/')[0] || ''}`.trim();
      const res = await neteaseApi.songComments({
        id: resolvedSongId || (track.source === 'netease' ? track.rawId : undefined),
        keyword,
        limit: 20,
        offset: comments.length,
      });
      setMore(Boolean(res.more));
      if (res.total) {
        setTotal(res.total);
        onCommentTotalChange?.(res.total);
      }
      const seen = new Set(comments.map((c) => c.id));
      const added = (res.comments || []).filter((c) => !seen.has(c.id));
      setComments((prev) => [...prev, ...added]);
    } catch {
      // keep existing items
    } finally {
      setLoadingMore(false);
    }
  };

  const jumpTo = (target: Parameters<typeof openDetail>[0]) => {
    onJumpDone?.();
    if (variant === 'immersive') {
      setFullPlayerOpen(false);
    }
    openDetail(target);
  };

  const isImm = variant === 'immersive';
  const rootCls = isImm ? 'si-root is-immersive' : 'si-root is-drawer';

  const metrics: Array<{ label: string; value: string }> = [];
  if (wiki?.redCount && wiki.redCount > 0) {
    metrics.push({ label: '红心收藏', value: formatCompactCount(wiki.redCount) || wiki.redCountDesc || '' });
  }
  if (wiki?.bpm && wiki.bpm > 0) {
    metrics.push({ label: 'BPM 节奏', value: String(wiki.bpm) });
  }
  if (wiki?.publishTime && wiki.publishTime > 0) {
    metrics.push({ label: '发行年份', value: formatYear(wiki.publishTime) });
  }
  if (wiki?.language) {
    metrics.push({ label: '语种', value: wiki.language });
  }

  const pills: string[] = [];
  for (const g of wiki?.genres || []) if (g) pills.push(g);
  for (const m of wiki?.moodTags || []) if (m && !pills.includes(m)) pills.push(m);
  if (wiki?.company) pills.push(wiki.company);
  if (wiki?.maxQualityLabel) pills.push(`最高音质：${wiki.maxQualityLabel}`);

  const hasAnyWiki = Boolean(
    wiki &&
      (metrics.length > 0 ||
        pills.length > 0 ||
        (wiki.creators && wiki.creators.length > 0) ||
        (wiki.awards && wiki.awards.length > 0) ||
        wiki.blocks.length > 0 ||
        wiki.albumDesc ||
        (wiki.similarSongs && wiki.similarSongs.length > 0) ||
        (wiki.relatedPlaylists && wiki.relatedPlaylists.length > 0) ||
        wiki.tags.length > 0)
  );

  const renderComment = (c: SongCommentItem) => (
    <div key={c.id} className="si-comment-item">
      {c.user.avatarUrl ? (
        <img
          className="si-comment-avatar"
          src={c.user.avatarUrl}
          alt=""
          loading="lazy"
          decoding="async"
        />
      ) : (
        <span className="si-comment-avatar si-comment-avatar-fallback">
          {c.user.nickname.slice(0, 1)}
        </span>
      )}
      <div className="si-comment-main">
        <div className="si-comment-head">
          <span className="si-comment-user">{c.user.nickname}</span>
          <span className="si-comment-right">
            {c.likedCount > 0 && (
              <span className="si-comment-likes">
                <ThumbLike16Regular style={{ width: 13, height: 13 }} />
                {formatCommentBadge(c.likedCount)}
              </span>
            )}
            {c.timeStr && <span className="si-comment-time">{c.timeStr}</span>}
          </span>
        </div>
        <div className="si-comment-body">{c.content}</div>
        {c.beReplied?.content && (
          <div className="si-comment-reply">
            <span className="si-comment-reply-user">@{c.beReplied.user}：</span>
            <span>{c.beReplied.content}</span>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className={rootCls}>
      {!hideTabs && (
        <div className="si-tabs-bar">
          <div className="si-tabs">
            <button
              type="button"
              className={`si-tab ${activeTab === 'comments' ? 'is-active' : ''}`}
              onClick={() => onTabChange?.('comments')}
            >
              评论
              {total > 0 && <span className="si-tab-count">{formatCommentBadge(total)}</span>}
            </button>
            <button
              type="button"
              className={`si-tab ${activeTab === 'wiki' ? 'is-active' : ''}`}
              onClick={() => onTabChange?.('wiki')}
            >
              歌曲百科
            </button>
          </div>
          {headerRight}
        </div>
      )}

      <div className="si-scroll">
        {activeTab === 'comments' ? (
          loadingComments ? (
            <div className="si-empty">正在加载网易云评论…</div>
          ) : commentErr ? (
            <div className="si-empty">{commentErr}</div>
          ) : hotComments.length === 0 && comments.length === 0 ? (
            <div className="si-empty">暂未找到该曲目的网易云评论</div>
          ) : (
            <div className="si-comments-wrap">
              {hotComments.length > 0 && (
                <div className="si-section">
                  <div className="si-section-title">精彩热评</div>
                  {hotComments.map(renderComment)}
                </div>
              )}
              {comments.length > 0 && (
                <div className="si-section">
                  <div className="si-section-title">
                    最新评论{total > 0 ? ` · ${total.toLocaleString()} 条` : ''}
                  </div>
                  {comments.map(renderComment)}
                </div>
              )}
              {more && (
                <div className="si-more-wrap">
                  {isImm ? (
                    <button
                      type="button"
                      className="si-ghost-btn"
                      onClick={handleLoadMore}
                      disabled={loadingMore}
                    >
                      {loadingMore ? '加载中…' : '加载更多评论'}
                    </button>
                  ) : (
                    <Button size="small" onClick={handleLoadMore} disabled={loadingMore}>
                      {loadingMore ? '加载中…' : '加载更多评论'}
                    </Button>
                  )}
                </div>
              )}
            </div>
          )
        ) : loadingWiki ? (
          <div className="si-empty">正在获取歌曲百科与创作信息…</div>
        ) : wikiErr ? (
          <div className="si-empty">{wikiErr}</div>
        ) : !hasAnyWiki || !wiki ? (
          <div className="si-empty">暂未获取到该曲目的百科信息</div>
        ) : (
          <div className="si-wiki-stack">
            {/* Core Metrics Grid */}
            {metrics.length > 0 && (
              <div
                className="si-metrics-grid"
                style={{
                  gridTemplateColumns: `repeat(${Math.min(metrics.length, 4)}, minmax(0, 1fr))`,
                }}
              >
                {metrics.map((m) => (
                  <div key={m.label} className="si-metric-card">
                    <div className="si-metric-label">{m.label}</div>
                    <div className="si-metric-value">{m.value}</div>
                  </div>
                ))}
              </div>
            )}

            {/* Style, Mood, Label & Max Quality */}
            {(pills.length > 0 || wiki.tags.length > 0) && (
              <div className="si-card">
                <div className="si-card-title">曲风与标签</div>
                <div className="si-pills">
                  {pills.map((p, idx) => (
                    <span key={`${p}_${idx}`} className="si-pill">
                      {p}
                    </span>
                  ))}
                  {wiki.tags.map((tg, idx) => (
                    <span key={`${tg.label}_${idx}`} className="si-pill">
                      {tg.label}：{tg.value}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Production & Creators */}
            {wiki.creators && wiki.creators.length > 0 && (
              <div className="si-card">
                <div className="si-card-title">创作与制作团队</div>
                <div className="si-creators-grid">
                  {wiki.creators.map((c, idx) => {
                    const clickable = Boolean(c.id);
                    return (
                      <div
                        key={`${c.role}_${c.name}_${idx}`}
                        className={`si-creator-item ${clickable ? 'is-clickable' : ''}`}
                        onClick={() => {
                          if (!c.id) return;
                          jumpTo({
                            type: 'artist',
                            id: c.id,
                            name: c.name,
                            source: 'netease',
                          });
                        }}
                      >
                        {c.avatarUrl ? (
                          <img
                            className="si-creator-avatar"
                            src={c.avatarUrl}
                            alt=""
                            loading="lazy"
                            decoding="async"
                          />
                        ) : (
                          <span className="si-creator-avatar si-creator-avatar-fallback">
                            {c.name.slice(0, 1)}
                          </span>
                        )}
                        <div className="si-creator-meta">
                          <div className="si-creator-name">{c.name}</div>
                          <div className="si-creator-role">
                            {c.role}
                            {c.signature ? ` · ${c.signature}` : ''}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Awards */}
            {wiki.awards && wiki.awards.length > 0 && (
              <div className="si-card">
                <div className="si-card-title">获奖与荣誉</div>
                <div className="si-text-list">
                  {wiki.awards.map((a, i) => (
                    <div key={i} className="si-text">
                      {a}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Album Description (Collapsible) */}
            {wiki.albumDesc && (
              <div className="si-card">
                <div className="si-card-head">
                  <span className="si-card-title">
                    专辑简介{wiki.album || track.album ? ` · ${wiki.album || track.album}` : ''}
                  </span>
                  {wiki.albumDesc.length > 90 && (
                    <button
                      type="button"
                      className="si-link-btn"
                      onClick={() => setAlbumExpanded((v) => !v)}
                    >
                      {albumExpanded ? '收起' : '展开全文'}
                    </button>
                  )}
                </div>
                <div className={`si-text ${albumExpanded ? '' : 'is-clamped'}`}>
                  {wiki.albumDesc}
                </div>
                {wiki.publishTime > 0 && (
                  <div className="si-subtle-meta">发行于 {formatFullDate(wiki.publishTime)}</div>
                )}
              </div>
            )}

            {/* Similar Songs */}
            {wiki.similarSongs && wiki.similarSongs.length > 0 && (
              <div className="si-card">
                <div className="si-card-title">相似歌曲</div>
                <div className="si-simi-grid">
                  {wiki.similarSongs.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      className="si-simi-item"
                      onClick={() => audioEngine.playTrack(s, [s])}
                    >
                      <div className="si-simi-text">
                        <div className="si-simi-title">{s.title}</div>
                        <div className="si-simi-artist">{s.artist}</div>
                      </div>
                      <span className="si-simi-play">
                        <Play16Filled style={{ width: 13, height: 13 }} />
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Related Playlists */}
            {wiki.relatedPlaylists && wiki.relatedPlaylists.length > 0 && (
              <div className="si-card">
                <div className="si-card-title">相关歌单</div>
                <div className="si-playlists-grid">
                  {wiki.relatedPlaylists.map((pl) => (
                    <button
                      key={pl.id}
                      type="button"
                      className="si-playlist-item"
                      onClick={() =>
                        jumpTo({
                          type: 'playlist',
                          id: pl.id,
                          name: pl.name,
                          source: 'netease',
                          coverUrl: pl.coverUrl,
                        })
                      }
                    >
                      {pl.coverUrl ? (
                        <img
                          className="si-playlist-cover"
                          src={pl.coverUrl}
                          alt=""
                          loading="lazy"
                          decoding="async"
                        />
                      ) : (
                        <span className="si-playlist-cover" />
                      )}
                      <div className="si-playlist-text">
                        <div className="si-playlist-name">{pl.name}</div>
                        <div className="si-playlist-sub">
                          {pl.playCount > 0 ? `${formatCompactCount(pl.playCount)} 播放` : ''}
                          {pl.playCount > 0 && pl.trackCount > 0 ? ' · ' : ''}
                          {pl.trackCount > 0 ? `${pl.trackCount} 首` : ''}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Remaining Raw Wiki Blocks */}
            {wiki.blocks.map((blk, i) => (
              <div key={`${blk.title}_${i}`} className="si-card">
                <div className="si-card-title">{blk.title}</div>
                <div className="si-text-list">
                  {blk.items.map((line, j) => (
                    <div key={j} className="si-text">
                      {line}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
