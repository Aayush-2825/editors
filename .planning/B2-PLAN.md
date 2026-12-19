# B2 plan: Deliverables and Version page

Planning only. Base: `origin/main` at `f1b2e2cb7d3c187b0cce5e1380abae92bb85572c`. The plan PR is `phase-4.5/B2-plan`.

B2 ships as separate PRs, in this order, each built from the latest `origin/main`:

1. **B2a** (`phase-4.5/B2a-version-page`): the version page, review comments, timing, the duplicate-row fix.
2. **B2a-T** (`phase-4.5/B2a-timing-test`): the browser timing test (§A7).
3. **B2c** (`phase-4.5/B2c-lists-access`): unarchive, access request, client-contact offer.
4. **B2b** (`phase-4.5/B2b-pagination`): cursor pagination.

The decisions in §7 are made. Q1 is assumed until the user confirms it.

The tabs are **Comments, Details, Versions** (ROADMAP and ARCHITECTURE §11.5 are amended with this plan); the review actions live in the action row (B3).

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

This is the cause found by reading the code; the original report is not recorded in the repo. Q1: assumed to be this case, **user to confirm**.

**Fix (D11: suggest, never merge):**

- `prepareUpload` / `reserveUpload`: for `new_deliverable`, one query over the project's live, unarchived, undelivered deliverables with their version hashes. Return `duplicateSuggestion: { deliverableId, name, nextVersionNumber, match: "name" | "content", matchedVersionNumber: number | null } | null`. A content match wins over a name match. Only deliverables the caller may both `view` and `upload` to are candidates, so a task-scoped editor learns no other names.
- Name match: lower-case, drop the extension and trailing version markers (`v2`, `_final`, `(1)`), then edit-distance ratio ≥ 0.8. Names whose remaining digits differ ("Reel 1", "Reel 2") never match.
- Content match: web sends `partialHash` = SHA-256 of (size, first 1 MiB, last 1 MiB). It is already stored (`versions.content_sha256_partial`), so there is no migration; versions uploaded before B2a have none and can only match by name.
- Web: before transferring any bytes, one Dialog per file, several files one at a time. The wording depends on the match:
  - **name:** "This looks like a new version of *X*." → **Add as v3** (abort the session, initiate `new_version` with a new idempotency key) or **Keep as separate**.
  - **content:** "This exact file is already uploaded as v2 of *X*, add anyway?" → **Add anyway** (continue the upload as started) or **Cancel** (abort the session; the default).
- Existing duplicate rows are not merged (D11, D14).

## A2. Endpoints

All tenant routes stay in the route inventory and call `authorize` first. No realtime publish or outbox event is added (see Q6).

| Route | Change | Action | Projection | Lock order | Concurrency and errors | Audit |
|---|---|---|---|---|---|---|
| `GET /workspace/videos/versions/:versionId` | changed | `view` | staff wire; `toClientView` | read | — | — |
| `POST /workspace/videos/versions/:versionId/comments` | changed body | `comment` (audience needs `comment_client`) | same | inserts only | 404 parent not visible; 422 `FRAME_OUT_OF_RANGE`, 422 `ANNOTATION_NOT_ACCEPTED`, 422 `REPLY_DEPTH` | none (as today, Q6) |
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
  visibility?: "internal" | "client" }          // no annotation, no timestampMs
→ 201 { comment, annotation }
```

The server stores `frame` as sent and **derives `timestampMs`** from it and the exact rational rate: `round(frame × fps_den × 1000 / fps_num)` (null for a general note). Clients send `frame` only.

- **Range:** the server accepts `0 ≤ frame ≤ duration_frames`, as today; the web clamps to `duration_frames − 1`.
- **Annotation (Q4):** the create schema drops `annotation` and refuses a request that carries it with 422 `ANNOTATION_NOT_ACCEPTED`. Zod strips unknown keys and this API answers 400 to schema errors, so the handler checks for the key and answers 422 itself. `video_annotations` rows stay, the read shapes are unchanged, and nothing renders them.
- **Replies (Q5):** one level. A `parentId` that is itself a reply → 422 `REPLY_DEPTH`.

Web, API, `seed-review-history.ts` and the tests that post annotations (the Gate 1 scenario and `phase3.integration.test.ts`) change in one commit. There is no transition period: nothing is deployed for real users yet (D14).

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

The fallback rounds down (Q3); ARCHITECTURE §9.2 now says so.

**Where fps comes from:** `versions.fps_num` / `fps_den`, written by the worker from `ffprobe`, sent in both wire shapes. If either is null the version is not `ready`, so the player shows the processing state. No 24 fps fallback in the player.

**Frames are source frames** (§9.2). For sources up to 60 fps, proxy and source rates are equal. Above 60 fps the proxy is halved: stored frames stay in source numbering, `,` and `.` step one proxy frame, and accuracy is ±1 *proxy* frame.

**Round trip of a pinned time:** presented frame → `frameFromMediaTime` → stored integer → `seekTimeForFrame` (centre of the frame, half a frame of margin each side) → presented frame → same integer. The server never converts it.

**Start offset (the main technical risk).** Fix it at transcode: the first video frame of the preview must be at time 0.

Measured on 2026-12-19 with a local ffmpeg 9.0 build (not the worker image), the worker's codec and HLS arguments, a 25 fps test pattern with 48 kHz audio, `ffprobe` on the first segment:

| Encode arguments | video `start_time` (s) | audio `start_time` (s) |
|---|---|---|
| today's | 1.480000 | 1.458667 |
| `-muxdelay 0 -muxpreload 0` | 0.080000 (B-frame delay) | 0.058667 |
| and `-bf 0` | 0.021333 (AAC priming) | 0.000000 |
| and `-af asetpts=PTS+1024` | **0.000000** | **0.000000** |
| `-bf 0`, no audio | 0.000000 | — |

So B2a sets `-muxdelay 0 -muxpreload 0 -bf 0` and, when there is audio, `-af asetpts=PTS+1024`. That plays the audio 21 ms late (1024 samples at 48 kHz); if that is not acceptable, the alternative is a different segment format, and the B2a PR says which it took. Turning B-frames off makes previews somewhat larger. A worker test asserts `start_time` is 0 with and without audio, at 23.976, 25 and 29.97. The B2a PR reports the measured values from CI.

The player offset (`mediaTime` of the first presented frame, applied in both directions) is a **fallback only**, for previews encoded before this change, which are not re-encoded. 1.48 s is the file's timestamp, not necessarily what hls.js shows, so the B2a PR also reports the `mediaTime` of frame 0 in a real browser for one old and one new preview.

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

### Browser validation (separate PR)

§9.2 asks for a Playwright test on Chromium in CI. It is its own PR after B2a (§A7), so B2a relies on the unit fixtures, the worker test and the manual checklist.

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

`version-page` (staff container), `review-player` (stage, `annotationControls` slot, empty), `transport-bar`, `timeline` (markers), `comments-panel` (filters All, Open, Team, Client; only All and Open for clients and guests), `comment-thread`, `details-tab`, `versions-tab`, hooks `use-frame-clock` and `use-player-keys`. Portal and guest pages use `review-player` and `comments-panel`; `video-review-player.tsx` is deleted. The Excalidraw overlay is no longer mounted, so existing drawings stop rendering (Q4). The existing share dialog and visibility toggle move to the page header unchanged (B6 replaces them).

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
- Comment create: the stored frame equals the sent frame at 23.976 and 29.97; `frame: null`; `timestampMs` derived from the frame at each rate; `frame == duration_frames` accepted and one more refused; `annotation` → 422 and nothing written; reply to a reply → 422; client sending `visibility: "internal"` still gets `client`; editor sending `client` gets `internal`.
- Resolve/reopen: the matrix above with exact statuses; read-only; other workspace 404; repeat call 200 with no second audit row. `permission-matrix.md` already has `resolve` rows: add comment-resource rows (own, others', internal, deleted) and regenerate, do not edit by hand.
- Concurrency, looped (50): two resolves → one audit row; resolve against reopen → audit rows match the final state.
- Query count, constant for 1 and 50: version detail (staff and client, comments from several authors and guests), resolve, upload initiate with 1 and 50 deliverables. Assert above zero first.
- Worker: preview `start_time` is 0, with and without audio.
- Duplicate suggestion: name and hash matches, hash match reports the version number and wins; "Reel 1" vs "Reel 2"; archived and delivered excluded; task-scoped editor gets no other names; other project never.
- Route inventory and tenant fuzz: the two new routes.

**Web**
- Composer: default `Team only`; border, label and button text change; reset on deliverable change; no control for editor, client, guest; client payload has no `visibility`.
- `ActionButton`: enabled, `aria-disabled` with mapped copy, hidden; never renders a server message. Archive needs two presses; Escape and blur cancel; 409 refetches.
- Markers: colour and shape per state and audience, no urgent class, focusable, labels, Enter seeks.
- Keys: the whole map, and each ignore case.
- Version page: three tabs; no "Draw", no decide buttons, no "coming soon" for any role.
- Upload panel: both dialog wordings and every choice.
- Review queue: an archived deliverable is not listed (Q17).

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

Also in B2a, from Q16 and Q17: the existing deliverable rows gain `VersionStack` and the status badge and nothing else (the Work tab rows are B5); the staff asset wire gains `archivedAt`, and the review queue (`apps/web/src/app/review/page.tsx`) excludes archived deliverables.


1. `shared: frame timing functions and fixtures`
2. `api, web: comments carry the frame, not milliseconds` (with fps and nullable frame in wire shapes; fixes the existing player)
3. `api: resolve and reopen comments` (matrix, leak, concurrency)
4. `api: version detail fields; upload duplicate suggestion`
5. `web: ActionButton, reason copy, VersionStack, CommentComposer, ErrorState`
6. `web: review player, frame clock, timeline markers, keys` (all three surfaces)
7. `web: version page, comments panel, Details and Versions tabs, archive`
8. `web: offer "add as new version" on upload`
9. `web: status badge and VersionStack on deliverable rows; review queue skips archived`

`worker: preview video starts at time 0` (with its test) is the first layer, before layer 1. The Gate 1 scenario test changes to a comment without a drawing in layer 2 (ROADMAP and ARCHITECTURE §12.1 are amended here).

## A7. B2a-T: browser timing test (own PR, after B2a)

1. **Prove the runner first:** a CI job on the Playwright `chrome` channel plays one worker-made preview (H.264 main and AAC, HLS through hls.js) and reads a decoded frame. If it cannot, stop and report; do not write the test around it.
2. Then the §9.2 test: fixtures with the frame number as black and white blocks (generated with FFmpeg, no OCR) at 23.976, 25, 29.97 and 30; seek to N, read canvas pixels, |error| ≤ 1. No screenshots are saved.

---

# Part B: B2c, then B2b

B2c is unarchive, access request and the client-contact offer (with the two audit rows below). B2b is pagination and is built last.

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

**Exemptions** (Q8): small configuration lists (`workflow-statuses`, `custom-fields`, `me/consents`, `project folders`, `dashboard layout`); versions of one deliverable; aggregates (`workload`, `billing`); exports (`*.csv`, folder download); `search` (already limited per type).

**Moves** (§8): `tasks/kanban`, notifications, activity, audit logs, chat, scripts, guides, library, platform lists.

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

- Action: **new** `unarchive` on `deliverable` (owner, PM; `state` when not archived; blocked read-only). Approved (Q11). Staff only.
- Lock order (§6.6): `deliverables` FOR UPDATE → open `review_requests` → `versions` → `tasks`; re-read, `updateVersioned`, `recomputeTask`, audit, commit. Archive takes the same path, which fixes both gaps.
- Errors: stale → 409 `STALE_RESOURCE` with the current row; fresh but not archived → 409 `INVALID_TRANSITION`. As the review routes do, a `state` denial falls through to the command so the answer does not depend on timing.
- Audit: `video.asset_unarchived`. No migration.
- UI: `ActionButton` on the version page header and the archived row; lists get an "Archived" filter.

### Access request

| Route | Action | Result |
|---|---|---|
| `POST /workspace/projects/:projectId/access-requests` `{ message? /* max 500 characters */ }` + `Idempotency-Key` | **new** workspace action `request_project_access` (editor) | always `202 { status: "received" }` |
| `GET /workspace/access-requests?status=` | `manage_projects` | `{ requests: [{ id, project:{id,name}, user:{name,role}, message, status, rowVersion, createdAt }] }`, oldest first, at most 100; B2b adds `cursor` and `nextCursor` |
| `POST /workspace/access-requests/:id/decision` `{ decision: "approve"\|"decline", expectedRowVersion }` | `manage_access` on the project | `{ request }` |

- **No disclosure:** 202 with the same body and query count whether the project exists, is in another workspace, is already assigned, or already has a pending request. No names are returned. Entry point: the no-access state of a project or version link the editor was given (Q12).
- Managers, clients and scriptwriters get 403 (Q13). At most 10 pending per user; further calls still answer 202 and store nothing.
- **Migration `0020_project_access_requests`**: table `project_access_requests` (id, workspace_id, project_id, user_id, message, status `pending|approved|declined`, decided_by, decided_at, row_version, event_seq, timestamps), UUID check, composite FKs, partial unique `(workspace_id, project_id, user_id) WHERE status='pending'`, runtime grants.
- **Lock order.** `project_member_assignments` rows are not listed in §6.6 today. B2c adds them and the new table after `projects`:
  `workspaces → workspace_members → invitations → client_project_access → projects → project_access_requests → project_member_assignments → deliverables → …`
  The existing assignment writers already fit: they lock the member row, then write the assignment, and a project delete locks the project before its rows cascade.
- **Approve** reads the request without a lock (to learn member and project), then locks in that order only: `workspace_members` (the editor, FOR UPDATE) → `projects` (FOR SHARE) → the request row (FOR UPDATE; re-check `pending` and `expectedRowVersion`) → the assignment (select, then insert; there is no unique index, and the member lock serialises writers) → update the request → audit → seat reconciliation, which only takes later locks (`review_requests` onwards). The insert's foreign-key share locks on the member and project rows are on rows already held, so no earlier lock is ever taken after a later one. The role is re-checked under the member lock.
- The assignment code is inline in `routes/project-folders.ts`; B2c moves it into a command that both routes call.
- **Decline** takes the request row only.
- Errors: stale → 409 `STALE_RESOURCE`; already decided → 409 `INVALID_TRANSITION`; requester no longer an editor → 409 `MEMBER_CHANGED`.
- Audit: `project.access_requested`, `project.access_request_approved` / `_declined`, in the same transaction.
- Notification: outbox `project.access_requested` → Inbox for the project's PMs (else owners); `project.access_decided` → the editor. New event and notification types extend §6.4 and F10 (Q14).
- Both new actions and the table need matrix rows and tenant-fuzz entries.

### Audit for the two version toggles

`PATCH /workspace/videos/versions/:versionId/visibility` and `…/download-access` gain an audit row in the same transaction as the update: `version.client_visibility_changed` and `version.download_access_changed`, each with before and after. Actions, shapes and errors are unchanged. `expectedRowVersion` on these routes stays in B6.

### Archived deliverables and sharing

A test pins what clients and share-link guests see of an archived deliverable **today** (they still see it), with a comment that B6 decides the rule. The review queue already excludes archived deliverables (B2a).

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
- **Oracle test for every paged list:** on a fixture with many rows the caller cannot see, the union of all pages equals the unpaged, `authorize`-filtered result, with no duplicate or missing row, for PM, task-scoped editor, client and guest (each on the lists it may call).
- Per endpoint: every row exactly once across pages; full pages when many rows are invisible to the caller (task-scoped editor, client, guest); query count above zero and equal for 1 and 50; leak suite over every page.
- Unarchive: matrix, read-only, unassigned editor, other workspace 404, task recompute in both directions. Looped: unarchive × unarchive (one 200, one 409, one audit row); archive × unarchive; unarchive × upload initiate.
- Version toggles: one audit row per change, and no change without its row (force the insert to fail).
- Archived visibility: the pin test above.
- Access request: identical 202 for the five cases; 500-character message accepted, 501 refused; role denials; approve gives access, decline does not; looped approve × decline and approve × member removal (never an assignment for a removed or demoted member).
- Client offer: default grants nothing; true grants exactly that client's contacts; other client's contacts never; audit rows; looped against member removal.
- Web: Load more, pickers past one page, request state, panel, checkbox unchecked by default.
- Manual: Load more on a seeded long list; request as an editor from a copied link, approve as PM, reload as editor; create a client project with and without the box and check the portal.

## B6. Commit layers

**B2c** (one PR):

1. `authz, api, web: unarchive; archive takes the lock order` (with the unlocked reads in `deleteDeliverable` and the archived-visibility pin test)
2. `api: audit rows for client visibility and download access`
3. `db: project access requests (0020)`
4. `api, events, web: request and decide project access`
5. `api, web: offer client contacts access on a new project`

**B2b** (one PR, after B2c):

1. `db, shared: opaque cursor helper`
2. `api, web: page projects, deliverables and tasks`
3. `api, web: page team, share link, file, billing and access request lists`
4. `api, web: page portal, guest and comment lists`

---

# 7. Decisions and risks

| # | Question | Decision |
|---|---|---|
| Q1 | Duplicate row cause | Assumed: upload creates a new deliverable. **User to confirm**; if two rows came from one upload it is a different bug |
| Q2 | Browser timing test | Its own PR after B2a (§A7), which first proves the `chrome` channel plays the preview codec on the CI runner |
| Q3 | Rounding for the `currentTime` fallback | `floor` |
| Q4 | Drawing | Create refuses `annotation` with 422; existing data stays and stops rendering |
| Q5 | Replies | Yes, one level |
| Q6 | Comment events and audit | Comment events in B4; audit resolve and reopen now |
| Q7 | `comments.resolved_by` | Skip in B2a; the audit row names the actor |
| Q8 | Pagination exemptions and moves | Accepted |
| Q9 | Comment paging | Cap 200; the player loads all pages |
| Q10 | Portal projects | Unpaged |
| Q11 | New action `unarchive` | Approved |
| Q12 | Naming a project an editor cannot see | Only from a link they have, uniform answer |
| Q13 | Scriptwriters requesting access | No, editors only |
| Q14 | Event and notification types for access requests | Approved |
| Q15 | Offer to invited, not yet accepted contacts | No |
| Q16 | Deliverables list (§11.4, §11.5) | The Work tab rows are B5; B2a adds only `VersionStack` and the status badge to the existing rows |
| Q17 | Archiving with an open review request | Still allowed; the review queue excludes archived deliverables |

**Risks**

- Proxy start offset (A3): the fix delays preview audio by 21 ms, and previews encoded earlier depend on the player fallback.
- The player is shared by three surfaces, so B2a changes client and guest screens too.
- The comment body change breaks tabs left open across a deploy (400). Acceptable before launch.
- Moving visibility into SQL for pagination is where a leak could appear; `authorize` stays as the second check.
- Sources over 60 fps are accurate to one proxy frame, two source frames.

# 8. Deferred items: moves (in ROADMAP)

| Item | Was listed | Now | Reason |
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
| Unlocked reads in `deleteDeliverable` | B-phase hardening | B2c layer 1 | Same code and lock order |
| Unlocked reads in task transition and `PATCH /tasks/:id` | B-phase hardening | B5 | Task code |
| `PATCH …/visibility` and `…/download-access`: no audit row, no `expectedRowVersion` (found in this audit) | not listed | Audit rows **B2c**; row versions B6 | Send to client replaces the path |
| Archived deliverables stay visible to clients and share links (found in this audit) | not listed | Pinned by a test in B2c; B6 decides | A sharing rule to decide with the registry |
