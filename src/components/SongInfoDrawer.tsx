import React, { useEffect, useState } from 'react';
import { Button, Tab, TabList } from '@fluentui/react-components';
import {
  BookOpen20Regular,
  Comment20Regular,
  Dismiss16Regular,
  MusicNote220Regular,
  ThumbLike16Regular,
} from '@fluentui/react-icons';
import {
  neteaseApi,
  type SongCommentItem,
  type SongWikiResponse,
} from '../services/api';
import { usePlayerStore } from '../store/playerStore';

function formatCount(n: number): string {
  if (!n || n <= 0) return '';
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  return String(n);
}

function formatYearDate(ms: number): string {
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

export const SongInfoDrawer: React.FC = () => {
  const track = usePlayerStore((s) => s.songInfoTrack);
  const openSongInfo = usePlayerStore((s) => s.openSongInfo);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen);

  const [tab, setTab] = useState<'comments' | 'wiki'>('comments');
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

  useEffect(() => {
    if (!track) return;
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

    setLoadingComments(true);
    neteaseApi
      .songComments({ id: rawId, keyword, limit: 20, offset: 0 })
      .then((res) => {
        if (cancelled) return;
        setResolvedSongId(res.songId || rawId || '');
        setTotal(res.total || 0);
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
  }, [track?.id]);

  if (!track) return null;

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
      setTotal(res.total || total);
      const seen = new Set(comments.map((c) => c.id));
      const added = (res.comments || []).filter((c) => !seen.has(c.id));
      setComments([...comments, ...added]);
    } catch {
      // keep existing items
    } finally {
      setLoadingMore(false);
    }
  };

  const jumpDetail = (target: Parameters<typeof openDetail>[0]) => {
    openSongInfo(null);
    setFullPlayerOpen(false);
    openDetail(target);
  };

  const renderComment = (c: SongCommentItem) => (
    <div key={c.id} className="win-comment-item">
      {c.user.avatarUrl ? (
        <img
          className="win-comment-avatar"
          src={c.user.avatarUrl}
          alt=""
          loading="lazy"
          decoding="async"
        />
      ) : (
        <span className="win-comment-avatar win-comment-avatar-fallback">
          {c.user.nickname.slice(0, 1)}
        </span>
      )}
      <div style={{ minWidth: 0, flex: 1 }}>
        <div className="win-comment-head">
          <span className="win-comment-user">{c.user.nickname}</span>
          {c.timeStr && <span className="win-comment-time">{c.timeStr}</span>}
        </div>
        <div className="win-comment-body">{c.content}</div>
        {c.beReplied?.content && (
          <div className="win-comment-reply">
            <span style={{ fontWeight: 600 }}>@{c.beReplied.user}：</span>
            <span>{c.beReplied.content}</span>
          </div>
        )}
        {c.likedCount > 0 && (
          <div className="win-comment-meta">
            <ThumbLike16Regular style={{ width: 13, height: 13 }} />
            <span>{formatCount(c.likedCount)}</span>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <aside className="win-songinfo-drawer" aria-label="评论与歌曲百科">
      <div className="win-songinfo-header">
        <div style={{ fontWeight: 600, fontSize: 15 }}>评论与百科</div>
        <Button
          appearance="subtle"
          size="small"
          icon={<Dismiss16Regular />}
          onClick={() => openSongInfo(null)}
          aria-label="关闭"
        />
      </div>

      {/* Track Summary */}
      <div className="win-songinfo-track">
        <div className="win-track-cover" style={{ width: 48, height: 48, borderRadius: 8 }}>
          {track.coverUrl ? (
            <img src={track.coverUrl} alt={track.title} />
          ) : (
            <MusicNote220Regular />
          )}
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="win-ellipsis" style={{ fontSize: 14, fontWeight: 600 }}>
            {track.title}
          </div>
          <div
            className="win-ellipsis"
            style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginTop: 2 }}
          >
            <span
              className="win-link-text"
              onClick={() =>
                jumpDetail({
                  type: 'artist',
                  id: track.artists?.[0]?.id,
                  name: track.artists?.[0]?.name || track.artist.split('/')[0] || track.artist,
                  source: track.source,
                })
              }
            >
              {track.artist}
            </span>
            {track.album && (
              <>
                {' · '}
                <span
                  className="win-link-text"
                  onClick={() =>
                    jumpDetail({
                      type: 'album',
                      id: track.albumId || wiki?.albumId || undefined,
                      name: track.album,
                      source: track.source,
                    })
                  }
                >
                  {track.album}
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      <TabList
        size="small"
        selectedValue={tab}
        onTabSelect={(_, d) => setTab(d.value as 'comments' | 'wiki')}
        style={{ marginBottom: 10 }}
      >
        <Tab value="comments" icon={<Comment20Regular />}>
          评论{total > 0 ? ` (${formatCount(total)})` : ''}
        </Tab>
        <Tab value="wiki" icon={<BookOpen20Regular />}>
          歌曲百科
        </Tab>
      </TabList>

      <div className="win-songinfo-scroll">
        {tab === 'comments' ? (
          loadingComments ? (
            <div className="win-songinfo-empty">正在加载网易云评论…</div>
          ) : commentErr ? (
            <div className="win-songinfo-empty">{commentErr}</div>
          ) : hotComments.length === 0 && comments.length === 0 ? (
            <div className="win-songinfo-empty">暂未找到该曲目的网易云评论</div>
          ) : (
            <>
              {hotComments.length > 0 && (
                <div className="win-comment-section">
                  <div className="win-comment-section-title">精彩热评</div>
                  {hotComments.map(renderComment)}
                </div>
              )}
              {comments.length > 0 && (
                <div className="win-comment-section">
                  <div className="win-comment-section-title">
                    最新评论{total > 0 ? ` · ${total.toLocaleString()} 条` : ''}
                  </div>
                  {comments.map(renderComment)}
                </div>
              )}
              {more && (
                <div style={{ textAlign: 'center', padding: '10px 0 6px' }}>
                  <Button size="small" onClick={handleLoadMore} disabled={loadingMore}>
                    {loadingMore ? '加载中…' : '加载更多评论'}
                  </Button>
                </div>
              )}
            </>
          )
        ) : loadingWiki ? (
          <div className="win-songinfo-empty">正在获取歌曲百科与专辑简介…</div>
        ) : wikiErr ? (
          <div className="win-songinfo-empty">{wikiErr}</div>
        ) : !wiki ||
          (wiki.tags.length === 0 &&
            wiki.blocks.length === 0 &&
            !wiki.albumDesc &&
            !wiki.company &&
            !wiki.publishTime) ? (
          <div className="win-songinfo-empty">暂未获取到该曲目的百科信息</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {(wiki.publishTime > 0 || wiki.company || wiki.tags.length > 0) && (
              <div className="win-wiki-card">
                <div className="win-wiki-tags">
                  {wiki.publishTime > 0 && (
                    <span className="win-wiki-tag">
                      发行：{formatYearDate(wiki.publishTime)}
                    </span>
                  )}
                  {wiki.company && (
                    <span className="win-wiki-tag">厂牌：{wiki.company}</span>
                  )}
                  {wiki.tags.map((tg, idx) => (
                    <span key={`${tg.label}_${idx}`} className="win-wiki-tag">
                      {tg.label}：{tg.value}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {wiki.blocks.map((blk, i) => (
              <div key={`${blk.title}_${i}`} className="win-wiki-card">
                <div className="win-wiki-title">{blk.title}</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {blk.items.map((line, j) => (
                    <div key={j} className="win-wiki-text">
                      {line}
                    </div>
                  ))}
                </div>
              </div>
            ))}

            {wiki.albumDesc && (
              <div className="win-wiki-card">
                <div className="win-wiki-title">专辑简介 · {wiki.album || track.album}</div>
                <div className="win-wiki-text">{wiki.albumDesc}</div>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
