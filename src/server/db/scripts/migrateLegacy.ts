import { DatabaseConnection } from '../connection.ts';
import { MigrationManager } from '../migrationManager.ts';
import {
  readLegacyMasterStoreFromFile,
  readLegacyMasterStoreFromNeon,
} from '../legacy/legacyMasterStoreReader.ts';
import { LegacyMigrator } from '../legacy/legacyMigrator.ts';

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const sourceArg = args.find((a) => a.startsWith('--source='))?.split('=')[1] ?? 'auto';
  const fileArg = args.find((a) => a.startsWith('--file='))?.split('=')[1];

  const conn = new DatabaseConnection();
  if (!conn.isConfigured()) {
    console.error(
      '[MigrateLegacy] DATABASE_URL is not configured. Refusing to run legacy migration without an explicit Neon PostgreSQL target.'
    );
    process.exit(1);
  }

  const migrationManager = new MigrationManager(conn);
  const status = await migrationManager.getStatus();
  if (status.pendingVersions.length > 0) {
    console.error(
      `[MigrateLegacy] Pending SQL migrations detected: ${status.pendingVersions.join(', ')}. ` +
        'Run `npx tsx src/server/db/scripts/migrate.ts` first.'
    );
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
    process.exit(1);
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

main().catch((err) => {
  console.error('[MigrateLegacy] Failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
