import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import type {
  AlbumEntity,
  AppSettings,
  ArtistEntity,
  MetadataStatus,
  NormalizedScrobble,
  RawScrobble,
  SourceType,
  SyncCheckpoint,
  SyncJob,
  TrackEntity,
  WorkspaceConfig,
} from '../../shared/types.ts';
import { deriveMainAndSubGenre } from '../domain/genreClassifier.ts';
import type { RecordingDimensionMetadata } from '../integrations/listenbrainz.ts';
import { initNeonSync, loadSnapshotFromNeon, saveSnapshotToNeon } from './neonSync.ts';

interface PersistedSnapshot {
  rawScrobbles: RawScrobble[];
  normalizedScrobbles: NormalizedScrobble[];
  artists: ArtistEntity[];
  albums: AlbumEntity[];
  tracks: TrackEntity[];
  workspaces: WorkspaceConfig[];
  syncJobs: SyncJob[];
  settings: AppSettings;
}

const DATA_FILE = path.resolve(process.cwd(), '.neecap-store.json');

class PersistenceStore {
  private state: PersistedSnapshot = {
    rawScrobbles: [],
    normalizedScrobbles: [],
    artists: [],
    albums: [],
    tracks: [],
    workspaces: [],
    syncJobs: [],
    settings: {
      listenbrainzUsername: process.env.LISTENBRAINZ_USERNAME || '',
      lastSyncAt: null,
      autoEnrichOnSync: false,
      syncCheckpoints: {},
    },
  };

  private dedupIndex = new Set<string>();

  constructor() {
    this.loadFromDisk();
    this.rebuildDedupIndex();
    initNeonSync().then(async (connected) => {
      if (connected) {
        const neonData = await loadSnapshotFromNeon();
        if (neonData && typeof neonData === 'object' && 'rawScrobbles' in neonData) {
          this.state = neonData as PersistedSnapshot;
          this.rebuildDedupIndex();
          console.log('[PersistenceStore] State successfully synchronized from Neon PostgreSQL.');
        } else if (this.state.rawScrobbles.length > 0) {
          // Push local data to Neon if Neon is empty
          await saveSnapshotToNeon(this.state);
        }
      }
    });
  }

  private loadFromDisk() {
    try {
      if (fs.existsSync(DATA_FILE)) {
        const raw = fs.readFileSync(DATA_FILE, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<PersistedSnapshot>;
        this.state = {
          rawScrobbles: parsed.rawScrobbles ?? [],
          normalizedScrobbles: parsed.normalizedScrobbles ?? [],
          artists: parsed.artists ?? [],
          albums: parsed.albums ?? [],
          tracks: parsed.tracks ?? [],
          workspaces: parsed.workspaces ?? [],
          syncJobs: parsed.syncJobs ?? [],
          settings: {
            listenbrainzUsername:
              parsed.settings?.listenbrainzUsername ??
              process.env.LISTENBRAINZ_USERNAME ??
              '',
            lastSyncAt: parsed.settings?.lastSyncAt ?? null,
            autoEnrichOnSync: parsed.settings?.autoEnrichOnSync ?? false,
            syncCheckpoints: parsed.settings?.syncCheckpoints ?? {},
          },
        };
      }
    } catch {
      // Keep fresh in-memory state if disk snapshot is missing or unreadable
    }
  }

  private flushToDisk() {
    try {
      fs.writeFileSync(DATA_FILE, JSON.stringify(this.state), 'utf-8');
    } catch {
      // Ephemeral/read-only environment fallback: stay operational in memory
    }
    saveSnapshotToNeon(this.state);
  }

  private makeFallbackKey(
    sourceId: SourceType,
    listenedAtUtc: string,
    trackName: string,
    artistName: string
  ): string {
    return `fallback:${sourceId}:${listenedAtUtc}:${trackName.trim().toLowerCase()}:${artistName.trim().toLowerCase()}`;
  }

  private rebuildDedupIndex() {
    this.dedupIndex.clear();
    for (const raw of this.state.rawScrobbles) {
      if (raw.sourceScrobbleId) {
        this.dedupIndex.add(`src:${raw.sourceId}:${raw.sourceScrobbleId}`);
      }
    }
    for (const norm of this.state.normalizedScrobbles) {
      this.dedupIndex.add(
        this.makeFallbackKey(norm.sourceId, norm.listenedAtUtc, norm.trackName, norm.artistName)
      );
    }
  }

  public getSettings(): AppSettings {
    return { ...this.state.settings };
  }

  public updateSettings(patch: Partial<AppSettings>): AppSettings {
    this.state.settings = {
      ...this.state.settings,
      ...patch,
      syncCheckpoints: patch.syncCheckpoints ?? this.state.settings.syncCheckpoints ?? {},
    };
    this.flushToDisk();
    return this.getSettings();
  }

  public getSyncCheckpoint(username: string): SyncCheckpoint {
    const key = username.trim().toLowerCase();
    const map = this.state.settings.syncCheckpoints ?? {};
    if (map[key]) {
      return { ...map[key] };
    }

    // Bootstrap checkpoint from any existing ListenBrainz scrobbles for this user
    let newestTs: number | null = null;
    let oldestTs: number | null = null;
    const prefix = `${username.trim()}:`;
    const prefixLower = prefix.toLowerCase();

    for (const raw of this.state.rawScrobbles) {
      if (raw.sourceId !== 'listenbrainz') continue;
      if (raw.sourceScrobbleId && !raw.sourceScrobbleId.toLowerCase().startsWith(prefixLower)) {
        continue;
      }
      const ts = Number((raw.rawPayload as { listened_at?: number })?.listened_at);
      if (!Number.isNaN(ts) && ts > 0) {
        newestTs = newestTs === null ? ts : Math.max(newestTs, ts);
        oldestTs = oldestTs === null ? ts : Math.min(oldestTs, ts);
      }
    }

    return {
      username: username.trim(),
      newestTs,
      oldestTs,
      historyExhausted: false,
      updatedAt: new Date().toISOString(),
    };
  }

  public updateSyncCheckpoint(username: string, patch: Partial<SyncCheckpoint>): SyncCheckpoint {
    const key = username.trim().toLowerCase();
    const current = this.getSyncCheckpoint(username);
    const updated: SyncCheckpoint = {
      ...current,
      ...patch,
      username: username.trim(),
      updatedAt: new Date().toISOString(),
    };
    this.state.settings.syncCheckpoints = {
      ...(this.state.settings.syncCheckpoints ?? {}),
      [key]: updated,
    };
    this.flushToDisk();
    return updated;
  }

  public getRawScrobbles(): RawScrobble[] {
    return this.state.rawScrobbles;
  }

  public getNormalizedScrobbles(): NormalizedScrobble[] {
    return this.state.normalizedScrobbles;
  }

  public getArtists(): ArtistEntity[] {
    return this.state.artists;
  }

  public getAlbums(): AlbumEntity[] {
    return this.state.albums;
  }

  public getTracks(): TrackEntity[] {
    return this.state.tracks;
  }

  public ingestScrobbleBatch(
    items: {
      sourceId: SourceType;
      sourceScrobbleId: string | null;
      rawPayload: Record<string, unknown>;
      trackName: string;
      artistName: string;
      albumName: string | null;
      listenedAtUtc: string;
      originalTimestamp: string;
      recordingMbid?: string | null;
      artistMbid?: string | null;
      releaseMbid?: string | null;
      metadataStatus?: MetadataStatus;
      releaseYear?: number | null;
      mainGenre?: string | null;
      subGenre?: string | null;
      area?: string | null;
      tags?: string[];
    }[]
  ): { inserted: number; duplicates: number; errors: number; insertedIds: string[] } {
    let inserted = 0;
    let duplicates = 0;
    let errors = 0;
    const insertedIds: string[] = [];

    for (const item of items) {
      if (!item.trackName?.trim() || !item.artistName?.trim() || !item.listenedAtUtc) {
        errors++;
        continue;
      }

      const srcKey = item.sourceScrobbleId
        ? `src:${item.sourceId}:${item.sourceScrobbleId}`
        : null;
      const fallbackKey = this.makeFallbackKey(
        item.sourceId,
        item.listenedAtUtc,
        item.trackName,
        item.artistName
      );

      if ((srcKey && this.dedupIndex.has(srcKey)) || this.dedupIndex.has(fallbackKey)) {
        duplicates++;
        continue;
      }

      const derivedGenres =
        !item.mainGenre && item.tags && item.tags.length > 0
          ? deriveMainAndSubGenre(item.tags.map((name) => ({ name })))
          : null;
      const resolvedMainGenre = item.mainGenre ?? derivedGenres?.mainGenre ?? null;
      const resolvedSubGenre = item.subGenre ?? derivedGenres?.subGenre ?? null;

      const now = new Date().toISOString();
      const rawId = uuidv4();
      const rawRecord: RawScrobble = {
        id: rawId,
        sourceId: item.sourceId,
        sourceScrobbleId: item.sourceScrobbleId,
        rawPayload: item.rawPayload,
        ingestedAt: now,
      };

      const artistEntity = this.resolveOrCreateArtist(
        item.artistName.trim(),
        item.artistMbid ?? null,
        item.metadataStatus ?? (item.artistMbid ? 'Available' : 'Pending'),
        item.tags,
        item.area ?? null,
        resolvedMainGenre,
        resolvedSubGenre
      );

      const albumEntity = item.albumName?.trim()
        ? this.resolveOrCreateAlbum(
            item.albumName.trim(),
            artistEntity.id,
            item.releaseMbid ?? null,
            item.metadataStatus ?? (item.releaseMbid ? 'Available' : 'Pending'),
            item.releaseYear ?? null,
            resolvedMainGenre,
            resolvedSubGenre
          )
        : null;

      const trackEntity = this.resolveOrCreateTrack(
        item.trackName.trim(),
        artistEntity.id,
        albumEntity?.id ?? null,
        item.recordingMbid ?? null,
        item.metadataStatus ?? (item.recordingMbid ? 'Available' : 'Pending')
      );

      const normId = uuidv4();
      const normRecord: NormalizedScrobble = {
        id: normId,
        rawScrobbleId: rawId,
        sourceId: item.sourceId,
        trackId: trackEntity.id,
        artistId: artistEntity.id,
        albumId: albumEntity?.id ?? null,
        trackName: trackEntity.title,
        artistName: artistEntity.name,
        albumName: albumEntity?.title ?? null,
        listenedAtUtc: item.listenedAtUtc,
        originalTimestamp: item.originalTimestamp,
        normalizedAt: now,
        processingStatus: 'Normalized',
        metadataStatus:
          item.metadataStatus ??
          (item.recordingMbid || item.artistMbid ? 'Available' : 'Pending'),
        recordingMbid: item.recordingMbid ?? null,
        artistMbid: item.artistMbid ?? null,
        releaseMbid: item.releaseMbid ?? null,
        releaseYear: item.releaseYear ?? albumEntity?.releaseYear ?? null,
        mainGenre: resolvedMainGenre ?? albumEntity?.mainGenre ?? artistEntity.mainGenre ?? null,
        subGenre: resolvedSubGenre ?? albumEntity?.subGenre ?? artistEntity.subGenre ?? null,
        area: item.area ?? artistEntity.area ?? null,
        tags: item.tags ?? [],
      };

      this.state.rawScrobbles.push(rawRecord);
      this.state.normalizedScrobbles.push(normRecord);
      if (srcKey) this.dedupIndex.add(srcKey);
      this.dedupIndex.add(fallbackKey);
      insertedIds.push(normId);
      inserted++;
    }

    this.state.normalizedScrobbles.sort(
      (a, b) => new Date(b.listenedAtUtc).getTime() - new Date(a.listenedAtUtc).getTime()
    );

    this.flushToDisk();
    return { inserted, duplicates, errors, insertedIds };
  }

  private resolveOrCreateArtist(
    name: string,
    mbid: string | null,
    metadataStatus: MetadataStatus,
    tags?: string[],
    area?: string | null,
    mainGenre?: string | null,
    subGenre?: string | null
  ): ArtistEntity {
    const existing = this.state.artists.find((a) =>
      mbid ? a.mbid === mbid : a.name.toLowerCase() === name.toLowerCase()
    );
    if (existing) {
      if (mbid && !existing.mbid) {
        existing.mbid = mbid;
        existing.metadataStatus = 'Available';
      }
      if (area && !existing.area) existing.area = area;
      if (mainGenre && !existing.mainGenre) existing.mainGenre = mainGenre;
      if (subGenre && !existing.subGenre) existing.subGenre = subGenre;
      if (tags && tags.length > 0 && (!existing.tags || existing.tags.length === 0)) {
        existing.tags = tags;
      }
      return existing;
    }
    const created: ArtistEntity = {
      id: uuidv4(),
      name,
      mbid,
      metadataStatus,
      area: area ?? null,
      mainGenre: mainGenre ?? null,
      subGenre: subGenre ?? null,
      tags: tags ?? [],
    };
    this.state.artists.push(created);
    return created;
  }

  private resolveOrCreateAlbum(
    title: string,
    artistId: string,
    mbid: string | null,
    metadataStatus: MetadataStatus,
    releaseYear?: number | null,
    mainGenre?: string | null,
    subGenre?: string | null
  ): AlbumEntity {
    const existing = this.state.albums.find((a) =>
      mbid
        ? a.mbid === mbid
        : a.artistId === artistId && a.title.toLowerCase() === title.toLowerCase()
    );
    if (existing) {
      if (mbid && !existing.mbid) {
        existing.mbid = mbid;
        existing.metadataStatus = 'Available';
      }
      if (releaseYear && !existing.releaseYear) existing.releaseYear = releaseYear;
      if (mainGenre && !existing.mainGenre) existing.mainGenre = mainGenre;
      if (subGenre && !existing.subGenre) existing.subGenre = subGenre;
      return existing;
    }
    const created: AlbumEntity = {
      id: uuidv4(),
      title,
      artistId,
      mbid,
      metadataStatus,
      releaseYear: releaseYear ?? null,
      mainGenre: mainGenre ?? null,
      subGenre: subGenre ?? null,
    };
    this.state.albums.push(created);
    return created;
  }

  private resolveOrCreateTrack(
    title: string,
    artistId: string,
    albumId: string | null,
    mbid: string | null,
    metadataStatus: MetadataStatus
  ): TrackEntity {
    const existing = this.state.tracks.find((t) =>
      mbid
        ? t.mbid === mbid
        : t.artistId === artistId && t.title.toLowerCase() === title.toLowerCase()
    );
    if (existing) {
      if (mbid && !existing.mbid) {
        existing.mbid = mbid;
        existing.metadataStatus = 'Available';
      }
      return existing;
    }
    const created: TrackEntity = {
      id: uuidv4(),
      title,
      artistId,
      albumId,
      mbid,
      metadataStatus,
    };
    this.state.tracks.push(created);
    return created;
  }

  public applyBulkRecordingMetadata(
    metadataMap: Map<string, RecordingDimensionMetadata>
  ): number {
    if (metadataMap.size === 0) return 0;
    let updatedCount = 0;

    const artistById = new Map(this.state.artists.map((a) => [a.id, a]));
    const albumById = new Map(this.state.albums.map((a) => [a.id, a]));

    // Step 1: Update matching scrobbles and their parent artist/album entities
    for (const s of this.state.normalizedScrobbles) {
      if (!s.recordingMbid) continue;
      const meta = metadataMap.get(s.recordingMbid);
      if (!meta) continue;

      let changed = false;
      if (meta.releaseYear && !s.releaseYear) {
        s.releaseYear = meta.releaseYear;
        changed = true;
      }
      if (meta.area && !s.area) {
        s.area = meta.area;
        changed = true;
      }
      if (meta.mainGenre && !s.mainGenre) {
        s.mainGenre = meta.mainGenre;
        changed = true;
      }
      if (meta.subGenre && !s.subGenre) {
        s.subGenre = meta.subGenre;
        changed = true;
      }
      if (meta.tags.length > 0 && (!s.tags || s.tags.length === 0)) {
        s.tags = meta.tags;
        changed = true;
      }
      if (meta.coverArtUrl && !s.coverArtUrl) {
        s.coverArtUrl = meta.coverArtUrl;
        changed = true;
      }
      if (meta.artistMbid && !s.artistMbid) s.artistMbid = meta.artistMbid;
      if (meta.releaseMbid && !s.releaseMbid) s.releaseMbid = meta.releaseMbid;
      if (changed) updatedCount++;

      const artist = s.artistId ? artistById.get(s.artistId) : undefined;
      if (artist) {
        if (meta.area && !artist.area) artist.area = meta.area;
        if (meta.mainGenre && !artist.mainGenre) artist.mainGenre = meta.mainGenre;
        if (meta.subGenre && !artist.subGenre) artist.subGenre = meta.subGenre;
        if (meta.artistMbid && !artist.mbid) artist.mbid = meta.artistMbid;
        if (meta.tags.length > 0 && (!artist.tags || artist.tags.length === 0)) {
          artist.tags = meta.tags;
        }
      }

      const album = s.albumId ? albumById.get(s.albumId) : undefined;
      if (album) {
        if (meta.releaseYear && !album.releaseYear) album.releaseYear = meta.releaseYear;
        if (meta.mainGenre && !album.mainGenre) album.mainGenre = meta.mainGenre;
        if (meta.subGenre && !album.subGenre) album.subGenre = meta.subGenre;
        if (meta.releaseMbid && !album.mbid) album.mbid = meta.releaseMbid;
        if (meta.coverArtUrl && !album.coverArtUrl) album.coverArtUrl = meta.coverArtUrl;
      }
    }

    // Step 2: Propagate entity-level Area/Genre/ReleaseYear/CoverArt to sibling scrobbles of the same artist/album
    for (const s of this.state.normalizedScrobbles) {
      const artist = s.artistId ? artistById.get(s.artistId) : undefined;
      const album = s.albumId ? albumById.get(s.albumId) : undefined;
      if (!s.area && artist?.area) s.area = artist.area;
      if (!s.mainGenre && (album?.mainGenre || artist?.mainGenre)) {
        s.mainGenre = album?.mainGenre ?? artist?.mainGenre ?? null;
      }
      if (!s.subGenre && (album?.subGenre || artist?.subGenre)) {
        s.subGenre = album?.subGenre ?? artist?.subGenre ?? null;
      }
      if (!s.releaseYear && album?.releaseYear) {
        s.releaseYear = album.releaseYear;
      }
      if (!s.coverArtUrl && album?.coverArtUrl) {
        s.coverArtUrl = album.coverArtUrl;
      }
    }

    this.flushToDisk();
    return updatedCount;
  }

  public updateScrobbleMetadata(
    scrobbleId: string,
    patch: {
      metadataStatus: MetadataStatus;
      recordingMbid?: string | null;
      artistMbid?: string | null;
      releaseMbid?: string | null;
      releaseYear?: number | null;
      area?: string | null;
      mainGenre?: string | null;
      subGenre?: string | null;
      tags?: string[];
      coverArtUrl?: string | null;
    }
  ) {
    const scrobble = this.state.normalizedScrobbles.find((s) => s.id === scrobbleId);
    if (!scrobble) return;
    scrobble.metadataStatus = patch.metadataStatus;
    if (patch.recordingMbid !== undefined) scrobble.recordingMbid = patch.recordingMbid;
    if (patch.artistMbid !== undefined) scrobble.artistMbid = patch.artistMbid;
    if (patch.releaseMbid !== undefined) scrobble.releaseMbid = patch.releaseMbid;
    if (patch.releaseYear !== undefined && patch.releaseYear !== null) {
      scrobble.releaseYear = patch.releaseYear;
    }
    if (patch.area !== undefined && patch.area !== null) {
      scrobble.area = patch.area;
    }
    if (patch.mainGenre !== undefined && patch.mainGenre !== null) {
      scrobble.mainGenre = patch.mainGenre;
    }
    if (patch.subGenre !== undefined && patch.subGenre !== null) {
      scrobble.subGenre = patch.subGenre;
    }
    if (patch.tags !== undefined) scrobble.tags = patch.tags;
    if (patch.coverArtUrl !== undefined && patch.coverArtUrl !== null) {
      scrobble.coverArtUrl = patch.coverArtUrl;
    }

    const track = this.state.tracks.find((t) => t.id === scrobble.trackId);
    if (track) {
      track.metadataStatus = patch.metadataStatus;
      if (patch.recordingMbid) track.mbid = patch.recordingMbid;
    }

    const artist = this.state.artists.find((a) => a.id === scrobble.artistId);
    if (artist) {
      if (patch.artistMbid && !artist.mbid) artist.mbid = patch.artistMbid;
      if (patch.area && !artist.area) artist.area = patch.area;
      if (patch.mainGenre && !artist.mainGenre) artist.mainGenre = patch.mainGenre;
      if (patch.subGenre && !artist.subGenre) artist.subGenre = patch.subGenre;
      if (patch.tags && patch.tags.length > 0 && (!artist.tags || artist.tags.length === 0)) {
        artist.tags = patch.tags;
      }
    }

    const album = this.state.albums.find((a) => a.id === scrobble.albumId);
    if (album) {
      if (patch.releaseMbid && !album.mbid) album.mbid = patch.releaseMbid;
      if (patch.releaseYear && !album.releaseYear) album.releaseYear = patch.releaseYear;
      if (patch.mainGenre && !album.mainGenre) album.mainGenre = patch.mainGenre;
      if (patch.subGenre && !album.subGenre) album.subGenre = patch.subGenre;
      if (patch.coverArtUrl && !album.coverArtUrl) album.coverArtUrl = patch.coverArtUrl;
    }

    // Propagate newly resolved entity attributes to sibling scrobbles
    for (const s of this.state.normalizedScrobbles) {
      if (s.artistId && s.artistId === scrobble.artistId) {
        if (!s.area && artist?.area) s.area = artist.area;
        if (!s.mainGenre && artist?.mainGenre) s.mainGenre = artist.mainGenre;
        if (!s.subGenre && artist?.subGenre) s.subGenre = artist.subGenre;
      }
      if (s.albumId && s.albumId === scrobble.albumId) {
        if (!s.releaseYear && album?.releaseYear) s.releaseYear = album.releaseYear;
      }
    }

    this.flushToDisk();
  }

  public updateArtistArtwork(
    artistNameOrId: string,
    patch: {
      imageUrl?: string | null;
      imageWideUrl?: string | null;
      mbid?: string | null;
      imageCheckedAt?: string;
    }
  ): boolean {
    const key = artistNameOrId.trim().toLowerCase();
    const targetById = this.state.artists.find((a) => a.id === artistNameOrId);
    const matchNameKey = targetById ? targetById.name.trim().toLowerCase() : key;
    const matches = this.state.artists.filter(
      (a) => a.id === artistNameOrId || a.name.trim().toLowerCase() === matchNameKey
    );
    if (matches.length === 0) return false;

    const checkedAt = patch.imageCheckedAt ?? new Date().toISOString();
    for (const artist of matches) {
      if (patch.imageUrl !== undefined) artist.imageUrl = patch.imageUrl;
      if (patch.imageWideUrl !== undefined) artist.imageWideUrl = patch.imageWideUrl;
      if (patch.mbid && !artist.mbid) artist.mbid = patch.mbid;
      artist.imageCheckedAt = checkedAt;
    }

    this.flushToDisk();
    return true;
  }

  public updateAlbumArtwork(
    albumIdOrTitle: string,
    artistName: string,
    patch: {
      coverArtUrl?: string | null;
      coverArtCheckedAt?: string;
    }
  ): boolean {
    const normTitle = albumIdOrTitle.trim().toLowerCase();
    const normArtist = artistName.trim().toLowerCase();
    const matchingArtistIds = new Set(
      this.state.artists
        .filter((a) => a.name.trim().toLowerCase() === normArtist)
        .map((a) => a.id)
    );
    const targetById = this.state.albums.find((a) => a.id === albumIdOrTitle);
    const titleKey = targetById ? targetById.title.trim().toLowerCase() : normTitle;

    const matches = this.state.albums.filter(
      (a) =>
        a.id === albumIdOrTitle ||
        (a.title.trim().toLowerCase() === titleKey &&
          (matchingArtistIds.size === 0 || (a.artistId !== null && matchingArtistIds.has(a.artistId))))
    );
    if (matches.length === 0) return false;

    const checkedAt = patch.coverArtCheckedAt ?? new Date().toISOString();
    const matchAlbumIds = new Set(matches.map((m) => m.id));
    for (const album of matches) {
      if (patch.coverArtUrl) album.coverArtUrl = patch.coverArtUrl;
      album.coverArtCheckedAt = checkedAt;
    }

    if (patch.coverArtUrl) {
      for (const s of this.state.normalizedScrobbles) {
        if (!s.coverArtUrl && s.albumId && matchAlbumIds.has(s.albumId)) {
          s.coverArtUrl = patch.coverArtUrl;
        }
      }
    }

    this.flushToDisk();
    return true;
  }

  public clearListeningData(): void {
    this.state.rawScrobbles = [];
    this.state.normalizedScrobbles = [];
    this.state.artists = [];
    this.state.albums = [];
    this.state.tracks = [];
    this.state.settings.lastSyncAt = null;
    this.state.settings.syncCheckpoints = {};
    this.dedupIndex.clear();
    this.flushToDisk();
  }

  public createJob(type: SyncJob['type'], message: string): SyncJob {
    const job: SyncJob = {
      id: uuidv4(),
      type,
      status: 'running',
      progress: 0,
      processedCount: 0,
      insertedCount: 0,
      duplicateCount: 0,
      errorCount: 0,
      message,
      startedAt: new Date().toISOString(),
      completedAt: null,
    };
    this.state.syncJobs.unshift(job);
    if (this.state.syncJobs.length > 25) {
      this.state.syncJobs = this.state.syncJobs.slice(0, 25);
    }
    this.flushToDisk();
    return job;
  }

  public updateJob(id: string, patch: Partial<SyncJob>): SyncJob | null {
    const job = this.state.syncJobs.find((j) => j.id === id);
    if (!job) return null;
    Object.assign(job, patch);
    this.flushToDisk();
    return job;
  }

  public getJob(id: string): SyncJob | null {
    return this.state.syncJobs.find((j) => j.id === id) ?? null;
  }

  public getJobs(): SyncJob[] {
    return this.state.syncJobs;
  }

  public listWorkspaces(): WorkspaceConfig[] {
    return [...this.state.workspaces].sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );
  }

  public getWorkspace(id: string): WorkspaceConfig | null {
    return this.state.workspaces.find((w) => w.id === id) ?? null;
  }

  public createWorkspace(input: {
    id?: string;
    name: string;
    canvas?: Partial<WorkspaceConfig['canvas']>;
    blocks?: WorkspaceConfig['blocks'];
  }): WorkspaceConfig {
    const now = new Date().toISOString();
    const ws: WorkspaceConfig = {
      id: input.id || uuidv4(),
      name: input.name.trim() || 'Untitled Workspace',
      version: 1,
      createdAt: now,
      updatedAt: now,
      canvas: {
        width: input.canvas?.width ?? 1200,
        height: input.canvas?.height ?? 860,
        preset: input.canvas?.preset ?? 'editorial_1200',
        backgroundColor: input.canvas?.backgroundColor ?? '#FFFFFF',
        showGrid: input.canvas?.showGrid ?? true,
        snapToGrid: input.canvas?.snapToGrid ?? true,
        gridSize: input.canvas?.gridSize ?? 20,
        locked: input.canvas?.locked ?? false,
      },
      blocks: input.blocks ?? [],
    };
    this.state.workspaces.push(ws);
    this.flushToDisk();
    return ws;
  }

  public saveWorkspace(
    id: string,
    payload: {
      name: string;
      expectedVersion: number;
      canvas: WorkspaceConfig['canvas'];
      blocks: WorkspaceConfig['blocks'];
    }
  ): { ok: true; workspace: WorkspaceConfig } | { ok: false; reason: 'not_found' | 'conflict'; currentVersion?: number } {
    const idx = this.state.workspaces.findIndex((w) => w.id === id);
    if (idx === -1) {
      return { ok: false, reason: 'not_found' };
    }
    const existing = this.state.workspaces[idx];
    if (existing.version !== payload.expectedVersion) {
      return {
        ok: false,
        reason: 'conflict',
        currentVersion: existing.version,
      };
    }

    const updated: WorkspaceConfig = {
      ...existing,
      name: payload.name.trim() || existing.name,
      version: existing.version + 1,
      updatedAt: new Date().toISOString(),
      canvas: payload.canvas,
      blocks: payload.blocks,
    };
    this.state.workspaces[idx] = updated;
    this.flushToDisk();
    return { ok: true, workspace: updated };
  }

  public deleteWorkspace(id: string): boolean {
    const before = this.state.workspaces.length;
    this.state.workspaces = this.state.workspaces.filter((w) => w.id !== id);
    if (this.state.workspaces.length !== before) {
      this.flushToDisk();
      return true;
    }
    return false;
  }

  public clearWorkspaces(): void {
    this.state.workspaces = [];
    this.flushToDisk();
  }
}

export const store = new PersistenceStore();
