# Changelog

## 2026-12-27 — Phase 5: AI Integration Testing

### Added
- **`src/server/ai/index.ts`**: Public API barrel exporting contracts, tasks, providers, composition, application services, cache, usage tracking, and validation.
- **`src/server/ai/__tests__/aiPhase5.test.ts`**: 17 integration tests covering fallback behavior, structured output, cache invalidation, request limits, idempotency, metadata integrity, booklet consistency, and `runTaskById` composition wiring.

### Fixed
- **`src/server/ai/application/aiService.ts`**: cache input hash now uses `JSON.stringify(decodedInput)` instead of `String(decodedInput)` so objects hash to distinct keys (previously all objects hashed to `"[object Object]"`).

### Verified
- `tsc --noEmit` passes.
- All 44 AI tests pass (7 aiJobService + 20 aiTasks + 17 aiPhase5).
- Rules A–E still apply.

## 2026-12-27 — Phase 3/4 Review: Remove Unused Queue, Wire Tasks

### Removed
- **`src/server/ai/queue/aiQueue.ts`**: unused in-memory queue (nothing imported it). Idempotency contract (rule D) is expressed through the existing `enrichment_jobs` PostgreSQL queue and `enrichmentWorker.ts` lease pattern instead.
- **`src/server/ai/application/runAiBatch.ts`**: redundant with `aiJobService.ts` batch logic. Replaced by `runTaskBatch` in `aiService.ts`, which runs each input through `runTask`.

### Changed
- **`src/server/ai/application/aiService.ts`**: added `runTaskBatch` (batch helper) and `BatchResult`/`BatchItemResult`/`BatchOptions` types. Reuses `runTask` per input; budget exhaustion leaves remaining items pending.
- **`src/server/ai/composition/createAiRuntime.ts`**: wires all four tasks into `AiRuntime.tasks` (a `Map` keyed by task id) and exports `runTaskById(runtime, taskId, input)` to invoke any registered task by id.
- **`src/server/ai/validation/validateTaskOutput.ts`**: cached values stored as JSON strings are now parsed before schema validation.
- **Task modules** (`genreClassify`, `bookletSummary`, `translateBooklet`, `metadataCorrection`): pass `validationRules` to `validateTaskInput` so required-field checks run; batch functions return `BatchResult`; use `runTaskBatch` instead of deleted `runAiBatch`.

### Verified
- `tsc --noEmit` passes.
- `aiJobService.test.ts` AI-1..AI-7 all pass.
- `aiTasks.test.ts` 20 tests pass (task contracts, validation, pipeline, batch, `runTaskById`, budget stop).
- Rules A–E still apply.

## 2026-12-27 — Phase 4: AI Task Implementations

### Added
- **`src/server/ai/tasks/genreClassify.ts`**: genreClassify task — classifies a track's main genre and sub-genre with confidence. Input: `{ trackName, artistName, albumName?, existingMainGenre?, existingSubGenre? }`. Output: `{ mainGenre, subGenre, confidence }`. Requires structuredOutput: true.
- **`src/server/ai/tasks/bookletSummary.ts`**: bookletSummary task — summarizes booklet aggregated data into narrative text. Input: `{ periodLabel, totals, topArtists, topTracks, topGenres, rhythm? }`. Output: `{ summary, highlights }`. Requires structuredOutput: true.
- **`src/server/ai/tasks/translateBooklet.ts`**: translateBooklet task — translates booklet text content to a target language. Input: `{ text, targetLanguage, sourceLanguage? }`. Output: `{ translatedText, sourceLanguage }`. Requires structuredOutput: true.
- **`src/server/ai/tasks/metadataCorrection.ts`**: metadataCorrection task — corrects a single metadata field value. Input: `{ field, currentValue, context? }`. Output: `{ correctedValue, reason, confidence }`. Requires structuredOutput: true.
- **`src/server/ai/tasks/index.ts`**: Task registry — exports all four tasks and a `TASKS` map keyed by task id.

### Design
- Each task defines input/output schemas (encode/decode/parse), request limits, and validation rules per the `AiTask` port contract.
- Each task exposes `run<TaskName>` (single input via `runTask`) and `run<TaskName>Batch` (multiple inputs via `runAiBatch`).
- Model IDs come from presets (not hardcoded in tasks). Tasks never access the database or know concrete providers.
- Input validation runs before the provider call; output validation runs before caching. AI output is never final until it passes validation.

### Verified
- `tsc --noEmit` passes.
- `aiJobService.test.ts` AI-1..AI-7 all pass.
- Rules A–E still apply: budgetPort bridges to subrequestBudget (A); contract key format (B); r2Cache is `AiCachePort` only (C); queue idempotency contract (D); `genreClassifier.ts` untouched (E).

## 2026-12-27 — Phase 3: AI Runtime Infrastructure

### Added
- **`src/server/ai/composition/createAiRuntime.ts`**: Composition layer — the only place that reads environment and assembles providers, cache, budget, and usage tracking. Providers never read `process.env` directly; config is injected.
- **`src/server/ai/cache/r2Cache.ts`**: R2-backed `AiCachePort` adapter (get/put only). No dependency on Gemini, OpenRouter, or Workers AI (rule C). Best-effort reads/writes under the `ai/` prefix of the artwork bucket.
- **`src/server/ai/queue/aiQueue.ts`**: In-memory AI job queue with idempotency contract (rule D): stable job ID (UUID), idempotency-key deduplication, lease/ownership with atomic validation, retry with exponential backoff, dead-letter handling, and lease-expiry recovery after consumer failure. Follows the `enrichmentWorker.ts` lease pattern.
- **`src/server/ai/usage/usageTracker.ts`**: Usage tracking — records tokens, latency, provider, and task per completed AI request. Bounded ring buffer; no monetary budget.
- **`src/server/ai/application/aiService.ts`**: Application service for single-task execution: validate input → provider → validate output → cache → track usage. AI output is never final until it passes validation.
- **`src/server/ai/application/runAiBatch.ts`**: Batch application service — runs one task over many inputs through `aiService`, respecting the invocation budget. One failure does not stop the batch; budget exhaustion leaves remaining items pending.

### Modified
- **`src/server/ai/application/aiService.ts`**: imports `aiCacheKey` from `aiCachePort.ts` (contract key format: `ai:<taskId>:v<taskVersion>:p<promptVersion>:s<schemaVersion>:<inputHash>`).

### Verified
- `tsc --noEmit` passes.
- `aiJobService.test.ts` AI-1..AI-7 all pass.
- Rules A–E applied: budgetPort bridges to subrequestBudget (A); cache key includes task/version/prompt/schema/input hash (B); r2Cache is `AiCachePort` only with no provider dependency (C); queue has stable job ID + idempotency key + lease/ownership + retry + dead-letter + recovery (D); `genreClassifier.ts` untouched (E).

## 2026-12-27 — Phase 2: AI Provider Adapters and Conditional Fallback

### Added
- **`src/server/ai/providers/presets.ts`**: Per-task model presets (model ID, provider preference, capabilities, prompt/schema versions). Model IDs are open items — not hardcoded in tasks.
- **`src/server/ai/providers/gemini.ts`**: Gemini native API adapter. Auth via GEMINI_API_KEY (injected by composition layer). Normalized response output.
- **`src/server/ai/providers/openAiCompatible.ts`**: OpenRouter (OpenAI-compatible) adapter. Auth via OPENROUTER_API_KEY.
- **`src/server/ai/providers/workersAi.ts`**: Cloudflare Workers AI adapter. Uses WORKERS_AI_BINDING, no extra API key.
- **`src/server/ai/providers/fallback.ts`**: Conditional fallback provider (Gemini → OpenRouter → Workers AI). Error classification per contract 6.1: config/input errors stop without fallback; transient errors retry then fall back; unsupported capability skips provider; budget exhaustion stops request. Capability gating per task requirements.
- **`src/server/ai/providers/index.ts`**: Provider registry exports.

### Verified
- `tsc --noEmit` passes.
- `aiJobService.test.ts` AI-1..AI-7 all pass.
- Rules A–E applied: budgetPort bridges to subrequestBudget (A); presets separate model config from tasks (E-compatible); r2Cache is AiCachePort only with no provider dependency (C).

## 2026-12-27 — Phase 1: AI Module Ports and Validation Contracts

### Added
- **`src/server/ai/ports/aiProvider.ts`**: `AiProvider`, `AiProviderCapabilities`, `AiCompletionRequest`, `AiCompletionResult` contracts.
- **`src/server/ai/ports/aiTask.ts`**: `AiTask` contract (id, version, schemas, prompt version, model config, capabilities, limits, validation rules).
- **`src/server/ai/ports/aiCachePort.ts`**: `AiCachePort` plus contract key format `ai:<taskId>:v<taskVersion>:p<promptVersion>:s<schemaVersion>:<inputHash>` and invalidation policy (rule B).
- **`src/server/ai/ports/budgetPort.ts`**: request-limit guard + usage accounting bridging to `subrequestBudget.ts` AI reserve; no second limit system (rule A).
- **`src/server/ai/ports/errors.ts`**: AI error types (`AiConfigurationError`, `AiInputError`, `AiOutputError`, `AiProviderError`, `AiUnsupportedCapabilityError`, `AiBudgetExceededError`).
- **`src/server/ai/validation/validateTaskInput.ts`**: input validation treating external input as untrusted.
- **`src/server/ai/validation/validateTaskOutput.ts`**: output validation; failed validation is not stored as final result.

### Modified
- **`src/server/ai/aiJobService.ts`**: budget routed through `budgetPort` (rule A); imports aligned to new ports.
- **`src/server/ai/aiCache.ts`**: contract key format support via `buildCacheKey`; backward-compatible `aiCacheKey` kept for existing tests; budget routed through `budgetPort` (rule B); `r2Cache.ts` responsibility clarified as `AiCachePort` only, no provider dependency (rule C).
- **`docs/ai-phase0-audit.md`**: unchanged (Phase 0 report).

### Verified
- `tsc --noEmit` passes.
- `aiJobService.test.ts` AI-1..AI-7 all pass.
- `genreClassifier.ts` untouched (rule E); deterministic and AI task remain separate.

## 2026-12-27 — Phase 0: AI Module Audit Report

### Added
- **`docs/ai-phase0-audit.md`**: Phase 0 audit report covering existing-component inventory, gap analysis, dependency map, file change proposal, and CPU/execution risk assessment for `src/server/ai/`. Finds ports, tasks, providers, composition, application services, validation, observability, and queue integration missing; `aiJobService.ts`, `aiCache.ts`, `subrequestBudget.ts`, DB schema, and enrichment worker present as reusable infrastructure.

### Governance
- Per the contract: no automatic repo changes, no commit, no deployment, no production database change, and no change to existing persistence contracts (ListenBrainz, MusicBrainz, CAA). Implementation begins only after the Phase 0 repository audit.

## 2026-12-27 — AI Module Contract (CAI_ MODULE.md)

### Added
- **`CAI_ MODULE.md`**: Technical architecture and implementation contract for the Neecap AI module (`src/server/ai/`). Defines provider-independent ports, three providers (Gemini, OpenRouter, Cloudflare Workers AI) with conditional fallback, four tasks (genre classification, booklet summary, translate booklet, metadata correction), R2 cache via AiCachePort, Neon job status/usage logs, Cloudflare Queues execution, request-level limits with usage tracking, and security/data integrity rules.
- **`AGENTS.md`**: Agent instructions referencing `CAI_ MODULE.md` as the binding contract for the AI module implementation.
- **`CHANGED_FILES.md`**: New section listing files added by this contract.

### Governance
- Per the contract: no automatic repo changes, no commit, no deployment, no production database change, and no change to existing persistence contracts (ListenBrainz, MusicBrainz, CAA). Implementation begins only after the Phase 0 repository audit.

## 2026-12-22 — P1 Button Motion (Impeccable Motion Audit)

### Added
- **`src/index.css`**: press feedback for every enabled `<button>`: 120ms `cubic-bezier(0.16, 1, 0.3, 1)` transitions on color/background/border/opacity/transform/scale/translate, and `scale: 0.95; translate: 0 1px` while `:active`. `.motion-menu-in` (160ms fade + 4px rise) animates menu entrance.
- **`src/index.css`**: reduced-motion block keeps 100ms color/opacity feedback on buttons, removes the press scale/translate, and stops looping animations after one cycle.

### Changed
- **All buttons**: press feedback and shared transition are now global, so buttons without a motion class are covered too (booklet controls, dashboard, explorer, workbench, settings, pagination, table sort headers, icon buttons).
- **Booklet Export dropdown** (`BookletReader.tsx`): menu panel uses the `.motion-menu-in` entrance animation.
- **`DESIGN.md`**: Motion section updated with the global button rules and reduced-motion behavior.

### Verified
- `npm run lint` (`tsc --noEmit`) passed; `npm run build` passed (existing >500 kB chunk warning only).
- Not run: browser interaction check for the new hover/active/menu motion.
- Not changed: colors, layout, tokens, `useIsDarkTheme()`, light/dark behavior.

## 2026-12-22 — Booklet Dark Mode Corrections (Iteration 1)

### Fixed
- **`src/client/components/booklet/PeriodSelector.tsx`**:
  - Generate Booklet button now uses `palette.accentDark` with `#141311` text in dark mode (`palette.accentLight` / `#FBF9F4` kept in light mode) via the existing `useIsDarkTheme()` hook.
  - "Selection updated" notice now switches to `#E38D6F` in dark mode; the inline `palette.secondaryLight` style can no longer override dark mode.
- **`src/client/components/booklet/BookletReader.tsx`**: Export button now uses `palette.accentDark` with `#141311` text in dark mode; light mode and export handlers unchanged.
- **`src/client/components/booklet/BookletTabs.tsx`**: active tab bottom border now uses `palette.accentDark` in dark mode (`palette.accentLight` in light mode); border size and inactive tab styles unchanged.

### Verified
- `npm run lint` (`tsc --noEmit`) passed; `npm run build` passed (existing >500 kB chunk warning only).
- Browser check on `/booklet` (Weekly Week 50) in light and dark mode: Generate and Export produce the booklet; Export Current View succeeds.
- Measured contrast after fix: dark notice `#E38D6F` on `#181714` = 7.09:1; dark active tab border `#8FB1E9` on `#22201C` = 7.46:1; dark Generate/Export `#141311` on `#8FB1E9` = 8.52:1; light button 8.84:1; light notice 5.05:1.
- Not changed: visual design tokens, `BookletCharts.tsx` paper shade (`#1A1916`), palette files, CSS variables.

## 2026-12-19 — Full SQL Read Pushdown for 40k+ Datasets (Fase D Option B)

### Added
- **`src/server/db/repositories/listeningReadRepository.ts`**: strictly parameterized SQL read repository using only existing schema tables/columns (zero migrations, zero `raw_scrobbles` payload reads, allowlisted dimensions/sorts, escaped `LIKE` filters, and trailing `$tz::text` parameter binding):
  - `getPaginatedScrobbles()` (`ORDER BY ... LIMIT/OFFSET` + `COUNT(*)`).
  - `computeDataStatus()` (single aggregate with `FILTER (WHERE ...)` and `artists`/`albums` dimension fallback joins + grouped source counts).
  - `computeDashboardSummary()` (SQL totals, daily/hourly buckets via `AT TIME ZONE`, top artist/track/album/genre with targeted artwork lookups, recent 15 rows, SQL `dataStatus`).
  - `executeDataQuery()` (parameterized filters, 16 allowlisted dimensions, `GROUP BY` buckets/daily distributions, top-28 `links`, top-8×6 `hierarchy`, summary counts; JS post-processing only on compact bucket arrays for transformations/quartiles/collation).
  - `getBookletAvailablePeriods()` (distinct Makassar `year`/`iso_year` + `MIN/MAX`).
  - `getBookletWindowData()` (loads only `[period]` + `[previousPeriod]` rows, scoped `artists`/`albums`, and distinct prior artist keys).

### Changed
- **`src/server/persistence/neonPersistenceGateway.ts`**:
  - Added `includeListening?: boolean` (default `true`) and `normalizedCount?: number` on `loadHydratedProjection()`, skipping full `normalized_scrobbles`, `artists`, `albums`, `tracks`, and `external_entity_ids` hydration when `includeListening: false`.
  - Exposed gateway read methods delegating to `ListeningReadRepository`.
- **`src/server/persistence/store.ts`**:
  - Updated `refreshFromNeon()` to call `loadHydratedProjection({ includeRaw: false, includeListening: false })` so startup and 30-second Workers refreshes transfer only operational state + counts (~0.2 KB on 40k rows).
  - Added `normalizedCountOverride`, `getNormalizedScrobbleCount()`, and `*FromDb()` read helpers (returning `null` in `local_fallback`).
- **`src/server/domain/booklet/bookletAggregationService.ts` & `src/server/domain/booklet/bookletService.ts`**:
  - Added optional `priorKnownArtistsOverride` to `aggregateBookletData()` to reuse existing editorial/narrative logic with zero duplication.
  - Exported `getBookletAvailablePeriodsAsync()` and `generateBookletReportAsync()`.
- **`src/server/domain/dataEngine.ts` & `src/server/app.ts`**:
  - Exported `computeDataStatusAsync()`, `computeDashboardSummaryAsync()`, `executeDataQueryAsync()`, and `getPaginatedScrobblesAsync()` (with JS fallback for `local_fallback`), and wired all read/status API routes to them.

### Tests & Benchmarks
- Updated `ST-4` in `src/server/persistence/__tests__/storeNeonLifecycle.test.ts` to assert `{ includeRaw: false, includeListening: false }`, empty `rawScrobbles`/`normalizedScrobbles`, and preserved `rawCount`/`normalizedCount` (40,500 / 40,120).
- Verified 6/6 real PostgreSQL (PGlite) parity checks (including `Asia/Makassar` / `America/New_York`, escaped `LIKE` `_Head%`, dimension fallback joins, and exact booklet `totals`/`discovery`/`comparison` parity) and benchmarked 40,000 rows (`loadHydratedProjection(light)`: 0.2 KB, `getPaginatedScrobbles`: 10.4 ms / 17.3 KB, `computeDataStatus`: 0.5 KB, `computeDashboardSummary(30d)`: 4.3 KB, `executeDataQuery`: 24.0 KB, `getBookletAvailablePeriods`: 0.4 KB).

### Notes
- No database migration was added or executed.
- In SQL mode, `genre_main`/`genre_sub` resolve from stored `normalized_scrobbles`/`albums`/`artists` columns (`COALESCE`); tag-only fallback (`deriveMainAndSubGenreFromNames(tags)`) remains active on the JS `local_fallback` path and during normalization/enrichment writes.
- `package.json`, `bun.lock`, `wrangler.jsonc`, and GitHub Actions workflows are unchanged.

## 2026-12-19 — Decouple RAW Archive & `dedupIndex` from Workers Hydration (Fase D Part 1)

### Changed
- **`src/server/persistence/neonPersistenceGateway.ts`**:
  - Added optional `rawCount?: number` on `HydratedRelationalProjection` and optional `{ includeRaw?: boolean }` parameter on `loadHydratedProjection()` (defaults to `true` for backwards compatibility with full-projection callers/tests).
  - When `includeRaw: false`, skips `listAllRawScrobbles()` (`raw_payload` JSONB) and uses the existing `countListeningTotals()` query to return only the authoritative `rawCount` with `rawScrobbles: []`.
- **`src/server/persistence/store.ts`**:
  - Updated `refreshFromNeon()` to call `loadHydratedProjection({ includeRaw: false })` and skip `rebuildDedupIndex()` in Neon mode (deduplication is enforced authoritatively by DB `ON CONFLICT` constraints; `dedupIndex` remains active solely for `local_fallback`).
  - Added `rawCountOverride` and `getRawScrobbleCount()` so callers can read the authoritative RAW row count without hydrating `raw_scrobbles` into memory.
- **`src/server/domain/dataEngine.ts`**:
  - Updated `computeDataStatus()` to use `store.getRawScrobbleCount()` instead of `store.getRawScrobbles().length`.

### Tests
- Added `ST-4` in `src/server/persistence/__tests__/storeNeonLifecycle.test.ts` verifying `refreshFromNeon()` passes `{ includeRaw: false }`, keeps `rawScrobbles` empty in Workers memory, skips `rebuildDedupIndex()`, and preserves `rawCount`.
- Extended `INT-002` in `src/server/db/__tests__/integration.test.ts` to assert `loadHydratedProjection({ includeRaw: false })` returns `rawScrobbles: []` and accurate `rawCount`.

### Notes
- No database migration was required. Read-path SQL pushdown for `getPaginatedScrobbles`, `computeDashboardSummary`, `executeDataQuery`, and `generateBookletReport` is deferred pending architectural selection.

## 2026-12-19 — Decouple RAW Ingestion from NORMALIZED Processing

### Changed
- **RAW-only ingestion (`src/server/persistence/neonPersistenceGateway.ts`, `src/server/persistence/store.ts`, `src/server/integrations/listenbrainz.ts`)**:
  - Replaced `NeonPersistenceGateway.ingestBatchAndNormalize()` with RAW-only `ingestRawBatch()`. It validates only source payload shape (non-null plain object + `sourceId`), preserves `raw_payload` verbatim (including incomplete rows missing artist/album/track or valid timestamp), computes SHA-256 `payload_hash`, deduplicates via DB constraints (`source_id + source_event_id` or `source_id + payload_hash`), sets `listened_at_hint` to `null` when timestamp is invalid, and advances `sync_checkpoints` atomically. It never calls `NormalizationService` or writes `normalized_scrobbles` / `artists` / `albums` / `tracks`.
  - Updated `PersistenceStore.ingestScrobbleBatchAsync()` and `ingestScrobbleBatch()` to call `ingestRawBatch()`.
  - Updated `PersistenceStore.ingestScrobbleBatchLocal()` (`local_fallback` mode) to be RAW-only (no inline entity or normalized record creation).
  - Relaxed `fetchListenBrainzListens()` so listens with missing/invalid artist, track, or timestamp are preserved for RAW archival (falling back to `sourceScrobbleId: null` so dedup uses `payload_hash`, while computing checkpoint timestamps only from valid finite numeric `listened_at`).
- **Atomic concurrency claim for normalization (`src/server/db/repositories/listeningRepository.ts`, `src/server/db/services/normalizationService.ts`)**:
  - Added `ListeningRepository.claimNextRawForNormalization()` using `FOR UPDATE SKIP LOCKED` inside per-row transactions, requiring no schema migration and no `'Processing'` status (`CHECK` constraint on `raw_scrobbles.processing_status` stays `Unprocessed | Normalized | Error`).
  - Updated `NormalizationService.normalizePendingRawScrobbles()` to claim rows atomically one-by-one (tracking `claimedIds` so failed/reprocess rows never loop within one invocation) and added `useSavepoint` (`SAVEPOINT` / `ROLLBACK TO SAVEPOINT`) to `normalizeSingleRawScrobble()` so SQL errors never abort the transaction before recording `processing_status = 'Error'`.
- **Docs updated**: `src/server/domain/scrobbleSyncService.ts`, `src/server/app.ts`, `scripts/scrobble-sync.ts`, `worker/scheduled.ts`.

### Added
- **Standalone normalization entrypoint (`scripts/normalize-raw.ts`)**: independent CLI worker calling `store.reprocessRawScrobblesAsync()` with bounded `--limit` / `NORMALIZE_BATCH_LIMIT`, optional `--reprocess-all`, `--statuses`, and `--normalization-version`.
- **Independent normalization workflow (`.github/workflows/normalize-raw.yml`)**: scheduled every 3 hours at `:15` UTC (`15 */3 * * *`) with `workflow_dispatch` inputs (`limit`, `reprocess_all`, `statuses`, `normalization_version`), dedicated concurrency group, and no `workflow_run` chaining. Existing `scrobble-sync.yml` and `metadata-enrichment.yml` remain untouched.

### Tests
- Updated `src/server/db/__tests__/testPostgresAdapter.ts` to simulate `FOR UPDATE SKIP LOCKED` row locks on `raw_scrobbles` (with `lockRawRowForTest()`).
- Updated `INT-002` (`integration.test.ts`) and `FINAL-002` (`neonSchemaFinalization.test.ts`) to use `ingestRawBatch()` + independent normalization.
- Added `FINAL-008` (`neonSchemaFinalization.test.ts`: separation, incomplete payload fidelity, dedup, bounded batch, idempotent reprocess, static guard, CLI entrypoint) and `CONC-002` (`recoveryAndConcurrency.test.ts`: `SKIP LOCKED` exclusion, concurrent zero-overlap normalization, `SAVEPOINT` error recovery).

### Notes
- No database migration was required; `raw_scrobbles` immutability, `loadHydratedProjection()`, dashboard read model, `computeDataStatus()`, enrichment queue, `wrangler.jsonc`, `package.json`, `scrobble-sync.yml`, and `metadata-enrichment.yml` are unchanged.
- In `local_fallback` mode (no `DATABASE_URL`), `reprocessRawScrobblesAsync()` remains a no-op because `NormalizationService` requires PostgreSQL.

## 2026-12-20 — Fix: cross-request promise in store init ("promise was created by a request that has since ended")

### Context
- Saving the username on the Worker failed with "This promise was created by a request that has since ended,
  so it can never settle" (`handle_cross_request_promise_resolution`), and Neon data did not appear in the app.
- Cause: `PersistenceStore.ensureInitialized()` memoized ONE `initPromise` on the module-level singleton. The first
  request of an isolate created it (Postgres connect + schema checks + hydration); every other request — including
  concurrent page-load calls and the later `PUT /api/v1/settings` — awaited that promise. Once the creating request
  had ended, the promise could no longer settle, and a failed bootstrap stayed cached forever (`connected = false`),
  so the store never hydrated. `writeQueue` had the same cross-request shape for detached writes.

### Fixed
- `src/server/persistence/store.ts` — initialization is now owned by the invocation that needs it:
  - Inside a Worker invocation (`getInvocationScope()`), `ensureInitialized()` runs the bootstrap in the current
    request's context and shares it only within that invocation (`scope.resource`). No module-level promise is
    awaited across requests. Only the result (`neonReady` + hydrated state) is reused by later requests.
  - A failed bootstrap is not cached: the next request retries in its own context.
  - After a successful init the projection is re-read from Neon at most every `WORKER_REFRESH_TTL_MS` (30 s, once
    per invocation) so rows written by GitHub Actions or another isolate show up in the app without a restart. A
    refresh failure keeps the last projection and backs off to the next TTL window.
  - Node.js / scripts keep the memoized init, now cleared on failure so a transient error is retried.
  - `enqueueNeonWrite()` runs detached writes inside the invocation scope (`scope.trackBackground`) instead of
    chaining on the module-level `writeQueue`, so the shared Postgres client stays open until they settle.
- `src/server/persistence/__tests__/storeNeonLifecycle.test.ts` (ST-1..ST-3, registered in `npm test`): pending
  bootstrap from an ended request is never awaited by the next one; init/refresh shared per invocation, failure
  retried, TTL refresh; detached writes finish before the scope closes.

## 2026-12-20 — Worker: in-request background jobs, AI subrequest reserve, cron only in GitHub Actions

### Context
- Cron now lives entirely in GitHub Actions (`scrobble-sync.yml`, `metadata-enrichment.yml`; workflows unchanged)
  so scheduled work spends no Worker subrequests. The Worker no longer declares a Cron Trigger.
- Deploy had been failing on `src/server/app.ts`: its baseline import `../platform/budgetedFetch.ts` pointed to a
  non-existent path (the module is `src/server/platform/budgetedFetch.ts`), which broke typecheck and bundling.

### Fixed
- `src/server/app.ts`: import path corrected to `./platform/budgetedFetch.ts`.
- `wrangler.jsonc`: `name = "music-studio"`, R2 binding `ARTWORK_STORAGE` -> bucket `neecap-r2` (R2 bucket names cannot contain uppercase letters or underscores, so `ARTWORK_STORAGE` is only the binding name),
  `triggers.crons` removed (cron in GitHub Actions only). `secrets.required = ["DATABASE_URL"]` kept.

### Changed
- `src/server/app.ts`: `POST /api/v1/scrobbles/sync` and `POST /api/v1/scrobbles/enrich` run their job in the
  background again on Workers (202 + job row) through `runInBackground()` instead of parking it as `queued` for a
  cron runner that no longer exists. On Workers the job is capped to a short slice so it fits one invocation's
  subrequest budget (`WORKER_SYNC_MAX_PAGES = 2`, `WORKER_ENRICH_MAX_JOBS = 5`, `WORKER_ENRICH_BATCH_SIZE = 5`,
  `WORKER_ENRICH_MAX_DURATION_MS = 15000`); a stopped/capped run is recorded as `completed` with a `[partial]`
  message pointing at the GitHub Actions automation. Node.js behaviour is unchanged (full range, no cap).
- `src/server/platform/background.ts` (new): `runInBackground(task)` — tracked by the invocation budget scope when
  one is active, plain fire-and-forget (with error logging) on Node.
- `src/server/platform/subrequestBudget.ts`: budget scopes gain an optional `reserve` (`AI_SUBREQUEST_RESERVE = 8`,
  `resolveAiReserve(limit) = min(8, floor(limit / 5))`). General work may spend `limit - reserve`; only callers with
  `{ allowReserved: true }` may use the reserve. The hard limit is never above the Free-plan ceiling (50). Scopes
  also track background tasks: `trackBackground()` / `close()` waits for them before running cleanup, so they keep
  their budget and shared pg client. New helpers: `createInvocationScope`, `runWithInvocationScope`,
  `remainingSubrequests`, `trackBackground`.
- `worker/index.ts`: creates the scope with `resolveBudgetLimit(env.SUBREQUEST_BUDGET)` and `resolveAiReserve`,
  returns the response immediately, and hands `scope.close()` to `ctx.waitUntil`. Imports
  `src/server/platform/subrequestBudget.ts` instead of `runWithSubrequestBudget` wrapping only the fetch call.
- `src/server/ai/aiJobService.ts`, `src/server/ai/aiCache.ts`: AI provider calls and cache reads/writes spend with
  `{ allowReserved: true }`, so the reserve is actually available to the AI implementation.
- Tests: `workerRuntime.test.ts` W-1/W-6 updated (worker name, R2 bucket, no cron trigger, AI reserve, waitUntil
  close); `subrequestBudget.test.ts` adds SB-11..SB-13 (reserve ceiling, `resolveAiReserve`, deferred close).

## 2026-12-19 — Batch G: AI batch runner and result cache (infrastructure, no provider yet)

### Context
- The repository has no AI provider, no AI binding, and no defined AI task. Choosing a model and a task is a product decision, so this batch builds the runner and the cache, and leaves the provider as an interface.

### Added
- `src/server/ai/aiJobService.ts`: `runAiBatch(task, inputs, { provider, cache })`. Per item, in order:
  1. cache hit: `cached`, no provider call;
  2. no provider configured: `not_configured`, no network call;
  3. provider call in chunks of `AI_CHUNK_SIZE = 10` (one request per chunk, charged as `AI_CHUNK_RESERVE = 1` subrequest before the call): `completed`, and the output is cached when the budget allows;
  4. provider error: `error` for that chunk only;
  5. budget too small: the remaining items stay `pending` and `budgetStopped` is set.
  A provider that returns the wrong number of outputs is treated as an error, never guessed.
- `src/server/ai/aiCache.ts`: content-addressed keys `ai/<task>/<sha256(input)>` (task names restricted to `[a-z0-9_-]{1,40}`), 64 KB value limit, budget-aware writes. The live adapter reuses the artwork bucket under the `ai/` prefix.
- `src/server/ai/__tests__/aiJobService.test.ts` (AI-1..AI-7): no provider means no call, cache hits skip the provider, chunking with caching, budget stop with pending items, chunk-level errors, output-count mismatch, task-scoped keys.
- Registered in `npm test`.

### Not changed (deliberate)
- `wrangler.jsonc`: no AI binding. Add it once the provider is chosen.
- No DB table for results: persisting results needs a schema decision (a migration), which is out of scope for this batch.
- No queue entry type: `sync_jobs.job_type` has no CHECK constraint in 0001, so a new type could be added without DDL when the task is defined.

### Verified
- Stubbed copy: 38 of 38 tests pass, covering budget, integrations, stops, scheduled, artwork cache, and AI batch.
- `typescript` syntax check passes for all new files.
- Not yet run: `npm test` with real dependencies.

## 2026-12-19 — Batch F: R2 artwork cache for the image proxy (registry first)

### Context
- Before this batch nothing wrote artwork to R2. The `ARTWORK_STORAGE` binding was declared but unused, and `StorageRepository.registerStorageObject` had no callers. Every image-proxy request went to the provider.

### Added
- `src/server/domain/artworkCache.ts`: cache logic with injected dependencies, plus the live adapter.
  - Keys are `artwork/proxy/<sha256(url)>`, so the raw URL never reaches the bucket.
  - Read path: the `storage_objects` registry is checked first. An unregistered key never touches R2. A registered key is read from R2, and a registry/R2 mismatch falls back to the provider.
  - Write path: `cacheArtwork` runs only after the proxy's validation (host, content type, size). It stores only when the budget covers the R2 put, and only for artwork up to 2 MB. It registers the object with size and SHA-256.
  - `liveArtworkCacheDeps()` returns `null` without the R2 binding, which turns caching off (Node path).
- `src/server/platform/workerBindings.ts`: per-request Worker bindings via `AsyncLocalStorage`, so Express routes can reach `ARTWORK_STORAGE`.
- `src/server/domain/__tests__/artworkCache.test.ts` (AC-1..AC-7): registry-first reads, mismatch fallback, checksum and size registration, size limit, no-budget bypass, deterministic keys.

### Changed
- `src/server/app.ts`: `GET /api/v1/booklet/image-proxy` checks the cache before the provider and sends `X-Artwork-Cache: HIT`. Misses are stored after validation and sent with `X-Artwork-Cache: MISS`. With no binding the header is `BYPASS`. Every cache step is best-effort and cannot fail the request.
- `worker/index.ts`: each API request runs inside `runWithWorkerBindings(env, ...)`, nested in the budget scope. `WorkerEnv` gains `ARTWORK_STORAGE`. The W-5 literals are kept.
- `src/server/persistence/neonPersistenceGateway.ts`, `store.ts`: `findStorageObject` (registry lookup) and `registerStorageObject` (wrapper around the existing repository method). Both return `null` without Neon.

### Not changed (deliberate)
- `src/server/db/repositories/storageRepository.ts`: the existing `registerStorageObject` is used as is.

### Behaviour and limits
- Each R2 operation is charged as one subrequest in the budget. This is a conservative assumption. Check in the dashboard whether bindings count toward the Free limit.
- Entries never expire and nothing evicts them. Keys are per URL, so repeated artwork is stored once, but `storage_objects` grows. An eviction policy is a follow-up.
- Express handlers do not receive `env`. The bindings come from `AsyncLocalStorage`. If that context were lost, the cache would silently turn into `BYPASS`, which is why the header is there. Check it after deploy.

### Verified
- Stubbed copy: 31 of 31 tests pass, covering budget, integrations, stops, scheduled, and artwork cache.
- W-5 literals still present in `worker/index.ts`. `typescript` syntax check passes for all changed files.
- Not yet run: `npm test` with real dependencies, `wrangler dev` with R2 (miss, then hit, then check `X-Artwork-Cache`), and a real Neon registry round trip.

## 2026-12-19 — Batch D: Cron Trigger slice for queued jobs (Workers)

### Added
- `worker/scheduled.ts`: the Cron Trigger handler. Every tick (`*/15 * * * *`, UTC) it runs in ONE subrequest budget scope and serves jobs that the API queued on Workers:
  - a queued `listenbrainz_sync` runs with `maxPages = 2` (`SLICE_SYNC_MAX_PAGES`). If the budget stops it, the job goes back to `queued` with a `[partial]` message and continues on the next tick, resuming from the checkpoint. A finished sync is `completed`. A missing username fails the job with a clear message.
  - a queued `metadata_enrichment` runs one worker slice (`maxJobs = 25`, `maxDurationMs = 20 s`, optional seed of up to 2 batches). If the budget cannot cover one job's reserve, the job is left `queued` as `skipped_budget`.
  - `handleScheduled` never throws. It logs one JSON line per tick.
- `worker/__tests__/scheduled.test.ts` (SD-1..SD-6): no database means no writes, budget stop returns the sync to `queued`, a finished sync is `completed`, a missing username fails, enrichment is skipped (not started) when the budget is too small, and a normal enrichment slice completes.
- `listQueuedSyncJobs` across the layers: `syncRepository` (`status = 'queued'`, oldest first), `neonPersistenceGateway`, and `store` (returns `[]` without Neon).

### Changed
- `worker/index.ts`: exports `scheduled()`, which calls `handleScheduled`. The `fetch` path is unchanged, and the W-5 literals are kept.
- `wrangler.jsonc`: `triggers.crons = ["*/15 * * * *"]`.
- `src/server/db/__tests__/workerRuntime.test.ts`: W-6 checks that the cron expression is a valid 5-field expression and that `worker/index.ts` exports `scheduled()`.
- `package.json`: the scheduled tests run in `npm test`.

### Behaviour and limits
- Periodic syncs and the enrichment backlog stay on GitHub Actions. The cron only serves jobs queued by the API.
- A queued sync always runs in `smart` mode with `maxPages = 2`. The `mode` and `maxPages` sent to the endpoint are not stored on the job, so they are ignored on Workers.
- A job that is `running` when the isolate is killed has no watchdog on Workers and stays `running`. Recovery is not implemented yet.
- GitHub Actions and the cron can run a sync or enrichment at the same time. Ingest is idempotent (duplicates are counted), and enrichment claims use `FOR UPDATE SKIP LOCKED`, so this should be safe, but it has not been tested under load.
- Free plan CPU limit: about 10 ms of CPU per invocation (wall-clock waiting does not count). Normalizing two pages of 200 listens may exceed this. Check the cron's CPU time in the dashboard, and lower `SLICE_SYNC_MAX_PAGES` to 1 if it is exceeded.

### Verified
- Stubbed copy: 24 of 24 budget, integration, stop, and scheduled tests pass.
- W-5 and W-6 wiring conditions checked directly (the full `workerRuntime.test.ts` needs Express, which is not installed here).
- `typescript` syntax check passes for all changed TypeScript files.
- Not yet run: `npm test` with real dependencies, `wrangler dev` with `--test-scheduled` (`curl "http://localhost:8787/__scheduled?cron=*/15+*+*+*+*"`), and a real Neon queued-job round trip.

## 2026-12-19 — Batch C: budget-aware stopping and checkpoints

### Changed
- `src/server/domain/scrobbleSyncService.ts`: before each page (forward and backward) the run checks that the invocation budget covers 3 subrequests (one page request plus its retries). If it does not, the run stops between pages. A `SubrequestBudgetExceeded` raised mid-fetch is handled the same way. The checkpoint already reflects every ingested page, so the next run resumes from it. The backward pass is skipped after a budget stop. The result gains `budgetStopped`, and the message says so.
- `src/server/db/services/enrichmentWorker.ts`: before claiming a batch, the worker checks that the budget covers `claimLimit * 3` subrequests (`SUBREQUEST_PER_JOB_RESERVE`). If not, it stops with `stoppedReason: 'subrequest_budget'` and does not claim. Before each job, if the budget no longer covers one job, the remaining claimed jobs are counted as deferred and left to lease-expiry recovery. `stoppedReason` gains the new value.
- `.env.example`: documents `SUBREQUEST_BUDGET`, `SYNC_MAX_RUN_MS`, and `ENRICHMENT_MAX_RUN_MS` (all optional).

### Not changed (deliberate)
- `src/server/db/services/enrichmentBacklog.ts`: seeding only issues Postgres statements over the invocation's single connection. Those do not count as subrequests, so no budget gate is needed there.
- `src/server/db/__tests__/unit.test.ts`: the new tests live in `src/server/domain/__tests__/budgetStop.test.ts`, which keeps the budget tests together and avoids growing the large existing suite.

### Added
- `src/server/domain/__tests__/budgetStop.test.ts`:
  - SC-1 to SC-3: the sync run stops after the pages the budget covers, the checkpoint matches the ingested pages, and behaviour outside a scope is unchanged.
  - EW-1 and EW-2: the enrichment worker does not claim when the budget cannot cover the batch, and drains normally outside a scope.
- Registered in `npm test`.

### Verified
- Stubbed copy (`pg`/`uuid` stubs): 18 of 18 budget, integration, and stop tests pass.
- `typescript` syntax check passes for all changed TypeScript files.
- Not yet tested: the per-job mid-batch stop inside the worker (it needs a fuller service fake), and the sync stop against real Neon data.

## 2026-12-19 — Batch B: budgeted provider calls & queue-only Workers endpoints

### Changed
- `src/server/integrations/musicbrainz.ts`, `listenbrainz.ts`, `theaudiodb.ts`: all 7 provider `fetch` calls go through `budgetedFetch`. In Node the budget is a no-op.
- Catch blocks that could turn an error into an empty or null result now call `rethrowIfBudgetExhausted` first: `lookupCoverArt`, the recording and artist lookups, the ListenBrainz bulk metadata chunk loop and per-release cover art, and TheAudioDB artist and album lookups. Budget exhaustion never becomes "no data" (Unavailable) or missing artwork.
- `src/server/integrations/listenbrainz.ts`: Cover Art Archive concurrency per bulk chunk lowered from 4 to 2. This limits in-flight requests and request time per invocation; it does not change the total subrequest count.
- `src/server/db/services/enrichmentWorker.ts`: `SubrequestBudgetExceeded` defers the claim (`summary.deferred`) and leaves it to lease-expiry recovery. Attempts are not consumed, so budget exhaustion cannot dead-letter a job. This is a small change outside the original Batch B list, pulled forward because the provider change would otherwise cause dead-letters.
- `src/server/app.ts`: the artwork proxy uses `budgetedFetch`. On Workers, `POST /api/v1/scrobbles/sync` and `POST /api/v1/scrobbles/enrich` create the job, set it to `queued`, and return `202` without running work in the request. In Node the background run is unchanged.
- `src/server/integrations/providerErrors.ts`: new helper `rethrowIfBudgetExhausted`.

### Behaviour change to note
- On Workers, sync and enrich jobs stay `queued` until the scheduled runner (Batch D) is deployed. Until then, a job started from the API will not run. GitHub Actions does not pick up `queued` rows from the database, because its scripts run their own sync and enrichment.

### Added
- `src/server/integrations/__tests__/budgetErrors.test.ts` (BI-1..BI-3): the helper rethrows only budget exhaustion; cover art lookup surfaces budget exhaustion instead of returning null and makes no network call; outside a scope a 404 still returns null.
- Registered in `npm test`.

### Verified
- Stubbed copy (`pg`/`uuid` stubs): 13 of 13 budget and integration tests pass (SB-1..SB-10, BI-1..BI-3).
- `typescript` syntax check passes for all changed TypeScript files.
- Not yet run: full `npm test` with real dependencies, `tsc --noEmit`, `wrangler dev`, and an end-to-end enrichment run that checks deferred claims are not dead-lettered.

## 2026-12-19 — Batch E: GitHub Actions as the primary heavy path (watchdog & timeouts)

### Changed
- `scripts/scrobble-sync.ts`: wall-clock watchdog (`SYNC_MAX_RUN_MS` / `--max-run-ms`, default 20 min, bounds 1–40 min). On deadline the job is recorded as a completed partial run (`[partial]`) and the process exits 0. Checkpoints are advanced per page, so the next run resumes. The job is no longer left in `running`.
- `scripts/metadata-enrichment.ts`: same watchdog (`ENRICHMENT_MAX_RUN_MS` / `--max-run-ms`). Claimed jobs are not lost: their leases expire and lease-expiry recovery picks them up.
- `.github/workflows/scrobble-sync.yml`, `.github/workflows/metadata-enrichment.yml`: pass `SYNC_MAX_RUN_MS` / `ENRICHMENT_MAX_RUN_MS` = 1200000 and document that the 25 min job timeout covers `npm ci` plus the 20 min watchdog. Cron schedules (every 6 h at :00, every 3 h at :30) are unchanged.

### Not changed (deliberate)
- Scripts do not open a budget scope. They run in Node, where subrequest budgeting is a no-op. Integrations may keep calling `budgetedFetch`.
- No schedule change: the Free-plan pressure comes from Worker HTTP runs, which Batches B–D address. Changing GitHub schedules without measurements would be guesswork.

### Verified
- `typescript` syntax check passes for both scripts. Both workflow files parse as YAML with `timeout-minutes: 25`.
- Not yet run: the watchdog end-to-end against Neon (needs `DATABASE_URL`), `npm test`, and a manual `workflow_dispatch` run.

## 2026-12-19 — Batch A: Subrequest budget & single Workers Postgres session (Free plan)

### Added
- `src/server/platform/subrequestBudget.ts`: per-invocation subrequest budget (`AsyncLocalStorage` scope). `runWithSubrequestBudget`, `spendSubrequests`, `canSpendSubrequests`, `getInvocationScope`, `resolveBudgetLimit` (`SUBREQUEST_BUDGET`, default 40, capped at the Free limit 50). Outside a scope every helper is a no-op (Node path unchanged).
- `src/server/platform/budgetedFetch.ts`: `fetch` wrapper that spends one subrequest and rejects with `SubrequestBudgetExceeded` before any network call when the budget is exhausted.
- `src/server/platform/__tests__/subrequestBudget.test.ts` (SB-1..SB-10): budget limits, no-op outside scope, isolation of concurrent scopes, cleanup on close, limit parsing, budgeted fetch, one client per invocation, transactions not interleaving with other statements, per-operation clients outside a scope, and late work after scope close.

### Changed
- `src/server/db/connection.ts` (Workers transport): one `pg.Client` per invocation is reused for all queries and transactions. It is opened through the budget (1 subrequest) and closed when the scope closes. Transactions run through the optional `withExclusiveClient` adapter method; statements from outside a transaction wait until it finishes. A dropped connection is discarded and reopened on the next statement. Work that runs after its scope has closed uses a short-lived client instead of the closed scope's client. Node `PgPoolTransportAdapter` and test adapters are unchanged (they use the `connectClient` fallback).
- `worker/index.ts`: each `/api/*` request runs inside `runWithSubrequestBudget` (limit from `env.SUBREQUEST_BUDGET`). The lazy handler creation from the previous fix is kept, and the literal `nodeHandler.fetch(request, env, ctx)` is restored (W-5 regression).
- `src/server/persistence/store.ts` (from the global-scope fix): bootstrap runs lazily from `ensureInitialized()`.
- `package.json`: `npm test` also runs `subrequestBudget.test.ts`.

### Verified
- Budget tests (SB-1..SB-10) pass with `tsx` against the source, using stub `pg`/`uuid` packages for the connection cases.
- `typescript` syntax check passes for all changed TypeScript files.
- Not yet run: full `npm test` (needs `npm install`), `tsc --noEmit`, `wrangler dev`, and the existing DB suites against the new `withTransaction` path.

## 2026-12-18 — Cloudflare Worker Deployment (wrangler.jsonc, Worker entry, Node-compat runtime)

### Added
- **Worker configuration (`wrangler.jsonc`)**: `main = worker/index.ts`, `compatibility_date = 2025-11-01`, `compatibility_flags = ["nodejs_compat"]`, static assets from `./dist` (binding `ASSETS`, SPA fallback, `run_worker_first = ["/api/*"]`), `observability.enabled`, and `secrets.required = ["DATABASE_URL"]`. Wrangler reads TOML/JSON/JSONC; JSONC is used because this workspace's Worker tooling (Project Secrets / Publish) reads `wrangler.jsonc`.
- **Worker entry (`worker/index.ts`)**: `/api/*` is bridged to the shared Express app through `cloudflare:node`'s `httpServerHandler`; all other paths fall back to the `ASSETS` binding. Local typings for `cloudflare:node` live in `worker/cloudflare-node.d.ts` (avoids mixing full Workers global typings with DOM/Node typings).
- **Workers-safe persistence (`src/server/db/runtime.ts`, `connection.ts`, `types.ts`)**: `isCloudflareWorkersRuntime()` detects `navigator.userAgent === 'Cloudflare-Workers'`. `DatabaseConnection` then selects `WorkersPgClientTransportAdapter` (`transportKind = 'pg_workers'`): every query/transaction opens and closes its own `pg.Client` (through `pg-cloudflare` sockets) because Workers cannot reuse sockets across requests; Node.js keeps using the `pg.Pool`.
- **Bundled migration SQL (`src/server/db/bundledMigrations.ts`, `scripts/generate-migration-bundle.mjs`, `migrationManager.ts`)**: Workers have no repository checkout on disk, so `MigrationManager.loadMigrationFiles()` returns the inlined SQL on Workers (identical checksums to the `.sql` files). Regenerate with `node scripts/generate-migration-bundle.mjs`; parity is asserted by tests.
- **Dependencies (`package.json`, `package-lock.json`, `bun.lock`)**: `wrangler@^4.176.0`, `@cloudflare/workers-types@^5.20261217.1` (dev), npm override `iconv-lite@^0.6.3` (Express/body-parser's 0.4.x build required disabled stream shims and crashed the Worker at startup), and scripts `worker:dev`, `worker:dry-run`, `worker:deploy`. `bun.lock` is refreshed with the override so the Cloudflare build's `bun install --frozen-lockfile` succeeds.
- **Tests (`src/server/db/__tests__/workerRuntime.test.ts`, W-1..W-5)**: wrangler config assertions, byte-for-byte migration bundle parity, Workers runtime detection / bundled migration source / `pg_workers` transport, live HTTP check of the shared Express app, and Worker entry wiring. Registered in `npm test`.

### Changed
- **Shared Express app (`src/server/app.ts`, `server.ts`)**: API routes moved from `server.ts` into `createApp()`; `server.ts` is now only the Node entry (Vite dev middleware / `dist` static serving + `app.listen`). The Worker entry imports `src/server/app.ts`, so Vite and static file serving are not bundled into the Worker.
- **`tsconfig.json`**: includes `worker`; existing source assertions in `correctionQueueMetadata.test.ts` and `neonSchemaFinalization.test.ts` now point at `src/server/app.ts`.
- **`.gitignore`**: ignores `dist-worker/`, `.wrangler/`, `.dev.vars*` (local Worker artifacts/secrets).

### Notes
- Baseline: extracted from the uploaded `Neecy-Recap-main 3.zip`; no database migration, Neon data change, or GitHub Actions workflow change is included in this entry.
- `DATABASE_URL` (Neon connection string) must be provided as a Worker secret for durable persistence (Project Secrets or `wrangler secret put DATABASE_URL`). Without it the Worker runs in the ephemeral in-memory fallback mode (no disk persistence, empty store on cold start).
- On Workers, long-running background tasks started after an HTTP response (`POST /api/v1/scrobbles/sync`, `POST /api/v1/scrobbles/enrich`) are subject to the runtime's request-lifetime limits; the scheduled GitHub Actions scripts (`scripts/scrobble-sync.ts`, `scripts/metadata-enrichment.ts`) remain the reliable way to run sync/enrichment in production. This entry does not change those workflows.
- Verified locally: `tsc --noEmit`, `npm test` (85/85), `npm run build`, `wrangler deploy --dry-run`, `wrangler dev` smoke test (health/dashboard/static/SPA/JSON POST/PUT), and the Node `tsx server.ts` entry. Real Neon connectivity from a deployed Worker was not exercised here (no database credentials in this workspace).

## 2026-12-18 — Final Correction: Metadata Integrity & Worker Lease Management

### Fixed
- **Stored `Available` metadata is protected from non-`Available` refreshes (`metadataRepository.ts`)**: `recordWithProvenance` now separates the stored entity metadata state from the provider refresh outcome. An incoming `Unavailable` or `Error` result — from any provider, including the same provider that stored the `Available` row and regardless of priority — never downgrades an entity that already has `Available` metadata. The attempt is still recorded: provenance keeps the `Unavailable`/`Error` row, the refresh log entry is written with `outcome='skipped_lower_priority'`, `applied=false`, `protectedAvailable=true`, `skipReason='available_metadata_protected'`, and the incoming status. Stored attributes are never overwritten by null/empty values.
- **Row-level SQL guard**: the `entity_metadata` upsert carries `WHERE NOT (entity_metadata.metadata_status = 'Available' AND EXCLUDED.metadata_status IN ('Unavailable', 'Error')) RETURNING id`; if no row is updated (guard hit under concurrency or races), the refresh is recorded as skipped and `applied=false`. Safe under parallel workers.
- **Priority policy unchanged for `Available` (`metadataRepository.ts`)**: an incoming `Available` result still updates when its provider priority is `>=` the highest stored `Available` priority (same-priority refresh allowed, higher-priority provider wins); lower-priority `Available` is still skipped with `skipReason='lower_priority_provider'`. Applies consistently to `artist`, `album` and `track`; `applyNonAvailableStatus` in `enrichmentService.ts` already returns early on `skipped_lower_priority`, so entities and `normalized_scrobbles` keep their `Available` status and artwork.
- **Lease keeper during ListenBrainz bulk prefetch (`enrichmentWorker.ts`)**: `prefetchListenBrainzBatch` now renews the lease of every claimed job in the batch on a periodic interval while the provider call is in flight. New exported `leaseRefreshIntervalMs(leaseSeconds) = max(1000, floor(leaseSeconds*1000/3))` (30s lease → 10s, 5s → 1666ms, 120s → 40s); the timer is `unref()`'d, renewals are serialized, and any in-flight renewal is awaited in `finally`. Each renewal goes through `service.renewLease(job, workerId, leaseSeconds)` which atomically validates `job.id + claimed_by + status='claimed' + lease_expires_at > NOW()` — a lost lease is never extended.
- **Lost ownership never persists (`enrichmentWorker.ts`)**: jobs whose renewal returns "not owned" are collected in `lostJobIds`, dropped from subsequent renewal rounds and excluded from further chunk provider calls, and marked as a new preload kind `{ kind: 'lost' }`. `processJob` records them in `summary.lostClaims` (`lease_lost`) and returns immediately without touching the job, `enrichment_attempts`, entities or scrobbles. Cancellation of one job does not affect the other jobs in the batch; the atomic ownership check at persist time remains the final source of truth for transient renewal errors.
- **Bounded, isolated cover-art lookups (`listenbrainz.ts`)**: Cover Art Archive requests inside `fetchListenBrainzMetadataBatch` now run through `mapWithConcurrency(..., 4, ...)` with per-release `try/catch`; a failing artwork lookup yields `null` artwork for that release and no longer discards the recording metadata of the whole chunk or fails the other jobs. Chunk size stays ≤50 MBIDs and the worker's `maxJobs`/`batchSize` bound is unchanged.

### Tests
- Added `src/server/db/__tests__/correctionMetadataLease.test.ts` (in-memory adapter + mocked providers, no network/Neon) and registered it in the `npm test` script:
  - M-1..M-6: same-provider `Unavailable`/`Error` protection for artist, album and track; artwork and timestamps kept; provenance and refresh log record both the stored state and the failed attempt; higher-priority/same-priority `Available` refresh still updates; null/empty values never erase attributes; SQL row-level guard present.
  - L-1..L-7: prefetch within lease, lease near expiry (periodic renewal), prefetch longer than the lease, renewal failure stops only that job with no persist while the other job completes, another worker taking over the claim leaves the stale worker unable to persist, failing artwork lookup isolated while other recordings succeed, bounded batch preserved, provider timeout follows the retry policy.

### Notes
- No database schema migration was required and no production database was touched; no workflow or production configuration was changed. The existing `artifacts/` ZIP archive predates this correction.

## 2026-12-18 — Implementation Correction: Scrobble Sync & Metadata Enrichment

### Fixed
- **Claim/lease integrity (`syncRepository.ts`, `enrichmentService.ts`)**: `completeClaimedEnrichmentJob` and `recordEnrichmentFailure` now atomically require `id + claimed_by + status='claimed' + lease_expires_at IS NOT NULL AND lease_expires_at > NOW()`; expired leases cannot be completed or failed by the old owner. Added `renewEnrichmentLease` (same guards, extends the lease). Recovery of expired claims in `claimEnrichmentBatch` keeps `attempts`/`enrichment_attempts` history intact (no reset); failure also clears `claimed_at`.
- **Dashboard is read-only (`server.ts`)**: `GET /api/v1/dashboard` no longer calls TheAudioDB or writes artwork; it only ensures initialization, computes the summary and returns the same response shape. All external metadata flows through `enrichment_jobs`.
- **Backlog eligibility (`enrichmentBacklog.ts`)**: artists without artwork stay eligible even when `image_checked_at` was previously stamped (decision is based on image fields only; duplicate prevention stays via the existing-job check). `image_checked_at` is now stamped only for a definitive `Unavailable` check, never for a technical `Error`.
- **Metadata status consistency (`metadataRepository.ts`, `enrichmentService.ts`)**: `recordWithProvenance` reads all provider rows, protects higher-priority `Available` metadata (`skipped_lower_priority` for lower-priority or empty/error results), never deletes provenance, merges attributes non-destructively (`compactAttributes` drops null/empty values, upsert merges). `Unavailable` and `Error` are propagated consistently to artists, albums, tracks and `normalized_scrobbles`; `Available` entity status is never downgraded. Artwork found by a provider sets the entity to `Available`.
- **Provider failure classification (`providerErrors.ts`, `listenbrainz.ts`, `musicbrainz.ts`, `theaudiodb.ts`)**: 200+data -> Available; 200 empty -> Unavailable; 404 -> Unavailable (per endpoint); 429/408/5xx/timeout/network -> retryable `ProviderTransientError`; 401 -> permanent `provider_configuration_error`; 403 -> `provider_authorization_error`; 400/other 4xx -> `provider_request_error`. Workers dead-letter permanent errors on the first attempt (no unbounded retries) and surface the code in the summary.
- **Provider request timeouts**: every provider `fetch` passes an explicit `AbortSignal.timeout` (`PROVIDER_REQUEST_TIMEOUT_MS`, default 15000, clamped 1000..60000; TheAudioDB default 4500).
- **Worker lease renewal + lost-claim handling (`enrichmentWorker.ts`)**: ownership is verified via `renewLease` before any persist; if the lease cannot be extended, processing stops without touching the job or entity (`lease_lost`). `track:listenbrainz` jobs in a batch are prefetched via the bulk endpoint in chunks of ≤50 MBIDs (`LISTENBRAINZ_METADATA_BATCH_LIMIT`), mapped per recording to each job, with per-chunk failure isolation and independent job retry. The bounded worker (`maxJobs`, `batchSize`, `maxDurationMs`, `leaseSeconds`) is unchanged.
- **Worker exit codes & observability (`scripts/metadata-enrichment.ts`, `enrichmentWorker.ts`)**: `assessEnrichmentWorkerOutcome` returns exit `0` (healthy/retries only), `1` (dead-lettered jobs, lost claims, state update errors) and `2` (worker-level fatal: DB not configured/connected/exception). Summary includes claimed/succeeded/unavailable/retried/dead-lettered/lost claims/skipped/state update errors/duration/stoppedReason; the script writes a Markdown table to `GITHUB_STEP_SUMMARY` when available. Healthy jobs in the same batch are still processed.
- **Tests**: added `src/server/db/__tests__/correctionQueueMetadata.test.ts` (A–C: queue/lease, dashboard, metadata status) and `src/server/db/__tests__/correctionWorkerProviders.test.ts` (D–F: provider classification with mocked fetch, worker/GHA behaviour, ListenBrainz bulk metadata) using the in-memory adapter only — no network, no Neon. Updated `testPostgresAdapter.ts` for lease guards, lease renewal, all-row `entity_metadata` reads, track status updates and artist backlog semantics.

### Notes
- No database schema migration was required and no production database was touched.
- `ENRICHMENT_LEASE_SECONDS` default remains 120s; add `PROVIDER_REQUEST_TIMEOUT_MS` to the workflow env only if you want a non-default timeout.

## 2026-12-18 — Separate Scrobble Sync and Metadata Enrichment Automations

### Added
- **Sync pipeline (`src/server/domain/scrobbleSyncService.ts`)**: extracted the ListenBrainz forward/backward sync (fetch → Raw → Normalize → checkpoint advance) out of `server.ts`. It performs no metadata or artwork enrichment.
- **Persistent enrichment queue worker (`src/server/db/services/enrichmentWorker.ts`)**: bounded batch worker (`ENRICHMENT_MAX_JOBS` 25, `ENRICHMENT_BATCH_SIZE` 5, `ENRICHMENT_MAX_DURATION_MS` 120000, `ENRICHMENT_LEASE_SECONDS` 120) that claims jobs via `FOR UPDATE SKIP LOCKED` with lease-expiry recovery, validates claim ownership on complete/fail (lost claims are never recorded), applies exponential backoff on transient errors (429/5xx/network), dead-letters permanent errors (invalid UUID, unsupported `entity_type:provider`) and exhausted retries, and keeps `Available` (success), `Unavailable` (completed + `unavailable` attempt + entity `metadata_status='Unavailable'`) and `Error` (dead-letter + `metadata_status='Error'`) distinct. Registered handlers: `track:listenbrainz`, `track:musicbrainz`, `album:musicbrainz`, `album:theaudiodb`, `artist:theaudiodb`.
- **Backlog seeding (`src/server/db/services/enrichmentBacklog.ts`)**: idempotent keyset scan over `normalized_scrobbles` in bounded batches (default 500 rows × 20 batches, max 200 jobs), deduplicated per unique entity, only relevant providers, skipping any entity that already has a job row (including `dead_letter`), independent of the latest sync timestamp.
- **Entry points**: `scripts/scrobble-sync.ts` and `scripts/metadata-enrichment.ts` (direct Neon access via `DATABASE_URL`, no Express server, no auto-migrations, JSON summaries, non-zero exit on failure). Dead-letter requeue is explicit only (`--requeue-dead-letter` or `ENRICHMENT_REQUEUE_DEAD_LETTER=true`).
- **Independent workflows**: `.github/workflows/scrobble-sync.yml` (`0 */6 * * *` UTC) and `.github/workflows/metadata-enrichment.yml` (`30 */3 * * *` UTC) with `workflow_dispatch`, dedicated `concurrency` groups, `timeout-minutes`, `npm ci` and `npx tsx` — no `workflow_run` chaining.

### Changed
- **`POST /api/v1/scrobbles/sync` (`server.ts`)**: now only runs scrobble sync; enrichment steps 3 & 4 removed.
- **`POST /api/v1/scrobbles/enrich` (`server.ts`)**: now uses the same backlog seeding + bounded queue worker as the scheduled automation (returns `503` when the relational queue is not connected), replacing the previous inline enrichment loop as a second implementation.
- **Queue semantics (`src/server/db/repositories/syncRepository.ts`, `enrichmentService.ts`)**: added `recordEnrichmentUnavailable`, ownership-checked `recordEnrichmentSuccess`/`recordEnrichmentFailure(..., {permanent})`, `completeClaimedEnrichmentJob`, `requeueEnrichmentJob` and `requeueDeadLetterJobs`; `unique (entity_type, entity_id, target_provider)` preserved.
- **Gateway/Store (`src/server/persistence/neonPersistenceGateway.ts`, `store.ts`)**: added `seedEnrichmentBacklog`, `runEnrichmentWorker`, `runEnrichmentCycle`, `requeueDeadLetterEnrichment`, `requeueEnrichmentJob`, `close()`.
- **Provider clients (`listenbrainz.ts`, `musicbrainz.ts`, `theaudiodb.ts`, `providerErrors.ts`)**: added `throwOnTransient` so 429/5xx/network failures are retried rather than recorded as definitive "Unavailable".
- **TypeScript config (`tsconfig.json`)**: includes `scripts`.

### Notes / Limitations
- No schema migration was required: `enrichment_jobs.status` has no `unavailable` value, so "Unavailable" is represented by `completed` job + `unavailable` attempt + entity `metadata_status='Unavailable'`. If a first-class queue status is desired later, a separate manual SQL migration is needed (not auto-applied).
- `MUSICBRAINZ_USER` is passed to workflows as an environment variable for parity with the requested secret list, but the MusicBrainz integration is unauthenticated and does not read it.
- Workflows are only operational once committed to GitHub and run there; this workspace has no Git operations.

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
