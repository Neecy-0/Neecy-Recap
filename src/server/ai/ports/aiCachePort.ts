/**
 * AI cache contract port.
 * Cache key must consider: task ID, task version, prompt version, schema
 * version, model ID, and normalized input hash. Model changes are not treated
 * as identical results. Each task has its own invalidation policy.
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
  modelId?: string;
  inputHash: string;
}

function sanitizeKeySegment(value: string): string {
  return value.trim().replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 64) || 'default';
}

/**
 * Builds a contract-conformant cache key:
 *   ai:<taskId>:v<taskVersion>:p<promptVersion>:s<schemaVersion>:m<modelId>:<inputHash>
 * When modelId is omitted, keeps the shorter form for backward compatibility.
 */
export function aiCacheKey(parts: CacheKeyParts): string {
  const base = `ai:${parts.taskId}:v${parts.taskVersion}:p${parts.promptVersion}:s${parts.schemaVersion}`;
  if (parts.modelId) {
    return `${base}:m${sanitizeKeySegment(parts.modelId)}:${parts.inputHash}`;
  }
  return `${base}:${parts.inputHash}`;
}

export interface CacheInvalidationPolicy {
  taskId: string;
  ttlSeconds?: number;
  onVersionChange: 'invalidate' | 'keep';
  onPromptChange: 'invalidate' | 'keep';
  onSchemaChange: 'invalidate' | 'keep';
}
