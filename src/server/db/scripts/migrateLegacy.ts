import { DatabaseConnection, sanitizeDatabaseErrorMessage } from '../connection.ts';
import { MigrationManager } from '../migrationManager.ts';
import { SchemaReconciler } from '../schemaReconciler.ts';
import {
  readLegacyMasterStoreFromFile,
  readLegacyMasterStoreFromNeon,
} from '../legacy/legacyMasterStoreReader.ts';
import { LegacyMigrator } from '../legacy/legacyMigrator.ts';

export interface LegacyPreflightGateResult {
  allowed: boolean;
  reason: string | null;
}

export type LegacyArchiveSource = 'auto' | 'neon' | 'file';

export interface ParsedMigrateLegacyCliArgs {
  ok: true;
  dryRun: boolean;
  executeLive: boolean;
  explicitDryRun: boolean;
  source: LegacyArchiveSource;
  filePath?: string;
}

export interface InvalidMigrateLegacyCliArgs {
  ok: false;
  error: string;
}

export function parseMigrateLegacyCliArgs(
  argv: string[]
): ParsedMigrateLegacyCliArgs | InvalidMigrateLegacyCliArgs {
  let hasDryRun = false;
  let executeLive = false;
  let source: LegacyArchiveSource = 'auto';
  let seenSource = false;
  let filePath: string | undefined;

  for (const arg of argv) {
    if (arg === '--dry-run') {
      hasDryRun = true;
      continue;
    }
    if (arg === '--execute' || arg === '--apply') {
      executeLive = true;
      continue;
    }
    if (arg.startsWith('--source=')) {
      const val = arg.slice('--source='.length);
      if (val !== 'auto' && val !== 'neon' && val !== 'file') {
        return {
          ok: false,
          error: `Invalid --source value "${val}". Allowed values: auto, neon, file.`,
        };
      }
      if (seenSource && source !== val) {
        return {
          ok: false,
          error: `Conflicting --source arguments (${source} vs ${val}). Specify at most one --source flag.`,
        };
      }
      source = val;
      seenSource = true;
      continue;
    }
    if (arg.startsWith('--file=')) {
      const val = arg.slice('--file='.length).trim();
      if (!val) {
        return {
          ok: false,
          error: 'Invalid --file argument: path cannot be empty.',
        };
      }
      filePath = val;
      continue;
    }
    return {
      ok: false,
      error: `Unknown CLI argument "${arg}". Allowed flags: --dry-run, --execute, --apply, --source=auto|neon|file, --file=<path>.`,
    };
  }

  if (hasDryRun && executeLive) {
    return {
      ok: false,
      error: 'Conflicting execution flags: --dry-run cannot be combined with --execute or --apply.',
    };
  }

  const dryRun = hasDryRun || !executeLive;
  return {
    ok: true,
    dryRun,
    executeLive,
    explicitDryRun: hasDryRun,
    source,
    filePath,
  };
}

function buildMigrateLegacyFailurePayload(options: {
  dryRun: boolean;
  source: LegacyArchiveSource;
  status: 'blocked' | 'failed';
  gateAllowed?: boolean;
  failureReason: string;
}) {
  return {
    mode: options.dryRun ? 'dry_run_simulation' : 'live_execution',
    dryRun: options.dryRun,
    source: options.source,
    status: options.status,
    databaseMutated: false,
    gate: {
      allowed: options.gateAllowed ?? false,
      reason: options.failureReason,
    },
    failureReason: options.failureReason,
  };
}

export async function assertLegacyMigrationGate(conn: DatabaseConnection): Promise<LegacyPreflightGateResult> {
  const reconciler = new SchemaReconciler(conn);
  const preflight = await reconciler.inspectPreflight();
  if (!preflight.readyForOperationalCutover) {
    return {
      allowed: false,
      reason:
        `Schema reconciliation has not passed yet (${preflight.blockingReasons.join('; ')}). ` +
        'Run `npx tsx src/server/db/scripts/migrate.ts --reconcile --dry-run` and `--reconcile --apply` first.',
    };
  }

  const migrationManager = new MigrationManager(conn);
  const status = await migrationManager.getStatus({
    schemaVerified: preflight.readyForOperationalCutover,
  });
  if (status.conflicts.length > 0) {
    return {
      allowed: false,
      reason: `Migration conflicts detected: ${status.conflicts.map((c) => c.message).join('; ')}`,
    };
  }
  if (status.pendingVersions.length > 0 || !status.schemaVerified) {
    return {
      allowed: false,
      reason:
        `Pending or unverified SQL migrations detected (historyState=${status.historyState}, ` +
        `pending=${status.pendingVersions.join(', ') || 'none'}). Run schema reconciliation/migration first.`,
    };
  }

  return { allowed: true, reason: null };
}

async function main() {
  const parsed = parseMigrateLegacyCliArgs(process.argv.slice(2));
  if (!parsed.ok) {
    console.log(
      JSON.stringify(
        buildMigrateLegacyFailurePayload({
          dryRun: true,
          source: 'auto',
          status: 'failed',
          failureReason: parsed.error,
        }),
        null,
        2
      )
    );
    console.error(`[MigrateLegacy] ${parsed.error}`);
    process.exitCode = 1;
    return;
  }

  const conn = new DatabaseConnection();
  if (!conn.isConfigured()) {
    const reason =
      'DATABASE_URL is not configured. Refusing to run legacy migration without an explicit Neon PostgreSQL target.';
    console.log(
      JSON.stringify(
        buildMigrateLegacyFailurePayload({
          dryRun: parsed.dryRun,
          source: parsed.source,
          status: 'failed',
          failureReason: reason,
        }),
        null,
        2
      )
    );
    console.error(`[MigrateLegacy] ${reason}`);
    process.exitCode = 1;
    return;
  }

  const connected = await conn.connect();
  if (!connected) {
    const diag = conn.getDiagnostics();
    const reason = `Could not connect to Neon PostgreSQL: ${diag.error || 'Unknown error'}`;
    console.log(
      JSON.stringify(
        buildMigrateLegacyFailurePayload({
          dryRun: parsed.dryRun,
          source: parsed.source,
          status: 'failed',
          failureReason: reason,
        }),
        null,
        2
      )
    );
    console.error(`[MigrateLegacy] ${reason}`);
    process.exitCode = 1;
    return;
  }

  try {
    const gate = await assertLegacyMigrationGate(conn);
    if (!gate.allowed) {
      const reason = gate.reason ?? 'Legacy migration gate blocked execution.';
      console.log(
        JSON.stringify(
          buildMigrateLegacyFailurePayload({
            dryRun: parsed.dryRun,
            source: parsed.source,
            status: 'blocked',
            gateAllowed: false,
            failureReason: reason,
          }),
          null,
          2
        )
      );
      console.error(`[MigrateLegacy] Blocked: ${reason}`);
      process.exitCode = 1;
      return;
    }

    let legacy = null;
    if (parsed.source === 'file') {
      legacy = readLegacyMasterStoreFromFile(parsed.filePath);
    } else if (parsed.source === 'neon') {
      legacy = await readLegacyMasterStoreFromNeon(conn, 'master_store');
    } else {
      legacy =
        (await readLegacyMasterStoreFromNeon(conn, 'master_store')) ??
        readLegacyMasterStoreFromFile(parsed.filePath);
    }

    if (!legacy) {
      const reason = 'No legacy master_store or local snapshot found.';
      console.log(
        JSON.stringify(
          buildMigrateLegacyFailurePayload({
            dryRun: parsed.dryRun,
            source: parsed.source,
            status: 'failed',
            gateAllowed: true,
            failureReason: reason,
          }),
          null,
          2
        )
      );
      console.error(`[MigrateLegacy] ${reason}`);
      process.exitCode = 1;
      return;
    }

    if (!parsed.executeLive && !parsed.explicitDryRun) {
      console.error(
        '[MigrateLegacy] Safe default enabled: running with --dry-run (pass --execute to commit).'
      );
    }

    console.error(
      `[MigrateLegacy] Reading archive (read-only): ${legacy.sourceLabel} (dryRun=${parsed.dryRun})`
    );
    const migrator = new LegacyMigrator(conn);
    const report = await migrator.migrateSnapshot(legacy.snapshot, {
      sourceKey: legacy.sourceLabel,
      dryRun: parsed.dryRun,
    });

    console.log(JSON.stringify(report, null, 2));
  } catch (err) {
    const reason = sanitizeDatabaseErrorMessage(
      err instanceof Error ? err.message : 'Unknown error'
    );
    console.log(
      JSON.stringify(
        buildMigrateLegacyFailurePayload({
          dryRun: parsed.dryRun,
          source: parsed.source,
          status: 'failed',
          failureReason: reason,
        }),
        null,
        2
      )
    );
    console.error('[MigrateLegacy] Failed:', reason);
    process.exitCode = 1;
  } finally {
    await conn.close();
  }
}

const isCliEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  Boolean(process.argv[1]) &&
  /migrateLegacy\.(?:ts|js|mts|mjs)$/.test(process.argv[1]);

if (isCliEntry) {
  void main();
}

