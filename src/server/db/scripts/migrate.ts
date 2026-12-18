import { defaultDatabaseConnection, sanitizeDatabaseErrorMessage } from '../connection.ts';
import { MigrationManager } from '../migrationManager.ts';

async function main() {
  const args = new Set(process.argv.slice(2));
  const statusOnly = args.has('--status');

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

  try {
    if (statusOnly) {
      const status = await manager.getMigrationStatus();
      console.log(
        JSON.stringify(
          {
            available: status.available.map((m) => ({
              version: m.version,
              name: m.name,
              checksum: m.checksum,
            })),
            applied: status.applied.map((m) => ({
              version: m.version,
              name: m.name,
              status: m.status,
              applied_at: m.applied_at,
            })),
            pending: status.pending.map((m) => ({ version: m.version, name: m.name })),
          },
          null,
          2
        )
      );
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
