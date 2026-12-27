import type {
  ConnectionTransportAdapter,
  PooledClient,
} from '../connection.ts';
import type {
  AlbumRow,
  AppSettingRow,
  AreaRow,
  ArtistGenreRow,
  ArtistRow,
  BookletRevisionRow,
  BookletRow,
  DbQueryResult,
  DbQueryResultRow,
  EnrichmentAttemptRow,
  EnrichmentJobRow,
  EntityMetadataRow,
  ExternalEntityIdRow,
  GenreRow,
  IngestionBatchRow,
  MediaAssetLinkRow,
  MetadataProvenanceRow,
  MetadataRefreshLogRow,
  NormalizedScrobbleRow,
  RawScrobbleRow,
  SchemaMigrationRow,
  StorageObjectRow,
  SyncCheckpointRow,
  SyncJobRow,
  TrackRow,
  WorkspaceRevisionRow,
  WorkspaceRow,
} from '../types.ts';

interface LegacyRunRow {
  id: string;
  source_key: string;
  status: string;
  report: unknown;
  errors: unknown;
  started_at: string;
  completed_at: string | null;
}

interface LegacyDeadLetterRow {
  id: string;
  run_id: string;
  domain: string;
  legacy_id: string;
  reason: string;
  payload: unknown;
  created_at: string;
}

interface LegacyStorageRow {
  key: string;
  data: unknown;
  updated_at: string;
}

export interface ColumnMetaRow {
  column_name: string;
  data_type: string;
  udt_name: string;
  is_nullable: 'YES' | 'NO';
  column_default: string | null;
}

export interface ForeignKeyMetaRow {
  table_name: string;
  column_name: string;
  foreign_table_name: string;
  foreign_column_name: string;
  constraint_name: string;
}

export interface InMemoryPgState {
  tables: Set<string>;
  indexes: Set<string>;
  tableColumns: Record<string, ColumnMetaRow[]>;
  foreignKeys: ForeignKeyMetaRow[];
  checkConstraints: Record<string, string[]>;
  triggers: Array<{ trigger_name: string; event_object_table: string }>;
  rawLegacyFields: Record<string, { source_scrobble_id?: string | null; ingested_at?: string | null }>;
  schemaMigrations: Array<Partial<SchemaMigrationRow> & { version: string; applied_at?: string }>;
  areas: AreaRow[];
  genres: GenreRow[];
  artists: ArtistRow[];
  albums: AlbumRow[];
  tracks: TrackRow[];
  externalEntityIds: ExternalEntityIdRow[];
  artistGenres: ArtistGenreRow[];
  ingestionBatches: IngestionBatchRow[];
  rawScrobbles: RawScrobbleRow[];
  normalizedScrobbles: NormalizedScrobbleRow[];
  entityMetadata: EntityMetadataRow[];
  metadataProvenance: MetadataProvenanceRow[];
  metadataRefreshLogs: MetadataRefreshLogRow[];
  syncCheckpoints: SyncCheckpointRow[];
  syncJobs: SyncJobRow[];
  enrichmentJobs: EnrichmentJobRow[];
  enrichmentAttempts: EnrichmentAttemptRow[];
  appSettings: AppSettingRow[];
  workspaces: WorkspaceRow[];
  workspaceRevisions: WorkspaceRevisionRow[];
  booklets: BookletRow[];
  bookletRevisions: BookletRevisionRow[];
  storageObjects: StorageObjectRow[];
  mediaAssetLinks: MediaAssetLinkRow[];
  legacyMigrationRuns: LegacyRunRow[];
  legacyMigrationDeadLetter: LegacyDeadLetterRow[];
  neecapStorage: LegacyStorageRow[];
}

function cloneState(s: InMemoryPgState): InMemoryPgState {
  return structuredClone({
    ...s,
    tables: Array.from(s.tables),
    indexes: Array.from(s.indexes),
  }) as unknown as InMemoryPgState & { tables: string[]; indexes: string[] } extends infer _
    ? InMemoryPgState
    : never;
}

function deepCloneState(s: InMemoryPgState): InMemoryPgState {
  const cloned = JSON.parse(
    JSON.stringify({
      ...s,
      tables: Array.from(s.tables),
      indexes: Array.from(s.indexes),
    })
  );
  cloned.tables = new Set<string>(cloned.tables);
  cloned.indexes = new Set<string>(cloned.indexes);
  return cloned as InMemoryPgState;
}

function emptyState(): InMemoryPgState {
  return {
    tables: new Set<string>(),
    indexes: new Set<string>(),
    tableColumns: {},
    foreignKeys: [],
    checkConstraints: {},
    triggers: [],
    rawLegacyFields: {},
    schemaMigrations: [],
    areas: [],
    genres: [],
    artists: [],
    albums: [],
    tracks: [],
    externalEntityIds: [],
    artistGenres: [],
    ingestionBatches: [],
    rawScrobbles: [],
    normalizedScrobbles: [],
    entityMetadata: [],
    metadataProvenance: [],
    metadataRefreshLogs: [],
    syncCheckpoints: [],
    syncJobs: [],
    enrichmentJobs: [],
    enrichmentAttempts: [],
    appSettings: [],
    workspaces: [],
    workspaceRevisions: [],
    booklets: [],
    bookletRevisions: [],
    storageObjects: [],
    mediaAssetLinks: [],
    legacyMigrationRuns: [],
    legacyMigrationDeadLetter: [],
    neecapStorage: [],
  };
}

/**
 * Relational PostgreSQL test transport adapter implementing ACID transactions,
 * nested SAVEPOINTs, unique/FK/immutability constraints, and SKIP LOCKED semantics
 * for unit/integration/concurrency tests when no external PostgreSQL server is present.
 */
export class InMemoryPostgresAdapter implements ConnectionTransportAdapter {
  public readonly transportKind = 'custom_adapter' as const;
  private committedState: InMemoryPgState = emptyState();
  private activeTxCount = 0;
  private txTail: Promise<void> = Promise.resolve();
  private failTrigger: ((sql: string, params?: readonly unknown[]) => Error | null) | null = null;
  private beforeClaimHook: (() => Promise<void> | void) | null = null;
  private lockedRawScrobbleIds = new Set<string>();

  public getState(): InMemoryPgState {
    return this.committedState;
  }

  /** Simulates another transaction holding a row lock on raw_scrobbles for SKIP LOCKED tests. */
  public lockRawRowForTest(rawId: string): () => void {
    this.lockedRawScrobbleIds.add(rawId);
    return () => {
      this.lockedRawScrobbleIds.delete(rawId);
    };
  }

  public seedLegacyMasterStore(data: unknown, updatedAt = new Date().toISOString()) {
    this.committedState.tables.add('neecap_storage');
    this.committedState.tableColumns['neecap_storage'] = [
      { column_name: 'key', data_type: 'text', udt_name: 'text', is_nullable: 'NO', column_default: null },
      { column_name: 'data', data_type: 'jsonb', udt_name: 'jsonb', is_nullable: 'NO', column_default: null },
      { column_name: 'updated_at', data_type: 'timestamp with time zone', udt_name: 'timestamptz', is_nullable: 'NO', column_default: 'now()' },
    ];
    this.committedState.neecapStorage = [
      { key: 'master_store', data, updated_at: updatedAt },
    ];
  }

  public setFailTrigger(fn: ((sql: string, params?: readonly unknown[]) => Error | null) | null) {
    this.failTrigger = fn;
  }

  public setBeforeClaimHook(fn: (() => Promise<void> | void) | null) {
    this.beforeClaimHook = fn;
  }

  public async ping(): Promise<boolean> {
    return true;
  }

  public async close(): Promise<void> {
    this.activeTxCount = 0;
  }

  public async query<T extends DbQueryResultRow = DbQueryResultRow>(
    sql: string,
    params?: readonly unknown[]
  ): Promise<DbQueryResult<T>> {
    return this.executeOnState<T>(this.committedState, sql, params);
  }

  public async connectClient(): Promise<PooledClient> {
    let workingState: InMemoryPgState | null = null;
    const savepoints = new Map<string, InMemoryPgState>();
    const txRawLocks = new Set<string>();
    let releaseLock: (() => void) | null = null;

    const releaseRawLocks = () => {
      for (const id of txRawLocks) {
        this.lockedRawScrobbleIds.delete(id);
      }
      txRawLocks.clear();
    };

    const acquireMutex = async () => {
      let release!: () => void;
      const gate = new Promise<void>((res) => {
        release = res;
      });
      const prev = this.txTail;
      this.txTail = prev.then(() => gate);
      await prev;
      releaseLock = release;
    };

    return {
      query: async <T extends DbQueryResultRow = DbQueryResultRow>(
        sql: string,
        params?: readonly unknown[]
      ): Promise<DbQueryResult<T>> => {
        const clean = sql.trim();
        if (/^BEGIN$/i.test(clean)) {
          await acquireMutex();
          this.activeTxCount++;
          workingState = deepCloneState(this.committedState);
          savepoints.clear();
          return { rows: [] as T[], rowCount: 0 };
        }
        if (/^COMMIT$/i.test(clean)) {
          if (workingState) {
            this.committedState = workingState;
            workingState = null;
          }
          savepoints.clear();
          releaseRawLocks();
          this.activeTxCount = Math.max(0, this.activeTxCount - 1);
          releaseLock?.();
          releaseLock = null;
          return { rows: [] as T[], rowCount: 0 };
        }
        if (/^ROLLBACK$/i.test(clean)) {
          workingState = null;
          savepoints.clear();
          releaseRawLocks();
          this.activeTxCount = Math.max(0, this.activeTxCount - 1);
          releaseLock?.();
          releaseLock = null;
          return { rows: [] as T[], rowCount: 0 };
        }
        const spMatch = /^SAVEPOINT\s+([a-zA-Z0-9_]+)$/i.exec(clean);
        if (spMatch) {
          if (workingState) {
            savepoints.set(spMatch[1], deepCloneState(workingState));
          }
          return { rows: [] as T[], rowCount: 0 };
        }
        const relMatch = /^RELEASE SAVEPOINT\s+([a-zA-Z0-9_]+)$/i.exec(clean);
        if (relMatch) {
          savepoints.delete(relMatch[1]);
          return { rows: [] as T[], rowCount: 0 };
        }
        const rSpMatch = /^ROLLBACK TO SAVEPOINT\s+([a-zA-Z0-9_]+)$/i.exec(clean);
        if (rSpMatch) {
          const snap = savepoints.get(rSpMatch[1]);
          if (snap) {
            workingState = deepCloneState(snap);
          }
          return { rows: [] as T[], rowCount: 0 };
        }

        const targetState = workingState ?? this.committedState;
        const result = await this.executeOnState<T>(targetState, sql, params);
        if (clean.includes('FROM raw_scrobbles') && clean.includes('FOR UPDATE SKIP LOCKED')) {
          for (const row of result.rows) {
            const id = (row as { id?: unknown }).id;
            if (typeof id === 'string') {
              this.lockedRawScrobbleIds.add(id);
              txRawLocks.add(id);
            }
          }
        }
        return result;
      },
      release: () => {
        releaseRawLocks();
        if (releaseLock) {
          releaseLock();
          releaseLock = null;
        }
      },
    };
  }

  private assertTableExists(state: InMemoryPgState, table: string) {
    if (!state.tables.has(table)) {
      throw new Error(`relation "${table}" does not exist`);
    }
  }

  private async executeOnState<T extends DbQueryResultRow>(
    state: InMemoryPgState,
    sql: string,
    params: readonly unknown[] = []
  ): Promise<DbQueryResult<T>> {
    if (this.failTrigger) {
      const injected = this.failTrigger(sql, params);
      if (injected) throw injected;
    }

    const clean = sql.trim();

    if (/^SELECT 1 AS ok/i.test(clean)) {
      return { rows: [{ ok: 1 }] as unknown as T[], rowCount: 1 };
    }
    if (/^SELECT pg_advisory_xact_lock\(/i.test(clean)) {
      return { rows: [{ pg_advisory_xact_lock: '' }] as unknown as T[], rowCount: 1 };
    }

    const parseCreateTable = (tableName: string, body: string) => {
      const cols: ColumnMetaRow[] = [];
      const lines = body
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('--'));
      for (const rawLine of lines) {
        const line = rawLine.replace(/,$/, '').trim();
        if (
          !line ||
          /^(CONSTRAINT|PRIMARY KEY|CHECK\s*\(|UNIQUE\s*\(|FOREIGN KEY)/i.test(line)
        ) {
          const uqMatch = /^CONSTRAINT\s+([a-z0-9_]+)\s+UNIQUE/i.exec(line);
          if (uqMatch) state.indexes.add(uqMatch[1]);
          continue;
        }
        const colMatch = /^([a-z_][a-z0-9_]*)\s+([A-Z]+(?:\([^)]*\))?)/i.exec(line);
        if (!colMatch) continue;
        const colName = colMatch[1];
        const rawType = colMatch[2].toUpperCase();
        const udt = rawType.startsWith('UUID')
          ? 'uuid'
          : rawType.startsWith('TEXT')
          ? 'text'
          : rawType.startsWith('VARCHAR')
          ? 'varchar'
          : rawType.startsWith('TIMESTAMPTZ')
          ? 'timestamptz'
          : rawType.startsWith('JSONB')
          ? 'jsonb'
          : rawType.startsWith('BOOLEAN')
          ? 'bool'
          : rawType.startsWith('BIGINT')
          ? 'int8'
          : rawType.startsWith('INTEGER')
          ? 'int4'
          : rawType.startsWith('NUMERIC')
          ? 'numeric'
          : rawType.toLowerCase();
        const notNull = /\bNOT NULL\b|\bPRIMARY KEY\b/i.test(line);
        const defMatch = /\bDEFAULT\s+([^\s,]+)/i.exec(line);
        cols.push({
          column_name: colName,
          data_type: udt,
          udt_name: udt,
          is_nullable: notNull ? 'NO' : 'YES',
          column_default: defMatch ? defMatch[1] : null,
        });

        const fkMatch = /\bREFERENCES\s+([a-z_]+)\s*\(([a-z_]+)\)/i.exec(line);
        if (fkMatch) {
          const cname = `fk_${tableName}_${colName}`;
          if (!state.foreignKeys.some((f) => f.table_name === tableName && f.column_name === colName)) {
            state.foreignKeys.push({
              table_name: tableName,
              column_name: colName,
              foreign_table_name: fkMatch[1],
              foreign_column_name: fkMatch[2],
              constraint_name: cname,
            });
          }
        }
        if (/\bUNIQUE\b/i.test(line) && tableName === 'normalized_scrobbles' && colName === 'raw_scrobble_id') {
          state.indexes.add('uq_normalized_scrobbles_raw_scrobble_id');
        }
      }
      state.tableColumns[tableName] = cols;
    };

    // information_schema & pg_indexes introspection
    if (clean.includes('information_schema.tables')) {
      if (clean.includes(`'neecap_storage'`)) {
        return { rows: [{ present: state.tables.has('neecap_storage') }] as unknown as T[], rowCount: 1 };
      }
      if (clean.includes(`'schema_migrations'`)) {
        return { rows: [{ present: state.tables.has('schema_migrations') }] as unknown as T[], rowCount: 1 };
      }
      if (clean.includes('ANY($1::text[])')) {
        const requested = new Set((params[0] as string[]) ?? []);
        const rows = [...state.tables]
          .filter((t) => requested.has(t))
          .sort()
          .map((table_name) => ({ table_name }));
        return { rows: rows as unknown as T[], rowCount: rows.length };
      }
      const rows = [...state.tables].sort().map((table_name) => ({ table_name }));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }

    if (clean.includes('information_schema.columns')) {
      const tableMatch = /table_name\s*=\s*'([a-z_]+)'/i.exec(clean);
      if (tableMatch) {
        const cols = state.tableColumns[tableMatch[1]] ?? [];
        return { rows: cols as unknown as T[], rowCount: cols.length };
      }
      const allCols: Array<ColumnMetaRow & { table_name: string }> = [];
      for (const tbl of [...state.tables].sort()) {
        for (const c of state.tableColumns[tbl] ?? []) {
          allCols.push({ table_name: tbl, ...c });
        }
      }
      return { rows: allCols as unknown as T[], rowCount: allCols.length };
    }

    if (clean.includes('pg_indexes')) {
      const rows = [...state.indexes].map((indexname) => {
        const tablename = indexname.includes('app_settings')
          ? 'app_settings'
          : indexname.includes('normalized')
          ? 'normalized_scrobbles'
          : indexname.includes('raw_scrobbles')
          ? 'raw_scrobbles'
          : 'public';
        const indexdef =
          indexname === 'app_settings_pkey' || indexname === 'uq_app_settings_key'
            ? `CREATE UNIQUE INDEX ${indexname} ON public.app_settings USING btree (key)`
            : indexname.startsWith('uq_')
            ? `CREATE UNIQUE INDEX ${indexname} ON ${tablename} (raw_scrobble_id)`
            : `CREATE INDEX ${indexname}`;
        return { indexname, tablename, indexdef };
      });
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }

    if (clean.includes('pg_constraint') && clean.includes(`'schema_migrations'`)) {
      const chks = (state.checkConstraints['schema_migrations'] ?? []).map((constraint_name) => ({
        constraint_name,
      }));
      return { rows: chks as unknown as T[], rowCount: chks.length };
    }

    if (clean.includes('information_schema.table_constraints')) {
      if (clean.includes(`'PRIMARY KEY'`) && clean.includes(`'app_settings'`)) {
        const hasPk =
          state.indexes.has('app_settings_pkey') ||
          state.indexes.has('pk_app_settings');
        return { rows: [{ c: hasPk ? 1 : 0 }] as unknown as T[], rowCount: 1 };
      }
      if (clean.includes(`'CHECK'`) && clean.includes(`'schema_migrations'`)) {
        const chks = (state.checkConstraints['schema_migrations'] ?? []).map((constraint_name) => ({
          constraint_name,
        }));
        return { rows: chks as unknown as T[], rowCount: chks.length };
      }
      if (clean.includes(`'FOREIGN KEY'`)) {
        return { rows: state.foreignKeys as unknown as T[], rowCount: state.foreignKeys.length };
      }
      return { rows: [] as T[], rowCount: 0 };
    }

    if (clean.includes('information_schema.triggers')) {
      const rows = clean.includes(`'raw_scrobbles'`)
        ? state.triggers.filter((t) => t.event_object_table === 'raw_scrobbles')
        : state.triggers;
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }

    // Trigger & ALTER TABLE statements
    if (clean.startsWith('DROP TRIGGER')) {
      const m = /DROP TRIGGER(?:\s+IF EXISTS)?\s+([a-z_]+)\s+ON\s+([a-z_]+)/i.exec(clean);
      if (m) {
        state.triggers = state.triggers.filter(
          (t) => !(t.trigger_name === m[1] && t.event_object_table === m[2])
        );
      }
      return { rows: [] as T[], rowCount: 0 };
    }

    if (clean.startsWith('CREATE TRIGGER') && !clean.includes('CREATE TABLE')) {
      const m = /CREATE TRIGGER\s+([a-z_]+)\s+BEFORE UPDATE ON\s+([a-z_]+)/i.exec(clean);
      if (m && !state.triggers.some((t) => t.trigger_name === m[1] && t.event_object_table === m[2])) {
        state.triggers.push({ trigger_name: m[1], event_object_table: m[2] });
      }
      return { rows: [] as T[], rowCount: 0 };
    }

    if (clean.startsWith('ALTER TABLE')) {
      const tblMatch = /^ALTER TABLE\s+([a-z_]+)/i.exec(clean);
      const tableName = tblMatch?.[1];
      if (!tableName) return { rows: [] as T[], rowCount: 0 };
      this.assertTableExists(state, tableName);
      const cols = (state.tableColumns[tableName] = state.tableColumns[tableName] ?? []);

      const addColMatch = /ADD COLUMN\s+([a-z_]+)\s+([A-Z]+(?:\([^)]*\))?)/i.exec(clean);
      if (addColMatch) {
        const colName = addColMatch[1];
        if (!cols.some((c) => c.column_name === colName)) {
          const rawType = addColMatch[2].toUpperCase();
          const udt = rawType.startsWith('UUID')
            ? 'uuid'
            : rawType.startsWith('TEXT')
            ? 'text'
            : rawType.startsWith('VARCHAR')
            ? 'varchar'
            : rawType.startsWith('TIMESTAMPTZ')
            ? 'timestamptz'
            : rawType.startsWith('JSONB')
            ? 'jsonb'
            : rawType.startsWith('BOOLEAN')
            ? 'bool'
            : rawType.startsWith('BIGINT')
            ? 'int8'
            : rawType.startsWith('INTEGER')
            ? 'int4'
            : rawType.toLowerCase();
          const notNull = /\bNOT NULL\b/i.test(clean);
          const defMatch = /\bDEFAULT\s+([^\s;]+)/i.exec(clean);
          cols.push({
            column_name: colName,
            data_type: udt,
            udt_name: udt,
            is_nullable: notNull ? 'NO' : 'YES',
            column_default: defMatch ? defMatch[1] : null,
          });
        }
        return { rows: [] as T[], rowCount: 0 };
      }

      const dropNotNull = /ALTER COLUMN\s+([a-z_]+)\s+DROP NOT NULL/i.exec(clean);
      if (dropNotNull) {
        const c = cols.find((x) => x.column_name === dropNotNull[1]);
        if (c) c.is_nullable = 'YES';
        return { rows: [] as T[], rowCount: 0 };
      }

      const setNotNull = /ALTER COLUMN\s+([a-z_]+)\s+SET NOT NULL/i.exec(clean);
      if (setNotNull) {
        const c = cols.find((x) => x.column_name === setNotNull[1]);
        if (c) c.is_nullable = 'NO';
        return { rows: [] as T[], rowCount: 0 };
      }

      const setDefault = /ALTER COLUMN\s+([a-z_]+)\s+SET DEFAULT\s+([^\s;]+)/i.exec(clean);
      if (setDefault) {
        const c = cols.find((x) => x.column_name === setDefault[1]);
        if (c) c.column_default = setDefault[2];
        return { rows: [] as T[], rowCount: 0 };
      }

      const dropChk = /DROP CONSTRAINT(?:\s+IF EXISTS)?\s+([a-z0-9_]+)/i.exec(clean);
      if (dropChk) {
        state.checkConstraints[tableName] = (state.checkConstraints[tableName] ?? []).filter(
          (n) => n !== dropChk[1]
        );
        return { rows: [] as T[], rowCount: 0 };
      }

      const addChk = /ADD CONSTRAINT\s+([a-z0-9_]+)\s+CHECK/i.exec(clean);
      if (addChk) {
        const list = (state.checkConstraints[tableName] = state.checkConstraints[tableName] ?? []);
        if (!list.includes(addChk[1])) list.push(addChk[1]);
        return { rows: [] as T[], rowCount: 0 };
      }

      const addPk = /ADD CONSTRAINT\s+([a-z0-9_]+)\s+PRIMARY KEY\s*\(([a-z_]+)\)/i.exec(clean);
      if (addPk) {
        state.indexes.add(addPk[1]);
        return { rows: [] as T[], rowCount: 0 };
      }

      const addFk = /ADD CONSTRAINT\s+([a-z0-9_]+)\s+FOREIGN KEY\s*\(([a-z_]+)\)\s+REFERENCES\s+([a-z_]+)\(([a-z_]+)\)/i.exec(
        clean
      );
      if (addFk) {
        state.foreignKeys.push({
          constraint_name: addFk[1],
          table_name: tableName,
          column_name: addFk[2],
          foreign_table_name: addFk[3],
          foreign_column_name: addFk[4],
        });
        return { rows: [] as T[], rowCount: 0 };
      }
      return { rows: [] as T[], rowCount: 0 };
    }

    // DDL Migrations execution
    if (
      clean.includes('CREATE TABLE') ||
      clean.includes('CREATE INDEX') ||
      clean.includes('CREATE UNIQUE INDEX') ||
      clean.includes('CREATE OR REPLACE FUNCTION')
    ) {
      const tableMatches = clean.matchAll(
        /CREATE TABLE(?:\s+(IF NOT EXISTS))?\s+([a-z_]+)\s*\(([\s\S]*?)\n\s*\);/gi
      );
      let parsedAnyBlock = false;
      for (const m of tableMatches) {
        parsedAnyBlock = true;
        const ifNotExists = Boolean(m[1]);
        const tableName = m[2];
        if (state.tables.has(tableName) && !ifNotExists) {
          throw new Error(`relation "${tableName}" already exists`);
        }
        state.tables.add(tableName);
        if (!state.tableColumns[tableName]) {
          parseCreateTable(tableName, m[3]);
        }
        if (tableName === 'schema_migrations') {
          state.checkConstraints['schema_migrations'] = ['chk_schema_migrations_status'];
        }
        if (tableName === 'app_settings' && /\bPRIMARY KEY\b/i.test(m[3])) {
          state.indexes.add('app_settings_pkey');
        }
      }
      if (!parsedAnyBlock) {
        const simpleMatches = clean.matchAll(/CREATE TABLE(?:\s+IF NOT EXISTS)?\s+([a-z_]+)/gi);
        for (const m of simpleMatches) {
          state.tables.add(m[1]);
        }
      }
      const idxMatches = clean.matchAll(/CREATE(?:\s+UNIQUE)?\s+INDEX(?:\s+IF NOT EXISTS)?\s+([a-z_]+)/gi);
      for (const m of idxMatches) {
        state.indexes.add(m[1]);
      }
      const trigMatches = clean.matchAll(/CREATE TRIGGER\s+([a-z_]+)\s+BEFORE UPDATE ON\s+([a-z_]+)/gi);
      for (const m of trigMatches) {
        if (!state.triggers.some((t) => t.trigger_name === m[1] && t.event_object_table === m[2])) {
          state.triggers.push({ trigger_name: m[1], event_object_table: m[2] });
        }
      }
      return { rows: [] as T[], rowCount: 0 };
    }

    // Schema migrations queries (column-aware like real PostgreSQL)
    if (clean.includes('FROM schema_migrations')) {
      if (!state.tables.has('schema_migrations')) {
        throw new Error('relation "schema_migrations" does not exist');
      }
      const existingCols = new Set((state.tableColumns['schema_migrations'] ?? []).map((c) => c.column_name));
      const selectMatch = /^SELECT\s+([\s\S]+?)\s+FROM schema_migrations/i.exec(clean);
      if (selectMatch && existingCols.size > 0 && !selectMatch[1].includes('*')) {
        const reqCols = selectMatch[1].split(',').map((s) => s.trim());
        for (const rc of reqCols) {
          if (!existingCols.has(rc)) {
            throw new Error(`column "${rc}" does not exist`);
          }
        }
      }
      const rows = [...state.schemaMigrations]
        .sort((a, b) => a.version.localeCompare(b.version))
        .map((r) => {
          if (existingCols.size === 0) return r;
          const out: Record<string, unknown> = {};
          for (const c of existingCols) {
            if (c in r) out[c] = (r as Record<string, unknown>)[c];
          }
          return out;
        });
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.startsWith('UPDATE schema_migrations')) {
      this.assertTableExists(state, 'schema_migrations');
      for (const r of state.schemaMigrations) {
        if (!r.name) r.name = r.version;
        if (!r.checksum) r.checksum = `legacy:${r.version}`;
        if (!r.status) r.status = 'legacy_applied';
        if (!r.applied_at) r.applied_at = new Date().toISOString();
      }
      return { rows: [] as T[], rowCount: state.schemaMigrations.length };
    }
    if (clean.includes('INSERT INTO schema_migrations')) {
      this.assertTableExists(state, 'schema_migrations');
      const [version, name, checksum, executionMs, errorMsg] = params;
      const isFailed = clean.includes(`'failed'`);
      const now = new Date().toISOString();
      const idx = state.schemaMigrations.findIndex((r) => r.version === version);
      const row: SchemaMigrationRow = {
        version: String(version),
        name: String(name),
        checksum: String(checksum),
        status: isFailed ? 'failed' : 'applied',
        applied_at: now,
        execution_ms: executionMs !== null && executionMs !== undefined ? Number(executionMs) : null,
        error_message: errorMsg !== null && errorMsg !== undefined ? String(errorMsg) : null,
      };
      if (idx >= 0) state.schemaMigrations[idx] = row;
      else state.schemaMigrations.push(row);
      return { rows: [row] as unknown as T[], rowCount: 1 };
    }

    // Legacy archive presence & read-only lookup
    if (clean.includes('octet_length(data::text) AS bytes') && clean.includes('FROM neecap_storage')) {
      this.assertTableExists(state, 'neecap_storage');
      const row = state.neecapStorage.find((r) => r.key === 'master_store');
      if (!row) return { rows: [] as T[], rowCount: 0 };
      const bytes = Buffer.byteLength(JSON.stringify(row.data), 'utf-8');
      return { rows: [{ bytes }] as unknown as T[], rowCount: 1 };
    }
    if (clean.includes('FROM neecap_storage WHERE key = $1')) {
      this.assertTableExists(state, 'neecap_storage');
      const row = state.neecapStorage.find((r) => r.key === params[0]);
      return { rows: row ? ([row] as unknown as T[]) : [], rowCount: row ? 1 : 0 };
    }

    // Areas
    if (clean.includes('INSERT INTO areas')) {
      this.assertTableExists(state, 'areas');
      const [id, name, normalizedName, isoCode] = params as [string, string, string, string | null];
      const existing = state.areas.find((a) => a.normalized_name === normalizedName);
      if (existing) {
        if (!existing.iso_code && isoCode) existing.iso_code = isoCode;
        return { rows: [existing] as unknown as T[], rowCount: 1 };
      }
      const row: AreaRow = {
        id,
        name,
        normalized_name: normalizedName,
        iso_code: isoCode,
        created_at: new Date().toISOString(),
      };
      state.areas.push(row);
      return { rows: [row] as unknown as T[], rowCount: 1 };
    }

    // Genres
    if (clean.includes('INSERT INTO genres')) {
      this.assertTableExists(state, 'genres');
      const [id, name, normalizedName, isMain, parentId] = params as [
        string,
        string,
        string,
        boolean,
        string | null
      ];
      const existing = state.genres.find((g) => g.normalized_name === normalizedName);
      if (existing) {
        existing.is_main_genre = existing.is_main_genre || isMain;
        if (!existing.parent_genre_id && parentId) existing.parent_genre_id = parentId;
        return { rows: [existing] as unknown as T[], rowCount: 1 };
      }
      const row: GenreRow = {
        id,
        name,
        normalized_name: normalizedName,
        is_main_genre: isMain,
        parent_genre_id: parentId,
        created_at: new Date().toISOString(),
      };
      state.genres.push(row);
      return { rows: [row] as unknown as T[], rowCount: 1 };
    }

    // Artist Genres
    if (clean.includes('INSERT INTO artist_genres')) {
      this.assertTableExists(state, 'artist_genres');
      const [artistId, genreId, weight, isPrimary, sourceProvider] = params as [
        string,
        string,
        number,
        boolean,
        string | null
      ];
      const existing = state.artistGenres.find(
        (ag) => ag.artist_id === artistId && ag.genre_id === genreId
      );
      if (existing) {
        existing.weight = Math.max(existing.weight, weight);
        existing.is_primary = existing.is_primary || isPrimary;
        if (!existing.source_provider && sourceProvider) existing.source_provider = sourceProvider;
      } else {
        state.artistGenres.push({
          artist_id: artistId,
          genre_id: genreId,
          weight,
          is_primary: isPrimary,
          source_provider: sourceProvider,
        });
      }
      return { rows: [] as T[], rowCount: 1 };
    }

    // External Entity IDs
    if (clean.includes('FROM external_entity_ids') && clean.includes('ANY($1::uuid[])')) {
      this.assertTableExists(state, 'external_entity_ids');
      const ids = new Set((params[0] as string[]) ?? []);
      const rows = state.externalEntityIds.filter((e) => ids.has(e.entity_uuid));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.includes('SELECT entity_uuid') && clean.includes('FROM external_entity_ids')) {
      this.assertTableExists(state, 'external_entity_ids');
      const [provider, entityType, externalId] = params as [string, string, string];
      const found = state.externalEntityIds.find(
        (e) => e.provider === provider && e.entity_type === entityType && e.external_id === externalId
      );
      return { rows: found ? ([{ entity_uuid: found.entity_uuid }] as unknown as T[]) : [], rowCount: found ? 1 : 0 };
    }
    if (clean.includes('SELECT external_id') && clean.includes('FROM external_entity_ids')) {
      this.assertTableExists(state, 'external_entity_ids');
      const [provider, entityType, entityUuid] = params as [string, string, string];
      const found = state.externalEntityIds.find(
        (e) => e.provider === provider && e.entity_type === entityType && e.entity_uuid === entityUuid
      );
      return { rows: found ? ([{ external_id: found.external_id }] as unknown as T[]) : [], rowCount: found ? 1 : 0 };
    }
    if (clean.includes('SELECT * FROM external_entity_ids')) {
      this.assertTableExists(state, 'external_entity_ids');
      return { rows: state.externalEntityIds as unknown as T[], rowCount: state.externalEntityIds.length };
    }
    if (clean.includes('INSERT INTO external_entity_ids')) {
      this.assertTableExists(state, 'external_entity_ids');
      const [id, provider, entityType, externalId, entityUuid, isPrimary, confidence] = params as [
        string,
        string,
        ExternalEntityIdRow['entity_type'],
        string,
        string,
        boolean,
        number
      ];
      const existing = state.externalEntityIds.find(
        (e) => e.provider === provider && e.entity_type === entityType && e.external_id === externalId
      );
      if (existing) {
        if (existing.entity_uuid === entityUuid) {
          existing.is_primary = existing.is_primary || isPrimary;
          existing.updated_at = new Date().toISOString();
        }
        return { rows: [existing] as unknown as T[], rowCount: 1 };
      }
      const now = new Date().toISOString();
      const row: ExternalEntityIdRow = {
        id,
        provider,
        entity_type: entityType,
        external_id: externalId,
        entity_uuid: entityUuid,
        is_primary: isPrimary,
        confidence,
        created_at: now,
        updated_at: now,
      };
      state.externalEntityIds.push(row);
      return { rows: [row] as unknown as T[], rowCount: 1 };
    }

    // Artists
    if (clean.includes('FROM artists WHERE id = ANY($1::uuid[])')) {
      this.assertTableExists(state, 'artists');
      const ids = new Set((params[0] as string[]) ?? []);
      const rows = state.artists.filter((a) => ids.has(a.id));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.includes('FROM artists WHERE id = $1')) {
      this.assertTableExists(state, 'artists');
      const row = state.artists.find((a) => a.id === params[0]);
      return { rows: row ? ([row] as unknown as T[]) : [], rowCount: row ? 1 : 0 };
    }
    if (clean.includes('FROM artists WHERE normalized_name = $1')) {
      this.assertTableExists(state, 'artists');
      const rows = state.artists.filter((a) => a.normalized_name === params[0]);
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.includes('SELECT * FROM artists ORDER BY canonical_name ASC')) {
      this.assertTableExists(state, 'artists');
      const rows = [...state.artists].sort((a, b) => a.canonical_name.localeCompare(b.canonical_name));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.includes('INSERT INTO artists')) {
      this.assertTableExists(state, 'artists');
      const [
        id,
        canonicalName,
        normalizedName,
        metadataStatus,
        areaId,
        areaName,
        mainGenreId,
        subGenreId,
        mainGenreName,
        subGenreName,
        tagsJson,
        imageUrl,
        imageWideUrl,
        imageCheckedAt,
      ] = params as [
        string,
        string,
        string,
        ArtistRow['metadata_status'],
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string,
        string | null,
        string | null,
        string | null
      ];
      if (state.artists.some((a) => a.id === id)) {
        throw new Error(`duplicate key value violates unique constraint "artists_pkey" (${id})`);
      }
      const now = new Date().toISOString();
      const row: ArtistRow = {
        id,
        canonical_name: canonicalName,
        normalized_name: normalizedName,
        disambiguation: null,
        metadata_status: metadataStatus,
        area_id: areaId,
        area_name: areaName,
        country_code: null,
        main_genre_id: mainGenreId,
        sub_genre_id: subGenreId,
        main_genre_name: mainGenreName,
        sub_genre_name: subGenreName,
        tags: JSON.parse(tagsJson) as string[],
        image_url: imageUrl,
        image_wide_url: imageWideUrl,
        image_checked_at: imageCheckedAt,
        created_at: now,
        updated_at: now,
      };
      state.artists.push(row);
      return { rows: [row] as unknown as T[], rowCount: 1 };
    }
    if (clean.startsWith('UPDATE artists')) {
      this.assertTableExists(state, 'artists');
      const [
        artistId,
        metadataStatus,
        areaId,
        areaName,
        mainGenreId,
        subGenreId,
        mainGenreName,
        subGenreName,
        tagsJson,
        imageUrl,
        imageWideUrl,
        imageCheckedAt,
      ] = params as [
        string,
        ArtistRow['metadata_status'] | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null
      ];
      const a = state.artists.find((x) => x.id === artistId);
      if (a) {
        if (metadataStatus) a.metadata_status = metadataStatus;
        if (areaId) a.area_id = areaId;
        if (areaName) a.area_name = areaName;
        if (mainGenreId) a.main_genre_id = mainGenreId;
        if (subGenreId) a.sub_genre_id = subGenreId;
        if (mainGenreName) a.main_genre_name = mainGenreName;
        if (subGenreName) a.sub_genre_name = subGenreName;
        if (tagsJson) {
          const parsed = JSON.parse(tagsJson) as string[];
          if (parsed.length > 0) a.tags = parsed;
        }
        if (imageUrl) a.image_url = imageUrl;
        if (imageWideUrl) a.image_wide_url = imageWideUrl;
        if (imageCheckedAt) a.image_checked_at = imageCheckedAt;
        a.updated_at = new Date().toISOString();
      }
      return { rows: [] as T[], rowCount: a ? 1 : 0 };
    }

    // Albums
    if (clean.includes('FROM albums WHERE id = $1')) {
      this.assertTableExists(state, 'albums');
      const row = state.albums.find((a) => a.id === params[0]);
      return { rows: row ? ([row] as unknown as T[]) : [], rowCount: row ? 1 : 0 };
    }
    if (clean.includes('FROM albums WHERE artist_id = $1 AND normalized_title = $2')) {
      this.assertTableExists(state, 'albums');
      const rows = state.albums.filter(
        (a) => a.artist_id === params[0] && a.normalized_title === params[1]
      );
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.includes('FROM albums WHERE artist_id IS NULL AND normalized_title = $1')) {
      this.assertTableExists(state, 'albums');
      const rows = state.albums.filter((a) => a.artist_id === null && a.normalized_title === params[0]);
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.includes('SELECT * FROM albums ORDER BY title ASC')) {
      this.assertTableExists(state, 'albums');
      const rows = [...state.albums].sort((a, b) => a.title.localeCompare(b.title));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.includes('INSERT INTO albums')) {
      this.assertTableExists(state, 'albums');
      const [
        id,
        title,
        normalizedTitle,
        artistId,
        metadataStatus,
        releaseYear,
        mainGenreId,
        subGenreId,
        mainGenreName,
        subGenreName,
        coverArtUrl,
        coverArtCheckedAt,
      ] = params as [
        string,
        string,
        string,
        string | null,
        AlbumRow['metadata_status'],
        number | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null
      ];
      if (artistId && !state.artists.some((a) => a.id === artistId)) {
        throw new Error(`insert on table "albums" violates foreign key constraint "albums_artist_id_fkey"`);
      }
      const now = new Date().toISOString();
      const row: AlbumRow = {
        id,
        title,
        normalized_title: normalizedTitle,
        artist_id: artistId,
        metadata_status: metadataStatus,
        release_year: releaseYear,
        main_genre_id: mainGenreId,
        sub_genre_id: subGenreId,
        main_genre_name: mainGenreName,
        sub_genre_name: subGenreName,
        cover_art_url: coverArtUrl,
        cover_art_checked_at: coverArtCheckedAt,
        created_at: now,
        updated_at: now,
      };
      state.albums.push(row);
      return { rows: [row] as unknown as T[], rowCount: 1 };
    }
    if (clean.startsWith('UPDATE albums')) {
      this.assertTableExists(state, 'albums');
      const [
        albumId,
        metadataStatus,
        releaseYear,
        mainGenreId,
        subGenreId,
        mainGenreName,
        subGenreName,
        coverArtUrl,
        coverArtCheckedAt,
      ] = params as [
        string,
        AlbumRow['metadata_status'] | null,
        number | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null
      ];
      const al = state.albums.find((x) => x.id === albumId);
      if (al) {
        if (metadataStatus) al.metadata_status = metadataStatus;
        if (releaseYear !== null && releaseYear !== undefined) al.release_year = releaseYear;
        if (mainGenreId) al.main_genre_id = mainGenreId;
        if (subGenreId) al.sub_genre_id = subGenreId;
        if (mainGenreName) al.main_genre_name = mainGenreName;
        if (subGenreName) al.sub_genre_name = subGenreName;
        if (coverArtUrl) al.cover_art_url = coverArtUrl;
        if (coverArtCheckedAt) al.cover_art_checked_at = coverArtCheckedAt;
        al.updated_at = new Date().toISOString();
      }
      return { rows: [] as T[], rowCount: al ? 1 : 0 };
    }

    // Tracks
    if (clean.startsWith('DELETE FROM tracks WHERE id = $1')) {
      this.assertTableExists(state, 'tracks');
      const before = state.tracks.length;
      state.tracks = state.tracks.filter((t) => t.id !== params[0]);
      return { rows: [] as T[], rowCount: before - state.tracks.length };
    }
    if (clean.includes('FROM tracks WHERE id = $1')) {
      this.assertTableExists(state, 'tracks');
      const row = state.tracks.find((t) => t.id === params[0]);
      return { rows: row ? ([row] as unknown as T[]) : [], rowCount: row ? 1 : 0 };
    }
    if (clean.includes('FROM tracks WHERE artist_id = $1 AND normalized_title = $2')) {
      this.assertTableExists(state, 'tracks');
      const rows = state.tracks.filter(
        (t) => t.artist_id === params[0] && t.normalized_title === params[1]
      );
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.includes('FROM tracks WHERE artist_id IS NULL AND normalized_title = $1')) {
      this.assertTableExists(state, 'tracks');
      const rows = state.tracks.filter((t) => t.artist_id === null && t.normalized_title === params[0]);
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.includes('SELECT * FROM tracks ORDER BY title ASC')) {
      this.assertTableExists(state, 'tracks');
      const rows = [...state.tracks].sort((a, b) => a.title.localeCompare(b.title));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.startsWith('UPDATE tracks') && clean.includes('metadata_status')) {
      this.assertTableExists(state, 'tracks');
      const isAvailableLiteral = clean.includes(`metadata_status = 'Available'`);
      const trackId = params[0] as string;
      const t = state.tracks.find((x) => x.id === trackId);
      if (!t) return { rows: [] as T[], rowCount: 0 };
      if (isAvailableLiteral) {
        t.metadata_status = 'Available';
      } else {
        // `SET metadata_status = $2 ... WHERE id = $1 AND metadata_status <> 'Available'`
        const status = params[1] as TrackRow['metadata_status'];
        if (t.metadata_status === 'Available') {
          return { rows: [] as T[], rowCount: 0 };
        }
        t.metadata_status = status;
      }
      return { rows: [] as T[], rowCount: 1 };
    }
    if (clean.includes('INSERT INTO tracks')) {
      this.assertTableExists(state, 'tracks');
      const [id, title, normalizedTitle, artistId, albumId, metadataStatus] = params as [
        string,
        string,
        string,
        string | null,
        string | null,
        TrackRow['metadata_status']
      ];
      if (artistId && !state.artists.some((a) => a.id === artistId)) {
        throw new Error(`insert on table "tracks" violates foreign key constraint "tracks_artist_id_fkey"`);
      }
      if (albumId && !state.albums.some((al) => al.id === albumId)) {
        throw new Error(`insert on table "tracks" violates foreign key constraint "tracks_album_id_fkey"`);
      }
      const now = new Date().toISOString();
      const row: TrackRow = {
        id,
        title,
        normalized_title: normalizedTitle,
        artist_id: artistId,
        album_id: albumId,
        metadata_status: metadataStatus,
        created_at: now,
        updated_at: now,
      };
      state.tracks.push(row);
      return { rows: [row] as unknown as T[], rowCount: 1 };
    }

    // Ingestion batches
    if (clean.includes('INSERT INTO ingestion_batches')) {
      this.assertTableExists(state, 'ingestion_batches');
      const [id, sourceId, batchType, sourceLabel, submittedCount, metaJson] = params as [
        string,
        IngestionBatchRow['source_id'],
        string,
        string | null,
        number,
        string
      ];
      const row: IngestionBatchRow = {
        id,
        source_id: sourceId,
        batch_type: batchType,
        source_label: sourceLabel,
        status: 'running',
        submitted_count: submittedCount,
        inserted_count: 0,
        duplicate_count: 0,
        error_count: 0,
        started_at: new Date().toISOString(),
        completed_at: null,
        metadata: JSON.parse(metaJson),
      };
      state.ingestionBatches.push(row);
      return { rows: [row] as unknown as T[], rowCount: 1 };
    }
    if (clean.startsWith('UPDATE ingestion_batches')) {
      this.assertTableExists(state, 'ingestion_batches');
      const [batchId, status, insertedCount, duplicateCount, errorCount] = params as [
        string,
        IngestionBatchRow['status'],
        number,
        number,
        number
      ];
      const b = state.ingestionBatches.find((x) => x.id === batchId);
      if (b) {
        b.status = status;
        b.inserted_count = insertedCount;
        b.duplicate_count = duplicateCount;
        b.error_count = errorCount;
        b.completed_at = new Date().toISOString();
      }
      return { rows: [] as T[], rowCount: b ? 1 : 0 };
    }

    // Raw scrobbles
    if (clean.includes('INSERT INTO raw_scrobbles')) {
      this.assertTableExists(state, 'raw_scrobbles');
      const [id, batchId, sourceId, sourceEventId, payloadHash, payloadJson, receivedAt, listenedAtHint] =
        params as [
          string,
          string | null,
          RawScrobbleRow['source_id'],
          string | null,
          string,
          string,
          string,
          string | null
        ];

      if (sourceEventId) {
        const dup = state.rawScrobbles.find(
          (r) => r.source_id === sourceId && r.source_event_id === sourceEventId
        );
        if (dup) {
          return { rows: [] as T[], rowCount: 0 };
        }
      } else {
        const dup = state.rawScrobbles.find(
          (r) =>
            r.source_id === sourceId &&
            r.source_event_id === null &&
            r.payload_hash === payloadHash
        );
        if (dup) {
          return { rows: [] as T[], rowCount: 0 };
        }
      }

      const row: RawScrobbleRow = {
        id,
        ingestion_batch_id: batchId,
        source_id: sourceId,
        source_event_id: sourceEventId,
        payload_hash: payloadHash,
        raw_payload: JSON.parse(payloadJson),
        received_at: receivedAt,
        listened_at_hint: listenedAtHint,
        processing_status: 'Unprocessed',
        normalization_attempts: 0,
        last_error: null,
        last_normalized_at: null,
      };
      state.rawScrobbles.push(row);
      return { rows: [row] as unknown as T[], rowCount: 1 };
    }
    if (clean.includes('FROM raw_scrobbles WHERE source_id = $1 AND source_event_id = $2')) {
      this.assertTableExists(state, 'raw_scrobbles');
      const row = state.rawScrobbles.find(
        (r) => r.source_id === params[0] && r.source_event_id === params[1]
      );
      return { rows: row ? ([row] as unknown as T[]) : [], rowCount: row ? 1 : 0 };
    }
    if (clean.includes('FROM raw_scrobbles WHERE source_id = $1 AND source_event_id IS NULL AND payload_hash = $2')) {
      this.assertTableExists(state, 'raw_scrobbles');
      const row = state.rawScrobbles.find(
        (r) => r.source_id === params[0] && r.source_event_id === null && r.payload_hash === params[1]
      );
      return { rows: row ? ([row] as unknown as T[]) : [], rowCount: row ? 1 : 0 };
    }
    if (clean.includes('FROM raw_scrobbles WHERE id = $1')) {
      this.assertTableExists(state, 'raw_scrobbles');
      const row = state.rawScrobbles.find((r) => r.id === params[0]);
      return { rows: row ? ([row] as unknown as T[]) : [], rowCount: row ? 1 : 0 };
    }
    // Preflight, reconciliation backfill & unmatched recovery queries
    if (clean === 'SELECT COUNT(*) AS c FROM raw_scrobbles;') {
      this.assertTableExists(state, 'raw_scrobbles');
      return { rows: [{ c: state.rawScrobbles.length }] as unknown as T[], rowCount: 1 };
    }
    if (clean === 'SELECT COUNT(*) AS c FROM normalized_scrobbles;') {
      this.assertTableExists(state, 'normalized_scrobbles');
      return { rows: [{ c: state.normalizedScrobbles.length }] as unknown as T[], rowCount: 1 };
    }
    if (clean.includes('LEFT JOIN normalized_scrobbles n ON n.raw_scrobble_id = r.id') && clean.includes('SELECT COUNT(*) AS c')) {
      this.assertTableExists(state, 'raw_scrobbles');
      const normSet = new Set(state.normalizedScrobbles.map((n) => n.raw_scrobble_id));
      const c = state.rawScrobbles.filter((r) => !normSet.has(r.id)).length;
      return { rows: [{ c }] as unknown as T[], rowCount: 1 };
    }
    if (clean.includes('SELECT r.*') && clean.includes('LEFT JOIN normalized_scrobbles n ON n.raw_scrobble_id = r.id') && clean.includes('WHERE n.id IS NULL')) {
      this.assertTableExists(state, 'raw_scrobbles');
      const normSet = new Set(state.normalizedScrobbles.map((n) => n.raw_scrobble_id));
      let rows = state.rawScrobbles
        .filter((r) => !normSet.has(r.id))
        .map((r) => ({ ...r, ...(state.rawLegacyFields[r.id] ?? {}) }));
      if (params.length > 0 && typeof params[0] === 'number') {
        rows = rows.slice(0, params[0]);
      }
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.includes('AS raw_total') && clean.includes('AS norm_total')) {
      this.assertTableExists(state, 'raw_scrobbles');
      const normSet = new Set(state.normalizedScrobbles.map((n) => n.raw_scrobble_id));
      const remaining = state.rawScrobbles.filter((r) => !normSet.has(r.id)).length;
      return {
        rows: [
          {
            raw_total: state.rawScrobbles.length,
            norm_total: state.normalizedScrobbles.length,
            remaining_unmatched: remaining,
          },
        ] as unknown as T[],
        rowCount: 1,
      };
    }
    if (clean.includes('AS norm_missing_raw') && clean.includes('norm_missing_artist') && clean.includes('norm_missing_track')) {
      const rawSet = new Set(state.rawScrobbles.map((r) => r.id));
      const artistSet = new Set(state.artists.map((a) => a.id));
      const trackSet = new Set(state.tracks.map((t) => t.id));
      return {
        rows: [
          {
            norm_missing_raw: state.normalizedScrobbles.filter((n) => !rawSet.has(n.raw_scrobble_id)).length,
            norm_missing_artist: state.normalizedScrobbles.filter((n) => n.artist_id !== null && !artistSet.has(n.artist_id)).length,
            norm_missing_track: state.normalizedScrobbles.filter((n) => n.track_id !== null && !trackSet.has(n.track_id)).length,
          },
        ] as unknown as T[],
        rowCount: 1,
      };
    }
    if (clean.startsWith('SELECT') && clean.includes('WHERE source_event_id IS NULL AND source_scrobble_id IS NOT NULL')) {
      const c = state.rawScrobbles.filter((r) => {
        const legacy = state.rawLegacyFields[r.id]?.source_scrobble_id;
        return !r.source_event_id && Boolean(legacy);
      }).length;
      return { rows: [{ c }] as unknown as T[], rowCount: 1 };
    }
    if (clean.startsWith('SELECT') && clean.includes('WHERE source_scrobble_id IS NOT NULL') && !clean.includes('source_event_id')) {
      const c = state.rawScrobbles.filter((r) => Boolean(state.rawLegacyFields[r.id]?.source_scrobble_id)).length;
      return { rows: [{ c }] as unknown as T[], rowCount: 1 };
    }
    if (clean.startsWith('SELECT') && clean.includes(`WHERE payload_hash IS NULL OR payload_hash = ''`)) {
      if (clean.includes('SELECT id, raw_payload')) {
        const rows = state.rawScrobbles
          .filter((r) => !r.payload_hash)
          .map((r) => ({ id: r.id, raw_payload: r.raw_payload }));
        return { rows: rows as unknown as T[], rowCount: rows.length };
      }
      const c = state.rawScrobbles.filter((r) => !r.payload_hash).length;
      return { rows: [{ c }] as unknown as T[], rowCount: 1 };
    }
    if (clean.startsWith('SELECT') && clean.includes('WHERE received_at IS NULL AND ingested_at IS NOT NULL')) {
      const c = state.rawScrobbles.filter(
        (r) => !r.received_at && Boolean(state.rawLegacyFields[r.id]?.ingested_at)
      ).length;
      return { rows: [{ c }] as unknown as T[], rowCount: 1 };
    }
    if (clean.startsWith('SELECT') && clean.includes('WHERE ingested_at IS NOT NULL') && !clean.includes('received_at')) {
      const c = state.rawScrobbles.filter(
        (r) => Boolean(state.rawLegacyFields[r.id]?.ingested_at)
      ).length;
      return { rows: [{ c }] as unknown as T[], rowCount: 1 };
    }
    if (clean.startsWith('SELECT') && clean.includes('WHERE received_at IS NULL')) {
      const c = state.rawScrobbles.filter((r) => !r.received_at).length;
      return { rows: [{ c }] as unknown as T[], rowCount: 1 };
    }
    if (clean.startsWith('SELECT') && clean.includes(`WHERE processing_status IS NULL OR processing_status = ''`)) {
      const c = state.rawScrobbles.filter((r) => !r.processing_status).length;
      return { rows: [{ c }] as unknown as T[], rowCount: 1 };
    }
    if (/SELECT COUNT\(\*\) AS c FROM raw_scrobbles WHERE [a-z_]+ IS NULL/i.test(clean)) {
      const colMatch = /WHERE ([a-z_]+) IS NULL/i.exec(clean)!;
      const colName = colMatch[1] as keyof RawScrobbleRow;
      const c = state.rawScrobbles.filter((r) => r[colName] === null || r[colName] === undefined || r[colName] === '').length;
      return { rows: [{ c }] as unknown as T[], rowCount: 1 };
    }
    if (clean.includes('HAVING COUNT(*) > 1')) {
      if (clean.includes('FROM raw_scrobbles') && (clean.includes('source_event_id') || clean.includes('source_scrobble_id')) && !clean.includes('payload_hash')) {
        const counts = new Map<string, number>();
        for (const r of state.rawScrobbles) {
          const evt = r.source_event_id ?? state.rawLegacyFields[r.id]?.source_scrobble_id ?? null;
          if (!evt) continue;
          const k = `${r.source_id}::${evt}`;
          counts.set(k, (counts.get(k) ?? 0) + 1);
        }
        const c = [...counts.values()].filter((v) => v > 1).length;
        return { rows: [{ c }] as unknown as T[], rowCount: 1 };
      }
      if (clean.includes('FROM raw_scrobbles') && clean.includes('payload_hash')) {
        const counts = new Map<string, number>();
        for (const r of state.rawScrobbles) {
          const evt = r.source_event_id ?? state.rawLegacyFields[r.id]?.source_scrobble_id ?? null;
          if (evt || !r.payload_hash) continue;
          const k = `${r.source_id}::${r.payload_hash}`;
          counts.set(k, (counts.get(k) ?? 0) + 1);
        }
        const c = [...counts.values()].filter((v) => v > 1).length;
        return { rows: [{ c }] as unknown as T[], rowCount: 1 };
      }
      if (clean.includes('FROM normalized_scrobbles')) {
        const counts = new Map<string, number>();
        for (const n of state.normalizedScrobbles) {
          counts.set(n.raw_scrobble_id, (counts.get(n.raw_scrobble_id) ?? 0) + 1);
        }
        const c = [...counts.values()].filter((v) => v > 1).length;
        return { rows: [{ c }] as unknown as T[], rowCount: 1 };
      }
    }
    if (clean.includes('SELECT COUNT(*) AS c') && clean.includes('LEFT JOIN') && clean.includes('IS NULL')) {
      const m = /FROM ([a-z_]+) ([a-z_]+)\s+LEFT JOIN ([a-z_]+) ([a-z_]+) ON \4\.([a-z_]+) = \2\.([a-z_]+)/i.exec(clean);
      if (m) {
        const [, childTbl, , parentTbl, , parentCol, childCol] = m;
        const getRows = (t: string): Array<Record<string, unknown>> => {
          if (t === 'raw_scrobbles') return state.rawScrobbles;
          if (t === 'normalized_scrobbles') return state.normalizedScrobbles;
          if (t === 'artists') return state.artists;
          if (t === 'albums') return state.albums;
          if (t === 'tracks') return state.tracks;
          if (t === 'ingestion_batches') return state.ingestionBatches;
          if (t === 'enrichment_jobs') return state.enrichmentJobs;
          if (t === 'workspaces') return state.workspaces;
          if (t === 'booklets') return state.booklets;
          if (t === 'storage_objects') return state.storageObjects;
          if (t === 'legacy_migration_runs') return state.legacyMigrationRuns as unknown as Array<Record<string, unknown>>;
          return [];
        };
        const parentIds = new Set(getRows(parentTbl).map((p) => p[parentCol]));
        const c = getRows(childTbl).filter((row) => row[childCol] !== null && row[childCol] !== undefined && !parentIds.has(row[childCol])).length;
        return { rows: [{ c }] as unknown as T[], rowCount: 1 };
      }
    }
    if (clean.includes('FROM raw_scrobbles') && clean.includes('FOR UPDATE SKIP LOCKED')) {
      this.assertTableExists(state, 'raw_scrobbles');
      const hasStatuses = clean.includes('processing_status = ANY');
      const hasExclude = clean.includes('NOT (id = ANY');
      let statuses: string[] | null = null;
      let excludeIds = new Set<string>();
      if (hasStatuses) {
        statuses = (params[0] as string[]) ?? [];
        if (hasExclude) {
          excludeIds = new Set((params[1] as string[]) ?? []);
        }
      } else if (hasExclude) {
        excludeIds = new Set((params[0] as string[]) ?? []);
      }

      const candidates = state.rawScrobbles
        .filter((r) => {
          if (this.lockedRawScrobbleIds.has(r.id)) return false;
          if (excludeIds.has(r.id)) return false;
          if (statuses && !statuses.includes(r.processing_status)) return false;
          return true;
        })
        .sort((a, b) => {
          if (hasStatuses && a.normalization_attempts !== b.normalization_attempts) {
            return a.normalization_attempts - b.normalization_attempts;
          }
          return a.received_at.localeCompare(b.received_at);
        });
      const first = candidates[0];
      return { rows: first ? ([first] as unknown as T[]) : [], rowCount: first ? 1 : 0 };
    }
    if (clean.includes('FROM raw_scrobbles') && clean.includes('WHERE processing_status = ANY')) {
      this.assertTableExists(state, 'raw_scrobbles');
      const [statuses, limit] = params as [string[], number];
      const rows = state.rawScrobbles
        .filter((r) => statuses.includes(r.processing_status))
        .sort((a, b) => a.normalization_attempts - b.normalization_attempts)
        .slice(0, limit);
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.includes('SELECT * FROM raw_scrobbles ORDER BY received_at ASC LIMIT $1')) {
      this.assertTableExists(state, 'raw_scrobbles');
      const rows = [...state.rawScrobbles]
        .sort((a, b) => a.received_at.localeCompare(b.received_at))
        .slice(0, Number(params[0]));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.includes('SELECT * FROM raw_scrobbles ORDER BY received_at DESC')) {
      this.assertTableExists(state, 'raw_scrobbles');
      const rows = [...state.rawScrobbles].sort((a, b) => b.received_at.localeCompare(a.received_at));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.startsWith('UPDATE raw_scrobbles')) {
      this.assertTableExists(state, 'raw_scrobbles');
      const hasTrigger = state.triggers.some(
        (t) => t.event_object_table === 'raw_scrobbles' && t.trigger_name === 'trg_raw_scrobbles_immutable'
      );
      if (clean.includes('raw_payload =')) {
        throw new Error('raw_scrobbles payload and ingestion origin columns are immutable');
      }
      if (clean.includes('SET received_at =')) {
        if (hasTrigger) throw new Error('raw_scrobbles immutable trigger active');
        for (const r of state.rawScrobbles) {
          const legacyIngested = state.rawLegacyFields[r.id]?.ingested_at;
          if (!r.received_at && legacyIngested) {
            r.received_at = legacyIngested;
          }
        }
        return { rows: [] as T[], rowCount: state.rawScrobbles.length };
      }
      if (clean.includes('SET source_event_id = source_scrobble_id')) {
        if (hasTrigger) throw new Error('raw_scrobbles immutable trigger active');
        for (const r of state.rawScrobbles) {
          const legacyId = state.rawLegacyFields[r.id]?.source_scrobble_id;
          if (!r.source_event_id && legacyId) r.source_event_id = legacyId;
        }
        return { rows: [] as T[], rowCount: state.rawScrobbles.length };
      }
      if (clean.includes('SET payload_hash = $2 WHERE id = $1')) {
        if (hasTrigger) throw new Error('raw_scrobbles immutable trigger active');
        const r = state.rawScrobbles.find((x) => x.id === params[0]);
        if (r) r.payload_hash = String(params[1]);
        return { rows: [] as T[], rowCount: r ? 1 : 0 };
      }
      if (clean.includes('SET payload_hash = v.hash') && clean.includes('UNNEST')) {
        if (hasTrigger) throw new Error('raw_scrobbles immutable trigger active');
        const ids = (params[0] as string[]) ?? [];
        const hashes = (params[1] as string[]) ?? [];
        const map = new Map<string, string>();
        for (let idx = 0; idx < ids.length; idx++) {
          map.set(ids[idx], hashes[idx]);
        }
        let updated = 0;
        for (const r of state.rawScrobbles) {
          const h = map.get(r.id);
          if (h) {
            r.payload_hash = h;
            updated++;
          }
        }
        return { rows: [] as T[], rowCount: updated };
      }
      if (clean.includes('SET normalization_attempts = 0 WHERE normalization_attempts IS NULL')) {
        for (const r of state.rawScrobbles) {
          if (r.normalization_attempts === null || r.normalization_attempts === undefined) {
            r.normalization_attempts = 0;
          }
        }
        return { rows: [] as T[], rowCount: state.rawScrobbles.length };
      }
      if (clean.includes('SET processing_status = CASE')) {
        const normSet = new Set(state.normalizedScrobbles.map((n) => n.raw_scrobble_id));
        for (const r of state.rawScrobbles) {
          if (!r.processing_status) {
            r.processing_status = normSet.has(r.id) ? 'Normalized' : 'Unprocessed';
          }
        }
        return { rows: [] as T[], rowCount: state.rawScrobbles.length };
      }
      // Simulate trg_raw_scrobbles_immutable for any other UPDATE touching source archive columns
      const setClauseStart = clean.toUpperCase().indexOf(' SET ');
      const whereClauseStart = clean.toUpperCase().indexOf(' WHERE ');
      const setClause =
        setClauseStart >= 0
          ? clean.slice(setClauseStart, whereClauseStart > setClauseStart ? whereClauseStart : undefined)
          : '';
      if (
        hasTrigger &&
        /\b(id|raw_payload|source_id|source_event_id|payload_hash|received_at)\s*=/i.test(setClause)
      ) {
        throw new Error('raw_scrobbles immutable source archive fields cannot be modified');
      }
      const [rawId, status, errorMsg] = params as [
        string,
        RawScrobbleRow['processing_status'],
        string | null
      ];
      const r = state.rawScrobbles.find((x) => x.id === rawId);
      if (r) {
        r.processing_status = status;
        r.normalization_attempts += 1;
        r.last_error = errorMsg;
        if (status === 'Normalized') r.last_normalized_at = new Date().toISOString();
      }
      return { rows: [] as T[], rowCount: r ? 1 : 0 };
    }

    // Normalized scrobbles
    if (clean.includes('LOWER(track_name) = LOWER($2)') && clean.includes('raw_scrobble_id <> $4')) {
      this.assertTableExists(state, 'normalized_scrobbles');
      const low = (v: unknown) => String(v).toLowerCase();
      const row = state.normalizedScrobbles.find(
        (n) =>
          new Date(n.listened_at_utc).getTime() === new Date(params[0] as string).getTime() &&
          low(n.track_name) === low(params[1]) &&
          low(n.artist_name) === low(params[2]) &&
          n.raw_scrobble_id !== params[3]
      );
      return { rows: row ? ([row] as unknown as T[]) : [], rowCount: row ? 1 : 0 };
    }
    if (clean.includes('SELECT id FROM normalized_scrobbles WHERE raw_scrobble_id = $1')) {
      this.assertTableExists(state, 'normalized_scrobbles');
      const row = state.normalizedScrobbles.find((n) => n.raw_scrobble_id === params[0]);
      return { rows: row ? ([{ id: row.id }] as unknown as T[]) : [], rowCount: row ? 1 : 0 };
    }
    if (clean.includes('SELECT id, track_id, artist_id, album_id FROM normalized_scrobbles WHERE id = $1')) {
      this.assertTableExists(state, 'normalized_scrobbles');
      const n = state.normalizedScrobbles.find((x) => x.id === params[0]);
      return {
        rows: n
          ? ([{ id: n.id, track_id: n.track_id, artist_id: n.artist_id, album_id: n.album_id }] as unknown as T[])
          : [],
        rowCount: n ? 1 : 0,
      };
    }
    if (clean.includes('INSERT INTO normalized_scrobbles')) {
      this.assertTableExists(state, 'normalized_scrobbles');
      const [
        id,
        rawScrobbleId,
        sourceId,
        artistId,
        albumId,
        trackId,
        artistName,
        albumName,
        trackName,
        listenedAtUtc,
        originalTimestamp,
        normalizedAt,
        normVersion,
        processingStatus,
        metadataStatus,
        releaseYear,
        mainGenreId,
        subGenreId,
        areaId,
        mainGenreName,
        subGenreName,
        areaName,
        tagsJson,
        coverArtUrl,
        errorMessage,
      ] = params as [
        string,
        string,
        NormalizedScrobbleRow['source_id'],
        string | null,
        string | null,
        string | null,
        string,
        string | null,
        string,
        string,
        string,
        string | null,
        string,
        NormalizedScrobbleRow['processing_status'],
        NormalizedScrobbleRow['metadata_status'],
        number | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string,
        string | null,
        string | null
      ];

      if (!state.rawScrobbles.some((r) => r.id === rawScrobbleId)) {
        throw new Error(`insert on table "normalized_scrobbles" violates foreign key constraint "normalized_scrobbles_raw_scrobble_id_fkey"`);
      }
      if (artistId && !state.artists.some((a) => a.id === artistId)) {
        throw new Error(`insert on table "normalized_scrobbles" violates foreign key constraint "normalized_scrobbles_artist_id_fkey"`);
      }

      const tags = JSON.parse(tagsJson) as string[];
      const now = new Date().toISOString();
      const existing = state.normalizedScrobbles.find((n) => n.raw_scrobble_id === rawScrobbleId);
      if (existing) {
        existing.artist_id = artistId;
        existing.album_id = albumId;
        existing.track_id = trackId;
        existing.artist_name = artistName;
        existing.album_name = albumName;
        existing.track_name = trackName;
        existing.listened_at_utc = listenedAtUtc;
        existing.original_timestamp = originalTimestamp;
        existing.normalized_at = normalizedAt ?? now;
        existing.normalization_version = normVersion;
        existing.processing_status = processingStatus;
        existing.metadata_status =
          existing.metadata_status === 'Available' && metadataStatus === 'Pending'
            ? existing.metadata_status
            : metadataStatus;
        existing.release_year = releaseYear ?? existing.release_year;
        existing.main_genre_id = mainGenreId ?? existing.main_genre_id;
        existing.sub_genre_id = subGenreId ?? existing.sub_genre_id;
        existing.area_id = areaId ?? existing.area_id;
        existing.main_genre_name = mainGenreName ?? existing.main_genre_name;
        existing.sub_genre_name = subGenreName ?? existing.sub_genre_name;
        existing.area_name = areaName ?? existing.area_name;
        if (tags.length > 0) existing.tags = tags;
        existing.cover_art_url = coverArtUrl ?? existing.cover_art_url;
        existing.error_message = errorMessage;
        existing.updated_at = now;
        return { rows: [existing] as unknown as T[], rowCount: 1 };
      }

      const row: NormalizedScrobbleRow = {
        id,
        raw_scrobble_id: rawScrobbleId,
        source_id: sourceId,
        artist_id: artistId,
        album_id: albumId,
        track_id: trackId,
        artist_name: artistName,
        album_name: albumName,
        track_name: trackName,
        listened_at_utc: listenedAtUtc,
        original_timestamp: originalTimestamp,
        normalized_at: normalizedAt ?? now,
        normalization_version: normVersion,
        processing_status: processingStatus,
        metadata_status: metadataStatus,
        release_year: releaseYear,
        main_genre_id: mainGenreId,
        sub_genre_id: subGenreId,
        area_id: areaId,
        main_genre_name: mainGenreName,
        sub_genre_name: subGenreName,
        area_name: areaName,
        tags,
        cover_art_url: coverArtUrl,
        error_message: errorMessage,
        updated_at: now,
      };
      state.normalizedScrobbles.push(row);
      return { rows: [row] as unknown as T[], rowCount: 1 };
    }
    if (
      clean.includes('FROM normalized_scrobbles n') &&
      clean.includes('LEFT JOIN artists a ON a.id = n.artist_id') &&
      clean.includes('NOT EXISTS')
    ) {
      this.assertTableExists(state, 'normalized_scrobbles');
      this.assertTableExists(state, 'enrichment_jobs');
      const [cursor, limit] = params as [string, number];
      const artistById = new Map(state.artists.map((a) => [a.id, a]));
      const hasJob = (entityType: string, entityId: string, providers: string[]) =>
        state.enrichmentJobs.some(
          (j) =>
            j.entity_type === entityType &&
            j.entity_id === entityId &&
            providers.includes(j.target_provider)
        );
      const rows = state.normalizedScrobbles
        .filter((n) => String(n.id) > String(cursor))
        .filter((n) => {
          if (n.track_id) {
            const needsTrack =
              n.metadata_status === 'Pending' ||
              n.release_year === null ||
              n.main_genre_name === null ||
              n.area_name === null;
            if (needsTrack && !hasJob('track', n.track_id, ['listenbrainz', 'musicbrainz'])) return true;
          }
          if (n.album_id && n.cover_art_url === null) {
            if (!hasJob('album', n.album_id, ['musicbrainz', 'theaudiodb'])) return true;
          }
          if (n.artist_id) {
            const a = artistById.get(n.artist_id);
            if (a && a.image_url === null && a.image_wide_url === null) {
              if (!hasJob('artist', n.artist_id, ['theaudiodb'])) return true;
            }
          }
          return false;
        })
        .sort((a, b) => String(a.id).localeCompare(String(b.id)))
        .slice(0, limit)
        .map((n) => ({
          id: n.id,
          artist_id: n.artist_id,
          album_id: n.album_id,
          track_id: n.track_id,
          metadata_status: n.metadata_status,
          release_year: n.release_year,
          main_genre_name: n.main_genre_name,
          area_name: n.area_name,
          cover_art_url: n.cover_art_url,
        }));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.includes('SELECT * FROM normalized_scrobbles WHERE track_id = $1')) {
      this.assertTableExists(state, 'normalized_scrobbles');
      const rows = state.normalizedScrobbles
        .filter((n) => n.track_id === params[0])
        .sort((a, b) => new Date(b.listened_at_utc).getTime() - new Date(a.listened_at_utc).getTime())
        .slice(0, 1);
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.includes('SELECT * FROM normalized_scrobbles ORDER BY listened_at_utc DESC')) {
      this.assertTableExists(state, 'normalized_scrobbles');
      const rows = [...state.normalizedScrobbles].sort(
        (a, b) => new Date(b.listened_at_utc).getTime() - new Date(a.listened_at_utc).getTime()
      );
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (
      clean.includes('UPDATE normalized_scrobbles') &&
      clean.includes('WHERE track_id = $1') &&
      clean.includes("metadata_status <> 'Available'")
    ) {
      this.assertTableExists(state, 'normalized_scrobbles');
      const [trackId, status] = params as [string, NormalizedScrobbleRow['metadata_status']];
      let count = 0;
      for (const n of state.normalizedScrobbles) {
        if (n.track_id !== trackId) continue;
        if (n.metadata_status === 'Available') continue;
        n.metadata_status = status;
        n.updated_at = new Date().toISOString();
        count++;
      }
      return { rows: [] as T[], rowCount: count };
    }
    if (
      clean.includes('UPDATE normalized_scrobbles') &&
      clean.includes('WHERE track_id = $1') &&
      clean.includes('jsonb_array_length($10::jsonb) > 0')
    ) {
      this.assertTableExists(state, 'normalized_scrobbles');
      const [
        trackId,
        status,
        releaseYear,
        areaId,
        areaName,
        mainGenreId,
        mainGenreName,
        subGenreId,
        subGenreName,
        tagsJson,
        coverArtUrl,
      ] = params as [
        string,
        NormalizedScrobbleRow['metadata_status'],
        number | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string,
        string | null
      ];
      const tags = JSON.parse(tagsJson) as string[];
      let count = 0;
      for (const n of state.normalizedScrobbles) {
        if (n.track_id !== trackId) continue;
        n.metadata_status = status;
        if (releaseYear !== null) n.release_year = releaseYear;
        if (areaId !== null) n.area_id = areaId;
        if (areaName !== null) n.area_name = areaName;
        if (mainGenreId !== null) n.main_genre_id = mainGenreId;
        if (mainGenreName !== null) n.main_genre_name = mainGenreName;
        if (subGenreId !== null) n.sub_genre_id = subGenreId;
        if (subGenreName !== null) n.sub_genre_name = subGenreName;
        if (tags.length > 0) n.tags = tags;
        if (coverArtUrl !== null) n.cover_art_url = coverArtUrl;
        n.updated_at = new Date().toISOString();
        count++;
      }
      return { rows: [] as T[], rowCount: count };
    }
    if (clean.includes('UPDATE normalized_scrobbles') && clean.includes('WHERE track_id = $1')) {
      this.assertTableExists(state, 'normalized_scrobbles');
      const [
        trackId,
        releaseYear,
        mainGenreId,
        subGenreId,
        areaId,
        mainGenreName,
        subGenreName,
        areaName,
        tagsJson,
        coverArtUrl,
      ] = params as [
        string,
        number | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string,
        string | null
      ];
      const tags = JSON.parse(tagsJson) as string[];
      let count = 0;
      for (const n of state.normalizedScrobbles) {
        if (n.track_id !== trackId) continue;
        n.metadata_status = 'Available';
        if (!n.release_year && releaseYear) n.release_year = releaseYear;
        if (!n.main_genre_id && mainGenreId) n.main_genre_id = mainGenreId;
        if (!n.sub_genre_id && subGenreId) n.sub_genre_id = subGenreId;
        if (!n.area_id && areaId) n.area_id = areaId;
        if (!n.main_genre_name && mainGenreName) n.main_genre_name = mainGenreName;
        if (!n.sub_genre_name && subGenreName) n.sub_genre_name = subGenreName;
        if (!n.area_name && areaName) n.area_name = areaName;
        if (n.tags.length === 0 && tags.length > 0) n.tags = tags;
        if (!n.cover_art_url && coverArtUrl) n.cover_art_url = coverArtUrl;
        n.updated_at = new Date().toISOString();
        count++;
      }
      return { rows: [] as T[], rowCount: count };
    }
    if (clean.includes('UPDATE normalized_scrobbles n') && clean.includes('FROM artists a')) {
      const artistById = new Map(state.artists.map((a) => [a.id, a]));
      const albumById = new Map(state.albums.map((al) => [al.id, al]));
      let count = 0;
      for (const n of state.normalizedScrobbles) {
        const a = n.artist_id ? artistById.get(n.artist_id) : undefined;
        const al = n.album_id ? albumById.get(n.album_id) : undefined;
        if (!a) continue;
        let touched = false;
        if (!n.area_name && a.area_name) {
          n.area_id = n.area_id ?? a.area_id;
          n.area_name = a.area_name;
          touched = true;
        }
        if (!n.main_genre_name && (al?.main_genre_name || a.main_genre_name)) {
          n.main_genre_id = n.main_genre_id ?? al?.main_genre_id ?? a.main_genre_id;
          n.main_genre_name = al?.main_genre_name ?? a.main_genre_name;
          touched = true;
        }
        if (!n.release_year && al?.release_year) {
          n.release_year = al.release_year;
          touched = true;
        }
        if (!n.cover_art_url && al?.cover_art_url) {
          n.cover_art_url = al.cover_art_url;
          touched = true;
        }
        if (touched) count++;
      }
      return { rows: [] as T[], rowCount: count };
    }
    if (clean.includes('UPDATE normalized_scrobbles') && clean.includes('WHERE id = $1')) {
      const n = state.normalizedScrobbles.find((x) => x.id === params[0]);
      if (n) {
        n.metadata_status = params[1] as NormalizedScrobbleRow['metadata_status'];
        n.updated_at = new Date().toISOString();
      }
      return { rows: [] as T[], rowCount: n ? 1 : 0 };
    }
    if (clean.includes('UPDATE normalized_scrobbles') && clean.includes('WHERE album_id = $1')) {
      let count = 0;
      for (const n of state.normalizedScrobbles) {
        if (n.album_id === params[0] && !n.cover_art_url) {
          n.cover_art_url = String(params[1]);
          count++;
        }
      }
      return { rows: [] as T[], rowCount: count };
    }

    // Metadata Provenance & Priority
    if (clean.includes('INSERT INTO metadata_provenance')) {
      this.assertTableExists(state, 'metadata_provenance');
      const [id, entityType, entityId, provider, externalId, priority, version, status, srcPayload, rawRef] =
        params as [
          string,
          MetadataProvenanceRow['entity_type'],
          string,
          string,
          string | null,
          number,
          string,
          MetadataProvenanceRow['enrichment_status'],
          string | null,
          string | null
        ];
      const now = new Date().toISOString();
      state.metadataProvenance.push({
        id,
        entity_type: entityType,
        entity_id: entityId,
        provider,
        external_id: externalId,
        priority,
        retrieved_at: now,
        metadata_version: version,
        enrichment_status: status,
        source_payload: srcPayload ? JSON.parse(srcPayload) : null,
        raw_payload_ref: rawRef,
        created_at: now,
      });
      return { rows: [] as T[], rowCount: 1 };
    }
    if (
      clean.includes('FROM metadata_provenance') &&
      clean.includes("provider = 'manual'") &&
      clean.includes('raw_payload_ref = $1')
    ) {
      this.assertTableExists(state, 'metadata_provenance');
      const rows = state.metadataProvenance
        .filter(
          (p) =>
            p.entity_type === 'normalized_scrobble' &&
            p.provider === 'manual' &&
            p.raw_payload_ref === params[0]
        )
        .sort((a, b) => String(a.retrieved_at).localeCompare(String(b.retrieved_at)));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.includes('FROM metadata_provenance') && clean.includes('WHERE entity_type = $1')) {
      this.assertTableExists(state, 'metadata_provenance');
      const rows = state.metadataProvenance
        .filter((p) => p.entity_type === params[0] && p.entity_id === params[1])
        .sort((a, b) => b.priority - a.priority);
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (
      clean.includes('FROM entity_metadata') &&
      clean.includes("active_provider = 'manual'") &&
      clean.includes("entity_type = 'track'")
    ) {
      this.assertTableExists(state, 'entity_metadata');
      const row = state.entityMetadata.find(
        (e) =>
          e.entity_type === 'track' &&
          e.entity_id === params[0] &&
          e.active_provider === 'manual' &&
          e.metadata_status === 'Available'
      );
      return { rows: (row ? [row] : []) as unknown as T[], rowCount: row ? 1 : 0 };
    }
    if (clean.includes('FROM entity_metadata') && clean.includes('WHERE entity_type = $1')) {
      this.assertTableExists(state, 'entity_metadata');
      // Returns ALL provider rows for the entity (priority/status protection needs the full set).
      const rows = state.entityMetadata
        .filter((e) => e.entity_type === params[0] && e.entity_id === params[1])
        .sort((a, b) => b.priority_score - a.priority_score);
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.includes('INSERT INTO entity_metadata')) {
      this.assertTableExists(state, 'entity_metadata');
      const [id, entityType, entityId, activeProvider, priorityScore, attrJson, metadataStatus] =
        params as [
          string,
          EntityMetadataRow['entity_type'],
          string,
          string,
          number,
          string,
          EntityMetadataRow['metadata_status']
        ];
      const attrs = JSON.parse(attrJson) as Record<string, unknown>;
      const existing = state.entityMetadata.find(
        (e) =>
          e.entity_type === entityType &&
          e.entity_id === entityId &&
          e.active_provider === activeProvider
      );
      if (existing) {
        existing.attributes = { ...existing.attributes, ...attrs };
        existing.priority_score = priorityScore;
        existing.metadata_status = metadataStatus;
        existing.version += 1;
        existing.updated_at = new Date().toISOString();
      } else {
        state.entityMetadata.push({
          id,
          entity_type: entityType,
          entity_id: entityId,
          active_provider: activeProvider,
          priority_score: priorityScore,
          attributes: attrs,
          metadata_status: metadataStatus,
          version: 1,
          updated_at: new Date().toISOString(),
        });
      }
      return { rows: [] as T[], rowCount: 1 };
    }
    if (clean.includes('INSERT INTO metadata_refresh_logs')) {
      this.assertTableExists(state, 'metadata_refresh_logs');
      const [id, entityType, entityId, provider, externalId, outcome, detailsJson] = params as [
        string,
        string,
        string,
        string,
        string | null,
        MetadataRefreshLogRow['outcome'],
        string
      ];
      state.metadataRefreshLogs.push({
        id,
        entity_type: entityType,
        entity_id: entityId,
        provider,
        external_id: externalId,
        outcome,
        details: JSON.parse(detailsJson),
        refreshed_at: new Date().toISOString(),
      });
      return { rows: [] as T[], rowCount: 1 };
    }

    // Sync checkpoints
    if (clean.includes('FROM sync_checkpoints WHERE provider = $1')) {
      this.assertTableExists(state, 'sync_checkpoints');
      const row = state.syncCheckpoints.find(
        (c) => c.provider === params[0] && c.account_key === params[1]
      );
      return { rows: row ? ([row] as unknown as T[]) : [], rowCount: row ? 1 : 0 };
    }
    if (clean.includes('SELECT * FROM sync_checkpoints ORDER BY updated_at DESC')) {
      this.assertTableExists(state, 'sync_checkpoints');
      return { rows: state.syncCheckpoints as unknown as T[], rowCount: state.syncCheckpoints.length };
    }
    if (clean.includes('INSERT INTO sync_checkpoints')) {
      this.assertTableExists(state, 'sync_checkpoints');
      const [id, provider, accountKey, newestTs, oldestTs, historyExhausted, cursorJson] = params as [
        string,
        string,
        string,
        number | null,
        number | null,
        boolean,
        string
      ];
      const existing = state.syncCheckpoints.find(
        (c) => c.provider === provider && c.account_key === accountKey
      );
      const now = new Date().toISOString();
      if (existing) {
        if (newestTs !== null) {
          existing.newest_ts =
            existing.newest_ts === null ? newestTs : Math.max(existing.newest_ts, newestTs);
        }
        if (oldestTs !== null) {
          existing.oldest_ts =
            existing.oldest_ts === null ? oldestTs : Math.min(existing.oldest_ts, oldestTs);
        }
        existing.history_exhausted = existing.history_exhausted || historyExhausted;
        existing.cursor_metadata = {
          ...existing.cursor_metadata,
          ...(JSON.parse(cursorJson) as Record<string, unknown>),
        };
        existing.updated_at = now;
        return { rows: [existing] as unknown as T[], rowCount: 1 };
      }
      const row: SyncCheckpointRow = {
        id,
        provider,
        account_key: accountKey,
        newest_ts: newestTs,
        oldest_ts: oldestTs,
        history_exhausted: historyExhausted,
        cursor_metadata: JSON.parse(cursorJson),
        updated_at: now,
      };
      state.syncCheckpoints.push(row);
      return { rows: [row] as unknown as T[], rowCount: 1 };
    }

    // Sync jobs
    if (clean.includes('INSERT INTO sync_jobs')) {
      this.assertTableExists(state, 'sync_jobs');
      const now = new Date().toISOString();
      if (params.length >= 11) {
        const [id, jobType, status, progress, proc, ins, dup, errCount, msg, startedAt, completedAt] =
          params as [
            string,
            SyncJobRow['job_type'],
            SyncJobRow['status'],
            number,
            number,
            number,
            number,
            number,
            string,
            string,
            string | null
          ];
        const row: SyncJobRow = {
          id,
          job_type: jobType,
          status,
          progress,
          processed_count: proc,
          inserted_count: ins,
          duplicate_count: dup,
          error_count: errCount,
          message: msg,
          worker_id: null,
          locked_at: null,
          lease_expires_at: null,
          last_error: null,
          started_at: startedAt,
          completed_at: completedAt,
          updated_at: now,
        };
        state.syncJobs.push(row);
        return { rows: [row] as unknown as T[], rowCount: 1 };
      }
      const [id, jobType, status, msg, workerId, startedAt] = params as [
        string,
        SyncJobRow['job_type'],
        SyncJobRow['status'],
        string,
        string | null,
        string | null
      ];
      const row: SyncJobRow = {
        id,
        job_type: jobType,
        status,
        progress: 0,
        processed_count: 0,
        inserted_count: 0,
        duplicate_count: 0,
        error_count: 0,
        message: msg,
        worker_id: workerId,
        locked_at: null,
        lease_expires_at: null,
        last_error: null,
        started_at: startedAt || now,
        completed_at: null,
        updated_at: now,
      };
      state.syncJobs.push(row);
      return { rows: [row] as unknown as T[], rowCount: 1 };
    }
    if (clean.includes('FROM sync_jobs WHERE id = $1')) {
      this.assertTableExists(state, 'sync_jobs');
      const row = state.syncJobs.find((j) => j.id === params[0]);
      return { rows: row ? ([row] as unknown as T[]) : [], rowCount: row ? 1 : 0 };
    }
    if (clean.includes('SELECT * FROM sync_jobs ORDER BY started_at DESC')) {
      this.assertTableExists(state, 'sync_jobs');
      const rows = [...state.syncJobs]
        .sort((a, b) => b.started_at.localeCompare(a.started_at))
        .slice(0, Number(params[0] ?? 25));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.startsWith('UPDATE sync_jobs') && clean.includes('lease_expires_at < NOW()')) {
      this.assertTableExists(state, 'sync_jobs');
      const nowMs = Date.now();
      let count = 0;
      for (const j of state.syncJobs) {
        if (j.status === 'running' && j.lease_expires_at && new Date(j.lease_expires_at).getTime() < nowMs) {
          j.status = 'queued';
          j.worker_id = null;
          j.locked_at = null;
          j.lease_expires_at = null;
          j.updated_at = new Date().toISOString();
          count++;
        }
      }
      return { rows: [] as T[], rowCount: count };
    }
    if (clean.startsWith('UPDATE sync_jobs') && clean.includes('WHERE id = $1')) {
      this.assertTableExists(state, 'sync_jobs');
      const [id, status, progress, proc, ins, dup, errCount, msg, completedAt, lastErrJson] =
        params as [
          string,
          SyncJobRow['status'] | null,
          number | null,
          number | null,
          number | null,
          number | null,
          number | null,
          string | null,
          string | null,
          string | null
        ];
      const j = state.syncJobs.find((x) => x.id === id);
      if (!j) return { rows: [] as T[], rowCount: 0 };
      if (status) j.status = status;
      if (progress !== null) j.progress = progress;
      if (proc !== null) j.processed_count = proc;
      if (ins !== null) j.inserted_count = ins;
      if (dup !== null) j.duplicate_count = dup;
      if (errCount !== null) j.error_count = errCount;
      if (msg !== null) j.message = msg;
      if (completedAt !== null) j.completed_at = completedAt;
      if (lastErrJson !== null) j.last_error = JSON.parse(lastErrJson);
      j.updated_at = new Date().toISOString();
      return { rows: [j] as unknown as T[], rowCount: 1 };
    }

    // Enrichment jobs & attempts
    if (clean.includes('INSERT INTO enrichment_jobs')) {
      this.assertTableExists(state, 'enrichment_jobs');
      const [id, entityType, entityId, targetProvider, priority, maxAttempts, payloadJson] =
        params as [
          string,
          EnrichmentJobRow['entity_type'],
          string,
          string,
          number,
          number,
          string
        ];
      const existing = state.enrichmentJobs.find(
        (j) =>
          j.entity_type === entityType &&
          j.entity_id === entityId &&
          j.target_provider === targetProvider
      );
      const now = new Date().toISOString();
      if (existing) {
        existing.priority = Math.min(existing.priority, priority);
        existing.payload = { ...existing.payload, ...(JSON.parse(payloadJson) as Record<string, unknown>) };
        existing.updated_at = now;
        return { rows: [existing] as unknown as T[], rowCount: 1 };
      }
      const row: EnrichmentJobRow = {
        id,
        entity_type: entityType,
        entity_id: entityId,
        target_provider: targetProvider,
        status: 'queued',
        priority,
        attempts: 0,
        max_attempts: maxAttempts,
        next_run_at: now,
        claimed_by: null,
        claimed_at: null,
        lease_expires_at: null,
        last_error: null,
        payload: JSON.parse(payloadJson),
        created_at: now,
        updated_at: now,
      };
      state.enrichmentJobs.push(row);
      return { rows: [row] as unknown as T[], rowCount: 1 };
    }
    if (
      clean.includes('FROM enrichment_jobs') &&
      clean.includes('WHERE entity_id = ANY($1::uuid[])')
    ) {
      this.assertTableExists(state, 'enrichment_jobs');
      const ids = new Set((params[0] as string[]) ?? []);
      const rows = state.enrichmentJobs
        .filter((j) => ids.has(j.entity_id))
        .map((j) => ({
          entity_type: j.entity_type,
          entity_id: j.entity_id,
          target_provider: j.target_provider,
          status: j.status,
        }));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.includes('FROM enrichment_jobs') && clean.includes('FOR UPDATE SKIP LOCKED')) {
      this.assertTableExists(state, 'enrichment_jobs');
      if (this.beforeClaimHook) {
        await this.beforeClaimHook();
      }
      const [workerId, limit, leaseSeconds] = params as [string, number, number];
      const nowMs = Date.now();
      const candidates = state.enrichmentJobs
        .filter((j) => {
          if (j.attempts >= j.max_attempts) return false;
          if ((j.status === 'queued' || j.status === 'failed') && new Date(j.next_run_at).getTime() <= nowMs) {
            return true;
          }
          if (
            j.status === 'claimed' &&
            (!j.lease_expires_at || new Date(j.lease_expires_at).getTime() < nowMs)
          ) {
            return true;
          }
          return false;
        })
        .sort((a, b) => {
          if (a.attempts !== b.attempts) return a.attempts - b.attempts;
          const nt = new Date(a.next_run_at).getTime() - new Date(b.next_run_at).getTime();
          if (nt !== 0) return nt;
          return a.priority - b.priority;
        })
        .slice(0, limit);

      const claimed: EnrichmentJobRow[] = [];
      for (const c of candidates) {
        c.status = 'claimed';
        c.claimed_by = workerId;
        c.claimed_at = new Date(nowMs).toISOString();
        c.lease_expires_at = new Date(nowMs + leaseSeconds * 1000).toISOString();
        c.updated_at = new Date(nowMs).toISOString();
        claimed.push(c);
      }
      return { rows: claimed as unknown as T[], rowCount: claimed.length };
    }
    if (clean.includes('INSERT INTO enrichment_attempts')) {
      this.assertTableExists(state, 'enrichment_attempts');
      const [id, jobId, attemptNumber, workerId, payloadJson] = params as [
        string,
        string,
        number,
        string,
        string | null
      ];
      const isSucceeded = clean.includes(`'succeeded'`);
      const isUnavailable = clean.includes(`'unavailable'`);
      const attemptStatus = isSucceeded ? 'succeeded' : isUnavailable ? 'unavailable' : 'failed';
      const now = new Date().toISOString();
      state.enrichmentAttempts.push({
        id,
        enrichment_job_id: jobId,
        attempt_number: attemptNumber,
        worker_id: workerId,
        status: attemptStatus,
        provider_response: (isSucceeded || isUnavailable) && payloadJson ? JSON.parse(payloadJson) : null,
        error_details: !isSucceeded && !isUnavailable && payloadJson ? JSON.parse(payloadJson) : null,
        started_at: now,
        finished_at: now,
      });
      return { rows: [] as T[], rowCount: 1 };
    }
    if (
      clean.startsWith('UPDATE enrichment_jobs') &&
      clean.includes('SET lease_expires_at = NOW() + make_interval(secs => $3)')
    ) {
      // Lease renewal: only while the caller owns an active (unexpired) claim.
      const [jobId, workerId, leaseSeconds] = params as [string, string, number];
      const j = state.enrichmentJobs.find((x) => x.id === jobId);
      const nowMs = Date.now();
      if (
        !j ||
        j.status !== 'claimed' ||
        j.claimed_by !== workerId ||
        !j.lease_expires_at ||
        new Date(j.lease_expires_at).getTime() <= nowMs
      ) {
        return { rows: [] as T[], rowCount: 0 };
      }
      j.lease_expires_at = new Date(nowMs + leaseSeconds * 1000).toISOString();
      j.updated_at = new Date(nowMs).toISOString();
      return { rows: [{ id: j.id }] as unknown as T[], rowCount: 1 };
    }
    if (clean.startsWith('UPDATE enrichment_jobs') && clean.includes(`status = 'completed'`)) {
      const j = state.enrichmentJobs.find((x) => x.id === params[0]);
      if (clean.includes('AND claimed_by = $2')) {
        const [, workerId, attemptNumber] = params as [string, string, number];
        if (
          !j ||
          j.status !== 'claimed' ||
          j.claimed_by !== workerId ||
          !j.lease_expires_at ||
          new Date(j.lease_expires_at).getTime() <= Date.now()
        ) {
          return { rows: [] as T[], rowCount: 0 };
        }
        j.status = 'completed';
        j.attempts = attemptNumber;
        j.claimed_by = null;
        j.lease_expires_at = null;
        j.last_error = null;
        j.updated_at = new Date().toISOString();
        return { rows: [{ id: j.id }] as unknown as T[], rowCount: 1 };
      }
      const [, attempts] = params as [string, number];
      if (j) {
        j.status = 'completed';
        j.attempts = attempts;
        j.claimed_by = null;
        j.lease_expires_at = null;
        j.last_error = null;
        j.updated_at = new Date().toISOString();
      }
      return { rows: [] as T[], rowCount: j ? 1 : 0 };
    }
    if (
      clean.startsWith('UPDATE enrichment_jobs') &&
      clean.includes("status IN ('dead_letter', 'failed', 'completed')")
    ) {
      const j = state.enrichmentJobs.find((x) => x.id === params[0]);
      if (!j || !['dead_letter', 'failed', 'completed'].includes(j.status)) {
        return { rows: [] as T[], rowCount: 0 };
      }
      j.status = 'queued';
      j.attempts = 0;
      j.next_run_at = new Date().toISOString();
      j.claimed_by = null;
      j.claimed_at = null;
      j.lease_expires_at = null;
      j.last_error = null;
      j.updated_at = new Date().toISOString();
      return { rows: [j] as unknown as T[], rowCount: 1 };
    }
    if (
      clean.startsWith('UPDATE enrichment_jobs') &&
      clean.includes(`status = 'dead_letter'`) &&
      clean.includes('WHERE id IN')
    ) {
      const [limit, entityType, targetProvider] = params as [number, string | null, string | null];
      const candidates = state.enrichmentJobs
        .filter(
          (j) =>
            j.status === 'dead_letter' &&
            (entityType === null || j.entity_type === entityType) &&
            (targetProvider === null || j.target_provider === targetProvider)
        )
        .sort((a, b) => String(a.updated_at).localeCompare(String(b.updated_at)))
        .slice(0, limit);
      const now = new Date().toISOString();
      for (const j of candidates) {
        j.status = 'queued';
        j.attempts = 0;
        j.next_run_at = now;
        j.claimed_by = null;
        j.claimed_at = null;
        j.lease_expires_at = null;
        j.last_error = null;
        j.updated_at = now;
      }
      return {
        rows: candidates.map((j) => ({ id: j.id })) as unknown as T[],
        rowCount: candidates.length,
      };
    }
    if (clean.startsWith('UPDATE enrichment_jobs') && clean.includes('next_run_at')) {
      const j = state.enrichmentJobs.find((x) => x.id === params[0]);
      const hasOwnerGuard = clean.includes('AND claimed_by = $6');
      const [jobId, status, attempts, backoffSeconds, errorJson, workerId] = params as [
        string,
        EnrichmentJobRow['status'],
        number,
        number,
        string,
        string | undefined
      ];
      if (
        hasOwnerGuard &&
        (!j ||
          j.status !== 'claimed' ||
          j.claimed_by !== workerId ||
          !j.lease_expires_at ||
          new Date(j.lease_expires_at).getTime() <= Date.now())
      ) {
        return { rows: [] as T[], rowCount: 0 };
      }
      if (j) {
        j.status = status;
        j.attempts = attempts;
        j.next_run_at = new Date(Date.now() + backoffSeconds * 1000).toISOString();
        j.claimed_by = null;
        j.claimed_at = null;
        j.lease_expires_at = null;
        j.last_error = JSON.parse(errorJson);
        j.updated_at = new Date().toISOString();
      }
      return {
        rows: (hasOwnerGuard ? (j ? [{ id: jobId }] : []) : []) as unknown as T[],
        rowCount: j ? 1 : 0,
      };
    }

    // App settings
    if (clean.includes('FROM app_settings')) {
      this.assertTableExists(state, 'app_settings');
      if (clean === 'SELECT COUNT(*) AS c FROM app_settings;') {
        return { rows: [{ c: state.appSettings.length }] as unknown as T[], rowCount: 1 };
      }
      if (clean.includes('null_cnt') && clean.includes('has_app_prefs')) {
        const null_cnt = state.appSettings.filter((s) => !s.key || !String(s.key).trim()).length;
        const has_app_prefs = state.appSettings.filter((s) => s.key === 'app_preferences').length;
        return { rows: [{ null_cnt, has_app_prefs }] as unknown as T[], rowCount: 1 };
      }
      if (clean.includes('GROUP BY key') && clean.includes('HAVING COUNT(*) > 1')) {
        const counts = new Map<string, number>();
        for (const s of state.appSettings) {
          if (s.key && String(s.key).trim()) counts.set(s.key, (counts.get(s.key) ?? 0) + 1);
        }
        const c = [...counts.values()].filter((v) => v > 1).length;
        return { rows: [{ c }] as unknown as T[], rowCount: 1 };
      }
      const row = state.appSettings.find((s) => s.key === 'app_preferences');
      return { rows: row ? ([row] as unknown as T[]) : [], rowCount: row ? 1 : 0 };
    }
    if (clean.startsWith('UPDATE app_settings') && clean.includes(`WHERE key = 'app_preferences'`)) {
      this.assertTableExists(state, 'app_settings');
      const val = JSON.parse(String(params[0]));
      const idx = state.appSettings.findIndex((s) => s.key === 'app_preferences');
      if (idx >= 0) {
        state.appSettings[idx] = {
          key: 'app_preferences',
          value: val,
          updated_at: new Date().toISOString(),
        };
        return { rows: [] as T[], rowCount: 1 };
      }
      return { rows: [] as T[], rowCount: 0 };
    }
    if (clean.includes('INSERT INTO app_settings')) {
      this.assertTableExists(state, 'app_settings');
      const val = JSON.parse(String(params[0]));
      const idx = state.appSettings.findIndex((s) => s.key === 'app_preferences');
      const row: AppSettingRow = {
        key: 'app_preferences',
        value: val,
        updated_at: new Date().toISOString(),
      };
      if (idx >= 0) state.appSettings[idx] = row;
      else state.appSettings.push(row);
      return { rows: [] as T[], rowCount: 1 };
    }

    // Workspaces & revisions
    if (clean === 'SELECT COUNT(*) AS c FROM workspaces;') {
      this.assertTableExists(state, 'workspaces');
      return { rows: [{ c: state.workspaces.length }] as unknown as T[], rowCount: 1 };
    }
    if (
      clean.startsWith('SELECT id') &&
      clean.includes(' FROM workspaces')
    ) {
      this.assertTableExists(state, 'workspaces');
      const filtered = clean.includes('WHERE canvas IS NULL OR blocks IS NULL')
        ? state.workspaces.filter((w) => !w.canvas || !w.blocks)
        : clean.includes('WHERE canvas IS NULL')
        ? state.workspaces.filter((w) => !w.canvas)
        : state.workspaces;
      return { rows: filtered as unknown as T[], rowCount: filtered.length };
    }
    if (clean.startsWith('SELECT * FROM workspaces WHERE deleted_at IS NULL')) {
      this.assertTableExists(state, 'workspaces');
      const rows = [...state.workspaces]
        .filter((w) => w.deleted_at === null)
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.includes('SELECT version FROM workspaces WHERE id = $1')) {
      this.assertTableExists(state, 'workspaces');
      const ws = state.workspaces.find((w) => w.id === params[0] && w.deleted_at === null);
      return { rows: ws ? ([{ version: ws.version }] as unknown as T[]) : [], rowCount: ws ? 1 : 0 };
    }
    if (clean.includes('FROM workspaces WHERE id = $1')) {
      this.assertTableExists(state, 'workspaces');
      const ws = state.workspaces.find((w) => w.id === params[0] && w.deleted_at === null);
      return { rows: ws ? ([ws] as unknown as T[]) : [], rowCount: ws ? 1 : 0 };
    }
    if (clean.includes('INSERT INTO workspaces')) {
      this.assertTableExists(state, 'workspaces');
      const [id, name, version, canvasJson, blocksJson, createdAt, updatedAt] = params as [
        string,
        string,
        number,
        string,
        string,
        string | null,
        string | null
      ];
      const now = new Date().toISOString();
      const row: WorkspaceRow = {
        id,
        name,
        version,
        canvas: JSON.parse(canvasJson),
        blocks: JSON.parse(blocksJson),
        created_at: createdAt ?? now,
        updated_at: updatedAt ?? now,
        deleted_at: null,
      };
      state.workspaces.push(row);
      return { rows: [row] as unknown as T[], rowCount: 1 };
    }
    if (clean.startsWith('UPDATE workspaces') && clean.includes('AND version = $2')) {
      this.assertTableExists(state, 'workspaces');
      const [id, expectedVersion, name, canvasJson, blocksJson] = params as [
        string,
        number,
        string,
        string,
        string
      ];
      const ws = state.workspaces.find(
        (w) => w.id === id && w.version === expectedVersion && w.deleted_at === null
      );
      if (!ws) return { rows: [] as T[], rowCount: 0 };
      ws.name = name;
      ws.version += 1;
      ws.canvas = JSON.parse(canvasJson);
      ws.blocks = JSON.parse(blocksJson);
      ws.updated_at = new Date().toISOString();
      return { rows: [ws] as unknown as T[], rowCount: 1 };
    }
    if (clean.startsWith('UPDATE workspaces') && clean.includes('SET deleted_at = NOW()')) {
      this.assertTableExists(state, 'workspaces');
      const ws = state.workspaces.find((w) => w.id === params[0] && w.deleted_at === null);
      if (!ws) return { rows: [] as T[], rowCount: 0 };
      ws.deleted_at = new Date().toISOString();
      ws.updated_at = ws.deleted_at;
      return { rows: [] as T[], rowCount: 1 };
    }
    if (clean.includes('INSERT INTO workspace_revisions')) {
      this.assertTableExists(state, 'workspace_revisions');
      const [id, workspaceId, version, name, canvasJson, blocksJson] = params as [
        string,
        string,
        number,
        string,
        string,
        string
      ];
      const exists = state.workspaceRevisions.some(
        (r) => r.workspace_id === workspaceId && r.version === version
      );
      if (!exists) {
        state.workspaceRevisions.push({
          id,
          workspace_id: workspaceId,
          version,
          name,
          canvas: JSON.parse(canvasJson),
          blocks: JSON.parse(blocksJson),
          created_at: new Date().toISOString(),
        });
      }
      return { rows: [] as T[], rowCount: exists ? 0 : 1 };
    }
    if (clean.includes('FROM workspace_revisions WHERE workspace_id = $1')) {
      this.assertTableExists(state, 'workspace_revisions');
      const rows = state.workspaceRevisions
        .filter((r) => r.workspace_id === params[0])
        .sort((a, b) => b.version - a.version);
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }

    // Booklets & revisions
    if (clean.includes('INSERT INTO booklets')) {
      this.assertTableExists(state, 'booklets');
      const [id, reportType, year, week, month, tz, docJson] = params as [
        string,
        BookletRow['report_type'],
        number,
        number,
        number,
        string,
        string
      ];
      const now = new Date().toISOString();
      const existing = state.booklets.find(
        (b) =>
          b.report_type === reportType &&
          b.year === year &&
          b.week === week &&
          b.month === month &&
          b.timezone === tz
      );
      if (existing) {
        existing.latest_version += 1;
        existing.document = JSON.parse(docJson);
        existing.updated_at = now;
        return { rows: [existing] as unknown as T[], rowCount: 1 };
      }
      const row: BookletRow = {
        id,
        report_type: reportType,
        year,
        week,
        month,
        timezone: tz,
        latest_version: 1,
        document: JSON.parse(docJson),
        created_at: now,
        updated_at: now,
      };
      state.booklets.push(row);
      return { rows: [row] as unknown as T[], rowCount: 1 };
    }
    if (clean.includes('INSERT INTO booklet_revisions')) {
      this.assertTableExists(state, 'booklet_revisions');
      const [id, bookletId, version, docJson, generatedAt] = params as [
        string,
        string,
        number,
        string,
        string
      ];
      state.bookletRevisions.push({
        id,
        booklet_id: bookletId,
        version,
        document: JSON.parse(docJson),
        generated_at_utc: generatedAt,
        created_at: new Date().toISOString(),
      });
      return { rows: [] as T[], rowCount: 1 };
    }
    if (clean.includes('SELECT * FROM booklets')) {
      this.assertTableExists(state, 'booklets');
      return { rows: state.booklets as unknown as T[], rowCount: state.booklets.length };
    }

    // Storage Objects & Media Links (Cloudflare R2 metadata only)
    if (clean.includes('INSERT INTO storage_objects')) {
      this.assertTableExists(state, 'storage_objects');
      const [id, bucket, objectKey, contentType, fileSize, checksum, assetRole, metaJson] =
        params as [string, string, string, string, number, string, string, string];
      const existing = state.storageObjects.find(
        (s) => s.provider === 'cloudflare_r2' && s.bucket === bucket && s.object_key === objectKey
      );
      if (existing) {
        existing.content_type = contentType;
        existing.file_size = fileSize;
        existing.checksum_sha256 = checksum;
        existing.metadata = { ...existing.metadata, ...(JSON.parse(metaJson) as Record<string, unknown>) };
        return { rows: [existing] as unknown as T[], rowCount: 1 };
      }
      const row: StorageObjectRow = {
        id,
        provider: 'cloudflare_r2',
        bucket,
        object_key: objectKey,
        content_type: contentType,
        file_size: fileSize,
        checksum_sha256: checksum,
        asset_role: assetRole,
        metadata: JSON.parse(metaJson),
        is_deleted_soft: false,
        created_at: new Date().toISOString(),
      };
      state.storageObjects.push(row);
      return { rows: [row] as unknown as T[], rowCount: 1 };
    }
    if (clean.includes('INSERT INTO media_asset_links')) {
      this.assertTableExists(state, 'media_asset_links');
      const [id, storageObjectId, entityType, entityId, assetRole, isPrimary] = params as [
        string,
        string,
        MediaAssetLinkRow['entity_type'],
        string,
        string,
        boolean
      ];
      const row: MediaAssetLinkRow = {
        id,
        storage_object_id: storageObjectId,
        entity_type: entityType,
        entity_id: entityId,
        asset_role: assetRole,
        is_primary: isPrimary,
        created_at: new Date().toISOString(),
      };
      state.mediaAssetLinks.push(row);
      return { rows: [row] as unknown as T[], rowCount: 1 };
    }
    if (
      (clean.includes('FROM media_asset_links') && clean.includes('JOIN storage_objects')) ||
      (clean.includes('FROM storage_objects') && clean.includes('JOIN media_asset_links'))
    ) {
      const [entityType, entityId] = params as [string, string];
      const links = state.mediaAssetLinks.filter(
        (l) => l.entity_type === entityType && l.entity_id === entityId
      );
      const rows = links
        .map((l) => {
          const s = state.storageObjects.find((obj) => obj.id === l.storage_object_id && !obj.is_deleted_soft);
          return s ? { ...s, link_role: l.asset_role, is_primary: l.is_primary } : null;
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }
    if (clean.startsWith('DELETE FROM media_asset_links')) {
      this.assertTableExists(state, 'media_asset_links');
      const [entityType, entityId, storageObjectId] = params as [string, string, string];
      const before = state.mediaAssetLinks.length;
      state.mediaAssetLinks = state.mediaAssetLinks.filter(
        (l) =>
          !(
            l.entity_type === entityType &&
            l.entity_id === entityId &&
            l.storage_object_id === storageObjectId
          )
      );
      return { rows: [] as T[], rowCount: before - state.mediaAssetLinks.length };
    }

    // Legacy migration audit tables
    if (clean.includes('INSERT INTO legacy_migration_runs')) {
      this.assertTableExists(state, 'legacy_migration_runs');
      const [id, sourceKey, startedAt] = params as [string, string, string];
      state.legacyMigrationRuns.push({
        id,
        source_key: sourceKey,
        status: 'running',
        report: {},
        errors: [],
        started_at: startedAt,
        completed_at: null,
      });
      return { rows: [] as T[], rowCount: 1 };
    }
    if (clean.includes('UPDATE legacy_migration_runs')) {
      this.assertTableExists(state, 'legacy_migration_runs');
      const [id, status, reportJson, errorsJson, completedAt] = params as [
        string,
        string,
        string,
        string,
        string
      ];
      const run = state.legacyMigrationRuns.find((r) => r.id === id);
      if (run) {
        run.status = status;
        run.report = JSON.parse(reportJson);
        run.errors = JSON.parse(errorsJson);
        run.completed_at = completedAt;
      }
      return { rows: [] as T[], rowCount: run ? 1 : 0 };
    }
    if (clean.includes('INSERT INTO legacy_migration_dead_letter')) {
      this.assertTableExists(state, 'legacy_migration_dead_letter');
      const [id, runId, domain, legacyId, reason, payloadJson] = params as [
        string,
        string,
        string,
        string,
        string,
        string
      ];
      state.legacyMigrationDeadLetter.push({
        id,
        run_id: runId,
        domain,
        legacy_id: legacyId,
        reason,
        payload: JSON.parse(payloadJson),
        created_at: new Date().toISOString(),
      });
      return { rows: [] as T[], rowCount: 1 };
    }

    // Reconciliation aggregate queries
    if (clean.includes('AS raw_count') && clean.includes('AS booklet_count')) {
      return {
        rows: [
          {
            raw_count: state.rawScrobbles.length,
            norm_count: state.normalizedScrobbles.length,
            artist_count: state.artists.length,
            album_count: state.albums.length,
            track_count: state.tracks.length,
            ext_count: state.externalEntityIds.length,
            cp_count: state.syncCheckpoints.length,
            job_count: state.syncJobs.length,
            ws_count: state.workspaces.filter((w) => w.deleted_at === null).length,
            booklet_count: state.booklets.length,
          },
        ] as unknown as T[],
        rowCount: 1,
      };
    }
    if (clean.includes('AS norm_missing_raw')) {
      const rawSet = new Set(state.rawScrobbles.map((r) => r.id));
      const artistSet = new Set(state.artists.map((a) => a.id));
      const trackSet = new Set(state.tracks.map((t) => t.id));
      return {
        rows: [
          {
            norm_missing_raw: state.normalizedScrobbles.filter((n) => !rawSet.has(n.raw_scrobble_id)).length,
            norm_missing_artist: state.normalizedScrobbles.filter(
              (n) => n.artist_id !== null && !artistSet.has(n.artist_id)
            ).length,
            norm_missing_track: state.normalizedScrobbles.filter(
              (n) => n.track_id !== null && !trackSet.has(n.track_id)
            ).length,
            album_missing_artist: state.albums.filter(
              (al) => al.artist_id !== null && !artistSet.has(al.artist_id)
            ).length,
            track_missing_artist: state.tracks.filter(
              (t) => t.artist_id !== null && !artistSet.has(t.artist_id)
            ).length,
          },
        ] as unknown as T[],
        rowCount: 1,
      };
    }
    if (clean.includes('AS total_norm') && clean.includes('AS prov_count')) {
      return {
        rows: [
          {
            total_norm: state.normalizedScrobbles.length,
            with_genre: state.normalizedScrobbles.filter((n) => n.main_genre_name !== null).length,
            with_area: state.normalizedScrobbles.filter((n) => n.area_name !== null).length,
            with_year: state.normalizedScrobbles.filter((n) => n.release_year !== null).length,
            prov_count: state.metadataProvenance.length,
          },
        ] as unknown as T[],
        rowCount: 1,
      };
    }
    if (clean.includes('AS raw_count') && clean.includes('AS norm_count') && !clean.includes('artist_count')) {
      return {
        rows: [
          {
            raw_count: state.rawScrobbles.length,
            norm_count: state.normalizedScrobbles.length,
          },
        ] as unknown as T[],
        rowCount: 1,
      };
    }

    const genericBlankOrNullCountMatch =
      /^SELECT COUNT\(\*\) AS c FROM ([a-z0-9_]+) WHERE (?:([a-z0-9_]+) IS NULL OR )?BTRIM\(([a-z0-9_]+)\) = '';$/i.exec(clean);
    if (genericBlankOrNullCountMatch) {
      const [, tbl, nullCol, trimCol] = genericBlankOrNullCountMatch;
      this.assertTableExists(state, tbl);
      const getTableRows = (t: string): Array<Record<string, unknown>> => {
        if (t === 'normalized_scrobbles') return state.normalizedScrobbles;
        if (t === 'raw_scrobbles') return state.rawScrobbles;
        if (t === 'app_settings') return state.appSettings;
        if (t === 'sync_checkpoints') return state.syncCheckpoints;
        if (t === 'sync_jobs') return state.syncJobs;
        if (t === 'workspaces') return state.workspaces;
        if (t === 'booklets') return state.booklets;
        return [];
      };
      const rows = getTableRows(tbl);
      const includeNull = Boolean(nullCol);
      const c = rows.filter((r) => {
        const val = r[trimCol];
        if (val === null || val === undefined) return includeNull;
        return String(val).trim() === '';
      }).length;
      return { rows: [{ c }] as unknown as T[], rowCount: 1 };
    }

    const genericNullCountMatch = /^SELECT COUNT\(\*\) AS c FROM ([a-z0-9_]+) WHERE ([a-z0-9_]+) IS NULL;$/i.exec(clean);
    if (genericNullCountMatch) {
      const [, tbl, colName] = genericNullCountMatch;
      this.assertTableExists(state, tbl);
      const getTableRows = (t: string): Array<Record<string, unknown>> => {
        if (t === 'normalized_scrobbles') return state.normalizedScrobbles;
        if (t === 'raw_scrobbles') return state.rawScrobbles;
        if (t === 'app_settings') return state.appSettings;
        if (t === 'sync_checkpoints') return state.syncCheckpoints;
        if (t === 'sync_jobs') return state.syncJobs;
        if (t === 'workspaces') return state.workspaces;
        if (t === 'booklets') return state.booklets;
        return [];
      };
      const rows = getTableRows(tbl);
      const c = rows.filter((r) => r[colName] === null || r[colName] === undefined).length;
      return { rows: [{ c }] as unknown as T[], rowCount: 1 };
    }

    const genericBackfillMatch = /^UPDATE ([a-z_]+) SET ([a-z_]+) = (.+) WHERE ([a-z_]+) IS NULL;$/i.exec(clean);
    if (genericBackfillMatch) {
      const [, tbl, colName, expr] = genericBackfillMatch;
      this.assertTableExists(state, tbl);
      const getTableRows = (t: string): Array<Record<string, unknown>> => {
        if (t === 'normalized_scrobbles') return state.normalizedScrobbles;
        if (t === 'raw_scrobbles') return state.rawScrobbles;
        if (t === 'app_settings') return state.appSettings;
        if (t === 'sync_checkpoints') return state.syncCheckpoints;
        if (t === 'sync_jobs') return state.syncJobs;
        if (t === 'workspaces') return state.workspaces;
        if (t === 'booklets') return state.booklets;
        return [];
      };
      let defVal: unknown = null;
      if (expr.includes('NOW()')) defVal = new Date().toISOString();
      else if (expr.includes("'[]'::jsonb")) defVal = [];
      else if (expr.includes("'{}'::jsonb")) defVal = {};
      else if (/^'.*'$/.test(expr.trim())) defVal = expr.trim().slice(1, -1);
      else if (/^-?\d+$/.test(expr.trim())) defVal = Number(expr.trim());
      for (const r of getTableRows(tbl)) {
        if (r[colName] === null || r[colName] === undefined) {
          r[colName] = defVal;
        }
      }
      return { rows: [] as T[], rowCount: 0 };
    }

    throw new Error(`TestPostgresAdapter: Unhandled SQL statement: ${clean.slice(0, 140)}`);
  }
}

void cloneState;
