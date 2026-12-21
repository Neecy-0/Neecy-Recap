import type {
  DataQueryConfig,
  DataQueryResult,
  DimensionKey,
  QueryDataPoint,
  VizModelId,
  VizPaletteId,
} from '../../../shared/types.ts';
import type { VizColorStrategy, VizResolvedPalette } from '../shared/types.ts';
import { ensureContrastOnBackground, pickReadableTextColor, srgbToOklch } from './contrast.ts';
import type { VisibleEntityDescriptor } from './generator.ts';
import {
  assignAdHocEntityColor,
  assignVisibleEntityColors,
  generateDivergingColor,
  generateHierarchyChildColor,
  generatePersistentEntityColor,
  generateSequentialColor,
  getPaletteCandidatePool,
} from './generator.ts';
import {
  buildConceptualColorKey,
  buildFallbackColorKey,
  isSemanticMissingKey,
  isSemanticOtherKey,
  mapDimensionToNamespace,
} from './identity.ts';
import { COLOR_ALGORITHM_VERSION, getPaletteProfile } from './palettes.ts';

export const MODEL_COLOR_STRATEGY: Record<VizModelId, VizColorStrategy> = {
  bar: 'categorical',
  lollipop: 'categorical',
  pie: 'categorical',
  treemap: 'categorical',
  histogram: 'series',
  box_plot: 'categorical',
  line: 'series',
  area: 'series',
  calendar_heatmap: 'sequential',
  scatter: 'categorical',
  network_graph: 'categorical',
  tree: 'categorical',
  sunburst: 'categorical',
  sankey: 'categorical',
  chord: 'categorical',
  radar: 'series',
  parallel_coordinates: 'series',
  continuity_flow: 'categorical',
};

export function resolveThemePalette(paletteId: VizPaletteId, isDark: boolean): VizResolvedPalette {
  const profile = getPaletteProfile(paletteId);
  const theme = isDark ? profile.dark : profile.light;

  const colors = isDark
    ? profile.baseColors.map((hex) => {
        const baseLch = srgbToOklch(hex);
        const liftedL = Math.max(
          theme.lightnessRange[0],
          Math.min(theme.lightnessRange[1], 0.54 + (1 - baseLch.l) * 0.36)
        );
        return ensureContrastOnBackground(
          { l: liftedL, c: baseLch.c, h: baseLch.h },
          theme.bg,
          theme.contrastTarget,
          true,
          theme.lightnessRange
        );
      })
    : [...profile.baseColors];

  // Expose full extended perceptual candidate list via pool when consumers inspect palette richness
  void getPaletteCandidatePool(profile.id, 64);

  return {
    id: profile.id,
    name: profile.name,
    algorithmVersion: profile.algorithmVersion || COLOR_ALGORITHM_VERSION,
    colors,
    ink: theme.ink,
    muted: theme.muted,
    grid: theme.grid,
    bg: theme.bg,
    surfaceMuted: theme.surfaceMuted,
    zeroFill: theme.zeroFill,
    missingStroke: theme.missingStroke,
    refLine: theme.refLine,
    isDark,
    semantic: {
      missing: theme.missingStroke,
      unavailable: theme.unavailableFill,
      zero: theme.zeroFill,
      error: theme.errorFill,
      other: theme.otherFill,
      refLine: theme.refLine,
      edge: theme.edgeColor,
    },
  };
}

export interface SecondaryEncodingStyle {
  isOverflow: boolean;
  overflowTier: number;
  patternId?: string;
  strokeColor?: string;
}

export interface VizColorResolver {
  palette: VizResolvedPalette;
  primaryDimension: DimensionKey;
  secondaryDimension: DimensionKey;
  resolveRowColor: (row: QueryDataPoint, dimensionOverride?: DimensionKey) => string;
  resolveEntityColor: (
    colorKeyOrName: string,
    dimension?: DimensionKey | string
  ) => string;
  resolveNodeColor: (
    colorKeyOrName: string,
    dimension?: DimensionKey | string
  ) => string;
  resolveFlowColor: (
    sourceColorKeyOrName: string,
    dimension?: DimensionKey | string
  ) => string;
  resolveHierarchyColor: (
    parentColorKeyOrName: string,
    childColorKeyOrName: string,
    depth: number,
    parentDimension?: DimensionKey | string
  ) => string;
  resolveSeriesColor: (
    seriesColorKeyOrName?: string,
    dimension?: DimensionKey | string
  ) => string;
  resolveSequential: (t: number) => string;
  resolveDiverging: (t: number) => string;
  getTextColorOn: (bgHex: string) => string;
  getSecondaryStyle: (
    colorKeyOrName: string,
    dimension?: DimensionKey | string
  ) => SecondaryEncodingStyle;
}

function collectVisibleEntities(
  result: DataQueryResult,
  primaryDim: DimensionKey,
  secondaryDim: DimensionKey
): VisibleEntityDescriptor[] {
  const list: VisibleEntityDescriptor[] = [];
  const primaryNs = mapDimensionToNamespace(primaryDim);
  const secondaryNs = mapDimensionToNamespace(secondaryDim);

  for (const r of result.rows || []) {
    if (isSemanticOtherKey(r.key) || isSemanticOtherKey(r.label) || r.isMissing || r.isZero) continue;
    const stableIdentity = r.colorKey || buildFallbackColorKey(primaryDim, r.key, r.label);
    list.push({ stableIdentity, namespace: primaryNs });
  }

  for (const l of result.links || []) {
    const srcId = l.sourceColorKey || buildFallbackColorKey(primaryDim, l.source);
    const tgtId = l.targetColorKey || buildFallbackColorKey(secondaryDim, l.target);
    list.push({ stableIdentity: srcId, namespace: primaryNs });
    list.push({ stableIdentity: tgtId, namespace: secondaryNs });
  }

  for (const h of result.hierarchy?.children || []) {
    const parentId = h.colorKey || buildFallbackColorKey(primaryDim, h.name);
    list.push({ stableIdentity: parentId, namespace: primaryNs });
  }

  for (const d of result.distributions || []) {
    const distId = d.colorKey || buildFallbackColorKey(primaryDim, d.category);
    list.push({ stableIdentity: distId, namespace: primaryNs });
  }

  for (const m of result.multidimensional || []) {
    const mId = m.colorKey || buildFallbackColorKey(primaryDim, m.label);
    list.push({ stableIdentity: mId, namespace: primaryNs });
  }

  return list;
}

export function createColorResolver(
  palette: VizResolvedPalette,
  query?: Pick<DataQueryConfig, 'dimension' | 'secondaryDimension'>,
  result?: DataQueryResult | null
): VizColorResolver {
  const primaryDim: DimensionKey = query?.dimension ?? 'artist';
  const secondaryDim: DimensionKey =
    query?.secondaryDimension ?? (primaryDim === 'artist' ? 'album' : 'artist');

  const batchAssigned = result
    ? assignVisibleEntityColors(
        palette.id,
        palette.isDark,
        collectVisibleEntities(result, primaryDim, secondaryDim)
      )
    : new Map<string, { hex: string; overflowTier: number; poolIndex: number }>();

  const localUsedSlots = new Set<number>();
  for (const entry of batchAssigned.values()) {
    if (entry.poolIndex >= 0) localUsedSlots.add(entry.poolIndex);
  }
  const adHocAssigned = new Map<string, { hex: string; overflowTier: number; poolIndex: number }>();

  const resolveRecord = (
    colorKeyOrName: string,
    dimension: DimensionKey | string = primaryDim
  ): { hex: string; overflowTier: number } => {
    if (isSemanticOtherKey(colorKeyOrName)) {
      return { hex: palette.semantic.other, overflowTier: 0 };
    }
    if (isSemanticMissingKey(colorKeyOrName) || colorKeyOrName.endsWith(':__unavailable__')) {
      return { hex: palette.semantic.unavailable, overflowTier: 0 };
    }
    const stableKey = buildFallbackColorKey(dimension, colorKeyOrName);
    const ns = mapDimensionToNamespace(dimension);
    const conceptualKey = buildConceptualColorKey(
      palette.id,
      stableKey,
      palette.algorithmVersion || COLOR_ALGORITHM_VERSION,
      ns
    );

    const batchHit = batchAssigned.get(conceptualKey);
    if (batchHit) return batchHit;

    const adHocHit = adHocAssigned.get(conceptualKey);
    if (adHocHit) return adHocHit;

    const assigned = assignAdHocEntityColor(
      palette.id,
      palette.isDark,
      stableKey,
      ns,
      localUsedSlots
    );
    adHocAssigned.set(conceptualKey, assigned);
    return assigned;
  };

  const resolveEntityColor = (
    colorKeyOrName: string,
    dimension: DimensionKey | string = primaryDim
  ): string => resolveRecord(colorKeyOrName, dimension).hex;

  const getSecondaryStyle = (
    colorKeyOrName: string,
    dimension: DimensionKey | string = primaryDim
  ): SecondaryEncodingStyle => {
    const rec = resolveRecord(colorKeyOrName, dimension);
    if (rec.overflowTier <= 0) {
      return { isOverflow: false, overflowTier: 0 };
    }
    const patterns = ['neecap-pat-diag', 'neecap-pat-dots', 'neecap-pat-cross', 'neecap-pat-vert'];
    return {
      isOverflow: true,
      overflowTier: rec.overflowTier,
      patternId: patterns[(rec.overflowTier - 1) % patterns.length],
      strokeColor: palette.ink,
    };
  };

  const resolveRowColor = (
    row: QueryDataPoint,
    dimensionOverride?: DimensionKey
  ): string => {
    const dim = dimensionOverride ?? primaryDim;
    if (isSemanticOtherKey(row.key) || isSemanticOtherKey(row.label)) {
      return palette.semantic.other;
    }
    if (dim === 'metadata_status') {
      if (row.key === 'Error' || row.label === 'Error') return palette.semantic.error;
      if (row.key === 'Unavailable' || row.label === 'Unavailable') return palette.semantic.unavailable;
    }
    if (row.isMissing || isSemanticMissingKey(row.key)) {
      return row.key === '__unavailable__' ? palette.semantic.unavailable : palette.semantic.missing;
    }
    if (row.isZero) {
      return palette.semantic.zero;
    }
    const rawKey = row.colorKey || buildFallbackColorKey(dim, row.key, row.label);
    return resolveEntityColor(rawKey, dim);
  };

  const resolveNodeColor = (
    colorKeyOrName: string,
    dimension: DimensionKey | string = primaryDim
  ): string => resolveEntityColor(colorKeyOrName, dimension);

  const resolveFlowColor = (
    sourceColorKeyOrName: string,
    dimension: DimensionKey | string = primaryDim
  ): string => resolveEntityColor(sourceColorKeyOrName, dimension);

  const resolveHierarchyColor = (
    parentColorKeyOrName: string,
    childColorKeyOrName: string,
    depth: number,
    parentDimension: DimensionKey | string = primaryDim
  ): string => {
    const parentHex = resolveEntityColor(parentColorKeyOrName, parentDimension);
    if (depth <= 1) return parentHex;
    if (isSemanticOtherKey(childColorKeyOrName)) return palette.semantic.other;
    if (isSemanticMissingKey(childColorKeyOrName)) return palette.semantic.unavailable;
    const childKey = buildFallbackColorKey(secondaryDim, childColorKeyOrName);
    return generateHierarchyChildColor(palette.id, parentHex, childKey, depth - 1, palette.isDark);
  };

  const resolveSeriesColor = (
    seriesColorKeyOrName?: string,
    dimension: DimensionKey | string = primaryDim
  ): string => {
    if (!seriesColorKeyOrName) {
      return palette.colors[0] || generatePersistentEntityColor(palette.id, 'series:primary', palette.isDark);
    }
    return resolveEntityColor(seriesColorKeyOrName, dimension);
  };

  const resolveSequential = (t: number): string =>
    generateSequentialColor(palette.id, t, palette.isDark);

  const resolveDiverging = (t: number): string =>
    generateDivergingColor(palette.id, t, palette.isDark);

  const getTextColorOn = (bgHex: string): string =>
    pickReadableTextColor(bgHex, '#FFFFFF', '#000000');

  return {
    palette,
    primaryDimension: primaryDim,
    secondaryDimension: secondaryDim,
    resolveRowColor,
    resolveEntityColor,
    resolveNodeColor,
    resolveFlowColor,
    resolveHierarchyColor,
    resolveSeriesColor,
    resolveSequential,
    resolveDiverging,
    getTextColorOn,
    getSecondaryStyle,
  };
}
