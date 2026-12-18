import type { VizPaletteId } from '../../../shared/types.ts';
import {
  contrastRatio,
  deriveHierarchicalHex,
  ensureContrastOnBackground,
  normalizeHue,
  oklabVectorDistance,
  oklchToSrgbHex,
  simulateCvdHex,
  srgbToOklab,
} from './contrast.ts';
import {
  buildConceptualColorKey,
  deterministicUnitFloats,
  isSemanticMissingKey,
  isSemanticOtherKey,
  normalizeIdentityText,
} from './identity.ts';
import {
  COLOR_ALGORITHM_VERSION,
  COLOR_FAMILY_IDS,
  COLOR_FAMILY_SPECS,
  getPaletteProfile,
} from './palettes.ts';
import type { CandidateColorEntry } from './spectrum.ts';
import {
  buildPaletteCandidatePool,
  generateOverflowCandidate,
  sampleDivergingOklch,
  sampleSequentialOklch,
} from './spectrum.ts';

const MAX_CACHE_ENTRIES = 2048;
const MAX_INCUMBENT_ENTRIES = 4096;

const resolvedColorCache = new Map<string, string>();
const palettePoolCache = new Map<VizPaletteId, CandidateColorEntry[]>();

export interface AssignedEntityColorRecord {
  poolIndex: number;
  lightHex: string;
  darkHex: string;
  overflowTier: number;
}

const incumbentSlotCache = new Map<string, AssignedEntityColorRecord>();

function getCached(key: string): string | undefined {
  const hit = resolvedColorCache.get(key);
  if (hit !== undefined) {
    resolvedColorCache.delete(key);
    resolvedColorCache.set(key, hit);
  }
  return hit;
}

function setCached(key: string, value: string): void {
  if (resolvedColorCache.has(key)) {
    resolvedColorCache.delete(key);
  } else if (resolvedColorCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = resolvedColorCache.keys().next().value;
    if (oldest !== undefined) resolvedColorCache.delete(oldest);
  }
  resolvedColorCache.set(key, value);
}

function getIncumbent(conceptualKey: string): AssignedEntityColorRecord | undefined {
  const hit = incumbentSlotCache.get(conceptualKey);
  if (hit !== undefined) {
    incumbentSlotCache.delete(conceptualKey);
    incumbentSlotCache.set(conceptualKey, hit);
  }
  return hit;
}

function setIncumbent(conceptualKey: string, rec: AssignedEntityColorRecord): void {
  if (incumbentSlotCache.has(conceptualKey)) {
    incumbentSlotCache.delete(conceptualKey);
  } else if (incumbentSlotCache.size >= MAX_INCUMBENT_ENTRIES) {
    const oldest = incumbentSlotCache.keys().next().value;
    if (oldest !== undefined) incumbentSlotCache.delete(oldest);
  }
  incumbentSlotCache.set(conceptualKey, rec);
}

export function clearColorGeneratorCache(): void {
  resolvedColorCache.clear();
  palettePoolCache.clear();
  incumbentSlotCache.clear();
}

export function getColorGeneratorCacheSize(): number {
  return resolvedColorCache.size;
}

/**
 * Lazily retrieves (and extends if needed) the palette's perceptual candidate pool.
 */
export function getPaletteCandidatePool(
  paletteId: VizPaletteId | string,
  minSize = 64
): CandidateColorEntry[] {
  const profile = getPaletteProfile(paletteId);
  let pool = palettePoolCache.get(profile.id);
  if (!pool) {
    pool = buildPaletteCandidatePool(profile, Math.max(64, profile.candidateTargetCount || 64));
    palettePoolCache.set(profile.id, pool);
  }
  let ordinal = 0;
  while (pool.length < minSize) {
    pool.push(generateOverflowCandidate(profile, ordinal++, pool));
  }
  return pool;
}

function getTargetDeltaThreshold(visibleCount: number): number {
  if (visibleCount <= 12) return 0.19;
  if (visibleCount <= 24) return 0.155;
  if (visibleCount <= 36) return 0.115;
  if (visibleCount <= 48) return 0.095;
  return 0.075;
}

export interface VisibleEntityDescriptor {
  stableIdentity: string;
  namespace?: string;
}

/**
 * Two-stage deterministic + perceptual assignment for simultaneously visible entities:
 * Stage A: Deterministic priority & preferred slot strictly from canonical conceptual identity.
 * Stage B: Perceptual distance optimization (Delta E OK) across the 64+ candidate pool,
 *          preserving incumbent assignments whenever possible and attaching overflow tiers > 48.
 */
export function assignVisibleEntityColors(
  paletteId: VizPaletteId | string,
  isDark: boolean,
  entities: readonly VisibleEntityDescriptor[]
): Map<string, { hex: string; overflowTier: number; poolIndex: number }> {
  const profile = getPaletteProfile(paletteId);
  const theme = isDark ? profile.dark : profile.light;
  const result = new Map<string, { hex: string; overflowTier: number; poolIndex: number }>();

  // Deduplicate canonical visible entities (ignore semantic missing/other markers)
  const uniqueMap = new Map<
    string,
    { conceptualKey: string; priorityHash: number; preferredHash: number }
  >();

  for (const ent of entities) {
    if (
      isSemanticMissingKey(ent.stableIdentity) ||
      ent.stableIdentity.endsWith(':__unavailable__') ||
      isSemanticOtherKey(ent.stableIdentity)
    ) {
      continue;
    }
    const conceptualKey = buildConceptualColorKey(
      profile.id,
      ent.stableIdentity,
      profile.algorithmVersion || COLOR_ALGORITHM_VERSION,
      ent.namespace
    );
    if (!uniqueMap.has(conceptualKey)) {
      const units = deterministicUnitFloats(conceptualKey);
      uniqueMap.set(conceptualKey, {
        conceptualKey,
        priorityHash: units.int0,
        preferredHash: units.u1,
      });
    }
  }

  const totalVisible = uniqueMap.size;
  if (totalVisible === 0) return result;

  const pool = getPaletteCandidatePool(profile.id, Math.max(64, totalVisible));
  const deltaThreshold = getTargetDeltaThreshold(totalVisible);
  const preferredSpan = Math.min(pool.length, Math.max(6, totalVisible));
  const usedSlots = new Set<number>();
  const placedLabs: CandidateColorEntry[] = [];

  // Stage A ordering: incumbents first (preserving existing assignments), then deterministic priorityHash
  const ordered = Array.from(uniqueMap.values()).sort((a, b) => {
    const incA = getIncumbent(a.conceptualKey) ? 0 : 1;
    const incB = getIncumbent(b.conceptualKey) ? 0 : 1;
    if (incA !== incB) return incA - incB;
    if (a.priorityHash !== b.priorityHash) return a.priorityHash - b.priorityHash;
    return a.conceptualKey.localeCompare(b.conceptualKey);
  });

  const minLabDistToPlaced = (cand: CandidateColorEntry): number => {
    if (placedLabs.length === 0) return Infinity;
    let minD = Infinity;
    for (let i = 0; i < placedLabs.length; i++) {
      const d = isDark
        ? oklabVectorDistance(cand.darkLab, placedLabs[i].darkLab)
        : oklabVectorDistance(cand.lightLab, placedLabs[i].lightLab);
      if (d < minD) minD = d;
    }
    return minD;
  };

  for (const item of ordered) {
    const inc = getIncumbent(item.conceptualKey);
    if (inc && inc.poolIndex >= 0 && inc.poolIndex < pool.length && !usedSlots.has(inc.poolIndex)) {
      const cand = pool[inc.poolIndex];
      usedSlots.add(inc.poolIndex);
      placedLabs.push(cand);
      const overflowTier = inc.poolIndex >= 48 ? ((inc.poolIndex - 48) % 4) + 1 : 0;
      const hex = isDark ? cand.darkHex : cand.lightHex;
      result.set(item.conceptualKey, { hex, overflowTier, poolIndex: inc.poolIndex });
      setCached(`${item.conceptualKey}|${isDark ? 'dark' : 'light'}`, hex);
      continue;
    }

    // Stage B: Choose preferred slot inside scaled farthest-point prefix if unused & passes threshold; otherwise maximize min Delta E OK
    const prefIdx = Math.floor(item.preferredHash * preferredSpan);
    let chosenIdx = -1;
    if (
      prefIdx < pool.length &&
      !usedSlots.has(prefIdx) &&
      minLabDistToPlaced(pool[prefIdx]) >= deltaThreshold
    ) {
      chosenIdx = prefIdx;
    } else {
      let bestDist = -1;
      // Search main perceptual pool first (0..63), then extended pool if needed
      const primaryLimit = Math.min(pool.length, Math.max(64, totalVisible));
      for (let i = 0; i < primaryLimit; i++) {
        if (usedSlots.has(i)) continue;
        const d = minLabDistToPlaced(pool[i]);
        if (d > bestDist + 1e-6) {
          bestDist = d;
          chosenIdx = i;
        }
      }
      if (chosenIdx === -1) {
        for (let i = 0; i < pool.length; i++) {
          if (!usedSlots.has(i)) {
            chosenIdx = i;
            break;
          }
        }
      }
    }

    if (chosenIdx === -1) {
      // Safety fallback if pool somehow exhausted
      const extraIdx = pool.length;
      pool.push(generateOverflowCandidate(profile, extraIdx, pool));
      chosenIdx = extraIdx;
    }

    const chosen = pool[chosenIdx];
    const distBeforePlace = minLabDistToPlaced(chosen);
    usedSlots.add(chosenIdx);
    placedLabs.push(chosen);

    const overflowTier =
      chosenIdx >= 48 || (totalVisible > 48 && distBeforePlace < 0.085)
        ? ((chosenIdx % 4) + 1)
        : 0;

    setIncumbent(item.conceptualKey, {
      poolIndex: chosenIdx,
      lightHex: chosen.lightHex,
      darkHex: chosen.darkHex,
      overflowTier,
    });

    const hex = isDark ? chosen.darkHex : chosen.lightHex;
    result.set(item.conceptualKey, { hex, overflowTier, poolIndex: chosenIdx });
    setCached(`${item.conceptualKey}|${isDark ? 'dark' : 'light'}`, hex);
  }

  void theme;
  return result;
}

/**
 * Resolves a single entity color deterministically & lazily (with incumbent preservation
 * when already placed, or multi-family OKLCH generation across all 22 families).
 */
export function generatePersistentEntityColor(
  paletteId: VizPaletteId | string,
  stableEntityIdentity: string,
  isDark: boolean,
  namespaceOverride?: string
): string {
  const profile = getPaletteProfile(paletteId);
  const theme = isDark ? profile.dark : profile.light;

  if (isSemanticMissingKey(stableEntityIdentity) || stableEntityIdentity.endsWith(':__unavailable__')) {
    return theme.unavailableFill;
  }
  if (isSemanticOtherKey(stableEntityIdentity)) {
    return theme.otherFill;
  }

  const conceptualKey = buildConceptualColorKey(
    profile.id,
    stableEntityIdentity,
    profile.algorithmVersion || COLOR_ALGORITHM_VERSION,
    namespaceOverride
  );

  // Preserve incumbent slot across Light/Dark & subsequent expansions
  const inc = getIncumbent(conceptualKey);
  if (inc) {
    return isDark ? inc.darkHex : inc.lightHex;
  }

  const cacheKey = `${conceptualKey}|${isDark ? 'dark' : 'light'}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  // Deterministic multi-family OKLCH generation covering all 22 families
  const units = deterministicUnitFloats(conceptualKey);
  const fam = COLOR_FAMILY_IDS[units.int0 % COLOR_FAMILY_IDS.length];
  const spec = COLOR_FAMILY_SPECS[fam];

  const [lMinLight, lMaxLight] = profile.light.lightnessRange;
  const [lMinDark, lMaxDark] = profile.dark.lightnessRange;
  const [cMin, cMax] = theme.chromaRange;

  const targetLightL = Math.max(
    lMinLight,
    Math.min(lMaxLight, lMinLight + (lMaxLight - lMinLight) * units.u1 + spec.lightLShift)
  );
  const targetDarkL = Math.max(
    lMinDark,
    Math.min(lMaxDark, lMinDark + (lMaxDark - lMinDark) * units.u1 + spec.darkLShift)
  );

  const hue = spec.achromatic
    ? units.u2 < 0.5 ? 90 : 245
    : normalizeHue(spec.hue + (units.u2 - 0.5) * 16);
  const c = spec.achromatic
    ? 0.005 + units.u3 * 0.012
    : Math.max(Math.max(0.035, cMin), Math.min(cMax, cMax * spec.chromaScale * (0.55 + 0.45 * units.u3)));

  const lightHex = ensureContrastOnBackground(
    { l: targetLightL, c, h: hue },
    profile.light.bg,
    profile.light.contrastTarget,
    false,
    profile.light.lightnessRange
  );
  const darkHex = ensureContrastOnBackground(
    { l: targetDarkL, c, h: hue },
    profile.dark.bg,
    profile.dark.contrastTarget,
    true,
    profile.dark.lightnessRange
  );

  // Cache strictly lazily per requested theme so cache size grows 1-to-1 with calls
  const hex = isDark ? darkHex : lightHex;
  setCached(cacheKey, hex);
  return hex;
}

/**
 * Resolves an ad-hoc entity on a ColorResolver (when no batch DataQueryResult was supplied),
 * using the 64+ perceptual pool with local collision avoidance and incumbent persistence.
 */
export function assignAdHocEntityColor(
  paletteId: VizPaletteId | string,
  isDark: boolean,
  stableEntityIdentity: string,
  namespaceOverride: string | undefined,
  localUsedSlots: Set<number>
): { hex: string; overflowTier: number; poolIndex: number } {
  const profile = getPaletteProfile(paletteId);
  const theme = isDark ? profile.dark : profile.light;

  if (isSemanticMissingKey(stableEntityIdentity) || stableEntityIdentity.endsWith(':__unavailable__')) {
    return { hex: theme.unavailableFill, overflowTier: 0, poolIndex: -1 };
  }
  if (isSemanticOtherKey(stableEntityIdentity)) {
    return { hex: theme.otherFill, overflowTier: 0, poolIndex: -1 };
  }

  const conceptualKey = buildConceptualColorKey(
    profile.id,
    stableEntityIdentity,
    profile.algorithmVersion || COLOR_ALGORITHM_VERSION,
    namespaceOverride
  );

  const inc = getIncumbent(conceptualKey);
  if (inc && inc.poolIndex >= 0 && !localUsedSlots.has(inc.poolIndex)) {
    localUsedSlots.add(inc.poolIndex);
    return {
      hex: isDark ? inc.darkHex : inc.lightHex,
      overflowTier: inc.overflowTier,
      poolIndex: inc.poolIndex,
    };
  }

  const pool = getPaletteCandidatePool(profile.id, Math.max(64, localUsedSlots.size + 4));
  const units = deterministicUnitFloats(conceptualKey);
  const pref = Math.floor(units.u1 * 48);

  let chosenIdx = -1;
  if (!localUsedSlots.has(pref)) {
    // Check perceptual spacing against already placed ad-hoc slots when small
    const cand = pool[pref];
    let tooClose = false;
    if (localUsedSlots.size > 0 && localUsedSlots.size <= 36) {
      const thresh = getTargetDeltaThreshold(localUsedSlots.size + 1);
      for (const sIdx of localUsedSlots) {
        const other = pool[sIdx];
        if (!other) continue;
        const d = isDark
          ? oklabVectorDistance(cand.darkLab, other.darkLab)
          : oklabVectorDistance(cand.lightLab, other.lightLab);
        if (d < thresh) {
          tooClose = true;
          break;
        }
      }
    }
    if (!tooClose) chosenIdx = pref;
  }

  if (chosenIdx === -1) {
    let bestDist = -1;
    const scanLimit = Math.min(pool.length, Math.max(64, localUsedSlots.size + 12));
    for (let i = 0; i < scanLimit; i++) {
      if (localUsedSlots.has(i)) continue;
      if (localUsedSlots.size === 0) {
        chosenIdx = i;
        break;
      }
      let minD = Infinity;
      for (const sIdx of localUsedSlots) {
        const other = pool[sIdx];
        if (!other) continue;
        const d = isDark
          ? oklabVectorDistance(pool[i].darkLab, other.darkLab)
          : oklabVectorDistance(pool[i].lightLab, other.lightLab);
        if (d < minD) minD = d;
      }
      if (minD > bestDist + 1e-6) {
        bestDist = minD;
        chosenIdx = i;
      }
    }
    if (chosenIdx === -1) {
      chosenIdx = pool.length;
      pool.push(generateOverflowCandidate(profile, chosenIdx, pool));
    }
  }

  const chosen = pool[chosenIdx];
  localUsedSlots.add(chosenIdx);
  const overflowTier = chosenIdx >= 48 ? ((chosenIdx - 48) % 4) + 1 : 0;

  setIncumbent(conceptualKey, {
    poolIndex: chosenIdx,
    lightHex: chosen.lightHex,
    darkHex: chosen.darkHex,
    overflowTier,
  });

  return {
    hex: isDark ? chosen.darkHex : chosen.lightHex,
    overflowTier,
    poolIndex: chosenIdx,
  };
}

/**
 * Generates a controlled hierarchical child color derived from the parent entity's resolved color.
 */
export function generateHierarchyChildColor(
  paletteId: VizPaletteId | string,
  parentColorHex: string,
  childIdentity: string,
  depth: number,
  isDark: boolean
): string {
  const profile = getPaletteProfile(paletteId);
  const theme = isDark ? profile.dark : profile.light;
  const normalizedChild = normalizeIdentityText(childIdentity);

  if (isSemanticMissingKey(normalizedChild) || normalizedChild.endsWith(':__unavailable__')) {
    return theme.unavailableFill;
  }

  const cacheKey = `hier|${profile.id}|${parentColorHex}|${depth}|${normalizedChild}|${isDark ? 'dark' : 'light'}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  const units = deterministicUnitFloats(`${profile.id}|${normalizedChild}|${profile.algorithmVersion}`);
  const hex = deriveHierarchicalHex(
    parentColorHex,
    depth,
    units.u0,
    isDark,
    theme.bg,
    Math.max(2.4, theme.contrastTarget - 0.5)
  );
  setCached(cacheKey, hex);
  return hex;
}

/**
 * Generates a sequential ramp color for normalized `t` in [0, 1].
 */
export function generateSequentialColor(
  paletteId: VizPaletteId | string,
  t: number,
  isDark: boolean
): string {
  const profile = getPaletteProfile(paletteId);
  const theme = isDark ? profile.dark : profile.light;
  const quant = Math.round(Math.max(0, Math.min(1, t)) * 100);
  const cacheKey = `seq|${profile.id}|${quant}|${isDark ? 'dark' : 'light'}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  const lch = sampleSequentialOklch(profile, quant / 100, isDark);
  const hex = ensureContrastOnBackground(
    lch,
    theme.bg,
    isDark ? 1.85 : 1.55,
    isDark,
    isDark ? [0.36, 0.86] : [0.24, 0.78]
  );
  setCached(cacheKey, hex);
  return hex;
}

/**
 * Generates a diverging ramp color for signed `t` in [-1, 1].
 */
export function generateDivergingColor(
  paletteId: VizPaletteId | string,
  t: number,
  isDark: boolean
): string {
  const profile = getPaletteProfile(paletteId);
  const quant = Math.round(Math.max(-1, Math.min(1, t)) * 50);
  const cacheKey = `div|${profile.id}|${quant}|${isDark ? 'dark' : 'light'}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  const lch = sampleDivergingOklch(profile, quant / 50, isDark);
  const hex = oklchToSrgbHex(lch.l, lch.c, lch.h);
  setCached(cacheKey, hex);
  return hex;
}

export interface SetPerceptualMetrics {
  count: number;
  uniqueCount: number;
  minDeltaE: number;
  avgDeltaE: number;
  minContrast: number;
  minCvdDeltaE: number;
}

/**
 * Evaluates perceptual separation & contrast quality for a collection of resolved HEX colors.
 */
export function evaluateColorSetMetrics(hexes: readonly string[], bgHex: string): SetPerceptualMetrics {
  const unique = Array.from(new Set(hexes));
  const labs = hexes.map((h) => srgbToOklab(h));
  let minDeltaE = Infinity;
  let sumDeltaE = 0;
  let pairCount = 0;

  for (let i = 0; i < labs.length; i++) {
    for (let j = i + 1; j < labs.length; j++) {
      const d = oklabVectorDistance(labs[i], labs[j]);
      if (d < minDeltaE) minDeltaE = d;
      sumDeltaE += d;
      pairCount++;
    }
  }

  let minContrast = Infinity;
  for (const h of hexes) {
    const cr = contrastRatio(h, bgHex);
    if (cr < minContrast) minContrast = cr;
  }

  let minCvdDeltaE = Infinity;
  for (const cvd of ['protanopia', 'deuteranopia', 'tritanopia'] as const) {
    const simLabs = hexes.map((h) => srgbToOklab(simulateCvdHex(h, cvd)));
    for (let i = 0; i < simLabs.length; i++) {
      for (let j = i + 1; j < simLabs.length; j++) {
        const d = oklabVectorDistance(simLabs[i], simLabs[j]);
        if (d < minCvdDeltaE) minCvdDeltaE = d;
      }
    }
  }

  return {
    count: hexes.length,
    uniqueCount: unique.length,
    minDeltaE: Number.isFinite(minDeltaE) ? minDeltaE : 0,
    avgDeltaE: pairCount > 0 ? sumDeltaE / pairCount : 0,
    minContrast: Number.isFinite(minContrast) ? minContrast : 0,
    minCvdDeltaE: Number.isFinite(minCvdDeltaE) ? minCvdDeltaE : 0,
  };
}
