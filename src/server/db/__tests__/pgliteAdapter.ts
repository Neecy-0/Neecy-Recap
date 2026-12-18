import { PGlite } from '@electric-sql/pglite';
import type { ConnectionTransportAdapter, PooledClient } from '../connection.ts';
import type { DbQueryResult, DbQueryResultRow } from '../types.ts';

/**
 * Genuine compiled PostgreSQL transport adapter backed by @electric-sql/pglite.
 * Executes real PostgreSQL parsing, information_schema introspection, pg_indexes,
 * ALTER TABLE / NOT NULL / FK / CHECK constraints, PL/pgSQL triggers, and
 * ACID transactions + SAVEPOINT rollbacks without needing an external pg binary.
 */
export class PglitePostgresAdapter implements ConnectionTransportAdapter {
  public readonly transportKind = 'custom_adapter' as const;
  private readonly pg: PGlite;
  private txTail: Promise<void> = Promise.resolve();

  constructor(dataDir?: string) {
    this.pg = dataDir ? new PGlite(dataDir) : new PGlite();
  }

  public async ping(): Promise<boolean> {
    await this.pg.waitReady;
    await this.pg.query('SELECT 1 AS ok');
    return true;
  }

  public async close(): Promise<void> {
    await this.pg.close();
  }

  public async query<T extends DbQueryResultRow = DbQueryResultRow>(
    sql: string,
    params?: readonly unknown[]
  ): Promise<DbQueryResult<T>> {
    await this.pg.waitReady;
    const res = await this.pg.query<T>(sql, params ? [...params] : undefined);
    return {
      rows: res.rows,
      rowCount: res.affectedRows ?? res.rows.length,
    };
  }

  public async exec(sql: string): Promise<void> {
    await this.pg.waitReady;
    await this.pg.exec(sql);
  }

  public async connectClient(): Promise<PooledClient> {
    await this.pg.waitReady;
    let releaseLock!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const prev = this.txTail;
    this.txTail = prev.then(() => gate);
    await prev;

    let released = false;
    return {
      query: async <T extends DbQueryResultRow = DbQueryResultRow>(
        sql: string,
        params?: readonly unknown[]
      ): Promise<DbQueryResult<T>> => {
        const res = await this.pg.query<T>(sql, params ? [...params] : undefined);
        return {
          rows: res.rows,
          rowCount: res.affectedRows ?? res.rows.length,
        };
      },
      release: () => {
        if (!released) {
          released = true;
          releaseLock();
        }
      },
    };
  }
}
