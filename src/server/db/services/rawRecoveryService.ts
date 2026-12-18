import type { DatabaseConnection } from '../connection.ts';
import { TransactionManager } from '../transaction.ts';
import type { DbQueryable, RawScrobbleRow, UnmatchedRawBreakdown } from '../types.ts';
import {
  extractNormalizationFields,
  NormalizationService,
  type NormalizationOverrideHint,
} from './normalizationService.ts';

export interface RecoveryPrerequisiteCheckStatus {
  status: 'passed' | 'failed';
  passed: boolean;
  missing: string[];
}

export interface RecoverySimulationStatus {
  status: 'not_run' | 'completed_rolled_back' | 'failed';
  executed: boolean;
  rolledBack: boolean;
  wouldRecoverCount: number;
  wouldFailCount: number;
}

export interface RecoveryExecutionStatus {
  status: 'not_run' | 'committed' | 'failed';
  executed: boolean;
  committed: boolean;
  recoveredCount: number;
  failedCount: number;
}

export interface UnmatchedRawRecoveryResult {
  dryRun: boolean;
  mode: 'dry_run_simulation' | 'live_execution';
  databaseMutated: boolean;
  prerequisiteCheck: RecoveryPrerequisiteCheckStatus;
  simulation: RecoverySimulationStatus;
  execution: RecoveryExecutionStatus;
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

const REQUIRED_RECOVERY_TABLES = [
  'raw_scrobbles',
  'normalized_scrobbles',
  'areas',
  'genres',
  'artists',
  'albums',
  'tracks',
  'external_entity_ids',
  'metadata_provenance',
  'entity_metadata',
] as const;

const REQUIRED_RAW_COLUMNS = [
  'id',
  'source_id',
  'source_event_id',
  'payload_hash',
  'raw_payload',
  'received_at',
  'processing_status',
  'normalization_attempts',
  'last_error',
  'last_normalized_at',
] as const;

const REQUIRED_NORMALIZED_COLUMNS = [
  'id',
  'raw_scrobble_id',
  'source_id',
  'artist_id',
  'album_id',
  'track_id',
  'artist_name',
  'album_name',
  'track_name',
  'listened_at_utc',
  'original_timestamp',
  'normalization_version',
  'processing_status',
  'metadata_status',
  'tags',
  'updated_at',
] as const;

export interface RecoveryReadinessCheck {
  ready: boolean;
  missing: string[];
  existingTables: Set<string>;
  rawCols: Set<string>;
  normCols: Set<string>;
}

export class RawRecoveryService {
  private readonly txManager: TransactionManager;
  private readonly normalizationService: NormalizationService;

  constructor(private readonly connection: DatabaseConnection) {
    this.txManager = new TransactionManager(connection);
    this.normalizationService = new NormalizationService(connection);
  }

  public async inspectRecoveryReadiness(
    db: DbQueryable = this.connection
  ): Promise<RecoveryReadinessCheck> {
    const tablesRes = await db.query<{ table_name: string }>(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public';`
    );
    const existingTables = new Set(tablesRes.rows.map((r) => r.table_name));

    const colsRes = await db.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name IN ('raw_scrobbles', 'normalized_scrobbles');`
    );
    const rawCols = new Set<string>();
    const normCols = new Set<string>();
    for (const row of colsRes.rows) {
      if (row.table_name === 'raw_scrobbles') rawCols.add(row.column_name);
      if (row.table_name === 'normalized_scrobbles') normCols.add(row.column_name);
    }

    const missing: string[] = [];
    const missingTables = REQUIRED_RECOVERY_TABLES.filter((t) => !existingTables.has(t));
    if (missingTables.length > 0) {
      missing.push(`Missing tables: ${missingTables.join(', ')}`);
    }

    if (existingTables.has('raw_scrobbles')) {
      const missingRawCols = REQUIRED_RAW_COLUMNS.filter((c) => !rawCols.has(c));
      if (missingRawCols.length > 0) {
        missing.push(`Missing raw_scrobbles columns: ${missingRawCols.join(', ')}`);
      }

      if (rawCols.has('received_at')) {
        const res = await db.query<{ c: string | number }>(
          `SELECT COUNT(*) AS c FROM raw_scrobbles WHERE received_at IS NULL;`
        );
        const cnt = Number(res.rows[0]?.c ?? 0);
        if (cnt > 0) {
          missing.push(`Pending raw_scrobbles.received_at backfill (${cnt} rows)`);
        }
      }

      if (rawCols.has('payload_hash')) {
        const res = await db.query<{ c: string | number }>(
          `SELECT COUNT(*) AS c FROM raw_scrobbles WHERE payload_hash IS NULL OR payload_hash = '';`
        );
        const cnt = Number(res.rows[0]?.c ?? 0);
        if (cnt > 0) {
          missing.push(`Pending raw_scrobbles.payload_hash backfill (${cnt} rows)`);
        }
      }

      if (rawCols.has('source_event_id') && rawCols.has('source_scrobble_id')) {
        const res = await db.query<{ c: string | number }>(
          `SELECT COUNT(*) AS c FROM raw_scrobbles
           WHERE source_event_id IS NULL AND source_scrobble_id IS NOT NULL AND source_scrobble_id <> '';`
        );
        const cnt = Number(res.rows[0]?.c ?? 0);
        if (cnt > 0) {
          missing.push(`Pending raw_scrobbles.source_event_id backfill from source_scrobble_id (${cnt} rows)`);
        }
      }
    }

    if (existingTables.has('normalized_scrobbles')) {
      const missingNormCols = REQUIRED_NORMALIZED_COLUMNS.filter((c) => !normCols.has(c));
      if (missingNormCols.length > 0) {
        missing.push(`Missing normalized_scrobbles columns: ${missingNormCols.join(', ')}`);
      }
    }

    return {
      ready: missing.length === 0,
      missing,
      existingTables,
      rawCols,
      normCols,
    };
  }

  public async inspectUnmatchedRaw(
    db: DbQueryable = this.connection,
    sampleLimit = 50
  ): Promise<UnmatchedRawBreakdown> {
    const readiness = await this.inspectRecoveryReadiness(db);
    const { existingTables, rawCols, normCols } = readiness;
    const hasRaw = existingTables.has('raw_scrobbles');
    const hasNorm = existingTables.has('normalized_scrobbles');
    const hasArtists = existingTables.has('artists');
    const hasTracks = existingTables.has('tracks');
    const inspectedWithPartialSchema = !hasArtists || !hasTracks || !readiness.ready;

    let totalRaw = 0;
    let totalNormalized = 0;
    if (hasRaw) {
      const rRes = await db.query<{ c: string | number }>(`SELECT COUNT(*) AS c FROM raw_scrobbles;`);
      totalRaw = Number(rRes.rows[0]?.c ?? 0);
    }
    if (hasNorm) {
      const nRes = await db.query<{ c: string | number }>(`SELECT COUNT(*) AS c FROM normalized_scrobbles;`);
      totalNormalized = Number(nRes.rows[0]?.c ?? 0);
    }

    const hasLegacySourceScrobbleId = rawCols.has('source_scrobble_id');
    const hasSourceEventId = rawCols.has('source_event_id');
    const hasProcessingStatus = rawCols.has('processing_status');

    const byProcessingStatus: Record<string, number> = {};
    const bySourceId: Record<string, number> = {};
    let sourceScrobbleIdOnlyCount = 0;
    let recoverableCount = 0;
    let unparseableCount = 0;
    let unmatchedRawCount = 0;
    const sampleUnmatched: UnmatchedRawBreakdown['sampleUnmatched'] = [];

    if (hasRaw && hasNorm && normCols.has('raw_scrobble_id')) {
      const unmatchedRes = await db.query<UnmatchedRawQueryRow>(
        `SELECT r.*
         FROM raw_scrobbles r
         LEFT JOIN normalized_scrobbles n ON n.raw_scrobble_id = r.id
         WHERE n.id IS NULL
         ORDER BY r.id ASC;`
      );
      unmatchedRawCount = unmatchedRes.rows.length;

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
    }

    let normalizedMissingRaw = 0;
    if (hasRaw && hasNorm && normCols.has('raw_scrobble_id')) {
      const fkRawRes = await db.query<{ c: string | number }>(
        `SELECT COUNT(*) AS c
         FROM normalized_scrobbles n
         LEFT JOIN raw_scrobbles r ON r.id = n.raw_scrobble_id
         WHERE r.id IS NULL;`
      );
      normalizedMissingRaw = Number(fkRawRes.rows[0]?.c ?? 0);
    }

    let normalizedMissingArtist = 0;
    if (hasNorm && hasArtists && normCols.has('artist_id')) {
      const fkArtRes = await db.query<{ c: string | number }>(
        `SELECT COUNT(*) AS c
         FROM normalized_scrobbles n
         LEFT JOIN artists a ON a.id = n.artist_id
         WHERE n.artist_id IS NOT NULL AND a.id IS NULL;`
      );
      normalizedMissingArtist = Number(fkArtRes.rows[0]?.c ?? 0);
    }

    let normalizedMissingTrack = 0;
    if (hasNorm && hasTracks && normCols.has('track_id')) {
      const fkTrkRes = await db.query<{ c: string | number }>(
        `SELECT COUNT(*) AS c
         FROM normalized_scrobbles n
         LEFT JOIN tracks t ON t.id = n.track_id
         WHERE n.track_id IS NOT NULL AND t.id IS NULL;`
      );
      normalizedMissingTrack = Number(fkTrkRes.rows[0]?.c ?? 0);
    }

    const dupEventExpr =
      hasSourceEventId && hasLegacySourceScrobbleId
        ? 'COALESCE(source_event_id, source_scrobble_id)'
        : hasSourceEventId
        ? 'source_event_id'
        : hasLegacySourceScrobbleId
        ? 'source_scrobble_id'
        : null;

    let rawDuplicateSourceEventIds = 0;
    if (hasRaw && dupEventExpr) {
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
    if (hasRaw && rawCols.has('payload_hash')) {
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

    let normalizedDuplicateRawIds = 0;
    if (hasNorm && normCols.has('raw_scrobble_id')) {
      const dupNormRes = await db.query<{ c: string | number }>(
        `SELECT COUNT(*) AS c FROM (
           SELECT raw_scrobble_id
           FROM normalized_scrobbles
           WHERE raw_scrobble_id IS NOT NULL
           GROUP BY raw_scrobble_id
           HAVING COUNT(*) > 1
         ) d;`
      );
      normalizedDuplicateRawIds = Number(dupNormRes.rows[0]?.c ?? 0);
    }

    return {
      totalRaw,
      totalNormalized,
      unmatchedRawCount,
      byProcessingStatus,
      bySourceId,
      sourceScrobbleIdOnlyCount,
      recoverableCount,
      unparseableCount,
      sampleUnmatched,
      foreignKeyViolations: {
        normalizedMissingRaw,
        normalizedMissingArtist,
        normalizedMissingTrack,
      },
      duplicateDiagnostics: {
        rawDuplicateSourceEventIds,
        rawDuplicatePayloadHashes,
        normalizedDuplicateRawIds,
      },
      schemaReadyForRecovery: readiness.ready,
      inspectedWithPartialSchema,
      recoveryPrerequisitesMissing: readiness.missing,
    };
  }

  /**
   * Idempotently normalizes unmatched Raw records WITHOUT ever modifying raw_payload
   * or deleting any raw_scrobbles row. Refuses execution cleanly when schema is not ready.
   */
  public async recoverUnmatchedRawScrobbles(
    options: {
      dryRun?: boolean;
      limit?: number;
      hintsByRawId?: Map<string, NormalizationOverrideHint>;
      normalizationVersion?: string;
    } = {}
  ): Promise<UnmatchedRawRecoveryResult> {
    const readiness = await this.inspectRecoveryReadiness(this.connection);
    if (!readiness.ready) {
      throw new Error(
        `Schema is not ready for raw scrobble recovery. ${readiness.missing.join('; ')}. ` +
          `Run schema reconciliation (--reconcile --dry-run / --apply) first.`
      );
    }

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

    const databaseMutated = !dryRun && (recoveredCount > 0 || failedCount > 0);

    return {
      dryRun,
      mode: dryRun ? 'dry_run_simulation' : 'live_execution',
      databaseMutated,
      prerequisiteCheck: {
        status: 'passed',
        passed: true,
        missing: [],
      },
      simulation: dryRun
        ? {
            status: 'completed_rolled_back',
            executed: true,
            rolledBack: true,
            wouldRecoverCount: recoveredCount,
            wouldFailCount: failedCount,
          }
        : {
            status: 'not_run',
            executed: false,
            rolledBack: false,
            wouldRecoverCount: 0,
            wouldFailCount: 0,
          },
      execution: dryRun
        ? {
            status: 'not_run',
            executed: false,
            committed: false,
            recoveredCount: 0,
            failedCount: 0,
          }
        : {
            status: 'committed',
            executed: true,
            committed: true,
            recoveredCount,
            failedCount,
          },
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
