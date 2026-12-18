import React from 'react';
import { createColorResolver } from '../color/resolver.ts';
import { VizSvgFrame } from '../shared/VizSvgFrame.tsx';
import { fitLabelToWidth } from '../shared/labels.ts';
import { VIZ_FONT_MONO } from '../shared/theme.ts';
import type { VizModelProps } from '../shared/types.ts';

const RadarChart: React.FC<VizModelProps> = ({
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
  const series = result.multidimensional.slice(0, mode === 'compact' ? 3 : 5);
  const axes = series[0]?.axes.map((a) => a.axis) ?? [];
  const axisCount = Math.max(3, axes.length);

  const showSideLegend = encoding.showLegend && width >= 360;
  const showBottomLegend = encoding.showLegend && !showSideLegend && height >= 210;
  const legendW = showSideLegend ? Math.min(185, Math.max(125, width * 0.34)) : 0;
  const bottomLegendH = showBottomLegend ? 38 : 0;

  const chartW = Math.max(120, width - legendW);
  const chartH = Math.max(120, height - bottomLegendH);
  const cx = chartW / 2;
  const cy = chartH / 2;
  const r = Math.max(28, Math.min(chartW, chartH) * (mode === 'compact' ? 0.31 : 0.35));

  return (
    <VizSvgFrame
      width={width}
      height={height}
      palette={palette}
      accessibleDescription={accessibleDescription}
      svgRef={svgRef}
    >
      {[0.25, 0.5, 0.75, 1].map((ring) => (
        <g key={ring}>
          <polygon
            points={axes
              .map((_, i) => {
                const a = (i / axisCount) * Math.PI * 2 - Math.PI / 2;
                return `${(cx + Math.cos(a) * r * ring).toFixed(1)},${(cy + Math.sin(a) * r * ring).toFixed(1)}`;
              })
              .join(' ')}
            fill="none"
            stroke={palette.grid}
            strokeWidth={ring === 1 ? 1.2 : 0.9}
          />
          {mode !== 'compact' && (ring === 0.5 || ring === 1) && (
            <text
              x={cx + 3}
              y={cy - r * ring - 2}
              fill={palette.muted}
              fontFamily={VIZ_FONT_MONO}
              fontSize={8}
            >
              {Math.round(ring * 100)}
            </text>
          )}
        </g>
      ))}

      {axes.map((ax, i) => {
        const a = (i / axisCount) * Math.PI * 2 - Math.PI / 2;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        const labelPad = mode === 'compact' ? 10 : 14;
        const lx = cx + Math.cos(a) * (r + labelPad);
        const ly = cy + Math.sin(a) * (r + labelPad);
        const cosA = Math.cos(a);
        const anchor = Math.abs(cosA) < 0.2 ? 'middle' : cosA > 0 ? 'start' : 'end';

        return (
          <g key={ax}>
            <line x1={cx} y1={cy} x2={x} y2={y} stroke={palette.grid} strokeWidth={1} />
            <text
              x={lx}
              y={ly + 3}
              textAnchor={anchor}
              fill={palette.muted}
              fontFamily={VIZ_FONT_MONO}
              fontSize={mode === 'compact' ? 8 : 9.5}
            >
              {fitLabelToWidth(ax, mode === 'compact' ? 58 : 88, mode === 'compact' ? 8 : 9.5)}
            </text>
          </g>
        );
      })}

      {series.map((s) => {
        const col = resolver.resolveSeriesColor(s.colorKey || s.label);
        const coords = s.axes.map((ax, i) => {
          const a = (i / axisCount) * Math.PI * 2 - Math.PI / 2;
          const dist = (Math.max(0, Math.min(100, ax.value)) / 100) * r;
          return {
            x: cx + Math.cos(a) * dist,
            y: cy + Math.sin(a) * dist,
          };
        });
        const pts = coords.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');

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
            <polygon
              points={pts}
              fill={col}
              fillOpacity={0.14 * encoding.opacity}
              stroke={col}
              strokeWidth={Math.max(1.5, encoding.strokeWidth)}
            />
            {coords.map((pt, pIdx) => (
              <circle key={pIdx} cx={pt.x} cy={pt.y} r={2.6} fill={col} />
            ))}
          </g>
        );
      })}

      {showSideLegend && (
        <g transform={`translate(${chartW + 4}, 24)`}>
          {series.map((s, i) => {
            const col = resolver.resolveSeriesColor(s.colorKey || s.label);
            return (
              <g key={s.label} transform={`translate(0, ${i * 22})`}>
                <rect x={0} y={2} width={10} height={10} fill={col} />
                <text x={15} y={10.5} fill={palette.ink} fontFamily={VIZ_FONT_MONO} fontSize={9.5}>
                  {fitLabelToWidth(s.label, legendW - 22, 9.5)}
                </text>
              </g>
            );
          })}
        </g>
      )}

      {showBottomLegend && (
        <g transform={`translate(10, ${height - 32})`}>
          {series.slice(0, 4).map((s, i) => {
            const colW = (width - 20) / 2;
            const col = i % 2;
            const row = Math.floor(i / 2);
            const swatchCol = resolver.resolveSeriesColor(s.colorKey || s.label);
            return (
              <g key={s.label} transform={`translate(${col * colW}, ${row * 15})`}>
                <rect x={0} y={2} width={8} height={8} fill={swatchCol} />
                <text x={12} y={9.5} fill={palette.ink} fontFamily={VIZ_FONT_MONO} fontSize={8.5}>
                  {fitLabelToWidth(s.label, colW - 18, 8.5)}
                </text>
              </g>
            );
          })}
        </g>
      )}
    </VizSvgFrame>
  );
};

export default RadarChart;
