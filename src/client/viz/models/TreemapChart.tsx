import React from 'react';
import { createColorResolver } from '../color/resolver.ts';
import { VizSvgFrame } from '../shared/VizSvgFrame.tsx';
import { squarifyTreemap } from '../shared/geometry.ts';
import { fitLabelToWidth } from '../shared/labels.ts';
import { formatCompactNumber } from '../shared/scales.ts';
import { VIZ_FONT_MONO, isLightHex } from '../shared/theme.ts';
import type { VizModelProps } from '../shared/types.ts';

const TreemapChart: React.FC<VizModelProps> = ({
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
  const positiveRows = result.rows.filter((r) => r.value > 0);
  const maxTiles = mode === 'compact' ? 10 : mode === 'standard' ? 16 : 24;
  const visibleRows = positiveRows.slice(0, maxTiles);
  const remainder = positiveRows.slice(maxTiles);

  const items = visibleRows.map((r) => ({
    key: r.key,
    label: r.label,
    value: r.value,
    data: r,
  }));

  if (remainder.length > 0) {
    const remVal = remainder.reduce((a, b) => a + b.value, 0);
    const remShare = Number(remainder.reduce((a, b) => a + b.share, 0).toFixed(1));
    items.push({
      key: '__other_tiles__',
      label: `Other (${remainder.length})`,
      value: remVal,
      data: {
        ...remainder[0],
        key: '__other_tiles__',
        label: `Other (${remainder.length} items)`,
        value: remVal,
        share: remShare,
      },
    });
  }

  const pad = mode === 'compact' ? 10 : 14;
  const plotW = Math.max(40, width - pad * 2);
  const plotH = Math.max(40, height - pad * 2);

  const rects = squarifyTreemap(items, pad, pad, plotW, plotH);

  return (
    <VizSvgFrame
      width={width}
      height={height}
      palette={palette}
      accessibleDescription={accessibleDescription}
      svgRef={svgRef}
    >
      {rects.map((rc) => {
        const col =
          rc.item.key === '__other_tiles__'
            ? palette.semantic.other
            : resolver.resolveRowColor(rc.item.data);
        const textFill = resolver.getTextColorOn(col);
        const lightTile = isLightHex(col);
        const subFill = lightTile ? 'rgba(17,17,17,0.78)' : 'rgba(255,255,255,0.84)';
        const tileW = Math.max(1, rc.w - 2);
        const tileH = Math.max(1, rc.h - 2);
        const showTitle = encoding.showLabels && tileW >= 46 && tileH >= 24;
        const showValue = encoding.showLabels && tileW >= 46 && tileH >= 42;

        return (
          <g
            key={rc.item.key}
            className="cursor-pointer"
            onMouseEnter={() =>
              encoding.showTooltips &&
              onHover({
                label: rc.item.label,
                detail: `${rc.item.value} (${rc.item.data.share}%)`,
                swatch: col,
              })
            }
            onMouseLeave={() => onHover(null)}
          >
            <rect
              x={rc.x + 1}
              y={rc.y + 1}
              width={tileW}
              height={tileH}
              fill={col}
              fillOpacity={encoding.opacity}
              stroke={palette.bg}
              strokeWidth={1.5}
            />
            {rc.item.key !== '__other_tiles__' && (() => {
              const sec = resolver.getSecondaryStyle(rc.item.data.colorKey || rc.item.key);
              if (!sec.isOverflow || !sec.patternId || tileW < 8 || tileH < 8) return null;
              return (
                <rect
                  x={rc.x + 1}
                  y={rc.y + 1}
                  width={tileW}
                  height={tileH}
                  fill={`url(#${sec.patternId})`}
                  pointerEvents="none"
                />
              );
            })()}
            {showTitle && (
              <text
                x={rc.x + 7}
                y={rc.y + 17}
                fill={textFill}
                fontFamily={VIZ_FONT_MONO}
                fontSize={10}
                fontWeight={600}
              >
                {fitLabelToWidth(rc.item.label, tileW - 14, 10)}
              </text>
            )}
            {showValue && (
              <text
                x={rc.x + 7}
                y={rc.y + 31}
                fill={subFill}
                fontFamily={VIZ_FONT_MONO}
                fontSize={9.5}
              >
                {formatCompactNumber(rc.item.value)} · {rc.item.data.share}%
              </text>
            )}
          </g>
        );
      })}
    </VizSvgFrame>
  );
};

export default TreemapChart;
