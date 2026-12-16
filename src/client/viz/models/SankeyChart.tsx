import React from 'react';
import { VizSvgFrame } from '../shared/VizSvgFrame.tsx';
import { computeSankeyLayout } from '../shared/geometry.ts';
import { fitLabelToWidth } from '../shared/labels.ts';
import { VIZ_FONT_MONO } from '../shared/theme.ts';
import type { VizModelProps } from '../shared/types.ts';

const SankeyChart: React.FC<VizModelProps> = ({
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
  const maxLinks = mode === 'compact' ? 10 : mode === 'standard' ? 14 : 20;
  const links = result.links.slice(0, maxLinks);

  const labelPad = Math.round(Math.max(82, Math.min(156, width * 0.25)));
  const nodeWidth = mode === 'compact' ? 8 : 11;
  const leftX = labelPad;
  const rightX = Math.max(leftX + nodeWidth + 40, width - labelPad - nodeWidth);

  const padY = mode === 'compact' ? 14 : 20;
  const plotH = Math.max(60, height - padY * 2);

  const { leftNodes, rightNodes, ribbons } = computeSankeyLayout(
    links,
    leftX,
    rightX,
    nodeWidth,
    padY,
    plotH
  );

  const midX = (leftX + nodeWidth + rightX) / 2;

  return (
    <VizSvgFrame
      width={width}
      height={height}
      palette={palette}
      accessibleDescription={accessibleDescription}
      svgRef={svgRef}
    >
      {ribbons.map((rb, idx) => {
        const col = palette.colors[rb.colorIdx % palette.colors.length];
        const x1 = leftX + nodeWidth;
        const x2 = rightX;
        const d = [
          `M ${x1} ${rb.y1Top.toFixed(2)}`,
          `C ${midX.toFixed(2)} ${rb.y1Top.toFixed(2)}, ${midX.toFixed(2)} ${rb.y2Top.toFixed(2)}, ${x2} ${rb.y2Top.toFixed(2)}`,
          `L ${x2} ${rb.y2Bottom.toFixed(2)}`,
          `C ${midX.toFixed(2)} ${rb.y2Bottom.toFixed(2)}, ${midX.toFixed(2)} ${rb.y1Bottom.toFixed(2)}, ${x1} ${rb.y1Bottom.toFixed(2)}`,
          'Z',
        ].join(' ');

        return (
          <path
            key={`${rb.source}-${rb.target}-${idx}`}
            d={d}
            fill={col}
            fillOpacity={Math.min(0.45, encoding.opacity * 0.42)}
            stroke={col}
            strokeOpacity={0.25}
            strokeWidth={0.5}
            className="cursor-pointer"
            onMouseEnter={() =>
              encoding.showTooltips &&
              onHover({
                label: `${rb.source} → ${rb.target}`,
                detail: `${rb.value} scrobbles`,
                swatch: col,
              })
            }
            onMouseLeave={() => onHover(null)}
          />
        );
      })}

      {leftNodes.map((n) => {
        const col = palette.colors[n.colorIdx % palette.colors.length];
        const cy = n.y + n.height / 2;
        const fontSize = mode === 'compact' ? 8.5 : 9.5;
        return (
          <g
            key={`l-${n.name}`}
            className="cursor-pointer"
            onMouseEnter={() =>
              encoding.showTooltips &&
              onHover({
                label: n.name,
                detail: `${n.totalValue} outgoing scrobbles`,
                swatch: col,
              })
            }
            onMouseLeave={() => onHover(null)}
          >
            <rect x={n.x} y={n.y} width={nodeWidth} height={n.height} fill={col} />
            {encoding.showLabels && n.height >= 8 && (
              <text
                x={n.x - 6}
                y={cy + 3}
                textAnchor="end"
                fill={palette.ink}
                fontFamily={VIZ_FONT_MONO}
                fontSize={fontSize}
              >
                {fitLabelToWidth(n.name, labelPad - 14, fontSize)}
              </text>
            )}
          </g>
        );
      })}

      {rightNodes.map((n) => {
        const cy = n.y + n.height / 2;
        const fontSize = mode === 'compact' ? 8.5 : 9.5;
        return (
          <g
            key={`r-${n.name}`}
            className="cursor-pointer"
            onMouseEnter={() =>
              encoding.showTooltips &&
              onHover({
                label: n.name,
                detail: `${n.totalValue} incoming scrobbles`,
                swatch: palette.ink,
              })
            }
            onMouseLeave={() => onHover(null)}
          >
            <rect x={n.x} y={n.y} width={nodeWidth} height={n.height} fill={palette.ink} />
            {encoding.showLabels && n.height >= 8 && (
              <text
                x={n.x + nodeWidth + 6}
                y={cy + 3}
                textAnchor="start"
                fill={palette.ink}
                fontFamily={VIZ_FONT_MONO}
                fontSize={fontSize}
              >
                {fitLabelToWidth(n.name, labelPad - 14, fontSize)}
              </text>
            )}
          </g>
        );
      })}
    </VizSvgFrame>
  );
};

export default SankeyChart;
