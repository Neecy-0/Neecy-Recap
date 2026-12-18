import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseConnection } from './connection.ts';
import type { SchemaMigrationRow } from './types.ts';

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

const DEFAULT_MIGRATIONS_DIR = path.resolve(process.cwd(), 'src/server/db/migrations');

export class MigrationManager {
  constructor(
    private readonly db: DatabaseConnection,
    private readonly migrationsDir: string = DEFAULT_MIGRATIONS_DIR
  ) {}

  public loadMigrationFiles(): MigrationFileDescriptor[] {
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

  private async ensureTrackingTable(): Promise<void> {
    await this.db.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version VARCHAR(32) PRIMARY KEY,
        name TEXT NOT NULL,
        checksum VARCHAR(64) NOT NULL,
        status VARCHAR(16) NOT NULL CHECK (status IN ('applied', 'failed')),
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        execution_ms INTEGER,
        error_message TEXT
      );
    `);
  }

  public async getAppliedMigrations(): Promise<SchemaMigrationRow[]> {
    try {
      const res = await this.db.query<SchemaMigrationRow>(
        `SELECT version, name, checksum, status, applied_at, execution_ms, error_message
         FROM schema_migrations
         ORDER BY version ASC;`
      );
      return res.rows;
    } catch {
      return [];
    }
  }

  public async getMigrationStatus(): Promise<{
    available: MigrationFileDescriptor[];
    applied: SchemaMigrationRow[];
    pending: MigrationFileDescriptor[];
  }> {
    const available = this.loadMigrationFiles();
    const applied = await this.getAppliedMigrations();
    const appliedSet = new Set(applied.filter((m) => m.status === 'applied').map((m) => m.version));
    const pending = available.filter((f) => !appliedSet.has(f.version));
    return { available, applied, pending };
  }

  public async getStatus(): Promise<{
    available: MigrationFileDescriptor[];
    applied: SchemaMigrationRow[];
    pendingVersions: string[];
  }> {
    const { available, applied, pending } = await this.getMigrationStatus();
    return {
      available,
      applied,
      pendingVersions: pending.map((p) => p.version),
    };
  }

  /**
   * Executes pending SQL migrations sequentially.
   * NEVER invoked automatically on server startup; must be run manually.
   */
  public async runPendingMigrations(): Promise<MigrationExecutionSummary> {
    await this.ensureTrackingTable();
    const files = this.loadMigrationFiles();
    const existingRows = await this.getAppliedMigrations();
    const existingByVersion = new Map(existingRows.map((r) => [r.version, r]));

    const applied: string[] = [];
    const skipped: string[] = [];

    for (const file of files) {
      const existing = existingByVersion.get(file.version);
      if (existing?.status === 'applied') {
        if (existing.checksum !== file.checksum) {
          throw new Error(
            `Checksum mismatch for already-applied migration ${file.version}_${file.name}. Refusing to alter historical migration.`
          );
        }
        skipped.push(file.version);
        continue;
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
               SET checksum = EXCLUDED.checksum,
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
