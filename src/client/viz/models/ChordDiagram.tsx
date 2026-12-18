import React from 'react';
import { createColorResolver } from '../color/resolver.ts';
import { VizSvgFrame } from '../shared/VizSvgFrame.tsx';
import { computeChordLayout } from '../shared/geometry.ts';
import { fitLabelToWidth } from '../shared/labels.ts';
import { VIZ_FONT_MONO } from '../shared/theme.ts';
import type { VizModelProps } from '../shared/types.ts';

function perimeterArcPath(
  cx: number,
  cy: number,
  startAngle: number,
  endAngle: number,
  innerR: number,
  outerR: number
): string {
  const span = Math.max(0.01, Math.min(Math.PI * 2 - 1e-4, endAngle - startAngle));
  const end = startAngle + span;
  const large = span > Math.PI ? 1 : 0;
  const x1 = cx + Math.cos(startAngle) * outerR;
  const y1 = cy + Math.sin(startAngle) * outerR;
  const x2 = cx + Math.cos(end) * outerR;
  const y2 = cy + Math.sin(end) * outerR;
  const x3 = cx + Math.cos(end) * innerR;
  const y3 = cy + Math.sin(end) * innerR;
  const x4 = cx + Math.cos(startAngle) * innerR;
  const y4 = cy + Math.sin(startAngle) * innerR;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${outerR} ${outerR} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} L ${x3.toFixed(2)} ${y3.toFixed(2)} A ${innerR} ${innerR} 0 ${large} 0 ${x4.toFixed(2)} ${y4.toFixed(2)} Z`;
}

function chordRibbonPath(
  cx: number,
  cy: number,
  r: number,
  s0: number,
  s1: number,
  t0: number,
  t1: number
): string {
  const sx0 = cx + Math.cos(s0) * r;
  const sy0 = cy + Math.sin(s0) * r;
  const sx1 = cx + Math.cos(s1) * r;
  const sy1 = cy + Math.sin(s1) * r;
  const tx0 = cx + Math.cos(t0) * r;
  const ty0 = cy + Math.sin(t0) * r;
  const tx1 = cx + Math.cos(t1) * r;
  const ty1 = cy + Math.sin(t1) * r;
  const sLarge = s1 - s0 > Math.PI ? 1 : 0;
  const tLarge = t1 - t0 > Math.PI ? 1 : 0;

  return [
    `M ${sx0.toFixed(2)} ${sy0.toFixed(2)}`,
    `A ${r} ${r} 0 ${sLarge} 1 ${sx1.toFixed(2)} ${sy1.toFixed(2)}`,
    `Q ${cx.toFixed(2)} ${cy.toFixed(2)} ${tx0.toFixed(2)} ${ty0.toFixed(2)}`,
    `A ${r} ${r} 0 ${tLarge} 1 ${tx1.toFixed(2)} ${ty1.toFixed(2)}`,
    `Q ${cx.toFixed(2)} ${cy.toFixed(2)} ${sx0.toFixed(2)} ${sy0.toFixed(2)}`,
    'Z',
  ].join(' ');
}

const ChordDiagram: React.FC<VizModelProps> = ({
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
  const maxLinks = mode === 'compact' ? 12 : 18;
  const { nodes, ribbons } = computeChordLayout(result.links.slice(0, maxLinks), mode === 'compact' ? 10 : 14);

  const labelBudget = encoding.showLabels ? (mode === 'compact' ? 42 : 76) : 14;
  const cx = width / 2;
  const cy = height / 2;
  const outerR = Math.max(32, Math.min(width / 2 - labelBudget, height / 2 - (mode === 'compact' ? 20 : 28)));
  const ringThickness = Math.max(6, Math.min(12, outerR * 0.1));
  const innerR = outerR - ringThickness;

  return (
    <VizSvgFrame
      width={width}
      height={height}
      palette={palette}
      accessibleDescription={accessibleDescription}
      svgRef={svgRef}
    >
      {ribbons.map((rb, i) => {
        const col = resolver.resolveFlowColor(rb.sourceColorKey || rb.source);
        return (
          <path
            key={`${rb.source}-${rb.target}-${i}`}
            d={chordRibbonPath(cx, cy, innerR - 1, rb.sStart, rb.sEnd, rb.tStart, rb.tEnd)}
            fill={col}
            fillOpacity={0.34 * encoding.opacity}
            stroke={col}
            strokeOpacity={0.35}
            strokeWidth={0.6}
            className="cursor-pointer"
            onMouseEnter={() =>
              encoding.showTooltips &&
              onHover({
                label: `${rb.source} ↔ ${rb.target}`,
                detail: `${rb.value} scrobbles`,
                swatch: col,
              })
            }
            onMouseLeave={() => onHover(null)}
          />
        );
      })}

      {nodes.map((n) => {
        const col = resolver.resolveNodeColor(n.colorKey || n.name);
        const lx = cx + Math.cos(n.midAngle) * (outerR + 8);
        const ly = cy + Math.sin(n.midAngle) * (outerR + 8);
        const cosA = Math.cos(n.midAngle);
        const anchor = Math.abs(cosA) < 0.15 ? 'middle' : cosA > 0 ? 'start' : 'end';
        const maxLabelW =
          anchor === 'start'
            ? Math.max(24, width - lx - 6)
            : anchor === 'end'
            ? Math.max(24, lx - 6)
            : 80;

        return (
          <g
            key={n.name}
            className="cursor-pointer"
            onMouseEnter={() =>
              encoding.showTooltips &&
              onHover({
                label: n.name,
                detail: `${n.totalValue} connected scrobbles`,
                swatch: col,
              })
            }
            onMouseLeave={() => onHover(null)}
          >
            <path
              d={perimeterArcPath(cx, cy, n.startAngle, n.endAngle, innerR, outerR)}
              fill={col}
              stroke={palette.bg}
              strokeWidth={1}
            />
            {encoding.showLabels && (
              <text
                x={lx}
                y={ly + 3}
                textAnchor={anchor}
                fill={palette.ink}
                fontFamily={VIZ_FONT_MONO}
                fontSize={mode === 'compact' ? 8 : 9}
              >
                {fitLabelToWidth(n.name, maxLabelW, mode === 'compact' ? 8 : 9)}
              </text>
            )}
          </g>
        );
      })}
    </VizSvgFrame>
  );
};

export default ChordDiagram;
