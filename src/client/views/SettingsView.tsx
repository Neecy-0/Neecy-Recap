import React, { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { Cloud, Database, Download, LogIn, LogOut, RefreshCw, Sparkles, Trash2, Upload } from 'lucide-react';
import type { DataStatusSummary, ListenBrainzSyncMode, SyncCheckpoint, SyncJob } from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { formatLocalDate, formatLocalDateTime } from '../lib/time.ts';
import { clearAllLocalCache } from '../lib/idb.ts';
import {
  fetchCloudSettings,
  listCloudWorkspaces,
  saveCloudSettings,
  saveCloudWorkspace,
} from '../lib/firebaseSync.ts';

interface SettingsViewProps {
  theme: 'light' | 'dark' | 'system';
  setTheme: (t: 'light' | 'dark' | 'system') => void;
  user: User | null;
  authReady: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  onDataChanged: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  theme,
  setTheme,
  user,
  authReady,
  onSignIn,
  onSignOut,
  onDataChanged,
  onNotify,
}) => {
  const [username, setUsername] = useState('');
  const [checkpoint, setCheckpoint] = useState<SyncCheckpoint | null>(null);
  const [dataStatus, setDataStatus] = useState<DataStatusSummary | null>(null);
  const [jobs, setJobs] = useState<SyncJob[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [enriching, setEnriching] = useState(false);
  const [cloudSyncing, setCloudSyncing] = useState(false);

  const [importFormat, setImportFormat] = useState<'csv' | 'json'>('csv');
  const [importContent, setImportContent] = useState('');
  const [importing, setImporting] = useState(false);

  const loadAll = async () => {
    try {
      const [sRes, statusRes, jobsRes] = await Promise.all([
        api.getSettings(),
        api.getDataStatus(),
        api.getJobs(),
      ]);
      setUsername(sRes.settings.listenbrainzUsername || '');
      setCheckpoint(sRes.activeCheckpoint);
      setDataStatus(statusRes);
      setJobs(jobsRes.jobs);
    } catch {
      // Ignore initial load issues
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const pollJob = async (jobId: string, onDone: () => void) => {
    const timer = setInterval(async () => {
      try {
        const { job } = await api.getJob(jobId);
        setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
        if (job.status === 'completed' || job.status === 'failed') {
          clearInterval(timer);
          onDone();
          onNotify(job.message, job.status === 'failed' ? 'error' : 'info');
          loadAll();
          onDataChanged();
        }
      } catch {
        clearInterval(timer);
        onDone();
      }
    }, 800);
  };

  const handleSaveUsername = async () => {
    try {
      const trimmed = username.trim();
      const res = await api.updateSettings({ listenbrainzUsername: trimmed });
      setCheckpoint(res.activeCheckpoint);
      if (user && user.emailVerified) {
        await saveCloudSettings(user, {
          theme,
          listenbrainzUsername: trimmed,
          autoEnrichOnSync: Boolean(res.settings.autoEnrichOnSync),
        });
      }
      onNotify('Saved ListenBrainz username.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save settings', 'error');
    }
  };

  const handleCloudSyncNow = async () => {
    if (!user || !user.emailVerified) {
      onNotify('Sign in with a verified Google account to sync to cloud.', 'error');
      return;
    }
    setCloudSyncing(true);
    try {
      const [localSettingsRes, localWsRes, cloudSettings, cloudWorkspaces] = await Promise.all([
        api.getSettings(),
        api.listWorkspaces(),
        fetchCloudSettings(user.uid),
        listCloudWorkspaces(user.uid),
      ]);

      const nextUsername =
        username.trim() ||
        localSettingsRes.settings.listenbrainzUsername ||
        cloudSettings?.listenbrainzUsername ||
        '';
      if (nextUsername && nextUsername !== localSettingsRes.settings.listenbrainzUsername) {
        await api.updateSettings({ listenbrainzUsername: nextUsername });
        setUsername(nextUsername);
      }

      await saveCloudSettings(user, {
        theme,
        listenbrainzUsername: nextUsername,
        autoEnrichOnSync: Boolean(localSettingsRes.settings.autoEnrichOnSync),
      });

      const localById = new Map(localWsRes.workspaces.map((w) => [w.id, w]));
      const cloudById = new Map(cloudWorkspaces.map((w) => [w.id, w]));

      for (const localWs of localWsRes.workspaces) {
        if (!cloudById.has(localWs.id)) {
          await saveCloudWorkspace(user, localWs);
        }
      }
      for (const cloudWs of cloudWorkspaces) {
        if (!localById.has(cloudWs.id)) {
          await api.createWorkspace({
            id: cloudWs.id,
            name: cloudWs.name,
            canvas: cloudWs.canvas,
            blocks: cloudWs.blocks,
          });
        }
      }

      onDataChanged();
      onNotify('Synced preferences and workspaces with cloud storage.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Cloud sync failed', 'error');
    } finally {
      setCloudSyncing(false);
    }
  };

  const handleManualSync = async (mode: ListenBrainzSyncMode = 'smart') => {
    if (!username.trim()) {
      onNotify('Enter a ListenBrainz username before syncing.', 'error');
      return;
    }
    setSyncing(true);
    try {
      const { job } = await api.syncListenBrainz(username.trim(), {
        mode,
        pageSize: mode === 'full_history' ? 500 : 200,
      });
      setJobs((prev) => [job, ...prev]);
      pollJob(job.id, () => setSyncing(false));
    } catch (err) {
      setSyncing(false);
      onNotify(err instanceof Error ? err.message : 'Sync failed', 'error');
    }
  };

  const handleLoadSample = async () => {
    try {
      const res = await api.loadSampleArchive();
      setDataStatus(res.dataStatus);
      onDataChanged();
      onNotify(`Ingested ${res.inserted} sample scrobbles (${res.duplicates} duplicates skipped).`);
      loadAll();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load sample', 'error');
    }
  };

  const handleImport = async () => {
    if (!importContent.trim()) {
      onNotify('Paste CSV or JSON scrobble data first.', 'error');
      return;
    }
    setImporting(true);
    try {
      const res = await api.importScrobbles(importFormat, importContent);
      setDataStatus(res.dataStatus);
      setImportContent('');
      onDataChanged();
      onNotify(`Imported ${res.inserted} scrobbles (${res.duplicates} duplicates, ${res.errors} errors).`);
      loadAll();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Import failed', 'error');
    } finally {
      setImporting(false);
    }
  };

  const handleEnrich = async () => {
    setEnriching(true);
    try {
      const { job } = await api.enrichMetadata();
      setJobs((prev) => [job, ...prev]);
      if (job.status === 'completed') {
        setEnriching(false);
        onNotify(job.message);
      } else {
        pollJob(job.id, () => setEnriching(false));
      }
    } catch (err) {
      setEnriching(false);
      onNotify(err instanceof Error ? err.message : 'Enrichment failed', 'error');
    }
  };

  const handleClearLocalCache = async () => {
    await clearAllLocalCache();
    onNotify('Cleared IndexedDB local drafts & cache. Server records remain intact.');
  };

  const handleClearListeningData = async () => {
    try {
      const res = await api.clearListeningData();
      setDataStatus(res.dataStatus);
      onDataChanged();
      onNotify('Deleted all Raw & Normalized listening data. Saved workspaces remain intact.');
      loadAll();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to delete listening data', 'error');
    }
  };

  return (
    <main className="w-full max-w-[1100px] mx-auto px-4 md:px-8 py-8 space-y-8">
      <div className="pb-6 border-b border-[#DDDCD5] dark:border-[#333330]">
        <h1 className="font-display text-2xl font-bold text-[#111111] dark:text-[#E1DCC9]">Settings & Ingestion</h1>
        <p className="mt-1 text-sm text-[#5C5C58] dark:text-[#A1A19A]">
          Zero-cost personal scrobble ingestion, MusicBrainz enrichment, and explicit persistence controls.
        </p>
      </div>

      {/* Display Theme Settings */}
      <section className="bg-[#FFFFFF] dark:bg-[#1A1A18] border border-[#DDDCD5] dark:border-[#333330] p-6 space-y-4">
        <div>
          <h2 className="font-display text-base font-bold text-[#111111] dark:text-[#E1DCC9]">
            Display Theme
          </h2>
          <p className="text-xs text-[#5C5C58] dark:text-[#A1A19A] mt-0.5">
            Choose interface appearance: Light, Dark, or System preference.
          </p>
        </div>

        <div className="inline-flex items-center bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] p-[3px] gap-[4px]">
          {(['light', 'dark', 'system'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => {
                setTheme(t);
                localStorage.setItem('neecap_theme', t);
                onNotify(`Theme set to ${t.charAt(0).toUpperCase() + t.slice(1)}.`);
              }}
              className={`px-4 py-1.5 text-xs font-semibold capitalize transition-colors cursor-pointer ${
                theme === t
                  ? 'bg-[#FFE8A3] dark:bg-[#3D3519] text-[#111111] dark:text-[#FFE8A3] font-bold border border-[#111111] dark:border-[#FFE8A3]'
                  : 'text-[#5C5C58] dark:text-[#A1A19A] hover:text-[#111111] dark:hover:text-[#E1DCC9] border border-transparent'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      </section>

      {/* Cloud Account & Cross-Device Sync */}
      <section className="bg-[#FFFFFF] dark:bg-[#1A1A18] border border-[#DDDCD5] dark:border-[#333330] p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-bold text-[#111111] dark:text-[#E1DCC9]">
              Cloud Account &amp; Workspace Sync
            </h2>
            <p className="text-xs text-[#5C5C58] dark:text-[#A1A19A] mt-0.5">
              Sign in with Google to persist your theme, ListenBrainz handle, and Workbench workspaces across sessions.
            </p>
          </div>

          {authReady && user ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCloudSyncNow}
                disabled={cloudSyncing}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#FFE8A3] dark:bg-[#3D3519] border border-[#111111] dark:border-[#FFE8A3] text-[#111111] dark:text-[#FFE8A3] hover:bg-[#111111] hover:text-[#FFE8A3] dark:hover:bg-[#FFE8A3] dark:hover:text-[#111111] disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Cloud className={`w-3.5 h-3.5 ${cloudSyncing ? 'animate-pulse' : ''}`} aria-hidden="true" />
                <span>{cloudSyncing ? 'Syncing Cloud...' : 'Sync Preferences & Workspaces'}</span>
              </button>
              <button
                type="button"
                onClick={onSignOut}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border border-[#DDDCD5] dark:border-[#333330] bg-[#FFFFFF] dark:bg-[#181816] text-[#111111] dark:text-[#E1DCC9] hover:bg-[#F5F4EF] dark:hover:bg-[#262623] cursor-pointer whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Sign Out</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              disabled={!authReady}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#111111] dark:bg-[#E1DCC9] text-[#FFFFFF] dark:text-[#121212] hover:bg-[#2F2F2D] dark:hover:bg-[#FFFFFF] disabled:opacity-60 cursor-pointer whitespace-nowrap"
            >
              <LogIn className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Continue with Google</span>
            </button>
          )}
        </div>

        {authReady && user && (
          <div className="pt-3 border-t border-[#ECEBE4] dark:border-[#2A2A27] flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="font-medium text-[#111111] dark:text-[#E1DCC9]">
              {user.displayName || 'Google User'}
            </div>
            <div className="font-mono text-[11px] text-[#5C5C58] dark:text-[#A1A19A]">
              {user.email}
            </div>
          </div>
        )}
      </section>

      {/* ListenBrainz Synchronization */}
      <section className="bg-[#FFFFFF] dark:bg-[#1A1A18] border border-[#DDDCD5] dark:border-[#333330] p-6 space-y-4">
        <div>
          <h2 className="font-display text-base font-bold text-[#111111] dark:text-[#E1DCC9]">
            ListenBrainz Source (Primary)
          </h2>
          <p className="text-xs text-[#5C5C58] dark:text-[#A1A19A] mt-0.5">
            Incremental &amp; paginated sync via <span className="font-mono">min_ts</span> / <span className="font-mono">max_ts</span> cursors. Sync Now fetches newly played tracks plus the next older history batch without repeating already-synced pages.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row gap-3">
          <input
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="ListenBrainz username (e.g. rob)"
            aria-label="ListenBrainz Username"
            className="flex-1 px-3 py-2 text-sm bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9] placeholder:text-[#5C5C58] dark:placeholder:text-[#A1A19A]"
          />
          <button
            type="button"
            onClick={handleSaveUsername}
            className="px-4 py-2 text-xs font-medium border border-[#DDDCD5] dark:border-[#333330] bg-[#FFFFFF] dark:bg-[#181816] text-[#111111] dark:text-[#E1DCC9] hover:bg-[#F5F4EF] dark:hover:bg-[#262623] cursor-pointer whitespace-nowrap"
          >
            Save Username
          </button>
          <button
            type="button"
            onClick={() => handleManualSync('smart')}
            disabled={syncing}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold bg-[#111111] dark:bg-[#E1DCC9] text-[#FFFFFF] dark:text-[#121212] hover:bg-[#2F2F2D] dark:hover:bg-[#FFFFFF] disabled:opacity-60 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{syncing ? 'Syncing...' : 'Sync Now'}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleManualSync('new_only')}
              disabled={syncing}
              className="px-3 py-1.5 text-xs font-medium border border-[#DDDCD5] dark:border-[#333330] bg-[#F5F4EF] dark:bg-[#181816] text-[#111111] dark:text-[#E1DCC9] hover:bg-[#FFE8A3] dark:hover:bg-[#3D3519] dark:hover:text-[#FFE8A3] disabled:opacity-60 cursor-pointer whitespace-nowrap"
            >
              Sync New Only
            </button>
            <button
              type="button"
              onClick={() => handleManualSync('older_batch')}
              disabled={syncing || checkpoint?.historyExhausted}
              className="px-3 py-1.5 text-xs font-medium border border-[#DDDCD5] dark:border-[#333330] bg-[#F5F4EF] dark:bg-[#181816] text-[#111111] dark:text-[#E1DCC9] hover:bg-[#FFE8A3] dark:hover:bg-[#3D3519] dark:hover:text-[#FFE8A3] disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              Fetch Older (+1,000)
            </button>
            <button
              type="button"
              onClick={() => handleManualSync('full_history')}
              disabled={syncing || checkpoint?.historyExhausted}
              className="px-3 py-1.5 text-xs font-medium border border-[#111111] dark:border-[#FFE8A3] bg-[#FFE8A3] dark:bg-[#3D3519] text-[#111111] dark:text-[#FFE8A3] hover:bg-[#F5E9C8] dark:hover:bg-[#FFE8A3] dark:hover:text-[#111111] disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              Backfill All History
            </button>
          </div>

          {checkpoint && (
            <div className="text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A]">
              {checkpoint.oldestTs && checkpoint.newestTs ? (
                <>
                  Window: {formatLocalDate(checkpoint.oldestTs)} →{' '}
                  {formatLocalDate(checkpoint.newestTs)} ·{' '}
                  {checkpoint.historyExhausted ? 'History complete' : 'Older history available'}
                </>
              ) : (
                'No ListenBrainz cursor recorded yet'
              )}
            </div>
          )}
        </div>

        <div className="pt-3 border-t border-[#DDDCD5] dark:border-[#333330] flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-[#5C5C58] dark:text-[#A1A19A]">
            Need immediate test records? Load the deterministic 30-day sample archive.
          </div>
          <button
            type="button"
            onClick={handleLoadSample}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#FFE8A3] dark:bg-[#3D3519] border border-[#111111] dark:border-[#FFE8A3] text-[#111111] dark:text-[#FFE8A3] hover:bg-[#111111] hover:text-[#FFE8A3] dark:hover:bg-[#FFE8A3] dark:hover:text-[#111111] transition-colors cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Load Sample Archive</span>
          </button>
        </div>
      </section>

      {/* CSV / JSON Import */}
      <section className="bg-[#FFFFFF] dark:bg-[#1A1A18] border border-[#DDDCD5] dark:border-[#333330] p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-bold text-[#111111] dark:text-[#E1DCC9]">
              CSV / JSON Scrobble Import
            </h2>
            <p className="text-xs text-[#5C5C58] dark:text-[#A1A19A] mt-0.5">
              CSV columns: <span className="font-mono">timestamp,artist,track,album</span> (ISO-8601 or Unix seconds)
            </p>
          </div>
          <div className="inline-flex border border-[#DDDCD5] dark:border-[#333330] bg-[#F5F4EF] dark:bg-[#181816] p-0.5">
            {(['csv', 'json'] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                onClick={() => setImportFormat(fmt)}
                className={`px-3 py-1 text-xs font-mono cursor-pointer ${
                  importFormat === fmt
                    ? 'bg-[#FFE8A3] dark:bg-[#3D3519] font-semibold text-[#111111] dark:text-[#FFE8A3]'
                    : 'text-[#5C5C58] dark:text-[#A1A19A]'
                }`}
              >
                {fmt.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        <textarea
          rows={5}
          value={importContent}
          onChange={(e) => setImportContent(e.target.value)}
          placeholder={
            importFormat === 'csv'
              ? '2026-12-07T20:15:00Z,Ryuichi Sakamoto,andata,async\n2026-12-07T20:20:00Z,Floating Points,Movement 1,Promises'
              : '[{"listened_at":"2026-12-07T20:15:00Z","artist":"Ryuichi Sakamoto","track":"andata","album":"async"}]'
          }
          className="w-full p-3 text-xs font-mono bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9] placeholder:text-[#5C5C58] dark:placeholder:text-[#A1A19A]"
        />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="inline-flex items-center gap-2 text-xs text-[#5C5C58] dark:text-[#A1A19A] cursor-pointer hover:text-[#111111] dark:hover:text-[#E1DCC9]">
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Choose file from disk</span>
            <input
              type="file"
              accept=".csv,.json,.txt"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => setImportContent(String(reader.result || ''));
                reader.readAsText(file);
              }}
            />
          </label>
          <button
            type="button"
            onClick={handleImport}
            disabled={importing}
            className="px-4 py-2 text-xs font-semibold bg-[#111111] dark:bg-[#E1DCC9] text-[#FFFFFF] dark:text-[#121212] hover:bg-[#2F2F2D] dark:hover:bg-[#FFFFFF] cursor-pointer disabled:opacity-60"
          >
            {importing ? 'Importing...' : 'Ingest Scrobbles'}
          </button>
        </div>
      </section>

      {/* Metadata Enrichment & Persistence Controls */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="bg-[#FFFFFF] dark:bg-[#1A1A18] border border-[#DDDCD5] dark:border-[#333330] p-6 space-y-4">
          <h2 className="font-display text-base font-bold text-[#111111] dark:text-[#E1DCC9]">
            Metadata &amp; Dimension Enrichment
          </h2>
          <p className="text-xs text-[#5C5C58] dark:text-[#A1A19A] leading-relaxed">
            Populates Release Year, Main/Sub Genre, and Area via ListenBrainz bulk metadata lookup (50 MBIDs/call) plus MusicBrainz 1 req/sec fallback, and fetches artist/album artwork from Cover Art Archive &amp; TheAudioDB without guessing.
          </p>
          {dataStatus && (
            <div className="space-y-1 text-xs font-mono text-[#5C5C58] dark:text-[#A1A19A]">
              <div>
                Available: {dataStatus.metadataAvailableCount} · Pending: {dataStatus.metadataPendingCount} · Unavailable:{' '}
                {dataStatus.metadataUnavailableCount} · Error: {dataStatus.metadataErrorCount}
              </div>
              {dataStatus.dimensionCoverage && (
                <div>
                  Year: {dataStatus.dimensionCoverage.releaseYearCount} · Genre:{' '}
                  {dataStatus.dimensionCoverage.genreCount} · Area:{' '}
                  {dataStatus.dimensionCoverage.areaCount} · Missing:{' '}
                  {dataStatus.dimensionCoverage.missingDimensionsCount}
                </div>
              )}
            </div>
          )}
          <button
            type="button"
            onClick={handleEnrich}
            disabled={enriching}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold border border-[#111111] dark:border-[#FFE8A3] bg-[#FFE8A3] dark:bg-[#3D3519] text-[#111111] dark:text-[#FFE8A3] hover:bg-[#111111] hover:text-[#FFE8A3] dark:hover:bg-[#FFE8A3] dark:hover:text-[#111111] transition-colors cursor-pointer disabled:opacity-60"
          >
            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{enriching ? 'Enriching Dimensions...' : 'Enrich Dimensions & Metadata'}</span>
          </button>
        </div>

        <div className="bg-[#FFFFFF] dark:bg-[#1A1A18] border border-[#DDDCD5] dark:border-[#333330] p-6 space-y-4">
          <h2 className="font-display text-base font-bold text-[#111111] dark:text-[#E1DCC9]">
            Persistence & Controlled Deletion
          </h2>
          <p className="text-xs text-[#5C5C58] dark:text-[#A1A19A] leading-relaxed">
            Listening Data and Workspace deletion remain strictly separate. Clearing IndexedDB local drafts does not remove saved server data.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleClearLocalCache}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-[#DDDCD5] dark:border-[#333330] bg-[#FFFFFF] dark:bg-[#181816] text-[#111111] dark:text-[#E1DCC9] hover:bg-[#F5F4EF] dark:hover:bg-[#262623] cursor-pointer"
            >
              <Database className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Clear IndexedDB Cache</span>
            </button>
            <button
              type="button"
              onClick={handleClearListeningData}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-[#DC2626]/40 dark:border-[#F87171]/50 text-[#DC2626] dark:text-[#F87171] hover:bg-[#DC2626]/10 dark:hover:bg-[#F87171]/15 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Delete Listening Data</span>
            </button>
          </div>
        </div>
      </section>

      {/* Sync & Enrichment Job Log */}
      {jobs.length > 0 && (
        <section className="bg-[#FFFFFF] dark:bg-[#1A1A18] border border-[#DDDCD5] dark:border-[#333330]">
          <div className="px-6 py-4 border-b border-[#DDDCD5] dark:border-[#333330]">
            <h2 className="font-display text-sm font-bold text-[#111111] dark:text-[#E1DCC9]">Recent Ingestion & Enrichment Jobs</h2>
          </div>
          <div className="divide-y divide-[#ECEBE4] dark:divide-[#2A2A27]">
            {jobs.slice(0, 8).map((j) => (
              <div key={j.id} className="px-6 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="space-y-0.5">
                  <div className="font-medium text-[#111111] dark:text-[#E1DCC9]">{j.message}</div>
                  <div className="font-mono text-[11px] text-[#5C5C58] dark:text-[#A1A19A]">
                    {j.type} · {formatLocalDateTime(j.startedAt)}
                  </div>
                </div>
                <div className="font-mono text-xs text-[#111111] dark:text-[#E1DCC9] shrink-0">
                  {j.status} ({j.progress}%)
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </main>
  );
};
