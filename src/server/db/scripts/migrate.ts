import { defaultDatabaseConnection, sanitizeDatabaseErrorMessage } from '../connection.ts';
import { MigrationManager } from '../migrationManager.ts';
import { SchemaReconciler } from '../schemaReconciler.ts';
import { RawRecoveryService } from '../services/rawRecoveryService.ts';

export type MigrateCliMode = 'status' | 'inspect' | 'reconcile' | 'recover_raw' | 'pending_migrations';

export interface ParsedMigrateCliArgs {
  ok: true;
  mode: MigrateCliMode;
  applyChanges: boolean;
  dryRun: boolean;
}

export interface InvalidMigrateCliArgs {
  ok: false;
  error: string;
  mentionsRecoverRaw: boolean;
}

const KNOWN_CLI_FLAGS = new Set([
  '--status',
  '--inspect',
  '--reconcile',
  '--recover-raw',
  '--dry-run',
  '--apply',
  '--execute',
]);

export function parseMigrateCliArgs(argv: string[]): ParsedMigrateCliArgs | InvalidMigrateCliArgs {
  const mentionsRecoverRaw = argv.includes('--recover-raw');
  const unknownArgs = argv.filter((arg) => !KNOWN_CLI_FLAGS.has(arg));
  if (unknownArgs.length > 0) {
    return {
      ok: false,
      error: `Unknown CLI argument(s): ${unknownArgs.join(', ')}. Allowed flags: ${[...KNOWN_CLI_FLAGS].join(', ')}.`,
      mentionsRecoverRaw,
    };
  }

  const args = new Set(argv);
  const selectedModes: MigrateCliMode[] = [];
  if (args.has('--status')) selectedModes.push('status');
  if (args.has('--inspect')) selectedModes.push('inspect');
  if (args.has('--reconcile')) selectedModes.push('reconcile');
  if (args.has('--recover-raw')) selectedModes.push('recover_raw');

  if (selectedModes.length > 1) {
    return {
      ok: false,
      error: `Conflicting mode flags (${selectedModes.map((m) => `--${m.replace('_', '-')}`).join(', ')}). Specify at most one mode flag.`,
      mentionsRecoverRaw,
    };
  }

  const mode: MigrateCliMode = selectedModes[0] ?? 'pending_migrations';
  const hasDryRun = args.has('--dry-run');
  const applyChanges = args.has('--apply') || args.has('--execute');

  if (hasDryRun && applyChanges) {
    return {
      ok: false,
      error: 'Conflicting execution flags: --dry-run cannot be combined with --apply or --execute.',
      mentionsRecoverRaw,
    };
  }

  if ((mode === 'status' || mode === 'inspect') && (hasDryRun || applyChanges)) {
    return {
      ok: false,
      error: `Invalid flag combination: --${mode} is read-only and cannot be combined with --dry-run, --apply, or --execute.`,
      mentionsRecoverRaw,
    };
  }

  if (mode === 'pending_migrations' && hasDryRun) {
    return {
      ok: false,
      error: 'Invalid flag combination: --dry-run is only supported with --reconcile or --recover-raw.',
      mentionsRecoverRaw,
    };
  }

  const dryRun = mode === 'reconcile' || mode === 'recover_raw' ? hasDryRun || !applyChanges : false;

  return {
    ok: true,
    mode,
    applyChanges,
    dryRun,
  };
}

function buildRecoverFailurePayload(options: {
  dryRun: boolean;
  status: 'blocked' | 'failed';
  missing: string[];
  failureReason: string;
}) {
  return {
    mode: options.dryRun ? 'dry_run_simulation' : 'live_execution',
    dryRun: options.dryRun,
    status: options.status,
    databaseMutated: false,
    prerequisiteCheck: {
      status: 'failed' as const,
      passed: false,
      missing: options.missing,
    },
    simulation: {
      status: 'not_run' as const,
      executed: false,
      rolledBack: false,
      wouldRecoverCount: 0,
      wouldFailCount: 0,
    },
    execution: {
      status: 'not_run' as const,
      executed: false,
      committed: false,
      recoveredCount: 0,
      failedCount: 0,
    },
    failureReason: options.failureReason,
  };
}

async function main() {
  const parsed = parseMigrateCliArgs(process.argv.slice(2));
  if (!parsed.ok) {
    if (parsed.mentionsRecoverRaw) {
      console.log(
        JSON.stringify(
          buildRecoverFailurePayload({
            dryRun: true,
            status: 'failed',
            missing: [parsed.error],
            failureReason: parsed.error,
          }),
          null,
          2
        )
      );
    }
    console.error(`[Migrate] ${parsed.error}`);
    process.exitCode = 1;
    return;
  }

  if (!defaultDatabaseConnection.isConfigured()) {
    const reason =
      'DATABASE_URL is not configured. Set DATABASE_URL in environment before running manual migrations.';
    if (parsed.mode === 'recover_raw') {
      console.log(
        JSON.stringify(
          buildRecoverFailurePayload({
            dryRun: parsed.dryRun,
            status: 'failed',
            missing: [reason],
            failureReason: reason,
          }),
          null,
          2
        )
      );
    }
    console.error(`[Migrate] ${reason}`);
    process.exitCode = 1;
    return;
  }

  const connected = await defaultDatabaseConnection.connect();
  if (!connected) {
    const diag = defaultDatabaseConnection.getDiagnostics();
    const reason = `Could not connect to Neon PostgreSQL: ${diag.error || 'Unknown error'}`;
    if (parsed.mode === 'recover_raw') {
      console.log(
        JSON.stringify(
          buildRecoverFailurePayload({
            dryRun: parsed.dryRun,
            status: 'failed',
            missing: [reason],
            failureReason: reason,
          }),
          null,
          2
        )
      );
    }
    console.error(`[Migrate] ${reason}`);
    process.exitCode = 1;
    return;
  }

  const manager = new MigrationManager(defaultDatabaseConnection);
  const reconciler = new SchemaReconciler(defaultDatabaseConnection);
  const recoveryService = new RawRecoveryService(defaultDatabaseConnection);

  try {
    if (parsed.mode === 'status') {
      const preflight = await reconciler.inspectPreflight();
      const status = await manager.getMigrationStatus({
        schemaVerified: preflight.readyForOperationalCutover,
      });
      console.log(
        JSON.stringify(
          {
            historyState: status.historyState,
            schemaVerified: status.schemaVerified,
            trackingTableExists: status.trackingTableExists,
            trackingColumns: status.trackingColumns,
            hasLegacyHistory: status.hasLegacyHistory,
            legacyRecords: status.legacyRecords,
            conflicts: status.conflicts,
            available: status.available.map((m) => ({
              version: m.version,
              name: m.name,
              checksum: m.checksum,
            })),
            applied: status.applied.map((m) => ({
              version: m.version,
              name: m.name,
              status: m.status,
              is_legacy: Boolean(m.is_legacy),
              applied_at: m.applied_at,
            })),
            pending: status.pending.map((m) => ({ version: m.version, name: m.name })),
            preflight,
          },
          null,
          2
        )
      );
      return;
    }

    if (parsed.mode === 'inspect') {
      const preflight = await reconciler.inspectPreflight();
      const hasListeningTables =
        preflight.existingTables.includes('raw_scrobbles') &&
        preflight.existingTables.includes('normalized_scrobbles');
      const unmatchedBreakdown = hasListeningTables
        ? await recoveryService.inspectUnmatchedRaw()
        : null;
      const status = await manager.getMigrationStatus({
        schemaVerified: preflight.readyForOperationalCutover,
      });
      console.log(
        JSON.stringify(
          {
            migrationStatus: {
              historyState: status.historyState,
              schemaVerified: status.schemaVerified,
              legacyRecords: status.legacyRecords,
              conflicts: status.conflicts,
              pendingVersions: status.pending.map((p) => p.version),
            },
            preflight,
            unmatchedRawBreakdown: unmatchedBreakdown,
          },
          null,
          2
        )
      );
      return;
    }

    if (parsed.mode === 'reconcile') {
      const result = await reconciler.reconcile({ dryRun: parsed.dryRun });
      console.log(JSON.stringify(result, null, 2));
      if (!parsed.dryRun && !result.verified) {
        process.exitCode = 1;
      }
      return;
    }

    if (parsed.mode === 'recover_raw') {
      const readiness = await recoveryService.inspectRecoveryReadiness();
      if (!readiness.ready) {
        const failureReason =
          `Schema is not ready for raw scrobble recovery. ${readiness.missing.join('; ')}. ` +
          `Run schema reconciliation (--reconcile --dry-run / --apply) first.`;
        console.log(
          JSON.stringify(
            buildRecoverFailurePayload({
              dryRun: parsed.dryRun,
              status: 'blocked',
              missing: readiness.missing,
              failureReason,
            }),
            null,
            2
          )
        );
        console.error(`[Migrate] ${failureReason}`);
        process.exitCode = 1;
        return;
      }

      const recovery = await recoveryService.recoverUnmatchedRawScrobbles({ dryRun: parsed.dryRun });
      console.log(JSON.stringify(recovery, null, 2));
      return;
    }

    const result = await manager.runPendingMigrations();
    console.log(JSON.stringify(result, null, 2));
    if (result.failed) {
      process.exitCode = 1;
    }
  } catch (err) {
    const reason = sanitizeDatabaseErrorMessage(err instanceof Error ? err.message : 'Unknown error');
    if (parsed.mode === 'recover_raw') {
      console.log(
        JSON.stringify(
          buildRecoverFailurePayload({
            dryRun: parsed.dryRun,
            status: 'failed',
            missing: [reason],
            failureReason: reason,
          }),
          null,
          2
        )
      );
    }
    console.error('[Migrate] Migration execution aborted:', reason);
    process.exitCode = 1;
  } finally {
    await defaultDatabaseConnection.close();
  }
}

const isCliEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  Boolean(process.argv[1]) &&
  /migrate\.(?:ts|js|mts|mjs)$/.test(process.argv[1]);

if (isCliEntry) {
  void main();
}
