import React from 'react';
import { createColorResolver } from '../color/resolver.ts';
import { VizSvgFrame } from '../shared/VizSvgFrame.tsx';
import { fitLabelToWidth } from '../shared/labels.ts';
import { formatCompactNumber } from '../shared/scales.ts';
import { VIZ_FONT_MONO } from '../shared/theme.ts';
import type { VizModelProps } from '../shared/types.ts';

const HierarchyTree: React.FC<VizModelProps> = ({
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
  const maxParents = mode === 'compact' ? 4 : 6;
  const maxChildrenPerParent = mode === 'compact' ? 2 : 3;
  const parents = (result.hierarchy.children || []).slice(0, maxParents);

  const pad = {
    top: mode === 'compact' ? 14 : 20,
    right: mode === 'compact' ? 12 : 16,
    bottom: mode === 'compact' ? 14 : 20,
    left: mode === 'compact' ? 16 : 24,
  };
  const plotH = Math.max(40, height - pad.top - pad.bottom);

  const rootX = pad.left + 14;
  const rootY = pad.top + plotH / 2;
  const parentX = Math.round(width * 0.34);
  const childX = Math.round(width * 0.66);
  const childLabelMaxW = Math.max(54, width - childX - pad.right - 12);
  const parentLabelMaxW = Math.max(50, childX - parentX - 18);

  const totalChildren = Math.max(
    1,
    parents.reduce((acc, p) => acc + Math.max(1, (p.children || []).slice(0, maxChildrenPerParent).length), 0)
  );
  const childStep = plotH / totalChildren;
  let childCursor = 0;

  return (
    <VizSvgFrame
      width={width}
      height={height}
      palette={palette}
      accessibleDescription={accessibleDescription}
      svgRef={svgRef}
    >
      <circle cx={rootX} cy={rootY} r={5.5} fill={palette.ink} />
      {encoding.showLabels && (
        <text
          x={rootX + 8}
          y={rootY - 10}
          fill={palette.ink}
          fontFamily={VIZ_FONT_MONO}
          fontSize={9.5}
          fontWeight={600}
        >
          Scope ({formatCompactNumber(result.hierarchy.value)})
        </text>
      )}

      {parents.map((p) => {
        const children = (p.children || []).slice(0, maxChildrenPerParent);
        const count = Math.max(1, children.length);
        const firstChildY = pad.top + childCursor * childStep + childStep / 2;
        const lastChildY = pad.top + (childCursor + count - 1) * childStep + childStep / 2;
        const py = (firstChildY + lastChildY) / 2;
        const parentKey = p.colorKey || p.name;
        const col = resolver.resolveHierarchyColor(parentKey, parentKey, 1);
        const midRootParentX = (rootX + parentX) / 2;
        const midParentChildX = (parentX + childX) / 2;

        const childNodes = children.map((c, cIdx) => {
          const cy = pad.top + (childCursor + cIdx) * childStep + childStep / 2;
          const childCol = resolver.resolveHierarchyColor(parentKey, c.colorKey || c.name, 2);
          return (
            <g
              key={`${p.name}-${c.name}`}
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
            >
              <path
                d={`M ${parentX} ${py} C ${midParentChildX} ${py}, ${midParentChildX} ${cy}, ${childX} ${cy}`}
                fill="none"
                stroke={childCol}
                strokeOpacity={0.72}
                strokeWidth={1.3}
              />
              <circle cx={childX} cy={cy} r={3.5} fill={childCol} />
              {encoding.showLabels && (
                <text
                  x={childX + 7}
                  y={cy + 3}
                  fill={palette.muted}
                  fontFamily={VIZ_FONT_MONO}
                  fontSize={mode === 'compact' ? 8.5 : 9}
                >
                  {fitLabelToWidth(`${c.name} (${c.value})`, childLabelMaxW, mode === 'compact' ? 8.5 : 9)}
                </text>
              )}
            </g>
          );
        });

        childCursor += count;

        return (
          <g key={p.name}>
            <path
              d={`M ${rootX} ${rootY} C ${midRootParentX} ${rootY}, ${midRootParentX} ${py}, ${parentX} ${py}`}
              fill="none"
              stroke={palette.ink}
              strokeOpacity={0.35}
              strokeWidth={1.5}
            />
            <g
              className="cursor-pointer"
              onMouseEnter={() =>
                encoding.showTooltips &&
                onHover({
                  label: p.name,
                  detail: `${p.value} scrobbles`,
                  swatch: col,
                })
              }
              onMouseLeave={() => onHover(null)}
            >
              <circle cx={parentX} cy={py} r={5} fill={col} stroke={palette.bg} strokeWidth={1.2} />
              {encoding.showLabels && (
                <text
                  x={parentX + 7}
                  y={py - 5}
                  fill={palette.ink}
                  fontFamily={VIZ_FONT_MONO}
                  fontSize={mode === 'compact' ? 8.5 : 9.5}
                  fontWeight={600}
                >
                  {fitLabelToWidth(`${p.name} (${p.value})`, parentLabelMaxW, mode === 'compact' ? 8.5 : 9.5)}
                </text>
              )}
            </g>
            {childNodes}
          </g>
        );
      })}
    </VizSvgFrame>
  );
};

export default HierarchyTree;
