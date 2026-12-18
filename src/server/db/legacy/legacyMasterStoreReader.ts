import fs from 'node:fs';
import path from 'node:path';
import type {
  AlbumEntity,
  AppSettings,
  ArtistEntity,
  BookletDocument,
  NormalizedScrobble,
  RawScrobble,
  SyncJob,
  TrackEntity,
  WorkspaceConfig,
} from '../../../shared/types.ts';
import type { DbQueryable, LegacyMigrationCounts } from '../types.ts';

export interface LegacyMasterStoreSnapshot {
  rawScrobbles: RawScrobble[];
  normalizedScrobbles: NormalizedScrobble[];
  artists: ArtistEntity[];
  albums: AlbumEntity[];
  tracks: TrackEntity[];
  workspaces: WorkspaceConfig[];
  syncJobs: SyncJob[];
  booklets?: BookletDocument[];
  settings: AppSettings;
}

export interface LegacyReadResult {
  sourceLabel: string;
  updatedAt: string | null;
  snapshot: LegacyMasterStoreSnapshot;
}

export function normalizeLegacySnapshot(raw: unknown): LegacyMasterStoreSnapshot {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Partial<LegacyMasterStoreSnapshot>;
  const settings = (obj.settings && typeof obj.settings === 'object'
    ? obj.settings
    : {}) as Partial<AppSettings>;

  return {
    rawScrobbles: Array.isArray(obj.rawScrobbles) ? obj.rawScrobbles : [],
    normalizedScrobbles: Array.isArray(obj.normalizedScrobbles) ? obj.normalizedScrobbles : [],
    artists: Array.isArray(obj.artists) ? obj.artists : [],
    albums: Array.isArray(obj.albums) ? obj.albums : [],
    tracks: Array.isArray(obj.tracks) ? obj.tracks : [],
    workspaces: Array.isArray(obj.workspaces) ? obj.workspaces : [],
    syncJobs: Array.isArray(obj.syncJobs) ? obj.syncJobs : [],
    booklets: Array.isArray(obj.booklets) ? obj.booklets : [],
    settings: {
      listenbrainzUsername: settings.listenbrainzUsername ?? '',
      lastSyncAt: settings.lastSyncAt ?? null,
      autoEnrichOnSync: Boolean(settings.autoEnrichOnSync),
      syncCheckpoints:
        settings.syncCheckpoints && typeof settings.syncCheckpoints === 'object'
          ? settings.syncCheckpoints
          : {},
    },
  };
}

export function computeLegacySnapshotCounts(snapshot: LegacyMasterStoreSnapshot): LegacyMigrationCounts {
  let externalEntityIds = 0;
  for (const a of snapshot.artists) if (a.mbid) externalEntityIds++;
  for (const al of snapshot.albums) if (al.mbid) externalEntityIds++;
  for (const t of snapshot.tracks) if (t.mbid) externalEntityIds++;

  const checkpointsCount = Object.keys(snapshot.settings.syncCheckpoints ?? {}).length;

  return {
    rawScrobbles: snapshot.rawScrobbles.length,
    normalizedScrobbles: snapshot.normalizedScrobbles.length,
    artists: snapshot.artists.length,
    albums: snapshot.albums.length,
    tracks: snapshot.tracks.length,
    externalEntityIds,
    syncCheckpoints: checkpointsCount,
    syncJobs: snapshot.syncJobs.length,
    workspaces: snapshot.workspaces.length,
    booklets: snapshot.booklets?.length ?? 0,
  };
}

/**
 * Strictly READ-ONLY archive reader for legacy neecap_storage.key = 'master_store'.
 * Never creates, modifies, truncates, or deletes neecap_storage or master_store.
 */
export async function readLegacyMasterStoreFromNeon(
  db: DbQueryable,
  key = 'master_store'
): Promise<LegacyReadResult | null> {
  try {
    const existsRes = await db.query<{ present: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables
         WHERE table_schema = 'public' AND table_name = 'neecap_storage'
       ) AS present;`
    );
    if (!existsRes.rows[0]?.present) {
      return null;
    }

    const res = await db.query<{ data: unknown; updated_at?: string | Date | null }>(
      `SELECT data, updated_at FROM neecap_storage WHERE key = $1 LIMIT 1;`,
      [key]
    );
    if (res.rows.length === 0) {
      return null;
    }

    const row = res.rows[0];
    return {
      sourceLabel: `neon:neecap_storage:${key}`,
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
      snapshot: normalizeLegacySnapshot(row.data),
    };
  } catch (err) {
    throw new Error(
      `Failed reading legacy master_store from Neon (read-only): ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
}

export function readLegacyMasterStoreFromFile(filePath?: string): LegacyReadResult | null {
  const target = filePath
    ? path.resolve(process.cwd(), filePath)
    : path.resolve(process.cwd(), '.neecap-store.json');
  if (!fs.existsSync(target)) {
    return null;
  }
  const raw = JSON.parse(fs.readFileSync(target, 'utf-8'));
  return {
    sourceLabel: `file:${target}`,
    updatedAt: fs.statSync(target).mtime.toISOString(),
    snapshot: normalizeLegacySnapshot(raw),
  };
}
