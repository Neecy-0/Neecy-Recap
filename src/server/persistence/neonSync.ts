/**
 * LEGACY ARCHIVE ADAPTER (CUT OVER & DISABLED FOR RUNTIME WRITES)
 *
 * `neecap_storage (key = 'master_store')` is preserved strictly as a read-only
 * migration archive. Runtime reads and writes MUST use Neon relational tables via
 * `src/server/db/` and `src/server/persistence/neonPersistenceGateway.ts`.
 */
import { store } from './store.ts';

export function getNeonStatus() {
  const health = store.getDbHealthStatus();
  return {
    configured: health.configured,
    connected: health.connected,
    lastSyncedAt: health.lastWriteAt,
    mode: health.mode,
    transport: health.transport,
    appliedMigrationVersions: health.appliedMigrationVersions,
    pendingMigrationVersions: health.pendingMigrationVersions,
    error: health.error,
  };
}
