# OV-API: the one small server PR the studio redesign needs

Status: proposal, not approved. Base read: `origin/main` `061c6f7`. No product code exists for any of it.
Branch name suggested: `ov/api-canvas-creative`. One migration, numbered at merge (`main` is at `0033_billing_automation`; `P7-A3` also wants a slot, so whichever merges first takes the next).

## 0. What already exists (do not rebuild)

| Asked for | Found on `main` | Consequence |
|---|---|---|
| item width and height, clamped | `canvas_items.width/height`, `CHECK 40..4000`; `PATCH …/canvas/items` accepts them | web only: resize handles |
| note colour tokens | `canvas_items.tone`: `neutral, one, two, three` | web only: map the names to tokens |
| video poster frame | `apps/worker/src/video/transcode.ts` writes `poster.webp`; `versions.posterKey`; signed `posterUrl` on the version, edited, review queue, task and resolver reads | **no worker task** |
| storyboard link badges | frame wire has `scriptId, scriptBlockId, taskId, deliverableId`; names through `POST /references/resolve`; `PUT …/frames/:frameId/links` | web only |
| edge labels | `canvas_edges.label`, limit **120** | limit stays 120; colour is new |
| drawings on frames | table `video_annotations`; `annotation` refused with 422; `.passthrough()` element schema | §2, §3 follow `COMPARISON-VIEWER-PLAN.md` §9.2 |

The black player in the screenshots is not a missing poster job: the player sets no `poster` on `<video>` on purpose (its first presented frame calibrates the clock), and the demo seed points at HLS files that do not exist. Web fix: a picture of `posterUrl` over the stage, removed at the first frame.

## 1. Shared drawing schema (`packages/shared/src/drawing.ts`)

One strict schema, two coordinate spaces. No `.passthrough()`; `normalizedAnnotationElementSchema`, `normalizeExcalidrawElements` and its inverse are removed.

```ts
export const DRAWING_KINDS  = ["stroke", "line", "arrow", "rect", "ellipse", "text"] as const;
export const DRAWING_COLORS = ["ink", "urgent", "attention", "success", "info", "progress"] as const; // token names, never hex
export const DRAWING_WIDTHS = ["thin", "regular", "thick"] as const;   // board 2/4/8 units; frame 0.3/0.6/1.2 % of picture height
export const DRAWING_POINTS_MAX = 2000;
export const DRAWING_TEXT_MAX = 500;

// drawingShapeSchema(space) — z.discriminatedUnion("kind"), every object z.strictObject
base:    { kind, color, width }
stroke:  { ...base, points: [number, number][] }          // 2..2000
line | arrow:     { ...base, from: [n, n], to: [n, n] }
rect | ellipse:   { ...base, x, y, w, h }                 // w, h > 0
text:    { ...base, x, y, text: string /* 1..500, no NUL */ }
```

| Space | Coordinates | Bounds |
|---|---|---|
| `board` (canvas shapes) | world pixels | `abs ≤ CANVAS_COORDINATE_MAX` (1,000,000), finite |
| `frame` (video drawings) | fraction of the picture | `-0.05 .. 1.05` |

Text is rendered as SVG `<text>`, never as HTML.

## 2. Frame drawings (small, on the existing route)

- `POST /videos/versions/:versionId/comments` accepts `annotation: drawingShapeSchema("frame")[]` (1..200). It needs a `frame` and no `parentId`, else 422. It takes the comment's frame and audience. `aspectRatio` comes from the version.
- `video_annotations.elements` holds the array; `CHECK (octet_length(elements::text) <= 262144)`.
- Preflight: count existing rows. Writing has been refused, so expect 0; if not, **stop and report**, never delete.
- **Staff only.** A `annotation` from a client (portal) or a guest (share link) is refused with 422 `ANNOTATION_NOT_ACCEPTED`. Guest frame drawing: no. Client frame drawing: deferred until after the pilot.
- Clients still **see** staff drawings on client-audience comments (and, on the canvas, the opt-in published annotation layer, §6).
- Read side: no new field. `annotations` is already in the version answer and its projections; the golden contract must stay byte-identical for a version with no drawing.

## 3. Storage for the canvas

**`canvas_shapes`**

| Column | Rule |
|---|---|
| `id`, `workspace_id`, `canvas_id` | client may propose `id` (UUID) so that add and undo are idempotent; unique `(workspace_id, canvas_id, id)`; FK to `canvases`, cascade |
| `kind`, `color`, `stroke_width` | `CHECK IN` the three lists |
| `geometry` jsonb | the kind's own fields; `CHECK (octet_length(geometry::text) <= 65536)` |
| `z` integer | server assigns `max + 1` under the canvas lock |
| `row_version`, `created_by_id`, dates | |
| `deleted_at`, `deleted_by_id` | soft delete, for undo; the existing purge job hard-deletes after 30 days |

**Sections** are `canvas_items` of kind `section`: new column `title text CHECK (char_length BETWEEN 1 AND 120)`, `tone` reused, `width/height` reused. `canvas_items_kind_check` gains the branch "title set, every reference and note null". The size `CHECK` becomes per kind: sections 40..20,000, everything else 40..4,000. No parent id: containment is geometric (an item whose centre is inside moves with the section; the browser sends one move batch, split at 200 items).

**Edges:** new column `tone` (default `neutral`, same names). Label limit: see §4.

## 4. Limits

| What | Limit | Held by |
|---|---|---|
| live shapes per canvas | 5,000 | counted under the canvas lock → 409 `CANVAS_LIMIT` |
| shape rows including soft-deleted | 10,000 | same count, so undo loops cannot grow the table |
| items (sections included) | 2,000 | existing |
| edge label | 120 | existing, unchanged |

Every Zod limit has its `CHECK` (AGENTS checklist 5).

## 5. Routes (under `/api/v1/workspace`)

The frozen answer of `GET …/canvas` is **not** changed for shapes.

| Method, path | Action | Lock order | Notes |
|---|---|---|---|
| `GET /projects/:projectId/canvas/shapes` | `canvas view` | none | keyset pages of 1,000, live rows only |
| `POST …/canvas/shapes` | `canvas update` | `canvases` FOR NO KEY UPDATE → insert | 1..100; same id and same body → same answer |
| `PATCH …/canvas/shapes` | `canvas update` | `canvases` FOR SHARE → `canvas_shapes` FOR UPDATE ascending id | 1..200 `{ id, expectedRowVersion, geometry?, color?, width?, z? }`; per item `ok` or `stale` with the current row (last writer wins by `row_version`) |
| `DELETE …/canvas/shapes` | `canvas update` | same as PATCH | soft; 1..200 `{ id, expectedRowVersion }` |
| `POST …/canvas/shapes/restore` | `canvas update` | `canvases` FOR NO KEY UPDATE → rows | undo of a delete; limit re-checked |
| `POST …/canvas/items` (existing) | — | — | accepts `kind: "section"` with `title` |
| `PATCH …/canvas/items` (existing) | — | — | accepts `title` on a section |
| edges (existing) | — | — | accept `tone` |

Lock line (MASTER §5): `… canvas_items → canvas_edges → canvas_shapes → tasks …`.
Route inventory, tenant fuzz and the permission matrix gain one row per route. **No new action name.** Task-scoped staff, clients and guests get 404.
Audit: `canvas.shapes_deleted` with a count, in the same transaction. Adds and moves are not audited.
Realtime: `canvasChangeSchema` gains `shapeIds` and `removedShapeIds` (≤ 200, default `[]`). Ids only. Live strokes are **not** broadcast: a stroke is saved and announced when it ends.
Undo is client-side: the browser keeps inverse commands (add ↔ delete/restore, patch ↔ patch back) for its own last 50 steps.

## 6. Visibility: what a client or guest can get

Everything new is **team only by default**: shapes, sections, edge labels, edge colours.

- `publishCanvasSchema` gains `includeAnnotations: boolean` (default `false`), offered to whoever may `publish_version` (owner, PM).
- With it, the publication snapshots into **`canvas_publication_shapes`** `(publication_id, ordinal, kind, color, stroke_width, geometry, text)`, `kind` = a drawing kind, `section` or `edge_label`. Append-only: `REVOKE UPDATE, DELETE … FROM app_runtime` and add to `APPEND_ONLY_TABLES`.
- Notes, tasks and raw files stay excluded as today.
- The preview (`GET …/publications/preview`) lists **every text** that would go out, and counts the shapes.
- **Re-checked on every external read**, after the items are filtered: publication current and not withdrawn; an `edge_label` is dropped with its arrow; a section or drawing whose bounding box touches a card that was dropped is dropped too (a circle or caption around a hidden video must not outlive it). Coordinates get the same zero-shift as the items.
- External wire: ordinal, kind, token names, geometry, text. No ids, authors or row versions.

Residual risk, stated plainly: free drawing text is whatever a person wrote. The dialog shows it; the server cannot judge it.

## 7. Web side this PR must serve (built in OV2)

- One small SVG renderer (`components/drawing/`, no dependency) used by staff, portal and guest, and by the review player overlay.
- Excalidraw is loaded with `next/dynamic` only when a staff member enters draw mode. A bundle test asserts the portal and share trees import neither it nor the realtime client.
- **OV2 spike, first commit, stop rule:** 1,000 strokes of about 60 points over a populated board, mid-range laptop: pan and zoom at ≥ 45 fps, and **zero drift** between the Excalidraw overlay and React Flow at any zoom. If either fails, stop, drop Excalidraw from the canvas and build five custom tools (pen, line/arrow, rect, ellipse, text) on the SVG renderer.

## 8. Other small server items (same PR, separate commits)

| Item | Change | Why |
|---|---|---|
| script width choice | view-preference scope `scripts`: `{ width: "standard" \| "wide" \| "two_column" }` (enum + its `CHECK`, if the table has one) | `Standard \| Wide \| Two-Column` has nowhere to be saved |
| recently deleted, workspace page | `GET /workspace/deleted` also answers `inProjects: [{ projectId, name, count }]` for projects the caller can open | the page says bytes are taken while listing nothing |

Both are optional: without them the web keeps the width for the open tab only, and explains the bytes in words.

## 9. Tests, and open questions

Failing first, exact statuses. Required: strict-schema refusals (unknown key, out of bounds, 2,001 points); lock races (two adds at the cap; delete × patch; publish × hide version); leak test with a marker word in a shape text, a section title and an edge label, with the box off and on; drop-with-hidden-card; golden contracts unchanged when nothing new is used. Mutations: put `.passthrough()` back; default the opt-in to `true`; skip the read-time re-check.

Rulings (owner, 30 Dec 2026):
1. Edge label limit stays 120.
2. Guests do not draw on frames.
3. Client frame drawing is deferred until after the pilot. Clients see staff drawings on client-audience comments, and the published annotation layer when it was opted in, so `includeAnnotations` is in this PR.

Added to the tests above: client and guest `annotation` → 422 exactly, and nothing stored.

## 9b. Player stepping (not this PR, recorded for the plan)

- Previous / next frame buttons and the `,` `.` keys **already exist** on `main` (`transport-bar.tsx`, `use-player-keys.ts`). `OV5a` owns their transport layout (`-1f` / `+1f`, volume, speed, full screen, shortcuts).
- The words **"frame-accurate"** are not shown until `P7-A3` passes its stepping fixture suite. `COMPARISON-VIEWER-PLAN.md` §7.3 says they are not used at all; `P7-A3` amends that line if the label lands.

## 10. Size and risk

About 6 commits (`shared`, `db`, `commands` + routes, publication, frame drawings, suites). Mandatory review points: the lock order, and publication plus external view. Highest risk: §6, because it is a new external response field (AGENTS §6 "ask first").
