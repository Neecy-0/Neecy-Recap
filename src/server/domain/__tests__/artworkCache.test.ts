import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  ARTWORK_BUCKET,
  ARTWORK_MAX_BYTES,
  artworkObjectKey,
  cacheArtwork,
  readCachedArtwork,
  type ArtworkCacheDeps,
} from '../artworkCache.ts';
import { runWithSubrequestBudget } from '../../platform/subrequestBudget.ts';

function fakeDeps(opts: { registered?: boolean; objectPresent?: boolean } = {}) {
  const writes: Array<{ key: string; bytes: Uint8Array; contentType: string }> = [];
  const registrations: Array<Record<string, unknown>> = [];
  const reads: string[] = [];
  const stored = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const deps: ArtworkCacheDeps = {
    findRegistered: async (bucket, key) => {
      assert.equal(bucket, ARTWORK_BUCKET);
      return opts.registered ? { contentType: 'image/png' } : null;
    },
    readObject: async (key) => {
      reads.push(key);
      if (opts.objectPresent === false) return null;
      return { bytes: new Uint8Array([1, 2, 3]), contentType: 'image/png' };
    },
    writeObject: async (key, bytes, contentType) => {
      writes.push({ key, bytes, contentType });
      stored.set(key, { bytes, contentType });
    },
    register: async (input) => {
      registrations.push(input as unknown as Record<string, unknown>);
      return input;
    },
  };
  return { deps, writes, registrations, reads };
}

const SAMPLE_URL = 'https://coverartarchive.org/release/00000000-0000-4000-8000-000000000001/front-500.jpg';

test('AC-1: an unregistered key never reads R2 (a miss costs no R2 operation)', async () => {
  const { deps, reads } = fakeDeps({ registered: false });
  const hit = await readCachedArtwork(artworkObjectKey(SAMPLE_URL), deps);
  assert.equal(hit, null);
  assert.deepEqual(reads, []);
});

test('AC-2: a registered key is served from R2', async () => {
  const { deps, reads } = fakeDeps({ registered: true });
  const hit = await readCachedArtwork(artworkObjectKey(SAMPLE_URL), deps);
  assert.ok(hit);
  assert.equal(hit.contentType, 'image/png');
  assert.equal(reads.length, 1);
});

test('AC-3: registry and R2 disagree (registered, object missing) falls back to null', async () => {
  const { deps } = fakeDeps({ registered: true, objectPresent: false });
  assert.equal(await readCachedArtwork(artworkObjectKey(SAMPLE_URL), deps), null);
});

test('AC-4: stored artwork is registered with the correct size and SHA-256 checksum', async () => {
  const { deps, writes, registrations } = fakeDeps();
  const bytes = new Uint8Array([9, 8, 7, 6, 5]);
  const key = artworkObjectKey(SAMPLE_URL);
  const stored = await runWithSubrequestBudget(() => cacheArtwork(key, bytes, 'image/jpeg', deps), 5);
  assert.equal(stored, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].key, key);
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].bucket, ARTWORK_BUCKET);
  assert.equal(registrations[0].fileSize, 5);
  assert.equal(
    registrations[0].checksumSha256,
    createHash('sha256').update(bytes).digest('hex')
  );
});

test('AC-5: artwork over the size limit is never stored', async () => {
  const { deps, writes, registrations } = fakeDeps();
  const big = new Uint8Array(ARTWORK_MAX_BYTES + 1);
  const stored = await runWithSubrequestBudget(
    () => cacheArtwork(artworkObjectKey(SAMPLE_URL), big, 'image/jpeg', deps),
    5
  );
  assert.equal(stored, false);
  assert.equal(writes.length, 0);
  assert.equal(registrations.length, 0);
});

test('AC-6: with no budget left, artwork is served but not stored', async () => {
  const { deps, writes } = fakeDeps();
  const stored = await runWithSubrequestBudget(
    () => cacheArtwork(artworkObjectKey(SAMPLE_URL), new Uint8Array([1]), 'image/jpeg', deps),
    0
  );
  assert.equal(stored, false);
  assert.equal(writes.length, 0);
});

test('AC-7: keys are deterministic per URL, differ between URLs, and never contain the URL', () => {
  const a = artworkObjectKey(SAMPLE_URL);
  const b = artworkObjectKey(SAMPLE_URL);
  const c = artworkObjectKey(SAMPLE_URL + '&x=1');
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.ok(a.startsWith('artwork/proxy/'));
  assert.ok(!a.includes('coverartarchive'));
});
