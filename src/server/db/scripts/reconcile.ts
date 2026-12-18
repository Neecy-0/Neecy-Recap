import { DatabaseConnection } from '../connection.ts';
import {
  readLegacyMasterStoreFromFile,
  readLegacyMasterStoreFromNeon,
} from '../legacy/legacyMasterStoreReader.ts';
import { generateReconciliationReport } from '../legacy/reconcile.ts';

async function main() {
  const args = process.argv.slice(2);
  const sourceArg = args.find((a) => a.startsWith('--source='))?.split('=')[1] ?? 'auto';
  const fileArg = args.find((a) => a.startsWith('--file='))?.split('=')[1];

  const conn = new DatabaseConnection();
  if (!conn.isConfigured()) {
    console.error('[Reconcile] DATABASE_URL is not configured.');
    process.exit(1);
  }

  const legacy =
    sourceArg === 'file'
      ? readLegacyMasterStoreFromFile(fileArg)
      : sourceArg === 'neon'
      ? await readLegacyMasterStoreFromNeon(conn, 'master_store')
      : (await readLegacyMasterStoreFromNeon(conn, 'master_store')) ??
        readLegacyMasterStoreFromFile(fileArg);

  if (!legacy) {
    console.error('[Reconcile] No legacy master_store or local snapshot found.');
    process.exit(1);
  }

  const report = await generateReconciliationReport(conn, legacy.snapshot);
  console.log(JSON.stringify(report, null, 2));
  await conn.close();
}

main().catch((err) => {
  console.error('[Reconcile] Failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
