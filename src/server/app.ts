/**
 * Shared Express application (API only).
 *
 * Used by both entry points:
 *  - `server.ts` (Node.js: Vite dev middleware / static dist + app.listen)
 *  - `worker/index.ts` (Cloudflare Worker: `httpServerHandler` + static assets binding)
 *
 * Keep this module free of Node-only entry-point imports (vite, static file serving).
 */
import express from 'express';
import type {
  BookletGenerateRequest,
  DataQueryConfig,
  DimensionKey,
  ListenBrainzSyncMode,
  ScrobbleSortColumn,
  ScrobbleSortDirection,
  ScrobbleHistoryQuery,
  ScrobbleMetadataPatch,
  ScrobblePageSize,
  TimePreset,
  WorkspaceConfig,
} from '../shared/types.ts';
import {
  generateBookletReportAsync,
  getBookletAvailablePeriodsAsync,
} from './domain/booklet/bookletService.ts';
import { store } from './persistence/store.ts';
import {
  computeDashboardSummaryAsync,
  computeDataStatusAsync,
  executeDataQueryAsync,
  getPaginatedScrobblesAsync,
} from './domain/dataEngine.ts';
import {
  executeContinuityFlowAsync,
  validateContinuityFlowRequest,
} from './domain/continuityFlowAdapter.ts';
import { generateSampleArchive } from './integrations/listenbrainz.ts';
import { runScrobbleSync } from './domain/scrobbleSyncService.ts';
import { getNeonStatus } from './persistence/neonSync.ts';
import { budgetedFetch } from './platform/budgetedFetch.ts';
import {
  artworkObjectKey,
  cacheArtwork,
  liveArtworkCacheDeps,
  readCachedArtwork,
} from './domain/artworkCache.ts';
import { isCloudflareWorkersRuntime } from './db/runtime.ts';
import { runInBackground } from './platform/background.ts';
import { registerAiRoutes } from './ai/routes.ts';

/**
 * Workers run sync/enrichment inside the request's own subrequest budget (Free plan: 50 per
 * invocation, part of it reserved for AI), so the in-request job is capped to a short slice.
 * Whatever is left continues with the GitHub Actions automation — cron lives there, not in the
 * Worker — and the job message says so. On Node.js (server.ts, scripts) nothing is capped.
 */
const WORKER_SYNC_MAX_PAGES = 2;
const WORKER_ENRICH_MAX_JOBS = 5;
const WORKER_ENRICH_BATCH_SIZE = 5;
const WORKER_ENRICH_MAX_DURATION_MS = 15_000;
const WORKER_SYNC_CONTINUATION_NOTE =
  'Remaining pages continue with the GitHub Actions scrobble-sync automation.';
const WORKER_ENRICH_CONTINUATION_NOTE =
  'Remaining jobs continue with the GitHub Actions metadata-enrichment automation.';

/** Upper bound for bulk scrobble mutations so one request stays inside Worker CPU limits. */
const MAX_BULK_SCROBBLE_IDS = 500;
const METADATA_FIELD_LIMITS: Record<keyof ScrobbleMetadataPatch, number> = {
  trackName: 300,
  artistName: 300,
  albumName: 300,
  mainGenre: 100,
  subGenre: 100,
};

function parseScrobbleIds(value: unknown): { ok: true; ids: string[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length === 0) {
    return { ok: false, error: 'Provide a non-empty "ids" array of scrobble ids.' };
  }
  if (value.length > MAX_BULK_SCROBBLE_IDS) {
    return {
      ok: false,
      error: `A maximum of ${MAX_BULK_SCROBBLE_IDS} scrobbles can be changed per request.`,
    };
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (typeof raw !== 'string') {
      return { ok: false, error: 'Every scrobble id must be a string.' };
    }
    const id = raw.trim();
    if (!id || id.length > 64) {
      return {
        ok: false,
        error: 'Every scrobble id must be a non-empty string of at most 64 characters.',
      };
    }
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return { ok: true, ids };
}

function parseMetadataPatch(
  raw: unknown
): { ok: true; patch: ScrobbleMetadataPatch } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Provide a "patch" object with metadata fields.' };
  }
  const record = raw as Record<string, unknown>;
  const patch: ScrobbleMetadataPatch = {};
  for (const key of Object.keys(METADATA_FIELD_LIMITS) as (keyof ScrobbleMetadataPatch)[]) {
    const value = record[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') {
      return { ok: false, error: `Field "${key}" must be a string.` };
    }
    const trimmed = value.trim();
    if (trimmed.length > METADATA_FIELD_LIMITS[key]) {
      return {
        ok: false,
        error: `Field "${key}" is too long (max ${METADATA_FIELD_LIMITS[key]} characters).`,
      };
    }
    if (trimmed.length === 0) continue;
    patch[key] = trimmed;
  }
  if (Object.keys(patch).length === 0) {
    return { ok: false, error: 'Provide at least one metadata field to update.' };
  }
  return { ok: true, patch };
}

export function createApp(): express.Express {
  const app = express();
  // Reject oversized bulk mutation bodies before JSON parsing keeps Worker CPU bounded.
  const maxBulkBodyBytes = 64 * 1024;
  app.use((req, res, next) => {
    if ((req.method === 'DELETE' || req.method === 'PATCH') && req.path === '/api/v1/scrobbles') {
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > maxBulkBodyBytes) {
        return res.status(413).json({
          error: `Request body is too large for a bulk scrobble change (max ${maxBulkBodyBytes / 1024} KB).`,
        });
      }
    }
    next();
  });
  app.use(express.json({ limit: '5mb' }));

  // Health check
  app.get('/api/v1/health', (_req, res) => {
    const db = store.getDbHealthStatus();
    res.json({
      ok: true,
      service: 'neecap-music',
      version: '2.0.0',
      persistenceMode: db.mode,
      databaseConnected: db.connected,
    });
  });

  app.get('/api/v1/neon-status', async (_req, res) => {
    await store.ensureInitialized();
    res.json(getNeonStatus());
  });

  // Dashboard summary. Read-only: it serves stored metadata/artwork only and never calls
  // metadata providers or changes enrichment state (all external metadata lookups flow through
  // the persistent enrichment_jobs queue).
  app.get('/api/v1/dashboard', async (req, res) => {
    await store.ensureInitialized();
    const preset = (req.query.preset as TimePreset) || '7d';
    const startDate = typeof req.query.startDate === 'string' ? req.query.startDate : undefined;
    const endDate = typeof req.query.endDate === 'string' ? req.query.endDate : undefined;
    const tz = typeof req.query.tz === 'string' ? req.query.tz : undefined;
    const summary = await computeDashboardSummaryAsync(preset, startDate, endDate, tz);
    res.json(summary);
  });

  // Paginated & Sortable Full Scrobble History
  app.get('/api/v1/scrobbles', async (req, res) => {
    await store.ensureInitialized();
    const rawPage = Number(req.query.page);
    const rawPageSizeStr = typeof req.query.pageSize === 'string' ? req.query.pageSize.trim().toLowerCase() : '';
    const rawPageSize = Number(req.query.pageSize);
    const allowedSizes = [10, 15, 30, 50] as const;
    const pageSize: ScrobblePageSize =
      rawPageSizeStr === 'all'
        ? 'all'
        : allowedSizes.includes(rawPageSize as 10 | 15 | 30 | 50)
        ? (rawPageSize as 10 | 15 | 30 | 50)
        : 10;
    const allowedCols: ScrobbleSortColumn[] = ['timestamp', 'track', 'artist', 'album', 'genre', 'metadata'];
    const sortBy = allowedCols.includes(req.query.sortBy as ScrobbleSortColumn)
      ? (req.query.sortBy as ScrobbleSortColumn)
      : 'timestamp';
    const sortDir: ScrobbleSortDirection = req.query.sortDir === 'asc' ? 'asc' : 'desc';

    const allowedPresets: TimePreset[] = ['1d', '3d', '5d', '7d', '14d', '30d', '12m', 'all', 'custom'];
    const allowedDimensions: DimensionKey[] = [
      'time_day',
      'time_hour',
      'time_week',
      'time_month',
      'time_year',
      'time_decade',
      'artist',
      'album',
      'track',
      'release_year',
      'release_decade',
      'genre_main',
      'genre_sub',
      'area',
      'source',
      'metadata_status',
    ];
    const presetRaw = typeof req.query.preset === 'string' ? req.query.preset : undefined;
    const timeScope = allowedPresets.includes(presetRaw as TimePreset)
      ? {
          preset: presetRaw as TimePreset,
          startDate: typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
          endDate: typeof req.query.endDate === 'string' ? req.query.endDate : undefined,
          timeZone: typeof req.query.tz === 'string' ? req.query.tz : undefined,
        }
      : undefined;
    const dimensionRaw = typeof req.query.dimension === 'string' ? req.query.dimension : undefined;
    const valueRaw = typeof req.query.value === 'string' ? req.query.value : undefined;
    const filter =
      allowedDimensions.includes(dimensionRaw as DimensionKey) && valueRaw !== undefined
        ? { dimension: dimensionRaw as DimensionKey, value: valueRaw }
        : undefined;

    const query: ScrobbleHistoryQuery = {
      page: Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1,
      pageSize,
      sortBy,
      sortDir,
      timeScope,
      filter,
    };
    res.json(await getPaginatedScrobblesAsync(query));
  });

  // Data Engine Query
  app.post('/api/v1/query', async (req, res) => {
    await store.ensureInitialized();
    const config = req.body as DataQueryConfig;
    if (!config || !config.dimension || !config.metric) {
      return res.status(400).json({ error: 'Invalid query configuration: dimension and metric are required.' });
    }
    const result = await executeDataQueryAsync(config);
    res.json(result);
  });

  // Continuity Flow (CON-CF-018) Normalized Source Adapter Endpoint
  app.post('/api/v1/continuity-flow', async (req, res) => {
    try {
      await store.ensureInitialized();
      const validated = validateContinuityFlowRequest(req.body);
      if (!validated.ok) {
        return res.status(400).json({ error: validated.error });
      }
      const dataset = await executeContinuityFlowAsync(validated.request);
      res.json(dataset);
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Continuity Flow query failed.',
      });
    }
  });

  // Data Status
  app.get('/api/v1/data-status', async (_req, res) => {
    await store.ensureInitialized();
    res.json(await computeDataStatusAsync());
  });

  // ListenBrainz Incremental & Paginated Sync (async job with ACID page + checkpoint persistence)
  app.post('/api/v1/scrobbles/sync', async (req, res) => {
    try {
      await store.ensureInitialized();
      const username =
        (typeof req.body?.username === 'string' ? req.body.username.trim() : '') ||
        store.getSettings().listenbrainzUsername;
      const mode = (req.body?.mode as ListenBrainzSyncMode) || 'smart';
      const requestedPageSize = typeof req.body?.pageSize === 'number' ? req.body.pageSize : 200;
      const pageSize = Math.min(Math.max(requestedPageSize, 50), 500);
      const maxPages =
        typeof req.body?.maxPages === 'number'
          ? Math.min(Math.max(req.body.maxPages, 1), 50)
          : mode === 'full_history'
          ? 40
          : mode === 'older_batch'
          ? 5
          : mode === 'new_only'
          ? 1
          : 3;

      if (!username) {
        return res.status(400).json({
          error: 'ListenBrainz username is required. Set it in Settings or pass it in the sync request.',
        });
      }

      await store.updateSettingsAsync({ listenbrainzUsername: username });
      const job = await store.createJobAsync(
        'listenbrainz_sync',
        `Starting ${mode.replace('_', ' ')} sync for ${username}...`
      );

      // The job runs in the background of this invocation. On Workers it shares the request's
      // subrequest budget, so it is capped to a short slice; the rest continues with the GitHub
      // Actions scrobble-sync automation. On Node.js the full requested range runs as before.
      const workers = isCloudflareWorkersRuntime();
      const sliceMaxPages = workers ? Math.min(maxPages, WORKER_SYNC_MAX_PAGES) : maxPages;

      // Sync only fetches Raw listens and advances checkpoints.
      // Normalization runs independently via /api/v1/scrobbles/reprocess or scripts/normalize-raw.ts.
      // Metadata enrichment is decoupled and runs via the persistent enrichment queue.
      let latest = { processed: 0, inserted: 0, duplicates: 0, errors: 0 };

      runInBackground(async () => {
        try {
          const result = await runScrobbleSync(store, {
            username,
            mode,
            pageSize,
            maxPages: sliceMaxPages,
            jobId: job.id,
            onPage: (p) => {
              latest = {
                processed: p.processed,
                inserted: p.inserted,
                duplicates: p.duplicates,
                errors: p.errors,
              };
            },
          });

          // On Workers a stopped or capped slice is honest about being partial: the job row is
          // closed (nothing would pick a 'queued' job up any more) and points at the automation.
          const partial = workers && (result.budgetStopped || sliceMaxPages < maxPages);
          await store.updateJobAsync(job.id, {
            status: 'completed',
            progress: 100,
            processedCount: result.totalProcessed,
            insertedCount: result.totalInserted,
            duplicateCount: result.totalDuplicates,
            errorCount: result.totalErrors,
            message: partial
              ? `[partial] ${result.message} ${WORKER_SYNC_CONTINUATION_NOTE}`
              : result.message,
            completedAt: result.completedAt,
          });
        } catch (err) {
          await store.updateJobAsync(job.id, {
            status: 'failed',
            progress: 100,
            processedCount: latest.processed,
            insertedCount: latest.inserted,
            duplicateCount: latest.duplicates,
            errorCount: latest.errors + 1,
            message: err instanceof Error ? err.message : 'ListenBrainz sync failed.',
            completedAt: new Date().toISOString(),
          });
        }
      });

      res.status(202).json({ job });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Database persistence is unavailable.',
      });
    }
  });

  // Independent Raw normalization reprocessing / error retry endpoint
  app.post('/api/v1/scrobbles/reprocess', async (req, res) => {
    try {
      const reprocessAll = Boolean(req.body?.reprocessAll);
      const limit = typeof req.body?.limit === 'number' ? req.body.limit : 500;
      const normalizationVersion =
        typeof req.body?.normalizationVersion === 'string' && req.body.normalizationVersion.trim()
          ? req.body.normalizationVersion.trim()
          : undefined;
      const result = await store.reprocessRawScrobblesAsync({
        reprocessAll,
        limit,
        normalizationVersion,
      });
      res.json({
        ok: true,
        ...result,
        dataStatus: await computeDataStatusAsync(),
      });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Failed to reprocess raw scrobbles.',
      });
    }
  });

  // Load sample archive (explicit user action for local exploration)
  app.post('/api/v1/scrobbles/sample', async (_req, res) => {
    try {
      const sampleRecords = generateSampleArchive();
      const result = await store.ingestScrobbleBatchAsync(sampleRecords, undefined, 'sample_archive');
      const now = new Date().toISOString();
      await store.updateSettingsAsync({ lastSyncAt: now });
      res.json({
        inserted: result.inserted,
        duplicates: result.duplicates,
        errors: result.errors,
        dataStatus: await computeDataStatusAsync(),
      });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Failed to ingest sample archive.',
      });
    }
  });

  // CSV / JSON manual scrobble import
  app.post('/api/v1/scrobbles/import', async (req, res) => {
    try {
      const { format, content } = req.body as { format?: 'csv' | 'json'; content?: string };
      if (!content || typeof content !== 'string') {
        return res.status(400).json({ error: 'Import content is required.' });
      }

      const parsedItems: Parameters<typeof store.ingestScrobbleBatch>[0] = [];
      let parseErrors = 0;

      if (format === 'json') {
        try {
          const arr = JSON.parse(content);
          if (!Array.isArray(arr)) {
            return res.status(400).json({ error: 'JSON import must be an array of scrobble objects.' });
          }
          for (const row of arr) {
            const artistName = String(row.artist || row.artist_name || '').trim();
            const trackName = String(row.track || row.track_name || '').trim();
            const albumName = row.album || row.release_name ? String(row.album || row.release_name).trim() : null;
            const tsRaw = row.listened_at || row.timestamp || row.date;
            const dt = typeof tsRaw === 'number' ? new Date(tsRaw * 1000) : new Date(String(tsRaw || ''));
            if (!artistName || !trackName || Number.isNaN(dt.getTime())) {
              parseErrors++;
              continue;
            }
            parsedItems.push({
              sourceId: 'json',
              sourceScrobbleId: row.id ? String(row.id) : null,
              rawPayload: row,
              artistName,
              trackName,
              albumName,
              listenedAtUtc: dt.toISOString(),
              originalTimestamp: String(tsRaw),
              metadataStatus: 'Pending',
            });
          }
        } catch {
          return res.status(400).json({ error: 'Malformed JSON payload.' });
        }
      } else {
        // CSV: expected header or columns: timestamp,artist,track,album
        const lines = content
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);

        const startIdx = lines[0]?.toLowerCase().includes('artist') ? 1 : 0;
        for (let i = startIdx; i < lines.length; i++) {
          const cols = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
          if (cols.length < 3) {
            parseErrors++;
            continue;
          }
          const [tsRaw, artistName, trackName, albumName] = cols;
          const dt = /^\d+$/.test(tsRaw) ? new Date(Number(tsRaw) * 1000) : new Date(tsRaw);
          if (!artistName || !trackName || Number.isNaN(dt.getTime())) {
            parseErrors++;
            continue;
          }
          parsedItems.push({
            sourceId: 'csv',
            sourceScrobbleId: null,
            rawPayload: { line: lines[i] },
            artistName,
            trackName,
            albumName: albumName || null,
            listenedAtUtc: dt.toISOString(),
            originalTimestamp: tsRaw,
            metadataStatus: 'Pending',
          });
        }
      }

      const result = await store.ingestScrobbleBatchAsync(
        parsedItems,
        undefined,
        format === 'json' ? 'json_import' : 'csv_import'
      );
      res.json({
        inserted: result.inserted,
        duplicates: result.duplicates,
        errors: result.errors + parseErrors,
        dataStatus: await computeDataStatusAsync(),
      });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Import persistence failed.',
      });
    }
  });

  // Metadata enrichment endpoint: shares the persistent enrichment_jobs queue and bounded worker
  // with the independent metadata-enrichment automation (no second enrichment implementation).
  app.post('/api/v1/scrobbles/enrich', async (_req, res) => {
    try {
      await store.ensureInitialized();
      if (!store.isEnrichmentQueueReady()) {
        return res.status(503).json({
          error:
            'Metadata enrichment requires an initialized Neon PostgreSQL connection with the persistent enrichment queue.',
        });
      }

      const job = await store.createJobAsync(
        'metadata_enrichment',
        'Seeding enrichment backlog and processing queued metadata & artwork jobs...'
      );

      // Workers: the run shares this invocation's subrequest budget, so it drains a bounded slice
      // (few jobs, short wall clock). The rest of the backlog continues with the GitHub Actions
      // metadata-enrichment automation. Node.js keeps the unbounded cycle as before.
      const workers = isCloudflareWorkersRuntime();

      runInBackground(async () => {
        let settled = false;
        try {
          const cycle = await store.runEnrichmentCycle({
            worker: {
              ...(workers
                ? {
                    maxJobs: WORKER_ENRICH_MAX_JOBS,
                    batchSize: WORKER_ENRICH_BATCH_SIZE,
                    maxDurationMs: WORKER_ENRICH_MAX_DURATION_MS,
                    leaseSeconds: 120,
                  }
                : {}),
              onProgress: (summary) => {
                if (settled) return;
                const applied = summary.completed + summary.unavailable;
                const errors = summary.deadLettered + summary.lostClaims;
                return store.updateJobAsync(job.id, {
                  progress: Math.min(95, summary.claimed * 3),
                  processedCount: summary.claimed,
                  insertedCount: applied,
                  errorCount: errors,
                  message: `Processing enrichment queue (${summary.claimed} claimed, ${applied} applied, ${summary.deadLettered} dead-lettered)...`,
                }).then(() => undefined);
              },
            },
          });

          if (!cycle) {
            await store.updateJobAsync(job.id, {
              status: 'failed',
              progress: 100,
              message: 'Persistent enrichment queue is unavailable.',
              completedAt: new Date().toISOString(),
            });
            return;
          }

          settled = true;
          const { seed, worker } = cycle;
          const applied = worker.completed + worker.unavailable;
          const errors =
            worker.deadLettered +
            worker.lostClaims +
            worker.errors.filter((e) => e.code === 'state_update_failed').length;
          const seedNote = seed
            ? ` Backlog scan seeded ${seed.jobsEnqueued} job(s) across ${seed.batchesScanned} batch(es) (${seed.stoppedReason}).`
            : '';

          const partial = workers && worker.stoppedReason !== 'drained';
          const summary =
            `Enrichment run finished: ${worker.completed} available, ${worker.unavailable} unavailable, ` +
            `${worker.retried} retried, ${worker.deadLettered} dead-lettered, ${worker.deferred} deferred ` +
            `(stopped: ${worker.stoppedReason}).${seedNote}`;
          await store.updateJobAsync(job.id, {
            status: 'completed',
            progress: 100,
            processedCount: worker.claimed,
            insertedCount: applied,
            errorCount: errors,
            message: partial ? `[partial] ${summary} ${WORKER_ENRICH_CONTINUATION_NOTE}` : summary,
            completedAt: new Date().toISOString(),
          });
        } catch (err) {
          await store.updateJobAsync(job.id, {
            status: 'failed',
            progress: 100,
            message: err instanceof Error ? err.message : 'Enrichment failed.',
            completedAt: new Date().toISOString(),
          });
        }
      });

      res.status(202).json({ job });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Enrichment initialization failed.',
      });
    }
  });

  // Bulk delete of selected normalized scrobbles. The permanent raw archive is not touched.
  app.delete('/api/v1/scrobbles', async (req, res) => {
    try {
      await store.ensureInitialized();
      const parsed = parseScrobbleIds(req.body?.ids);
      if (!parsed.ok) {
        return res.status(400).json({ error: parsed.error });
      }
      const result = await store.deleteScrobblesAsync(parsed.ids);
      res.json({ deleted: result.deleted, requested: parsed.ids.length });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Failed to delete the selected scrobbles.',
      });
    }
  });

  // Bulk metadata update for selected normalized scrobbles (one UPDATE statement per request).
  app.patch('/api/v1/scrobbles', async (req, res) => {
    try {
      await store.ensureInitialized();
      const parsedIds = parseScrobbleIds(req.body?.ids);
      if (!parsedIds.ok) {
        return res.status(400).json({ error: parsedIds.error });
      }
      const parsedPatch = parseMetadataPatch(req.body?.patch);
      if (!parsedPatch.ok) {
        return res.status(400).json({ error: parsedPatch.error });
      }
      const result = await store.updateScrobblesMetadataAsync(parsedIds.ids, parsedPatch.patch);
      res.json({ updated: result.updated, requested: parsedIds.ids.length });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Failed to update the selected scrobbles.',
      });
    }
  });

  // Jobs polling
  app.get('/api/v1/jobs', async (_req, res) => {
    await store.ensureInitialized();
    res.json({ jobs: store.getJobs() });
  });

  app.get('/api/v1/jobs/:jobId', async (req, res) => {
    await store.ensureInitialized();
    const job = store.getJob(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    res.json({ job });
  });

  // Settings
  app.get('/api/v1/settings', async (_req, res) => {
    await store.ensureInitialized();
    const settings = store.getSettings();
    const activeCheckpoint = settings.listenbrainzUsername
      ? store.getSyncCheckpoint(settings.listenbrainzUsername)
      : null;
    res.json({ settings, activeCheckpoint });
  });

  app.put('/api/v1/settings', async (req, res) => {
    try {
      const updated = await store.updateSettingsAsync(req.body ?? {});
      const activeCheckpoint = updated.listenbrainzUsername
        ? store.getSyncCheckpoint(updated.listenbrainzUsername)
        : null;
      res.json({ settings: updated, activeCheckpoint });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Failed to save settings.',
      });
    }
  });

  // Workspaces (Neon PostgreSQL relational + revision history + optimistic concurrency)
  app.get('/api/v1/workspaces', async (_req, res) => {
    await store.ensureInitialized();
    res.json({ workspaces: store.listWorkspaces() });
  });

  app.post('/api/v1/workspaces', async (req, res) => {
    try {
      const { id, name, canvas, blocks } = req.body as Partial<WorkspaceConfig>;
      const ws = await store.createWorkspaceAsync({
        id,
        name: name || 'Untitled Workspace',
        canvas,
        blocks,
      });
      res.status(201).json({ workspace: ws });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Failed to create workspace.',
      });
    }
  });

  app.get('/api/v1/workspaces/:id', async (req, res) => {
    await store.ensureInitialized();
    const ws = store.getWorkspace(req.params.id);
    if (!ws) return res.status(404).json({ error: 'Workspace not found' });
    res.json({ workspace: ws });
  });

  app.put('/api/v1/workspaces/:id', async (req, res) => {
    try {
      const { name, expectedVersion, canvas, blocks } = req.body as {
        name: string;
        expectedVersion: number;
        canvas: WorkspaceConfig['canvas'];
        blocks: WorkspaceConfig['blocks'];
      };
      const result = await store.saveWorkspaceAsync(req.params.id, {
        name,
        expectedVersion,
        canvas,
        blocks,
      });

      if (!result.ok) {
        if (result.reason === 'not_found') {
          return res.status(404).json({ error: 'Workspace not found' });
        }
        return res.status(409).json({
          error: `Version conflict: expected ${expectedVersion}, server is at ${result.currentVersion}.`,
          currentVersion: result.currentVersion,
        });
      }

      res.json({ workspace: result.workspace });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Failed to save workspace.',
      });
    }
  });

  app.delete('/api/v1/workspaces/:id', async (req, res) => {
    try {
      const deleted = await store.deleteWorkspaceAsync(req.params.id);
      if (!deleted) return res.status(404).json({ error: 'Workspace not found' });
      res.json({ ok: true });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Failed to delete workspace.',
      });
    }
  });

  // Booklet editorial report endpoints (on-demand generation, Asia/Makassar reporting authority)
  app.get('/api/v1/booklet/periods', async (_req, res) => {
    await store.ensureInitialized();
    res.json(await getBookletAvailablePeriodsAsync());
  });

  app.post('/api/v1/booklet/generate', async (req, res) => {
    try {
      await store.ensureInitialized();
      const body = (req.body || {}) as Partial<BookletGenerateRequest>;
      if (!body.reportType || typeof body.year !== 'number') {
        return res.status(400).json({ error: 'reportType and numeric year are required.' });
      }
      const report = await generateBookletReportAsync({
        reportType: body.reportType,
        year: body.year,
        week: typeof body.week === 'number' ? body.week : undefined,
        month: typeof body.month === 'number' ? body.month : undefined,
      });
      await store.saveBookletReportAsync(report).catch(() => {});
      res.json(report);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to generate Booklet report.',
      });
    }
  });

  // SSRF-safe artwork proxy for Booklet client-side PNG/PDF rendering without canvas CORS taint
  const ALLOWED_ARTWORK_HOSTS = new Set([
    'coverartarchive.org',
    'archive.org',
    'www.theaudiodb.com',
    'r2.theaudiodb.com',
  ]);

  app.get('/api/v1/booklet/image-proxy', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl) return res.status(400).json({ error: 'Missing url parameter' });

    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return res.status(400).json({ error: 'Invalid URL' });
    }

    if (parsed.protocol !== 'https:') {
      return res.status(400).json({ error: 'Only HTTPS URLs are permitted' });
    }

    const host = parsed.hostname.toLowerCase();
    const allowed =
      ALLOWED_ARTWORK_HOSTS.has(host) ||
      host.endsWith('.archive.org') ||
      host.endsWith('.coverartarchive.org');
    if (!allowed) {
      return res.status(403).json({ error: 'Artwork host not allowlisted' });
    }

    // Read path first: registry lookup, then R2. Any cache error falls through to the provider.
    const cacheDeps = liveArtworkCacheDeps();
    const cacheKey = artworkObjectKey(parsed.toString());
    if (cacheDeps) {
      try {
        const cached = await readCachedArtwork(cacheKey, cacheDeps);
        if (cached) {
          res.setHeader('Content-Type', cached.contentType);
          res.setHeader('Cache-Control', 'public, max-age=86400');
          res.setHeader('X-Artwork-Cache', 'HIT');
          return res.send(Buffer.from(cached.bytes));
        }
      } catch {
        // Best-effort cache: serve from the provider instead.
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const upstream = await budgetedFetch(parsed.toString(), {
        signal: controller.signal,
        redirect: 'follow',
        headers: { 'User-Agent': 'NeecapMusic/2.0 (Booklet Export)' },
      });
      if (!upstream.ok) {
        return res.status(502).json({ error: `Upstream returned ${upstream.status}` });
      }
      const finalHost = new URL(upstream.url).hostname.toLowerCase();
      const finalAllowed =
        ALLOWED_ARTWORK_HOSTS.has(finalHost) ||
        finalHost.endsWith('.archive.org') ||
        finalHost.endsWith('.coverartarchive.org');
      if (!finalAllowed) {
        return res.status(403).json({ error: 'Redirect target not allowlisted' });
      }

      const contentType = upstream.headers.get('content-type') || 'image/jpeg';
      if (!contentType.startsWith('image/')) {
        return res.status(415).json({ error: 'Upstream response is not an image' });
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (buf.byteLength > 2 * 1024 * 1024) {
        return res.status(413).json({ error: 'Artwork exceeds 2MB limit' });
      }

      // Write path: only validated artwork is stored, and only when the budget allows it.
      if (cacheDeps) {
        try {
          await cacheArtwork(cacheKey, new Uint8Array(buf), contentType, cacheDeps);
        } catch {
          // Best-effort: the response below does not depend on the cache write.
        }
      }

      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader('X-Artwork-Cache', cacheDeps ? 'MISS' : 'BYPASS');
      res.send(buf);
    } catch {
      res.status(502).json({ error: 'Failed to fetch artwork' });
    } finally {
      clearTimeout(timer);
    }
  });

  // AI module routes (provider status, bounded tasks, async queue jobs, usage, manual-approval candidates)
  registerAiRoutes(app, store, parseMetadataPatch);

  // API 404 JSON catch-all
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  return app;
}
