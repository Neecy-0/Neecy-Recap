---
stage: 8
title: UI/UX Specification
version: 1.0
status: locked
last_verified: 2026-12-05
source_status: consolidated from the Stage 8 specification, including recorded dashboard revision
---

# Stage 8. UI/UX Specification

## Design direction
- Application interface: Swiss Style.
- Initial accent: `#FFF6E0`.
- Initial typeface: Inter.
- Principle: **Structured Interface, Expressive Visualization**.
- Application Design System and Visualization Design System are independent.

## Application shell
One horizontal top bar:
`NEECAP. | Dashboard | Data Explorer | Workbench | Settings`

No permanent navigation sidebar.

## Dashboard
Dashboard is a summary interface, not a freeform canvas. Its composition is flexible; a 12-column grid is a reference, not a mandatory constraint.

Initial content:
- Listening Activity Bar Chart as the dominant visualization.
- Most Active Hour Circular Bar Chart as a smaller visualization.
- Top Artist, Top Track, and Top Album as equal items.
- Recent Listening and Data Status below the main composition.
- Initial range: Last 7 Days, independently configurable.

## Data Explorer
- Left configuration panel and right exploration area.
- Progressive configuration and immediate feedback.
- Explicit `Add to Workbench` action.
- Explorer changes do not silently mutate saved Workbench blocks.

## Workbench
- Canvas with a permanent fixed Inspector on the right.
- Freeform composition and configurable canvas.
- Contextual Inspector for canvas and selected objects.
- Workspace selector and lifecycle actions.

## Inspector configuration
Visualization groups:
1. Data Source
2. Dimensions
3. Metrics
4. Aggregation & Transformation
5. Visualization Model
6. Visual Encoding

Use progressive disclosure, validation, and immediate updates.

## Editorial and annotations
Support Editorial Blocks and standalone or attached annotations. Users control typography, color, alignment, spacing, background, transparency, border, padding, and placement.

## Feedback and persistence
Show contextual feedback, top-bar status, and non-blocking notifications. Distinguish saved, unsaved, saving, loading, empty, partial, warning, and error states.

Drafts remain local in IndexedDB until explicit Save to Neon.

## Responsive and accessibility
Desktop-first. Tablet and mobile retain core functions. Mobile Workbench uses Canvas View and Inspector View.

Target WCAG 2.2 AA: keyboard support, alternatives to drag-and-drop, focus management, contrast, non-color semantics, and reduced motion.
