import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseConnection } from './connection.ts';
import { BUNDLED_MIGRATION_FILES } from './bundledMigrations.ts';
import { isCloudflareWorkersRuntime } from './runtime.ts';
import type {
  MigrationConflict,
  MigrationHistoryState,
  MigrationStatusValue,
  SchemaMigrationRow,
} from './types.ts';

export interface MigrationFileDescriptor {
  version: string;
  name: string;
  filePath: string;
  checksum: string;
  sql: string;
}

export interface MigrationExecutionSummary {
  applied: string[];
  skipped: string[];
  failed: string | null;
  error: string | null;
}

export interface TrackingInspectionResult {
  tableExists: boolean;
  columns: string[];
  hasAllV2Columns: boolean;
  historyState: MigrationHistoryState;
  applied: SchemaMigrationRow[];
  legacyRecords: SchemaMigrationRow[];
  conflicts: MigrationConflict[];
}

export interface MigrationStatusReport {
  available: MigrationFileDescriptor[];
  applied: SchemaMigrationRow[];
  pending: MigrationFileDescriptor[];
  historyState: MigrationHistoryState;
  trackingTableExists: boolean;
  trackingColumns: string[];
  hasLegacyHistory: boolean;
  hasLegacyTrackingSchemaOnly: boolean;
  legacyRecords: SchemaMigrationRow[];
  conflicts: MigrationConflict[];
  schemaVerified: boolean;
}

const DEFAULT_MIGRATIONS_DIR = path.resolve(process.cwd(), 'src/server/db/migrations');
const V2_TRACKING_COLUMNS = [
  'version',
  'name',
  'checksum',
  'status',
  'applied_at',
  'execution_ms',
  'error_message',
] as const;

const TARGET_DOMAIN_TABLES = [
  'areas',
  'genres',
  'artists',
  'albums',
  'tracks',
  'raw_scrobbles',
  'normalized_scrobbles',
  'workspaces',
  'booklets',
] as const;

function isLegacyMigrationRow(
  raw: Record<string, unknown>,
  presentColumns: Set<string>
): boolean {
  if (
    !presentColumns.has('name') ||
    !presentColumns.has('checksum') ||
    !presentColumns.has('status')
  ) {
    return true;
  }
  const status = typeof raw.status === 'string' ? raw.status : null;
  const checksum = typeof raw.checksum === 'string' ? raw.checksum : null;
  if (status === 'legacy_applied') return true;
  if (checksum && checksum.startsWith('legacy:')) return true;
  if (!status && !checksum) return true;
  return false;
}

function normalizeMigrationRow(
  raw: Record<string, unknown>,
  presentColumns: Set<string>
): SchemaMigrationRow {
  const version = typeof raw.version === 'string' ? raw.version : String(raw.version ?? '');
  const isLegacy = isLegacyMigrationRow(raw, presentColumns);

  let status: MigrationStatusValue;
  if (isLegacy) {
    status = raw.status === 'failed' ? 'failed' : 'legacy_applied';
  } else if (raw.status === 'failed') {
    status = 'failed';
  } else if (raw.status === 'legacy_applied') {
    status = 'legacy_applied';
  } else {
    status = 'applied';
  }

  const rawName = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : version;
  const rawChecksum =
    typeof raw.checksum === 'string' && raw.checksum.trim()
      ? raw.checksum.trim()
      : `legacy:${version}`;
  const appliedAt = raw.applied_at
    ? new Date(raw.applied_at as string | Date).toISOString()
    : new Date().toISOString();

  return {
    version,
    name: rawName,
    checksum: rawChecksum,
    status,
    applied_at: appliedAt,
    execution_ms:
      raw.execution_ms !== undefined && raw.execution_ms !== null
        ? Number(raw.execution_ms)
        : null,
    error_message:
      typeof raw.error_message === 'string' ? raw.error_message : null,
    is_legacy: isLegacy,
  };
}

export class MigrationManager {
  constructor(
    private readonly db: DatabaseConnection,
    private readonly migrationsDir: string = DEFAULT_MIGRATIONS_DIR
  ) {}

  public loadMigrationFiles(): MigrationFileDescriptor[] {
    // Cloudflare Workers have no repository checkout on disk: use the SQL inlined into the
    // bundle (identical content -> identical sha256 checksums as the .sql files on Node.js).
    if (isCloudflareWorkersRuntime()) {
      return BUNDLED_MIGRATION_FILES.map((entry) => ({
        version: entry.version,
        name: entry.name,
        filePath: `bundle://src/server/db/migrations/${entry.filename}`,
        checksum:
          entry.checksum || crypto.createHash('sha256').update(entry.sql, 'utf-8').digest('hex'),
        sql: entry.sql,
      }));
    }

    if (!fs.existsSync(this.migrationsDir)) {
      return [];
    }

    const entries = fs
      .readdirSync(this.migrationsDir)
      .filter((f) => /^\d+_.*\.sql$/i.test(f))
      .sort((a, b) => a.localeCompare(b));

    return entries.map((filename) => {
      const match = /^(\d+)_(.+)\.sql$/i.exec(filename)!;
      const version = match[1];
      const name = match[2];
      const filePath = path.join(this.migrationsDir, filename);
      const sql = fs.readFileSync(filePath, 'utf-8');
      const checksum = crypto.createHash('sha256').update(sql, 'utf-8').digest('hex');
      return { version, name, filePath, checksum, sql };
    });
  }

  /**
   * Inspects schema_migrations structure and records without altering anything
   * and without masking PostgreSQL query errors.
   */
  public async inspectTrackingHistory(): Promise<TrackingInspectionResult> {
    const existsRes = await this.db.query<{ present: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables
         WHERE table_schema = 'public' AND table_name = 'schema_migrations'
       ) AS present;`
    );
    const tableExists = Boolean(existsRes.rows[0]?.present);

    if (!tableExists) {
      return {
        tableExists: false,
        columns: [],
        hasAllV2Columns: false,
        historyState: 'missing',
        applied: [],
        legacyRecords: [],
        conflicts: [],
      };
    }

    const colsRes = await this.db.query<{ column_name: string }>(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'schema_migrations'
       ORDER BY ordinal_position ASC;`
    );
    const columns = colsRes.rows.map((r) => r.column_name);
    const colSet = new Set(columns);
    const hasAllV2Columns = V2_TRACKING_COLUMNS.every((c) => colSet.has(c));

    if (!colSet.has('version')) {
      throw new Error(
        'Tracking table schema_migrations exists but is missing required column "version".'
      );
    }

    const selectable = V2_TRACKING_COLUMNS.filter((c) => colSet.has(c));
    const res = await this.db.query<Record<string, unknown>>(
      `SELECT ${selectable.join(', ')}
       FROM schema_migrations
       ORDER BY version ASC;`
    );

    const applied = res.rows.map((row) => normalizeMigrationRow(row, colSet));
    const legacyRecords = applied.filter((r) => r.is_legacy || r.status === 'legacy_applied');
    const v2AppliedRecords = applied.filter((r) => !r.is_legacy && r.status === 'applied');

    let historyState: MigrationHistoryState;
    if (applied.length === 0) {
      historyState = hasAllV2Columns ? 'v2_current' : 'missing';
    } else if (legacyRecords.length > 0 && v2AppliedRecords.length === 0) {
      historyState = 'legacy_only';
    } else if (legacyRecords.length > 0 && v2AppliedRecords.length > 0) {
      historyState = 'mixed_adopted';
    } else {
      historyState = 'v2_current';
    }

    const available = this.loadMigrationFiles();
    const conflicts = this.detectConflicts(available, applied);

    return {
      tableExists: true,
      columns,
      hasAllV2Columns,
      historyState,
      applied,
      legacyRecords,
      conflicts,
    };
  }

  public detectConflicts(
    available: MigrationFileDescriptor[],
    applied: SchemaMigrationRow[]
  ): MigrationConflict[] {
    const conflicts: MigrationConflict[] = [];
    const byVersion = new Map<string, SchemaMigrationRow[]>();

    for (const row of applied) {
      const list = byVersion.get(row.version) ?? [];
      list.push(row);
      byVersion.set(row.version, list);

      if (!row.version.trim()) {
        conflicts.push({
          version: '(empty)',
          reason: 'corrupt_legacy_record',
          message: 'Encountered schema_migrations row with empty version identifier.',
          recordedChecksum: row.checksum ?? null,
          expectedChecksum: null,
        });
      }

      if (row.status === 'failed') {
        conflicts.push({
          version: row.version,
          reason: 'failed_previous_run',
          message: `Previous migration ${row.version} (${row.name}) recorded status='failed': ${row.error_message || 'unknown error'}.`,
          recordedChecksum: row.checksum ?? null,
          expectedChecksum: null,
        });
      }
    }

    for (const [version, rows] of byVersion.entries()) {
      if (rows.length > 1) {
        conflicts.push({
          version,
          reason: 'version_conflict',
          message: `Duplicate migration version entries (${rows.length}) found for "${version}" in schema_migrations.`,
          recordedChecksum: rows[0]?.checksum ?? null,
          expectedChecksum: null,
        });
      }
    }

    for (const file of available) {
      const fullStem = `${file.version}_${file.name}`;
      const matching = applied.find(
        (r) => r.version === file.version || r.version === fullStem
      );
      if (!matching) continue;

      if (matching.is_legacy || matching.status === 'legacy_applied') {
        conflicts.push({
          version: matching.version,
          reason: 'version_conflict',
          message: `Migration file "${fullStem}.sql" collides with legacy record "${matching.version}".`,
          recordedChecksum: matching.checksum,
          expectedChecksum: file.checksum,
        });
        continue;
      }

      if (matching.status === 'applied' && matching.checksum !== file.checksum) {
        conflicts.push({
          version: file.version,
          reason: 'checksum_mismatch',
          message: `Checksum mismatch for already-applied migration ${file.version}_${file.name}. Recorded=${matching.checksum}, expected=${file.checksum}.`,
          recordedChecksum: matching.checksum,
          expectedChecksum: file.checksum,
        });
      }
    }

    return conflicts;
  }

  /**
   * Backward-compatibly creates or upgrades schema_migrations inside a transaction
   * while preserving every historical record such as `001_initial_cf_neon`.
   */
  public async upgradeTrackingTable(): Promise<TrackingInspectionResult> {
    await this.db.withTransaction(async (tx) => {
      const existsRes = await tx.query<{ present: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM information_schema.tables
           WHERE table_schema = 'public' AND table_name = 'schema_migrations'
         ) AS present;`
      );
      const tableExists = Boolean(existsRes.rows[0]?.present);

      if (!tableExists) {
        await tx.query(`
          CREATE TABLE schema_migrations (
            version VARCHAR(128) PRIMARY KEY,
            name TEXT NOT NULL,
            checksum VARCHAR(128) NOT NULL,
            status VARCHAR(32) NOT NULL CHECK (status IN ('applied', 'legacy_applied', 'failed')),
            applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            execution_ms INTEGER,
            error_message TEXT
          );
        `);
        return;
      }

      const colsRes = await tx.query<{ column_name: string }>(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'schema_migrations';`
      );
      const colSet = new Set(colsRes.rows.map((r) => r.column_name));

      // Widen version if narrow VARCHAR(32) and add missing v2 columns safely
      if (!colSet.has('name')) {
        await tx.query(`ALTER TABLE schema_migrations ADD COLUMN name TEXT;`);
      }
      if (!colSet.has('checksum')) {
        await tx.query(`ALTER TABLE schema_migrations ADD COLUMN checksum VARCHAR(128);`);
      }
      if (!colSet.has('status')) {
        await tx.query(`ALTER TABLE schema_migrations ADD COLUMN status VARCHAR(32);`);
      }
      if (!colSet.has('applied_at')) {
        await tx.query(`ALTER TABLE schema_migrations ADD COLUMN applied_at TIMESTAMPTZ DEFAULT NOW();`);
      }
      if (!colSet.has('execution_ms')) {
        await tx.query(`ALTER TABLE schema_migrations ADD COLUMN execution_ms INTEGER;`);
      }
      if (!colSet.has('error_message')) {
        await tx.query(`ALTER TABLE schema_migrations ADD COLUMN error_message TEXT;`);
      }

      // Preserve existing rows (e.g. 001_initial_cf_neon) and fill missing metadata as legacy_applied
      await tx.query(`
        UPDATE schema_migrations
        SET name = COALESCE(NULLIF(name, ''), version),
            checksum = COALESCE(NULLIF(checksum, ''), 'legacy:' || version),
            status = COALESCE(NULLIF(status, ''), 'legacy_applied'),
            applied_at = COALESCE(applied_at, NOW())
        WHERE name IS NULL
           OR name = ''
           OR checksum IS NULL
           OR checksum = ''
           OR status IS NULL
           OR status = ''
           OR applied_at IS NULL;
      `);

      // Ensure status CHECK constraint permits 'legacy_applied' (query pg_constraint contype='c' so PG NOT NULL constraints on PK columns are never matched)
      const chkRes = await tx.query<{ constraint_name: string }>(
        `SELECT c.conname AS constraint_name
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE n.nspname = 'public'
           AND t.relname = 'schema_migrations'
           AND c.contype = 'c';`
      );
      for (const chk of chkRes.rows) {
        if (/^[a-zA-Z0-9_]+$/.test(chk.constraint_name)) {
          await tx.query(
            `ALTER TABLE schema_migrations DROP CONSTRAINT IF EXISTS ${chk.constraint_name};`
          );
        }
      }
      await tx.query(`
        ALTER TABLE schema_migrations
        ADD CONSTRAINT chk_schema_migrations_status
        CHECK (status IN ('applied', 'legacy_applied', 'failed'));
      `);

      await tx.query(`ALTER TABLE schema_migrations ALTER COLUMN name SET NOT NULL;`);
      await tx.query(`ALTER TABLE schema_migrations ALTER COLUMN checksum SET NOT NULL;`);
      await tx.query(`ALTER TABLE schema_migrations ALTER COLUMN status SET NOT NULL;`);
      await tx.query(`ALTER TABLE schema_migrations ALTER COLUMN applied_at SET NOT NULL;`);
    });

    return this.inspectTrackingHistory();
  }

  /**
   * Returns migration history rows without suppressing PostgreSQL errors.
   * Only returns [] when schema_migrations genuinely does not exist.
   */
  public async getAppliedMigrations(): Promise<SchemaMigrationRow[]> {
    const history = await this.inspectTrackingHistory();
    return history.applied;
  }

  public async getMigrationStatus(options: { schemaVerified?: boolean } = {}): Promise<MigrationStatusReport> {
    const available = this.loadMigrationFiles();
    const inspection = await this.inspectTrackingHistory();
    const appliedV2Set = new Set(
      inspection.applied
        .filter((m) => !m.is_legacy && m.status === 'applied')
        .map((m) => m.version)
    );
    const pending = available.filter((f) => !appliedV2Set.has(f.version));

    // NEVER classify a legacy-only or conflicted DB as verified even if a caller hints verified
    const schemaVerified =
      Boolean(options.schemaVerified) &&
      pending.length === 0 &&
      inspection.conflicts.length === 0 &&
      inspection.historyState !== 'missing' &&
      inspection.historyState !== 'legacy_only';

    return {
      available,
      applied: inspection.applied,
      pending,
      historyState: inspection.historyState,
      trackingTableExists: inspection.tableExists,
      trackingColumns: inspection.columns,
      hasLegacyHistory: inspection.legacyRecords.length > 0,
      hasLegacyTrackingSchemaOnly: inspection.tableExists && !inspection.hasAllV2Columns,
      legacyRecords: inspection.legacyRecords,
      conflicts: inspection.conflicts,
      schemaVerified,
    };
  }

  public async getStatus(options: { schemaVerified?: boolean } = {}): Promise<{
    available: MigrationFileDescriptor[];
    applied: SchemaMigrationRow[];
    pendingVersions: string[];
    historyState: MigrationHistoryState;
    legacyRecords: SchemaMigrationRow[];
    conflicts: MigrationConflict[];
    schemaVerified: boolean;
  }> {
    const status = await this.getMigrationStatus(options);
    return {
      available: status.available,
      applied: status.applied,
      pendingVersions: status.pending.map((p) => p.version),
      historyState: status.historyState,
      legacyRecords: status.legacyRecords,
      conflicts: status.conflicts,
      schemaVerified: status.schemaVerified,
    };
  }

  /**
   * Checks whether domain tables already exist before executing raw 0001_initial_schema.sql.
   */
  public async detectExistingDomainTables(): Promise<string[]> {
    const res = await this.db.query<{ table_name: string }>(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[]);`,
      [TARGET_DOMAIN_TABLES]
    );
    return res.rows.map((r) => r.table_name).sort();
  }

  /**
   * Records reconciled migration metadata in schema_migrations without executing raw CREATE TABLE DDL
   * and without disturbing existing legacy records such as 001_initial_cf_neon.
   */
  public async markReconciledMigrations(
    versions: string[],
    executionMs = 0
  ): Promise<void> {
    await this.upgradeTrackingTable();
    const files = this.loadMigrationFiles();
    const fileByVersion = new Map(files.map((f) => [f.version, f]));

    await this.db.withTransaction(async (tx) => {
      for (const version of versions) {
        const file = fileByVersion.get(version);
        if (!file) continue;
        await tx.query(
          `INSERT INTO schema_migrations (version, name, checksum, status, applied_at, execution_ms, error_message)
           VALUES ($1, $2, $3, 'applied', NOW(), $4, NULL)
           ON CONFLICT (version) DO UPDATE
             SET name = EXCLUDED.name,
                 checksum = EXCLUDED.checksum,
                 status = 'applied',
                 applied_at = NOW(),
                 execution_ms = EXCLUDED.execution_ms,
                 error_message = NULL;`,
          [file.version, file.name, file.checksum, executionMs]
        );
      }
    });
  }

  /**
   * Executes pending SQL migrations sequentially on clean databases.
   * Refuses to execute initial schema DDL blindly when existing domain tables are present.
   * NEVER invoked automatically on server startup; must be run manually.
   */
  public async runPendingMigrations(): Promise<MigrationExecutionSummary> {
    await this.upgradeTrackingTable();
    const files = this.loadMigrationFiles();
    const inspection = await this.inspectTrackingHistory();

    const checksumConflict = inspection.conflicts.find(
      (c) => c.reason === 'checksum_mismatch'
    );
    if (checksumConflict) {
      throw new Error(checksumConflict.message);
    }

    const existingByVersion = new Map(inspection.applied.map((r) => [r.version, r]));
    const existingDomainTables = await this.detectExistingDomainTables();

    const applied: string[] = [];
    const skipped: string[] = [];

    for (const file of files) {
      const existing = existingByVersion.get(file.version);
      if (existing && !existing.is_legacy && existing.status === 'applied') {
        if (existing.checksum !== file.checksum) {
          throw new Error(
            `Checksum mismatch for already-applied migration ${file.version}_${file.name}. Refusing to alter historical migration.`
          );
        }
        skipped.push(file.version);
        continue;
      }

      if (file.version === '0001' && existingDomainTables.length > 0) {
        return {
          applied,
          skipped,
          failed: file.version,
          error:
            `Refusing to execute ${file.version}_${file.name}.sql because existing domain tables were detected ` +
            `(${existingDomainTables.join(', ')}). Run preflight & schema reconciliation instead (--reconcile --dry-run / --apply).`,
        };
      }

      const startMs = Date.now();
      try {
        await this.db.withTransaction(async (tx) => {
          await tx.query(file.sql);
          const execMs = Date.now() - startMs;
          await tx.query(
            `INSERT INTO schema_migrations (version, name, checksum, status, applied_at, execution_ms, error_message)
             VALUES ($1, $2, $3, 'applied', NOW(), $4, NULL)
             ON CONFLICT (version) DO UPDATE
               SET name = EXCLUDED.name,
                   checksum = EXCLUDED.checksum,
                   status = 'applied',
                   applied_at = NOW(),
                   execution_ms = EXCLUDED.execution_ms,
                   error_message = NULL;`,
            [file.version, file.name, file.checksum, execMs]
          );
        });
        applied.push(file.version);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Migration execution error';
        const execMs = Date.now() - startMs;
        try {
          await this.db.query(
            `INSERT INTO schema_migrations (version, name, checksum, status, applied_at, execution_ms, error_message)
             VALUES ($1, $2, $3, 'failed', NOW(), $4, $5)
             ON CONFLICT (version) DO UPDATE
               SET status = 'failed',
                   applied_at = NOW(),
                   execution_ms = EXCLUDED.execution_ms,
                   error_message = EXCLUDED.error_message;`,
            [file.version, file.name, file.checksum, execMs, msg]
          );
        } catch {
          // Do not mask root migration failure if tracking insert fails
        }
        return {
          applied,
          skipped,
          failed: file.version,
          error: msg,
        };
      }
    }

    return { applied, skipped, failed: null, error: null };
  }
}

