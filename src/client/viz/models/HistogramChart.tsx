import React from 'react';
import { createColorResolver } from '../color/resolver.ts';
import { VizSvgFrame } from '../shared/VizSvgFrame.tsx';
import { computeAxisTickSkip } from '../shared/labels.ts';
import { computeHistogramBins, computeNiceTicks, formatCompactNumber, linearScale } from '../shared/scales.ts';
import { VIZ_FONT_MONO } from '../shared/theme.ts';
import type { VizModelProps } from '../shared/types.ts';

const HistogramChart: React.FC<VizModelProps> = ({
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
  const vals = result.rows.map((r) => r.value).filter((v) => Number.isFinite(v));
  const maxBins = mode === 'compact' ? 6 : mode === 'standard' ? 10 : 14;
  const bins = computeHistogramBins(vals, maxBins);
  const maxBin = Math.max(1, ...bins.map((b) => b.count));
  const yScale = computeNiceTicks(0, maxBin, mode === 'compact' ? 3 : 4);

  const pad = {
    top: mode === 'compact' ? 16 : 22,
    right: mode === 'compact' ? 12 : 18,
    bottom: mode === 'compact' ? 28 : 38,
    left: mode === 'compact' ? 34 : 44,
  };
  const plotW = Math.max(40, width - pad.left - pad.right);
  const plotH = Math.max(40, height - pad.top - pad.bottom);
  const bw = plotW / Math.max(1, bins.length);
  const tickSkip = computeAxisTickSkip(bins.length, plotW, 56);

  const sortedVals = [...vals].sort((a, b) => a - b);
  const medianVal =
    sortedVals.length > 0
      ? sortedVals[Math.floor(sortedVals.length / 2)]
      : 0;
  const minEdge = bins[0]?.from ?? 0;
  const maxEdge = bins[bins.length - 1]?.to ?? 1;
  const medianX = linearScale(medianVal, minEdge, maxEdge, pad.left, pad.left + plotW);

  return (
    <VizSvgFrame
      width={width}
      height={height}
      palette={palette}
      accessibleDescription={accessibleDescription}
      svgRef={svgRef}
    >
      {encoding.showGrid &&
        yScale.ticks.map((tick) => {
          const y = linearScale(tick, 0, yScale.max, pad.top + plotH, pad.top);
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
                fontSize={11}
              >
                {formatCompactNumber(tick)}
              </text>
            </g>
          );
        })}

      {!encoding.showGrid && (
        <line
          x1={pad.left}
          x2={pad.left + plotW}
          y1={pad.top + plotH}
          y2={pad.top + plotH}
          stroke={palette.ink}
          strokeWidth={1.2}
        />
      )}

      {bins.map((b, i) => {
        const barH = b.count > 0 ? Math.max(2, (b.count / Math.max(1, yScale.max)) * plotH) : 0;
        const x = pad.left + i * bw;
        const y = pad.top + plotH - barH;
        const rangeLabel = `${formatCompactNumber(b.from)}–${formatCompactNumber(b.to)}`;

        return (
          <g
            key={`${b.from}-${b.to}`}
            className="cursor-pointer"
            onMouseEnter={() =>
              encoding.showTooltips &&
              onHover({
                label: `Interval ${rangeLabel}`,
                detail: `${b.count} bucket${b.count === 1 ? '' : 's'}`,
                swatch: seriesColor,
              })
            }
            onMouseLeave={() => onHover(null)}
          >
            <rect x={x} y={pad.top} width={bw} height={plotH} fill="transparent" />
            <rect
              x={x + 1}
              y={y}
              width={Math.max(2, bw - 2)}
              height={barH}
              fill={seriesColor}
              fillOpacity={encoding.opacity}
              stroke={palette.bg}
              strokeWidth={1}
            />
            {encoding.showLabels && mode !== 'compact' && b.count > 0 && bw >= 26 && (
              <text
                x={x + bw / 2}
                y={Math.max(pad.top + 10, y - 4)}
                textAnchor="middle"
                fill={palette.ink}
                fontFamily={VIZ_FONT_MONO}
                fontSize={11}
              >
                {b.count}
              </text>
            )}
            {i % tickSkip === 0 && (
              <text
                x={x + bw / 2}
                y={pad.top + plotH + 15}
                textAnchor="middle"
                fill={palette.muted}
                fontFamily={VIZ_FONT_MONO}
                fontSize={mode === 'compact' ? 8.5 : 9}
              >
                {rangeLabel}
              </text>
            )}
          </g>
        );
      })}

      {mode !== 'compact' && medianX >= pad.left && medianX <= pad.left + plotW && (
        <g>
          <line
            x1={medianX}
            x2={medianX}
            y1={pad.top}
            y2={pad.top + plotH}
            stroke={palette.refLine}
            strokeDasharray="3 3"
            strokeWidth={1.3}
          />
          <text
            x={Math.min(pad.left + plotW - 4, Math.max(pad.left + 4, medianX + 4))}
            y={pad.top + 10}
            textAnchor={medianX > pad.left + plotW - 60 ? 'end' : 'start'}
            fill={palette.refLine}
            fontFamily={VIZ_FONT_MONO}
            fontSize={11}
          >
            Med {formatCompactNumber(medianVal)}
          </text>
        </g>
      )}
    </VizSvgFrame>
  );
};

export default HistogramChart;
