import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DataQueryConfig, DataQueryResult, VizEncodingConfig, VizModelId } from '../../../shared/types.ts';
import { DEFAULT_ENCODING_CONFIG, DEFAULT_QUERY_CONFIG, VIZ_CATALOG } from '../catalog.ts';
import { VIZ_REGISTRY, VIZ_SKELETON_MAP } from '../registry.ts';
import {
  computeBoxStats,
  computeChordLayout,
  computeForceLayout,
  computeSankeyLayout,
  squarifyTreemap,
} from '../shared/geometry.ts';
import {
  clampBlockDimensionsToCanvas,
  EDITORIAL_MIN_DIMENSIONS,
  getPresentationMode,
  getVisualizationConstraints,
  MODEL_MIN_DIMENSIONS,
} from '../shared/responsive.ts';
import { computeHistogramBins, computeNiceTicks } from '../shared/scales.ts';
import { resolveVizPalette } from '../shared/theme.ts';
import type { VizModelProps } from '../shared/types.ts';

const ALL_17_MODELS: VizModelId[] = [
  'bar',
  'lollipop',
  'pie',
  'treemap',
  'histogram',
  'box_plot',
  'line',
  'area',
  'calendar_heatmap',
  'scatter',
  'network_graph',
  'tree',
  'sunburst',
  'sankey',
  'chord',
  'radar',
  'parallel_coordinates',
  'continuity_flow',
];

const MODEL_FILES: Record<VizModelId, string> = {
  bar: '../models/BarChart.tsx',
  lollipop: '../models/LollipopChart.tsx',
  pie: '../models/PieChart.tsx',
  treemap: '../models/TreemapChart.tsx',
  histogram: '../models/HistogramChart.tsx',
  box_plot: '../models/BoxPlotChart.tsx',
  line: '../models/LineChart.tsx',
  area: '../models/AreaChart.tsx',
  calendar_heatmap: '../models/CalendarHeatmap.tsx',
  scatter: '../models/ScatterPlot.tsx',
  network_graph: '../models/NetworkGraph.tsx',
  tree: '../models/HierarchyTree.tsx',
  sunburst: '../models/SunburstChart.tsx',
  sankey: '../models/SankeyChart.tsx',
  chord: '../models/ChordDiagram.tsx',
  radar: '../models/RadarChart.tsx',
  parallel_coordinates: '../models/ParallelCoordinates.tsx',
  continuity_flow: '../models/ContinuityFlowChart.tsx',
};

function buildSampleResult(opts?: { negative?: boolean; highCardinality?: boolean; singlePoint?: boolean }): DataQueryResult {
  const count = opts?.singlePoint ? 1 : opts?.highCardinality ? 36 : 12;
  const rows = Array.from({ length: count }, (_, i) => {
    const val = opts?.negative
      ? (i % 2 === 0 ? 1 : -1) * (20 + i * 7)
      : i === 4 && !opts?.singlePoint
      ? 0
      : Math.max(2, 120 - i * 4);
    const day = String((i % 28) + 1).padStart(2, '0');
    const month = String(Math.floor(i / 28) + 11 > 12 ? 12 : Math.floor(i / 28) + 11).padStart(2, '0');
    return {
      key: `2026-${month}-${day}`,
      label:
        i === 0
          ? 'Very Long Artist Name Exceeding Typical Container Width For Truncation Check'
          : `Entity ${i + 1}`,
      value: val,
      rawCount: Math.max(0, Math.abs(val)),
      share: Number((100 / count).toFixed(1)),
      secondaryValue: 4 + (i % 9),
      secondaryLabel: `${4 + (i % 9)} unique tracks`,
      isZero: val === 0,
      isMissing: i === 7 && !opts?.singlePoint,
    };
  });

  const links = rows.slice(0, Math.max(1, Math.min(8, rows.length))).flatMap((r, i) => [
    { source: r.label, target: `Album Alpha ${i + 1}`, value: Math.max(1, Math.abs(r.value)) },
    { source: r.label, target: `Album Beta ${(i % 3) + 1}`, value: Math.max(1, Math.round(Math.abs(r.value) * 0.4)) },
  ]);

  const hierarchy = {
    name: 'Listening Scope',
    value: 640,
    children: rows.slice(0, 6).map((r, idx) => ({
      name: r.label,
      value: Math.max(10, Math.abs(r.value)),
      children: [
        { name: `Release A-${idx + 1}`, value: Math.max(4, Math.round(Math.abs(r.value) * 0.6)) },
        { name: `Release B-${idx + 1}`, value: Math.max(2, Math.round(Math.abs(r.value) * 0.4)) },
      ],
    })),
  };

  const distributions = rows.slice(0, 5).map((r, i) => ({
    category: r.label,
    values: [2, 4, 6, 8, 9, 12 + i * 2, 42 + i * 5],
    min: 2,
    q1: 5,
    median: 8,
    q3: 11,
    max: 42 + i * 5,
  }));

  const multidimensional = rows.slice(0, 5).map((r, i) => ({
    label: r.label,
    axes: [
      { axis: 'Scrobbles', value: Math.max(15, 100 - i * 14) },
      { axis: 'Unique Tracks', value: Math.max(20, 88 - i * 11) },
      { axis: 'Unique Albums', value: Math.max(18, 76 - i * 9) },
      { axis: 'Active Days', value: Math.max(12, 92 - i * 15) },
      { axis: 'Frequency', value: Math.max(10, 65 - i * 8) },
    ],
  }));

  return {
    rows,
    links,
    hierarchy,
    distributions,
    multidimensional,
    summary: {
      totalScrobbles: 640,
      matchedScrobbles: 640,
      uniqueArtists: count,
      uniqueAlbums: count * 2,
      uniqueTracks: count * 4,
      zeroCount: 1,
      missingCount: 1,
      unavailableCount: 0,
      unprocessedCount: 0,
      errorCount: 0,
      dateRange: { start: '2026-11-01', end: '2026-12-16' },
      metricLabel: 'total scrobbles',
      dimensionLabel: 'artist',
      integrityNote: 'Scrobble counts reflect discrete playback events, not listening duration.',
    },
    warnings: [],
  };
}

test('Registry, catalog, skeleton map, and minimum constraints cover all 18 models', () => {
  assert.equal(VIZ_CATALOG.length, 18);
  for (const id of ALL_17_MODELS) {
    assert.ok(VIZ_CATALOG.some((c) => c.id === id), `Missing catalog entry for ${id}`);
    assert.ok(VIZ_REGISTRY[id], `Missing lazy registry entry for ${id}`);
    assert.ok(VIZ_SKELETON_MAP[id], `Missing skeleton archetype for ${id}`);
    assert.ok(MODEL_MIN_DIMENSIONS[id], `Missing min dimensions for ${id}`);
    const c = getVisualizationConstraints(id);
    assert.ok(c.minWidth >= 180 && c.minHeight >= 180, `Invalid min dimensions for ${id}`);
  }
});

test('18 model leaf modules maintain strict dependency boundaries (no cross-model or Booklet imports)', () => {
  const modelsDir = path.resolve(process.cwd(), 'src/client/viz/models');
  const files = fs.readdirSync(modelsDir).filter((f) => f.endsWith('.tsx'));
  assert.equal(files.length, 18, 'Expected exactly 18 independent model files');

  for (const file of files) {
    const content = fs.readFileSync(path.join(modelsDir, file), 'utf8');
    assert.ok(
      !content.includes('../models/') && !content.includes('./' + file.replace('.tsx', '')),
      `${file} must not import another model`
    );
    assert.ok(!content.includes('booklet'), `${file} must not depend on Booklet`);
    assert.ok(!content.includes('VisualizationRenderer'), `${file} must not import VisualizationRenderer`);
  }
});

test('Adaptive minimum constraints & canvas clamping prevent zero/negative sizes and handle tight canvases', () => {
  assert.deepEqual(getVisualizationConstraints('pie'), { minWidth: 180, minHeight: 180 });
  assert.deepEqual(getVisualizationConstraints('sankey'), { minWidth: 300, minHeight: 220 });
  assert.deepEqual(EDITORIAL_MIN_DIMENSIONS, { minWidth: 80, minHeight: 40 });

  // Normal resize clamps to model minimum
  const clampedSankey = clampBlockDimensionsToCanvas(120, 100, 20, 20, 1200, 860, 300, 220);
  assert.deepEqual(clampedSankey, { width: 300, height: 220 });

  // Tight canvas smaller than model minimum still remains positive & within canvas
  const tightCanvas = clampBlockDimensionsToCanvas(150, 120, 0, 0, 220, 160, 300, 220);
  assert.deepEqual(tightCanvas, { width: 220, height: 160 });

  // Zero/negative inputs never yield <= 0 dimensions
  const nonNegative = clampBlockDimensionsToCanvas(-50, 0, 10, 10, 800, 600, 240, 180);
  assert.deepEqual(nonNegative, { width: 240, height: 180 });

  // Presentation modes switch cleanly by dimensions
  assert.equal(getPresentationMode(240, 180), 'compact');
  assert.equal(getPresentationMode(440, 280), 'standard');
  assert.equal(getPresentationMode(720, 420), 'expanded');
});

test('Shared scale, histogram, and box-plot math handle normal, negative, and constant data', () => {
  const negTicks = computeNiceTicks(-35, 62, 5);
  assert.ok(negTicks.min <= -35 && negTicks.max >= 62);
  assert.ok(negTicks.ticks.includes(0));

  const constBins = computeHistogramBins([5, 5, 5, 5]);
  assert.equal(constBins.length, 1);
  assert.equal(constBins[0].count, 4);

  const normBins = computeHistogramBins([-10, -2, 0, 3, 7, 15, 22, 31], 6);
  assert.equal(normBins.reduce((a, b) => a + b.count, 0), 8);

  const box = computeBoxStats([1, 5, 6, 7, 8, 9, 10, 45]);
  assert.equal(box.min, 1);
  assert.equal(box.max, 45);
  assert.ok(box.outliers.includes(45));
  assert.ok(box.q1 <= box.median && box.median <= box.q3);
});

test('Geometry layouts (Treemap, Force, Sankey, Chord) conserve proportions and stay inside bounds', () => {
  const rects = squarifyTreemap(
    [
      { key: 'a', label: 'Alpha', value: 60, data: null },
      { key: 'b', label: 'Beta', value: 30, data: null },
      { key: 'c', label: 'Gamma', value: 10, data: null },
    ],
    10,
    10,
    400,
    200
  );
  assert.equal(rects.length, 3);
  const totalArea = rects.reduce((acc, r) => acc + r.w * r.h, 0);
  assert.ok(Math.abs(totalArea - 400 * 200) < 1e-3);

  const links = [
    { source: 'Artist A', target: 'Album 1', value: 40 },
    { source: 'Artist A', target: 'Album 2', value: 20 },
    { source: 'Artist B', target: 'Album 1', value: 30 },
  ];
  const f1 = computeForceLayout(links, 20, 20, 400, 300);
  const f2 = computeForceLayout(links, 20, 20, 400, 300);
  assert.deepEqual(f1, f2, 'Force layout must be deterministic');
  for (const n of f1) {
    assert.ok(n.x >= 20 && n.x <= 420 && n.y >= 20 && n.y <= 320);
  }

  const sankey = computeSankeyLayout(links, 100, 380, 10, 20, 240);
  assert.equal(sankey.ribbons.length, 3);
  const totalOut = sankey.leftNodes.reduce((a, n) => a + n.totalValue, 0);
  const totalIn = sankey.rightNodes.reduce((a, n) => a + n.totalValue, 0);
  assert.equal(totalOut, 90);
  assert.equal(totalIn, 90);

  const chord = computeChordLayout(links, 10);
  assert.equal(chord.nodes.length, 4);
  assert.equal(chord.ribbons.length, 3);
});

test('All 17 lazy-loaded models render cleanly across 51+ size/theme/edge-case SVG scenarios', async () => {
  const sizes: Array<{ label: 'compact' | 'standard' | 'expanded'; w: number; h: number }> = [
    { label: 'compact', w: 240, h: 180 },
    { label: 'standard', w: 460, h: 290 },
    { label: 'expanded', w: 720, h: 420 },
  ];

  const baseQuery: DataQueryConfig = { ...DEFAULT_QUERY_CONFIG };
  const baseEncoding: VizEncodingConfig = { ...DEFAULT_ENCODING_CONFIG, showReferenceLine: true };
  const standardResult = buildSampleResult();
  const negativeResult = buildSampleResult({ negative: true });
  const highCardResult = buildSampleResult({ highCardinality: true });
  const singleResult = buildSampleResult({ singlePoint: true });

  let scenariosTested = 0;

  for (const modelId of ALL_17_MODELS) {
    const mod = await import(MODEL_FILES[modelId]);
    const Component = mod.default as React.ComponentType<VizModelProps>;
    assert.equal(typeof Component, 'function', `Default export missing for ${modelId}`);

    const mins = getVisualizationConstraints(modelId);

    for (const sz of sizes) {
      const w = Math.max(sz.w, mins.minWidth);
      const h = Math.max(sz.h, mins.minHeight);
      const mode = getPresentationMode(w, h);

      for (const isDark of [false, true]) {
        const palette = resolveVizPalette(isDark ? 'cobalt_slate' : 'swiss_ink', isDark);
        const markup = renderToStaticMarkup(
          React.createElement(Component, {
            width: w,
            height: h,
            mode,
            query: baseQuery,
            encoding: baseEncoding,
            result: standardResult,
            palette,
            accessibleDescription: `${modelId} ${sz.label} ${isDark ? 'dark' : 'light'}`,
            onHover: () => {},
          })
        );

        assert.ok(markup.startsWith('<svg'), `${modelId} (${sz.label}) did not render <svg>`);
        assert.ok(markup.includes(`viewBox="0 0 ${w} ${h}"`), `${modelId} missing responsive viewBox`);
        assert.ok(!markup.includes('NaN'), `${modelId} produced NaN in SVG geometry`);
        assert.ok(!markup.includes('Infinity'), `${modelId} produced Infinity in SVG geometry`);
        assert.ok(!markup.includes('undefined'), `${modelId} produced undefined in SVG markup`);
        scenariosTested++;
      }
    }

    // Edge cases: negative values, high cardinality, single data point
    for (const edgeResult of [negativeResult, highCardResult, singleResult]) {
      const palette = resolveVizPalette('colorblind_safe', false);
      const edgeMarkup = renderToStaticMarkup(
        React.createElement(Component, {
          width: 480,
          height: 300,
          mode: 'standard',
          query: baseQuery,
          encoding: baseEncoding,
          result: edgeResult,
          palette,
          accessibleDescription: `${modelId} edge case`,
          onHover: () => {},
        })
      );
      assert.ok(edgeMarkup.startsWith('<svg'), `${modelId} edge case failed`);
      assert.ok(!edgeMarkup.includes('NaN'), `${modelId} edge case produced NaN`);
      scenariosTested++;
    }
  }

  // 17 models * (3 sizes * 2 themes + 3 edge cases) = 153 verified SVG scenarios (>= 51 required)
  assert.ok(scenariosTested >= 153, `Expected >= 153 scenarios, ran ${scenariosTested}`);
});
