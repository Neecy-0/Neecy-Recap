# Changelog

## 2026-12-18 — Neon Schema Dependency Finalization (Raw Archive Protection & External Identity Validation)

### Changed
- **Raw Archive Policy (`src/server/db/rawArchivePolicy.ts`, `src/server/db/repositories/listeningRepository.ts`, `src/server/persistence/store.ts`, `server.ts`, `src/client/views/SettingsView.tsx`, `src/client/lib/api.ts`)**:
  - Added an explicit Raw archive policy: immutable source columns (`id`, `raw_payload`, `source_id`, `source_event_id`, `payload_hash`, `received_at`) can never be updated and only operational columns may change.
  - Removed the ability to clear listening data in local fallback mode and dropped the `ALLOW_RAW_LISTENING_DELETE` escape hatch; `PersistenceStore.clearListeningData()` now always refuses and `DELETE /api/v1/scrobbles` responds `403`. The Settings UI no longer offers a "Delete Listening Data" action.
- **External Entity Identity (`src/server/db/externalEntityPolicy.ts`, `src/server/db/repositories/musicEntityRepository.ts`)**:
  - `linkExternalId()` now validates `entity_type` → target table (`artist→artists`, `album→albums`, `track→tracks`, `release→albums`, `recording→tracks`), requires a real internal UUID that exists in that table, rejects provider IDs / internal UUIDs being mixed, and rejects `release_group` (no internal target table in the Neon schema). Stored identities are never reassigned on conflict.
- **App Settings (`src/server/db/repositories/applicationRepository.ts`)**: preferences read/write strictly through `app_settings.key = 'app_preferences'` via an exported `APP_SETTINGS_PREFERENCES_KEY` constant; no legacy-column fallback exists.
- **Tests (`src/server/db/__tests__/neonSchemaFinalization.test.ts`)**: added FINAL-001…FINAL-007 covering key-value settings, ListenBrainz config + checkpoint hydration, Raw deletion refusal, Raw source-field immutability, Normalized↔Raw linkage with idempotent recovery, external entity identity validation, and a static scan for legacy dependencies. Added `npm test`; `testPostgresAdapter` now simulates the `trg_raw_scrobbles_immutable` trigger for all immutable columns.

## 2026-12-18 — Schema Reconciliation Dependency Ordering, `app_settings` Compatibility & Real PostgreSQL Verification

### Fixed
- **Strict 7-Stage Dependency-Ordered Schema Reconciliation (`src/server/db/schemaReconciler.ts`, `src/server/db/types.ts`)**:
  - Updated `applyReconciliationInTx()` to add all missing columns on pre-existing tables strictly as nullable (`ALTER TABLE ... ADD COLUMN <col> <type>`) before running backfills, preventing `contains null values` errors (such as `app_settings.key`) and preventing PostgreSQL `DEFAULT NOW()` / `DEFAULT 'Unprocessed'` from overwriting historical `ingested_at` timestamps or normalized status during `ADD COLUMN`.
  - Guarded FK & unique index preflight validation against missing tables and missing columns.
  - Switched `raw_scrobbles.payload_hash` backfill to chunked `UNNEST` batch updates.
- **`app_settings` Legacy Compatibility & Conflict Blocking (`src/server/db/schemaReconciler.ts`, `src/server/db/repositories/applicationRepository.ts`)**:
  - Added `inspectAppSettingsCompatibility()` and `backfillAppSettingsInTx()` to deterministically migrate a single legacy configuration row (`listenbrainz_username`, `last_sync_at`, `auto_enrich_on_sync`, `sync_checkpoints`) to `key = 'app_preferences'` while preserving legacy columns/rows untouched, adding safe defaults on legacy `id` columns, and promoting `UNIQUE` / `PRIMARY KEY (key)` cleanly.
  - Halts `app_settings` constraint promotion cleanly as an explicit `conflict_blocker` when multiple unkeyed rows, duplicate keys, or unmappable records exist—never inventing arbitrary keys or deleting rows.
  - Updated `ApplicationRepository.saveSettings()` to `UPDATE` existing `app_preferences` before fallback `INSERT ... ON CONFLICT (key)`.
- **Schema-Safe Raw Inspection & Gated Recovery (`src/server/db/services/rawRecoveryService.ts`)**:
  - Added `inspectRecoveryReadiness()` checking required tables, `raw_scrobbles` / `normalized_scrobbles` columns, and completed `received_at` / `payload_hash` / `source_event_id` backfills.
  - Guarded `inspectUnmatchedRaw()` against missing `artists`, `tracks`, or `raw_scrobbles` columns so `--inspect` succeeds on partial legacy databases.
  - Guarded `recoverUnmatchedRawScrobbles()` to abort safely with clear diagnostics when schema prerequisites are unmet instead of crashing on `r.received_at`.
- **PostgreSQL `pg_constraint` Upgrade Safety (`src/server/db/migrationManager.ts`)**:
  - Queried `pg_constraint` (`contype = 'c'`) instead of `information_schema.table_constraints` during `upgradeTrackingTable()` so PostgreSQL system `NOT NULL` constraints on `PRIMARY KEY (version)` are never targeted (`42P16`).

### Added
- **Real PostgreSQL Integration Suite (`src/server/db/__tests__/pgliteAdapter.ts`, `src/server/db/__tests__/realPostgresReconciliation.test.ts`)**:
  - Added compiled PostgreSQL transport adapter via `@electric-sql/pglite` (dev dependency) and real-PostgreSQL tests (`REALPG-001` through `REALPG-004`) verifying pre-reconciliation `--inspect`, `--status`, `--recover-raw` readiness refusal, `--reconcile --dry-run` rollback, ambiguous `app_settings` conflict blocking, and post-reconciliation immutability/recovery.

## 2026-12-17 — Neon Database Recovery and Schema Adoption

### Added
- **Preflight Schema Inspector & Reconciler (`src/server/db/schemaReconciler.ts`)**:
  - Added read-only `inspectPreflight()` examining `information_schema.tables`, `information_schema.columns`, `pg_indexes`, `table_constraints`, `triggers`, legacy `neecap_storage.master_store` archive size, and pending `raw_scrobbles` compatibility backfills.
  - Added transactional `reconcile({ dryRun })` creating only missing tables/columns, preserving legacy columns (`source_scrobble_id`, `ingested_at`), deterministically backfilling `received_at`, `source_event_id`, `payload_hash`, and `processing_status` without mutating `raw_payload`, validating uniqueness/FK integrity prior to applying constraints/indexes, and recording reconciled `0001`/`0002` migration entries only after full verification.
- **Unmatched Raw Integrity & Recovery (`src/server/db/services/rawRecoveryService.ts`)**:
  - Added `inspectUnmatchedRaw()` and transactional `recoverUnmatchedRawScrobbles({ dryRun })` to diagnose and idempotently normalize unmatched `raw_scrobbles` while keeping `raw_payload` immutable and quarantining malformed rows as `Error` without deleting Raw records.
- **Schema Adoption Test Suite (`src/server/db/__tests__/schemaAdoption.test.ts`)**:
  - Added simulated verification covering the exact legacy database state (3,866 `raw_scrobbles`, 3,824 `normalized_scrobbles`, 42 unmatched Raw records, `neecap_storage.master_store` ~1.14 MB, and legacy `(version, applied_at)` `schema_migrations` with `001_initial_cf_neon`).

### Changed
- **Migration Tracking Compatibility (`src/server/db/migrationManager.ts`)**:
  - Removed silent empty catch fallback on `getAppliedMigrations()`; now queries existing tracking columns safely, preserves `001_initial_cf_neon` as `legacy_applied`, distinguishes `missing` / `legacy_only` / `mixed_adopted` / `v2_current` states, upgrades `schema_migrations` backward-compatibly inside transactions, detects version/checksum conflicts, and blocks unsafe raw `0001_initial_schema.sql` execution when domain tables already exist.
- **CLI & Gateway Guards (`src/server/db/scripts/migrate.ts`, `migrateLegacy.ts`, `src/server/persistence/neonPersistenceGateway.ts`, `src/server/db/legacy/legacyMigrator.ts`)**:
  - Added `--inspect`, `--reconcile` (dry-run default / `--apply`), and `--recover-raw` flags to `migrate.ts`.
  - Gated `migrateLegacy.ts` behind `SchemaReconciler.inspectPreflight().readyForOperationalCutover`, defaulted legacy migration to `--dry-run` unless `--execute` is passed, and separated `conflicts` reporting in `LegacyMigrator`.
  - Hardened `NeonPersistenceGateway.initializeAndVerify()` so legacy-only or unreconciled schemas are never misclassified as verified.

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
