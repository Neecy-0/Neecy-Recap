import type { SourceType } from '../../../shared/types.ts';
import type { DatabaseConnection } from '../connection.ts';
import {
  ListeningRepository,
  type InsertRawScrobbleInput,
} from '../repositories/listeningRepository.ts';
import { SyncRepository } from '../repositories/syncRepository.ts';
import { TransactionManager } from '../transaction.ts';
import type {
  DbQueryable,
  IngestionBatchRow,
  RawScrobbleRow,
  SyncCheckpointRow,
} from '../types.ts';

export interface IngestRawItem {
  sourceId: SourceType;
  sourceEventId: string | null;
  payloadHash?: string | null;
  rawPayload: Record<string, unknown>;
  listenedAtHint?: string | null;
}

export interface RawBatchCheckpointAdvance {
  provider: string;
  accountKey: string;
  newestTs?: number | null;
  oldestTs?: number | null;
  historyExhausted?: boolean;
  cursorMetadata?: Record<string, unknown>;
}

export interface RawBatchResult {
  batch: IngestionBatchRow;
  insertedRows: RawScrobbleRow[];
  duplicateRows: RawScrobbleRow[];
  inserted: number;
  duplicates: number;
  checkpoint: SyncCheckpointRow | null;
}

export class RawIngestionService {
  private readonly txManager: TransactionManager;

  constructor(
    private readonly connection: DatabaseConnection,
    private readonly listeningRepo = new ListeningRepository(),
    private readonly syncRepo = new SyncRepository()
  ) {
    this.txManager = new TransactionManager(connection);
  }

  /**
   * Ingests an immutable batch of Raw scrobbles inside an ACID transaction.
   * When a checkpoint update is supplied, it runs in the SAME transaction so
   * partial/failed Raw ingestion never advances checkpoints.
   */
  public async ingestBatch(input: {
    sourceId: SourceType;
    batchType: string;
    sourceLabel?: string | null;
    items: IngestRawItem[];
    checkpointAdvance?: RawBatchCheckpointAdvance;
    metadata?: Record<string, unknown>;
  }): Promise<RawBatchResult> {
    return this.txManager.withTransaction(async (tx) => {
      return this.ingestBatchOnQueryable(tx, input);
    });
  }

  public async ingestBatchOnQueryable(
    db: DbQueryable,
    input: {
      sourceId: SourceType;
      batchType: string;
      sourceLabel?: string | null;
      items: IngestRawItem[];
      checkpointAdvance?: RawBatchCheckpointAdvance;
      metadata?: Record<string, unknown>;
    }
  ): Promise<RawBatchResult> {
    const batch = await this.listeningRepo.createIngestionBatch(db, {
      sourceId: input.sourceId,
      batchType: input.batchType,
      sourceLabel: input.sourceLabel ?? null,
      submittedCount: input.items.length,
      metadata: input.metadata ?? {},
    });

    const insertedRows: RawScrobbleRow[] = [];
    const duplicateRows: RawScrobbleRow[] = [];

    for (const item of input.items) {
      const payload: InsertRawScrobbleInput = {
        ingestionBatchId: batch.id,
        sourceId: item.sourceId,
        sourceEventId: item.sourceEventId,
        payloadHash: item.payloadHash ?? null,
        rawPayload: item.rawPayload,
        listenedAtHint: item.listenedAtHint ?? null,
      };
      const outcome = await this.listeningRepo.insertRawScrobble(db, payload);
      if (outcome.inserted && outcome.row) {
        insertedRows.push(outcome.row);
      } else if (outcome.row) {
        duplicateRows.push(outcome.row);
      }
    }

    let checkpoint: SyncCheckpointRow | null = null;
    if (input.checkpointAdvance) {
      checkpoint = await this.syncRepo.advanceCheckpoint(db, input.checkpointAdvance);
    }

    await this.listeningRepo.completeIngestionBatch(db, batch.id, {
      status: 'completed',
      insertedCount: insertedRows.length,
      duplicateCount: duplicateRows.length,
      errorCount: 0,
    });

    return {
      batch,
      insertedRows,
      duplicateRows,
      inserted: insertedRows.length,
      duplicates: duplicateRows.length,
      checkpoint,
    };
  }
}
