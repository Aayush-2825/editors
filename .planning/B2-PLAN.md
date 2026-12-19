# B2 plan: Deliverables and Version page

Planning only. Base: `origin/main` at `f1b2e2cb7d3c187b0cce5e1380abae92bb85572c`. The plan PR is `phase-4.5/B2-plan`.

B2 ships as two PRs: **B2a** (the version page, review comments, timing, the duplicate-row fix), then **B2b** (pagination, unarchive, access request, client-contact offer). Each is built from the latest `origin/main`, on `phase-4.5/B2a-version-page` and `phase-4.5/B2b-lists-access`. (AGENTS.md §5 says to branch from `phase-4.5/setup`; that branch is 31 commits behind `main` and 0 ahead, so this plan uses `main`.)

Where documents disagree: ROADMAP and ARCHITECTURE §11.5 name the tabs "Review / Comments / Versions"; DESIGN_SYSTEM §6.4 and the B2 brief say **Comments, Details, Versions**. This plan follows the latter; the review actions live in the action row (B3).

Everything in the audits below comes from reading the code at the base SHA. Nothing was run.

---

# Part A: B2a

## A1. Current state

### Files

| File | What it does | Verdict |
|---|---|---|
| `apps/web/src/app/projects/[projectId]/videos/[versionId]/page.tsx` | Staff version page | Rewrite. Legacy `@repo/ui`, local fetch state, raw `err.message` |
| `apps/web/src/components/video/video-review-player.tsx` (644 lines) | Stage, transport, comments, drawing, share dialog | Split and replace. Used by staff, portal and guest pages |
| `apps/web/src/app/portal/videos/[versionId]/page.tsx`, `apps/web/src/app/share/[token]/page.tsx` | Client and guest review | Move to the new player and panel |
| `apps/web/src/lib/external-review.ts` | Projection to player shape | Rewrite; rounds fps, turns a null frame into 0 |
| `apps/api/src/routes/videos.ts` | Lists, version detail, comment create, archive, HLS | Keep; additive changes |
| `apps/api/src/routes/share-links.ts` (`POST /api/v1/share/:token/versions/:versionId/comments`) | Guest comment | Same schema change as staff |
| `apps/api/src/commands/comments.ts` | Comment create, audience (D9) | Reuse the audience rules; store the frame sent |
| `apps/api/src/lib/media-wire.ts` | Staff wire shapes | Fix fps and comment frame |
| `packages/authz/src/load/views/{staff,external,common}.ts` | Projections | Reuse. Client comments already filtered by audience independently of the version |
| `packages/authz/src/rules/actions.ts` | `comment`, `comment_client`, `resolve`, `archive` | Reuse as is. `resolve` has no route |
| `apps/web/src/components/ui/*` | New primitives | Reuse |
| `apps/web/src/components/shell/context-panel.tsx` | Context-panel slot | Reuse; `AppStudioFrame` hard-codes its title to "Details" and needs a `contextPanel` pass-through |

### What is wrong

1. **Timecode and frame errors.**
   - `toVersionWire` sends `fps: Math.round(fpsNum / fpsDen)`, so 23.976 becomes 24 and 29.97 becomes 30. `toPlayerVersion` does the same.
   - The client sends `timestampMs`; the server ignores `frameNumber` (except for the range check and annotations) and stores `round(ms / 1000 × fps)`. A time in the second half of frame N stores N+1. At the §9.2 seek target (frame centre) most rates store N+1.
   - The player reads `currentTime` from `timeupdate` (a few times a second), so a note typed during playback can pin a stale time. `requestVideoFrameCallback` is not used.
   - `formatTimecodeMs` and `ui/timecode.tsx` compute `FF` from wall-clock milliseconds, not from the frame count, which is not non-drop-frame timecode.
2. **Dead controls.** "Approve cut" and "Request changes" render disabled with "coming soon". `canApprove` defaults to `true`, and the portal page does not pass it, so **clients see them** (DESIGN_SYSTEM principle 6).
3. **Drawing is exposed** ("Annotate frame"), which DESIGN_SYSTEM §6.4 defers to 5.5.
4. **No keyboard map, no timeline markers, no resolve, no replies, no tabs, no VersionStack.** Comments are a flat list of `<button>`s; a general note (no frame) cannot be written.
5. **Audience control** is a small Select reading "Client / Internal", with no border or label change, and it is not reset between deliverables.
6. **Raw server text** reaches toasts and the page error (`err.message`).

### The duplicate-row cause

The same edit appears as two deliverable rows because **every upload that does not start from a row's "Upload v{n}" button creates a new deliverable**:

- `project-videos-panel.tsx`: both "Upload videos" and drag-and-drop call `setTargetAssetForVersion(null)` and upload with `intent: "new_deliverable"`, naming it from the file name. Dropping a revised cut gives a second row.
- The D11 safeguard was never built. ARCHITECTURE F2 says initiate returns `duplicateSuggestion` (name similarity ≥ 0.8, or the same `partialHash` in the project). `apps/api/src/commands/uploads.ts` returns no such field, and the web never computes or sends `partialHash`.

This is the cause found by reading the code; the original report is not recorded anywhere in the repo (open question Q1).

**Fix (D11: suggest, never merge):**

- `prepareUpload` / `reserveUpload`: for `new_deliverable`, one query over the project's live, unarchived, undelivered deliverables with their version hashes. Return `duplicateSuggestion: { deliverableId, name, nextVersionNumber, match: "name" | "content" } | null`. Only deliverables the caller may both `view` and `upload` to are candidates, so a task-scoped editor learns no other names.
- Name match: lower-case, drop the extension and trailing version markers (`v2`, `_final`, `(1)`), then edit-distance ratio ≥ 0.8. Names whose remaining digits differ ("Reel 1", "Reel 2") never match.
- Content match: web sends `partialHash` = SHA-256 of (size, first 1 MiB, last 1 MiB).
- Web: before transferring any bytes, a Dialog "This looks like a new version of *X*": **Add as v3** (abort the session, initiate `new_version` with a new idempotency key) or **Keep as separate**. Several dropped files ask one at a time.
- Existing duplicate rows are not merged (D11, D14).

## A2. Endpoints

All tenant routes stay in the route inventory and call `authorize` first. No realtime publish or outbox event is added (see Q6).

| Route | Change | Action | Projection | Lock order | Concurrency and errors | Audit |
|---|---|---|---|---|---|---|
| `GET /workspace/videos/versions/:versionId` | changed | `view` | staff wire; `toClientView` | read | — | — |
| `POST /workspace/videos/versions/:versionId/comments` | changed body | `comment` (audience needs `comment_client`) | same | inserts only | 404 parent not visible; 422 `FRAME_OUT_OF_RANGE` | none (as today, Q6) |
| `POST /share/:token/versions/:versionId/comments` | changed body | guest `comment` | `toGuestView` | inserts only | as above | none |
| `POST /workspace/comments/:commentId/resolve` | **new** | `resolve` on `comment` | staff / client | the one comment row | idempotent, below | `comment.resolved` |
| `POST /workspace/comments/:commentId/reopen` | **new** | `resolve` on `comment` | staff / client | the one comment row | idempotent, below | `comment.reopened` |
| `POST /workspace/videos/assets/:assetId/archive` | existing | `archive` | staff | unchanged in B2a | `expectedRowVersion`; 409 `STALE_RESOURCE` | `video.asset_archived` |
| `POST /workspace/uploads` | response adds `duplicateSuggestion` | `upload` | only deliverables the caller may view and upload to | unchanged | unchanged | — |

(All paths are under `/api/v1`.)

### Shapes

Version detail, staff: existing shape plus, all additive:

```ts
version / versions[]: { fpsNum: number|null; fpsDen: number|null; durationFrames: number|null;
                        reviewStatus: ReviewStatus; uploadedBy: { name: string; role: string|null } | null }
comments[]: { frameNumber: number|null; timestampMs: number|null }   // null for a general note
```

`fps` (rounded) stays for the list pages; the player ignores it. The client projection already has `fpsNum`, `fpsDen`, `durationFrames`, `reviewStatus`, and gains nothing.

Comment create (replaces `timestampMs` + `frameNumber`):

```ts
{ body: string; frame: number | null; parentId?: string | null;
  visibility?: "internal" | "client"; annotation?: {...} /* needs a frame */ }
→ 201 { comment, annotation }
```

The server stores `frame` as sent. Web, API and `seed-review-history.ts` change in one commit. There is no transition period: nothing is deployed for real users yet (D14).

Resolve and reopen:

```ts
POST {}  → 200 { comment }     // StaffCommentView fields for staff, ClientCommentView for clients
```

Comments have **no `row_version`** (§5.10: `_perm.rowVersion` is absent for comments), so there is no `expectedRowVersion`. The command is a conditional update (`WHERE id AND resolved_at IS NULL AND deleted_at IS NULL RETURNING`). Zero rows means the state is already reached: answer 200 with the current comment and write no audit row. Exactly one audit row per real change, in the same transaction. No 409 on this route.

Authorization results, from the existing rules and matrix: owner, PM, editor allowed; scriptwriter 403; client only their own comment (another client-audience comment 403, internal comment 404); guest 403; read-only workspace 403; deleted comment 403.

No migration in B2a (Q7 covers `resolved_by`).

## A3. Timing design

New `packages/shared/src/timing.ts`, used by web and API. `FrameRate = { num: number; den: number }`.

| Function | Definition | Use |
|---|---|---|
| `frameFromMediaTime(t, r)` | `round(t × num / den)` | `requestVideoFrameCallback` `metadata.mediaTime` (a frame's presentation timestamp) |
| `frameFromCurrentTime(t, r)` | `floor(t × num / den + 1e-6)` | fallback with `timeupdate` / `currentTime`, which is anywhere inside a frame |
| `seekTimeForFrame(f, r)` | `(f + 0.5) × den / num` | every seek |
| `nominalFps(r)` | `round(num / den)` | timecode counting |
| `formatFrameTimecode(f, r)` | NDF `HH:MM:SS:FF` counted from frames: `FF = f % nominal`, seconds from `floor(f / nominal)` | player, composer chip, comment rows |
| `proxyRate(r)` | halve while `num/den > 60` (same rule as the worker's `decideFrameRate`) | step size |
| `clampFrame(f, durationFrames)` | `0 … durationFrames − 1` | all of the above |

ARCHITECTURE §9.2 writes `round(mediaTime …)` and then "fallback to `currentTime`" without saying which rounding the fallback takes; the `floor` rule is the clarification (Q3).

**Where fps comes from:** `versions.fps_num` / `fps_den`, written by the worker from `ffprobe`, sent in both wire shapes. If either is null the version is not `ready`, so the player shows the processing state. No 24 fps fallback in the player.

**Frames are source frames** (§9.2). For sources up to 60 fps, proxy and source rates are equal. Above 60 fps the proxy is halved: stored frames stay in source numbering, `,` and `.` step one proxy frame, and accuracy is ±1 *proxy* frame.

**Round trip of a pinned time:** presented frame → `frameFromMediaTime` → stored integer → `seekTimeForFrame` (centre of the frame, half a frame of margin each side) → presented frame → same integer. The server never converts it.

**Start offset (the main technical risk).** The proxy is HLS MPEG-TS with B-frames; hls.js may place the first video frame a little after `currentTime = 0`. If so every reading is off by the same amount. The first work item is to measure this with a burned-in fixture. If non-zero, the player records `mediaTime` of the first frame as an offset and applies it in both directions. The number is not assumed here.

### Fixtures (unit, written first)

| Rate | num/den | nominal | frame | seek time (s) | timecode |
|---|---|---|---|---|---|
| 23.976 | 24000/1001 | 24 | 1800 | 75.095854 | 00:01:15:00 |
| 24 | 24/1 | 24 | 1800 | 75.020833 | 00:01:15:00 |
| 25 | 25/1 | 25 | 1800 | 72.020000 | 00:01:12:00 |
| 29.97 NDF | 30000/1001 | 30 | 1800 | 60.076683 | 00:01:00:00 |
| 30 | 30/1 | 30 | 1800 | 60.016667 | 00:01:00:00 |
| 59.94 | 60000/1001 | 60 | 1800 | 30.038342 | 00:00:30:00 |
| 119.88 (proxy 59.94) | 120000/1001 | 120 | 1800 | 15.019171 | 00:00:15:00 |

For each rate also: frames 0, 1, nominal−1, nominal, the last frame, and one past 10 hours. Round trips over a range of `f`, feeding each reader what it really gets: `frameFromMediaTime` the frame's start time `f × den / num`, `frameFromCurrentTime` the seek time (the two are not interchangeable: rounding a frame-centre time gives `f + 1`). A time at 0.01, 0.5 and 0.99 of a frame gives that frame with `frameFromCurrentTime`.

**Not covered (parked):** drop-frame timecode; true VFR accuracy against the original (the worker snaps VFR to a standard rate and the proxy is CFR at that rate, so we are accurate against the proxy only); WebCodecs stepping; `duration_frames` derived from container duration can be off by one at the very end; native HLS in Safari (manual checklist).

### Browser validation

§9.2 asks for a Playwright test on Chromium in CI: seek to N, read the frame, compare the burned-in number, |error| ≤ 1, at 23.976, 25, 29.97, 30. It reads canvas pixels and produces no screenshots. Fixtures encode the frame number as black and white blocks (generated with FFmpeg, no OCR). Playwright is not installed yet, and its bundled Chromium is likely to lack H.264, so the job would use the `chrome` channel (to verify). See Q2.

## A4. Components and state

### `components/ui/`

The 12 roles of AGENTS.md (avatar, button, card, dialog, empty state, skeleton, spinner, status badge, table, tabs, toast, tooltip) already exist there. Nothing below duplicates one.

| New | Why it is needed |
|---|---|
| `action-button.tsx` | Mandatory in §11.2. A thin wrapper that renders `Button` or `ConfirmButton` from `_perm`: in `actions` → enabled; in `denied` (`state`, `read_only`) → `aria-disabled` with copy; otherwise nothing. Not a second button |
| `version-stack.tsx` | Mandatory (§11.2, DESIGN_SYSTEM §5). Composes `VersionChip` |
| `comment-composer.tsx` | DESIGN_SYSTEM §5 and §6.4. Presentational; composes `Button`, `SegmentedControl` and a textarea |
| `error-state.tsx` | §11.2 `ErrorState`: inline message, retry, request id. No existing role covers it. No-access uses `EmptyState` |

Skeleton gains a `player` shape inside the existing file.

`lib/reason-copy.ts`: fixed map keyed `"<action>:<reason>"` with a per-reason fallback for disabled controls, and by error code for failed requests (`STALE_RESOURCE`, `FRAME_OUT_OF_RANGE`, `WORKSPACE_READ_ONLY`, …). Unknown code → one generic sentence.

Archive: `ActionButton` with "Archive" / "Confirm archive", `expectedRowVersion` from `_perm`; 409 → refetch and fixed toast. Note that `denied` has no entry for role denials, so editors see nothing.

### `components/review/` (new)

`version-page` (staff container), `review-player` (stage, `annotationControls` slot, empty), `transport-bar`, `timeline` (markers), `comments-panel` (filters All, Open, Team, Client; only All and Open for clients and guests), `comment-thread`, `details-tab`, `versions-tab`, hooks `use-frame-clock` and `use-player-keys`. Portal and guest pages use `review-player` and `comments-panel`; `video-review-player.tsx` is deleted. The Excalidraw overlay is no longer mounted (Q4). The existing share dialog and visibility toggle move to the page header unchanged (B6 replaces them).

Layout: player column plus context panel (340 to 420px); overlay below 1280px; **below 1024px the comments stack under the player**, because an overlay would hide the video while commenting (DESIGN_SYSTEM §4.2 lists review as a mobile surface).

### State

| State | Where |
|---|---|
| Version detail, comments | TanStack Query keyed `["version", id]`; mutations invalidate; refetch on focus |
| Tab, frame, comment (`?tab`, `?f`, `?c`) | URL, with `nuqs` 2 (§10; new catalog dependency) |
| Current frame, playing, rate | `use-frame-clock`, local |
| Composer text, pin | local to the composer |
| Audience | local, composer keyed by `deliverableId`: resets on another deliverable, survives a version switch; default `Team only` |

### Composer rules

- Pinned by default. The chip follows the playhead until the box is focused; focusing pauses and freezes the frame. Unpin → general note (`frame: null`).
- Audience control only when `_perm` has `comment_client` and the viewer is staff: `Team only` / `Client can see`. Choosing the latter adds the `--status-info` border, "Visible to client", and "Post to client". Editors and scriptwriters, clients and guests get **no control**. The client and guest request carries no `visibility`.
- Replies (Q5) show "Replying in Team/Client thread" and no control.

### Markers and keys

- Colour is state (open `attention`; resolved hollow `--fg-muted`), shape is audience (circle client, diamond internal), no red. Each marker is a button with a label such as "Open team comment by Priya at 00:00:14:08"; Enter seeks and opens it. Markers on one spot stay separately focusable. General notes and replies have none.
- Space play/pause; `,` `.` step; `←` `→` seek 5s; `C` focus composer; `K` pause; `L` 1×, 2×, 4×; `J` reverse at the same speeds by repeated seeks (browsers do not reliably play backwards). Keys are ignored in text fields, with Ctrl/Cmd/Alt, inside dialogs, and Space/Enter on a focused button keeps its own meaning.

## A5. Tests (failing first)

**API**
- Leak: a version with an open internal request, an internal comment, an internal reply, a resolved internal comment and a client comment. For client and guest: detail, share view and both create responses contain no internal text, id or count (`replyCount` counts client replies only); resolve on an internal comment is 404; a reply to it is 404.
- Comment create: the stored frame equals the sent frame at 23.976 and 29.97; `frame: null`; range; client sending `visibility: "internal"` still gets `client`; editor sending `client` gets `internal`.
- Resolve/reopen: the matrix above with exact statuses; read-only; other workspace 404; repeat call 200 with no second audit row. `permission-matrix.md` already has `resolve` rows: add comment-resource rows (own, others', internal, deleted) and regenerate, do not edit by hand.
- Concurrency, looped (50): two resolves → one audit row; resolve against reopen → audit rows match the final state.
- Query count, constant for 1 and 50: version detail (staff and client, comments from several authors and guests), resolve, upload initiate with 1 and 50 deliverables. Assert above zero first.
- Duplicate suggestion: name and hash matches; "Reel 1" vs "Reel 2"; archived and delivered excluded; task-scoped editor gets no other names; other project never.
- Route inventory and tenant fuzz: the two new routes.

**Web**
- Composer: default `Team only`; border, label and button text change; reset on deliverable change; no control for editor, client, guest; client payload has no `visibility`.
- `ActionButton`: enabled, `aria-disabled` with mapped copy, hidden; never renders a server message. Archive needs two presses; Escape and blur cancel; 409 refetches.
- Markers: colour and shape per state and audience, no urgent class, focusable, labels, Enter seeks.
- Keys: the whole map, and each ignore case.
- Version page: three tabs; no "Draw", no decide buttons, no "coming soon" for any role.
- Upload panel: the suggestion dialog, both choices.

**Shared:** the fixtures in A3.

**Needs a browser (manual checklist)**
1. Upload a burned-in 23.976 and a 29.97 file. Step 20 frames each way; the timecode matches the picture within one frame, including frame 0.
2. Pin a note mid-playback; reload; click it; the same frame appears.
3. Repeat step 2 in Safari.
4. Space, `,` `.`, J K L, arrows, C; then type those characters in the composer.
5. Tab through markers and open one.
6. 1440×900 and 1280×800: composer, actions and version stack visible without scrolling. 1024 and 390 wide: video stays visible while commenting.
7. As a client and as a guest: no audience control, no team note, no decide buttons.
8. Drop a revised file onto a project that has the first cut; choose "Add as v2".
9. Read-only workspace: disabled controls explain why.

## A6. Commit layers (one PR)

1. `shared: frame timing functions and fixtures`
2. `api, web: comments carry the frame, not milliseconds` (with fps and nullable frame in wire shapes; fixes the existing player)
3. `api: resolve and reopen comments` (matrix, leak, concurrency)
4. `api: version detail fields; upload duplicate suggestion`
5. `web: ActionButton, reason copy, VersionStack, CommentComposer, ErrorState`
6. `web: review player, frame clock, timeline markers, keys` (all three surfaces)
7. `web: version page, comments panel, Details and Versions tabs, archive`
8. `web: offer "add as new version" on upload`
9. `test: burned-in timing check in Chromium` (if Q2 is yes); doc updates for Q3

The start-offset measurement is done between layers 1 and 2.

---

# Part B: B2b

## B1. Current state

### Lists

Only `GET /workspace/tasks` (cursor `ISO|id`, `limit`, `hasMore`, `nextCursor`) and channel messages (two query fields) page. Its cursor is truncated to milliseconds while Postgres keeps microseconds, so rows written by `defaultNow()` can be skipped at a page edge; the new helper fixes this.

| List | Today | Plan |
|---|---|---|
| `projects` | all | page |
| `projects/:id/videos` (deliverables) | all, filtered by `authorize` after the query | page |
| `tasks` | cursor | move to the shared helper |
| `projects/:id/files` | all | page |
| `members`, `invitations`, `clients` | all | page |
| `projects/:id/members` | all workspace members | page |
| `share-links` | all | page |
| `portal` | all projects and deliverables | page deliverables; projects whole (Q10) |
| `share/:token` | all deliverables, versions, comments | page deliverables |
| version comments | all, inside version detail | new `GET …/versions/:versionId/comments`, default and cap 200; the player loads every page for the timeline (Q9) |
| `billing/invoices` (20), billing page snapshots (30), payout summary lists (50) | silently capped | page invoices and payout lists; snapshots stay a 30-day window |

**Proposed exemptions** (Q8): small configuration lists (`workflow-statuses`, `custom-fields`, `me/consents`, `project folders`, `dashboard layout`); versions of one deliverable; aggregates (`workload`, `billing`); exports (`*.csv`, folder download); `search` (already limited per type).

**Proposed moves** (§8): `tasks/kanban`, notifications, activity, audit logs, chat, scripts, guides, library, platform lists.

Web callers that depend on getting everything: member, client and project pickers (projects directory, team, chat, scripts), the review queue (first 12 projects), and the videos panel (folder counts and folder filter computed in the browser).

### Unarchive

`archive` exists (`routes/videos.ts`, `commands/deliverables.ts`). No unarchive action or route. Two gaps in archive: it does not call `recomputeTask`, although `packages/commands/src/task.ts` ignores archived deliverables; and it takes no explicit lock.

### Access request

Nothing exists. `access_requests` is the **platform** sign-up table (`apps/web/src/app/request-access`); it must not be reused. An unassigned editor gets 404 for a project, so they cannot see its name.

### Client contacts

`POST /projects` accepts `clientId` and inserts the project and its audit row outside a transaction. Grants are added one member at a time through `PUT /projects/:projectId/client-access`. Client grants are strict (A5.3b), so a new project is invisible to the client's contacts.

## B2. Endpoints

### Pagination

`GET … ?cursor=<opaque>&limit=<1..100, default 50>` → existing keys plus `nextCursor: string | null`. Same actions and projections as today.

- Cursor: base64url JSON of the last row's sort keys, validated by zod; bad value → 400 `INVALID_CURSOR`. It carries no scope; tenancy and visibility stay in `WHERE`.
- Order: always `(sort key, id)`. `createdAt` for most lists; `updatedAt` where recency is the point (deliverables, tasks, projects), with the web de-duplicating by id if a row moves.
- One helper in `@repo/db` (apps cannot use `sql`), comparing at millisecond precision.
- **Visibility moves into the query** (`visibleDeliverableCondition` exists; client and guest conditions are needed), with `authorize` still applied to what comes back. Filtering after `LIMIT` would give short or empty pages.
- Videos list: `folderName` / `unfiled` query parameters and server `folderCounts` for the caller's visible rows.
- Notification `unreadCount` moves with notifications to B4.
- Query count stays constant: page query, one policy load, one data load.

Locks, row versions, audit, migrations: none.

### Unarchive

`POST /api/v1/workspace/videos/assets/:assetId/unarchive` `{ expectedRowVersion }` → `{ asset }`

- Action: **new** `unarchive` on `deliverable` (owner, PM; `state` when not archived; blocked read-only). A new action needs approval (Q11). Staff only.
- Lock order (§6.6): `deliverables` FOR UPDATE → open `review_requests` → `versions` → `tasks`; re-read, `updateVersioned`, `recomputeTask`, audit, commit. Archive takes the same path, which fixes both gaps.
- Errors: stale → 409 `STALE_RESOURCE` with the current row; fresh but not archived → 409 `INVALID_TRANSITION`. As the review routes do, a `state` denial falls through to the command so the answer does not depend on timing.
- Audit: `video.asset_unarchived`. No migration.
- UI: `ActionButton` on the version page header and the archived row; lists get an "Archived" filter.

### Access request

| Route | Action | Result |
|---|---|---|
| `POST /workspace/projects/:projectId/access-requests` `{ message? }` + `Idempotency-Key` | **new** workspace action `request_project_access` (editor) | always `202 { status: "received" }` |
| `GET /workspace/access-requests?status=&cursor=` | `manage_projects` | `{ requests: [{ id, project:{id,name}, user:{name,role}, message, status, rowVersion, createdAt }], nextCursor }` |
| `POST /workspace/access-requests/:id/decision` `{ decision: "approve"\|"decline", expectedRowVersion }` | `manage_access` on the project | `{ request }` |

- **No disclosure:** 202 with the same body and query count whether the project exists, is in another workspace, is already assigned, or already has a pending request. No names are returned. Entry point: the no-access state of a project or version link the editor was given (Q12).
- Managers, clients and scriptwriters get 403 (Q13). At most 10 pending per user; further calls still answer 202 and store nothing.
- **Migration `0020_project_access_requests`**: table `project_access_requests` (id, workspace_id, project_id, user_id, message, status `pending|approved|declined`, decided_by, decided_at, row_version, event_seq, timestamps), UUID check, composite FKs, partial unique `(workspace_id, project_id, user_id) WHERE status='pending'`, runtime grants.
- Lock order for approve: `workspace_members` (the editor, FOR UPDATE) → `projects` FOR SHARE → the request row; then re-check the role and insert the assignment through the same command `PUT …/member-assignments` uses. §6.6 gains `project_access_requests` after `projects`.
- Errors: stale → 409 `STALE_RESOURCE`; already decided → 409 `INVALID_TRANSITION`; requester no longer an editor → 409 `MEMBER_CHANGED`.
- Audit: `project.access_requested`, `project.access_request_approved` / `_declined`, in the same transaction.
- Notification: outbox `project.access_requested` → Inbox for the project's PMs (else owners); `project.access_decided` → the editor. New event and notification types extend §6.4 and F10 (Q14).
- Both new actions and the table need matrix rows and tenant-fuzz entries.

### Client-contact offer

`POST /api/v1/workspace/projects` gains `grantClientContacts?: boolean` (default `false`) → `{ project, grantedContacts: number }`.

- Actions: `manage_projects`; when the flag is true also `manage_access` (both owner and PM; no new way to grant).
- "Contacts" = current `workspace_members` with role `client_reviewer` and that `clientId`. Pending invitations are not included (Q15). The flag without a `clientId` → 400.
- One transaction: lock those member rows FOR UPDATE ascending → insert project → `client_project_access` rows → audit `project.created` and one `project.client_access_updated` per contact. No `row_version` (new row). No migration.
- Web: a checkbox in the new-project dialog, shown when a client with at least one contact is chosen, unchecked: "Give this client's contacts access (3 people)". The client list response gains `contactCount`.

## B3. Timing

No timing changes.

## B4. Components and state

- No new primitive. "Load more" is `DataTable`'s cursor pagination (no infinite scroll); card lists use the same `Button`.
- `lib/use-cursor-list.ts`: `useInfiniteQuery` wrapper. `fetchAll` for pickers, capped and typed, so truncation cannot be silent.
- `components/projects/access-requests-panel.tsx` (PM), `request-access-state.tsx` (editor, `EmptyState` + one action), a checkbox in the existing dialog.
- Page position stays in query cache; filters in the URL.

## B5. Tests (failing first)

- Helper: round trip, bad cursor 400, limit cap, equal timestamps, microsecond timestamps at a page edge, a row inserted between pages.
- Per endpoint: every row exactly once across pages; full pages when many rows are invisible to the caller (task-scoped editor, client, guest); query count above zero and equal for 1 and 50; leak suite over every page.
- Unarchive: matrix, read-only, unassigned editor, other workspace 404, task recompute in both directions. Looped: unarchive × unarchive (one 200, one 409, one audit row); archive × unarchive; unarchive × upload initiate.
- Access request: identical 202 for the five cases; role denials; approve gives access, decline does not; looped approve × decline and approve × member removal (never an assignment for a removed or demoted member).
- Client offer: default grants nothing; true grants exactly that client's contacts; other client's contacts never; audit rows; looped against member removal.
- Web: Load more, pickers past one page, request state, panel, checkbox unchecked by default.
- Manual: Load more on a seeded long list; request as an editor from a copied link, approve as PM, reload as editor; create a client project with and without the box and check the portal.

## B6. Commit layers (one PR)

1. `db, shared: opaque cursor helper`
2. `api, web: page projects, deliverables and tasks`
3. `api, web: page team, share link, file and billing lists`
4. `api, web: page portal, guest and comment lists`
5. `authz, api, web: unarchive; archive takes the lock order`
6. `db: project access requests (0020)`
7. `api, events, web: request and decide project access`
8. `api, web: offer client contacts access on a new project`

Layers 1 to 4 are a large diff. If you prefer smaller reviews, ship them as B2b and layers 5 to 8 as B2c.

---

# 7. Open questions and risks

| # | Question | Recommendation |
|---|---|---|
| Q1 | Is the duplicate row you saw the upload-creates-a-new-deliverable case? | Assume yes. If you saw two rows for one upload, send the steps; that would be a different bug |
| Q2 | §9.2 wants a Playwright timing test in CI; you asked for no automated screenshots | Include it: it compares pixels and saves no screenshots. It adds Playwright and a CI job |
| Q3 | §9.2 does not give the rounding for the `currentTime` fallback | `floor`; add one line to §9.2 |
| Q4 | Stop showing existing drawings, as well as drawing? §12.1 step 5 ("comments at frame 768 with a drawing") conflicts with DESIGN_SYSTEM's deferral to 5.5 | Stop both in B2a; keep the data and API; amend step 5 before B9 |
| Q5 | Are replies in B2a? The API takes `parentId`; editors can only reach the client through replies (§5.6) | Yes, one level |
| Q6 | Comment create writes no audit row and no outbox event (F4, invariant 9) | Leave comment events to B4; audit resolve and reopen now |
| Q7 | §7.2 has `comments.resolved_by`; the table does not | Skip in B2a; the audit row names the actor. Add it when a screen shows "Resolved by" |
| Q8 | "Every list endpoint": accept the exemptions and moves? | Yes |
| Q9 | Comments paged, although the timeline needs all of them | Page with cap 200 and load all pages |
| Q10 | Portal projects stay unpaged | Yes; a client has few |
| Q11 | New action `unarchive` | Approve it |
| Q12 | How does an editor name a project they cannot see? | Only from a link they already have, with a uniform answer. A project directory would loosen access |
| Q13 | May scriptwriters request access too? | Editors only, as the roadmap says |
| Q14 | New event and notification types for access requests | Approve them |
| Q15 | Offer access to contacts invited but not yet accepted? | No; show only current contacts |
| Q16 | §11.5 and §11.4 also describe the Deliverables list (one row per deliverable with VersionStack, status, row action), which your B2a scope does not name | B2a adds only `VersionStack` and the status badge to the rows; rebuild the list in B2b with its pagination if you want it, otherwise it has no milestone |
| Q17 | Archiving a deliverable with an open review request leaves the request open | Keep allowing it for now; decide in B3 with the request UI |

**Risks**

- Proxy start offset (A3): could move every frame by one or two. Measured first.
- The player is shared by three surfaces, so B2a changes client and guest screens too.
- The comment body change breaks tabs left open across a deploy (400). Acceptable before launch.
- Moving visibility into SQL for pagination is where a leak could appear; `authorize` stays as the second check.
- Sources over 60 fps are accurate to one proxy frame, two source frames.

# 8. Deferred items: proposed moves

| Item | Now listed | Proposal | Reason |
|---|---|---|---|
| Comment resolve route (A6) | B2/B3 | **B2a** | Panel and markers need it |
| Comment audience change (A6) | B2/B3 | B3 | Out of scope here; needs a rule for replies and client-visible history |
| `expiresAt` and expiry job (A6) | unassigned | B3 | Belongs with due dates in the request UI |
| Per-folder assignment | "B2 also, if still wanted" | Drop from B2; after Gate 1 | ARCHITECTURE §5.6 already defers it past Gate 1 |
| `Idempotency-Key` on comment create | Later | Stays Later | Needs a per-audience stored response |
| Pagination: `tasks/kanban` | B2 | B5 | Columns and drag order are redesigned there |
| Pagination: notifications and unread count | B2 | B4 | Inbox rebuild. Today `unreadCount` only counts the newest 50 |
| Pagination: audit logs, activity | B2 | B8 | Audit UI defines filters and order |
| Pagination: chat, scripts, guides, library | B2 | Phase 5 / 6 | Out of scope until Gate 1 |
| Pagination: platform lists | B2 | B7 | Console rebuild |
| Unlocked reads in `deleteDeliverable` | B-phase hardening | B2b layer 5 | Same code and lock order |
| Unlocked reads in task transition and `PATCH /tasks/:id` | B-phase hardening | B5 | Task code |
| `PATCH …/visibility` and `…/download-access` write no audit row and take no `expectedRowVersion` (found in this audit) | not listed | B6 | Send to client replaces the path; say if it should be fixed sooner |
| Archived deliverables stay visible to clients and share links (found in this audit) | not listed | B6 | A sharing rule to decide with the registry |
