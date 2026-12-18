import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  DataQueryConfig,
  DataQueryResult,
  NormalizedScrobble,
  VizEncodingConfig,
  VizPaletteId,
} from '../../../../shared/types.ts';
import { executeDataQuery } from '../../../../server/domain/dataEngine.ts';
import { store } from '../../../../server/persistence/store.ts';
import { DEFAULT_ENCODING_CONFIG, DEFAULT_QUERY_CONFIG, VIZ_PALETTES } from '../../catalog.ts';
import { resolveVizPalette } from '../../shared/theme.ts';
import type { VizModelProps } from '../../shared/types.ts';
import {
  clearColorGeneratorCache,
  COLOR_ALGORITHM_VERSION,
  COLOR_FAMILY_IDS,
  COLOR_PALETTE_PROFILES,
  contrastRatio,
  createColorResolver,
  deltaEOK,
  evaluateColorSetMetrics,
  generateDivergingColor,
  generatePersistentEntityColor,
  generateSequentialColor,
  getColorGeneratorCacheSize,
  getPaletteCandidatePool,
  oklabDistance,
  srgbToOklch,
  simulateCvdHex,
  buildArtistIdentity,
  buildAlbumIdentity,
  buildTrackIdentity,
  normalizeIdentityText,
} from '../index.ts';

const ALL_PALETTE_IDS: VizPaletteId[] = [
  'swiss_ink',
  'warm_archival',
  'cobalt_slate',
  'forest_mineral',
  'colorblind_safe',
];

const HEX_RE = /^#[0-9A-F]{6}$/i;

function makeQueryResultFromEntities(
  entities: Array<{ key: string; label: string; colorKey?: string; value: number }>
): DataQueryResult {
  const total = Math.max(1, entities.reduce((a, b) => a + Math.max(0, b.value), 0));
  return {
    rows: entities.map((e, idx) => ({
      key: e.key,
      label: e.label,
      colorKey: e.colorKey,
      value: e.value,
      rawCount: e.value,
      share: Number(((Math.max(0, e.value) / total) * 100).toFixed(1)),
      secondaryValue: 5 + idx,
      secondaryLabel: `${5 + idx} unique tracks`,
      isZero: e.value === 0,
      isMissing: false,
    })),
    links: entities.slice(0, 6).map((e, idx) => ({
      source: e.label,
      target: `Target Album ${idx + 1}`,
      sourceColorKey: e.colorKey || e.key,
      targetColorKey: `album:name:target album ${idx + 1}`,
      value: Math.max(1, e.value),
    })),
    hierarchy: {
      name: 'Listening Scope',
      value: total,
      children: entities.slice(0, 6).map((e, idx) => ({
        name: e.label,
        colorKey: e.colorKey || e.key,
        value: Math.max(1, e.value),
        children: [
          {
            name: `Sub A ${idx + 1}`,
            colorKey: `album:name:sub a ${idx + 1}`,
            value: Math.max(1, Math.round(e.value * 0.6)),
          },
          {
            name: `Sub B ${idx + 1}`,
            colorKey: `album:name:sub b ${idx + 1}`,
            value: Math.max(1, Math.round(e.value * 0.4)),
          },
        ],
      })),
    },
    distributions: entities.slice(0, 6).map((e) => ({
      category: e.label,
      colorKey: e.colorKey || e.key,
      values: [2, 4, 8, Math.max(9, e.value)],
      min: 2,
      q1: 4,
      median: 6,
      q3: 8,
      max: Math.max(9, e.value),
    })),
    multidimensional: entities.slice(0, 6).map((e) => ({
      label: e.label,
      colorKey: e.colorKey || e.key,
      axes: [
        { axis: 'Scrobbles', value: 80 },
        { axis: 'Unique Tracks', value: 60 },
        { axis: 'Unique Albums', value: 50 },
        { axis: 'Active Days', value: 70 },
        { axis: 'Frequency', value: 40 },
      ],
    })),
    summary: {
      totalScrobbles: total,
      matchedScrobbles: total,
      uniqueArtists: entities.length,
      uniqueAlbums: entities.length,
      uniqueTracks: entities.length * 2,
      zeroCount: 0,
      missingCount: 0,
      unavailableCount: 0,
      unprocessedCount: 0,
      errorCount: 0,
      dateRange: { start: '2026-11-01', end: '2026-12-16' },
      metricLabel: 'total scrobbles',
      dimensionLabel: 'artist',
      integrityNote: 'Discrete scrobble events.',
    },
    warnings: [],
  };
}

function extractColorForTitleAttr(markup: string, labelNeedle: string): string | null {
  const escaped = labelNeedle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const idx = markup.search(new RegExp(escaped));
  if (idx === -1) return null;
  const snippet = markup.slice(idx, idx + 400);
  const m = snippet.match(/fill="(#[0-9A-Fa-f]{6})"/);
  return m ? m[1].toUpperCase() : null;
}

test('COL-001: All 5 palettes keep their IDs/names and have 6 distinct non-identical base HEX colors', () => {
  const expected: Record<VizPaletteId, { name: string; colors: string[]; ink: string; grid: string; bg: string }> = {
    swiss_ink: {
      name: 'Swiss Ink',
      colors: ['#111111', '#C83E2B', '#255C99', '#B8860B', '#2A7B62', '#7D3C78'],
      ink: '#111111',
      grid: '#E4E4E0',
      bg: '#FFFFFF',
    },
    warm_archival: {
      name: 'Warm Archival',
      colors: ['#4A3222', '#C85A32', '#C9971C', '#3E7D63', '#3A5F8A', '#9E3B5A'],
      ink: '#1C1917',
      grid: '#EAE5D8',
      bg: '#FFFDF8',
    },
    cobalt_slate: {
      name: 'Cobalt Slate',
      colors: ['#1E3A5F', '#0F8B9D', '#D47A17', '#B83A4B', '#654B9C', '#477A44'],
      ink: '#0F172A',
      grid: '#E2E8F0',
      bg: '#FFFFFF',
    },
    forest_mineral: {
      name: 'Forest Mineral',
      colors: ['#1B4332', '#C45D2C', '#2B6CB0', '#B23A64', '#A88B1A', '#6D4A82'],
      ink: '#111111',
      grid: '#E2E8E4',
      bg: '#FFFFFF',
    },
    colorblind_safe: {
      name: 'Okabe-Ito Safe',
      colors: ['#0072B2', '#E69F00', '#009E73', '#D55E00', '#CC79A7', '#56B4E9'],
      ink: '#111111',
      grid: '#E4E4E0',
      bg: '#FFFFFF',
    },
  };

  assert.deepEqual(Object.keys(VIZ_PALETTES).sort(), ALL_PALETTE_IDS.slice().sort());
  for (const id of ALL_PALETTE_IDS) {
    assert.deepEqual(VIZ_PALETTES[id], expected[id], `Palette ${id} altered`);
    assert.deepEqual([...COLOR_PALETTE_PROFILES[id].baseColors], expected[id].colors);
    assert.equal(COLOR_PALETTE_PROFILES[id].algorithmVersion, COLOR_ALGORITHM_VERSION);

    // Every pair among the 6 base HEX colors must be clearly distinct (non-identical)
    const base = COLOR_PALETTE_PROFILES[id].baseColors;
    for (let i = 0; i < base.length; i++) {
      for (let j = i + 1; j < base.length; j++) {
        const dist = oklabDistance(base[i], base[j]);
        assert.ok(
          dist >= 0.12,
          `Palette ${id} has overly similar base HEXes ${base[i]} & ${base[j]} (OKLab dist ${dist.toFixed(4)})`
        );
      }
    }
  }
});

test('COL-002 & COL-003: Persistent identity across ranking changes, array shuffling, category expansion, and Data Engine time scopes', async () => {
  const targetArtistKey = 'artist:mbid:b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d';
  const targetLabel = 'The Beatles';

  const setA = [
    { key: targetLabel, label: targetLabel, colorKey: targetArtistKey, value: 140 },
    { key: 'Radiohead', label: 'Radiohead', colorKey: 'artist:name:radiohead', value: 110 },
    { key: 'Miles Davis', label: 'Miles Davis', colorKey: 'artist:name:miles davis', value: 85 },
  ];

  // Re-ranked to #5 and expanded to 20 entities in reverse order
  const setB = [
    ...Array.from({ length: 16 }, (_, i) => ({
      key: `Added Artist ${i}`,
      label: `Added Artist ${i}`,
      colorKey: `artist:name:added artist ${i}`,
      value: 300 - i * 5,
    })),
    { key: targetLabel, label: targetLabel, colorKey: targetArtistKey, value: 12 },
    { key: 'Radiohead', label: 'Radiohead', colorKey: 'artist:name:radiohead', value: 5 },
  ];

  const BarChart = (await import('../../models/BarChart.tsx')).default as React.ComponentType<VizModelProps>;
  const PieChart = (await import('../../models/PieChart.tsx')).default as React.ComponentType<VizModelProps>;

  for (const paletteId of ALL_PALETTE_IDS) {
    for (const isDark of [false, true]) {
      const palette = resolveVizPalette(paletteId, isDark);
      const resolver = createColorResolver(palette, DEFAULT_QUERY_CONFIG);

      const c1 = resolver.resolveEntityColor(targetArtistKey, 'artist');
      const c2 = resolver.resolveEntityColor(targetArtistKey, 'artist');
      assert.equal(c1, c2);

      const barMarkupA = renderToStaticMarkup(
        React.createElement(BarChart, {
          width: 640,
          height: 360,
          mode: 'standard',
          query: DEFAULT_QUERY_CONFIG,
          encoding: DEFAULT_ENCODING_CONFIG,
          result: makeQueryResultFromEntities(setA),
          palette,
          accessibleDescription: 'A',
          onHover: () => {},
        })
      );
      const barMarkupB = renderToStaticMarkup(
        React.createElement(BarChart, {
          width: 640,
          height: 360,
          mode: 'standard',
          query: DEFAULT_QUERY_CONFIG,
          encoding: DEFAULT_ENCODING_CONFIG,
          result: makeQueryResultFromEntities(setB),
          palette,
          accessibleDescription: 'B',
          onHover: () => {},
        })
      );
      const pieMarkupB = renderToStaticMarkup(
        React.createElement(PieChart, {
          width: 640,
          height: 360,
          mode: 'standard',
          query: DEFAULT_QUERY_CONFIG,
          encoding: DEFAULT_ENCODING_CONFIG,
          result: makeQueryResultFromEntities(setB),
          palette,
          accessibleDescription: 'Pie B',
          onHover: () => {},
        })
      );

      assert.ok(barMarkupA.includes(`fill="${c1}"`), `Bar A missing ${c1}`);
      assert.ok(barMarkupB.includes(`fill="${c1}"`), `Bar B missing ${c1} after rank shift`);
      assert.ok(pieMarkupB.includes(`fill="${c1}"`), `Pie B missing ${c1}`);
      void extractColorForTitleAttr;
    }
  }

  // Verify Data Engine preserves identical colorKey across 7d vs 30d time ranges even as ranking changes
  const origGetNormalized = store.getNormalizedScrobbles.bind(store);
  const origGetArtists = store.getArtists.bind(store);
  const origGetAlbums = store.getAlbums.bind(store);
  try {
    const now = Date.now();
    const dayMs = 86400_000;
    const sampleScrobbles: NormalizedScrobble[] = [
      // Beatles played 2 times in last 7d, and 10 times 14d ago
      ...Array.from({ length: 2 }, (_, i) => ({
        id: `s-b-rec-${i}`,
        rawScrobbleId: `r-b-rec-${i}`,
        sourceId: 'listenbrainz' as const,
        trackId: null,
        artistId: null,
        albumId: null,
        trackName: 'Help!',
        artistName: 'The Beatles',
        albumName: 'Help!',
        listenedAtUtc: new Date(now - (i + 1) * 3600_000).toISOString(),
        originalTimestamp: new Date(now - (i + 1) * 3600_000).toISOString(),
        normalizedAt: new Date(now).toISOString(),
        processingStatus: 'Normalized' as const,
        metadataStatus: 'Available' as const,
        artistMbid: 'b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d',
      })),
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `s-b-old-${i}`,
        rawScrobbleId: `r-b-old-${i}`,
        sourceId: 'listenbrainz' as const,
        trackId: null,
        artistId: null,
        albumId: null,
        trackName: 'Yesterday',
        artistName: 'The Beatles',
        albumName: 'Help!',
        listenedAtUtc: new Date(now - 14 * dayMs - i * 3600_000).toISOString(),
        originalTimestamp: new Date(now - 14 * dayMs - i * 3600_000).toISOString(),
        normalizedAt: new Date(now).toISOString(),
        processingStatus: 'Normalized' as const,
        metadataStatus: 'Available' as const,
        artistMbid: 'b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d',
      })),
      // Massive Attack played 6 times in last 7d so ranks #1 in 7d, #2 in 30d
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `s-m-rec-${i}`,
        rawScrobbleId: `r-m-rec-${i}`,
        sourceId: 'listenbrainz' as const,
        trackId: null,
        artistId: null,
        albumId: null,
        trackName: 'Teardrop',
        artistName: 'Massive Attack',
        albumName: 'Mezzanine',
        listenedAtUtc: new Date(now - (i + 2) * 3600_000).toISOString(),
        originalTimestamp: new Date(now - (i + 2) * 3600_000).toISOString(),
        normalizedAt: new Date(now).toISOString(),
        processingStatus: 'Normalized' as const,
        metadataStatus: 'Available' as const,
        artistMbid: '10adbe5e-a2c0-4bf3-8249-2b4cbf6e6ca8',
      })),
    ];
    store.getNormalizedScrobbles = () => sampleScrobbles;
    store.getArtists = () => [];
    store.getAlbums = () => [];

    const res7d = executeDataQuery({ ...DEFAULT_QUERY_CONFIG, timeScope: { preset: '7d' } });
    const res30d = executeDataQuery({ ...DEFAULT_QUERY_CONFIG, timeScope: { preset: '30d' } });
    assert.equal(res7d.rows[0].label, 'Massive Attack');
    assert.equal(res30d.rows[0].label, 'The Beatles');

    const beatles7 = res7d.rows.find((r) => r.label === 'The Beatles')!;
    const beatles30 = res30d.rows.find((r) => r.label === 'The Beatles')!;
    assert.equal(beatles7.colorKey, beatles30.colorKey);

    const pal = resolveVizPalette('cobalt_slate', false);
    const resv = createColorResolver(pal, DEFAULT_QUERY_CONFIG);
    assert.equal(resv.resolveRowColor(beatles7), resv.resolveRowColor(beatles30));
  } finally {
    store.getNormalizedScrobbles = origGetNormalized;
    store.getArtists = origGetArtists;
    store.getAlbums = origGetAlbums;
  }
});

test('COL-004: Cross-visualization model color consistency for the same entity', async () => {
  const palette = resolveVizPalette('warm_archival', false);
  const resolver = createColorResolver(palette, DEFAULT_QUERY_CONFIG);
  const colorKey = 'artist:name:nujabes';
  const expectedCol = resolver.resolveEntityColor(colorKey, 'artist');

  const data = makeQueryResultFromEntities([
    { key: 'Nujabes', label: 'Nujabes', colorKey, value: 90 },
    { key: 'J Dilla', label: 'J Dilla', colorKey: 'artist:name:j dilla', value: 70 },
    { key: 'DJ Shadow', label: 'DJ Shadow', colorKey: 'artist:name:dj shadow', value: 50 },
  ]);

  const categoricalAndFlowModels: string[] = [
    'BarChart',
    'LollipopChart',
    'PieChart',
    'TreemapChart',
    'BoxPlotChart',
    'ScatterPlot',
    'NetworkGraph',
    'HierarchyTree',
    'SunburstChart',
    'SankeyChart',
    'ChordDiagram',
    'RadarChart',
    'ParallelCoordinates',
  ];

  for (const modelName of categoricalAndFlowModels) {
    const mod = await import(`../../models/${modelName}.tsx`);
    const Comp = mod.default as React.ComponentType<VizModelProps>;
    const markup = renderToStaticMarkup(
      React.createElement(Comp, {
        width: 620,
        height: 360,
        mode: 'standard',
        query: DEFAULT_QUERY_CONFIG,
        encoding: DEFAULT_ENCODING_CONFIG,
        result: data,
        palette,
        colorResolver: resolver,
        accessibleDescription: modelName,
        onHover: () => {},
      })
    );
    assert.ok(
      markup.includes(expectedCol),
      `${modelName} did not use consistent persistent color ${expectedCol} for Nujabes`
    );
  }
});

test('COL-005: Extended candidate pool (64+ across 22 families) and cardinality matrix (6, 12, 24, 36, 48, 64, 100)', () => {
  const cardinalities = [6, 12, 24, 36, 48, 64, 100] as const;

  for (const paletteId of ALL_PALETTE_IDS) {
    const pool = getPaletteCandidatePool(paletteId, 64);
    assert.ok(pool.length >= 64, `${paletteId} pool size ${pool.length} < 64`);
    const familiesCovered = new Set(pool.map((p) => p.family));
    assert.equal(
      familiesCovered.size,
      COLOR_FAMILY_IDS.length,
      `${paletteId} missing hue families (${familiesCovered.size}/${COLOR_FAMILY_IDS.length})`
    );

    for (const isDark of [false, true]) {
      const palette = resolveVizPalette(paletteId, isDark);

      for (const n of cardinalities) {
        clearColorGeneratorCache();
        const entities = Array.from({ length: n }, (_, i) => ({
          key: `Entity ${i}`,
          label: `Entity ${i}`,
          colorKey: `artist:name:cardinality entity ${i}`,
          value: n - i,
        }));
        const baseRes = makeQueryResultFromEntities(entities);
        const singleDimRes: DataQueryResult = { ...baseRes, links: [] };
        const resolver = createColorResolver(
          palette,
          DEFAULT_QUERY_CONFIG,
          singleDimRes
        );
        const hexes = entities.map((e) => resolver.resolveEntityColor(e.colorKey, 'artist'));
        for (const h of hexes) assert.match(h, HEX_RE);

        const metrics = evaluateColorSetMetrics(hexes, palette.bg);
        assert.equal(
          metrics.uniqueCount,
          n,
          `${paletteId} (${isDark ? 'dark' : 'light'}) n=${n} collided (${metrics.uniqueCount}/${n})`
        );
        assert.ok(
          metrics.minContrast >= 2.95,
          `${paletteId} (${isDark ? 'dark' : 'light'}) n=${n} low contrast ${metrics.minContrast.toFixed(2)}`
        );

        if (n <= 6) {
          assert.ok(
            metrics.minDeltaE >= 0.16,
            `${paletteId} (${isDark ? 'dark' : 'light'}) n=${n} min ΔE OK ${metrics.minDeltaE.toFixed(4)} < 0.16`
          );
        } else if (n <= 12) {
          assert.ok(
            metrics.minDeltaE >= 0.12,
            `${paletteId} (${isDark ? 'dark' : 'light'}) n=${n} min ΔE OK ${metrics.minDeltaE.toFixed(4)} < 0.12`
          );
        } else if (n <= 24) {
          assert.ok(
            metrics.minDeltaE >= 0.082,
            `${paletteId} (${isDark ? 'dark' : 'light'}) n=${n} min ΔE OK ${metrics.minDeltaE.toFixed(4)} < 0.082`
          );
        } else if (n <= 36) {
          assert.ok(
            metrics.minDeltaE >= 0.068,
            `${paletteId} (${isDark ? 'dark' : 'light'}) n=${n} min ΔE OK ${metrics.minDeltaE.toFixed(4)} < 0.068`
          );
        } else if (n <= 48) {
          assert.ok(
            metrics.minDeltaE >= 0.058,
            `${paletteId} (${isDark ? 'dark' : 'light'}) n=${n} min ΔE OK ${metrics.minDeltaE.toFixed(4)} < 0.058`
          );
        } else if (n <= 64) {
          assert.ok(
            metrics.minDeltaE >= 0.045,
            `${paletteId} (${isDark ? 'dark' : 'light'}) n=${n} min ΔE OK ${metrics.minDeltaE.toFixed(4)} < 0.045`
          );
        }
        assert.ok(
          metrics.avgDeltaE >= (n <= 24 ? 0.22 : 0.20),
          `${paletteId} (${isDark ? 'dark' : 'light'}) n=${n} avg ΔE OK ${metrics.avgDeltaE.toFixed(4)} too low`
        );
      }
    }
  }
});

test('COL-006: Generated colors span 22 families without monochrome clustering while respecting palette bounds', () => {
  for (const paletteId of ALL_PALETTE_IDS) {
    const profile = COLOR_PALETTE_PROFILES[paletteId];
    const pool = getPaletteCandidatePool(paletteId, 64);
    const hueBuckets = new Set<number>();

    for (const entry of pool) {
      const lchL = srgbToOklch(entry.lightHex);
      const lchD = srgbToOklch(entry.darkHex);
      assert.ok(
        lchL.c <= profile.light.chromaRange[1] + 0.025,
        `${paletteId} light over-saturated chroma ${lchL.c.toFixed(3)} (${entry.lightHex})`
      );
      assert.ok(
        lchD.l >= 0.50,
        `${paletteId} dark candidate too dark L=${lchD.l.toFixed(3)} (${entry.darkHex})`
      );
      assert.ok(
        lchL.l <= 0.78,
        `${paletteId} light candidate too pale L=${lchL.l.toFixed(3)} (${entry.lightHex})`
      );
      if (lchL.c >= 0.04) {
        hueBuckets.add(Math.floor(lchL.h / 45));
      }
    }
    assert.ok(
      hueBuckets.size >= 7,
      `${paletteId} collapsed into too few hue families (${hueBuckets.size}/8 octants)`
    );
  }
});

test('COL-007: Identity priority (MBID > ID > normalized NFC/whitespace/case name)', () => {
  assert.equal(normalizeIdentityText('  Bjo\u0308rk   Live  '), 'björk live');

  const nfcColor = generatePersistentEntityColor('swiss_ink', 'artist:name:bj\u00f6rk', false);
  const nfdNormalizedKey = `artist:name:${normalizeIdentityText('  BJO\u0308RK  ')}`;
  const nfdColor = generatePersistentEntityColor('swiss_ink', nfdNormalizedKey, false);
  assert.equal(nfcColor, nfdColor);

  // Priority hierarchy verification
  const mbidId = buildArtistIdentity({
    artistMbid: 'A1B2C3D4-0000-0000-0000-000000000000',
    artistId: 'internal-1',
    artistName: 'Old Spelling',
  });
  const mbidIdRenamed = buildArtistIdentity({
    artistMbid: 'a1b2c3d4-0000-0000-0000-000000000000',
    artistId: 'internal-1',
    artistName: 'New Spelling',
  });
  assert.equal(mbidId, mbidIdRenamed);

  const albumMbidId = buildAlbumIdentity({
    releaseMbid: 'rel-99',
    albumId: 'alb-1',
    albumName: 'Deluxe Edition',
    artistName: 'Artist',
  });
  assert.equal(albumMbidId, 'album:mbid:rel-99');

  const trackCompositeA = buildTrackIdentity({
    trackName: 'Midnight   City',
    artistName: 'M83',
  });
  const trackCompositeB = buildTrackIdentity({
    trackName: 'midnight city',
    artistName: 'm83',
  });
  assert.equal(trackCompositeA, trackCompositeB);
});

test('COL-008: Visualization strategies (Sequential, Diverging, Flow inheritance, Hierarchy depth derivation)', async () => {
  const paletteLight = resolveVizPalette('forest_mineral', false);
  const paletteDark = resolveVizPalette('forest_mineral', true);
  const resolver = createColorResolver(paletteLight, DEFAULT_QUERY_CONFIG);

  // Sequential monotonicity in Light (L decreases as t increases) & Dark (L increases)
  const seqLow = srgbToOklch(generateSequentialColor('forest_mineral', 0.1, false));
  const seqHigh = srgbToOklch(generateSequentialColor('forest_mineral', 1.0, false));
  assert.ok(seqHigh.l < seqLow.l, 'Light sequential ramp should darken with intensity');

  const seqDarkLow = srgbToOklch(generateSequentialColor('forest_mineral', 0.1, true));
  const seqDarkHigh = srgbToOklch(generateSequentialColor('forest_mineral', 1.0, true));
  assert.ok(seqDarkHigh.l > seqDarkLow.l, 'Dark sequential ramp should brighten with intensity');

  // Diverging symmetry across positive & negative poles
  const divNeg = srgbToOklch(generateDivergingColor('cobalt_slate', -0.9, false));
  const divPos = srgbToOklch(generateDivergingColor('cobalt_slate', 0.9, false));
  assert.ok(Math.abs(divNeg.h - divPos.h) > 40, 'Diverging poles must separate cleanly');

  // Hierarchy parent -> child derivation preserves parent family while varying lightness/chroma
  const pCol = resolver.resolveHierarchyColor('artist:name:boards of canada', 'artist:name:boards of canada', 1);
  const cCol = resolver.resolveHierarchyColor('artist:name:boards of canada', 'album:name:geogaddi', 2);
  assert.notEqual(pCol, cCol, 'Hierarchy child color must differ cleanly from parent fill');
  assert.ok(
    contrastRatio(cCol, paletteLight.bg) >= 2.2,
    `Hierarchy child color contrast too low (${cCol} on ${paletteLight.bg})`
  );
  void paletteDark;

  // Sankey & Chord flow inheritance: source node & ribbon share identical source color
  const SankeyChart = (await import('../../models/SankeyChart.tsx')).default as React.ComponentType<VizModelProps>;
  const data = makeQueryResultFromEntities([
    { key: 'Pink Floyd', label: 'Pink Floyd', colorKey: 'artist:name:pink floyd', value: 80 },
    { key: 'King Crimson', label: 'King Crimson', colorKey: 'artist:name:king crimson', value: 60 },
  ]);
  const sankeyMarkup = renderToStaticMarkup(
    React.createElement(SankeyChart, {
      width: 600,
      height: 360,
      mode: 'standard',
      query: DEFAULT_QUERY_CONFIG,
      encoding: DEFAULT_ENCODING_CONFIG,
      result: data,
      palette: paletteLight,
      colorResolver: resolver,
      accessibleDescription: 'Sankey',
      onHover: () => {},
    })
  );
  const pfColor = resolver.resolveFlowColor('artist:name:pink floyd', 'artist');
  const pfMatches = sankeyMarkup.match(new RegExp(pfColor, 'g')) ?? [];
  assert.ok(pfMatches.length >= 2, 'Sankey source node and ribbon must both inherit source color');
});

test('COL-009: Contrast & Light/Dark theme legibility across all 5 palettes', () => {
  for (const paletteId of ALL_PALETTE_IDS) {
    for (const isDark of [false, true]) {
      const palette = resolveVizPalette(paletteId, isDark);
      const resolver = createColorResolver(palette, DEFAULT_QUERY_CONFIG);

      for (let i = 0; i < 40; i++) {
        const hex = resolver.resolveEntityColor(`artist:name:contrast entity ${i}`, 'artist');
        const ratio = contrastRatio(hex, palette.bg);
        assert.ok(
          ratio >= 3.0,
          `${paletteId} (${isDark ? 'dark' : 'light'}) failed 3.0:1 contrast: ${hex} on ${palette.bg} = ${ratio.toFixed(2)}`
        );

        const textHex = resolver.getTextColorOn(hex);
        const textRatio = contrastRatio(textHex, hex);
        assert.ok(
          textRatio >= 4.5,
          `Readable text picker failed 4.5:1: ${textHex} on ${hex} = ${textRatio.toFixed(2)}`
        );
      }
    }
  }
});

test('COL-010: Semantic token differentiation for missing, unavailable, zero, error, and other states', () => {
  const palette = resolveVizPalette('swiss_ink', false);
  const resolver = createColorResolver(palette, DEFAULT_QUERY_CONFIG);

  const missingCol = resolver.resolveRowColor({
    key: '2026-12-01',
    label: '2026-12-01',
    value: 0,
    rawCount: 0,
    share: 0,
    isMissing: true,
  });
  const unavailCol = resolver.resolveRowColor({
    key: '__unavailable__',
    label: 'Unavailable',
    value: 14,
    rawCount: 14,
    share: 10,
    isMissing: true,
  });
  const zeroCol = resolver.resolveRowColor({
    key: '2026-12-02',
    label: '2026-12-02',
    value: 0,
    rawCount: 0,
    share: 0,
    isZero: true,
  });
  const errCol = resolver.resolveRowColor(
    {
      key: 'Error',
      label: 'Error',
      value: 2,
      rawCount: 2,
      share: 1,
      metadataStatus: 'Error',
    },
    'metadata_status'
  );
  const otherCol = resolver.resolveEntityColor('__other_tiles__');

  assert.equal(missingCol, palette.semantic.missing);
  assert.equal(unavailCol, palette.semantic.unavailable);
  assert.equal(zeroCol, palette.semantic.zero);
  assert.equal(errCol, palette.semantic.error);
  assert.equal(otherCol, palette.semantic.other);

  // An un-enriched artist with known name keeps its own categorical identity rather than turning gray!
  const unEnrichedArtist = resolver.resolveRowColor({
    key: 'Indie Band',
    label: 'Indie Band',
    colorKey: 'artist:name:indie band',
    value: 25,
    rawCount: 25,
    share: 18,
    metadataStatus: 'Unavailable',
  });
  assert.notEqual(unEnrichedArtist, palette.semantic.unavailable);
});

test('COL-011: SVG rendering emits direct resolved HEX colors without runtime CSS variable dependencies', async () => {
  const palette = resolveVizPalette('cobalt_slate', true);
  const resolver = createColorResolver(palette, DEFAULT_QUERY_CONFIG);
  const data = makeQueryResultFromEntities([
    { key: 'Daft Punk', label: 'Daft Punk', colorKey: 'artist:name:daft punk', value: 120 },
    { key: 'Justice', label: 'Justice', colorKey: 'artist:name:justice', value: 80 },
    { key: 'Air', label: 'Air', colorKey: 'artist:name:air', value: 40 },
  ]);

  const modelsDir = path.resolve(process.cwd(), 'src/client/viz/models');
  const files = fs.readdirSync(modelsDir).filter((f) => f.endsWith('.tsx'));

  for (const file of files) {
    const mod = await import(`../../models/${file}`);
    const Comp = mod.default as React.ComponentType<VizModelProps>;
    const svg = renderToStaticMarkup(
      React.createElement(Comp, {
        width: 560,
        height: 340,
        mode: 'standard',
        query: DEFAULT_QUERY_CONFIG,
        encoding: DEFAULT_ENCODING_CONFIG,
        result: data,
        palette,
        colorResolver: resolver,
        accessibleDescription: file,
        onHover: () => {},
      })
    );
    assert.ok(!svg.includes('var(--'), `${file} leaked CSS variable var(--...) into exportable SVG markup`);
    assert.ok(HEX_RE.test('#111111') && /fill="#[0-9A-Fa-f]{6}"/.test(svg), `${file} missing resolved HEX fills`);
  }
});

test('COL-012: Okabe-Ito Safe preserves colorblind separability when expanded beyond 6 entities', () => {
  const palette = resolveVizPalette('colorblind_safe', false);
  const resolver = createColorResolver(palette, DEFAULT_QUERY_CONFIG);

  // Base 6 Okabe-Ito colors remain intact
  for (let i = 0; i < palette.colors.length; i++) {
    for (let j = i + 1; j < palette.colors.length; j++) {
      for (const cvd of ['protanopia', 'deuteranopia', 'tritanopia'] as const) {
        const d = oklabDistance(simulateCvdHex(palette.colors[i], cvd), simulateCvdHex(palette.colors[j], cvd));
        assert.ok(d >= 0.03, `Base Okabe-Ito anchors ${i} & ${j} collapsed under ${cvd}: ${d.toFixed(4)}`);
      }
    }
  }

  // Expanded entities: verify unique expansion AND CVD separability (no pair collapsing to indistinguishable)
  const colors = Array.from({ length: 12 }, (_, i) =>
    resolver.resolveEntityColor(`artist:name:okabe test entity ${i}`, 'artist')
  );
  const uniqueColors = new Set(colors);
  assert.ok(uniqueColors.size >= 11, `Expected >= 11 unique colors, got ${uniqueColors.size}`);

  for (const cvd of ['protanopia', 'deuteranopia', 'tritanopia'] as const) {
    const simulated = Array.from(uniqueColors).map((c) => simulateCvdHex(c, cvd));
    let minPairDist = Infinity;
    for (let i = 0; i < simulated.length; i++) {
      for (let j = i + 1; j < simulated.length; j++) {
        const dist = oklabDistance(simulated[i], simulated[j]);
        if (dist < minPairDist) minPairDist = dist;
      }
    }
    assert.ok(
      minPairDist >= 0.012,
      `Okabe-Ito Safe collapsed two colors under ${cvd}: min OKLab distance ${minPairDist.toFixed(4)}`
    );
  }
});

test('COL-013: Strict determinism (no Math.random), bounded lazy cache, and Booklet separation', () => {
  const colorDir = path.resolve(process.cwd(), 'src/client/viz/color');
  const modelsDir = path.resolve(process.cwd(), 'src/client/viz/models');
  for (const dir of [colorDir, modelsDir]) {
    for (const file of fs.readdirSync(dir)) {
      const full = path.join(dir, file);
      if (!fs.statSync(full).isFile()) continue;
      // Only strip comments before checking code
      const src = fs.readFileSync(full, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      assert.ok(!src.includes('Math.random'), `${file} must not use Math.random`);
    }
  }

  // Lazy generation & bounded LRU cache
  clearColorGeneratorCache();
  assert.equal(getColorGeneratorCacheSize(), 0);
  generatePersistentEntityColor('swiss_ink', 'artist:name:lazy single', false);
  assert.equal(getColorGeneratorCacheSize(), 1, 'Generator must resolve lazily per requested entity');

  for (let i = 0; i < 2300; i++) {
    generatePersistentEntityColor('warm_archival', `artist:name:lru-${i}`, false);
  }
  assert.ok(getColorGeneratorCacheSize() <= 2048, 'Color cache exceeded bounded cap');

  // Verify Booklet editorialTheme remains independent
  const editorialThemePath = path.resolve(process.cwd(), 'src/client/components/booklet/editorialTheme.ts');
  const editorialSrc = fs.readFileSync(editorialThemePath, 'utf8');
  assert.ok(!editorialSrc.includes('viz/color'), 'Booklet editorialTheme must remain independent');
});

test('COL-014: Two-Stage assignment stability across array reordering and Light/Dark family preservation', () => {
  const entities = Array.from({ length: 24 }, (_, i) => ({
    key: `Reorder Artist ${i}`,
    label: `Reorder Artist ${i}`,
    colorKey: `artist:name:reorder artist ${i}`,
    value: 100 - i,
  }));
  const reversed = entities.slice().reverse();

  for (const paletteId of ALL_PALETTE_IDS) {
    clearColorGeneratorCache();
    const palLight = resolveVizPalette(paletteId, false);
    const resForward = createColorResolver(palLight, DEFAULT_QUERY_CONFIG, makeQueryResultFromEntities(entities));
    const mapForward = new Map(entities.map((e) => [e.colorKey, resForward.resolveEntityColor(e.colorKey, 'artist')]));

    clearColorGeneratorCache();
    const resReverse = createColorResolver(palLight, DEFAULT_QUERY_CONFIG, makeQueryResultFromEntities(reversed));
    for (const e of entities) {
      assert.equal(
        resReverse.resolveEntityColor(e.colorKey, 'artist'),
        mapForward.get(e.colorKey),
        `${paletteId} changed color for ${e.colorKey} when array order reversed`
      );
    }

    // Light <-> Dark family preservation (same slot, close hue angle for chromatic entities)
    const palDark = resolveVizPalette(paletteId, true);
    const resDark = createColorResolver(palDark, DEFAULT_QUERY_CONFIG, makeQueryResultFromEntities(entities));
    for (const e of entities) {
      const lHex = mapForward.get(e.colorKey)!;
      const dHex = resDark.resolveEntityColor(e.colorKey, 'artist');
      const lchL = srgbToOklch(lHex);
      const lchD = srgbToOklch(dHex);
      if (lchL.c >= 0.04 && lchD.c >= 0.04) {
        const diff = Math.abs(lchL.h - lchD.h);
        const ang = Math.min(diff, 360 - diff);
        assert.ok(
          ang <= 26,
          `${paletteId} drifted hue between Light (${lHex}, h=${lchL.h.toFixed(1)}) and Dark (${dHex}, h=${lchD.h.toFixed(1)})`
        );
      }
    }
  }
});

test('COL-015: Overflow secondary visual differentiation (>48 categories) emits self-contained SVG patterns & generates visual fixture', async () => {
  clearColorGeneratorCache();
  const palette = resolveVizPalette('swiss_ink', false);
  const entities64 = Array.from({ length: 64 }, (_, i) => ({
    key: `HighCard ${i}`,
    label: `HighCard ${i}`,
    colorKey: `artist:name:highcard ${i}`,
    value: 200 - i,
  }));
  const queryResult = makeQueryResultFromEntities(entities64);
  const resolver = createColorResolver(palette, DEFAULT_QUERY_CONFIG, queryResult);

  const overflowCount = entities64.filter((e) => resolver.getSecondaryStyle(e.colorKey, 'artist').isOverflow).length;
  assert.ok(overflowCount >= 16, `Expected overflow secondary styles for >48 categories, got ${overflowCount}`);

  const BarChart = (await import('../../models/BarChart.tsx')).default as React.ComponentType<VizModelProps>;
  const svg = renderToStaticMarkup(
    React.createElement(BarChart, {
      width: 900,
      height: 420,
      mode: 'expanded',
      query: DEFAULT_QUERY_CONFIG,
      encoding: DEFAULT_ENCODING_CONFIG,
      result: queryResult,
      palette,
      colorResolver: resolver,
      accessibleDescription: 'High cardinality bar fixture',
      onHover: () => {},
    })
  );
  assert.ok(!svg.includes('var(--'), 'High cardinality SVG must not contain CSS variables');
  assert.ok(svg.includes('neecap-pat-'), 'BarChart should render secondary SVG pattern fill for overflow categories');

  // Generate inspectable visual color sheet fixture covering all 5 palettes (Light & Dark, 48-64 colors)
  const fixtureSections: string[] = [];
  for (const pid of ALL_PALETTE_IDS) {
    for (const isDark of [false, true]) {
      const pal = resolveVizPalette(pid, isDark);
      const pool = getPaletteCandidatePool(pid, 64);
      const hexes = pool.map((p) => (isDark ? p.darkHex : p.lightHex));
      const metrics48 = evaluateColorSetMetrics(hexes.slice(0, 48), pal.bg);
      const metrics64 = evaluateColorSetMetrics(hexes, pal.bg);
      const swatches = pool
        .map((p) => {
          const hex = isDark ? p.darkHex : p.lightHex;
          const fg = resolver.getTextColorOn(hex);
          return `<div style="background:${hex};color:${fg};padding:8px;border-radius:4px;font:11px monospace;"><div>#${p.index} ${p.family}</div><div>${hex}</div></div>`;
        })
        .join('');
      fixtureSections.push(
        `<section style="background:${pal.bg};color:${pal.ink};padding:16px;margin:16px 0;border:1px solid ${pal.grid};">` +
          `<h2 style="margin:0 0 8px;font:600 15px sans-serif;">${pal.name} (${isDark ? 'Dark' : 'Light'}) — 48 min ΔE=${metrics48.minDeltaE.toFixed(3)}, 64 min ΔE=${metrics64.minDeltaE.toFixed(3)}, avg ΔE=${metrics64.avgDeltaE.toFixed(3)}, min contrast=${metrics64.minContrast.toFixed(2)}</h2>` +
          `<div style="display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:6px;">${swatches}</div>` +
          `</section>`
      );
    }
  }
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Neecap Adaptive Color Sheets</title></head><body style="font-family:sans-serif;padding:16px;background:#f5f5f5;">${fixtureSections.join('')}</body></html>`;
  const fixturePath = path.resolve(process.cwd(), 'src/client/viz/color/__tests__/color-sheets.fixture.html');
  fs.writeFileSync(fixturePath, html, 'utf8');
  assert.ok(fs.existsSync(fixturePath) && deltaEOK('#FFFFFF', '#000000') > 0.9);
});
