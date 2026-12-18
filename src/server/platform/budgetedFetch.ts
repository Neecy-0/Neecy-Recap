/**
 * `fetch` wrapper that counts the call against the active invocation budget.
 *
 * Rejects with `SubrequestBudgetExceeded` before any network call when the budget is exhausted.
 * Outside a budget scope it behaves exactly like the global `fetch`.
 */
import { spendSubrequests } from './subrequestBudget.ts';

export async function budgetedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  spendSubrequests(1);
  return fetch(input, init);
}
