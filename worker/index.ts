/**
 * Cloudflare Worker entry point.
 *
 * - `/api/*` requests are dispatched to the shared Express application (`src/server/app.ts`)
 *   through the Node.js HTTP server compatibility layer (`cloudflare:node`). Each request runs
 *   inside its own subrequest budget scope (Free plan: 50 subrequests per invocation).
 * - Everything else is served from the `assets` directory (`./dist`) by the Workers static
 *   assets binding, with SPA fallback (`not_found_handling = "single-page-application"`).
 *
 * Workers forbid async I/O, timers and random-value generation in global scope, so the Express
 * app and its Node handler are created lazily inside `fetch()` on the first request.
 *
 * Required configuration: `wrangler.jsonc` at the repository root.
 * Environment: `DATABASE_URL` (Neon PostgreSQL connection string) should be provided as a Worker
 * secret; without it the app runs in its (ephemeral, non-persistent) fallback mode.
 * Optional: `SUBREQUEST_BUDGET` (1..50, default 40) caps subrequests per request.
 */
import { httpServerHandler } from 'cloudflare:node';
import { createApp } from '../src/server/app.ts';
import { handleScheduled } from './scheduled.ts';
import { runWithWorkerBindings, type ArtworkR2Bucket } from '../src/server/platform/workerBindings.ts';
import {
  resolveBudgetLimit,
  runWithSubrequestBudget,
} from '../src/server/platform/subrequestBudget.ts';

interface StaticAssetsBinding {
  fetch(request: Request): Promise<Response>;
}

export interface WorkerEnv {
  ASSETS?: StaticAssetsBinding;
  ARTWORK_STORAGE?: ArtworkR2Bucket;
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
  async fetch(request: Request, env: WorkerEnv, ctx: unknown): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      const nodeHandler = getNodeHandler();
      return runWithSubrequestBudget(
        () => runWithWorkerBindings(env, () => nodeHandler.fetch(request, env, ctx)),
        resolveBudgetLimit(env.SUBREQUEST_BUDGET)
      );
    }
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('Not found', { status: 404 });
  },
  /** Cron Trigger: serves jobs queued by the API within one subrequest budget. */
  async scheduled(_controller: unknown, env: WorkerEnv): Promise<void> {
    await handleScheduled(env);
  },
};
