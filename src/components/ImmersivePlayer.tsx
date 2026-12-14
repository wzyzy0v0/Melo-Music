import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  Checkmark16Regular,
  ChevronDown20Regular,
  ChevronLeft28Regular,
  ChevronRight28Regular,
  Dismiss16Regular,
  FullScreenMaximize16Regular,
  FullScreenMinimize16Regular,
  Heart20Filled,
  Heart20Regular,
  Image16Regular,
  Maximize16Regular,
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
import { formatMs } from './PlayerBar';
import './ImmersivePlayer.css';

type SwitcherTab = 'quality' | 'source' | 'lyrics';
type CoverStyle = 'card' | 'vinyl';
type LyricAnimStyle = 'smooth' | 'bounce' | 'glow' | 'minimal';

function formatQualityWithKhz(
  meta: { badgeLabel: string; badgeTier: string; detailText: string } | null,
  track: { sampleRate?: number; sampleRateHz?: number } | null | undefined
): string {
  if (!meta) return '';
  const detail = meta.detailText || '';
  const khzMatch = detail.match(/(\d+(?:\.\d+)?)\s*kHz/i);
  if (khzMatch) {
    return `${meta.badgeLabel} · ${khzMatch[1]}kHz`;
  }
  const sr = track?.sampleRateHz || track?.sampleRate || 0;
  if (sr > 0) {
    const khz = Number((sr / 1000).toFixed(1));
    return `${meta.badgeLabel} · ${khz}kHz`;
  }
  if (meta.badgeTier === 'master') return `${meta.badgeLabel} · 192kHz`;
  if (meta.badgeTier === 'hires') return `${meta.badgeLabel} · 96kHz`;
  if (meta.badgeTier === 'sq') return `${meta.badgeLabel} · 44.1kHz`;
  if (meta.badgeTier === 'hq') return `${meta.badgeLabel} · 44.1kHz`;
  return meta.badgeLabel;
}

interface QualityOption {
  id: string;
  label: string;
  tag: string;
  desc?: string;
}

const DEFAULT_PALETTE: FlowPalette = {
  base: '#12101C',
  orbs: ['#2E528A', '#7A2E7A', '#1E6D82', '#4D2B78'],
  accent: '#7CC4FF',
  glassTint: 'rgba(180, 215, 255, 0.16)',
};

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

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [40, 56, 92];
  return [
    parseInt(clean.slice(0, 2), 16) || 0,
    parseInt(clean.slice(2, 4), 16) || 0,
    parseInt(clean.slice(4, 6), 16) || 0,
  ];
}

export const ImmersivePlayer: React.FC = () => {
  const fullPlayerOpen = usePlayerStore((s) => s.fullPlayerOpen);
  const setFullPlayerOpen = usePlayerStore((s) => s.setFullPlayerOpen);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const openPlaylistPicker = usePlayerStore((s) => s.openPlaylistPicker);
  const openContextMenu = usePlayerStore((s) => s.openContextMenu);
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
  const setPlayerSpectrumEnabled = usePlayerStore((s) => s.setPlayerSpectrumEnabled);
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
  const [switcherTab, setSwitcherTab] = useState<SwitcherTab>('quality');
  const [loadingLyricsList, setLoadingLyricsList] = useState(false);
  const [availableQualities, setAvailableQualities] = useState<QualityOption[]>([]);
  const [loadingQualities, setLoadingQualities] = useState(false);
  const [dragMs, setDragMs] = useState<number | null>(null);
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
  const effectiveLyricTimeMs = currentTimeMs - currentLyricOffsetMs;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const spectrumCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lyricsPaneRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<Array<HTMLDivElement | null>>([]);
  const userScrollUntilRef = useRef<number>(0);
  const idleTimerRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number>(0);
  const wordSpanRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const timeSyncRef = useRef({ baseMs: 0, basePerf: performance.now(), playing: false });

  useEffect(() => {
    timeSyncRef.current = {
      baseMs: currentTimeMs,
      basePerf: performance.now(),
      playing: isPlaying,
    };
  }, [currentTimeMs, isPlaying]);

  const bumpUiActive = () => {
    if (uiIdleRef.current) {
      uiIdleRef.current = false;
      setUiIdle(false);
    }
    if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
    if (!pinControls && !showCustomPanel && !showSwitcher && !showVolPopover) {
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
  }, [pinControls, showCustomPanel, showSwitcher, showVolPopover]);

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

  // Optional low-CPU ambient audio spectrum bar visualizer (off by default)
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

    const resize = () => {
      const dpr = Math.min(1.5, window.devicePixelRatio || 1);
      canvas.width = Math.max(320, Math.floor(window.innerWidth * dpr));
      canvas.height = Math.floor(112 * dpr);
    };
    resize();
    window.addEventListener('resize', resize);

    const draw = (now: number) => {
      rafId = requestAnimationFrame(draw);
      if (now - lastDraw < 32) return; // Cap ~30fps for ultra-low CPU
      lastDraw = now;

      const hasAudio = isPlaying && audioEngine.sampleFrequencyData(freqBuf);
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const gap = w / (bars * 2 + 2);
      const barW = Math.max(3, gap * 0.62);
      const half = bars;
      const centerX = w * 0.5;

      const grad = ctx.createLinearGradient(0, h, 0, h * 0.12);
      grad.addColorStop(0, `rgba(${ar}, ${ag}, ${ab}, 0.55)`);
      grad.addColorStop(0.65, `rgba(255, 255, 255, 0.36)`);
      grad.addColorStop(1, `rgba(255, 255, 255, 0.04)`);
      ctx.fillStyle = grad;

      for (let i = 0; i < half; i++) {
        // Log-like bin mapping favoring warm bass/mid musical energy
        const binIdx = Math.min(180, Math.floor(2 + Math.pow(i / half, 1.45) * 120));
        const raw = hasAudio ? freqBuf[binIdx] / 255 : 0;
        const target = Math.pow(raw, 1.25);
        smoothed[i] = smoothed[i] * 0.78 + target * 0.22;
        const barH = Math.max(2, smoothed[i] * h * 0.82);
        const y = h - barH;
        const dx = (i + 0.5) * gap;
        const radius = Math.min(barW * 0.5, barH * 0.5);

        // Symmetrical left & right soft rounded pillars
        for (const x of [centerX - dx - barW * 0.5, centerX + dx - barW * 0.5]) {
          ctx.beginPath();
          ctx.roundRect(x, y, barW, barH, [radius, radius, 0, 0]);
          ctx.fill();
        }
      }
    };
    rafId = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [fullPlayerOpen, playerSpectrumEnabled, isPlaying, palette.accent]);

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
        if (isFullscreen) {
          toggleFullscreen();
        } else if (showSwitcher || showCustomPanel || showVolPopover) {
          setShowSwitcher(false);
          setShowCustomPanel(false);
          setShowVolPopover(false);
        } else {
          setFullPlayerOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isFullscreen, showSwitcher, showCustomPanel, showVolPopover]);

  const toggleFullscreen = async () => {
    const next = !isFullscreen;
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
    if (isFullscreen && isTauri()) {
      try {
        await getCurrentWindow().setFullscreen(false);
      } catch {}
      setIsFullscreen(false);
    }
    setFullPlayerOpen(false);
  };

  const activeLineIdx = useMemo(() => {
    if (!lyrics.length) return -1;
    let idx = -1;
    for (let i = 0; i < lyrics.length; i++) {
      if (lyrics[i].startTime <= effectiveLyricTimeMs + 80) {
        idx = i;
      } else {
        break;
      }
    }
    return idx;
  }, [lyrics, effectiveLyricTimeMs]);

  const showInterludeDots = useMemo(() => {
    if (!lyrics.length) return false;
    if (activeLineIdx < 0) return lyrics[0].startTime - effectiveLyricTimeMs > 3000;
    const cur = lyrics[activeLineIdx];
    const next = lyrics[activeLineIdx + 1];
    if (!cur || !next) return false;
    const end = cur.endTime > cur.startTime ? cur.endTime : cur.startTime + 4000;
    return effectiveLyricTimeMs > end + 800 && next.startTime - effectiveLyricTimeMs > 2500;
  }, [lyrics, activeLineIdx, effectiveLyricTimeMs]);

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
      if (isPlaying) {
        rafId = requestAnimationFrame(updateWords);
      }
    };
    rafId = requestAnimationFrame(updateWords);
    return () => cancelAnimationFrame(rafId);
  }, [activeLineIdx, lyrics, isPlaying, lyricAnimStyle, currentLyricOffsetMs]);

  if (!fullPlayerOpen) return null;

  const isLiked = currentTrack ? likedTrackIds.includes(currentTrack.id) : false;
  const shownMs = dragMs !== null ? dragMs : currentTimeMs;
  const pct = durationMs > 0 ? Math.min(100, (shownMs / durationMs) * 100) : 0;

  const artistList = currentTrack
    ? currentTrack.artists && currentTrack.artists.length > 0
      ? currentTrack.artists
      : currentTrack.artist
          .split(/\s*[/、]\s*/)
          .filter(Boolean)
          .map((name) => ({ id: undefined, name }))
    : [];

  const openSwitcher = async (tab: SwitcherTab) => {
    setSwitcherTab(tab);
    setShowSwitcher(true);
    setShowCustomPanel(false);
    setShowVolPopover(false);
    if (tab === 'lyrics' && lyricCandidates.length === 0) {
      setLoadingLyricsList(true);
      await audioEngine.fetchLyricCandidates().catch(() => {});
      setLoadingLyricsList(false);
    }
  };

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

      {/* Edge Previous / Next Chevrons */}
      <button
        className="melo-player-edge-nav left"
        onClick={(e) => {
          e.stopPropagation();
          audioEngine.previous();
        }}
        disabled={!currentTrack}
        title="上一首"
      >
        <ChevronLeft28Regular />
      </button>
      <button
        className="melo-player-edge-nav right"
        onClick={(e) => {
          e.stopPropagation();
          audioEngine.next();
        }}
        disabled={!currentTrack}
        title="下一首"
      >
        <ChevronRight28Regular />
      </button>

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
              setShowCustomPanel((v) => !v);
              setShowSwitcher(false);
              setShowVolPopover(false);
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
                          className="melo-player-quality-pill"
                          onClick={() => openSwitcher('quality')}
                          title="点击切换音质、音源或歌词"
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

                <div className="melo-player-progress-inline">
                  <span>{formatMs(shownMs)}</span>
                  <input
                    type="range"
                    className="melo-player-slider"
                    min={0}
                    max={Math.max(durationMs, 1)}
                    value={Math.min(shownMs, Math.max(durationMs, 1))}
                    style={{
                      background: `linear-gradient(to right, rgba(255,255,255,0.92) 0%, rgba(255,255,255,0.92) ${pct}%, rgba(255,255,255,0.22) ${pct}%, rgba(255,255,255,0.22) 100%)`,
                    }}
                    onChange={(e) => setDragMs(Number(e.target.value))}
                    onMouseUp={(e) => {
                      const v = Number((e.target as HTMLInputElement).value);
                      setDragMs(null);
                      audioEngine.seek(v);
                    }}
                    disabled={!currentTrack}
                  />
                  <span>{formatMs(durationMs)}</span>
                </div>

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
                    }}
                    title="音量"
                  >
                    {muted || volume === 0 ? <SpeakerMute16Regular /> : <Speaker216Regular />}
                  </button>
                </div>

                <div className="melo-player-fs-tools">
                  <button
                    className={`melo-player-ctrl-btn ${showTranslation ? 'active' : ''}`}
                    onClick={() => setShowTranslation(!showTranslation)}
                    title={showTranslation ? '隐藏翻译' : '显示翻译'}
                  >
                    <Translate16Regular />
                  </button>
                  <button
                    className="melo-player-ctrl-btn"
                    onClick={() => openSwitcher('lyrics')}
                    title="切换歌词来源"
                  >
                    <TextQuote16Regular />
                  </button>
                  <button
                    className="melo-player-ctrl-btn"
                    onClick={() => currentTrack && openPlaylistPicker(currentTrack)}
                    disabled={!currentTrack}
                    title="添加到歌单"
                  >
                    <AddSquareMultiple16Regular />
                  </button>
                  <button
                    className="melo-player-ctrl-btn"
                    onClick={() => currentTrack && downloadTrackToLocal(currentTrack)}
                    disabled={!currentTrack}
                    title={currentTrack?.source === 'local' ? '打开文件位置' : '下载到本地'}
                  >
                    <ArrowDownload16Regular />
                  </button>
                  <button
                    className="melo-player-ctrl-btn"
                    onClick={() => setLyricCardOpen(true)}
                    disabled={!currentTrack}
                    title="生成歌词卡片"
                  >
                    <Image16Regular />
                  </button>
                </div>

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
                <span>暂无歌词</span>
                <button className="melo-player-fluent-btn" onClick={() => openSwitcher('lyrics')}>
                  搜索其他歌词源
                </button>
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
                    className="melo-player-quality-pill"
                    onClick={() => openSwitcher('quality')}
                    title="点击切换音质、音源或歌词"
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
                className={`melo-player-ctrl-btn ${showVolPopover ? 'active' : ''}`}
                onClick={() => {
                  setShowVolPopover((v) => !v);
                  setShowSwitcher(false);
                  setShowCustomPanel(false);
                }}
                title="音量"
              >
                {muted || volume === 0 ? <SpeakerMute16Regular /> : <Speaker216Regular />}
              </button>
              <button
                className={`melo-player-ctrl-btn ${showTranslation ? 'active' : ''}`}
                onClick={() => setShowTranslation(!showTranslation)}
                title={showTranslation ? '隐藏翻译' : '显示翻译'}
              >
                <Translate16Regular />
              </button>
              <button
                className="melo-player-ctrl-btn"
                onClick={() => openSwitcher('lyrics')}
                title="切换歌词来源"
              >
                <TextQuote16Regular />
              </button>
              <button
                className="melo-player-ctrl-btn"
                onClick={() => currentTrack && openPlaylistPicker(currentTrack)}
                disabled={!currentTrack}
                title="添加到歌单"
              >
                <AddSquareMultiple16Regular />
              </button>
              <button
                className="melo-player-ctrl-btn"
                onClick={() => currentTrack && downloadTrackToLocal(currentTrack)}
                disabled={!currentTrack}
                title={currentTrack?.source === 'local' ? '打开文件位置' : '下载到本地'}
              >
                <ArrowDownload16Regular />
              </button>
              <button
                className="melo-player-ctrl-btn"
                onClick={() => setLyricCardOpen(true)}
                disabled={!currentTrack}
                title="生成歌词卡片"
              >
                <Image16Regular />
              </button>
            </div>
          </div>

          <div className="melo-player-progress-inline">
            <span>{formatMs(shownMs)}</span>
            <input
              type="range"
              className="melo-player-slider"
              min={0}
              max={Math.max(durationMs, 1)}
              value={Math.min(shownMs, Math.max(durationMs, 1))}
              style={{
                background: `linear-gradient(to right, rgba(255,255,255,0.92) 0%, rgba(255,255,255,0.92) ${pct}%, rgba(255,255,255,0.22) ${pct}%, rgba(255,255,255,0.22) 100%)`,
              }}
              onChange={(e) => setDragMs(Number(e.target.value))}
              onMouseUp={(e) => {
                const v = Number((e.target as HTMLInputElement).value);
                setDragMs(null);
                audioEngine.seek(v);
              }}
              disabled={!currentTrack}
            />
            <span>{formatMs(durationMs)}</span>
          </div>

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

      {/* WinUI 3 / Fluent 2 Playback & Appearance Settings Flyout */}
      {showCustomPanel && (
        <div
          className="melo-player-winui-flyout"
          style={{ top: 52, right: 18, width: 396, maxHeight: 'calc(100vh - 80px)', overflowY: 'auto' }}
        >
          <div className="melo-player-flyout-header">
            <span>播放设置</span>
            <button
              className="melo-player-ctrl-btn"
              style={{ width: 26, height: 26 }}
              onClick={() => setShowCustomPanel(false)}
            >
              <Dismiss16Regular />
            </button>
          </div>

          {/* Playback & Audio Controls */}
          <div className="melo-player-setting-row">
            <span>智能过渡</span>
            <div className="melo-player-winui-seg">
              {(
                [
                  ['off', '关闭'],
                  ['crossfade', '淡化'],
                  ['lite', 'Lite'],
                  ['pro', 'Pro'],
                  ['ultra', 'Ultra'],
                ] as const
              ).map(([id, label]) => {
                const active =
                  id === 'off'
                    ? transitionMode === 'off'
                    : id === 'crossfade'
                    ? transitionMode === 'crossfade'
                    : transitionMode === 'smart' && flowMixProfile === id;
                return (
                  <button
                    key={id}
                    className={active ? 'active' : ''}
                    onClick={() => {
                      if (id === 'off' || id === 'crossfade') {
                        setTransitionMode(id);
                      } else {
                        setTransitionMode('smart');
                        setFlowMixProfile(id);
                        audioEngine.reanalyzeCurrentTrackForFlowMix();
                      }
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="melo-player-setting-row">
            <span>响度均衡</span>
            <Switch
              checked={loudnessNormalization}
              onChange={(_, d) => setLoudnessNormalization(d.checked)}
            />
          </div>

          {outputDevices.length > 0 && (
            <div className="melo-player-setting-row">
              <span>输出设备</span>
              <select
                className="melo-player-select"
                value={
                  outputDevices.some((d) => d.deviceId === audioOutputDeviceId)
                    ? audioOutputDeviceId
                    : outputDevices.find((d) => d.isDefault)?.deviceId ||
                      outputDevices[0]?.deviceId ||
                      'default'
                }
                onChange={(e) => {
                  audioEngine.setOutputDevice(e.target.value);
                  showToast('已切换音频输出设备');
                }}
              >
                {outputDevices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="melo-player-setting-row">
            <span>
              睡眠定时
              {sleepTimerAfterTrack
                ? ' (播完本首)'
                : sleepTimerEndAt && sleepTick >= 0
                ? ` (${Math.max(1, Math.ceil((sleepTimerEndAt - Date.now()) / 60000))}分)`
                : ''}
            </span>
            <div className="melo-player-winui-seg">
              <button
                className={!sleepTimerEndAt && !sleepTimerAfterTrack ? 'active' : ''}
                onClick={() => {
                  clearSleepTimer();
                  showToast('已关闭睡眠定时');
                }}
              >
                关
              </button>
              <button
                className={sleepTimerAfterTrack ? 'active' : ''}
                onClick={() => {
                  setSleepTimer(null, true);
                  showToast('将在播完当前歌曲后暂停');
                }}
              >
                本首
              </button>
              {[15, 30, 60].map((min) => (
                <button
                  key={min}
                  onClick={() => {
                    setSleepTimer(min, false);
                    showToast(`睡眠定时：${min} 分钟后淡出暂停`);
                  }}
                >
                  {min}分
                </button>
              ))}
            </div>
          </div>

          <div className="melo-player-setting-row">
            <span>
              歌词时间微调 ({currentLyricOffsetMs >= 0 ? '+' : ''}
              {(currentLyricOffsetMs / 1000).toFixed(1)}s)
            </span>
            <div className="melo-player-winui-seg">
              <button onClick={() => audioEngine.adjustCurrentLyricOffset(-500)}>-0.5</button>
              <button onClick={() => audioEngine.adjustCurrentLyricOffset(-100)}>-0.1</button>
              <button onClick={() => audioEngine.resetCurrentLyricOffset()}>重置</button>
              <button onClick={() => audioEngine.adjustCurrentLyricOffset(100)}>+0.1</button>
              <button onClick={() => audioEngine.adjustCurrentLyricOffset(500)}>+0.5</button>
            </div>
          </div>

          <div className="melo-player-section-label">外观与歌词</div>

          <div className="melo-player-setting-row">
            <span>封面样式</span>
            <div className="melo-player-winui-seg">
              <button
                className={coverStyle === 'card' ? 'active' : ''}
                onClick={() => {
                  setCoverStyle('card');
                  localStorage.setItem('melo_player_cover_style', 'card');
                }}
              >
                圆角封面
              </button>
              <button
                className={coverStyle === 'vinyl' ? 'active' : ''}
                onClick={() => {
                  setCoverStyle('vinyl');
                  localStorage.setItem('melo_player_cover_style', 'vinyl');
                }}
              >
                黑胶旋转
              </button>
            </div>
          </div>

          <div className="melo-player-setting-row">
            <span>页面布局</span>
            <div className="melo-player-winui-seg">
              <button
                className={playerLayout === 'split' ? 'active' : ''}
                onClick={() => setPlayerLayout('split')}
              >
                双栏
              </button>
              <button
                className={playerLayout === 'lyrics' ? 'active' : ''}
                onClick={() => setPlayerLayout('lyrics')}
              >
                居中
              </button>
              <button
                className={playerLayout === 'cover' ? 'active' : ''}
                onClick={() => setPlayerLayout('cover')}
              >
                仅封面
              </button>
            </div>
          </div>

          <div className="melo-player-setting-row">
            <span>背景动效</span>
            <div className="melo-player-winui-seg">
              {(
                [
                  ['soft', '流光'],
                  ['fluid', '液态'],
                  ['aurora', '极光'],
                  ['cover', '漫射'],
                  ['particles', '星尘'],
                  ['gradient', '渐变'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  className={bgEffectStyle === id ? 'active' : ''}
                  onClick={() => {
                    setBgEffectStyle(id);
                    localStorage.setItem('melo_bg_effect_style', id);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="melo-player-setting-row">
            <span>歌词动效</span>
            <div className="melo-player-winui-seg">
              {(
                [
                  ['smooth', '柔光'],
                  ['bounce', '跃动'],
                  ['glow', '辉光'],
                  ['minimal', '极简'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  className={lyricAnimStyle === id ? 'active' : ''}
                  onClick={() => {
                    setLyricAnimStyle(id);
                    localStorage.setItem('melo_lyric_anim_style', id);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="melo-player-setting-row">
            <span>歌词字号 ({lyricFontSize}px)</span>
            <input
              type="range"
              className="melo-player-slider"
              min={20}
              max={42}
              value={lyricFontSize}
              style={{
                maxWidth: 126,
                background: `linear-gradient(to right, rgba(255,255,255,0.92) 0%, rgba(255,255,255,0.92) ${
                  ((lyricFontSize - 20) / 22) * 100
                }%, rgba(255,255,255,0.22) ${((lyricFontSize - 20) / 22) * 100}%, rgba(255,255,255,0.22) 100%)`,
              }}
              onChange={(e) => setLyricFontSize(Number(e.target.value))}
            />
          </div>

          <div className="melo-player-setting-row">
            <span>流光速度 ({bgFlowSpeed.toFixed(1)}x)</span>
            <input
              type="range"
              className="melo-player-slider"
              min={0.4}
              max={3}
              step={0.2}
              value={bgFlowSpeed}
              style={{
                maxWidth: 126,
                background: `linear-gradient(to right, rgba(255,255,255,0.92) 0%, rgba(255,255,255,0.92) ${
                  ((bgFlowSpeed - 0.4) / 2.6) * 100
                }%, rgba(255,255,255,0.22) ${((bgFlowSpeed - 0.4) / 2.6) * 100}%, rgba(255,255,255,0.22) 100%)`,
              }}
              onChange={(e) => setBgFlowSpeed(Number(e.target.value))}
            />
          </div>

          <div className="melo-player-setting-row">
            <span>底栏自动隐藏</span>
            <Switch
              checked={!pinControls}
              onChange={(_, d) => {
                const nextPin = !d.checked;
                setPinControls(nextPin);
                localStorage.setItem('melo_player_pin_controls', nextPin ? '1' : '0');
              }}
            />
          </div>

          <div className="melo-player-setting-row">
            <span>歌词景深模糊</span>
            <Switch checked={lyricEnableBlur} onChange={(_, d) => setLyricEnableBlur(d.checked)} />
          </div>

          <div className="melo-player-setting-row">
            <span>显示罗马音</span>
            <Switch checked={showRoman} onChange={(_, d) => setShowRoman(d.checked)} />
          </div>

          <div className="melo-player-setting-row">
            <span>动态流光</span>
            <Switch checked={!bgStaticMode} onChange={(_, d) => setBgStaticMode(!d.checked)} />
          </div>

          <div className="melo-player-setting-row">
            <span>底部音频频谱</span>
            <Switch
              checked={playerSpectrumEnabled}
              onChange={(_, d) => setPlayerSpectrumEnabled(d.checked)}
            />
          </div>
        </div>
      )}

      {/* WinUI 3 Quality / Source / Lyrics Switcher Flyout */}
      {showSwitcher && (
        <div
          className="melo-player-winui-flyout"
          style={{
            top: 52,
            right: 18,
            width: 340,
            maxHeight: '72vh',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div className="melo-player-flyout-header">
            <span>切换音质 / 音源 / 歌词</span>
            <button
              className="melo-player-ctrl-btn"
              style={{ width: 26, height: 26 }}
              onClick={() => setShowSwitcher(false)}
            >
              <Dismiss16Regular />
            </button>
          </div>

          <div className="melo-player-winui-seg" style={{ width: '100%', marginBottom: 10 }}>
            <button
              style={{ flex: 1 }}
              className={switcherTab === 'quality' ? 'active' : ''}
              onClick={() => setSwitcherTab('quality')}
            >
              音质
            </button>
            <button
              style={{ flex: 1 }}
              className={switcherTab === 'source' ? 'active' : ''}
              onClick={() => setSwitcherTab('source')}
            >
              音源
            </button>
            <button
              style={{ flex: 1 }}
              className={switcherTab === 'lyrics' ? 'active' : ''}
              onClick={() => openSwitcher('lyrics')}
            >
              歌词
            </button>
          </div>

          <div style={{ overflowY: 'auto', flex: 1 }}>
            {switcherTab === 'quality' && (
              <div>
                {loadingQualities ? (
                  <div style={{ padding: 14, opacity: 0.7, fontSize: 12.5 }}>
                    正在检测该歌曲可用音质…
                  </div>
                ) : availableQualities.length === 0 ? (
                  <div style={{ padding: 14, opacity: 0.7, fontSize: 12.5 }}>
                    当前音源暂不支持手动切换音质
                  </div>
                ) : (
                  availableQualities.map((q) => {
                    const active =
                      activePlaybackMeta?.activeEngine === 'netease'
                        ? neteaseQuality === q.id
                        : lxQuality === q.id;
                    return (
                      <button
                        key={q.id}
                        className={`melo-player-list-item ${active ? 'active' : ''}`}
                        onClick={() => {
                          audioEngine.switchCurrentQuality(q.id);
                          setShowSwitcher(false);
                        }}
                      >
                        <span>
                          {q.label}{' '}
                          {q.desc && <span style={{ opacity: 0.6 }}>{q.desc}</span>}
                        </span>
                        {active && <Checkmark16Regular />}
                      </button>
                    );
                  })
                )}
              </div>
            )}

            {switcherTab === 'source' && (
              <div>
                <button
                  className={`melo-player-list-item ${
                    activePlaybackMeta?.activeEngine === 'netease' ? 'active' : ''
                  }`}
                  onClick={() => {
                    audioEngine.switchCurrentSource({ engine: 'netease' });
                    setShowSwitcher(false);
                  }}
                >
                  <span>网易云音乐</span>
                  {activePlaybackMeta?.activeEngine === 'netease' && <Checkmark16Regular />}
                </button>
                {lxSources
                  .filter((s) => s.status === 'ready')
                  .map((src) => {
                    const active =
                      activePlaybackMeta?.activeEngine === 'lx' &&
                      activePlaybackMeta.lxSourceId === src.id;
                    return (
                      <button
                        key={src.id}
                        className={`melo-player-list-item ${active ? 'active' : ''}`}
                        onClick={() => {
                          audioEngine.switchCurrentSource({ engine: 'lx', lxSourceId: src.id });
                          setShowSwitcher(false);
                        }}
                      >
                        <span>LX · {src.name}</span>
                        {active && <Checkmark16Regular />}
                      </button>
                    );
                  })}
              </div>
            )}

            {switcherTab === 'lyrics' && (
              <div>
                {loadingLyricsList ? (
                  <div style={{ padding: 14, opacity: 0.7, fontSize: 12.5 }}>正在匹配歌词源…</div>
                ) : lyricCandidates.length === 0 ? (
                  <div style={{ padding: 14, opacity: 0.7, fontSize: 12.5 }}>未找到其他歌词</div>
                ) : (
                  lyricCandidates.map((cand) => (
                    <button
                      key={cand.id}
                      className="melo-player-list-item"
                      onClick={() => {
                        audioEngine.applyLyricCandidate(cand);
                        setShowSwitcher(false);
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 600 }}>{cand.title}</div>
                        <div style={{ fontSize: 11.5, opacity: 0.68 }}>
                          {cand.artist} · {cand.sourceLabel}
                        </div>
                      </div>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
