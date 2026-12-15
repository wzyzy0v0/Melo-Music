import React, { useEffect, useRef } from 'react';
import type { WaveformStyle } from '../../types/music';

interface WaveformSeekbarProps {
  progress: number; // 0..1
  peaks: number[] | null;
  styleMode: WaveformStyle;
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
  height = 28,
  onSeek,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draggingRef = useRef(false);

  const data = peaks && peaks.length > 8 ? peaks : FALLBACK_PEAKS;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(120, Math.round(rect.width));
    const h = Math.max(18, Math.round(height));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const n = data.length;
    const playedX = Math.max(0, Math.min(1, progress)) * w;

    if (styleMode === 'line') {
      const drawCurve = (clipStart: number, clipEnd: number, stroke: string, fill: string) => {
        ctx.save();
        ctx.beginPath();
        ctx.rect(clipStart, 0, Math.max(0, clipEnd - clipStart), h);
        ctx.clip();

        ctx.beginPath();
        for (let i = 0; i < n; i++) {
          const x = (i / (n - 1)) * w;
          const y = h - 3 - data[i] * (h - 6);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.lineTo(w, h);
        ctx.lineTo(0, h);
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.restore();
      };
      drawCurve(0, playedX, 'rgba(255,255,255,0.96)', 'rgba(255,255,255,0.22)');
      drawCurve(playedX, w, 'rgba(255,255,255,0.34)', 'rgba(255,255,255,0.06)');
      return;
    }

    const gap = 2;
    const barW = Math.max(2, (w - gap * (n - 1)) / n);
    for (let i = 0; i < n; i++) {
      const x = i * (barW + gap);
      const isPlayed = x + barW * 0.5 <= playedX;
      ctx.fillStyle = isPlayed ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.28)';

      if (styleMode === 'dots') {
        const radius = Math.max(1.5, Math.min(barW * 0.52, 2.8));
        const rows = Math.max(1, Math.round(data[i] * 4));
        const cy = h * 0.5;
        for (let r = 0; r < rows; r++) {
          const offset = (r - (rows - 1) / 2) * (radius * 2.4);
          ctx.beginPath();
          ctx.arc(x + barW * 0.5, cy + offset, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (styleMode === 'mirror') {
        const bh = Math.max(3, data[i] * (h - 2));
        const y = (h - bh) * 0.5;
        ctx.beginPath();
        ctx.roundRect(x, y, barW, bh, 2);
        ctx.fill();
      } else {
        // Classic bottom-aligned bars
        const bh = Math.max(3, data[i] * (h - 2));
        const y = h - bh;
        ctx.beginPath();
        ctx.roundRect(x, y, barW, bh, 2);
        ctx.fill();
      }
    }
  }, [data, progress, styleMode, height]);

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
