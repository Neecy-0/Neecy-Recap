/**
 * Content-addressed cache for AI results.
 *
 * Key = `ai/<task>/<sha256(input)>`, so the same task and input always map to the same entry and
 * the input text never appears in the key. Values are stored as text in the artwork R2 bucket under
 * the `ai/` prefix (artwork keys use `artwork/`, so the two never collide).
 *
 * Caching is best-effort: a miss or a failed read simply means the provider is called. A write is
 * skipped when the invocation budget cannot cover it or when the value is too large.
 */
import { createHash } from 'node:crypto';
import { canSpendSubrequests, spendSubrequests } from '../platform/subrequestBudget.ts';
import { getWorkerBindings } from '../platform/workerBindings.ts';

export const AI_CACHE_MAX_BYTES = 64 * 1024;
const TASK_PATTERN = /^[a-z0-9_-]{1,40}$/;
/** Cache reads/writes are AI work, so they may spend the AI reserve of the invocation budget. */
const AI_SPEND = { allowReserved: true } as const;

export interface AiCacheDeps {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

export function aiCacheKey(task: string, input: string): string {
  if (!TASK_PATTERN.test(task)) {
    throw new Error(`Invalid AI task name: ${task}`);
  }
  return `ai/${task}/${createHash('sha256').update(input, 'utf8').digest('hex')}`;
}

export async function getCachedAiResult(key: string, deps: AiCacheDeps): Promise<string | null> {
  return deps.get(key);
}

/** Stores a result if the budget allows it and it is within the size limit. */
export async function putCachedAiResult(key: string, value: string, deps: AiCacheDeps): Promise<boolean> {
  if (Buffer.byteLength(value, 'utf8') > AI_CACHE_MAX_BYTES) return false;
  if (!canSpendSubrequests(1, AI_SPEND)) return false;
  await deps.put(key, value);
  return true;
}

/** Live adapter over the artwork bucket. `null` when the R2 binding is absent (Node path). */
export function liveAiCacheDeps(): AiCacheDeps | null {
  const bucket = getWorkerBindings()?.ARTWORK_STORAGE;
  if (!bucket) return null;
  return {
    get: async (key) => {
      spendSubrequests(1, AI_SPEND);
      const obj = await bucket.get(key);
      if (!obj) return null;
      return new TextDecoder().decode(await obj.arrayBuffer());
    },
    put: async (key, value) => {
      spendSubrequests(1, AI_SPEND);
      await bucket.put(key, new TextEncoder().encode(value), {
        httpMetadata: { contentType: 'application/json' },
      });
    },
  };
}
