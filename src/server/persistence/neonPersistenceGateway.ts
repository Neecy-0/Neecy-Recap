import type {
  AlbumEntity,
  AppSettings,
  ArtistEntity,
  BookletDocument,
  MetadataStatus,
  NormalizedScrobble,
  RawScrobble,
  SourceType,
  SyncCheckpoint,
  SyncJob,
  TrackEntity,
  WorkspaceConfig,
} from '../../shared/types.ts';
import type { RecordingDimensionMetadata } from '../integrations/listenbrainz.ts';
import { DatabaseConnection } from '../db/connection.ts';
import { StorageRepository, type RegisterR2ObjectInput } from '../db/repositories/storageRepository.ts';
import { MigrationManager } from '../db/migrationManager.ts';
import { SchemaReconciler } from '../db/schemaReconciler.ts';
import {
  ApplicationRepository,
  ListeningRepository,
  MetadataRepository,
  MusicEntityRepository,
  SyncRepository,
} from '../db/repositories/index.ts';
import {
  EnrichmentService,
  EntityResolutionService,
  NormalizationService,
  RawIngestionService,
  runEnrichmentWorker,
  seedEnrichmentBacklog,
  type EnrichmentBacklogSeedOptions,
  type EnrichmentBacklogSeedSummary,
  type EnrichmentProviderFetchers,
  type EnrichmentWorkerSummary,
  type NormalizationOverrideHint,
  type NormalizationRunResult,
  type RawBatchCheckpointAdvance,
  type RunEnrichmentWorkerOptions,
} from '../db/services/index.ts';
import { TransactionManager } from '../db/transaction.ts';
import type {
  DbHealthStatus,
  NormalizedScrobbleRow,
  RawScrobbleRow,
  SyncCheckpointRow,
  SyncJobRow,
} from '../db/types.ts';

export interface HydratedRelationalProjection {
  rawScrobbles: RawScrobble[];
  normalizedScrobbles: NormalizedScrobble[];
  artists: ArtistEntity[];
  albums: AlbumEntity[];
  tracks: TrackEntity[];
  workspaces: WorkspaceConfig[];
  syncJobs: SyncJob[];
  settings: AppSettings;
}

export interface BatchIngestItem {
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
  coverArtUrl?: string | null;
}

function toSyncCheckpoint(row: SyncCheckpointRow): SyncCheckpoint {
  return {
    username: row.account_key,
    newestTs: row.newest_ts !== null ? Number(row.newest_ts) : null,
    oldestTs: row.oldest_ts !== null ? Number(row.oldest_ts) : null,
    historyExhausted: Boolean(row.history_exhausted),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function toSyncJob(row: SyncJobRow): SyncJob {
  return {
    id: row.id,
    type: row.job_type,
    status: row.status,
    progress: row.progress,
    processedCount: row.processed_count,
    insertedCount: row.inserted_count,
    duplicateCount: row.duplicate_count,
    errorCount: row.error_count,
    message: row.message,
    startedAt: new Date(row.started_at).toISOString(),
    completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null,
  };
}

function toRawScrobble(row: RawScrobbleRow): RawScrobble {
  return {
    id: row.id,
    sourceId: row.source_id,
    sourceScrobbleId: row.source_event_id,
    rawPayload: row.raw_payload,
    ingestedAt: new Date(row.received_at).toISOString(),
  };
}

export class NeonPersistenceGateway {
  public readonly connection: DatabaseConnection;
  private readonly migrationManager: MigrationManager;
  private readonly schemaReconciler: SchemaReconciler;
  private readonly txManager: TransactionManager;
  private readonly listeningRepo = new ListeningRepository();
  private readonly entityRepo = new MusicEntityRepository();
  private readonly metadataRepo = new MetadataRepository();
  private readonly syncRepo = new SyncRepository();
  private readonly storageRepo = new StorageRepository();
  private readonly appRepo = new ApplicationRepository();
  private readonly entityService: EntityResolutionService;
  private readonly rawService: RawIngestionService;
  private readonly normalizationService: NormalizationService;
  private readonly enrichmentService: EnrichmentService;

  private connected = false;
  private lastCheckedAt: string | null = null;
  private lastWriteAt: string | null = null;
  private appliedMigrationVersions: string[] = [];
  private pendingMigrationVersions: string[] = [];
  private lastError: string | null = null;

  constructor(connection = new DatabaseConnection()) {
    this.connection = connection;
    this.migrationManager = new MigrationManager(connection);
    this.schemaReconciler = new SchemaReconciler(connection);
    this.txManager = new TransactionManager(connection);
    this.entityService = new EntityResolutionService(this.entityRepo);
    this.rawService = new RawIngestionService(connection, this.listeningRepo, this.syncRepo);
    this.normalizationService = new NormalizationService(
      connection,
      this.listeningRepo,
      this.entityService,
      this.metadataRepo
    );
    this.enrichmentService = new EnrichmentService(
      connection,
      this.metadataRepo,
      this.entityRepo,
      this.syncRepo
    );
  }

  public isConfigured(): boolean {
    return this.connection.isConfigured();
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public getHealthStatus(): DbHealthStatus {
    return {
      configured: this.connection.isConfigured(),
      connected: this.connected,
      transport: this.connection.getTransportKind(),
      mode: this.connection.isConfigured() ? 'neon_relational' : 'local_fallback',
      lastCheckedAt: this.lastCheckedAt,
      lastWriteAt: this.lastWriteAt,
      appliedMigrationVersions: [...this.appliedMigrationVersions],
      pendingMigrationVersions: [...this.pendingMigrationVersions],
      error: this.lastError,
    };
  }

  /**
   * Connects to Neon PostgreSQL and validates migration state AND structural schema reconciliation
   * WITHOUT creating tables or touching master_store.
   */
  public async initializeAndVerify(): Promise<boolean> {
    this.lastCheckedAt = new Date().toISOString();
    if (!this.connection.isConfigured()) {
      this.connected = false;
      this.lastError = null;
      return false;
    }

    try {
      await this.connection.query('SELECT 1 AS ok;');
      const preflight = await this.schemaReconciler.inspectPreflight();
      const status = await this.migrationManager.getStatus({
        schemaVerified: preflight.readyForOperationalCutover,
      });

      this.appliedMigrationVersions = status.applied
        .filter((r) => !r.is_legacy && r.status === 'applied')
        .map((r) => r.version);
      this.pendingMigrationVersions = status.pendingVersions;

      if (status.conflicts.length > 0) {
        this.connected = false;
        this.lastError = `Migration conflicts detected: ${status.conflicts
          .map((c) => c.message)
          .join('; ')}`;
        console.error(`[NeonPersistenceGateway] ${this.lastError}`);
        return false;
      }

      if (status.historyState === 'legacy_only' || status.pendingVersions.length > 0) {
        this.connected = false;
        this.lastError =
          `Database migration history (${status.historyState}) has pending versions (${status.pendingVersions.join(', ') || 'unverified'}). ` +
          'Run manual reconciliation (`npx tsx src/server/db/scripts/migrate.ts --reconcile --dry-run` then `--apply`) or migration before starting in Neon mode.';
        console.error(`[NeonPersistenceGateway] ${this.lastError}`);
        return false;
      }

      if (!preflight.readyForOperationalCutover) {
        this.connected = false;
        this.lastError =
          `Schema verification failed: ${preflight.blockingReasons.join('; ')}. ` +
          'Run `npx tsx src/server/db/scripts/migrate.ts --reconcile --apply` to reconcile missing schema objects.';
        console.error(`[NeonPersistenceGateway] ${this.lastError}`);
        return false;
      }

      this.connected = true;
      this.lastError = null;
      console.log(
        `[NeonPersistenceGateway] Connected to Neon PostgreSQL (migrations applied: ${this.appliedMigrationVersions.join(', ') || 'none'}).`
      );
      return true;
    } catch (err) {
      this.connected = false;
      this.lastError = err instanceof Error ? err.message : 'Unknown database connection error';
      console.error(`[NeonPersistenceGateway] Initialization failed: ${this.lastError}`);
      return false;
    }
  }

  public async loadHydratedProjection(): Promise<HydratedRelationalProjection> {
    const [rawRows, normRows, artistRows, albumRows, trackRows, extRows, checkpoints, jobRows, workspaces, settings] =
      await Promise.all([
        this.listeningRepo.listAllRawScrobbles(this.connection),
        this.listeningRepo.listAllNormalizedScrobbles(this.connection),
        this.entityRepo.listArtists(this.connection),
        this.entityRepo.listAlbums(this.connection),
        this.entityRepo.listTracks(this.connection),
        this.entityRepo.listAllExternalEntityIds(this.connection),
        this.syncRepo.listCheckpoints(this.connection),
        this.syncRepo.listSyncJobs(this.connection, 25),
        this.appRepo.listWorkspaces(this.connection),
        this.appRepo.getSettings(this.connection),
      ]);

    const mbidByEntity = new Map<string, string>();
    for (const ext of extRows) {
      if (ext.provider === 'musicbrainz') {
        const key = `${ext.entity_type}:${ext.entity_uuid}`;
        if (!mbidByEntity.has(key) || ext.is_primary) {
          mbidByEntity.set(key, ext.external_id);
        }
      }
    }

    const artists: ArtistEntity[] = artistRows.map((a) => ({
      id: a.id,
      name: a.canonical_name,
      mbid: mbidByEntity.get(`artist:${a.id}`) ?? null,
      metadataStatus: a.metadata_status,
      country: a.country_code,
      area: a.area_name,
      mainGenre: a.main_genre_name,
      subGenre: a.sub_genre_name,
      tags: a.tags ?? [],
      imageUrl: a.image_url,
      imageWideUrl: a.image_wide_url,
      imageCheckedAt: a.image_checked_at ? new Date(a.image_checked_at).toISOString() : null,
    }));

    const albums: AlbumEntity[] = albumRows.map((al) => ({
      id: al.id,
      title: al.title,
      artistId: al.artist_id,
      mbid: mbidByEntity.get(`release:${al.id}`) ?? null,
      metadataStatus: al.metadata_status,
      releaseYear: al.release_year,
      mainGenre: al.main_genre_name,
      subGenre: al.sub_genre_name,
      coverArtUrl: al.cover_art_url,
      coverArtCheckedAt: al.cover_art_checked_at
        ? new Date(al.cover_art_checked_at).toISOString()
        : null,
    }));

    const tracks: TrackEntity[] = trackRows.map((t) => ({
      id: t.id,
      title: t.title,
      artistId: t.artist_id,
      albumId: t.album_id,
      mbid: mbidByEntity.get(`recording:${t.id}`) ?? null,
      metadataStatus: t.metadata_status,
    }));

    const normalizedScrobbles: NormalizedScrobble[] = normRows.map((n: NormalizedScrobbleRow) => ({
      id: n.id,
      rawScrobbleId: n.raw_scrobble_id,
      sourceId: n.source_id,
      trackId: n.track_id,
      artistId: n.artist_id,
      albumId: n.album_id,
      trackName: n.track_name,
      artistName: n.artist_name,
      albumName: n.album_name,
      listenedAtUtc: new Date(n.listened_at_utc).toISOString(),
      originalTimestamp: n.original_timestamp,
      normalizedAt: new Date(n.normalized_at).toISOString(),
      processingStatus: n.processing_status,
      metadataStatus: n.metadata_status,
      recordingMbid: n.track_id ? mbidByEntity.get(`recording:${n.track_id}`) ?? null : null,
      artistMbid: n.artist_id ? mbidByEntity.get(`artist:${n.artist_id}`) ?? null : null,
      releaseMbid: n.album_id ? mbidByEntity.get(`release:${n.album_id}`) ?? null : null,
      releaseYear: n.release_year,
      mainGenre: n.main_genre_name,
      subGenre: n.sub_genre_name,
      area: n.area_name,
      tags: n.tags ?? [],
      coverArtUrl: n.cover_art_url,
    }));

    const checkpointMap: Record<string, SyncCheckpoint> = {
      ...(settings.syncCheckpoints ?? {}),
    };
    for (const cp of checkpoints) {
      checkpointMap[cp.account_key] = toSyncCheckpoint(cp);
    }

    return {
      rawScrobbles: rawRows.map(toRawScrobble),
      normalizedScrobbles,
      artists,
      albums,
      tracks,
      workspaces,
      syncJobs: jobRows.map(toSyncJob),
      settings: {
        ...settings,
        syncCheckpoints: checkpointMap,
      },
    };
  }

  public async ingestBatchAndNormalize(input: {
    sourceId: SourceType;
    batchType: string;
    items: BatchIngestItem[];
    checkpointAdvance?: RawBatchCheckpointAdvance;
  }): Promise<{ inserted: number; duplicates: number; errors: number; insertedIds: string[] }> {
    const validRawItems: Array<{
      sourceId: SourceType;
      sourceEventId: string | null;
      rawPayload: Record<string, unknown>;
      listenedAtHint: string | null;
      hint: NormalizationOverrideHint;
    }> = [];

    let validationErrors = 0;
    for (const item of input.items) {
      if (!item.trackName?.trim() || !item.artistName?.trim() || !item.listenedAtUtc) {
        validationErrors++;
        continue;
      }
      validRawItems.push({
        sourceId: item.sourceId,
        sourceEventId: item.sourceScrobbleId,
        rawPayload: item.rawPayload,
        listenedAtHint: item.listenedAtUtc,
        hint: {
          trackName: item.trackName,
          artistName: item.artistName,
          albumName: item.albumName,
          listenedAtUtc: item.listenedAtUtc,
          originalTimestamp: item.originalTimestamp,
          recordingMbid: item.recordingMbid,
          artistMbid: item.artistMbid,
          releaseMbid: item.releaseMbid,
          metadataStatus: item.metadataStatus,
          releaseYear: item.releaseYear,
          mainGenre: item.mainGenre,
          subGenre: item.subGenre,
          area: item.area,
          tags: item.tags,
          coverArtUrl: item.coverArtUrl,
        },
      });
    }

    const rawResult = await this.rawService.ingestBatch({
      sourceId: input.sourceId,
      batchType: input.batchType,
      items: validRawItems.map((v) => ({
        sourceId: v.sourceId,
        sourceEventId: v.sourceEventId,
        rawPayload: v.rawPayload,
        listenedAtHint: v.listenedAtHint,
      })),
      checkpointAdvance: input.checkpointAdvance,
    });

    const hintsByRawId = new Map<string, NormalizationOverrideHint>();
    for (let i = 0; i < rawResult.insertedRows.length; i++) {
      const insertedRow = rawResult.insertedRows[i];
      const matching = validRawItems.find(
        (v) =>
          (v.sourceEventId && insertedRow.source_event_id === v.sourceEventId) ||
          JSON.stringify(v.rawPayload) === JSON.stringify(insertedRow.raw_payload)
      );
      if (matching) {
        hintsByRawId.set(insertedRow.id, matching.hint);
      }
    }

    const normResult =
      rawResult.insertedRows.length > 0
        ? await this.normalizationService.normalizePendingRawScrobbles({
            rawRows: rawResult.insertedRows,
            hintsByRawId,
          })
        : { processed: 0, normalized: 0, failed: 0, normalizedRows: [], errors: [] };

    this.lastWriteAt = new Date().toISOString();
    return {
      inserted: rawResult.inserted,
      duplicates: rawResult.duplicates,
      errors: validationErrors + normResult.failed,
      insertedIds: normResult.normalizedRows.map((r) => r.id),
    };
  }

  public async reprocessPendingOrAllRaw(options: {
    reprocessAll?: boolean;
    limit?: number;
    normalizationVersion?: string;
  }): Promise<NormalizationRunResult> {
    const res = await this.normalizationService.normalizePendingRawScrobbles(options);
    this.lastWriteAt = new Date().toISOString();
    return res;
  }

  public async updateSettings(settings: AppSettings): Promise<AppSettings> {
    const saved = await this.txManager.withTransaction((tx) =>
      this.appRepo.saveSettings(tx, settings)
    );
    this.lastWriteAt = new Date().toISOString();
    return saved;
  }

  public async advanceCheckpoint(input: RawBatchCheckpointAdvance): Promise<SyncCheckpoint> {
    const row = await this.txManager.withTransaction((tx) =>
      this.syncRepo.advanceCheckpoint(tx, input)
    );
    this.lastWriteAt = new Date().toISOString();
    return toSyncCheckpoint(row);
  }

  public async applyBulkRecordingMetadata(
    metadataMap: Map<string, RecordingDimensionMetadata>
  ): Promise<number> {
    const count = await this.enrichmentService.applyBulkRecordingMetadata(metadataMap, 'listenbrainz');
    this.lastWriteAt = new Date().toISOString();
    return count;
  }

  public async updateScrobbleMetadata(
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
    await this.enrichmentService.applyManualOrFallbackScrobbleMetadata(scrobbleId, patch);
    this.lastWriteAt = new Date().toISOString();
  }

  public async updateArtistArtwork(
    artistNameOrId: string,
    patch: {
      imageUrl?: string | null;
      imageWideUrl?: string | null;
      mbid?: string | null;
      imageCheckedAt?: string;
    }
  ): Promise<boolean> {
    const checkedAt = patch.imageCheckedAt ?? new Date().toISOString();
    const ok = await this.txManager.withTransaction(async (tx) => {
      const byId = await this.entityRepo.getArtistById(tx, artistNameOrId);
      const matches = byId
        ? [byId]
        : await this.entityRepo.findArtistsByNormalizedName(tx, artistNameOrId.trim().toLowerCase());
      if (matches.length === 0) return false;

      for (const a of matches) {
        await this.entityRepo.updateArtistAttributes(tx, a.id, {
          imageUrl: patch.imageUrl ?? null,
          imageWideUrl: patch.imageWideUrl ?? null,
          imageCheckedAt: checkedAt,
        });
        if (patch.mbid) {
          await this.entityRepo.linkExternalId(tx, {
            provider: 'musicbrainz',
            entityType: 'artist',
            externalId: patch.mbid,
            entityUuid: a.id,
          });
        }
        await this.metadataRepo.recordWithProvenance(tx, {
          entityType: 'artist',
          entityId: a.id,
          provider: 'theaudiodb',
          externalId: patch.mbid ?? null,
          metadataVersion: 'tadb-v1',
          enrichmentStatus: patch.imageUrl || patch.imageWideUrl ? 'Available' : 'Unavailable',
          attributes: {
            imageUrl: patch.imageUrl ?? null,
            imageWideUrl: patch.imageWideUrl ?? null,
          },
        });
      }
      return true;
    });
    if (ok) this.lastWriteAt = new Date().toISOString();
    return ok;
  }

  public async updateAlbumArtwork(
    albumIdOrTitle: string,
    artistName: string,
    patch: {
      coverArtUrl?: string | null;
      coverArtCheckedAt?: string;
    }
  ): Promise<boolean> {
    const checkedAt = patch.coverArtCheckedAt ?? new Date().toISOString();
    const ok = await this.txManager.withTransaction(async (tx) => {
      const byId = await this.entityRepo.getAlbumById(tx, albumIdOrTitle);
      let matches = byId ? [byId] : [];
      if (matches.length === 0) {
        const artists = await this.entityRepo.findArtistsByNormalizedName(
          tx,
          artistName.trim().toLowerCase()
        );
        for (const ar of artists) {
          const albs = await this.entityRepo.findAlbumsByArtistAndTitle(
            tx,
            ar.id,
            albumIdOrTitle.trim().toLowerCase()
          );
          matches.push(...albs);
        }
      }
      if (matches.length === 0) return false;

      for (const al of matches) {
        await this.entityRepo.updateAlbumAttributes(tx, al.id, {
          coverArtUrl: patch.coverArtUrl ?? null,
          coverArtCheckedAt: checkedAt,
        });
        if (patch.coverArtUrl) {
          await tx.query(
            `UPDATE normalized_scrobbles
             SET cover_art_url = COALESCE(cover_art_url, $2), updated_at = NOW()
             WHERE album_id = $1;`,
            [al.id, patch.coverArtUrl]
          );
        }
      }
      return true;
    });
    if (ok) this.lastWriteAt = new Date().toISOString();
    return ok;
  }

  /**
   * Bounded, idempotent backlog seeding into the persistent enrichment_jobs queue.
   * Never resets dead-lettered jobs and never ties work to the latest sync timestamp.
   */
  public async seedEnrichmentBacklog(
    options: EnrichmentBacklogSeedOptions = {}
  ): Promise<EnrichmentBacklogSeedSummary> {
    const summary = await seedEnrichmentBacklog(this.connection, options);
    if (summary.jobsEnqueued > 0) this.lastWriteAt = new Date().toISOString();
    return summary;
  }

  /**
   * Runs the bounded enrichment queue worker using the same service/queue logic as the
   * scheduled automation. Jobs are claimed with FOR UPDATE SKIP LOCKED and lease recovery.
   */
  public async runEnrichmentWorker(
    options: Omit<RunEnrichmentWorkerOptions, 'connection' | 'service'> = {}
  ): Promise<EnrichmentWorkerSummary> {
    const summary = await runEnrichmentWorker({
      ...options,
      connection: this.connection,
      service: this.enrichmentService,
    });
    if (summary.claimed > 0) this.lastWriteAt = new Date().toISOString();
    return summary;
  }

  /** Explicit requeue of one dead-lettered/failed/completed job (attempts reset to 0). */
  public async requeueEnrichmentJob(jobId: string) {
    const row = await this.enrichmentService.requeueJob(jobId);
    if (row) this.lastWriteAt = new Date().toISOString();
    return row;
  }

  /** Explicit, bounded requeue of dead-lettered jobs. Never invoked implicitly by cron. */
  public async requeueDeadLetterEnrichmentJobs(
    filter: { limit?: number; entityType?: 'track' | 'album' | 'artist'; targetProvider?: string } = {}
  ): Promise<string[]> {
    const ids = await this.enrichmentService.requeueDeadLetter(filter);
    if (ids.length > 0) this.lastWriteAt = new Date().toISOString();
    return ids;
  }

  public async createSyncJob(type: SyncJob['type'], message: string): Promise<SyncJob> {
    const row = await this.syncRepo.createSyncJob(this.connection, { type, message });
    this.lastWriteAt = new Date().toISOString();
    return toSyncJob(row);
  }

  /** Registry lookup in storage_objects. Returns null when not connected or not registered. */
  public async findStorageObject(bucket: string, objectKey: string): Promise<{ contentType: string } | null> {
    if (!this.isConnected()) return null;
    const res = await this.connection.query<{ content_type: string }>(
      `SELECT content_type FROM storage_objects
       WHERE bucket = $1 AND object_key = $2 AND is_deleted_soft = FALSE
       LIMIT 1;`,
      [bucket, objectKey]
    );
    const row = res.rows[0];
    return row ? { contentType: row.content_type } : null;
  }

  public async registerStorageObject(input: RegisterR2ObjectInput): Promise<unknown> {
    if (!this.isConnected()) return null;
    const row = await this.storageRepo.registerStorageObject(this.connection, input);
    this.lastWriteAt = new Date().toISOString();
    return row;
  }

  public async listQueuedSyncJobs(limit = 10): Promise<SyncJob[]> {
    const rows = await this.syncRepo.listQueuedSyncJobs(this.connection, limit);
    return rows.map(toSyncJob);
  }

  public async updateSyncJob(jobId: string, patch: Partial<SyncJob>): Promise<SyncJob | null> {
    const row = await this.syncRepo.updateSyncJob(this.connection, jobId, {
      status: patch.status,
      progress: patch.progress,
      processedCount: patch.processedCount,
      insertedCount: patch.insertedCount,
      duplicateCount: patch.duplicateCount,
      errorCount: patch.errorCount,
      message: patch.message,
      completedAt: patch.completedAt,
    });
    if (row) this.lastWriteAt = new Date().toISOString();
    return row ? toSyncJob(row) : null;
  }

  public async createWorkspace(input: {
    id?: string;
    name: string;
    canvas?: Partial<WorkspaceConfig['canvas']>;
    blocks?: WorkspaceConfig['blocks'];
  }): Promise<WorkspaceConfig> {
    const ws = await this.txManager.withTransaction((tx) =>
      this.appRepo.createWorkspace(tx, input)
    );
    this.lastWriteAt = new Date().toISOString();
    return ws;
  }

  public async saveWorkspace(
    id: string,
    payload: {
      name: string;
      expectedVersion: number;
      canvas: WorkspaceConfig['canvas'];
      blocks: WorkspaceConfig['blocks'];
    }
  ) {
    const res = await this.txManager.withTransaction((tx) =>
      this.appRepo.saveWorkspaceWithRevision(tx, id, payload)
    );
    if (res.ok) this.lastWriteAt = new Date().toISOString();
    return res;
  }

  public async deleteWorkspace(id: string): Promise<boolean> {
    const ok = await this.txManager.withTransaction((tx) =>
      this.appRepo.softDeleteWorkspace(tx, id)
    );
    if (ok) this.lastWriteAt = new Date().toISOString();
    return ok;
  }

  public async saveBooklet(doc: BookletDocument): Promise<void> {
    await this.txManager.withTransaction((tx) =>
      this.appRepo.saveBookletWithRevision(tx, doc)
    );
    this.lastWriteAt = new Date().toISOString();
  }

  public async close(): Promise<void> {
    await this.connection.close();
  }
}
