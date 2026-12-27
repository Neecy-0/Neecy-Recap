/**
 * R2-backed AI cache adapter.
 *
 * Implements `AiCachePort` (get/put) only. Has no dependency on Gemini,
 * OpenRouter, or Workers AI (rule C). Stores values under the `ai/` prefix
 * of the artwork R2 bucket so AI cache keys never collide with artwork keys
 * (which use the `artwork/` prefix).
 *
 * Outside a Worker request (Node path) the R2 binding is absent and every
 * operation is a no-op: get returns null, put does nothing.
 */

import type { AiCachePort } from '../ports/aiCachePort.ts';
import { getWorkerBindings } from '../../platform/workerBindings.ts';

export interface R2CacheConfig {
  /** R2 bucket binding. Optional: absent outside a Worker request. */
  bucket?:
    | {
        get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
        put(
          key: string,
          value: Uint8Array,
          options?: { httpMetadata?: { contentType?: string } },
        ): Promise<unknown>;
      }
    | null;
}

export function createR2Cache(config: R2CacheConfig = {}): AiCachePort {
  const bucket = config.bucket ?? getWorkerBindings()?.ARTWORK_STORAGE ?? null;

  return {
    get: async (key: string): Promise<string | null> => {
      if (!bucket) return null;
      try {
        const obj = await bucket.get(key);
        if (!obj) return null;
        return new TextDecoder().decode(await obj.arrayBuffer());
      } catch {
        return null;
      }
    },

    put: async (key: string, value: string): Promise<void> => {
      if (!bucket) return;
      try {
        await bucket.put(key, new TextEncoder().encode(value), {
          httpMetadata: { contentType: 'application/json' },
        });
      } catch {
        // Best-effort cache write: a failure must not fail the request.
      }
    },
  };
}

/**
 * Convenience: builds the live R2 cache from the ambient Worker bindings.
 * Returns null outside a Worker request.
 */
export function liveR2Cache(): AiCachePort | null {
  const bucket = getWorkerBindings()?.ARTWORK_STORAGE;
  if (!bucket) return null;
  return createR2Cache({ bucket });
}