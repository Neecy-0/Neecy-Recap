import type { DatabaseConnection } from '../connection.ts';
import { TransactionManager } from '../transaction.ts';
import type { DbQueryable, RawScrobbleRow, UnmatchedRawBreakdown } from '../types.ts';
import {
  extractNormalizationFields,
  NormalizationService,
  type NormalizationOverrideHint,
} from './normalizationService.ts';

export interface UnmatchedRawRecoveryResult {
  dryRun: boolean;
  inspectedCount: number;
  attemptedCount: number;
  recoveredCount: number;
  failedCount: number;
  rawTotalBefore: number;
  rawTotalAfter: number;
  normalizedTotalBefore: number;
  normalizedTotalAfter: number;
  remainingUnmatchedCount: number;
  errors: Array<{ rawId: string; reason: string }>;
}

interface UnmatchedRawQueryRow extends RawScrobbleRow {
  source_scrobble_id?: string | null;
}

export class RawRecoveryService {
  private readonly txManager: TransactionManager;
  private readonly normalizationService: NormalizationService;

  constructor(private readonly connection: DatabaseConnection) {
    this.txManager = new TransactionManager(connection);
    this.normalizationService = new NormalizationService(connection);
  }

  public async inspectUnmatchedRaw(
    db: DbQueryable = this.connection,
    sampleLimit = 50
  ): Promise<UnmatchedRawBreakdown> {
    const countsRes = await db.query<{ raw_total: string | number; norm_total: string | number }>(
      `SELECT
         (SELECT COUNT(*) FROM raw_scrobbles) AS raw_total,
         (SELECT COUNT(*) FROM normalized_scrobbles) AS norm_total;`
    );
    const totalRaw = Number(countsRes.rows[0]?.raw_total ?? 0);
    const totalNormalized = Number(countsRes.rows[0]?.norm_total ?? 0);

    const colsRes = await db.query<{ column_name: string }>(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'raw_scrobbles';`
    );
    const rawCols = new Set(colsRes.rows.map((r) => r.column_name));
    const hasLegacySourceScrobbleId = rawCols.has('source_scrobble_id');
    const hasSourceEventId = rawCols.has('source_event_id');
    const hasProcessingStatus = rawCols.has('processing_status');

    const unmatchedRes = await db.query<UnmatchedRawQueryRow>(
      `SELECT r.*
       FROM raw_scrobbles r
       LEFT JOIN normalized_scrobbles n ON n.raw_scrobble_id = r.id
       WHERE n.id IS NULL
       ORDER BY r.id ASC;`
    );

    const byProcessingStatus: Record<string, number> = {};
    const bySourceId: Record<string, number> = {};
    let sourceScrobbleIdOnlyCount = 0;
    let recoverableCount = 0;
    let unparseableCount = 0;
    const sampleUnmatched: UnmatchedRawBreakdown['sampleUnmatched'] = [];

    for (const row of unmatchedRes.rows) {
      const statusKey = hasProcessingStatus && row.processing_status ? row.processing_status : 'NULL';
      byProcessingStatus[statusKey] = (byProcessingStatus[statusKey] ?? 0) + 1;

      const srcKey = row.source_id || 'unknown';
      bySourceId[srcKey] = (bySourceId[srcKey] ?? 0) + 1;

      const legacyId = typeof row.source_scrobble_id === 'string' ? row.source_scrobble_id : null;
      const eventId = hasSourceEventId && typeof row.source_event_id === 'string' ? row.source_event_id : null;
      if (hasLegacySourceScrobbleId && legacyId && !eventId) {
        sourceScrobbleIdOnlyCount++;
      }

      let parseable = true;
      let parseError: string | null = null;
      try {
        extractNormalizationFields(row.source_id, row.raw_payload ?? {});
        recoverableCount++;
      } catch (err) {
        parseable = false;
        parseError = err instanceof Error ? err.message : 'Unable to extract normalized fields';
        unparseableCount++;
      }

      if (sampleUnmatched.length < sampleLimit) {
        sampleUnmatched.push({
          rawId: row.id,
          sourceId: row.source_id,
          sourceScrobbleId: legacyId,
          sourceEventId: eventId,
          processingStatus: hasProcessingStatus ? row.processing_status ?? null : null,
          parseable,
          parseError,
        });
      }
    }

    const fkRes = await db.query<{
      norm_missing_raw: string | number;
      norm_missing_artist: string | number;
      norm_missing_track: string | number;
    }>(
      `SELECT
         (SELECT COUNT(*) FROM normalized_scrobbles n LEFT JOIN raw_scrobbles r ON r.id = n.raw_scrobble_id WHERE r.id IS NULL) AS norm_missing_raw,
         (SELECT COUNT(*) FROM normalized_scrobbles n LEFT JOIN artists a ON a.id = n.artist_id WHERE n.artist_id IS NOT NULL AND a.id IS NULL) AS norm_missing_artist,
         (SELECT COUNT(*) FROM normalized_scrobbles n LEFT JOIN tracks t ON t.id = n.track_id WHERE n.track_id IS NOT NULL AND t.id IS NULL) AS norm_missing_track;`
    );

    const dupEventExpr =
      hasSourceEventId && hasLegacySourceScrobbleId
        ? 'COALESCE(source_event_id, source_scrobble_id)'
        : hasSourceEventId
        ? 'source_event_id'
        : hasLegacySourceScrobbleId
        ? 'source_scrobble_id'
        : null;

    let rawDuplicateSourceEventIds = 0;
    if (dupEventExpr) {
      const dupRes = await db.query<{ c: string | number }>(
        `SELECT COUNT(*) AS c FROM (
           SELECT source_id, ${dupEventExpr} AS evt
           FROM raw_scrobbles
           WHERE ${dupEventExpr} IS NOT NULL
           GROUP BY source_id, ${dupEventExpr}
           HAVING COUNT(*) > 1
         ) d;`
      );
      rawDuplicateSourceEventIds = Number(dupRes.rows[0]?.c ?? 0);
    }

    let rawDuplicatePayloadHashes = 0;
    if (rawCols.has('payload_hash')) {
      const noEvtFilter = dupEventExpr ? `${dupEventExpr} IS NULL` : 'TRUE';
      const dupHashRes = await db.query<{ c: string | number }>(
        `SELECT COUNT(*) AS c FROM (
           SELECT source_id, payload_hash
           FROM raw_scrobbles
           WHERE ${noEvtFilter} AND payload_hash IS NOT NULL
           GROUP BY source_id, payload_hash
           HAVING COUNT(*) > 1
         ) d;`
      );
      rawDuplicatePayloadHashes = Number(dupHashRes.rows[0]?.c ?? 0);
    }

    const dupNormRes = await db.query<{ c: string | number }>(
      `SELECT COUNT(*) AS c FROM (
         SELECT raw_scrobble_id
         FROM normalized_scrobbles
         GROUP BY raw_scrobble_id
         HAVING COUNT(*) > 1
       ) d;`
    );

    return {
      totalRaw,
      totalNormalized,
      unmatchedRawCount: unmatchedRes.rows.length,
      byProcessingStatus,
      bySourceId,
      sourceScrobbleIdOnlyCount,
      recoverableCount,
      unparseableCount,
      sampleUnmatched,
      foreignKeyViolations: {
        normalizedMissingRaw: Number(fkRes.rows[0]?.norm_missing_raw ?? 0),
        normalizedMissingArtist: Number(fkRes.rows[0]?.norm_missing_artist ?? 0),
        normalizedMissingTrack: Number(fkRes.rows[0]?.norm_missing_track ?? 0),
      },
      duplicateDiagnostics: {
        rawDuplicateSourceEventIds,
        rawDuplicatePayloadHashes,
        normalizedDuplicateRawIds: Number(dupNormRes.rows[0]?.c ?? 0),
      },
    };
  }

  /**
   * Idempotently normalizes unmatched Raw records WITHOUT ever modifying raw_payload
   * or deleting any raw_scrobbles row. Supports transactional dry-run preview.
   */
  public async recoverUnmatchedRawScrobbles(
    options: {
      dryRun?: boolean;
      limit?: number;
      hintsByRawId?: Map<string, NormalizationOverrideHint>;
      normalizationVersion?: string;
    } = {}
  ): Promise<UnmatchedRawRecoveryResult> {
    const dryRun = options.dryRun !== false;
    const limit = Math.min(Math.max(options.limit ?? 500, 1), 5000);

    const beforeRes = await this.connection.query<{ raw_total: string | number; norm_total: string | number }>(
      `SELECT
         (SELECT COUNT(*) FROM raw_scrobbles) AS raw_total,
         (SELECT COUNT(*) FROM normalized_scrobbles) AS norm_total;`
    );
    const rawTotalBefore = Number(beforeRes.rows[0]?.raw_total ?? 0);
    const normalizedTotalBefore = Number(beforeRes.rows[0]?.norm_total ?? 0);

    let inspectedCount = 0;
    let recoveredCount = 0;
    let failedCount = 0;
    let remainingUnmatchedCount = 0;
    let rawTotalAfter = rawTotalBefore;
    let normalizedTotalAfter = normalizedTotalBefore;
    const errors: Array<{ rawId: string; reason: string }> = [];

    const runInTx = async (tx: DbQueryable) => {
      const unmatched = await tx.query<RawScrobbleRow>(
        `SELECT r.*
         FROM raw_scrobbles r
         LEFT JOIN normalized_scrobbles n ON n.raw_scrobble_id = r.id
         WHERE n.id IS NULL
         ORDER BY r.received_at ASC NULLS LAST, r.id ASC
         LIMIT $1;`,
        [limit]
      );
      inspectedCount = unmatched.rows.length;

      for (let i = 0; i < unmatched.rows.length; i++) {
        const raw = unmatched.rows[i];
        const hint = options.hintsByRawId?.get(raw.id);
        await this.txManager.withSavepoint(tx, `rec_raw_${i}`, async () => {
          const outcome = await this.normalizationService.normalizeSingleRawScrobble(tx, raw, {
            hint,
            normalizationVersion: options.normalizationVersion,
          });
          if (outcome.ok) {
            recoveredCount++;
          } else {
            failedCount++;
            errors.push({ rawId: raw.id, reason: outcome.error });
          }
        });
      }

      const afterRes = await tx.query<{
        raw_total: string | number;
        norm_total: string | number;
        remaining_unmatched: string | number;
      }>(
        `SELECT
           (SELECT COUNT(*) FROM raw_scrobbles) AS raw_total,
           (SELECT COUNT(*) FROM normalized_scrobbles) AS norm_total,
           (SELECT COUNT(*) FROM raw_scrobbles r LEFT JOIN normalized_scrobbles n ON n.raw_scrobble_id = r.id WHERE n.id IS NULL) AS remaining_unmatched;`
      );
      rawTotalAfter = Number(afterRes.rows[0]?.raw_total ?? rawTotalBefore);
      normalizedTotalAfter = Number(afterRes.rows[0]?.norm_total ?? normalizedTotalBefore);
      remainingUnmatchedCount = Number(afterRes.rows[0]?.remaining_unmatched ?? 0);
    };

    if (dryRun) {
      await this.txManager.withTransaction(async (tx) => {
        await this.txManager
          .withSavepoint(tx, 'recover_unmatched_dry_run', async () => {
            await runInTx(tx);
            throw new Error('__RECOVER_DRY_RUN_ROLLBACK__');
          })
          .catch((err) => {
            if (err instanceof Error && err.message === '__RECOVER_DRY_RUN_ROLLBACK__') {
              return;
            }
            throw err;
          });
      });
    } else {
      await this.txManager.withTransaction(async (tx) => {
        await runInTx(tx);
      });
    }

    return {
      dryRun,
      inspectedCount,
      attemptedCount: inspectedCount,
      recoveredCount,
      failedCount,
      rawTotalBefore,
      rawTotalAfter: dryRun ? rawTotalBefore : rawTotalAfter,
      normalizedTotalBefore,
      normalizedTotalAfter: dryRun ? normalizedTotalBefore : normalizedTotalAfter,
      remainingUnmatchedCount,
      errors,
    };
  }
}
