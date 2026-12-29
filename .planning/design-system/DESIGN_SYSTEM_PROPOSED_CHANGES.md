# Proposed changes to DESIGN_SYSTEM.md (OV0, not yet approved)

`DESIGN_SYSTEM.md` is unchanged. Nothing here applies until the owner approves it in writing; `OV1` then copies the approved items into it.
Ratios below were computed with the WCAG relative-luminance formula (sRGB). `L*` is CIE lightness, a better guide to how far apart two dark fills look.

## P1. Depth ladder (replaces the values in §2.1)

| Token | Now | Proposed | L* now → proposed |
|---|---|---|---|
| `--bg-canvas` (page) | `#111115` | `#0B0B0E` | 5.2 → 3.1 |
| `--bg-chrome` (rail, tree, top bar, table heads) | `#0B0B0E` | `#15151B` panel | 3.1 → 7.0 |
| `--bg-surface` (side panels, drawers) | `#18181F` | `#15151B` panel | 8.5 → 7.0 |
| `--bg-inset` (fields), new `--bg-object` (board cards only) | `#18181F` | `#1F1F27` object | 8.5 → 12.1 |
| `--bg-raised`, `--bg-selected`, `--bg-floating` | `#18181F` / `#21212A` | `#2A2A34` raised | 8.5–13.1 → 17.4 |
| `--border-subtle` | `#262630` | `#34343F` hairline | 15.5 → 22.1 |
| `--border-frame` | `#383844` | `#44444F` | |
| `--border-control` | `#6F6F7E` | **`#767686`** | |
| `--media-stage` | `#050505` | unchanged | |

### Measured surface steps

| Pair | Ratio | | Pair | Ratio |
|---|---|---|---|---|
| canvas → panel | 1.08 | | canvas → object | 1.20 |
| panel → object | 1.11 | | canvas → raised | 1.38 |
| object → raised | 1.15 | | canvas → hairline | 1.60 |

Today the largest step from the page is 1.18 (`#111115` → `#21212A`); proposed it is 1.38. **Canvas → panel alone is only 1.08**, so a panel that meets the page always carries the hairline (1.48 on panel). Tone alone is not the separator anywhere.

### Two values that differ from the starting set in the brief, and why

| Token | Starting value | Problem | Proposed |
|---|---|---|---|
| `--border-control` | `#6F6F7E` | 2.87:1 on `#2A2A34`, under the 3:1 of §8 (a field in a menu or dialog) | `#767686`: 4.40 / 4.07 / 3.67 / 3.18 |
| `--fg-muted` | `#8A8A99` | 4.18:1 on `#2A2A34`, under 4.5:1 | `#9494A3`: 6.57 / 6.08 / 5.47 / 4.75 |

(Columns: canvas / panel / object / raised.)

### Text and status on the new surfaces

| Token | canvas | panel | object | raised |
|---|---|---|---|---|
| `--fg-primary #F0F0F5` | 17.3 | 16.0 | 14.4 | 12.5 |
| `--fg-secondary #A1A1B0` | 7.7 | 7.1 | 6.4 | 5.6 |
| `--accent-text #8B95F2` (also focus ring) | 7.2 | 6.7 | 6.0 | 5.2 |
| `--status-urgent-fg #FF7A59` | 7.7 | 7.1 | 6.4 | 5.5 |

On a 14% tint over `--raised`, three status foregrounds fall under 4.5:1. Proposed:

| Token | Now (over raised tint) | Proposed (ratio on canvas/panel/object/raised tint) |
|---|---|---|
| `--status-progress-fg` | `#C084FC` (4.24) | `#CD9BFD` (7.57 / 6.75 / 6.00 / 5.18) |
| `--status-info-fg` | `#60A5FA` (4.40) | `#7AB2FB` (7.40 / 6.66 / 5.87 / 5.11) |
| `--status-neutral-fg` | `#A1A1AA` (4.32) | `#B0B0B9` (7.54 / 6.72 / 5.99 / 5.14) |

Solids are unchanged. `--accent-bg #5E6AD2` with white text stays at 4.70. The token contrast test of §9 is extended to the four new surfaces.

## P2. Board-object exception to "no boxed cards" (new §12.8)

> **Board objects.** On a **Canvas** board and a **Storyboard** grid only, an object a person can pick up, move or select is drawn as: fill `--bg-object`, 1px `--border-subtle` (`--border-control` on hover), radius 2, **no shadow**. Selected: 2px `--accent-text` edge and, on the canvas, resize handles. A canvas section is the one container that holds objects: a 1px `--border-subtle` rectangle with a title, filled with its colour token at 8%. Nothing else gains a box: not page sections, lists, forms, empty states, side panels, Home, Projects or the portal.

Why only there: on a spatial surface the edge of an object is its hit area and its identity. In a list, a hairline does that job.
Lint (§12.6): `bg-object` is allowed only under `components/canvas*`, `components/project-canvas` and `components/storyboards`.

## P3. Four width archetypes (new §4.4; `PageFrame` in §12.5)

| Archetype | Content width | Header | Used by |
|---|---|---|---|
| `reading` | centred column 720–760px, optional right rail 320px; Scripts add `Standard \| Wide \| Two-Column` | sticky | script, settings, legal, portal and guest script, inbox |
| `workspace` | full width, page gutter only | sticky | projects, project `Normal`, tasks, review queue, team, audit, scripts list |
| `studio` | full bleed; docked rails 320–380px; no page scroll | one 48px bar + optional tab row | canvas, video review, storyboard editor, chat |
| `dashboard` | max 1440px, centred, 1 / 2 / 3 columns at <1024 / 1024 / 1440 | sticky | home, payouts, billing, platform |

**Two-row header budget:** between the top bar and the first content there are at most two rows: (1) title, state, meta, one primary action, `⋯`; (2) tabs or filters. A description is not a row: it moves to a `Details` disclosure.
This changes §4.3 (portal max width 1120 stays for the portal) and §2.5's "no single-viewport layouts except Review": `studio` pages are single-viewport too.

## P4. Changes to §6.3 (project page)

The header's text buttons `Members, Shares, Tasks` become: the people avatars (opens Members), a `Share` secondary button (opens the Shares panel), `Tasks` with its count at the right of the tab row, and `⋯` (Storyboards, Recently deleted, project settings). Still exactly two tabs, `Normal` and `Canvas`. `Normal` gains a fourth section, **Storyboards**, after Script.

## P5. Changes to §10 and MASTER amendment A10 (drawing)

Today: Excalidraw is for drawings on video frames only and the canvas is React Flow. Proposed: React Flow stays the board; Excalidraw (trimmed, lazy, staff only) is also the **input tool** of the canvas draw mode. It never stores or renders: each finished element is converted to the shared drawing schema and drawn by our SVG renderer. If the `OV2` spike fails its stop rule (see `OV-API-SPEC.md` §7), five small custom tools replace it and A10 stays as written.

## P6. Toolbar rules (addition to §12.2)

A studio tool dock is a column of 36px (44px touch) icon buttons on the left edge, one hairline at its right side, no floating pill, each with name, tooltip and shortcut. Zoom and minimap sit bottom right.
