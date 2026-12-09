---
stage: 5
title: Visualization System
version: 1.0
status: locked
last_verified: 2026-12-05
source_status: consolidated from recorded Stage 5 decisions; original specification file was not available for direct re-audit
---

# Stage 5. Visualization System

## Catalog principle
Open Visualization Catalog. Do not block a model merely because its use is unconventional. Block technical invalidity; warn about interpretive risks.

## Model categories and initial models
- **Comparison:** Bar, Lollipop
- **Composition:** Pie, Treemap
- **Distribution:** Histogram, Box Plot
- **Temporal:** Line, Area, Calendar Heatmap
- **Relationship:** Scatter, Network Graph
- **Hierarchy:** Tree, Sunburst
- **Flow:** Sankey, Chord
- **Multidimensional:** Radar, Parallel Coordinates

A model may belong to more than one category.

## Visual encoding
Support X, Y, Length, Size/Area, Color, Shape, Angle, Opacity, Connection, and Text. Model-specific encodings and controls remain explicit.

## Rendering lifecycle
Read configuration → fetch data → Data Engine output → map visual encodings → calculate layout → render.

States: Loading, Rendered, Empty, Partial, Warning, Error.

Rendering is deterministic where configuration and data are unchanged. Adaptive behavior must be explicit and documented.

## Interaction
Support relevant combinations of hover tooltips, selection, filtering, drill-down, zoom, and pan. Visualization interaction must not mutate source data.

## Integrity and accessibility
- Explicitly encode Zero, Missing, Unavailable, Unprocessed, and Error.
- Configure axes, scales, ranges, reference lines/bands, labels, legends, and tooltips.
- Warn about misleading scales and interpretive risks.
- Support color-safe palettes, sufficient contrast, keyboard interaction, and non-color encoding.

## Styling and export
Visualization styling is independent from the Application Design System. Users can configure design tokens, palettes, typography, labels, and layout.

Export PNG and SVG with controlled dimensions, quality, background, scope, and metadata. Export should preserve the visible composition.

## Architecture and quality
Use a standardized Visualization Model Contract and modular model implementations. Support configuration versioning, explicit migrations, layered validation, failure isolation, performance-aware rendering, and transparent data reduction.

Each model requires documentation, validation, and an accessible text description.
