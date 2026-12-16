import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import type {
  BookletGenerateRequest,
  DataQueryConfig,
  ListenBrainzSyncMode,
  ScrobbleSortColumn,
  ScrobbleSortDirection,
  TimePreset,
  WorkspaceConfig,
} from './src/shared/types.ts';
import {
  generateBookletReport,
  getBookletAvailablePeriods,
} from './src/server/domain/booklet/bookletService.ts';
import { store } from './src/server/persistence/store.ts';
import {
  computeDashboardSummary,
  computeDataStatus,
  executeDataQuery,
  getPaginatedScrobbles,
} from './src/server/domain/dataEngine.ts';
import {
  fetchListenBrainzListens,
  fetchListenBrainzMetadataBatch,
  generateSampleArchive,
} from './src/server/integrations/listenbrainz.ts';
import { lookupMusicBrainzRecording } from './src/server/integrations/musicbrainz.ts';
import {
  lookupTheAudioDbAlbumCover,
  lookupTheAudioDbArtistImage,
} from './src/server/integrations/theaudiodb.ts';
import { getNeonStatus } from './src/server/persistence/neonSync.ts';

const app = express();
app.use(express.json({ limit: '5mb' }));

// Health check
app.get('/api/v1/health', (_req, res) => {
  res.json({ ok: true, service: 'neecap-music', version: '2.0.0' });
});

app.get('/api/v1/neon-status', (_req, res) => {
  res.json(getNeonStatus());
});

// Dashboard summary (with one-time lazy TheAudioDB artwork caching for active top entities)
app.get('/api/v1/dashboard', async (req, res) => {
  const preset = (req.query.preset as TimePreset) || '7d';
  const startDate = typeof req.query.startDate === 'string' ? req.query.startDate : undefined;
  const endDate = typeof req.query.endDate === 'string' ? req.query.endDate : undefined;
  const tz = typeof req.query.tz === 'string' ? req.query.tz : undefined;
  let summary = computeDashboardSummary(preset, startDate, endDate, tz);
  let refreshedArtwork = false;

  if (summary.topArtist) {
    const artistKey = summary.topArtist.name.trim().toLowerCase();
    const matchingArtists = store
      .getArtists()
      .filter((a) => a.name.trim().toLowerCase() === artistKey);
    const hasImage = matchingArtists.some((a) => Boolean(a.imageWideUrl || a.imageUrl));
    const anyChecked = matchingArtists.some((a) => Boolean(a.imageCheckedAt));
    const targetArtist = matchingArtists.find((a) => Boolean(a.mbid)) ?? matchingArtists[0];
    if (targetArtist && !hasImage && !anyChecked) {
      const art = await lookupTheAudioDbArtistImage(targetArtist.name, targetArtist.mbid, {
        skipRateLimitWait: true,
      });
      store.updateArtistArtwork(targetArtist.name, {
        imageUrl: art.imageUrl,
        imageWideUrl: art.imageWideUrl,
        mbid: art.artistMbid,
      });
      refreshedArtwork = true;
    }
  }

  if (summary.topAlbum && !summary.topAlbum.coverArtUrl) {
    const albumKey = summary.topAlbum.name.trim().toLowerCase();
    const artistKey = summary.topAlbum.artistName.trim().toLowerCase();
    const artistsById = new Map(store.getArtists().map((a) => [a.id, a]));
    const matchingAlbums = store.getAlbums().filter((al) => {
      const arName = al.artistId ? artistsById.get(al.artistId)?.name.trim().toLowerCase() : '';
      return al.title.trim().toLowerCase() === albumKey && arName === artistKey;
    });
    const hasCover = matchingAlbums.some((al) => Boolean(al.coverArtUrl));
    const anyChecked = matchingAlbums.some((al) => Boolean(al.coverArtCheckedAt));
    const targetAlbum = matchingAlbums[0];
    if (targetAlbum && !hasCover && !anyChecked) {
      const albumArt = await lookupTheAudioDbAlbumCover(
        summary.topAlbum.artistName,
        summary.topAlbum.name,
        { skipRateLimitWait: true }
      );
      store.updateAlbumArtwork(targetAlbum.title, summary.topAlbum.artistName, {
        coverArtUrl: albumArt.coverArtUrl,
      });
      refreshedArtwork = true;
    }
  }

  if (refreshedArtwork) {
    summary = computeDashboardSummary(preset, startDate, endDate, tz);
  }

  res.json(summary);
});

// Paginated & Sortable Full Scrobble History
app.get('/api/v1/scrobbles', (req, res) => {
  const rawPage = Number(req.query.page);
  const rawPageSize = Number(req.query.pageSize);
  const allowedSizes = [10, 15, 30, 50] as const;
  const pageSize = allowedSizes.includes(rawPageSize as 10 | 15 | 30 | 50)
    ? (rawPageSize as 10 | 15 | 30 | 50)
    : 10;
  const allowedCols: ScrobbleSortColumn[] = ['timestamp', 'track', 'artist', 'album', 'metadata'];
  const sortBy = allowedCols.includes(req.query.sortBy as ScrobbleSortColumn)
    ? (req.query.sortBy as ScrobbleSortColumn)
    : 'timestamp';
  const sortDir: ScrobbleSortDirection = req.query.sortDir === 'asc' ? 'asc' : 'desc';

  res.json(
    getPaginatedScrobbles({
      page: Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1,
      pageSize,
      sortBy,
      sortDir,
    })
  );
});

// Data Engine Query
app.post('/api/v1/query', (req, res) => {
  const config = req.body as DataQueryConfig;
  if (!config || !config.dimension || !config.metric) {
    return res.status(400).json({ error: 'Invalid query configuration: dimension and metric are required.' });
  }
  const result = executeDataQuery(config);
  res.json(result);
});

// Data Status
app.get('/api/v1/data-status', (_req, res) => {
  res.json(computeDataStatus());
});

// ListenBrainz Incremental & Paginated Sync (async job with polling)
app.post('/api/v1/scrobbles/sync', async (req, res) => {
  const username =
    (typeof req.body?.username === 'string' ? req.body.username.trim() : '') ||
    store.getSettings().listenbrainzUsername;
  const mode = (req.body?.mode as ListenBrainzSyncMode) || 'smart';
  const requestedPageSize = typeof req.body?.pageSize === 'number' ? req.body.pageSize : 200;
  const pageSize = Math.min(Math.max(requestedPageSize, 50), 500);
  const maxPages =
    typeof req.body?.maxPages === 'number'
      ? Math.min(Math.max(req.body.maxPages, 1), 50)
      : mode === 'full_history'
      ? 40
      : mode === 'older_batch'
      ? 5
      : mode === 'new_only'
      ? 1
      : 3;

  if (!username) {
    return res.status(400).json({
      error: 'ListenBrainz username is required. Set it in Settings or pass it in the sync request.',
    });
  }

  store.updateSettings({ listenbrainzUsername: username });
  const job = store.createJob(
    'listenbrainz_sync',
    `Starting ${mode.replace('_', ' ')} sync for ${username}...`
  );

  const paceRateLimit = async (remaining: number | null, resetIn: number | null) => {
    if (remaining !== null && remaining <= 1 && resetIn !== null && resetIn > 0) {
      await new Promise((r) => setTimeout(r, Math.min(8000, (resetIn + 1) * 1000)));
    } else {
      await new Promise((r) => setTimeout(r, 250));
    }
  };

  (async () => {
    let totalProcessed = 0;
    let totalInserted = 0;
    let totalDuplicates = 0;
    let totalErrors = 0;

    try {
      let checkpoint = store.getSyncCheckpoint(username);

      // 1. Forward incremental pass: fetch strictly newer listens (> newestTs)
      if (checkpoint.newestTs !== null && mode !== 'older_batch') {
        const minTs = checkpoint.newestTs;
        let forwardMaxTs: number | undefined = undefined;
        let forwardPages = 0;

        while (forwardPages < 10) {
          forwardPages++;
          if (forwardMaxTs !== undefined && forwardMaxTs <= minTs) break;

          const page = await fetchListenBrainzListens(username, {
            count: 500,
            minTs,
            maxTs: forwardMaxTs,
          });

          if (page.rawCount === 0) break;

          const resBatch = store.ingestScrobbleBatch(page.listens);
          totalProcessed += page.listens.length;
          totalInserted += resBatch.inserted;
          totalDuplicates += resBatch.duplicates;
          totalErrors += resBatch.errors;

          const updatedNewest =
            page.newestTs !== null
              ? Math.max(checkpoint.newestTs ?? 0, page.newestTs)
              : checkpoint.newestTs;

          checkpoint = store.updateSyncCheckpoint(username, {
            newestTs: updatedNewest,
          });

          store.updateJob(job.id, {
            progress: 15,
            processedCount: totalProcessed,
            insertedCount: totalInserted,
            duplicateCount: totalDuplicates,
            errorCount: totalErrors,
            message: `Checking new listens... (${totalInserted} new)`,
          });

          if (page.rawCount < 500 || page.oldestTs === null || page.oldestTs <= minTs) {
            break;
          }
          forwardMaxTs = page.oldestTs;
          await paceRateLimit(page.rateLimitRemaining, page.rateLimitResetIn);
        }
      }

      // 2. Initial fetch OR backward pagination pass (< oldestTs)
      const shouldPaginateBackward =
        checkpoint.newestTs === null ||
        ((mode === 'smart' || mode === 'older_batch' || mode === 'full_history') &&
          !checkpoint.historyExhausted);

      if (shouldPaginateBackward) {
        let cursorMaxTs: number | undefined = checkpoint.oldestTs ?? undefined;
        let pagesFetched = 0;

        while (pagesFetched < maxPages) {
          pagesFetched++;
          const page = await fetchListenBrainzListens(username, {
            count: pageSize,
            maxTs: cursorMaxTs,
          });

          if (page.rawCount === 0) {
            checkpoint = store.updateSyncCheckpoint(username, {
              historyExhausted: true,
            });
            break;
          }

          const resBatch = store.ingestScrobbleBatch(page.listens);
          totalProcessed += page.listens.length;
          totalInserted += resBatch.inserted;
          totalDuplicates += resBatch.duplicates;
          totalErrors += resBatch.errors;

          const nextNewest =
            checkpoint.newestTs === null
              ? page.newestTs
              : page.newestTs !== null
              ? Math.max(checkpoint.newestTs, page.newestTs)
              : checkpoint.newestTs;

          const nextOldest =
            checkpoint.oldestTs === null
              ? page.oldestTs
              : page.oldestTs !== null
              ? Math.min(checkpoint.oldestTs, page.oldestTs)
              : checkpoint.oldestTs;

          const reachedEnd = page.rawCount < pageSize || page.oldestTs === null;

          checkpoint = store.updateSyncCheckpoint(username, {
            newestTs: nextNewest,
            oldestTs: nextOldest,
            historyExhausted: reachedEnd,
          });

          const progressPct = reachedEnd
            ? 95
            : Math.min(95, Math.round(15 + (pagesFetched / maxPages) * 80));

          store.updateJob(job.id, {
            progress: progressPct,
            processedCount: totalProcessed,
            insertedCount: totalInserted,
            duplicateCount: totalDuplicates,
            errorCount: totalErrors,
            message: `Page ${pagesFetched}/${maxPages}: ${totalInserted} new scrobbles ingested...`,
          });

          if (reachedEnd || page.oldestTs === null || (cursorMaxTs !== undefined && page.oldestTs >= cursorMaxTs)) {
            break;
          }

          cursorMaxTs = page.oldestTs;
          await paceRateLimit(page.rateLimitRemaining, page.rateLimitResetIn);
        }
      }

      // 3. Fast bulk dimension enrichment (Release Year, Genre, Area) for newly synced MBIDs
      const mbidsToEnrich = Array.from(
        new Set(
          store
            .getNormalizedScrobbles()
            .filter(
              (s) =>
                s.recordingMbid &&
                (!s.releaseYear || !s.mainGenre || !s.area)
            )
            .map((s) => s.recordingMbid!)
            .slice(0, 250)
        )
      );
      if (mbidsToEnrich.length > 0) {
        store.updateJob(job.id, {
          progress: 92,
          message: `Enriching release year, genre & area for ${mbidsToEnrich.length} recordings...`,
        });
        const metaMap = await fetchListenBrainzMetadataBatch(mbidsToEnrich);
        store.applyBulkRecordingMetadata(metaMap);
      }

      // 4. Fetch artist artwork from TheAudioDB for top un-checked artists
      const artistPlayCounts = new Map<string, number>();
      for (const s of store.getNormalizedScrobbles()) {
        if (s.artistId) artistPlayCounts.set(s.artistId, (artistPlayCounts.get(s.artistId) ?? 0) + 1);
      }
      const artistsForArtwork = store
        .getArtists()
        .filter((a) => !a.imageCheckedAt && !a.imageWideUrl && !a.imageUrl)
        .sort((a, b) => (artistPlayCounts.get(b.id) ?? 0) - (artistPlayCounts.get(a.id) ?? 0))
        .slice(0, 5);
      if (artistsForArtwork.length > 0) {
        store.updateJob(job.id, {
          progress: 97,
          message: `Fetching artist cover art via TheAudioDB (${artistsForArtwork.length} artists)...`,
        });
        for (const artist of artistsForArtwork) {
          const art = await lookupTheAudioDbArtistImage(artist.name, artist.mbid);
          store.updateArtistArtwork(artist.id, {
            imageUrl: art.imageUrl,
            imageWideUrl: art.imageWideUrl,
            mbid: art.artistMbid,
          });
        }
      }

      const now = new Date().toISOString();
      store.updateSettings({ lastSyncAt: now });

      const historyNote = checkpoint.historyExhausted
        ? 'History complete.'
        : 'More older history available.';

      store.updateJob(job.id, {
        status: 'completed',
        progress: 100,
        processedCount: totalProcessed,
        insertedCount: totalInserted,
        duplicateCount: totalDuplicates,
        errorCount: totalErrors,
        message:
          totalProcessed === 0
            ? `Up to date for ${username} (0 new listens). ${historyNote}`
            : `Synced ${totalProcessed} listens (${totalInserted} new, ${totalDuplicates} duplicates skipped). ${historyNote}`,
        completedAt: now,
      });
    } catch (err) {
      store.updateJob(job.id, {
        status: 'failed',
        progress: 100,
        processedCount: totalProcessed,
        insertedCount: totalInserted,
        duplicateCount: totalDuplicates,
        errorCount: totalErrors + 1,
        message: err instanceof Error ? err.message : 'ListenBrainz sync failed.',
        completedAt: new Date().toISOString(),
      });
    }
  })();

  res.status(202).json({ job });
});

// Load sample archive (explicit user action for local exploration)
app.post('/api/v1/scrobbles/sample', (_req, res) => {
  const sampleRecords = generateSampleArchive();
  const result = store.ingestScrobbleBatch(sampleRecords);
  const now = new Date().toISOString();
  store.updateSettings({ lastSyncAt: now });
  res.json({
    inserted: result.inserted,
    duplicates: result.duplicates,
    errors: result.errors,
    dataStatus: computeDataStatus(),
  });
});

// CSV / JSON manual scrobble import
app.post('/api/v1/scrobbles/import', (req, res) => {
  const { format, content } = req.body as { format?: 'csv' | 'json'; content?: string };
  if (!content || typeof content !== 'string') {
    return res.status(400).json({ error: 'Import content is required.' });
  }

  const parsedItems: Parameters<typeof store.ingestScrobbleBatch>[0] = [];
  let parseErrors = 0;

  if (format === 'json') {
    try {
      const arr = JSON.parse(content);
      if (!Array.isArray(arr)) {
        return res.status(400).json({ error: 'JSON import must be an array of scrobble objects.' });
      }
      for (const row of arr) {
        const artistName = String(row.artist || row.artist_name || '').trim();
        const trackName = String(row.track || row.track_name || '').trim();
        const albumName = row.album || row.release_name ? String(row.album || row.release_name).trim() : null;
        const tsRaw = row.listened_at || row.timestamp || row.date;
        const dt = typeof tsRaw === 'number' ? new Date(tsRaw * 1000) : new Date(String(tsRaw || ''));
        if (!artistName || !trackName || Number.isNaN(dt.getTime())) {
          parseErrors++;
          continue;
        }
        parsedItems.push({
          sourceId: 'json',
          sourceScrobbleId: row.id ? String(row.id) : null,
          rawPayload: row,
          artistName,
          trackName,
          albumName,
          listenedAtUtc: dt.toISOString(),
          originalTimestamp: String(tsRaw),
          metadataStatus: 'Pending',
        });
      }
    } catch {
      return res.status(400).json({ error: 'Malformed JSON payload.' });
    }
  } else {
    // CSV: expected header or columns: timestamp,artist,track,album
    const lines = content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const startIdx = lines[0]?.toLowerCase().includes('artist') ? 1 : 0;
    for (let i = startIdx; i < lines.length; i++) {
      const cols = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
      if (cols.length < 3) {
        parseErrors++;
        continue;
      }
      const [tsRaw, artistName, trackName, albumName] = cols;
      const dt = /^\d+$/.test(tsRaw) ? new Date(Number(tsRaw) * 1000) : new Date(tsRaw);
      if (!artistName || !trackName || Number.isNaN(dt.getTime())) {
        parseErrors++;
        continue;
      }
      parsedItems.push({
        sourceId: 'csv',
        sourceScrobbleId: null,
        rawPayload: { line: lines[i] },
        artistName,
        trackName,
        albumName: albumName || null,
        listenedAtUtc: dt.toISOString(),
        originalTimestamp: tsRaw,
        metadataStatus: 'Pending',
      });
    }
  }

  const result = store.ingestScrobbleBatch(parsedItems);
  res.json({
    inserted: result.inserted,
    duplicates: result.duplicates,
    errors: result.errors + parseErrors,
    dataStatus: computeDataStatus(),
  });
});

// Bulk ListenBrainz + MusicBrainz + TheAudioDB metadata, dimension & artwork enrichment
app.post('/api/v1/scrobbles/enrich', async (_req, res) => {
  const allNorm = store.getNormalizedScrobbles();
  const bulkMbids = Array.from(
    new Set(
      allNorm
        .filter((s) => s.recordingMbid && (!s.releaseYear || !s.mainGenre || !s.area))
        .map((s) => s.recordingMbid!)
    )
  ).slice(0, 500);

  const pendingFallback = allNorm
    .filter(
      (s) =>
        s.metadataStatus === 'Pending' ||
        (!s.recordingMbid && (!s.releaseYear || !s.mainGenre || !s.area))
    )
    .slice(0, 8);

  const artistPlayCounts = new Map<string, number>();
  const albumPlayCounts = new Map<string, number>();
  for (const s of allNorm) {
    if (s.artistId) artistPlayCounts.set(s.artistId, (artistPlayCounts.get(s.artistId) ?? 0) + 1);
    if (s.albumId) albumPlayCounts.set(s.albumId, (albumPlayCounts.get(s.albumId) ?? 0) + 1);
  }
  const artistsMap = new Map(store.getArtists().map((a) => [a.id, a]));

  const artistsForArtwork = store
    .getArtists()
    .filter((a) => !a.imageCheckedAt && !a.imageWideUrl && !a.imageUrl)
    .sort((a, b) => (artistPlayCounts.get(b.id) ?? 0) - (artistPlayCounts.get(a.id) ?? 0))
    .slice(0, 10);

  const albumsForArtwork = store
    .getAlbums()
    .filter((al) => !al.coverArtUrl && !al.coverArtCheckedAt && !al.mbid)
    .sort((a, b) => (albumPlayCounts.get(b.id) ?? 0) - (albumPlayCounts.get(a.id) ?? 0))
    .slice(0, 5);

  const totalWork =
    bulkMbids.length +
    pendingFallback.length +
    artistsForArtwork.length +
    albumsForArtwork.length;
  const job = store.createJob(
    'metadata_enrichment',
    totalWork === 0
      ? 'All scrobbles already have metadata, dimensions, and artwork populated.'
      : `Enriching ${bulkMbids.length} mapped recordings, ${pendingFallback.length} MusicBrainz fallbacks, and ${artistsForArtwork.length + albumsForArtwork.length} TheAudioDB artworks...`
  );

  if (totalWork === 0) {
    store.updateJob(job.id, { status: 'completed', progress: 100, completedAt: new Date().toISOString() });
    return res.json({ job: store.getJob(job.id) });
  }

  (async () => {
    let enriched = 0;
    let errors = 0;
    const hasArtworkWork = artistsForArtwork.length + albumsForArtwork.length > 0;
    const maxNonArtPct = hasArtworkWork ? 75 : 99;

    try {
      // Phase 1: Fast bulk ListenBrainz lookup (50 MBIDs/request)
      if (bulkMbids.length > 0) {
        const metaMap = await fetchListenBrainzMetadataBatch(bulkMbids);
        const applied = store.applyBulkRecordingMetadata(metaMap);
        enriched += applied;
        store.updateJob(job.id, {
          progress: pendingFallback.length > 0 ? Math.round(maxNonArtPct * 0.5) : maxNonArtPct,
          processedCount: bulkMbids.length,
          insertedCount: enriched,
          message: `Resolved dimensions for ${metaMap.size} recordings across ${applied} scrobbles...`,
        });
      }

      // Phase 2: MusicBrainz fallback (1 req/sec) for unmapped / pending tracks
      for (let i = 0; i < pendingFallback.length; i++) {
        const s = pendingFallback[i];
        const result = await lookupMusicBrainzRecording(s);
        store.updateScrobbleMetadata(s.id, result);
        if (result.metadataStatus === 'Error') errors++;
        else enriched++;
        const base = bulkMbids.length > 0 ? Math.round(maxNonArtPct * 0.5) : 0;
        const span = maxNonArtPct - base;
        store.updateJob(job.id, {
          progress: Math.min(maxNonArtPct, Math.round(base + ((i + 1) / pendingFallback.length) * span)),
          processedCount: bulkMbids.length + i + 1,
          insertedCount: enriched,
          errorCount: errors,
        });
        if (i < pendingFallback.length - 1) {
          await new Promise((r) => setTimeout(r, 1100));
        }
      }

      // Phase 3: TheAudioDB Artist & Album Cover Art enrichment
      const artworkTotal = artistsForArtwork.length + albumsForArtwork.length;
      if (artworkTotal > 0) {
        let artDone = 0;
        const basePct = bulkMbids.length + pendingFallback.length > 0 ? maxNonArtPct : 10;
        for (const artist of artistsForArtwork) {
          const art = await lookupTheAudioDbArtistImage(artist.name, artist.mbid);
          store.updateArtistArtwork(artist.id, {
            imageUrl: art.imageUrl,
            imageWideUrl: art.imageWideUrl,
            mbid: art.artistMbid,
          });
          if (art.found) enriched++;
          artDone++;
          store.updateJob(job.id, {
            progress: Math.min(99, Math.round(basePct + (artDone / artworkTotal) * (99 - basePct))),
            processedCount: bulkMbids.length + pendingFallback.length + artDone,
            insertedCount: enriched,
            message: `Fetched artist artwork via TheAudioDB (${artDone}/${artworkTotal})...`,
          });
        }
        for (const album of albumsForArtwork) {
          const artistName = (album.artistId ? artistsMap.get(album.artistId)?.name : '') || '';
          if (artistName) {
            const albumArt = await lookupTheAudioDbAlbumCover(artistName, album.title);
            store.updateAlbumArtwork(album.id, artistName, { coverArtUrl: albumArt.coverArtUrl });
            if (albumArt.found) enriched++;
          }
          artDone++;
          store.updateJob(job.id, {
            progress: Math.min(99, Math.round(basePct + (artDone / artworkTotal) * (99 - basePct))),
            processedCount: bulkMbids.length + pendingFallback.length + artDone,
            insertedCount: enriched,
            message: `Fetched album cover fallback via TheAudioDB (${artDone}/${artworkTotal})...`,
          });
        }
      }

      store.updateJob(job.id, {
        status: 'completed',
        progress: 100,
        message: `Enrichment finished (${enriched} updates applied, ${errors} error).`,
        completedAt: new Date().toISOString(),
      });
    } catch (err) {
      store.updateJob(job.id, {
        status: 'failed',
        progress: 100,
        message: err instanceof Error ? err.message : 'Enrichment failed.',
        completedAt: new Date().toISOString(),
      });
    }
  })();

  res.status(202).json({ job });
});

// Controlled deletion of listening data
app.delete('/api/v1/scrobbles', (_req, res) => {
  store.clearListeningData();
  res.json({ ok: true, dataStatus: computeDataStatus() });
});

// Jobs polling
app.get('/api/v1/jobs', (_req, res) => {
  res.json({ jobs: store.getJobs() });
});

app.get('/api/v1/jobs/:jobId', (req, res) => {
  const job = store.getJob(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  res.json({ job });
});

// Settings
app.get('/api/v1/settings', (_req, res) => {
  const settings = store.getSettings();
  const activeCheckpoint = settings.listenbrainzUsername
    ? store.getSyncCheckpoint(settings.listenbrainzUsername)
    : null;
  res.json({ settings, activeCheckpoint });
});

app.put('/api/v1/settings', (req, res) => {
  const updated = store.updateSettings(req.body ?? {});
  const activeCheckpoint = updated.listenbrainzUsername
    ? store.getSyncCheckpoint(updated.listenbrainzUsername)
    : null;
  res.json({ settings: updated, activeCheckpoint });
});

// Workspaces (explicit Neon/server persistence + optimistic concurrency)
app.get('/api/v1/workspaces', (_req, res) => {
  res.json({ workspaces: store.listWorkspaces() });
});

app.post('/api/v1/workspaces', (req, res) => {
  const { id, name, canvas, blocks } = req.body as Partial<WorkspaceConfig>;
  const ws = store.createWorkspace({
    id,
    name: name || 'Untitled Workspace',
    canvas,
    blocks,
  });
  res.status(201).json({ workspace: ws });
});

app.get('/api/v1/workspaces/:id', (req, res) => {
  const ws = store.getWorkspace(req.params.id);
  if (!ws) return res.status(404).json({ error: 'Workspace not found' });
  res.json({ workspace: ws });
});

app.put('/api/v1/workspaces/:id', (req, res) => {
  const { name, expectedVersion, canvas, blocks } = req.body as {
    name: string;
    expectedVersion: number;
    canvas: WorkspaceConfig['canvas'];
    blocks: WorkspaceConfig['blocks'];
  };
  const result = store.saveWorkspace(req.params.id, {
    name,
    expectedVersion,
    canvas,
    blocks,
  });

  if (!result.ok) {
    if (result.reason === 'not_found') {
      return res.status(404).json({ error: 'Workspace not found' });
    }
    return res.status(409).json({
      error: `Version conflict: expected ${expectedVersion}, server is at ${result.currentVersion}.`,
      currentVersion: result.currentVersion,
    });
  }

  res.json({ workspace: result.workspace });
});

app.delete('/api/v1/workspaces/:id', (req, res) => {
  const deleted = store.deleteWorkspace(req.params.id);
  if (!deleted) return res.status(404).json({ error: 'Workspace not found' });
  res.json({ ok: true });
});

// Booklet editorial report endpoints (on-demand generation, Asia/Makassar reporting authority)
app.get('/api/v1/booklet/periods', (_req, res) => {
  res.json(getBookletAvailablePeriods());
});

app.post('/api/v1/booklet/generate', (req, res) => {
  try {
    const body = (req.body || {}) as Partial<BookletGenerateRequest>;
    if (!body.reportType || typeof body.year !== 'number') {
      return res.status(400).json({ error: 'reportType and numeric year are required.' });
    }
    const report = generateBookletReport({
      reportType: body.reportType,
      year: body.year,
      week: typeof body.week === 'number' ? body.week : undefined,
      month: typeof body.month === 'number' ? body.month : undefined,
    });
    res.json(report);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to generate Booklet report.',
    });
  }
});

// SSRF-safe artwork proxy for Booklet client-side PNG/PDF rendering without canvas CORS taint
const ALLOWED_ARTWORK_HOSTS = new Set([
  'coverartarchive.org',
  'archive.org',
  'www.theaudiodb.com',
  'r2.theaudiodb.com',
]);

app.get('/api/v1/booklet/image-proxy', async (req, res) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  if (!rawUrl) return res.status(400).json({ error: 'Missing url parameter' });

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return res.status(400).json({ error: 'Invalid URL' });
  }

  if (parsed.protocol !== 'https:') {
    return res.status(400).json({ error: 'Only HTTPS URLs are permitted' });
  }

  const host = parsed.hostname.toLowerCase();
  const allowed =
    ALLOWED_ARTWORK_HOSTS.has(host) ||
    host.endsWith('.archive.org') ||
    host.endsWith('.coverartarchive.org');
  if (!allowed) {
    return res.status(403).json({ error: 'Artwork host not allowlisted' });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const upstream = await fetch(parsed.toString(), {
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'User-Agent': 'NeecapMusic/2.0 (Booklet Export)' },
    });
    if (!upstream.ok) {
      return res.status(502).json({ error: `Upstream returned ${upstream.status}` });
    }
    const finalHost = new URL(upstream.url).hostname.toLowerCase();
    const finalAllowed =
      ALLOWED_ARTWORK_HOSTS.has(finalHost) ||
      finalHost.endsWith('.archive.org') ||
      finalHost.endsWith('.coverartarchive.org');
    if (!finalAllowed) {
      return res.status(403).json({ error: 'Redirect target not allowlisted' });
    }

    const contentType = upstream.headers.get('content-type') || 'image/jpeg';
    if (!contentType.startsWith('image/')) {
      return res.status(415).json({ error: 'Upstream response is not an image' });
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.byteLength > 2 * 1024 * 1024) {
      return res.status(413).json({ error: 'Artwork exceeds 2MB limit' });
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(buf);
  } catch {
    res.status(502).json({ error: 'Failed to fetch artwork' });
  } finally {
    clearTimeout(timer);
  }
});

// API 404 JSON catch-all (Stage 10.2.2)
app.all('/api/*', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found' });
});

async function startServer() {
  const port = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Neecap Music server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
