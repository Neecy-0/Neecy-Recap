import type {
  ContinuityFlowConfig,
  ContinuityFlowDataAvailability,
  ContinuityFlowDataset,
  ContinuityFlowEntity,
  ContinuityFlowObservation,
  ContinuityFlowPeriodInput,
  ContinuityFlowRelationObservation,
  ContinuityFlowValidationResult,
} from '../../../shared/types.ts';
import { isValidHexColor } from './defaults.ts';

export interface RankedNodeRecord {
  nodeId: string;
  periodId: string;
  periodOrder: number;
  dimensionId: string;
  identityKey: string;
  displayLabel: string;
  metricValue: number;
  rawCount: number;
  rank: number; // strictly sequential 1, 2, 3...
  isReentry: boolean;
  previousVisiblePeriodOrder: number | null;
}

export interface ContinuityEdgeRecord {
  id: string;
  kind: 'continuity' | 'historical_trace';
  identityKey: string;
  dimensionId: string;
  displayLabel: string;
  sourceNodeId: string;
  targetNodeId: string;
  sourcePeriodId: string;
  targetPeriodId: string;
  sourcePeriodOrder: number;
  targetPeriodOrder: number;
  sourceRank: number;
  targetRank: number;
  rankDelta: number; // source.rank - target.rank (>0 improved, <0 declined, 0 unchanged)
  sourceMetricValue: number;
  targetMetricValue: number;
  skippedPeriodIds: string[];
}

export interface CrossDimensionEdgeRecord {
  id: string;
  kind: 'cross_dimension';
  periodId: string;
  periodOrder: number;
  relationType: string;
  sourceNodeId: string;
  targetNodeId: string;
  sourceDimensionId: string;
  targetDimensionId: string;
  sourceIdentityKey: string;
  targetIdentityKey: string;
  sourceLabel: string;
  targetLabel: string;
  relationValue: number;
}

export interface EntityHistorySummary {
  identityKey: string;
  dimensionId: string;
  displayLabel: string;
  appearances: {
    periodId: string;
    periodLabel: string;
    periodShortLabel: string;
    periodOrder: number;
    rank: number;
    metricValue: number;
    isReentry: boolean;
  }[];
  totalActivity: number;
  appearanceCount: number;
  reentryCount: number;
  longestStreak: number;
  bestRank: number;
  worstRank: number;
}

export interface ContinuityAnalysisResult {
  validation: ContinuityFlowValidationResult;
  periods: ContinuityFlowPeriodInput[];
  dimensions: ContinuityFlowDataset['dimensions'];
  metric: ContinuityFlowDataset['metric'];
  nodes: RankedNodeRecord[];
  nodesByPeriod: Map<string, RankedNodeRecord[]>;
  nodesByPeriodAndDim: Map<string, Map<string, RankedNodeRecord[]>>;
  continuityEdges: ContinuityEdgeRecord[];
  traceEdges: ContinuityEdgeRecord[];
  crossEdges: CrossDimensionEdgeRecord[];
  entities: Map<string, ContinuityFlowEntity>;
  entityHistories: Map<string, EntityHistorySummary>;
  globalMaxMetricValue: number;
  periodAvailability: Map<string, ContinuityFlowDataAvailability>;
  stats: {
    nodeCount: number;
    transitionCount: number;
    reentryCount: number;
    periodCount: number;
    totalActivity: number;
    avgPersistence: number;
    crossRelationCount: number;
  };
}

export function validateContinuityFlow(
  dataset: ContinuityFlowDataset,
  config: ContinuityFlowConfig
): ContinuityFlowValidationResult {
  const hardErrors: string[] = [];
  const softWarnings: string[] = [...dataset.warnings];

  // Hard validation: period ordering & overlap
  const sortedPeriods = [...dataset.periods].sort((a, b) => a.order - b.order);
  for (let i = 0; i < sortedPeriods.length; i++) {
    const p = sortedPeriods[i];
    const startMs = Date.parse(p.startUtc);
    const endMs = Date.parse(p.endUtcExclusive);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      hardErrors.push(`Period "${p.shortLabel}" has invalid time bounds.`);
    }
    if (i > 0) {
      const prevEnd = Date.parse(sortedPeriods[i - 1].endUtcExclusive);
      if (startMs < prevEnd) {
        hardErrors.push(
          `Periods "${sortedPeriods[i - 1].shortLabel}" and "${p.shortLabel}" overlap.`
        );
      }
    }
  }

  // Hard validation: metric integrity
  for (const obs of dataset.observations) {
    if (!obs.identityKey || !obs.identityKey.trim()) {
      hardErrors.push(`Observation in period "${obs.periodId}" is missing a valid identity key.`);
      break;
    }
    if (!Number.isFinite(obs.metricValue) || obs.metricValue < 0) {
      hardErrors.push(
        `Invalid metric value (${String(obs.metricValue)}) for "${obs.displayLabel}".`
      );
      break;
    }
  }

  // Hard validation: unified ranking across incompatible units
  if (
    config.dimensions.length > 1 &&
    config.rankingMode === 'unified' &&
    !dataset.metric.unitComparableAcrossDimensions
  ) {
    hardErrors.push(
      `Unified ranking is invalid for metric "${dataset.metric.label}" across multiple dimensions.`
    );
  }

  // Hard validation: relationship mapping references
  const knownEntityKeys = new Set(dataset.entities.map((e) => e.identityKey));
  for (const rel of dataset.relations) {
    if (
      !knownEntityKeys.has(rel.sourceIdentityKey) ||
      !knownEntityKeys.has(rel.targetIdentityKey)
    ) {
      hardErrors.push(
        `Cross-dimension relation "${rel.relationType}" references an unknown entity.`
      );
      break;
    }
  }

  // Hard validation: color inputs
  if (config.surfaceColorOverride && !isValidHexColor(config.surfaceColorOverride)) {
    hardErrors.push(`Invalid surface color override: "${config.surfaceColorOverride}".`);
  }
  for (const [k, hex] of Object.entries(config.entityColorOverrides || {})) {
    if (!isValidHexColor(hex)) {
      hardErrors.push(`Invalid custom color "${hex}" for entity "${k}".`);
      break;
    }
  }

  // Hard validation: Top N bounds
  if (!Number.isFinite(config.topN) || config.topN < 1) {
    hardErrors.push('Top N must be a positive integer.');
  }

  // Soft validation: performance & density advisories
  if (config.topN > 12) {
    softWarnings.push(`Top ${config.topN} per period creates dense columns and overlapping ribbons.`);
  }
  if (dataset.periods.length > 20) {
    softWarnings.push(`${dataset.periods.length} periods may require zoom/pan or progressive rendering.`);
  }
  if (config.dimensions.length > 3) {
    softWarnings.push(`${config.dimensions.length} active dimensions increase vertical canvas density.`);
  }
  const estimatedElements = config.topN * dataset.periods.length * config.dimensions.length;
  if (estimatedElements > 120) {
    softWarnings.push('Progressive rendering is active for this high-complexity flow.');
  }

  return { hardErrors, softWarnings };
}

/**
 * Deterministic comparator for strict sequential ranking (Section 8.3 / 21.3):
 * 1. metricValue DESC
 * 2. displayLabel lowercased code-point ASC
 * 3. identityKey ASC
 */
function compareRankEntries(
  a: { metricValue: number; displayLabel: string; identityKey: string },
  b: { metricValue: number; displayLabel: string; identityKey: string }
): number {
  if (b.metricValue !== a.metricValue) return b.metricValue - a.metricValue;
  const al = a.displayLabel.toLowerCase();
  const bl = b.displayLabel.toLowerCase();
  if (al !== bl) return al < bl ? -1 : 1;
  return a.identityKey < b.identityKey ? -1 : a.identityKey > b.identityKey ? 1 : 0;
}

export function analyzeContinuityFlow(
  dataset: ContinuityFlowDataset,
  config: ContinuityFlowConfig
): ContinuityAnalysisResult {
  const validation = validateContinuityFlow(dataset, config);
  const periods = [...dataset.periods].sort((a, b) => a.order - b.order);
  const periodById = new Map(periods.map((p) => [p.id, p]));
  const periodAvailability = new Map(periods.map((p) => [p.id, p.availability]));

  const entities = new Map<string, ContinuityFlowEntity>();
  for (const e of dataset.entities) {
    entities.set(e.identityKey, e);
  }

  const activeDims = config.dimensions.filter((d) =>
    dataset.dimensions.some((dd) => dd.id === d)
  );
  const effectiveDims =
    activeDims.length > 0 ? activeDims : dataset.dimensions.map((d) => d.id);
  const activeDimSet = new Set<string>(effectiveDims);
  const topN = Math.max(1, Math.floor(config.topN || 5));

  // Filter observations to active dimensions and strictly positive values (zero = absent, Section 9.3)
  const validObs = dataset.observations.filter(
    (o) =>
      activeDimSet.has(o.dimensionId) &&
      periodById.has(o.periodId) &&
      Number.isFinite(o.metricValue) &&
      o.metricValue > 0
  );

  // Global Top N pre-selection if configured
  const globalAllowedKeysByDim = new Map<string, Set<string>>();
  let globalAllowedUnified: Set<string> | null = null;

  if (config.topNScope === 'global') {
    const totalsByEntity = new Map<
      string,
      { identityKey: string; dimensionId: string; displayLabel: string; metricValue: number }
    >();
    for (const o of validObs) {
      const prev = totalsByEntity.get(o.identityKey);
      if (!prev) {
        totalsByEntity.set(o.identityKey, {
          identityKey: o.identityKey,
          dimensionId: o.dimensionId,
          displayLabel: o.displayLabel,
          metricValue: o.metricValue,
        });
      } else {
        prev.metricValue += o.metricValue;
      }
    }

    if (config.rankingMode === 'unified' && dataset.metric.unitComparableAcrossDimensions) {
      const sorted = Array.from(totalsByEntity.values()).sort(compareRankEntries);
      globalAllowedUnified = new Set(sorted.slice(0, topN).map((x) => x.identityKey));
    } else {
      for (const dim of effectiveDims) {
        const dimList = Array.from(totalsByEntity.values())
          .filter((x) => x.dimensionId === dim)
          .sort(compareRankEntries);
        globalAllowedKeysByDim.set(dim, new Set(dimList.slice(0, topN).map((x) => x.identityKey)));
      }
    }
  }

  // Group valid observations by period
  const obsByPeriod = new Map<string, ContinuityFlowObservation[]>();
  for (const p of periods) obsByPeriod.set(p.id, []);
  for (const o of validObs) {
    obsByPeriod.get(o.periodId)?.push(o);
  }

  const nodes: RankedNodeRecord[] = [];
  const nodesByPeriod = new Map<string, RankedNodeRecord[]>();
  const nodesByPeriodAndDim = new Map<string, Map<string, RankedNodeRecord[]>>();
  const nodeLookup = new Map<string, RankedNodeRecord>(); // periodId|identityKey -> node

  let globalMaxMetricValue = 0;

  for (const p of periods) {
    const pObs = obsByPeriod.get(p.id) || [];
    const perDimMap = new Map<string, RankedNodeRecord[]>();
    for (const dim of effectiveDims) perDimMap.set(dim, []);
    const pNodes: RankedNodeRecord[] = [];

    const useUnifiedRank =
      config.rankingMode === 'unified' &&
      effectiveDims.length > 1 &&
      dataset.metric.unitComparableAcrossDimensions;

    if (useUnifiedRank) {
      const filtered =
        config.topNScope === 'global' && globalAllowedUnified
          ? pObs.filter((o) => globalAllowedUnified!.has(o.identityKey))
          : pObs;
      const sortedAll = [...filtered].sort(compareRankEntries);
      const selected = config.topNScope === 'global' ? sortedAll : sortedAll.slice(0, topN);

      // Assign unified sequential rank first
      const unifiedRankByKey = new Map<string, number>();
      selected.forEach((item, idx) => unifiedRankByKey.set(item.identityKey, idx + 1));

      // In Unified Flow, group by dimension order, then rank (Section 6.4)
      const ordered = [...selected].sort((a, b) => {
        const dA = effectiveDims.indexOf(a.dimensionId);
        const dB = effectiveDims.indexOf(b.dimensionId);
        if (dA !== dB) return dA - dB;
        return (unifiedRankByKey.get(a.identityKey) ?? 0) - (unifiedRankByKey.get(b.identityKey) ?? 0);
      });

      for (const item of ordered) {
        const rank = unifiedRankByKey.get(item.identityKey) ?? 1;
        const node: RankedNodeRecord = {
          nodeId: `node:${p.id}:${item.identityKey}`,
          periodId: p.id,
          periodOrder: p.order,
          dimensionId: item.dimensionId,
          identityKey: item.identityKey,
          displayLabel: item.displayLabel,
          metricValue: item.metricValue,
          rawCount: item.rawCount,
          rank,
          isReentry: false,
          previousVisiblePeriodOrder: null,
        };
        pNodes.push(node);
        perDimMap.get(item.dimensionId)?.push(node);
        nodes.push(node);
        nodeLookup.set(`${p.id}|${item.identityKey}`, node);
        if (item.metricValue > globalMaxMetricValue) globalMaxMetricValue = item.metricValue;
      }
    } else {
      // Independent ranking per dimension
      for (const dim of effectiveDims) {
        const dimObs = pObs.filter((o) => o.dimensionId === dim);
        const allowed = globalAllowedKeysByDim.get(dim);
        const filtered =
          config.topNScope === 'global' && allowed
            ? dimObs.filter((o) => allowed.has(o.identityKey))
            : dimObs;
        const sorted = [...filtered].sort(compareRankEntries);
        const selected = config.topNScope === 'global' ? sorted : sorted.slice(0, topN);

        selected.forEach((item, idx) => {
          const node: RankedNodeRecord = {
            nodeId: `node:${p.id}:${item.identityKey}`,
            periodId: p.id,
            periodOrder: p.order,
            dimensionId: item.dimensionId,
            identityKey: item.identityKey,
            displayLabel: item.displayLabel,
            metricValue: item.metricValue,
            rawCount: item.rawCount,
            rank: idx + 1,
            isReentry: false,
            previousVisiblePeriodOrder: null,
          };
          pNodes.push(node);
          perDimMap.get(dim)?.push(node);
          nodes.push(node);
          nodeLookup.set(`${p.id}|${item.identityKey}`, node);
          if (item.metricValue > globalMaxMetricValue) globalMaxMetricValue = item.metricValue;
        });
      }
    }

    nodesByPeriod.set(p.id, pNodes);
    nodesByPeriodAndDim.set(p.id, perDimMap);
  }

  // Track continuity & re-entries per identityKey in strict chronological order
  const appearancesByEntity = new Map<string, RankedNodeRecord[]>();
  for (const node of nodes) {
    let list = appearancesByEntity.get(node.identityKey);
    if (!list) {
      list = [];
      appearancesByEntity.set(node.identityKey, list);
    }
    list.push(node);
  }

  const continuityEdges: ContinuityEdgeRecord[] = [];
  const traceEdges: ContinuityEdgeRecord[] = [];
  const entityHistories = new Map<string, EntityHistorySummary>();
  let totalReentries = 0;

  for (const [identityKey, list] of appearancesByEntity.entries()) {
    list.sort((a, b) => a.periodOrder - b.periodOrder);
    let longestStreak = 0;
    let curStreak = 0;
    let reentryCount = 0;
    let totalActivity = 0;
    let bestRank = Infinity;
    let worstRank = 0;

    for (let i = 0; i < list.length; i++) {
      const cur = list[i];
      totalActivity += cur.metricValue;
      if (cur.rank < bestRank) bestRank = cur.rank;
      if (cur.rank > worstRank) worstRank = cur.rank;

      if (i === 0) {
        curStreak = 1;
      } else {
        const prev = list[i - 1];
        cur.previousVisiblePeriodOrder = prev.periodOrder;
        const gap = cur.periodOrder - prev.periodOrder;
        const rankDelta = prev.rank - cur.rank;

        if (gap === 1) {
          curStreak += 1;
          continuityEdges.push({
            id: `cont:${prev.periodId}->${cur.periodId}:${identityKey}`,
            kind: 'continuity',
            identityKey,
            dimensionId: cur.dimensionId,
            displayLabel: cur.displayLabel,
            sourceNodeId: prev.nodeId,
            targetNodeId: cur.nodeId,
            sourcePeriodId: prev.periodId,
            targetPeriodId: cur.periodId,
            sourcePeriodOrder: prev.periodOrder,
            targetPeriodOrder: cur.periodOrder,
            sourceRank: prev.rank,
            targetRank: cur.rank,
            rankDelta,
            sourceMetricValue: prev.metricValue,
            targetMetricValue: cur.metricValue,
            skippedPeriodIds: [],
          });
        } else {
          // Re-entry after >= 1 skipped period
          cur.isReentry = true;
          reentryCount += 1;
          totalReentries += 1;
          curStreak = 1;
          const skippedPeriodIds = periods
            .filter((pp) => pp.order > prev.periodOrder && pp.order < cur.periodOrder)
            .map((pp) => pp.id);
          traceEdges.push({
            id: `trace:${prev.periodId}->${cur.periodId}:${identityKey}`,
            kind: 'historical_trace',
            identityKey,
            dimensionId: cur.dimensionId,
            displayLabel: cur.displayLabel,
            sourceNodeId: prev.nodeId,
            targetNodeId: cur.nodeId,
            sourcePeriodId: prev.periodId,
            targetPeriodId: cur.periodId,
            sourcePeriodOrder: prev.periodOrder,
            targetPeriodOrder: cur.periodOrder,
            sourceRank: prev.rank,
            targetRank: cur.rank,
            rankDelta,
            sourceMetricValue: prev.metricValue,
            targetMetricValue: cur.metricValue,
            skippedPeriodIds,
          });
        }
      }

      if (curStreak > longestStreak) longestStreak = curStreak;
    }

    entityHistories.set(identityKey, {
      identityKey,
      dimensionId: list[0].dimensionId,
      displayLabel: list[0].displayLabel,
      appearances: list.map((n) => {
        const pMeta = periodById.get(n.periodId);
        return {
          periodId: n.periodId,
          periodLabel: pMeta?.label ?? n.periodId,
          periodShortLabel: pMeta?.shortLabel ?? n.periodId,
          periodOrder: n.periodOrder,
          rank: n.rank,
          metricValue: n.metricValue,
          isReentry: n.isReentry,
        };
      }),
      totalActivity,
      appearanceCount: list.length,
      reentryCount,
      longestStreak,
      bestRank: bestRank === Infinity ? 1 : bestRank,
      worstRank,
    });
  }

  // Cross-dimension relations: aggregate and preserve ALL enabled relations between visible nodes
  const enabledRelTypes = new Set(
    config.relations
      .filter((r) => r.enabled)
      .map((r) => `${r.sourceDimensionId}->${r.targetDimensionId}`)
  );

  const crossAgg = new Map<string, CrossDimensionEdgeRecord>();
  const crossEdges: CrossDimensionEdgeRecord[] = [];
  if (enabledRelTypes.size > 0 && effectiveDims.length > 1) {
    for (const rel of dataset.relations as ContinuityFlowRelationObservation[]) {
      if (!enabledRelTypes.has(rel.relationType)) continue;
      if (rel.relationValue <= 0) continue;
      const srcNode = nodeLookup.get(`${rel.periodId}|${rel.sourceIdentityKey}`);
      const tgtNode = nodeLookup.get(`${rel.periodId}|${rel.targetIdentityKey}`);
      if (!srcNode || !tgtNode) continue;
      const aggKey = `${rel.periodId}|${rel.relationType}|${rel.sourceIdentityKey}|${rel.targetIdentityKey}`;
      const prev = crossAgg.get(aggKey);
      if (prev) {
        prev.relationValue += rel.relationValue;
      } else {
        crossAgg.set(aggKey, {
          id: `cross:${aggKey}`,
          kind: 'cross_dimension',
          periodId: rel.periodId,
          periodOrder: srcNode.periodOrder,
          relationType: rel.relationType,
          sourceNodeId: srcNode.nodeId,
          targetNodeId: tgtNode.nodeId,
          sourceDimensionId: rel.sourceDimensionId,
          targetDimensionId: rel.targetDimensionId,
          sourceIdentityKey: rel.sourceIdentityKey,
          targetIdentityKey: rel.targetIdentityKey,
          sourceLabel: srcNode.displayLabel,
          targetLabel: tgtNode.displayLabel,
          relationValue: rel.relationValue,
        });
      }
    }
    crossEdges.push(...crossAgg.values());
  }

  const totalActivity = nodes.reduce((sum, n) => sum + n.metricValue, 0);
  const avgPersistence =
    entityHistories.size > 0
      ? Number(
          (
            Array.from(entityHistories.values()).reduce((s, h) => s + h.appearanceCount, 0) /
            entityHistories.size
          ).toFixed(2)
        )
      : 0;

  return {
    validation,
    periods,
    dimensions: dataset.dimensions.filter((d) => activeDimSet.has(d.id)),
    metric: dataset.metric,
    nodes,
    nodesByPeriod,
    nodesByPeriodAndDim,
    continuityEdges,
    traceEdges,
    crossEdges,
    entities,
    entityHistories,
    globalMaxMetricValue,
    periodAvailability,
    stats: {
      nodeCount: nodes.length,
      transitionCount: continuityEdges.length,
      reentryCount: totalReentries,
      periodCount: periods.length,
      totalActivity,
      avgPersistence,
      crossRelationCount: crossEdges.length,
    },
  };
}
