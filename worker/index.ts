/**
 * Cloudflare Worker entry point.
 *
 * - `/api/*` requests are dispatched to the shared Express application (`src/server/app.ts`)
 *   through the Node.js HTTP server compatibility layer (`cloudflare:node`).
 * - Everything else is served from the `assets` directory (`./dist`) by the Workers static
 *   assets binding, with SPA fallback (`not_found_handling = "single-page-application"`).
 *
 * Required configuration: `wrangler.jsonc` at the repository root.
 * Environment: `DATABASE_URL` (Neon PostgreSQL connection string) should be provided as a Worker
 * secret; without it the app runs in its (ephemeral, non-persistent) fallback mode.
 */
import { httpServerHandler } from 'cloudflare:node';
import { createApp } from '../src/server/app.ts';

interface StaticAssetsBinding {
  fetch(request: Request): Promise<Response>;
}

export interface WorkerEnv {
  ASSETS?: StaticAssetsBinding;
}

const app = createApp();
// `listen` does not bind a real port in Workers; it registers the server for httpServerHandler.
const server = app.listen(3000);
const nodeHandler = httpServerHandler(server);

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: unknown): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      return nodeHandler.fetch(request, env, ctx);
    }
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('Not found', { status: 404 });
  },
};
