import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@fluentui/react-components';
import {
  Dismiss16Regular,
  FullScreenMaximize16Regular,
  MusicNote220Regular,
  Next16Filled,
  Pause16Filled,
  Play16Filled,
  Previous16Filled,
} from '@fluentui/react-icons';
import { audioEngine } from '../services/audioEngine';
import { rustAudioBridge } from '../services/audio/rustAudioBridge';
import { usePlayerStore } from '../store/playerStore';

export type AmbientVisualStyle = 'aurora' | 'led' | 'ring' | 'clock' | 'particles';

const MODE_LIST: Array<{ id: AmbientVisualStyle; label: string }> = [
  { id: 'aurora', label: '流光极光' },
  { id: 'led', label: 'LED 频谱' },
  { id: 'ring', label: '环形声波' },
  { id: 'clock', label: '氛围时钟' },
  { id: 'particles', label: '鼓点星海' },
];

interface StarParticle {
  x: number;
  y: number;
  z: number;
  size: number;
}

interface SpectrumOverlayProps {
  open: boolean;
  onClose: () => void;
}

export const SpectrumOverlay: React.FC<SpectrumOverlayProps> = ({ open, onClose }) => {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const lyrics = usePlayerStore((s) => s.lyrics);
  const currentTimeMs = usePlayerStore((s) => s.currentTimeMs);

  const [style, setStyle] = useState<AmbientVisualStyle>('aurora');
  const [showLyrics, setShowLyrics] = useState(true);
  const [hudVisible, setHudVisible] = useState(true);
  const [clockText, setClockText] = useState('');
  const [dateText, setDateText] = useState('');

  const rootRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const smoothRef = useRef<Float32Array>(new Float32Array(64));
  const peaksRef = useRef<Float32Array>(new Float32Array(64));
  const rawBinsRef = useRef<Uint8Array>(new Uint8Array(64));
  const starsRef = useRef<StarParticle[]>([]);
  const hudTimerRef = useRef<number | null>(null);

  const activeLyric = useMemo(() => {
    if (!lyrics || lyrics.length === 0) return null;
    for (let i = lyrics.length - 1; i >= 0; i--) {
      if (lyrics[i].startTime <= currentTimeMs) {
        const text = lyrics[i].words.map((w) => w.word).join('').trim();
        if (text) {
          return { text, trans: lyrics[i].translatedLyric || '' };
        }
      }
    }
    return null;
  }, [lyrics, currentTimeMs]);

  useEffect(() => {
    if (!open) return;
    rustAudioBridge.acquireSpectrum();
    if (starsRef.current.length === 0) {
      const list: StarParticle[] = [];
      for (let i = 0; i < 110; i++) {
        list.push({
          x: (Math.random() - 0.5) * 2,
          y: (Math.random() - 0.5) * 2,
          z: Math.random(),
          size: 0.8 + Math.random() * 1.8,
        });
      }
      starsRef.current = list;
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        } else {
          onClose();
        }
      } else if (e.code === 'Space') {
        e.preventDefault();
        audioEngine.togglePlay();
      } else if (e.key.toLowerCase() === 'f') {
        if (!document.fullscreenElement) {
          rootRef.current?.requestFullscreen?.().catch(() => {});
        } else {
          document.exitFullscreen().catch(() => {});
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      rustAudioBridge.releaseSpectrum();
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const tickClock = () => {
      const d = new Date();
      setClockText(
        `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
      );
      const days = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
      setDateText(`${d.getMonth() + 1} 月 ${d.getDate()} 日 · ${days[d.getDay()]}`);
    };
    tickClock();
    const id = window.setInterval(tickClock, 1000);
    return () => window.clearInterval(id);
  }, [open]);

  const pokeHud = () => {
    setHudVisible(true);
    if (hudTimerRef.current) window.clearTimeout(hudTimerRef.current);
    hudTimerRef.current = window.setTimeout(() => setHudVisible(false), 3200);
  };

  useEffect(() => {
    if (!open) return;
    pokeHud();
    return () => {
      if (hudTimerRef.current) window.clearTimeout(hudTimerRef.current);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let raf = 0;
    let phase = 0;

    const render = () => {
      raf = requestAnimationFrame(render);
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w <= 0 || h <= 0) return;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const rawBins = rawBinsRef.current;
      const hasData = isPlaying && rustAudioBridge.sampleSpectrum(rawBins);
      const smooth = smoothRef.current;
      const peaks = peaksRef.current;

      let bassSum = 0;
      for (let i = 0; i < 64; i++) {
        const target = hasData ? Math.min(1, (rawBins[i] / 255) * 1.18) : 0.025;
        smooth[i] += (target - smooth[i]) * (target > smooth[i] ? 0.36 : 0.14);
        if (smooth[i] > peaks[i]) {
          peaks[i] = smooth[i];
        } else {
          peaks[i] = Math.max(smooth[i], peaks[i] - 0.009);
        }
        if (i < 8) bassSum += smooth[i];
      }
      const bass = bassSum / 8;
      phase += 0.012 + bass * 0.045;

      const accent =
        getComputedStyle(document.documentElement).getPropertyValue('--win-accent').trim() ||
        '#60cdff';

      // Breathing ambient radial glow driven by bass energy
      const glowR = Math.max(w, h) * (0.42 + bass * 0.22);
      const bgGlow = ctx.createRadialGradient(w * 0.5, h * 0.48, 20, w * 0.5, h * 0.48, glowR);
      bgGlow.addColorStop(0, `${accent}44`);
      bgGlow.addColorStop(0.55, `${accent}14`);
      bgGlow.addColorStop(1, 'transparent');
      ctx.fillStyle = bgGlow;
      ctx.fillRect(0, 0, w, h);

      if (style === 'aurora') {
        // Multi-layered flowing aurora ribbons
        for (let layer = 0; layer < 3; layer++) {
          ctx.beginPath();
          const baseY = h * (0.64 + layer * 0.09);
          ctx.moveTo(0, h);
          const steps = 48;
          for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const bin = smooth[Math.min(63, Math.floor(t * 48))];
            const wave =
              Math.sin(t * 5.2 + phase * (1 + layer * 0.3) + layer * 1.4) * (24 + bass * 58) +
              bin * (95 - layer * 18);
            ctx.lineTo(t * w, baseY - wave);
          }
          ctx.lineTo(w, h);
          ctx.closePath();
          const grad = ctx.createLinearGradient(0, baseY - 140, 0, h);
          grad.addColorStop(0, `${accent}${layer === 0 ? '58' : layer === 1 ? '38' : '22'}`);
          grad.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = grad;
          ctx.fill();
        }
      } else if (style === 'led') {
        // Segmented LED spectrum with gravity Peak-Hold dots
        const count = 44;
        const padX = Math.max(28, w * 0.08);
        const usableW = w - padX * 2;
        const gap = 6;
        const barW = Math.max(4, (usableW - gap * (count - 1)) / count);
        const baseY = h * 0.84;
        const maxH = h * 0.56;
        const segH = 6;
        const segGap = 3;

        for (let i = 0; i < count; i++) {
          const val = smooth[i];
          const bh = Math.max(segH, val * maxH);
          const x = padX + i * (barW + gap);
          const segCount = Math.floor(bh / (segH + segGap));
          for (let s = 0; s < segCount; s++) {
            const sy = baseY - (s + 1) * (segH + segGap);
            const ratio = s / Math.max(1, Math.floor(maxH / (segH + segGap)));
            ctx.fillStyle = ratio > 0.78 ? '#ffffff' : accent;
            ctx.globalAlpha = 0.45 + ratio * 0.55;
            ctx.beginPath();
            ctx.roundRect(x, sy, barW, segH, 2);
            ctx.fill();
          }
          // Peak hold cap
          const py = baseY - Math.max(segH, peaks[i] * maxH) - 4;
          ctx.globalAlpha = 0.92;
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.roundRect(x, py, barW, 3, 1.5);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      } else if (style === 'ring') {
        // Dual-side radial acoustic ring
        const cx = w / 2;
        const cy = h * 0.47;
        const baseR = Math.min(w, h) * 0.19 + bass * 14;
        const count = 64;

        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, baseR - 4, 0, Math.PI * 2);
        ctx.strokeStyle = `${accent}44`;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        for (let i = 0; i < count; i++) {
          const angle = (i / count) * Math.PI * 2 - Math.PI / 2 + phase * 0.12;
          const outLen = 8 + smooth[i] * Math.min(w, h) * 0.18;
          const inLen = 4 + smooth[i] * 18;
          const x1 = cx + Math.cos(angle) * (baseR - inLen);
          const y1 = cy + Math.sin(angle) * (baseR - inLen);
          const x2 = cx + Math.cos(angle) * (baseR + outLen);
          const y2 = cy + Math.sin(angle) * (baseR + outLen);
          ctx.strokeStyle = i % 2 === 0 ? accent : '#ffffffcc';
          ctx.lineWidth = 3.2;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }
        ctx.restore();
      } else if (style === 'clock') {
        // Subtle mirrored floor spectrum below the big ambient clock
        const count = 48;
        const padX = w * 0.14;
        const usableW = w - padX * 2;
        const gap = 5;
        const barW = Math.max(3, (usableW - gap * (count - 1)) / count);
        const midY = h * 0.82;
        const maxH = h * 0.16;

        for (let i = 0; i < count; i++) {
          const idx = Math.floor(Math.abs(i - count / 2) * 1.6);
          const val = smooth[Math.min(63, idx)];
          const bh = Math.max(3, val * maxH);
          const x = padX + i * (barW + gap);
          ctx.fillStyle = `${accent}cc`;
          ctx.beginPath();
          ctx.roundRect(x, midY - bh, barW, bh, 3);
          ctx.fill();
          ctx.fillStyle = `${accent}36`;
          ctx.beginPath();
          ctx.roundRect(x, midY + 3, barW, bh * 0.45, 3);
          ctx.fill();
        }
      } else if (style === 'particles') {
        // Audio-reactive 3D warp starfield
        const cx = w / 2;
        const cy = h / 2;
        const speed = 0.004 + bass * 0.028;
        const pts: Array<{ sx: number; sy: number; alpha: number }> = [];
        for (const p of starsRef.current) {
          p.z -= speed;
          if (p.z <= 0.04) {
            p.x = (Math.random() - 0.5) * 2;
            p.y = (Math.random() - 0.5) * 2;
            p.z = 1;
          }
          const k = 320 / p.z;
          const sx = cx + p.x * k;
          const sy = cy + p.y * k;
          const alpha = Math.min(1, (1 - p.z) * 1.2);
          if (sx >= -20 && sx <= w + 20 && sy >= -20 && sy <= h + 20) {
            pts.push({ sx, sy, alpha });
            ctx.fillStyle = accent;
            ctx.globalAlpha = alpha;
            ctx.beginPath();
            ctx.arc(sx, sy, p.size * (1.4 - p.z * 0.7) * (1 + bass * 0.6), 0, Math.PI * 2);
            ctx.fill();
          }
        }
        // Subtle constellation lines for close particles
        ctx.strokeStyle = accent;
        ctx.lineWidth = 0.8;
        for (let i = 0; i < pts.length; i++) {
          for (let j = i + 1; j < Math.min(pts.length, i + 14); j++) {
            const d = Math.hypot(pts[i].sx - pts[j].sx, pts[i].sy - pts[j].sy);
            if (d < 85) {
              ctx.globalAlpha = (1 - d / 85) * 0.28 * (0.6 + bass);
              ctx.beginPath();
              ctx.moveTo(pts[i].sx, pts[i].sy);
              ctx.lineTo(pts[j].sx, pts[j].sy);
              ctx.stroke();
            }
          }
        }
        ctx.globalAlpha = 1;
      }
    };

    raf = requestAnimationFrame(render);
    return () => cancelAnimationFrame(raf);
  }, [open, isPlaying, style]);

  if (!open) return null;

  return (
    <div
      ref={rootRef}
      onMouseMove={pokeHud}
      onClick={pokeHud}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1300,
        background: '#08090d',
        color: '#fff',
        overflow: 'hidden',
        userSelect: 'none',
        cursor: hudVisible ? 'default' : 'none',
      }}
    >
      {/* Dynamic blurred cover aura backdrop */}
      {currentTrack?.coverUrl && (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: '-15%',
            backgroundImage: `url(${currentTrack.coverUrl})`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            filter: 'blur(90px) saturate(165%) brightness(0.42)',
            transform: 'scale(1.12)',
            opacity: 0.78,
            transition: 'background-image 600ms ease',
          }}
        />
      )}

      {/* Fullscreen Visualizer Canvas */}
      <canvas
        ref={canvasRef}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
      />

      {/* Center Stage Content */}
      <div
        style={{
          position: 'relative',
          zIndex: 2,
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: style === 'clock' ? 'center' : style === 'ring' ? 'center' : 'flex-start',
          paddingTop: style === 'aurora' || style === 'led' ? '12vh' : 0,
          paddingBottom: style === 'clock' ? '12vh' : 0,
          pointerEvents: 'none',
          textAlign: 'center',
          paddingInline: 24,
        }}
      >
        {style === 'clock' ? (
          <>
            <div
              style={{
                fontSize: 'clamp(76px, 13vw, 152px)',
                fontWeight: 700,
                lineHeight: 0.98,
                letterSpacing: '-0.04em',
                fontVariantNumeric: 'tabular-nums',
                textShadow: '0 10px 44px rgba(0,0,0,0.42)',
              }}
            >
              {clockText}
            </div>
            <div style={{ fontSize: 16, opacity: 0.72, marginTop: 10, letterSpacing: '0.04em' }}>
              {dateText}
            </div>
            {currentTrack && (
              <div
                style={{
                  marginTop: 22,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '8px 16px',
                  borderRadius: 999,
                  background: 'rgba(255,255,255,0.09)',
                  backdropFilter: 'blur(18px)',
                  border: '1px solid rgba(255,255,255,0.14)',
                }}
              >
                {currentTrack.coverUrl && (
                  <img
                    src={currentTrack.coverUrl}
                    alt=""
                    style={{ width: 24, height: 24, borderRadius: 6, objectFit: 'cover' }}
                  />
                )}
                <span style={{ fontSize: 13.5, fontWeight: 600 }}>{currentTrack.title}</span>
                <span style={{ fontSize: 13, opacity: 0.68 }}>· {currentTrack.artist}</span>
              </div>
            )}
          </>
        ) : style === 'ring' ? (
          <div
            style={{
              width: 'min(26vh, 210px)',
              height: 'min(26vh, 210px)',
              borderRadius: '50%',
              overflow: 'hidden',
              border: '2px solid rgba(255,255,255,0.22)',
              boxShadow: '0 16px 52px rgba(0,0,0,0.52)',
              display: 'grid',
              placeItems: 'center',
              background: 'rgba(255,255,255,0.08)',
              marginBottom: '6vh',
            }}
          >
            {currentTrack?.coverUrl ? (
              <img
                src={currentTrack.coverUrl}
                alt=""
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              />
            ) : (
              <MusicNote220Regular style={{ width: 42, height: 42, opacity: 0.7 }} />
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
            <div
              style={{
                width: 112,
                height: 112,
                borderRadius: 18,
                overflow: 'hidden',
                border: '1px solid rgba(255,255,255,0.18)',
                boxShadow: '0 18px 48px rgba(0,0,0,0.48)',
                background: 'rgba(255,255,255,0.08)',
                display: 'grid',
                placeItems: 'center',
              }}
            >
              {currentTrack?.coverUrl ? (
                <img
                  src={currentTrack.coverUrl}
                  alt=""
                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                />
              ) : (
                <MusicNote220Regular style={{ width: 34, height: 34, opacity: 0.7 }} />
              )}
            </div>
            <div>
              <div style={{ fontSize: 22, fontWeight: 700, letterSpacing: '-0.01em' }}>
                {currentTrack?.title || '等待播放'}
              </div>
              <div style={{ fontSize: 14, opacity: 0.72, marginTop: 4 }}>
                {currentTrack?.artist || 'Melo'}
              </div>
            </div>
          </div>
        )}

        {/* Live Lyric Line */}
        {showLyrics && activeLyric && (
          <div
            style={{
              marginTop: style === 'ring' ? '14vh' : 26,
              maxWidth: 'min(760px, 86vw)',
              textShadow: '0 4px 20px rgba(0,0,0,0.55)',
            }}
          >
            <div style={{ fontSize: 'clamp(18px, 2.2vw, 24px)', fontWeight: 600, lineHeight: 1.4 }}>
              {activeLyric.text}
            </div>
            {activeLyric.trans && (
              <div style={{ fontSize: 14, opacity: 0.68, marginTop: 4 }}>{activeLyric.trans}</div>
            )}
          </div>
        )}
      </div>

      {/* Auto-hiding Floating HUD Bar */}
      <div
        style={{
          position: 'absolute',
          left: '50%',
          bottom: 24,
          transform: `translate(-50%, ${hudVisible ? '0' : '22px'})`,
          opacity: hudVisible ? 1 : 0,
          pointerEvents: hudVisible ? 'auto' : 'none',
          transition: 'opacity 240ms ease, transform 240ms ease',
          zIndex: 5,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '8px 12px',
          borderRadius: 999,
          background: 'rgba(18, 20, 26, 0.72)',
          backdropFilter: 'blur(24px) saturate(150%)',
          border: '1px solid rgba(255,255,255,0.14)',
          boxShadow: '0 14px 40px rgba(0,0,0,0.45)',
          maxWidth: '94vw',
          flexWrap: 'wrap',
          justifyContent: 'center',
        }}
      >
        <Button
          appearance="subtle"
          size="small"
          icon={<Previous16Filled />}
          style={{ color: '#fff' }}
          onClick={() => audioEngine.previous()}
        />
        <Button
          appearance="primary"
          size="small"
          icon={isPlaying ? <Pause16Filled /> : <Play16Filled />}
          onClick={() => audioEngine.togglePlay()}
        />
        <Button
          appearance="subtle"
          size="small"
          icon={<Next16Filled />}
          style={{ color: '#fff' }}
          onClick={() => audioEngine.next()}
        />

        <div style={{ width: 1, height: 18, background: 'rgba(255,255,255,0.16)', marginInline: 2 }} />

        {MODE_LIST.map((m) => (
          <Button
            key={m.id}
            size="small"
            appearance={style === m.id ? 'primary' : 'subtle'}
            style={style === m.id ? undefined : { color: 'rgba(255,255,255,0.82)' }}
            onClick={() => setStyle(m.id)}
          >
            {m.label}
          </Button>
        ))}

        <div style={{ width: 1, height: 18, background: 'rgba(255,255,255,0.16)', marginInline: 2 }} />

        <Button
          size="small"
          appearance={showLyrics ? 'secondary' : 'subtle'}
          style={showLyrics ? undefined : { color: 'rgba(255,255,255,0.72)' }}
          onClick={() => setShowLyrics((v) => !v)}
        >
          歌词
        </Button>
        <Button
          size="small"
          appearance="subtle"
          icon={<FullScreenMaximize16Regular />}
          style={{ color: '#fff' }}
          title="全屏 (F)"
          onClick={() => {
            if (!document.fullscreenElement) {
              rootRef.current?.requestFullscreen?.().catch(() => {});
            } else {
              document.exitFullscreen().catch(() => {});
            }
          }}
        />
        <Button
          size="small"
          appearance="subtle"
          icon={<Dismiss16Regular />}
          style={{ color: '#fff' }}
          title="退出 (Esc)"
          onClick={onClose}
        />
      </div>
    </div>
  );
};
