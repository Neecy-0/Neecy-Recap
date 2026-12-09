---
stage: 4
title: Workbench & Editor Specification
version: 1.0
status: locked
last_verified: 2026-12-05
source_status: consolidated from recorded Stage 4 decisions; original specification file was not available for direct re-audit
---

# Stage 4. Workbench & Editor Specification

## Canvas
- Freeform Canvas with Grid Assistance.
- Grid is not rigid. Snap to Grid is optional.
- Bounded canvas with zoom and pan.
- Canvas dimensions support presets and custom values.

## Blocks
Two independent block families:
- **Visualization Blocks:** data-driven visual models.
- **Editorial Blocks:** titles, subtitles, descriptive text, notes, annotations, and additional legends.

Blocks can be moved, resized, duplicated, deleted, and selected. Multi-selection supports group movement and resizing.

## Composition tools
- Alignment
- Distribution
- Spacing
- Layer ordering
- Persistent grouping

## Inspector
A contextual, fixed right-side panel. Contexts include Canvas, Visualization, Editorial, Annotation, Group, and Multi-selection.

Visualization configuration sections:
1. Data Source
2. Dimensions
3. Metrics
4. Aggregation & Transformation
5. Visualization Model
6. Data Scope & Filters

Editorial configuration covers typography, color, alignment, spacing, background, transparency, border, padding, dimensions, and position.

## Workspace lifecycle
Create, rename, duplicate, delete, save, and open named workspaces. Show Saved, Unsaved Changes, and Saving states.

Drafts use IndexedDB. Explicit Save persists configuration to Neon.

## Editing history
Undo/Redo covers canvas and workspace configuration. It does not undo changes to Listening Data.

## Interaction
Support direct manipulation and keyboard shortcuts. Drag-and-drop must not be the only way to perform an action.
