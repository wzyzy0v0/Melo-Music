import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Checkbox } from '@fluentui/react-components';
import { ArrowDownload16Regular, Copy16Regular, Dismiss16Regular } from '@fluentui/react-icons';
import { usePlayerStore } from '../store/playerStore';

type CardTemplate = 'glass' | 'vinyl' | 'polaroid' | 'minimal';

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const result: string[] = [];
  let line = '';
  for (const ch of text) {
    const test = line + ch;
    if (ctx.measureText(test).width > maxWidth && line) {
      result.push(line);
      line = ch;
    } else {
      line = test;
    }
  }
  if (line) result.push(line);
  return result;
}

export const LyricCardModal: React.FC = () => {
  const open = usePlayerStore((s) => s.lyricCardOpen);
  const setOpen = usePlayerStore((s) => s.setLyricCardOpen);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const lyrics = usePlayerStore((s) => s.lyrics);
  const currentTimeMs = usePlayerStore((s) => s.currentTimeMs);
  const showToast = usePlayerStore((s) => s.showToast);

  const [template, setTemplate] = useState<CardTemplate>('glass');
  const [includeTrans, setIncludeTrans] = useState(true);
  const [selectedIndices, setSelectedIndices] = useState<number[]>([]);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const flatLines = useMemo(
    () =>
      lyrics
        .filter((l) => !l.isBG)
        .map((l) => ({
          startTime: l.startTime,
          text: (l.words || []).map((w) => w.word).join('').trim(),
          trans: (l.translatedLyric || '').trim(),
        }))
        .filter((l) => l.text.length > 0),
    [lyrics]
  );

  // Preselect up to 4 lines around current playback position when opening
  useEffect(() => {
    if (!open) return;
    if (flatLines.length === 0) {
      setSelectedIndices([]);
      return;
    }
    let cur = 0;
    for (let i = 0; i < flatLines.length; i++) {
      if (flatLines[i].startTime <= currentTimeMs + 150) cur = i;
      else break;
    }
    const start = Math.max(0, Math.min(cur, flatLines.length - 1));
    const end = Math.min(flatLines.length, start + 4);
    const init: number[] = [];
    for (let i = start; i < end; i++) init.push(i);
    setSelectedIndices(init);
  }, [open, currentTrack?.id]);

  const toggleIndex = (idx: number) => {
    setSelectedIndices((prev) => {
      if (prev.includes(idx)) return prev.filter((x) => x !== idx);
      if (prev.length >= 6) {
        showToast('最多选择 6 行歌词');
        return prev;
      }
      return [...prev, idx].sort((a, b) => a - b);
    });
  };

  useEffect(() => {
    if (!open || !currentTrack || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = 720;
    const H = 960;
    canvas.width = W;
    canvas.height = H;

    const drawCard = (coverImg: HTMLImageElement | null) => {
      ctx.clearRect(0, 0, W, H);

      // Background by template
      if (template === 'polaroid') {
        ctx.fillStyle = '#f6f5f2';
        ctx.fillRect(0, 0, W, H);
      } else if (template === 'minimal') {
        ctx.fillStyle = '#121318';
        ctx.fillRect(0, 0, W, H);
      } else if (template === 'vinyl') {
        const g = ctx.createLinearGradient(0, 0, W, H);
        g.addColorStop(0, '#18181f');
        g.addColorStop(1, '#09090d');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
      } else {
        // Fluid glass
        if (coverImg) {
          ctx.save();
          ctx.filter = 'blur(54px) saturate(1.6) brightness(0.55)';
          ctx.drawImage(coverImg, -80, -80, W + 160, H + 160);
          ctx.restore();
        } else {
          const g = ctx.createLinearGradient(0, 0, W, H);
          g.addColorStop(0, '#1f2937');
          g.addColorStop(1, '#111827');
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, W, H);
        }
        ctx.fillStyle = 'rgba(20, 20, 28, 0.34)';
        ctx.fillRect(0, 0, W, H);
      }

      const isLight = template === 'polaroid';
      const fgPrimary = isLight ? '#18181b' : '#ffffff';
      const fgSecondary = isLight ? 'rgba(24,24,27,0.62)' : 'rgba(255,255,255,0.68)';

      // Cover artwork area
      let lyricsStartY = 390;
      if (template === 'vinyl') {
        const cx = W / 2;
        const cy = 220;
        const R = 148;
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, R, 0, Math.PI * 2);
        ctx.fillStyle = '#0c0c10';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = 'rgba(255,255,255,0.12)';
        ctx.stroke();
        for (let rr = 76; rr < R - 10; rr += 14) {
          ctx.beginPath();
          ctx.arc(cx, cy, rr, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(255,255,255,0.05)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        if (coverImg) {
          ctx.beginPath();
          ctx.arc(cx, cy, 72, 0, Math.PI * 2);
          ctx.clip();
          ctx.drawImage(coverImg, cx - 72, cy - 72, 144, 144);
        }
        ctx.restore();
        lyricsStartY = 420;
      } else if (template === 'polaroid') {
        ctx.fillStyle = '#ffffff';
        ctx.shadowColor = 'rgba(0,0,0,0.09)';
        ctx.shadowBlur = 24;
        ctx.fillRect(54, 48, W - 108, H - 96);
        ctx.shadowBlur = 0;
        if (coverImg) {
          ctx.drawImage(coverImg, 84, 78, W - 168, 360);
        }
        lyricsStartY = 486;
      } else {
        // Glass / Minimal header row
        if (coverImg) {
          ctx.save();
          ctx.beginPath();
          ctx.roundRect(64, 68, 124, 124, 18);
          ctx.clip();
          ctx.drawImage(coverImg, 64, 68, 124, 124);
          ctx.restore();
        }
        ctx.fillStyle = fgPrimary;
        ctx.font = '700 30px "Microsoft YaHei UI", "Segoe UI", sans-serif';
        ctx.fillText(currentTrack.title.slice(0, 20), 210, 122);
        ctx.fillStyle = fgSecondary;
        ctx.font = '400 20px "Microsoft YaHei UI", "Segoe UI", sans-serif';
        ctx.fillText(
          `${currentTrack.artist}${currentTrack.album ? ` · ${currentTrack.album}` : ''}`.slice(0, 28),
          210,
          160
        );
        lyricsStartY = 266;
      }

      // Render chosen lyric lines
      const chosen =
        selectedIndices.length > 0
          ? selectedIndices.map((i) => flatLines[i]).filter(Boolean)
          : [{ text: currentTrack.title, trans: currentTrack.artist }];

      const padX = template === 'polaroid' ? 88 : 68;
      const maxW = W - padX * 2;
      let y = lyricsStartY;

      for (const item of chosen) {
        ctx.fillStyle = fgPrimary;
        ctx.font = '600 30px "Microsoft YaHei UI", "Segoe UI", sans-serif';
        const wrapped = wrapLines(ctx, item.text, maxW);
        for (const wl of wrapped) {
          if (y > H - 135) break;
          ctx.fillText(wl, padX, y);
          y += 44;
        }
        if (includeTrans && item.trans && y <= H - 125) {
          ctx.fillStyle = fgSecondary;
          ctx.font = '400 20px "Microsoft YaHei UI", "Segoe UI", sans-serif';
          const tw = wrapLines(ctx, item.trans, maxW);
          for (const tl of tw) {
            if (y > H - 120) break;
            ctx.fillText(tl, padX, y - 4);
            y += 30;
          }
        }
        y += 16;
      }

      // Footer
      ctx.fillStyle = fgSecondary;
      ctx.font = '600 17px "Segoe UI", "Microsoft YaHei UI", sans-serif';
      const foot =
        template === 'polaroid' || template === 'vinyl'
          ? `${currentTrack.title} — ${currentTrack.artist}`
          : 'Melo';
      ctx.fillText(foot.slice(0, 42), padX, H - 64);
      if (template === 'polaroid' || template === 'vinyl') {
        ctx.textAlign = 'right';
        ctx.fillText('Melo', W - padX, H - 64);
        ctx.textAlign = 'left';
      }
    };

    if (currentTrack.coverUrl) {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => drawCard(img);
      img.onerror = () => drawCard(null);
      img.src = currentTrack.coverUrl;
    } else {
      drawCard(null);
    }
  }, [open, currentTrack, template, includeTrans, selectedIndices, flatLines]);

  if (!open || !currentTrack) return null;

  const handleDownload = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const a = document.createElement('a');
    a.download = `${currentTrack.title}-lyric-card.png`;
    a.href = canvas.toDataURL('image/png');
    a.click();
    showToast('已导出歌词卡片');
  };

  const handleCopy = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.toBlob(async (blob) => {
      if (!blob) return;
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        showToast('已复制图片到剪贴板');
      } catch {
        handleDownload();
      }
    }, 'image/png');
  };

  return (
    <div className="win-modal-backdrop" onClick={() => setOpen(false)}>
      <div
        className="win-modal-card"
        style={{ width: 'min(820px, calc(100vw - 40px))', maxHeight: '86vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <span style={{ fontSize: 16, fontWeight: 700 }}>歌词卡片</span>
          <Button appearance="subtle" size="small" icon={<Dismiss16Regular />} onClick={() => setOpen(false)} />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 290px', gap: 18, minHeight: 0, flex: 1 }}>
          {/* Left: Line picker & template controls */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {(
                [
                  ['glass', '毛玻璃'],
                  ['vinyl', '黑胶'],
                  ['polaroid', '拍立得'],
                  ['minimal', '极简'],
                ] as const
              ).map(([id, label]) => (
                <Button
                  key={id}
                  size="small"
                  appearance={template === id ? 'primary' : 'secondary'}
                  onClick={() => setTemplate(id)}
                >
                  {label}
                </Button>
              ))}
              <Checkbox
                label="包含译文"
                checked={includeTrans}
                onChange={(_, d) => setIncludeTrans(Boolean(d.checked))}
              />
            </div>

            <div
              style={{
                flex: 1,
                overflowY: 'auto',
                border: '1px solid var(--win-stroke)',
                borderRadius: 8,
                padding: 8,
                maxHeight: 360,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              {flatLines.length === 0 ? (
                <div style={{ padding: 20, textAlign: 'center', fontSize: 13, color: 'var(--win-text-secondary)' }}>
                  当前歌曲暂无歌词
                </div>
              ) : (
                flatLines.map((line, i) => {
                  const checked = selectedIndices.includes(i);
                  return (
                    <button
                      key={`${line.startTime}_${i}`}
                      onClick={() => toggleIndex(i)}
                      style={{
                        textAlign: 'left',
                        padding: '7px 10px',
                        borderRadius: 6,
                        border: 'none',
                        cursor: 'pointer',
                        background: checked ? 'var(--win-nav-active)' : 'transparent',
                        color: checked ? 'var(--win-accent)' : 'var(--win-text-primary)',
                        fontSize: 13,
                      }}
                    >
                      <div>{line.text}</div>
                      {line.trans && (
                        <div style={{ fontSize: 11.5, opacity: 0.65 }}>{line.trans}</div>
                      )}
                    </button>
                  );
                })
              )}
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <Button appearance="primary" icon={<ArrowDownload16Regular />} onClick={handleDownload}>
                导出 PNG
              </Button>
              <Button appearance="secondary" icon={<Copy16Regular />} onClick={handleCopy}>
                复制图片
              </Button>
            </div>
          </div>

          {/* Right: Live preview */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <canvas
              ref={canvasRef}
              style={{
                width: 276,
                height: 368,
                borderRadius: 12,
                boxShadow: '0 10px 30px rgba(0,0,0,0.28)',
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
