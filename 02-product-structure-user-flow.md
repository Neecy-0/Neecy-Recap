---
stage: 2
title: Product Structure & User Flow
version: 1.0
status: locked
last_verified: 2026-12-05
source_status: consolidated from recorded Stage 2 decisions; original specification file was not available for direct re-audit
---

# Stage 2. Product Structure & User Flow

## Main navigation
`Dashboard | Data Explorer | Workbench`

Settings is a supporting application area. The contextual Editor is not a main navigation destination.

## Dashboard
- Dashboard is a summary page, not a composition workspace.
- Initial date scope: last 7 calendar days, independently configurable.
- Initial content: Listening Activity bar chart; Most Active Hour circular bar chart; Top Artist, Top Track, and Top Album; Recent Listening; Data Status.
- Dashboard visualizations are predefined and compact. Dashboard does not use the freeform Workbench canvas.

## Data Explorer
- Independent space for configuring and examining data.
- Users choose dimensions, metrics, aggregations, transformations, filters, and visualization.
- Changes in Explorer do not mutate existing Workbench blocks.
- `Add to Workbench` explicitly transfers the selected visualization configuration.

## Workbench
- Starts blank. No starter blocks or default visualizations.
- Supports multiple named, independent workspaces.
- Each workspace stores blocks, positions, sizes, data configuration, canvas settings, styles, and annotations.
- Workspace actions: create, rename, duplicate, delete, save, and open.
- Visualizations can be created directly in Workbench or transferred from Explorer. Both paths are equal.

## Editor
- Contextual Inspector Panel on the right side of Workbench.
- Its content changes according to the selected canvas, visualization, editorial block, annotation, group, or multi-selection.

## State boundaries
Keep these states separate:
- Listening Data
- Exploration State
- Workspace State

Draft workspace changes are stored locally in IndexedDB. Saving to Neon is explicit. Store declarative configuration, not rendered output.

## Data synchronization and metadata
- Initial synchronization is manual through `Sync Now`.
- Incremental sync and deduplication are required.
- Failed sync must preserve previously valid data.
- Metadata enrichment is automatic but must not guess. Attribute states: Pending, Available, Unavailable, Error.
- Data changes rerender visualizations without silently changing their presentation configuration or explicit data scope.

## Data-state semantics
Zero, Missing, Unavailable, Unprocessed, and Error are distinct states. The interface must not collapse them into one empty value.
