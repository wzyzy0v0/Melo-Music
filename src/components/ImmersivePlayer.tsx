import React, { useEffect, useMemo, useState } from 'react';
import { BackgroundRender, LyricPlayer } from '@applemusic-like-lyrics/react';
import '@applemusic-like-lyrics/core/style.css';
import {
  AddSquareMultiple16Regular,
  ArrowDownload16Regular,
  ArrowRepeatAll16Regular,
  ArrowShuffle16Regular,
  Checkmark16Regular,
  ChevronDown20Regular,
  Dismiss16Regular,
  FullScreenMaximize16Regular,
  FullScreenMinimize16Regular,
  Heart16Filled,
  Heart16Regular,
  MoreHorizontal20Regular,
  MusicNote216Regular,
  MusicNote224Regular,
  Next20Filled,
  Options16Regular,
  Pause24Filled,
  Person16Regular,
  Play24Filled,
  Previous20Filled,
  Speaker216Regular,
  SpeakerMute16Regular,
  TextQuote20Regular,
  Translate20Regular,
} from '@fluentui/react-icons';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isTauri, neteaseApi } from '../services/api';
import { audioEngine } from '../services/audioEngine';
import { downloadTrackToLocal, toggleLikeTrack } from '../services/trackActions';
import { usePlayerStore } from '../store/playerStore';
import { formatMs } from './PlayerBar';

type SwitcherTab = 'quality' | 'source' | 'lyrics';

interface QualityOption {
  id: string;
  label: string;
  tag: string;
  tier?: string;
  desc?: string;
}

const FALLBACK_NETEASE_QUALITIES: QualityOption[] = [
  { id: 'standard', label: '标准', tag: '标准', desc: '128kbps' },
  { id: 'exhigh', label: '极高', tag: 'HQ', desc: '320kbps' },
  { id: 'lossless', label: '无损 FLAC', tag: 'SQ', desc: '44.1kHz' },
];

const LX_QUALITY_META: Record<string, { label: string; tag: string }> = {
  '128k': { label: '标准 128k', tag: '标准' },
  '320k': { label: '极高 320k', tag: 'HQ' },
  flac: { label: '无损 FLAC', tag: 'SQ' },
  flac24bit: { label: 'Hi-Res 24bit', tag: 'Hi-Res' },
};

export const ImmersivePlayer: React.FC = () => {
  const fullPlayerOpen = usePlayerStore((s) => s.fullPlayerOpen);
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const openPlaylistPicker = usePlayerStore((s) => s.openPlaylistPicker);
  const setLyricCardOpen = usePlayerStore((s) => s.setLyricCardOpen);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const currentTimeMs = usePlayerStore((s) => s.currentTimeMs);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const volume = usePlayerStore((s) => s.volume);
  const muted = usePlayerStore((s) => s.muted);
  const playMode = usePlayerStore((s) => s.playMode);
  const cyclePlayMode = usePlayerStore((s) => s.cyclePlayMode);
  const activePlaybackMeta = usePlayerStore((s) => s.activePlaybackMeta);
  const lyricCandidates = usePlayerStore((s) => s.lyricCandidates);
  const lyrics = usePlayerStore((s) => s.lyrics);
  const lxSources = usePlayerStore((s) => s.lxSources);
  const neteaseQuality = usePlayerStore((s) => s.neteaseQuality);
  const lxQuality = usePlayerStore((s) => s.lxQuality);

  const showTranslation = usePlayerStore((s) => s.showTranslation);
  const setShowTranslation = usePlayerStore((s) => s.setShowTranslation);
  const showRoman = usePlayerStore((s) => s.showRoman);
  const setShowRoman = usePlayerStore((s) => s.setShowRoman);
  const lyricFontSize = usePlayerStore((s) => s.lyricFontSize);
  const setLyricFontSize = usePlayerStore((s) => s.setLyricFontSize);
  const lyricEnableSpring = usePlayerStore((s) => s.lyricEnableSpring);
  const setLyricEnableSpring = usePlayerStore((s) => s.setLyricEnableSpring);
  const lyricEnableBlur = usePlayerStore((s) => s.lyricEnableBlur);
  const setLyricEnableBlur = usePlayerStore((s) => s.setLyricEnableBlur);
  const bgFlowSpeed = usePlayerStore((s) => s.bgFlowSpeed);
  const setBgFlowSpeed = usePlayerStore((s) => s.setBgFlowSpeed);
  const bgStaticMode = usePlayerStore((s) => s.bgStaticMode);
  const setBgStaticMode = usePlayerStore((s) => s.setBgStaticMode);
  const playerLayout = usePlayerStore((s) => s.playerLayout);
  const setPlayerLayout = usePlayerStore((s) => s.setPlayerLayout);

  const [isSeeking, setIsSeeking] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showCustomPanel, setShowCustomPanel] = useState(false);
  const [showSwitcher, setShowSwitcher] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showVolPopover, setShowVolPopover] = useState(false);
  const [switcherTab, setSwitcherTab] = useState<SwitcherTab>('quality');
  const [loadingLyricsList, setLoadingLyricsList] = useState(false);
  const [availableQualities, setAvailableQualities] = useState<QualityOption[]>([]);
  const [loadingQualities, setLoadingQualities] = useState(false);

  // Fetch exact real available qualities for current track
  useEffect(() => {
    let cancelled = false;
    setAvailableQualities([]);
    if (!fullPlayerOpen || !currentTrack) return;

    if (activePlaybackMeta?.activeEngine === 'netease' && currentTrack.rawId) {
      setLoadingQualities(true);
      neteaseApi
        .songQualities(currentTrack.rawId)
        .then((res) => {
          if (cancelled) return;
          setAvailableQualities(
            res.qualities?.length ? res.qualities : FALLBACK_NETEASE_QUALITIES
          );
        })
        .catch(() => {
          if (!cancelled) setAvailableQualities(FALLBACK_NETEASE_QUALITIES);
        })
        .finally(() => {
          if (!cancelled) setLoadingQualities(false);
        });
    } else if (activePlaybackMeta?.activeEngine === 'lx') {
      const rt = lxSources.find((s) => s.id === activePlaybackMeta.lxSourceId);
      const plat = activePlaybackMeta.lxPlatform || 'wy';
      const qs = rt?.sources?.[plat]?.qualitys || ['128k', '320k', 'flac'];
      setAvailableQualities(
        qs.map((q) => ({
          id: q,
          label: LX_QUALITY_META[q]?.label || q.toUpperCase(),
          tag: LX_QUALITY_META[q]?.tag || q.toUpperCase(),
        }))
      );
    }

    return () => {
      cancelled = true;
    };
  }, [
    fullPlayerOpen,
    currentTrack?.id,
    activePlaybackMeta?.activeEngine,
    activePlaybackMeta?.lxSourceId,
  ]);

  const toggleFullscreen = async () => {
    if (isTauri()) {
      const win = getCurrentWindow();
      const next = !(await win.isFullscreen().catch(() => false));
      await win.setFullscreen(next).catch(() => {});
      setIsFullscreen(next);
    } else if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    } else {
      await document.documentElement.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    }
  };

  const leaveFullscreenIfNeeded = async () => {
    if (isFullscreen) {
      if (isTauri()) {
        await getCurrentWindow().setFullscreen(false).catch(() => {});
      } else if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      }
      setIsFullscreen(false);
    }
  };

  const closeAllPopovers = () => {
    setShowCustomPanel(false);
    setShowSwitcher(false);
    setShowMoreMenu(false);
    setShowVolPopover(false);
  };

  const exitPlayer = async () => {
    closeAllPopovers();
    await leaveFullscreenIfNeeded();
    setFullPlayerOpen(false);
  };

  const navigateDetail = async (target: Parameters<typeof openDetail>[0]) => {
    closeAllPopovers();
    await leaveFullscreenIfNeeded();
    openDetail(target);
  };

  const openSwitcher = async (initialTab: SwitcherTab = 'quality') => {
    setShowCustomPanel(false);
    setShowMoreMenu(false);
    setShowVolPopover(false);
    setSwitcherTab(initialTab);
    setShowSwitcher(true);
    if (initialTab === 'lyrics' && lyricCandidates.length === 0) {
      setLoadingLyricsList(true);
      await audioEngine.fetchLyricCandidates().finally(() => setLoadingLyricsList(false));
    }
  };

  const handleSwitcherTab = async (tab: SwitcherTab) => {
    setSwitcherTab(tab);
    if (tab === 'lyrics' && lyricCandidates.length === 0) {
      setLoadingLyricsList(true);
      await audioEngine.fetchLyricCandidates().finally(() => setLoadingLyricsList(false));
    }
  };

  useEffect(() => {
    if (!fullPlayerOpen) return;
    if (isTauri()) {
      getCurrentWindow().isFullscreen().then(setIsFullscreen).catch(() => {});
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showSwitcher || showCustomPanel || showMoreMenu || showVolPopover) {
          closeAllPopovers();
        } else {
          exitPlayer();
        }
      } else if (e.key === 'F11') {
        e.preventDefault();
        toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullPlayerOpen, showCustomPanel, showSwitcher, showMoreMenu, showVolPopover, isFullscreen]);

  const displayLyrics = useMemo(
    () =>
      lyrics.map((line) => ({
        ...line,
        words: line.words.map((w) => ({ ...w })),
        translatedLyric: showTranslation ? line.translatedLyric : '',
        romanLyric: showRoman ? line.romanLyric : '',
      })),
    [lyrics, showTranslation, showRoman]
  );

  if (!fullPlayerOpen || !currentTrack) return null;

  const isLiked = likedTrackIds.includes(currentTrack.id);
  const showCoverCol = playerLayout !== 'lyrics';
  const showLyricsCol = playerLayout !== 'cover';

  const artistList =
    currentTrack.artists && currentTrack.artists.length > 0
      ? currentTrack.artists
      : currentTrack.artist
          .split(/\s*[/、]\s*/)
          .filter(Boolean)
          .map((name) => ({ id: undefined, name }));

  const readyLxSources = lxSources.filter((s) => s.status === 'ready');

  const handleSeekChange = (val: number) => {
    setIsSeeking(true);
    audioEngine.seek(val);
    window.setTimeout(() => setIsSeeking(false), 120);
  };

  const progressPct =
    durationMs > 0 ? Math.min(100, Math.max(0, (currentTimeMs / durationMs) * 100)) : 0;

  return (
    <div
      className={`am-overlay ${isFullscreen ? 'is-fullscreen' : ''}`}
      onClick={() => {
        if (showMoreMenu) setShowMoreMenu(false);
        if (showVolPopover) setShowVolPopover(false);
      }}
    >
      {/* Fluid Dynamic Background */}
      <div className="am-bg-layer">
        {currentTrack.coverUrl ? (
          <BackgroundRender
            style={{ width: '100%', height: '100%' }}
            album={currentTrack.coverUrl}
            playing={isPlaying && !bgStaticMode}
            staticMode={bgStaticMode}
            fps={30}
            flowSpeed={bgFlowSpeed}
            hasLyric={showLyricsCol && displayLyrics.length > 0}
            renderScale={0.55}
          />
        ) : (
          <div
            style={{
              width: '100%',
              height: '100%',
              background:
                'radial-gradient(circle at 25% 30%, #4b2d7a, transparent 55%), radial-gradient(circle at 75% 75%, #8c234b, transparent 55%), #0c0c14',
            }}
          />
        )}
      </div>
      <div className="am-bg-vignette" />

      {/* Subtle Top-Left Back + Top-Right Minimal Corner Actions */}
      <div className="am-corner-bar" data-tauri-drag-region>
        <div className="am-corner-icons">
          <button className="am-corner-btn" onClick={exitPlayer} title="返回主页 (Esc)">
            <ChevronDown20Regular />
          </button>
        </div>
        <div style={{ flex: 1, height: '100%' }} data-tauri-drag-region />
        <div className="am-corner-icons">
          <button
            className={`am-corner-btn ${showCustomPanel ? 'active' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              setShowSwitcher(false);
              setShowMoreMenu(false);
              setShowCustomPanel((v) => !v);
            }}
            title="播放页自定义"
          >
            <Options16Regular />
          </button>
          <button
            className="am-corner-btn"
            onClick={toggleFullscreen}
            title={isFullscreen ? '退出全屏 (F11)' : '全屏 (F11)'}
          >
            {isFullscreen ? <FullScreenMinimize16Regular /> : <FullScreenMaximize16Regular />}
          </button>
          <button className="am-corner-btn" onClick={exitPlayer} title="收起播放页 (Esc)">
            <Dismiss16Regular />
          </button>
        </div>
      </div>

      {/* Custom Appearance Popover */}
      {showCustomPanel && (
        <div className="am-custom-panel" onClick={(e) => e.stopPropagation()}>
          <div className="am-custom-row">
            <span>布局</span>
            <div className="am-seg-group">
              {(
                [
                  ['split', '双栏'],
                  ['lyrics', '纯歌词'],
                  ['cover', '纯封面'],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  className={`am-seg-btn ${playerLayout === val ? 'active' : ''}`}
                  onClick={() => setPlayerLayout(val)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="am-custom-row">
            <span>字号 ({lyricFontSize}px)</span>
            <input
              type="range"
              className="am-slider"
              style={{ width: 130 }}
              min={20}
              max={44}
              value={lyricFontSize}
              onChange={(e) => setLyricFontSize(Number(e.target.value))}
            />
          </div>

          <div className="am-custom-row">
            <span>背景流速 ({bgFlowSpeed.toFixed(1)}x)</span>
            <input
              type="range"
              className="am-slider"
              style={{ width: 130 }}
              min={0.4}
              max={4.0}
              step={0.2}
              value={bgFlowSpeed}
              disabled={bgStaticMode}
              onChange={(e) => setBgFlowSpeed(Number(e.target.value))}
            />
          </div>

          <div className="am-custom-toggles">
            <button
              className={`am-pill-btn ${showTranslation ? 'active' : ''}`}
              onClick={() => setShowTranslation(!showTranslation)}
            >
              译文
            </button>
            <button
              className={`am-pill-btn ${showRoman ? 'active' : ''}`}
              onClick={() => setShowRoman(!showRoman)}
            >
              音译
            </button>
            <button
              className={`am-pill-btn ${lyricEnableSpring ? 'active' : ''}`}
              onClick={() => setLyricEnableSpring(!lyricEnableSpring)}
            >
              弹簧动效
            </button>
            <button
              className={`am-pill-btn ${lyricEnableBlur ? 'active' : ''}`}
              onClick={() => setLyricEnableBlur(!lyricEnableBlur)}
            >
              歌词景深
            </button>
            <button
              className={`am-pill-btn ${bgStaticMode ? 'active' : ''}`}
              onClick={() => setBgStaticMode(!bgStaticMode)}
            >
              静态背景
            </button>
          </div>
        </div>
      )}

      {/* Liquid Glass Audio Source / Real Quality / Lyrics Switcher */}
      {showSwitcher && (
        <div className="am-switcher-backdrop" onClick={() => setShowSwitcher(false)}>
          <div className="am-switcher-panel" onClick={(e) => e.stopPropagation()}>
            <div className="am-seg-group" style={{ width: '100%', justifyContent: 'space-between' }}>
              {(
                [
                  ['quality', '音质'],
                  ['source', '音源'],
                  ['lyrics', '歌词来源'],
                ] as const
              ).map(([t, label]) => (
                <button
                  key={t}
                  className={`am-seg-btn ${switcherTab === t ? 'active' : ''}`}
                  style={{ flex: 1 }}
                  onClick={() => handleSwitcherTab(t)}
                >
                  {label}
                </button>
              ))}
            </div>

            {switcherTab === 'quality' && (
              <div className="am-switcher-list">
                {loadingQualities ? (
                  <div className="am-switcher-empty">检测可用音质…</div>
                ) : activePlaybackMeta?.activeEngine === 'netease' ||
                  activePlaybackMeta?.activeEngine === 'lx' ? (
                  availableQualities.map((q) => {
                    const currentLevel =
                      activePlaybackMeta.activeEngine === 'lx'
                        ? activePlaybackMeta.level || lxQuality
                        : activePlaybackMeta.level || neteaseQuality;
                    const isSelected = currentLevel === q.id;
                    return (
                      <button
                        key={q.id}
                        className={`am-switcher-item ${isSelected ? 'active' : ''}`}
                        onClick={() => {
                          audioEngine.switchCurrentQuality(q.id);
                          setShowSwitcher(false);
                        }}
                      >
                        <div style={{ textAlign: 'left', minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span style={{ fontWeight: isSelected ? 600 : 500 }}>{q.label}</span>
                            <span className="am-mini-tag">{q.tag}</span>
                          </div>
                          {q.desc && (
                            <div style={{ fontSize: 11, opacity: 0.62, marginTop: 2 }}>
                              {q.desc}
                            </div>
                          )}
                        </div>
                        {isSelected && <Checkmark16Regular style={{ opacity: 0.95, flexShrink: 0 }} />}
                      </button>
                    );
                  })
                ) : (
                  <div className="am-switcher-empty">当前为原音轨直出，可切至「音源」换源</div>
                )}
              </div>
            )}

            {switcherTab === 'source' && (
              <div className="am-switcher-list">
                <button
                  className={`am-switcher-item ${
                    activePlaybackMeta?.activeEngine === 'netease' ? 'active' : ''
                  }`}
                  onClick={() => {
                    audioEngine.switchCurrentSource({ engine: 'netease' });
                    setShowSwitcher(false);
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span>网易云音乐</span>
                    <span className="am-mini-tag">官方</span>
                  </div>
                  {activePlaybackMeta?.activeEngine === 'netease' && <Checkmark16Regular />}
                </button>

                <button
                  className={`am-switcher-item ${
                    activePlaybackMeta?.activeEngine === 'local' ? 'active' : ''
                  }`}
                  onClick={() => {
                    audioEngine.switchCurrentSource({ engine: 'local' });
                    setShowSwitcher(false);
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span>本地无损库匹配</span>
                    <span className="am-mini-tag">本地</span>
                  </div>
                  {activePlaybackMeta?.activeEngine === 'local' && <Checkmark16Regular />}
                </button>

                {readyLxSources.map((src) =>
                  Object.keys(src.sources || {}).map((plat) => {
                    const selected =
                      activePlaybackMeta?.activeEngine === 'lx' &&
                      activePlaybackMeta?.lxSourceId === src.id &&
                      activePlaybackMeta?.lxPlatform === plat;
                    return (
                      <button
                        key={`${src.id}_${plat}`}
                        className={`am-switcher-item ${selected ? 'active' : ''}`}
                        onClick={() => {
                          audioEngine.switchCurrentSource({
                            engine: 'lx',
                            lxSourceId: src.id,
                            lxPlatform: plat,
                          });
                          setShowSwitcher(false);
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span>
                            {src.name} ({plat.toUpperCase()})
                          </span>
                          <span className="am-mini-tag">LX</span>
                        </div>
                        {selected && <Checkmark16Regular />}
                      </button>
                    );
                  })
                )}

                {readyLxSources.length === 0 && (
                  <div className="am-switcher-empty">导入 LX 音源后可在此切换多平台</div>
                )}
              </div>
            )}

            {switcherTab === 'lyrics' && (
              <div className="am-switcher-list">
                {loadingLyricsList ? (
                  <div className="am-switcher-empty">搜索歌词来源…</div>
                ) : lyricCandidates.length === 0 ? (
                  <div className="am-switcher-empty">暂无其他歌词候选</div>
                ) : (
                  lyricCandidates.map((cand) => (
                    <button
                      key={cand.id}
                      className="am-switcher-item"
                      onClick={() => {
                        audioEngine.applyLyricCandidate(cand);
                        setShowSwitcher(false);
                      }}
                    >
                      <div style={{ minWidth: 0, textAlign: 'left' }}>
                        <div className="win-ellipsis">{cand.title}</div>
                        <div className="win-ellipsis" style={{ fontSize: 11, opacity: 0.62, marginTop: 2 }}>
                          {cand.artist} {cand.album ? `· ${cand.album}` : ''}
                        </div>
                      </div>
                      <span className="am-mini-tag">{cand.type === 'local' ? '本地' : '网易云'}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Main Split Stage (Replicating Reference Image 4 Proportions) */}
      <div
        className={`am-stage ${playerLayout === 'cover' ? 'centered' : ''} ${
          playerLayout === 'lyrics' ? 'lyrics-only' : ''
        }`}
      >
        {showCoverCol && (
          <div className="am-left-col">
            {/* Large Crisp Square Album Cover */}
            <div className={`am-cover-frame ${isPlaying ? '' : 'paused'}`}>
              {currentTrack.coverUrl ? (
                <img src={currentTrack.coverUrl} alt={currentTrack.title} />
              ) : (
                <MusicNote224Regular style={{ width: 68, height: 68, opacity: 0.45 }} />
              )}
            </div>

            {/* Centered Refined Meta + Clickable Lossless Quality Pill */}
            <div className="am-meta-centered">
              <div className="am-track-title-sm" title={currentTrack.title}>
                {currentTrack.title}
              </div>

              <div className="am-track-artist-sm">
                {artistList.map((ar, i) => (
                  <React.Fragment key={`${ar.name}_${i}`}>
                    {i > 0 && ' / '}
                    <span
                      className="am-meta-link"
                      onClick={() =>
                        navigateDetail({
                          type: 'artist',
                          id: ar.id,
                          name: ar.name,
                          source: currentTrack.source,
                        })
                      }
                    >
                      {ar.name}
                    </span>
                  </React.Fragment>
                ))}
                {currentTrack.album && (
                  <>
                    {' — '}
                    <span
                      className="am-meta-link"
                      onClick={() =>
                        navigateDetail({
                          type: 'album',
                          id: currentTrack.albumId,
                          name: currentTrack.album,
                          artist: currentTrack.artist,
                          source: currentTrack.source,
                        })
                      }
                    >
                      {currentTrack.album}
                    </span>
                  </>
                )}
              </div>

              <div className="am-quality-center">
                <button
                  className="am-ref-quality-pill"
                  onClick={() => openSwitcher('quality')}
                  title="切换音质 / 音源 / 歌词来源"
                >
                  {activePlaybackMeta ? (
                    <span>
                      {activePlaybackMeta.badgeLabel} · {activePlaybackMeta.sourceName}
                      {activePlaybackMeta.detailText ? ` · ${activePlaybackMeta.detailText}` : ''}
                    </span>
                  ) : (
                    <span>{currentTrack.format || currentTrack.source.toUpperCase()}</span>
                  )}
                </button>
              </div>
            </div>

            {/* Reference Image 4 Exact Bottom Control Deck */}
            <div className="am-ref-deck">
              {/* Row 1: Inline Time + Sleek White Progress Bar + Remaining Time */}
              <div className="am-ref-progress-row">
                <span className="am-ref-time">{formatMs(currentTimeMs)}</span>
                <div className="am-ref-bar-wrap">
                  <div className="am-ref-bar-fill" style={{ width: `${progressPct}%` }} />
                  <input
                    type="range"
                    className="am-ref-range"
                    min={0}
                    max={Math.max(durationMs, 1)}
                    value={Math.min(currentTimeMs, Math.max(durationMs, 1))}
                    onChange={(e) => handleSeekChange(Number(e.target.value))}
                  />
                </div>
                <span className="am-ref-time">-{formatMs(Math.max(0, durationMs - currentTimeMs))}</span>
              </div>

              {/* Row 2: [Volume + ...]  [Prev  Play/Pause  Next]  [Heart + Lyrics] */}
              <div className="am-ref-controls-row">
                <div className="am-ref-side left" style={{ position: 'relative' }}>
                  <button
                    className="am-ref-icon-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowMoreMenu(false);
                      setShowVolPopover((v) => !v);
                    }}
                    title="音量"
                  >
                    {muted || volume === 0 ? <SpeakerMute16Regular /> : <Speaker216Regular />}
                  </button>

                  {showVolPopover && (
                    <div
                      className="am-vol-popover"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        className="am-ref-icon-btn"
                        style={{ width: 24, height: 24 }}
                        onClick={() => audioEngine.toggleMute()}
                      >
                        {muted || volume === 0 ? <SpeakerMute16Regular /> : <Speaker216Regular />}
                      </button>
                      <input
                        type="range"
                        className="am-slider"
                        style={{ width: 100 }}
                        min={0}
                        max={1}
                        step={0.01}
                        value={muted ? 0 : volume}
                        onChange={(e) => audioEngine.setVolume(Number(e.target.value))}
                      />
                    </div>
                  )}

                  <button
                    className="am-ref-icon-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowVolPopover(false);
                      setShowMoreMenu((v) => !v);
                    }}
                    title="更多操作（收藏 / 歌单 / 下载 / 音源）"
                  >
                    <MoreHorizontal20Regular />
                  </button>

                  {showMoreMenu && (
                    <div className="am-more-menu" onClick={(e) => e.stopPropagation()}>
                      <button
                        className="am-switcher-item"
                        onClick={() => {
                          toggleLikeTrack(currentTrack);
                          setShowMoreMenu(false);
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                          {isLiked ? (
                            <Heart16Filled style={{ color: '#ff4d67' }} />
                          ) : (
                            <Heart16Regular />
                          )}
                          {isLiked ? '取消收藏' : '收藏歌曲'}
                        </span>
                      </button>
                      <button
                        className="am-switcher-item"
                        onClick={() => {
                          setShowMoreMenu(false);
                          openPlaylistPicker(currentTrack);
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                          <AddSquareMultiple16Regular />
                          添加到歌单…
                        </span>
                      </button>
                      <button
                        className="am-switcher-item"
                        onClick={() => {
                          setShowMoreMenu(false);
                          downloadTrackToLocal(currentTrack);
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                          <ArrowDownload16Regular />
                          {currentTrack.source === 'local' ? '打开文件位置' : '下载到本地'}
                        </span>
                      </button>
                      <button
                        className="am-switcher-item"
                        onClick={() => {
                          cyclePlayMode();
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                          {playMode === 'shuffle' ? (
                            <ArrowShuffle16Regular />
                          ) : (
                            <ArrowRepeatAll16Regular />
                          )}
                          模式：
                          {playMode === 'shuffle'
                            ? '智能随机'
                            : playMode === 'single'
                            ? '单曲循环'
                            : playMode === 'loop'
                            ? '列表循环'
                            : '顺序播放'}
                        </span>
                      </button>
                      <div className="am-menu-sep" />
                      <button
                        className="am-switcher-item"
                        onClick={() => {
                          setShowMoreMenu(false);
                          setLyricCardOpen(true);
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                          <Options16Regular />
                          生成歌词卡片
                        </span>
                      </button>
                      <button
                        className="am-switcher-item"
                        onClick={() => openSwitcher('source')}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                          <Options16Regular />
                          切换音源与音质
                        </span>
                      </button>
                      <button
                        className="am-switcher-item"
                        onClick={() =>
                          navigateDetail({
                            type: 'artist',
                            id: artistList[0]?.id,
                            name: artistList[0]?.name || currentTrack.artist,
                            source: currentTrack.source,
                          })
                        }
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                          <Person16Regular />
                          查看歌手
                        </span>
                      </button>
                      {currentTrack.album && (
                        <button
                          className="am-switcher-item"
                          onClick={() =>
                            navigateDetail({
                              type: 'album',
                              id: currentTrack.albumId,
                              name: currentTrack.album,
                              artist: currentTrack.artist,
                              source: currentTrack.source,
                            })
                          }
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                            <MusicNote216Regular />
                            查看专辑
                          </span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Pure Clean Centered Transport Controls */}
                <div className="am-ref-transport">
                  <button
                    className="am-ref-icon-btn"
                    onClick={() => audioEngine.previous()}
                    title="上一曲"
                  >
                    <Previous20Filled />
                  </button>
                  <button
                    className="am-ref-play-btn"
                    onClick={() => audioEngine.togglePlay()}
                    title={isPlaying ? '暂停' : '播放'}
                  >
                    {isPlaying ? <Pause24Filled /> : <Play24Filled />}
                  </button>
                  <button
                    className="am-ref-icon-btn"
                    onClick={() => audioEngine.next()}
                    title="下一曲"
                  >
                    <Next20Filled />
                  </button>
                </div>

                <div className="am-ref-side right">
                  <button
                    className="am-ref-icon-btn"
                    onClick={() => toggleLikeTrack(currentTrack)}
                    title={isLiked ? '取消收藏' : '收藏'}
                    style={{ color: isLiked ? '#ff4d67' : undefined }}
                  >
                    {isLiked ? <Heart16Filled /> : <Heart16Regular />}
                  </button>
                  <button
                    className={`am-ref-icon-btn ${showLyricsCol ? 'active' : ''}`}
                    onClick={() => setPlayerLayout(playerLayout === 'cover' ? 'split' : 'cover')}
                    title="显示 / 隐藏歌词"
                  >
                    <TextQuote20Regular />
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Right: Expansive AMLL Word-by-Word Lyrics */}
        {showLyricsCol && (
          <div className="am-lyrics-col">
            {displayLyrics.length > 0 ? (
              <LyricPlayer
                className="am-lyrics-player"
                style={{
                  ['--amll-lp-font-size' as string]: `${
                    isFullscreen ? Math.round(lyricFontSize * 1.32) : lyricFontSize
                  }px`,
                }}
                lyricLines={displayLyrics}
                currentTime={Math.floor(currentTimeMs)}
                playing={isPlaying}
                isSeeking={isSeeking}
                alignAnchor="center"
                alignPosition={0.44}
                enableSpring={lyricEnableSpring}
                enableBlur={lyricEnableBlur}
                enableScale
                wordFadeWidth={0.5}
                onLyricLineClick={(ev) => {
                  const target = ev.line?.getLine?.()?.startTime;
                  if (typeof target === 'number') {
                    handleSeekChange(target);
                  }
                }}
              />
            ) : (
              <div className="am-lyrics-empty">
                <TextQuote20Regular style={{ width: 28, height: 28, opacity: 0.5 }} />
                <span>暂无同步歌词</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom-Right Subtle Translate / Lyric Source Button (Reference Image 4) */}
      <div className="am-bottom-right-actions">
        <button
          className={`am-corner-btn ${showTranslation ? 'active' : ''}`}
          onClick={() => setShowTranslation(!showTranslation)}
          onContextMenu={(e) => {
            e.preventDefault();
            openSwitcher('lyrics');
          }}
          title="切换译文（右键切换歌词来源）"
        >
          <Translate20Regular />
        </button>
        <button
          className="am-corner-btn"
          onClick={() => openSwitcher('lyrics')}
          title="切换歌词来源"
        >
          <TextQuote20Regular />
        </button>
      </div>

      {/* Compact Floating Bar in Lyrics-Only Mode */}
      {playerLayout === 'lyrics' && (
        <div className="am-mini-bar">
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="win-ellipsis" style={{ fontWeight: 600, fontSize: 14 }}>
              {currentTrack.title}
            </div>
            <div className="win-ellipsis" style={{ fontSize: 12, opacity: 0.72 }}>
              {currentTrack.artist}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button className="am-ref-icon-btn" onClick={() => audioEngine.previous()}>
              <Previous20Filled />
            </button>
            <button className="am-ref-play-btn" onClick={() => audioEngine.togglePlay()}>
              {isPlaying ? <Pause24Filled /> : <Play24Filled />}
            </button>
            <button className="am-ref-icon-btn" onClick={() => audioEngine.next()}>
              <Next20Filled />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
