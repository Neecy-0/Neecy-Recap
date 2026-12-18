import React from 'react';
import { createColorResolver } from '../color/resolver.ts';
import { VizSvgFrame } from '../shared/VizSvgFrame.tsx';
import { computeAxisTickSkip, fitLabelToWidth } from '../shared/labels.ts';
import { computeNiceTicks, formatCompactNumber, linearScale, scaleValue } from '../shared/scales.ts';
import { VIZ_FONT_MONO } from '../shared/theme.ts';
import type { VizModelProps } from '../shared/types.ts';

const AreaChart: React.FC<VizModelProps> = ({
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
  const seriesColor = resolver.resolveSeriesColor();
  const rows = result.rows;
  const hasNegative = rows.some((r) => r.value < 0);
  const useLog = encoding.scaleType === 'log' && !hasNegative;

  const rawMin = hasNegative ? Math.min(0, ...rows.map((r) => r.value)) : 0;
  const rawMax = Math.max(1, ...rows.map((r) => (useLog ? Math.max(0, r.value) : r.value)));
  const tickScale = computeNiceTicks(rawMin, rawMax, mode === 'compact' ? 3 : 5);
  const domainMin = useLog ? 0 : tickScale.min;
  const domainMax = useLog ? Math.max(1, rawMax) : Math.max(domainMin + 1, tickScale.max);

  const pad = {
    top: mode === 'compact' ? 16 : 24,
    right: mode === 'compact' ? 14 : 22,
    bottom: mode === 'compact' ? 28 : 38,
    left: mode === 'compact' ? 38 : 48,
  };
  const plotW = Math.max(40, width - pad.left - pad.right);
  const plotH = Math.max(40, height - pad.top - pad.bottom);

  const yForValue = (v: number): number => {
    if (useLog) {
      return pad.top + plotH - scaleValue(v, domainMax, 'log') * plotH;
    }
    return linearScale(v, domainMin, domainMax, pad.top + plotH, pad.top);
  };

  const baselineY = Math.max(pad.top, Math.min(pad.top + plotH, yForValue(0)));
  const step = rows.length > 1 ? plotW / (rows.length - 1) : plotW;
  const pts = rows.map((r, i) => ({
    x: pad.left + (rows.length > 1 ? i * step : plotW / 2),
    y: yForValue(r.value),
    row: r,
    idx: i,
  }));

  const pathD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const areaD =
    pts.length > 1
      ? `${pathD} L ${pts[pts.length - 1].x.toFixed(1)} ${baselineY.toFixed(1)} L ${pts[0].x.toFixed(1)} ${baselineY.toFixed(1)} Z`
      : '';
  const skip = computeAxisTickSkip(rows.length, plotW, mode === 'compact' ? 54 : 68);
  const showPoints = rows.length <= (mode === 'compact' ? 20 : 36);
  const refY = yForValue(encoding.referenceValue);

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
          const y = yForValue(tick);
          if (y < pad.top - 4 || y > pad.top + plotH + 4) return null;
          const isZero = Math.abs(tick) < 1e-9;
          return (
            <g key={tick}>
              <line
                x1={pad.left}
                x2={pad.left + plotW}
                y1={y}
                y2={y}
                stroke={isZero ? palette.ink : palette.grid}
                strokeWidth={isZero ? 1.2 : 1}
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

      {areaD && (
        <path
          d={areaD}
          fill={seriesColor}
          fillOpacity={Math.min(0.28, encoding.opacity * 0.24)}
        />
      )}

      {pts.length > 1 && (
        <path
          d={pathD}
          fill="none"
          stroke={seriesColor}
          strokeWidth={Math.max(1.5, encoding.strokeWidth)}
          strokeOpacity={encoding.opacity}
          strokeLinejoin="round"
        />
      )}

      {encoding.showReferenceLine && refY >= pad.top && refY <= pad.top + plotH && (
        <g>
          <line
            x1={pad.left}
            x2={pad.left + plotW}
            y1={refY}
            y2={refY}
            stroke={palette.refLine}
            strokeDasharray="4 4"
            strokeWidth={1.4}
          />
          <text
            x={pad.left + plotW}
            y={Math.max(pad.top + 10, refY - 5)}
            textAnchor="end"
            fill={palette.refLine}
            fontFamily={VIZ_FONT_MONO}
            fontSize={9.5}
          >
            {encoding.referenceLabel || 'Target'}: {encoding.referenceValue}
          </text>
        </g>
      )}

      {pts.map((p) => {
        const hitW = Math.max(8, step);
        return (
          <g
            key={p.row.key}
            className="cursor-pointer"
            onMouseEnter={() =>
              encoding.showTooltips &&
              onHover({
                label: p.row.label,
                detail: `${p.row.value} (${p.row.share}% · ${p.row.rawCount} raw)`,
                swatch: p.row.isZero ? palette.zeroFill : seriesColor,
              })
            }
            onMouseLeave={() => onHover(null)}
          >
            <rect
              x={p.x - hitW / 2}
              y={pad.top}
              width={hitW}
              height={plotH}
              fill="transparent"
            />
            {showPoints && (
              <circle
                cx={p.x}
                cy={p.y}
                r={p.row.isZero ? 2.5 : 3.2}
                fill={p.row.isZero ? palette.zeroFill : seriesColor}
                stroke={palette.bg}
                strokeWidth={1}
              />
            )}
            {p.idx % skip === 0 && (
              <text
                x={p.x}
                y={pad.top + plotH + 15}
                textAnchor={p.idx === 0 && rows.length > 4 ? 'start' : p.idx === rows.length - 1 && rows.length > 4 ? 'end' : 'middle'}
                fill={palette.muted}
                fontFamily={VIZ_FONT_MONO}
                fontSize={mode === 'compact' ? 8.5 : 9.5}
              >
                {fitLabelToWidth(p.row.label, Math.max(46, step * skip * 0.9), 9)}
              </text>
            )}
          </g>
        );
      })}
    </VizSvgFrame>
  );
};

export default AreaChart;
