---
document: Neecap Masterplan
version: 1.0
status: consolidated baseline
last_verified: 2026-12-05
scope: Stages 1-9 and current Stage 10 decisions
---

# NEECAP MASTERPLAN

## Purpose
Single entry point for AI agents and contributors. This file provides project identity, stage map, dependencies, decision authority, and current status. Detailed requirements live in the nine stage files.

## Product identity
Neecap Music is a personal, single-user, non-commercial music scrobble data exploration and visualization platform.

**Purpose:** recognize listening patterns, explore relationships in listening data, and support personal reflection.

**Non-goals:** music playback/distribution, social network, gamification, multi-user SaaS, rigid recap-only reporting, and personality diagnosis.

**Hard constraint:** zero-cost operation. Core functions must not require paid subscriptions or a payment card.

## Core principles
Data Integrity; Exploratory Freedom; Visual Diversity; Configurability; Modularity; Interpretability; Personal Reflection.

Guiding principle: **Analytical Integrity, Editorial Freedom.**

## Technology baseline
HTML, CSS, Vanilla JavaScript, ES Modules, SVG, Cloudflare Workers, Neon PostgreSQL, IndexedDB, ListenBrainz, MusicBrainz, Cover Art Archive candidate, GitHub, Wrangler, and optional Python tooling.

AI is optional. Cloudflare Workers AI is the initial candidate; Gemini and Groq remain alternatives subject to free-tier and no-payment-card verification.

## Stage index
Read the stage file relevant to the task. Read dependency documents only where the relevant stage points to them.

| Stage | Document | Primary scope | Main dependencies |
|---|---|---|---|
| 1 | `stages/01-product-foundation.md` | Product identity, goals, constraints, data sources, AI position | None |
| 2 | `stages/02-product-structure-user-flow.md` | Dashboard, Explorer, Workbench, state boundaries, user flow | 1 |
| 3 | `stages/03-data-architecture-data-contract.md` | Raw/normalized data, entities, dimensions, metrics, transforms | 1 |
| 4 | `stages/04-workbench-editor.md` | Canvas, blocks, Inspector, workspace editing | 2, 3 |
| 5 | `stages/05-visualization-system.md` | Catalog, models, encodings, rendering, export, validation | 3, 4 |
| 6 | `stages/06-technical-architecture.md` | Runtime, layers, APIs, integrations, security, deployment | 1-5 |
| 7 | `stages/07-database-persistence.md` | PostgreSQL, IndexedDB, entities, migrations, integrity | 3, 6 |
| 8 | `stages/08-ui-ux-specification.md` | Application shell, Dashboard, Explorer, Workbench, responsive UI | 2, 4, 5, 6 |
| 9 | `stages/09-implementation-planning.md` | Work groups, sequence, vertical slices, tests, milestones | 1-8 |

## Decision authority
1. A later, explicitly approved revision supersedes an earlier decision only within its stated scope.
2. Locked decisions are binding.
3. Proposed or Open items are not implementation requirements.
4. When documents conflict, stop the affected work and raise a Change Request. Do not silently choose.
5. Stage specifications define product and technical requirements. Stage 10 governance documents define how agents collaborate and change those requirements.
6. This Masterplan is an index and consolidated overview. The relevant stage file is the detailed source for its scope.

## Cross-stage invariants
- Raw source data is preserved; normalized data is used for internal processing.
- Scrobble count is not listening duration.
- Zero, Missing, Unavailable, Unprocessed, and Error remain distinct.
- Data Engine owns numerical calculations; visualization renderer owns visual encoding/layout/rendering.
- AI does not replace calculations, access the database directly, or receive raw history by default.
- Explorer changes do not silently mutate Workbench blocks.
- Workspace saves declarative configuration, not rendered output.
- IndexedDB stores drafts; Neon is persistent authority; saving is explicit.
- Provider integrations use adapters.
- Optional features must not break core functionality.
- No mandatory paid service for core functionality.

## Stage 10 current decisions
Stage 10 is Implementation & Validation. Current approved decisions:

- **10.1 Clean-Slate Implementation:** rebuild on `Legacy/v.1`; preserve repository and Git history; keep `main` unchanged; inspect external configuration before removing old source contents.
- **10.2 Project Structure:** approved baseline places frontend assets under `public/`, Worker code under `src/worker/`, database migrations under `database/`, tests under `tests/`, and engineering documentation under `docs/`.
- **10.2.1 Shared code:** `public/js/shared/` is the single shared-code source imported by browser modules and Worker code. Shared code must be browser/Worker compatible and safe for public access.
- **10.2.2 Routing:** Cloudflare Assets serves frontend; SPA fallback serves application routes; `/api/*` runs through the Worker first. API unknown routes return JSON 404.
- **10.2.3 Provider integrations:** provider-specific adapters; contracts cover input, output, errors, rate limits, retries, and configuration. AI Context Builder remains in `src/worker/ai/`; AI provider adapters remain in `integrations/ai/`.
- **10.2.4 CI/CD:** separate CI, Development deployment, and Production deployment workflows. Development follows successful CI. Production requires explicit release approval. Development and Production databases/secrets are separate.
- **10.2.5 Directory baseline:** approved as the Stage 10.2 directory structure. Its exact file-level contents are implementation details unless separately locked.

Stage 10.3 is in progress. Multi-Agent Governance Architecture is locked as a requirement. The exact frozen-file locations and full `AGENTS.md` content are not yet approved.

## Current implementation branch
`Legacy/v.1` is the rebuild branch. `main` remains unchanged until explicit approval.

## Open items that require verification
Authentication method; exact Cloudflare routing configuration and Wrangler compatibility; free-tier quotas and provider terms; batch sizes and rate-limit thresholds; cache TTLs; database transaction/isolation details; exact AI provider availability; and deployment secrets/bindings.

## Source and consolidation note
Stages 1, 3, 6, 7, 8, and 9 were consolidated from available specifications. Stage 2, 4, and 5 were reconstructed from recorded locked decisions because their original specification files were not available in the current project file set. Before treating this version as a fully source-audited release, compare those three files against their original approved specifications if recovered.
