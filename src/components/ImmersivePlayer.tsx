import React, { useEffect, useRef, useState } from 'react';
import { Switch } from '@fluentui/react-components';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  AddSquareMultiple16Regular,
  ArrowDownload16Regular,
  ArrowRepeat120Regular,
  ArrowRepeatAll20Regular,
  ArrowRepeatAllOff20Regular,
  ArrowShuffle20Regular,
  ChevronDown20Regular,
  Comment16Regular,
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
  Next20Filled,
  Options16Regular,
  Pause20Filled,
  Play20Filled,
  Previous20Filled,
  Speaker216Regular,
  SpeakerMute16Regular,
  SquareMultiple16Regular,
  Subtract16Regular,
  TextBulletListLtr20Regular,
  TextQuote16Regular,
  Translate16Regular,
} from '@fluentui/react-icons';
import {
  getFlowPalette,
  isTauri,
  neteaseApi,
  type FlowPalette,
} from '../services/api';
import { audioEngine } from '../services/audioEngine';
import {
  createFluidShaderRenderer,
  type BgEffectStyle,
  type ShaderRendererHandle,
} from '../services/fluidShader';
import { downloadTrackToLocal, toggleLikeTrack } from '../services/trackActions';
import { usePlayerStore } from '../store/playerStore';
import { formatQualityWithKhz } from '../utils/quality';
import { formatMs } from './PlayerBar';
import {
  DEFAULT_PALETTE,
  FALLBACK_NETEASE_QUALITIES,
  LX_QUALITY_META,
  hexToRgb,
  type CoverStyle,
  type LyricAnimStyle,
  type QualityOption,
  type SwitcherTab,
} from './player/playerConstants';
import {
  PlayerSettingsFlyout,
  type FlyoutTab,
  type SourceSubTab,
} from './player/PlayerSettingsFlyout';
import { WaveformSeekbar } from './player/WaveformSeekbar';
import './ImmersivePlayer.css';

import type { WaveformStyle } from '../types/music';

interface ImmersiveSeekbarProps {
  waveformSeekbarEnabled: boolean;
  waveformStyle: WaveformStyle;
  waveformPeaks: number[] | null;
  height: number;
  isPlaying: boolean;
  hasTrack: boolean;
}

const ImmersiveSeekbar: React.FC<ImmersiveSeekbarProps> = React.memo(
  ({ waveformSeekbarEnabled, waveformStyle, waveformPeaks, height, isPlaying, hasTrack }) => {
    const currentTimeMs = usePlayerStore((s) => s.currentTimeMs);
    const durationMs = usePlayerStore((s) => s.durationMs);
    const [dragMs, setDragMs] = useState<number | null>(null);
    const shownMs = dragMs !== null ? dragMs : currentTimeMs;
    const safeDur = Math.max(durationMs, 1);
    const pct = durationMs > 0 ? Math.min(100, (shownMs / durationMs) * 100) : 0;

    return (
      <div className="melo-player-progress-inline">
        <span>{formatMs(shownMs)}</span>
        {waveformSeekbarEnabled ? (
          <WaveformSeekbar
            progress={pct / 100}
            peaks={waveformPeaks}
            styleMode={waveformStyle}
            isPlaying={isPlaying}
            height={height}
            onSeek={(ratio) => audioEngine.seek(Math.round(ratio * safeDur))}
          />
        ) : (
          <input
            type="range"
            className="melo-player-slider"
            min={0}
            max={safeDur}
            value={Math.min(shownMs, safeDur)}
            style={{
              background: `linear-gradient(to right, rgba(255,255,255,0.92) 0%, rgba(255,255,255,0.92) ${pct}%, rgba(255,255,255,0.22) ${pct}%, rgba(255,255,255,0.22) 100%)`,
            }}
            onChange={(e) => setDragMs(Number(e.target.value))}
            onMouseUp={(e) => {
              const v = Number((e.target as HTMLInputElement).value);
              setDragMs(null);
              audioEngine.seek(v);
            }}
            disabled={!hasTrack}
          />
        )}
        <span>{formatMs(durationMs)}</span>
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
  const lxQuality = usePlayerStore((s) => s.lxQuality);

  const isTransitioning = usePlayerStore((s) => s.isTransitioning);
  const automixVisualRing = usePlayerStore((s) => s.automixVisualRing);
  const automixVisualBorder = usePlayerStore((s) => s.automixVisualBorder);
  const transitionMode = usePlayerStore((s) => s.transitionMode);
  const setTransitionMode = usePlayerStore((s) => s.setTransitionMode);
  const flowMixProfile = usePlayerStore((s) => s.flowMixProfile);
  const setFlowMixProfile = usePlayerStore((s) => s.setFlowMixProfile);
  const loudnessNormalization = usePlayerStore((s) => s.loudnessNormalization);
  const setLoudnessNormalization = usePlayerStore((s) => s.setLoudnessNormalization);
  const audioOutputDeviceId = usePlayerStore((s) => s.audioOutputDeviceId);
  const trackLyricOffsets = usePlayerStore((s) => s.trackLyricOffsets);
  const sleepTimerEndAt = usePlayerStore((s) => s.sleepTimerEndAt);
  const sleepTimerAfterTrack = usePlayerStore((s) => s.sleepTimerAfterTrack);
  const setSleepTimer = usePlayerStore((s) => s.setSleepTimer);
  const clearSleepTimer = usePlayerStore((s) => s.clearSleepTimer);
  const showToast = usePlayerStore((s) => s.showToast);

  const showTranslation = usePlayerStore((s) => s.showTranslation);
  const setShowTranslation = usePlayerStore((s) => s.setShowTranslation);
  const showRoman = usePlayerStore((s) => s.showRoman);
  const setShowRoman = usePlayerStore((s) => s.setShowRoman);
  const lyricFontSize = usePlayerStore((s) => s.lyricFontSize);
  const setLyricFontSize = usePlayerStore((s) => s.setLyricFontSize);
  const lyricEnableBlur = usePlayerStore((s) => s.lyricEnableBlur);
  const setLyricEnableBlur = usePlayerStore((s) => s.setLyricEnableBlur);
  const bgFlowSpeed = usePlayerStore((s) => s.bgFlowSpeed);
  const setBgFlowSpeed = usePlayerStore((s) => s.setBgFlowSpeed);
  const bgStaticMode = usePlayerStore((s) => s.bgStaticMode);
  const setBgStaticMode = usePlayerStore((s) => s.setBgStaticMode);
  const playerSpectrumEnabled = usePlayerStore((s) => s.playerSpectrumEnabled);
  const playerSpectrumStyle = usePlayerStore((s) => s.playerSpectrumStyle);
  const waveformSeekbarEnabled = usePlayerStore((s) => s.waveformSeekbarEnabled);
  const waveformStyle = usePlayerStore((s) => s.waveformStyle);
  const [waveformPeaks, setWaveformPeaks] = useState<number[] | null>(null);
  const playerLayout = usePlayerStore((s) => s.playerLayout);
  const setPlayerLayout = usePlayerStore((s) => s.setPlayerLayout);

  const [palette, setPalette] = useState<FlowPalette>(DEFAULT_PALETTE);
  const [coverStyle, setCoverStyle] = useState<CoverStyle>(() =>
    localStorage.getItem('melo_player_cover_style') === 'vinyl' ? 'vinyl' : 'card'
  );
  const [lyricAnimStyle, setLyricAnimStyle] = useState<LyricAnimStyle>(() => {
    const saved = localStorage.getItem('melo_lyric_anim_style');
    if (saved === 'bounce' || saved === 'glow' || saved === 'minimal') return saved;
    return 'smooth';
  });
  const [bgEffectStyle, setBgEffectStyle] = useState<BgEffectStyle>(() => {
    const saved = localStorage.getItem('melo_bg_effect_style');
    if (
      saved === 'soft' ||
      saved === 'fluid' ||
      saved === 'aurora' ||
      saved === 'cover' ||
      saved === 'particles' ||
      saved === 'gradient'
    ) {
      return saved;
    }
    return 'soft';
  });
  const [pinControls, setPinControls] = useState<boolean>(
    () => localStorage.getItem('melo_player_pin_controls') === '1'
  );
  const [uiIdle, setUiIdle] = useState(false);
  const uiIdleRef = useRef(false);
  const coverCardRef = useRef<HTMLDivElement | null>(null);
  const shaderRef = useRef<ShaderRendererHandle | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const [showCustomPanel, setShowCustomPanel] = useState(false);
  const [showSwitcher, setShowSwitcher] = useState(false);
  const [showVolPopover, setShowVolPopover] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [switcherTab, setSwitcherTab] = useState<SwitcherTab>('quality');
  const [loadingLyricsList, setLoadingLyricsList] = useState(false);
  const [availableQualities, setAvailableQualities] = useState<QualityOption[]>([]);
  const [loadingQualities, setLoadingQualities] = useState(false);
  const [outputDevices, setOutputDevices] = useState<
    Array<{ deviceId: string; label: string; isDefault?: boolean }>
  >([]);
  const [sleepTick, setSleepTick] = useState(0);

  useEffect(() => {
    if (!showCustomPanel) return;
    audioEngine.listAudioOutputDevices().then(setOutputDevices).catch(() => {});
  }, [showCustomPanel]);

  useEffect(() => {
    if (!sleepTimerEndAt) return;
    const id = window.setInterval(() => setSleepTick((v) => v + 1), 1000);
    return () => window.clearInterval(id);
  }, [sleepTimerEndAt]);

  const currentLyricOffsetMs = currentTrack ? trackLyricOffsets[currentTrack.id] || 0 : 0;

  // Packed primitive selector: only re-renders ImmersivePlayer when active line or interlude dots flip
  const packedLyricState = usePlayerStore((s) => {
    if (!s.lyrics.length) return 0; // (activeIdx = -1, dots = false)
    const offset = s.currentTrack ? s.trackLyricOffsets[s.currentTrack.id] || 0 : 0;
    const effMs = s.currentTimeMs - offset;
    let idx = -1;
    for (let i = 0; i < s.lyrics.length; i++) {
      if (s.lyrics[i].startTime <= effMs + 80) idx = i;
      else break;
    }
    let dots = false;
    if (idx < 0) {
      dots = s.lyrics[0].startTime - effMs > 3000;
    } else {
      const cur = s.lyrics[idx];
      const next = s.lyrics[idx + 1];
      if (cur && next) {
        const end = cur.endTime > cur.startTime ? cur.endTime : cur.startTime + 4000;
        dots = effMs > end + 800 && next.startTime - effMs > 2500;
      }
    }
    return ((idx + 1) << 1) | (dots ? 1 : 0);
  });
  const activeLineIdx = (packedLyricState >> 1) - 1;
  const showInterludeDots = (packedLyricState & 1) === 1;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const spectrumCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lyricsPaneRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<Array<HTMLDivElement | null>>([]);
  const userScrollUntilRef = useRef<number>(0);
  const idleTimerRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number>(0);
  const wordSpanRefs = useRef<Array<HTMLSpanElement | null>>([]);

  const bumpUiActive = () => {
    if (uiIdleRef.current) {
      uiIdleRef.current = false;
      setUiIdle(false);
    }
    if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
    if (
      !pinControls &&
      !showCustomPanel &&
      !showSwitcher &&
      !showVolPopover &&
      !showMoreMenu &&
      !queueDrawerOpen
    ) {
      idleTimerRef.current = window.setTimeout(() => {
        uiIdleRef.current = true;
        setUiIdle(true);
      }, 2800);
    }
  };

  useEffect(() => {
    bumpUiActive();
    return () => {
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
    };
  }, [pinControls, showCustomPanel, showSwitcher, showVolPopover, showMoreMenu, queueDrawerOpen]);

  // Mount zero-dependency WebGL Fragment Shader renderer (5 crisp 60fps effects)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = createFluidShaderRenderer(canvas);
    shaderRef.current = renderer;
    if (renderer) {
      renderer.setPalette(hexToRgb(palette.base), palette.orbs.map(hexToRgb));
      renderer.setConfig({
        mode: bgEffectStyle,
        speed: bgFlowSpeed,
        staticMode: bgStaticMode,
        playing: isPlaying,
      });
      renderer.setCoverUrl(currentTrack?.coverUrl);
    }
    return () => {
      renderer?.destroy();
      shaderRef.current = null;
    };
  }, []);

  useEffect(() => {
    shaderRef.current?.setPalette(hexToRgb(palette.base), palette.orbs.map(hexToRgb));
  }, [palette]);

  useEffect(() => {
    shaderRef.current?.setConfig({
      mode: bgEffectStyle,
      speed: bgFlowSpeed,
      staticMode: bgStaticMode,
      playing: isPlaying,
    });
  }, [bgEffectStyle, bgFlowSpeed, bgStaticMode, isPlaying]);

  useEffect(() => {
    shaderRef.current?.setCoverUrl(currentTrack?.coverUrl);
  }, [currentTrack?.coverUrl]);

  // Load real audio waveform peaks on demand when Waveform Seekbar is toggled on
  useEffect(() => {
    if (!fullPlayerOpen || !waveformSeekbarEnabled || !currentTrack?.id) {
      setWaveformPeaks(null);
      return;
    }
    let cancelled = false;
    setWaveformPeaks(null);
    const timer = window.setTimeout(() => {
      audioEngine.getCurrentWaveformPeaks(88).then((peaks) => {
        if (!cancelled && peaks) setWaveformPeaks(peaks);
      });
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [fullPlayerOpen, waveformSeekbarEnabled, currentTrack?.id]);

  // Optional low-CPU ambient audio spectrum visualizer (4 styles, off by default)
  useEffect(() => {
    if (!fullPlayerOpen || !playerSpectrumEnabled) return;
    const canvas = spectrumCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bars = 44;
    const smoothed = new Float32Array(bars);
    const freqBuf = new Uint8Array(256);
    const [ar, ag, ab] = hexToRgb(palette.accent || '#7CC4FF');
    let rafId = 0;
    let lastDraw = 0;
    let cachedGrad: CanvasGradient | null = null;

    const resize = () => {
      const dpr = Math.min(1.5, window.devicePixelRatio || 1);
      canvas.width = Math.max(320, Math.floor(window.innerWidth * dpr));
      canvas.height = Math.floor(112 * dpr);
      const grad = ctx.createLinearGradient(0, canvas.height, 0, canvas.height * 0.12);
      grad.addColorStop(0, `rgba(${ar}, ${ag}, ${ab}, 0.58)`);
      grad.addColorStop(0.65, `rgba(255, 255, 255, 0.36)`);
      grad.addColorStop(1, `rgba(255, 255, 255, 0.04)`);
      cachedGrad = grad;
    };
    resize();

    const draw = (now: number) => {
      rafId = 0;
      if (document.hidden) return;
      if (now - lastDraw < 32) {
        rafId = requestAnimationFrame(draw);
        return;
      }
      lastDraw = now;

      const hasAudio = isPlaying && audioEngine.sampleFrequencyData(freqBuf);
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const gap = w / (bars * 2 + 2);
      const barW = Math.max(3, gap * 0.62);
      const half = bars;
      const centerX = w * 0.5;

      let maxBar = 0;
      for (let i = 0; i < half; i++) {
        const binIdx = Math.min(180, Math.floor(2 + Math.pow(i / half, 1.45) * 120));
        const raw = hasAudio ? freqBuf[binIdx] / 255 : 0;
        const target = Math.pow(raw, 1.25);
        smoothed[i] = smoothed[i] * 0.78 + target * 0.22;
        if (smoothed[i] > maxBar) maxBar = smoothed[i];
      }

      if (!isPlaying && maxBar < 0.004) {
        ctx.clearRect(0, 0, w, h);
        return;
      }

      const grad = cachedGrad || `rgba(${ar}, ${ag}, ${ab}, 0.45)`;
      ctx.fillStyle = grad;

      if (playerSpectrumStyle === 'wave') {
        const pts: Array<[number, number]> = [];
        for (let i = half - 1; i >= 0; i--) {
          pts.push([centerX - (i + 0.5) * gap, h - Math.max(3, smoothed[i] * h * 0.8)]);
        }
        for (let i = 0; i < half; i++) {
          pts.push([centerX + (i + 0.5) * gap, h - Math.max(3, smoothed[i] * h * 0.8)]);
        }
        ctx.beginPath();
        ctx.moveTo(0, h);
        for (let i = 0; i < pts.length; i++) {
          const [px, py] = pts[i];
          if (i === 0) ctx.lineTo(px, py);
          else {
            const [prevX, prevY] = pts[i - 1];
            ctx.quadraticCurveTo(prevX, prevY, (prevX + px) * 0.5, (prevY + py) * 0.5);
          }
        }
        ctx.lineTo(w, h);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.45)';
        ctx.lineWidth = 2;
        ctx.stroke();
        rafId = requestAnimationFrame(draw);
        return;
      }

      for (let i = 0; i < half; i++) {
        const barH = Math.max(2, smoothed[i] * h * 0.82);
        const dx = (i + 0.5) * gap;
        if (playerSpectrumStyle === 'dots') {
          const r = Math.max(2.2, barW * 0.45);
          const cy = h - barH;
          for (const x of [centerX - dx, centerX + dx]) {
            ctx.beginPath();
            ctx.arc(x, cy, r, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = `rgba(${ar}, ${ag}, ${ab}, 0.18)`;
            ctx.fillRect(x - 1, cy + r, 2, h - cy);
            ctx.fillStyle = grad;
          }
        } else if (playerSpectrumStyle === 'mirror') {
          const cy = h * 0.55;
          const halfH = Math.max(2, barH * 0.52);
          for (const x of [centerX - dx - barW * 0.5, centerX + dx - barW * 0.5]) {
            ctx.beginPath();
            ctx.roundRect(x, cy - halfH, barW, halfH * 2, barW * 0.5);
            ctx.fill();
          }
        } else {
          const y = h - barH;
          const radius = Math.min(barW * 0.5, barH * 0.5);
          for (const x of [centerX - dx - barW * 0.5, centerX + dx - barW * 0.5]) {
            ctx.beginPath();
            ctx.roundRect(x, y, barW, barH, [radius, radius, 0, 0]);
            ctx.fill();
          }
        }
      }
      rafId = requestAnimationFrame(draw);
    };

    const onVisibility = () => {
      if (document.hidden) {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else if (!rafId) {
        rafId = requestAnimationFrame(draw);
      }
    };
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', onVisibility);
    if (!document.hidden) rafId = requestAnimationFrame(draw);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [fullPlayerOpen, playerSpectrumEnabled, playerSpectrumStyle, isPlaying, palette.accent]);

  // Sync Rust Dynamic Flow palette & window maximized state
  useEffect(() => {
    getFlowPalette().then((p) => {
      if (p) setPalette(p);
    });
    if (!isTauri()) return;
    getCurrentWindow()
      .isMaximized()
      .then(setIsMaximized)
      .catch(() => {});
    const onResize = () => {
      getCurrentWindow()
        .isMaximized()
        .then(setIsMaximized)
        .catch(() => {});
    };
    window.addEventListener('resize', onResize);
    let unlisten: (() => void) | null = null;
    listen<FlowPalette>('melo-flow-palette', (ev) => {
      if (ev.payload?.base) setPalette(ev.payload);
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      window.removeEventListener('resize', onResize);
      if (unlisten) unlisten();
    };
  }, []);

  // Fetch real available qualities
  useEffect(() => {
    let cancelled = false;
    setAvailableQualities([]);
    if (!fullPlayerOpen || !currentTrack) return;

    if (activePlaybackMeta?.activeEngine === 'netease' && currentTrack.rawId) {
      setLoadingQualities(true);
      neteaseApi
        .songQualities(currentTrack.rawId)
        .then((res) => {
          if (!cancelled) {
            setAvailableQualities(
              res.qualities?.length ? res.qualities : FALLBACK_NETEASE_QUALITIES
            );
          }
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
  }, [fullPlayerOpen, currentTrack?.id, activePlaybackMeta?.activeEngine, activePlaybackMeta?.lxSourceId, lxSources]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showSwitcher || showCustomPanel || showVolPopover || showMoreMenu) {
          setShowSwitcher(false);
          setShowCustomPanel(false);
          setShowVolPopover(false);
          setShowMoreMenu(false);
        } else if (queueDrawerOpen) {
          setQueueDrawerOpen(false);
        } else if (isFullscreen) {
          toggleFullscreen();
        } else {
          setFullPlayerOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isFullscreen, showSwitcher, showCustomPanel, showVolPopover, showMoreMenu, queueDrawerOpen]);

  const toggleFullscreen = async () => {
    const next = !isFullscreen;
    setShowMoreMenu(false);
    setShowVolPopover(false);
    setIsFullscreen(next);
    if (isTauri()) {
      try {
        await getCurrentWindow().setFullscreen(next);
      } catch {}
    } else if (next) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  };

  const handleClose = async () => {
    setShowMoreMenu(false);
    setShowVolPopover(false);
    if (isFullscreen && isTauri()) {
      try {
        await getCurrentWindow().setFullscreen(false);
      } catch {}
      setIsFullscreen(false);
    }
    setFullPlayerOpen(false);
  };



  // Smooth 60fps damped scroll when active lyric line changes (replaces choppy browser scrollIntoView)
  useEffect(() => {
    if (activeLineIdx < 0) return;
    if (Date.now() < userScrollUntilRef.current) return;
    const pane = lyricsPaneRef.current;
    const el = lineRefs.current[activeLineIdx];
    if (!pane || !el) return;

    const targetTop = Math.max(0, el.offsetTop - pane.clientHeight * 0.42 + el.clientHeight * 0.5);
    if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current);

    let lastT = performance.now();
    const tick = (now: number) => {
      if (Date.now() < userScrollUntilRef.current) return;
      const dt = Math.min(0.05, (now - lastT) / 1000);
      lastT = now;
      const diff = targetTop - pane.scrollTop;
      if (Math.abs(diff) < 0.8) {
        pane.scrollTop = targetTop;
        scrollRafRef.current = 0;
        return;
      }
      pane.scrollTop += diff * (1 - Math.exp(-dt * 9.5));
      scrollRafRef.current = requestAnimationFrame(tick);
    };
    scrollRafRef.current = requestAnimationFrame(tick);
    return () => {
      if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current);
    };
  }, [activeLineIdx]);

  // 60fps silky-smooth word-by-word animation driven directly by continuous audio clock (zero 250ms stutter)
  useEffect(() => {
    const activeLine = activeLineIdx >= 0 ? lyrics[activeLineIdx] : null;
    if (
      !activeLine ||
      !Array.isArray(activeLine.words) ||
      activeLine.words.length <= 1 ||
      !activeLine.words.some((w) => w.endTime > w.startTime)
    ) {
      return;
    }
    let rafId = 0;
    const words = activeLine.words;
    let smoothMs = audioEngine.getPreciseTimeMs() - currentLyricOffsetMs;
    let lastPerf = performance.now();

    const updateWords = (nowPerf: number) => {
      rafId = 0;
      if (document.hidden) return;
      const dtMs = Math.min(48, Math.max(0, nowPerf - lastPerf));
      lastPerf = nowPerf;
      const realMs = audioEngine.getPreciseTimeMs() - currentLyricOffsetMs;

      if (isPlaying) {
        // Advance continuously at real-time speed and gently absorb tiny audio-clock jitter
        smoothMs += dtMs;
        const drift = realMs - smoothMs;
        if (Math.abs(drift) > 120) {
          smoothMs = realMs;
        } else {
          smoothMs += drift * 0.16;
        }
      } else {
        smoothMs = realMs;
      }

      for (let i = 0; i < words.length; i++) {
        const span = wordSpanRefs.current[i];
        if (!span) continue;
        const w = words[i];
        const wDur = Math.max(40, w.endTime - w.startTime);

        if (smoothMs >= w.endTime) {
          if (span.className !== 'melo-player-word is-sung') {
            span.className = 'melo-player-word is-sung';
          }
          if (span.style.transform) span.style.transform = '';
          if (lyricAnimStyle === 'glow') {
            span.style.textShadow = '0 0 8px rgba(255, 255, 255, 0.25)';
          } else if (span.style.textShadow) {
            span.style.textShadow = '';
          }
        } else if (smoothMs >= w.startTime) {
          const p = Math.min(1, Math.max(0, (smoothMs - w.startTime) / wDur));
          const pct = p * 100;
          if (span.className !== 'melo-player-word is-current') {
            span.className = 'melo-player-word is-current';
          }
          span.style.setProperty('--w-pct', `${pct.toFixed(2)}%`);

          // Continuous bell curve arc (0 -> 1 -> 0) prevents discrete start/end snapping jitter
          const arc = Math.sin(p * Math.PI);
          if (lyricAnimStyle === 'smooth') {
            const lift = -1.8 * arc;
            span.style.transform = `translate3d(0, ${lift.toFixed(2)}px, 0)`;
            span.style.textShadow =
              wDur >= 650 && arc > 0.15
                ? `0 0 ${(14 * arc).toFixed(1)}px rgba(255, 255, 255, ${(0.48 * arc).toFixed(2)})`
                : '';
          } else if (lyricAnimStyle === 'bounce') {
            const lift = -4.2 * arc;
            const sc = 1 + 0.065 * arc;
            span.style.transform = `translate3d(0, ${lift.toFixed(2)}px, 0) scale(${sc.toFixed(4)})`;
            span.style.textShadow =
              arc > 0.2
                ? `0 0 ${(16 * arc).toFixed(1)}px rgba(255, 255, 255, ${(0.5 * arc).toFixed(2)})`
                : '';
          } else if (lyricAnimStyle === 'glow') {
            const lift = -1.2 * arc;
            span.style.transform = `translate3d(0, ${lift.toFixed(2)}px, 0)`;
            span.style.textShadow = `0 0 ${(10 + 8 * arc).toFixed(1)}px rgba(255, 255, 255, ${(0.45 + 0.3 * arc).toFixed(2)}), 0 0 ${(18 + 10 * arc).toFixed(1)}px var(--melo-flow-accent, rgba(124, 196, 255, 0.8))`;
          } else {
            if (span.style.transform) span.style.transform = '';
            if (span.style.textShadow) span.style.textShadow = '';
          }
        } else {
          if (span.className !== 'melo-player-word') {
            span.className = 'melo-player-word';
          }
          if (span.style.transform) span.style.transform = '';
          if (span.style.textShadow) span.style.textShadow = '';
        }
      }
      if (isPlaying && !document.hidden) {
        rafId = requestAnimationFrame(updateWords);
      }
    };
    const onVisibility = () => {
      if (document.hidden) {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        lastPerf = performance.now();
        smoothMs = audioEngine.getPreciseTimeMs() - currentLyricOffsetMs;
        if (!rafId) rafId = requestAnimationFrame(updateWords);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    if (!document.hidden) rafId = requestAnimationFrame(updateWords);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [activeLineIdx, lyrics, isPlaying, lyricAnimStyle, currentLyricOffsetMs]);

  if (!fullPlayerOpen) return null;

  const artistList = currentTrack
    ? currentTrack.artists && currentTrack.artists.length > 0
      ? currentTrack.artists
      : currentTrack.artist
          .split(/\s*[/、]\s*/)
          .filter(Boolean)
          .map((name) => ({ id: undefined, name }))
    : [];

  const [flyoutInitialTab, setFlyoutInitialTab] = useState<FlyoutTab>('visual');
  const [flyoutSourceSubTab, setFlyoutSourceSubTab] = useState<SourceSubTab>('quality');

  const openSwitcher = async (tab: SourceSubTab) => {
    setFlyoutInitialTab('source');
    setFlyoutSourceSubTab(tab);
    setShowCustomPanel(true);
    setShowSwitcher(false);
    setShowVolPopover(false);
    setShowMoreMenu(false);
    if (tab === 'lyrics' && lyricCandidates.length === 0) {
      setLoadingLyricsList(true);
      await audioEngine.fetchLyricCandidates().catch(() => {});
      setLoadingLyricsList(false);
    }
  };

  const closeMoreMenu = () => setShowMoreMenu(false);

  const renderMoreMenu = () => (
    <div
      className="melo-player-winui-flyout melo-player-more-menu"
      role="menu"
      aria-label="更多播放工具"
    >
      <button
        type="button"
        role="menuitem"
        className={`melo-player-more-item ${showTranslation ? 'is-active' : ''}`}
        onClick={() => {
          closeMoreMenu();
          setShowTranslation(!showTranslation);
        }}
      >
        <span className="melo-player-more-item-icon">
          <Translate16Regular />
        </span>
        <span>{showTranslation ? '隐藏歌词翻译' : '显示歌词翻译'}</span>
        {showTranslation && <span className="melo-player-more-item-state">已开启</span>}
      </button>
      <button
        type="button"
        role="menuitem"
        className="melo-player-more-item"
        onClick={() => {
          closeMoreMenu();
          openSwitcher('lyrics');
        }}
      >
        <span className="melo-player-more-item-icon">
          <TextQuote16Regular />
        </span>
        <span>切换歌词来源</span>
      </button>

      <div className="melo-player-more-divider" role="separator" />

      <button
        type="button"
        role="menuitem"
        className="melo-player-more-item"
        disabled={!currentTrack}
        onClick={() => {
          closeMoreMenu();
          if (currentTrack) openPlaylistPicker(currentTrack);
        }}
      >
        <span className="melo-player-more-item-icon">
          <AddSquareMultiple16Regular />
        </span>
        <span>添加到歌单</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="melo-player-more-item"
        disabled={!currentTrack}
        onClick={() => {
          closeMoreMenu();
          if (currentTrack) downloadTrackToLocal(currentTrack);
        }}
      >
        <span className="melo-player-more-item-icon">
          <ArrowDownload16Regular />
        </span>
        <span>{currentTrack?.source === 'local' ? '打开文件位置' : '下载到本地'}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="melo-player-more-item"
        disabled={!currentTrack}
        onClick={() => {
          closeMoreMenu();
          setLyricCardOpen(true);
        }}
      >
        <span className="melo-player-more-item-icon">
          <Image16Regular />
        </span>
        <span>生成歌词卡片</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="melo-player-more-item"
        disabled={!currentTrack}
        onClick={() => {
          closeMoreMenu();
          if (currentTrack) usePlayerStore.getState().openSongInfo(currentTrack);
        }}
      >
        <span className="melo-player-more-item-icon">
          <Comment16Regular />
        </span>
        <span>评论与歌曲百科</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="melo-player-more-item"
        disabled={!currentTrack}
        onClick={() => {
          closeMoreMenu();
          openSwitcher('info');
        }}
      >
        <span className="melo-player-more-item-icon">
          <Info16Regular />
        </span>
        <span>歌曲详细信息</span>
      </button>
    </div>
  );

  const handleCoverMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (coverStyle === 'vinyl' || !isPlaying || !coverCardRef.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = (e.clientY - rect.top) / rect.height - 0.5;
    coverCardRef.current.style.transform = `rotateX(${(-ny * 9).toFixed(2)}deg) rotateY(${(nx * 9).toFixed(2)}deg)`;
  };

  const handleCoverLeave = () => {
    if (coverCardRef.current) {
      coverCardRef.current.style.transform = '';
    }
  };

  const playModeTitle =
    playMode === 'shuffle'
      ? '智能随机'
      : playMode === 'single'
      ? '单曲循环'
      : playMode === 'loop'
      ? '列表循环'
      : '顺序播放';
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

  const qualityPillText = formatQualityWithKhz(activePlaybackMeta, currentTrack);
  const useFullscreenUnderCover = isFullscreen && playerLayout !== 'lyrics';

  const rootStyle = {
    '--melo-flow-base': palette.base,
    '--melo-flow-accent': palette.accent,
  } as React.CSSProperties;

  return (
    <div
      className={`melo-player-overlay ${uiIdle ? 'ui-idle' : ''} ${isFullscreen ? 'is-fullscreen' : ''}`}
      style={rootStyle}
      onMouseMove={bumpUiActive}
      onClick={bumpUiActive}
      onContextMenu={(e) => {
        e.preventDefault();
        if (currentTrack) {
          openContextMenu(e.clientX, e.clientY, currentTrack);
        }
      }}
    >
      {/* 60fps Hardware-Upscaled 96x64 Fluid Canvas */}
      <canvas ref={canvasRef} className="melo-player-flow-canvas" />
      <div className="melo-player-flow-vignette" />
      {playerSpectrumEnabled && (
        <canvas ref={spectrumCanvasRef} className="melo-player-spectrum-canvas" />
      )}
      {isTransitioning && automixVisualRing && <div className="melo-player-automix-ring" />}

      {/* Auto-Hiding Draggable WinUI 3 Top Bar (Icon-only clean controls) */}
      <header className="melo-player-topbar" data-tauri-drag-region>
        <button
          className="melo-player-fluent-btn icon-only"
          onClick={handleClose}
          title="收起播放页 (Esc)"
          aria-label="收起播放页"
        >
          <ChevronDown20Regular />
        </button>

        <div className="melo-player-topbar-right">
          <button
            className={`melo-player-fluent-btn icon-only ${showCustomPanel ? 'active' : ''}`}
            onClick={() => {
              if (!showCustomPanel) {
                setFlyoutInitialTab('visual');
              }
              setShowCustomPanel((v) => !v);
              setShowSwitcher(false);
              setShowVolPopover(false);
              setShowMoreMenu(false);
            }}
            title="播放设置"
            aria-label="播放设置"
          >
            <Options16Regular />
          </button>
          <button
            className="melo-player-fluent-btn icon-only"
            onClick={toggleFullscreen}
            title={isFullscreen ? '退出全屏' : '全屏'}
            aria-label={isFullscreen ? '退出全屏' : '全屏'}
          >
            {isFullscreen ? <FullScreenMinimize16Regular /> : <FullScreenMaximize16Regular />}
          </button>

          {isTauri() && !isFullscreen && (
            <div className="melo-player-win-controls">
              <button
                className="melo-player-win-btn"
                title="最小化"
                aria-label="最小化"
                onClick={() => getCurrentWindow().minimize().catch(() => {})}
              >
                <Subtract16Regular />
              </button>
              <button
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

      {/* Main Stage (Clean Cover + 60fps Lyrics) */}
      <div
        className={`melo-player-body ${
          playerLayout === 'cover'
            ? 'layout-cover'
            : playerLayout === 'lyrics'
            ? 'layout-centered'
            : ''
        }`}
      >
        {playerLayout !== 'lyrics' && (
          <section className="melo-player-cover-col">
            <div
              className="melo-player-cover-stage"
              onMouseMove={handleCoverMove}
              onMouseLeave={handleCoverLeave}
              onClick={() => audioEngine.togglePlay()}
              title={isPlaying ? '点击暂停' : '点击播放'}
              style={{ cursor: 'pointer' }}
            >
              <div
                ref={coverCardRef}
                className={`melo-player-cover-card ${coverStyle === 'vinyl' ? 'style-vinyl' : ''} ${
                  !isPlaying ? 'is-paused' : ''
                } ${isTransitioning && automixVisualBorder ? 'is-mixing-border' : ''}`}
              >
                {currentTrack?.coverUrl ? (
                  <img src={currentTrack.coverUrl} alt={currentTrack.title} />
                ) : (
                  <div className="melo-player-cover-fallback">
                    <MusicNote224Regular style={{ fontSize: 64 }} />
                  </div>
                )}
                {coverStyle === 'vinyl' && <div className="melo-player-cover-vinyl-hole" />}
              </div>
            </div>

            {useFullscreenUnderCover && (
              <div className="melo-player-fs-controls" onMouseEnter={bumpUiActive}>
                <div className="melo-player-fs-meta">
                  <div className="melo-player-fs-meta-text">
                    <div className="melo-player-fs-title-row">
                      <span className="melo-player-fs-title">
                        {currentTrack ? currentTrack.title : '未在播放'}
                      </span>
                      {qualityPillText && (
                        <button
                          className={`melo-player-quality-pill tier-${activePlaybackMeta?.badgeTier || 'std'}`}
                          onClick={() => openSwitcher('quality')}
                          title="点击切换音质、音源、歌词或查看详情"
                        >
                          {qualityPillText}
                        </button>
                      )}
                    </div>
                    <div className="melo-player-fs-artist">
                      {artistList.length > 0
                        ? artistList.map((ar, i) => (
                            <React.Fragment key={`fs_${ar.name}_${i}`}>
                              {i > 0 && ' / '}
                              <span
                                className="melo-player-artist-link"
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
                            className="melo-player-artist-link"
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
                  <button
                    className="melo-player-ctrl-btn"
                    onClick={() => currentTrack && toggleLikeTrack(currentTrack)}
                    onContextMenu={(e) => {
                      if (!currentTrack) return;
                      e.preventDefault();
                      e.stopPropagation();
                      openPlaylistPicker(currentTrack);
                    }}
                    disabled={!currentTrack}
                    title={isLiked ? '取消喜欢（右键选歌单）' : '喜欢（右键选歌单）'}
                    style={{ color: isLiked ? '#ff4d5e' : 'rgba(255,255,255,0.84)' }}
                  >
                    {isLiked ? <Heart20Filled /> : <Heart20Regular />}
                  </button>
                </div>

                <ImmersiveSeekbar
                  waveformSeekbarEnabled={waveformSeekbarEnabled}
                  waveformStyle={waveformStyle}
                  waveformPeaks={waveformPeaks}
                  height={26}
                  isPlaying={isPlaying}
                  hasTrack={Boolean(currentTrack)}
                />

                <div className="melo-player-fs-transport">
                  <button
                    className={`melo-player-ctrl-btn ${playMode !== 'sequence' ? 'active' : ''}`}
                    onClick={cyclePlayMode}
                    title={playModeTitle}
                  >
                    {playModeIcon}
                  </button>
                  <button
                    className="melo-player-ctrl-btn"
                    onClick={() => audioEngine.previous()}
                    disabled={!currentTrack}
                    title="上一首"
                  >
                    <Previous20Filled />
                  </button>
                  <button
                    className="melo-player-play-btn"
                    style={{ width: 44, height: 44 }}
                    onClick={() => audioEngine.togglePlay()}
                    disabled={!currentTrack}
                    title={isPlaying ? '暂停' : '播放'}
                  >
                    {isPlaying ? <Pause20Filled /> : <Play20Filled />}
                  </button>
                  <button
                    className="melo-player-ctrl-btn"
                    onClick={() => audioEngine.next()}
                    disabled={!currentTrack}
                    title="下一首"
                  >
                    <Next20Filled />
                  </button>
                  <button
                    className={`melo-player-ctrl-btn ${showVolPopover ? 'active' : ''}`}
                    onClick={() => {
                      setShowVolPopover((v) => !v);
                      setShowSwitcher(false);
                      setShowCustomPanel(false);
                      setShowMoreMenu(false);
                    }}
                    title="音量"
                  >
                    {muted || volume === 0 ? <SpeakerMute16Regular /> : <Speaker216Regular />}
                  </button>
                </div>

                <div className="melo-player-fs-tools">
                  <button
                    className={`melo-player-ctrl-btn ${queueDrawerOpen ? 'active' : ''}`}
                    onClick={() => {
                      setQueueDrawerOpen(!queueDrawerOpen);
                      setShowMoreMenu(false);
                      setShowVolPopover(false);
                    }}
                    title={`播放列表 (${queueLength})`}
                    aria-label={`播放列表 (${queueLength})`}
                    aria-expanded={queueDrawerOpen}
                  >
                    <TextBulletListLtr20Regular />
                  </button>
                  <button
                    className={`melo-player-ctrl-btn ${showMoreMenu ? 'active' : ''}`}
                    onClick={() => {
                      setShowMoreMenu((v) => !v);
                      setShowVolPopover(false);
                      setShowSwitcher(false);
                      setShowCustomPanel(false);
                    }}
                    title="更多播放工具"
                    aria-label="更多播放工具"
                    aria-haspopup="menu"
                    aria-expanded={showMoreMenu}
                  >
                    <MoreHorizontal20Regular />
                  </button>
                </div>

                {showMoreMenu && renderMoreMenu()}

                {showVolPopover && (
                  <div
                    className="melo-player-winui-flyout melo-player-vol-popover"
                    style={{ right: 0, bottom: 96, width: 184, padding: '8px 14px 8px 10px' }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <button
                        className="melo-player-ctrl-btn"
                        onClick={() => audioEngine.toggleMute()}
                        style={{ width: 28, height: 28 }}
                      >
                        {muted || volume === 0 ? <SpeakerMute16Regular /> : <Speaker216Regular />}
                      </button>
                      <input
                        type="range"
                        className="melo-player-slider"
                        min={0}
                        max={1}
                        step={0.01}
                        value={muted ? 0 : volume}
                        style={{
                          background: `linear-gradient(to right, rgba(255,255,255,0.92) 0%, rgba(255,255,255,0.92) ${
                            (muted ? 0 : volume) * 100
                          }%, rgba(255,255,255,0.22) ${(muted ? 0 : volume) * 100}%, rgba(255,255,255,0.22) 100%)`,
                        }}
                        onChange={(e) => audioEngine.setVolume(Number(e.target.value))}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {playerLayout !== 'cover' && (
          <section
            ref={lyricsPaneRef}
            className={`melo-player-lyrics-pane anim-${lyricAnimStyle}`}
            onWheel={() => {
              userScrollUntilRef.current = Date.now() + 3500;
            }}
          >
            {lyrics.length === 0 ? (
              <div className="melo-player-lyrics-empty">
                {lyricsLoading ? (
                  <span style={{ opacity: 0.72 }}>正在匹配歌词…</span>
                ) : (
                  <>
                    <span>暂无歌词</span>
                    <button className="melo-player-fluent-btn" onClick={() => openSwitcher('lyrics')}>
                      搜索其他歌词源
                    </button>
                  </>
                )}
              </div>
            ) : (
              <>
                {showInterludeDots && activeLineIdx < 0 && (
                  <div className="melo-player-gap-dots">
                    <span className="melo-player-gap-dot" />
                    <span className="melo-player-gap-dot" />
                    <span className="melo-player-gap-dot" />
                  </div>
                )}

                {lyrics.map((line, idx) => {
                  const isActive = idx === activeLineIdx;
                  const dist = activeLineIdx >= 0 ? Math.abs(idx - activeLineIdx) : 2;
                  const opacity = isActive ? 1 : Math.max(0.24, 0.66 - dist * 0.1);
                  const depthBlur =
                    lyricEnableBlur && !isActive && dist <= 7
                      ? Math.min(3.8, dist * 0.88)
                      : lyricEnableBlur && !isActive
                      ? 3.8
                      : 0;
                  const hasWords =
                    Array.isArray(line.words) &&
                    line.words.length > 1 &&
                    line.words.some((w) => w.endTime > w.startTime);

                  return (
                    <React.Fragment key={`${line.startTime}_${idx}`}>
                      <div
                        ref={(el) => {
                          lineRefs.current[idx] = el;
                        }}
                        className={`melo-player-lyric-line ${isActive ? 'is-active' : ''} ${
                          line.isBG ? 'is-bg' : ''
                        }`}
                        style={{
                          fontSize: `${lyricFontSize}px`,
                          opacity,
                          filter: depthBlur > 0 ? `blur(${depthBlur.toFixed(2)}px)` : undefined,
                        }}
                        onClick={() => {
                          userScrollUntilRef.current = 0;
                          audioEngine.seek(line.startTime);
                        }}
                      >
                        <div className="melo-player-lyric-main">
                          {isActive && hasWords ? (
                            line.words.map((w, wi) => (
                              <span
                                key={wi}
                                ref={(el) => {
                                  wordSpanRefs.current[wi] = el;
                                }}
                                className="melo-player-word"
                              >
                                {w.word}
                              </span>
                            ))
                          ) : (
                            line.words.map((w) => w.word).join('')
                          )}
                        </div>

                        {showRoman && line.romanLyric && (
                          <div className="melo-player-lyric-sub" style={{ opacity: 0.78 }}>
                            {line.romanLyric}
                          </div>
                        )}
                        {showTranslation && line.translatedLyric && (
                          <div className="melo-player-lyric-sub">{line.translatedLyric}</div>
                        )}
                      </div>

                      {showInterludeDots && idx === activeLineIdx && (
                        <div className="melo-player-gap-dots">
                          <span className="melo-player-gap-dot" />
                          <span className="melo-player-gap-dot" />
                          <span className="melo-player-gap-dot" />
                        </div>
                      )}
                    </React.Fragment>
                  );
                })}
              </>
            )}
          </section>
        )}
      </div>

      {/* Floating Bottom Control Bar (hidden in fullscreen split/cover when controls sit under cover) */}
      {!useFullscreenUnderCover && (
      <div className="melo-player-floating-dock-wrap" onMouseEnter={bumpUiActive}>
        <div className="melo-player-floating-dock">
          <div className="melo-player-dock-top-row">
            <div className="melo-player-dock-meta">
              <div className="melo-player-dock-title-row">
                <span className="melo-player-dock-title">
                  {currentTrack ? currentTrack.title : '未在播放'}
                </span>
                {qualityPillText && (
                  <button
                    className={`melo-player-quality-pill tier-${activePlaybackMeta?.badgeTier || 'std'}`}
                    onClick={() => openSwitcher('quality')}
                    title="点击切换音质、音源、歌词或查看详情"
                  >
                    {qualityPillText}
                  </button>
                )}
              </div>
              <div className="melo-player-dock-artist">
                {artistList.length > 0
                  ? artistList.map((ar, i) => (
                      <React.Fragment key={`${ar.name}_${i}`}>
                        {i > 0 && ' / '}
                        <span
                          className="melo-player-artist-link"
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
                      className="melo-player-artist-link"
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

            <div className="melo-player-dock-controls">
              <button
                className="melo-player-ctrl-btn"
                onClick={() => currentTrack && toggleLikeTrack(currentTrack)}
                onContextMenu={(e) => {
                  if (!currentTrack) return;
                  e.preventDefault();
                  e.stopPropagation();
                  openPlaylistPicker(currentTrack);
                }}
                disabled={!currentTrack}
                title={isLiked ? '取消喜欢（右键选歌单）' : '喜欢（右键选歌单）'}
                style={{ color: isLiked ? '#ff4d5e' : 'rgba(255,255,255,0.82)' }}
              >
                {isLiked ? <Heart20Filled /> : <Heart20Regular />}
              </button>
              <button
                className="melo-player-ctrl-btn"
                onClick={() => audioEngine.previous()}
                disabled={!currentTrack}
                title="上一首"
              >
                <Previous20Filled />
              </button>
              <button
                className="melo-player-play-btn"
                onClick={() => audioEngine.togglePlay()}
                disabled={!currentTrack}
                title={isPlaying ? '暂停' : '播放'}
              >
                {isPlaying ? <Pause20Filled /> : <Play20Filled />}
              </button>
              <button
                className="melo-player-ctrl-btn"
                onClick={() => audioEngine.next()}
                disabled={!currentTrack}
                title="下一首"
              >
                <Next20Filled />
              </button>
              <button
                className={`melo-player-ctrl-btn ${playMode !== 'sequence' ? 'active' : ''}`}
                onClick={cyclePlayMode}
                title={playModeTitle}
              >
                {playModeIcon}
              </button>
            </div>

            <div className="melo-player-dock-tools">
              <button
                className={`melo-player-ctrl-btn ${queueDrawerOpen ? 'active' : ''}`}
                onClick={() => {
                  setQueueDrawerOpen(!queueDrawerOpen);
                  setShowMoreMenu(false);
                  setShowVolPopover(false);
                }}
                title={`播放列表 (${queueLength})`}
                aria-label={`播放列表 (${queueLength})`}
                aria-expanded={queueDrawerOpen}
              >
                <TextBulletListLtr20Regular />
              </button>
              <button
                className={`melo-player-ctrl-btn ${showVolPopover ? 'active' : ''}`}
                onClick={() => {
                  setShowVolPopover((v) => !v);
                  setShowSwitcher(false);
                  setShowCustomPanel(false);
                  setShowMoreMenu(false);
                }}
                title="音量"
              >
                {muted || volume === 0 ? <SpeakerMute16Regular /> : <Speaker216Regular />}
              </button>
              <button
                className={`melo-player-ctrl-btn ${showMoreMenu ? 'active' : ''}`}
                onClick={() => {
                  setShowMoreMenu((v) => !v);
                  setShowVolPopover(false);
                  setShowSwitcher(false);
                  setShowCustomPanel(false);
                }}
                title="更多播放工具"
                aria-label="更多播放工具"
                aria-haspopup="menu"
                aria-expanded={showMoreMenu}
              >
                <MoreHorizontal20Regular />
              </button>
              {showMoreMenu && renderMoreMenu()}
            </div>
          </div>

          <ImmersiveSeekbar
            waveformSeekbarEnabled={waveformSeekbarEnabled}
            waveformStyle={waveformStyle}
            waveformPeaks={waveformPeaks}
            height={24}
            isPlaying={isPlaying}
            hasTrack={Boolean(currentTrack)}
          />

          {showVolPopover && (
            <div
              className="melo-player-winui-flyout melo-player-vol-popover"
              style={{ right: 14, bottom: 96, width: 196 }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <button
                  className="melo-player-ctrl-btn"
                  onClick={() => audioEngine.toggleMute()}
                  style={{ width: 26, height: 26, flexShrink: 0 }}
                  title={muted ? '取消静音' : '静音'}
                >
                  {muted || volume === 0 ? <SpeakerMute16Regular /> : <Speaker216Regular />}
                </button>
                <input
                  type="range"
                  className="melo-player-slider"
                  min={0}
                  max={1}
                  step={0.01}
                  value={muted ? 0 : volume}
                  style={{
                    background: `linear-gradient(to right, rgba(255,255,255,0.92) 0%, rgba(255,255,255,0.92) ${
                      (muted ? 0 : volume) * 100
                    }%, rgba(255,255,255,0.22) ${(muted ? 0 : volume) * 100}%, rgba(255,255,255,0.22) 100%)`,
                  }}
                  onChange={(e) => audioEngine.setVolume(Number(e.target.value))}
                />
              </div>
            </div>
          )}
        </div>
      </div>
      )}

      {/* WinUI 3 / Fluent 2 Unified Playback, Source, Details & Appearance Settings Flyout */}
      {showCustomPanel && (
        <PlayerSettingsFlyout
          onClose={() => setShowCustomPanel(false)}
          initialTab={flyoutInitialTab}
          initialSourceSubTab={flyoutSourceSubTab}
          loadingQualities={loadingQualities}
          availableQualities={availableQualities}
          loadingLyricsList={loadingLyricsList}
          onRefreshLyricsList={async () => {
            setLoadingLyricsList(true);
            await audioEngine.fetchLyricCandidates().catch(() => {});
            setLoadingLyricsList(false);
          }}
          outputDevices={outputDevices}
          sleepTick={sleepTick}
          currentLyricOffsetMs={currentLyricOffsetMs}
          coverStyle={coverStyle}
          setCoverStyle={setCoverStyle}
          bgEffectStyle={bgEffectStyle}
          setBgEffectStyle={setBgEffectStyle}
          lyricAnimStyle={lyricAnimStyle}
          setLyricAnimStyle={setLyricAnimStyle}
          pinControls={pinControls}
          setPinControls={setPinControls}
        />
      )}
    </div>
  );
};
