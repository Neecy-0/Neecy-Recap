/**
 * Runs API work (scrobble sync, metadata enrichment) after the response has been sent.
 *
 * - Inside a Worker invocation scope the task is tracked by the scope: it keeps spending from the
 *   same subrequest budget and reusing the same Postgres client, and the Worker entry point closes
 *   the scope only after the task settles (the close promise is handed to `ctx.waitUntil`).
 * - Outside a scope (Node.js `server.ts`, scripts) the task simply runs in the background; errors
 *   are caught and logged here instead of surfacing as unhandled rejections.
 */
import { getInvocationScope } from './subrequestBudget.ts';

export function runInBackground(task: () => Promise<unknown>): void {
  const scope = getInvocationScope();
  const promise = Promise.resolve().then(task);
  if (scope && !scope.closed) {
    scope.trackBackground(promise);
    return;
  }
  promise.catch((err: unknown) => {
    console.error('[background] task failed:', err instanceof Error ? err.message : String(err));
  });
}
