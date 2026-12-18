# Batch G — changed files (AI batch runner and cache, infrastructure only)

Extract at the repository root. All paths are relative to the repo root.
No database migration, DDL, or wrangler binding is included.

| Status | Path |
| --- | --- |
| added | `src/server/ai/aiJobService.ts` |
| added | `src/server/ai/aiCache.ts` |
| added | `src/server/ai/__tests__/aiJobService.test.ts` |
| modified | `package.json` |
| modified | `CHANGELOG.md` |
| modified | `CHANGED_FILES.md` |

# Batch F — changed files (R2 artwork cache, registry first)

Extract at the repository root. All paths are relative to the repo root.
No database migration or DDL is included: `storage_objects` and its unique key already exist in 0001.

| Status | Path |
| --- | --- |
| added | `src/server/domain/artworkCache.ts` |
| added | `src/server/platform/workerBindings.ts` |
| added | `src/server/domain/__tests__/artworkCache.test.ts` |
| modified | `src/server/app.ts` |
| modified | `worker/index.ts` |
| modified | `src/server/persistence/neonPersistenceGateway.ts` |
| modified | `src/server/persistence/store.ts` |
| modified | `package.json` |
| modified | `CHANGELOG.md` |
| modified | `CHANGED_FILES.md` |

# Batch D — changed files (Cron Trigger slice for queued jobs)

Extract at the repository root. All paths are relative to the repo root.
No database migration, DDL, or Neon data change is included (the `queued` status already exists in `sync_jobs`).

| Status | Path |
| --- | --- |
| added | `worker/scheduled.ts` |
| added | `worker/__tests__/scheduled.test.ts` |
| modified | `worker/index.ts` |
| modified | `wrangler.jsonc` |
| modified | `src/server/db/__tests__/workerRuntime.test.ts` |
| modified | `src/server/db/repositories/syncRepository.ts` |
| modified | `src/server/persistence/neonPersistenceGateway.ts` |
| modified | `src/server/persistence/store.ts` |
| modified | `package.json` |
| modified | `CHANGELOG.md` |
| modified | `CHANGED_FILES.md` |

# Batch C — changed files (budget-aware stopping and checkpoints)

Extract at the repository root. All paths are relative to the repo root.
No database migration, DDL, or Neon data change is included.

| Status | Path |
| --- | --- |
| added | `src/server/domain/__tests__/budgetStop.test.ts` |
| modified | `src/server/domain/scrobbleSyncService.ts` |
| modified | `src/server/db/services/enrichmentWorker.ts` |
| modified | `.env.example` |
| modified | `package.json` |
| modified | `CHANGELOG.md` |
| modified | `CHANGED_FILES.md` |

# Batch B — changed files (budgeted provider calls, queue-only Workers endpoints)

Extract at the repository root. All paths are relative to the repo root.
No database migration, DDL, or Neon data change is included.

| Status | Path |
| --- | --- |
| added | `src/server/integrations/__tests__/budgetErrors.test.ts` |
| modified | `src/server/app.ts` |
| modified | `src/server/integrations/musicbrainz.ts` |
| modified | `src/server/integrations/listenbrainz.ts` |
| modified | `src/server/integrations/theaudiodb.ts` |
| modified | `src/server/integrations/providerErrors.ts` |
| modified | `src/server/db/services/enrichmentWorker.ts` |
| modified | `package.json` |
| modified | `CHANGELOG.md` |
| modified | `CHANGED_FILES.md` |

# Batch E — changed files (GitHub Actions automation)

Extract at the repository root. All paths are relative to the repo root.
No database migration, DDL, or Neon data change is included.

| Status | Path |
| --- | --- |
| modified | `scripts/scrobble-sync.ts` |
| modified | `scripts/metadata-enrichment.ts` |
| modified | `.github/workflows/scrobble-sync.yml` |
| modified | `.github/workflows/metadata-enrichment.yml` |
| modified | `CHANGELOG.md` |
| modified | `CHANGED_FILES.md` |

# Batch A — changed files (Workers subrequest budget)

Extract at the repository root. All paths are relative to the repo root.
No database migration, DDL, or Neon data change is included.

| Status | Path |
| --- | --- |
| added | `src/server/platform/subrequestBudget.ts` |
| added | `src/server/platform/budgetedFetch.ts` |
| added | `src/server/platform/__tests__/subrequestBudget.test.ts` |
| modified | `src/server/db/connection.ts` |
| modified | `src/server/persistence/store.ts` |
| modified | `worker/index.ts` |
| modified | `package.json` |
| modified | `CHANGELOG.md` |
| modified | `CHANGED_FILES.md` |

# Neon Schema Finalization — changed files

Extract at the repository root. All paths are relative to the repo root.
No database migration, DDL, or Neon data change is included.

| Status | Path |
| --- | --- |
| added | `src/server/db/rawArchivePolicy.ts` |
| added | `src/server/db/externalEntityPolicy.ts` |
| added | `src/server/db/__tests__/neonSchemaFinalization.test.ts` |
| modified | `src/server/db/repositories/listeningRepository.ts` |
| modified | `src/server/db/repositories/musicEntityRepository.ts` |
| modified | `src/server/db/repositories/applicationRepository.ts` |
| modified | `src/server/db/repositories/index.ts` |
| modified | `src/server/persistence/store.ts` |
| modified | `server.ts` |
| modified | `src/client/lib/api.ts` |
| modified | `src/client/views/SettingsView.tsx` |
| modified | `src/server/db/__tests__/testPostgresAdapter.ts` |
| modified | `package.json` |
| modified | `CHANGELOG.md` |
| modified | `.gitignore` |
