import type { ListenBrainzSyncMode, SyncCheckpoint, SyncJob } from '../../shared/types.ts';
import {
  fetchListenBrainzListens,
  type ListenBrainzPageResult,
} from '../integrations/listenbrainz.ts';
import type { RawBatchCheckpointAdvance } from '../db/services/rawIngestionService.ts';
import type { BatchIngestItem } from '../persistence/neonPersistenceGateway.ts';

/**
 * Minimal persistence surface needed by the scrobble sync pipeline.
 * Implemented by PersistenceStore; kept structural so the sync pipeline has no
 * dependency on enrichment or on the HTTP layer.
 */
export interface ScrobbleSyncStore {
  getSyncCheckpoint(username: string): SyncCheckpoint;
  updateSyncCheckpoint(username: string, patch: Partial<SyncCheckpoint>): SyncCheckpoint;
  ingestScrobbleBatchAsync(
    items: BatchIngestItem[],
    checkpointAdvance?: RawBatchCheckpointAdvance,
    batchType?: string
  ): Promise<{ inserted: number; duplicates: number; errors: number }>;
  updateJobAsync(jobId: string, patch: Partial<SyncJob>): Promise<SyncJob | null>;
  updateSettingsAsync(patch: { lastSyncAt?: string | null }): Promise<unknown>;
}

export interface ScrobbleSyncOptions {
  username: string;
  mode?: ListenBrainzSyncMode;
  pageSize?: number;
  maxPages?: number;
  /** Forward incremental pages are strictly newer listens (> newestTs); default 10. */
  maxForwardPages?: number;
  jobId?: string | null;
  /** Notified after each ingested page; may be used for structured progress logging. */
  onPage?: (progress: ScrobbleSyncProgress) => Promise<void> | void;
  /** Injectable for tests; defaults to the real ListenBrainz client. */
  fetchListens?: (
    username: string,
    options: { count?: number; maxTs?: number; minTs?: number }
  ) => Promise<ListenBrainzPageResult>;
  /** Injectable for tests; overrides the inter-page pacing delay. */
  pace?: (page: ListenBrainzPageResult) => Promise<void>;
}

export interface ScrobbleSyncProgress {
  phase: 'forward' | 'backward';
  page: number;
  processed: number;
  inserted: number;
  duplicates: number;
  errors: number;
}

export interface ScrobbleSyncResult {
  username: string;
  mode: ListenBrainzSyncMode;
  totalProcessed: number;
  totalInserted: number;
  totalDuplicates: number;
  totalErrors: number;
  forwardPages: number;
  backwardPages: number;
  historyExhausted: boolean;
  message: string;
  completedAt: string;
}

function defaultPace(page: ListenBrainzPageResult): Promise<void> {
  const { rateLimitRemaining, rateLimitResetIn } = page;
  if (rateLimitRemaining !== null && rateLimitRemaining <= 1 && rateLimitResetIn !== null && rateLimitResetIn > 0) {
    return new Promise((r) => setTimeout(r, Math.min(8000, (rateLimitResetIn + 1) * 1000)));
  }
  return new Promise((r) => setTimeout(r, 250));
}

/**
 * ListenBrainz scrobble sync: fetch -> Raw ingest -> Normalize -> checkpoint advance.
 *
 * This pipeline intentionally performs NO metadata enrichment. Metadata enrichment runs
 * independently through the persistent enrichment_jobs queue (metadata-enrichment worker)
 * or the explicit /api/v1/scrobbles/enrich endpoint, which share the same queue/worker code.
 */
export async function runScrobbleSync(
  store: ScrobbleSyncStore,
  options: ScrobbleSyncOptions
): Promise<ScrobbleSyncResult> {
  const username = options.username.trim();
  if (!username) {
    throw new Error('ListenBrainz username is required.');
  }
  const mode: ListenBrainzSyncMode = options.mode ?? 'smart';
  const requestedPageSize = typeof options.pageSize === 'number' ? options.pageSize : 200;
  const pageSize = Math.min(Math.max(requestedPageSize, 50), 500);
  const maxPages =
    typeof options.maxPages === 'number'
      ? Math.min(Math.max(options.maxPages, 1), 50)
      : mode === 'full_history'
      ? 40
      : mode === 'older_batch'
      ? 5
      : mode === 'new_only'
      ? 1
      : 3;
  const maxForwardPages = Math.min(Math.max(options.maxForwardPages ?? 10, 1), 50);
  const jobId = options.jobId ?? null;
  const fetchListens = options.fetchListens ?? fetchListenBrainzListens;
  const pace = options.pace ?? defaultPace;

  let totalProcessed = 0;
  let totalInserted = 0;
  let totalDuplicates = 0;
  let totalErrors = 0;
  let forwardPages = 0;
  let backwardPages = 0;

  let checkpoint = store.getSyncCheckpoint(username);

  // 1. Forward incremental pass: fetch strictly newer listens (> newestTs)
  if (checkpoint.newestTs !== null && mode !== 'older_batch') {
    const minTs = checkpoint.newestTs;
    let forwardMaxTs: number | undefined = undefined;

    while (forwardPages < maxForwardPages) {
      forwardPages++;
      if (forwardMaxTs !== undefined && forwardMaxTs <= minTs) break;

      const page = await fetchListens(username, {
        count: 500,
        minTs,
        maxTs: forwardMaxTs,
      });

      if (page.rawCount === 0) break;

      const updatedNewest =
        page.newestTs !== null
          ? Math.max(checkpoint.newestTs ?? 0, page.newestTs)
          : checkpoint.newestTs;

      const resBatch = await store.ingestScrobbleBatchAsync(
        page.listens,
        {
          provider: 'listenbrainz',
          accountKey: username,
          newestTs: updatedNewest,
        },
        'listenbrainz_forward_sync'
      );

      totalProcessed += page.listens.length;
      totalInserted += resBatch.inserted;
      totalDuplicates += resBatch.duplicates;
      totalErrors += resBatch.errors;
      checkpoint = store.getSyncCheckpoint(username);

      if (jobId) {
        await store.updateJobAsync(jobId, {
          progress: 15,
          processedCount: totalProcessed,
          insertedCount: totalInserted,
          duplicateCount: totalDuplicates,
          errorCount: totalErrors,
          message: `Checking new listens... (${totalInserted} new)`,
        });
      }
      await options.onPage?.({
        phase: 'forward',
        page: forwardPages,
        processed: totalProcessed,
        inserted: totalInserted,
        duplicates: totalDuplicates,
        errors: totalErrors,
      });

      if (page.rawCount < 500 || page.oldestTs === null || page.oldestTs <= minTs) {
        break;
      }
      forwardMaxTs = page.oldestTs;
      await pace(page);
    }
  }

  // 2. Initial fetch OR backward pagination pass (< oldestTs)
  const shouldPaginateBackward =
    checkpoint.newestTs === null ||
    ((mode === 'smart' || mode === 'older_batch' || mode === 'full_history') &&
      !checkpoint.historyExhausted);

  if (shouldPaginateBackward) {
    let cursorMaxTs: number | undefined = checkpoint.oldestTs ?? undefined;

    while (backwardPages < maxPages) {
      backwardPages++;
      const page = await fetchListens(username, {
        count: pageSize,
        maxTs: cursorMaxTs,
      });

      if (page.rawCount === 0) {
        checkpoint = store.updateSyncCheckpoint(username, { historyExhausted: true });
        break;
      }

      const nextNewest =
        checkpoint.newestTs === null
          ? page.newestTs
          : page.newestTs !== null
          ? Math.max(checkpoint.newestTs, page.newestTs)
          : checkpoint.newestTs;

      const nextOldest =
        checkpoint.oldestTs === null
          ? page.oldestTs
          : page.oldestTs !== null
          ? Math.min(checkpoint.oldestTs, page.oldestTs)
          : checkpoint.oldestTs;

      const reachedEnd = page.rawCount < pageSize || page.oldestTs === null;

      const resBatch = await store.ingestScrobbleBatchAsync(
        page.listens,
        {
          provider: 'listenbrainz',
          accountKey: username,
          newestTs: nextNewest,
          oldestTs: nextOldest,
          historyExhausted: reachedEnd,
        },
        'listenbrainz_backward_sync'
      );

      totalProcessed += page.listens.length;
      totalInserted += resBatch.inserted;
      totalDuplicates += resBatch.duplicates;
      totalErrors += resBatch.errors;
      checkpoint = store.getSyncCheckpoint(username);

      const progressPct = reachedEnd
        ? 95
        : Math.min(95, Math.round(15 + (backwardPages / maxPages) * 80));

      if (jobId) {
        await store.updateJobAsync(jobId, {
          progress: progressPct,
          processedCount: totalProcessed,
          insertedCount: totalInserted,
          duplicateCount: totalDuplicates,
          errorCount: totalErrors,
          message: `Page ${backwardPages}/${maxPages}: ${totalInserted} new scrobbles ingested...`,
        });
      }
      await options.onPage?.({
        phase: 'backward',
        page: backwardPages,
        processed: totalProcessed,
        inserted: totalInserted,
        duplicates: totalDuplicates,
        errors: totalErrors,
      });

      if (reachedEnd || page.oldestTs === null || (cursorMaxTs !== undefined && page.oldestTs >= cursorMaxTs)) {
        break;
      }

      cursorMaxTs = page.oldestTs;
      await pace(page);
    }
  }

  const completedAt = new Date().toISOString();
  await store.updateSettingsAsync({ lastSyncAt: completedAt });

  const historyNote = checkpoint.historyExhausted
    ? 'History complete.'
    : 'More older history available.';
  const message =
    totalProcessed === 0
      ? `Up to date for ${username} (0 new listens). ${historyNote}`
      : `Synced ${totalProcessed} listens (${totalInserted} new, ${totalDuplicates} duplicates skipped). ${historyNote}`;

  return {
    username,
    mode,
    totalProcessed,
    totalInserted,
    totalDuplicates,
    totalErrors,
    forwardPages,
    backwardPages,
    historyExhausted: Boolean(checkpoint.historyExhausted),
    message,
    completedAt,
  };
}
