import type React from 'react';
import type {
  DataQueryConfig,
  DataQueryResult,
  VizEncodingConfig,
  VizPaletteId,
} from '../../../shared/types.ts';
import type { VizColorResolver } from '../color/resolver.ts';

export type PresentationMode = 'compact' | 'standard' | 'expanded';

export type VizColorStrategy = 'categorical' | 'sequential' | 'diverging' | 'series';

export interface VizSemanticColors {
  missing: string;
  unavailable: string;
  zero: string;
  error: string;
  other: string;
  refLine: string;
  edge: string;
}

export interface VizMinDimensions {
  minWidth: number;
  minHeight: number;
}

export interface VizResolvedPalette {
  id: VizPaletteId;
  name: string;
  algorithmVersion: string;
  colors: string[];
  ink: string;
  muted: string;
  grid: string;
  bg: string;
  surfaceMuted: string;
  zeroFill: string;
  missingStroke: string;
  refLine: string;
  isDark: boolean;
  semantic: VizSemanticColors;
}

export interface VizTooltipData {
  label: string;
  detail: string;
  swatch?: string;
}

export interface VizModelProps {
  width: number;
  height: number;
  mode: PresentationMode;
  query: DataQueryConfig;
  encoding: VizEncodingConfig;
  result: DataQueryResult;
  palette: VizResolvedPalette;
  colorResolver?: VizColorResolver;
  accessibleDescription: string;
  svgRef?: React.Ref<SVGSVGElement>;
  onHover: (tip: VizTooltipData | null) => void;
}
