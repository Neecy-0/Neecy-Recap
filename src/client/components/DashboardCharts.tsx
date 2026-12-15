import React, { useState } from 'react';
import type { DashboardSummary } from '../../shared/types.ts';

interface ActivityChartProps {
  data: DashboardSummary['listeningActivity'];
}

export const ListeningActivityBarChart: React.FC<ActivityChartProps> = ({ data }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const width = 760;
  const height = 160;
  const pad = { top: 15, right: 12, bottom: 25, left: 36 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const maxVal = Math.max(4, ...data.map((d) => d.count));
  const yTicks = 4;
  const step = Math.ceil(maxVal / yTicks);
  const niceMax = step * yTicks;

  const barStep = data.length > 0 ? plotW / data.length : plotW;
  const barW = Math.max(4, Math.min(34, barStep * 0.62));
  const labelSkip = data.length > 21 ? Math.ceil(data.length / 10) : data.length > 12 ? 2 : 1;

  const hovered = hoveredIdx !== null ? data[hoveredIdx] : null;

  return (
    <div className="relative w-full">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-[160px] block"
        role="img"
        aria-label="Listening activity bar chart showing daily scrobble counts and explicit zero or missing days"
      >
        {/* Y-axis gridlines */}
        {Array.from({ length: yTicks + 1 }).map((_, idx) => {
          const val = idx * step;
          const y = pad.top + plotH - (val / niceMax) * plotH;
          return (
            <g key={idx}>
              <line
                x1={pad.left}
                x2={width - pad.right}
                y1={y}
                y2={y}
                stroke={idx === 0 ? 'var(--neecap-chart-axis)' : 'var(--neecap-chart-grid)'}
                strokeWidth={idx === 0 ? 1.2 : 1}
              />
              <text
                x={pad.left - 8}
                y={y + 3.5}
                textAnchor="end"
                className="fill-[var(--neecap-muted)] text-[9px] font-mono"
              >
                {val}
              </text>
            </g>
          );
        })}

        {/* Bars */}
        {data.map((d, idx) => {
          const cx = pad.left + idx * barStep + barStep / 2;
          const barH = (d.count / niceMax) * plotH;
          const y = pad.top + plotH - barH;
          const isHovered = hoveredIdx === idx;

          return (
            <g
              key={d.date}
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
              className="cursor-pointer"
            >
              {/* Hover hit zone */}
              <rect
                x={pad.left + idx * barStep}
                y={pad.top}
                width={barStep}
                height={plotH}
                fill="var(--neecap-accent)"
                opacity={isHovered ? 0.55 : 0}
              />

              {d.count > 0 ? (
                <rect
                  x={cx - barW / 2}
                  y={y}
                  width={barW}
                  height={Math.max(2, barH)}
                  fill={isHovered ? 'var(--neecap-chart-hover)' : 'var(--neecap-chart)'}
                />
              ) : d.isMissing ? (
                <line
                  x1={cx - barW / 2}
                  x2={cx + barW / 2}
                  y1={pad.top + plotH - 3}
                  y2={pad.top + plotH - 3}
                  stroke="var(--neecap-chart-missing)"
                  strokeWidth={2}
                  strokeDasharray="3 3"
                />
              ) : (
                <rect
                  x={cx - barW / 2}
                  y={pad.top + plotH - 3}
                  width={barW}
                  height={3}
                  fill="var(--neecap-chart-zero)"
                />
              )}

              {idx % labelSkip === 0 && (
                <text
                  x={cx}
                  y={height - 8}
                  textAnchor="middle"
                  className="fill-[var(--neecap-muted)] text-[9px] font-mono"
                >
                  {d.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {hovered && (
        <div className="pointer-events-none absolute top-1 right-2 flex items-center gap-3 text-[11px] font-mono text-[#111111] dark:text-[#FFE8A3] bg-[#FFE8A3] dark:bg-[#3D3519] border border-[#111111] dark:border-[#FFE8A3] px-2.5 py-0.5">
          <span>{hovered.date}</span>
          <span className="font-semibold">
            {hovered.count > 0
              ? `${hovered.count} scrobbles`
              : hovered.isMissing
              ? 'Missing (pre-history)'
              : 'Zero (0)'}
          </span>
        </div>
      )}
    </div>
  );
};

interface ActiveHourChartProps {
  data: DashboardSummary['activeHours'];
}

export const MostActiveHourCircularChart: React.FC<ActiveHourChartProps> = ({ data }) => {
  const [hoveredHour, setHoveredHour] = useState<number | null>(null);

  const size = 270;
  const cx = size / 2;
  const cy = size / 2;
  const innerR = 38;
  const outerMaxR = 104;
  const maxCount = Math.max(1, ...data.map((d) => d.count));

  const active = hoveredHour !== null ? data[hoveredHour] : null;
  const peak = data.reduce(
    (best, cur) => (cur.count > best.count ? cur : best),
    data[0] ?? { hour: 0, label: '00:00', count: 0, share: 0 }
  );

  return (
    <div className="flex justify-center items-center h-[140px]">
      <svg
        viewBox={`0 0 ${size} ${size}`}
        className="w-[140px] h-[140px] block"
        role="img"
        aria-label="Most active hour 24-hour circular bar chart"
      >
        {/* Reference rings */}
        <circle cx={cx} cy={cy} r={innerR} fill="none" stroke="var(--neecap-chart-ring)" strokeWidth={1} />
        <circle cx={cx} cy={cy} r={(innerR + outerMaxR) / 2} fill="none" stroke="var(--neecap-chart-grid)" strokeWidth={1} />
        <circle cx={cx} cy={cy} r={outerMaxR} fill="none" stroke="var(--neecap-chart-ring)" strokeWidth={1} strokeDasharray="2 3" />

        {/* 24 radial bars */}
        {data.map((d) => {
          const angleDeg = d.hour * 15 - 90;
          const angleRad = (angleDeg * Math.PI) / 180;
          const barLen = d.count === 0 ? 3 : 6 + (d.count / maxCount) * (outerMaxR - innerR - 6);
          const x1 = cx + Math.cos(angleRad) * innerR;
          const y1 = cy + Math.sin(angleRad) * innerR;
          const x2 = cx + Math.cos(angleRad) * (innerR + barLen);
          const y2 = cy + Math.sin(angleRad) * (innerR + barLen);
          const isHovered = hoveredHour === d.hour;
          const isPeak = d.hour === peak.hour && d.count > 0;

          return (
            <g
              key={d.hour}
              onMouseEnter={() => setHoveredHour(d.hour)}
              onMouseLeave={() => setHoveredHour(null)}
              className="cursor-pointer"
            >
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={
                  d.count === 0
                    ? 'var(--neecap-chart-ring)'
                    : isHovered
                    ? 'var(--neecap-chart-hover)'
                    : 'var(--neecap-chart)'
                }
                strokeOpacity={d.count === 0 ? 1 : isHovered || isPeak ? 1 : 0.72}
                strokeWidth={isHovered || isPeak ? 6.5 : 4.5}
                strokeLinecap="butt"
              />
            </g>
          );
        })}

        {/* Cardinal hour labels */}
        {[
          { label: '00', x: cx, y: cy - outerMaxR - 9, anchor: 'middle' as const },
          { label: '06', x: cx + outerMaxR + 11, y: cy + 3, anchor: 'start' as const },
          { label: '12', x: cx, y: cy + outerMaxR + 15, anchor: 'middle' as const },
          { label: '18', x: cx - outerMaxR - 11, y: cy + 3, anchor: 'end' as const },
        ].map((lbl) => (
          <text
            key={lbl.label}
            x={lbl.x}
            y={lbl.y}
            textAnchor={lbl.anchor}
            className="fill-[var(--neecap-muted)] text-[9px] font-mono"
          >
            {lbl.label}
          </text>
        ))}

        {/* Center summary */}
        <text x={cx} y={cy - 2} textAnchor="middle" className="fill-[var(--neecap-ink)] text-[13px] font-mono font-semibold">
          {active ? active.label : peak.count > 0 ? peak.label : '—'}
        </text>
        <text x={cx} y={cy + 12} textAnchor="middle" className="fill-[var(--neecap-muted)] text-[9px] font-mono">
          {active ? `${active.count} plays` : peak.count > 0 ? `Peak (${peak.count})` : 'No plays'}
        </text>
      </svg>
    </div>
  );
};
