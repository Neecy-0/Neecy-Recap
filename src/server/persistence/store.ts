import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import type {
  AlbumEntity,
  AppSettings,
  ArtistEntity,
  BookletAvailablePeriodsResponse,
  BookletDocument,
  BookletPeriodMetadata,
  ContinuityFlowDataset,
  ContinuityFlowRequest,
  DashboardSummary,
  DataQueryConfig,
  DataQueryResult,
  DataStatusSummary,
  MetadataStatus,
  NormalizedScrobble,
  PaginatedScrobblesResult,
  RawScrobble,
  ScrobbleHistoryQuery,
  ScrobbleMetadataPatch,
  SourceType,
  SyncCheckpoint,
  SyncJob,
  TimePreset,
  TrackEntity,
  WorkspaceConfig,
} from '../../shared/types.ts';
import { normalizeWorkspaceGuides } from '../../shared/guides.ts';
import { computePayloadSha256 } from '../db/repositories/listeningRepository.ts';
import { assertRawArchiveDeletionBlocked } from '../db/rawArchivePolicy.ts';
import { getInvocationScope } from '../platform/subrequestBudget.ts';
import type { DbHealthStatus } from '../db/types.ts';
import { deriveMainAndSubGenre } from '../domain/genreClassifier.ts';
import type { RecordingDimensionMetadata } from '../integrations/listenbrainz.ts';
import {
  NeonPersistenceGateway,
  type BatchIngestItem,
} from './neonPersistenceGateway.ts';
import type { RawBatchCheckpointAdvance } from '../db/services/rawIngestionService.ts';
import type { RegisterR2ObjectInput } from '../db/repositories/storageRepository.ts';
import type {
  EnrichmentBacklogSeedOptions,
  EnrichmentBacklogSeedSummary,
  EnrichmentWorkerSummary,
  RunEnrichmentWorkerOptions,
} from '../db/services/index.ts';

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

/**
 * On Workers, the in-memory projection is re-read from Neon at most this often, so rows written by
 * other processes (GitHub Actions sync/enrichment, another isolate) show up in the app without an
 * isolate restart. Every read reuses the invocation's single Postgres client (one subrequest).
 */
export const WORKER_REFRESH_TTL_MS = 30_000;
/** Invocation-scope resource keys: initialization/refresh are shared inside one request only. */
const INIT_RESOURCE_KEY = 'store:neon-init';
const REFRESH_RESOURCE_KEY = 'store:neon-refresh';

export class PersistenceStore {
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
  /** Authoritative RAW row count from Neon when rawScrobbles archive is not hydrated in memory. */
  private rawCountOverride: number | null = null;
  /** Authoritative normalized row count from Neon when normalizedScrobbles are queried via SQL. */
  private normalizedCountOverride: number | null = null;
  private readonly neonGateway: NeonPersistenceGateway;
  /**
   * Node.js/scripts only: memoized initialization of this process. Never shared with Workers
   * requests — see ensureInitialized().
   */
  private initPromise: Promise<void> | null = null;
  /** True once a bootstrap completed in this isolate/process and the projection is hydrated. */
  private neonReady = false;
  /** Timestamp (ms) of the last successful projection refresh from Neon. */
  private lastNeonSyncAt = 0;
  /** Node.js/scripts only: serializes detached writes (see enqueueNeonWrite). */
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(gateway?: NeonPersistenceGateway) {
    this.neonGateway = gateway ?? new NeonPersistenceGateway();

    // This constructor runs at module evaluation (global scope). On Cloudflare Workers, async I/O
    // (database sockets) is not allowed there, so the relational bootstrap is started lazily from
    // ensureInitialized(), which every request handler awaits.
    if (!this.neonGateway.isConfigured()) {
      this.loadFromDisk();
      this.rebuildDedupIndex();
    }
  }

  public async ensureInitialized(): Promise<void> {
    if (!this.neonGateway.isConfigured()) return;

    const scope = getInvocationScope();
    if (scope && !scope.closed) {
      // Cloudflare Workers: a promise created by a request that has since ended can no longer
      // settle (handle_cross_request_promise_resolution), and any socket opened from that
      // promise's context stays tied to the finished request. So initialization never lives in a
      // module-level promise that another request could await: it runs in THIS invocation's
      // context and is shared only with the async work of the same invocation (scope.resource).
      // Sharing the *result* (neonReady + hydrated state) across invocations is safe.
      if (!this.neonReady || !this.neonGateway.isConnected()) {
        await scope.resource(INIT_RESOURCE_KEY, () => this.bootstrapRelationalNeon());
        return;
      }
      if (Date.now() - this.lastNeonSyncAt >= WORKER_REFRESH_TTL_MS) {
        await scope.resource(REFRESH_RESOURCE_KEY, () => this.refreshQuietly());
      }
      return;
    }

    // Node.js / scripts / tests: initialize once per process; a failed attempt is retried by the
    // next caller instead of being cached forever.
    if (!this.neonReady || !this.neonGateway.isConnected()) {
      if (!this.initPromise) {
        this.initPromise = this.bootstrapRelationalNeon().finally(() => {
          if (!this.neonReady) this.initPromise = null;
        });
      }
      await this.initPromise;
    }
  }

  public getDbHealthStatus(): DbHealthStatus {
    return this.neonGateway.getHealthStatus();
  }

  public isNeonRelationalMode(): boolean {
    return this.neonGateway.isConfigured();
  }

  public getDatabaseConnection() {
    return this.neonGateway.getDatabaseConnection();
  }

  private async bootstrapRelationalNeon(): Promise<void> {
    const ok = await this.neonGateway.initializeAndVerify();
    if (!ok) {
      this.neonReady = false;
      return;
    }
    await this.refreshFromNeon();
    this.neonReady = true;
  }

  /** Best-effort periodic refresh: a failure keeps the last known projection. */
  private async refreshQuietly(): Promise<void> {
    try {
      await this.refreshFromNeon();
    } catch (err) {
      console.error(
        '[PersistenceStore] Neon refresh failed:',
        err instanceof Error ? err.message : String(err)
      );
      // Back off until the next TTL window instead of retrying on every request.
      this.lastNeonSyncAt = Date.now();
    }
  }

  public async refreshFromNeon(): Promise<void> {
    if (!this.neonGateway.isConnected()) return;
    // Workers / Neon mode: never pull full raw_scrobbles (raw_payload JSONB), normalized_scrobbles,
    // or entity tables into memory on startup or periodic refresh (40k+ rows would exceed Workers
    // CPU/memory limits). Read endpoints query Neon directly via parameterized SQL; dedup is
    // enforced by DB unique constraints (ON CONFLICT). Only local_fallback hydrates full arrays.
    const projection = await this.neonGateway.loadHydratedProjection({
      includeRaw: false,
      includeListening: false,
    });
    this.applyParsedSnapshot(projection);
    this.lastNeonSyncAt = Date.now();
  }

  private applyParsedSnapshot(
    parsed: Partial<PersistedSnapshot> & { rawCount?: number; normalizedCount?: number }
  ) {
    this.rawCountOverride = typeof parsed.rawCount === 'number' ? parsed.rawCount : null;
    this.normalizedCountOverride =
      typeof parsed.normalizedCount === 'number' ? parsed.normalizedCount : null;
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

  private loadFromDisk() {
    try {
      if (fs.existsSync(DATA_FILE)) {
        const raw = fs.readFileSync(DATA_FILE, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<PersistedSnapshot>;
        this.applyParsedSnapshot(parsed);
      }
    } catch {
      // Keep clean empty in-memory state when disk fallback file is missing
    }
  }

  private writeLocalFile() {
    // When Neon PostgreSQL is configured, Neon relational tables are the authoritative store.
    // Never write master_store snapshots to Neon or fallback disk files as primary state.
    if (this.neonGateway.isConfigured()) {
      return;
    }
    try {
      fs.writeFileSync(DATA_FILE, JSON.stringify(this.state), 'utf-8');
    } catch {
      // Read-only / ephemeral environment fallback
    }
  }

  private enqueueNeonWrite(fn: () => Promise<void>): void {
    if (!this.neonGateway.isConnected()) return;
    const logError = (err: unknown) => {
      console.error(
        '[PersistenceStore] Async relational persistence error:',
        err instanceof Error ? err.message : String(err)
      );
    };
    const scope = getInvocationScope();
    if (scope && !scope.closed) {
      // Workers: a module-level promise chain would belong to whichever request last used it.
      // Run the write inside this invocation instead, tracked by the scope so the shared Postgres
      // client stays open until the write settles.
      scope.trackBackground(fn().catch(logError));
      return;
    }
    this.writeQueue = this.writeQueue
      .then(fn)
      .catch((err) => {
        console.error(
          '[PersistenceStore] Async relational persistence error:',
          err instanceof Error ? err.message : String(err)
        );
      });
  }

  private assertNeonReadyIfConfigured() {
    if (this.neonGateway.isConfigured() && !this.neonGateway.isConnected()) {
      const health = this.neonGateway.getHealthStatus();
      throw new Error(
        health.error ||
          'Neon PostgreSQL is configured but not ready. Verify DATABASE_URL and run manual SQL migrations.'
      );
    }
  }

  private makeDedupKey(
    sourceId: SourceType,
    sourceScrobbleId: string | null,
    rawPayload: Record<string, unknown>,
    payloadHash?: string | null
  ): string {
    if (sourceScrobbleId && sourceScrobbleId.trim()) {
      return `src:${sourceId}:${sourceScrobbleId.trim()}`;
    }
    const existingHash = payloadHash?.trim();
    if (existingHash) {
      return `hash:${sourceId}:${existingHash}`;
    }
    return `hash:${sourceId}:${computePayloadSha256(rawPayload)}`;
  }

  private rebuildDedupIndex() {
    this.dedupIndex.clear();
    for (const raw of this.state.rawScrobbles) {
      this.dedupIndex.add(
        this.makeDedupKey(raw.sourceId, raw.sourceScrobbleId, raw.rawPayload, raw.payloadHash)
      );
    }
  }

  public getSettings(): AppSettings {
    return { ...this.state.settings };
  }

  public async updateSettingsAsync(patch: Partial<AppSettings>): Promise<AppSettings> {
    await this.ensureInitialized();
    this.assertNeonReadyIfConfigured();
    const next: AppSettings = {
      ...this.state.settings,
      ...patch,
      syncCheckpoints: patch.syncCheckpoints ?? this.state.settings.syncCheckpoints ?? {},
    };
    if (this.neonGateway.isConnected()) {
      const saved = await this.neonGateway.updateSettings(next);
      this.state.settings = saved;
      return { ...saved };
    }
    this.state.settings = next;
    this.writeLocalFile();
    return this.getSettings();
  }

  public updateSettings(patch: Partial<AppSettings>): AppSettings {
    const next: AppSettings = {
      ...this.state.settings,
      ...patch,
      syncCheckpoints: patch.syncCheckpoints ?? this.state.settings.syncCheckpoints ?? {},
    };
    this.state.settings = next;
    this.writeLocalFile();
    this.enqueueNeonWrite(async () => {
      await this.neonGateway.updateSettings(next);
    });
    return this.getSettings();
  }

  public getSyncCheckpoint(username: string): SyncCheckpoint {
    const key = username.trim().toLowerCase();
    const map = this.state.settings.syncCheckpoints ?? {};
    if (map[key]) {
      return { ...map[key] };
    }

    let newestTs: number | null = null;
    let oldestTs: number | null = null;
    const prefixLower = `${username.trim()}:`.toLowerCase();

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
    this.writeLocalFile();
    this.enqueueNeonWrite(async () => {
      await this.neonGateway.advanceCheckpoint({
        provider: 'listenbrainz',
        accountKey: username.trim(),
        newestTs: updated.newestTs,
        oldestTs: updated.oldestTs,
        historyExhausted: updated.historyExhausted,
      });
    });
    return updated;
  }

  public getRawScrobbles(): RawScrobble[] {
    return this.state.rawScrobbles;
  }

  public getRawScrobbleCount(): number {
    return this.rawCountOverride ?? this.state.rawScrobbles.length;
  }

  public getNormalizedScrobbleCount(): number {
    return this.normalizedCountOverride ?? this.state.normalizedScrobbles.length;
  }

  public getNormalizedScrobbles(): NormalizedScrobble[] {
    return this.state.normalizedScrobbles;
  }

  public async getPaginatedScrobblesFromDb(
    params: ScrobbleHistoryQuery
  ): Promise<PaginatedScrobblesResult | null> {
    await this.ensureInitialized();
    if (!this.neonGateway.isConnected()) return null;
    return this.neonGateway.getPaginatedScrobbles(params);
  }

  public async deleteScrobblesAsync(ids: string[]): Promise<{ deleted: number }> {
    await this.ensureInitialized();
    this.assertNeonReadyIfConfigured();
    if (this.neonGateway.isConnected()) {
      const deleted = await this.neonGateway.deleteScrobblesByIds(ids);
      if (this.normalizedCountOverride !== null) {
        this.normalizedCountOverride = Math.max(0, this.normalizedCountOverride - deleted);
      }
      return { deleted };
    }
    const idSet = new Set(ids);
    const before = this.state.normalizedScrobbles.length;
    this.state.normalizedScrobbles = this.state.normalizedScrobbles.filter((s) => !idSet.has(s.id));
    const deleted = before - this.state.normalizedScrobbles.length;
    this.writeLocalFile();
    return { deleted };
  }

  public async updateScrobblesMetadataAsync(
    ids: string[],
    patch: ScrobbleMetadataPatch
  ): Promise<{ updated: number }> {
    await this.ensureInitialized();
    this.assertNeonReadyIfConfigured();
    if (this.neonGateway.isConnected()) {
      const updated = await this.neonGateway.updateScrobblesMetadataByIds(ids, patch);
      return { updated };
    }
    const idSet = new Set(ids);
    let updated = 0;
    for (const s of this.state.normalizedScrobbles) {
      if (!idSet.has(s.id)) continue;
      if (patch.trackName) s.trackName = patch.trackName;
      if (patch.artistName) s.artistName = patch.artistName;
      if (patch.albumName) s.albumName = patch.albumName;
      if (patch.mainGenre) s.mainGenre = patch.mainGenre;
      if (patch.subGenre) s.subGenre = patch.subGenre;
      s.metadataStatus = 'Available';
      updated++;
    }
    if (updated > 0) this.writeLocalFile();
    return { updated };
  }

  public async computeDataStatusFromDb(opts?: {
    zeroDays?: number;
    missingDays?: number;
  }): Promise<DataStatusSummary | null> {
    await this.ensureInitialized();
    if (!this.neonGateway.isConnected()) return null;
    return this.neonGateway.computeDataStatus({
      settings: this.getSettings(),
      latestJob: this.getJobs()[0],
      zeroDays: opts?.zeroDays,
      missingDays: opts?.missingDays,
    });
  }

  public async computeDashboardSummaryFromDb(params: {
    preset?: TimePreset;
    startDate?: string;
    endDate?: string;
    timeZone?: string;
  }): Promise<DashboardSummary | null> {
    await this.ensureInitialized();
    if (!this.neonGateway.isConnected()) return null;
    return this.neonGateway.computeDashboardSummary({
      ...params,
      settings: this.getSettings(),
      latestJob: this.getJobs()[0],
    });
  }

  public async executeDataQueryFromDb(config: DataQueryConfig): Promise<DataQueryResult | null> {
    await this.ensureInitialized();
    if (!this.neonGateway.isConnected()) return null;
    return this.neonGateway.executeDataQuery(config);
  }

  public async getContinuityFlowFromDb(
    req: ContinuityFlowRequest
  ): Promise<ContinuityFlowDataset | null> {
    await this.ensureInitialized();
    if (!this.neonGateway.isConnected()) return null;
    return this.neonGateway.getContinuityFlowData(req);
  }

  public async getBookletAvailablePeriodsFromDb(
    now: Date = new Date()
  ): Promise<BookletAvailablePeriodsResponse | null> {
    await this.ensureInitialized();
    if (!this.neonGateway.isConnected()) return null;
    return this.neonGateway.getBookletAvailablePeriods(now);
  }

  public async getBookletWindowDataFromDb(
    period: BookletPeriodMetadata,
    previousPeriod: BookletPeriodMetadata
  ) {
    await this.ensureInitialized();
    if (!this.neonGateway.isConnected()) return null;
    return this.neonGateway.getBookletWindowData(period, previousPeriod);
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

  public async ingestScrobbleBatchAsync(
    items: BatchIngestItem[],
    checkpointAdvance?: RawBatchCheckpointAdvance,
    batchType = 'api_ingest'
  ): Promise<{ inserted: number; duplicates: number; errors: number; insertedIds: string[] }> {
    await this.ensureInitialized();
    this.assertNeonReadyIfConfigured();

    if (this.neonGateway.isConnected()) {
      const sourceId: SourceType = items[0]?.sourceId ?? 'listenbrainz';
      const result = await this.neonGateway.ingestRawBatch({
        sourceId,
        batchType,
        items,
        checkpointAdvance,
      });
      await this.refreshFromNeon();
      return result;
    }

    const res = this.ingestScrobbleBatchLocal(items);
    if (checkpointAdvance) {
      this.updateSyncCheckpoint(checkpointAdvance.accountKey, {
        newestTs: checkpointAdvance.newestTs,
        oldestTs: checkpointAdvance.oldestTs,
        historyExhausted: checkpointAdvance.historyExhausted,
      });
    }
    return res;
  }

  public ingestScrobbleBatch(
    items: BatchIngestItem[]
  ): { inserted: number; duplicates: number; errors: number; insertedIds: string[] } {
    const res = this.ingestScrobbleBatchLocal(items);
    this.enqueueNeonWrite(async () => {
      if (items.length > 0) {
        await this.neonGateway.ingestRawBatch({
          sourceId: items[0].sourceId,
          batchType: 'sync_ingest',
          items,
        });
        await this.refreshFromNeon();
      }
    });
    return res;
  }

  /**
   * Local fallback RAW-only ingestion: validates payload shape, deduplicates via dedupIndex,
   * and persists only into rawScrobbles without running normalization or creating entities.
   */
  private ingestScrobbleBatchLocal(
    items: BatchIngestItem[]
  ): { inserted: number; duplicates: number; errors: number; insertedIds: string[] } {
    let inserted = 0;
    let duplicates = 0;
    let errors = 0;
    const insertedIds: string[] = [];

    for (const item of items) {
      if (
        !item.sourceId ||
        !item.rawPayload ||
        typeof item.rawPayload !== 'object' ||
        Array.isArray(item.rawPayload)
      ) {
        errors++;
        continue;
      }

      const sourceEventId = item.sourceScrobbleId?.trim() ? item.sourceScrobbleId.trim() : null;
      const precomputedHash = sourceEventId ? null : computePayloadSha256(item.rawPayload);
      const key = this.makeDedupKey(
        item.sourceId,
        sourceEventId,
        item.rawPayload,
        precomputedHash
      );
      if (this.dedupIndex.has(key)) {
        duplicates++;
        continue;
      }

      const rawId = uuidv4();
      const rawRecord: RawScrobble = {
        id: rawId,
        sourceId: item.sourceId,
        sourceScrobbleId: sourceEventId,
        payloadHash: precomputedHash,
        rawPayload: item.rawPayload,
        ingestedAt: new Date().toISOString(),
      };

      this.state.rawScrobbles.push(rawRecord);
      this.dedupIndex.add(key);
      insertedIds.push(rawId);
      inserted++;
    }

    this.writeLocalFile();
    return { inserted, duplicates, errors, insertedIds };
  }

  private resolveOrCreateArtistLocal(
    name: string,
    mbid: string | null,
    metadataStatus: MetadataStatus,
    tags?: string[],
    area?: string | null,
    mainGenre?: string | null,
    subGenre?: string | null,
    artistByMbid?: Map<string, ArtistEntity>,
    artistByName?: Map<string, ArtistEntity>
  ): ArtistEntity {
    const nameKey = name.toLowerCase();
    let existing: ArtistEntity | undefined;
    if (artistByMbid && artistByName) {
      if (mbid) {
        existing = artistByMbid.get(mbid);
        if (!existing) {
          const byName = artistByName.get(nameKey);
          if (byName && !byName.mbid) existing = byName;
        }
      } else {
        existing = artistByName.get(nameKey);
      }
    } else {
      existing = this.state.artists.find((a) =>
        mbid
          ? a.mbid === mbid || (!a.mbid && a.name.toLowerCase() === nameKey)
          : a.name.toLowerCase() === nameKey
      );
    }
    if (existing) {
      if (mbid && !existing.mbid) {
        existing.mbid = mbid;
        existing.metadataStatus = 'Available';
        artistByMbid?.set(mbid, existing);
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
    if (mbid) artistByMbid?.set(mbid, created);
    if (artistByName && !artistByName.has(nameKey)) artistByName.set(nameKey, created);
    return created;
  }

  private resolveOrCreateAlbumLocal(
    title: string,
    artistId: string,
    mbid: string | null,
    metadataStatus: MetadataStatus,
    releaseYear?: number | null,
    mainGenre?: string | null,
    subGenre?: string | null,
    albumByMbid?: Map<string, AlbumEntity>,
    albumByKey?: Map<string, AlbumEntity>
  ): AlbumEntity {
    const titleKey = title.toLowerCase();
    const compositeKey = `${artistId}::${titleKey}`;
    let existing: AlbumEntity | undefined;
    if (albumByMbid && albumByKey) {
      if (mbid) {
        existing = albumByMbid.get(mbid);
        if (!existing) {
          const byKey = albumByKey.get(compositeKey);
          if (byKey && !byKey.mbid) existing = byKey;
        }
      } else {
        existing = albumByKey.get(compositeKey);
      }
    } else {
      existing = this.state.albums.find((a) =>
        mbid
          ? a.mbid === mbid ||
            (!a.mbid && a.artistId === artistId && a.title.toLowerCase() === titleKey)
          : a.artistId === artistId && a.title.toLowerCase() === titleKey
      );
    }
    if (existing) {
      if (mbid && !existing.mbid) {
        existing.mbid = mbid;
        existing.metadataStatus = 'Available';
        albumByMbid?.set(mbid, existing);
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
    if (mbid) albumByMbid?.set(mbid, created);
    if (albumByKey && !albumByKey.has(compositeKey)) albumByKey.set(compositeKey, created);
    return created;
  }

  private resolveOrCreateTrackLocal(
    title: string,
    artistId: string,
    albumId: string | null,
    mbid: string | null,
    metadataStatus: MetadataStatus,
    trackByMbid?: Map<string, TrackEntity>,
    trackByKey?: Map<string, TrackEntity>
  ): TrackEntity {
    const titleKey = title.toLowerCase();
    const compositeKey = `${artistId}::${titleKey}`;
    let existing: TrackEntity | undefined;
    if (trackByMbid && trackByKey) {
      if (mbid) {
        existing = trackByMbid.get(mbid);
        if (!existing) {
          const byKey = trackByKey.get(compositeKey);
          if (byKey && !byKey.mbid) existing = byKey;
        }
      } else {
        existing = trackByKey.get(compositeKey);
      }
    } else {
      existing = this.state.tracks.find((t) =>
        mbid
          ? t.mbid === mbid ||
            (!t.mbid && t.artistId === artistId && t.title.toLowerCase() === titleKey)
          : t.artistId === artistId && t.title.toLowerCase() === titleKey
      );
    }
    if (existing) {
      if (mbid && !existing.mbid) {
        existing.mbid = mbid;
        existing.metadataStatus = 'Available';
        trackByMbid?.set(mbid, existing);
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
    if (mbid) trackByMbid?.set(mbid, created);
    if (trackByKey && !trackByKey.has(compositeKey)) trackByKey.set(compositeKey, created);
    return created;
  }

  public async reprocessRawScrobblesAsync(options: {
    reprocessAll?: boolean;
    statuses?: Array<'Unprocessed' | 'Normalized' | 'Error'>;
    limit?: number;
    normalizationVersion?: string;
  }) {
    await this.ensureInitialized();
    this.assertNeonReadyIfConfigured();
    if (this.neonGateway.isConnected()) {
      const result = await this.neonGateway.reprocessPendingOrAllRaw(options);
      await this.refreshFromNeon();
      return {
        processed: result.processed,
        normalized: result.normalized,
        failed: result.failed,
        errors: result.errors,
      };
    }
    return {
      processed: this.state.rawScrobbles.length,
      normalized: this.state.normalizedScrobbles.length,
      failed: 0,
      errors: [],
    };
  }

  public async applyBulkRecordingMetadataAsync(
    metadataMap: Map<string, RecordingDimensionMetadata>
  ): Promise<number> {
    await this.ensureInitialized();
    this.assertNeonReadyIfConfigured();
    if (this.neonGateway.isConnected()) {
      const updated = await this.neonGateway.applyBulkRecordingMetadata(metadataMap);
      await this.refreshFromNeon();
      return updated;
    }
    return this.applyBulkRecordingMetadata(metadataMap);
  }

  public applyBulkRecordingMetadata(
    metadataMap: Map<string, RecordingDimensionMetadata>
  ): number {
    if (metadataMap.size === 0) return 0;
    let updatedCount = 0;

    const artistById = new Map(this.state.artists.map((a) => [a.id, a]));
    const albumById = new Map(this.state.albums.map((a) => [a.id, a]));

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

    this.writeLocalFile();
    this.enqueueNeonWrite(async () => {
      await this.neonGateway.applyBulkRecordingMetadata(metadataMap);
    });
    return updatedCount;
  }

  public async updateScrobbleMetadataAsync(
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
  ): Promise<void> {
    await this.ensureInitialized();
    this.assertNeonReadyIfConfigured();
    if (this.neonGateway.isConnected()) {
      await this.neonGateway.updateScrobbleMetadata(scrobbleId, patch);
      await this.refreshFromNeon();
      return;
    }
    this.updateScrobbleMetadata(scrobbleId, patch);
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
    if (patch.area !== undefined && patch.area !== null) scrobble.area = patch.area;
    if (patch.mainGenre !== undefined && patch.mainGenre !== null) scrobble.mainGenre = patch.mainGenre;
    if (patch.subGenre !== undefined && patch.subGenre !== null) scrobble.subGenre = patch.subGenre;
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

    this.writeLocalFile();
    this.enqueueNeonWrite(async () => {
      await this.neonGateway.updateScrobbleMetadata(scrobbleId, patch);
    });
  }

  public async updateArtistArtworkAsync(
    artistNameOrId: string,
    patch: {
      imageUrl?: string | null;
      imageWideUrl?: string | null;
      mbid?: string | null;
      imageCheckedAt?: string;
    }
  ): Promise<boolean> {
    await this.ensureInitialized();
    const okLocal = this.updateArtistArtworkLocal(artistNameOrId, patch);
    if (this.neonGateway.isConnected()) {
      const okDb = await this.neonGateway.updateArtistArtwork(artistNameOrId, patch);
      return okDb || okLocal;
    }
    return okLocal;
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
    const ok = this.updateArtistArtworkLocal(artistNameOrId, patch);
    this.enqueueNeonWrite(async () => {
      await this.neonGateway.updateArtistArtwork(artistNameOrId, patch);
    });
    return ok;
  }

  private updateArtistArtworkLocal(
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
    this.writeLocalFile();
    return true;
  }

  public async updateAlbumArtworkAsync(
    albumIdOrTitle: string,
    artistName: string,
    patch: {
      coverArtUrl?: string | null;
      coverArtCheckedAt?: string;
    }
  ): Promise<boolean> {
    await this.ensureInitialized();
    const okLocal = this.updateAlbumArtworkLocal(albumIdOrTitle, artistName, patch);
    if (this.neonGateway.isConnected()) {
      const okDb = await this.neonGateway.updateAlbumArtwork(albumIdOrTitle, artistName, patch);
      return okDb || okLocal;
    }
    return okLocal;
  }

  public updateAlbumArtwork(
    albumIdOrTitle: string,
    artistName: string,
    patch: {
      coverArtUrl?: string | null;
      coverArtCheckedAt?: string;
    }
  ): boolean {
    const ok = this.updateAlbumArtworkLocal(albumIdOrTitle, artistName, patch);
    this.enqueueNeonWrite(async () => {
      await this.neonGateway.updateAlbumArtwork(albumIdOrTitle, artistName, patch);
    });
    return ok;
  }

  private updateAlbumArtworkLocal(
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
    this.writeLocalFile();
    return true;
  }

  /**
   * Permanent Raw Retention Guard:
   * Raw scrobbles are a permanent source archive. No application service deletes them —
   * not in Neon relational mode and not in local fallback mode. This method always refuses;
   * it never clears Raw, Normalized, checkpoint, or settings state.
   */
  public clearListeningData(explicitApproval?: string): never {
    void explicitApproval;
    return assertRawArchiveDeletionBlocked('deleting listening data');
  }

  public async createJobAsync(type: SyncJob['type'], message: string): Promise<SyncJob> {
    await this.ensureInitialized();
    this.assertNeonReadyIfConfigured();
    if (this.neonGateway.isConnected()) {
      const created = await this.neonGateway.createSyncJob(type, message);
      this.state.syncJobs.unshift(created);
      if (this.state.syncJobs.length > 25) {
        this.state.syncJobs = this.state.syncJobs.slice(0, 25);
      }
      return created;
    }
    return this.createJob(type, message);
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
    this.writeLocalFile();
    return job;
  }

  public async updateJobAsync(id: string, patch: Partial<SyncJob>): Promise<SyncJob | null> {
    const job = this.state.syncJobs.find((j) => j.id === id);
    if (job) {
      Object.assign(job, patch);
    }
    if (this.neonGateway.isConnected()) {
      const updated = await this.neonGateway.updateSyncJob(id, patch);
      return updated ?? job ?? null;
    }
    this.writeLocalFile();
    return job ?? null;
  }

  public updateJob(id: string, patch: Partial<SyncJob>): SyncJob | null {
    const job = this.state.syncJobs.find((j) => j.id === id);
    if (!job) return null;
    Object.assign(job, patch);
    this.writeLocalFile();
    this.enqueueNeonWrite(async () => {
      await this.neonGateway.updateSyncJob(id, patch);
    });
    return job;
  }

  public getJob(id: string): SyncJob | null {
    return this.state.syncJobs.find((j) => j.id === id) ?? null;
  }

  /** Artwork registry lookup (storage_objects). Null without Neon. */
  public async findStorageObject(bucket: string, objectKey: string): Promise<{ contentType: string } | null> {
    await this.ensureInitialized();
    if (!this.neonGateway.isConnected()) return null;
    return this.neonGateway.findStorageObject(bucket, objectKey);
  }

  public async registerStorageObject(input: RegisterR2ObjectInput): Promise<unknown> {
    await this.ensureInitialized();
    if (!this.neonGateway.isConnected()) return null;
    return this.neonGateway.registerStorageObject(input);
  }

  /** Jobs queued for the scheduled runner. Empty when Neon is not connected (no durable queue). */
  public async listQueuedSyncJobs(limit = 10): Promise<SyncJob[]> {
    await this.ensureInitialized();
    if (!this.neonGateway.isConnected()) return [];
    return this.neonGateway.listQueuedSyncJobs(limit);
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

  public async createWorkspaceAsync(input: {
    id?: string;
    name: string;
    canvas?: Partial<WorkspaceConfig['canvas']>;
    blocks?: WorkspaceConfig['blocks'];
  }): Promise<WorkspaceConfig> {
    await this.ensureInitialized();
    this.assertNeonReadyIfConfigured();
    if (this.neonGateway.isConnected()) {
      const ws = await this.neonGateway.createWorkspace(input);
      this.state.workspaces.push(ws);
      return ws;
    }
    return this.createWorkspace(input);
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
        snapToGuides: input.canvas?.snapToGuides ?? false,
        gridSize: input.canvas?.gridSize ?? 20,
        locked: input.canvas?.locked ?? false,
        guides: normalizeWorkspaceGuides(input.canvas?.guides),
      },
      blocks: input.blocks ?? [],
    };
    this.state.workspaces.push(ws);
    this.writeLocalFile();
    return ws;
  }

  public async saveWorkspaceAsync(
    id: string,
    payload: {
      name: string;
      expectedVersion: number;
      canvas: WorkspaceConfig['canvas'];
      blocks: WorkspaceConfig['blocks'];
    }
  ): Promise<
    { ok: true; workspace: WorkspaceConfig } | { ok: false; reason: 'not_found' | 'conflict'; currentVersion?: number }
  > {
    await this.ensureInitialized();
    this.assertNeonReadyIfConfigured();
    if (this.neonGateway.isConnected()) {
      const res = await this.neonGateway.saveWorkspace(id, payload);
      if (res.ok) {
        const idx = this.state.workspaces.findIndex((w) => w.id === id);
        if (idx >= 0) this.state.workspaces[idx] = res.workspace;
        else this.state.workspaces.push(res.workspace);
      }
      return res;
    }
    return this.saveWorkspace(id, payload);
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
    this.writeLocalFile();
    return { ok: true, workspace: updated };
  }

  public async deleteWorkspaceAsync(id: string): Promise<boolean> {
    await this.ensureInitialized();
    this.assertNeonReadyIfConfigured();
    if (this.neonGateway.isConnected()) {
      const ok = await this.neonGateway.deleteWorkspace(id);
      if (ok) {
        this.state.workspaces = this.state.workspaces.filter((w) => w.id !== id);
      }
      return ok;
    }
    return this.deleteWorkspace(id);
  }

  public deleteWorkspace(id: string): boolean {
    const before = this.state.workspaces.length;
    this.state.workspaces = this.state.workspaces.filter((w) => w.id !== id);
    if (this.state.workspaces.length !== before) {
      this.writeLocalFile();
      return true;
    }
    return false;
  }

  public clearWorkspaces(): void {
    if (this.neonGateway.isConfigured()) {
      throw new Error('clearWorkspaces() is disabled in Neon PostgreSQL mode.');
    }
    this.state.workspaces = [];
    this.writeLocalFile();
  }

  public async saveBookletReportAsync(doc: BookletDocument): Promise<void> {
    await this.ensureInitialized();
    if (this.neonGateway.isConnected()) {
      await this.neonGateway.saveBooklet(doc);
    }
  }

  // -------------------------------------------------------------------------
  // Independent metadata enrichment automation (persistent enrichment_jobs queue)
  // -------------------------------------------------------------------------

  /** True only when the persistent relational queue is initialized and connected. */
  public isEnrichmentQueueReady(): boolean {
    return this.neonGateway.isConnected();
  }

  /**
   * Runs one bounded metadata enrichment cycle: idempotent backlog seeding followed by the
   * bounded queue worker. Shared by the enrich endpoint and scripts/metadata-enrichment.ts.
   * Returns null when no relational connection is available (local fallback mode).
   */
  public async runEnrichmentCycle(
    options: {
      skipSeed?: boolean;
      seed?: EnrichmentBacklogSeedOptions;
      worker?: Omit<RunEnrichmentWorkerOptions, 'connection' | 'service'>;
    } = {}
  ): Promise<{ seed: EnrichmentBacklogSeedSummary | null; worker: EnrichmentWorkerSummary } | null> {
    await this.ensureInitialized();
    this.assertNeonReadyIfConfigured();
    if (!this.neonGateway.isConnected()) return null;
    const seed = options.skipSeed
      ? null
      : await this.neonGateway.seedEnrichmentBacklog(options.seed ?? {});
    const worker = await this.neonGateway.runEnrichmentWorker(options.worker ?? {});
    return { seed, worker };
  }

  /** Explicit requeue of dead-lettered jobs; never invoked implicitly by scheduled runs. */
  public async requeueDeadLetterEnrichment(
    filter: { limit?: number; entityType?: 'track' | 'album' | 'artist'; targetProvider?: string } = {}
  ): Promise<string[]> {
    await this.ensureInitialized();
    this.assertNeonReadyIfConfigured();
    if (!this.neonGateway.isConnected()) return [];
    return this.neonGateway.requeueDeadLetterEnrichmentJobs(filter);
  }

  /** Explicit requeue of a single dead-lettered/failed/completed job. */
  public async requeueEnrichmentJob(jobId: string): Promise<boolean> {
    await this.ensureInitialized();
    this.assertNeonReadyIfConfigured();
    if (!this.neonGateway.isConnected()) return false;
    const row = await this.neonGateway.requeueEnrichmentJob(jobId);
    return row !== null;
  }

  public async close(): Promise<void> {
    await this.neonGateway.close();
  }
}

export const store = new PersistenceStore();
