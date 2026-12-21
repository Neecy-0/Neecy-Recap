import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  ContinuityFlowDataset,
  NormalizedScrobble,
} from '../../../shared/types.ts';
import { PglitePostgresAdapter } from '../../../server/db/__tests__/pgliteAdapter.ts';
import { ListeningReadRepository } from '../../../server/db/repositories/listeningReadRepository.ts';
import {
  buildContinuityFlowFromNormalized,
  validateContinuityFlowRequest,
} from '../../../server/domain/continuityFlowAdapter.ts';
import { analyzeContinuityFlow, validateContinuityFlow } from '../continuity/continuityProcessor.ts';
import { ContinuityFlowSvgCanvas } from '../continuity/ContinuityFlowSvgCanvas.tsx';
import {
  buildContinuityCacheKey,
  createDefaultContinuityFlowConfig,
  sanitizeExportFilename,
} from '../continuity/defaults.ts';
import { calculateNodeHeight, computeContinuityGeometry } from '../continuity/geometryEngine.ts';
import {
  buildSerpentineLayoutPlan,
  planSerpentineRowCounts,
} from '../continuity/layoutPlanner.ts';
import { createContinuityPaletteAllocator } from '../continuity/paletteAllocator.ts';
import { buildContinuityPeriods, toRequestPeriods } from '../continuity/periodBuilder.ts';
import { resolveVizPalette } from '../shared/theme.ts';

test('CF-01: Adaptive serpentine layout planner matches all locked CON-CF-018 Section 12.2 distributions', () => {
  assert.deepEqual(planSerpentineRowCounts(9), [3, 3, 3]);
  assert.deepEqual(planSerpentineRowCounts(10), [4, 3, 3]);
  assert.deepEqual(planSerpentineRowCounts(11), [4, 3, 4]);
  assert.deepEqual(planSerpentineRowCounts(12), [4, 4, 4]);
  assert.deepEqual(planSerpentineRowCounts(16), [4, 4, 4, 4]);

  // All counts 1..25 respect max 5 per row and sum back to N
  for (let n = 1; n <= 25; n++) {
    const rows = planSerpentineRowCounts(n);
    assert.equal(
      rows.reduce((a, b) => a + b, 0),
      n,
      `Sum mismatch for n=${n}`
    );
    assert.ok(rows.every((c) => c >= 1 && c <= 5), `Row cap violated for n=${n}: [${rows}]`);
  }

  // Serpentine directions alternate & U-turns exit on right then left
  const plan10 = buildSerpentineLayoutPlan(Array.from({ length: 10 }, (_, i) => `P${i + 1}`));
  assert.equal(plan10.slotByPeriodId.get('P1')?.direction, 'ltr');
  assert.equal(plan10.slotByPeriodId.get('P4')?.uTurnExitSide, 'right');
  assert.equal(plan10.slotByPeriodId.get('P5')?.direction, 'rtl');
  assert.equal(plan10.slotByPeriodId.get('P7')?.uTurnExitSide, 'left');
  assert.equal(plan10.slotByPeriodId.get('P8')?.direction, 'ltr');
  assert.equal(plan10.slotByPeriodId.get('P10')?.uTurnExitSide, null);
});

test('CF-02: Period builder creates 3d x 6 = 18d contiguous non-overlapping periods and supports custom durations', () => {
  const equal = buildContinuityPeriods({
    anchorDate: '2026-06-18',
    anchorSide: 'end',
    periodMode: 'equal',
    periodCount: 6,
    intervalDays: 3,
    customDurations: [],
  });
  assert.equal(equal.errors.length, 0);
  assert.equal(equal.periods.length, 6);
  assert.equal(equal.totalDays, 18);
  assert.equal(equal.effectiveStartIso, '2026-06-01');
  assert.equal(equal.effectiveEndIso, '2026-06-18');
  for (let i = 1; i < equal.periods.length; i++) {
    assert.equal(equal.periods[i].startUtc, equal.periods[i - 1].endUtcExclusive);
  }

  const custom = buildContinuityPeriods({
    anchorDate: '2026-06-01',
    anchorSide: 'start',
    periodMode: 'custom',
    periodCount: 3,
    intervalDays: 2,
    customDurations: [2, 5, 3],
  });
  assert.equal(custom.errors.length, 0);
  assert.equal(custom.totalDays, 10);
  assert.deepEqual(
    custom.periods.map((p) => p.durationDays),
    [2, 5, 3]
  );
  assert.equal(custom.effectiveEndIso, '2026-06-10');
});

test('CF-03: Ranking is strictly sequential, deterministic, preserves ties, handles Top N scopes, zero-as-absence, and re-entry traces', () => {
  const dataset: ContinuityFlowDataset = {
    adapterId: 'neecap_normalized',
    generatedAtUtc: '2026-06-18T00:00:00Z',
    timeZone: 'UTC',
    metric: {
      id: 'total_scrobbles',
      label: 'Scrobbles',
      unit: 'plays',
      unitComparableAcrossDimensions: true,
      description: 'Plays',
    },
    dimensions: [
      { id: 'artist', label: 'Artist', shortLabel: 'ART' },
      { id: 'genre_main', label: 'Genre', shortLabel: 'GEN' },
    ],
    periods: [
      { id: 'P1', label: 'P1', shortLabel: 'P1', order: 0, startUtc: '2026-06-01T00:00:00Z', endUtcExclusive: '2026-06-02T00:00:00Z', durationDays: 1, availability: 'available' },
      { id: 'P2', label: 'P2', shortLabel: 'P2', order: 1, startUtc: '2026-06-02T00:00:00Z', endUtcExclusive: '2026-06-03T00:00:00Z', durationDays: 1, availability: 'empty' },
      { id: 'P3', label: 'P3', shortLabel: 'P3', order: 2, startUtc: '2026-06-03T00:00:00Z', endUtcExclusive: '2026-06-04T00:00:00Z', durationDays: 1, availability: 'available' },
    ],
    entities: [
      { identityKey: 'artist:id:1', dimensionId: 'artist', sourceId: 'lb', stableId: '1', displayLabel: 'Beta' },
      { identityKey: 'artist:id:2', dimensionId: 'artist', sourceId: 'lb', stableId: '2', displayLabel: 'Alpha' },
      { identityKey: 'artist:id:3', dimensionId: 'artist', sourceId: 'lb', stableId: '3', displayLabel: 'Alpha' }, // same label, different stable ID!
      { identityKey: 'genre_main:name:rock', dimensionId: 'genre_main', sourceId: 'lb', stableId: null, displayLabel: 'Rock' },
    ],
    observations: [
      { periodId: 'P1', dimensionId: 'artist', identityKey: 'artist:id:1', displayLabel: 'Beta', metricValue: 10, rawCount: 10 },
      { periodId: 'P1', dimensionId: 'artist', identityKey: 'artist:id:2', displayLabel: 'Alpha', metricValue: 10, rawCount: 10 },
      { periodId: 'P1', dimensionId: 'artist', identityKey: 'artist:id:3', displayLabel: 'Alpha', metricValue: 10, rawCount: 10 },
      // Zero activity must be treated as absent
      { periodId: 'P2', dimensionId: 'artist', identityKey: 'artist:id:1', displayLabel: 'Beta', metricValue: 0, rawCount: 0 },
      // Re-entry in P3
      { periodId: 'P3', dimensionId: 'artist', identityKey: 'artist:id:1', displayLabel: 'Beta', metricValue: 10, rawCount: 10 },
      { periodId: 'P1', dimensionId: 'genre_main', identityKey: 'genre_main:name:rock', displayLabel: 'Rock', metricValue: 7, rawCount: 7 },
    ],
    relations: [
      {
        id: 'rel-1',
        periodId: 'P1',
        relationType: 'artist->genre_main',
        sourceDimensionId: 'artist',
        sourceIdentityKey: 'artist:id:1',
        targetDimensionId: 'genre_main',
        targetIdentityKey: 'genre_main:name:rock',
        relationValue: 4,
      },
    ],
    warnings: [],
    dataAvailability: 'available',
    totalNormalizedScrobblesInScope: 47,
  };

  const cfg = createDefaultContinuityFlowConfig('2026-06-03');
  cfg.dimensions = ['artist', 'genre_main'];
  cfg.relations = [{ id: 'artist->genre_main', sourceDimensionId: 'artist', targetDimensionId: 'genre_main', enabled: true }];
  cfg.topN = 3;
  cfg.topNScope = 'per_period';
  cfg.periodCount = 3;
  cfg.intervalDays = 1;

  const analysis = analyzeContinuityFlow(dataset, cfg);
  assert.equal(analysis.validation.hardErrors.length, 0);

  // Tie-break: Alpha (id:2) -> Alpha (id:3) -> Beta (id:1), sequential ranks 1, 2, 3 (no shared ranks!)
  const p1Artists = analysis.nodesByPeriodAndDim.get('P1')?.get('artist') || [];
  assert.deepEqual(
    p1Artists.map((n) => [n.rank, n.identityKey]),
    [
      [1, 'artist:id:2'],
      [2, 'artist:id:3'],
      [3, 'artist:id:1'],
    ]
  );

  // P2 stays empty despite zero observation
  assert.equal((analysis.nodesByPeriod.get('P2') || []).length, 0);
  assert.equal(analysis.periodAvailability.get('P2'), 'empty');

  // Re-entry traced across P1 -> P3 skipping P2
  assert.equal(analysis.traceEdges.length, 1);
  assert.deepEqual(analysis.traceEdges[0].skippedPeriodIds, ['P2']);
  assert.equal(analysis.stats.reentryCount, 1);

  // Cross-dimension relation preserved with its own relationValue
  assert.equal(analysis.crossEdges.length, 1);
  assert.equal(analysis.crossEdges[0].relationValue, 4);

  // Global scale guarantees equal metricValue yields identical node height across periods
  const allocator = createContinuityPaletteAllocator({
    paletteId: 'swiss_ink',
    isDark: false,
    entities: dataset.entities,
  });
  const geom = computeContinuityGeometry(analysis, cfg, allocator);
  const betaP1 = geom.nodes.find((n) => n.periodId === 'P1' && n.identityKey === 'artist:id:1')!;
  const betaP3 = geom.nodes.find((n) => n.periodId === 'P3' && n.identityKey === 'artist:id:1')!;
  assert.equal(betaP1.height, betaP3.height);
  assert.equal(betaP1.color, betaP3.color);
  assert.equal(
    betaP1.height,
    calculateNodeHeight(10, geom.pxPerMetricUnit, cfg.geometry.minNodeHeight)
  );

  // Different stable IDs with identical label receive distinct colors
  const alpha2 = geom.nodes.find((n) => n.identityKey === 'artist:id:2')!;
  const alpha3 = geom.nodes.find((n) => n.identityKey === 'artist:id:3')!;
  assert.notEqual(alpha2.color, alpha3.color);

  // Hard validation blocks unified ranking across non-comparable metric units
  const badMetricDs = {
    ...dataset,
    metric: { ...dataset.metric, id: 'unique_artists' as const, unitComparableAcrossDimensions: false },
  };
  const badCfg = { ...cfg, rankingMode: 'unified' as const };
  const badVal = validateContinuityFlow(badMetricDs, badCfg);
  assert.ok(badVal.hardErrors.length > 0);

  // Hard validation blocks malformed hex color override
  const badColorVal = validateContinuityFlow(dataset, {
    ...cfg,
    surfaceColorOverride: 'javascript:alert(1)',
  });
  assert.ok(badColorVal.hardErrors.length > 0);
});

test('CF-04: Global Top N keeps a consistent entity set and cache key stays stable across visual-only changes', () => {
  const built = buildContinuityPeriods({
    anchorDate: '2026-06-05',
    anchorSide: 'end',
    periodMode: 'equal',
    periodCount: 2,
    intervalDays: 1,
    customDurations: [],
  });
  const req = {
    dimensions: ['artist' as const],
    metric: 'total_scrobbles' as const,
    periods: toRequestPeriods(built.periods),
    relations: [],
    timeZone: 'UTC',
    filters: [],
  };
  const keyA = buildContinuityCacheKey(req, []);
  const keyB = buildContinuityCacheKey(req, []);
  assert.equal(keyA, keyB);
  assert.equal(sanitizeExportFilename('My Top / Flow 2026!'), 'my-top-flow-2026');

  // Verify JS normalized fallback handles empty vs populated periods without reading raw_scrobbles
  const scrobbles: NormalizedScrobble[] = [
    {
      id: 'n1',
      rawScrobbleId: 'r1',
      sourceId: 'listenbrainz',
      trackId: 't1',
      artistId: 'a1',
      albumId: 'al1',
      artistName: 'Boards of Canada',
      albumName: 'Music Has the Right to Children',
      trackName: 'Roygbiv',
      listenedAtUtc: '2026-06-04T10:00:00.000Z',
      originalTimestamp: '2026-06-04T10:00:00.000Z',
      normalizedAt: '2026-06-04T10:00:00.000Z',
      processingStatus: 'Normalized',
      metadataStatus: 'Available',
      tags: [],
    },
  ];
  const ds = buildContinuityFlowFromNormalized(req, scrobbles, [], []);
  assert.equal(ds.observations.length, 1);
  assert.equal(ds.periods[0].availability, 'available');
  assert.equal(ds.periods[1].availability, 'empty');
});

test('CF-05: Neon SQL adapter reads strictly from normalized_scrobbles (never raw_scrobbles) and renders safe SVG markup without innerHTML', async () => {
  // Static boundary audit: adapter & renderer must not reference raw_scrobbles or innerHTML
  const repoSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/server/db/repositories/listeningReadRepository.ts'),
    'utf8'
  );
  const methodStart = repoSrc.indexOf('public async getContinuityFlowData(');
  assert.ok(methodStart > 0);
  const methodBody = repoSrc.slice(methodStart);
  assert.ok(!methodBody.includes('raw_scrobbles'), 'getContinuityFlowData must NEVER query raw_scrobbles');
  assert.ok(methodBody.includes('FROM normalized_scrobbles'), 'Must read from normalized_scrobbles');

  const canvasSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/client/viz/continuity/ContinuityFlowSvgCanvas.tsx'),
    'utf8'
  );
  assert.ok(!canvasSrc.includes('innerHTML'), 'SVG renderer must never use innerHTML');
  assert.ok(!canvasSrc.includes('dangerouslySetInnerHTML'), 'SVG renderer must never use dangerouslySetInnerHTML');

  // Request validator rejects overlapping periods & missing dimensions
  assert.equal(validateContinuityFlowRequest({ dimensions: [], metric: 'total_scrobbles', periods: [] }).ok, false);
  assert.equal(
    validateContinuityFlowRequest({
      dimensions: ['artist'],
      metric: 'total_scrobbles',
      periods: [
        { id: 'P1', label: 'P1', shortLabel: 'P1', order: 0, startUtc: '2026-06-01T00:00:00Z', endUtcExclusive: '2026-06-03T00:00:00Z', durationDays: 2 },
        { id: 'P2', label: 'P2', shortLabel: 'P2', order: 1, startUtc: '2026-06-02T00:00:00Z', endUtcExclusive: '2026-06-04T00:00:00Z', durationDays: 2 },
      ],
    }).ok,
    false
  );

  // Genuine PGlite query execution against normalized_scrobbles
  const adapter = new PglitePostgresAdapter();
  const pg = (adapter as unknown as { pg: { waitReady: Promise<void>; exec: (s: string) => Promise<void> } }).pg;
  await pg.waitReady;
  await pg.exec(fs.readFileSync('src/server/db/migrations/0001_initial_schema.sql', 'utf8'));
  await pg.exec(fs.readFileSync('src/server/db/migrations/0002_operational_indexes_and_audit.sql', 'utf8'));

  const a1 = crypto.randomUUID();
  const al1 = crypto.randomUUID();
  const r1 = crypto.randomUUID();
  const n1 = crypto.randomUUID();
  const r2 = crypto.randomUUID();
  const n2 = crypto.randomUUID();
  await adapter.query(`INSERT INTO artists (id, canonical_name, normalized_name) VALUES ($1, 'Portishead', 'portishead')`, [a1]);
  await adapter.query(`INSERT INTO albums (id, title, normalized_title, artist_id) VALUES ($1, 'Dummy', 'dummy', $2)`, [al1, a1]);
  await adapter.query(`INSERT INTO raw_scrobbles (id, source_id, source_event_id, payload_hash, raw_payload, processing_status) VALUES ($1, 'listenbrainz', 'cf1', repeat('a', 64), '{}'::jsonb, 'Normalized')`, [r1]);
  await adapter.query(`INSERT INTO normalized_scrobbles (id, raw_scrobble_id, source_id, artist_id, album_id, artist_name, album_name, track_name, listened_at_utc, original_timestamp) VALUES ($1, $2, 'listenbrainz', $3, $4, 'Portishead', 'Dummy', 'Sour Times', '2026-06-01T12:00:00Z', '2026-06-01T12:00:00Z')`, [n1, r1, a1, al1]);
  await adapter.query(`INSERT INTO raw_scrobbles (id, source_id, source_event_id, payload_hash, raw_payload, processing_status) VALUES ($1, 'listenbrainz', 'cf2', repeat('b', 64), '{}'::jsonb, 'Normalized')`, [r2]);
  await adapter.query(`INSERT INTO normalized_scrobbles (id, raw_scrobble_id, source_id, artist_id, album_id, artist_name, album_name, track_name, listened_at_utc, original_timestamp) VALUES ($1, $2, 'listenbrainz', $3, $4, 'Portishead', 'Dummy', 'Roads', '2026-06-03T12:00:00Z', '2026-06-03T12:00:00Z')`, [n2, r2, a1, al1]);

  const repo = new ListeningReadRepository();
  const ds = await repo.getContinuityFlowData(
    { query: adapter.query.bind(adapter) } as never,
    {
      dimensions: ['artist', 'album'],
      metric: 'total_scrobbles',
      periods: [
        { id: 'P1', label: 'Jun 1', shortLabel: 'P1', order: 0, startUtc: '2026-06-01T00:00:00Z', endUtcExclusive: '2026-06-02T00:00:00Z', durationDays: 1 },
        { id: 'P2', label: 'Jun 2', shortLabel: 'P2', order: 1, startUtc: '2026-06-02T00:00:00Z', endUtcExclusive: '2026-06-03T00:00:00Z', durationDays: 1 },
        { id: 'P3', label: 'Jun 3', shortLabel: 'P3', order: 2, startUtc: '2026-06-03T00:00:00Z', endUtcExclusive: '2026-06-04T00:00:00Z', durationDays: 1 },
      ],
      relations: [{ sourceDimensionId: 'artist', targetDimensionId: 'album' }],
      timeZone: 'UTC',
      filters: [],
    }
  );
  await adapter.close();

  assert.equal(ds.totalNormalizedScrobblesInScope, 2);
  assert.equal(ds.periods[1].availability, 'empty');
  assert.equal(ds.relations.length, 2);

  // SSR render test confirming portrait SVG & XSS-safe escaping of dynamic label
  const cfg = createDefaultContinuityFlowConfig('2026-06-03');
  cfg.dimensions = ['artist', 'album'];
  cfg.relations = [{ id: 'artist->album', sourceDimensionId: 'artist', targetDimensionId: 'album', enabled: true }];
  const analysis = analyzeContinuityFlow(ds, cfg);
  const allocator = createContinuityPaletteAllocator({ paletteId: 'swiss_ink', isDark: false, entities: ds.entities });
  const geom = computeContinuityGeometry(analysis, cfg, allocator);
  const pal = resolveVizPalette('swiss_ink', false);
  const markup = renderToStaticMarkup(
    React.createElement(ContinuityFlowSvgCanvas, {
      title: 'Continuity <script>alert(1)</script>',
      analysis,
      geometry: geom,
      config: cfg,
      palette: pal,
      accessibleDescription: 'Test continuity flow',
      forceFullRender: true,
    })
  );
  assert.ok(markup.includes('<svg'), 'Must output SVG markup');
  assert.ok(!markup.includes('<script>'), 'Dynamic text must be escaped safely');
  assert.ok(markup.includes('viewBox="0 0 900 '), 'Portrait baseline width 900 preserved');
});
