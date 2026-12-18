import React from 'react';
import { createColorResolver } from '../color/resolver.ts';
import { VizSvgFrame } from '../shared/VizSvgFrame.tsx';
import { computeForceLayout } from '../shared/geometry.ts';
import { fitLabelToWidth, measureApproxTextWidth } from '../shared/labels.ts';
import { VIZ_FONT_MONO } from '../shared/theme.ts';
import type { VizModelProps } from '../shared/types.ts';

const NetworkGraph: React.FC<VizModelProps> = ({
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
  const maxLinks = mode === 'compact' ? 14 : mode === 'standard' ? 22 : 28;
  const links = result.links.slice(0, maxLinks);

  const padX = mode === 'compact' ? 26 : 44;
  const padY = mode === 'compact' ? 20 : 28;
  const layoutNodes = computeForceLayout(
    links,
    padX,
    padY,
    Math.max(60, width - padX * 2),
    Math.max(60, height - padY * 2)
  );
  const posMap = new Map(layoutNodes.map((n) => [n.id, n]));
  const maxLink = Math.max(1, ...links.map((l) => l.value));
  const maxWeight = Math.max(1, ...layoutNodes.map((n) => n.weight));

  const placedBoxes: { x1: number; y1: number; x2: number; y2: number }[] = [];

  return (
    <VizSvgFrame
      width={width}
      height={height}
      palette={palette}
      accessibleDescription={accessibleDescription}
      svgRef={svgRef}
    >
      {links.map((l, idx) => {
        const a = posMap.get(l.source);
        const b = posMap.get(l.target);
        if (!a || !b) return null;
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const curveOffset = ((idx % 2 === 0 ? 1 : -1) * Math.min(18, Math.hypot(dx, dy) * 0.1));
        const len = Math.max(1, Math.hypot(dx, dy));
        const cx = mx - (dy / len) * curveOffset;
        const cy = my + (dx / len) * curveOffset;
        const weightRatio = l.value / maxLink;

        const edgeCol = resolver.resolveFlowColor(
          l.sourceColorKey || l.source,
          resolver.primaryDimension
        );

        return (
          <path
            key={`${l.source}-${l.target}-${idx}`}
            d={`M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`}
            fill="none"
            stroke={edgeCol}
            strokeOpacity={0.28 + 0.48 * weightRatio}
            strokeWidth={1 + 3.6 * weightRatio}
            className="cursor-pointer"
            onMouseEnter={() =>
              encoding.showTooltips &&
              onHover({
                label: `${l.source} ↔ ${l.target}`,
                detail: `${l.value} co-occurrences`,
                swatch: edgeCol,
              })
            }
            onMouseLeave={() => onHover(null)}
          />
        );
      })}

      {layoutNodes.map((n, idx) => {
        const col = resolver.resolveNodeColor(
          n.colorKey || n.id,
          n.role === 'target' ? resolver.secondaryDimension : resolver.primaryDimension
        );
        const radius = 4 + (n.weight / maxWeight) * (mode === 'compact' ? 3.5 : 5.5);

        let labelEl: React.ReactNode = null;
        if (encoding.showLabels) {
          const text = fitLabelToWidth(n.id, mode === 'compact' ? 68 : 96, 9);
          const lblW = measureApproxTextWidth(text, 9, true);
          const placeLeft = n.x + radius + 5 + lblW > width - 8;
          const lx = placeLeft ? n.x - radius - 5 : n.x + radius + 5;
          const anchor = placeLeft ? 'end' : 'start';
          const box = {
            x1: anchor === 'start' ? lx : lx - lblW,
            y1: n.y - 7,
            x2: anchor === 'start' ? lx + lblW : lx,
            y2: n.y + 5,
          };
          const collides = placedBoxes.some(
            (b) => box.x1 < b.x2 + 2 && box.x2 + 2 > b.x1 && box.y1 < b.y2 + 1 && box.y2 + 1 > b.y1
          );
          if (!collides || idx < 4) {
            placedBoxes.push(box);
            labelEl = (
              <text
                x={lx}
                y={n.y + 3}
                textAnchor={anchor}
                fill={palette.ink}
                fontFamily={VIZ_FONT_MONO}
                fontSize={mode === 'compact' ? 8 : 9}
                fontWeight={n.role === 'source' ? 600 : 400}
              >
                {text}
              </text>
            );
          }
        }

        return (
          <g
            key={n.id}
            className="cursor-pointer"
            onMouseEnter={() =>
              encoding.showTooltips &&
              onHover({
                label: n.id,
                detail: `${n.weight} linked scrobbles · ${n.degree} connections`,
                swatch: col,
              })
            }
            onMouseLeave={() => onHover(null)}
          >
            <circle
              cx={n.x}
              cy={n.y}
              r={radius}
              fill={col}
              fillOpacity={encoding.opacity}
              stroke={palette.bg}
              strokeWidth={1.5}
            />
            {labelEl}
          </g>
        );
      })}
    </VizSvgFrame>
  );
};

export default NetworkGraph;
