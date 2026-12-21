import React from 'react';
import type { VizModelId } from '../../shared/types.ts';
import type { VizModelProps } from './shared/types.ts';

export type LazyVizComponent = React.LazyExoticComponent<React.ComponentType<VizModelProps>>;

export type VizSkeletonArchetype =
  | 'cartesian_bars'
  | 'horizontal_stems'
  | 'radial_ring'
  | 'treemap_blocks'
  | 'line_trend'
  | 'matrix_grid'
  | 'scatter_points'
  | 'network_nodes'
  | 'flow_ribbons'
  | 'multidim_axes';

export const VIZ_SKELETON_MAP: Record<VizModelId, VizSkeletonArchetype> = {
  bar: 'cartesian_bars',
  lollipop: 'horizontal_stems',
  pie: 'radial_ring',
  treemap: 'treemap_blocks',
  histogram: 'cartesian_bars',
  box_plot: 'cartesian_bars',
  line: 'line_trend',
  area: 'line_trend',
  calendar_heatmap: 'matrix_grid',
  scatter: 'scatter_points',
  network_graph: 'network_nodes',
  tree: 'network_nodes',
  sunburst: 'radial_ring',
  sankey: 'flow_ribbons',
  chord: 'radial_ring',
  radar: 'radial_ring',
  parallel_coordinates: 'multidim_axes',
  continuity_flow: 'flow_ribbons',
};

/**
 * Stable module-scope React.lazy registry for all 18 visualization models.
 * Keeping imports at module scope prevents remounting or re-fetching on card resize.
 */
export const VIZ_REGISTRY: Record<VizModelId, LazyVizComponent> = {
  bar: React.lazy(() => import('./models/BarChart.tsx')),
  lollipop: React.lazy(() => import('./models/LollipopChart.tsx')),
  pie: React.lazy(() => import('./models/PieChart.tsx')),
  treemap: React.lazy(() => import('./models/TreemapChart.tsx')),
  histogram: React.lazy(() => import('./models/HistogramChart.tsx')),
  box_plot: React.lazy(() => import('./models/BoxPlotChart.tsx')),
  line: React.lazy(() => import('./models/LineChart.tsx')),
  area: React.lazy(() => import('./models/AreaChart.tsx')),
  calendar_heatmap: React.lazy(() => import('./models/CalendarHeatmap.tsx')),
  scatter: React.lazy(() => import('./models/ScatterPlot.tsx')),
  network_graph: React.lazy(() => import('./models/NetworkGraph.tsx')),
  tree: React.lazy(() => import('./models/HierarchyTree.tsx')),
  sunburst: React.lazy(() => import('./models/SunburstChart.tsx')),
  sankey: React.lazy(() => import('./models/SankeyChart.tsx')),
  chord: React.lazy(() => import('./models/ChordDiagram.tsx')),
  radar: React.lazy(() => import('./models/RadarChart.tsx')),
  parallel_coordinates: React.lazy(() => import('./models/ParallelCoordinates.tsx')),
  continuity_flow: React.lazy(() => import('./models/ContinuityFlowChart.tsx')),
};
