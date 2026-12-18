import { defaultDatabaseConnection, sanitizeDatabaseErrorMessage } from '../connection.ts';
import { MigrationManager } from '../migrationManager.ts';
import { SchemaReconciler } from '../schemaReconciler.ts';
import { RawRecoveryService } from '../services/rawRecoveryService.ts';

async function main() {
  const args = new Set(process.argv.slice(2));
  const statusOnly = args.has('--status');
  const inspectOnly = args.has('--inspect');
  const reconcileMode = args.has('--reconcile');
  const recoverRawMode = args.has('--recover-raw');
  const applyChanges = args.has('--apply') || args.has('--execute');
  const dryRun = args.has('--dry-run') || !applyChanges;

  if (!defaultDatabaseConnection.isConfigured()) {
    console.error(
      '[Migrate] DATABASE_URL is not configured. Set DATABASE_URL in environment before running manual migrations.'
    );
    process.exitCode = 1;
    return;
  }

  const connected = await defaultDatabaseConnection.connect();
  if (!connected) {
    const diag = defaultDatabaseConnection.getDiagnostics();
    console.error('[Migrate] Could not connect to Neon PostgreSQL:', diag.error || 'Unknown error');
    process.exitCode = 1;
    return;
  }

  const manager = new MigrationManager(defaultDatabaseConnection);
  const reconciler = new SchemaReconciler(defaultDatabaseConnection);
  const recoveryService = new RawRecoveryService(defaultDatabaseConnection);

  try {
    if (statusOnly) {
      const preflight = await reconciler.inspectPreflight();
      const status = await manager.getMigrationStatus({
        schemaVerified: preflight.readyForOperationalCutover,
      });
      console.log(
        JSON.stringify(
          {
            historyState: status.historyState,
            schemaVerified: status.schemaVerified,
            trackingTableExists: status.trackingTableExists,
            trackingColumns: status.trackingColumns,
            hasLegacyHistory: status.hasLegacyHistory,
            legacyRecords: status.legacyRecords,
            conflicts: status.conflicts,
            available: status.available.map((m) => ({
              version: m.version,
              name: m.name,
              checksum: m.checksum,
            })),
            applied: status.applied.map((m) => ({
              version: m.version,
              name: m.name,
              status: m.status,
              is_legacy: Boolean(m.is_legacy),
              applied_at: m.applied_at,
            })),
            pending: status.pending.map((m) => ({ version: m.version, name: m.name })),
            preflight,
          },
          null,
          2
        )
      );
      return;
    }

    if (inspectOnly) {
      const preflight = await reconciler.inspectPreflight();
      const hasListeningTables =
        preflight.existingTables.includes('raw_scrobbles') &&
        preflight.existingTables.includes('normalized_scrobbles');
      const unmatchedBreakdown = hasListeningTables
        ? await recoveryService.inspectUnmatchedRaw()
        : null;
      const status = await manager.getMigrationStatus({
        schemaVerified: preflight.readyForOperationalCutover,
      });
      console.log(
        JSON.stringify(
          {
            migrationStatus: {
              historyState: status.historyState,
              schemaVerified: status.schemaVerified,
              legacyRecords: status.legacyRecords,
              conflicts: status.conflicts,
              pendingVersions: status.pending.map((p) => p.version),
            },
            preflight,
            unmatchedRawBreakdown: unmatchedBreakdown,
          },
          null,
          2
        )
      );
      return;
    }

    if (reconcileMode) {
      const result = await reconciler.reconcile({ dryRun });
      console.log(JSON.stringify(result, null, 2));
      if (!dryRun && !result.verified) {
        process.exitCode = 1;
      }
      return;
    }

    if (recoverRawMode) {
      const recovery = await recoveryService.recoverUnmatchedRawScrobbles({ dryRun });
      console.log(JSON.stringify(recovery, null, 2));
      return;
    }

    const result = await manager.runPendingMigrations();
    console.log(JSON.stringify(result, null, 2));
    if (result.failed) {
      process.exitCode = 1;
    }
  } catch (err) {
    console.error(
      '[Migrate] Migration execution aborted:',
      sanitizeDatabaseErrorMessage(err instanceof Error ? err.message : 'Unknown error')
    );
    process.exitCode = 1;
  } finally {
    await defaultDatabaseConnection.close();
  }
}

void main();

