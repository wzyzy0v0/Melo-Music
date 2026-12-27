import { SIDECAR_BASE, withSidecarToken } from '../services/api';
import type { ListeningPersona } from './listeningReport';

function resolveProxiedUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) return rawUrl;
  if (rawUrl.startsWith('http://127.0.0.1') || rawUrl.startsWith('http://localhost')) {
    return withSidecarToken(rawUrl);
  }
  if (/^https?:\/\//i.test(rawUrl)) {
    return withSidecarToken(`${SIDECAR_BASE}/api/cover-proxy?url=${encodeURIComponent(rawUrl)}`);
  }
  return rawUrl;
}

function loadImageSafe(rawUrl: string): Promise<HTMLImageElement | null> {
  if (!rawUrl) return Promise.resolve(null);
  const src = resolveProxiedUrl(rawUrl);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = window.setTimeout(() => resolve(null), 7000);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };
    img.src = src;
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function hashColor(seed: string): [string, string] {
  const palettes: Array<[string, string]> = [
    ['#3B82F6', '#1D4ED8'],
    ['#EC4899', '#9D174D'],
    ['#10B981', '#047857'],
    ['#F59E0B', '#B45309'],
    ['#8B5CF6', '#5B21B6'],
    ['#06B6D4', '#0E7490'],
    ['#EF4444', '#B91C1C'],
  ];
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return palettes[h % palettes.length];
}

function triggerDownload(canvas: HTMLCanvasElement, filename: string) {
  const link = document.createElement('a');
  link.download = filename;
  link.href = canvas.toDataURL('image/png');
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let s = text;
  while (s.length > 0 && ctx.measureText(`${s}…`).width > maxW) {
    s = s.slice(0, -1);
  }
  return `${s}…`;
}

export interface CollageExportAlbum {
  name: string;
  artist: string;
  coverUrl: string;
  playCount?: number;
}

export async function exportAlbumCollagePng(options: {
  albums: CollageExportAlbum[];
  gridSize: 3 | 4 | 5;
  showLabels: boolean;
  subtitle?: string;
}): Promise<void> {
  const { albums, gridSize, showLabels, subtitle } = options;
  const size = 1500;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建绘图上下文');

  ctx.fillStyle = '#0F1115';
  ctx.fillRect(0, 0, size, size);

  const cell = size / gridSize;
  const total = gridSize * gridSize;
  const slice = albums.slice(0, total);
  const imgs = await Promise.all(slice.map((a) => loadImageSafe(a.coverUrl)));

  for (let i = 0; i < total; i++) {
    const col = i % gridSize;
    const row = Math.floor(i / gridSize);
    const x = col * cell;
    const y = row * cell;
    const album = slice[i];
    const img = imgs[i];

    if (img) {
      // Center-crop cover
      const iw = img.naturalWidth || img.width;
      const ih = img.naturalHeight || img.height;
      const side = Math.min(iw, ih);
      const sx = (iw - side) / 2;
      const sy = (ih - side) / 2;
      ctx.drawImage(img, sx, sy, side, side, x, y, cell, cell);
    } else if (album) {
      const [c1, c2] = hashColor(album.name);
      const grad = ctx.createLinearGradient(x, y, x + cell, y + cell);
      grad.addColorStop(0, c1);
      grad.addColorStop(1, c2);
      ctx.fillStyle = grad;
      ctx.fillRect(x, y, cell, cell);
      ctx.fillStyle = 'rgba(255,255,255,0.88)';
      ctx.font = `700 ${Math.round(cell * 0.28)}px "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText((album.name || 'M').slice(0, 1).toUpperCase(), x + cell / 2, y + cell / 2);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
    } else {
      ctx.fillStyle = '#181B22';
      ctx.fillRect(x, y, cell, cell);
    }

    if (showLabels && album) {
      const pad = Math.round(cell * 0.045);
      const barH = Math.round(cell * 0.24);
      const g = ctx.createLinearGradient(x, y + cell - barH * 1.4, x, y + cell);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, 'rgba(0,0,0,0.78)');
      ctx.fillStyle = g;
      ctx.fillRect(x, y + cell - barH * 1.4, cell, barH * 1.4);

      ctx.fillStyle = '#FFFFFF';
      const titleSize = Math.max(14, Math.round(cell * 0.064));
      ctx.font = `600 ${titleSize}px "Segoe UI", "Microsoft YaHei UI", sans-serif`;
      ctx.fillText(truncateText(ctx, album.name, cell - pad * 2), x + pad, y + cell - pad - titleSize * 1.05);

      ctx.fillStyle = 'rgba(255,255,255,0.78)';
      const subSize = Math.max(12, Math.round(cell * 0.048));
      ctx.font = `400 ${subSize}px "Segoe UI", "Microsoft YaHei UI", sans-serif`;
      const metaText = album.playCount ? `${album.artist} · ${album.playCount} 次` : album.artist;
      ctx.fillText(truncateText(ctx, metaText, cell - pad * 2), x + pad, y + cell - pad * 0.8);
    }
  }

  // Subtle Melo corner watermark
  const label = subtitle ? `Melo · ${subtitle}` : 'Melo';
  ctx.font = '600 22px "Segoe UI", "Microsoft YaHei UI", sans-serif';
  const tw = ctx.measureText(label).width;
  drawRoundedRect(ctx, size - tw - 54, 24, tw + 30, 42, 21);
  ctx.fillStyle = 'rgba(0,0,0,0.48)';
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.fillText(label, size - tw - 39, 52);

  triggerDownload(canvas, `melo-collage-${gridSize}x${gridSize}.png`);
}

export async function exportListeningPosterPng(options: {
  periodLabel: string;
  sourceLabel: string;
  persona: ListeningPersona;
  kpis: Array<{ label: string; value: string }>;
  topTracks: Array<{ title: string; artist: string; playCount: number; coverUrl?: string }>;
  topArtists: Array<{ name: string; playCount: number }>;
  coverUrl?: string;
}): Promise<void> {
  const { periodLabel, sourceLabel, persona, kpis, topTracks, topArtists, coverUrl } = options;
  const w = 1080;
  const h = 1680;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建绘图上下文');

  // Atmospheric dark gradient background
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, '#131B2E');
  bg.addColorStop(0.5, '#1D2233');
  bg.addColorStop(1, '#0F1117');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  const heroImg = coverUrl ? await loadImageSafe(coverUrl) : null;
  if (heroImg) {
    ctx.save();
    ctx.globalAlpha = 0.24;
    ctx.filter = 'blur(48px)';
    ctx.drawImage(heroImg, -100, -100, w + 200, h * 0.65);
    ctx.restore();
  }

  // Top glow orb
  const orb = ctx.createRadialGradient(w * 0.8, 180, 40, w * 0.8, 180, 520);
  orb.addColorStop(0, 'rgba(99, 102, 241, 0.34)');
  orb.addColorStop(1, 'rgba(99, 102, 241, 0)');
  ctx.fillStyle = orb;
  ctx.fillRect(0, 0, w, h);

  // Header
  const pad = 76;
  ctx.fillStyle = 'rgba(255,255,255,0.68)';
  ctx.font = '600 26px "Segoe UI", "Microsoft YaHei UI", sans-serif';
  ctx.fillText(`MELO 听歌报告 · ${sourceLabel}`, pad, 96);

  ctx.fillStyle = 'rgba(255,255,255,0.52)';
  ctx.font = '500 24px "Segoe UI", "Microsoft YaHei UI", sans-serif';
  const pw = ctx.measureText(periodLabel).width;
  ctx.fillText(periodLabel, w - pad - pw, 96);

  // Persona Card
  drawRoundedRect(ctx, pad, 146, w - pad * 2, 340, 32);
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  if (heroImg) {
    ctx.save();
    drawRoundedRect(ctx, w - pad - 246, 198, 196, 196, 22);
    ctx.clip();
    ctx.drawImage(heroImg, w - pad - 246, 198, 196, 196);
    ctx.restore();
  }

  // Badge pill
  ctx.font = '700 24px "Segoe UI", "Microsoft YaHei UI", sans-serif';
  const bw = ctx.measureText(persona.badge).width + 44;
  drawRoundedRect(ctx, pad + 44, 198, bw, 48, 24);
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(persona.badge, pad + 66, 230);

  const textMaxW = heroImg ? w - pad * 2 - 310 : w - pad * 2 - 88;
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 46px "Segoe UI", "Microsoft YaHei UI", sans-serif';
  ctx.fillText(truncateText(ctx, persona.title, textMaxW), pad + 44, 316);

  ctx.fillStyle = 'rgba(255,255,255,0.72)';
  ctx.font = '400 26px "Segoe UI", "Microsoft YaHei UI", sans-serif';
  ctx.fillText(truncateText(ctx, persona.summary, textMaxW), pad + 44, 378);

  ctx.fillStyle = '#93C5FD';
  ctx.font = '600 24px "Segoe UI", "Microsoft YaHei UI", sans-serif';
  ctx.fillText(truncateText(ctx, persona.highlightFact, textMaxW), pad + 44, 434);

  // KPI Grid (2x2)
  const kpiY = 530;
  const kpiGap = 24;
  const kpiW = (w - pad * 2 - kpiGap) / 2;
  const kpiH = 148;
  for (let i = 0; i < Math.min(4, kpis.length); i++) {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const x = pad + col * (kpiW + kpiGap);
    const y = kpiY + row * (kpiH + kpiGap);
    drawRoundedRect(ctx, x, y, kpiW, kpiH, 24);
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.09)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = 'rgba(255,255,255,0.58)';
    ctx.font = '500 23px "Segoe UI", "Microsoft YaHei UI", sans-serif';
    ctx.fillText(kpis[i].label, x + 32, y + 54);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '800 42px "Segoe UI", "Microsoft YaHei UI", sans-serif';
    ctx.fillText(truncateText(ctx, kpis[i].value, kpiW - 64), x + 32, y + 114);
  }

  // Top 3 Tracks
  const trackY = 900;
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.font = '600 24px "Segoe UI", "Microsoft YaHei UI", sans-serif';
  ctx.fillText('最常听单曲', pad, trackY);

  const trackImgs = await Promise.all(topTracks.slice(0, 3).map((t) => loadImageSafe(t.coverUrl || '')));
  for (let i = 0; i < Math.min(3, topTracks.length); i++) {
    const t = topTracks[i];
    const rowY = trackY + 34 + i * 116;
    drawRoundedRect(ctx, pad, rowY, w - pad * 2, 98, 20);
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fill();

    ctx.fillStyle = i === 0 ? '#FCD34D' : 'rgba(255,255,255,0.45)';
    ctx.font = '800 32px "Segoe UI", sans-serif';
    ctx.fillText(String(i + 1), pad + 26, rowY + 60);

    const img = trackImgs[i];
    if (img) {
      ctx.save();
      drawRoundedRect(ctx, pad + 72, rowY + 17, 64, 64, 12);
      ctx.clip();
      ctx.drawImage(img, pad + 72, rowY + 17, 64, 64);
      ctx.restore();
    } else {
      drawRoundedRect(ctx, pad + 72, rowY + 17, 64, 64, 12);
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fill();
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 28px "Segoe UI", "Microsoft YaHei UI", sans-serif';
    ctx.fillText(truncateText(ctx, t.title, 580), pad + 158, rowY + 46);

    ctx.fillStyle = 'rgba(255,255,255,0.62)';
    ctx.font = '400 22px "Segoe UI", "Microsoft YaHei UI", sans-serif';
    ctx.fillText(truncateText(ctx, t.artist, 580), pad + 158, rowY + 76);

    const cntText = `${t.playCount} 次`;
    ctx.font = '600 24px "Segoe UI", "Microsoft YaHei UI", sans-serif';
    const cw = ctx.measureText(cntText).width;
    ctx.fillStyle = 'rgba(255,255,255,0.8)';
    ctx.fillText(cntText, w - pad - 28 - cw, rowY + 58);
  }

  // Top Artists
  const artistY = 1320;
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.font = '600 24px "Segoe UI", "Microsoft YaHei UI", sans-serif';
  ctx.fillText('偏爱歌手', pad, artistY);

  let chipX = pad;
  const chipY = artistY + 34;
  ctx.font = '600 24px "Segoe UI", "Microsoft YaHei UI", sans-serif';
  for (const ar of topArtists.slice(0, 5)) {
    const label = `${ar.name} · ${ar.playCount}`;
    const cw = ctx.measureText(label).width + 40;
    if (chipX + cw > w - pad) break;
    drawRoundedRect(ctx, chipX, chipY, cw, 56, 28);
    ctx.fillStyle = 'rgba(255,255,255,0.1)';
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(label, chipX + 20, chipY + 36);
    chipX += cw + 14;
  }

  // Footer
  ctx.strokeStyle = 'rgba(255,255,255,0.1)';
  ctx.beginPath();
  ctx.moveTo(pad, h - 130);
  ctx.lineTo(w - pad, h - 130);
  ctx.stroke();

  const today = new Date();
  const dateStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(
    today.getDate()
  ).padStart(2, '0')}`;
  ctx.fillStyle = 'rgba(255,255,255,0.86)';
  ctx.font = '700 30px "Segoe UI", sans-serif';
  ctx.fillText('Melo', pad, h - 72);
  ctx.fillStyle = 'rgba(255,255,255,0.48)';
  ctx.font = '400 22px "Segoe UI", "Microsoft YaHei UI", sans-serif';
  ctx.fillText(`生成于 ${dateStr}`, w - pad - 180, h - 72);

  triggerDownload(canvas, `melo-report-${dateStr}.png`);
}
