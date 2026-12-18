import type { VizPaletteId } from '../../../shared/types.ts';

export const COLOR_ALGORITHM_VERSION = 'neecap-oklch-v2' as const;

export const COLOR_FAMILY_IDS = [
  'red',
  'vermilion',
  'orange',
  'amber',
  'yellow',
  'lime',
  'green',
  'emerald',
  'teal',
  'cyan',
  'sky_blue',
  'blue',
  'indigo',
  'violet',
  'purple',
  'magenta',
  'rose',
  'pink',
  'coral',
  'brown',
  'olive',
  'neutral_gray',
] as const;

export type ColorFamilyId = (typeof COLOR_FAMILY_IDS)[number];

export interface ColorFamilySpec {
  id: ColorFamilyId;
  hue: number;
  chromaScale: number;
  lightLShift: number;
  darkLShift: number;
  achromatic?: boolean;
}

export const COLOR_FAMILY_SPECS: Record<ColorFamilyId, ColorFamilySpec> = {
  red:          { id: 'red',          hue: 22,  chromaScale: 1.05, lightLShift: -0.02, darkLShift: 0.00 },
  vermilion:    { id: 'vermilion',    hue: 36,  chromaScale: 1.08, lightLShift: 0.02,  darkLShift: 0.02 },
  orange:       { id: 'orange',       hue: 54,  chromaScale: 1.06, lightLShift: 0.05,  darkLShift: 0.04 },
  amber:        { id: 'amber',        hue: 74,  chromaScale: 1.02, lightLShift: 0.07,  darkLShift: 0.05 },
  yellow:       { id: 'yellow',       hue: 98,  chromaScale: 0.96, lightLShift: 0.10,  darkLShift: 0.08 },
  lime:         { id: 'lime',         hue: 126, chromaScale: 0.96, lightLShift: 0.06,  darkLShift: 0.05 },
  green:        { id: 'green',        hue: 146, chromaScale: 0.98, lightLShift: 0.00,  darkLShift: 0.01 },
  emerald:      { id: 'emerald',      hue: 165, chromaScale: 0.94, lightLShift: -0.02, darkLShift: 0.00 },
  teal:         { id: 'teal',         hue: 186, chromaScale: 0.92, lightLShift: 0.00,  darkLShift: 0.01 },
  cyan:         { id: 'cyan',         hue: 208, chromaScale: 0.96, lightLShift: 0.03,  darkLShift: 0.03 },
  sky_blue:     { id: 'sky_blue',     hue: 230, chromaScale: 0.96, lightLShift: 0.04,  darkLShift: 0.04 },
  blue:         { id: 'blue',         hue: 256, chromaScale: 1.04, lightLShift: -0.02, darkLShift: -0.01 },
  indigo:       { id: 'indigo',       hue: 278, chromaScale: 1.02, lightLShift: -0.04, darkLShift: -0.02 },
  violet:       { id: 'violet',       hue: 298, chromaScale: 1.02, lightLShift: -0.02, darkLShift: 0.00 },
  purple:       { id: 'purple',       hue: 318, chromaScale: 1.00, lightLShift: -0.02, darkLShift: 0.01 },
  magenta:      { id: 'magenta',      hue: 336, chromaScale: 1.04, lightLShift: 0.00,  darkLShift: 0.02 },
  rose:         { id: 'rose',         hue: 354, chromaScale: 1.00, lightLShift: 0.01,  darkLShift: 0.02 },
  pink:         { id: 'pink',         hue: 356, chromaScale: 0.86, lightLShift: 0.11,  darkLShift: 0.08 },
  coral:        { id: 'coral',        hue: 28,  chromaScale: 0.92, lightLShift: 0.10,  darkLShift: 0.07 },
  brown:        { id: 'brown',        hue: 48,  chromaScale: 0.62, lightLShift: -0.11, darkLShift: -0.07 },
  olive:        { id: 'olive',        hue: 112, chromaScale: 0.64, lightLShift: -0.06, darkLShift: -0.03 },
  neutral_gray: { id: 'neutral_gray', hue: 240, chromaScale: 0.10, lightLShift: -0.04, darkLShift: 0.02, achromatic: true },
};

export interface PaletteThemeProfile {
  bg: string;
  ink: string;
  muted: string;
  grid: string;
  surfaceMuted: string;
  zeroFill: string;
  missingStroke: string;
  unavailableFill: string;
  errorFill: string;
  refLine: string;
  otherFill: string;
  edgeColor: string;
  lightnessRange: readonly [number, number];
  chromaRange: readonly [number, number];
  contrastTarget: number;
}

export interface PaletteGenerationProfile {
  id: VizPaletteId;
  name: string;
  algorithmVersion: string;
  candidateTargetCount: number;
  baseColors: readonly [string, string, string, string, string, string];
  anchorColors: readonly string[];
  hueRange: readonly [number, number];
  hueSectors: readonly (readonly [number, number])[];
  chromaRange: readonly [number, number];
  lightnessRange: readonly [number, number];
  neutralBandWeight: number;
  familyWeights: Record<ColorFamilyId, number>;
  sequentialHue: number;
  sequentialChromaMax: number;
  divergingNegativeHue: number;
  divergingPositiveHue: number;
  cvdSafeMode?: boolean;
  light: PaletteThemeProfile;
  dark: PaletteThemeProfile;
}

function buildFamilyWeights(
  overrides: Partial<Record<ColorFamilyId, number>>
): Record<ColorFamilyId, number> {
  const weights = {} as Record<ColorFamilyId, number>;
  for (const fam of COLOR_FAMILY_IDS) {
    weights[fam] = overrides[fam] ?? 1.0;
  }
  return weights;
}

export const COLOR_PALETTE_PROFILES: Record<VizPaletteId, PaletteGenerationProfile> = {
  swiss_ink: {
    id: 'swiss_ink',
    name: 'Swiss Ink',
    algorithmVersion: COLOR_ALGORITHM_VERSION,
    candidateTargetCount: 64,
    baseColors: ['#111111', '#C83E2B', '#255C99', '#B8860B', '#2A7B62', '#7D3C78'],
    anchorColors: ['#111111', '#C83E2B', '#255C99', '#B8860B', '#2A7B62', '#7D3C78'],
    hueRange: [0, 360],
    hueSectors: [
      [18, 42],
      [74, 98],
      [152, 178],
      [240, 266],
      [318, 344],
    ],
    chromaRange: [0.008, 0.18],
    lightnessRange: [0.22, 0.67],
    neutralBandWeight: 0.12,
    familyWeights: buildFamilyWeights({
      neutral_gray: 1.12,
      red: 1.08,
      blue: 1.08,
      amber: 1.05,
      emerald: 1.05,
      purple: 1.04,
      brown: 1.04,
      olive: 1.02,
      pink: 0.96,
      magenta: 0.96,
    }),
    sequentialHue: 248,
    sequentialChromaMax: 0.115,
    divergingNegativeHue: 28,
    divergingPositiveHue: 252,
    light: {
      bg: '#FFFFFF',
      ink: '#111111',
      muted: '#5C5C58',
      grid: '#E4E4E0',
      surfaceMuted: '#F3F3EF',
      zeroFill: '#D4C9A8',
      missingStroke: '#9A9A94',
      unavailableFill: '#B6B6B0',
      errorFill: '#B91C1C',
      refLine: '#B45309',
      otherFill: '#C2C1BA',
      edgeColor: '#73736E',
      lightnessRange: [0.22, 0.67],
      chromaRange: [0.008, 0.18],
      contrastTarget: 3.05,
    },
    dark: {
      bg: '#1A1A18',
      ink: '#E1DCC9',
      muted: '#A1A19A',
      grid: '#2C2C29',
      surfaceMuted: '#232320',
      zeroFill: '#4B4B45',
      missingStroke: '#84847C',
      unavailableFill: '#6B6B65',
      errorFill: '#F87171',
      refLine: '#FBBF24',
      otherFill: '#55554F',
      edgeColor: '#A1A19A',
      lightnessRange: [0.52, 0.90],
      chromaRange: [0.008, 0.172],
      contrastTarget: 3.1,
    },
  },
  warm_archival: {
    id: 'warm_archival',
    name: 'Warm Archival',
    algorithmVersion: COLOR_ALGORITHM_VERSION,
    candidateTargetCount: 64,
    baseColors: ['#4A3222', '#C85A32', '#C9971C', '#3E7D63', '#3A5F8A', '#9E3B5A'],
    anchorColors: ['#4A3222', '#C85A32', '#C9971C', '#3E7D63', '#3A5F8A', '#9E3B5A'],
    hueRange: [0, 360],
    hueSectors: [
      [348, 360],
      [26, 56],
      [74, 98],
      [152, 178],
      [238, 264],
    ],
    chromaRange: [0.012, 0.165],
    lightnessRange: [0.25, 0.68],
    neutralBandWeight: 0.08,
    familyWeights: buildFamilyWeights({
      vermilion: 1.12,
      orange: 1.12,
      amber: 1.12,
      brown: 1.10,
      coral: 1.10,
      rose: 1.08,
      red: 1.08,
      olive: 1.06,
      yellow: 1.05,
      cyan: 0.96,
      violet: 0.97,
    }),
    sequentialHue: 52,
    sequentialChromaMax: 0.125,
    divergingNegativeHue: 36,
    divergingPositiveHue: 164,
    light: {
      bg: '#FFFDF8',
      ink: '#1C1917',
      muted: '#625B53',
      grid: '#EAE5D8',
      surfaceMuted: '#F5EFE2',
      zeroFill: '#D9CBAE',
      missingStroke: '#9E9689',
      unavailableFill: '#B9B1A4',
      errorFill: '#B91C1C',
      refLine: '#9A4A2E',
      otherFill: '#C7BFB0',
      edgeColor: '#7A6D5E',
      lightnessRange: [0.25, 0.68],
      chromaRange: [0.012, 0.165],
      contrastTarget: 3.05,
    },
    dark: {
      bg: '#1A1816',
      ink: '#EFE8D8',
      muted: '#B5AB99',
      grid: '#2F2B26',
      surfaceMuted: '#24211D',
      zeroFill: '#544B3D',
      missingStroke: '#8A8275',
      unavailableFill: '#6F685D',
      errorFill: '#F87171',
      refLine: '#F59E0B',
      otherFill: '#5D564C',
      edgeColor: '#A89D8D',
      lightnessRange: [0.52, 0.90],
      chromaRange: [0.012, 0.162],
      contrastTarget: 3.1,
    },
  },
  cobalt_slate: {
    id: 'cobalt_slate',
    name: 'Cobalt Slate',
    algorithmVersion: COLOR_ALGORITHM_VERSION,
    candidateTargetCount: 64,
    baseColors: ['#1E3A5F', '#0F8B9D', '#D47A17', '#B83A4B', '#654B9C', '#477A44'],
    anchorColors: ['#1E3A5F', '#0F8B9D', '#D47A17', '#B83A4B', '#654B9C', '#477A44'],
    hueRange: [0, 360],
    hueSectors: [
      [10, 32],
      [54, 78],
      [134, 158],
      [196, 222],
      [242, 268],
      [284, 310],
    ],
    chromaRange: [0.012, 0.172],
    lightnessRange: [0.25, 0.67],
    neutralBandWeight: 0.08,
    familyWeights: buildFamilyWeights({
      blue: 1.12,
      sky_blue: 1.12,
      cyan: 1.10,
      teal: 1.10,
      indigo: 1.08,
      violet: 1.06,
      neutral_gray: 1.05,
      amber: 1.02,
      red: 1.02,
    }),
    sequentialHue: 245,
    sequentialChromaMax: 0.125,
    divergingNegativeHue: 52,
    divergingPositiveHue: 245,
    light: {
      bg: '#FFFFFF',
      ink: '#0F172A',
      muted: '#526071',
      grid: '#E2E8F0',
      surfaceMuted: '#F1F5F9',
      zeroFill: '#CBD5E1',
      missingStroke: '#94A3B8',
      unavailableFill: '#AEB9C7',
      errorFill: '#DC2626',
      refLine: '#B45309',
      otherFill: '#BDC6D1',
      edgeColor: '#64748B',
      lightnessRange: [0.25, 0.67],
      chromaRange: [0.012, 0.172],
      contrastTarget: 3.05,
    },
    dark: {
      bg: '#161B22',
      ink: '#E2E8F0',
      muted: '#94A3B8',
      grid: '#283240',
      surfaceMuted: '#1E2530',
      zeroFill: '#3D4C5E',
      missingStroke: '#7C8B9E',
      unavailableFill: '#5F6E80',
      errorFill: '#F87171',
      refLine: '#FBBF24',
      otherFill: '#4B5768',
      edgeColor: '#94A3B8',
      lightnessRange: [0.52, 0.90],
      chromaRange: [0.012, 0.168],
      contrastTarget: 3.1,
    },
  },
  forest_mineral: {
    id: 'forest_mineral',
    name: 'Forest Mineral',
    algorithmVersion: COLOR_ALGORITHM_VERSION,
    candidateTargetCount: 64,
    baseColors: ['#1B4332', '#C45D2C', '#2B6CB0', '#B23A64', '#A88B1A', '#6D4A82'],
    anchorColors: ['#1B4332', '#C45D2C', '#2B6CB0', '#B23A64', '#A88B1A', '#6D4A82'],
    hueRange: [0, 360],
    hueSectors: [
      [30, 52],
      [82, 106],
      [146, 174],
      [238, 264],
      [294, 322],
      [342, 360],
    ],
    chromaRange: [0.012, 0.168],
    lightnessRange: [0.25, 0.67],
    neutralBandWeight: 0.08,
    familyWeights: buildFamilyWeights({
      green: 1.12,
      emerald: 1.12,
      teal: 1.10,
      olive: 1.10,
      lime: 1.06,
      brown: 1.06,
      rose: 1.04,
      purple: 1.03,
    }),
    sequentialHue: 156,
    sequentialChromaMax: 0.125,
    divergingNegativeHue: 350,
    divergingPositiveHue: 156,
    light: {
      bg: '#FFFFFF',
      ink: '#111111',
      muted: '#535D57',
      grid: '#E2E8E4',
      surfaceMuted: '#F1F5F2',
      zeroFill: '#CAD6CE',
      missingStroke: '#8F9B94',
      unavailableFill: '#AAB5AE',
      errorFill: '#B91C1C',
      refLine: '#9D4E5E',
      otherFill: '#BAC4BD',
      edgeColor: '#5B6760',
      lightnessRange: [0.25, 0.67],
      chromaRange: [0.012, 0.168],
      contrastTarget: 3.05,
    },
    dark: {
      bg: '#171C19',
      ink: '#E2EAE4',
      muted: '#9AA89E',
      grid: '#2A332D',
      surfaceMuted: '#202723',
      zeroFill: '#3E4C44',
      missingStroke: '#7A8880',
      unavailableFill: '#5E6B64',
      errorFill: '#F87171',
      refLine: '#FBBF24',
      otherFill: '#4A5650',
      edgeColor: '#9AA89E',
      lightnessRange: [0.52, 0.90],
      chromaRange: [0.012, 0.165],
      contrastTarget: 3.1,
    },
  },
  colorblind_safe: {
    id: 'colorblind_safe',
    name: 'Okabe-Ito Safe',
    algorithmVersion: COLOR_ALGORITHM_VERSION,
    candidateTargetCount: 64,
    baseColors: ['#0072B2', '#E69F00', '#009E73', '#D55E00', '#CC79A7', '#56B4E9'],
    anchorColors: ['#0072B2', '#E69F00', '#009E73', '#D55E00', '#CC79A7', '#56B4E9'],
    hueRange: [0, 360],
    hueSectors: [
      [34, 50],
      [68, 86],
      [154, 174],
      [218, 256],
      [330, 348],
    ],
    chromaRange: [0.015, 0.19],
    lightnessRange: [0.26, 0.69],
    neutralBandWeight: 0.06,
    familyWeights: buildFamilyWeights({
      blue: 1.12,
      sky_blue: 1.10,
      amber: 1.10,
      orange: 1.08,
      vermilion: 1.08,
      emerald: 1.08,
      magenta: 1.06,
      yellow: 1.04,
      indigo: 1.04,
      brown: 1.03,
    }),
    sequentialHue: 242,
    sequentialChromaMax: 0.155,
    divergingNegativeHue: 42,
    divergingPositiveHue: 242,
    cvdSafeMode: true,
    light: {
      bg: '#FFFFFF',
      ink: '#111111',
      muted: '#5C5C58',
      grid: '#E4E4E0',
      surfaceMuted: '#F3F3EF',
      zeroFill: '#D4C9A8',
      missingStroke: '#9A9A94',
      unavailableFill: '#B6B6B0',
      errorFill: '#B91C1C',
      refLine: '#9A3412',
      otherFill: '#C2C1BA',
      edgeColor: '#666662',
      lightnessRange: [0.26, 0.69],
      chromaRange: [0.015, 0.19],
      contrastTarget: 3.05,
    },
    dark: {
      bg: '#1A1A18',
      ink: '#E1DCC9',
      muted: '#A1A19A',
      grid: '#2C2C29',
      surfaceMuted: '#232320',
      zeroFill: '#4B4B45',
      missingStroke: '#84847C',
      unavailableFill: '#6B6B65',
      errorFill: '#F87171',
      refLine: '#FBBF24',
      otherFill: '#55554F',
      edgeColor: '#A1A19A',
      lightnessRange: [0.52, 0.90],
      chromaRange: [0.015, 0.18],
      contrastTarget: 3.1,
    },
  },
};

export function getPaletteProfile(paletteId?: VizPaletteId | string): PaletteGenerationProfile {
  if (paletteId && paletteId in COLOR_PALETTE_PROFILES) {
    return COLOR_PALETTE_PROFILES[paletteId as VizPaletteId];
  }
  return COLOR_PALETTE_PROFILES.swiss_ink;
}

export const CATALOG_PALETTES: Record<
  VizPaletteId,
  { name: string; colors: string[]; ink: string; grid: string; bg: string }
> = {
  swiss_ink: {
    name: COLOR_PALETTE_PROFILES.swiss_ink.name,
    colors: [...COLOR_PALETTE_PROFILES.swiss_ink.baseColors],
    ink: COLOR_PALETTE_PROFILES.swiss_ink.light.ink,
    grid: COLOR_PALETTE_PROFILES.swiss_ink.light.grid,
    bg: COLOR_PALETTE_PROFILES.swiss_ink.light.bg,
  },
  warm_archival: {
    name: COLOR_PALETTE_PROFILES.warm_archival.name,
    colors: [...COLOR_PALETTE_PROFILES.warm_archival.baseColors],
    ink: COLOR_PALETTE_PROFILES.warm_archival.light.ink,
    grid: COLOR_PALETTE_PROFILES.warm_archival.light.grid,
    bg: COLOR_PALETTE_PROFILES.warm_archival.light.bg,
  },
  cobalt_slate: {
    name: COLOR_PALETTE_PROFILES.cobalt_slate.name,
    colors: [...COLOR_PALETTE_PROFILES.cobalt_slate.baseColors],
    ink: COLOR_PALETTE_PROFILES.cobalt_slate.light.ink,
    grid: COLOR_PALETTE_PROFILES.cobalt_slate.light.grid,
    bg: COLOR_PALETTE_PROFILES.cobalt_slate.light.bg,
  },
  forest_mineral: {
    name: COLOR_PALETTE_PROFILES.forest_mineral.name,
    colors: [...COLOR_PALETTE_PROFILES.forest_mineral.baseColors],
    ink: COLOR_PALETTE_PROFILES.forest_mineral.light.ink,
    grid: COLOR_PALETTE_PROFILES.forest_mineral.light.grid,
    bg: COLOR_PALETTE_PROFILES.forest_mineral.light.bg,
  },
  colorblind_safe: {
    name: COLOR_PALETTE_PROFILES.colorblind_safe.name,
    colors: [...COLOR_PALETTE_PROFILES.colorblind_safe.baseColors],
    ink: COLOR_PALETTE_PROFILES.colorblind_safe.light.ink,
    grid: COLOR_PALETTE_PROFILES.colorblind_safe.light.grid,
    bg: COLOR_PALETTE_PROFILES.colorblind_safe.light.bg,
  },
};
