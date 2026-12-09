---
stage: 3
title: Data Architecture & Data Contract
version: 1.0
status: locked
last_verified: 2026-12-05
source_status: consolidated from the Stage 3 specification
---

# Stage 3. Data Architecture & Data Contract

## Data layers
- **Raw Data:** immutable source record, preserving original fields, payload, provenance, and ingestion time.
- **Normalized Data:** internal Neecap representation used by the Data Engine.
- Raw records remain available as the source of truth for normalization and reprocessing.

## Core records and entities
- Raw Scrobble
- Normalized Scrobble
- Source
- Artist
- Album
- Track

Scrobbles reference internal entity IDs. External IDs are retained when available. Matching names or titles alone do not prove entity identity.

## Dimensions
Time, Artist, Album, Track, Music Metadata, and Source.

## Metrics
Total Scrobbles, Unique Artists, Unique Albums, Unique Tracks, Listening Days, First Listen, Last Listen, Listening Frequency, and Artist/Album/Track Share.

Scrobble count is not listening duration. Do not infer duration from event count.

## Aggregations
Count, Distinct Count, Sum, Average, Median, Min, and Max.

## Transformations
Grouping, Time Bucketing, Sorting, Ranking, Percentage/Share, Cumulative, Difference, and Moving Average.

## Filters and time scopes
Filters support Artist, Album, Track, metadata, and Source, with Include/Exclude and typed conditions. Time ranges support absolute dates and relative periods, including 1, 3, 5, 7, and 30 days and 12 months.

## Integrity and semantics
Distinguish:
- Duplicate
- Zero
- Missing
- Unavailable
- Unprocessed
- Error

Use source scrobble ID as the primary deduplication key when available. If absent, use strict matching rules. Never silently truncate data or disguise source/API limits.

## Processing requirements
Ingestion, normalization, entity resolution, and analysis require validation. API limits must be respected. Processing must be incremental and resumable where applicable.

## Boundary
Stage 3 defines data concepts and processing contracts. Physical database schema and persistence details belong to Stage 7.
