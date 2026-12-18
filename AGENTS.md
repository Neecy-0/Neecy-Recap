# Workspace notes (Neecap Music / Neecy-Recap)

- Baseline: `uploads/Neecy-Recap-main 5.zip` (repo `Neecy-0/Neecy-Recap`, batches A–G) is applied to the workspace root.
- Cron: scheduled sync + enrichment run ONLY in GitHub Actions (`.github/workflows/*.yml`). Do not modify those
  workflows unless the user asks. `wrangler.jsonc` deliberately has NO `triggers.crons`; `worker/scheduled.ts` and
  the exported `scheduled()` handler stay as an optional, dormant path.
- Workers runtime: `POST /api/v1/scrobbles/sync` and `/enrich` run their job in the request background via
  `runInBackground()` (`src/server/platform/background.ts`). Inside a Worker invocation the task is tracked by the
  subrequest-budget scope; `worker/index.ts` returns the response immediately, hands `scope.close()` to
  `ctx.waitUntil`, and `close()` waits for tracked background tasks before releasing the shared pg client.
  On Workers the job is capped to a short slice (`WORKER_SYNC_MAX_PAGES = 2`, `WORKER_ENRICH_MAX_JOBS = 5`,
  `WORKER_ENRICH_MAX_DURATION_MS = 15000`) and reported as `[partial] ... continues with GitHub Actions`.
  Node path (`server.ts`, scripts) stays uncapped.
- Workers cross-request rule (`handle_cross_request_promise_resolution`): never await a promise created by an
  earlier request. `PersistenceStore.ensureInitialized()` runs its bootstrap per invocation via
  `scope.resource(...)` (never a module-level `initPromise`); only the hydrated result is shared across requests.
  Projection is re-read from Neon every `WORKER_REFRESH_TTL_MS` (30 s, once per invocation). `enqueueNeonWrite()`
  uses `scope.trackBackground()` in Workers; the module-level `writeQueue` is Node-only.
- Subrequest budget (`src/server/platform/subrequestBudget.ts`): Free plan = 50/invocation. `SUBREQUEST_BUDGET`
  default 40, capped at 50. `AI_SUBREQUEST_RESERVE = 8` is kept inside the limit: general work stops at
  `limit - reserve`; only callers passing `{ allowReserved: true }` (aiJobService, aiCache) may spend the reserve.
  `resolveAiReserve(limit) = min(8, floor(limit / 5))`. Don't bypass `budgetedFetch`/`spendSubrequests` for new
  outbound calls; DB queries reuse one pg client per invocation (costs 1 subrequest).
- Install: `npm ci` (canonical here). Workers Builds runs `bun install --frozen-lockfile`, so keep
  `bun.lock` in sync. Override `iconv-lite@^0.6.3` is required.
- Tests: `npm test` (18 files, includes `storeNeonLifecycle.test.ts`). `realPostgresReconciliation.test.ts` is heavy (PGlite) and can flake
  when run in parallel on a loaded box; re-run the file alone before treating it as a real failure.
- Preview runs without `DATABASE_URL` → `local_fallback`, which loads `.neecap-store.json` (legacy fixture).
  With `DATABASE_URL` set the store uses Neon and never touches that file. Tests may mutate `.neecap-store.json`;
  restore it from the baseline zip afterwards.
- Deliberate deviations from baseline 5:
  - `src/server/app.ts`: baseline imported `../platform/budgetedFetch.ts` (wrong path — made deploy fail);
    fixed to `./platform/budgetedFetch.ts`. Upstream bug, keep the fix when re-baselining.
  - `wrangler.jsonc`: `name` is `music-studio` (the deployed Worker's real name), not `neecap-music`.
  - `wrangler.jsonc`: no Cron Trigger (cron is GitHub Actions only, to save Worker subrequests).
  - `wrangler.jsonc`: `r2_buckets` declares binding `ARTWORK_STORAGE` -> bucket `neecap-r2`. The user calls the
    bucket "ARTWORK_STORAGE", but R2 bucket names must be lowercase letters/digits/hyphens (Wrangler rejects
    uppercase/underscore), so `ARTWORK_STORAGE` can only be the binding name. If the bucket's real name differs,
    change only `bucket_name`.
  - `workerRuntime.test.ts`: W-1 expects `music-studio` + the ARTWORK_STORAGE binding; W-6 expects no cron
    trigger, AI reserve in the limit, background close under `waitUntil`.
  - `subrequestBudget.test.ts`: SB-11..SB-13 cover the AI reserve and deferred scope close.
- Secrets: never paste into chat/files. `DATABASE_URL` goes to Cloudflare Worker settings / `wrangler secret put`,
  or Project Secrets (Development) to make the preview read Neon.
