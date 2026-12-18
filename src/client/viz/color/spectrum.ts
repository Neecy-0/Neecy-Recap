import type { OklabColor, OklchColor } from './contrast.ts';
import {
  clamp01,
  ensureContrastOnBackground,
  normalizeHue,
  oklabToOklch,
  oklabVectorDistance,
  oklchToOklab,
  simulateCvdHex,
  srgbToOklab,
  srgbToOklch,
} from './contrast.ts';
import type { ColorFamilyId, PaletteGenerationProfile } from './palettes.ts';
import { COLOR_FAMILY_IDS, COLOR_FAMILY_SPECS } from './palettes.ts';

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp01(t);
}

function angularDist(a: number, b: number): number {
  const diff = Math.abs(normalizeHue(a) - normalizeHue(b));
  return Math.min(diff, 360 - diff);
}

export interface CandidateColorEntry {
  index: number;
  family: ColorFamilyId;
  isFoundation?: boolean;
  lightHex: string;
  darkHex: string;
  lightLab: OklabColor;
  darkLab: OklabColor;
  cvdLightLabs?: [OklabColor, OklabColor, OklabColor];
  cvdDarkLabs?: [OklabColor, OklabColor, OklabColor];
}

function classifyClosestFamily(hex: string): ColorFamilyId {
  const lch = srgbToOklch(hex);
  if (lch.c < 0.025) return 'neutral_gray';

  let best: ColorFamilyId = 'blue';
  let bestScore = Infinity;
  for (const fam of COLOR_FAMILY_IDS) {
    if (fam === 'neutral_gray') continue;
    const spec = COLOR_FAMILY_SPECS[fam];
    const hDist = angularDist(lch.h, spec.hue) / 180;
    const lBias = Math.abs((lch.l - 0.52) - spec.lightLShift);
    const cBias = Math.abs(lch.c - 0.12 * spec.chromaScale);
    const score = hDist * 2.2 + lBias * 0.45 + cBias * 0.3;
    if (score < bestScore) {
      bestScore = score;
      best = fam;
    }
  }
  return best;
}

function buildPairedThemeHexes(
  targetLightL: number,
  targetDarkL: number,
  c: number,
  h: number,
  profile: PaletteGenerationProfile
): { lightHex: string; darkHex: string } {
  const lightHex = ensureContrastOnBackground(
    { l: targetLightL, c, h },
    profile.light.bg,
    profile.light.contrastTarget,
    false,
    profile.light.lightnessRange
  );
  const darkHex = ensureContrastOnBackground(
    { l: targetDarkL, c: Math.min(profile.dark.chromaRange[1], c * 1.02), h },
    profile.dark.bg,
    profile.dark.contrastTarget,
    true,
    profile.dark.lightnessRange
  );
  return { lightHex, darkHex };
}

function computeCvdTriplet(hex: string): [OklabColor, OklabColor, OklabColor] {
  return [
    srgbToOklab(simulateCvdHex(hex, 'protanopia')),
    srgbToOklab(simulateCvdHex(hex, 'deuteranopia')),
    srgbToOklab(simulateCvdHex(hex, 'tritanopia')),
  ];
}

function minCvdDistance(
  a: [OklabColor, OklabColor, OklabColor],
  b: [OklabColor, OklabColor, OklabColor]
): number {
  return Math.min(
    oklabVectorDistance(a[0], b[0]),
    oklabVectorDistance(a[1], b[1]),
    oklabVectorDistance(a[2], b[2])
  );
}

/**
 * Generates an extended, perceptually optimized candidate pool (48-64+ entries)
 * spanning all 22 visual color families using Greedy Farthest-Point Selection
 * evaluated in joint Light/Dark OKLab Delta E OK space.
 */
export function buildPaletteCandidatePool(
  profile: PaletteGenerationProfile,
  targetCount = profile.candidateTargetCount || 64
): CandidateColorEntry[] {
  const rawPool: Omit<CandidateColorEntry, 'index'>[] = [];
  const needCvd = Boolean(profile.cvdSafeMode);

  // 1. Seed the 6 foundation reference colors first (preserving Light & theme-lifted Dark)
  for (const baseHex of profile.baseColors) {
    const lch = srgbToOklch(baseHex);
    const lightHex = ensureContrastOnBackground(
      lch,
      profile.light.bg,
      profile.light.contrastTarget,
      false,
      profile.light.lightnessRange
    );
    const liftedDarkL = Math.max(
      profile.dark.lightnessRange[0],
      Math.min(profile.dark.lightnessRange[1], 0.54 + (1 - lch.l) * 0.36)
    );
    const darkHex = ensureContrastOnBackground(
      { l: liftedDarkL, c: lch.c, h: lch.h },
      profile.dark.bg,
      profile.dark.contrastTarget,
      true,
      profile.dark.lightnessRange
    );
    const fam = classifyClosestFamily(baseHex);
    rawPool.push({
      family: fam,
      isFoundation: true,
      lightHex,
      darkHex,
      lightLab: srgbToOklab(lightHex),
      darkLab: srgbToOklab(darkHex),
      cvdLightLabs: needCvd ? computeCvdTriplet(lightHex) : undefined,
      cvdDarkLabs: needCvd ? computeCvdTriplet(darkHex) : undefined,
    });
  }

  // 2. Build dense multi-family lattice across all 22 color families
  const [lMinLight, lMaxLight] = profile.light.lightnessRange;
  const [lMinDark, lMaxDark] = profile.dark.lightnessRange;
  const [cMin, cMax] = profile.light.chromaRange;

  const lightTiers = [0.02, 0.22, 0.42, 0.62, 0.80, 0.97];
  const chromaFactors = [0.36, 0.62, 0.84, 1.03];

  for (let famIdx = 0; famIdx < COLOR_FAMILY_IDS.length; famIdx++) {
    const fam = COLOR_FAMILY_IDS[famIdx];
    const spec = COLOR_FAMILY_SPECS[fam];

    for (let li = 0; li < lightTiers.length; li++) {
      const tL = lightTiers[li];
      const baseL = clamp01(lerp(lMinLight, lMaxLight, tL) + spec.lightLShift);
      const baseDarkL = clamp01(lerp(lMinDark, lMaxDark, tL) + spec.darkLShift);

      if (spec.achromatic) {
        for (let ci = 0; ci < 2; ci++) {
          const c = ci === 0 ? 0.004 : 0.014;
          const h = ci === 0 ? 90 : 245;
          const { lightHex, darkHex } = buildPairedThemeHexes(baseL, baseDarkL, c, h, profile);
          rawPool.push({
            family: fam,
            lightHex,
            darkHex,
            lightLab: srgbToOklab(lightHex),
            darkLab: srgbToOklab(darkHex),
            cvdLightLabs: needCvd ? computeCvdTriplet(lightHex) : undefined,
            cvdDarkLabs: needCvd ? computeCvdTriplet(darkHex) : undefined,
          });
        }
        continue;
      }

      for (let ci = 0; ci < chromaFactors.length; ci++) {
        const hueNudge = ((li + ci) % 3 - 1) * 6;
        const h = normalizeHue(spec.hue + hueNudge);
        const c = Math.max(
          Math.max(0.032, cMin),
          Math.min(cMax, cMax * spec.chromaScale * chromaFactors[ci])
        );
        const { lightHex, darkHex } = buildPairedThemeHexes(baseL, baseDarkL, c, h, profile);

        // Deduplicate near-identical raw lattice entries to keep selection fast
        const lightLab = srgbToOklab(lightHex);
        const darkLab = srgbToOklab(darkHex);
        let duplicate = false;
        for (let r = 0; r < rawPool.length; r++) {
          const dJoint = Math.min(
            oklabVectorDistance(lightLab, rawPool[r].lightLab),
            oklabVectorDistance(darkLab, rawPool[r].darkLab)
          );
          if (dJoint < 0.016 || (rawPool[r].family === fam && dJoint < 0.026)) {
            duplicate = true;
            break;
          }
        }
        if (duplicate) continue;

        rawPool.push({
          family: fam,
          lightHex,
          darkHex,
          lightLab,
          darkLab,
          cvdLightLabs: needCvd ? computeCvdTriplet(lightHex) : undefined,
          cvdDarkLabs: needCvd ? computeCvdTriplet(darkHex) : undefined,
        });
      }
    }
  }

  // 3. Greedy Farthest-Point Selection optimizing joint Light+Dark Delta E OK
  const selected: CandidateColorEntry[] = [];
  const used = new Uint8Array(rawPool.length);
  const familyCounts: Record<string, number> = {};

  const pushSelected = (rawIdx: number) => {
    used[rawIdx] = 1;
    const item = rawPool[rawIdx];
    familyCounts[item.family] = (familyCounts[item.family] || 0) + 1;
    selected.push({
      ...item,
      index: selected.length,
    });
  };

  // Seed index 0 with primary palette signature foundation color
  if (rawPool.length > 0) {
    pushSelected(0);
  }

  // For Okabe-Ito Safe, seed its top 3 most distant CVD anchors early and let FPS select the rest
  if (profile.cvdSafeMode) {
    for (const f of [1, 2, 4]) {
      if (f < rawPool.length && rawPool[f].isFoundation) pushSelected(f);
    }
  }

  while (selected.length < targetCount && selected.length < rawPool.length) {
    let bestIdx = -1;
    let bestScore = -1;

    for (let i = 0; i < rawPool.length; i++) {
      if (used[i]) continue;
      const cand = rawPool[i];

      let minJointDist = Infinity;
      let minCvdDist = Infinity;
      for (let s = 0; s < selected.length; s++) {
        const sel = selected[s];
        const dL = oklabVectorDistance(cand.lightLab, sel.lightLab);
        const dD = oklabVectorDistance(cand.darkLab, sel.darkLab);
        const d = Math.min(dL, dD);
        if (d < minJointDist) minJointDist = d;

        if (needCvd && cand.cvdLightLabs && sel.cvdLightLabs && cand.cvdDarkLabs && sel.cvdDarkLabs) {
          const dCvd = Math.min(
            minCvdDistance(cand.cvdLightLabs, sel.cvdLightLabs),
            minCvdDistance(cand.cvdDarkLabs, sel.cvdDarkLabs)
          );
          if (dCvd < minCvdDist) minCvdDist = dCvd;
        }
      }

      const famUsed = familyCounts[cand.family] || 0;
      const diversityBonus =
        famUsed === 0
          ? selected.length >= 24
            ? 2.5
            : 1.09
          : famUsed === 1
            ? 1.02
            : famUsed >= 3
              ? 0.90
              : 1.0;
      const personalityWeight = 0.85 + 0.15 * (profile.familyWeights[cand.family] ?? 1.0);
      const foundationBonus = cand.isFoundation && selected.length < 8 ? 1.03 : 1.0;

      const baseMetric = needCvd
        ? 0.56 * minJointDist + 0.44 * minCvdDist
        : minJointDist;
      const score = baseMetric * diversityBonus * personalityWeight * foundationBonus;

      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx === -1) break;
    pushSelected(bestIdx);
  }

  return selected;
}

/**
 * Generates deterministic high-cardinality overflow candidates beyond the 64-entry
 * primary pool using a golden-angle low-discrepancy OKLCH spiral evaluated against
 * existing assigned entries for maximum perceptual separation.
 */
export function generateOverflowCandidate(
  profile: PaletteGenerationProfile,
  ordinal: number,
  existingEntries: readonly CandidateColorEntry[]
): CandidateColorEntry {
  const [lMinLight, lMaxLight] = profile.light.lightnessRange;
  const [lMinDark, lMaxDark] = profile.dark.lightnessRange;
  const [cMin, cMax] = profile.light.chromaRange;

  let bestEntry: CandidateColorEntry | null = null;
  let bestDist = -1;

  // Evaluate 8 deterministic low-discrepancy variations and pick the farthest from recent entries
  const checkWindow = existingEntries.slice(-48);
  for (let probe = 0; probe < 8; probe++) {
    const step = ordinal * 8 + probe + 1;
    const h = normalizeHue(step * 137.50776405);
    const tL = ((step * 0.61803398875) % 1 + 1) % 1;
    const tC = ((step * 0.38196601125) % 1 + 1) % 1;
    const targetLightL = lerp(lMinLight + 0.02, lMaxLight - 0.02, tL);
    const targetDarkL = lerp(lMinDark + 0.02, lMaxDark - 0.02, tL);
    const c = lerp(Math.max(0.035, cMin), cMax, tC);

    const { lightHex, darkHex } = buildPairedThemeHexes(targetLightL, targetDarkL, c, h, profile);
    const lightLab = srgbToOklab(lightHex);
    const darkLab = srgbToOklab(darkHex);

    let minDist = Infinity;
    for (let i = 0; i < checkWindow.length; i++) {
      const d = Math.min(
        oklabVectorDistance(lightLab, checkWindow[i].lightLab),
        oklabVectorDistance(darkLab, checkWindow[i].darkLab)
      );
      if (d < minDist) minDist = d;
    }

    if (minDist > bestDist) {
      bestDist = minDist;
      bestEntry = {
        index: existingEntries.length,
        family: classifyClosestFamily(lightHex),
        lightHex,
        darkHex,
        lightLab,
        darkLab,
      };
    }
  }

  return bestEntry!;
}

/**
 * Computes a perceptually uniform sequential color sample in [0, 1] anchored to the parent palette.
 */
export function sampleSequentialOklch(
  profile: PaletteGenerationProfile,
  tRaw: number,
  isDark: boolean
): OklchColor {
  const t = clamp01(tRaw);
  const hue = profile.sequentialHue;
  const maxC = profile.sequentialChromaMax;

  if (!isDark) {
    const l = lerp(0.76, 0.27, Math.pow(t, 0.85));
    const c = lerp(Math.min(0.042, maxC * 0.45), maxC, Math.pow(t, 0.72));
    return { l, c, h: hue };
  }

  const l = lerp(0.40, 0.84, Math.pow(t, 0.88));
  const c = lerp(Math.min(0.045, maxC * 0.48), maxC * 0.96, Math.pow(t, 0.75));
  return { l, c, h: hue };
}

/**
 * Computes a diverging color sample in [-1, 1] interpolating cleanly through OKLab neutral center.
 */
export function sampleDivergingOklch(
  profile: PaletteGenerationProfile,
  tRaw: number,
  isDark: boolean
): OklchColor {
  const t = Math.max(-1, Math.min(1, Number.isFinite(tRaw) ? tRaw : 0));
  const absT = Math.abs(t);
  const neutralL = isDark ? 0.56 : 0.62;
  const neutralC = 0.012;

  const poleHue = t < 0 ? profile.divergingNegativeHue : profile.divergingPositiveHue;
  const poleL = isDark ? 0.78 : 0.38;
  const poleC = Math.min(profile.chromaRange[1], Math.max(0.085, profile.sequentialChromaMax));

  const labA = oklchToOklab({ l: neutralL, c: neutralC, h: poleHue });
  const labB = oklchToOklab({ l: poleL, c: poleC, h: poleHue });
  return oklabToOklch({
    l: lerp(labA.l, labB.l, absT),
    a: lerp(labA.a, labB.a, absT),
    b: lerp(labA.b, labB.b, absT),
  });
}
