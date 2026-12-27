# Canvas plan: the second tab of a Production Project

Planning only. Base: `origin/main` at `16a84f047a25f7c4753a4f88f93a6cec7bc73599` (code identical to `b2c10e1`). The plan PR is `docs/client-pivot-master-plan`.

The canvas is an infinite board for one Production Project. It places what the project already has (videos, raw footage, storyboard frames, script blocks, tasks) beside arrows, team notes and comment pins. It is **in launch scope**, built in Phase 5 of `MASTER-EXECUTION-PLAN.md`: **P5-A** (server) and **P5-B** (web), before Gate 2. This supersedes "Infinite whiteboard canvas: Post" in CLIENT-SCOPE M4.

**The rule that shapes everything:** the canvas stores where things are, never what they are. A position, a size, an arrow, a team note, and a typed reference (`kind` and id). No title, URL, status or thumbnail is ever copied (Invariant 16).

It depends on Phase 1 (raw files and previews), Phase 4 (script blocks, the reference resolver) and the storyboard half of P5-A.

---

## 1. Current state

| What | Where | Consequence |
|---|---|---|
| No canvas, whiteboard or node library | whole repo | nothing to migrate |
| `@excalidraw/excalidraw ^0.18.1` is a dependency and no component imports it | `apps/web/package.json` | kept for B8 drawings, not for this |
| Drawing data in normalised 0..1 coordinates | `video_annotations` (`tables.ts:974`), `normalizeExcalidrawElements` in `packages/shared/src/videos.ts` | the canvas follows the same convention for pins on an item |
| Comments need a version | `comments.version_id NOT NULL` (`tables.ts:914`) | the canvas subject comes after CMT1 (MASTER §4) |
| Signed poster and HLS playback, at most 15 minutes | ARCHITECTURE §9.4 | the shared player uses the same routes |
| Realtime rooms per user and channel, eviction on access change | `apps/realtime/src/index.ts`, `access-eviction.ts` | the canvas adds one room kind, staff only |

---

## 2. Which library

Read on 21 December 2026 from the publishers' own pages and the npm registry (§15).

| | **React Flow** `@xyflow/react` | **tldraw** | **Excalidraw** | **Own DOM pan and zoom** |
|---|---|---|---|---|
| Version | 13.1.0 | 5.7.0 | 0.18.1 | none |
| Licence | **MIT** | tldraw licence, not open source: development use only; production needs a trial, commercial or hobby **licence key** | **MIT** | ours |
| Cost in production | none. MIT allows hiding the small attribution; the publisher asks that only Pro subscribers do | commercial price on request; hobby is non-commercial with a watermark. Without a valid key the editor stops rendering in production | none | our time, for ever |
| React 19 | yes (`>=18`) | yes (`^18.2 \|\| ^19.2.1`) | yes | yes |
| An item is | an ordinary React component | a shape class in its engine | an element drawn on a bitmap; own React content only through `renderEmbeddable`, made for iframes | an ordinary React component |
| Arrows between items | built in, attached to the item | built in | built in, freehand style | write it |
| Off-screen items | `onlyRenderVisibleElements` | built in | canvas drawing | write it |
| Keyboard, screen reader | focus, arrow keys, live announcements, labels per node | good | limited for own content | write it |
| Our data model | we own nodes and edges; it renders them | its own document store and sync | its own scene JSON | ours |

### Recommendation: React Flow

1. **The licence fits a commercial product.** MIT, no key, no call home. tldraw is excellent, but a paid key that can blank the client's screen is a dependency an agency product should not start with.
2. **Items are our components.** A video card is the same `ThumbnailFrame` and `StatusBadge` as in the `Normal` tab.
3. **It does not want to own the data.** Rows in PostgreSQL stay the truth, so authorization, references and the client's version work as everywhere else.
4. **Accessible by default**, which the design rules ask for.

**What it does not do:** freehand drawing. Nobody asked for it on the board. If it is asked for later, a drawing is one more item kind.

**Rejected.** Excalidraw as the board: a scene file would be a second copy of the truth, and playing cards inside it fight the library. Our own pan and zoom: arrows, selection, touch, keyboard and culling are months of work that a maintained MIT library already has.

**Attribution.** Keep it, small, in the corner (MASTER §10, decision 6). The MIT licence does **not** forbid hiding it (`proOptions={{ hideAttribution: true }}`). Keeping it without a Pro subscription is xyflow's policy request, not a licence restriction; we follow the request.

**First commit of P5-B is a spike with a stop rule:** 2,000 items, 400 of them with posters, on a mid-range laptop. It confirms `onlyRenderVisibleElements` (off by default, and it adds its own overhead), pan and zoom at a steady frame rate, and one video at a time. If it fails, stop and report before building screens. Pin the exact version, one major, in the pnpm catalogue.

### Spike verdict (26 December 2026): GO with `@xyflow/react`

The full record is `.planning/investigations/CANVAS-SPIKE-RESULT.md`. What it asks of this plan:

| Decision | |
|---|---|
| Library | `@xyflow/react` 13.1.0, pinned exactly. The library is not changed |
| Zoom floor | `minZoom` about `0.33` to `0.35` on large boards (more than 300 items) |
| Large boards | open framed on the active cluster, or in the List view; "Show everything" does not go below the floor |
| Play | the button is at least `44px` at the minimum zoom |
| Cap | the server refuses more than the plan's item cap per canvas: 2,000 (§4 Limits), judged under the canvas lock |

`P5-B` builds the floor and the framing, with tests, before its first screen.

### Alignment with drawings on video frames (B8)

| | Drawing on a frame | Canvas |
|---|---|---|
| Tool | Excalidraw, over the paused player | React Flow |
| Belongs to | a version, a frame number and a comment | a project |
| Coordinates | 0..1 of the picture | board units; **pins on an item are 0..1 of that item** |
| Stored in | `video_annotations` | `canvas_items`, `comments` |

They meet through references. A comment with a drawing can be placed on the board; its card says "Has a drawing" and opens the review page on that frame. The canvas never copies or edits a drawing. Both libraries load only where they are used (`next/dynamic`, no server rendering), so neither adds weight to `Normal`.

---

## 3. Rows, not Yjs

| | **Rows with versions** (recommended) | Yjs document through Hocuspocus |
|---|---|---|
| References | foreign keys: a tenant or project mix-up is impossible, a purged target takes its card along | ids inside a blob; nothing checks them |
| What a client may see | a query | decode, filter, encode again |
| Two people on one item | one wins, the other sees the new place | merged |
| Two people on two items | no conflict | no conflict |
| Audit, limits, search | ordinary | rebuilt from the blob |
| Work | none new | a second kind of live document beside scripts, with its own eviction and size rules |

Text needs Yjs because two people type in one sentence. Two people rarely drag one card at the same instant, and when they do, "last one wins, and you see it" is what they expect.

Each item has its own `row_version`. Moving writes on drop, not while dragging. Notes save on blur or after a pause.

---

## 4. Schema

One migration in P5-A, shared with storyboards (slot 0029). `drizzle-kit generate`; composite `SET NULL (column)` as raw SQL.

**`canvases`**: `id`, `workspace_id`, `project_id`, `current_publication_id` null, `created_by_id`, version columns, dates. Unique `(workspace_id, project_id)`: one board per project. Unique `(workspace_id, project_id, id)`.

**`canvas_items`**

| Column | Rule |
|---|---|
| `id`, `workspace_id`, `project_id`, `canvas_id` | FK `(workspace_id, project_id, canvas_id)` → `canvases`, cascade; unique `(workspace_id, canvas_id, id)` |
| `kind` | `CHECK IN ('deliverable','project_file','storyboard_frame','script','script_block','task','comment','note')` |
| `x`, `y` | `double precision`, `CHECK (abs(x) <= 1000000 AND abs(y) <= 1000000)`, which also refuses NaN |
| `width`, `height` | `CHECK (BETWEEN 40 AND 4000)` |
| `stack_key` | order key, `COLLATE "C"`, the helper of `tasks.position` |
| `deliverable_id` | FK `(workspace_id, project_id, deliverable_id)`, cascade |
| `version_id` | null means "always the newest the reader may see"; FK with the deliverable |
| `project_file_id`, `task_id`, `script_id` | FKs with `project_id`, cascade |
| `script_block_id` | text, only with `script_id` |
| `storyboard_id`, `storyboard_frame_id` | both or neither; FKs, cascade |
| `comment_id` | FK `(workspace_id, comment_id)`, cascade |
| `note_text` | `CHECK (char_length <= 4000)`, only for `note` |
| `tone` | `CHECK IN ('neutral','one','two','three')`: a name that maps to a token, never a colour value |
| `created_by_id`, version columns, dates | |

`canvas_items_kind_check`: exactly the columns of the row's kind are set, all others null. Because every target key carries `project_id`, a board can only hold things of its own project. `tasks` gains unique `(workspace_id, project_id, id)` for this; `deliverables` has one, `project_files` gets one in P1-A and `scripts` in P4-A.

**`canvas_edges`**: `id`, `workspace_id`, `canvas_id`, `from_item_id`, `to_item_id` (FKs with `canvas_id`, cascade), `label` ≤ 120, `style CHECK IN ('line','arrow')`, `CHECK (from_item_id <> to_item_id)`, version columns.

**`canvas_publications`** (immutable): `id`, `workspace_id`, `project_id`, `canvas_id`, `number` unique per canvas, `published_by_id`, `created_at`, `withdrawn_at`.

**`canvas_publication_items`**: primary key `(publication_id, ordinal)`; `kind CHECK IN ('deliverable','storyboard_frame','script_block')`, the reference columns of those kinds, `x`, `y`, `width`, `height`. **`canvas_publication_edges`**: `(publication_id, from_ordinal, to_ordinal)`, style, no label. Composite FKs `(publication_id, from_ordinal)` and `(publication_id, to_ordinal)` → `canvas_publication_items`, `ON DELETE CASCADE`.

**Grants.** `0013_a4_3_runtime_grants.sql` gives `app_runtime` every right on new tables by default. The P5-A migration therefore says `REVOKE UPDATE, DELETE ON canvas_publication_items, canvas_publication_edges FROM app_runtime`, and both names go into `APPEND_ONLY_TABLES` (`packages/db/src/roles.ts`), or the next `pnpm db:roles` grants them back. `canvas_publications` keeps `UPDATE`, for `withdrawn_at`.

A publication holds no note, no label, no task, no raw file, no person and no canvas item id. What cannot be stored cannot leak.

**`comments`** (the last branch of the shared check, after task, script and storyboard): `canvas_id`, `canvas_publication_id`, `canvas_item_id` (set null when the item goes), `canvas_ordinal`, `pin_x`, `pin_y`, and `pin_space text CHECK (pin_space IN ('board', 'item'))`, set exactly when `pin_x` and `pin_y` are. `item` means 0..1 of the named item, `board` means board units. When the item is deleted and `canvas_item_id` becomes null, a comment with `pin_space = 'item'` is shown **unpinned**, never moved to board point (0..1, 0..1). `comments_subject_check` gains `canvas_id`; `comments_client_subject_check` gains `canvas_publication_id`: a client-audience comment always names a publication; one more parent key, so a reply cannot cross subjects.

**`share_links`**: `scope_type` gains `canvas`, with `canvas_id`, its FK and a branch in `share_links_scope_check`.

**Limits:** 2,000 items, 4,000 arrows and 200 publications per canvas, judged under the canvas lock.

Preflight: none; new objects only, besides the unique on `tasks`, which cannot fail because `id` is unique.

---

## 5. Authz

| Kind | Actions |
|---|---|
| `canvas` | `view`, `update`, `publish_version`, `comment_internal`, `share_link_create` |
| `canvas_publication` | `view`, `comment`, `comment_client`, `comment_internal`, `resolve` |

**No new action name.** `publish_version` comes with Scripts v2 (P4-A).

| Action | Owner / PM | Editor, scriptwriter on the project | Task-scoped staff | Client | Guest |
|---|---|---|---|---|---|
| `view` the live board | yes | yes | no (404) | **never** (404) | **never** (404) |
| `update` (items, arrows, notes) | yes | yes | no | no | no |
| `comment_internal` | yes | yes | no | no | no |
| `publish_version`, withdraw | yes | no | no | no | no |
| `view` a publication | yes | yes | no | current one, with a grant on the project | current one, through a `canvas` link |
| comment for the client | yes | reply only | no | yes | link `can_comment` and a name |
| `share_link_create` | yes | no | no | no | no |

Task-scoped staff get no board, as for storyboards: a board is a picture of the whole project. `tabs` of `GET /projects/:projectId/workspace` leaves `canvas` out for them, so there is no dead tab.

**Link scope.** `inLinkScope` (`packages/authz/src/rules/visibility.ts`) gains `case "canvas"`: the target must be in the **current, not withdrawn** publication of the link's canvas. It never falls through to the `project` case.

**Placing is not granting.** An item shows its content only if the reader may open the target anyway. Adding one needs `view` on the target.

---

## 6. References: one resolver

`POST /api/v1/workspace/references/resolve` is the route of SCRIPTS-V2 §5.2 and CONVERSATIONS §5B, one implementation built in P4-A. The name is `/references/resolve`; the plan's older `/script-references/resolve` is dropped. The canvas adds kinds, not a second route.

```ts
// request: at most 100
{ refs: { kind: RefKind; id: string; versionId?: string; blockId?: string }[] }
// response: same order
{ items: ({ available: true; kind: RefKind; view: RefView } | { available: false })[] }
```

- **`{ available: false }` and nothing else**, for "not yours", "deleted", "never existed" and "wrong workspace" alike. The kind is not repeated. A route that said why would be a way to ask what exists.
- **Constant queries.** At most one policy load and one query per kind, whatever the number of ids. No signed URL is made for an item that was refused.
- **Three audiences, one function.** Staff views come from `toStaffView`. The publication read uses `toClientView` or `toGuestView` for the same ids. Clients and guests have **no** resolve route: they cannot name ids, only open a publication.
- A `deliverable` reference with a `versionId` is checked as a pair: a version of another video answers `{ available: false }`.
- A view has a poster URL (at most 15 minutes) and `playable: boolean`. **Never a video URL.**
- A script block is found in the stored document of its script (`script_versions.content`, or the draft's blocks for staff). A block that was deleted is not available.

The web asks for what is on screen plus a margin, in batches of 100, caches by id for the session of the page, and asks again when a poster URL is near its end. The cache dies with the page (AGENTS item 15).

---

## 7. What a client sees

Publishing is a manager's act. Nothing on the board reaches a client by itself.

1. `POST …/canvas/publications` takes the board and keeps only items of three kinds: videos, storyboard frames and script blocks, each with a version the client can see now. It keeps arrows whose two ends stayed. Positions are shifted so that the top left item sits at zero.
2. The dialog first shows the server's preview: what will be visible, and "14 items stay with the team". That number is for the manager only.
3. **Every read checks again** (Invariant 13). Items whose version was hidden, whose script version was withdrawn or whose project grant is gone are dropped **with their arrows** before the response is built. The client is not told that something is missing.
4. Withdrawing sets `withdrawn_at`; the client's route answers 404.
5. A new publication replaces the old one. Comments stay with the publication they were made on, and once a newer publication replaces it they are **hidden from clients and guests**; staff still see them.

| Never in an external response | |
|---|---|
| team notes, arrow labels, tones | tasks, raw files, team comments |
| canvas or item ids, `created_by`, row versions | who is on the board, how many items were left out |
| container path, storage keys, emails | that a live board exists when nothing is published |

The canvas is **not reviewable**. A client approves a video, a script version or a board version, each on its own page. A picture of six videos has no single thing to approve.

A `canvas` share link opens exactly the current publication. For its videos it is a ceiling like every link: version flag, link permission, and membership in the publication. A guest cannot use it to open another video of the project.

---

## 8. Video on the board

**At rest there is no `<video>` element.** A card is a poster, a duration and a play button.

| Rule | How |
|---|---|
| One player for the whole board | one component above the board state; it renders into the card that is playing |
| The URL is asked for on the click | staff: the existing HLS route of the version, authorized again; raw file: `GET /raw/files/:fileId/playback`. A client or guest uses **their own** HLS route (portal or share), never a raw-file route |
| Playing a second one ends the first | `hls.destroy()`, `removeAttribute("src")`, `load()`, then attach |
| Leaving the screen stops it | the card reports it left the view; the player is released and the poster returns |
| Zoomed far out | below 25% cards draw as flat blocks with a title; no images are requested |
| Pictures | posters at 640px, `loading="lazy"`, `decoding="async"`; removed from the page when off screen |
| Expired poster | one silent new request for the batch |
| Reduced data or motion | nothing plays by itself, ever |

Budgets checked in the spike and kept as a test where a browser test can hold them: never more than one `<video>`; no more than about 60 posters mounted at once; memory returns after panning across the whole board and back.

---

## 9. Lock order

`canvases` stands after `storyboards` and before `deliverables`; `canvas_items → canvas_edges` stand after `storyboard_frames` and before `tasks` (MASTER §5).

| Route | Locks, in order |
|---|---|
| move, resize, restack, edit a note | `canvases` FOR SHARE → `canvas_items` FOR UPDATE, ascending id |
| add items | targets that come before it (`project_files`, `scripts`, `storyboards`) FOR KEY SHARE → `canvases` FOR NO KEY UPDATE (limit) → the other targets FOR KEY SHARE (`deliverables`, `versions`, `storyboard_frames`, `tasks`) → `comments` FOR KEY SHARE (comment cards; last in MASTER §5) → insert. Nobody can wait for a row that is not committed yet, so the insert itself is safe |
| delete items | `canvases` FOR SHARE → `canvas_items` ascending → their `canvas_edges` ascending |
| arrows | `canvases` FOR NO KEY UPDATE → the two items FOR KEY SHARE, ascending → insert |
| publish | any `scripts` or `storyboards` the items reference, FOR KEY SHARE → `canvases` FOR NO KEY UPDATE → every other FK target of the publication items, FOR KEY SHARE, in MASTER order, ascending id per table: `deliverables`, `script_versions`, `storyboard_versions`, `versions`, `storyboard_frames` → insert |
| withdraw | `canvases` FOR NO KEY UPDATE → update |
| comment | `canvases` FOR SHARE (or the publication FOR SHARE) → insert |
| every read, resolve | none |

**Why the targets are locked by hand.** A foreign key takes a key-share lock on its target while the row is inserted, and a decision holds the deliverable `FOR UPDATE` and then waits for the task. A mixed batch that touched a task first and a deliverable second could close that circle. So the command takes its targets in the global order, ascending id, before it inserts. An `UPDATE` of a position does not change a key column and takes no such lock.

### Race tests

| Race | Must hold |
|---|---|
| two people drop one item | one 200, one `stale` for that item with the new place; both boards end the same |
| add a mixed batch (video and task) × decide on that video | no deadlock, 50 rounds with both orderings forced |
| add × the limit | one passes, one 409 `CANVAS_LIMIT` |
| add × delete of the target | 404, or the item goes with its target |
| delete an item × draw an arrow to it | 404, or both are gone |
| **publish × hide the version** | the client never gets the video, whichever came first |
| publish × move | the publication holds one state of the board |
| lose the grant × read the publication | 404 from the moment the removal commits |

---

## 10. API contracts

Under `/api/v1/workspace`.

| Method, path | Authorize | Notes and errors |
|---|---|---|
| `GET /projects/:projectId/canvas` | canvas `view` | the board, or `{ canvas: null }` before the first item. No write on read |
| `POST /projects/:projectId/canvas/items` | `update`; `view` on each target | 1 to 100; creates the board if needed; idempotency key; `CANVAS_LIMIT` 409 |
| `PATCH /projects/:projectId/canvas/items` | `update` | 1 to 200 of `{ id, expectedRowVersion, x?, y?, width?, height?, before?, noteText?, tone? }`; answers per item `ok` or `stale` with the current row |
| `DELETE /projects/:projectId/canvas/items` | `update` | 1 to 200 ids |
| `POST`, `PATCH`, `DELETE …/canvas/edges[/:edgeId]` | `update` | `CANVAS_LIMIT` |
| `GET …/canvas/publications/preview`, `POST …/canvas/publications` | `publish_version` | `CANVAS_NOTHING_VISIBLE` 422 |
| `POST …/canvas/publications/:id/withdraw` | `publish_version` | |
| `GET`, `POST …/canvas/comments`, publication comments | comment actions | the shared comment commands |
| `POST /references/resolve` | per id | §6 |
| `GET /portal/projects/:projectId/canvas` | publication `view`, client projection | 404 when nothing is published |
| `GET /api/v1/share/:token` | link | a `canvas` branch by `scope.type` |

```ts
// GET canvas: positions and references only
{ canvas: { id; rowVersion; publication: { number; publishedAt } | null } | null,
  items: { id; kind; x; y; width; height; stackKey; ref: { id; versionId?; blockId? } | null;
           noteText?: string; tone; rowVersion }[],
  edges: { id; from; to; label: string | null; style; rowVersion }[], _perm }

// external
{ number, publishedAt, items: { ordinal; kind; x; y; width; height; view: RefView }[], edges: { from; to; style }[], _perm }
```

The board comes whole, up to its limits: pan and zoom need every position. It is one query for items and one for arrows; the content of the cards comes from the resolver.

| Code | Copy |
|---|---|
| `CANVAS_LIMIT` | This canvas is full. Remove something first. |
| `CANVAS_NOTHING_VISIBLE` | Nothing here can be shown to the client yet. Share a video, script or storyboard first. |
| item `stale` | Someone moved this. Showing where it is now. |

---

## 11. Events, audit, realtime

- Audit: `canvas.published`, `canvas.withdrawn`, and `canvas.items_deleted` with a count. Moving is not audited.
- Outbox: `canvas.published` (ids only) → Inbox and mail to client contacts with a grant, only if the manager ticks "Tell the client". Comments use `comment.created` (P4).
- **Realtime, staff only.** Room `ws:{workspaceId}:canvas:{canvasId}`, joined after `authorize(view)`. After commit it gets `{ canvasId, itemIds, removedIds }`: ids, no text and no positions. The browser refetches those rows. The room follows the eviction of `access-eviction.ts`: leaving the project closes it within 5 seconds.
- Names of the people on the board, staff only. Live cursors and live dragging are not in the first release.
- **Clients and guests never open a socket for a canvas.** They see a publication, which does not change.

---

## 12. Web (P5-B)

- The tab strip `Normal | Canvas` appears now that both work. The tab is in the URL (`?tab=canvas`).
- The board fills the area under the header. No box around it, hairline toolbar, small icons (DESIGN_SYSTEM §12): select, note, arrow, add from project, zoom, fit.
- **Add from project**: a side panel with search over videos, raw footage, frames, script blocks and tasks; drag in or press Enter.
- "Place on canvas" exists in the menus of section 1, section 2 and the script.
- **Cards** are flat: picture first, one line of title, one line of state. A card that is not available is a quiet outline with "Not available", without its kind.
- **Right drawer slot**, 340 to 420px, over the board, shared by the comments of the canvas and, from Phase 6, **Chat and DMs** (MASTER, P6). Opening it does not move the board. One drawer at a time. The chat provider and its socket mount only when a staff member opens the drawer. In the client portal and share view the slot does not exist and no staff provider is in the tree; a test looks at the bundle's imports.
- **Keyboard**: Tab goes through items by position, arrows move the selection, Enter opens, `Delete` removes with undo, `L` starts an arrow to the next chosen item, `Esc` leaves. Every item has a spoken name: kind, title, state.
- **A list beside the picture**: "Show as list" gives the same items as a plain table, for screen readers and small phones. Below 768px it is the default, and editing is desktop only.
- Undo covers the person's own last 50 steps, in memory.

| State | What shows |
|---|---|
| Empty | "Nothing on the canvas yet." and Add from project |
| Read-only workspace | pan, zoom and play work; no editing, with the reason |
| Offline | changes are held for the open tab and marked "Not saved"; closing warns |
| Published, then changed | "Published 14 Jan. The team's canvas has changed since." |

---

## 13. Test plan

Failing first; exact status codes.

**Oracle.** For each role and each kind, `resolve` answers `available: true` exactly where `authorize(view)` allows the target. The external view equals: publication items whose target the client may open now, computed in the test.

**Leak** (fixture: a board with one of every kind, a marker word in a note, an arrow label, a task title, a raw file name, a hidden version and a team comment)
- Client and guest: the marker is in no response, in the portal, share view, comments, search, mail or error. No canvas id, no item count, no "available: false" in an external response.
- `{ available: false }` is deep-equal for hidden, deleted, foreign and invented ids.
- Task-scoped editor and scriptwriter off the project: 404 on every canvas route.
- A guest with a canvas link cannot open a video that is in the project and not in the publication.
- A socket that joins as a client, a guest or a person without the project is refused; a removed person's socket gets nothing after 5 seconds.

**Behaviour**
- Database alone refuses: an item of another project, two references in one row, a note with a reference, a client comment without a publication, a reply across subjects, NaN and out-of-range positions.
- 200 moves in one call are one statement each for lock, update and event; query counts are equal for 1 and 100 references, above zero.
- Purging a deliverable removes its cards and arrows; a soft-deleted one shows "Not available".
- Golden test: every frozen contract listed in **MASTER §2**, and the script and storyboard comment pages, are byte-identical before and after the canvas migration and the new branch of the comment check.
- `playable` is false until a preview is ready; no response of the resolver holds a video URL.

**Races:** §9.

**Mutation checks** (scratch copy)
1. Return the kind with `available: false`.
2. Skip the second visibility check on the publication read.
3. Copy the note text into the publication.
4. Keep an arrow with one missing end.
5. Take the targets of a mixed batch in insertion order.
6. Join the canvas room without `authorize`.
7. Let a canvas link open any client-visible video of the project.
8. Resolve one id per query.

**Web**
- One `<video>` after playing three cards; none after leaving the last one.
- No request for a video URL before a click.
- Keyboard path: add, move, connect, delete, undo.
- The portal's canvas bundle imports neither the chat provider nor the socket client.

**Manual checklist (needs a browser)**
1. 2,000 items on a laptop: pan, zoom, fit; memory after five minutes.
2. Trackpad, mouse wheel, touch; Chrome, Safari, Firefox.
3. Two people on one board.
4. Publish, open as a client, hide a video, reload.
5. A screen reader through ten cards, and "Show as list".

---

## 14. Decisions, risks, deferred

| Decision | |
|---|---|
| One canvas per project | several boards later need no schema change except the unique key |
| Undo is personal and lives in the tab | a shared history is a different product |
| Notes are always team only | a text for the client belongs in the script or a comment |
| No approval on a canvas | §7 |

**Risks**
- **The widest reader in the product.** It touches every kind of object. Hence one resolver, one answer for "no", and publications that cannot hold internal kinds.
- **Performance is a claim until the spike.** It comes first and can stop the work.
- **React Flow 13 is a young major.** P5-B reads its migration notes and pins it; the board state is ours, so replacing the renderer would not touch data.

| Deferred | Goes to |
|---|---|
| Live cursors, live dragging | after launch |
| Freehand drawing, images dropped straight on the board | after launch; a picture is uploaded to section 2 first |
| Groups and frames around items | after launch |
| Export as picture or PDF | after launch, with the PDF writer of storyboards |
| Several canvases, templates | after launch |

## 15. Sources read

All on 21 December 2026.

| Page | Used for |
|---|---|
| `github.com/xyflow/xyflow/blob/main/LICENSE` | MIT |
| `reactflow.dev/learn/troubleshooting/remove-attribution` | attribution and Pro |
| `reactflow.dev/api-reference/react-flow`, `…/learn/advanced-use/performance`, `…/accessibility` | props, memoisation, keyboard and labels |
| `github.com/tldraw/tldraw/blob/main/LICENSE.md`, `tldraw.dev/pricing`, the licence and licence-key pages of the tldraw documentation | production terms, watermark, behaviour without a key |
| `github.com/excalidraw/excalidraw` `LICENSE` and the props pages of its documentation | MIT, `renderEmbeddable` |
| npm registry: `@xyflow/react`, `tldraw`, `@excalidraw/excalidraw` | versions, peer dependencies |

`tldraw.dev/legal/tldraw-license` answered 404; the same licence was read from the publisher's repository. The description of `onlyRenderVisibleElements` was read from a summary of the props page, not word for word, so the spike checks it.
