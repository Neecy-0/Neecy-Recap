import { AsyncLocalStorage } from 'node:async_hooks';
import { v4 as uuidv4 } from 'uuid';
import pg from 'pg';
import { isCloudflareWorkersRuntime } from './runtime.ts';
import { getInvocationScope, spendSubrequests } from '../platform/subrequestBudget.ts';
import type {
  DbConnectionConfig,
  DbQueryResult,
  DbQueryResultRow,
  DbQueryable,
  DbTransaction,
  DbTransportKind,
} from './types.ts';

const { Pool } = pg;

export function resolveDatabaseUrlFromEnv(): string | undefined {
  const raw =
    process.env.DATABASE_URL ||
    process.env.NEON_DATABASE_URL ||
    process.env.SECRET_DATABASE_URL;
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
}

export function sanitizeDatabaseErrorMessage(message: string): string {
  return message
    .replace(/(postgres(?:ql)?:\/\/)([^:@\s]+):([^@\s]+)@/gi, '$1***:***@')
    .replace(/password=([^\s&;]+)/gi, 'password=***');
}

export interface PooledClient extends DbQueryable {
  release(): void;
}

export interface ConnectionTransportAdapter extends DbQueryable {
  readonly transportKind: DbTransportKind;
  connectClient(): Promise<PooledClient>;
  /**
   * Optional: runs `fn` with one client that is exclusive for the duration of the call
   * (used for BEGIN ... COMMIT). Adapters without it fall back to `connectClient()`.
   */
  withExclusiveClient?<T>(fn: (client: PooledClient) => Promise<T>): Promise<T>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

/**
 * Default Node/pg pooled transport adapter.
 * Production transport strategy (e.g. Hyperdrive vs Neon HTTP/WebSocket) can swap
 * this adapter implementation without modifying repositories or domain services.
 */
export class PgPoolTransportAdapter implements ConnectionTransportAdapter {
  public readonly transportKind: DbTransportKind = 'pg_pool';
  private pool: pg.Pool;

  constructor(config: Required<Pick<DbConnectionConfig, 'connectionString'>> & DbConnectionConfig) {
    this.pool = new Pool({
      connectionString: config.connectionString,
      ssl: { rejectUnauthorized: config.sslRejectUnauthorized ?? false },
      max: config.maxPoolSize ?? 8,
      idleTimeoutMillis: config.idleTimeoutMillis ?? 30_000,
      connectionTimeoutMillis: config.connectionTimeoutMillis ?? 10_000,
    });
  }

  public async query<T extends DbQueryResultRow = DbQueryResultRow>(
    sql: string,
    params?: readonly unknown[]
  ): Promise<DbQueryResult<T>> {
    const res = await this.pool.query<T>(sql, params ? [...params] : undefined);
    return {
      rows: res.rows,
      rowCount: res.rowCount,
    };
  }

  public async connectClient(): Promise<PooledClient> {
    const client = await this.pool.connect();
    return {
      query: async <T extends DbQueryResultRow = DbQueryResultRow>(
        sql: string,
        params?: readonly unknown[]
      ): Promise<DbQueryResult<T>> => {
        const res = await client.query<T>(sql, params ? [...params] : undefined);
        return {
          rows: res.rows,
          rowCount: res.rowCount,
        };
      },
      release: () => client.release(),
    };
  }

  public async ping(): Promise<boolean> {
    await this.pool.query('SELECT 1 AS ok');
    return true;
  }

  public async close(): Promise<void> {
    await this.pool.end();
  }
}

/** Per-invocation Postgres session: one client shared by every statement of one Worker request. */
interface WorkersPgSession {
  client: pg.Client | null;
  connecting: Promise<pg.Client> | null;
  /** Resolves when no transaction currently holds this session. */
  idle: Promise<void>;
}

const SESSION_RESOURCE_KEY = 'pg:session';

/**
 * Set while code runs inside a transaction on a session. Statements issued from that code go
 * straight to the client; statements from anywhere else wait until the transaction has finished.
 */
const transactionContext = new AsyncLocalStorage<WorkersPgSession>();

/** SQLSTATE codes are five characters; anything else is a transport-level failure. */
function isSqlStateError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code);
}

/**
 * Cloudflare Workers transport.
 *
 * Workers cannot reuse sockets across requests, and every outbound connection counts against the
 * per-invocation subrequest budget (Free plan: 50). Inside a budget scope this adapter therefore
 * opens ONE `pg.Client` per invocation and reuses it for all queries and transactions; the client
 * is closed when the invocation scope closes. Outside a scope it falls back to a short-lived client
 * per operation. `pg` detects the Workers runtime and uses `pg-cloudflare` sockets.
 */
export class WorkersPgClientTransportAdapter implements ConnectionTransportAdapter {
  public readonly transportKind: DbTransportKind = 'pg_workers';
  private readonly clientConfig: pg.ClientConfig;

  constructor(
    config: Required<Pick<DbConnectionConfig, 'connectionString'>> & DbConnectionConfig
  ) {
    this.clientConfig = {
      connectionString: config.connectionString,
      ssl: { rejectUnauthorized: config.sslRejectUnauthorized ?? false },
      connectionTimeoutMillis: config.connectionTimeoutMillis ?? 10_000,
    };
  }

  private async openClient(): Promise<pg.Client> {
    spendSubrequests(1);
    const client = new pg.Client(this.clientConfig);
    await client.connect();
    return client;
  }

  private sessionFor(scope: NonNullable<ReturnType<typeof getInvocationScope>>): WorkersPgSession {
    return scope.resource<WorkersPgSession>(SESSION_RESOURCE_KEY, () => {
      const session: WorkersPgSession = {
        client: null,
        connecting: null,
        idle: Promise.resolve(),
      };
      scope.onClose(async () => {
        const client = session.client;
        session.client = null;
        await client?.end().catch(() => undefined);
      });
      return session;
    });
  }

  private async sessionClient(session: WorkersPgSession): Promise<pg.Client> {
    if (session.client) return session.client;
    if (!session.connecting) {
      session.connecting = this.openClient().then(
        (client) => {
          session.client = client;
          session.connecting = null;
          return client;
        },
        (err: unknown) => {
          session.connecting = null;
          throw err;
        }
      );
    }
    return session.connecting;
  }

  private async runOnSession<T extends DbQueryResultRow>(
    session: WorkersPgSession,
    sql: string,
    params?: readonly unknown[]
  ): Promise<DbQueryResult<T>> {
    const client = await this.sessionClient(session);
    try {
      const res = await client.query<T>(sql, params ? [...params] : undefined);
      return { rows: res.rows, rowCount: res.rowCount };
    } catch (err) {
      // A dropped socket must not stay cached for the rest of the invocation.
      if (!isSqlStateError(err) && session.client === client) {
        session.client = null;
        await client.end().catch(() => undefined);
      }
      throw err;
    }
  }

  public async query<T extends DbQueryResultRow = DbQueryResultRow>(
    sql: string,
    params?: readonly unknown[]
  ): Promise<DbQueryResult<T>> {
    const scope = getInvocationScope();
    if (!scope || scope.closed) {
      const client = await this.openClient();
      try {
        const res = await client.query<T>(sql, params ? [...params] : undefined);
        return { rows: res.rows, rowCount: res.rowCount };
      } finally {
        await client.end().catch(() => undefined);
      }
    }

    const session = this.sessionFor(scope);
    if (transactionContext.getStore() !== session) {
      await session.idle;
    }
    return this.runOnSession<T>(session, sql, params);
  }

  public async withExclusiveClient<T>(fn: (client: PooledClient) => Promise<T>): Promise<T> {
    const scope = getInvocationScope();
    if (!scope || scope.closed) {
      const client = await this.connectClient();
      try {
        return await fn(client);
      } finally {
        client.release();
      }
    }

    const session = this.sessionFor(scope);
    const previous = session.idle;
    let releaseSession: () => void = () => undefined;
    session.idle = new Promise<void>((resolve) => {
      releaseSession = resolve;
    });
    await previous;

    const client: PooledClient = {
      query: <R extends DbQueryResultRow = DbQueryResultRow>(
        sql: string,
        params?: readonly unknown[]
      ) => this.runOnSession<R>(session, sql, params),
      release: () => undefined,
    };
    try {
      return await transactionContext.run(session, () => fn(client));
    } finally {
      releaseSession();
    }
  }

  /**
   * Single-use client for callers that do not use `withExclusiveClient`. Opens a fresh connection
   * (counted against the budget) and closes it on `release()`.
   */
  public async connectClient(): Promise<PooledClient> {
    const client = await this.openClient();
    return {
      query: async <T extends DbQueryResultRow = DbQueryResultRow>(
        sql: string,
        params?: readonly unknown[]
      ): Promise<DbQueryResult<T>> => {
        const res = await client.query<T>(sql, params ? [...params] : undefined);
        return {
          rows: res.rows,
          rowCount: res.rowCount,
        };
      },
      release: () => {
        void client.end().catch(() => undefined);
      },
    };
  }

  public async ping(): Promise<boolean> {
    await this.query('SELECT 1 AS ok');
    return true;
  }

  public async close(): Promise<void> {
    // Sessions are owned by their invocation scope and closed there.
  }
}

export class DatabaseConnection implements DbQueryable {
  private adapter: ConnectionTransportAdapter | null = null;
  private connected = false;
  private lastCheckedAt: string | null = null;
  private lastWriteAt: string | null = null;
  private lastError: string | null = null;

  constructor(
    private readonly configProvider: () => DbConnectionConfig = () => ({
      connectionString: resolveDatabaseUrlFromEnv(),
    }),
    private readonly adapterFactory?: (config: DbConnectionConfig) => ConnectionTransportAdapter | null
  ) {}

  public isConfigured(): boolean {
    if (this.adapterFactory) return true;
    const cfg = this.configProvider();
    return Boolean(cfg.connectionString?.trim());
  }

  public isConnected(): boolean {
    return this.connected && this.adapter !== null;
  }

  public getTransportKind(): DbTransportKind | 'unconfigured' {
    return this.adapter?.transportKind ?? 'unconfigured';
  }

  public getDiagnostics() {
    return {
      configured: this.isConfigured(),
      connected: this.isConnected(),
      transport: this.getTransportKind(),
      lastCheckedAt: this.lastCheckedAt,
      lastWriteAt: this.lastWriteAt,
      error: this.lastError,
    };
  }

  public markWrite(): void {
    this.lastWriteAt = new Date().toISOString();
  }

  public attachCustomAdapter(adapter: ConnectionTransportAdapter): void {
    this.adapter = adapter;
    this.connected = true;
    this.lastCheckedAt = new Date().toISOString();
    this.lastError = null;
  }

  public async connect(): Promise<boolean> {
    if (this.adapter && this.connected) return true;

    const cfg = this.configProvider();
    if (this.adapterFactory) {
      const custom = this.adapterFactory(cfg);
      if (!custom) {
        this.connected = false;
        return false;
      }
      this.adapter = custom;
    } else {
      if (!cfg.connectionString?.trim()) {
        this.connected = false;
        this.lastError = null;
        return false;
      }
      this.adapter = isCloudflareWorkersRuntime()
        ? new WorkersPgClientTransportAdapter({
            ...cfg,
            connectionString: cfg.connectionString.trim(),
          })
        : new PgPoolTransportAdapter({
            ...cfg,
            connectionString: cfg.connectionString.trim(),
          });
    }

    try {
      await this.adapter.ping();
      this.connected = true;
      this.lastCheckedAt = new Date().toISOString();
      this.lastError = null;
      return true;
    } catch (err) {
      this.connected = false;
      this.lastCheckedAt = new Date().toISOString();
      this.lastError = sanitizeDatabaseErrorMessage(
        err instanceof Error ? err.message : 'Database connection check failed'
      );
      return false;
    }
  }

  public async ensureConnected(): Promise<ConnectionTransportAdapter> {
    const ok = await this.connect();
    if (!ok || !this.adapter) {
      throw new Error(this.lastError || 'PostgreSQL database connection is not configured.');
    }
    return this.adapter;
  }

  public async query<T extends DbQueryResultRow = DbQueryResultRow>(
    sql: string,
    params?: readonly unknown[]
  ): Promise<DbQueryResult<T>> {
    const adapter = await this.ensureConnected();
    return adapter.query<T>(sql, params);
  }

  public async withTransaction<T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> {
    const adapter = await this.ensureConnected();
    const run = (client: PooledClient): Promise<T> => this.runTransaction(client, fn);
    if (adapter.withExclusiveClient) {
      return adapter.withExclusiveClient(run);
    }
    const client = await adapter.connectClient();
    try {
      return await run(client);
    } finally {
      client.release();
    }
  }

  private async runTransaction<T>(
    client: PooledClient,
    fn: (tx: DbTransaction) => Promise<T>
  ): Promise<T> {
    const txId = uuidv4();
    const tx: DbTransaction = {
      transactionId: txId,
      query: <R extends DbQueryResultRow = DbQueryResultRow>(
        sql: string,
        params?: readonly unknown[]
      ) => client.query<R>(sql, params),
    };

    try {
      await client.query('BEGIN');
      const out = await fn(tx);
      await client.query('COMMIT');
      this.markWrite();
      return out;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Preserve original failure rather than masking it with rollback error
      }
      throw err;
    }
  }

  public async close(): Promise<void> {
    if (this.adapter) {
      await this.adapter.close();
      this.adapter = null;
      this.connected = false;
    }
  }
}

export const defaultDatabaseConnection = new DatabaseConnection();
