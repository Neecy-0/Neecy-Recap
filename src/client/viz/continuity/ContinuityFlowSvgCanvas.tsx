import React, { useEffect, useMemo, useState } from 'react';
import type { ContinuityFlowConfig } from '../../../shared/types.ts';
import type { ContinuityAnalysisResult } from './continuityProcessor.ts';
import { CONTINUITY_ALL_STATS, sanitizeHexColor } from './defaults.ts';
import type {
  ContinuityGeometry,
  PositionedNode,
  PositionedRibbon,
} from './geometryEngine.ts';
import { fitLabelToWidth } from '../shared/labels.ts';
import { VIZ_FONT_MONO, VIZ_FONT_SANS } from '../shared/theme.ts';
import type { VizResolvedPalette, VizTooltipData } from '../shared/types.ts';

export const PROGRESSIVE_RENDER_THRESHOLD = 120;
export const PROGRESSIVE_CHUNK_SIZE = 48;

export interface ContinuityFlowSvgCanvasProps {
  title: string;
  subtitle?: string;
  analysis: ContinuityAnalysisResult;
  geometry: ContinuityGeometry;
  config: ContinuityFlowConfig;
  palette: VizResolvedPalette;
  accessibleDescription: string;
  svgRef?: React.Ref<SVGSVGElement>;
  selectedEntityKey?: string | null;
  hoveredEntityKey?: string | null;
  hoveredRibbonId?: string | null;
  selectedRibbonId?: string | null;
  onSelectNode?: (node: PositionedNode) => void;
  onSelectRibbon?: (ribbon: PositionedRibbon) => void;
  onHoverNode?: (node: PositionedNode | null) => void;
  onHoverRibbon?: (ribbon: PositionedRibbon | null) => void;
  onHoverTooltip?: (tip: VizTooltipData | null) => void;
  onBackgroundClick?: () => void;
  /** Disable progressive animation during SSR or static export */
  forceFullRender?: boolean;
  viewTransform?: { zoom: number; panX: number; panY: number };
}

function renderDimensionMarker(
  kind: 'solid' | 'diamond' | 'ring' | 'triangle',
  cx: number,
  cy: number,
  color: string,
  ink: string
): React.ReactNode {
  if (kind === 'solid') return null;
  if (kind === 'diamond') {
    return (
      <polygon
        points={`${cx},${cy - 4} ${cx + 4},${cy} ${cx},${cy + 4} ${cx - 4},${cy}`}
        fill={color}
        stroke={ink}
        strokeWidth={1}
      />
    );
  }
  if (kind === 'ring') {
    return (
      <circle
        cx={cx}
        cy={cy}
        r={3.5}
        fill="none"
        stroke={ink}
        strokeWidth={1.3}
      />
    );
  }
  return (
    <polygon
      points={`${cx},${cy - 4} ${cx + 4},${cy + 3.5} ${cx - 4},${cy + 3.5}`}
      fill={color}
      stroke={ink}
      strokeWidth={1}
    />
  );
}

export const ContinuityFlowSvgCanvas: React.FC<ContinuityFlowSvgCanvasProps> = ({
  title,
  subtitle,
  analysis,
  geometry,
  config,
  palette,
  accessibleDescription,
  svgRef,
  selectedEntityKey = null,
  hoveredEntityKey = null,
  hoveredRibbonId = null,
  selectedRibbonId = null,
  onSelectNode,
  onSelectRibbon,
  onHoverNode,
  onHoverRibbon,
  onHoverTooltip,
  onBackgroundClick,
  forceFullRender = false,
  viewTransform,
}) => {
  const totalDrawItems = geometry.ribbons.length + geometry.nodes.length;
  const needsProgressive =
    !forceFullRender &&
    typeof window !== 'undefined' &&
    totalDrawItems > PROGRESSIVE_RENDER_THRESHOLD;

  const [renderedCount, setRenderedCount] = useState<number>(
    needsProgressive ? PROGRESSIVE_CHUNK_SIZE : totalDrawItems
  );

  // Progressive non-blocking chunk rendering (CON-CF-018 Section 15.1)
  // Always converges to identical full geometry and preserves exact layer order.
  useEffect(() => {
    if (!needsProgressive) {
      setRenderedCount(totalDrawItems);
      return;
    }
    let cancelled = false;
    let current = Math.min(PROGRESSIVE_CHUNK_SIZE, totalDrawItems);
    setRenderedCount(current);
    let rafId: number | null = null;

    const step = () => {
      if (cancelled) return;
      current = Math.min(totalDrawItems, current + PROGRESSIVE_CHUNK_SIZE);
      setRenderedCount(current);
      if (current < totalDrawItems) {
        rafId = window.requestAnimationFrame(step);
      }
    };
    rafId = window.requestAnimationFrame(step);
    return () => {
      cancelled = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [needsProgressive, totalDrawItems, geometry]);

  const visibleRibbons = useMemo(
    () =>
      needsProgressive
        ? geometry.ribbons.slice(0, Math.min(renderedCount, geometry.ribbons.length))
        : geometry.ribbons,
    [geometry.ribbons, needsProgressive, renderedCount]
  );

  const visibleNodes = useMemo(() => {
    if (!needsProgressive) return geometry.nodes;
    const nodeBudget = Math.max(0, renderedCount - geometry.ribbons.length);
    return geometry.nodes.slice(0, Math.min(nodeBudget, geometry.nodes.length));
  }, [geometry.nodes, geometry.ribbons.length, needsProgressive, renderedCount]);

  const surfaceBg = sanitizeHexColor(config.surfaceColorOverride, palette.bg);
  const activeEntityKey = selectedEntityKey || hoveredEntityKey;
  const activeRibbonId = selectedRibbonId || hoveredRibbonId;
  const isIsolation = Boolean(selectedEntityKey && config.selectionMode === 'isolation');

  const legendItems = useMemo(() => {
    const items = Array.from(analysis.entityHistories.values())
      .sort((a, b) => b.totalActivity - a.totalActivity)
      .slice(0, 12);
    return items.map((h) => {
      const sampleNode = geometry.nodes.find((n) => n.identityKey === h.identityKey);
      return {
        identityKey: h.identityKey,
        label: h.displayLabel,
        color: sampleNode?.color || palette.ink,
        dimensionId: h.dimensionId,
        appearances: h.appearanceCount,
        total: h.totalActivity,
        reentries: h.reentryCount,
      };
    });
  }, [analysis.entityHistories, geometry.nodes, palette.ink]);

  const metricUnit = analysis.metric.unit;
  const resolvedTitle = config.headerTitle?.trim() || title || 'Continuity Flow';
  const resolvedSubtitle =
    config.headerSubtitle?.trim() ||
    subtitle ||
    `${analysis.dimensions.map((d) => d.label).join(' + ')} · ${analysis.metric.label} · ${
      config.topNScope === 'global' ? 'Global' : 'Per-period'
    } Top ${config.topN}`;

  const statSummaryText = useMemo(() => {
    const map: Record<string, string> = {
      nodes: `${analysis.stats.nodeCount} Nodes`,
      transitions: `${analysis.stats.transitionCount} Continuity`,
      reentries: `${analysis.stats.reentryCount} Re-entries`,
      periods: `${analysis.stats.periodCount} Periods`,
      total_activity: `${analysis.stats.totalActivity} ${metricUnit}`,
      avg_persistence: `${analysis.stats.avgPersistence} avg streak`,
    };
    return config.visibleStats
      .filter((k) => CONTINUITY_ALL_STATS.some((s) => s.key === k))
      .map((k) => map[k])
      .filter(Boolean)
      .join('  ·  ');
  }, [analysis.stats, config.visibleStats, metricUnit]);

  const isNodeHighlighted = (node: PositionedNode): boolean => {
    if (activeRibbonId) {
      const rb = geometry.ribbons.find((r) => r.id === activeRibbonId);
      if (rb?.continuity) {
        return node.nodeId === rb.continuity.sourceNodeId || node.nodeId === rb.continuity.targetNodeId;
      }
      if (rb?.cross) {
        return node.nodeId === rb.cross.sourceNodeId || node.nodeId === rb.cross.targetNodeId;
      }
    }
    if (!activeEntityKey) return true;
    return node.identityKey === activeEntityKey;
  };

  const isRibbonHighlighted = (rb: PositionedRibbon): boolean => {
    if (activeRibbonId) return rb.id === activeRibbonId;
    if (!activeEntityKey) return true;
    if (rb.cross) {
      return (
        rb.cross.sourceIdentityKey === activeEntityKey ||
        rb.cross.targetIdentityKey === activeEntityKey
      );
    }
    return rb.identityKey === activeEntityKey;
  };

  const transformStyle = viewTransform
    ? {
        transform: `translate(${viewTransform.panX}px, ${viewTransform.panY}px) scale(${viewTransform.zoom})`,
        transformOrigin: 'center center',
      }
    : undefined;

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${geometry.viewBoxWidth} ${geometry.viewBoxHeight}`}
      width="100%"
      height="100%"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label={accessibleDescription}
      style={{ backgroundColor: surfaceBg, ...transformStyle }}
      className="select-none transition-opacity duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget && onBackgroundClick) onBackgroundClick();
      }}
    >
      <desc>{accessibleDescription}</desc>

      {/* Canvas Background */}
      <rect
        x={0}
        y={0}
        width={geometry.viewBoxWidth}
        height={geometry.viewBoxHeight}
        fill={surfaceBg}
        onClick={() => onBackgroundClick?.()}
      />

      {/* Editorial Portrait Header */}
      {(geometry.headerTitleY !== null ||
        geometry.headerSubtitleY !== null ||
        geometry.headerStatsY !== null) && (
        <g>
          {geometry.headerTitleY !== null && (
            <text
              x={42}
              y={geometry.headerTitleY}
              fill={palette.ink}
              fontFamily={VIZ_FONT_SANS}
              fontSize={28}
              fontWeight={700}
              letterSpacing="-0.02em"
            >
              {fitLabelToWidth(resolvedTitle, Math.max(240, geometry.viewBoxWidth - 84), 26)}
            </text>
          )}
          {geometry.headerSubtitleY !== null && (
            <text
              x={42}
              y={geometry.headerSubtitleY}
              fill={palette.muted}
              fontFamily={VIZ_FONT_SANS}
              fontSize={16}
            >
              {resolvedSubtitle}
            </text>
          )}
          {geometry.headerStatsY !== null && statSummaryText && (
            <text
              x={42}
              y={geometry.headerStatsY}
              fill={palette.muted}
              fontFamily={VIZ_FONT_MONO}
              fontSize={16}
            >
              {statSummaryText}
            </text>
          )}
          {geometry.headerDividerY !== null && (
            <line
              x1={42}
              y1={geometry.headerDividerY}
              x2={geometry.viewBoxWidth - 42}
              y2={geometry.headerDividerY}
              stroke={palette.grid}
              strokeWidth={1}
            />
          )}
        </g>
      )}

      {/* Row serpentine flow direction guides */}
      <g>
        {Array.from({ length: geometry.layoutPlan.rowCount }).map((_, rIdx) => {
          const rowHeaders = geometry.periodHeaders.filter((h) => h.rowIndex === rIdx);
          if (rowHeaders.length === 0) return null;
          const dir = rowHeaders[0].direction;
          const yGuide = rowHeaders[0].topY + 12;
          return (
            <text
              key={`row-dir-${rIdx}`}
              x={dir === 'ltr' ? 42 : geometry.viewBoxWidth - 42}
              y={yGuide}
              textAnchor={dir === 'ltr' ? 'start' : 'end'}
              fill={palette.muted}
              fontFamily={VIZ_FONT_MONO}
              fontSize={16}
              opacity={0.75}
            >
              {dir === 'ltr' ? `Row ${rIdx + 1} →` : `← Row ${rIdx + 1}`}
            </text>
          );
        })}
      </g>

      {/* Layer 1: Period column guides, empty/unavailable state markers, and lane headers */}
      <g>
        {geometry.periodHeaders.map((ph) => (
          <g key={`ph-${ph.periodId}`}>
            <line
              x1={ph.centerX}
              y1={ph.topY + 34}
              x2={ph.centerX}
              y2={ph.columnBottom}
              stroke={palette.grid}
              strokeDasharray={ph.isEmpty ? '3 3' : undefined}
              strokeWidth={1}
              opacity={ph.isEmpty ? 0.85 : 0.45}
            />
            <text
              x={ph.centerX}
              y={ph.topY + 12}
              textAnchor="middle"
              fill={palette.ink}
              fontFamily={VIZ_FONT_MONO}
              fontSize={16}
              fontWeight={700}
            >
              {ph.shortLabel}
            </text>
            <text
              x={ph.centerX}
              y={ph.topY + 26}
              textAnchor="middle"
              fill={palette.muted}
              fontFamily={VIZ_FONT_SANS}
              fontSize={16}
            >
              {fitLabelToWidth(ph.label, 128, 9.5)}
            </text>

            {/* Explicit empty vs unavailable distinction (CON-CF-018 Section 9.5) */}
            {ph.isEmpty && (
              <text
                x={ph.centerX}
                y={ph.topY + 94}
                textAnchor="middle"
                fill={ph.availability === 'unavailable' ? palette.semantic.unavailable : palette.muted}
                fontFamily={VIZ_FONT_MONO}
                fontSize={16}
              >
                {ph.availability === 'unavailable' ? 'Data unavailable' : 'No Top N activity'}
              </text>
            )}

            {/* Separate Lanes dimension sub-headers (preserved even when empty) */}
            {geometry.isSeparateLanes &&
              ph.laneHeaderOffsets.map((lh) => (
                <text
                  key={`lh-${ph.periodId}-${lh.dimensionId}`}
                  x={ph.centerX}
                  y={lh.y}
                  textAnchor="middle"
                  fill={palette.muted}
                  fontFamily={VIZ_FONT_MONO}
                  fontSize={16}
                  opacity={0.75}
                >
                  {lh.label}
                </text>
              ))}
          </g>
        ))}
      </g>

      {/* Layer 2: Ribbons (U-turns underneath -> dashed traces -> straight active ribbons -> cross-dimension) */}
      <g>
        {visibleRibbons.map((rb) => {
          const highlighted = isRibbonHighlighted(rb);
          if (isIsolation && !highlighted) return null;

          const baseOpacity = rb.opacity;
          const fillOpacity = rb.dashed
            ? 0
            : highlighted
            ? activeEntityKey || activeRibbonId
              ? Math.min(0.84, baseOpacity + 0.28)
              : baseOpacity
            : Math.min(0.08, baseOpacity * 0.2);

          const strokeOpacity = rb.dashed
            ? highlighted
              ? activeEntityKey || activeRibbonId
                ? Math.min(0.85, baseOpacity + 0.35)
                : baseOpacity
              : 0.06
            : highlighted && activeRibbonId === rb.id
            ? 0.9
            : 0;

          return (
            <path
              key={rb.id}
              d={rb.pathData}
              fill={rb.dashed ? 'none' : rb.color}
              fillOpacity={fillOpacity}
              stroke={rb.color}
              strokeOpacity={strokeOpacity}
              strokeWidth={rb.dashed ? rb.strokeWidth || 2.2 : rb.id === activeRibbonId ? 1.4 : 0}
              strokeDasharray={rb.dashed ? '6 5' : undefined}
              strokeLinecap={rb.dashed ? 'round' : undefined}
              className="cursor-pointer transition-opacity duration-150"
              onMouseEnter={() => {
                onHoverRibbon?.(rb);
                if (config.showEntityLabels && onHoverTooltip) {
                  if (rb.continuity) {
                    const delta = rb.continuity.rankDelta;
                    const deltaTxt =
                      delta > 0 ? `+${delta} rank` : delta < 0 ? `${delta} rank` : 'steady';
                    onHoverTooltip({
                      label: `${rb.displayLabel} (${rb.kind === 'historical_trace' ? 'Re-entry trace' : 'Continuity'})`,
                      detail: `#${rb.continuity.sourceRank} (${rb.continuity.sourceMetricValue}) → #${rb.continuity.targetRank} (${rb.continuity.targetMetricValue}) · ${deltaTxt}`,
                      swatch: rb.color,
                    });
                  } else if (rb.cross) {
                    onHoverTooltip({
                      label: rb.displayLabel,
                      detail: `${rb.cross.relationValue} ${metricUnit} (${rb.cross.relationType})`,
                      swatch: rb.color,
                    });
                  }
                }
              }}
              onMouseLeave={() => {
                onHoverRibbon?.(null);
                onHoverTooltip?.(null);
              }}
              onClick={(e) => {
                e.stopPropagation();
                onSelectRibbon?.(rb);
              }}
            />
          );
        })}
      </g>

      {/* Layer 3: Ranked entity nodes + labels (always above ribbons) */}
      <g>
        {visibleNodes.map((node) => {
          const highlighted = isNodeHighlighted(node);
          if (isIsolation && !highlighted) return null;

          const nodeOpacity = highlighted ? 1 : 0.22;
          const labelAnchor = node.labelSide === 'right' ? 'start' : 'end';
          const labelX = node.labelSide === 'right' ? node.rightX + 8 : node.leftX - 8;
          const centerY = node.y + node.height * 0.5;
          const isSelected = selectedEntityKey === node.identityKey;
          const markerX = node.labelSide === 'right' ? node.leftX - 7 : node.rightX + 7;

          return (
            <g
              key={node.nodeId}
              opacity={nodeOpacity}
              className="cursor-pointer transition-opacity duration-150"
              onMouseEnter={() => {
                onHoverNode?.(node);
                onHoverTooltip?.({
                  label: `#${node.rank} ${node.displayLabel}`,
                  detail: `${node.metricValue} ${metricUnit}${node.isReentry ? ' · Re-entry' : ''}`,
                  swatch: node.color,
                });
              }}
              onMouseLeave={() => {
                onHoverNode?.(null);
                onHoverTooltip?.(null);
              }}
              onClick={(e) => {
                e.stopPropagation();
                onSelectNode?.(node);
              }}
            >
              <rect
                x={node.x}
                y={node.y}
                width={node.width}
                height={node.height}
                rx={3.5}
                fill={node.color}
                stroke={
                  isSelected
                    ? palette.ink
                    : node.dimStyle.strokeWidth > 0
                    ? palette.ink
                    : node.isReentry
                    ? palette.ink
                    : 'none'
                }
                strokeWidth={
                  isSelected ? 2 : node.dimStyle.strokeWidth > 0 ? node.dimStyle.strokeWidth : node.isReentry ? 1.1 : 0
                }
                strokeDasharray={node.dimStyle.strokeDasharray || (node.isReentry ? '2.5 1.5' : undefined)}
              />

              {/* Multi-dimension secondary visual differentiator */}
              {analysis.dimensions.length > 1 &&
                renderDimensionMarker(node.dimStyle.marker, markerX, centerY, node.color, palette.ink)}

              {/* Sequential rank number inside bar */}
              {config.showRankLabels && node.height >= 16 && (
                <text
                  x={node.centerX}
                  y={centerY + 3.5}
                  textAnchor="middle"
                  fill={node.rankTextColor}
                  fontFamily={VIZ_FONT_MONO}
                  fontSize={16}
                  fontWeight={700}
                >
                  {node.rank}
                </text>
              )}

              {/* Entity display label */}
              {config.showEntityLabels && (
                <text
                  x={labelX}
                  y={config.showMetricValues ? centerY - 1.5 : centerY + 3}
                  textAnchor={labelAnchor}
                  fill={palette.ink}
                  fontFamily={VIZ_FONT_SANS}
                  fontSize={16}
                  fontWeight={isSelected ? 700 : 500}
                >
                  {fitLabelToWidth(node.displayLabel, 88, 10)}
                </text>
              )}

              {/* Metric value label (separate from entity label per Section 23.11) */}
              {config.showMetricValues && (
                <text
                  x={labelX}
                  y={config.showEntityLabels ? centerY + 10.5 : centerY + 3}
                  textAnchor={labelAnchor}
                  fill={palette.muted}
                  fontFamily={VIZ_FONT_MONO}
                  fontSize={16}
                >
                  {`${node.metricValue} ${metricUnit}`}
                </text>
              )}
            </g>
          );
        })}
      </g>

      {/* Layer 4: Legend card & metric semantics explanation */}
      {config.showLegend && (() => {
        const cardW = Math.max(260, geometry.viewBoxWidth - 84);
        const legCols = cardW >= 720 ? 3 : cardW >= 460 ? 2 : 1;
        const legRows = Math.max(1, Math.ceil(legendItems.length / legCols));
        const colW = (cardW - 32) / legCols;
        const dividerY = 44 + legRows * 24 + 6;
        const footerY = dividerY + 18;
        const cardH = footerY + 18;
        const showInlineNote = cardW >= 640;

        return (
          <g transform={`translate(42, ${geometry.legendTopY})`}>
            <rect
              x={0}
              y={0}
              width={cardW}
              height={cardH}
              rx={6}
              fill={palette.surfaceMuted}
              stroke={palette.grid}
              strokeWidth={1}
            />
            <text
              x={16}
              y={22}
              fill={palette.ink}
              fontFamily={VIZ_FONT_SANS}
              fontSize={16}
              fontWeight={700}
            >
              Persistent Entity Key &amp; Reading Guide
            </text>
            <text
              x={cardW - 16}
              y={22}
              textAnchor="end"
              fill={palette.muted}
              fontFamily={VIZ_FONT_MONO}
              fontSize={16}
            >
              {`Scale · ${geometry.pxPerMetricUnit.toFixed(2)} px/${metricUnit}`}
            </text>

            {/* Adaptive entity swatch columns */}
            {legendItems.map((item, idx) => {
              const col = idx % legCols;
              const row = Math.floor(idx / legCols);
              const lx = 16 + col * colW;
              const ly = 44 + row * 24;
              const labelMaxW = Math.max(60, colW - 118);
              return (
                <g key={`leg-${item.identityKey}`} transform={`translate(${lx}, ${ly})`}>
                  <rect x={0} y={-8} width={10} height={10} rx={2} fill={item.color} />
                  <text
                    x={16}
                    y={0.5}
                    fill={palette.ink}
                    fontFamily={VIZ_FONT_SANS}
                    fontSize={16}
                  >
                    {fitLabelToWidth(item.label, labelMaxW, 10)}
                  </text>
                  <text
                    x={colW - 14}
                    y={0.5}
                    textAnchor="end"
                    fill={palette.muted}
                    fontFamily={VIZ_FONT_MONO}
                    fontSize={16}
                  >
                    {`${item.appearances}p · ${item.total}${item.reentries > 0 ? ` · ${item.reentries}re` : ''}`}
                  </text>
                </g>
              );
            })}

            {/* Continuity vs Historical Trace & non-conservation note (Section 11.2) */}
            <line
              x1={16}
              y1={dividerY}
              x2={cardW - 16}
              y2={dividerY}
              stroke={palette.grid}
              strokeWidth={1}
            />
            <line
              x1={16}
              y1={footerY - 3.5}
              x2={36}
              y2={footerY - 3.5}
              stroke={palette.ink}
              strokeWidth={4}
              strokeOpacity={0.42}
            />
            <text x={42} y={footerY} fill={palette.muted} fontFamily={VIZ_FONT_SANS} fontSize={16}>
              Active continuity
            </text>
            <line
              x1={Math.min(cardW * 0.42, 168)}
              y1={footerY - 3.5}
              x2={Math.min(cardW * 0.42, 168) + 22}
              y2={footerY - 3.5}
              stroke={palette.ink}
              strokeWidth={2}
              strokeDasharray="5 4"
              strokeOpacity={0.4}
            />
            <text
              x={Math.min(cardW * 0.42, 168) + 28}
              y={footerY}
              fill={palette.muted}
              fontFamily={VIZ_FONT_SANS}
              fontSize={16}
            >
              Re-entry trace (skipped Top N)
            </text>
            {showInlineNote && (
              <text
                x={cardW - 16}
                y={footerY}
                textAnchor="end"
                fill={palette.muted}
                fontFamily={VIZ_FONT_MONO}
                fontSize={16}
              >
                Not flow-conserving · rank order strict
              </text>
            )}
          </g>
        );
      })()}
    </svg>
  );
};
