import React, { useEffect, useRef } from 'react';
import { audioEngine } from '../../services/audioEngine';
import type { WaveformStyle } from '../../types/music';

interface WaveformSeekbarProps {
  progress: number; // 0..1
  peaks: number[] | null;
  styleMode: WaveformStyle;
  isPlaying?: boolean;
  height?: number;
  onSeek: (ratio: number) => void;
}

const FALLBACK_PEAKS = Array.from({ length: 84 }, (_, i) => {
  const wave = Math.sin(i * 0.27) * 0.3 + Math.cos(i * 0.61) * 0.22 + 0.45;
  return Math.max(0.14, Math.min(0.95, wave));
});

export const WaveformSeekbar: React.FC<WaveformSeekbarProps> = ({
  progress,
  peaks,
  styleMode,
  isPlaying = false,
  height = 28,
  onSeek,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draggingRef = useRef(false);
  const progressRef = useRef(progress);
  const dataRef = useRef<number[]>(FALLBACK_PEAKS);
  const styleRef = useRef<WaveformStyle>(styleMode);
  const playingRef = useRef(isPlaying);

  progressRef.current = progress;
  dataRef.current = peaks && peaks.length > 8 ? peaks : FALLBACK_PEAKS;
  styleRef.current = styleMode;
  playingRef.current = isPlaying;

  useEffect(() => {
    if (!isPlaying) return;
    audioEngine.acquireSpectrum();
    return () => {
      audioEngine.releaseSpectrum();
    };
  }, [isPlaying]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const freqBuf = new Uint8Array(128);
    let rafId = 0;
    let lastDraw = 0;
    let phase = 0;

    const renderFrame = (now: number) => {
      if (playingRef.current) {
        rafId = requestAnimationFrame(renderFrame);
        if (now - lastDraw < 24) return; // Smooth ~40fps animation
      }
      const dt = lastDraw ? Math.min(0.08, (now - lastDraw) / 1000) : 0.025;
      lastDraw = now;
      if (playingRef.current) {
        phase += dt * 4.2;
      }

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(120, Math.round(rect.width));
      const h = Math.max(18, Math.round(height));
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const baseData = dataRef.current;
      const n = baseData.length;
      const playedX = Math.max(0, Math.min(1, progressRef.current)) * w;
      const mode = styleRef.current;
      const hasAudio = playingRef.current && audioEngine.sampleFrequencyData(freqBuf);

      // Compute lively per-sample amplitude modulated by real-time spectrum + flowing wave
      const live = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const base = baseData[i];
        if (!playingRef.current) {
          live[i] = base;
          continue;
        }
        const wave = Math.sin(phase + i * 0.34) * 0.14 + Math.cos(phase * 1.45 - i * 0.19) * 0.08;
        let boost = 0;
        if (hasAudio) {
          const bin = Math.min(96, Math.floor((i / n) * 72) + 2);
          boost = (freqBuf[bin] / 255) * 0.32;
        }
        live[i] = Math.max(0.12, Math.min(0.98, base * 0.72 + 0.14 + wave + boost));
      }

      if (mode === 'line' || mode === 'curve') {
        const drawPath = (clipStart: number, clipEnd: number, stroke: string, fill: string) => {
          ctx.save();
          ctx.beginPath();
          ctx.rect(clipStart, 0, Math.max(0, clipEnd - clipStart), h);
          ctx.clip();

          ctx.beginPath();
          for (let i = 0; i < n; i++) {
            const x = (i / (n - 1)) * w;
            const y = h - 3 - live[i] * (h - 6);
            if (i === 0) {
              ctx.moveTo(x, y);
            } else if (mode === 'curve') {
              const prevX = ((i - 1) / (n - 1)) * w;
              const prevY = h - 3 - live[i - 1] * (h - 6);
              const midX = (prevX + x) * 0.5;
              ctx.quadraticCurveTo(prevX, prevY, midX, (prevY + y) * 0.5);
              if (i === n - 1) ctx.lineTo(x, y);
            } else {
              ctx.lineTo(x, y);
            }
          }
          ctx.strokeStyle = stroke;
          ctx.lineWidth = mode === 'line' ? 1.8 : 2.1;
          ctx.lineJoin = 'round';
          ctx.stroke();

          ctx.lineTo(w, h);
          ctx.lineTo(0, h);
          ctx.closePath();
          ctx.fillStyle = fill;
          ctx.fill();
          ctx.restore();
        };
        drawPath(0, playedX, 'rgba(255,255,255,0.96)', 'rgba(96,205,255,0.28)');
        drawPath(playedX, w, 'rgba(255,255,255,0.34)', 'rgba(255,255,255,0.06)');
        return;
      }

      if (mode === 'ribbon') {
        const drawRibbon = (clipStart: number, clipEnd: number, alphaTop: number, alphaBot: number) => {
          ctx.save();
          ctx.beginPath();
          ctx.rect(clipStart, 0, Math.max(0, clipEnd - clipStart), h);
          ctx.clip();
          const cy = h * 0.5;
          ctx.beginPath();
          for (let i = 0; i < n; i++) {
            const x = (i / (n - 1)) * w;
            const amp = live[i] * (h * 0.44);
            if (i === 0) ctx.moveTo(x, cy - amp);
            else ctx.lineTo(x, cy - amp);
          }
          for (let i = n - 1; i >= 0; i--) {
            const x = (i / (n - 1)) * w;
            const amp = live[i] * (h * 0.44);
            ctx.lineTo(x, cy + amp);
          }
          ctx.closePath();
          const grad = ctx.createLinearGradient(0, 0, 0, h);
          grad.addColorStop(0, `rgba(96, 205, 255, ${alphaTop})`);
          grad.addColorStop(0.5, `rgba(255, 255, 255, ${Math.min(1, alphaTop + 0.15)})`);
          grad.addColorStop(1, `rgba(96, 205, 255, ${alphaBot})`);
          ctx.fillStyle = grad;
          ctx.fill();
          ctx.restore();
        };
        drawRibbon(0, playedX, 0.85, 0.72);
        drawRibbon(playedX, w, 0.24, 0.16);
        return;
      }

      const gap = 2;
      const barW = Math.max(2, (w - gap * (n - 1)) / n);
      for (let i = 0; i < n; i++) {
        const x = i * (barW + gap);
        const isPlayed = x + barW * 0.5 <= playedX;
        ctx.fillStyle = isPlayed ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.28)';

        if (mode === 'dots') {
          const radius = Math.max(1.5, Math.min(barW * 0.52, 2.7));
          const rows = Math.max(1, Math.round(live[i] * 4));
          const cy = h * 0.5;
          for (let r = 0; r < rows; r++) {
            const offset = (r - (rows - 1) / 2) * (radius * 2.35);
            ctx.beginPath();
            ctx.arc(x + barW * 0.5, cy + offset, radius, 0, Math.PI * 2);
            ctx.fill();
          }
        } else if (mode === 'mirror') {
          const bh = Math.max(3, live[i] * (h - 2));
          const y = (h - bh) * 0.5;
          ctx.beginPath();
          ctx.roundRect(x, y, barW, bh, 2);
          ctx.fill();
        } else {
          const bh = Math.max(3, live[i] * (h - 2));
          const y = h - bh;
          ctx.beginPath();
          ctx.roundRect(x, y, barW, bh, 2);
          ctx.fill();
        }
      }
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, peaks, styleMode, height, progress]);

  const emitSeek = (clientX: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    onSeek(ratio);
  };

  return (
    <canvas
      ref={canvasRef}
      style={{
        width: '100%',
        height,
        display: 'block',
        cursor: 'pointer',
        flex: 1,
      }}
      onPointerDown={(e) => {
        draggingRef.current = true;
        (e.currentTarget as HTMLCanvasElement).setPointerCapture(e.pointerId);
        emitSeek(e.clientX);
      }}
      onPointerMove={(e) => {
        if (draggingRef.current) emitSeek(e.clientX);
      }}
      onPointerUp={(e) => {
        draggingRef.current = false;
        try {
          (e.currentTarget as HTMLCanvasElement).releasePointerCapture(e.pointerId);
        } catch {}
      }}
    />
  );
};
