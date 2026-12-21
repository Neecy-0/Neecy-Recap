import type { VizPaletteId } from '../../../shared/types.ts';
import { assignVisibleEntityColors, assignAdHocEntityColor } from '../color/generator.ts';
import { pickReadableTextColor } from '../color/contrast.ts';
import {
  buildConceptualColorKey,
  mapDimensionToNamespace,
  normalizeIdentityText,
} from '../color/identity.ts';
import { COLOR_ALGORITHM_VERSION } from '../color/palettes.ts';
import { isValidHexColor } from './defaults.ts';

export type DimensionMarkerKind = 'solid' | 'diamond' | 'ring' | 'triangle';

export interface DimensionVisualStyle {
  dimensionId: string;
  dimensionIndex: number;
  marker: DimensionMarkerKind;
  strokeDasharray?: string;
  strokeWidth: number;
}

const MARKER_CYCLE: DimensionMarkerKind[] = ['solid', 'diamond', 'ring', 'triangle'];

export function getDimensionVisualStyle(
  dimensionId: string,
  dimensionOrder: string[]
): DimensionVisualStyle {
  const idx = Math.max(0, dimensionOrder.indexOf(dimensionId));
  const marker = MARKER_CYCLE[idx % MARKER_CYCLE.length];
  if (idx === 0) {
    return { dimensionId, dimensionIndex: idx, marker: 'solid', strokeWidth: 0 };
  }
  if (marker === 'diamond') {
    return { dimensionId, dimensionIndex: idx, marker, strokeWidth: 1.4 };
  }
  if (marker === 'ring') {
    return {
      dimensionId,
      dimensionIndex: idx,
      marker,
      strokeDasharray: '3 2',
      strokeWidth: 1.3,
    };
  }
  return { dimensionId, dimensionIndex: idx, marker, strokeWidth: 1.2 };
}

export interface ContinuityPaletteAllocator {
  getColor: (identityKey: string, dimensionId: string) => string;
  getTextColorOn: (hex: string) => string;
  getRegistry: () => Record<string, string>;
}

/**
 * Persistent entity color allocator with dynamic OKLCH expansion.
 * Respects user overrides from Workspace config first, then allocates distinct
 * colors from Neecap's perceptual OKLCH candidate pool (never silently reuses
 * indistinguishable colors for different entities).
 */
export function createContinuityPaletteAllocator(params: {
  paletteId: VizPaletteId;
  isDark: boolean;
  entities: { identityKey: string; dimensionId: string }[];
  overrides?: Record<string, string>;
}): ContinuityPaletteAllocator {
  const { paletteId, isDark, entities, overrides = {} } = params;
  const registry = new Map<string, string>();
  const usedSlots = new Set<number>();

  // Pre-seed valid user overrides
  for (const [key, color] of Object.entries(overrides)) {
    if (isValidHexColor(color)) {
      registry.set(key, color.trim());
    }
  }

  // Batch allocate distinct colors across all visible entities in deterministic order
  const uniqueEntities = new Map<string, string>();
  for (const e of entities) {
    if (!uniqueEntities.has(e.identityKey)) {
      uniqueEntities.set(e.identityKey, e.dimensionId);
    }
  }

  const batchList = Array.from(uniqueEntities.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([identityKey, dimensionId]) => ({
      stableIdentity: identityKey,
      namespace: mapDimensionToNamespace(dimensionId),
    }));

  const assigned = assignVisibleEntityColors(paletteId, isDark, batchList);
  for (const [identityKey, dimensionId] of uniqueEntities.entries()) {
    if (registry.has(identityKey)) continue;
    const ns = mapDimensionToNamespace(dimensionId);
    const cKey = buildConceptualColorKey(paletteId, identityKey, COLOR_ALGORITHM_VERSION, ns);
    const hit = assigned.get(cKey);
    if (hit) {
      registry.set(identityKey, hit.hex);
      if (hit.poolIndex >= 0) usedSlots.add(hit.poolIndex);
    }
  }

  const getColor = (identityKey: string, dimensionId: string): string => {
    const existing = registry.get(identityKey);
    if (existing) return existing;
    const ns = mapDimensionToNamespace(dimensionId);
    const adHoc = assignAdHocEntityColor(
      paletteId,
      isDark,
      normalizeIdentityText(identityKey),
      ns,
      usedSlots
    );
    registry.set(identityKey, adHoc.hex);
    if (adHoc.poolIndex >= 0) usedSlots.add(adHoc.poolIndex);
    return adHoc.hex;
  };

  const getTextColorOn = (bgHex: string): string =>
    pickReadableTextColor(bgHex, '#FFFFFF', '#111111');

  const getRegistry = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [k, v] of registry.entries()) out[k] = v;
    return out;
  };

  return { getColor, getTextColorOn, getRegistry };
}
