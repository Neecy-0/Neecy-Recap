/**
 * AI cache contract port.
 * Cache key must consider: task ID, task version, prompt version, schema
 * version, and normalized input hash. Model changes are not treated as
 * identical results. Each task has its own invalidation policy.
 * Cache does not store API credentials and is not the source of truth for
 * job status.
 */

export interface AiCachePort {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

export interface CacheKeyParts {
  taskId: string;
  taskVersion: number;
  promptVersion: number;
  schemaVersion: number;
  inputHash: string;
}

/** Builds a contract-conformant cache key: ai:<taskId>:v<taskVersion>:p<promptVersion>:s<schemaVersion>:<inputHash> */
export function aiCacheKey(parts: CacheKeyParts): string {
  return `ai:${parts.taskId}:v${parts.taskVersion}:p${parts.promptVersion}:s${parts.schemaVersion}:${parts.inputHash}`;
}

export interface CacheInvalidationPolicy {
  taskId: string;
  ttlSeconds?: number;
  onVersionChange: 'invalidate' | 'keep';
  onPromptChange: 'invalidate' | 'keep';
  onSchemaChange: 'invalidate' | 'keep';
}
