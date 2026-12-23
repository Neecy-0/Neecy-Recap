import { v4 as uuidv4 } from 'uuid';
import type {
  AppSettings,
  BookletDocument,
  WorkspaceBlock,
  WorkspaceConfig,
} from '../../../shared/types.ts';
import { normalizeWorkspaceGuides } from '../../../shared/guides.ts';
import type {
  AppSettingRow,
  BookletRevisionRow,
  BookletRow,
  DbQueryable,
  WorkspaceRevisionRow,
  WorkspaceRow,
} from '../types.ts';

/**
 * Application preferences live in the key-value `app_settings` table under this key.
 * The JSON value keeps the legacy AppSettings shape (listenbrainzUsername, lastSyncAt,
 * autoEnrichOnSync, syncCheckpoints) for data compatibility; legacy `app_settings`
 * columns are never read or written by the application.
 */
export const APP_SETTINGS_PREFERENCES_KEY = 'app_preferences';

function toWorkspaceConfig(row: WorkspaceRow): WorkspaceConfig {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    canvas: row.canvas,
    blocks: row.blocks ?? [],
  };
}

export class ApplicationRepository {
  public async getSettings(db: DbQueryable): Promise<AppSettings> {
    const res = await db.query<AppSettingRow>(
      `SELECT key, value FROM app_settings WHERE key = '${APP_SETTINGS_PREFERENCES_KEY}' LIMIT 1;`
    );
    const val = (res.rows[0]?.value ?? {}) as Partial<AppSettings>;
    return {
      listenbrainzUsername:
        val.listenbrainzUsername ?? process.env.LISTENBRAINZ_USERNAME ?? '',
      lastSyncAt: val.lastSyncAt ?? null,
      autoEnrichOnSync: val.autoEnrichOnSync ?? false,
      syncCheckpoints: val.syncCheckpoints ?? {},
    };
  }

  public async saveSettings(db: DbQueryable, settings: AppSettings): Promise<AppSettings> {
    const clean: AppSettings = {
      listenbrainzUsername: settings.listenbrainzUsername ?? '',
      lastSyncAt: settings.lastSyncAt ?? null,
      autoEnrichOnSync: Boolean(settings.autoEnrichOnSync),
      syncCheckpoints: settings.syncCheckpoints ?? {},
    };
    const upd = await db.query(
      `UPDATE app_settings
       SET value = $1::jsonb,
           updated_at = NOW()
       WHERE key = '${APP_SETTINGS_PREFERENCES_KEY}';`,
      [JSON.stringify(clean)]
    );
    if ((upd.rowCount ?? 0) === 0) {
      await db.query(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES ('${APP_SETTINGS_PREFERENCES_KEY}', $1::jsonb, NOW())
         ON CONFLICT (key) DO UPDATE
           SET value = EXCLUDED.value,
               updated_at = NOW();`,
        [JSON.stringify(clean)]
      );
    }
    return clean;
  }

  public async listWorkspaces(db: DbQueryable): Promise<WorkspaceConfig[]> {
    const res = await db.query<WorkspaceRow>(
      `SELECT * FROM workspaces WHERE deleted_at IS NULL ORDER BY updated_at DESC;`
    );
    return res.rows.map(toWorkspaceConfig);
  }

  public async getWorkspace(db: DbQueryable, id: string): Promise<WorkspaceConfig | null> {
    const res = await db.query<WorkspaceRow>(
      `SELECT * FROM workspaces WHERE id = $1 AND deleted_at IS NULL LIMIT 1;`,
      [id]
    );
    return res.rows[0] ? toWorkspaceConfig(res.rows[0]) : null;
  }

  public async createWorkspace(
    db: DbQueryable,
    input: {
      id?: string;
      name: string;
      version?: number;
      createdAt?: string;
      updatedAt?: string;
      canvas?: Partial<WorkspaceConfig['canvas']>;
      blocks?: WorkspaceBlock[];
    }
  ): Promise<WorkspaceConfig> {
    const id = input.id || uuidv4();
    const version = input.version ?? 1;
    const name = input.name.trim() || 'Untitled Workspace';
    const canvas: WorkspaceConfig['canvas'] = {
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
    };
    const blocks = input.blocks ?? [];

    const res = await db.query<WorkspaceRow>(
      `INSERT INTO workspaces (
         id, name, version, canvas, blocks, created_at, updated_at, deleted_at
       ) VALUES (
         $1, $2, $3, $4::jsonb, $5::jsonb,
         COALESCE($6::timestamptz, NOW()),
         COALESCE($7::timestamptz, NOW()),
         NULL
       )
       RETURNING *;`,
      [
        id,
        name,
        version,
        JSON.stringify(canvas),
        JSON.stringify(blocks),
        input.createdAt ?? null,
        input.updatedAt ?? null,
      ]
    );

    await db.query(
      `INSERT INTO workspace_revisions (id, workspace_id, version, name, canvas, blocks, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, NOW())
       ON CONFLICT (workspace_id, version) DO NOTHING;`,
      [uuidv4(), id, version, name, JSON.stringify(canvas), JSON.stringify(blocks)]
    );

    return toWorkspaceConfig(res.rows[0]);
  }

  /**
   * Optimistically locks workspace save inside a transaction and writes an immutable revision.
   */
  public async saveWorkspaceWithRevision(
    db: DbQueryable,
    id: string,
    payload: {
      name: string;
      expectedVersion: number;
      canvas: WorkspaceConfig['canvas'];
      blocks: WorkspaceBlock[];
    }
  ): Promise<
    | { ok: true; workspace: WorkspaceConfig }
    | { ok: false; reason: 'not_found' | 'conflict'; currentVersion?: number }
  > {
    const cleanName = payload.name.trim() || 'Untitled Workspace';
    const res = await db.query<WorkspaceRow>(
      `UPDATE workspaces
       SET name = $3,
           version = version + 1,
           canvas = $4::jsonb,
           blocks = $5::jsonb,
           updated_at = NOW()
       WHERE id = $1 AND version = $2 AND deleted_at IS NULL
       RETURNING *;`,
      [
        id,
        payload.expectedVersion,
        cleanName,
        JSON.stringify(payload.canvas),
        JSON.stringify(payload.blocks ?? []),
      ]
    );

    if (res.rows.length === 0) {
      const check = await db.query<{ version: number }>(
        `SELECT version FROM workspaces WHERE id = $1 AND deleted_at IS NULL LIMIT 1;`,
        [id]
      );
      if (check.rows.length === 0) {
        return { ok: false, reason: 'not_found' };
      }
      return { ok: false, reason: 'conflict', currentVersion: check.rows[0].version };
    }

    const updated = res.rows[0];
    await db.query(
      `INSERT INTO workspace_revisions (id, workspace_id, version, name, canvas, blocks, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, NOW())
       ON CONFLICT (workspace_id, version) DO NOTHING;`,
      [
        uuidv4(),
        updated.id,
        updated.version,
        updated.name,
        JSON.stringify(updated.canvas),
        JSON.stringify(updated.blocks),
      ]
    );

    return { ok: true, workspace: toWorkspaceConfig(updated) };
  }

  public async listWorkspaceRevisions(
    db: DbQueryable,
    workspaceId: string
  ): Promise<WorkspaceRevisionRow[]> {
    const res = await db.query<WorkspaceRevisionRow>(
      `SELECT * FROM workspace_revisions WHERE workspace_id = $1 ORDER BY version DESC;`,
      [workspaceId]
    );
    return res.rows;
  }

  public async softDeleteWorkspace(db: DbQueryable, id: string): Promise<boolean> {
    const res = await db.query(
      `UPDATE workspaces
       SET deleted_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND deleted_at IS NULL;`,
      [id]
    );
    return (res.rowCount ?? 0) > 0;
  }

  public async saveBookletWithRevision(db: DbQueryable, doc: BookletDocument): Promise<BookletRow> {
    const week = doc.period.week ?? 0;
    const month = doc.period.month ?? 0;
    const res = await db.query<BookletRow>(
      `INSERT INTO booklets (
         id, report_type, year, week, month, timezone, latest_version, document, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, 1, $7::jsonb, NOW(), NOW())
       ON CONFLICT (report_type, year, week, month, timezone) DO UPDATE
         SET latest_version = booklets.latest_version + 1,
             document = EXCLUDED.document,
             updated_at = NOW()
       RETURNING *;`,
      [
        doc.id || uuidv4(),
        doc.period.reportType,
        doc.period.year,
        week,
        month,
        doc.period.timezone,
        JSON.stringify(doc),
      ]
    );

    const row = res.rows[0];
    await db.query<BookletRevisionRow>(
      `INSERT INTO booklet_revisions (id, booklet_id, version, document, generated_at_utc, created_at)
       VALUES ($1, $2, $3, $4::jsonb, $5::timestamptz, NOW())
       ON CONFLICT (booklet_id, version) DO NOTHING;`,
      [uuidv4(), row.id, row.latest_version, JSON.stringify(doc), doc.generatedAtUtc]
    );

    return row;
  }

  public async listBooklets(db: DbQueryable): Promise<BookletRow[]> {
    const res = await db.query<BookletRow>(
      `SELECT * FROM booklets ORDER BY updated_at DESC;`
    );
    return res.rows;
  }
}
