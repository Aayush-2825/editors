# Proposed changes to DESIGN_SYSTEM.md (OV0, approved)

> All items were approved by the owner and copied into `DESIGN_SYSTEM.md` by `OV1`. MASTER amendment A10 (P5) is left to `OV2`.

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
| `--border-frame` (pictures, **secondary buttons**, segmented controls, floating layers) | `#383844` | `#44444F` | |
| `--border-control` (**inputs only**: fields, selects, checkboxes, toggles) | `#6F6F7E` | **`#767686`** | |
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

## P2. Flat tonal panels (amends §1, §12.1, §12.2, §15 of §11; new §12.8)

Today §12 forbids a box around anything that is not a picture or a floating layer. Proposed: a **tonal panel** is allowed in named places.

> **Tonal panel.** Fill `--bg-surface` (`#15151B`) on the page, or `--bg-object` (`#1F1F27`) for an item standing on a panel region, rail or board. 1px `--border-subtle` (`#34343F`). Radius 4 for panels, 2 for objects and controls. **No shadow, no blur, no gradient, no pill.** Allowed on:
> - Home panels
> - Task cards
> - Settings sections
> - Portal cards
> - Comment items
> - Canvas board objects (cards, notes) and Storyboard frames and filmstrip thumbnails
> - Raw folder cards and Edited video cards on the Project Hub
> - The Home KPI tiles and `Needs attention` strip
>
> **One level deep.** A tonal panel never holds another tonal panel. Inside one, things are rows with hairlines or plain text. A comment item is therefore a panel only when it stands on a rail or the page, never inside another panel.

- Layout regions are not containers: the rail, top bar, docked side rails, stage and page are divided by one hairline, radius 0.
- Fields, buttons and segmented controls inside a panel are controls, not containers.
- **One stated exception:** a canvas section is a tinted area (colour token at 8%, 1px hairline) that holds board objects. It is the board's only grouping.
- Selected object: 2px `--accent-text` edge, and resize handles on the canvas.
- Everywhere else (lists, tables, forms outside Settings, empty states, page sections on Projects) stays as §12 has it.

Lint (§12.6): `rounded-panel` (4px, new `--radius-panel`) and `bg-object` only in the folders of the places above; `shadow-*` and `backdrop-blur-*` stay errors everywhere.

## P3. Four width archetypes (new §4.4; `PageFrame` in §12.5)

`apps/web/src/components/ui/page-frame.tsx` **exists on `main` since #129** (`variant="reading|workspace|studio|dashboard"`, used by owner Billing). OV1 extends it; it is not rebuilt.

| Variant | Proposed | On `main` today |
|---|---|---|
| `reading` | centred 720–760px, optional right rail; Scripts add `Standard \| Wide \| Two-Column` | `max-w-3xl` (768), centred |
| `workspace` | full width, page gutter only | same |
| `studio` | full bleed; docked right rail 340px (380 from 1900); no page scroll | full height flex |
| `dashboard` | max 1440px, centred, 1 / 2 / 3 columns at <1024 / 1024 / 1440 | five-part grid, work 3 and side 2 from `xl`, no max width |

The `dashboard` row changes the Billing page #129 shipped, so OV1 keeps Billing's split (a `split` option) and re-checks it.

**Two-row header budget:** between the top bar and the first content there are at most two rows: (1) title, state, meta, one primary action, `⋯`; (2) tabs or filters. A description is not a row. `studio` pages are single-viewport (changes §2.5); the portal keeps its 1120 (§4.3).

## P4. Changes to §6.3 (project page)

- Header: people avatars (opens Members), `Details`, `Share` (opens the Shares panel), one primary `New video`, `⋯` (Recently deleted, project settings).
- Tabs: **`Normal`, `Canvas`, `Storyboards`, `Scripts`**, with `Tasks n →` at the right of the row (replaces "exactly two tabs").
- `Normal`: Edited, Raw videos and assets, Script, as today.
- Edited has **no `Upload` button**: `New video` is the one way to add a video, and it takes files. Where a role is offered `upload` but not create, that primary reads `Upload`. Drop-on-section stays.
- Edited keeps the Grid / List toggle. The client and project tree is a toggle in the top bar, a 240px drawer.
- Raw folders are compact horizontal cards (icon, name, `4 files · owner`, `⋯`), not 16:9 frames. This amends §12.4 for folders.

## P5. Changes to §10 and MASTER amendment A10 (drawing)

Today: Excalidraw is for drawings on video frames only and the canvas is React Flow. Proposed: React Flow stays the board; Excalidraw (trimmed, lazy, staff only) is also the **input tool** of the canvas draw mode. It never stores or renders: each finished element is converted to the shared drawing schema and drawn by our SVG renderer. If the `OV2` spike fails its stop rule (see `OV-API-SPEC.md` §7), five small custom tools replace it and A10 stays as written.

## P6. Canvas toolbar (addition to §12.2)

A **floating dock**, bottom centre of the board: one row of 32px (44px touch) buttons, radius 4, fill `--bg-surface`, 1px `--border-frame`, no shadow, not a pill. Every button has a name, tooltip and shortcut. `Draw` opens a second bar of the same kind above it. The Project Assets panel is a floating, collapsible drawer of the same surface at the top left. Zoom, Fit view, Snap and minimap sit bottom right. On a narrow board the dock keeps icons and drops words.

## P7. Buttons (amends §5)

- Secondary button edge: `--border-frame` `#44444F`, not `--border-control`. Inputs keep `--border-control`.
- Primary CTA: **32px** high on desktop (was 28), **44px** minimum on a phone or `pointer: coarse`.

**Consequence, stated:** `#44444F` measures 2.05 / 1.89 / 1.70 / 1.48 on canvas / panel / object / raised, under the 3:1 that §12.7 asks of control edges. A secondary button is still identified by its word (WCAG 1.4.11 does not require the edge then), so §12.7 would read "**field** edges 3:1". Icon-only secondary buttons must not rely on the edge either: the icon itself keeps 3:1.

## P8. From the second owner review

- **Visual reference (replaces "No mock-up is a reference" in the file's introduction):** `C:\dev\stitch-refs\` is the finish reference for `OV1`–`OV5b`, below real APIs, `UI-UX-SPEC.md` and these rules (`UI-UX-SPEC.md` §0).
- **Studio bar (§4.1):** canvas, script, storyboard and review replace the 52px app top bar with one 48px studio bar. `Cmd+K` still works.
- **Accent (§5):** the player's Play button is filled `--accent-bg`, beside the page's one primary action.
- **Heatmap (§6.1):** cells stretch to the panel's width instead of fixed 18px squares.
- **Nav rail (§4.1):** `Scripts` and `Chat` join.
