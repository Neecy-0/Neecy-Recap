import React from 'react';
import { createColorResolver } from '../color/resolver.ts';
import { VizSvgFrame } from '../shared/VizSvgFrame.tsx';
import { fitLabelToWidth } from '../shared/labels.ts';
import { formatCompactNumber } from '../shared/scales.ts';
import { VIZ_FONT_MONO } from '../shared/theme.ts';
import type { VizModelProps } from '../shared/types.ts';

const PieChart: React.FC<VizModelProps> = ({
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
  const rows = result.rows.filter((r) => r.value >= 0);
  const total = Math.max(
    1e-6,
    rows.reduce((acc, r) => acc + Math.max(0, r.value), 0)
  );

  const showSideLegend = encoding.showLegend && width >= 340;
  const showBottomLegend = encoding.showLegend && !showSideLegend && height >= 200;
  const legendW = showSideLegend ? Math.min(200, Math.max(132, width * 0.36)) : 0;
  const bottomLegendH = showBottomLegend ? 42 : 0;

  const chartW = Math.max(80, width - legendW);
  const chartH = Math.max(80, height - bottomLegendH);
  const cx = chartW / 2;
  const cy = chartH / 2;
  const radius = Math.max(24, Math.min(chartW, chartH) * (mode === 'expanded' ? 0.38 : 0.41));
  const innerR = radius * 0.48;

  let startAngle = -Math.PI / 2;
  const slices = rows.map((r, i) => {
    const val = Math.max(0, r.value);
    const frac = val / total;
    const angle = frac * Math.PI * 2;
    const endAngle = startAngle + angle;
    const midAngle = startAngle + angle / 2;
    const largeArc = angle > Math.PI ? 1 : 0;

    // Guard full-circle single-slice case
    const safeEnd = angle >= Math.PI * 2 - 1e-4 ? startAngle + Math.PI * 2 - 1e-4 : endAngle;

    const x1 = cx + Math.cos(startAngle) * radius;
    const y1 = cy + Math.sin(startAngle) * radius;
    const x2 = cx + Math.cos(safeEnd) * radius;
    const y2 = cy + Math.sin(safeEnd) * radius;

    const ix1 = cx + Math.cos(safeEnd) * innerR;
    const iy1 = cy + Math.sin(safeEnd) * innerR;
    const ix2 = cx + Math.cos(startAngle) * innerR;
    const iy2 = cy + Math.sin(startAngle) * innerR;

    const d = [
      `M ${x1} ${y1}`,
      `A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2}`,
      `L ${ix1} ${iy1}`,
      `A ${innerR} ${innerR} 0 ${largeArc} 0 ${ix2} ${iy2}`,
      'Z',
    ].join(' ');

    startAngle = endAngle;
    return {
      row: r,
      index: i,
      frac,
      pct: Number((frac * 100).toFixed(1)),
      midAngle,
      d,
      color: resolver.resolveRowColor(r),
    };
  });

  // Collision-free inline percentage labels for larger slices in Standard/Expanded modes
  const placedLabels: { x: number; y: number }[] = [];
  const maxLegendRows = Math.max(3, Math.floor((height - 28) / 20));
  const legendItems = slices.slice(0, maxLegendRows);

  return (
    <VizSvgFrame
      width={width}
      height={height}
      palette={palette}
      accessibleDescription={accessibleDescription}
      svgRef={svgRef}
    >
      {slices.map((s) => {
        const labelR = (radius + innerR) / 2;
        const lx = cx + Math.cos(s.midAngle) * labelR;
        const ly = cy + Math.sin(s.midAngle) * labelR;
        const canPlaceLabel =
          encoding.showLabels &&
          mode !== 'compact' &&
          s.frac >= 0.08 &&
          radius - innerR >= 22 &&
          placedLabels.every((p) => Math.hypot(p.x - lx, p.y - ly) > 22);
        if (canPlaceLabel) placedLabels.push({ x: lx, y: ly });

        return (
          <g
            key={s.row.key}
            className="cursor-pointer"
            onMouseEnter={() =>
              encoding.showTooltips &&
              onHover({
                label: s.row.label,
                detail: `${s.row.value} (${s.pct}%)`,
                swatch: s.color,
              })
            }
            onMouseLeave={() => onHover(null)}
          >
            <path
              d={s.d}
              fill={s.color}
              fillOpacity={encoding.opacity}
              stroke={palette.bg}
              strokeWidth={1.5}
            />
            {(() => {
              const sec = resolver.getSecondaryStyle(s.row.colorKey || s.row.key);
              if (!sec.isOverflow || !sec.patternId) return null;
              return <path d={s.d} fill={`url(#${sec.patternId})`} pointerEvents="none" />;
            })()}
            {canPlaceLabel && (
              <text
                x={lx}
                y={ly + 3}
                textAnchor="middle"
                fill={resolver.getTextColorOn(s.color)}
                fontFamily={VIZ_FONT_MONO}
                fontSize={9}
                fontWeight={600}
              >
                {s.pct}%
              </text>
            )}
          </g>
        );
      })}

      <text
        x={cx}
        y={cy - 2}
        textAnchor="middle"
        fill={palette.ink}
        fontFamily={VIZ_FONT_MONO}
        fontSize={mode === 'compact' ? 10 : 12}
        fontWeight={700}
      >
        {formatCompactNumber(total)}
      </text>
      <text
        x={cx}
        y={cy + 11}
        textAnchor="middle"
        fill={palette.muted}
        fontFamily={VIZ_FONT_MONO}
        fontSize={8.5}
      >
        {rows.length} groups
      </text>

      {showSideLegend && (
        <g transform={`translate(${chartW + 4}, 18)`}>
          {legendItems.map((s, i) => (
            <g key={s.row.key} transform={`translate(0, ${i * 20})`}>
              <rect x={0} y={2} width={9} height={9} fill={s.color} />
              <text
                x={14}
                y={10}
                fill={palette.ink}
                fontFamily={VIZ_FONT_MONO}
                fontSize={9.5}
              >
                {fitLabelToWidth(`${s.row.label}`, legendW - 58, 9.5)} ({s.pct}%)
              </text>
            </g>
          ))}
        </g>
      )}

      {showBottomLegend && (
        <g transform={`translate(12, ${height - 34})`}>
          {slices.slice(0, 4).map((s, i) => {
            const colW = (width - 24) / 2;
            const col = i % 2;
            const row = Math.floor(i / 2);
            return (
              <g key={s.row.key} transform={`translate(${col * colW}, ${row * 16})`}>
                <rect x={0} y={2} width={8} height={8} fill={s.color} />
                <text x={12} y={9.5} fill={palette.ink} fontFamily={VIZ_FONT_MONO} fontSize={8.5}>
                  {fitLabelToWidth(`${s.row.label} ${s.pct}%`, colW - 18, 8.5)}
                </text>
              </g>
            );
          })}
        </g>
      )}
    </VizSvgFrame>
  );
};

export default PieChart;
