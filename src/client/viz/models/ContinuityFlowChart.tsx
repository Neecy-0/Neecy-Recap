import React, { useMemo } from 'react';
import type {
  ContinuityFlowConfig,
  ContinuityFlowDataset,
  DataQueryResult,
} from '../../../shared/types.ts';
import { ContinuityFlowSvgCanvas } from '../continuity/ContinuityFlowSvgCanvas.tsx';
import { analyzeContinuityFlow } from '../continuity/continuityProcessor.ts';
import { createDefaultContinuityFlowConfig } from '../continuity/defaults.ts';
import { computeContinuityGeometry } from '../continuity/geometryEngine.ts';
import { createContinuityPaletteAllocator } from '../continuity/paletteAllocator.ts';
import type { VizModelProps } from '../shared/types.ts';

/**
 * Fallback adapter when Continuity Flow is rendered through generic DataQueryResult
 * (e.g., compact Workbench preview blocks before a full Continuity Flow dataset is fetched).
 */
function adaptQueryResultToContinuityDataset(
  result: DataQueryResult,
  primaryDim: string,
  secondaryDim?: string
): ContinuityFlowDataset {
  const safeDim = (primaryDim.startsWith('time_') ? 'artist' : primaryDim) as ContinuityFlowConfig['dimensions'][number];
  const nowMs = Date.UTC(2026, 0, 1);
  const periods = [
    { id: 'p_1', label: 'Current Scope', shortLabel: 'P1', order: 0, startUtc: new Date(nowMs).toISOString(), endUtcExclusive: new Date(nowMs + 86_400_000).toISOString(), durationDays: 1, availability: 'available' as const },
  ];

  const entities = result.rows
    .filter((r) => !r.isMissing && r.value > 0)
    .map((r) => ({
      identityKey: r.colorKey || `${safeDim}:name:${r.label.toLowerCase()}`,
      dimensionId: safeDim,
      sourceId: 'neecap_normalized',
      stableId: r.colorKey || null,
      displayLabel: r.label,
    }));

  const observations = result.rows
    .filter((r) => !r.isMissing && r.value > 0)
    .map((r) => ({
      periodId: 'p_1',
      dimensionId: safeDim,
      identityKey: r.colorKey || `${safeDim}:name:${r.label.toLowerCase()}`,
      displayLabel: r.label,
      metricValue: Math.max(0, r.value),
      rawCount: Math.max(0, r.rawCount),
    }));

  void secondaryDim;

  return {
    adapterId: 'neecap_normalized',
    generatedAtUtc: new Date().toISOString(),
    timeZone: 'UTC',
    metric: {
      id: 'total_scrobbles',
      label: result.summary.metricLabel || 'Scrobbles',
      unit: 'plays',
      unitComparableAcrossDimensions: true,
      description: 'Adapted from normalized DataQueryResult.',
    },
    dimensions: [{ id: safeDim, label: result.summary.dimensionLabel || safeDim, shortLabel: safeDim.slice(0, 3).toUpperCase() }],
    periods,
    entities,
    observations,
    relations: [],
    warnings: [],
    dataAvailability: observations.length > 0 ? 'available' : 'empty',
    totalNormalizedScrobblesInScope: result.summary.matchedScrobbles,
  };
}

const ContinuityFlowChart: React.FC<VizModelProps> = ({
  width,
  height,
  query,
  encoding,
  result,
  palette,
  accessibleDescription,
  svgRef,
  onHover,
}) => {
  const { config, analysis, geometry } = useMemo(() => {
    const dim = (query.dimension.startsWith('time_') ? 'artist' : query.dimension) as ContinuityFlowConfig['dimensions'][number];
    const baseCfg = createDefaultContinuityFlowConfig();
    baseCfg.dimensions = [dim];
    baseCfg.topN = Math.max(1, Math.min(12, query.limit > 0 ? query.limit : 5));
    baseCfg.showEntityLabels = encoding.showLabels;
    baseCfg.showLegend = encoding.showLegend;
    baseCfg.geometry.ribbonOpacity = Math.max(0.15, Math.min(0.85, encoding.opacity * 0.48));

    const ds = adaptQueryResultToContinuityDataset(result, query.dimension, query.secondaryDimension);
    const analyzed = analyzeContinuityFlow(ds, baseCfg);
    const allocator = createContinuityPaletteAllocator({
      paletteId: palette.id,
      isDark: palette.isDark,
      entities: ds.entities,
      overrides: baseCfg.entityColorOverrides,
    });
    const geom = computeContinuityGeometry(analyzed, baseCfg, allocator);
    return { config: baseCfg, analysis: analyzed, geometry: geom };
  }, [query, encoding, result, palette]);

  return (
    <svg
      ref={svgRef}
      width="100%"
      height="100%"
      viewBox={`0 0 ${width} ${height}`}
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label={accessibleDescription}
      preserveAspectRatio="xMidYMid meet"
      className="select-none"
    >
      <desc>{accessibleDescription}</desc>
      <rect x={0} y={0} width={width} height={height} fill={palette.bg} />
      <ContinuityFlowSvgCanvas
        title={encoding.title || 'Continuity Flow'}
        subtitle={encoding.subtitle}
        analysis={analysis}
        geometry={geometry}
        config={config}
        palette={palette}
        accessibleDescription={accessibleDescription}
        onHoverTooltip={encoding.showTooltips ? onHover : undefined}
        forceFullRender
      />
    </svg>
  );
};

export default ContinuityFlowChart;
