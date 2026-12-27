/**
 * Cloudflare Worker entry point.
 *
 * - `/api/*` requests are dispatched to the shared Express application (`src/server/app.ts`)
 *   through the Node.js HTTP server compatibility layer (`cloudflare:node`). Each request runs
 *   inside its own subrequest budget scope (Free plan: 50 subrequests per invocation).
 * - Everything else is served from the `assets` directory (`./dist`) by the Workers static
 *   assets binding, with SPA fallback (`not_found_handling = "single-page-application"`).
 * - `queue()` consumes asynchronous AI jobs from the `neecap-ai-jobs` Cloudflare Queue inside
 *   its own subrequest budget scope with idempotent lease claims and retry backoff.
 *
 * Workers forbid async I/O, timers and random-value generation in global scope, so the Express
 * app and its Node handler are created lazily inside `fetch()` on the first request.
 *
 * Subrequests: the scope limit comes from `SUBREQUEST_BUDGET` (default 40, capped at 50) and a
 * slice of it is reserved for AI features (`resolveAiReserve`). Background jobs started by API
 * handlers (scrobble sync, metadata enrichment) stay inside the same scope and use the same
 * Postgres client; the response is returned right away and `ctx.waitUntil` keeps the invocation
 * alive until those jobs settle, after which the scope closes and releases the client.
 *
 * Cron: no Cron Trigger is declared here. Scheduled sync and enrichment run in GitHub Actions
 * (`.github/workflows/*.yml`), so scheduled work does not spend Worker subrequests. The exported
 * `scheduled()` handler stays available if a trigger is ever added back to `wrangler.jsonc`.
 */
import { httpServerHandler } from 'cloudflare:node';
import { createApp } from '../src/server/app.ts';
import { handleScheduled } from './scheduled.ts';
import { handleAiQueueBatch, type QueueBatchLike } from './aiQueueConsumer.ts';
import {
  runWithWorkerBindings,
  type AiQueueProducerBinding,
  type ArtworkR2Bucket,
  type WorkersAiBindingLike,
} from '../src/server/platform/workerBindings.ts';
import {
  createInvocationScope,
  resolveAiReserve,
  resolveBudgetLimit,
  runWithInvocationScope,
} from '../src/server/platform/subrequestBudget.ts';

interface StaticAssetsBinding {
  fetch(request: Request): Promise<Response>;
}

interface WorkerExecutionContext {
  waitUntil?(promise: Promise<unknown>): void;
}

export interface WorkerEnv {
  ASSETS?: StaticAssetsBinding;
  ARTWORK_STORAGE?: ArtworkR2Bucket;
  WORKERS_AI_BINDING?: WorkersAiBindingLike;
  AI_JOB_QUEUE?: AiQueueProducerBinding;
  DATABASE_URL?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL_ID?: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_MODEL_ID?: string;
  WORKERS_AI_MODEL_ID?: string;
  SUBREQUEST_BUDGET?: string;
}

type NodeHandler = ReturnType<typeof httpServerHandler>;

let nodeHandler: NodeHandler | null = null;

/** Builds the Express app once, on first use inside a request handler (never at global scope). */
function getNodeHandler(): NodeHandler {
  if (!nodeHandler) {
    const app = createApp();
    // `listen` does not bind a real port in Workers; it registers the server for httpServerHandler.
    const server = app.listen(3000);
    nodeHandler = httpServerHandler(server);
  }
  return nodeHandler;
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: WorkerExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      const nodeHandler = getNodeHandler();
      const limit = resolveBudgetLimit(env.SUBREQUEST_BUDGET);
      // General work may spend `limit - reserve`; the reserve is kept for AI features.
      const scope = createInvocationScope(limit, resolveAiReserve(limit));
      let response: Response;
      try {
        response = await runWithInvocationScope(scope, () =>
          runWithWorkerBindings(env, () => nodeHandler.fetch(request, env, ctx))
        );
      } catch (err) {
        await scope.close();
        throw err;
      }
      // The response goes out now. Background jobs tracked by the scope keep their budget and DB
      // client until they settle; closing only then, under waitUntil, keeps the invocation alive.
      const finished = scope.close();
      if (typeof ctx?.waitUntil === 'function') {
        ctx.waitUntil(finished);
      } else {
        void finished;
      }
      return response;
    }
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('Not found', { status: 404 });
  },
  /** Cloudflare Queues consumer for asynchronous AI jobs. */
  async queue(batch: QueueBatchLike, env: WorkerEnv, ctx: WorkerExecutionContext): Promise<void> {
    const limit = resolveBudgetLimit(env.SUBREQUEST_BUDGET);
    const scope = createInvocationScope(limit, resolveAiReserve(limit));
    try {
      await runWithInvocationScope(scope, () =>
        runWithWorkerBindings(env, () => handleAiQueueBatch(batch, env))
      );
    } finally {
      const finished = scope.close();
      if (typeof ctx?.waitUntil === 'function') {
        ctx.waitUntil(finished);
      } else {
        await finished;
      }
    }
  },
  /** Cron Trigger handler, kept for an optional trigger in `wrangler.jsonc` (none is declared today). */
  async scheduled(_controller: unknown, env: WorkerEnv): Promise<void> {
    await handleScheduled(env);
  },
};
