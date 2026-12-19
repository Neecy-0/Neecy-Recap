#!/usr/bin/env node
/**
 * Regenerates `src/server/db/bundledMigrations.ts` from `src/server/db/migrations/*.sql`.
 *
 * The Cloudflare Worker bundle has no repository checkout on disk, so the migration SQL is
 * inlined into the bundle. Node.js (`tsx server.ts`, scripts, tests) keeps reading the .sql
 * files directly.
 *
 * Usage: node scripts/generate-migration-bundle.mjs
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = path.join(root, 'src/server/db/migrations');
const target = path.join(root, 'src/server/db/bundledMigrations.ts');

const files = fs
  .readdirSync(migrationsDir)
  .filter((f) => /^\d+_.*\.sql$/i.test(f))
  .sort((a, b) => a.localeCompare(b));

const entries = files.map((filename) => {
  const match = /^(\d+)_(.+)\.sql$/i.exec(filename);
  if (!match) throw new Error(`Unexpected migration filename: ${filename}`);
  const sql = fs.readFileSync(path.join(migrationsDir, filename), 'utf-8');
  const checksum = crypto.createHash('sha256').update(sql, 'utf-8').digest('hex');
  return { version: match[1], name: match[2], filename, checksum, sql };
});

const out = [];
out.push('/**');
out.push(' * GENERATED FILE - do not edit by hand.');
out.push(' *');
out.push(' * Inline copy of `src/server/db/migrations/*.sql` so the Cloudflare Worker bundle contains the');
out.push(' * migration SQL (Workers have no repository checkout on disk). Node.js keeps reading the .sql');
out.push(' * files directly. Regenerate with `node scripts/generate-migration-bundle.mjs`; the checksum');
out.push(' * parity with the .sql files is asserted by `workerRuntime.test.ts`.');
out.push(' */');
out.push('');
out.push('export interface BundledMigrationFile {');
out.push('  version: string;');
out.push('  name: string;');
out.push('  filename: string;');
out.push('  checksum: string;');
out.push('  sql: string;');
out.push('}');
out.push('');
out.push('export const BUNDLED_MIGRATION_FILES: readonly BundledMigrationFile[] = [');
for (const entry of entries) {
  out.push('  {');
  out.push(`    version: ${JSON.stringify(entry.version)},`);
  out.push(`    name: ${JSON.stringify(entry.name)},`);
  out.push(`    filename: ${JSON.stringify(entry.filename)},`);
  out.push(`    checksum: ${JSON.stringify(entry.checksum)},`);
  out.push(`    sql: ${JSON.stringify(entry.sql)},`);
  out.push('  },');
}
out.push('];');
out.push('');

fs.writeFileSync(target, out.join('\n'), 'utf-8');
console.log(`Wrote ${path.relative(root, target)} (${entries.length} migrations)`);
