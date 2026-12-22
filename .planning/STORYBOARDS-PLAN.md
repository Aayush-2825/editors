# Storyboards plan, and reviews of things that are not videos

## Reconciliation addendum (21 Dec 2026)

`MASTER-EXECUTION-PLAN.md` now decides order, branches, migration numbers and the lock order; `FOLDERS-V2-AND-HIERARCHY-PLAN.md` decides both trees; `CANVAS-MODE-PLAN.md` the canvas. **Where the text below disagrees with them, they win.** This plan is built in **Phase 4** (RG1, RG2) and **Phase 5** (S1 to S7), next to the canvas: migrations 0027 and 0029. CMT1 is in P2-A.

| Below | Now |
|---|---|
| **§4 "the one full lock-order line"** and the PR LO0 | **MASTER §5** holds the line. It contains this one unchanged and adds `clients`, `project_containers`, the raw tables and the canvas tables. LO0 is dropped; P1-A amends ARCHITECTURE §6.6 |
| "`folders` is placed by FOLDERS-V2-PLAN" | `project_containers` before `projects`; `raw_folders → project_files → raw_assignments` before `share_links` |
| §2.3 the `comments` check ends with boards | a canvas branch follows in the same migration (MASTER §4) |
| §7 hub section "Storyboards" | opened from the project header and from the canvas; same routes |
| §9 separate PRs | commits inside P2-A, P4-A, P5-A and P5-B, in the same order |

**Still valid:** the subject adapter and "no behaviour change" for RG1, board and version schema, audience rules, every race and test, the deploy order for events. Frames can be placed on the canvas; the board stays the place where they are edited and approved.

---

Planning only. Base: `origin/main` at `a76eb1cd7d2711a23c0a327cfedd5b907eab15be`. The plan PR is `docs/plan-pack-1`.

Two kinds of PR, each built from the latest `origin/main` (§9):

1. **RG1**, **RG2**: the review engine learns a second kind of subject. They ship with Scripts v2 (scope chunk C7), before any board. `SCRIPTS-V2-PLAN.md` uses them and refers here.
2. **S1** to **S7**: boards (C8): schema and API, editor, links, publishing and comments, approval and share, export, then animatic and coverage.

Scope source: `.planning/CLIENT-SCOPE.md` M4 (it arrives in its own docs PR). The scope's C8 list counts S1 to S6 with versions and approval in one step; here versions and comments (S4) come before approval and share (S5), so export is S6 and animatic is S7. Everything in the audits below comes from reading the code at the base SHA. Nothing was run.

---

## 1. Current state

### What exists

**No storyboard exists in the code**: no table, route, page or type. The early mock-up of this screen was boxed and has been removed; the layout follows DESIGN_SYSTEM §12. What a board would stand on:

| File | What it does | Verdict |
|---|---|---|
| `packages/db/src/schema/tables.ts:1832` `review_requests` | `deliverable_id` and `version_id` NOT NULL; `rr_version_consistent`, `rr_deliverable_project_consistent`; `rr_one_open_per_version` | generalised in RG2 |
| `tables.ts:1890`, `:1926` reviewers, decisions | Hang on the request only | unchanged |
| `packages/commands/src/lock.ts` `lockReviewChain` | deliverable → request → version → task | becomes the video adapter |
| `packages/commands/src/complete.ts` `completeRequest`, `closeRequestUndecided`, `syncDeliverableStatus`, `reviewRef` | Completion, cancellation, mirror, earning, events | split: engine and adapter |
| `packages/commands/src/task.ts` | Task recompute from deliverables | video only |
| `apps/api/src/commands/reviews.ts` (1016) | Request, decide, cancel, amend, reconcile; `context: { processingStatus, requireInternalReview: true }` (`:330`) | calls the adapter |
| `packages/domain/src/machines/version-review.ts` | `draft`, `in_review`, `changes_requested`, `internal_approved`, `approved`, `superseded`; needs `processingStatus: ready` | reused as it is |
| `packages/authz/src/rules/target.ts`, `visibility.ts`, `load/context.ts` | Facts for a deliverable chain; at most six queries whatever the row count | extended |
| `tables.ts:914` `comments` | `version_id` NOT NULL, `frame`, `audience`, author is a user or a guest | generalised in RG2 |
| `tables.ts:1018` `share_links` | Typed scope columns: deliverable, project, folder | one more scope in S5 |
| `tables.ts:635`, `:2000` folders, project files; `commands/uploads.ts` | Multipart uploads with quota reservation | images use a lighter path (§2.2) |
| `apps/web/src/components/review/*` | Comments, decisions, share, badges | reused |

### What is missing or wrong

1. ARCHITECTURE Invariant 4 says only deliverable versions can be reviewed. The scope (§10) decides that scripts and boards use the same machinery. The invariant must be amended, not worked around.
2. The engine mixes four jobs in one function: judge the request, move the version, move the task, pay the editor. Only the first two apply to a board.
3. The worker has ffmpeg and no image or PDF library. Frame images need resizing and metadata removal; export needs a PDF writer.
4. There is no small-file upload. The multipart session flow creates deliverables and versions or project files, and is heavy for 60 pasted images.
5. `comments.frame` is a **video frame number**. A storyboard frame is another thing, so its column must not reuse the word alone: `storyboard_frame_id`.

---

## 2. Schema

Migrations from `drizzle-kit generate`, next free numbers; `ON DELETE SET NULL (column)` on composite keys is raw SQL in the migration, as 0008 does.

### 2.1 `review_requests` (RG2; the board columns in S5)

| Column or rule | Change |
|---|---|
| `subject_kind text NOT NULL DEFAULT 'version'` | `CHECK IN ('version','script_version')`; S5 adds `'storyboard_version'` |
| `deliverable_id`, `version_id` | `DROP NOT NULL` |
| `script_id`, `script_version_id` | new, nullable |
| `storyboard_id`, `storyboard_version_id` | new in S5, nullable |
| `rr_subject_check` | exactly the two columns of the row's kind are set, all others null |
| `rr_script_version_consistent` | `(workspace_id, script_id, script_version_id)` → `script_versions` |
| `rr_script_project_consistent` | `(workspace_id, project_id, script_id)` → `scripts` (needs a matching unique there) |
| `rr_storyboard_version_consistent`, `rr_storyboard_project_consistent` | the same, in S5 |
| `rr_one_open_per_script_version`, `rr_one_open_per_storyboard_version` | partial unique where `status = 'open'` |

`project_id` stays NOT NULL for every kind. So a script needs a project before it can be reviewed, and a script or board with a request never changes project (409 `HAS_REVIEW_HISTORY`).

The existing foreign keys keep working: with the default `MATCH SIMPLE`, a key with a null column is not checked, and `rr_subject_check` guarantees that the columns of the row's own kind are never null.

**Rejected:** `subject_type` + `subject_id` without foreign keys. It would lose the tenant and parent guarantees that the composite keys give, and the schema already solved this once with typed columns in `share_links`.

The migration backfills nothing: the default fills `subject_kind`, and every old row satisfies the new `CHECK`. The constraint is added `NOT VALID` and then validated, so the table is not locked for long.

Preflight, expected 0: `SELECT count(*) FROM review_requests WHERE deliverable_id IS NULL OR version_id IS NULL;`

### 2.2 Board tables (S1, S4)

**`storyboards`**: `id`, `workspace_id`, `project_id` NOT NULL, `deliverable_id` null (composite FK with the project), `title` (1–200), `status` (mirror of the current version's review status, default `draft`), `current_version_id` null, `aspect_ratio` `CHECK IN ('16:9','9:16','1:1','4:5')`, `created_by_id`, `archived_at`, `deleted_at`, version columns, dates. Unique `(workspace_id, project_id, id)`.

**`storyboard_frames`** (the live draft)

| Column | Rule |
|---|---|
| `id`, `workspace_id`, `storyboard_id` | composite FK, cascade; unique `(workspace_id, storyboard_id, id)` |
| `position text` | fractional key, same helper as tasks; order is `(position, id)` |
| `shot_number` ≤ 20, `caption` ≤ 2000, `notes` ≤ 4000 | `notes` are team only |
| `duration_ms int` null | 0 to 600 000 |
| `image_id` null | composite FK to `storyboard_images` |
| `script_id`, `script_block_id` | both or neither; composite FK to `scripts`; set null |
| `task_id`, `deliverable_id` | composite FKs, `SET NULL (column)` |
| `deleted_at` | a tombstone once the frame was published or commented on; otherwise the row is deleted |
| version columns | |

At most 300 live frames per board, checked under the board lock.

**`storyboard_images`**: `id`, `workspace_id`, `storyboard_id`, `original_object_key`, `display_object_key`, `thumb_object_key`, `status` `CHECK IN ('uploading','ready','failed')`, `size_bytes bigint`, `width`, `height`, `uploaded_by_id`, `created_at`. Immutable after `ready`. Counted by B7's one storage function.

**`storyboard_versions`** (S4, immutable content): `id`, `workspace_id`, `storyboard_id`, `version_number`, `label`, `review_status` (the six statuses), `is_client_visible` default false, `client_download_enabled` default false, `published_by_id` NOT NULL, `created_at`, version columns. Unique `(workspace_id, storyboard_id, version_number)` and `(workspace_id, storyboard_id, id)`.

**`storyboard_version_frames`** (S4): primary key `(storyboard_version_id, frame_id)`; `workspace_id`, `storyboard_id`, `ordinal` unique per version, `shot_number`, `caption`, `duration_ms`, `image_id`, and the links as they were. `notes` are **not** copied, so no projection can leak them. The database role gets no UPDATE on this table.

### 2.3 `comments` (CMT1 first; script branch in RG2; board branch in S4)

**CMT1** is a small PR of its own, independent of the review engine and of Scripts v2: it makes `version_id` nullable, adds `task_id`, `comments_subject_check` over `version_id` and `task_id`, `comments_client_subject_check`, and the parent key per subject. HUB-PLAN K2 depends on it and on nothing else here. RG2 and S4 then add their columns to the same checks.

| Column or rule | Change |
|---|---|
| `version_id` | `DROP NOT NULL` (CMT1) |
| `task_id` | new in CMT1 (used by HUB-PLAN K2) |
| `script_id`, `script_version_id`, `script_block_id` | new in RG2 |
| `storyboard_id`, `storyboard_version_id`, `storyboard_frame_id` | new in S4 |
| `comments_subject_check` | exactly one of `version_id`, `script_id`, `storyboard_id`, `task_id` is set; `frame` and `frame_end` only with `version_id`; block and frame columns only with their parent |
| `comments_client_subject_check` | `audience = 'client'` requires `version_id`, `script_version_id` or `storyboard_version_id` |
| `comments_parent_same_subject` | the parent key `(workspace_id, version_id, parent_id)` skips rows without a version; one more composite key per subject, so a reply can never cross subjects |

A team comment may hang on the live draft (no version). A client-audience comment always names a published version.

### 2.4 `share_links` (S5)

`scope_type` gains `storyboard`, with `storyboard_id` and its composite FK; `share_links_scope_check` is replaced by one with the new branch. Scripts add `script` in the same way in their plan.

**New schema objects, complete list**
- CMT1: `comments.task_id` with its composite FK; `comments.version_id` nullable; constraints `comments_subject_check`, `comments_client_subject_check`; the per-subject parent key.
- RG2: columns `review_requests.{subject_kind, script_id, script_version_id}`; constraints `rr_subject_check`, `rr_script_version_consistent`, `rr_script_project_consistent`; index `rr_one_open_per_script_version`; columns `comments.{script_id, script_version_id, script_block_id}`; the script branch of the two comment `CHECK`s and one more parent key.
- S1: tables `storyboards`, `storyboard_frames`, `storyboard_images`.
- S4: tables `storyboard_versions`, `storyboard_version_frames`; columns `comments.{storyboard_id, storyboard_version_id, storyboard_frame_id}`; the changed `comments` checks and one parent key.
- S5: columns `review_requests.{storyboard_id, storyboard_version_id}` with two FKs, one partial unique index and a changed `CHECK`; column `share_links.storyboard_id` with one FK and two changed `CHECK`s.
- S6: table `storyboard_exports` (§6.2).

---

## 3. Authz

### New resource kinds and actions

| Kind | Actions |
|---|---|
| `storyboard` | `view`, `update`, `publish_version`, `comment_internal`, `export`, `share_link_create`, `archive`, `unarchive`, `delete` |
| `storyboard_version` | `view`, `download`, `comment`, `comment_internal`, `comment_client`, `resolve`, `set_client_visible`, `set_download_access`, `request_review_internal`, `request_review_client`, `cancel_request`, `amend_reviewers`, `approve`, `request_changes` |
| `project` | `create_storyboard` |

**New action names: `create_storyboard`, `publish_version`, `export`.** Everything else reuses the name and the rule of the video version, so `request_review_*`, `approve` and the rest stay one function in `rules/actions.ts`.

| Action | Owner / PM | Editor | Scriptwriter | Client | Guest |
|---|---|---|---|---|---|
| `view` the live board | yes | in the project | in the project | **never** | **never** |
| `view` a published version | yes | in the project | in the project | client-visible, with a grant | client-visible, inside a board link |
| `create_storyboard`, `update`, `publish_version` | yes | in the project | in the project | no | no |
| `comment_internal` | yes | yes | yes | no | no |
| `comment` (client audience) | yes | reply only | reply only | yes | link `can_comment` and a name |
| `set_client_visible`, `set_download_access` | yes | no | no | no | no |
| `request_review_internal` | yes | own published version | own published version | no | no |
| `request_review_client`, `cancel_request`, `amend_reviewers` | as for video | no | no | no | no |
| `approve`, `request_changes` | seated, **not the publisher** | never | never | seated, client stage | seated, verified, link `can_approve` (B6) |
| `export` | yes | yes | yes | version allows download | link and version allow download |
| `archive`, `delete` | yes | no | no | no | no |

### Review rules that change per subject

| Rule | Video version | Board or script version |
|---|---|---|
| Who made it (separation, §5.5 #3) | `uploaded_by` | `published_by_id` |
| "Ready" | transcode finished | always: a published version is complete |
| Internal review first (D2) | required | **not required** (Q2) |
| Final approval accrues an earning (D6) | yes, at the client stage | **never** |
| Moves the task | yes | **never** |
| A new version | supersedes the open request | the same |

### Audience rules

- **Clients and guests see published, client-visible versions and nothing else**: shot number, caption, duration, image, order, client-stage status, client-audience comments. Never the live draft, `notes`, the links of a frame, task names, script text, internal comments, version numbers of hidden versions, or that a hidden version exists.
- Visibility is **per version**, set by owner or PM. Publishing a new version starts hidden, whatever the last one was; the publish dialog offers "Show to the client" to those who may.
- **The delivered clip beside a frame** (scope M4) shows to a client only if that deliverable has a client-visible version they may view; otherwise the slot is absent, not empty. The server decides it, per frame, from the policy context.
- A link to a project or folder never includes boards, now or for old links. Only a link with scope `storyboard` opens a board, and only its client-visible versions.
- Frame images are served through short-lived signed URLs (15 minutes), signed after authorization, from the `display` rendition. The original, with its metadata, is for staff.
- **Task-scoped staff** (a task, no project row) do not see boards (404). On their task they see the linked frames as small cards: image, caption, shot number (Q5).
- Guests in a board link never see a deliverable, and the reverse.

### Matrix rows

Every cell of the two tables above, plus: publisher approves own version (403 `separation_of_duties`), a sibling hidden version for a client (404), the live board for a client (404), a guest of a video link on a board (404), a guest of a board link on that project's video (404), task-scoped editor (404). Regenerate; never hand-edit. All new routes are tenant class, the guest ones token class, with tenant-fuzz entries.

### Policy context

`PolicyRefs` gains `storyboardIds`, `storyboardVersionIds` (and the script pair). Boards and their versions load in one added query, scripts in another, each sent only when asked for. The bound becomes "at most eight, independent of rows"; a page of videos costs exactly what it costs today, which `query-count.test.ts` pins.

---

## 4. Lock order

**This is the one full lock-order line of the plan pack.** Every other plan points here and states only its own routes. ARCHITECTURE §6.6 is amended **once**, by the docs-only PR **LO0** (§9), to this line:

`workspaces → workspace_members → invitations → client_project_access → projects → project_access_requests → project_member_assignments → share_links → guest_identities → guest_sessions → scripts → storyboards → deliverables → upload_sessions → review_requests → script_versions → storyboard_versions → versions → storyboard_frames → tasks → workflow_statuses`

Added to today's §6.6 (`… → project_member_assignments → deliverables → upload_sessions → review_requests → versions → tasks`): `share_links → guest_identities → guest_sessions` (B6), `scripts → storyboards` before `deliverables`, `script_versions → storyboard_versions` beside `versions`, `storyboard_frames` before `tasks`, and `workflow_statuses` after `tasks` (DASHBOARDS-CUSTOMISATION D5: a transition locks the task, then its status).

Outside the order: `channels`, `messages` and the `import_*` tables are never held together with a business row above. Chat reads membership and references without locks, then locks the channel alone; the importer claims an item row alone, commits, and calls the normal commands in a separate transaction. `folders` is placed by FOLDERS-V2-PLAN. Rule for every chain: container, then request, then version, then what hangs below. Several rows of one table: ascending id.

| Route | Locks, in order |
|---|---|
| edit or reorder a frame | `storyboards` FOR SHARE (not archived) → `storyboard_frames` |
| add or delete a frame | `storyboards` FOR UPDATE (limit) → `storyboard_frames` |
| publish | `storyboards` FOR UPDATE → open `review_requests` of its versions → `storyboard_versions` → frames FOR SHARE, ascending id |
| set client visible | `storyboards` → `storyboard_versions` |
| request review | seats' rows as today → `projects` FOR SHARE → `storyboards` → `review_requests` → `storyboard_versions` |
| decide, cancel, amend | `storyboards` → `review_requests` → `storyboard_versions` |
| reconcile seats (a member left, a grant was revoked) | **all** affected containers first: scripts ascending, boards ascending, deliverables ascending; then each chain |
| link a frame to a task or deliverable | `storyboards` FOR SHARE → `deliverables` FOR SHARE → frame → `tasks` FOR SHARE |
| create a task from a frame | the same, then insert the task |
| delete a board (soft) | `storyboards` → its requests → its versions |

`reconcile` in `reviews.ts` today takes all affected deliverables before any chain, which is what makes this extension safe. The one-line change there has its own deadlock test.

### Race tests

| Race | Must hold |
|---|---|
| two publishes | two version numbers, in order; the second supersedes the first |
| publish × decide | decide first: the decision stands, then superseded; publish first: 409 `REQUEST_CLOSED` |
| publish × frame edit | the version holds the frame fully before or fully after, never a mix |
| two requests on one version | one 201, one 409 `REQUEST_ALREADY_OPEN` |
| a client's last grant is removed × decide, with a board, a script and a video open | no deadlock; the seat is gone or the decision stands, for each subject |
| hide the version × a client comment | the comment is refused or was written before; never a client comment on a hidden version |
| two reorders into one gap | both succeed; every reader sees one order |
| last free frame slot × two adds | one 201, one 409 `FRAME_LIMIT` |

---

## 5. API contracts

Under `/api/v1/workspace`. Lists use the shared cursor. Writes take `expectedRowVersion` where a row has one.

| Method, path | Authorize | Errors beyond the usual |
|---|---|---|
| `GET`, `POST /projects/:projectId/storyboards` | `view`; `create_storyboard` | |
| `GET`, `PATCH`, `DELETE /storyboards/:id` | `view`, `update`, `delete` | `HAS_REVIEW_HISTORY` 409 |
| `GET /storyboards/:id/frames` | `view` | all frames, at most 300 |
| `POST /storyboards/:id/frames`, `PATCH`, `DELETE …/:frameId` | `update` | `FRAME_LIMIT` 409 |
| `POST …/frames/:frameId/reorder` | `update` | `NEIGHBOUR_MOVED` 409 |
| `PUT …/frames/:frameId/links` | `update`, and `view` on each target | 404 for an unseen target |
| `POST …/frames/:frameId/task` | `update` and project `create_task` | idempotency key |
| `POST /storyboards/:id/images`, `POST …/images/:imageId/complete` | `update` | `QUOTA_EXCEEDED`, `IMAGE_REJECTED` 422 |
| `POST /storyboards/:id/versions` (publish) | `publish_version` | `STORYBOARD_EMPTY` 422 |
| `GET /storyboards/:id/versions`, `GET /storyboard-versions/:id` | `view` | |
| `PATCH /storyboard-versions/:id/visibility`, `/download-access` | `set_client_visible`, `set_download_access` | |
| `GET`, `POST /storyboard-versions/:id/comments`, `GET`, `POST /storyboards/:id/comments` | `comment*` | `CLIENT_COMMENT_NEEDS_VERSION` 422 |
| `POST /storyboard-versions/:id/review-requests`, `GET …/reviewer-candidates` | `request_review_*` | the codes of B3 |
| `POST /review-requests/:id/decisions`, `/cancel`, `/reviewers` | as today | **one route for every subject** |
| `POST /storyboards/:id/exports`, `GET /storyboard-exports/:id` | `export` | |
| `GET /api/v1/share/:token` (existing) | link | a `storyboard` branch, discriminated by `scope.type` |
| `GET /api/v1/portal/storyboards`, `/portal/storyboard-versions/:id` | `view` | |

### 5.1 The generalised request

- `POST …/videos/versions/:id/review-requests` and every field of today's responses stay as they are. `deliverableId` and `versionId` remain present and non-null for videos.
- `StaffReviewRequestView` gains `subject: { kind: "version" | "script_version" | "storyboard_version"; id: string; containerId: string; title: string }`.
- Candidates (#73), seat checks, rules `any` and `all`, amend, cancel, `decisions` and their texts are shared code, taking a subject instead of a version.

```ts
interface SubjectAdapter {
  lockChain(tx, request): Promise<Chain>;          // container, request, version (and task for video)
  moveVersion(tx, chain, command, context): Promise<VersionFacts>;
  syncMirror(tx, chain): Promise<void>;            // deliverable.status, storyboards.status, scripts.status
  afterComplete(tx, chain, outcome, source): Promise<EarningOutcome>; // video: task and ledger; others: null
  ref(request): EventSubject;
}
```

RG1 introduces this with only the video adapter, and no behaviour change: every existing review, ledger and race test passes unmodified. That is its acceptance test.

### 5.2 The review queue (#72)

Boards and scripts **do not** enter `GET /review-queue` in S5. Its `ReviewQueueItem` is a deliverable, its seven day counts and facets are about videos, and #72 is an open contract. Owners and PMs get them through the Inbox (`review_requested`) and the Storyboards section. A `subject` in the queue is a later, additive change (Q6).

### 5.3 Images

`POST …/images` takes type and size, checks the quota, and answers one signed PUT for at most 25 MB (PNG, JPEG, WebP). Paste and drop upload the same way. `complete` queues a worker job that reads the **bytes**, not the declared type, and writes a display rendition (1600px, metadata removed) and a thumbnail (320px). SVG and GIF are refused. A failed image says so on the frame, with a retry.

### 5.4 Errors and fixed web copy

| Code | Copy |
|---|---|
| `STORYBOARD_EMPTY` | Add at least one frame before publishing. |
| `FRAME_LIMIT` | A board holds up to 300 frames. |
| `HAS_REVIEW_HISTORY` | This has been reviewed, so it stays in its project. Archive it instead. |
| `CLIENT_COMMENT_NEEDS_VERSION` | Publish a version the client can see first. |
| `IMAGE_REJECTED` | Use a PNG, JPEG or WebP image up to 25 MB. |

---

## 6. Events, audit, notifications, export

### 6.1 Events

- Review events gain `subject: { kind, containerId, versionId }`, optional at first. Video events keep `deliverableId` and `versionId`. For other kinds those two become nullable. A payload is checked strictly when it is written **and** when the relay claims it, so the order of deployment matters: the worker that understands the new shape first, the API that writes it second. RG2 says so in its PR.
- New: `storyboard.version_published` (ids only). No event for edits.
- Inbox rows for a board review link to the board. Client and guest emails use the same templates with the subject's word ("storyboard"), never an internal status.
- Audit: `storyboard.created`, `.version_published`, `.visibility_changed`, `.archived`, `.deleted`, `.exported`, and the existing `review_request.*` with `subject`.

### 6.2 Export (S6)

- **CSV shot list**: synchronous, through the existing `toCsvString`, which escapes formulas. Columns: shot, caption, duration, script block title, task, notes. Team only, so `notes` are allowed.
- **PDF**: a worker job. Table `storyboard_exports` (`id`, ids, `storyboard_version_id`, `audience` `internal|client`, `layout`, `status`, `object_key`, `requested_by_id`, `expires_at`), purged after 24 hours. The file is made from a **published version**, and the client audience has no notes, links or team comments. The audience comes from who asks; a manager may choose the client one.
- Layouts: 1, 4 or 6 frames a page.

### 6.3 Animatic and coverage (S7, two later PRs)

- **Animatic**: plays the frames of one version by `duration_ms` in the browser, with an optional audio file from project files (staff only, unless the version is client-visible and the audio too). No rendered file at first. Frames without a duration use 3 seconds, marked.
- **Coverage**: each frame shows None, Shot (its task is done) or Delivered (its deliverable is approved), derived on read; nothing is stored.

---

## 7. Web

- Routes: Hub section `/projects/[id]/storyboards` (grid of boards, HUB-PLAN §7), then `/projects/[id]/storyboards/[storyboardId]`.
- **Editor**: a grid of frames (3 to 6 a row, size remembered), image over caption, shot number and duration. Click edits in place; drag or `Move to…` reorders; paste or drop makes a frame. Right panel for the selected frame: **one scrolling panel** (scope §10): details, links, comments. No tabs.
- Header: title, status badge, version selector, one primary: `Publish version` while the draft differs from the last version, otherwise `Request review` for those who may.
- "Draft" and "v3" are always named. Viewing a version is read-only with "Back to draft".
- Beside a linked frame: the delivered clip with its poster and a play control (frame left, clip right).
- Client view (portal and share): frames with captions, numbers and durations, comments per frame, the decision bar of B3b.

| State | What shows |
|---|---|
| No board | "No storyboards yet." with New storyboard, when allowed |
| Image processing, failed | skeleton; "Image failed" with Retry |
| Linked task or deliverable gone or not visible | nothing for the link; no "restricted" hint |
| Changes requested | the last requester's reason on top, as B3b shows it |
| Stale edit | refetch that frame, keep the typed text in the field, "Someone changed this frame" |
| Offline edit | the field is marked unsaved; nothing is queued |

Two people may edit different frames at once; saving is per frame by row version. Live cursors are not planned (Q7).

---

## 8. Test plan

Failing first; exact status codes.

**RG1, oracle**: the full existing suite without edits; plus a snapshot of events, audit rows and statuses for request, decide, cancel, amend, supersede, reconcile and reopen, taken before and after, equal.

**RG2 and S5, oracle**
- One generated table (subject kind × stage × final × rule × seats × outcome) against the expected request and version status. Scripts and boards match video in every row except the five differences in §3.
- `approve` in `_perm` equals what the decide command answers, for every role, kind and state.
- `rr_subject_check` and `comments_subject_check`: each wrong combination of columns is refused by the database.

**Leak**
- Client and guest, with notes, links, internal comments, hidden versions, a draft newer than the version, and another board in the project: list, version, comments, image URLs, exports, share view, emails. None of it, and no count that differs.
- A linked deliverable without a client-visible version gives a response identical to a frame without a link.
- A project link made before S5 does not list boards.
- The PDF for the client audience contains no note, link or internal comment (text extracted in the test).
- Image bytes: GPS and camera metadata are gone from `display` and `thumb`.
- Cross-tenant and cross-project: frame links, images and comment parents with foreign ids: 404, or a foreign key error at the database.

**Behaviour**
- Final approval of a board writes no ledger row and moves no task, with and without a linked task, including for a per-task editor.
- Reconcile over mixed subjects.
- Publish: hidden by default; immutable after; new version supersedes.
- Reorder oracle: the `(position, id)` order after 200 random moves equals a list model.
- Constant query counts: board with 1 and 300 frames, version with comments, board list 1 and 50.
- Route inventory, tenant fuzz, matrix, migration from scratch and from a seeded 0021.

**Race tests:** §4, both orderings forced.

**Mutation checks** (scratch copy; each must turn a test red)
1. Run `afterComplete` of video for a board.
2. Drop `published_by` from the separation rule.
3. Copy `notes` into the version frames.
4. Drop `is_client_visible` from the version read; then from the share view.
5. Let a project link match boards.
6. Take containers one chain at a time in `reconcile`.
7. Remove `rr_subject_check`, then `comments_client_subject_check`.
8. Carry client visibility to a new version.
9. Trust the declared image type.

**Web**: paste, drop, keyboard reorder with announcement, stale edit keeps the text, primary action per role and state, client view has no link slot, published view has no edit control.

**Manual checklist (needs a browser)**
1. Build 12 frames by paste; reorder with the mouse, then the keyboard.
2. Publish, send to a client, approve in the portal at 390px.
3. Publish again: the client still sees v1 until v2 is shown.
4. Link a frame to a script block, a task and a deliverable; play the clip beside it.
5. Print the PDF in each layout, with accented captions.

**Not covered:** quality of image resizing; very large boards beyond the limit.

---

## 9. PR split

| PR | One concern | Contents | Depends on |
|---|---|---|---|
| **LO0** | the one lock-order amendment | `docs: amend ARCHITECTURE 6.6 to the line in §4` (docs only) | nothing. Lands before B6a's implementation merges, so B6a's tests cite it |
| **CMT1** | comments for more than videos | `db: comments subject (task), nullable version, client-subject check`; `api: comment commands take a subject` (video behaviour unchanged) | nothing; touches neither `reviews.ts` nor #72/#73 files |
| **RG1** | the engine without video in it | `commands: subject adapter, video only` | **#72, #73 and B3 merged** (they edit `reviews.ts`); B6b and B6c should be in or wait |
| **RG2** | a second subject | `db: review subject, script comment branch`; `authz: script subjects`; `events: subject, readers first`; `docs: amend Invariant 4` | RG1, CMT1; SCRIPTS-V2 SV2 (script versions with their unique keys) |
| **S1** | boards | `db: storyboards, frames, images`; `authz: storyboard actions`; `api: boards and frames`; `worker: frame images` | RG2, B7d (storage sum) |
| **S2** | the editor | `web: storyboard section and editor` | S1, HUB1 |
| **S3** | links | `api: frame links, task from frame`; `web: links and clip beside frame` | S2, SCRIPTS-V2 SV6 |
| **S4** | versions and comments | `db: storyboard versions, comment subject`; `api: publish, comments`; `web: versions, frame comments` | S2 |
| **S5** | approval and share | `db: storyboard review subject and share scope`; `api: request, portal, share`; `web: decide, client view` | S4, B6c, B6e |
| **S6** | export | `worker: pdf`; `api: csv and exports`; `web: export menu` | S4 |
| **S7a**, **S7b** | animatic; coverage | `web: animatic`; `api, web: frame coverage` | S4; S3 |

**Contracts touched**

| Contract | Change |
|---|---|
| #67 | none. Board lists follow its cursor form |
| #71 | the guest share view gains a `storyboard` branch; video branches byte-identical (golden test). Comment lists gain no field for videos |
| #72 | none (§5.2) |
| #73 | `reviewer-candidates` gets sibling routes over the same `loadSeatCandidates`; `makeClientVisible`, `decisions` and the 0021 text checks apply to every subject |

**Parallel:** CMT1 and LO0 with anything; S6 with S5; S7 with anything after S4. **Serial:** RG1, RG2, S1, S2, S4, S5.

Libraries: an image processor and a PDF writer are new in the worker. S1 and S6 choose and pin them after reading current documentation and licences; none is named here.

**Doc amendments** (in RG2; §6.6 is LO0's): Invariant 4 becomes "Only an immutable version can be reviewed: a deliverable version, a published script version or a published storyboard version. Decisions, seats and completion follow one path."; Invariant 6 and D6 gain one line each (publisher; only deliverables earn).

---

## 10. Open questions

| # | Question | Recommended default |
|---|---|---|
| Q1 | Extend `review_requests`, or a second table for other subjects? | Extend with typed columns (§2.1): one open-request rule, one decide path, one Inbox |
| Q2 | Must a board pass internal review before the client? | No. A board is early work; D2 protects finished cuts. A PM may still ask for an internal round |
| Q3 | Client visibility per board or per version? (the scope says per board) | Per version, with one switch on the board that acts on the current version. It is the only way a draft cannot slip out |
| Q4 | May editors create and edit boards? | Yes, in their projects, like folders and tasks |
| Q5 | What does a task-scoped editor see? | Only the frames linked to their task |
| Q6 | Boards in the review queue? | Later, as an additive `subject` |
| Q7 | Live co-editing of frames? | No: row versions per frame. Yjs would add a second document server path for little gain |
| Q8 | One script block per frame, or many? | One. Several frames may point to one block |
| Q9 | Attach a board to a deliverable? | Optional, one; frames may link to others |
| Q10 | Drawing on frames | Later, with B8 annotations |
| Q11 | A frame's script block was rewritten after linking | Keep the link by block id; show "Script changed since v2" when the linked text differs from the published one |

**Risks**

- RG1 touches the code that pays editors. Hence no behaviour change, unmodified tests, and its own PR.
- `deliverable_id` becoming nullable means every reader of `review_requests` must state which subject it wants. RG2 lists each reader (queue, reconcile, projections, reports, worker consumers) and tests that none counts a script as a video.
- Events with nullable ids break an old worker. Deploy order is in §6.1.
- Image storage counts toward the quota, in small amounts per file and large counts. One function sums it.

## 11. Deferred items

| Item | Goes to |
|---|---|
| Drawing and pins at a point on the image | B8 annotations, then boards |
| Generated images | not planned; needs its own decision |
| Board templates | DASHBOARDS-CUSTOMISATION-PLAN templates, after S2 |
| Rendered animatic as a video version | later |
| Import of boards from PDF or Boords | later |
| A subject in the review queue | after S5 |
