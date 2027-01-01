import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { IsolationRenderer, type BaseRenderer } from '@applemusic-like-lyrics/core';
import {
  BackgroundRender,
  LyricPlayer,
  type LyricPlayerRef,
} from '@applemusic-like-lyrics/react';
import '@applemusic-like-lyrics/core/style.css';
import {
  AddSquareMultiple16Regular,
  ArrowDownload16Regular,
  ArrowRepeat120Regular,
  ArrowRepeatAll20Regular,
  ArrowRepeatAllOff20Regular,
  ArrowShuffle20Regular,
  ChevronDown20Regular,
  ChevronLeft16Regular,
  ChevronRight16Regular,
  Comment20Regular,
  Dismiss16Regular,
  FullScreenMaximize16Regular,
  FullScreenMinimize16Regular,
  Heart20Filled,
  Heart20Regular,
  Image16Regular,
  Info16Regular,
  Maximize16Regular,
  MoreHorizontal20Regular,
  MusicNote224Regular,
  Next24Filled,
  Options16Regular,
  Pause28Filled,
  Play28Filled,
  Previous24Filled,
  Speaker116Filled,
  Speaker216Filled,
  SpeakerMute16Filled,
  SquareMultiple16Regular,
  Subtract16Regular,
  TextBulletListLtr20Regular,
} from '@fluentui/react-icons';
import {
  SIDECAR_BASE,
  getFlowPalette,
  isTauri,
  neteaseApi,
  withSidecarToken,
  type FlowPalette,
} from '../services/api';
import { audioEngine } from '../services/audioEngine';
import { formatCommentBadge, useTrackCommentCount } from '../services/commentCount';
import { downloadTrackToLocal, toggleLikeTrack } from '../services/trackActions';
import { usePlayerStore } from '../store/playerStore';
import {
  formatQualityPill,
  formatQualityWithKhz,
  type QualityPill,
} from '../utils/quality';
import { formatMs } from './PlayerBar';
import { SongInfoContent, type SongInfoTab } from './SongInfoContent';
import {
  DEFAULT_PALETTE,
  FALLBACK_NETEASE_QUALITIES,
  LX_QUALITY_META,
  type QualityOption,
} from './player/playerConstants';
import {
  PlayerSettingsFlyout,
  type FlyoutTab,
  type LyricSizePreset,
} from './player/PlayerSettingsFlyout';
import './ImmersivePlayer.css';

type RightPaneMode = 'lyrics' | 'wiki' | 'comments';

function toProxiedCoverUrl(rawUrl?: string, sidecarOnline = true): string | undefined {
  const clean = (rawUrl || '').trim();
  if (!clean) return undefined;
  if (clean.startsWith('data:') || clean.startsWith('blob:')) return clean;
  if (/^https?:\/\//i.test(clean) && !clean.startsWith(SIDECAR_BASE)) {
    if (!sidecarOnline) return undefined;
    return withSidecarToken(`${SIDECAR_BASE}/api/cover-proxy?url=${encodeURIComponent(clean)}`);
  }
  if (!sidecarOnline && clean.startsWith(SIDECAR_BASE)) return undefined;
  return withSidecarToken(clean);
}

const InfinityIcon: React.FC = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <path d="M18.178 8c5.096 0 5.096 8 0 8-5.095 0-7.133-8-12.739-8-4.585 0-4.585 8 0 8 5.606 0 7.644-8 12.74-8z" />
  </svg>
);

const LosslessWaveIcon: React.FC = () => (
  <svg width="14" height="10" viewBox="0 0 20 14" fill="none" aria-hidden="true">
    <path
      d="M1.5 9.2C3.3 9.2 4.1 3.2 6.6 3.2C9.1 3.2 9.9 10.8 12.4 10.8C14.9 10.8 15.8 5.2 18.5 5.2"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
    />
    <path
      d="M1.5 5.6C3.4 5.6 4.5 1.8 6.8 1.8C9.2 1.8 10.4 7.4 12.8 7.4C15.1 7.4 16.3 3.4 18.5 3.4"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      opacity="0.55"
    />
  </svg>
);

const CommentBubbleIcon: React.FC<{ hasBadge?: boolean }> = ({ hasBadge }) => (
  <svg
    className="melo-am-cmt-svg"
    width="20"
    height="20"
    viewBox="0 0 20 20"
    fill="none"
    aria-hidden="true"
  >
    {hasBadge ? (
      <path
        d="M9.4 3.6H4.4C3.1 3.6 2.1 4.6 2.1 5.9v6.8c0 1.3 1 2.3 2.3 2.3h.9v2.2c0 .5.6.8 1 .5l3.5-2.7h5.8c1.3 0 2.3-1 2.3-2.3V9.8"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ) : (
      <path
        d="M4.4 3.6h11.2c1.3 0 2.3 1 2.3 2.3v6.8c0 1.3-1 2.3-2.3 2.3H9.8l-3.5 2.7c-.4.3-1 0-1-.5V15h-.9c-1.3 0-2.3-1-2.3-2.3V5.9c0-1.3 1-2.3 2.3-2.3Z"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    )}
  </svg>
);

const FramelessSeekbar: React.FC<{
  hasTrack: boolean;
  qualityPill?: QualityPill | null;
  qualityTooltip?: string;
  onQualityClick?: () => void;
}> = React.memo(({ hasTrack, qualityPill, qualityTooltip, onQualityClick }) => {
  const currentTimeMs = usePlayerStore((s) => s.currentTimeMs);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const [dragMs, setDragMs] = useState<number | null>(null);
  const [hoverPct, setHoverPct] = useState<number | null>(null);

  const shownMs = dragMs !== null ? dragMs : currentTimeMs;
  const safeDur = Math.max(durationMs, 1);
  const pct = durationMs > 0 ? Math.min(100, (shownMs / durationMs) * 100) : 0;

  return (
    <div className="melo-am-seek-row">
      <div
        className="melo-am-seek"
        onMouseMove={(e) => {
          if (!hasTrack) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          setHoverPct(ratio * 100);
        }}
        onMouseLeave={() => setHoverPct(null)}
      >
        <div className="melo-am-seek-rail">
          <div className="melo-am-seek-fill" style={{ width: `${pct}%` }} />
        </div>
        {hasTrack && hoverPct !== null && (
          <span
            className="melo-am-seek-tip"
            style={{ left: `${Math.max(4, Math.min(96, hoverPct))}%` }}
          >
            {formatMs((hoverPct / 100) * safeDur)}
          </span>
        )}
        <input
          type="range"
          className="melo-am-seek-input"
          aria-label="播放进度"
          min={0}
          max={safeDur}
          value={Math.min(shownMs, safeDur)}
          onChange={(e) => setDragMs(Number(e.target.value))}
          onMouseUp={(e) => {
            const val = Number((e.target as HTMLInputElement).value);
            setDragMs(null);
            audioEngine.seek(val);
          }}
          onTouchEnd={(e) => {
            const val = Number((e.target as HTMLInputElement).value);
            setDragMs(null);
            audioEngine.seek(val);
          }}
          disabled={!hasTrack}
        />
      </div>
      <div className="melo-am-seek-times">
        <span className="melo-am-seek-time-start">{formatMs(shownMs)}</span>
        <div className="melo-am-seek-quality-slot">
          {qualityPill && (
            <button
              type="button"
              className={`melo-am-quality-pill ${qualityPill.isLossless ? 'is-lossless' : ''}`}
              title={qualityTooltip || qualityPill.text}
              onClick={onQualityClick}
            >
              {qualityPill.isLossless && <LosslessWaveIcon />}
              <span>{qualityPill.text}</span>
            </button>
          )}
        </div>
        <span className="melo-am-seek-time-end">-{formatMs(Math.max(0, durationMs - shownMs))}</span>
      </div>
    </div>
  );
});

const LyricsStage: React.FC<{
  lyrics: ReturnType<typeof usePlayerStore.getState>['lyrics'];
  showTranslation: boolean;
  showRoman: boolean;
  lyricSizePreset: LyricSizePreset;
  lyricEnableBlur: boolean;
  isPlaying: boolean;
  offsetMs: number;
  centered: boolean;
  lyricsLoading: boolean;
  onSearchLyrics: () => void;
}> = React.memo(
  ({
    lyrics,
    showTranslation,
    showRoman,
    lyricSizePreset,
    lyricEnableBlur,
    isPlaying,
    offsetMs,
    centered,
    lyricsLoading,
    onSearchLyrics,
  }) => {
    const lpRef = useRef<LyricPlayerRef | null>(null);
    const [timeMs, setTimeMs] = useState(() =>
      Math.max(0, Math.round(audioEngine.getPreciseTimeMs() - offsetMs))
    );
    const [isSeeking, setIsSeeking] = useState(false);
    const lastTimeRef = useRef(timeMs);

    const displayLines = useMemo(
      () =>
        lyrics.map((line) => ({
          ...line,
          translatedLyric: showTranslation ? line.translatedLyric : '',
          romanLyric: showRoman ? line.romanLyric : '',
        })),
      [lyrics, showTranslation, showRoman]
    );

    // Sync exact time whenever lines or playback state change
    useEffect(() => {
      const now = Math.max(0, Math.round(audioEngine.getPreciseTimeMs() - offsetMs));
      lastTimeRef.current = now;
      setIsSeeking(true);
      setTimeMs(now);
      lpRef.current?.lyricPlayer?.setCurrentTime(now, true);
    }, [displayLines, offsetMs]);

    useEffect(() => {
      let rafId = 0;
      const tick = () => {
        rafId = 0;
        if (document.hidden) return;
        const now = Math.max(0, Math.round(audioEngine.getPreciseTimeMs() - offsetMs));
        const jump = Math.abs(now - lastTimeRef.current) > 1200;
        lastTimeRef.current = now;
        const lp = lpRef.current?.lyricPlayer;
        if (lp) {
          lp.setCurrentTime(now, jump);
        } else {
          setIsSeeking(jump);
          setTimeMs(now);
        }
        if (isPlaying) {
          rafId = requestAnimationFrame(tick);
        }
      };

      const onVis = () => {
        if (document.hidden && rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        } else if (!document.hidden && !rafId) {
          tick();
        }
      };
      document.addEventListener('visibilitychange', onVis);
      tick();
      return () => {
        if (rafId) cancelAnimationFrame(rafId);
        document.removeEventListener('visibilitychange', onVis);
      };
    }, [isPlaying, offsetMs]);

    if (lyrics.length === 0) {
      return (
        <div className="melo-player-lyrics-empty">
          {lyricsLoading ? (
            <span style={{ opacity: 0.72 }}>正在匹配歌词…</span>
          ) : (
            <>
              <span>暂无歌词</span>
              <button type="button" className="melo-player-fluent-btn" onClick={onSearchLyrics}>
                搜索其他歌词源
              </button>
            </>
          )}
        </div>
      );
    }

    // Default leaves --amll-lp-font-size unset so native engine defaults apply verbatim
    const sizeStyle: React.CSSProperties =
      lyricSizePreset === 'small'
        ? ({ '--amll-lp-font-size': 'max(max(4vh, 2.0vw), 12px)' } as React.CSSProperties)
        : lyricSizePreset === 'large'
        ? ({ '--amll-lp-font-size': 'max(max(6vh, 3.0vw), 14px)' } as React.CSSProperties)
        : {};

    return (
      <div
        className={`melo-lyric-stage ${centered ? 'is-centered' : ''}`}
        style={sizeStyle}
      >
        <LyricPlayer
          ref={lpRef}
          lyricLines={displayLines}
          currentTime={timeMs}
          isSeeking={isSeeking}
          playing={isPlaying}
          alignAnchor="center"
          alignPosition={0.42}
          enableSpring
          enableScale
          enableBlur={lyricEnableBlur}
          wordFadeWidth={0.5}
          onLyricLineClick={(ev) => {
            const target = ev.line?.getLine?.()?.startTime;
            if (typeof target === 'number' && Number.isFinite(target)) {
              const seekMs = Math.max(0, Math.round(target + offsetMs));
              audioEngine.seek(seekMs);
              lpRef.current?.lyricPlayer?.setCurrentTime(Math.max(0, Math.round(target)), true);
            }
          }}
        />
      </div>
    );
  }
);

export const ImmersivePlayer: React.FC = () => {
  const fullPlayerOpen = usePlayerStore((s) => s.fullPlayerOpen);
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const openPlaylistPicker = usePlayerStore((s) => s.openPlaylistPicker);
  const openContextMenu = usePlayerStore((s) => s.openContextMenu);
  const setLyricCardOpen = usePlayerStore((s) => s.setLyricCardOpen);
  const queueDrawerOpen = usePlayerStore((s) => s.queueDrawerOpen);
  const setQueueDrawerOpen = usePlayerStore((s) => s.setQueueDrawerOpen);
  const queueLength = usePlayerStore((s) => s.queue.length);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isLiked = usePlayerStore((s) =>
    s.currentTrack ? s.likedTrackIds.includes(s.currentTrack.id) : false
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const volume = usePlayerStore((s) => s.volume);
  const muted = usePlayerStore((s) => s.muted);
  const playMode = usePlayerStore((s) => s.playMode);
  const cyclePlayMode = usePlayerStore((s) => s.cyclePlayMode);
  const activePlaybackMeta = usePlayerStore((s) => s.activePlaybackMeta);
  const lyricCandidates = usePlayerStore((s) => s.lyricCandidates);
  const lyrics = usePlayerStore((s) => s.lyrics);
  const lyricsLoading = usePlayerStore((s) => s.lyricsLoading);
  const lxSources = usePlayerStore((s) => s.lxSources);
  const neteaseQuality = usePlayerStore((s) => s.neteaseQuality);
  const sidecarOnline = usePlayerStore((s) => s.sidecarOnline);

  const trackLyricOffsets = usePlayerStore((s) => s.trackLyricOffsets);
  const showTranslation = usePlayerStore((s) => s.showTranslation);
  const showRoman = usePlayerStore((s) => s.showRoman);
  const lyricEnableBlur = usePlayerStore((s) => s.lyricEnableBlur);
  const bgStaticMode = usePlayerStore((s) => s.bgStaticMode);
  const playerLayout = usePlayerStore((s) => s.playerLayout);
  const setPlayerLayout = usePlayerStore((s) => s.setPlayerLayout);
  const guestDjMode = usePlayerStore((s) => s.guestDjMode);
  const setGuestDjMode = usePlayerStore((s) => s.setGuestDjMode);
  const playbackRate = usePlayerStore((s) => s.playbackRate);
  const setPlaybackRate = usePlayerStore((s) => s.setPlaybackRate);
  const preservePitch = usePlayerStore((s) => s.preservePitch);
  const setPreservePitch = usePlayerStore((s) => s.setPreservePitch);
  const showToast = usePlayerStore((s) => s.showToast);

  const [palette, setPalette] = useState<FlowPalette>(DEFAULT_PALETTE);
  const [lyricSizePreset, setLyricSizePreset] = useState<LyricSizePreset>(() => {
    const saved = localStorage.getItem('melo_lyric_size_preset');
    return saved === 'small' || saved === 'large' ? saved : 'default';
  });
  const [pinControls, setPinControls] = useState<boolean>(
    () => localStorage.getItem('melo_player_pin_controls') === '1'
  );
  const [uiIdle, setUiIdle] = useState(false);
  const uiIdleRef = useRef(false);
  const idleTimerRef = useRef<number | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const [showCustomPanel, setShowCustomPanel] = useState(false);
  const [flyoutInitialTab, setFlyoutInitialTab] = useState<FlyoutTab>('visual');
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [moreSubmenu, setMoreSubmenu] = useState<'main' | 'speed'>('main');
  const [rightPaneMode, setRightPaneMode] = useState<RightPaneMode>('lyrics');
  const [loadingLyricsList, setLoadingLyricsList] = useState(false);
  const [availableQualities, setAvailableQualities] = useState<QualityOption[]>([]);
  const [loadingQualities, setLoadingQualities] = useState(false);
  const [pageVisible, setPageVisible] = useState<boolean>(() => !document.hidden);
  const autoRetriedLyricRef = useRef<string | null>(null);

  const commentTotal = useTrackCommentCount(currentTrack, fullPlayerOpen && sidecarOnline);
  const proxiedCover = useMemo(
    () => toProxiedCoverUrl(currentTrack?.coverUrl, sidecarOnline),
    [currentTrack?.coverUrl, sidecarOnline]
  );

  useEffect(() => {
    const onVis = () => setPageVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  useEffect(() => {
    if (!fullPlayerOpen || !sidecarOnline || !currentTrack) return;
    if (lyrics.length === 0 && !lyricsLoading && autoRetriedLyricRef.current !== currentTrack.id) {
      autoRetriedLyricRef.current = currentTrack.id;
      audioEngine.reloadCurrentTrackLyrics();
    }
  }, [fullPlayerOpen, sidecarOnline, currentTrack?.id, lyrics.length, lyricsLoading]);

  const configureBgRenderer = useCallback((instance: BaseRenderer) => {
    if (instance instanceof IsolationRenderer) {
      instance.setOptions({ lightWave: false, dithering: true });
    }
  }, []);

  useEffect(() => {
    if (!fullPlayerOpen) return;
    let cancelled = false;
    getFlowPalette()
      .then((p) => {
        if (!cancelled && p) setPalette(p);
      })
      .catch(() => {});
    let unlisten: (() => void) | null = null;
    if (isTauri()) {
      listen<FlowPalette>('melo-flow-palette', (ev) => {
        if (!cancelled && ev.payload?.base) setPalette(ev.payload);
      })
        .then((fn) => {
          if (cancelled) fn();
          else unlisten = fn;
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [currentTrack?.id, fullPlayerOpen]);

  useEffect(() => {
    if (!showCustomPanel || !currentTrack) return;
    let cancelled = false;
    const loadQualities = async () => {
      setLoadingQualities(true);
      try {
        if (activePlaybackMeta?.activeEngine === 'netease' && currentTrack.rawId) {
          const res = await neteaseApi.songQualities(currentTrack.rawId);
          if (!cancelled) {
            setAvailableQualities(
              res.qualities?.length ? res.qualities : FALLBACK_NETEASE_QUALITIES
            );
          }
        } else if (activePlaybackMeta?.activeEngine === 'lx' && activePlaybackMeta.lxSourceId) {
          const src = lxSources.find((s) => s.id === activePlaybackMeta.lxSourceId);
          const plat = currentTrack.lxPlatform || 'wy';
          const list = src?.sources?.[plat]?.qualitys || ['128k', '320k', 'flac'];
          if (!cancelled) {
            setAvailableQualities(
              list.map((q) => ({
                id: q,
                label: LX_QUALITY_META[q]?.label || q,
                tag: LX_QUALITY_META[q]?.tag || q,
              }))
            );
          }
        } else {
          if (!cancelled) setAvailableQualities([]);
        }
      } catch {
        if (!cancelled) {
          setAvailableQualities(
            activePlaybackMeta?.activeEngine === 'netease' ? FALLBACK_NETEASE_QUALITIES : []
          );
        }
      } finally {
        if (!cancelled) setLoadingQualities(false);
      }
    };
    loadQualities();
    return () => {
      cancelled = true;
    };
  }, [
    showCustomPanel,
    currentTrack?.id,
    activePlaybackMeta?.activeEngine,
    activePlaybackMeta?.lxSourceId,
    neteaseQuality,
    lxSources,
  ]);

  const bumpUiActive = () => {
    if (uiIdleRef.current) {
      uiIdleRef.current = false;
      setUiIdle(false);
    }
    if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
    if (
      !pinControls &&
      !showCustomPanel &&
      !showMoreMenu &&
      !queueDrawerOpen &&
      rightPaneMode === 'lyrics'
    ) {
      idleTimerRef.current = window.setTimeout(() => {
        uiIdleRef.current = true;
        setUiIdle(true);
      }, 3000);
    }
  };

  useEffect(() => {
    bumpUiActive();
    return () => {
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
    };
  }, [pinControls, showCustomPanel, showMoreMenu, queueDrawerOpen, rightPaneMode]);

  useEffect(() => {
    if (!fullPlayerOpen) return;
    if (isTauri()) {
      const win = getCurrentWindow();
      win.isFullscreen().then(setIsFullscreen).catch(() => {});
      win.isMaximized().then(setIsMaximized).catch(() => {});
    }
    let unlistenResize: (() => void) | null = null;
    if (isTauri()) {
      listen('tauri://resize', () => {
        const win = getCurrentWindow();
        win.isFullscreen().then(setIsFullscreen).catch(() => {});
        win.isMaximized().then(setIsMaximized).catch(() => {});
      })
        .then((u) => {
          unlistenResize = u;
        })
        .catch(() => {});
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (queueDrawerOpen) {
          setQueueDrawerOpen(false);
        } else if (showMoreMenu) {
          setShowMoreMenu(false);
          setMoreSubmenu('main');
        } else if (showCustomPanel) {
          setShowCustomPanel(false);
        } else if (rightPaneMode !== 'lyrics') {
          setRightPaneMode('lyrics');
        } else if (isFullscreen && isTauri()) {
          getCurrentWindow().setFullscreen(false).catch(() => {});
          setIsFullscreen(false);
        } else {
          setFullPlayerOpen(false);
        }
      } else if (e.key === 'F11' && isTauri()) {
        e.preventDefault();
        getCurrentWindow()
          .isFullscreen()
          .then((fs) => {
            getCurrentWindow().setFullscreen(!fs).catch(() => {});
            setIsFullscreen(!fs);
          })
          .catch(() => {});
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      unlistenResize?.();
    };
  }, [
    fullPlayerOpen,
    queueDrawerOpen,
    setQueueDrawerOpen,
    showMoreMenu,
    showCustomPanel,
    rightPaneMode,
    isFullscreen,
    setFullPlayerOpen,
  ]);

  if (!fullPlayerOpen) return null;

  const currentLyricOffsetMs = currentTrack ? trackLyricOffsets[currentTrack.id] || 0 : 0;
  const autoplayOn = guestDjMode !== 'off';

  const handleClose = () => {
    setShowCustomPanel(false);
    setShowMoreMenu(false);
    setMoreSubmenu('main');
    setRightPaneMode('lyrics');
    if (isFullscreen && isTauri()) {
      getCurrentWindow().setFullscreen(false).catch(() => {});
      setIsFullscreen(false);
    }
    setFullPlayerOpen(false);
  };

  const toggleFullscreen = async () => {
    if (!isTauri()) return;
    try {
      const win = getCurrentWindow();
      const next = !(await win.isFullscreen());
      await win.setFullscreen(next);
      setIsFullscreen(next);
    } catch {
      // ignore
    }
  };

  const openFlyout = async (tab: FlyoutTab) => {
    setFlyoutInitialTab(tab);
    setShowCustomPanel(true);
    setShowMoreMenu(false);
    setMoreSubmenu('main');
    if (tab === 'lyrics' && lyricCandidates.length === 0) {
      setLoadingLyricsList(true);
      await audioEngine.fetchLyricCandidates().catch(() => {});
      setLoadingLyricsList(false);
    }
  };

  const toggleInfoPane = (target: 'wiki' | 'comments') => {
    if (!currentTrack) return;
    setShowMoreMenu(false);
    setShowCustomPanel(false);
    if (playerLayout === 'cover') {
      setPlayerLayout('split');
    }
    setRightPaneMode((prev) => (prev === 'lyrics' ? target : 'lyrics'));
  };

  const toggleAutoplay = () => {
    const next = autoplayOn ? 'off' : 'autoplay';
    setGuestDjMode(next);
    showToast(next === 'autoplay' ? '已开启自动续播（心动推荐）' : '已关闭自动续播');
  };

  const artistList = currentTrack
    ? currentTrack.artists && currentTrack.artists.length > 0
      ? currentTrack.artists
      : currentTrack.artist
          .split(/\s*[/、]\s*/)
          .filter(Boolean)
          .map((name) => ({ id: undefined, name }))
    : [];

  const playModeTitle =
    playMode === 'shuffle'
      ? '智能随机 · 右键调维度'
      : playMode === 'single'
      ? '单曲循环 · 右键调维度'
      : playMode === 'loop'
      ? '列表循环 · 右键调维度'
      : '顺序播放 · 右键调维度';
  const playModeIcon =
    playMode === 'shuffle' ? (
      <ArrowShuffle20Regular />
    ) : playMode === 'single' ? (
      <ArrowRepeat120Regular />
    ) : playMode === 'loop' ? (
      <ArrowRepeatAll20Regular />
    ) : (
      <ArrowRepeatAllOff20Regular />
    );

  const qualityPill = formatQualityPill(activePlaybackMeta, currentTrack);
  const fullQualityText = activePlaybackMeta
    ? formatQualityWithKhz(activePlaybackMeta, currentTrack)
    : '';
  const qualityTooltip = activePlaybackMeta
    ? `${fullQualityText}${
        activePlaybackMeta.sourceName ? ` · ${activePlaybackMeta.sourceName}` : ''
      }（点击切换音质与播放源）`
    : '';

  const rootStyle = {
    '--melo-flow-base': palette.base,
    '--melo-flow-accent': palette.accent,
  } as React.CSSProperties;

  const renderMoreMenu = () => (
    <div
      className="melo-am-more-menu"
      role="menu"
      aria-label="更多播放工具"
      onClick={(e) => e.stopPropagation()}
    >
      {moreSubmenu === 'main' ? (
        <>
          <button
            type="button"
            role="menuitem"
            className="melo-am-more-item"
            disabled={!currentTrack}
            onClick={() => {
              setShowMoreMenu(false);
              if (currentTrack) openPlaylistPicker(currentTrack);
            }}
          >
            <AddSquareMultiple16Regular />
            <span>添加到歌单</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="melo-am-more-item"
            disabled={!currentTrack}
            onClick={() => {
              setShowMoreMenu(false);
              if (currentTrack) downloadTrackToLocal(currentTrack);
            }}
          >
            <ArrowDownload16Regular />
            <span>{currentTrack?.source === 'local' ? '打开文件位置' : '下载到本地'}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="melo-am-more-item"
            disabled={!currentTrack}
            onClick={() => {
              setShowMoreMenu(false);
              setLyricCardOpen(true);
            }}
          >
            <Image16Regular />
            <span>生成歌词卡片</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="melo-am-more-item"
            disabled={!currentTrack}
            onClick={() => {
              setShowMoreMenu(false);
              openFlyout('track');
            }}
          >
            <Info16Regular />
            <span>音质、换源与详情</span>
          </button>
          <div className="melo-am-more-divider" />
          <button
            type="button"
            role="menuitem"
            className="melo-am-more-item is-submenu-trigger"
            onClick={() => setMoreSubmenu('speed')}
          >
            <span>倍速播放</span>
            <span className="melo-am-more-tail">
              {playbackRate.toFixed(playbackRate % 1 === 0 ? 0 : 2)}×
              <ChevronRight16Regular />
            </span>
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            className="melo-am-more-item"
            onClick={() => setMoreSubmenu('main')}
          >
            <ChevronLeft16Regular />
            <span>返回</span>
          </button>
          <div className="melo-am-more-divider" />
          <div className="melo-am-speed-grid">
            {[0.75, 1, 1.25, 1.5, 2].map((r) => (
              <button
                key={r}
                type="button"
                className={`melo-am-speed-btn ${Math.abs(playbackRate - r) < 0.02 ? 'is-active' : ''}`}
                onClick={() => {
                  setPlaybackRate(r);
                  audioEngine.applyPlaybackRate();
                }}
              >
                {r}×
              </button>
            ))}
          </div>
          <div className="melo-am-speed-pitch-row">
            <span>变速不变调</span>
            <button
              type="button"
              role="switch"
              aria-checked={preservePitch}
              className={`melo-mica-switch ${preservePitch ? 'is-on' : ''}`}
              onClick={() => {
                setPreservePitch(!preservePitch);
                audioEngine.applyPlaybackRate();
              }}
            />
          </div>
        </>
      )}
    </div>
  );

  const infoTab: SongInfoTab = rightPaneMode === 'comments' ? 'comments' : 'wiki';
  const showRightInfo = rightPaneMode !== 'lyrics';

  return (
    <div
      className={`melo-player-overlay ${uiIdle ? 'ui-idle' : ''} ${isFullscreen ? 'is-fullscreen' : ''}`}
      style={rootStyle}
      onMouseMove={bumpUiActive}
      onClick={() => {
        bumpUiActive();
        if (showMoreMenu) {
          setShowMoreMenu(false);
          setMoreSubmenu('main');
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (currentTrack) {
          openContextMenu(e.clientX, e.clientY, currentTrack);
        }
      }}
    >
      {/* Seamless Full-Screen Oklab Fluid Background */}
      <div className="melo-fluid-bg">
        <BackgroundRender
          renderer={IsolationRenderer}
          configureRenderer={configureBgRenderer}
          album={proxiedCover}
          playing={pageVisible}
          staticMode={bgStaticMode || !isPlaying}
          renderScale={0.5}
          fps={60}
          hasLyric={lyrics.length > 0}
        />
      </div>

      {/* Minimal Auto-Hiding Top Bar */}
      <header className="melo-player-topbar" data-tauri-drag-region>
        <button
          type="button"
          className="melo-player-ghost-btn"
          onClick={handleClose}
          title="收起播放页 (Esc)"
          aria-label="收起播放页"
        >
          <ChevronDown20Regular />
        </button>

        <div className="melo-player-topbar-right">
          <button
            type="button"
            className={`melo-player-ghost-btn ${showCustomPanel ? 'is-active' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              if (!showCustomPanel) setFlyoutInitialTab('visual');
              setShowCustomPanel((v) => !v);
              setShowMoreMenu(false);
              setMoreSubmenu('main');
            }}
            title="播放设置"
            aria-label="播放设置"
          >
            <Options16Regular />
          </button>
          <button
            type="button"
            className="melo-player-ghost-btn"
            onClick={toggleFullscreen}
            title={isFullscreen ? '退出全屏' : '全屏'}
            aria-label={isFullscreen ? '退出全屏' : '全屏'}
          >
            {isFullscreen ? <FullScreenMinimize16Regular /> : <FullScreenMaximize16Regular />}
          </button>

          {isTauri() && !isFullscreen && (
            <div className="melo-player-win-controls">
              <button
                type="button"
                className="melo-player-win-btn"
                title="最小化"
                aria-label="最小化"
                onClick={() => getCurrentWindow().minimize().catch(() => {})}
              >
                <Subtract16Regular />
              </button>
              <button
                type="button"
                className="melo-player-win-btn"
                title={isMaximized ? '还原' : '最大化'}
                aria-label="最大化"
                onClick={async () => {
                  await getCurrentWindow().toggleMaximize().catch(() => {});
                  getCurrentWindow().isMaximized().then(setIsMaximized).catch(() => {});
                }}
              >
                {isMaximized ? <SquareMultiple16Regular /> : <Maximize16Regular />}
              </button>
              <button
                type="button"
                className="melo-player-win-btn close"
                title="关闭"
                aria-label="关闭"
                onClick={() => getCurrentWindow().close().catch(() => {})}
              >
                <Dismiss16Regular />
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Main Split Stage (Windowed & Fullscreen Unified) */}
      <div
        className={`melo-am-stage ${
          playerLayout === 'cover'
            ? 'is-cover-only'
            : playerLayout === 'lyrics'
            ? 'is-lyrics-only'
            : 'is-split'
        }`}
      >
        {playerLayout !== 'lyrics' && (
          <section className="melo-am-left">
            <div className="melo-am-left-inner">
              <div
                className="melo-am-cover-slot"
                onClick={() => currentTrack && audioEngine.togglePlay()}
                title={isPlaying ? '点击暂停' : '点击播放'}
              >
                <div className={`melo-am-cover-card ${!isPlaying ? 'is-paused' : ''}`}>
                  {currentTrack?.coverUrl ? (
                    <img src={currentTrack.coverUrl} alt={currentTrack.title} />
                  ) : (
                    <div className="melo-am-cover-fallback">
                      <MusicNote224Regular style={{ fontSize: 64 }} />
                    </div>
                  )}
                </div>
              </div>

              <div className="melo-am-meta-row">
                <div className="melo-am-meta-text">
                  <div className="melo-am-title-line">
                    <span className="melo-am-title">
                      {currentTrack ? currentTrack.title : '未在播放'}
                    </span>
                  </div>
                  <div className="melo-am-subtitle">
                    {artistList.length > 0
                      ? artistList.map((ar, i) => (
                          <React.Fragment key={`${ar.name}_${i}`}>
                            {i > 0 && ' / '}
                            <span
                              className="melo-am-link"
                              onClick={() => {
                                if (!currentTrack) return;
                                handleClose();
                                openDetail({
                                  type: 'artist',
                                  id: ar.id,
                                  name: ar.name,
                                  source: currentTrack.source,
                                });
                              }}
                            >
                              {ar.name}
                            </span>
                          </React.Fragment>
                        ))
                      : 'Melo'}
                    {currentTrack?.album && (
                      <>
                        {' — '}
                        <span
                          className="melo-am-link"
                          onClick={() => {
                            handleClose();
                            openDetail({
                              type: 'album',
                              id: currentTrack.albumId,
                              name: currentTrack.album,
                              source: currentTrack.source,
                            });
                          }}
                        >
                          {currentTrack.album}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div className="melo-am-meta-actions">
                  <button
                    type="button"
                    className={`melo-am-circle-btn ${isLiked ? 'is-liked' : ''}`}
                    disabled={!currentTrack}
                    onClick={() => currentTrack && toggleLikeTrack(currentTrack)}
                    onContextMenu={(e) => {
                      if (!currentTrack) return;
                      e.preventDefault();
                      e.stopPropagation();
                      openPlaylistPicker(currentTrack);
                    }}
                    title={isLiked ? '取消喜欢（右键选歌单）' : '喜欢（右键选歌单）'}
                    aria-label={isLiked ? '取消喜欢' : '喜欢'}
                  >
                    {isLiked ? <Heart20Filled /> : <Heart20Regular />}
                  </button>
                  <button
                    type="button"
                    className={`melo-am-circle-btn ${showMoreMenu ? 'is-active' : ''}`}
                    disabled={!currentTrack}
                    onClick={(e) => {
                      e.stopPropagation();
                      setMoreSubmenu('main');
                      setShowMoreMenu((v) => !v);
                    }}
                    title="更多工具"
                    aria-label="更多工具"
                  >
                    <MoreHorizontal20Regular />
                  </button>
                  {showMoreMenu && renderMoreMenu()}
                </div>
              </div>

              <FramelessSeekbar
                hasTrack={Boolean(currentTrack)}
                qualityPill={qualityPill}
                qualityTooltip={qualityTooltip}
                onQualityClick={() => openFlyout('track')}
              />

              {/* Native Control Stack */}
              <div className="melo-am-controls-cluster">
                <div className="melo-am-transport">
                  <button
                    type="button"
                    className="melo-am-transport-btn"
                    onClick={() => audioEngine.previous()}
                    disabled={!currentTrack}
                    title="上一首"
                    aria-label="上一首"
                  >
                    <Previous24Filled />
                  </button>
                  <button
                    type="button"
                    className="melo-am-play-bare"
                    onClick={() => audioEngine.togglePlay()}
                    disabled={!currentTrack}
                    title={isPlaying ? '暂停' : '播放'}
                    aria-label={isPlaying ? '暂停' : '播放'}
                  >
                    {isPlaying ? <Pause28Filled /> : <Play28Filled />}
                  </button>
                  <button
                    type="button"
                    className="melo-am-transport-btn"
                    onClick={() => audioEngine.next()}
                    disabled={!currentTrack}
                    title="下一首"
                    aria-label="下一首"
                  >
                    <Next24Filled />
                  </button>
                </div>

                <div className="melo-am-volume-bar">
                  <button
                    type="button"
                    className="melo-am-vol-icon-btn"
                    onClick={() => audioEngine.toggleMute()}
                    title={muted || volume === 0 ? '取消静音' : '静音'}
                    aria-label={muted || volume === 0 ? '取消静音' : '静音'}
                  >
                    {muted || volume === 0 ? <SpeakerMute16Filled /> : <Speaker116Filled />}
                  </button>
                  <div className="melo-am-vol-track">
                    <div className="melo-am-vol-rail">
                      <div
                        className="melo-am-vol-fill"
                        style={{ width: `${(muted ? 0 : volume) * 100}%` }}
                      />
                    </div>
                    <input
                      type="range"
                      className="melo-am-vol-input"
                      aria-label="音量"
                      min={0}
                      max={1}
                      step={0.01}
                      value={muted ? 0 : volume}
                      onChange={(e) => audioEngine.setVolume(Number(e.target.value))}
                    />
                  </div>
                  <button
                    type="button"
                    className="melo-am-vol-icon-btn"
                    onClick={() => {
                      if (muted) audioEngine.toggleMute();
                      else audioEngine.setVolume(1);
                    }}
                    title={muted ? '恢复音量' : '最大音量'}
                    aria-label="最大音量"
                  >
                    <Speaker216Filled />
                  </button>
                </div>

                <div className="melo-am-bottom-bar">
                  <button
                    type="button"
                    className={`melo-am-tool-btn ${playMode !== 'sequence' ? 'is-active' : ''}`}
                    onClick={cyclePlayMode}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      usePlayerStore.getState().setSmartShuffleModalOpen(true);
                    }}
                    title={playModeTitle}
                    aria-label={playModeTitle}
                  >
                    {playModeIcon}
                  </button>

                  <button
                    type="button"
                    className={`melo-am-tool-btn ${autoplayOn ? 'is-active' : ''}`}
                    onClick={toggleAutoplay}
                    title={autoplayOn ? '自动续播已开启（心动推荐）' : '开启自动续播（心动推荐）'}
                    aria-label="自动续播"
                  >
                    <InfinityIcon />
                  </button>

                  <button
                    type="button"
                    className={`melo-am-tool-btn melo-am-tool-cmt ${showRightInfo ? 'is-active' : ''}`}
                    disabled={!currentTrack}
                    onClick={() => toggleInfoPane('comments')}
                    title={showRightInfo ? '返回歌词' : '查看评论与歌曲百科'}
                    aria-label={showRightInfo ? '返回歌词' : '查看评论与歌曲百科'}
                  >
                    <CommentBubbleIcon hasBadge={commentTotal > 0} />
                    {commentTotal > 0 && (
                      <span className="melo-am-tool-badge">{formatCommentBadge(commentTotal)}</span>
                    )}
                  </button>

                  <button
                    type="button"
                    className={`melo-am-tool-btn ${queueDrawerOpen ? 'is-active' : ''}`}
                    onClick={() => {
                      setQueueDrawerOpen(!queueDrawerOpen);
                      setShowMoreMenu(false);
                    }}
                    title={`播放列表 (${queueLength})`}
                    aria-label={`播放列表 (${queueLength})`}
                  >
                    <TextBulletListLtr20Regular />
                  </button>
                </div>
              </div>
            </div>
          </section>
        )}

        {playerLayout !== 'cover' && (
          <section className="melo-am-right">
            {showRightInfo && currentTrack ? (
              <div className="melo-am-inline-info">
                <SongInfoContent
                  track={currentTrack}
                  variant="immersive"
                  activeTab={infoTab}
                  onTabChange={(t) => setRightPaneMode(t)}
                  headerRight={
                    <button
                      type="button"
                      className="melo-am-back-btn"
                      onClick={() => setRightPaneMode('lyrics')}
                    >
                      返回歌词
                    </button>
                  }
                />
              </div>
            ) : (
              <LyricsStage
                lyrics={lyrics}
                showTranslation={showTranslation}
                showRoman={showRoman}
                lyricSizePreset={lyricSizePreset}
                lyricEnableBlur={lyricEnableBlur}
                isPlaying={isPlaying}
                offsetMs={currentLyricOffsetMs}
                centered={playerLayout === 'lyrics'}
                lyricsLoading={lyricsLoading}
                onSearchLyrics={() => openFlyout('lyrics')}
              />
            )}
          </section>
        )}
      </div>

      {/* Centered Lyrics Only: Quiet Frameless Bottom Strip */}
      {playerLayout === 'lyrics' && (
        <div className="melo-am-centered-dock" onMouseEnter={bumpUiActive}>
          <FramelessSeekbar
            hasTrack={Boolean(currentTrack)}
            qualityPill={qualityPill}
            qualityTooltip={qualityTooltip}
            onQualityClick={() => openFlyout('track')}
          />
          <div className="melo-am-centered-row">
            <div className="melo-am-centered-meta">
              <span className="melo-am-title" style={{ fontSize: 15 }}>
                {currentTrack ? currentTrack.title : '未在播放'}
              </span>
            </div>
            <div className="melo-am-centered-transport">
              <button
                type="button"
                className={`melo-player-ghost-btn ${isLiked ? 'is-liked' : ''}`}
                disabled={!currentTrack}
                onClick={() => currentTrack && toggleLikeTrack(currentTrack)}
              >
                {isLiked ? <Heart20Filled /> : <Heart20Regular />}
              </button>
              <button
                type="button"
                className="melo-player-ghost-btn"
                onClick={() => audioEngine.previous()}
                disabled={!currentTrack}
              >
                <Previous24Filled />
              </button>
              <button
                type="button"
                className="melo-am-play-bare"
                onClick={() => audioEngine.togglePlay()}
                disabled={!currentTrack}
              >
                {isPlaying ? <Pause28Filled /> : <Play28Filled />}
              </button>
              <button
                type="button"
                className="melo-player-ghost-btn"
                onClick={() => audioEngine.next()}
                disabled={!currentTrack}
              >
                <Next24Filled />
              </button>
              <button
                type="button"
                className={`melo-player-ghost-btn melo-am-mode-btn ${autoplayOn ? 'is-active' : ''}`}
                onClick={toggleAutoplay}
                title={autoplayOn ? '自动续播已开启' : '开启自动续播'}
              >
                <InfinityIcon />
              </button>
            </div>
            <div className="melo-am-centered-tools">
              <button
                type="button"
                className={`melo-am-cmt-btn ${showRightInfo ? 'is-active' : ''}`}
                disabled={!currentTrack}
                onClick={() => toggleInfoPane('comments')}
              >
                <Comment20Regular />
                <span>{commentTotal > 0 ? formatCommentBadge(commentTotal) : '百科'}</span>
              </button>
              <button
                type="button"
                className={`melo-player-ghost-btn ${queueDrawerOpen ? 'is-active' : ''}`}
                onClick={() => setQueueDrawerOpen(!queueDrawerOpen)}
              >
                <TextBulletListLtr20Regular />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Flow-Tinted Mica Dual-Column Settings Drawer */}
      {showCustomPanel && (
        <PlayerSettingsFlyout
          onClose={() => setShowCustomPanel(false)}
          initialTab={flyoutInitialTab}
          loadingQualities={loadingQualities}
          availableQualities={availableQualities}
          loadingLyricsList={loadingLyricsList}
          onRefreshLyricsList={async () => {
            setLoadingLyricsList(true);
            await audioEngine.fetchLyricCandidates().catch(() => {});
            setLoadingLyricsList(false);
          }}
          currentLyricOffsetMs={currentLyricOffsetMs}
          lyricSizePreset={lyricSizePreset}
          setLyricSizePreset={setLyricSizePreset}
          pinControls={pinControls}
          setPinControls={setPinControls}
        />
      )}
    </div>
  );
};
