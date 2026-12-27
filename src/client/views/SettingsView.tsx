import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Clock,
  Database,
  Download,
  Loader2,
  RefreshCw,
  Sparkles,
  Upload,
} from 'lucide-react';
import type { DataStatusSummary, ListenBrainzSyncMode, SyncCheckpoint, SyncJob } from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { formatLocalDate } from '../lib/time.ts';
import { clearAllLocalCache } from '../lib/idb.ts';
import { Button } from '../components/ui/Button.tsx';
import { Dialog } from '../components/ui/Dialog.tsx';
import { Field, inputClass, textareaClass } from '../components/ui/Field.tsx';
import { Segmented } from '../components/ui/Segmented.tsx';
import { StatusBadge } from '../components/ui/StatusBadge.tsx';
import { PageMasthead } from '../components/editorial.tsx';
import { AiSettingsSection } from '../components/settings/AiSettingsSection.tsx';

interface SettingsViewProps {
  theme: 'light' | 'dark' | 'system';
  setTheme: (t: 'light' | 'dark' | 'system') => void;
  onDataChanged: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

function formatShortDateTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(dt);
}

function formatTimeOnly(iso: string | null): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }).format(dt);
}

function jobTitle(job: SyncJob): string {
  if (job.type === 'listenbrainz_sync') return 'ListenBrainz sync';
  if (job.type === 'metadata_enrichment') return 'Metadata enrichment';
  return 'Scrobble import';
}

function jobDisplayMessage(job: SyncJob): string {
  if (job.status !== 'failed') return job.message;
  const raw = (job.message || '').trim();
  const when = formatTimeOnly(job.completedAt || job.startedAt);
  if (/fetch failed|network|unreachable|econn|timeout/i.test(raw)) {
    return `Sync failed: ListenBrainz could not be reached${when ? ` (${when})` : ''}.`;
  }
  if (/503|502|504|returned an error|rate/i.test(raw)) {
    return `Sync failed: ListenBrainz returned an error. Try again in a few minutes.`;
  }
  return raw ? `Sync failed: ${raw.replace(/^sync failed[:\s-]*/i, '')}` : 'Sync failed. The cause is unknown; your saved plays are unchanged.';
}

const CHAPTERS = [
  { id: 'chapter-source', index: '01', label: 'ListenBrainz' },
  { id: 'chapter-sample', index: '02', label: 'Sample archive' },
  { id: 'chapter-import', index: '03', label: 'Import scrobbles' },
  { id: 'chapter-metadata', index: '04', label: 'Metadata & retention' },
  { id: 'chapter-ai', index: '05', label: 'AI features' },
  { id: 'chapter-jobs', index: '06', label: 'Recent jobs' },
];

const ChapterMark: React.FC<{ index: string; title: string }> = ({ index, title }) => (
  <div className="pb-3 border-b border-border">
    <div className="flex items-baseline gap-3">
      <span className="font-mono text-[11px] leading-[14px] text-accent font-semibold tabular-nums">{index}</span>
      <h2 className="font-display text-[22px] leading-[26px] md:text-[26px] md:leading-[30px] font-semibold tracking-[-0.02em] text-ink">
        {title}
      </h2>
    </div>
  </div>
);

export const SettingsView: React.FC<SettingsViewProps> = ({
  theme,
  setTheme,
  onDataChanged,
  onNotify,
}) => {
  const [username, setUsername] = useState('');
  const [checkpoint, setCheckpoint] = useState<SyncCheckpoint | null>(null);
  const [dataStatus, setDataStatus] = useState<DataStatusSummary | null>(null);
  const [jobs, setJobs] = useState<SyncJob[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [enriching, setEnriching] = useState(false);
  const [syncOptionsOpen, setSyncOptionsOpen] = useState(false);
  const [usernameError, setUsernameError] = useState<string | null>(null);

  const [importFormat, setImportFormat] = useState<'csv' | 'json'>('csv');
  const [importContent, setImportContent] = useState('');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);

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
          onNotify(job.status === 'failed' ? jobDisplayMessage(job) : job.message, job.status === 'failed' ? 'error' : 'info');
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
    const trimmed = username.trim();
    if (!trimmed) {
      setUsernameError('Enter a ListenBrainz username to save.');
      return;
    }
    setUsernameError(null);
    try {
      const res = await api.updateSettings({ listenbrainzUsername: trimmed });
      setCheckpoint(res.activeCheckpoint);
      onNotify('Saved ListenBrainz username.');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not save the username. Try again.';
      setUsernameError(message);
      onNotify(message, 'error');
    }
  };

  const handleManualSync = async (mode: ListenBrainzSyncMode = 'smart') => {
    if (!username.trim()) {
      setUsernameError('Enter a ListenBrainz username before syncing.');
      return;
    }
    setUsernameError(null);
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
      const message =
        err instanceof Error ? `Sync failed: ${err.message}` : 'Sync failed. The cause is unknown; your saved plays are unchanged.';
      onNotify(message, 'error');
    }
  };

  const handleLoadSample = async () => {
    try {
      const res = await api.loadSampleArchive();
      setDataStatus(res.dataStatus);
      onDataChanged();
      onNotify(`Loaded ${res.inserted.toLocaleString()} sample plays (${res.duplicates} duplicates skipped).`);
      loadAll();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not load the sample archive. Try again.', 'error');
    }
  };

  const readFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      setImportContent(String(reader.result || ''));
      setImportError(null);
    };
    reader.onerror = () => setImportError('Could not read this file. Choose a CSV or JSON text file.');
    reader.readAsText(file);
  };

  const handleImport = async () => {
    if (!importContent.trim()) {
      setImportError('Add CSV or JSON content before importing.');
      return;
    }
    setImporting(true);
    setImportError(null);
    try {
      const res = await api.importScrobbles(importFormat, importContent);
      setDataStatus(res.dataStatus);
      setImportContent('');
      onDataChanged();
      onNotify(
        `Imported ${res.inserted.toLocaleString()} plays (${res.duplicates} duplicates, ${res.errors} errors).`
      );
      loadAll();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Import failed. Check the file format and try again.';
      setImportError(message);
      onNotify(message, 'error');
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
      onNotify(err instanceof Error ? err.message : 'Could not start metadata enrichment. Try again.', 'error');
    }
  };

  const handleClearLocalCache = async () => {
    setClearing(true);
    try {
      await clearAllLocalCache();
      setConfirmClearOpen(false);
      onNotify('Cleared local drafts. Server records remain intact.');
    } catch {
      onNotify('Could not clear local drafts. Check browser storage permissions and try again.', 'error');
    } finally {
      setClearing(false);
    }
  };

  const handleRetryJob = (job: SyncJob) => {
    if (job.type === 'metadata_enrichment') {
      void handleEnrich();
    } else {
      void handleManualSync('smart');
    }
  };

  const hasImportContent = importContent.trim().length > 0;

  return (
    <main id="main" className="w-full max-w-[1600px] mx-auto px-4 md:px-8 pt-2 md:pt-4 pb-12 flex-1">
      <PageMasthead
        index="05"
        section="Settings — colophon"
        title="Settings"
        deck="Connect your source, import plays, and control local drafts. Nothing here changes records already saved on the server."
        actions={
          <div className="flex items-center gap-2 shrink-0">
            <span className="hidden sm:inline font-mono text-[11px] text-ink-muted">Display</span>
            <Segmented
              ariaLabel="Display theme"
              value={theme}
              onChange={(value) => {
                setTheme(value);
                localStorage.setItem('neecap_theme', value);
                onNotify(`Theme set to ${value.charAt(0).toUpperCase() + value.slice(1)}.`);
              }}
              options={[
                { value: 'light', label: 'Light' },
                { value: 'dark', label: 'Dark' },
                { value: 'system', label: 'System' },
              ]}
            />
          </div>
        }
      />

      <div className="mt-6 md:mt-8 grid grid-cols-1 lg:grid-cols-[190px_minmax(0,1fr)] gap-6 lg:gap-10 items-start">
        <aside className="hidden lg:block sticky top-6" aria-label="Settings chapters">
          <div className="font-mono text-[11px] leading-[14px] text-ink-muted pb-2 border-b border-border">
            Chapters
          </div>
          <nav className="flex flex-col">
            {CHAPTERS.map((c) => (
              <a
                key={c.id}
                href={`#${c.id}`}
                className="group flex items-baseline gap-3 h-10 px-1 border-b border-border text-ink-muted hover:text-ink hover:bg-surface-muted"
              >
                <span className="font-mono text-[11px] tabular-nums w-5 group-hover:text-accent">{c.index}</span>
                <span className="text-[13px] font-medium">{c.label}</span>
              </a>
            ))}
          </nav>
        </aside>

        <div className="max-w-[1100px] min-w-0 space-y-8 md:space-y-10">

        {/* ListenBrainz */}
        <section className="pt-4 space-y-4">
          <div
            id="chapter-source"
            className="scroll-mt-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
          >
            <div className="min-w-0">
              <ChapterMark index="01" title="ListenBrainz" />
              <p className="mt-3 text-[13px] leading-[19px] text-ink-muted max-w-[62ch]">
                Neecap fetches listens from your public ListenBrainz profile. A scrobble is one logged play.
              </p>
            </div>
            <div className="shrink-0">
              {dataStatus?.lastSyncAt ? (
                <StatusBadge
                  tone={
                    dataStatus.lastSyncStatus === 'failed'
                      ? 'danger'
                      : dataStatus.lastSyncStatus === 'running'
                      ? 'warning'
                      : 'success'
                  }
                  label={`Last sync: ${formatShortDateTime(dataStatus.lastSyncAt)}`}
                />
              ) : (
                <StatusBadge tone="neutral" label="Not synced yet. Sync to fetch your latest plays." />
              )}
            </div>
          </div>

          <Field
            label="ListenBrainz username"
            htmlFor="settings-username"
            error={usernameError || undefined}
            helper="Example: rob"
          >
            <div className="flex flex-col sm:flex-row gap-3">
              <input
                id="settings-username"
                type="text"
                value={username}
                aria-invalid={usernameError ? true : undefined}
                aria-describedby={usernameError ? 'settings-username-error' : 'settings-username-helper'}
                onChange={(e) => {
                  setUsername(e.target.value);
                  if (usernameError) setUsernameError(null);
                }}
                placeholder="ListenBrainz username"
                className={`${inputClass} flex-1`}
              />
              <div className="flex gap-2">
                <Button variant="secondary" onClick={handleSaveUsername}>
                  Save username
                </Button>
                <Button
                  variant="primary"
                  loading={syncing}
                  iconLeft={!syncing ? <RefreshCw /> : undefined}
                  onClick={() => handleManualSync('smart')}
                  disabled={syncing}
                >
                  {syncing ? 'Syncing…' : 'Sync now'}
                </Button>
              </div>
            </div>
          </Field>

          <div className="border-t border-border pt-3">
            <button
              type="button"
              aria-expanded={syncOptionsOpen}
              onClick={() => setSyncOptionsOpen((v) => !v)}
              className="inline-flex items-center gap-1 min-h-11 md:min-h-9 px-2 -ml-2 rounded-[2px] text-[13px] font-medium text-ink-muted hover:text-ink hover:bg-surface-muted cursor-pointer"
            >
              More sync options
              <ChevronDown
                className={`w-4 h-4 transition-transform ${syncOptionsOpen ? 'rotate-180' : ''}`}
                aria-hidden="true"
              />
            </button>

            {syncOptionsOpen && (
              <div className="mt-2 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="quiet"
                    size="sm"
                    disabled={syncing}
                    onClick={() => handleManualSync('new_only')}
                  >
                    Sync new only
                  </Button>
                  <Button
                    variant="quiet"
                    size="sm"
                    disabled={syncing || Boolean(checkpoint?.historyExhausted)}
                    onClick={() => handleManualSync('older_batch')}
                  >
                    Fetch older (+1,000)
                  </Button>
                  <Button
                    variant="quiet"
                    size="sm"
                    disabled={syncing || Boolean(checkpoint?.historyExhausted)}
                    onClick={() => handleManualSync('full_history')}
                  >
                    Backfill all history
                  </Button>
                </div>
                {checkpoint && (
                  <div className="text-[12px] leading-[16px] font-mono text-ink-muted">
                    {checkpoint.oldestTs && checkpoint.newestTs
                      ? `Window: ${formatLocalDate(checkpoint.oldestTs)} – ${formatLocalDate(checkpoint.newestTs)} · ${
                          checkpoint.historyExhausted ? 'History complete' : 'Older history available'
                        }`
                      : 'No ListenBrainz cursor recorded yet.'}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Sample archive */}
        <section
          id="chapter-sample"
          className="scroll-mt-4 pt-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between sm:gap-6"
        >
          <div className="min-w-0 flex-1">
            <ChapterMark index="02" title="Sample archive" />
            <p className="mt-3 text-[13px] leading-[19px] text-ink-muted max-w-[62ch]">
              Load 30 days of sample plays to try every chart without a ListenBrainz account.
            </p>
          </div>
          <Button variant="secondary" iconLeft={<Download />} onClick={handleLoadSample}>
            Load 30-day sample
          </Button>
        </section>

        {/* Import scrobbles */}
        <section id="chapter-import" className="scroll-mt-4 pt-4 space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
            <div className="min-w-0">
              <ChapterMark index="03" title="Import scrobbles" />
              <p className="mt-3 text-[13px] leading-[19px] text-ink-muted max-w-[62ch]">
                Paste a file or drop it below. CSV columns: <span className="font-mono">timestamp, artist, track, album</span>{' '}
                (ISO-8601 or Unix seconds).
              </p>
            </div>
            <Segmented
              ariaLabel="Import file format"
              value={importFormat}
              onChange={(value) => setImportFormat(value)}
              options={[
                { value: 'csv', label: 'CSV' },
                { value: 'json', label: 'JSON' },
              ]}
            />
          </div>

          <div className="space-y-2">
            <label
              htmlFor="settings-import-file"
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                const file = e.dataTransfer.files?.[0];
                if (file) readFile(file);
              }}
              className={`flex flex-col items-center justify-center gap-2 min-h-24 px-4 py-4 border border-dashed rounded-[2px] text-center cursor-pointer ${
                dragActive ? 'border-accent bg-accent-soft' : 'border-border-strong bg-surface-muted hover:bg-surface'
              }`}
            >
              <Upload className="w-4 h-4 text-ink-muted" aria-hidden="true" />
              <span className="text-[13px] font-medium text-ink">Drop a CSV or JSON file, or choose one</span>
              <span className="text-[12px] leading-[16px] text-ink-muted">Files stay in this browser until you import.</span>
              <input
                id="settings-import-file"
                ref={fileInputRef}
                type="file"
                accept=".csv,.json,.txt"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) readFile(file);
                  e.target.value = '';
                }}
              />
            </label>
          </div>

          <Field
            label="File content"
            htmlFor="settings-import-content"
            error={importError || undefined}
            helper={hasImportContent ? undefined : 'Add CSV or JSON content to enable importing.'}
          >
            <textarea
              id="settings-import-content"
              rows={5}
              value={importContent}
              aria-invalid={importError ? true : undefined}
              onChange={(e) => {
                setImportContent(e.target.value);
                if (importError) setImportError(null);
              }}
              placeholder={
                importFormat === 'csv'
                  ? '2026-12-07T20:15:00Z,Ryuichi Sakamoto,andata,async'
                  : '[{"listened_at":"2026-12-07T20:15:00Z","artist":"Ryuichi Sakamoto","track":"andata","album":"async"}]'
              }
              className={textareaClass}
            />
          </Field>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-[12px] leading-[16px] text-ink-muted">
              {importFormat === 'csv' ? 'CSV format selected.' : 'JSON format selected.'}
            </span>
            <Button
              variant="primary"
              loading={importing}
              disabled={!hasImportContent || importing}
              onClick={handleImport}
            >
              {importing ? 'Importing…' : 'Import scrobbles'}
            </Button>
          </div>
        </section>

        {/* Enrichment + Retention */}
        <section id="chapter-metadata" className="scroll-mt-4 pt-4">
          <ChapterMark index="04" title="Metadata & retention" />
          <div className="mt-5 grid grid-cols-1 lg:grid-cols-2 gap-6 lg:gap-8">
          <div className="space-y-4">
            <div>
              <h3 className="font-display text-[17px] leading-[22px] font-semibold text-ink">Enrichment</h3>
              <p className="mt-1.5 text-[13px] leading-[19px] text-ink-muted">
                Adds release year, genre, area, and artwork from ListenBrainz, MusicBrainz, Cover Art Archive, and
                TheAudioDB. Missing values stay marked, never guessed.
              </p>
            </div>
            {dataStatus && (
              <div className="space-y-1 text-[12px] leading-[16px] font-mono text-ink-muted tabular-nums">
                <div>
                  Available {dataStatus.metadataAvailableCount.toLocaleString()} · Pending{' '}
                  {dataStatus.metadataPendingCount.toLocaleString()} · Unavailable{' '}
                  {dataStatus.metadataUnavailableCount.toLocaleString()} · Errors{' '}
                  {dataStatus.metadataErrorCount.toLocaleString()}
                </div>
                {dataStatus.dimensionCoverage && (
                  <div>
                    Year {dataStatus.dimensionCoverage.releaseYearCount.toLocaleString()} · Genre{' '}
                    {dataStatus.dimensionCoverage.genreCount.toLocaleString()} · Area{' '}
                    {dataStatus.dimensionCoverage.areaCount.toLocaleString()} · Missing{' '}
                    {dataStatus.dimensionCoverage.missingDimensionsCount.toLocaleString()}
                  </div>
                )}
              </div>
            )}
            <Button
              variant="secondary"
              loading={enriching}
              iconLeft={!enriching ? <Sparkles /> : undefined}
              onClick={handleEnrich}
            >
              {enriching ? 'Enriching metadata…' : 'Enrich metadata'}
            </Button>
          </div>

          <div className="space-y-4 lg:border-l lg:border-border lg:pl-8">
            <div>
              <h3 className="font-display text-[17px] leading-[22px] font-semibold text-ink">Retention</h3>
              <p className="mt-1.5 text-[13px] leading-[19px] text-ink-muted">
                Listening records are a permanent archive. Raw scrobbles stay as the source of record and cannot be
                deleted from the app. Clearing local drafts does not remove saved server data.
              </p>
            </div>
            <Button
              variant="danger"
              iconLeft={<Database />}
              onClick={() => setConfirmClearOpen(true)}
            >
              Clear local cache
            </Button>
          </div>
          </div>
        </section>

        {/* AI Module */}
        <section id="chapter-ai" className="scroll-mt-4 pt-4">
          <ChapterMark index="05" title="AI features" />
          <AiSettingsSection onDataChanged={onDataChanged} onNotify={onNotify} />
        </section>

        {/* Jobs */}
        {jobs.length > 0 && (
          <section id="chapter-jobs" className="scroll-mt-4 pt-4">
            <ChapterMark index="06" title="Recent jobs" />
            <div className="mt-4 bg-surface border border-border divide-y divide-border">
              {jobs.slice(0, 8).map((j) => {
                const failed = j.status === 'failed';
                const done = j.status === 'completed';
                const running = j.status === 'running' || j.status === 'queued';
                return (
                  <div key={j.id} className="px-4 md:px-5 py-3 flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <span
                        className={`mt-0.5 shrink-0 ${failed ? 'text-danger' : done ? 'text-success' : 'text-ink-muted'}`}
                        aria-hidden="true"
                      >
                        {failed ? (
                          <AlertCircle className="w-4 h-4" />
                        ) : done ? (
                          <CheckCircle2 className="w-4 h-4" />
                        ) : running ? (
                          <Clock className="w-4 h-4" />
                        ) : (
                          <Loader2 className="w-4 h-4" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <div className="text-[13px] leading-[18px] font-medium text-ink">
                          {jobTitle(j)} · {failed ? 'failed' : done ? 'completed' : j.status}
                        </div>
                        <div className="mt-0.5 text-[12px] leading-[16px] text-ink-muted break-words">
                          {jobDisplayMessage(j)}
                        </div>
                        <div className="mt-0.5 text-[12px] leading-[16px] font-mono text-ink-muted">
                          {formatShortDateTime(j.startedAt)}
                        </div>
                      </div>
                    </div>
                    {failed && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => handleRetryJob(j)}
                        disabled={syncing || enriching}
                      >
                        Retry sync
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}
        </div>
      </div>

      <Dialog
        open={confirmClearOpen}
        title="Clear local cache?"
        description="Local drafts stored in this browser are removed. Server records stay intact."
        onClose={() => setConfirmClearOpen(false)}
        footer={
          <>
            <Button variant="secondary" data-autofocus onClick={() => setConfirmClearOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={clearing} onClick={handleClearLocalCache}>
              {clearing ? 'Clearing…' : 'Clear local cache'}
            </Button>
          </>
        }
      />
    </main>
  );
};

