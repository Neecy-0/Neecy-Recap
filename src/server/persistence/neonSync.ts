import pkg from 'pg';
const { Pool } = pkg;

let pool: pkg.Pool | null = null;
let isConnected = false;

export async function initNeonSync() {
  const connectionString =
    process.env.DATABASE_URL ||
    process.env.NEON_DATABASE_URL ||
    process.env.SECRET_DATABASE_URL;

  if (!connectionString) {
    console.log('[NeonSync] No DATABASE_URL / Neon connection string found in environment secrets.');
    return false;
  }

  try {
    pool = new Pool({
      connectionString,
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 5000,
    });

    const client = await pool.connect();
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS neecap_storage (
          key VARCHAR(128) PRIMARY KEY,
          data JSONB NOT NULL,
          updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );
      `);
      isConnected = true;
      console.log('[NeonSync] Successfully connected to Neon PostgreSQL database and initialized tables.');
    } finally {
      client.release();
    }
    return true;
  } catch (err) {
    console.error(
      '[NeonSync] Failed to connect to Neon PostgreSQL:',
      err instanceof Error ? err.message : err
    );
    isConnected = false;
    return false;
  }
}

export async function saveSnapshotToNeon(snapshot: unknown) {
  if (!pool || !isConnected) return;
  try {
    await pool.query(
      `INSERT INTO neecap_storage (key, data, updated_at) VALUES ('master_store', $1, CURRENT_TIMESTAMP)
       ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, updated_at = CURRENT_TIMESTAMP;`,
      [JSON.stringify(snapshot)]
    );
    console.log('[NeonSync] Master store successfully synced to Neon PostgreSQL.');
  } catch (err) {
    console.error('[NeonSync] Error syncing store to Neon:', err instanceof Error ? err.message : err);
  }
}

export async function loadSnapshotFromNeon(): Promise<unknown | null> {
  if (!pool || !isConnected) return null;
  try {
    const res = await pool.query(`SELECT data FROM neecap_storage WHERE key = 'master_store';`);
    if (res.rows.length > 0) {
      console.log('[NeonSync] Master store successfully loaded from Neon PostgreSQL.');
      return res.rows[0].data;
    }
  } catch (err) {
    console.error('[NeonSync] Error loading store from Neon:', err instanceof Error ? err.message : err);
  }
  return null;
}

export function getNeonStatus() {
  const connectionString =
    process.env.DATABASE_URL ||
    process.env.NEON_DATABASE_URL ||
    process.env.SECRET_DATABASE_URL;
  return {
    configured: Boolean(connectionString),
    connected: isConnected,
  };
}
