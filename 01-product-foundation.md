---
stage: 1
title: Product Foundation
version: 1.0
status: locked
last_verified: 2026-12-05
source_status: consolidated from the Stage 1 specification
---

# Stage 1. Product Foundation

## Product identity
Neecap Music is a personal music-data exploration and visualization platform. It turns listening scrobbles into data that users can inspect, compare, explore, and compose visually.

## Product purpose
Support three orientations:
- **Recognition:** identify listening patterns and changes.
- **Exploration:** examine relationships through dimensions, metrics, filters, transformations, and visualizations.
- **Reflection:** use findings as material for personal reflection without automated psychological conclusions.

## Target and operating model
- Personal, single-user, non-commercial.
- One data owner. Multi-user and SaaS are outside the initial scope.
- Zero-cost operation is mandatory. Core functions must not require paid subscriptions or a payment card.

## Product principles
- Data Integrity
- Exploratory Freedom
- Visual Diversity
- Configurability
- Modularity
- Interpretability
- Personal Reflection

Guiding principle: **Analytical Integrity, Editorial Freedom.** Visual expression is flexible; data representation must remain honest.

## Scope
Included: scrobble ingestion, data processing, exploration, configurable visualizations, workspaces, editorial composition, persistence, export, and optional AI analysis.

Outside the initial focus: music playback/distribution, social networking, gamification, music recommendation as the core function, personality diagnosis, rigid recap-only reporting, and multi-user SaaS.

## Data sources
- ListenBrainz is the primary scrobble source.
- MusicBrainz provides music metadata.
- Cover Art Archive is a candidate artwork source.
- CSV/open-format import is a planned alternative ingestion path.
- No core dependency on paid API access or premium plans.
- Last.fm is not a primary source under the access constraints recorded during product definition.

## AI position
AI is optional and sits above the Data Engine. It explains or interprets calculated results; it does not replace numerical computation or become the source of numerical truth.

Three functions:
- Observation
- Interpretation
- Reflection

AI receives relevant summaries through a Context Builder, not raw listening history by default. No unsupported causal claims or personality diagnosis. Core product functions remain available without AI.

## Product acceptance boundary
Neecap succeeds when users retain control over the questions, data scope, transformations, visual model, and presentation, while the application preserves data integrity and explains limitations.
