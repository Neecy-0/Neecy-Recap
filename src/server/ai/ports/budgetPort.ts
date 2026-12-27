/**
 * Budget port: request-limit guard and usage accounting abstraction.
 * Bridges the AI runtime to subrequestBudget.ts (the existing invocation
 * budget with an AI reserve). No second limit system; no duplicated mechanism.
 * Monetary budget is not used; infrastructure request limits are.
 */

import {
  canSpendSubrequests,
  spendSubrequests,
  remainingSubrequests,
  SubrequestBudgetExceeded,
  getInvocationScope,
} from '../../platform/subrequestBudget.ts';

export interface BudgetPortOptions {
  /** Allow spending from the AI reserve (default false). AI work opts in. */
  allowReserved?: boolean;
}

export interface BudgetPort {
  readonly limit: number;
  readonly used: number;
  readonly reserve: number;

  canSpend(count?: number, options?: BudgetPortOptions): boolean;
  spend(count?: number, options?: BudgetPortOptions): void;
  remaining(options?: BudgetPortOptions): number;
  exceeded(options?: BudgetPortOptions): boolean;
}

export function createBudgetPort(options: BudgetPortOptions = {}): BudgetPort {
  const scope = getInvocationScope();

  return {
    get limit() {
      return scope?.limit ?? 0;
    },
    get used() {
      return scope?.used ?? 0;
    },
    get reserve() {
      return scope?.reserve ?? 0;
    },
    canSpend: (count = 1, spendOptions) =>
      canSpendSubrequests(count, { allowReserved: options.allowReserved, ...spendOptions }),
    spend: (count = 1, spendOptions) =>
      spendSubrequests(count, { allowReserved: options.allowReserved, ...spendOptions }),
    remaining: (spendOptions) =>
      remainingSubrequests({ allowReserved: options.allowReserved, ...spendOptions }),
    exceeded: (spendOptions) => {
      const rem = remainingSubrequests({ allowReserved: options.allowReserved, ...spendOptions });
      return rem <= 0;
    },
  };
}

export { SubrequestBudgetExceeded };
