import { DatabaseConnection } from '../connection.ts';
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
  const args = process.argv.slice(2);
  const executeLive = args.includes('--execute') || args.includes('--apply');
  const dryRun = args.includes('--dry-run') || !executeLive;
  const sourceArg = args.find((a) => a.startsWith('--source='))?.split('=')[1] ?? 'auto';
  const fileArg = args.find((a) => a.startsWith('--file='))?.split('=')[1];

  const conn = new DatabaseConnection();
  if (!conn.isConfigured()) {
    console.error(
      '[MigrateLegacy] DATABASE_URL is not configured. Refusing to run legacy migration without an explicit Neon PostgreSQL target.'
    );
    process.exit(1);
  }

  const gate = await assertLegacyMigrationGate(conn);
  if (!gate.allowed) {
    console.error(`[MigrateLegacy] Blocked: ${gate.reason}`);
    await conn.close();
    process.exit(1);
  }

  let legacy = null;
  if (sourceArg === 'file') {
    legacy = readLegacyMasterStoreFromFile(fileArg);
  } else if (sourceArg === 'neon') {
    legacy = await readLegacyMasterStoreFromNeon(conn, 'master_store');
  } else {
    legacy =
      (await readLegacyMasterStoreFromNeon(conn, 'master_store')) ??
      readLegacyMasterStoreFromFile(fileArg);
  }

  if (!legacy) {
    console.error('[MigrateLegacy] No legacy master_store or local snapshot found.');
    await conn.close();
    process.exit(1);
  }

  if (!executeLive && !args.includes('--dry-run')) {
    console.log('[MigrateLegacy] Safe default enabled: running with --dry-run (pass --execute to commit).');
  }

  console.log(`[MigrateLegacy] Reading archive (read-only): ${legacy.sourceLabel} (dryRun=${dryRun})`);
  const migrator = new LegacyMigrator(conn);
  const report = await migrator.migrateSnapshot(legacy.snapshot, {
    sourceKey: legacy.sourceLabel,
    dryRun,
  });

  console.log(JSON.stringify(report, null, 2));
  await conn.close();
}

const isCliEntry = process.argv[1]?.endsWith('migrateLegacy.ts') || process.argv[1]?.endsWith('migrateLegacy.js');
if (isCliEntry) {
  main().catch((err) => {
    console.error('[MigrateLegacy] Failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

