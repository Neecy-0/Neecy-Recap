/**
 * Artwork cache for the image proxy: Cloudflare R2 for bytes, Neon `storage_objects` as the registry.
 *
 * Read path: the registry is checked FIRST. An unregistered key never touches R2, so a miss costs
 * no R2 operation. Registered keys are read from R2; if R2 and the registry disagree, the caller
 * falls back to the provider.
 *
 * Write path: only after the upstream response passed the proxy's validation (host, content type,
 * size). Budget-aware: it writes only when the invocation budget covers the R2 put.
 *
 * Caching is best-effort. Any failure here must never fail the image request.
 */
import { createHash } from 'node:crypto';
import type { RegisterR2ObjectInput } from '../db/repositories/storageRepository.ts';
import { store } from '../persistence/store.ts';
import { canSpendSubrequests, spendSubrequests } from '../platform/subrequestBudget.ts';
import { getWorkerBindings } from '../platform/workerBindings.ts';

export const ARTWORK_BUCKET = 'neecap-r2';
export const ARTWORK_MAX_BYTES = 2 * 1024 * 1024;
const KEY_PREFIX = 'artwork/proxy/';

export interface CachedArtwork {
  bytes: Uint8Array;
  contentType: string;
}

export interface ArtworkCacheDeps {
  findRegistered(bucket: string, objectKey: string): Promise<{ contentType: string } | null>;
  readObject(objectKey: string): Promise<CachedArtwork | null>;
  writeObject(objectKey: string, bytes: Uint8Array, contentType: string): Promise<void>;
  register(input: RegisterR2ObjectInput): Promise<unknown>;
}

/** Deterministic, URL-independent key: the raw URL never appears in the bucket. */
export function artworkObjectKey(url: string): string {
  return KEY_PREFIX + createHash('sha256').update(url).digest('hex');
}

export async function readCachedArtwork(
  objectKey: string,
  deps: ArtworkCacheDeps
): Promise<CachedArtwork | null> {
  const registered = await deps.findRegistered(ARTWORK_BUCKET, objectKey);
  if (!registered) return null; // not registered: no R2 read at all
  return deps.readObject(objectKey); // null when the registry and R2 disagree
}

/** Stores validated artwork. Returns false when it was not stored (too large, or no budget). */
export async function cacheArtwork(
  objectKey: string,
  bytes: Uint8Array,
  contentType: string,
  deps: ArtworkCacheDeps
): Promise<boolean> {
  if (bytes.byteLength === 0 || bytes.byteLength > ARTWORK_MAX_BYTES) return false;
  if (!canSpendSubrequests(1)) return false; // the R2 put is the only subrequest here
  const checksumSha256 = createHash('sha256').update(bytes).digest('hex');
  await deps.writeObject(objectKey, bytes, contentType);
  await deps.register({
    bucket: ARTWORK_BUCKET,
    objectKey,
    contentType,
    fileSize: bytes.byteLength,
    checksumSha256,
    assetRole: 'artwork_proxy',
    metadata: { source: 'image_proxy' },
  });
  return true;
}

/**
 * Live adapter for the running Worker. Returns `null` when the R2 binding is absent (Node path),
 * which turns caching off entirely.
 */
export function liveArtworkCacheDeps(): ArtworkCacheDeps | null {
  const bucket = getWorkerBindings()?.ARTWORK_STORAGE;
  if (!bucket) return null;
  return {
    findRegistered: (bucketName, objectKey) => store.findStorageObject(bucketName, objectKey),
    readObject: async (objectKey) => {
      spendSubrequests(1);
      const obj = await bucket.get(objectKey);
      if (!obj) return null;
      return {
        bytes: new Uint8Array(await obj.arrayBuffer()),
        contentType: obj.httpMetadata?.contentType ?? 'image/jpeg',
      };
    },
    writeObject: async (objectKey, bytes, contentType) => {
      spendSubrequests(1);
      await bucket.put(objectKey, bytes, { httpMetadata: { contentType } });
    },
    register: (input) => store.registerStorageObject(input),
  };
}
