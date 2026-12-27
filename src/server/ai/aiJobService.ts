/**
 * AI batch runner. Not called from user requests: a scheduled or queued runner calls it with a
 * list of inputs and gets back a per-item result. Nothing here chooses a model or a provider.
 *
 * Per item, in order:
 *  1. cache hit            -> `cached` (no provider call, no subrequest)
 *  2. no provider          -> `not_configured` (no network at all)
 *  3. provider call        -> `completed`, and the output is cached when the budget allows
 *  4. provider error       -> `error` for that chunk only; the rest of the batch continues
 *  5. budget too small     -> remaining items stay `pending` and `budgetStopped` is set
 *
 * Provider calls are chunked. One chunk is one provider request, so it costs one subrequest
 * (charged here, before the call). A provider must make exactly one network request per `run`
 * and must not charge its own subrequests through `budgetedFetch`.
 *
 * Rule A: budget is routed through budgetPort, which bridges to subrequestBudget.ts (the
 * existing invocation budget with an AI reserve). No second limit system; no duplicated
 * mechanism.
 */
import { createBudgetPort, SubrequestBudgetExceeded } from './ports/budgetPort.ts';
import { hashInput, getCachedAiResult, putCachedAiResult, type AiCacheDeps } from './aiCache.ts';

/** Inputs per provider request. */
export const AI_CHUNK_SIZE = 10;
/** Subrequests charged per provider request. */
export const AI_CHUNK_RESERVE = 1;

export interface AiProvider {
  readonly name: string;
  /** One network request for the whole chunk. Returns one output per input, in the same order. */
  run(task: string, inputs: string[]): Promise<string[]>;
}

export type AiItemStatus = 'cached' | 'completed' | 'pending' | 'error' | 'not_configured';

export interface AiItemResult {
  index: number;
  status: AiItemStatus;
  output?: string;
  error?: string;
}

export interface AiBatchResult {
  task: string;
  provider: string | null;
  items: AiItemResult[];
  budgetStopped: boolean;
  counts: Record<AiItemStatus, number>;
}

export interface AiBatchDeps {
  provider: AiProvider | null;
  cache: AiCacheDeps | null;
}

function emptyCounts(): Record<AiItemStatus, number> {
  return { cached: 0, completed: 0, pending: 0, error: 0, not_configured: 0 };
}

function itemKey(task: string, input: string): string {
  return `ai/${task}/${hashInput(input)}`;
}

export async function runAiBatch(task: string, inputs: string[], deps: AiBatchDeps): Promise<AiBatchResult> {
  const items: AiItemResult[] = inputs.map((_, index) => ({ index, status: 'pending' as AiItemStatus }));
  const keys = inputs.map((input) => itemKey(task, input));

  // 1. Cache lookups (best-effort: a failed read is a miss).
  if (deps.cache) {
    for (const item of items) {
      try {
        const hit = await getCachedAiResult(keys[item.index], deps.cache);
        if (hit !== null) {
          item.status = 'cached';
          item.output = hit;
        }
      } catch {
        // miss
      }
    }
  }

  const misses = items.filter((item) => item.status === 'pending').map((item) => item.index);

  // 2. No provider configured: nothing to call, nothing to spend.
  if (!deps.provider) {
    for (const index of misses) items[index].status = 'not_configured';
    return finish(task, null, items, false);
  }

  // 3-5. Provider calls, chunk by chunk, within the invocation budget.
  // AI work opts into the AI reserve of the invocation budget (rule A: budgetPort bridges to
  // subrequestBudget.ts; no second limit system).
  const budget = createBudgetPort({ allowReserved: true });
  let budgetStopped = false;
  for (let start = 0; start < misses.length && !budgetStopped; start += AI_CHUNK_SIZE) {
    const chunk = misses.slice(start, start + AI_CHUNK_SIZE);
    if (!budget.canSpend(AI_CHUNK_RESERVE)) {
      budgetStopped = true;
      break;
    }
    try {
      budget.spend(AI_CHUNK_RESERVE);
      const outputs = await deps.provider.run(
        task,
        chunk.map((index) => inputs[index])
      );
      if (!Array.isArray(outputs) || outputs.length !== chunk.length) {
        for (const index of chunk) {
          items[index].status = 'error';
          items[index].error = 'Provider returned a mismatched number of outputs.';
        }
        continue;
      }
      for (let i = 0; i < chunk.length; i++) {
        const index = chunk[i];
        items[index].status = 'completed';
        items[index].output = outputs[i];
        if (deps.cache) {
          try {
            await putCachedAiResult(keys[index], outputs[i], deps.cache, budget);
          } catch {
            // Caching is best-effort; the result is still returned.
          }
        }
      }
    } catch (err) {
      if (err instanceof SubrequestBudgetExceeded) {
        budgetStopped = true;
        break;
      }
      const message = err instanceof Error ? err.message : 'Provider call failed.';
      for (const index of chunk) {
        items[index].status = 'error';
        items[index].error = message;
      }
    }
  }

  return finish(task, deps.provider.name, items, budgetStopped);
}

function finish(
  task: string,
  provider: string | null,
  items: AiItemResult[],
  budgetStopped: boolean
): AiBatchResult {
  const counts = emptyCounts();
  for (const item of items) counts[item.status]++;
  return { task, provider, items, budgetStopped, counts };
}
