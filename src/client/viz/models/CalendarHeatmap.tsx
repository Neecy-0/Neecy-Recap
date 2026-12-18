import React from 'react';
import { createColorResolver } from '../color/resolver.ts';
import { VizSvgFrame } from '../shared/VizSvgFrame.tsx';
import { formatCompactNumber } from '../shared/scales.ts';
import { VIZ_FONT_MONO } from '../shared/theme.ts';
import type { VizModelProps } from '../shared/types.ts';

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const CalendarHeatmap: React.FC<VizModelProps> = ({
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
  const maxDays = mode === 'compact' ? 112 : 366;
  const rows = result.rows.slice(-maxDays);
  const maxVal = Math.max(1, ...rows.map((r) => r.value));
  const hasIsoDates = rows.length > 0 && rows.every((r) => ISO_DAY_RE.test(r.key));

  // Build aligned (weekCol, weekdayRow) coordinates
  let firstWeekdayOffset = 0;
  if (hasIsoDates) {
    firstWeekdayOffset = new Date(`${rows[0].key}T12:00:00Z`).getUTCDay();
  }

  const cells = rows.map((r, i) => {
    const slot = i + firstWeekdayOffset;
    const col = Math.floor(slot / 7);
    const weekday = hasIsoDates
      ? new Date(`${r.key}T12:00:00Z`).getUTCDay()
      : slot % 7;
    return { row: r, col, weekday };
  });

  const numCols = Math.max(1, ...cells.map((c) => c.col + 1));
  const showLegendStrip = encoding.showLegend && height >= 195;

  const pad = {
    top: mode === 'compact' ? 22 : 28,
    right: 14,
    bottom: showLegendStrip ? 30 : 14,
    left: mode === 'compact' ? 30 : 38,
  };
  const plotW = Math.max(40, width - pad.left - pad.right);
  const plotH = Math.max(40, height - pad.top - pad.bottom);

  const gap = numCols > 26 ? 2 : 3;
  const cellSize = Math.max(
    4,
    Math.min(
      28,
      Math.floor((plotW - gap * (numCols - 1)) / numCols),
      Math.floor((plotH - gap * 6) / 7)
    )
  );
  const gridW = numCols * (cellSize + gap) - gap;
  const gridH = 7 * (cellSize + gap) - gap;
  const originX = pad.left + Math.max(0, Math.floor((plotW - gridW) / 2));
  const originY = pad.top + Math.max(0, Math.floor((plotH - gridH) / 2));

  // Month header ticks where month changes across columns
  const monthLabels: { col: number; label: string }[] = [];
  if (hasIsoDates) {
    let lastMonth = '';
    for (const c of cells) {
      const ym = c.row.key.slice(0, 7);
      if (ym !== lastMonth) {
        const mIdx = Math.max(0, Math.min(11, Number(c.row.key.slice(5, 7)) - 1));
        if (monthLabels.length === 0 || c.col - monthLabels[monthLabels.length - 1].col >= 3) {
          monthLabels.push({ col: c.col, label: MONTH_NAMES[mIdx] });
        }
        lastMonth = ym;
      }
    }
  }

  return (
    <VizSvgFrame
      width={width}
      height={height}
      palette={palette}
      accessibleDescription={accessibleDescription}
      svgRef={svgRef}
    >
      {monthLabels.map((ml) => (
        <text
          key={`${ml.col}-${ml.label}`}
          x={originX + ml.col * (cellSize + gap)}
          y={originY - 7}
          fill={palette.muted}
          fontFamily={VIZ_FONT_MONO}
          fontSize={9}
        >
          {ml.label}
        </text>
      ))}

      {DAY_NAMES.map((dn, idx) => {
        if (mode === 'compact' && idx % 2 === 0) return null;
        return (
          <text
            key={dn}
            x={originX - 6}
            y={originY + idx * (cellSize + gap) + cellSize * 0.72}
            textAnchor="end"
            fill={palette.muted}
            fontFamily={VIZ_FONT_MONO}
            fontSize={mode === 'compact' ? 8 : 9}
          >
            {mode === 'compact' ? dn.slice(0, 1) : dn}
          </text>
        );
      })}

      {cells.map((c) => {
        const x = originX + c.col * (cellSize + gap);
        const y = originY + c.weekday * (cellSize + gap);
        const isEmpty = c.row.value <= 0;
        const t = isEmpty ? 0 : Math.max(0.05, Math.min(1, c.row.value / maxVal));
        const fill = isEmpty ? palette.surfaceMuted : resolver.resolveSequential(t);

        return (
          <rect
            key={c.row.key}
            x={x}
            y={y}
            width={cellSize}
            height={cellSize}
            rx={cellSize >= 10 ? 1.5 : 0}
            fill={fill}
            fillOpacity={isEmpty ? 1 : encoding.opacity}
            stroke={c.row.isMissing ? palette.missingStroke : palette.grid}
            strokeWidth={0.8}
            strokeDasharray={c.row.isMissing ? '2 2' : undefined}
            className="cursor-pointer"
            onMouseEnter={() =>
              encoding.showTooltips &&
              onHover({
                label: c.row.label,
                detail: c.row.isMissing
                  ? 'Before earliest record'
                  : `${c.row.value} scrobbles`,
                swatch: fill,
              })
            }
            onMouseLeave={() => onHover(null)}
          />
        );
      })}

      {showLegendStrip && (
        <g transform={`translate(${originX}, ${originY + gridH + 12})`}>
          <text x={0} y={8} fill={palette.muted} fontFamily={VIZ_FONT_MONO} fontSize={8.5}>
            0
          </text>
          {[0, 0.25, 0.5, 0.75, 1].map((lvl, idx) => (
            <rect
              key={lvl}
              x={14 + idx * 12}
              y={0}
              width={9}
              height={9}
              fill={lvl === 0 ? palette.surfaceMuted : resolver.resolveSequential(lvl)}
              fillOpacity={lvl === 0 ? 1 : encoding.opacity}
              stroke={palette.grid}
              strokeWidth={0.6}
            />
          ))}
          <text x={80} y={8} fill={palette.muted} fontFamily={VIZ_FONT_MONO} fontSize={8.5}>
            {formatCompactNumber(maxVal)}
          </text>
        </g>
      )}
    </VizSvgFrame>
  );
};

export default CalendarHeatmap;
