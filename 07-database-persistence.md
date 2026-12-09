---
stage: 7
title: Database & Persistence Specification
version: 1.0
status: locked
last_verified: 2026-12-05
source_status: consolidated from the Stage 7 specification
---

# Stage 7. Database & Persistence

## Persistence model
Hybrid persistence:
- Neon PostgreSQL is the authoritative persistent store.
- IndexedDB stores local drafts, temporary changes, cache, and recovery state.
- Saving a workspace to Neon is explicit.
- Clearing local cache does not delete persistent data.

## Relational entities
Core entities:
- Raw Scrobble
- Normalized Scrobble
- Source
- Artist
- Album
- Track

Use internal UUIDs. External provider IDs are stored separately. Artist-Track, Album-Track, and Artist-Album relationships use bridge tables where required.

## Raw and normalized records
Raw Scrobble stores source ID, nullable source scrobble ID, raw JSON payload, and ingestion timestamp. Raw records are immutable.

Normalized Scrobble references the raw record and source, has a nullable track reference, canonical UTC listening timestamp, original timestamp, normalization timestamp, and processing status.

## Metadata
Metadata attributes are stored separately from entity identity. External IDs, provenance, and attribute-level states are retained. States include Pending, Available, Unavailable, and Error.

## Workspace persistence
Store declarative workspace and visualization configuration, not rendered output. Preserve block configuration, layout, styles, annotations, and relevant canvas settings.

## Jobs and processing
Persist sync and enrichment job state and checkpoints to support resumable processing.

## Integrity and concurrency
- Enforce referential integrity.
- Use transactions for logical operations.
- Make ingestion and retries idempotent.
- Use optimistic concurrency for workspace updates.
- Prevent silent overwrite on conflict.
- Keep enrichment failure isolated from valid scrobble persistence.

## Indexes and migrations
Use query-oriented indexes. Keep ordered, version-controlled SQL migrations in Git and track applied migrations in `schema_migrations`.

## IndexedDB stores
Initial stores:
- `workspace_drafts`
- `block_drafts`
- `ui_preferences`
- `local_cache`
- `recovery_state`

## Lifecycle and recovery
Use layered cache with explicit invalidation. Define backup, recovery, and controlled deletion. Do not automatically delete primary listening data based on age. Listening Data and Workspace deletion remain separate.
