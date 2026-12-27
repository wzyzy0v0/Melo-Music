import React, { useMemo, useState } from 'react';
import type { TrendPoint, WeekdayStat } from '../../../utils/listeningReport';

/* ==================== 24h Polar Listening Clock (Stats.fm inspired) ==================== */

export const ListeningClockSvg: React.FC<{ hours: number[]; peakHour: number }> = ({
  hours,
  peakHour,
}) => {
  const [hovered, setHovered] = useState<number | null>(null);
  const maxVal = Math.max(1, ...hours);
  const total = hours.reduce((s, n) => s + n, 0);

  const cx = 120;
  const cy = 120;
  const innerR = 46;
  const maxLen = 52;

  const activeHour = hovered !== null ? hovered : total > 0 ? peakHour : null;
  const activeCount = activeHour !== null ? hours[activeHour] || 0 : 0;

  return (
    <div className="report-clock-wrap">
      <svg viewBox="0 0 240 240" className="report-clock-svg" role="img" aria-label="24小时听歌时钟">
        {/* Concentric guide rings */}
        <circle cx={cx} cy={cy} r={innerR} className="clock-ring" />
        <circle cx={cx} cy={cy} r={innerR + maxLen * 0.5} className="clock-ring is-dashed" />
        <circle cx={cx} cy={cy} r={innerR + maxLen} className="clock-ring" />

        {/* 24 radial rounded bars */}
        {hours.map((count, h) => {
          const angleDeg = h * 15 - 90;
          const angleRad = (angleDeg * Math.PI) / 180;
          const ratio = count > 0 ? count / maxVal : 0;
          const barLen = count > 0 ? 10 + ratio * (maxLen - 10) : 5;
          const x1 = cx + Math.cos(angleRad) * (innerR + 3);
          const y1 = cy + Math.sin(angleRad) * (innerR + 3);
          const x2 = cx + Math.cos(angleRad) * (innerR + 3 + barLen);
          const y2 = cy + Math.sin(angleRad) * (innerR + 3 + barLen);
          const isPeak = total > 0 && h === peakHour;
          const isHover = hovered === h;

          return (
            <line
              key={h}
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              strokeWidth={isHover ? 9 : 7}
              strokeLinecap="round"
              className={`clock-spoke ${count === 0 ? 'is-empty' : ''} ${
                isPeak ? 'is-peak' : ''
              } ${isHover ? 'is-hover' : ''}`}
              style={
                count > 0 && !isPeak && !isHover
                  ? { opacity: 0.34 + ratio * 0.58 }
                  : undefined
              }
              onMouseEnter={() => setHovered(h)}
              onMouseLeave={() => setHovered(null)}
            />
          );
        })}

        {/* Cardinal clock labels */}
        <text x={cx} y={14} textAnchor="middle" className="clock-tick">00</text>
        <text x={228} y={cy + 4} textAnchor="end" className="clock-tick">06</text>
        <text x={cx} y={232} textAnchor="middle" className="clock-tick">12</text>
        <text x={12} y={cy + 4} textAnchor="start" className="clock-tick">18</text>

        {/* Center readout */}
        <text x={cx} y={cy - 4} textAnchor="middle" className="clock-center-hour">
          {activeHour !== null ? `${String(activeHour).padStart(2, '0')}:00` : '--:--'}
        </text>
        <text x={cx} y={cy + 16} textAnchor="middle" className="clock-center-sub">
          {activeHour !== null
            ? `${activeCount} 次${hovered === null ? ' · 峰值' : ''}`
            : '暂无时段'}
        </text>
      </svg>
    </div>
  );
};

/* ==================== Smooth Area Trend Chart (crisp HTML axes + non-distorted SVG) ==================== */

function computeYAxisTicks(maxVal: number): number[] {
  if (maxVal <= 2) return [0, 1, 2];
  if (maxVal <= 4) return [0, 2, 4];
  const top = Math.ceil(maxVal / 2) * 2;
  return [0, Math.round(top / 2), top];
}

function pickXAxisIndices(length: number, maxLabels = 7): number[] {
  if (length <= 0) return [];
  if (length <= maxLabels) return Array.from({ length }, (_, i) => i);
  const step = Math.ceil((length - 1) / (maxLabels - 1));
  const indices: number[] = [];
  for (let i = 0; i < length; i += step) {
    indices.push(i);
  }
  const lastIdx = length - 1;
  if (indices[indices.length - 1] !== lastIdx) {
    const prev = indices[indices.length - 1];
    // Prevent crowding/overlapping the final label (e.g. 12/26 and 12/27)
    if (lastIdx - prev < Math.max(2, Math.ceil(step * 0.65))) {
      indices[indices.length - 1] = lastIdx;
    } else {
      indices.push(lastIdx);
    }
  }
  return indices;
}

export const TrendAreaChartSvg: React.FC<{ data: TrendPoint[] }> = ({ data }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const gradId = useMemo(() => `trend-grad-${Math.random().toString(36).slice(2, 8)}`, []);

  const hasAnyPlays = useMemo(() => data.some((d) => d.plays > 0), [data]);
  const rawMax = useMemo(() => Math.max(0, ...data.map((d) => d.plays)), [data]);
  const yTicks = useMemo(() => computeYAxisTicks(rawMax), [rawMax]);
  const axisMax = yTicks[yTicks.length - 1] || 2;

  const vw = 1000;
  const vh = 160;
  const padT = 12;
  const padB = 6;
  const innerH = vh - padT - padB;

  const coords = useMemo(() => {
    if (data.length === 0) return [];
    const step = data.length > 1 ? vw / (data.length - 1) : 0;
    return data.map((d, i) => ({
      idx: i,
      x: data.length > 1 ? i * step : vw / 2,
      y: padT + innerH - (d.plays / axisMax) * innerH,
      xPct: data.length > 1 ? (i / (data.length - 1)) * 100 : 50,
      yPct: ((padT + innerH - (d.plays / axisMax) * innerH) / vh) * 100,
      ...d,
    }));
  }, [data, innerH, axisMax]);

  const peakPt = useMemo(() => {
    if (!hasAnyPlays || coords.length === 0) return null;
    return coords.reduce((best, cur) => (cur.plays > best.plays ? cur : best), coords[0]);
  }, [coords, hasAnyPlays]);

  const linePath = useMemo(() => {
    if (coords.length === 0) return '';
    if (coords.length === 1) return `M ${coords[0].x} ${coords[0].y}`;
    let d = `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
    for (let i = 0; i < coords.length - 1; i++) {
      const p0 = coords[i];
      const p1 = coords[i + 1];
      const mx = (p0.x + p1.x) / 2;
      d += ` C ${mx.toFixed(1)} ${p0.y.toFixed(1)}, ${mx.toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
    }
    return d;
  }, [coords]);

  const areaPath =
    coords.length > 0
      ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padT + innerH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padT + innerH).toFixed(1)} Z`
      : '';

  const xLabelIndices = useMemo(() => pickXAxisIndices(data.length, 7), [data.length]);
  const hoverPt = hoverIdx !== null ? coords[hoverIdx] : null;

  if (!hasAnyPlays) {
    return (
      <div className="report-trend-empty">
        当前周期暂无按日趋势记录，播放歌曲后将自动绘制你的聆听曲线
      </div>
    );
  }

  return (
    <div className="report-trend-shell">
      <div className="report-trend-body">
        {/* Crisp HTML Y-axis labels */}
        <div className="report-trend-yaxis">
          {[...yTicks].reverse().map((val) => (
            <span key={val}>{val}</span>
          ))}
        </div>

        {/* Plot Area */}
        <div className="report-trend-plot" onMouseLeave={() => setHoverIdx(null)}>
          {/* Horizontal grid lines */}
          <div className="report-trend-grid" aria-hidden="true">
            {yTicks.map((val) => (
              <div key={val} className="report-trend-grid-row" />
            ))}
          </div>

          <svg
            viewBox={`0 0 ${vw} ${vh}`}
            preserveAspectRatio="none"
            className="report-trend-svg"
          >
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--win-accent)" stopOpacity="0.32" />
                <stop offset="100%" stopColor="var(--win-accent)" stopOpacity="0.02" />
              </linearGradient>
            </defs>
            {areaPath && <path d={areaPath} fill={`url(#${gradId})`} />}
            {linePath && (
              <path
                d={linePath}
                className="trend-line-stroke"
                vectorEffect="non-scaling-stroke"
              />
            )}
          </svg>

          {/* Peak & hover indicators in HTML so dots never distort */}
          {peakPt && hoverPt === null && (
            <span
              className="report-trend-dot is-peak"
              style={{ left: `${peakPt.xPct}%`, top: `${peakPt.yPct}%` }}
            />
          )}

          {hoverPt && (
            <>
              <span
                className="report-trend-cursor"
                style={{ left: `${hoverPt.xPct}%` }}
              />
              <span
                className="report-trend-dot is-active"
                style={{ left: `${hoverPt.xPct}%`, top: `${hoverPt.yPct}%` }}
              />
              <div
                className="report-trend-tooltip"
                style={{
                  left: `${Math.min(86, Math.max(14, hoverPt.xPct))}%`,
                }}
              >
                <strong>{hoverPt.date}</strong> · {hoverPt.plays} 次
              </div>
            </>
          )}

          {/* Scrub hit bands */}
          <div className="report-trend-hits">
            {coords.map((pt) => (
              <div
                key={pt.date}
                className="report-trend-hit"
                onMouseEnter={() => setHoverIdx(pt.idx)}
              />
            ))}
          </div>
        </div>
      </div>

      {/* Crisp HTML X-axis labels with anti-overlap spacing */}
      <div className="report-trend-xaxis">
        {xLabelIndices.map((idx, pos) => {
          const item = coords[idx];
          if (!item) return null;
          const isFirst = pos === 0;
          const isLast = pos === xLabelIndices.length - 1;
          return (
            <span
              key={item.date}
              className={`report-trend-xlabel ${isFirst ? 'is-first' : ''} ${
                isLast ? 'is-last' : ''
              }`}
              style={{ left: `${item.xPct}%` }}
            >
              {item.shortLabel}
            </span>
          );
        })}
      </div>
    </div>
  );
};

/* ==================== Weekday Bars (Mon - Sun) ==================== */

export const WeekdayBarsSvg: React.FC<{ weekdays: WeekdayStat[]; peakWeekday: number }> = ({
  weekdays,
  peakWeekday,
}) => {
  const maxVal = Math.max(1, ...weekdays.map((w) => w.plays));
  const total = weekdays.reduce((s, w) => s + w.plays, 0);

  return (
    <div className="report-weekday-chart">
      {weekdays.map((item) => {
        const pct = item.plays > 0 ? Math.max(14, Math.round((item.plays / maxVal) * 100)) : 5;
        const isPeak = total > 0 && item.day === peakWeekday;
        return (
          <div key={item.day} className="report-weekday-col" title={`周${item.label}：${item.plays} 次`}>
            <span className="report-weekday-val">{item.plays > 0 ? item.plays : ''}</span>
            <div className="report-weekday-track">
              <div
                className={`report-weekday-bar ${isPeak ? 'is-peak' : ''} ${
                  item.plays === 0 ? 'is-empty' : ''
                }`}
                style={{ height: `${pct}%` }}
              />
            </div>
            <span className={`report-weekday-label ${isPeak ? 'is-peak' : ''}`}>
              周{item.label}
            </span>
          </div>
        );
      })}
    </div>
  );
};

/* ==================== Circular Metric Ring (Replay inspired) ==================== */

export const MetricRingSvg: React.FC<{
  pct: number;
  label: string;
  valueText: string;
  accentColor?: string;
}> = ({ pct, label, valueText, accentColor = 'var(--win-accent)' }) => {
  const safe = Math.max(0, Math.min(100, pct));
  const r = 28;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ * (1 - safe / 100);

  return (
    <div className="report-ring-item">
      <div className="report-ring-svg-wrap">
        <svg viewBox="0 0 68 68" className="report-ring-svg">
          <circle cx="34" cy="34" r={r} className="metric-ring-bg" strokeWidth="6" />
          <circle
            cx="34"
            cy="34"
            r={r}
            className="metric-ring-fg"
            strokeWidth="6"
            strokeDasharray={circ}
            strokeDashoffset={dashOffset}
            style={{ stroke: accentColor }}
          />
        </svg>
        <span className="report-ring-val">{valueText}</span>
      </div>
      <span className="report-ring-label">{label}</span>
    </div>
  );
};
