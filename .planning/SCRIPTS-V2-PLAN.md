# Scripts v2 plan

## Reconciliation addendum (21 Dec 2026)

`MASTER-EXECUTION-PLAN.md` now decides order, branches, migration numbers and the lock order; `FOLDERS-V2-AND-HIERARCHY-PLAN.md` decides both trees; `CANVAS-MODE-PLAN.md` the canvas. **Where the text below disagrees with them, they win.** This plan is built in **Phase 4**: P4-A (server, migration 0027) and P4-B (web, with mentions, 0028). SV1 shipped as #77.

**SV1b** is the part of SV1 that did not ship (§5.1: `PATCH` refuses `yjsState` and `plainText`, `GET` drops `yjsState`, the web editor loads only from the provider). It is in **C0**, ahead of Phase 1, with no migration: the first demo has two people writing one script on `Normal`.

| Below | Now |
|---|---|
| §7 hub section `/projects/[id]/scripts` as the place to write | **section 3 of the `Normal` tab**, inline, one script by default with a picker. `/scripts` stays for the ideas board and scripts without a project |
| §5.2 `POST /script-references/resolve` | `POST /references/resolve`, the one resolver for scripts, canvas and chat (CANVAS-MODE-PLAN §6) |
| §4 pointer to STORYBOARDS §4 for the lock line | MASTER §5. `convert` locks the client first when it files the new project in a folder |
| §9 PR split, "RG1 is its own PR" | the first commit of P4-A, no behaviour change, reviewed alone |
| project page before Phase 4 | the present editor is already mounted in `Normal` by P1-B |
| nothing on dragging media in, running time or a shot list | **§12**, added 23 Dec 2026 |

**Still valid:** schema, authorization, visibility, blocks by id, statuses, comments by subject, races, tests, and the answers in §10. Script blocks can be placed on the canvas by script and block id.

---

Planning only. Base: `origin/main` at `a76eb1cd7d2711a23c0a327cfedd5b907eab15be`. The plan PR is `docs/plan-pack-1`.

Scripts v2 ships as separate PRs, each built from the latest `origin/main` (§9):

1. **SV1**: live sync works, and is safe.
2. **SV2**: version history that cannot lie, lists, server rules.
3. **SV3**: blocks store ids, never copies.
4. **SV4**: statuses, templates, ideas board, idea to project.
5. **RG1**, **RG2** (STORYBOARDS-PLAN), then **SV5**: approval through reviews, comments in the shared table.
6. **SV6**: scene and shot blocks, links to storyboard frames and tasks.
7. **SV7**: script share and client review.

Sources: `.planning/CLIENT-SCOPE.md` M5, `FUTURE_CHAT_DOCS.md` (Docs and Scripts), CONTEXT decisions on the four blocks, ARCHITECTURE Invariants 4 and 16. The client has moved scripts ahead of the old Phase 6 (scope §7, C7); ARCHITECTURE D15 and the FUTURE file's "do not build before Gate 1" still hold for the start date.

Everything in the audits below comes from reading the code at the base SHA. Nothing was run.

---

## 1. Current state

### What exists

| File | What it does | Verdict |
|---|---|---|
| `apps/api/src/routes/scripts.ts` (639 lines) | List, create, read, patch, delete, versions, restore, comments, approve, convert to project | commands move to `commands/scripts.ts`; contracts change (§5) |
| `packages/db/src/schema/tables.ts:1465` `scripts` | `visibility`, `approval_status`, `yjs_state` (base64 text), `plain_text`, `allowed_user_ids` jsonb, `converted_project_id` | extended |
| `:1501` `script_versions` | `version_number` with an index only; `yjs_state`, `plain_text`, `reason` | extended |
| `:1532` `script_comments` | Flat, per block, team only | moves into `comments` (SV5) |
| `:1563` `script_approvals` | Decision rows; `version_id` is never written | read-only after SV5 |
| `apps/realtime/src/index.ts` (390–530) | Hocuspocus on `/yjs`, documents `script:<id>` | broken, see below |
| `apps/web/src/components/scripts/script-blocknote-editor.tsx` | BlockNote 0.57 with `scriptSection`, `videoEmbed`, `taskReference`, `assetCard` | blocks rewritten in SV3 |
| `apps/web/src/app/scripts/*` | List, editor page, inspector with Comments and Versions tabs | one scrolling panel |
| `packages/shared` | Visibility `workspace`, `project`, `restricted`; approval `draft`, `in_review`, `approved` | replaced by the six review statuses plus a production status |
| `packages/authz` | Workspace actions `write_script`, `comment_script`, `approve_script` | become per-script actions |

### What is missing or wrong

1. **Live sync does not work.** The `/yjs` upgrade handler calls `hocuspocus.handleConnection(ws, request)` and drops what it returns. In Hocuspocus 4 (4.10.0 is installed) that call only creates the connection: the caller must forward each message to `handleMessage` and the close to `handleClose`. No message ever reaches the server, so two editors never see each other. The fix is a few lines; proving it needs a two-client test, which does not exist.
2. **The connection is not safe once it works.** No `Origin` check; an upgrade to an unknown path is left hanging; a person removed from a project keeps their open document; read-only (a locked workspace) is read only when connecting.
3. **Two writers for one document.** `PATCH /scripts/:id` accepts `yjsState` from the browser while Hocuspocus stores its own. The last one wins and drops the other's edits.
4. **Restore does not hold.** It writes the old state to the row; a live document then overwrites it at its next store.
5. **The editor loads the document twice**: from the API's `yjsState` and from the provider.
6. **Version numbers race**: `max + 1` without a lock, and no unique constraint. Two saves can both be v4.
7. **Approval is one click** by a manager, on whatever text is live, without naming a version. An edit after approval leaves "Approved" on text nobody approved.
8. **Blocks copy text, titles and URLs** (`title`, `status`, `url`, `kind`). This breaks Invariant 16: a pasted block keeps a task's name and a file's address for people who cannot see them.
9. Visibility is filtered in JavaScript after loading every script. The list has no cursor.
10. `allowed_user_ids` is JSON without foreign keys: someone removed from the workspace stays on the list.
11. Convert to project creates tasks from `sectionTitles` **sent by the browser**, and its idempotency key in the web is the time.
12. Creating, editing, deleting and commenting write no audit rows, and nobody is notified about a script.

---

## 2. Schema

Migrations from `drizzle-kit generate`, next free numbers; composite `ON DELETE SET NULL (column)` as raw SQL, as 0008 does.

### 2.1 SV2

| Table | Change |
|---|---|
| `scripts` | version columns (`row_version`, `event_seq`); `yjs_state_bin bytea` beside the base64 text (read new, fall back to old; the old column is dropped in a later migration with an explicit yes); `deleted_at`, `archived_at`; unique `(workspace_id, project_id, id)` |
| `script_versions` | unique `(script_id, version_number)`; unique `(workspace_id, script_id, id)`; `title`, what the script was called then; `content jsonb` (the document as blocks, for diffs, export and read-only views); `review_status`, default `draft`; `is_client_visible`, `client_download_enabled`, default false; version columns |
| `script_members` **new** | `(workspace_id, script_id, user_id)` primary key with composite FKs; replaces `allowed_user_ids` |

Preflight (0 expected for the second; a non-zero first count is repaired by renumbering in creation order, which is not destructive and is listed in the PR):

```sql
SELECT count(*) FROM (SELECT 1 FROM script_versions GROUP BY script_id, version_number HAVING count(*) > 1) d;
SELECT count(*) FROM scripts s, jsonb_array_elements_text(s.allowed_user_ids) u
 WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = u);
```

### 2.2 SV4

| Table | Change |
|---|---|
| `scripts` | `production_status text` `CHECK IN ('idea','drafted','approved','shot','edited')`, default `idea`; `idea_position text`; `target_platform`, `hook` (short text fields for the ideas board); `target_duration_seconds` (§12.2) |
| `script_templates` **new** | `id`, `workspace_id`, `name`, `description`, `content jsonb`, `is_default`, `created_by_id`, version columns; unique `(workspace_id, lower(name))`; seeded with Hook, Body, CTA |

`approved` in `production_status` is written by the review outcome only (§5.4).

### 2.3 SV5 (with RG2)

- `review_requests` and `comments` take the script columns described once in `STORYBOARDS-PLAN.md` §2.1 and §2.3 (the generalised `comments` base, CMT1, lands earlier and independently).
- `script_comments` rows move to `comments` (audience `internal`, block id kept, script version null) in the same migration. The old table stays, unwritten, until a later migration with an explicit yes. Counts per script before and after must match, or the migration stops. **As built (P4-A):** the worker does it, when it starts and every five minutes (`apps/worker/src/conversions/script-comments.ts`), because the API from before still writes the old table until it is replaced; a script whose counts do not match is left as it was, with an alert. Who resolved a comment stays in the old row, and from now on in the history.
- `script_approvals` stays as history and gets no new rows. `scripts.approval_status` is kept in step by the mirror until its readers are gone.

### 2.4 SV6 and SV7

- SV6: `script_block_tasks` **new**: `(script_id, block_id, task_id)` unique, composite FKs, cascade. Storyboard frames hold their own link (`storyboard_frames.script_block_id`).
- SV7: `share_links.script_id`, scope type `script`, changed scope `CHECK`.

**New schema objects, complete list:** tables `script_members`, `script_templates`, `script_block_tasks`; on `scripts`: `row_version`, `event_seq`, `yjs_state_bin`, `deleted_at`, `archived_at`, `production_status`, `idea_position`, `target_platform`, `hook`, `target_duration_seconds`, one unique; on `script_versions`: `title`, `content`, `review_status`, `is_client_visible`, `client_download_enabled`, `row_version`, `event_seq`, two uniques; `share_links.script_id` with its FK and changed `CHECK`s; and the RG2 objects listed in STORYBOARDS-PLAN.

---

## 3. Authz

### New kinds and actions

| Kind | Actions |
|---|---|
| `script` | `view`, `update`, `publish_version`, `comment_internal`, `convert`, `manage_access`, `export`, `share_link_create`, `archive`, `unarchive`, `delete` |
| `script_version` | the same list as `storyboard_version` in STORYBOARDS-PLAN §3 |
| `workspace` | `create_script`, `manage_templates` |

**New action names: `create_script`, `convert`, `manage_templates`**, plus `publish_version` and `export`, shared with boards; whichever plan ships first adds them (SV2 and SV7 here). `write_script`, `comment_script` and `approve_script` disappear when their last caller does.

| Action | Owner / PM | Editor | Scriptwriter | Client | Guest |
|---|---|---|---|---|---|
| `view` | every script | per visibility | per visibility | never the draft | never the draft |
| `create_script` | yes | no | yes | no | no |
| `update`, `publish_version` | yes | no | scripts they may view | no | no |
| `comment_internal` | yes | yes | yes | no | no |
| `convert` | yes | no | no (Q6) | no | no |
| `request_review_internal` | yes | no | own published version | no | no |
| `approve`, `request_changes` | seated, not the publisher | never | never | seated, client stage, visible version | as STORYBOARDS-PLAN |
| `manage_access` | yes | no | the creator | no | no |
| `delete` | yes | no | the creator, without review history | no | no |
| `manage_templates` | yes | no | no | no | no |

### Who may view a script (staff)

| `visibility` | Seen by |
|---|---|
| `workspace` | every staff member |
| `project` | owners, PMs, the creator, and staff with a project assignment. A task alone does not open it |
| `restricted` | owners, PMs, the creator, and `script_members` |

The rule lives in SQL (`scriptViewCondition`), used by the list, every read, the Hocuspocus connection and search.

### Audience rules

- Clients and guests see a **published, client-visible version** as a read-only document, with client-audience comments. Never the live draft, its name if the published title differs, ideas, team comments, other versions, production status, or who is editing.
- In an external version, reference blocks (task, asset, video) appear only when the viewer may open the target; else the block is **removed from the response**, not shown as "restricted".
- **As built (P4-A, W6):** what leaves the team is an allow-list, `outsideScriptBlocks` in `packages/shared`: text blocks, tables, sections (title and seconds, never the notes) and videos by id. Every other block goes with whatever stands below it, so a new kind of block stays inside until it is added there. A client keeps a video block when they may open that video and that version; a guest keeps none, because the link opens the script alone. A video block from before ids is removed.
- **As built, the name:** `script_versions.title` is what the script was called when the version was made, read under the lock that numbers it. Clients and guests read that and never the script's present title: on the version's page, in the portal's list, through a link, in the Inbox and in mails and notices. Renaming a script changes nothing for them until the next version. A version from before 0027 took its script's title at the migration. The team reads both.
- **As built, what is left out:** publishing answers the team with `strippedBlockCount`, the blocks no client or guest will get, with what stands below them. A video that some of them may open is not counted.
- Presence (names, cursors) is visible to people with the document open, so staff only.
- Staff who cannot see a referenced object get `{ available: false }` for it: no title, no status, no type.
- Titles and headings of a converted script become task titles; project staff can then read those words. The convert dialog says so.

### Matrix rows

The two tables above for each role and visibility, with the pairs: publisher decides (403), editor requests review (403), scriptwriter on a restricted script they are not on (404), client on a draft (404), client on a hidden version (404). All routes tenant class, with tenant-fuzz entries; `/yjs` gets its own inventory line.

---

## 4. Lock order

`scripts` sits before `storyboards` and `deliverables`, `script_versions` after `review_requests` (STORYBOARDS-PLAN §4 has the whole line).

| Route | Locks, in order |
|---|---|
| publish a version | `scripts` FOR UPDATE → open requests of its versions → `script_versions` |
| restore | `scripts` FOR UPDATE → insert a version of the current text; then the live document is replaced (§5.2) |
| request, decide, cancel, amend | the shared chain |
| convert | `projects` (insert, or FOR SHARE of an existing one) → `scripts` FOR UPDATE → insert tasks. Today it locks the script and then inserts the project; a new project row cannot be waited for, so this stays safe, but an existing project is locked first |
| Hocuspocus store | `scripts` row only, one UPDATE, no other lock |
| link a block to a task | `scripts` FOR SHARE → `tasks` FOR SHARE → insert |

### Race tests

| Race | Must hold |
|---|---|
| two publishes | v4 and v5; never two v4 |
| publish × a live edit | the version holds one consistent document state |
| restore × live edits by another person | everyone converges on the restored text plus later edits; a refresh shows the same |
| removed from the project × typing | the connection closes within 5 seconds, and nothing typed after that is stored |
| workspace locked × typing | the same, and reopening is read-only |
| two converts | one project; the second answers the first one's project |
| decide × publish | as for boards |

---

## 5. API contracts

### 5.1 Live sync (SV1)

- The upgrade handler keeps the returned connection, forwards messages and closes, and answers unknown paths and foreign origins by ending the socket with 400 or 403. The allowed origins are the ones the API already uses.
- `onAuthenticate` runs the same `authorize` as the API: `view` to open, `update` to write, otherwise read-only. Document names are parsed by a closed schema: `script:<uuid>`.
- **Eviction**: the existing membership and permission signal (§5.8), and B7's `workspace.status_changed`, make the server re-check each open connection of that user or workspace, and close or downgrade it.
- Limits: 2 MB per document, 1 MB per message, 50 connections per document. Beyond them the socket closes with a reason the editor can show.
- The store is debounced (2 s, 10 s at most) and writes state and `plain_text` together. If the write fails, the document stays in memory and is tried again; the editor shows "Not saved".
- `PATCH /scripts/:id` stops accepting `yjsState` and `plainText` (422). `GET` stops sending `yjsState`; the provider is the only source.
- **Several realtime processes** would each hold their own copy. Until the Redis extension is added, one realtime process is a documented limit in DEPLOY-CHECKLIST (Q8).

### 5.2 Routes (under `/api/v1/workspace`)

| Method, path | Authorize | Notes |
|---|---|---|
| `GET /scripts` | `view` in SQL | cursor; filters `projectId`, `status`, `search`; sort `updated_at`, `id` |
| `POST /scripts` | `create_script` | `{ title, projectId?, templateId?, visibility }` |
| `GET`, `PATCH`, `DELETE /scripts/:id` | `view`, `update`, `delete` | `expectedRowVersion`; delete is soft |
| `PUT /scripts/:id/access` | `manage_access` | visibility and members; evicts at once |
| `GET`, `POST /scripts/:id/versions` | `view`, `publish_version` | cursor |
| `GET /script-versions/:id`, `GET …/:id/diff?against=` | `view` | from `content` |
| `POST /scripts/:id/restore` | `update` | through the live document: the server applies the old content as an edit, so every client follows |
| `GET`, `POST /scripts/:id/comments`, `/script-versions/:id/comments` | comment actions | the shared comment commands |
| `GET /portal/scripts` | `view` | the client's list: each script once, at the newest version shown to them, opened by the version's id |
| `POST /share-links` with `scope: "script"`, `scriptId` | `share_link_create` | `GET /share/:token` then answers with `script: { version, comments }`, or null while nothing of it is shown |
| `POST /share/:token/script-versions/:id/comments` | `comment` | a guest's note; decisions use the route they have |
| `POST /script-versions/:id/review-requests`, `GET …/reviewer-candidates`, `PATCH …/visibility` | as for boards | |
| `POST /scripts/:id/convert` | `convert` | idempotency key |
| `GET`, `POST`, `PATCH`, `DELETE /script-templates` | staff read; `manage_templates` | |
| `PATCH /scripts/:id/production-status`, `POST /scripts/:id/idea-order` | `update` | `STATUS_SET_BY_REVIEW` 409 for `approved` |
| `POST /script-references/resolve` (SV3) | `view` per id | `{ refs: { type, id }[] }`, at most 100 |
| `POST /scripts/:id/approve` | removed with its last caller | P4-A keeps it for the present web page; on a script that was ever sent for review it answers `409 STATUS_SET_BY_REVIEW`. P4-B2 brings the review panel and removes both |

Restore, probed in SV1b on the real sync server with a second person in the script: writing the row, making everyone reload it, and applying the version's old state to the live document each lose the restored text; only replacing the content inside the live document as a new edit keeps it. Built in P4-A: the live server does it (`apps/realtime/src/script-sync.ts`), asked by the API over Redis. The route keeps the path the web already calls, `POST /scripts/:id/versions/:versionId/restore`; the web still has no Restore button (P4-B2).

### 5.3 Blocks (SV3)

| Block | Stores | Shown from |
|---|---|---|
| `scriptSection` | `title`, `durationSeconds` | itself: this is script text |
| `taskReference` | `taskId` | `resolve` |
| `assetCard` | `kind`, `assetId` (library item, project file) | `resolve` |
| `videoEmbed` | `deliverableId`, `versionId`, `frame` null | `resolve`; plays from a signed URL at that frame |

Old blocks keep their copied text until converted. A one-off job replaces a block when its stored URL names an object of this workspace; every other old block becomes a plain paragraph with its text and loses its URL. The job runs on the document through the server, writes a version first (`reason: 'migration'`), and reports counts.

`notes` on a section is a team field: it is cut from every client-visible version.

### 5.4 Statuses

| Kind | Values | Set by |
|---|---|---|
| Review status of a version | the six of the shared machine | requests and decisions only |
| Production status of a script | Idea, Drafted, Approved, Shot, Edited | people with `update`, except Approved |

A final approval moves the production status to Approved when it is Idea or Drafted. Publishing a new version after approval puts it back to Drafted. Shot and Edited are set by hand, or offered when all linked tasks are done.

### 5.5 Idea to project (SV4)

`POST …/convert { projectName, clientId?, dueAt?, createTasks: boolean, expectedRowVersion }`. The **server** reads the sections from the current document and makes one task per section, in order, capped at 100. The script joins the new project with visibility `project`. It answers the same project on a repeat. With project templates (DASHBOARDS-CUSTOMISATION-PLAN), `templateId` is accepted too.

### 5.6 Errors and fixed web copy

| Code | Copy |
|---|---|
| `SCRIPT_NEEDS_PROJECT` 422 | Add this script to a project before asking for a review. |
| `STATUS_SET_BY_REVIEW` 409 | Approved is set when a review is approved. |
| `ALREADY_CONVERTED` (200 with the project) | This idea already has a project. |
| `HAS_REVIEW_HISTORY` 409 | This has been reviewed, so it stays in its project. Archive it instead. |
| socket closed, access lost | You no longer have access to this script. |
| socket closed, locked | This workspace is read-only. |

---

## 6. Events, audit, notifications

- New events, ids only: `script.version_published`, `script.converted`. Review events carry `subject.kind = 'script_version'`.
- Inbox: review kinds as for video, with the script's name; `comment_mention` from CONVERSATIONS-PLAN part A. Comments on a block notify the creator and thread participants, grouped.
- Audit: `script.created`, `.deleted`, `.access_changed`, `.version_published`, `.restored`, `.converted`, `.archived`, `script_template.*`. Typing is not audited.

---

## 7. Web

- **Scripts page** (`/scripts`): List and Ideas in a SegmentedControl. Ideas is a board by production status with drag and keyboard; a card shows title, hook and platform. One primary: New script (blank or from a template).
- **Hub section** `/projects/[id]/scripts`: the same list for one project.
- **Editor**: the document, and one scrolling right panel: status and review, comments, versions (last five, then all). The tabs go. The connection state is a quiet word in the header: Saved, Saving, Offline, Not saved.
- Header primary: `Publish version`, then `Request review`; `Convert to project` in the menu for an idea.
- **Versions**: select two to compare; added and removed words are marked by more than colour.
- **SV6 blocks**: `sceneBlock { heading, location, timeOfDay }` and `shotBlock { shotNumber, size, movement, description, durationSeconds, isDone, projectFileIds }` (the last two: §12.2). Their menu: Create storyboard frame, Create task. The block shows its linked frame and task from ids.

| State | What shows |
|---|---|
| Offline | editing continues; "Offline. Changes are kept in this tab." Closing warns |
| Read-only, or comment only | no caret, the reason in the header |
| Reference not available | "Not available" without type or name |
| Approved, then edited | "Approved: v3. This draft has changes." |
| Document too large | editing stops with the limit named |

---

## 8. Test plan

Failing first; exact status codes.

**Live sync (SV1)**: a real server and two provider clients. Both see each other's edits; a third joins later and gets the whole text; the stored state, loaded fresh, equals both. This test fails on today's code, and that is its proof. Also: foreign origin, unknown path, a malformed document name, another workspace's script id, oversized message.

**Oracle**
- The set of scripts in the list, unpaged, equals the rule table in §3 for every role × visibility × membership, and equals the set the socket accepts.
- `resolve` answers `available` exactly when `authorize view` allows it.
- Restore: the document everyone ends with equals the version's `content`.
- Convert: tasks equal the sections of the server's document, not of the request.

**Leak**
- No stored block contains a title, status or URL of another object (a scan over the JSON of every fixture after SV3).
- Client and guest: a version response with task, asset and video blocks, section notes, internal comments, a newer draft and a different live title: none of it.
- A restricted script's title does not appear in lists, search, notifications, project counts or the Hub for someone not on it.
- A removed member: nothing typed after removal reaches the database or another client.

**Behaviour**
- Approval, ledger and tasks: the shared table in STORYBOARDS-PLAN §8 with `script_version`; no ledger row, no task move.
- Edit after approval leaves v3 approved and the draft marked.
- Comment migration: counts, authors, times, block ids and resolved state are equal.
- Query counts constant for 1 and 50 scripts, 1 and 100 references.
- Templates, production status, ideas order, idempotent convert with a stable key.
- Route inventory, tenant fuzz, matrix, migrations from scratch and from seeded old rows.

**Race tests:** §4.

**Mutation checks** (scratch copy; each must turn a test red)
1. Drop the message forwarding.
2. Skip the origin check.
3. Skip re-checking open connections after a permission change.
4. Accept `yjsState` in PATCH.
5. Let restore write only the row.
6. Remove the unique version number.
7. Filter visibility in JavaScript after the page limit (the oracle must fail on a short page).
8. Store a title in `taskReference`.
9. Take section titles from the request in convert.
10. Copy section `notes` into a client-visible version.

**Web**: one provider per open editor (no double load), state words, comparison, panel order, ideas board by keyboard, primary action by role and state.

**Manual checklist (needs a browser)**
1. Two people in one script, one offline for a minute, then back.
2. Restore while the other types.
3. Remove one from the project; watch their tab.
4. Turn an idea into a project with tasks.
5. Send a script to a client, approve on a phone.
6. Paste a script from Google Docs and from Word.

---

## 9. PR split

| PR | One concern | Contents | Depends on |
|---|---|---|---|
| **SV1** | sync that works and is safe | `realtime: forward messages to Hocuspocus`; `realtime: origin, path, name and size checks`; `realtime: evict on access change`; `api, web: one source for the document` | nothing. Can ship early |
| **SV2** | versions and rules on the server | `db: script versions unique, row versions, members`; `authz: script actions`; `api: list in SQL, publish, restore through the document`; `web: versions and compare` | SV1 |
| **SV3** | references by id | `api: resolve references`; `web: blocks by id`; `web: project media in the script` (§12.1); `worker: convert old blocks` | SV2 |
| **SV4** | ideas | `db: production status and templates`; `api: templates, convert from the document`; `web: ideas board`; `web: running time, hook variants` (§12.2) | SV2 |
| **RG1**, **RG2** | the shared engine | STORYBOARDS-PLAN §9 | B3, B6b, B6c; CMT1 and LO0 first; RG2 after SV2 |
| **SV5** | approval and comments | `db: move script comments`; `api: script reviews, remove approve`; `web: review panel` | RG2 |
| **SV6** | scenes and shots | `docs: amend the block list`; `web: scene and shot blocks`; `api: block tasks`; `web: two columns, shot list, coverage` (§12.2) | SV3 |
| **SV7** | outside readers | `db: script share scope`; `api: portal and share branch`; `web: client view` | SV5, B6e |

**Contracts touched**

| Contract | Change |
|---|---|
| #67 | none. The script list adopts its cursor form; today's unpaged `{ scripts }` gains `nextCursor`, and the web changes with it |
| #71 | comments: script comments join the table; video comment pages and cursors stay identical. Share view gains a branch in SV7 |
| #72 | none |
| #73 | candidates and decisions reused through the subject, as in STORYBOARDS-PLAN |

**Parallel:** SV1 with any web work; SV3 with SV4. **Serial:** SV1, SV2; RG1, RG2, SV5, SV7.

Libraries: versions stay pinned (BlockNote 0.57, Yjs 13.6, Hocuspocus 4.10), MPL packages only, no `@blocknote/xl-*`. SV1 follows the version 4 documentation for external WebSocket servers.

---

## 10. Open questions

| # | Question | Recommended default |
|---|---|---|
| Q1 | More than four custom blocks? CONTEXT fixes the list at four and the scope asks for scene and shot blocks | Amend CONTEXT: the four stay, plus `sceneBlock` and `shotBlock`. No block that copies another object's data, ever |
| Q2 | Is the client's "Approved" the review status? | Yes. The production status follows it and cannot be set to Approved by hand |
| Q3 | May a script without a project be reviewed? | No: seats and client access come from the project. The dialog offers to add one |
| Q4 | Does a script need internal review before the client? | No, same as boards |
| Q5 | May editors edit scripts? | No, as today: view and comment |
| Q6 | May a scriptwriter convert an idea to a project? | No: creating projects is a manager's action. They can mark it ready |
| Q7 | What to do with old approvals? | Keep them as history. Scripts approved before SV5 show "Approved before versions" and need a new review to send to a client |
| Q8 | More than one realtime process? | Not yet; add the Hocuspocus Redis extension when a second one is needed |
| Q9 | Automatic versions? | One on publish, before restore, and before the migration. No timer |
| Q10 | Screenplay formatting and Fountain export | After launch |

**Risks**

- SV1 turns on a feature nobody has used. Before it is released: the size limit, eviction and the stored state are tested with real documents.
- Old base64 states may hold documents written by both writers (§1, item 3). SV1 loads them as they are; SV2 writes a version before anything else touches them.
- The block conversion changes customer text. It versions first, never deletes text, and has a dry-run count in the PR.
- `restricted` relied on JSON user ids. Moving to rows drops ids of people who no longer exist; the preflight shows how many.

## 11. Deferred items

| Item | Goes to |
|---|---|
| Suggesting mode (tracked changes) | after launch |
| Workspace documents and wiki | the Docs part of FUTURE_CHAT_DOCS |
| Teleprompter view | later. Running time is in §12 |
| Script PDF export | with the PDF writer of STORYBOARDS-PLAN S6 |
| AI drafting | needs its own decision |
| Dropping `script_comments`, `script_approvals`, `allowed_user_ids`, the base64 column | a later migration with an explicit yes |

---

## 12. Project media in the script, and what we take from Notion

Added 23 Dec 2026 at the owner's request, after trying the P1-B project page. Part of Phase 4. Nothing here adds a seventh block, a second resolver or a new action.

### 12.1 Drag from Edited and Raw into the script (SV3)

| Dragged | Becomes | Shown as |
|---|---|---|
| a video of Edited | `videoEmbed` with its `versionId` | poster, version, "Play"; at a frame when one is set |
| raw footage, sound, any other file | `assetCard` (`project_file`) | poster or the drawing of its type, name, duration |
| a picture | `assetCard` (`project_file`) | the picture, as wide as the text |
| a text note (`txt`, `md`, at most 100 KB) | a choice at the drop: **Link the file** or **Paste its text** | a card, or plain script text |
| several selected items | one block each, in the order of the list | |
| a folder | refused: "Open the folder and drag the files." | |
| a file from the computer | uploads into Raw through the tray, then links it | the card shows the upload |

- A line shows where it will land. The page scrolls while one drags near its edge, because Script stands under Raw.
- **Never drag alone.** "Add to script" in the menu of every item puts it at the caret, or at the end. `/video`, `/image` and `/file` in the editor open a picker of this project. Both work by keyboard and on a phone.
- A list of the project's media can stand beside the script, so that nobody has to drag past two sections.
- Dropping in the script **links** and never moves: the item stays in its folder. A tile in Raw is dragged to move it today, so its drag has to allow both.
- Undo takes the block away and leaves the file.

**Rules**

- A block stores ids, never a name, a URL or a poster (§5.3). Today's `videoEmbed` and `assetCard` hold a typed title and a pasted URL, so dragging waits for SV3.
- Only someone with `update` on the script sees a drop target. Editors view and comment (Q5), so they get neither the target nor "Add to script".
- Only items of the script's own project. The server checks this again when a version is published.
- Linking a file gives nobody access to it. A colleague who may not open it sees "Not available".
- Raw files never reach a client: their blocks are cut from the client's version (§3). **Pasted text is script text and does reach the client.** The choice says so.
- A deleted file leaves "Not available" in the draft and in old versions.

**To prove first, in a short spike:** BlockNote 0.57 documents `insertBlocks(blocks, reference, placement)`. We found no documented way to turn a drop from outside into a position. The spike finds the block under the pointer, with two people typing.

### 12.2 What agencies get beyond a document

Notion pages describe the habits; the gain here is that the script knows the project's videos, footage and tasks.

| # | Feature | How | PR | Tier |
|---|---|---|---|---|
| N1 | **Running time** | spoken words at a rate one can set (150 a minute by default) plus the durations of shots, per scene and in all, against a target length ("0:34 of 0:30") | SV4 | Must |
| N2 | **Two-column view** | a switch, Document or Two columns: what one sees (shots, linked media) at the left, what one hears at the right. Another view of the same blocks, not another document. Edited in Document first | SV6 | Must |
| N3 | **Shot list** | every `shotBlock` as a table: number, size, location, duration, done. Filter by location for the day of the shoot, tick on a phone, CSV | SV6 | Must |
| N4 | **Footage coverage** | raw files are linked to a shot; the shot list says which shots have none | SV6 | Should |
| N5 | **Hook variants** | several hooks on one script; convert makes one planned video for each chosen hook, all linked to the same script | SV4 | Should |
| N6 | **Templates of the trade** | short ad (Hook, Body, CTA), UGC, testimonial with questions, explainer, podcast clips. The workspace's own ones as in §2.3 | SV4 | Must |
| N7 | **Outline** | scenes and headings in the side panel; a click goes there | SV2 web | Should |
| N8 | **Comments like Notion's** | on a selection or a block, one level of replies, Resolve and Reopen, a list with "Resolved" | SV5 | Must, already planned |

**Data:** `shotBlock` gains `isDone` and `projectFileIds` (at most 20); both are team fields and are cut from a client's version. `scripts.target_duration_seconds` (null, 1 to 36,000) goes into migration 0027. The rest is computed in the browser from the document.

**Not a copy of the storyboard:** N3 is the list of a script, the shot-list CSV of STORYBOARDS-PLAN is that of a board. A shot linked to a frame shows the frame; the CSV writer is one.

### 12.3 What we leave out

| Notion has | Why not |
|---|---|
| Databases, relations, formulas, AI writing | CLIENT-SCOPE M5 says do not build. Projects, tasks and videos are our database |
| Synced blocks | text that changes elsewhere breaks a published version, which must not change (Invariant 4) |
| Suggesting mode | stays after launch (§11). Notion's own covers only text, to-do, headings and lists |
| Tabs in a page, a page as slides | nothing for a script. The client's view of SV7 is the presentation |
| Free columns | `@blocknote/xl-multi-column` is GPL-3.0 or paid, and `xl` packages are barred (§9). N2 gives the one layout a script needs |

### 12.4 Tests

1. Drop of each kind at the start, between two blocks and at the end; the same by menu and by `/`.
2. The stored document has ids only: no URL, title or file name after a drop. Pasted text is the one exception.
3. No drop target for an editor, a task-scoped person, or in a read-only workspace. A foreign id written into the document resolves to `{ available: false }` and cannot be published.
4. A client's version has no raw file, no `isDone`, no `projectFileIds`.
5. Two people: one drops while the other types in the block above; nothing is lost.
6. A tile dropped in the script stays in its Raw folder.
7. Running time of a script with no words, with only shots, and in a language without spaces, where it says "No estimate".

### 12.5 To confirm

| # | Question | Default |
|---|---|---|
| Q11 | May editors drag into a script? | No, as Q5. If they should, Q5 changes, not this section |
| Q12 | Where does the size go? | P4-B is already large. If it passes the cap of commits or lines, N2 to N5 go to its `-2` branch |
| Q13 | Spoken words a minute | 150, set for the workspace later |

### 12.6 Sources

Read on 23 Dec 2026. Product pages say what a vendor claims; no product was tried.

- Notion: [agencies](https://www.notion.com/help/guides/how-agencies-manage-work) (one page per client, brief templates), [a video team](https://www.notion.com/customers/thomasfrank) (script first, then each b-roll shot in a table sorted by location and gear), [suggested edits](https://www.notion.com/help/suggested-edits), [comments](https://www.notion.com/help/comments-mentions-and-reminders), [March 2026 release](https://www.notion.com/releases/2026-03-26) (tabs, slides).
- [StudioBinder AV scripts](https://www.studiobinder.com/av-script-software/): audio and video side by side, word count and running time, pictures in rows, columns one can hide.
- [BlockNote 0.57](https://github.com/typecellos/blocknote/blob/v0.57.0/docs/content/docs/reference/editor/manipulating-content.mdx): `insertBlocks`. Celtx's page on its AV editor could not be opened.
