/**
 * Per-request Worker bindings (for example the R2 artwork bucket, Workers AI,
 * and Cloudflare Queues producer) made visible to Express routes.
 *
 * Express handlers do not receive the Worker `env`, so the entry point runs each request inside
 * `runWithWorkerBindings(env, ...)`. Outside a Workers request (Node path) `getWorkerBindings()`
 * returns `undefined` and every binding-dependent feature stays off.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** The subset of the R2 bucket API used for artwork and AI caching. */
export interface ArtworkR2Bucket {
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer>; httpMetadata?: { contentType?: string } } | null>;
  put(
    key: string,
    value: Uint8Array,
    options?: { httpMetadata?: { contentType?: string } }
  ): Promise<unknown>;
}

export interface WorkersAiBindingLike {
  run(model: string, input: { prompt: string; [key: string]: unknown }): Promise<unknown>;
}

export interface AiQueueMessagePayload {
  jobId: string;
  taskId: string;
  idempotencyKey: string;
}

export interface AiQueueProducerBinding {
  send(message: AiQueueMessagePayload): Promise<void>;
}

export interface WorkerBindings {
  ARTWORK_STORAGE?: ArtworkR2Bucket;
  WORKERS_AI_BINDING?: WorkersAiBindingLike;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL_ID?: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_MODEL_ID?: string;
  WORKERS_AI_MODEL_ID?: string;
  AI_JOB_QUEUE?: AiQueueProducerBinding;
}

const bindingsStorage = new AsyncLocalStorage<WorkerBindings>();

export function runWithWorkerBindings<T>(bindings: WorkerBindings, fn: () => T): T {
  return bindingsStorage.run(bindings, fn);
}

export function getWorkerBindings(): WorkerBindings | undefined {
  return bindingsStorage.getStore();
}
