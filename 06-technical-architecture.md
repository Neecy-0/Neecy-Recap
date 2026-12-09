---
stage: 6
title: Technical Architecture
version: 1.0
status: locked
last_verified: 2026-12-05
source_status: consolidated from the Stage 6 specification; 40 architecture decisions
---

# Stage 6. Technical Architecture

## Architecture baseline
- Modular Monolith with one primary serverless backend.
- Frontend: HTML, CSS, Vanilla JavaScript, ES Modules, SVG.
- Backend: Cloudflare Workers.
- Database: Neon PostgreSQL.
- Local persistence: IndexedDB.
- Primary scrobble source: ListenBrainz.
- Metadata: MusicBrainz; Cover Art Archive for artwork.
- GitHub and Wrangler for source control and deployment.
- Python is an optional supporting tool.
- Zero-cost operation is mandatory for core functionality.

## Frontend architecture
Modular client application: Application Shell, Dashboard, Explorer, Workbench, Inspector, Visualization Renderer, State Manager, API Client, Local Persistence, and Shared UI Components.

Use SPA routing with History API:
`/dashboard`, `/explorer`, `/workbench`, `/workbench/:workspaceId`.

Use ES Modules and lazy-load Explorer and Workbench where appropriate. No framework or bundler is mandated.

## Backend architecture
One Worker, separated into:
- API
- Application
- Domain
- Integration
- Persistence

Dependency direction follows these layers. Persistence is the database access boundary. Avoid circular dependencies and direct mutation of another module's internal state.

## Communication and API
REST over HTTPS, JSON, `/api/v1/`. Request-response is the initial model; no WebSocket requirement.

API contracts document method, path, parameters, request, response, status, validation, and errors. OpenAPI is the documentation format. Contract tests verify frontend/backend compatibility.

## Access and security
Single-owner private application. No registration or multi-user access in the initial scope. Private endpoints require authentication. Cloudflare Access is a candidate; final authentication method remains subject to technical verification.

Secrets stay in Cloudflare Worker Secrets or appropriate environment secret stores. Never hardcode credentials or log secrets/raw scrobble payloads. Use input validation and parameterized SQL.

## Provider integration
Use independent adapters for ListenBrainz, MusicBrainz, Cover Art Archive, and AI providers. Adapters isolate provider formats, rate limits, retries, and failures.

## Processing and persistence
- Server-side Data Engine handles filtering, aggregation, grouping, transformation, and metric calculations.
- Frontend handles visual encoding, layout, interaction, and SVG rendering.
- Sync and enrichment use resumable batches with persistent job state.
- Initial sync is manual. Progress uses polling.
- Operations are idempotent and transactionally consistent.
- Cache is layered, bounded by TTL, and invalidated when related data changes.

## State and workspace
Separate Application, Listening Data, Explorer, Workspace, UI, and Job State. Drafts use IndexedDB; explicit Save writes to Neon. Neon is the persistent authority.

## AI
AI is optional and context-based. Context Builder prepares relevant summaries from Data Engine outputs. AI has no direct database access and does not receive raw history by default. Observation, Interpretation, and Reflection are separate functions.

## Operations
- Development and Production configurations and data stores are isolated.
- Free-tier quotas and provider limits are monitored. Handle 429 with bounded backoff.
- Use structured JSON logs without sensitive payloads.
- Testing layers: Unit, Integration, Contract, E2E, Regression, and non-functional tests.
- Backups, workspace export, recovery, and deletion procedures are explicit.
- Use UTC for canonical timestamps; retain original source timestamps.
- Support desktop-first modern browsers and core mobile functions.
- Target WCAG 2.2 AA.
- Feature management is configuration-driven. Optional feature failure must not break core functions.
- Document architecture, APIs, modules, migrations, environments, deployment, rollback, and recovery.

## Technical decisions intentionally open
Final authentication method, numeric rate-limit thresholds, cache TTLs, batch sizes, database isolation/locking details, and exact free-tier quotas require implementation-time verification.
