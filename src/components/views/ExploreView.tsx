import React, { useEffect, useState } from 'react';
import {
  Headphones16Regular,
  MusicNote220Filled,
  Play16Filled,
} from '@fluentui/react-icons';
import { neteaseApi, qqApi } from '../../services/api';
import { audioEngine } from '../../services/audioEngine';
import { usePlayerStore } from '../../store/playerStore';
import type { PlaylistSummary } from '../../types/music';

function formatPlayCount(count?: number): string {
  const n = Number(count || 0);
  if (n <= 0) return '';
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1)}亿`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)}万`;
  return String(n);
}

export const ExploreView: React.FC = () => {
  const primarySource = usePlayerStore((s) => s.primarySource);
  const sidecarOnline = usePlayerStore((s) => s.sidecarOnline);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const showToast = usePlayerStore((s) => s.showToast);
  const neteaseRecommendPlaylists = usePlayerStore((s) => s.neteaseRecommendPlaylists);
  const setNeteaseRecommendPlaylists = usePlayerStore((s) => s.setNeteaseRecommendPlaylists);
  const qqPlaylists = usePlayerStore((s) => s.qqPlaylists);

  const [toplists, setToplists] = useState<PlaylistSummary[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!sidecarOnline) return;
    let cancelled = false;
    setLoading(true);
    const reqs: Array<Promise<unknown>> = [
      neteaseApi
        .toplists()
        .then((res) => {
          if (!cancelled) setToplists(res || []);
        })
        .catch(() => {}),
    ];
    if (neteaseRecommendPlaylists.length === 0) {
      reqs.push(
        neteaseApi
          .recommendPlaylists()
          .then((res) => {
            if (!cancelled && res?.length) setNeteaseRecommendPlaylists(res);
          })
          .catch(() => {})
      );
    }
    Promise.all(reqs).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [sidecarOnline]);

  const handleQuickPlayPlaylist = async (e: React.MouseEvent, pl: PlaylistSummary) => {
    e.stopPropagation();
    try {
      const data =
        pl.source === 'qq'
          ? await qqApi.playlistTracks(pl.id)
          : await neteaseApi.playlistTracks(pl.id);
      if (data.songs?.length) {
        await audioEngine.playTrack(data.songs[0], data.songs);
      } else {
        showToast('歌单暂无可播放曲目');
      }
    } catch {
      showToast('歌单曲目加载失败');
    }
  };

  const featuredPlaylists =
    primarySource === 'qq' && qqPlaylists.length > 0
      ? qqPlaylists
      : neteaseRecommendPlaylists;

  const renderCard = (pl: PlaylistSummary) => {
    const playLabel = formatPlayCount(pl.playCount);
    return (
      <div
        key={`${pl.source}_${pl.id}`}
        className="home-pl-card"
        style={{ width: 'auto' }}
        onClick={() =>
          openDetail({
            type: 'playlist',
            id: pl.id,
            name: pl.name,
            coverUrl: pl.coverUrl,
            source: pl.source === 'qq' ? 'qq' : 'netease',
          })
        }
      >
        <div className="home-pl-cover-wrap">
          {pl.coverUrl ? (
            <img src={pl.coverUrl} alt={pl.name} loading="lazy" decoding="async" />
          ) : (
            <div
              style={{
                width: '100%',
                height: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--win-text-tertiary)',
                background: 'var(--win-surface-2)',
              }}
            >
              <MusicNote220Filled style={{ width: 28, height: 28, opacity: 0.5 }} />
            </div>
          )}
          {playLabel && (
            <span className="home-pl-playcount">
              <Headphones16Regular style={{ width: 12, height: 12 }} />
              <span>{playLabel}</span>
            </span>
          )}
          <button
            className="home-pl-play-btn"
            title="播放歌单"
            aria-label={`播放 ${pl.name}`}
            onClick={(e) => handleQuickPlayPlaylist(e, pl)}
          >
            <Play16Filled />
          </button>
        </div>
        <div className="win-playlist-name">{pl.name}</div>
        {pl.trackCount ? (
          <div className="win-playlist-meta">{pl.trackCount} 首</div>
        ) : pl.creator ? (
          <div className="win-playlist-meta">{pl.creator}</div>
        ) : null}
      </div>
    );
  };

  return (
    <div style={{ paddingBottom: 24 }}>
      <div className="win-page-header" style={{ marginBottom: 18 }}>
        <div>
          <h1 className="win-page-title">精选</h1>
          <div className="win-page-subtitle">
            {primarySource === 'qq' ? 'QQ 音乐精选歌单与热门榜单' : '为你挑选的歌单与实时榜单'}
          </div>
        </div>
      </div>

      <section style={{ marginBottom: 28 }}>
        <div className="home-sec-head" style={{ marginBottom: 12 }}>
          <h2 className="win-section-title" style={{ margin: 0 }}>精选歌单</h2>
        </div>
        {featuredPlaylists.length > 0 ? (
          <div className="win-grid-cards">{featuredPlaylists.slice(0, 18).map(renderCard)}</div>
        ) : (
          <div className="win-card" style={{ color: 'var(--win-text-secondary)', fontSize: 13 }}>
            {loading ? '正在加载精选歌单…' : '暂无精选歌单'}
          </div>
        )}
      </section>

      <section>
        <div className="home-sec-head" style={{ marginBottom: 12 }}>
          <h2 className="win-section-title" style={{ margin: 0 }}>热门榜单</h2>
        </div>
        {toplists.length > 0 ? (
          <div className="win-grid-cards">{toplists.slice(0, 16).map(renderCard)}</div>
        ) : (
          <div className="win-card" style={{ color: 'var(--win-text-secondary)', fontSize: 13 }}>
            {loading ? '正在加载热门榜单…' : '暂无榜单数据'}
          </div>
        )}
      </section>
    </div>
  );
};
