/**
 * Per-invocation subrequest budget.
 *
 * Cloudflare Workers on the Free plan allow 50 subrequests per invocation (outbound `fetch()`,
 * outbound TCP connections such as Postgres, and binding calls such as R2). This module counts
 * them inside one invocation scope so the code can stop early and checkpoint instead of failing.
 *
 * Inside one scope a slice of the budget can be reserved for AI work (`reserve`):
 *  - general work (API handlers, sync, enrichment, artwork proxy) may spend up to `limit - reserve`;
 *  - only callers that opt in with `{ allowReserved: true }` (the AI batch runner and AI cache) may
 *    spend the reserved part.
 * Both classes stay under the same hard `limit`, which never exceeds the Free-plan ceiling of 50.
 *
 * Outside a scope (Node.js entry points, scripts, unit tests) every helper is a no-op, so the
 * Node path behaves exactly as before.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** Subrequest limit of the Workers Free plan, per invocation. */
export const FREE_PLAN_SUBREQUEST_LIMIT = 50;
/** Default working budget, kept below the hard limit as a safety margin. */
export const DEFAULT_INVOCATION_BUDGET = 40;
/**
 * Headroom kept inside the invocation budget for AI features. Never more than a fifth of the
 * budget (see `resolveAiReserve`), so small budgets still leave usable room for general work.
 */
export const AI_SUBREQUEST_RESERVE = 8;

export interface SpendOptions {
  /** Spend from the AI reserve as well (default false: general work stops before the reserve). */
  allowReserved?: boolean;
}

export class SubrequestBudgetExceeded extends Error {
  public readonly code = 'subrequest_budget_exceeded';

  constructor(
    public readonly limit: number,
    public readonly used: number
  ) {
    super(`Subrequest budget exhausted (${used}/${limit} used in this invocation).`);
    this.name = 'SubrequestBudgetExceeded';
  }
}

export interface InvocationScope {
  /** Hard ceiling for the whole invocation (never above the Free-plan limit). */
  readonly limit: number;
  /** Part of `limit` that only AI work may spend. */
  readonly reserve: number;
  readonly used: number;
  /** True once the scope has closed; late work must not reuse its shared resources. */
  readonly closed: boolean;
  /** Remaining subrequests for the caller's class of work (general unless `allowReserved`). */
  remaining(options?: SpendOptions): number;
  canSpend(count?: number, options?: SpendOptions): boolean;
  /** Throws `SubrequestBudgetExceeded` when the budget cannot cover `count`. */
  spend(count?: number, options?: SpendOptions): void;
  /** Per-invocation shared value, created once per scope (for example one DB client). */
  resource<T>(key: string, create: () => T): T;
  /** Registers cleanup that runs when the scope closes (LIFO order). */
  onClose(handler: () => Promise<void> | void): void;
  /**
   * Keeps a background task alive with the scope: `close()` waits for every tracked task before
   * running cleanup, so the task keeps its budget and its shared DB session until it settles.
   */
  trackBackground(promise: Promise<unknown>): void;
  close(): Promise<void>;
}

const scopeStorage = new AsyncLocalStorage<InvocationScope>();

function normalizeReserve(reserve: number, limit: number): number {
  if (!Number.isFinite(reserve) || reserve <= 0) return 0;
  // At least one subrequest must stay available to general work.
  return Math.min(Math.floor(reserve), Math.max(0, limit - 1));
}

export function createInvocationScope(limit: number, reserve = 0): InvocationScope {
  let used = 0;
  let closed = false;
  let closePromise: Promise<void> | null = null;
  const safeReserve = normalizeReserve(reserve, limit);
  const resources = new Map<string, unknown>();
  const closers: Array<() => Promise<void> | void> = [];
  const pendingBackground = new Set<Promise<void>>();

  const ceiling = (options?: SpendOptions): number =>
    options?.allowReserved ? limit : limit - safeReserve;

  const runClose = async (): Promise<void> => {
    // Background tasks tracked by the scope share its budget and DB session: let them finish first.
    while (pendingBackground.size > 0) {
      await Promise.all([...pendingBackground]);
    }
    closed = true;
    while (closers.length > 0) {
      const handler = closers.pop();
      try {
        await handler?.();
      } catch {
        // Cleanup must never mask the request result.
      }
    }
  };

  const scope: InvocationScope = {
    limit,
    reserve: safeReserve,
    get used() {
      return used;
    },
    get closed() {
      return closed;
    },
    remaining: (options) => Math.max(0, ceiling(options) - used),
    canSpend: (count = 1, options) => used + count <= ceiling(options),
    spend: (count = 1, options) => {
      const max = ceiling(options);
      if (used + count > max) {
        throw new SubrequestBudgetExceeded(max, used);
      }
      used += count;
    },
    resource: <T>(key: string, create: () => T): T => {
      if (!resources.has(key)) {
        resources.set(key, create());
      }
      return resources.get(key) as T;
    },
    onClose: (handler) => {
      closers.push(handler);
    },
    trackBackground: (promise) => {
      const tracked: Promise<void> = promise.then(
        () => undefined,
        (err: unknown) => {
          console.error('[background] task failed:', err instanceof Error ? err.message : String(err));
        }
      );
      pendingBackground.add(tracked);
      void tracked.then(() => pendingBackground.delete(tracked));
    },
    close: () => {
      if (!closePromise) closePromise = runClose();
      return closePromise;
    },
  };
  return scope;
}

/**
 * AI reserve for a given invocation budget: `AI_SUBREQUEST_RESERVE`, but never more than a fifth
 * of the budget so that small budgets keep usable general headroom.
 */
export function resolveAiReserve(limit: number): number {
  const normalized = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
  return Math.min(AI_SUBREQUEST_RESERVE, Math.floor(normalized / 5));
}

/** Parses `SUBREQUEST_BUDGET`. Invalid values fall back to the default; values are capped at the Free limit. */
export function resolveBudgetLimit(raw?: string): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return DEFAULT_INVOCATION_BUDGET;
  }
  return Math.min(parsed, FREE_PLAN_SUBREQUEST_LIMIT);
}

/** Runs `fn` inside a fresh budget scope and closes the scope (running cleanup) afterwards. */
export async function runWithSubrequestBudget<T>(
  fn: () => Promise<T>,
  limit: number = DEFAULT_INVOCATION_BUDGET,
  reserve = 0
): Promise<T> {
  const scope = createInvocationScope(limit, reserve);
  try {
    return await scopeStorage.run(scope, fn);
  } finally {
    await scope.close();
  }
}

/**
 * Runs `fn` inside an existing scope without closing it. Used by the Worker entry point, which
 * returns the response immediately and closes the scope later (after background tasks settle),
 * keeping the invocation alive with `ctx.waitUntil`.
 */
export function runWithInvocationScope<T>(scope: InvocationScope, fn: () => T): T {
  return scopeStorage.run(scope, fn);
}

/** The active invocation scope, or `undefined` outside a Workers request (Node path). */
export function getInvocationScope(): InvocationScope | undefined {
  return scopeStorage.getStore();
}

/** Spends subrequests from the active scope. No-op outside a scope. */
export function spendSubrequests(count = 1, options?: SpendOptions): void {
  scopeStorage.getStore()?.spend(count, options);
}

/** True when the active scope can cover `count` more subrequests (always true outside a scope). */
export function canSpendSubrequests(count = 1, options?: SpendOptions): boolean {
  return scopeStorage.getStore()?.canSpend(count, options) ?? true;
}

/** Remaining subrequests in the active scope (infinite outside a scope, where no counting happens). */
export function remainingSubrequests(options?: SpendOptions): number {
  return scopeStorage.getStore()?.remaining(options) ?? Number.POSITIVE_INFINITY;
}
