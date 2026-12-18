import React from 'react';
import { createColorResolver } from '../color/resolver.ts';
import { VizSvgFrame } from '../shared/VizSvgFrame.tsx';
import { computeBoxStats } from '../shared/geometry.ts';
import { fitLabelToWidth } from '../shared/labels.ts';
import { computeNiceTicks, formatCompactNumber, linearScale } from '../shared/scales.ts';
import { VIZ_FONT_MONO } from '../shared/theme.ts';
import type { VizModelProps } from '../shared/types.ts';

const BoxPlotChart: React.FC<VizModelProps> = ({
  width,
  height,
  mode,
  query,
  encoding,
  result,
  palette,
  colorResolver,
  accessibleDescription,
  svgRef,
  onHover,
}) => {
  const resolver = React.useMemo(
    () => colorResolver ?? createColorResolver(palette, query, result),
    [colorResolver, palette, query, result]
  );
  const dists = result.distributions.slice(0, mode === 'compact' ? 6 : 8);
  const computed = dists.map((d) => ({
    raw: d,
    stats: d.values.length > 0 ? computeBoxStats(d.values) : {
      min: d.min,
      q1: d.q1,
      median: d.median,
      q3: d.q3,
      max: d.max,
      whiskerLow: d.min,
      whiskerHigh: d.max,
      outliers: [] as number[],
    },
  }));

  const rawMin = Math.min(0, ...computed.map((c) => c.stats.min));
  const rawMax = Math.max(1, ...computed.map((c) => c.stats.max));
  const tickScale = computeNiceTicks(rawMin, rawMax, mode === 'compact' ? 3 : 5);

  const pad = {
    top: mode === 'compact' ? 16 : 22,
    right: mode === 'compact' ? 12 : 18,
    bottom: mode === 'compact' ? 30 : 40,
    left: mode === 'compact' ? 36 : 46,
  };
  const plotW = Math.max(40, width - pad.left - pad.right);
  const plotH = Math.max(40, height - pad.top - pad.bottom);

  const yFor = (v: number) =>
    linearScale(v, tickScale.min, tickScale.max, pad.top + plotH, pad.top);

  const step = plotW / Math.max(1, computed.length);
  const boxW = Math.max(10, Math.min(42, step * 0.52));

  return (
    <VizSvgFrame
      width={width}
      height={height}
      palette={palette}
      accessibleDescription={accessibleDescription}
      svgRef={svgRef}
    >
      {encoding.showGrid &&
        tickScale.ticks.map((tick) => {
          const y = yFor(tick);
          return (
            <g key={tick}>
              <line
                x1={pad.left}
                x2={pad.left + plotW}
                y1={y}
                y2={y}
                stroke={tick === 0 ? palette.ink : palette.grid}
                strokeWidth={tick === 0 ? 1.2 : 1}
              />
              <text
                x={pad.left - 7}
                y={y + 3.5}
                textAnchor="end"
                fill={palette.muted}
                fontFamily={VIZ_FONT_MONO}
                fontSize={9.5}
              >
                {formatCompactNumber(tick)}
              </text>
            </g>
          );
        })}

      {computed.map(({ raw, stats }, i) => {
        const cx = pad.left + i * step + step / 2;
        const yWLow = yFor(stats.whiskerLow);
        const yQ1 = yFor(stats.q1);
        const yMed = yFor(stats.median);
        const yQ3 = yFor(stats.q3);
        const yWHigh = yFor(stats.whiskerHigh);
        const col = resolver.resolveEntityColor(raw.colorKey || raw.category);

        return (
          <g
            key={raw.category}
            className="cursor-pointer"
            onMouseEnter={() =>
              encoding.showTooltips &&
              onHover({
                label: `${raw.category} (n=${raw.values.length})`,
                detail: `Min ${stats.min} · Q1 ${stats.q1} · Med ${stats.median} · Q3 ${stats.q3} · Max ${stats.max}`,
                swatch: col,
              })
            }
            onMouseLeave={() => onHover(null)}
          >
            <rect x={cx - step / 2} y={pad.top} width={step} height={plotH} fill="transparent" />
            <line x1={cx} x2={cx} y1={yWHigh} y2={yWLow} stroke={col} strokeWidth={1.5} />
            <line
              x1={cx - boxW * 0.34}
              x2={cx + boxW * 0.34}
              y1={yWHigh}
              y2={yWHigh}
              stroke={col}
              strokeWidth={1.5}
            />
            <line
              x1={cx - boxW * 0.34}
              x2={cx + boxW * 0.34}
              y1={yWLow}
              y2={yWLow}
              stroke={col}
              strokeWidth={1.5}
            />
            <rect
              x={cx - boxW / 2}
              y={Math.min(yQ3, yQ1)}
              width={boxW}
              height={Math.max(3, Math.abs(yQ1 - yQ3))}
              fill={col}
              fillOpacity={0.22}
              stroke={col}
              strokeWidth={1.5}
            />
            <line
              x1={cx - boxW / 2}
              x2={cx + boxW / 2}
              y1={yMed}
              y2={yMed}
              stroke={palette.ink}
              strokeWidth={2.4}
            />
            {stats.outliers.map((ov, oIdx) => (
              <circle
                key={`${oIdx}-${ov}`}
                cx={cx}
                cy={yFor(ov)}
                r={2.8}
                fill="none"
                stroke={col}
                strokeWidth={1.3}
              />
            ))}
            {encoding.showLabels && mode === 'expanded' && (
              <text
                x={cx}
                y={Math.max(pad.top + 9, yWHigh - 5)}
                textAnchor="middle"
                fill={palette.muted}
                fontFamily={VIZ_FONT_MONO}
                fontSize={8.5}
              >
                {formatCompactNumber(stats.median)}
              </text>
            )}
            <text
              x={cx}
              y={pad.top + plotH + 15}
              textAnchor="middle"
              fill={palette.muted}
              fontFamily={VIZ_FONT_MONO}
              fontSize={mode === 'compact' ? 8.5 : 9.5}
            >
              {fitLabelToWidth(raw.category, step * 0.9, mode === 'compact' ? 8.5 : 9.5)}
            </text>
          </g>
        );
      })}
    </VizSvgFrame>
  );
};

export default BoxPlotChart;
