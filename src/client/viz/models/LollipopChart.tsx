import React from 'react';
import { VizSvgFrame } from '../shared/VizSvgFrame.tsx';
import { fitLabelToWidth } from '../shared/labels.ts';
import { computeNiceTicks, formatCompactNumber, linearScale, scaleValue } from '../shared/scales.ts';
import { VIZ_FONT_MONO } from '../shared/theme.ts';
import type { VizModelProps } from '../shared/types.ts';

const LollipopChart: React.FC<VizModelProps> = ({
  width,
  height,
  mode,
  encoding,
  result,
  palette,
  accessibleDescription,
  svgRef,
  onHover,
}) => {
  const maxRowsByHeight = Math.max(4, Math.floor((height - 46) / (mode === 'compact' ? 18 : 21)));
  const displayRows = result.rows.slice(0, Math.min(20, maxRowsByHeight));

  const maxVal = Math.max(1, ...displayRows.map((r) => Math.max(0, r.value)));
  const tickScale = computeNiceTicks(0, maxVal, mode === 'compact' ? 3 : 5);
  const domainMax = encoding.scaleType === 'log' ? maxVal : Math.max(1, tickScale.max);

  const labelColW = Math.round(Math.max(76, Math.min(165, width * 0.31)));
  const pad = {
    top: mode === 'compact' ? 14 : 20,
    right: encoding.showLabels ? (mode === 'compact' ? 34 : 44) : 16,
    bottom: mode === 'compact' ? 22 : 28,
    left: 10 + labelColW,
  };
  const plotW = Math.max(40, width - pad.left - pad.right);
  const plotH = Math.max(40, height - pad.top - pad.bottom);
  const rowH = plotH / Math.max(1, displayRows.length);
  const dotR = Math.max(3, Math.min(5.5, rowH * 0.28));

  const xForValue = (v: number): number => {
    if (encoding.scaleType === 'log') {
      return pad.left + scaleValue(v, domainMax, 'log') * plotW;
    }
    return linearScale(Math.max(0, v), 0, domainMax, pad.left, pad.left + plotW);
  };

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
          const x = xForValue(tick);
          if (x < pad.left - 2 || x > pad.left + plotW + 2) return null;
          return (
            <g key={tick}>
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
                fontSize={9}
              >
                {formatCompactNumber(tick)}
              </text>
            </g>
          );
        })}

      {!encoding.showGrid && (
        <line
          x1={pad.left}
          x2={pad.left}
          y1={pad.top}
          y2={pad.top + plotH}
          stroke={palette.ink}
          strokeWidth={1.2}
        />
      )}

      {displayRows.map((r, i) => {
        const cy = pad.top + i * rowH + rowH / 2;
        const xEnd = xForValue(r.value);
        const col = palette.colors[i % palette.colors.length];
        const fontSize = mode === 'compact' ? 9.5 : 10.5;

        return (
          <g
            key={r.key}
            className="cursor-pointer"
            onMouseEnter={() =>
              encoding.showTooltips &&
              onHover({
                label: `#${i + 1} ${r.label}`,
                detail: `${r.value} (${r.share}% share)`,
                swatch: col,
              })
            }
            onMouseLeave={() => onHover(null)}
          >
            <rect x={4} y={cy - rowH / 2} width={width - 8} height={rowH} fill="transparent" />
            {encoding.showGrid && (
              <line
                x1={pad.left}
                x2={pad.left + plotW}
                y1={cy}
                y2={cy}
                stroke={palette.grid}
                strokeDasharray="2 3"
              />
            )}
            <text
              x={pad.left - 8}
              y={cy + 3.5}
              textAnchor="end"
              fill={palette.ink}
              fontFamily={VIZ_FONT_MONO}
              fontSize={fontSize}
            >
              {fitLabelToWidth(r.label, labelColW - 10, fontSize)}
            </text>

            <line
              x1={pad.left}
              x2={xEnd}
              y1={cy}
              y2={cy}
              stroke={r.isZero ? palette.zeroFill : col}
              strokeWidth={Math.max(1.5, encoding.strokeWidth)}
            />
            <circle
              cx={xEnd}
              cy={cy}
              r={r.isZero ? 2.5 : dotR}
              fill={r.isZero ? palette.zeroFill : col}
              fillOpacity={encoding.opacity}
            />

            {encoding.showLabels && (
              <text
                x={xEnd + dotR + 5}
                y={cy + 3.5}
                fill={palette.muted}
                fontFamily={VIZ_FONT_MONO}
                fontSize={9.5}
              >
                {formatCompactNumber(r.value)}
              </text>
            )}
          </g>
        );
      })}
    </VizSvgFrame>
  );
};

export default LollipopChart;
