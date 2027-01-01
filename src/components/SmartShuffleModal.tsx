import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Checkbox } from '@fluentui/react-components';
import {
  ArrowClockwise16Regular,
  Dismiss16Regular,
  MusicNote220Regular,
} from '@fluentui/react-icons';
import { audioEngine } from '../services/audioEngine';
import { usePlayerStore } from '../store/playerStore';
import type { SmartShuffleDims, Track } from '../types/music';
import { buildSmartShuffleOrder, describeSmartShuffleDims } from '../utils/smartShuffle';

const GRID_CELLS = 8;

const QUADRANT_COLORS = {
  topLeft: '#0ea5e9',     // 冷门跳跃 · 青蓝
  topRight: '#f59e0b',    // 热门跳跃 · 琥珀橙
  bottomLeft: '#10b981',  // 冷门顺滑 · 薄荷绿
  bottomRight: '#8b5cf6', // 常听顺滑 · 紫罗兰
};

function getCoordinateColor(familiarity: number, styleJump: number): string {
  if (Math.abs(familiarity) < 0.14 && Math.abs(styleJump) < 0.14) {
    return 'var(--win-accent)';
  }
  if (styleJump >= 0) {
    return familiarity < 0 ? QUADRANT_COLORS.topLeft : QUADRANT_COLORS.topRight;
  }
  return familiarity < 0 ? QUADRANT_COLORS.bottomLeft : QUADRANT_COLORS.bottomRight;
}

const PRESETS: Array<{ label: string; familiarity: number; styleJump: number }> = [
  { label: '均衡', familiarity: 0, styleJump: 0 },
  { label: '风格顺滑', familiarity: 0, styleJump: -0.82 },
  { label: '冷门探索', familiarity: -0.78, styleJump: 0.25 },
  { label: '热门常听', familiarity: 0.82, styleJump: -0.25 },
  { label: '风格跳跃', familiarity: 0, styleJump: 0.84 },
];

export const SmartShuffleModal: React.FC = () => {
  const open = usePlayerStore((s) => s.smartShuffleModalOpen);
  const setOpen = usePlayerStore((s) => s.setSmartShuffleModalOpen);
  const darkMode = usePlayerStore((s) => s.darkMode);
  const storedDims = usePlayerStore((s) => s.smartShuffleDims);
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const recentTracks = usePlayerStore((s) => s.recentTracks);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);
  const listeningStats = usePlayerStore((s) => s.listeningStats);

  const [draft, setDraft] = useState<SmartShuffleDims>(storedDims);
  const [flowScores, setFlowScores] = useState<Record<string, number>>({});
  const [previewSeed, setPreviewSeed] = useState<number>(() => Math.floor(Math.random() * 1e9));
  const [dragging, setDragging] = useState(false);
  const [applying, setApplying] = useState(false);
  const padRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setDraft({
      familiarity: storedDims.familiarity ?? 0,
      styleJump: storedDims.styleJump ?? 0,
      showOriginalOrder: Boolean(storedDims.showOriginalOrder),
    });
    setPreviewSeed(Math.floor(Math.random() * 1e9));
    audioEngine
      .fetchFlowScoresForQueue()
      .then(setFlowScores)
      .catch(() => setFlowScores({}));
  }, [open, storedDims]);

  const playCounts = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [id, entry] of Object.entries(listeningStats?.tracks || {})) {
      out[id] = entry?.playCount || 0;
    }
    return out;
  }, [listeningStats]);

  const likedSet = useMemo(() => new Set(likedTrackIds), [likedTrackIds]);
  const recentIds = useMemo(() => recentTracks.map((t) => t.id), [recentTracks]);

  const previewItems = useMemo<Array<{ track: Track; isCurrent: boolean }>>(() => {
    if (queue.length === 0) return [];
    const anchor = currentIndex >= 0 && currentIndex < queue.length ? currentIndex : 0;
    if (draft.showOriginalOrder) {
      return queue.map((track, idx) => ({
        track,
        isCurrent: Boolean(currentTrack && track.id === currentTrack.id) || idx === anchor,
      }));
    }
    const order = buildSmartShuffleOrder(queue, anchor, {
      recentTrackIds: recentIds,
      dims: draft,
      flowScores,
      playCounts,
      likedIds: likedSet,
      seed: previewSeed,
    });
    const upcoming = order
      .filter((idx) => idx !== anchor)
      .map((idx) => queue[idx])
      .filter((t): t is Track => Boolean(t));
    if (upcoming.length === 0 && queue[anchor]) {
      return [{ track: queue[anchor], isCurrent: true }];
    }
    return upcoming.map((track) => ({ track, isCurrent: false }));
  }, [queue, currentIndex, currentTrack, draft, recentIds, flowScores, playCounts, likedSet, previewSeed]);

  const updateFromPointer = useCallback((clientX: number, clientY: number) => {
    const el = padRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((clientY - rect.top) / rect.height) * 2 - 1);
    setDraft((prev) => ({
      ...prev,
      familiarity: Math.max(-1, Math.min(1, Number(nx.toFixed(3)))),
      styleJump: Math.max(-1, Math.min(1, Number(ny.toFixed(3)))),
    }));
  }, []);

  if (!open) return null;

  const dotLeftPct = ((draft.familiarity + 1) / 2) * 100;
  const dotTopPct = ((1 - draft.styleJump) / 2) * 100;
  const dimSummary = describeSmartShuffleDims(draft);
  const activeTone = getCoordinateColor(draft.familiarity, draft.styleJump);
  const styleReadout =
    Math.abs(draft.styleJump) < 0.06
      ? '风格均衡'
      : draft.styleJump < 0
      ? `相似 ${Math.round(Math.abs(draft.styleJump) * 100)}%`
      : `跳跃 ${Math.round(Math.abs(draft.styleJump) * 100)}%`;
  const famReadout =
    Math.abs(draft.familiarity) < 0.06
      ? '频次均衡'
      : draft.familiarity > 0
      ? `常听 ${Math.round(Math.abs(draft.familiarity) * 100)}%`
      : `极少听 ${Math.round(Math.abs(draft.familiarity) * 100)}%`;

  const handleConfirm = async () => {
    if (applying) return;
    setApplying(true);
    try {
      await audioEngine.applySmartShuffleDimensions(draft, previewSeed);
      setOpen(false);
    } finally {
      setApplying(false);
    }
  };

  return (
    <div
      className="win-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="智能随机维度"
      onClick={() => setOpen(false)}
    >
      <div
        className="win-card"
        style={{
          width: 'min(460px, 92vw)',
          maxHeight: '88vh',
          display: 'flex',
          flexDirection: 'column',
          padding: 0,
          overflow: 'hidden',
          borderRadius: 12,
          border: '1px solid var(--win-stroke-strong)',
          background: darkMode ? '#222328' : '#fafbfc',
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.38)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Fluent Dialog Title Bar */}
        <div
          style={{
            padding: '14px 18px 10px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            borderBottom: '1px solid var(--win-stroke)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 15.5, fontWeight: 600, color: 'var(--win-text-primary)' }}>
              智能随机维度
            </span>
            <span
              className="win-status-pill"
              style={{
                background: `color-mix(in srgb, ${activeTone} 16%, transparent)`,
                color: activeTone,
                border: `1px solid color-mix(in srgb, ${activeTone} 32%, transparent)`,
              }}
            >
              {dimSummary}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <Button
              appearance="subtle"
              size="small"
              icon={<ArrowClockwise16Regular />}
              title="重置为均衡"
              onClick={() =>
                setDraft((prev) => ({ ...prev, familiarity: 0, styleJump: 0 }))
              }
            />
            <Button
              appearance="subtle"
              size="small"
              icon={<Dismiss16Regular />}
              onClick={() => setOpen(false)}
            />
          </div>
        </div>

        {/* Preview Header + Original Order Toggle */}
        <div
          style={{
            padding: '8px 18px 4px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <Checkbox
            size="medium"
            label="展示歌单原始顺序"
            checked={Boolean(draft.showOriginalOrder)}
            onChange={(_, d) =>
              setDraft((prev) => ({ ...prev, showOriginalOrder: Boolean(d.checked) }))
            }
          />
          <span
            style={{
              fontSize: 11.5,
              color: 'var(--win-text-tertiary)',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            共 {previewItems.length} 首
          </span>
        </div>

        {/* Live Upcoming Preview List */}
        <div
          style={{
            height: 204,
            overflowY: 'auto',
            padding: '4px 12px 10px',
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          {previewItems.length === 0 ? (
            <div
              style={{
                height: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 13,
                color: 'var(--win-text-secondary)',
              }}
            >
              暂无待播曲目
            </div>
          ) : (
            previewItems.slice(0, 30).map(({ track, isCurrent }, i) => (
              <div
                key={`${track.id}_${i}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '5px 8px',
                  borderRadius: 6,
                  background: isCurrent ? 'var(--win-accent-soft)' : 'transparent',
                }}
              >
                <span
                  style={{
                    width: 20,
                    textAlign: 'right',
                    fontSize: 11.5,
                    fontVariantNumeric: 'tabular-nums',
                    color: isCurrent ? 'var(--win-accent)' : 'var(--win-text-tertiary)',
                    flexShrink: 0,
                  }}
                >
                  {i + 1}
                </span>
                <div
                  className="win-track-cover"
                  style={{ width: 28, height: 28, borderRadius: 4, flexShrink: 0 }}
                >
                  {track.coverUrl ? (
                    <img src={track.coverUrl} alt={track.title} loading="lazy" />
                  ) : (
                    <MusicNote220Regular />
                  )}
                </div>
                <div className="win-ellipsis" style={{ flex: 1, minWidth: 0, fontSize: 13 }}>
                  <span
                    style={{
                      fontWeight: isCurrent ? 600 : 500,
                      color: isCurrent ? 'var(--win-accent)' : 'var(--win-text-primary)',
                    }}
                  >
                    {track.title}
                  </span>
                  <span
                    style={{
                      color: 'var(--win-text-secondary)',
                      marginLeft: 6,
                      fontSize: 12,
                    }}
                  >
                    {track.artist}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Fluent 2D Coordinate System */}
        <div
          style={{
            padding: '12px 18px 14px',
            borderTop: '1px solid var(--win-stroke)',
            background: 'color-mix(in srgb, var(--win-text-primary) 2.5%, transparent)',
          }}
        >
          {/* Quick Presets */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              marginBottom: 10,
              flexWrap: 'wrap',
            }}
          >
            {PRESETS.map((p) => {
              const active =
                Math.abs(draft.familiarity - p.familiarity) < 0.14 &&
                Math.abs(draft.styleJump - p.styleJump) < 0.14;
              return (
                <button
                  key={p.label}
                  type="button"
                  className={`win-pivot-btn ${active ? 'active' : ''}`}
                  style={{ padding: '3px 10px', fontSize: 11.5 }}
                  onClick={() =>
                    setDraft((prev) => ({
                      ...prev,
                      familiarity: p.familiarity,
                      styleJump: p.styleJump,
                    }))
                  }
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <div
            style={{
              textAlign: 'center',
              fontSize: 12,
              fontWeight: 600,
              color: draft.styleJump > 0.2 ? 'var(--win-accent)' : 'var(--win-text-primary)',
              marginBottom: 6,
            }}
          >
            风格跳跃
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 44,
                textAlign: 'right',
                fontSize: 12,
                fontWeight: draft.familiarity < -0.2 ? 600 : 500,
                color:
                  draft.familiarity < -0.2 ? 'var(--win-accent)' : 'var(--win-text-secondary)',
                flexShrink: 0,
              }}
            >
              极少听
            </div>

            <div
              ref={padRef}
              role="slider"
              aria-label="智能随机二维调节盘"
              aria-valuetext={`${styleReadout}，${famReadout}`}
              tabIndex={0}
              onDoubleClick={() =>
                setDraft((prev) => ({ ...prev, familiarity: 0, styleJump: 0 }))
              }
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                setDragging(true);
                updateFromPointer(e.clientX, e.clientY);
              }}
              onPointerMove={(e) => {
                if (!dragging) return;
                updateFromPointer(e.clientX, e.clientY);
              }}
              onPointerUp={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
                setDragging(false);
              }}
              onPointerCancel={() => setDragging(false)}
              style={{
                position: 'relative',
                flex: 1,
                height: 204,
                borderRadius: 10,
                overflow: 'hidden',
                cursor: dragging ? 'grabbing' : 'crosshair',
                touchAction: 'none',
                userSelect: 'none',
                backgroundImage: `
                  radial-gradient(circle at 0% 0%, color-mix(in srgb, ${QUADRANT_COLORS.topLeft} 15%, transparent) 0%, transparent 56%),
                  radial-gradient(circle at 100% 0%, color-mix(in srgb, ${QUADRANT_COLORS.topRight} 15%, transparent) 0%, transparent 56%),
                  radial-gradient(circle at 0% 100%, color-mix(in srgb, ${QUADRANT_COLORS.bottomLeft} 15%, transparent) 0%, transparent 56%),
                  radial-gradient(circle at 100% 100%, color-mix(in srgb, ${QUADRANT_COLORS.bottomRight} 15%, transparent) 0%, transparent 56%),
                  radial-gradient(circle at ${dotLeftPct}% ${dotTopPct}%, color-mix(in srgb, ${activeTone} 24%, transparent) 0%, transparent 48%),
                  linear-gradient(to right, color-mix(in srgb, var(--win-stroke) 70%, transparent) 1px, transparent 1px),
                  linear-gradient(to bottom, color-mix(in srgb, var(--win-stroke) 70%, transparent) 1px, transparent 1px)
                `,
                backgroundSize: `100% 100%, 100% 100%, 100% 100%, 100% 100%, 100% 100%, ${100 / GRID_CELLS}% ${100 / GRID_CELLS}%, ${100 / GRID_CELLS}% ${100 / GRID_CELLS}%`,
                backgroundColor: darkMode ? '#18191e' : '#f3f4f7',
                border: '1px solid var(--win-stroke)',
              }}
            >
              {/* Primary X & Y Center Axes */}
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  top: '50%',
                  height: 1,
                  background: 'color-mix(in srgb, var(--win-text-primary) 16%, transparent)',
                  pointerEvents: 'none',
                }}
              />
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  left: '50%',
                  width: 1,
                  background: 'color-mix(in srgb, var(--win-text-primary) 16%, transparent)',
                  pointerEvents: 'none',
                }}
              />

              {/* Concentric Reference Rings */}
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: '50%',
                  top: '50%',
                  width: 82,
                  height: 82,
                  transform: 'translate(-50%, -50%)',
                  borderRadius: '50%',
                  border: '1px dashed color-mix(in srgb, var(--win-text-primary) 13%, transparent)',
                  pointerEvents: 'none',
                }}
              />
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: '50%',
                  top: '50%',
                  width: 156,
                  height: 156,
                  transform: 'translate(-50%, -50%)',
                  borderRadius: '50%',
                  border: '1px dashed color-mix(in srgb, var(--win-text-primary) 10%, transparent)',
                  pointerEvents: 'none',
                }}
              />

              {/* Center Origin Dot */}
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: '50%',
                  top: '50%',
                  width: 6,
                  height: 6,
                  transform: 'translate(-50%, -50%)',
                  borderRadius: '50%',
                  background: 'color-mix(in srgb, var(--win-text-primary) 26%, transparent)',
                  pointerEvents: 'none',
                }}
              />

              {/* Subtle Four-Quadrant Color-Coded Watermarks */}
              <span
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  top: 7,
                  left: 9,
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: QUADRANT_COLORS.topLeft,
                  opacity: 0.78,
                  pointerEvents: 'none',
                }}
              >
                冷门跳跃
              </span>
              <span
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  top: 7,
                  right: 9,
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: QUADRANT_COLORS.topRight,
                  opacity: 0.78,
                  pointerEvents: 'none',
                }}
              >
                热门跳跃
              </span>
              <span
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  bottom: 7,
                  left: 9,
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: QUADRANT_COLORS.bottomLeft,
                  opacity: 0.78,
                  pointerEvents: 'none',
                }}
              >
                冷门顺滑
              </span>
              <span
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  bottom: 7,
                  right: 9,
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: QUADRANT_COLORS.bottomRight,
                  opacity: 0.78,
                  pointerEvents: 'none',
                }}
              >
                常听顺滑
              </span>

              {/* Dynamic Crosshair Guide Lines */}
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  top: `${dotTopPct}%`,
                  height: 1,
                  background: `color-mix(in srgb, ${activeTone} 48%, transparent)`,
                  pointerEvents: 'none',
                }}
              />
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  left: `${dotLeftPct}%`,
                  width: 1,
                  background: `color-mix(in srgb, ${activeTone} 48%, transparent)`,
                  pointerEvents: 'none',
                }}
              />

              {/* Outer Halo + Fluent Thumb */}
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: `${dotLeftPct}%`,
                  top: `${dotTopPct}%`,
                  width: 56,
                  height: 56,
                  transform: 'translate(-50%, -50%)',
                  borderRadius: '50%',
                  background: `color-mix(in srgb, ${activeTone} 22%, transparent)`,
                  pointerEvents: 'none',
                  transition: dragging ? 'none' : 'left 0.14s ease-out, top 0.14s ease-out',
                }}
              />
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: `${dotLeftPct}%`,
                  top: `${dotTopPct}%`,
                  width: 22,
                  height: 22,
                  transform: 'translate(-50%, -50%)',
                  borderRadius: '50%',
                  background: activeTone,
                  border: '3px solid var(--win-card-bg)',
                  boxShadow: `0 2px 12px color-mix(in srgb, ${activeTone} 55%, transparent)`,
                  pointerEvents: 'none',
                  transition: dragging ? 'none' : 'left 0.14s ease-out, top 0.14s ease-out',
                }}
              />
            </div>

            <div
              style={{
                width: 44,
                textAlign: 'left',
                fontSize: 12,
                fontWeight: draft.familiarity > 0.2 ? 600 : 500,
                color:
                  draft.familiarity > 0.2 ? 'var(--win-accent)' : 'var(--win-text-secondary)',
                flexShrink: 0,
              }}
            >
              最常听
            </div>
          </div>

          <div
            style={{
              textAlign: 'center',
              fontSize: 12,
              fontWeight: 600,
              color: draft.styleJump < -0.2 ? 'var(--win-accent)' : 'var(--win-text-primary)',
              marginTop: 6,
            }}
          >
            风格相似
          </div>

          {/* Fluent Footer */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              marginTop: 12,
              paddingTop: 10,
              borderTop: '1px solid var(--win-stroke)',
            }}
          >
            <span
              style={{
                fontSize: 11.5,
                color: 'var(--win-text-tertiary)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {styleReadout} · {famReadout}
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Button appearance="secondary" size="medium" onClick={() => setOpen(false)}>
                取消
              </Button>
              <Button
                appearance="primary"
                size="medium"
                disabled={applying}
                onClick={handleConfirm}
              >
                {applying ? '应用中…' : '确认'}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
