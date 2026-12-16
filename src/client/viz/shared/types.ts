import type React from 'react';
import type {
  DataQueryConfig,
  DataQueryResult,
  VizEncodingConfig,
  VizPaletteId,
} from '../../../shared/types.ts';

export type PresentationMode = 'compact' | 'standard' | 'expanded';

export interface VizMinDimensions {
  minWidth: number;
  minHeight: number;
}

export interface VizResolvedPalette {
  id: VizPaletteId;
  name: string;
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
  accessibleDescription: string;
  svgRef?: React.Ref<SVGSVGElement>;
  onHover: (tip: VizTooltipData | null) => void;
}
