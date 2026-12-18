import React from 'react';
import { createColorResolver } from '../color/resolver.ts';
import { VizSvgFrame } from '../shared/VizSvgFrame.tsx';
import { fitLabelToWidth, measureApproxTextWidth } from '../shared/labels.ts';
import { computeNiceTicks, formatCompactNumber, linearScale, scaleValue } from '../shared/scales.ts';
import { VIZ_FONT_MONO } from '../shared/theme.ts';
import type { VizModelProps } from '../shared/types.ts';

const ScatterPlot: React.FC<VizModelProps> = ({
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
  const rows = result.rows;
  const hasNegative = rows.some((r) => r.value < 0);
  const useLog = encoding.scaleType === 'log' && !hasNegative;

  const minY = hasNegative ? Math.min(0, ...rows.map((r) => r.value)) : 0;
  const maxY = Math.max(1, ...rows.map((r) => (useLog ? Math.max(0, r.value) : r.value)));
  const maxX = Math.max(1, ...rows.map((r) => r.secondaryValue ?? 1));

  const yScale = computeNiceTicks(minY, maxY, mode === 'compact' ? 3 : 5);
  const xScale = computeNiceTicks(0, maxX, mode === 'compact' ? 3 : 5);

  const pad = {
    top: mode === 'compact' ? 16 : 24,
    right: mode === 'compact' ? 16 : 24,
    bottom: mode === 'compact' ? 32 : 42,
    left: mode === 'compact' ? 38 : 48,
  };
  const plotW = Math.max(40, width - pad.left - pad.right);
  const plotH = Math.max(40, height - pad.top - pad.bottom);

  const xFor = (v: number) =>
    linearScale(Math.max(0, v), 0, Math.max(1, xScale.max), pad.left, pad.left + plotW);
  const yFor = (v: number) =>
    useLog
      ? pad.top + plotH - scaleValue(v, maxY, 'log') * plotH
      : linearScale(v, yScale.min, Math.max(yScale.min + 1, yScale.max), pad.top + plotH, pad.top);

  const pointRadius = mode === 'compact' ? 4 : 5.5;
  const placedBoxes: { x1: number; y1: number; x2: number; y2: number }[] = [];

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
          const y = yFor(tick);
          if (y < pad.top - 4 || y > pad.top + plotH + 4) return null;
          return (
            <g key={`y-${tick}`}>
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

      {encoding.showGrid &&
        xScale.ticks.map((tick) => {
          const x = xFor(tick);
          if (x < pad.left - 4 || x > pad.left + plotW + 4) return null;
          return (
            <g key={`x-${tick}`}>
              <line
                x1={x}
                x2={x}
                y1={pad.top}
                y2={pad.top + plotH}
                stroke={tick === 0 ? palette.ink : palette.grid}
                strokeWidth={tick === 0 ? 1.2 : 1}
              />
              <text
                x={x}
                y={pad.top + plotH + 14}
                textAnchor="middle"
                fill={palette.muted}
                fontFamily={VIZ_FONT_MONO}
                fontSize={9.5}
              >
                {formatCompactNumber(tick)}
              </text>
            </g>
          );
        })}

      {mode !== 'compact' && (
        <text
          x={pad.left + plotW}
          y={height - 6}
          textAnchor="end"
          fill={palette.muted}
          fontFamily={VIZ_FONT_MONO}
          fontSize={8.5}
        >
          Unique Tracks →
        </text>
      )}

      {rows.map((r, i) => {
        const sec = r.secondaryValue ?? 0;
        const cx = xFor(sec);
        const cy = yFor(r.value);
        const col = resolver.resolveRowColor(r);

        let labelNode: React.ReactNode = null;
        if (encoding.showLabels && mode !== 'compact' && i < 12) {
          const lbl = fitLabelToWidth(r.label, 86, 9);
          const lblW = measureApproxTextWidth(lbl, 9, true);
          const lx = cx + pointRadius + 4 + lblW > pad.left + plotW ? cx - pointRadius - 4 : cx + pointRadius + 4;
          const anchor = lx < cx ? 'end' : 'start';
          const box = {
            x1: anchor === 'start' ? lx : lx - lblW,
            y1: cy - 7,
            x2: anchor === 'start' ? lx + lblW : lx,
            y2: cy + 5,
          };
          const overlaps = placedBoxes.some(
            (b) => box.x1 < b.x2 + 4 && box.x2 + 4 > b.x1 && box.y1 < b.y2 + 2 && box.y2 + 2 > b.y1
          );
          if (!overlaps) {
            placedBoxes.push(box);
            labelNode = (
              <text
                x={lx}
                y={cy + 3}
                textAnchor={anchor}
                fill={palette.ink}
                fontFamily={VIZ_FONT_MONO}
                fontSize={9}
              >
                {lbl}
              </text>
            );
          }
        }

        return (
          <g
            key={r.key}
            className="cursor-pointer"
            onMouseEnter={() =>
              encoding.showTooltips &&
              onHover({
                label: r.label,
                detail: `${r.value} · ${sec} unique tracks`,
                swatch: col,
              })
            }
            onMouseLeave={() => onHover(null)}
          >
            <circle
              cx={cx}
              cy={cy}
              r={pointRadius}
              fill={col}
              fillOpacity={encoding.opacity}
              stroke={palette.bg}
              strokeWidth={1.3}
            />
            {labelNode}
          </g>
        );
      })}
    </VizSvgFrame>
  );
};

export default ScatterPlot;
