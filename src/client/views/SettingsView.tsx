import React, { useEffect, useState } from 'react';
import { Database, Download, RefreshCw, Sparkles, Trash2, Upload } from 'lucide-react';
import type { DataStatusSummary, ListenBrainzSyncMode, SyncCheckpoint, SyncJob } from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { clearAllLocalCache } from '../lib/idb.ts';

interface SettingsViewProps {
  onDataChanged: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({ onDataChanged, onNotify }) => {
  const [username, setUsername] = useState('');
  const [checkpoint, setCheckpoint] = useState<SyncCheckpoint | null>(null);
  const [dataStatus, setDataStatus] = useState<DataStatusSummary | null>(null);
  const [jobs, setJobs] = useState<SyncJob[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [enriching, setEnriching] = useState(false);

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
      const res = await api.updateSettings({ listenbrainzUsername: username.trim() });
      setCheckpoint(res.activeCheckpoint);
      onNotify('Saved ListenBrainz username.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save settings', 'error');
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
    <main className="max-w-[1100px] mx-auto px-4 md:px-8 py-8 space-y-8">
      <div className="pb-6 border-b border-[#DDDCD5]">
        <h1 className="font-display text-2xl font-bold text-[#111111]">Settings & Ingestion</h1>
        <p className="mt-1 text-sm text-[#5C5C58]">
          Zero-cost personal scrobble ingestion, MusicBrainz enrichment, and explicit persistence controls.
        </p>
      </div>

      {/* ListenBrainz Synchronization */}
      <section className="bg-[#FFFFFF] border border-[#DDDCD5] p-6 space-y-4">
        <div>
          <h2 className="font-display text-base font-bold text-[#111111]">
            ListenBrainz Source (Primary)
          </h2>
          <p className="text-xs text-[#5C5C58] mt-0.5">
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
            className="flex-1 px-3 py-2 text-sm bg-[#F5F4EF] border border-[#DDDCD5]"
          />
          <button
            type="button"
            onClick={handleSaveUsername}
            className="px-4 py-2 text-xs font-medium border border-[#DDDCD5] bg-[#FFFFFF] hover:bg-[#F5F4EF] cursor-pointer whitespace-nowrap"
          >
            Save Username
          </button>
          <button
            type="button"
            onClick={() => handleManualSync('smart')}
            disabled={syncing}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold bg-[#111111] text-[#FFFFFF] hover:bg-[#2F2F2D] disabled:opacity-60 cursor-pointer whitespace-nowrap"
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
              className="px-3 py-1.5 text-xs font-medium border border-[#DDDCD5] bg-[#F5F4EF] hover:bg-[#FFE8A3] disabled:opacity-60 cursor-pointer whitespace-nowrap"
            >
              Sync New Only
            </button>
            <button
              type="button"
              onClick={() => handleManualSync('older_batch')}
              disabled={syncing || checkpoint?.historyExhausted}
              className="px-3 py-1.5 text-xs font-medium border border-[#DDDCD5] bg-[#F5F4EF] hover:bg-[#FFE8A3] disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              Fetch Older (+1,000)
            </button>
            <button
              type="button"
              onClick={() => handleManualSync('full_history')}
              disabled={syncing || checkpoint?.historyExhausted}
              className="px-3 py-1.5 text-xs font-medium border border-[#111111] bg-[#FFE8A3] text-[#111111] hover:bg-[#F5E9C8] disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              Backfill All History
            </button>
          </div>

          {checkpoint && (
            <div className="text-[11px] font-mono text-[#5C5C58]">
              {checkpoint.oldestTs && checkpoint.newestTs ? (
                <>
                  Window: {new Date(checkpoint.oldestTs * 1000).toISOString().slice(0, 10)} →{' '}
                  {new Date(checkpoint.newestTs * 1000).toISOString().slice(0, 10)} ·{' '}
                  {checkpoint.historyExhausted ? 'History complete' : 'Older history available'}
                </>
              ) : (
                'No ListenBrainz cursor recorded yet'
              )}
            </div>
          )}
        </div>

        <div className="pt-3 border-t border-[#DDDCD5] flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-[#5C5C58]">
            Need immediate test records? Load the deterministic 30-day sample archive.
          </div>
          <button
            type="button"
            onClick={handleLoadSample}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#FFE8A3] border border-[#111111] text-[#111111] cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Load Sample Archive</span>
          </button>
        </div>
      </section>

      {/* CSV / JSON Import */}
      <section className="bg-[#FFFFFF] border border-[#DDDCD5] p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-bold text-[#111111]">
              CSV / JSON Scrobble Import
            </h2>
            <p className="text-xs text-[#5C5C58] mt-0.5">
              CSV columns: <span className="font-mono">timestamp,artist,track,album</span> (ISO-8601 or Unix seconds)
            </p>
          </div>
          <div className="inline-flex border border-[#DDDCD5] p-0.5">
            {(['csv', 'json'] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                onClick={() => setImportFormat(fmt)}
                className={`px-3 py-1 text-xs font-mono cursor-pointer ${
                  importFormat === fmt ? 'bg-[#FFE8A3] font-semibold text-[#111111]' : 'text-[#5C5C58]'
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
          className="w-full p-3 text-xs font-mono bg-[#F5F4EF] border border-[#DDDCD5]"
        />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="inline-flex items-center gap-2 text-xs text-[#5C5C58] cursor-pointer hover:text-[#111111]">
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
            className="px-4 py-2 text-xs font-semibold bg-[#111111] text-[#FFFFFF] cursor-pointer disabled:opacity-60"
          >
            {importing ? 'Importing...' : 'Ingest Scrobbles'}
          </button>
        </div>
      </section>

      {/* Metadata Enrichment & Persistence Controls */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="bg-[#FFFFFF] border border-[#DDDCD5] p-6 space-y-4">
          <h2 className="font-display text-base font-bold text-[#111111]">
            Metadata &amp; Dimension Enrichment
          </h2>
          <p className="text-xs text-[#5C5C58] leading-relaxed">
            Populates Release Year, Main/Sub Genre, and Area via ListenBrainz bulk metadata lookup (50 MBIDs/call) plus MusicBrainz 1 req/sec fallback without guessing.
          </p>
          {dataStatus && (
            <div className="space-y-1 text-xs font-mono text-[#5C5C58]">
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
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold border border-[#111111] bg-[#FFE8A3] text-[#111111] cursor-pointer disabled:opacity-60"
          >
            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{enriching ? 'Enriching Dimensions...' : 'Enrich Dimensions & Metadata'}</span>
          </button>
        </div>

        <div className="bg-[#FFFFFF] border border-[#DDDCD5] p-6 space-y-4">
          <h2 className="font-display text-base font-bold text-[#111111]">
            Persistence & Controlled Deletion
          </h2>
          <p className="text-xs text-[#5C5C58] leading-relaxed">
            Listening Data and Workspace deletion remain strictly separate. Clearing IndexedDB local drafts does not remove saved server data.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleClearLocalCache}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-[#DDDCD5] hover:bg-[#F5F4EF] cursor-pointer"
            >
              <Database className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Clear IndexedDB Cache</span>
            </button>
            <button
              type="button"
              onClick={handleClearListeningData}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-[#DC2626]/40 text-[#DC2626] hover:bg-[#DC2626]/10 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Delete Listening Data</span>
            </button>
          </div>
        </div>
      </section>

      {/* Sync & Enrichment Job Log */}
      {jobs.length > 0 && (
        <section className="bg-[#FFFFFF] border border-[#DDDCD5]">
          <div className="px-6 py-4 border-b border-[#DDDCD5]">
            <h2 className="font-display text-sm font-bold text-[#111111]">Recent Ingestion & Enrichment Jobs</h2>
          </div>
          <div className="divide-y divide-[#ECEBE4]">
            {jobs.slice(0, 8).map((j) => (
              <div key={j.id} className="px-6 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="space-y-0.5">
                  <div className="font-medium text-[#111111]">{j.message}</div>
                  <div className="font-mono text-[11px] text-[#5C5C58]">
                    {j.type} · {j.startedAt.slice(0, 19).replace('T', ' ')} UTC
                  </div>
                </div>
                <div className="font-mono text-xs text-[#111111] shrink-0">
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
