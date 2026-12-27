# AI Module Phase 5 — changed files (Integration Testing)

Extract at the repository root. All paths are relative to the repo root.
No database migration, DDL, commit, or deployment is included.

| Status | Path |
| --- | --- |
| added | `src/server/ai/index.ts` |
| added | `src/server/ai/__tests__/aiPhase5.test.ts` |
| modified | `src/server/ai/application/aiService.ts` |
| modified | `CHANGELOG.md` |
| modified | `CHANGED_FILES.md` |

# AI Module Phase 3/4 Review — changed files

Extract at the repository root. All paths are relative to the repo root.
No database migration, DDL, commit, or deployment is included.

| Status | Path |
| --- | --- |
| removed | `src/server/ai/queue/aiQueue.ts` |
| removed | `src/server/ai/application/runAiBatch.ts` |
| added | `src/server/ai/__tests__/aiTasks.test.ts` |
| modified | `src/server/ai/application/aiService.ts` |
| modified | `src/server/ai/composition/createAiRuntime.ts` |
| modified | `src/server/ai/tasks/genreClassify.ts` |
| modified | `src/server/ai/tasks/bookletSummary.ts` |
| modified | `src/server/ai/tasks/translateBooklet.ts` |
| modified | `src/server/ai/tasks/metadataCorrection.ts` |
| modified | `src/server/ai/validation/validateTaskOutput.ts` |
| modified | `CHANGELOG.md` |
| modified | `CHANGED_FILES.md` |

# AI Module Phase 4 — changed files (Task Implementations)
# AI Module Phase 3 — changed files (Runtime Infrastructure)

Extract at the repository root. All paths are relative to the repo root.
No database migration, DDL, commit, or deployment is included.

| Status | Path |
| --- | --- |
| added | `src/server/ai/composition/createAiRuntime.ts` |
| added | `src/server/ai/cache/r2Cache.ts` |
| added | `src/server/ai/queue/aiQueue.ts` |
| added | `src/server/ai/usage/usageTracker.ts` |
| added | `src/server/ai/application/aiService.ts` |
| added | `src/server/ai/application/runAiBatch.ts` |
| modified | `CHANGELOG.md` |
| modified | `CHANGED_FILES.md` |

# AI Module Contract — changed files (CAI_ MODULE.md)

Extract at the repository root. All paths are relative to the repo root.
No database migration, DDL, commit, or deployment is included. This section records the contract files only.

| Status | Path |
| --- | --- |
| added | `CAI_ MODULE.md` |
| added | `AGENTS.md` |
| modified | `CHANGELOG.md` |
| modified | `CHANGED_FILES.md` |

# AI Module Phase 2 — changed files (Provider Adapters and Conditional Fallback)

Extract at the repository root. All paths are relative to the repo root.
No database migration, DDL, commit, or deployment is included.

| Status | Path |
| --- | --- |
| added | `src/server/ai/providers/presets.ts` |
| added | `src/server/ai/providers/gemini.ts` |
| added | `src/server/ai/providers/openAiCompatible.ts` |
| added | `src/server/ai/providers/workersAi.ts` |
| added | `src/server/ai/providers/fallback.ts` |
| added | `src/server/ai/providers/index.ts` |
| modified | `CHANGELOG.md` |
| modified | `CHANGED_FILES.md` |

# AI Module Phase 1 — changed files (Ports and Validation Contracts)

Extract at the repository root. All paths are relative to the repo root.
No database migration, DDL, commit, or deployment is included.

| Status | Path |
| --- | --- |
| added | `src/server/ai/ports/aiProvider.ts` |
| added | `src/server/ai/ports/aiTask.ts` |
| added | `src/server/ai/ports/aiCachePort.ts` |
| added | `src/server/ai/ports/budgetPort.ts` |
| added | `src/server/ai/ports/errors.ts` |
| added | `src/server/ai/validation/validateTaskInput.ts` |
| added | `src/server/ai/validation/validateTaskOutput.ts` |
| modified | `src/server/ai/aiJobService.ts` |
| modified | `src/server/ai/aiCache.ts` |
| modified | `CHANGELOG.md` |
| modified | `CHANGED_FILES.md` |

# AI Module Phase 0 Audit — changed files

Extract at the repository root. All paths are relative to the repo root.
No database migration, DDL, commit, or deployment is included.

| Status | Path |
| --- | --- |
| added | `docs/ai-phase0-audit.md` |
| modified | `CHANGELOG.md` |
| modified | `CHANGED_FILES.md` |

# Batch G — changed files (AI batch runner and cache, infrastructure only)

Extract at the repository root. All paths are relative to the repo root.
No database migration, DDL, commit, or deployment is included. This section records the contract files only.

| Status | Path |
| --- | --- |
| added | `CAI_ MODULE.md` |
| added | `AGENTS.md` |
| modified | `CHANGELOG.md` |
| modified | `CHANGED_FILES.md` |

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
