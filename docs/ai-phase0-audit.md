# Phase 0 Audit Report — AI Module (`src/server/ai/`)

Project: Neecy-Recap
Module: src/server/ai/
Reference contract: CAI_ MODULE.md (repository root)
Date: 2026-12-27
Status: Audit complete. Phase 1 authorized next.

## Existing-component inventory

Present in repo:

| Path | Role | Notes |
|---|---|---|
| `src/server/ai/aiJobService.ts` | AI batch runner | Chunked provider calls, cache-first, budget-aware, statuses `cached/completed/pending/error/not_configured`. Defines its own local `AiProvider` interface that does not match contract ports. |
| `src/server/ai/aiCache.ts` | Content-addressed R2 cache | Key `ai/<task>/<sha256(input)>`, 64 KB limit, budget-aware writes, live adapter over `ARTWORK_STORAGE`. |
| `src/server/ai/__tests__/aiJobService.test.ts` | Unit tests | AI-1..AI-7 covering budget, caching, chunking, errors, output-count mismatch. |

Reused infrastructure already present:

| Path | Role | Notes |
|---|---|---|
| `src/server/platform/subrequestBudget.ts` | Invocation subrequest budget | Scope with AI reserve, `resolveAiReserve`, `SubrequestBudgetExceeded`, `{ allowReserved: true }`. Kept per rule A. |
| `src/server/platform/workerBindings.ts` | Worker bindings | `ARTWORK_STORAGE` via AsyncLocalStorage. |
| `worker/index.ts` | Worker entry | Creates budget scope with reserve; `scheduled()` handler available. |
| `wrangler.jsonc` | Worker config | `r2_buckets` (`ARTWORK_STORAGE` -> `neecap-r2`), `ai` binding `WORKERS_AI_BINDING`, secrets required `DATABASE_URL`. |
| `src/server/db/migrations/0001_initial_schema.sql` | DB schema | `sync_jobs`, `enrichment_jobs`, `entity_metadata`, `metadata_provenance`, `metadata_refresh_logs`, `storage_objects`, `genres`. No CHECK on `sync_jobs.job_type`. |
| `src/server/db/services/enrichmentWorker.ts` | Enrichment queue worker | Claim/lease/ownership pattern, retry with backoff, dead-letter, recovery. Reference for rule D (not assumed identical). |
| `src/server/domain/genreClassifier.ts` | Deterministic genre derivation | Kept unchanged per rule E. |
| `src/server/db/repositories/metadataRepository.ts` | Metadata protection | Available metadata protection, manual priority 1000. |

Absent (contract requires):

| Path | Role |
|---|---|
| `src/server/ai/ports/aiProvider.ts` | Provider contract |
| `src/server/ai/ports/aiTask.ts` | Task contract |
| `src/server/ai/ports/aiCachePort.ts` | Cache port contract |
| `src/server/ai/ports/budgetPort.ts` | Request-limit guard + usage accounting |
| `src/server/ai/ports/errors.ts` | AI error types |
| `src/server/ai/tasks/index.ts` | Task registry |
| `src/server/ai/tasks/genreClassify.ts` | Genre classification AI task |
| `src/server/ai/tasks/bookletSummary.ts` | Booklet summary AI task |
| `src/server/ai/tasks/translateBooklet.ts` | Translate booklet AI task |
| `src/server/ai/tasks/metadataCorrection.ts` | Metadata correction AI task |
| `src/server/ai/providers/index.ts` | Provider registry |
| `src/server/ai/providers/gemini.ts` | Gemini adapter |
| `src/server/ai/providers/openAiCompatible.ts` | OpenRouter adapter |
| `src/server/ai/providers/workersAi.ts` | Workers AI adapter |
| `src/server/ai/providers/presets.ts` | Per-task model presets |
| `src/server/ai/providers/fallback.ts` | Conditional fallback |
| `src/server/ai/providers/r2Cache.ts` | R2 cache adapter (AiCachePort only, per rule C) |
| `src/server/ai/composition/createAiRuntime.ts` | Runtime composition |
| `src/server/ai/application/runAiBatch.ts` | Application lifecycle |
| `src/server/ai/application/aiService.ts` | AI service |
| `src/server/ai/validation/validateTaskInput.ts` | Input validation |
| `src/server/ai/validation/validateTaskOutput.ts` | Output validation |
| `src/server/ai/observability/aiLogger.ts` | Logging |
| `src/server/ai/observability/aiMetrics.ts` | Metrics / usage tracking |
| `src/server/ai/index.ts` | Public entry |

## Gap analysis

| Contract item | Status | Gap |
|---|---|---|
| Ports (5 files) | Missing | All ports must be created. Existing `aiJobService.ts`/`aiCache.ts` define local interfaces that do not match contract ports. |
| Task implementations (4 tasks) | Missing | No AI task files exist. `genreClassifier.ts` is deterministic tag logic, not an AI task. |
| Provider adapters (Gemini, OpenRouter, Workers AI, fallback) | Missing | `wrangler.jsonc` declares `WORKERS_AI_BINDING` but no `GEMINI_API_KEY`/`OPENROUTER_API_KEY` secrets; no provider code exists. |
| Runtime composition | Missing | No single place reads environment and assembles provider+cache+services. |
| Application services | Missing | `runAiBatch.ts` exists only as a chunked provider runner, not as an application lifecycle service. |
| Validation (input/output schemas) | Missing | No task input/output validation modules. |
| Observability (logging, usage tracking) | Missing | Usage tracked only implicitly via subrequest budget; no Neon usage-log abstraction. |
| Queue integration for AI jobs | Partial | `sync_jobs`/`enrichment_jobs` support `job_type` (no CHECK constraint), but no AI job entry type or consumer exists. |
| R2 cache contract alignment | Partial | `aiCache.ts` key `ai/<task>/<sha256(input)>` lacks task/version/prompt/schema hash and invalidation policy. |
| Request-limit guard (`budgetPort.ts`) | Partial | `subrequestBudget.ts` exists but is not exposed as `budgetPort.ts` request-limit guard + usage accounting. |

## Dependency map (contract rules)

```
ports/  (no deps on adapters or feature modules)
  ^
tasks/  (import ports only; no DB, no concrete provider)
  ^
providers/ (depend on ports + errors only; no task knowledge)
  ^
composition/ (reads env, assembles provider+cache+routing+services)
  ^
application/ (lifecycle, validation, cache, retry; no concrete adapter)
```

Current `aiJobService.ts`/`aiCache.ts` violate this: they import `subrequestBudget.ts` and `workerBindings.ts` directly and define local `AiProvider`/`AiCacheDeps` interfaces instead of contract ports.

## File change proposal

New files (Phase 1 scope — ports + validation):

1. `src/server/ai/ports/aiProvider.ts` — `AiProvider`, `AiProviderCapabilities`, `AiCompletionRequest`, `AiCompletionResult`.
2. `src/server/ai/ports/aiTask.ts` — `AiTask` contract (id, version, input/output schemas, prompt version, model config, capabilities, limits, validation).
3. `src/server/ai/ports/aiCachePort.ts` — `AiCachePort` (get/put with contract key format).
4. `src/server/ai/ports/budgetPort.ts` — request-limit guard + usage accounting. Bridges to `subrequestBudget.ts` reserve (rule A: no duplicate limit system).
5. `src/server/ai/ports/errors.ts` — AI error types.
6. `src/server/ai/validation/validateTaskInput.ts` — input validation.
7. `src/server/ai/validation/validateTaskOutput.ts` — output validation.

Modified (Phase 1 scope):
- `src/server/ai/aiJobService.ts` — align `AiProvider` interface to contract port; route through `budgetPort`.
- `src/server/ai/aiCache.ts` — align to `aiCachePort`, contract key format (task/version/prompt/schema/hash), add invalidation policy (rule B).
- `CHANGELOG.md`, `CHANGED_FILES.md` — record per governance.

Deferred to later phases:
- Tasks, providers, composition, application, observability (Phases 2–4).
- `wrangler.jsonc` secrets (`GEMINI_API_KEY`, `OPENROUTER_API_KEY`) — add when providers are implemented.

## CPU/execution risk assessment

- **Workers Free plan:** 50 subrequests per invocation. General work capped at `limit - reserve`; reserve default 8, max 1/5 of budget. AI work uses reserve via `{ allowReserved: true }`.
- **AI batch runner:** `AI_CHUNK_RESERVE = 1` subrequest per chunk of 10 inputs, charged before the call. Budget exhaustion sets `budgetStopped`; remaining items stay `pending` (no double execution).
- **R2 cache:** each get/put costs 1 subrequest (charged from AI reserve). 64 KB value cap limits payload size.
- **Risk:** if the AI reserve is fully consumed by cache reads/writes, provider calls cannot fire. Reserve must be sized so cache + provider calls fit within `resolveAiReserve(limit)`. With default budget 40, reserve = 8 subrequests — enough for ~8 provider chunks (80 items) if no cache use, fewer with cache reads.
- **CPU:** Workers Free plan ~10 ms CPU per invocation; JSON validation and hashing are cheap. Large batches stay chunked (already done).
- **Queue consumer:** must be idempotent with exponential backoff and dead-letter queue (rule D).
- **No AI in Scrobble Sync path:** AI execution must not block the dashboard or run inside sync/enrichment lifecycles.

## Rules A–E applied

A. `subrequestBudget.ts` is kept. `budgetPort.ts` bridges AI runtime to `subrequestBudget.ts` reserve; no second limit system, no duplicated mechanism.
B. Cache key includes task ID, task version, prompt version, schema/model contract version, normalized input hash. Model changes are not treated as identical results. Each task has its own invalidation policy.
C. `r2Cache.ts` implements only `AiCachePort`. No dependency on Gemini, OpenRouter, or Workers AI.
D. AI queue contract: stable job ID, idempotency key, lease/ownership mechanism, retry policy, dead-letter handling, recovery after consumer failure. References `enrichmentWorker.ts` lease pattern but is not assumed identical.
E. `genreClassifier.ts` unchanged. `genreClassify.ts` (AI task) is separate. They do not replace each other without quality testing and approval.

## Next authorized activity

Phase 1: implement ports (`aiProvider`, `aiTask`, `aiCachePort`, `budgetPort`, `errors`) and validation contracts (`validateTaskInput`, `validateTaskOutput`). Output: provider-independent foundation.
