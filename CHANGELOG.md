# Changelog

## 2026-12-17 — Neecap 2.0 Neon Database Persistence Refactor

### Added
- **Database Foundation (`src/server/db/`)**:
  - Transport-agnostic `DatabaseConnection` (`PgPoolTransportAdapter` + custom adapter support) and `TransactionManager` with `BEGIN/COMMIT/ROLLBACK` and nested `SAVEPOINT` support.
  - Versioned manual SQL migrations (`0001_initial_schema.sql`, `0002_operational_indexes_and_audit.sql`) and checksum-validated `MigrationManager` tracking `schema_migrations` (`npx tsx src/server/db/scripts/migrate.ts`).
  - Normalized hybrid relational + JSONB schema across Listening (`ingestion_batches`, `raw_scrobbles`, `normalized_scrobbles`), Music Entity (`areas`, `genres`, `artists`, `albums`, `tracks`, `external_entity_ids`, `artist_genres`), Metadata (`entity_metadata`, `metadata_provenance`, `metadata_refresh_logs`), Sync & Enrichment (`sync_checkpoints`, `sync_jobs`, `enrichment_jobs`, `enrichment_attempts`), Application (`app_settings`, `workspaces`, `workspace_revisions`, `booklets`, `booklet_revisions`), Storage (`storage_objects`, `media_asset_links` for Cloudflare R2 metadata references), and Legacy Migration Audit (`legacy_migration_runs`, `legacy_migration_dead_letter`).
  - Database trigger enforcing permanent immutability of `raw_scrobbles.raw_payload` and ingestion origin columns.
- **Repositories & Domain Persistence Services**:
  - Dedicated repositories (`ListeningRepository`, `MusicEntityRepository`, `MetadataRepository`, `SyncRepository`, `ApplicationRepository`, `StorageRepository`) separating SQL access from domain logic.
  - Domain services (`EntityResolutionService`, `RawIngestionService`, `NormalizationService`, `EnrichmentService`) supporting UUID-first identity reconciliation, atomic batch+checkpoint persistence, independent Raw normalization/reprocessing, provider priority/provenance tracking, and fair `FOR UPDATE SKIP LOCKED` enrichment queues.
- **Legacy Migration & Reconciliation (`src/server/db/legacy/`)**:
  - Strictly read-only `master_store` archive reader (`legacyMasterStoreReader.ts`).
  - Resumable, idempotent, savepoint-isolated `LegacyMigrator` with `legacy_migration_dead_letter` failure recording and `--dry-run` support (`npx tsx src/server/db/scripts/migrateLegacy.ts`).
  - Pre/post `DataReconciliationReport` verifier (`npx tsx src/server/db/scripts/reconcile.ts`).
- **Tests (`src/server/db/__tests__/`)**:
  - Unit, integration, legacy migration, failure-recovery, and concurrency tests.

### Changed
- Cut over `server.ts`, `src/server/persistence/store.ts`, and `src/server/persistence/neonPersistenceGateway.ts` to use Neon relational tables as the authoritative store when `DATABASE_URL` is configured, eliminating runtime reads/writes to `neecap_storage.key = 'master_store'` and startup auto-DDL.
- Preserved `master_store` untouched as a read-only archival source and maintained `local_fallback` compatibility when `DATABASE_URL` is unset.
- Added permanent Raw retention deletion guard on `DELETE /api/v1/scrobbles` when Neon mode is active and added `POST /api/v1/scrobbles/reprocess`.
