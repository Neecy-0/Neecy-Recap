/**
 * Impor ekspor ListenBrainz (ZIP yang sudah diekstrak) langsung ke raw_scrobbles di Neon.
 * Default: dry run. Tambahkan --apply untuk benar-benar menulis.
 *
 *   npx tsx scripts/import-listenbrainz-export.ts <folder> --user=NAMA [--apply]
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseConnection } from '../src/server/db/connection.ts';
import { computePayloadSha256 } from '../src/server/db/repositories/listeningRepository.ts';

const CHUNK = 1000;
const keyOf = (ts: number, track: string) => `${ts}|${track.trim().toLowerCase()}`;

function* jsonlFiles(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* jsonlFiles(p);
    else if (p.endsWith('.jsonl')) yield p;
  }
}

export async function importExport(db: DatabaseConnection, dir: string, user: string, apply: boolean) {
  // Kunci yang sudah ada: dari raw maupun normalized (menangkap juga data lama/legacy).
  const existing = await db.query<{ ts: string; track: string }>(`
    SELECT COALESCE(
             CASE WHEN raw_payload->>'listened_at' ~ '^[0-9]+$' THEN (raw_payload->>'listened_at')::bigint END,
             FLOOR(EXTRACT(EPOCH FROM listened_at_hint))::bigint) AS ts,
           COALESCE(raw_payload->'track_metadata'->>'track_name', raw_payload->>'trackName', '') AS track
      FROM raw_scrobbles WHERE source_id <> 'sample'
    UNION
    SELECT FLOOR(EXTRACT(EPOCH FROM listened_at_utc))::bigint, track_name
      FROM normalized_scrobbles WHERE source_id <> 'sample'`);
  const seen = new Set(existing.rows.filter((r) => r.ts !== null).map((r) => keyOf(Number(r.ts), r.track)));

  const fresh: Record<string, unknown>[] = [];
  let total = 0, duplicates = 0, invalid = 0;
  for (const file of jsonlFiles(join(dir, 'listens'))) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      total++;
      let l: any;
      try { l = JSON.parse(line); } catch { invalid++; continue; }
      const ts = Number(l.listened_at);
      const track = l.track_metadata?.track_name;
      if (!Number.isInteger(ts) || ts <= 0 || typeof track !== 'string' || !track) { invalid++; continue; }
      const key = keyOf(ts, track);
      if (seen.has(key)) { duplicates++; continue; }
      seen.add(key);
      const msid = l.recording_msid ?? l.track_metadata?.additional_info?.recording_msid;
      fresh.push({
        id: uuidv4(),
        source_event_id: `${user}:${ts}:${msid || track}`, // format sama dengan sinkronisasi API
        payload_hash: computePayloadSha256(l),
        raw_payload: l,
        hint: new Date(ts * 1000).toISOString(),
      });
    }
  }

  let inserted = 0;
  if (apply && fresh.length) {
    const batchId = uuidv4();
    await db.query(
      `INSERT INTO ingestion_batches (id, source_id, batch_type, status, submitted_count)
       VALUES ($1, 'listenbrainz', 'listenbrainz_export_import', 'running', $2)`,
      [batchId, fresh.length]);
    for (let i = 0; i < fresh.length; i += CHUNK) {
      const res = await db.query(
        `INSERT INTO raw_scrobbles (id, ingestion_batch_id, source_id, source_event_id, payload_hash,
                                    raw_payload, listened_at_hint, processing_status)
         SELECT x.id, $2, 'listenbrainz', x.source_event_id, x.payload_hash, x.raw_payload, x.hint, 'Unprocessed'
           FROM jsonb_to_recordset($1::jsonb) AS x(id uuid, source_event_id text, payload_hash text,
                                                  raw_payload jsonb, hint timestamptz)
         ON CONFLICT (source_id, source_event_id) WHERE source_event_id IS NOT NULL DO NOTHING
         RETURNING id`,
        [JSON.stringify(fresh.slice(i, i + CHUNK)), batchId]);
      inserted += res.rows.length;
      console.log(`${Math.min(i + CHUNK, fresh.length)}/${fresh.length}`);
    }
    await db.query(
      `UPDATE ingestion_batches SET status='completed', inserted_count=$2, duplicate_count=$3,
              completed_at=NOW() WHERE id=$1`,
      [batchId, inserted, fresh.length - inserted]);
  }
  return { total, duplicates, invalid, candidates: fresh.length, inserted, apply };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const dir = args.find((a) => !a.startsWith('--'));
  const user = args.find((a) => a.startsWith('--user='))?.slice(7) || process.env.LISTENBRAINZ_USER;
  if (!dir || !user || !process.env.DATABASE_URL) {
    console.error('Perlu: <folder> --user=NAMA dan env DATABASE_URL');
    process.exit(1);
  }
  const db = new DatabaseConnection();
  try {
    console.log(await importExport(db, dir, user, args.includes('--apply')));
  } finally {
    await db.close();
  }
}
