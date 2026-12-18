import React from 'react';
import { createColorResolver } from '../color/resolver.ts';
import { VizSvgFrame } from '../shared/VizSvgFrame.tsx';
import { computeAxisTickSkip, fitLabelToWidth } from '../shared/labels.ts';
import { computeNiceTicks, formatCompactNumber, linearScale, scaleValue } from '../shared/scales.ts';
import { VIZ_FONT_MONO } from '../shared/theme.ts';
import type { VizModelProps } from '../shared/types.ts';

const BarChart: React.FC<VizModelProps> = ({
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
  const rows = result.rows;
  const hasNegative = rows.some((r) => r.value < 0);
  const useLog = encoding.scaleType === 'log' && !hasNegative;

  const rawMin = hasNegative ? Math.min(0, ...rows.map((r) => r.value)) : 0;
  const rawMax = Math.max(1, ...rows.map((r) => (useLog ? Math.max(0, r.value) : r.value)));
  const tickScale = computeNiceTicks(rawMin, rawMax, mode === 'compact' ? 3 : 5);
  const domainMin = useLog ? 0 : tickScale.min;
  const domainMax = useLog ? Math.max(1, rawMax) : Math.max(domainMin + 1, tickScale.max);

  const rotateXLabels = !mode || (rows.length > 6 && width / Math.max(1, rows.length) < 46);
  const pad = {
    top: mode === 'compact' ? 16 : 24,
    right: mode === 'compact' ? 12 : 20,
    bottom: rotateXLabels ? (mode === 'compact' ? 44 : 58) : (mode === 'compact' ? 28 : 38),
    left: mode === 'compact' ? 38 : 48,
  };
  const plotW = Math.max(40, width - pad.left - pad.right);
  const plotH = Math.max(40, height - pad.top - pad.bottom);

  const yForValue = (v: number): number => {
    if (useLog) {
      const ratio = scaleValue(v, domainMax, 'log');
      return pad.top + plotH - ratio * plotH;
    }
    return linearScale(v, domainMin, domainMax, pad.top + plotH, pad.top);
  };

  const zeroY = yForValue(0);
  const step = plotW / Math.max(1, rows.length);
  const barW = Math.max(3, Math.min(48, step * (rows.length > 20 ? 0.76 : 0.64)));
  const tickSkip = computeAxisTickSkip(rows.length, plotW, rotateXLabels ? 24 : 56);
  const tickFontSize = mode === 'compact' ? 9 : 10;

  const showValueLabels =
    encoding.showLabels &&
    mode !== 'compact' &&
    barW >= 18 &&
    rows.length <= (mode === 'expanded' ? 16 : 10);

  const refY = yForValue(encoding.referenceValue);

  return (
    <VizSvgFrame
      width={width}
      height={height}
      palette={palette}
      accessibleDescription={accessibleDescription}
      svgRef={svgRef}
    >
      {encoding.showGrid &&
        tickScale.ticks.map((tick) => {
          const y = yForValue(tick);
          if (y < pad.top - 4 || y > pad.top + plotH + 4) return null;
          const isZeroLine = Math.abs(tick) < 1e-9;
          return (
            <g key={tick}>
              <line
                x1={pad.left}
                x2={pad.left + plotW}
                y1={y}
                y2={y}
                stroke={isZeroLine ? palette.ink : palette.grid}
                strokeWidth={isZeroLine ? 1.2 : 1}
              />
              <text
                x={pad.left - 7}
                y={y + 3.5}
                textAnchor="end"
                fill={palette.muted}
                fontFamily={VIZ_FONT_MONO}
                fontSize={tickFontSize}
              >
                {formatCompactNumber(tick)}
              </text>
            </g>
          );
        })}

      {!encoding.showGrid && (
        <line
          x1={pad.left}
          x2={pad.left + plotW}
          y1={zeroY}
          y2={zeroY}
          stroke={palette.ink}
          strokeWidth={1.2}
        />
      )}

      {rows.map((r, i) => {
        const cx = pad.left + i * step + step / 2;
        const valY = yForValue(r.value);
        const topY = Math.min(zeroY, valY);
        const rawH = Math.abs(zeroY - valY);
        const barH = r.value === 0 ? 0 : Math.max(2, rawH);
        const fill = resolver.resolveRowColor(r);
        const secStyle = resolver.getSecondaryStyle(r.colorKey || r.key);

        return (
          <g
            key={r.key}
            className="cursor-pointer"
            onMouseEnter={() =>
              encoding.showTooltips &&
              onHover({
                label: r.label,
                detail: `${r.value} (${r.share}% · ${r.rawCount} raw)`,
                swatch: fill,
              })
            }
            onMouseLeave={() => onHover(null)}
          >
            <rect
              x={cx - step / 2}
              y={pad.top}
              width={step}
              height={plotH}
              fill="transparent"
            />
            {r.isMissing ? (
              <line
                x1={cx - barW / 2}
                x2={cx + barW / 2}
                y1={zeroY - 2}
                y2={zeroY - 2}
                stroke={palette.missingStroke}
                strokeWidth={2}
                strokeDasharray="3 3"
              />
            ) : r.isZero ? (
              <rect
                x={cx - barW / 2}
                y={zeroY - 2.5}
                width={barW}
                height={2.5}
                fill={palette.zeroFill}
              />
            ) : (
              <>
                <rect
                  x={cx - barW / 2}
                  y={r.value >= 0 ? zeroY - barH : zeroY}
                  width={barW}
                  height={barH}
                  fill={fill}
                  fillOpacity={encoding.opacity}
                  stroke={secStyle.isOverflow ? secStyle.strokeColor : undefined}
                  strokeWidth={secStyle.isOverflow ? 0.9 : undefined}
                />
                {secStyle.isOverflow && secStyle.patternId && barW >= 5 && barH >= 4 && (
                  <rect
                    x={cx - barW / 2}
                    y={r.value >= 0 ? zeroY - barH : zeroY}
                    width={barW}
                    height={barH}
                    fill={`url(#${secStyle.patternId})`}
                    pointerEvents="none"
                  />
                )}
              </>
            )}

            {showValueLabels && r.value !== 0 && !r.isZero && !r.isMissing && (
              <text
                x={cx}
                y={r.value >= 0 ? Math.max(pad.top + 8, topY - 4) : Math.min(pad.top + plotH - 2, zeroY + barH + 11)}
                textAnchor="middle"
                fill={palette.ink}
                fontFamily={VIZ_FONT_MONO}
                fontSize={9.5}
              >
                {formatCompactNumber(r.value)}
              </text>
            )}

            {i % tickSkip === 0 && (
              <text
                x={cx}
                y={pad.top + plotH + (rotateXLabels ? 11 : 16)}
                textAnchor={rotateXLabels ? 'end' : 'middle'}
                transform={
                  rotateXLabels
                    ? `rotate(-35 ${cx} ${pad.top + plotH + 11})`
                    : undefined
                }
                fill={palette.muted}
                fontFamily={VIZ_FONT_MONO}
                fontSize={mode === 'compact' ? 8.5 : 9.5}
              >
                {fitLabelToWidth(
                  r.label,
                  rotateXLabels ? pad.bottom * 1.15 : step * tickSkip * 0.9,
                  mode === 'compact' ? 8.5 : 9.5
                )}
              </text>
            )}
          </g>
        );
      })}

      {encoding.showReferenceLine && refY >= pad.top && refY <= pad.top + plotH && (
        <g>
          <line
            x1={pad.left}
            x2={pad.left + plotW}
            y1={refY}
            y2={refY}
            stroke={palette.refLine}
            strokeDasharray="4 4"
            strokeWidth={1.5}
          />
          <text
            x={pad.left + plotW}
            y={Math.max(pad.top + 10, refY - 5)}
            textAnchor="end"
            fill={palette.refLine}
            fontFamily={VIZ_FONT_MONO}
            fontSize={9.5}
          >
            {encoding.referenceLabel || 'Target'}: {encoding.referenceValue}
          </text>
        </g>
      )}
    </VizSvgFrame>
  );
};

export default BarChart;
