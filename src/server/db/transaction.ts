import { v4 as uuidv4 } from 'uuid';
import type { DatabaseConnection } from './connection.ts';
import type { DbQueryResult, DbQueryResultRow, DbQueryable, DbTransaction } from './types.ts';

/**
 * Coordinates atomic PostgreSQL transactions and nested savepoints so
 * repositories and persistence services never invoke raw BEGIN/COMMIT directly.
 */
export class TransactionManager {
  constructor(private readonly db: DatabaseConnection) {}

  public async runInTransaction<T>(
    fn: (tx: DbTransaction) => Promise<T>,
    parentTx?: DbTransaction
  ): Promise<T> {
    if (!parentTx) {
      return this.db.withTransaction(fn);
    }

    const spName = `sp_${uuidv4().replace(/-/g, '').slice(0, 16)}`;
    const nestedTx: DbTransaction = {
      transactionId: parentTx.transactionId,
      query: <R extends DbQueryResultRow = DbQueryResultRow>(
        sql: string,
        params?: readonly unknown[]
      ): Promise<DbQueryResult<R>> => parentTx.query<R>(sql, params),
    };

    await parentTx.query(`SAVEPOINT ${spName}`);
    try {
      const out = await fn(nestedTx);
      await parentTx.query(`RELEASE SAVEPOINT ${spName}`);
      return out;
    } catch (err) {
      await parentTx.query(`ROLLBACK TO SAVEPOINT ${spName}`);
      throw err;
    }
  }

  public async withTransaction<T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> {
    return this.runInTransaction(fn);
  }

  public async withSavepoint<T>(
    db: DbQueryable,
    label: string,
    fn: () => Promise<T>
  ): Promise<T> {
    const sp = label.replace(/[^a-zA-Z0-9_]/g, '_');
    await db.query(`SAVEPOINT ${sp}`);
    try {
      const res = await fn();
      await db.query(`RELEASE SAVEPOINT ${sp}`);
      return res;
    } catch (err) {
      await db.query(`ROLLBACK TO SAVEPOINT ${sp}`);
      throw err;
    }
  }
}
