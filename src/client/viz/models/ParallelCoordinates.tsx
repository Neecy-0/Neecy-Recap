import React from 'react';
import { createColorResolver } from '../color/resolver.ts';
import { VizSvgFrame } from '../shared/VizSvgFrame.tsx';
import { fitLabelToWidth } from '../shared/labels.ts';
import { VIZ_FONT_MONO } from '../shared/theme.ts';
import type { VizModelProps } from '../shared/types.ts';

const ParallelCoordinates: React.FC<VizModelProps> = ({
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
  const series = result.multidimensional.slice(0, mode === 'compact' ? 4 : 6);
  const axes = series[0]?.axes.map((a) => a.axis) ?? [];

  const legendCols = width >= 540 ? 3 : width >= 360 ? 2 : 1;
  const legendRows = encoding.showLegend ? Math.ceil(series.length / legendCols) : 0;
  const legendH = encoding.showLegend ? legendRows * 16 + 10 : 0;

  const pad = {
    top: mode === 'compact' ? 24 : 30,
    right: mode === 'compact' ? 24 : 34,
    bottom: 14 + legendH,
    left: mode === 'compact' ? 28 : 38,
  };
  const plotW = Math.max(60, width - pad.left - pad.right);
  const plotH = Math.max(60, height - pad.top - pad.bottom);
  const step = axes.length > 1 ? plotW / (axes.length - 1) : plotW;

  return (
    <VizSvgFrame
      width={width}
      height={height}
      palette={palette}
      accessibleDescription={accessibleDescription}
      svgRef={svgRef}
    >
      {[0, 50, 100].map((tick) => {
        const y = pad.top + plotH - (tick / 100) * plotH;
        return (
          <g key={tick}>
            {encoding.showGrid && (
              <line
                x1={pad.left}
                x2={pad.left + plotW}
                y1={y}
                y2={y}
                stroke={palette.grid}
                strokeDasharray="2 3"
              />
            )}
            <text
              x={pad.left - 6}
              y={y + 3}
              textAnchor="end"
              fill={palette.muted}
              fontFamily={VIZ_FONT_MONO}
              fontSize={8.5}
            >
              {tick}%
            </text>
          </g>
        );
      })}

      {axes.map((ax, i) => {
        const x = pad.left + i * step;
        return (
          <g key={ax}>
            <line
              x1={x}
              x2={x}
              y1={pad.top}
              y2={pad.top + plotH}
              stroke={palette.ink}
              strokeWidth={1.2}
            />
            <text
              x={x}
              y={pad.top - 9}
              textAnchor="middle"
              fill={palette.ink}
              fontFamily={VIZ_FONT_MONO}
              fontSize={mode === 'compact' ? 8.5 : 9.5}
            >
              {fitLabelToWidth(ax, Math.max(46, step * 0.9), mode === 'compact' ? 8.5 : 9.5)}
            </text>
          </g>
        );
      })}

      {series.map((s) => {
        const col = resolver.resolveSeriesColor(s.colorKey || s.label);
        const coords = s.axes.map((ax, i) => ({
          x: pad.left + i * step,
          y: pad.top + plotH - (Math.max(0, Math.min(100, ax.value)) / 100) * plotH,
        }));
        const d = coords
          .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
          .join(' ');

        return (
          <g
            key={s.label}
            className="cursor-pointer"
            onMouseEnter={() =>
              encoding.showTooltips &&
              onHover({
                label: s.label,
                detail: s.axes.map((a) => `${a.axis}: ${a.value}%`).join(' · '),
                swatch: col,
              })
            }
            onMouseLeave={() => onHover(null)}
          >
            <path d={d} fill="none" stroke="transparent" strokeWidth={10} />
            <path
              d={d}
              fill="none"
              stroke={col}
              strokeWidth={Math.max(1.6, encoding.strokeWidth)}
              strokeOpacity={encoding.opacity * 0.88}
              strokeLinejoin="round"
            />
            {coords.map((pt, i) => (
              <circle key={i} cx={pt.x} cy={pt.y} r={2.5} fill={col} />
            ))}
          </g>
        );
      })}

      {encoding.showLegend && series.length > 0 && (
        <g transform={`translate(${pad.left}, ${pad.top + plotH + 14})`}>
          {series.map((s, i) => {
            const colW = plotW / legendCols;
            const colIdx = i % legendCols;
            const rowIdx = Math.floor(i / legendCols);
            const col = resolver.resolveSeriesColor(s.colorKey || s.label);
            return (
              <g key={s.label} transform={`translate(${colIdx * colW}, ${rowIdx * 16})`}>
                <rect x={0} y={2} width={9} height={9} fill={col} />
                <text x={13} y={9.5} fill={palette.ink} fontFamily={VIZ_FONT_MONO} fontSize={9}>
                  {fitLabelToWidth(s.label, colW - 20, 9)}
                </text>
              </g>
            );
          })}
        </g>
      )}
    </VizSvgFrame>
  );
};

export default ParallelCoordinates;
