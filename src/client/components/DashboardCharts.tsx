import React, { useState } from 'react';
import type { DashboardSummary } from '../../shared/types.ts';

interface ActivityChartProps {
  data: DashboardSummary['listeningActivity'];
}

export const ListeningActivityBarChart: React.FC<ActivityChartProps> = ({ data }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const maxVal = Math.max(4, ...data.map((d) => d.count));
  const yTicks = 4;
  const step = Math.max(1, Math.ceil(maxVal / yTicks));
  const niceMax = step * yTicks;
  const ticks = Array.from({ length: yTicks + 1 }, (_, i) => i * step);

  const labelSkip = data.length > 45 ? Math.ceil(data.length / 8) : data.length > 20 ? Math.ceil(data.length / 10) : data.length > 12 ? 2 : 1;
  const hovered = hoveredIdx !== null ? data[hoveredIdx] : null;

  return (
    <div className="relative w-full">
      <div className="flex gap-2">
        {/* Y-axis ticks */}
        <div className="relative w-8 h-[200px] md:h-[300px] shrink-0" aria-hidden="true">
          {ticks.map((val) => (
            <span
              key={val}
              className="absolute right-0 translate-y-1/2 text-[11px] leading-none font-mono text-ink-muted tabular-nums"
              style={{ bottom: `${(val / niceMax) * 100}%` }}
            >
              {val}
            </span>
          ))}
        </div>

        {/* Plot */}
        <div
          className="relative flex-1 min-w-0 h-[200px] md:h-[300px]"
          role="img"
          aria-label={`Listening activity bar chart: ${data.length} days, peak ${maxVal} plays per day. Zero days are solid ticks; days before your first scrobble are dashed.`}
        >
          {/* Grid lines */}
          <div className="absolute inset-0 flex flex-col justify-between pointer-events-none" aria-hidden="true">
            {ticks
              .slice()
              .reverse()
              .map((val) => (
                <span
                  key={val}
                  className={`block w-full border-t ${
                    val === 0 ? 'border-chart-axis/40' : 'border-chart-grid'
                  }`}
                />
              ))}
          </div>

          {/* Bars */}
          <div className="relative h-full flex items-end gap-[2px]">
            {data.map((d, idx) => {
              const isHovered = hoveredIdx === idx;
              const pct = Math.max(1.5, (d.count / niceMax) * 100);
              return (
                <div
                  key={d.date}
                  className="group relative flex-1 h-full min-w-0 flex items-end justify-center"
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onMouseLeave={() => setHoveredIdx(null)}
                >
                  <span
                    className="absolute inset-0 transition-colors"
                    style={{ backgroundColor: isHovered ? 'var(--color-chart-hover)' : 'transparent' }}
                    aria-hidden="true"
                  />
                  {d.count > 0 ? (
                    <span
                      className={`nc-bar-grow relative w-full max-w-[34px] rounded-none transition-colors ${
                        isHovered ? 'bg-accent-hover' : 'bg-accent'
                      }`}
                      style={
                        {
                          height: `${pct}%`,
                          '--nc-delay': `${Math.min(idx * 14, 460)}ms`,
                        } as React.CSSProperties
                      }
                    />
                  ) : d.isMissing ? (
                    <span
                      className="relative w-full max-w-[34px] border-t border-dashed border-chart-missing"
                      style={{ height: '2px' }}
                    />
                  ) : (
                    <span className="relative w-full max-w-[34px] bg-chart-zero" style={{ height: '3px' }} />
                  )}
                </div>
              );
            })}
          </div>

          {/* Hover readout */}
          {hovered && (
            <div
              role="status"
              aria-live="polite"
              className="pointer-events-none absolute top-0 right-0 z-10 inline-flex items-center gap-2 h-7 px-2 bg-surface border border-border-strong rounded-[2px] text-[12px] font-mono text-ink tabular-nums shadow-[var(--shadow-float)]"
            >
              <span className="text-ink-muted">{hovered.date}</span>
              <span className="font-semibold">
                {hovered.count > 0
                  ? `${hovered.count} plays`
                  : hovered.isMissing
                  ? 'Before first scrobble'
                  : 'No plays'}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* X-axis labels */}
      <div className="flex gap-[2px] pl-10 mt-1.5 overflow-hidden" aria-hidden="true">
        {data.map((d, idx) => (
          <span
            key={d.date}
            className={`flex-1 min-w-0 text-center text-[11px] leading-none font-mono text-ink-muted whitespace-nowrap ${
              idx % labelSkip !== 0 ? 'invisible' : idx % (labelSkip * 2) !== 0 ? 'hidden sm:block' : ''
            }`}
          >
            {d.label}
          </span>
        ))}
      </div>
    </div>
  );
};

interface ActiveHourChartProps {
  data: DashboardSummary['activeHours'];
}

export const MostActiveHourCircularChart: React.FC<ActiveHourChartProps> = ({ data }) => {
  const [hoveredHour, setHoveredHour] = useState<number | null>(null);

  const size = 200;
  const cx = size / 2;
  const cy = size / 2;
  const innerR = 28;
  const outerMaxR = 72;
  const maxCount = Math.max(1, ...data.map((d) => d.count));

  const active = hoveredHour !== null ? data[hoveredHour] : null;
  const peak = data.reduce(
    (best, cur) => (cur.count > best.count ? cur : best),
    data[0] ?? { hour: 0, label: '00:00', count: 0, share: 0 }
  );

  const readout = active
    ? `${active.label} · ${active.count} plays`
    : peak.count > 0
    ? `Peak ${peak.label} · ${peak.count} plays`
    : 'No plays in range';

  return (
    <div className="flex flex-col items-center gap-2">
      <svg
        viewBox={`0 0 ${size} ${size}`}
        className="w-[200px] h-[200px] block shrink-0"
        role="img"
        aria-label={`24-hour listening rhythm. ${readout}.`}
      >
        <circle cx={cx} cy={cy} r={innerR} fill="none" stroke="var(--color-border)" strokeWidth={1} />
        <circle
          cx={cx}
          cy={cy}
          r={(innerR + outerMaxR) / 2}
          fill="none"
          stroke="var(--color-chart-grid)"
          strokeWidth={1}
        />
        <circle
          cx={cx}
          cy={cy}
          r={outerMaxR}
          fill="none"
          stroke="var(--color-border)"
          strokeWidth={1}
          strokeDasharray="2 3"
        />

        {data.map((d) => {
          const angleDeg = d.hour * 15 - 90;
          const angleRad = (angleDeg * Math.PI) / 180;
          const barLen = d.count === 0 ? 2 : 4 + (d.count / maxCount) * (outerMaxR - innerR - 4);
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
                pathLength={1}
                className={d.count > 0 ? 'nc-line-draw' : undefined}
                style={{ '--nc-delay': `${d.hour * 14}ms` } as React.CSSProperties}
                stroke={
                  d.count === 0
                    ? 'var(--color-chart-zero)'
                    : isHovered || isPeak
                    ? 'var(--color-accent-hover)'
                    : 'var(--color-chart-1)'
                }
                strokeWidth={isHovered || isPeak ? 5 : 3.5}
                strokeLinecap="butt"
              />
            </g>
          );
        })}

        {[
          { label: '00', x: cx, y: cy - outerMaxR - 6, anchor: 'middle' as const },
          { label: '06', x: cx + outerMaxR + 6, y: cy + 4, anchor: 'start' as const },
          { label: '12', x: cx, y: cy + outerMaxR + 14, anchor: 'middle' as const },
          { label: '18', x: cx - outerMaxR - 6, y: cy + 4, anchor: 'end' as const },
        ].map((lbl) => (
          <text
            key={lbl.label}
            x={lbl.x}
            y={lbl.y}
            textAnchor={lbl.anchor}
            fill="var(--color-ink-muted)"
            fontSize={12}
            fontFamily="var(--font-mono)"
          >
            {lbl.label}
          </text>
        ))}
      </svg>
      <div
        role="status"
        aria-live="polite"
        className="text-[12px] font-mono text-ink-muted tabular-nums text-center"
      >
        {readout}
      </div>
    </div>
  );
};
