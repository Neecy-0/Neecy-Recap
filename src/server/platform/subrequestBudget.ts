/**
 * Per-invocation subrequest budget.
 *
 * Cloudflare Workers on the Free plan allow 50 subrequests per invocation (outbound `fetch()`,
 * outbound TCP connections such as Postgres, and binding calls such as R2). This module counts
 * them inside one invocation scope so the code can stop early and checkpoint instead of failing.
 *
 * Outside a scope (Node.js entry points, scripts, unit tests) every helper is a no-op, so the
 * Node path behaves exactly as before.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** Subrequest limit of the Workers Free plan, per invocation. */
export const FREE_PLAN_SUBREQUEST_LIMIT = 50;
/** Default working budget, kept below the hard limit as a safety margin. */
export const DEFAULT_INVOCATION_BUDGET = 40;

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
  readonly limit: number;
  readonly used: number;
  /** True once the scope has closed; late work must not reuse its shared resources. */
  readonly closed: boolean;
  remaining(): number;
  canSpend(count?: number): boolean;
  /** Throws `SubrequestBudgetExceeded` when the budget cannot cover `count`. */
  spend(count?: number): void;
  /** Per-invocation shared value, created once per scope (for example one DB client). */
  resource<T>(key: string, create: () => T): T;
  /** Registers cleanup that runs when the scope closes (LIFO order). */
  onClose(handler: () => Promise<void> | void): void;
  close(): Promise<void>;
}

const scopeStorage = new AsyncLocalStorage<InvocationScope>();

function createScope(limit: number): InvocationScope {
  let used = 0;
  let closed = false;
  const resources = new Map<string, unknown>();
  const closers: Array<() => Promise<void> | void> = [];

  const scope: InvocationScope = {
    limit,
    get used() {
      return used;
    },
    get closed() {
      return closed;
    },
    remaining: () => Math.max(0, limit - used),
    canSpend: (count = 1) => used + count <= limit,
    spend: (count = 1) => {
      if (used + count > limit) {
        throw new SubrequestBudgetExceeded(limit, used);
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
    close: async () => {
      if (closed) return;
      closed = true;
      while (closers.length > 0) {
        const handler = closers.pop();
        try {
          await handler?.();
        } catch {
          // Cleanup must never mask the request result.
        }
      }
    },
  };
  return scope;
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
  limit: number = DEFAULT_INVOCATION_BUDGET
): Promise<T> {
  const scope = createScope(limit);
  try {
    return await scopeStorage.run(scope, fn);
  } finally {
    await scope.close();
  }
}

/** The active invocation scope, or `undefined` outside a Workers request (Node path). */
export function getInvocationScope(): InvocationScope | undefined {
  return scopeStorage.getStore();
}

/** Spends subrequests from the active scope. No-op outside a scope. */
export function spendSubrequests(count = 1): void {
  scopeStorage.getStore()?.spend(count);
}

/** True when the active scope can cover `count` more subrequests (always true outside a scope). */
export function canSpendSubrequests(count = 1): boolean {
  return scopeStorage.getStore()?.canSpend(count) ?? true;
}
