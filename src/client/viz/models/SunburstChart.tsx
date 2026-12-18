import React from 'react';
import { createColorResolver } from '../color/resolver.ts';
import { VizSvgFrame } from '../shared/VizSvgFrame.tsx';
import { fitLabelToWidth } from '../shared/labels.ts';
import { formatCompactNumber } from '../shared/scales.ts';
import { VIZ_FONT_MONO } from '../shared/theme.ts';
import type { VizModelProps } from '../shared/types.ts';

function arcRingPath(
  cx: number,
  cy: number,
  a0: number,
  a1: number,
  inner: number,
  outer: number
): string {
  const span = Math.min(Math.PI * 2 - 1e-4, Math.max(0.001, a1 - a0));
  const safeEnd = a0 + span;
  const large = span > Math.PI ? 1 : 0;
  const x1 = cx + Math.cos(a0) * outer;
  const y1 = cy + Math.sin(a0) * outer;
  const x2 = cx + Math.cos(safeEnd) * outer;
  const y2 = cy + Math.sin(safeEnd) * outer;
  const x3 = cx + Math.cos(safeEnd) * inner;
  const y3 = cy + Math.sin(safeEnd) * inner;
  const x4 = cx + Math.cos(a0) * inner;
  const y4 = cy + Math.sin(a0) * inner;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${outer} ${outer} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} L ${x3.toFixed(2)} ${y3.toFixed(2)} A ${inner} ${inner} 0 ${large} 0 ${x4.toFixed(2)} ${y4.toFixed(2)} Z`;
}

const SunburstChart: React.FC<VizModelProps> = ({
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
  const parents = (result.hierarchy.children || []).slice(0, 8);
  const total = Math.max(1, parents.reduce((a, b) => a + b.value, 0));

  const showSideLegend = encoding.showLegend && width >= 360;
  const legendW = showSideLegend ? Math.min(185, Math.max(130, width * 0.34)) : 0;
  const chartW = Math.max(120, width - legendW);

  const cx = chartW / 2;
  const cy = height / 2;
  const maxR = Math.max(36, Math.min(chartW, height) * 0.43);
  const r1 = maxR * 0.28;
  const r2 = maxR * 0.63;
  const r3 = maxR;

  let angle = -Math.PI / 2;

  return (
    <VizSvgFrame
      width={width}
      height={height}
      palette={palette}
      accessibleDescription={accessibleDescription}
      svgRef={svgRef}
    >
      {parents.map((p) => {
        const span = (p.value / total) * Math.PI * 2;
        const pStart = angle;
        const pEnd = angle + span;
        const pMid = (pStart + pEnd) / 2;
        angle = pEnd;

        const parentKey = p.colorKey || p.name;
        const col = resolver.resolveHierarchyColor(parentKey, parentKey, 1);
        const textFill = resolver.getTextColorOn(col);
        const cTotal = Math.max(1, (p.children || []).reduce((a, b) => a + b.value, 0));
        let cAngle = pStart;

        const canLabelInner =
          encoding.showLabels &&
          mode !== 'compact' &&
          span >= 0.42 &&
          r2 - r1 >= 26;
        const innerLabelR = (r1 + r2) / 2;

        return (
          <g key={p.name}>
            <path
              d={arcRingPath(cx, cy, pStart, pEnd, r1, r2)}
              fill={col}
              fillOpacity={encoding.opacity}
              stroke={palette.bg}
              strokeWidth={1.5}
              className="cursor-pointer"
              onMouseEnter={() =>
                encoding.showTooltips &&
                onHover({
                  label: p.name,
                  detail: `${p.value} scrobbles (${((p.value / total) * 100).toFixed(1)}%)`,
                  swatch: col,
                })
              }
              onMouseLeave={() => onHover(null)}
            />

            {canLabelInner && (
              <text
                x={cx + Math.cos(pMid) * innerLabelR}
                y={cy + Math.sin(pMid) * innerLabelR + 3}
                textAnchor="middle"
                fill={textFill}
                fontFamily={VIZ_FONT_MONO}
                fontSize={8.5}
                fontWeight={600}
                className="pointer-events-none"
              >
                {fitLabelToWidth(p.name, (r2 - r1) * 0.95, 8.5)}
              </text>
            )}

            {(p.children || []).map((c) => {
              const cSpan = (c.value / cTotal) * span;
              const cEnd = cAngle + cSpan;
              const d = arcRingPath(cx, cy, cAngle, cEnd, r2 + 2, r3);
              const childCol = resolver.resolveHierarchyColor(parentKey, c.colorKey || c.name, 2);
              cAngle = cEnd;
              return (
                <path
                  key={`${p.name}-${c.name}`}
                  d={d}
                  fill={childCol}
                  fillOpacity={encoding.opacity}
                  stroke={palette.bg}
                  strokeWidth={1}
                  className="cursor-pointer"
                  onMouseEnter={() =>
                    encoding.showTooltips &&
                    onHover({
                      label: `${p.name} → ${c.name}`,
                      detail: `${c.value} scrobbles`,
                      swatch: childCol,
                    })
                  }
                  onMouseLeave={() => onHover(null)}
                />
              );
            })}
          </g>
        );
      })}

      <text
        x={cx}
        y={cy - 1}
        textAnchor="middle"
        fill={palette.ink}
        fontFamily={VIZ_FONT_MONO}
        fontSize={mode === 'compact' ? 9 : 11}
        fontWeight={700}
      >
        {formatCompactNumber(total)}
      </text>
      <text
        x={cx}
        y={cy + 10}
        textAnchor="middle"
        fill={palette.muted}
        fontFamily={VIZ_FONT_MONO}
        fontSize={8}
      >
        {parents.length} rings
      </text>

      {showSideLegend && (
        <g transform={`translate(${chartW + 4}, 20)`}>
          {parents.slice(0, Math.max(3, Math.floor((height - 32) / 20))).map((p, i) => {
            const pKey = p.colorKey || p.name;
            const pCol = resolver.resolveHierarchyColor(pKey, pKey, 1);
            return (
              <g key={p.name} transform={`translate(0, ${i * 20})`}>
                <rect x={0} y={2} width={9} height={9} fill={pCol} />
                <text x={14} y={10} fill={palette.ink} fontFamily={VIZ_FONT_MONO} fontSize={9.5}>
                  {fitLabelToWidth(p.name, legendW - 56, 9.5)} ({formatCompactNumber(p.value)})
                </text>
              </g>
            );
          })}
        </g>
      )}
    </VizSvgFrame>
  );
};

export default SunburstChart;
