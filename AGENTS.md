# Agent Instructions — Neecy-Recap

## AI Module Contract

The technical contract for the AI module is at `CAI_ MODULE.md` (repository root). It is the binding reference for all agents implementing `src/server/ai/`.

Key rules from the contract:

* No implementation before the repository audit (Phase 0) is complete.
* Do not commit, deploy, or change the production database.
* Do not change existing persistence contracts (ListenBrainz, MusicBrainz, CAA).
* Tasks only import ports; they never access the database directly or know concrete providers.
* Providers only depend on ports and errors; they never know task implementations.
* Composition (`createAiRuntime.ts`) is the only place that reads environment and assembles the runtime.
* Model IDs are per-task configuration; never hardcoded in a task.
* Fallback is conditional on error type; invalid input/configuration stops without fallback.
* Every request has technical limits (input tokens, output tokens, timeout, retry limit, max size, provider limits).
* Usage is tracked; no global monetary budget.
* AI output is never the final result until it passes validation.
* AI has no direct database access; metadata changes require manual approval.

## Repository conventions

* Follow the existing batch pattern: each change has a CHANGELOG.md entry and a CHANGED_FILES.md entry.
* Existing AI files: `src/server/ai/aiJobService.ts`, `src/server/ai/aiCache.ts`, `src/server/ai/__tests__/`.
* Do not duplicate `aiJobService.ts`, `aiCache.ts`, or existing repositories.
