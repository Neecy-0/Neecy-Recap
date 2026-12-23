import type {
  DataQueryConfig,
  DataQueryResult,
  VizCategory,
  VizEncodingConfig,
  VizModelId,
  VizPaletteId,
} from '../../shared/types.ts';

import { CATALOG_PALETTES } from './color/palettes.ts';

export interface VizModelSpec {
  id: VizModelId;
  name: string;
  categories: VizCategory[];
  description: string;
  accessibleSummary: (result: DataQueryResult) => string;
  validate: (result: DataQueryResult, query: DataQueryConfig, encoding: VizEncodingConfig) => {
    invalidReason?: string;
    warnings: string[];
  };
}

export interface VizEncodingSupport {
  grid: boolean;
  labels: boolean;
  legend: boolean;
  referenceLine: boolean;
  logScale: boolean;
}

export const VIZ_ENCODING_SUPPORT: Record<VizModelId, VizEncodingSupport> = {
  bar: { grid: true, labels: true, legend: false, referenceLine: true, logScale: true },
  lollipop: { grid: true, labels: true, legend: false, referenceLine: false, logScale: true },
  pie: { grid: false, labels: true, legend: true, referenceLine: false, logScale: false },
  treemap: { grid: false, labels: true, legend: false, referenceLine: false, logScale: false },
  histogram: { grid: true, labels: true, legend: false, referenceLine: false, logScale: false },
  box_plot: { grid: true, labels: true, legend: false, referenceLine: false, logScale: false },
  line: { grid: true, labels: true, legend: false, referenceLine: true, logScale: true },
  area: { grid: true, labels: false, legend: false, referenceLine: true, logScale: true },
  calendar_heatmap: { grid: false, labels: false, legend: true, referenceLine: false, logScale: false },
  scatter: { grid: true, labels: true, legend: false, referenceLine: false, logScale: true },
  network_graph: { grid: false, labels: true, legend: false, referenceLine: false, logScale: false },
  tree: { grid: false, labels: true, legend: false, referenceLine: false, logScale: false },
  sunburst: { grid: false, labels: true, legend: true, referenceLine: false, logScale: false },
  sankey: { grid: false, labels: true, legend: false, referenceLine: false, logScale: false },
  chord: { grid: false, labels: true, legend: false, referenceLine: false, logScale: false },
  radar: { grid: false, labels: false, legend: true, referenceLine: false, logScale: false },
  parallel_coordinates: { grid: true, labels: false, legend: true, referenceLine: false, logScale: false },
  continuity_flow: { grid: false, labels: true, legend: true, referenceLine: false, logScale: false },
};

export function getEncodingSupport(model: VizModelId): VizEncodingSupport {
  return VIZ_ENCODING_SUPPORT[model];
}

export const VIZ_PALETTES: Record<
  VizPaletteId,
  { name: string; colors: string[]; ink: string; grid: string; bg: string }
> = CATALOG_PALETTES;

export const VIZ_CATALOG: VizModelSpec[] = [
  {
    id: 'bar',
    name: 'Bar Chart',
    categories: ['Comparison'],
    description: 'Compares discrete categorical or time buckets using aligned bar lengths.',
    accessibleSummary: (r) =>
      `Bar chart across ${r.rows.length} buckets. Highest value: ${r.rows[0]?.label ?? 'N/A'} (${r.rows[0]?.value ?? 0}).`,
    validate: (r, _q, enc) => {
      const warnings: string[] = [];
      if (enc.scaleType === 'log') warnings.push('Logarithmic scale on bar lengths distorts visual area ratios.');
      if (r.rows.length > 25) warnings.push('Over 25 bars may crowd axis labels.');
      return { warnings };
    },
  },
  {
    id: 'lollipop',
    name: 'Lollipop Chart',
    categories: ['Comparison'],
    description: 'Minimal stem-and-dot comparison reducing ink density for ranked entities.',
    accessibleSummary: (r) =>
      `Lollipop chart showing ${r.rows.length} items ranked by ${r.summary.metricLabel}.`,
    validate: (r) => ({
      warnings: r.rows.length > 24 ? ['Consider limiting rows to <= 20 for stem legibility.'] : [],
    }),
  },
  {
    id: 'pie',
    name: 'Pie / Donut',
    categories: ['Composition'],
    description: 'Part-to-whole proportion encoding using angular wedges.',
    accessibleSummary: (r) =>
      `Pie chart showing proportional shares across ${r.rows.length} slices totaling ${r.summary.matchedScrobbles} scrobbles.`,
    validate: (r) => {
      if (r.rows.some((x) => x.value < 0)) {
        return { invalidReason: 'Pie charts cannot encode negative transformed values (e.g. negative differences).', warnings: [] };
      }
      const warnings: string[] = [];
      if (r.rows.length > 8) warnings.push('More than 8 slices reduces angular comparison accuracy.');
      return { warnings };
    },
  },
  {
    id: 'treemap',
    name: 'Treemap',
    categories: ['Composition', 'Hierarchy'],
    description: 'Nested rectangular area encoding for hierarchical or compositional shares.',
    accessibleSummary: (r) =>
      `Treemap displaying ${r.rows.length} proportional blocks.`,
    validate: (r) => {
      if (r.rows.every((x) => x.value <= 0)) {
        return { invalidReason: 'Treemap requires at least one positive value.', warnings: [] };
      }
      return { warnings: [] };
    },
  },
  {
    id: 'histogram',
    name: 'Histogram',
    categories: ['Distribution'],
    description: 'Frequency distribution of daily/bucket playback intensity across bins.',
    accessibleSummary: (r) =>
      `Histogram binning ${r.rows.length} bucket values into frequency intervals.`,
    validate: (r) => ({
      warnings: r.rows.length < 4 ? ['Fewer than 4 data buckets yields a sparse distribution.'] : [],
    }),
  },
  {
    id: 'box_plot',
    name: 'Box Plot',
    categories: ['Distribution'],
    description: 'Five-number summary (min, Q1, median, Q3, max) of daily scrobbles per entity.',
    accessibleSummary: (r) =>
      `Box plot comparing daily scrobble distributions across ${r.distributions.length} categories.`,
    validate: (r) => {
      if (r.distributions.length === 0) {
        return { invalidReason: 'Box plot requires grouped categories with daily play observations.', warnings: [] };
      }
      return {
        warnings: r.distributions.some((d) => d.values.length < 3)
          ? ['Some categories have fewer than 3 active days; quartiles are approximate.']
          : [],
      };
    },
  },
  {
    id: 'line',
    name: 'Line Chart',
    categories: ['Temporal'],
    description: 'Connects ordered points to emphasize trajectory and trend continuity.',
    accessibleSummary: (r) =>
      `Line chart tracing ${r.summary.metricLabel} across ${r.rows.length} ordered points.`,
    validate: (_r, q) => ({
      warnings:
        !q.dimension.startsWith('time_') &&
        !q.dimension.startsWith('release_') &&
        q.sortBy !== 'chronological'
          ? ['Line connection implies continuity; verify that a non-temporal dimension warrants connected lines.']
          : [],
    }),
  },
  {
    id: 'area',
    name: 'Area Chart',
    categories: ['Temporal'],
    description: 'Filled trajectory emphasizing cumulative magnitude over ordered steps.',
    accessibleSummary: (r) =>
      `Area chart across ${r.rows.length} intervals.`,
    validate: (_r, q, enc) => {
      const warnings: string[] = [];
      if (!q.dimension.startsWith('time_') && !q.dimension.startsWith('release_')) {
        warnings.push('Area fills imply continuous volume across an ordered axis.');
      }
      if (enc.scaleType === 'log') warnings.push('Area fill under a logarithmic axis can mislead volume perception.');
      return { warnings };
    },
  },
  {
    id: 'calendar_heatmap',
    name: 'Calendar Heatmap',
    categories: ['Temporal'],
    description: 'Matrix grid encoding daily scrobble intensity by week and weekday.',
    accessibleSummary: (r) =>
      `Calendar heatmap covering ${r.rows.length} days with explicit zero vs active cells.`,
    validate: (_r, q) => ({
      warnings: q.dimension !== 'time_day'
        ? ['Calendar heatmap uses daily timestamps; switch primary dimension to Time (Day) for exact calendar alignment.']
        : [],
    }),
  },
  {
    id: 'scatter',
    name: 'Scatter Plot',
    categories: ['Relationship'],
    description: 'Plots primary metric against unique track breadth per bucket.',
    accessibleSummary: (r) =>
      `Scatter plot comparing ${r.summary.metricLabel} against unique track count across ${r.rows.length} items.`,
    validate: (r) => ({
      warnings: r.rows.length < 3 ? ['At least 3 points recommended to inspect correlation.'] : [],
    }),
  },
  {
    id: 'network_graph',
    name: 'Network Graph',
    categories: ['Relationship'],
    description: 'Force-arranged node-link diagram connecting primary and secondary dimensions.',
    accessibleSummary: (r) =>
      `Network graph with ${r.links.length} co-occurrence links.`,
    validate: (r) => {
      if (r.links.length === 0) {
        return { invalidReason: 'Network graph requires co-occurring primary and secondary dimensions.', warnings: [] };
      }
      return { warnings: [] };
    },
  },
  {
    id: 'tree',
    name: 'Hierarchy Tree',
    categories: ['Hierarchy'],
    description: 'Structured node-branch layout from scope root to entities and sub-entities.',
    accessibleSummary: (r) =>
      `Hierarchy tree showing ${r.hierarchy.children?.length ?? 0} primary branches.`,
    validate: (r) => {
      if (!r.hierarchy.children || r.hierarchy.children.length === 0) {
        return { invalidReason: 'Hierarchy tree requires non-empty grouped records.', warnings: [] };
      }
      return { warnings: [] };
    },
  },
  {
    id: 'sunburst',
    name: 'Sunburst',
    categories: ['Hierarchy', 'Composition'],
    description: 'Concentric radial rings representing parent-child proportions.',
    accessibleSummary: (r) =>
      `Sunburst radial hierarchy across ${r.hierarchy.children?.length ?? 0} primary rings.`,
    validate: (r) => {
      if (!r.hierarchy.children || r.hierarchy.children.length === 0) {
        return { invalidReason: 'Sunburst requires hierarchical data.', warnings: [] };
      }
      return { warnings: ['Outer ring segments represent the top 6 sub-entities per parent for legibility.'] };
    },
  },
  {
    id: 'sankey',
    name: 'Sankey Flow',
    categories: ['Flow'],
    description: 'Weighted ribbons connecting primary dimension sources to secondary dimension targets.',
    accessibleSummary: (r) =>
      `Sankey flow diagram with ${r.links.length} weighted connections.`,
    validate: (r) => {
      if (r.links.length === 0) {
        return { invalidReason: 'Sankey requires distinct primary and secondary dimensions with links.', warnings: [] };
      }
      return { warnings: [] };
    },
  },
  {
    id: 'chord',
    name: 'Chord Diagram',
    categories: ['Flow', 'Relationship'],
    description: 'Circular chord arcs mapping weighted relationships between entities.',
    accessibleSummary: (r) =>
      `Chord diagram displaying ${r.links.length} circular relationships.`,
    validate: (r) => {
      if (r.links.length === 0) {
        return { invalidReason: 'Chord diagram requires relational links between two dimensions.', warnings: [] };
      }
      return { warnings: [] };
    },
  },
  {
    id: 'radar',
    name: 'Radar Chart',
    categories: ['Multidimensional'],
    description: 'Polygonal profile comparing 5 normalized dimensions per top entity.',
    accessibleSummary: (r) =>
      `Radar chart profiling ${r.multidimensional.length} entities across 5 normalized axes.`,
    validate: (r) => {
      if (r.multidimensional.length === 0) {
        return { invalidReason: 'Radar chart requires at least 1 entity.', warnings: [] };
      }
      return { warnings: ['Axes are normalized 0-100 relative to the top entity in scope.'] };
    },
  },
  {
    id: 'parallel_coordinates',
    name: 'Parallel Coordinates',
    categories: ['Multidimensional'],
    description: 'Multi-axis polylines comparing volume, breadth, and listening frequency.',
    accessibleSummary: (r) =>
      `Parallel coordinates across 5 metrics for ${r.multidimensional.length} entities.`,
    validate: (r) => {
      if (r.multidimensional.length === 0) {
        return { invalidReason: 'Parallel coordinates requires at least 1 entity.', warnings: [] };
      }
      return { warnings: ['Each vertical axis is scaled 0-100% of the scope maximum.'] };
    },
  },
  {
    id: 'continuity_flow',
    name: 'Continuity Flow',
    categories: ['Flow', 'Temporal'],
    description:
      'Adaptive serpentine Top-N ranking flow tracking persistence, re-entry traces, and cross-dimension relations across synchronized periods.',
    accessibleSummary: (r) =>
      `Continuity flow tracking ranked ${r.summary.dimensionLabel} entities using ${r.summary.metricLabel}.`,
    validate: (r) => {
      if (r.rows.length === 0) {
        return { invalidReason: 'Continuity flow requires at least one normalized observation.', warnings: [] };
      }
      return {
        warnings: [
          'Continuity ribbon thickness reflects source-period activity and is not flow-conserving.',
        ],
      };
    },
  },
];

export const DEFAULT_QUERY_CONFIG: DataQueryConfig = {
  dimension: 'artist',
  secondaryDimension: 'album',
  metric: 'total_scrobbles',
  aggregation: 'count',
  transformation: 'none',
  sortBy: 'value_desc',
  limit: 12,
  timeScope: {
    preset: '30d',
  },
  filters: [],
};

export const DEFAULT_ENCODING_CONFIG: VizEncodingConfig = {
  palette: 'swiss_ink',
  showGrid: true,
  showLabels: true,
  showLegend: true,
  showTooltips: true,
  scaleType: 'linear',
  showReferenceLine: false,
  referenceValue: 10,
  referenceLabel: 'Target',
  opacity: 0.92,
  strokeWidth: 2,
  title: 'Top Artists by Scrobbles',
  subtitle: 'Normalized listening events in scope',
  accessibleDescription: '',
};
