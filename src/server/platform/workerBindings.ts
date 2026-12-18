/**
 * Per-request Worker bindings (for example the R2 artwork bucket) made visible to Express routes.
 *
 * Express handlers do not receive the Worker `env`, so the entry point runs each request inside
 * `runWithWorkerBindings(env, ...)`. Outside a Workers request (Node path) `getWorkerBindings()`
 * returns `undefined` and every binding-dependent feature stays off.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** The subset of the R2 bucket API used for artwork caching. */
export interface ArtworkR2Bucket {
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer>; httpMetadata?: { contentType?: string } } | null>;
  put(
    key: string,
    value: Uint8Array,
    options?: { httpMetadata?: { contentType?: string } }
  ): Promise<unknown>;
}

export interface WorkerBindings {
  ARTWORK_STORAGE?: ArtworkR2Bucket;
}

const bindingsStorage = new AsyncLocalStorage<WorkerBindings>();

export function runWithWorkerBindings<T>(bindings: WorkerBindings, fn: () => T): T {
  return bindingsStorage.run(bindings, fn);
}

export function getWorkerBindings(): WorkerBindings | undefined {
  return bindingsStorage.getStore();
}
