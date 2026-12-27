import React, { useEffect, useState } from 'react';
import { Button } from '@fluentui/react-components';
import { ThumbLike16Regular } from '@fluentui/react-icons';
import { neteaseApi, type SongCommentItem } from '../../../services/api';
import { formatCommentBadge } from '../../../services/commentCount';

interface DetailCommentsPanelProps {
  type: 'album' | 'playlist';
  id: string;
  source: string;
  onTotalChange?: (total: number) => void;
}

export const DetailCommentsPanel: React.FC<DetailCommentsPanelProps> = ({
  type,
  id,
  source,
  onTotalChange,
}) => {
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [total, setTotal] = useState(0);
  const [more, setMore] = useState(false);
  const [hotComments, setHotComments] = useState<SongCommentItem[]>([]);
  const [comments, setComments] = useState<SongCommentItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (source !== 'netease' || !id) {
      setLoading(false);
      setHotComments([]);
      setComments([]);
      setTotal(0);
      setMore(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setHotComments([]);
    setComments([]);
    setTotal(0);
    setMore(false);

    neteaseApi
      .resourceComments({ type, id, limit: 20, offset: 0 })
      .then((res) => {
        if (cancelled) return;
        const nextTotal = Number(res.total || 0);
        setTotal(nextTotal);
        onTotalChange?.(nextTotal);
        setMore(Boolean(res.more));
        setHotComments(res.hotComments || []);
        setComments(res.comments || []);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '评论加载失败');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [type, id, source]);

  const handleLoadMore = async () => {
    if (loadingMore || !more || source !== 'netease' || !id) return;
    setLoadingMore(true);
    try {
      const res = await neteaseApi.resourceComments({
        type,
        id,
        limit: 20,
        offset: comments.length,
      });
      setMore(Boolean(res.more));
      if (res.total) {
        setTotal(res.total);
        onTotalChange?.(res.total);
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

  if (source !== 'netease') {
    return (
      <div className="win-card detail-comments-empty">
        当前来源暂不支持读取云端评论区，请切换到网易云{type === 'album' ? '专辑' : '歌单'}查看。
      </div>
    );
  }

  if (loading) {
    return <div className="win-card detail-comments-empty">正在加载网易云评论…</div>;
  }

  if (error) {
    return <div className="win-card detail-comments-empty">{error}</div>;
  }

  if (hotComments.length === 0 && comments.length === 0) {
    return <div className="win-card detail-comments-empty">暂无评论</div>;
  }

  const renderComment = (c: SongCommentItem) => (
    <div key={c.id} className="si-comment-item detail-comment-item">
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
    <div className="detail-comments-panel">
      {hotComments.length > 0 && (
        <section className="win-card detail-comments-section">
          <div className="detail-comments-section-title">精彩热评</div>
          <div className="detail-comments-list">{hotComments.map(renderComment)}</div>
        </section>
      )}
      {comments.length > 0 && (
        <section className="win-card detail-comments-section">
          <div className="detail-comments-section-title">
            最新评论{total > 0 ? ` · ${total.toLocaleString()} 条` : ''}
          </div>
          <div className="detail-comments-list">{comments.map(renderComment)}</div>
        </section>
      )}
      {more && (
        <div style={{ display: 'flex', justifyContent: 'center', padding: '8px 0 20px' }}>
          <Button appearance="subtle" disabled={loadingMore} onClick={handleLoadMore}>
            {loadingMore ? '加载中…' : '加载更多评论'}
          </Button>
        </div>
      )}
    </div>
  );
};
