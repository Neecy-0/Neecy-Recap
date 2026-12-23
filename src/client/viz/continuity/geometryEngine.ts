import type {
  ContinuityFlowConfig,
  ContinuityFlowDataAvailability,
} from '../../../shared/types.ts';
import type {
  ContinuityAnalysisResult,
  ContinuityEdgeRecord,
  CrossDimensionEdgeRecord,
  RankedNodeRecord,
} from './continuityProcessor.ts';
import {
  CONTINUITY_ALL_STATS,
  CONTINUITY_FLOW_BASE_HEIGHT,
  CONTINUITY_FLOW_BASE_WIDTH,
} from './defaults.ts';
import {
  buildSerpentineLayoutPlan,
  type PlannedPeriodSlot,
  type SerpentineLayoutPlan,
} from './layoutPlanner.ts';
import {
  getDimensionVisualStyle,
  type ContinuityPaletteAllocator,
  type DimensionVisualStyle,
} from './paletteAllocator.ts';

export interface PositionedNode extends RankedNodeRecord {
  x: number;
  y: number;
  width: number;
  height: number;
  rightX: number;
  leftX: number;
  centerX: number;
  color: string;
  rankTextColor: string;
  labelSide: 'left' | 'right';
  dimStyle: DimensionVisualStyle;
  laneIndex: number;
}

export interface PositionedRibbon {
  id: string;
  kind: 'continuity' | 'historical_trace' | 'cross_dimension';
  identityKey: string;
  dimensionId: string;
  displayLabel: string;
  pathData: string;
  color: string;
  opacity: number;
  isUTurn: boolean;
  uTurnSide: 'right' | 'left' | null;
  dashed: boolean;
  strokeWidth?: number;
  continuity?: ContinuityEdgeRecord;
  cross?: CrossDimensionEdgeRecord;
  sourceCenterY: number;
  targetCenterY: number;
}

export interface PositionedPeriodHeader {
  periodId: string;
  shortLabel: string;
  label: string;
  order: number;
  rowIndex: number;
  direction: 'ltr' | 'rtl';
  centerX: number;
  topY: number;
  availability: ContinuityFlowDataAvailability;
  isEmpty: boolean;
  columnLeft: number;
  columnRight: number;
  columnBottom: number;
  laneHeaderOffsets: { dimensionId: string; label: string; y: number }[];
}

export interface ContinuityGeometry {
  viewBoxWidth: number;
  viewBoxHeight: number;
  pxPerMetricUnit: number;
  layoutPlan: SerpentineLayoutPlan;
  periodHeaders: PositionedPeriodHeader[];
  nodes: PositionedNode[];
  /** Ordered strictly: U-turns first (underneath), then historical traces, then straight active ribbons, then cross-dimension relations */
  ribbons: PositionedRibbon[];
  legendTopY: number;
  headerHeight: number;
  headerTitleY: number | null;
  headerSubtitleY: number | null;
  headerStatsY: number | null;
  headerDividerY: number | null;
  isSeparateLanes: boolean;
}

/**
 * Computes exact Continuity Flow node height from global pxPerMetricUnit (Section 23.2).
 * Uniform mode is intentionally omitted per CON-CF-018 Section 11.1.
 */
export function calculateNodeHeight(
  metricValue: number,
  pxPerMetricUnit: number,
  minNodeHeight: number
): number {
  return Math.max(minNodeHeight, Math.round(metricValue * pxPerMetricUnit));
}

function buildStraightLtrPath(src: PositionedNode, dst: PositionedNode): string {
  const x1 = src.rightX;
  const x2 = dst.leftX;
  const cpOffset = (x2 - x1) * 0.48;
  return [
    `M ${x1.toFixed(1)} ${src.y.toFixed(1)}`,
    `C ${(x1 + cpOffset).toFixed(1)} ${src.y.toFixed(1)}, ${(x2 - cpOffset).toFixed(1)} ${dst.y.toFixed(1)}, ${x2.toFixed(1)} ${dst.y.toFixed(1)}`,
    `L ${x2.toFixed(1)} ${(dst.y + dst.height).toFixed(1)}`,
    `C ${(x2 - cpOffset).toFixed(1)} ${(dst.y + dst.height).toFixed(1)}, ${(x1 + cpOffset).toFixed(1)} ${(src.y + src.height).toFixed(1)}, ${x1.toFixed(1)} ${(src.y + src.height).toFixed(1)}`,
    'Z',
  ].join(' ');
}

function buildStraightRtlPath(src: PositionedNode, dst: PositionedNode): string {
  const x1 = src.leftX;
  const x2 = dst.rightX;
  const cpOffset = (x1 - x2) * 0.48;
  return [
    `M ${x1.toFixed(1)} ${src.y.toFixed(1)}`,
    `C ${(x1 - cpOffset).toFixed(1)} ${src.y.toFixed(1)}, ${(x2 + cpOffset).toFixed(1)} ${dst.y.toFixed(1)}, ${x2.toFixed(1)} ${dst.y.toFixed(1)}`,
    `L ${x2.toFixed(1)} ${(dst.y + dst.height).toFixed(1)}`,
    `C ${(x2 + cpOffset).toFixed(1)} ${(dst.y + dst.height).toFixed(1)}, ${(x1 - cpOffset).toFixed(1)} ${(src.y + src.height).toFixed(1)}, ${x1.toFixed(1)} ${(src.y + src.height).toFixed(1)}`,
    'Z',
  ].join(' ');
}

/**
 * C-shaped cubic Bezier U-turn matching prototype Section 23.5.
 * Uses layout-planner bounds instead of hardcoded 24 / 876.
 */
function buildUTurnPath(
  src: PositionedNode,
  dst: PositionedNode,
  side: 'right' | 'left',
  canvasLeft: number,
  canvasRight: number,
  outerMargin: number,
  rankStaggerStep: number,
  minBendWidth: number
): string {
  const averageNodeHeight = (src.height + dst.height) * 0.5;
  const rankStagger = (src.rank - 1) * rankStaggerStep;
  const bend = Math.max(minBendWidth, averageNodeHeight * 0.55);

  if (side === 'right') {
    const outerCtrlX = canvasRight - outerMargin - Math.min(rankStagger, 72);
    const innerCtrlX = outerCtrlX - bend;
    return [
      `M ${src.rightX.toFixed(1)} ${src.y.toFixed(1)}`,
      `C ${outerCtrlX.toFixed(1)} ${src.y.toFixed(1)}, ${outerCtrlX.toFixed(1)} ${dst.y.toFixed(1)}, ${dst.rightX.toFixed(1)} ${dst.y.toFixed(1)}`,
      `L ${dst.rightX.toFixed(1)} ${(dst.y + dst.height).toFixed(1)}`,
      `C ${innerCtrlX.toFixed(1)} ${(dst.y + dst.height).toFixed(1)}, ${innerCtrlX.toFixed(1)} ${(src.y + src.height).toFixed(1)}, ${src.rightX.toFixed(1)} ${(src.y + src.height).toFixed(1)}`,
      'Z',
    ].join(' ');
  }

  const outerCtrlX = canvasLeft + outerMargin + Math.min(rankStagger, 72);
  const innerCtrlX = outerCtrlX + bend;
  return [
    `M ${src.leftX.toFixed(1)} ${src.y.toFixed(1)}`,
    `C ${outerCtrlX.toFixed(1)} ${src.y.toFixed(1)}, ${outerCtrlX.toFixed(1)} ${dst.y.toFixed(1)}, ${dst.leftX.toFixed(1)} ${dst.y.toFixed(1)}`,
    `L ${dst.leftX.toFixed(1)} ${(dst.y + dst.height).toFixed(1)}`,
    `C ${innerCtrlX.toFixed(1)} ${(dst.y + dst.height).toFixed(1)}, ${innerCtrlX.toFixed(1)} ${(src.y + src.height).toFixed(1)}, ${src.leftX.toFixed(1)} ${(src.y + src.height).toFixed(1)}`,
    'Z',
  ].join(' ');
}

/**
 * Historical trace stroke curve spanning skipped periods without creating fake nodes.
 * Uses a gentle arc offset above/below the direct midpoint so traces read distinctly
 * from consecutive active ribbons.
 */
function buildHistoricalTracePath(
  src: PositionedNode,
  dst: PositionedNode,
  srcSlot: PlannedPeriodSlot,
  dstSlot: PlannedPeriodSlot,
  canvasLeft: number,
  canvasRight: number,
  outerMargin: number
): string {
  const sy = src.y + src.height * 0.5;
  const ty = dst.y + dst.height * 0.5;
  const sameRow = srcSlot.rowIndex === dstSlot.rowIndex;

  if (sameRow) {
    const sx = src.centerX;
    const tx = dst.centerX;
    const arcLift = Math.min(92, 26 + Math.abs(tx - sx) * 0.14);
    const midY = Math.min(sy, ty) - arcLift;
    const midX = (sx + tx) * 0.5;
    return `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${midX.toFixed(1)} ${midY.toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`;
  }

  // Multi-row re-entry trace sweeps via outer edge matching source row direction
  const viaRight = srcSlot.direction === 'ltr';
  const sx = viaRight ? src.rightX : src.leftX;
  const tx = viaRight ? dst.rightX : dst.leftX;
  const ctrlX = viaRight
    ? canvasRight - outerMargin * 0.5
    : canvasLeft + outerMargin * 0.5;
  return `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${ctrlX.toFixed(1)} ${sy.toFixed(1)}, ${ctrlX.toFixed(1)} ${ty.toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`;
}

/**
 * Cross-dimension relation ribbon within the same period.
 * Thickness strictly follows relationValue * pxPerMetricUnit (CON-CF-018 Section 10.3 / 11.3).
 */
function buildCrossRelationPath(
  src: PositionedNode,
  dst: PositionedNode,
  relationValue: number,
  pxPerMetricUnit: number,
  srcOffsetY: number,
  dstOffsetY: number,
  side: 'right' | 'left'
): { pathData: string; thickness: number } {
  const thickness = Math.max(2.5, Math.min(Math.min(src.height, dst.height), relationValue * pxPerMetricUnit));
  const y1 = Math.min(src.y + src.height - thickness, src.y + srcOffsetY);
  const y2 = Math.min(dst.y + dst.height - thickness, dst.y + dstOffsetY);
  const x = side === 'right' ? src.rightX : src.leftX;
  const arcOffset = side === 'right' ? 34 : -34;
  const cpX = x + arcOffset;
  const pathData = [
    `M ${x.toFixed(1)} ${y1.toFixed(1)}`,
    `C ${cpX.toFixed(1)} ${y1.toFixed(1)}, ${cpX.toFixed(1)} ${y2.toFixed(1)}, ${x.toFixed(1)} ${y2.toFixed(1)}`,
    `L ${x.toFixed(1)} ${(y2 + thickness).toFixed(1)}`,
    `C ${(cpX - Math.sign(arcOffset) * 6).toFixed(1)} ${(y2 + thickness).toFixed(1)}, ${(cpX - Math.sign(arcOffset) * 6).toFixed(1)} ${(y1 + thickness).toFixed(1)}, ${x.toFixed(1)} ${(y1 + thickness).toFixed(1)}`,
    'Z',
  ].join(' ');
  return { pathData, thickness };
}

export function computeContinuityGeometry(
  analysis: ContinuityAnalysisResult,
  config: ContinuityFlowConfig,
  allocator: ContinuityPaletteAllocator,
  viewport?: { width: number; height: number }
): ContinuityGeometry {
  const g = config.geometry;
  const hasViewport = Boolean(
    viewport &&
      Number.isFinite(viewport.width) &&
      Number.isFinite(viewport.height) &&
      viewport.width >= 120 &&
      viewport.height >= 120
  );

  // Match the container div's aspect ratio while keeping coordinate space legible for labels & U-turns.
  const minCoordW = 640;
  const maxCoordW = 1440;
  let viewBoxWidth = CONTINUITY_FLOW_BASE_WIDTH;
  let baseHeight = CONTINUITY_FLOW_BASE_HEIGHT;

  if (hasViewport && viewport) {
    const ratio = Math.max(0.35, Math.min(3.5, viewport.width / viewport.height));
    if (viewport.width < minCoordW) {
      viewBoxWidth = minCoordW;
      baseHeight = Math.round(minCoordW / ratio);
    } else if (viewport.width > maxCoordW) {
      viewBoxWidth = maxCoordW;
      baseHeight = Math.round(maxCoordW / ratio);
    } else {
      viewBoxWidth = Math.round(viewport.width);
      baseHeight = Math.round(viewport.height);
    }
    baseHeight = Math.max(360, baseHeight);
  }

  const isSeparateLanes =
    config.layoutMode === 'separate_lanes' && analysis.dimensions.length > 1;
  const dimOrder = analysis.dimensions.map((d) => d.id);

  const layoutPlan = buildSerpentineLayoutPlan(analysis.periods.map((p) => p.id));

  // Adaptive header: reserve space only for visible title / subtitle / stats, like the legend.
  const showHeaderTitle = config.showHeaderTitle !== false;
  const showHeaderSubtitle = config.showHeaderSubtitle !== false;
  const hasHeaderStats = config.visibleStats.some((k) =>
    CONTINUITY_ALL_STATS.some((s) => s.key === k)
  );
  let headerCursor = 20;
  let headerTitleY: number | null = null;
  let headerSubtitleY: number | null = null;
  let headerStatsY: number | null = null;
  if (showHeaderTitle) {
    headerCursor += 28;
    headerTitleY = headerCursor;
    headerCursor += 10;
  }
  if (showHeaderSubtitle) {
    headerCursor += 14;
    headerSubtitleY = headerCursor;
    headerCursor += 10;
  }
  if (hasHeaderStats) {
    headerCursor += 12;
    headerStatsY = headerCursor;
    headerCursor += 8;
  }
  const hasHeaderContent =
    headerTitleY !== null || headerSubtitleY !== null || headerStatsY !== null;
  const headerDividerY = hasHeaderContent ? headerCursor + 6 : null;
  const headerHeight =
    headerDividerY !== null ? headerDividerY + (baseHeight < 560 ? 12 : 20) : 20;
  const uTurnReserve = Math.max(
    viewBoxWidth < 740 ? 60 : 76,
    g.outerMargin + g.minBendWidth + (viewBoxWidth < 740 ? 14 : 30)
  );
  const usableWidth = Math.max(240, viewBoxWidth - uTurnReserve * 2);

  // Reserve vertical space for rows & legend matching adaptive legend column count
  const legendInnerW = Math.max(200, viewBoxWidth - 84);
  const legendCols = legendInnerW >= 720 ? 3 : legendInnerW >= 460 ? 2 : 1;
  const legendRows = Math.max(1, Math.ceil(Math.min(12, analysis.entityHistories.size) / legendCols));
  const legendCardH = legendRows * 24 + 80;
  const legendReserve = config.showLegend ? legendCardH + 34 : 36;
  const effectiveRowGap = hasViewport && baseHeight < 680 ? Math.min(g.rowGap, 38) : g.rowGap;
  const availableBodyH = Math.max(
    220,
    baseHeight - headerHeight - legendReserve - 24
  );
  const rowCount = Math.max(1, layoutPlan.rowCount);
  const targetRowH = Math.max(
    hasViewport ? 110 : 180,
    Math.floor((availableBodyH - effectiveRowGap * (rowCount - 1)) / rowCount)
  );

  // Compute global pxPerMetricUnit across ALL periods (single global scale, NEVER per-period!)
  const maxNodesPerCol = Math.max(
    1,
    ...analysis.periods.map((p) => (analysis.nodesByPeriod.get(p.id) || []).length),
    config.topN
  );
  const dimDividerReserve = isSeparateLanes
    ? Math.max(0, analysis.dimensions.length - 1) * 26
    : analysis.dimensions.length > 1
    ? Math.max(0, analysis.dimensions.length - 1) * 14
    : 0;

  let autoPxPerUnit = 1.32;
  if (analysis.globalMaxMetricValue > 0) {
    // Estimate tallest column sum at baseline scale
    let maxColSum = 0;
    let maxColCount = 1;
    for (const p of analysis.periods) {
      const pNodes = analysis.nodesByPeriod.get(p.id) || [];
      if (pNodes.length === 0) continue;
      const sum = pNodes.reduce((s, n) => s + n.metricValue, 0);
      if (sum > maxColSum) {
        maxColSum = sum;
        maxColCount = pNodes.length;
      }
    }
    const usableColH = Math.max(
      90,
      targetRowH - 52 - g.nodeGap * Math.max(0, maxColCount - 1) - dimDividerReserve
    );
    if (maxColSum > 0) {
      // Reserve minimum height share safely while preserving global proportionality
      autoPxPerUnit = Math.max(0.25, Math.min(24, usableColH / maxColSum));
    }
  }
  const pxPerMetricUnit =
    g.pxPerMetricUnit !== null && g.pxPerMetricUnit > 0
      ? g.pxPerMetricUnit
      : autoPxPerUnit;

  // Compute actual required height for each row using the global scale
  const rowHeights: number[] = [];
  for (let r = 0; r < layoutPlan.rows.length; r++) {
    const rSlots = layoutPlan.rows[r];
    let tallest = Math.max(
      120,
      isSeparateLanes ? analysis.dimensions.length * (config.topN * g.minNodeHeight * 0.8 + 44) : 140
    );
    for (const slot of rSlots) {
      const pNodes = analysis.nodesByPeriod.get(slot.periodId) || [];
      if (pNodes.length === 0) continue;
      let colH = 0;
      let prevDim: string | null = null;
      for (const n of pNodes) {
        if (prevDim && prevDim !== n.dimensionId) {
          colH += isSeparateLanes ? 26 : 12;
        }
        colH += calculateNodeHeight(n.metricValue, pxPerMetricUnit, g.minNodeHeight) + g.nodeGap;
        prevDim = n.dimensionId;
      }
      if (colH > tallest) tallest = colH;
    }
    rowHeights.push(tallest + 46); // +46 for period header label
  }

  const totalBodyHeight =
    rowHeights.reduce((s, h) => s + h, 0) + effectiveRowGap * Math.max(0, rowCount - 1);
  const legendTopY = headerHeight + totalBodyHeight + 28;
  const viewBoxHeight = Math.max(
    baseHeight,
    Math.ceil(legendTopY + legendReserve)
  );

  // Position period columns and nodes
  const periodMetaById = new Map(analysis.periods.map((p) => [p.id, p]));
  const nodes: PositionedNode[] = [];
  const positionedById = new Map<string, PositionedNode>();
  const periodHeaders: PositionedPeriodHeader[] = [];

  let rowTopCursor = headerHeight;
  for (let r = 0; r < layoutPlan.rows.length; r++) {
    const rowSlots = layoutPlan.rows[r];
    const rowCols = rowSlots.length;
    const colSpan = rowCols > 0 ? usableWidth / rowCols : usableWidth;
    const rowH = rowHeights[r];

    // Sort visually left-to-right for header placement
    const visualSlots = [...rowSlots].sort((a, b) => a.colIndex - b.colIndex);

    for (const slot of visualSlots) {
      const pMeta = periodMetaById.get(slot.periodId)!;
      const centerX = uTurnReserve + colSpan * (slot.colIndex + 0.5);
      const colLeft = centerX - colSpan * 0.44;
      const colRight = centerX + colSpan * 0.44;
      const pNodes = analysis.nodesByPeriod.get(slot.periodId) || [];
      const laneHeaderOffsets: { dimensionId: string; label: string; y: number }[] = [];

      // Row-based label side: odd rows (1-indexed) right, even rows left
      const labelSide: 'left' | 'right' = r % 2 === 0 ? 'right' : 'left';

      let nodeY = rowTopCursor + 44;

      if (isSeparateLanes) {
        // Reserve identical vertical lanes for every active dimension (empty lanes preserved per Section 7.3)
        const perDim = analysis.nodesByPeriodAndDim.get(slot.periodId);
        const laneBaseHeight = Math.max(
          84,
          (rowH - 46 - 24 * (analysis.dimensions.length - 1)) / analysis.dimensions.length
        );
        for (let di = 0; di < analysis.dimensions.length; di++) {
          const dimDef = analysis.dimensions[di];
          const laneTop = rowTopCursor + 44 + di * (laneBaseHeight + 24);
          laneHeaderOffsets.push({
            dimensionId: dimDef.id,
            label: dimDef.shortLabel,
            y: laneTop - 6,
          });
          const dimNodes = perDim?.get(dimDef.id) || [];
          let laneCursorY = laneTop;
          for (const rec of dimNodes) {
            const h = calculateNodeHeight(rec.metricValue, pxPerMetricUnit, g.minNodeHeight);
            const color = allocator.getColor(rec.identityKey, rec.dimensionId);
            const pNode: PositionedNode = {
              ...rec,
              x: centerX - g.barWidth / 2,
              y: laneCursorY,
              width: g.barWidth,
              height: h,
              leftX: centerX - g.barWidth / 2,
              rightX: centerX + g.barWidth / 2,
              centerX,
              color,
              rankTextColor: allocator.getTextColorOn(color),
              labelSide,
              dimStyle: getDimensionVisualStyle(rec.dimensionId, dimOrder),
              laneIndex: di,
            };
            nodes.push(pNode);
            positionedById.set(pNode.nodeId, pNode);
            laneCursorY += h + g.nodeGap;
          }
        }
      } else {
        // Unified flow: grouped by dimension order, then strict rank
        let prevDim: string | null = null;
        for (const rec of pNodes) {
          if (prevDim && prevDim !== rec.dimensionId) {
            nodeY += 12;
          }
          const h = calculateNodeHeight(rec.metricValue, pxPerMetricUnit, g.minNodeHeight);
          const color = allocator.getColor(rec.identityKey, rec.dimensionId);
          const di = Math.max(0, dimOrder.indexOf(rec.dimensionId));
          const pNode: PositionedNode = {
            ...rec,
            x: centerX - g.barWidth / 2,
            y: nodeY,
            width: g.barWidth,
            height: h,
            leftX: centerX - g.barWidth / 2,
            rightX: centerX + g.barWidth / 2,
            centerX,
            color,
            rankTextColor: allocator.getTextColorOn(color),
            labelSide,
            dimStyle: getDimensionVisualStyle(rec.dimensionId, dimOrder),
            laneIndex: di,
          };
          nodes.push(pNode);
          positionedById.set(pNode.nodeId, pNode);
          nodeY += h + g.nodeGap;
          prevDim = rec.dimensionId;
        }
      }

      periodHeaders.push({
        periodId: pMeta.id,
        shortLabel: pMeta.shortLabel,
        label: pMeta.label,
        order: pMeta.order,
        rowIndex: r,
        direction: slot.direction,
        centerX,
        topY: rowTopCursor,
        availability: pMeta.availability,
        isEmpty: pNodes.length === 0,
        columnLeft: colLeft,
        columnRight: colRight,
        columnBottom: rowTopCursor + rowH - 8,
        laneHeaderOffsets,
      });
    }

    rowTopCursor += rowH + effectiveRowGap;
  }

  // Keep headers sorted chronologically for consumers
  periodHeaders.sort((a, b) => a.order - b.order);

  // Build ribbons: U-turns first, then historical traces, then straight active ribbons, then cross-dimension relations
  const uTurnRibbons: PositionedRibbon[] = [];
  const straightRibbons: PositionedRibbon[] = [];
  const traceRibbons: PositionedRibbon[] = [];
  const crossRibbons: PositionedRibbon[] = [];

  for (const edge of analysis.continuityEdges) {
    const src = positionedById.get(edge.sourceNodeId);
    const dst = positionedById.get(edge.targetNodeId);
    const srcSlot = layoutPlan.slotByPeriodId.get(edge.sourcePeriodId);
    const dstSlot = layoutPlan.slotByPeriodId.get(edge.targetPeriodId);
    if (!src || !dst || !srcSlot || !dstSlot) continue;

    const isUTurn = srcSlot.rowIndex !== dstSlot.rowIndex;
    const uTurnSide = isUTurn ? srcSlot.uTurnExitSide || 'right' : null;
    const pathData = isUTurn
      ? buildUTurnPath(
          src,
          dst,
          uTurnSide!,
          0,
          viewBoxWidth,
          g.outerMargin,
          g.rankStagger,
          g.minBendWidth
        )
      : srcSlot.direction === 'ltr'
      ? buildStraightLtrPath(src, dst)
      : buildStraightRtlPath(src, dst);

    const ribbon: PositionedRibbon = {
      id: edge.id,
      kind: 'continuity',
      identityKey: edge.identityKey,
      dimensionId: edge.dimensionId,
      displayLabel: edge.displayLabel,
      pathData,
      color: src.color,
      opacity: g.ribbonOpacity,
      isUTurn,
      uTurnSide,
      dashed: false,
      continuity: edge,
      sourceCenterY: src.y + src.height * 0.5,
      targetCenterY: dst.y + dst.height * 0.5,
    };
    if (isUTurn) {
      uTurnRibbons.push(ribbon);
    } else {
      straightRibbons.push(ribbon);
    }
  }

  if (config.showHistoricalTrace) {
    for (const edge of analysis.traceEdges) {
      const src = positionedById.get(edge.sourceNodeId);
      const dst = positionedById.get(edge.targetNodeId);
      const srcSlot = layoutPlan.slotByPeriodId.get(edge.sourcePeriodId);
      const dstSlot = layoutPlan.slotByPeriodId.get(edge.targetPeriodId);
      if (!src || !dst || !srcSlot || !dstSlot) continue;

      const pathData = buildHistoricalTracePath(
        src,
        dst,
        srcSlot,
        dstSlot,
        0,
        viewBoxWidth,
        g.outerMargin
      );
      traceRibbons.push({
        id: edge.id,
        kind: 'historical_trace',
        identityKey: edge.identityKey,
        dimensionId: edge.dimensionId,
        displayLabel: edge.displayLabel,
        pathData,
        color: src.color,
        opacity: g.traceOpacity,
        isUTurn: srcSlot.rowIndex !== dstSlot.rowIndex,
        uTurnSide: null,
        dashed: true,
        strokeWidth: 2.2,
        continuity: edge,
        sourceCenterY: src.y + src.height * 0.5,
        targetCenterY: dst.y + dst.height * 0.5,
      });
    }
  }

  // Cross-dimension relations (stacked offsets along node side)
  const srcRelOffset = new Map<string, number>();
  const dstRelOffset = new Map<string, number>();
  for (const rel of analysis.crossEdges) {
    const src = positionedById.get(rel.sourceNodeId);
    const dst = positionedById.get(rel.targetNodeId);
    const srcSlot = layoutPlan.slotByPeriodId.get(rel.periodId);
    if (!src || !dst || !srcSlot) continue;

    const side: 'right' | 'left' = srcSlot.direction === 'ltr' ? 'left' : 'right';
    const so = srcRelOffset.get(src.nodeId) ?? 0;
    const doff = dstRelOffset.get(dst.nodeId) ?? 0;
    const { pathData, thickness } = buildCrossRelationPath(
      src,
      dst,
      rel.relationValue,
      pxPerMetricUnit,
      so,
      doff,
      side
    );
    srcRelOffset.set(src.nodeId, so + thickness * 0.5);
    dstRelOffset.set(dst.nodeId, doff + thickness * 0.5);

    crossRibbons.push({
      id: rel.id,
      kind: 'cross_dimension',
      identityKey: rel.sourceIdentityKey,
      dimensionId: rel.sourceDimensionId,
      displayLabel: `${rel.sourceLabel} → ${rel.targetLabel}`,
      pathData,
      color: src.color,
      opacity: Math.max(0.28, g.ribbonOpacity * 0.85),
      isUTurn: false,
      uTurnSide: null,
      dashed: false,
      cross: rel,
      sourceCenterY: src.y + src.height * 0.5,
      targetCenterY: dst.y + dst.height * 0.5,
    });
  }

  // Layer order: U-turns underneath -> historical traces -> straight continuity ribbons -> cross-dimension ribbons
  const ribbons = [...uTurnRibbons, ...traceRibbons, ...straightRibbons, ...crossRibbons];

  // Quiet reference unused variable guard for maxNodesPerCol
  void maxNodesPerCol;

  return {
    viewBoxWidth,
    viewBoxHeight,
    pxPerMetricUnit,
    layoutPlan,
    periodHeaders,
    nodes,
    ribbons,
    legendTopY,
    headerHeight,
    headerTitleY,
    headerSubtitleY,
    headerStatsY,
    headerDividerY,
    isSeparateLanes,
  };
}
