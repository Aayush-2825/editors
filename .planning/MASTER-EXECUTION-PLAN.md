# Master execution plan: from today to launch

**This is the one source for order, scope, branches, migration numbers and the lock order.** Where an older plan in `.planning/` disagrees with it, this file wins. The older plans stay the source for the details it points at.

| | |
|---|---|
| Base | `origin/main` at `16a84f047a25f7c4753a4f88f93a6cec7bc73599` |
| Relation to `b2c10e1` | the request named `b2c10e17a8f41b84f9c8945b0db751a741298625`. `main` has moved by one docs-only PR (#79). Every code file is identical |
| Shipped and protected | PRs #66 to #79; migrations up to `0021_review_text_limits` |
| Detail plans written with this one | `FOLDERS-V2-AND-HIERARCHY-PLAN.md`, `CANVAS-MODE-PLAN.md` |
| Status | planning only; nothing was run |
| Approved, 22 Dec 2026 | all eight decisions of §10 and amendments A1 to A10 of §9 |

**In one line:** seven phases with nineteen PRs, after a carry-over step C0 of three small PRs. One docs-only PR during P3 is not counted. On 23 Dec 2026 P3-B was split into P3-B1 and P3-B2, and RD1 was added (fifteen became seventeen). On 26 Dec 2026 P4-B was split into P4-B1 (server) and P4-B2 (web), and P5-A into P5-A1 (storyboards) and P5-A2 (canvas): seventeen became nineteen, and every slot after 0029 moved up by one.

---

## 1. What changed, and what it replaces

Final product decisions of the client. They are not open.

| # | Decision | Replaces |
|---|---|---|
| 1 | **Flat and minimal everywhere**: small type, small thin icons, hairlines and white space, no boxed or rounded cards | the card, bento and pill rules of `.planning/design-system/DESIGN_SYSTEM.md` (the canonical file); now §12 there |
| 2 | **Tree A**: Client → Project → Sub-project → Production Project. Everything above the last level is navigation only | flat `/projects`; "nested folders inside the hub" of CLIENT-SCOPE M2 |
| 3 | **Tree B**: nested raw footage inside a Production Project, with files and whole folders assigned to people | the flat file list; "restricted folders and assignment later" |
| 4 | **Exactly two tabs**, `Normal` and `Canvas` | the tabs Kanban, List, Videos, Shares in the code; the eight-section panel of HUB-PLAN §7.1; "no tabs" of CLIENT-SCOPE M2 |
| 5 | `Normal` is one scrolling page: Edited, Raw, Script | the separate Assets, Tasks, Scripts sections of the hub |
| 6 | **Canvas is in launch scope** | "Infinite whiteboard canvas: Post" in CLIENT-SCOPE M4 |
| 7 | Chat and DMs open in a right-side drawer | a Chat section of the hub as the main place |
| 8 | **Few, large PRs**: two or three for each phase | about forty small PRs in ROADMAP, CLIENT-SCOPE §7 and each plan's §9 |

Where the rest of the old project page goes: **Tasks** becomes its own page (`/tasks`, filtered by project); **Shares** and **Members** open as side panels from the header; **Storyboards** open from the header and from the canvas; **Recently deleted** is one page per workspace, filtered by project.

---

## 2. Rules for every PR in this plan

### FAST-TRACK RULES (27 Dec 2026)

Where these disagree with the rest of this section, or with the splits written in §3 and §6, they win.

**Packing**

| PR | What it is | Migrations |
|---|---|---|
| **P4-B1** | mentions, server | 0028 |
| **P4-B2** | scripts, web; the mention composer is its last commit | none |
| **P5-A** | **one** PR for storyboards and canvas (was P5-A1 and P5-A2) | 0029 and 0030 |
| **P6-A** | chat, server | 0031 |
| **P7-A** | **three** PRs: customisation · billing automation · comparison and drawings | from 0032, in merge order |
| **P7-B** | launch hardening, **last** | the next free slot after P7-A |

P5-B and P6-B are unchanged.

**Checks**

- In each window run **only the changed suites and their direct neighbours**, plus type checks and an uncached lint.
- The **full API suite runs once, at the end of the PR**. CI is the second run.
- The **golden test and the mutations run once, at the end of a window**. Mutations stay for authorization, lock and money code.
- No browser run.

**Size**

- About **4,000 added non-test lines between review stops**, and up to **14,000 in all** when the stops match.
- **One migration for each commit.** Slots follow the order of merging.

**Never relaxed:** a failing test first, shown red · leak and oracle tests · races forced in both orderings with held locks · the golden test · never commit to `main` · no amend, rebase or force-push · a person merges.

### Migration numbers

| Slot | PR | Content |
|---|---|---|
| **0022** | **C0 (B6a)**, reserved | guest sessions, passcode algorithm |
| 0023 | P1-A | hierarchy, raw tree, assignments, previews |
| 0024 | P2-A | share token key, comments for tasks, Inbox |
| 0025 | P3-A1 | invoice states and payment fields |
| 0026 | P3-A2 | soft delete, view preferences, time zone |
| 0027 | P4-A | scripts, review subjects |
| 0028 | P4-B1 | mentions, digest |
| 0029 | P5-A | storyboards |
| 0030 | P5-A | canvas |
| 0031 | P6-A | chat |
| 0032 onwards | P7-A (three PRs) | statuses, fields, templates, branding, domains; billing automation; drawings |
| next free | P7-B | row-level security |
| after P7-B | the import lane, if it is built | import tables |

PRs without a line here have no migration, B7d and SV1b of C0 and P4-B2 included. Plans written before 26 Dec 2026 still name the older numbers for P5-A to P7-B and the import lane; this table wins.

- **One migration for each commit** that changes the schema; a PR has one unless the packing above gives it two. It is generated last, after `main` is merged into the branch: `drizzle-kit generate`, `drizzle-kit check`, then a run from an empty database.
- **The slots follow the order of merging, not of starting.** If P1-A is ready before B6a is merged, P1-A becomes 0022. The PR that merges second deletes its own unmerged migration and snapshot, restores the journal with `git checkout origin/main -- packages/db/drizzle/meta/_journal.json` so that no orphaned entry remains, and then **generates it again**. Nobody renames a file or edits a snapshot or the journal by hand.
- At most two PRs with a migration are open at once. A merged migration is never changed.
- Dropping an old column or table stays a separate step that needs an explicit yes.

### Large PRs that can still be reviewed

- A PR is a stack of **commits**, one concern each, in the order given in §6. Each commit is green for its own tests. A reviewer can read, and stop at, any of them.
- A **work window** is one sitting. It ends with a pushed, green commit and a progress line in the PR description. The PR opens as a draft after the first window.
- The first commit of a PR applies the document amendments it needs (§9).
- Each PR: branch from the current `origin/main`; `git branch --show-current` before every commit and push; the AGENTS checklist; no auto-merge, no polling of CI. A reviewer at each mandatory review point below and once at the end; merge by a person.
- **Stop and report** when: a test cannot be made to fail first; an authorization question has no answer here; local checks fail twice for the same reason; a step would delete data; a frozen contract would change.
- The server PR of a phase merges before its web PR starts. Two agents never work in the same files.

### Mandatory review points

At a review point the agent pushes, asks for a review and **does not start the next window** until every finding is fixed or answered. The reviewer is a person or a read-only agent, and states the commit reviewed. Each PR copies its points into its description.

**Fixes from a review go in as new commits.** No amend, no rebase, no force-push: the reviewer must be able to read only what changed.

| PR | Review after |
|---|---|
| C0 B6a | the guest session and decision locks |
| C0 B7d | the list of readers of `storageUsage` |
| C0 SV1b | the save, snapshot and restore paths |
| P1-A | **W2** (Tree A authorization, visibility SQL, lock order) · **W3** (Tree B authorization and lock order) · **W4** (upload locks, payee of a planned video) |
| P1-B | the primitives and lint commit · the end (what a task-scoped person and a client are shown) |
| P2-A | **W2** (guest decision locks) · **W3** (send to client) · **W4** (audience and row versions) |
| P2-B | the end (portal and guest trees, no staff provider) |
| P3-A1 | **W1** (storage check, billing lock mode) · **W2** (console commands and their locks) · **W3** (read-only enforcement) |
| P3-A2 | **W1** and **W2** (delete, restore, purge and their locks; every reader) · **W3** (board locks) · **W4** (team and Home projections) |
| P3-B1 | the end |
| P3-B2 | the end, before the Gate 1 run |
| RD1 | **the batch presign endpoint**, with an Antigravity review of that path |
| P4-A | **the RG1 commit** · `authz: scripts` · **W5** (script review locks) · **W6** (portal and share) |
| P4-B1 | the mention server commits (candidates, who may be mentioned) · the end |
| P4-B2 | the end |
| P5-A1 | **W3** (board review locks) |
| P5-A2 | **W4** (canvas authorization and lock order) · **W5** (publication and external view) |
| P5-B | the canvas spike (stop rule) · portal and share view |
| P6-A | **W1** (message migration on a copy) · **W2** (authorization) · **W3** (eviction and socket payloads) |
| P6-B | Client Chat |
| P7-A | branding and domain · billing providers and webhooks |
| P7-B | row-level security |

### Size cap

A PR stops for review about every **4,000 added non-test lines**, and may reach **14,000** in all when its stops match (generated snapshots and the lockfile are not counted). Past that it **splits** at a review point: the finished part is reviewed and merged, the rest goes to a new branch with the suffix `-2`, and a merged migration stays where it is. The split is written into this file and the PR count goes up.

### Frozen contracts

#67 (lists of projects, videos, tasks, access requests), #71 (every other list, portal, comments), #72 (review queue, `NamedSortKey`), #73 (candidates, decisions, 0021 checks), #75 (chat mention fix), #76 (grace), #77 (`/yjs`), A7a uploads. Each server PR runs one **golden test**: these responses and cursors are byte-identical on the old fixture. Additions are allowed only where §6 names them.

---

## 3. The phases at a glance

| Phase | PRs | Branches | Needs | Gate | The client can see |
|---|---|---|---|---|---|
| **C0** carry-over | B6a, B7d, SV1b | `feat/b6a-guest-sessions`, `phase-4.5/B7d-one-storage-number`, `phase-4.5/SV1b-script-single-writer` | nothing | | an honest storage number; scripts that do not lose edits |
| **P1** Clients, folders, production workspace | P1-A, P1-B | `phase-1/hierarchy-raw-server`, `phase-1/production-workspace-web` | B7d merged before P1-A; SV1b merged before P1-B | | Demo 1 |
| **P2** Review, send to client, Inbox | P2-A, P2-B | `phase-2/review-sharing-server`, `phase-2/review-inbox-web` | P2-A: B6a, P1-A; P2-B: P2-A, P1-B | | Demo 2 |
| **P3** Running the agency | P3-A1, P3-A2, P3-B1, P3-B2, RD1 (+ docs) | `phase-3/billing-console-server`, `phase-3/operations-server`, `phase-3/operations-web-1`, `phase-3/operations-web`, `phase-3/raw-folder-download` | P3-A1: P2-A; P3-B1: P2-B, P3-A1; P3-B2: P3-B1, P3-A2; RD1: after Gate 1 | **Gate 1** | Demo 3 |
| **P4** Scripts and mentions | P4-A, P4-B1, P4-B2 | `phase-4/scripts-engine-server`, `phase-4/mentions-server`, `phase-4/scripts-mentions-web` | P3 | | Demo 4 |
| **P5** Storyboards and canvas | P5-A1, P5-A2, P5-B | `phase-5/storyboards-server`, `phase-5/canvas-server`, `phase-5/storyboards-canvas-web` | P4 | | Demo 5 |
| **P6** Chat, DMs, Client Chat | P6-A, P6-B | `phase-6/chat-server`, `phase-6/chat-web` | P5 | **Gate 2** | Demo 6 |
| **P7** Customisation, billing, hardening | P7-A, P7-B | `phase-7/customisation-billing`, `phase-7/launch-hardening` | P6, and the two P3 plans | **Gate 3** | Launch |

Every PR targets `main` and starts from the `main` that holds the PRs it needs.

```
B7d ─→ P1-A ─┬────────────┐
SV1b ────────┴→ P1-B ─────│──────┐
B6a ──────────────────────┴→ P2-A ┴→ P2-B ─────────────────→ P3-B2 → RD1 → P4-A → P4-B1 → P4-B2 → P5-A1 → P5-A2 → P5-B → P6-A → P6-B → P7-A → P7-B
                              └→ P3-A1 → P3-A2 ────┘   (P3-A1 → P3-B1 → P3-B2)
                                                              Gate 1                             Gate 2          Gate 3
                                             docs in P3: the two Phase 7 plans ───────────────────────────────────→ P7-A
```

**Import from Frame.io** (IMPORT-PLAN) stays an L-Should lane beside the phases, at the earliest after P3 and only after a person has read the terms (IM0). It is not counted here and nothing waits for it.

---

## 4. One table that several phases change: `comments`

`comments_subject_check` says that a comment hangs on exactly one thing. Each phase adds one branch, so no two open PRs ever edit the check.

| Order | PR | Branch added | Client comments allowed on |
|---|---|---|---|
| 1 | P2-A (CMT1) | task; `version_id` becomes nullable | a video version |
| 2 | P4-A | script, script version, block | + a script version |
| 3 | P5-A1 | storyboard, its version, frame | + a storyboard version |
| 4 | P5-A2 | canvas, publication, pin | + a canvas publication |

`review_requests.rr_subject_check` works the same way: script in P4-A, storyboard in P5-A1. The canvas is never a review subject. `share_links_scope_check`: `script` in P4-A, `storyboard` in P5-A1, `canvas` in P5-A2.

---

## 5. The lock order

**This is the one full line.** It replaces ARCHITECTURE §6.6 (applied by the first commit of P1-A), the line in STORYBOARDS-PLAN §4 and its PR LO0, which is no longer needed.

> `workspaces → clients → workspace_members → invitations → client_project_access → project_containers → projects → project_access_requests → project_member_assignments → raw_folders → project_files → raw_assignments → share_links → guest_identities → guest_sessions → scripts → storyboards → canvases → deliverables → upload_sessions → review_requests → script_versions → storyboard_versions → versions → storyboard_frames → canvas_items → canvas_edges → canvas_shapes → tasks → workflow_statuses → comments`

**Rules**

1. Inside one table: ascending id.
2. `workspaces` and `clients` are only ever locked `FOR NO KEY UPDATE`. `FOR UPDATE` would block every insert below them.
3. Read without a lock to learn which rows to take; lock in order; read again and judge again.
4. A foreign key locks its target too (`FOR KEY SHARE`), which waits behind `FOR UPDATE`. A command that inserts rows pointing at several tables takes those targets itself, in this order, first.
5. A row inserted in the same transaction cannot be waited for, so inserting out of order is safe. Locking an existing row out of order is not.
6. `users` rows go with `workspace_members`. `workspace_invoices` are locked only while the `workspaces` row is held. The billing tables follow in one order, ascending id in each: `workspaces → workspace_billing_profiles → workspace_invoices → billing_payment_attempts → billing_receipts → billing_document_counters`.
7. **Outside the order:** `channels`, `messages`, `import_*`, view preferences, dashboard and branding settings. No transaction holds one of these together with a row of the line.
8. `comments` is last: a command takes a comment row after everything else, or only that row. A hard delete of a comment, if one is ever added, locks the `canvas_items` that reference it **before** the comment.

**No debt left in rule 2.** `runSystemBillingCommands` locked `workspaces` `FOR UPDATE` until P3-A1 (W1), which made it `FOR NO KEY UPDATE`.

**New positions and why**

| Table | Place | Reason |
|---|---|---|
| `clients` | after `workspaces` | root lock for every change of Tree A below one client; taken before any member or project |
| `project_containers` | before `projects` | a container is judged before the project that goes into it |
| `raw_folders → project_files → raw_assignments` | after the people of a project, before `share_links` | the project row is their root; nothing later in the line is needed to change them |
| `canvases` | after `scripts` and `storyboards`, before `deliverables` | the container comes before its items, as everywhere |
| `canvas_items → canvas_edges` | after `storyboard_frames`, before `tasks` | purging a video deletes its cards while holding the video |
| `comments` | last | commands that add canvas cards or pins reference a comment after every other target |

**Check for cycles.** The planned lock sequence of 33 routes was compared with the line by script: container create, move and delete; placing a project and changing its client; deleting a project; raw folder, file, assignment and purge; planning a video; upload start and both kinds of finish; member removal with seats of every subject; access requests; guest entry and guest decision; send to client; deliver; purge of a video; task transition; archiving a status; publish, convert and link for scripts; publish, request and link for storyboards; canvas move, add, connect and publish. **None goes backwards**, so no cycle can form among them. This compares the plans, not running code. Each server PR must repeat it for its real queries and prove its own races.

It was run again on 22 Dec 2026 after the raw purge and upload completion (FH §10), project deletion (B6-PLAN §4) and canvas add and publish (CANVAS-MODE-PLAN §9) were restated.

Paths where a mistake would be easiest:

| Path | Trap | Answer |
|---|---|---|
| Tree A move × delete × create | two containers locked in opposite order | all three take the same client row first |
| a project changes client | two roots | both, ascending id |
| raw folder delete × an upload that finishes | the file lands in a deleted folder | both take the project row, in modes that exclude each other |
| canvas: a batch with a task and a video × a decision on that video | hidden foreign-key locks | rule 4 |
| a member leaves × decisions on a video, a script and a board | chains in different order | all containers first: scripts, storyboards, deliverables; then each chain |
| archive a status × a task transition | status → task against task → status | the status is archived and committed first; tasks move afterwards, locking no status |
| storage payment × upload | workspace and invoice | the workspace row first, always |
| purge of a video × a guest decision | the link is locked after the video | links first |

---

## 6. The phases in detail

Role letters: **O** owner, **M** project manager, **E** editor, **S** scriptwriter, **T** task-scoped staff, **C** client, **G** guest. "404" means the answer does not admit that the thing exists.

### C0. Carry-over before Phase 1

Three small PRs. They share no files, so they can be built in parallel.

**Why now.** P1 adds folders of raw footage, so from Demo 1 the storage total must include project files. Demo 1 also shows two people writing one script on `Normal`, while `PATCH /scripts` still lets a browser overwrite what the live server holds.

#### B6a `feat/b6a-guest-sessions`, slot 0022

| | |
|---|---|
| Base | the current `main`, merged into the existing branch |
| Scope | B6-PLAN §2.1 and the B6a row of §9: `guest_sessions`, `share_links.passcode_algo`, one cookie for each link, argon2 passcodes |
| Lock rows | `share_links → guest_identities → guest_sessions`, as in §5 |
| Verify | the races and leak tests of B6-PLAN §8 for B6a; signs current guests out once |

It shares only `tables.ts` and the migration journal with P1-A, and the slot rule of §2 covers both. It must be merged before P2-A.

#### B7d `phase-4.5/B7d-one-storage-number`, no migration

| | |
|---|---|
| Scope | B7-PLAN §5.4 and §5.5: one `storageUsage` in `packages/db`, used by the owner page, the console, the workload widget, the snapshot job and the upload gate; one hard-stop function; alerts sent by the snapshot job, not by a `GET` |
| Verify | **failing first:** a project file counts on the owner page; all readers give the same number for one fixture; storage amounts only with `view_billing`; an alert goes once per crossing |
| Note | owners can see a higher number, because project files were missing. Say so in the release note |

#### SV1b `phase-4.5/SV1b-script-single-writer`, no migration

| | |
|---|---|
| Scope | SCRIPTS-V2 §5.1, the part #77 left out: `PATCH /scripts/:id` refuses `yjsState` and `plainText` (422); `GET` drops `yjsState`; so do the answers of `PATCH` and restore; the web editor loads only from the live provider |
| Web | manual save, the five-minute snapshot and "create version" stop sending content. A version copies the stored state, which the live server writes within 10 seconds |
| Restore | it writes the row today, and an open document would write over it. **Failing test first:** restore while a second person has the script open. The restored text must survive; if that needs the work of SV2, stop and report before hiding or changing the control |
| Verify | two writers: neither loses an edit; a script with and without a stored state opens; `PATCH` with content is 422 |

---

### Phase 1. Clients, folders and the production workspace

Detail: `FOLDERS-V2-AND-HIERARCHY-PLAN.md` (below: FH).

#### P1-A `phase-1/hierarchy-raw-server`, slot 0023, base `main` with B7d

**Base:** B7d merged before P1-A; SV1b merged before P1-B.

**Database**

| Object | Content |
|---|---|
| `project_containers` **new** | client root, parent, depth 1 to 5, name; keys that make a loop or a wrong client impossible; soft delete (FH §2.2) |
| `projects` | `container_id`, generated `root_key`, FK, index `(workspace_id, container_id, updated_at)` |
| `raw_folders` **new** | project, parent, depth 1 to 8, name; soft delete (FH §7.1) |
| `project_files` | `raw_folder_id`, `row_version`, `event_seq`, `deleted_by_id`, `purge_after`, `deletion_id`, `deleted_from_id`; unique `(workspace_id, project_id, id)`; index on folder and date |
| `raw_assignments` **new** | folder or file, member; two partial uniques; index on member (FH §7.3) |
| `project_file_media` **new** | poster, 720p preview, size, status, lease |
| `upload_sessions` | `raw_folder_id` |

**Actions**

| Action | O | M | E, S on the project | T | C | G |
|---|---|---|---|---|---|---|
| `project_container`: `view` | all | all | with a project they are **assigned to** below | **404** | with client-visible work below | 404 |
| create (`manage_projects`), `update`, `delete`, place a project | yes | yes | no | no | no | 404 |
| `raw_folder`, `project_file`: `view`, `download` | all | all | all in the project | assigned items and below | 404 | 404 |
| `create_folder`, `upload` | yes | yes | yes | no | 404 | 404 |
| `update`, `delete` a raw file | all | all | own uploads | no | 404 | 404 |
| `assign_raw` **new name** | yes | yes | no | no | 404 | 404 |
| plan a video (`create_task`; `assign` to name someone) | yes | yes | without an assignee | no | no | 404 |

**Endpoints** (FH §5, §11): `/hierarchy/clients`, `/hierarchy/nodes`, `/hierarchy/containers…`, `/projects/:id/placement`, `/projects/:id/workspace`, `/portal/hierarchy`; `/projects/:id/raw…`, `/raw/assignments`, `/raw/assignees`, `/projects/:id/edited`, `/projects/:id/videos/plan`; `rawFolderId` on uploads; `containerId` on project create; `?projectId=` on `GET /scripts`; text sort keys.

**Task-scoped staff** (a task in a project, no assignment to it) see no Tree A: no tree, no folder pages, an empty `path`, no folder name. They work from `/tasks` and a flat **My projects** list, which is the `GET /projects` shipped in #67. The client's name stays where #67 and the Edited list already send it.

**Two intended contract changes** (FH §15), and no others:
- `GET /projects/:projectId/members` returns `email` only to callers with `view_team`.
- completing an A7a `project_file` upload can add `relocated` to its result.

**Raw previews** are added to the preview column of `storageUsage` (B7d): shown, never billed.

**Leak rules:** FH §3 and §9. In short: a client never learns of a branch without visible work; raw names, assignments and owners never reach a client or guest; no email in any new response; a planned video is invisible outside.

**Commits and windows**

| Window | Commits | Must be green |
|---|---|---|
| W1 | `docs: amendments A1, A4 to A6, A8` · `db: containers, raw tree, assignments, previews` | migration from empty and from 0021; constraint tests |
| W2 | `authz: container view and SQL` · `api: hierarchy reads` · `api: container commands and placement` | Tree A oracle, leak, races, matrix |
| W3 | `authz: raw kinds and assign_raw` · `api: raw reads and folders` · `api: raw files, assignments` | Tree B oracle, leak, races |
| W4 | `api: planned videos and the edited list` · `worker: raw previews` · `api: uploads into folders` | upload and payee tests, preview job |
| W5 | golden test, mutation checks, tenant fuzz, `EXPLAIN` on 500 containers and 2,000 folders, full API suite twice | everything |

**Verification**
- Failing first: every constraint, denial and leak test.
- Oracle: FH §14, both trees.
- Races: `move × move`, `move × delete`, `create × delete`, `upload × folder delete`, `assign × member removal`, and the rest of FH §4 and §10.
- Mutations: FH §14, every one.

#### P1-B `phase-1/production-workspace-web`, no migration, base `main` with P1-A and SV1b

**Screens and parts**

| Part | Content |
|---|---|
| Primitives (B1.3) | the flat set of DESIGN_SYSTEM §12: `Section`, `Hairline`, `RowList`, `MediaGrid`, `Tree`, `Breadcrumbs`, `ViewToggle`, `UnderlineTabs`, `OwnerStack`, `SidePanel`, `InlineSelect`; the lint rule against boxed layout |
| `/projects` | the clients, Grid or List; **My projects**, a flat list, which is all that a task-scoped person sees here |
| `/projects/clients/[clientId]`, `/projects/folders/[containerId]` | containers and Production Projects, move, create, rename, delete |
| Left tree and breadcrumb | FH §13 |
| `/projects/[projectId]` | header and the `Normal` page: Edited, Raw, Script; Members and Shares in side panels |
| Raw section | folders, owners, filter "Assigned to me", drop of files and whole folders, upload tray in the shell |
| Script section | the editor and live sync of #77, lazy |
| `/tasks` | the present board and list, moved as they are, with a project filter; one navigation entry |
| Removed | the tabs of `project-workspace-client.tsx`; nothing they did is lost |

**Radius tokens:** `--radius-control` (2px, flat) and `--radius-sm` (4px, older screens) merge once the last old screen has moved.

**Commits:** `docs: amendment A7` · `web: flat primitives and lint` · `web: clients and folders` · `web: tree and breadcrumbs` · `web: production page, edited` · `web: raw section and tray` · `web: script section` · `web: tasks page`.

**Verification:** component tests of FH §14; the design lint with no new warning; keyboard paths; the manual list of FH §14.

> **Demo 1.** Open Clients, choose Acme, go down through a project and a sub-project to a production project. See the planned and edited videos with status, editor and client. Drop a real folder of footage; it keeps its structure and gets pictures. Give `Day 1` to one editor and `Drone` to another; sign in as each. Write the script on the same page with two people at once.

---

### Phase 2. Review, send to the client, Inbox

Detail: B3-PLAN, B6-PLAN, STORYBOARDS-PLAN §2.3 (CMT1), ROADMAP B4.

#### P2-A `phase-2/review-sharing-server`, slot 0024, base `main` with C0 and P1-A

**Database:** `share_links.token_key_id`; `comments.version_id` nullable, `comments.task_id` with its FK, `comments_subject_check`, `comments_client_subject_check`, one parent key per subject; the notification kinds `delivered` and `raw_assigned`; what the Inbox needs for grouping and archive (listed in the PR before it is generated, because B4 has only a roadmap row).

**Required in the first commit (`db:`, slot 0024), from the review of B6a (#81):**

- **The guest's name is kept on what they wrote.** `comments` and `review_decisions` get a copy of `guest_sessions.display_name`, taken when the guest writes, and every reader uses it. Today both read `guest_identities.display_name`, which belongs to whoever used the address first, so a guest can see another entrant's name. Needs a leak test: two people enter one link with the same address and different names.
- **A session's identity belongs to its link.** Composite FK `(workspace_id, share_link_id, guest_identity_id)` on `guest_sessions`, to `guest_identities (workspace_id, share_link_id, id)`, which needs a unique key for it. It replaces `guest_sessions_ws_guest_identity_fk`.
- **`CHECK (otp_sends >= 0)`** on `guest_sessions`.

**Actions**

| Action | O, M | E, S | T | C | G |
|---|---|---|---|---|---|
| `send_to_client` **new** | yes | no | no | no | no |
| `share_link_create`, `share_link_revoke`, `view_share_links` | yes | no | no | no | no |
| `approve`, `request_changes` | seated, not the uploader | never | never | seated | seated, code entered in **this** session, link allows it |
| `comment` | yes | yes | yes | yes | link allows it, and a name |
| `deliver`, `change_audience` | yes | no | no | no | no |
| comment on a task (team only) | yes | tasks they see | their tasks | 404 | 404 |

**Endpoints:** `send-to-client`; share link detail, edit, url; `/share/:token/verification` and `/confirm`; `deliver`; comment audience; `expectedRowVersion` on visibility and download access; `EMPTY_SCOPE`; Inbox list, count, read, archive with cursors; task comments (`GET`, `POST /tasks/:taskId/comments`). Contracts: B6-PLAN §5.

**Leak rules:** B6-PLAN §3. Link permission **and** version flag **and** seat. Guests never learn who else was invited. Archived work is hidden outside. A task comment is always internal, by `CHECK`. The hierarchy path is in no mail and no share view. Verification codes never touch the outbox.

**Windows**

| Window | Commits |
|---|---|
| W1 | `db: comments for tasks, share token key` · `api: comment commands take a subject` (video behaviour unchanged, golden test) |
| W2 | `api: guest code and guest decision` · `api: revoke ends sessions` |
| W3 | `api: send to client` · `events: sent_to_client` · `api: share registry` |
| W4 | `api: deliver` · `api: row versions, archived work, comment audience` |
| W5 | `events, api: Inbox`, with today's direct sends moved behind events and `raw.assigned` added · suites, mutations |

**Verification:** B6-PLAN §8 in full: guest decide × revoke, two wrong codes on the fourth try, two sends of one version, delete × decide. `payable_editor` and ledger tests unchanged. Mutations: seat check, re-check of the link inside the decision, session binding, audience filter.

**Follow-up, server, in P3-A1:** the share view (`GET /api/v1/share/:token`) gains `canComment`, `canDecide` and `workspaceStatus`, so that a visitor who has not given a name is offered only what the link permits and the workspace allows. The guest page switches its buttons and shows the `OUTSIDE_READ_ONLY` banner in P3-B1; until then it stays as P2-B built it.

#### Follow-up after P2-A: every edited upload has a task (server, small)

Decided on 23 Dec 2026, after P1-B. A video uploaded into Edited without a planned one (`new_deliverable`) gets no task today, so nobody can set its status, and P2-A cannot reopen it. The upload should probably create the task. Raw uploads (`project_file`) never do. Its own PR, once P2-A is merged.

**Built in P3-A2** (decided on 23 Dec 2026): the task takes the video's name, the first workflow status and no assignee; the upload does not start it. A unique `tasks.upload_session_id` lets one upload make one task. **No backfill**: videos that already have none keep none.

It can also put the task's `rowVersion` and the editor's id into `GET …/edited`, so that the Edited section no longer reads the task list beside it.

#### P2-B `phase-2/review-inbox-web`, no migration

Review page (B3b): one scrolling right panel with Comments first, then Details and Versions, and the decision bar. Request review dialog (B3c). Review queue (B3e). Send dialog and one share dialog (B6d). Shares side panel (B6e). Deliver and final files (B6f). Portal, guest and platform layouts, 390px, and the client's folder view from `/portal/hierarchy` (B6g). Inbox (B4): `NAV_FLAGS.inbox` turns on. All in the flat style.

**Verification:** B3-PLAN and B6-PLAN web tests; no staff provider in the portal and guest trees; copy map complete; manual pass at 390×844 as client and guest.

> **Demo 2.** Upload a cut, ask for review, answer comments on the frame, approve inside, send to the client. The client opens a passcode link on a phone, enters the code from the mail, asks for changes, and later approves. Everyone finds it in the Inbox. The final file is delivered.

---

### Phase 3. Running the agency → Gate 1

Detail: HUB-PLAN (K1, K2, HUB2b, HUB3), B7-PLAN, DASHBOARDS-PLAN D1 to D3, ROADMAP B8, B8a, B9.

#### P3-A1 `phase-3/billing-console-server`, slot 0025, base `main` with P2-A

**Database:** `workspace_invoices` six columns and their checks (B7-PLAN §2).

**Actions:** the platform console behind `requirePlatformAdmin`. No tenant action is new.

**Already shipped: B7a**, in PR #76 (`ebaa8ca`): one grace check with `overdue` included, and the hourly void of stale storage orders. It is not built again.

**First commit:**
- `tz: "UTC"` on `scheduleStorageSnapshot` and `scheduleDailyDigest`: without it both patterns follow the server's own time zone.
- `computeWorkloadData` (`apps/api/src/routes/workload.ts`) skips the `workspaces.planConfig` query when the caller does not see storage.

**Scope:**
- B7d **verified, not rebuilt**: one commit, a test for each reader of `storageUsage` from C0, raw files counted, previews not billed.
- #76's deferred items: the two lock-wait polling loops (`billing-grace.integration.test.ts`, worker `grace.integration.test.ts`) throw on timeout; whether an overdue plan invoice still inside grace sends the owner a reminder is decided and recorded in the B7b commits.
- `apps/api/src/commands/workspaces.ts` lines 62 and 119: `workspaces` `FOR UPDATE` becomes `FOR NO KEY UPDATE` (§5).
- console commands, paged platform lists and owner-invitation resend (B7b); workspace status events, the realtime downgrade and read-only enforcement (B7f, server); the audit list (B8, server).

**Windows:** W1 `api: verify the one storage number` · `tests: lock waits fail on timeout` · `api: billing commands lock FOR NO KEY UPDATE` · W2 `db` · `api: console commands` · W3 `events: workspace status` · `realtime: downgrade on lock` · `api: read-only everywhere` · W4 `api: audit list` · suites and mutations.

**Leak rules:** amounts and storage only for the owner; the audit list shows names of projects a manager may see, never raw text of comments.

**Verification:** B7-PLAN §8. Races: payment × grace lock, admin lock × payment.

**Before the next deploy:** if #76 is not deployed yet, list the workspaces its grace check would lock (B7-PLAN, risks).

#### P3-A2 `phase-3/operations-server`, slot 0026, base `main` with P3-A1

**Database:** `deliverables` and `versions` get `deleted_by_id`, `purge_after` and a check; **`projects.deleted_at`, `deleted_by_id`, `purge_after`**; partial purge indexes; `user_view_preferences`, with the scopes `clients`, `containers`, `edited`, `raw`, `tasks`, `shares`, `tree`; `workspaces.time_zone`; index on `deliverables.delivered_at`.

**Actions:** `restore` **new** (O, M, whoever deleted it while still in the project), `save_view_preferences` **new** (every member and client, also when read-only), `view_team_workload` (O, M) for the team dashboard. Everything else keeps its rule.

**Endpoints:** task `transition` and `reorder`, one lane at a time; task inspector (K2); restore for video, version, raw file, raw folder, container and project; the deleted list; preferences; invitation list with resend and cancel; `team-dashboard` with drill-in and CSV; `home`.

**Leak rules:** every reader of projects, videos and versions gets the "not deleted" condition in one sweep, with a test per reader: portal, tree, share view, queue, search, Inbox, comments, downloads, raw previews, workload. The team dashboard has no email, rate or payout.

**Windows:** W1 `db` · `api: soft delete, restore` · W2 `worker: purge` · `api: every reader` · W3 `api: board under locks` · W4 `api: preferences, team, home` · W5 suites and mutations.

**Verification:** HUB-PLAN §8. A soft-deleted file still counts in `storageUsage` until it is purged, and is shown as its own line. Restore re-checks `owners()` and the deleted-ancestor case, with a test: an item comes back to a live place only, and the assignments kept through its deletion say again whose it is. Races: restore × purge, delete × request review, move × recompute. Mutations: drop the deleted condition from the portal, from the share view, from the tree; purge the row before the object.

#### P3-B1 `phase-3/operations-web-1`, no migration, base `main` with P2-B and P3-A1

**P3-B1 `phase-3/operations-web-1`** (web only; base `main` with P3-A1, P2-B and P1-B; built beside P3-A2): P2-B review lows, the guest page's share rights, platform console (B7c), Billing and Storage settings (B7e), read-only in every shell (B7f web), audit log (B8), sign-in screens B1c-d. **B1c-b and B1c-c are dropped from the MVP:** no file of the repository or its history ever defined them. The inline disabled reasons on Library, Guides and Scripts move to **P4-B2**, which rebuilds the script screens.

#### P3-B2 `phase-3/operations-web`, no migration, base `main` with P3-B1 and P3-A2

Board with drag and keyboard (K1b, `@dnd-kit`), task inspector with comments and attachments (K2), Recently deleted (HUB3b), saved view choices, team page (B8a), Home for owner, manager and editor and the team dashboard (B8b, D2, D3; Puck removed), and the **Gate 1 run** (B9).

> **Demo 3 and Gate 1.** An owner sees who is late and what is waiting. A manager drags a task. A deleted video comes back. An unpaid workspace turns read-only everywhere within seconds. ARCHITECTURE §12 is green on a fresh seed, with the browser run at desktop and phone size.

#### RD1 `phase-3/raw-folder-download`, no migration, right after Gate 1 and before pilot agencies are onboarded

Download a whole raw folder, with its subfolders, to the disk.

- **Manifest:** the files of one raw folder with their paths below it, for a caller who may see each of them.
- **Batch presign:** one endpoint that signs download links for a list of file ids. **Every item is authorized on its own**; a denied, deleted or unknown id gets no link and no name. A cap on the items of one batch and a short link lifetime.
- **Web:** `showDirectoryPicker` writes the tree; where the browser has none (not Chromium), a fallback that downloads the files one by one or as a list.
- **Leak rules:** those of Tree B. Clients and guests have no route to it.

**Mandatory review:** the presign path, by Antigravity, read-only.

---

#### P3 docs `phase-3/p7-plans`, docs only, before P7

Two short plans in the form of B3-PLAN, each ending with its open questions, each merged and approved before P7-A starts: `COMPARISON-VIEWER-PLAN.md` (the comparison viewer) and `BILLING-AUTOMATION-PLAN.md` (metering, monthly invoices, Razorpay and Stripe). Today both have only roadmap lines. This PR is not one of the nineteen.

- **`COMPARISON-VIEWER-PLAN.md`** (reconciled with this file): P7-A W5; the viewer has no table, action, endpoint or lock and changes no frozen contract, while the drawings of W5 need one database `CHECK` (size of `video_annotations.elements`), which is part of the one migration in W1; its extra review points are the two-stream spike, the client and guest view, and the drawings.
- **`BILLING-AUTOMATION-PLAN.md`** (reconciled with this file): P7-A W1 (tables, in the one migration) and W4; adds a review point after the monthly invoice; the golden test allows `kind`, `periodStart`, `periodEnd` and `number` on `GET /workspace/billing/invoices` (#71); its §13 amendments, the lock order among them, are applied by the first commit of P7-A (§2), before any of its tables.

---

### Phase 4. Scripts and mentions

Detail: SCRIPTS-V2-PLAN, STORYBOARDS-PLAN (RG1, RG2), CONVERSATIONS-PLAN part A.

#### P4-A `phase-4/scripts-engine-server`, slot 0027, base `main` with P3

**Database:** `scripts` (`row_version`, `event_seq`, `yjs_state_bin`, `deleted_at`, `archived_at`, `production_status`, `idea_position`, `target_platform`, `target_duration_seconds`, `hook`, unique `(workspace_id, project_id, id)`); `script_versions` (`content`, `review_status`, `is_client_visible`, `client_download_enabled`, version columns, two uniques); `script_members`, `script_templates`, `script_block_tasks` **new**; `review_requests` subject columns and checks; the script branch of `comments`; `share_links.script_id`. Rows of `script_comments` are copied into `comments`; counts must match.

**Actions**

| Action | O, M | E | S | T | C | G |
|---|---|---|---|---|---|---|
| `view` a script | all | by visibility | by visibility | not through a task | never the draft | never the draft |
| `create_script`, `update`, `publish_version` | yes | no | yes, where they may view | no | no | no |
| `comment_internal` | yes | yes | yes | no | no | no |
| `convert`, `manage_templates` | yes | no | no | no | no | no |
| `view` a published version | yes | yes | yes | no | client-visible, with a grant | through a `script` link |
| `approve`, `request_changes` | seated, not the publisher | never | never | never | seated | as in P2 |

**Endpoints:** SCRIPTS-V2 §5.2, with **`POST /references/resolve`** (CANVAS-MODE-PLAN §6) as the one resolver; review requests on a script version; a portal and a share branch for scripts. `convert` accepts a `containerId`.

**The first commit is RG1 and changes nothing:** the review engine takes an adapter, only the video one exists, and every existing review, ledger and race test passes **unmodified**. That commit pays editors; it is reviewed on its own before the next one is read.

**Leak rules:** SCRIPTS-V2 §3. Blocks hold ids only. A block a client may not open is removed from the response. `{ available: false }` says nothing else. Presence is for staff.

**Windows:** W1 `commands: subject adapter` · W2 `db` · `authz: scripts` · W3 `api: versions, publish, restore, members` · periodic access re-check from #77's deferred item · W4 `api: resolver` · `worker: convert old blocks` · W5 `api: script reviews, ideas, templates, convert` · W6 `api: portal and share` · suites, mutations.

**Deploy order:** the worker first (it must understand events with a subject), then the API.

**Verification:** SCRIPTS-V2 §8 and STORYBOARDS §8 for RG1 and RG2: a script never counts as a video in the queue, the ledger, workload or reports; reconcile with several subjects has no deadlock; publish × decide; lose access × typing. Mutations on `scriptViewCondition`, the resolver's answer, and the second subject in `decide`.

P4-B was one PR. On 26 Dec 2026 it was split into P4-B1, the server, and P4-B2, the web.

#### P4-B1 `phase-4/mentions-server`, slot 0028, base `main` with P4-A

`comment_mentions`, `comments.about_comment_id`, `notification_preferences.time_zone` and `.digest_sent_for`; candidates and mentions on comments; "Discuss with team"; one daily digest. No new action.

#### P4-B2 `phase-4/scripts-mentions-web`, no migration, base `main` with P4-B1

The screens: the script section with scene and shot blocks, **videos, pictures, files and notes dragged in from Edited and Raw, or added by menu and `/`** (SCRIPTS-V2 §12.1), running time, a two-column view, the shot list with footage coverage and hook variants (§12.2), versions and compare, comments and review in the side panel, the picker for several scripts, the ideas board on `/scripts`, templates, the client's script view, the mention composer, "Discuss with team", the digest preferences.

**Leak rules (both):** a person can be mentioned only if they may see that comment; an unknown id and an invisible person get the same answer; no email in the candidate list; an internal thread about a client's note is never hinted at outside.

**Verification:** P4-B1: CONVERSATIONS §8 part A; the candidate oracle for every subject and audience; the digest cannot be sent twice for a day. P4-B2: SCRIPTS-V2 §12.4.

> **Demo 4.** Write scenes and shots inside the project, drag a clip and a picture from Raw to a line of the script, see its running time and which shots have no footage, compare two versions, turn a shot into a task, send the script to the client and get it approved. Mention a colleague in a comment and discuss a client's note without the client knowing.

---

### Phase 5. Storyboards and canvas

Detail: STORYBOARDS-PLAN S1 to S7, CANVAS-MODE-PLAN.

P5-A was one PR. On 26 Dec 2026 it was split into two server PRs, each with its own migration:

#### P5-A1 `phase-5/storyboards-server`, slot 0029, base `main` with P4
#### P5-A2 `phase-5/canvas-server`, slot 0030, base `main` with P5-A1

**Database:** P5-A1: `storyboards`, `storyboard_frames`, `storyboard_images`, `storyboard_versions`, `storyboard_version_frames`, `storyboard_exports`; storyboard columns of `review_requests` and `comments`; `share_links.storyboard_id`. P5-A2: `canvases`, `canvas_items`, `canvas_edges`, `canvas_publications`, `canvas_publication_items`, `canvas_publication_edges`; canvas columns of `comments`; `share_links.canvas_id`; unique `(workspace_id, project_id, id)` on `tasks`.

**Actions**

| Action | O, M | E, S on the project | T | C | G |
|---|---|---|---|---|---|
| storyboard: `create_storyboard`, `update`, `publish_version`, `export` | yes | yes | no | export where allowed | same |
| storyboard: `view` the live board | yes | yes | frames of their task, as cards | 404 | 404 |
| storyboard version: `view`, `comment`, decide | as for video; not the publisher | reply | no | visible version | `storyboard` link |
| canvas: `view`, `update`, `comment_internal` | yes | yes | 404 | 404 | 404 |
| canvas: `publish_version` | yes | no | 404 | 404 | 404 |
| canvas publication: `view`, `comment` | yes | reply | 404 | current one | `canvas` link |

**Endpoints:** STORYBOARDS §5, CANVAS-MODE-PLAN §10. `GET /projects/:id/workspace` starts to answer `canvas` in `tabs`.

**Leak rules:** STORYBOARDS §3 and CANVAS §7. A publication cannot store a note, a task, a raw file, a person or a canvas id. Every external read checks each item again and drops it with its arrows. `canvas` and `storyboard` links open nothing else of the project.

**Windows:** P5-A1: W1 `db: storyboards` · `authz` · `api: boards and frames` · W2 `worker: frame images` · `api: links, versions, comments` · W3 `api: board reviews, portal, share` · `worker: PDF` · suites, races, mutations. P5-A2: W4 `db: canvas` · `api: canvas and arrows` · W5 `api: publications and external view` · `realtime: canvas rooms` · W6 suites, races, mutations.

**Verification:** P5-A1: STORYBOARDS §8. P5-A2: CANVAS §13. The mixed-batch deadlock test runs against a real decision.

#### P5-B `phase-5/storyboards-canvas-web`, no migration, base `main` with P5-A2

First commit: the canvas spike with its stop rule (CANVAS §2). Then the storyboard editor with links and clip beside the frame, versions and comments, the client's view, exports, animatic and coverage (L-Should, last); then the `Canvas` tab, the single shared player, "Add from project", the list view, publications, the canvas in portal and share view, and the right drawer slot.

**Verification:** one `<video>` at most; no video request before a click; the portal bundle has no staff provider; the manual list of CANVAS §13.

> **Demo 5.** Turn a shot into a frame, approve the storyboard with the client, and open the canvas: frames, script blocks, raw clips and cuts on one board, connected with arrows, each playing on a click. Publish it; the client sees only what they may see.

---

### Phase 6. Chat, DMs and Client Chat → Gate 2

Detail: CONVERSATIONS-PLAN part B.

#### P6-A `phase-6/chat-server`, slot 0031, base `main` with P5

**Database:** `channels`, `channel_members`, `messages`, `message_reactions` changed; `message_mentions`, `message_references` **new** (one typed column for each target); search index (CONVERSATIONS §2B).

**Actions:** `channel` (`view`, `post`, `manage_channel`, `add_member`, `archive`), `message` (`view`, `edit_message`, `delete_message`, `react`, `pin_message`), `workspace` (`create_channel`, `create_dm`), with the role table of CONVERSATIONS §3B. A client sees client channels only; a DM is for its members only, the owner included.

**Endpoints:** CONVERSATIONS §5B; the resolver of P4-A, unchanged. The channel list for a client asks for `kind = 'client'` in SQL.

**Leak rules:** CONVERSATIONS §3B. For client channels a socket event carries ids only. A reference in a client channel must be visible to that client, when sent and when shown. No existence, name, count or unread mark of any other channel.

**Windows:** W1 `db: message log` with a run on a copy and counts · W2 `authz` · `api: send, read, page by seq` · W3 `realtime` · `events` · W4 `api: references, search` · W5 `api: Client Chat, review lines` · suites, mutations.

**Verification:** CONVERSATIONS §8 part B: 50 sends at once, the same message twice, removal while sending, a reader who misses nothing.

#### P6-B `phase-6/chat-web`, no migration

One chat component in two places: the page `/chat` and the **right drawer** of a Production Project, over `Normal` and `Canvas`, with the project's channel and the person's DMs. The socket opens when a staff member opens the drawer. Reference cards; thread panel; search; settings of a channel. **Client Chat** is a separate, plain component in the portal: it fetches through the client projection and never mounts the staff provider or socket.

> **Demo 6 and Gate 2.** Talk beside the work: drag a video from the canvas into a message, open it at the second it is about. The client writes in their own room and never learns of another. Scripts, storyboards, canvas and chat pass their leak suites together.

---

### Phase 7. Customisation, billing, hardening → Gate 3

Detail: DASHBOARDS-PLAN D4 to D9, FUTURE_REVIEW_PRO R1 to R3, ROADMAP Phase 7.

#### P7-A `phase-7/customisation-billing`, slot 0032, base `main` with P6

**Database:** `workspace_dashboard_configs`, `workflow_statuses` additions, `custom_field_definitions` and `custom_field_values` for projects, `work_templates`, `workspace_branding`, `workspace_domains` (DASHBOARDS §2); provider references, invoice periods and receipts for automatic billing.

**Actions:** `manage_workflow`, `manage_templates` (O, M), `manage_branding`, `manage_domain` (O). Payments stay with the owner, amounts are always computed by the server, a payment never lifts an admin lock.

**Scope:** widgets per role, statuses, custom fields, templates (also "create a sub-project with its production projects"), branding, custom domain; metering, alerts, monthly invoices, Razorpay and Stripe; the comparison viewer (L-Must); drawings on frames with the installed Excalidraw (L-Should).

**Plans:** the comparison viewer and automatic billing are built from the two plans written in P3. P7-A does not start without them. Nothing before P7 depends on them.

**Leak rules:** custom fields, status labels and time are team data. A widget shows only what its reader may load. Branding by host tells a stranger the name, logo and accent, nothing else.

**Windows:** W1 `db` · statuses and fields · W2 templates, dashboards · W3 branding, domain with its own security review · W4 metering, invoices, providers · W5 comparison, drawings · W6 suites.

**Verification:** DASHBOARDS §8; webhook replay and disorder; two frames compared at the same number; annotation data round trip.

#### P7-B `phase-7/launch-hardening`, slot 0033, base `main` with P7-A

Row-level security on every tenant table as a second wall; load test (100 editors, 10,000 tasks, trees at their limits, a full canvas); `EXPLAIN` of the authorization loader on real sizes; owner 2FA rule; export and deletion of a person's data; restore from backup, tried for real; metrics and alerts; dependency and licence list; terms and privacy; a pilot with the agency's own team.

**Verification:** the whole suite with row-level security on, and a test that a query **without** the workspace scope returns nothing. A restored backup starts the product.

> **Launch and Gate 3.** ARCHITECTURE §12 again, the leak suites of all phases together, the load report, a restore on record, and the pilot's sign-off.

---

## 7. What no phase may break

| Rule | How it is kept |
|---|---|
| A branch of Tree A without visible work never reaches a client; guests see no path | computed upwards in SQL; the oracle walks random trees |
| Raw footage, its folders and owners never reach a client or guest | no external route, search, mail or error names them; marker test |
| Task-scoped staff see no Tree A: no tree, no folder page, no path, no folder name | the upward query starts from assigned projects only; `/tasks` and My projects; oracle and mutation |
| Inside a raw tree, a task-scoped person learns no name above or beside what they were given | the path starts at the item; matrix rows |
| Assignment is not access to a project | 422 outside the project; inert after losing it |
| No email address of a member or client contact in any new response | a key scan over every response of the suite |
| The canvas and chat hold ids, never copies | schema: no title, URL or status column |
| What a client sees of a canvas is built on the server, and checked at each read | publication tables without internal kinds |
| Clients and guests never open a staff socket | import test of the bundles; refusal test in realtime |
| Hiding, withdrawing or revoking works at once | nothing external is cached beyond a signed URL's 15 minutes |
| Money and approval stay with deliverables | only a deliverable earns; RG1 proves no change |

---

## 8. Where each old unit went

| Old unit | Now |
|---|---|
| F1, F2, F3 (Folders v2), HUB1, HUB2a, HUB2c, B1.3, and the email fix from HUB1 | P1 |
| LO0 | the first commit of P1-A |
| B6a, B7d, SV1b | C0 |
| CMT1, B6b, B6c, B6e, B6f, B6h, B4 server | P2-A |
| B3b, B3c, B3e, B6d, B6e web, B6g, B4 web | P2-B |
| B7a | shipped, PR #76 (`ebaa8ca`) |
| B7b, B7f server, B8 server, the check of B7d, #76's deferred items | P3-A1 |
| K1a, HUB2b server, HUB3a, K2 server, B8a server, D1, D2, D3 server | P3-A2 |
| Plans for the comparison viewer and automatic billing | P3 docs |
| B7c, B7e, B7f web, B8, B1c-d | P3-B1 |
| K1b, HUB2b web, HUB3b, K2 web, B8a, B8b, D2, D3 web, B9 | P3-B2 |
| Whole-folder Raw download (new) | RD1 |
| RG1, RG2, SV2 to SV7 server | P4-A |
| CV1 to CV4 server | P4-B1 |
| SV2 to SV7 web, CV2 to CV4 web | P4-B2 |
| S1 to S7 | P5-A1, P5-B |
| Canvas (new) | P5-A2, P5-B |
| CH1 to CH7 | P6-A, P6-B |
| D4 to D9, comparison, drawings, C12 | P7-A |
| C14, the Gate 3 items of ROADMAP | P7-B |
| D10 (time tracking), IM0 to IM5, B1.1, marketing site | outside the count; L-Should or after launch |
| Items of ROADMAP "Deferred items" | #75 → P6-A; #76 → P3-A1; #77 → P4-A; #73 → P2; RG1 → P4-A |

**Left over from PR 112, to build after P4-A.** Neither is in P4-A.

| Item | Waits for | Rule |
|---|---|---|
| Remove `POST /tasks/:taskId/move` | the eight API suites that call it (`board`, `concurrency`, `deliver`, `internal-columns`, `phase2`, `phase4`, `projects-access`, `tenant-isolation`) use `/transition` or `/reorder`, and the unused `moveTask` of `apps/web` is deleted | the coverage moves first, then the route goes |
| `purgeWorkspace` holds row locks while it deletes from S3 | the backend hardening PR | two steps, in this order: restore checks `purge_after` again **under its lock**; only then may the purge release its lock around the S3 calls. The other way round, a restore can leave a live row whose files are gone |

---

## 9. Amendments to the governing documents

**A1 to A10 are approved (22 Dec 2026), A2 and A4 included.** Nothing here waits for a decision. ARCHITECTURE outranks ROADMAP, and AGENTS.md outranks habit; the **first commit of the named PR** applies the text. Until that commit is merged the old text is in force for code on `main`.

| # | Where | In | New text |
|---|---|---|---|
| **A1** | ARCHITECTURE §6.6, "Lock order" | P1-A | the line and the eight rules of §5 above, in place of the present line and of the two extensions for access requests and invitations; their other rules stay |
| **A2** | ARCHITECTURE Invariant 4 | P4-A | "Only an immutable version can be reviewed: a deliverable version, a published script version or a published storyboard version. Project files and canvases are never reviewable. Decisions, seats and completion follow one path." |
| **A3** | ARCHITECTURE D15 | P4-A | "Not in Gate 1. Scripts ship in Phase 4, chat in Phase 6, inside the project workspace. No chat post, thread or document is created automatically before its phase." |
| **A4** | ARCHITECTURE D6, payee | P1-A | after "set at deliverable creation": "for a planned video (a deliverable created before its first version) it is set, by the same rule, when the first version is committed" |
| **A5** | ARCHITECTURE §8 F2, A7a contract | P1-A | "No session, version or deliverable row exists before complete" becomes "An upload creates no version or deliverable row before complete. A deliverable may exist earlier as a planned video, created by its own command." |
| **A6** | ARCHITECTURE §5.6 and §3 | P1-A | the kinds `project_container`, `raw_folder`, `project_file` and the action `assign_raw`, with the tables of FH §3 and §9; "Production Project" for a row of `projects` |
| **A7** | ARCHITECTURE §11.3, §11.5 | P1-B | "Colours, type, radii, icons and layout: DESIGN_SYSTEM, whose §12 is the rule for new screens." Version page: one scrolling side panel. Project page: `Normal` and `Canvas`. Kanban: on Tasks |
| **A8** | AGENTS.md §2, §3, §5 | P1-A | §2: Hocuspocus serves `/yjs` since #77. §3: "Out of scope: what MASTER-EXECUTION-PLAN places in a later phase. Canvas, chat and scripts are built in their phases." §5: "Branches are named in MASTER-EXECUTION-PLAN §3. PRs as listed there, built as a stack of single-concern commits, each green, with the review points and size cap of its §2." |
| **A9** | CONTEXT, custom blocks of the editor | P4-A | "Six blocks: the four above, `sceneBlock` and `shotBlock`. A block never copies another object's data." |
| **A10** | CONTEXT, canvas | P5-A2 | "Canvas: React Flow (`@xyflow/react`, MIT), rows in PostgreSQL. Excalidraw stays for drawings on video frames." |

---

## 10. Locked decisions (22 Dec 2026)

Rows 1 to 8 were answered **yes to the recommended default**; row 9 was decided when P2-A started, row 10 when P3-A1 started. They are not open; build agents do not stop on them. The last column records what was not chosen.

| # | Question | Decided | Not chosen |
|---|---|---|---|
| 1 | Tree A: folders in their own table, or as `projects` rows with a `node_type`? | **Own table (`project_containers`)**. The API still says `node_type`. "Only a Production Project has content" is then enforced by the database, and no shipped list changes | `node_type` on `projects`: every reader must skip folders; P1-A grows by a sweep |
| 2 | How deep may the trees go? | **Tree A: 5 folder levels below a client. Tree B: 8 folder levels in a project** | any number up to about 10; it is one `CHECK` each |
| 3 | Does giving a raw folder to a person who has only a task in the project let them open everything in it? | **Yes: the folder and all below it, nothing above or beside.** An owner set lower down changes who is responsible, not who may look | ownership only: they must be added to the whole project first |
| 4 | Can a client ever see raw footage, its assignments, or upload into it? | **No, at launch.** Raw is for staff; the team uploads what the client provides | a request-files link in P2, which adds an outside upload path and its own leak tests |
| 5 | Make a picture and a light 720p copy of each raw video? | **Yes, at low priority, not charged to the client's storage.** Without it most camera files show and play nothing | pictures only: raw clips cannot be played on the canvas |
| 6 | Canvas library? | **React Flow (MIT, free in production), keeping its small attribution** | tldraw: a commercial licence key, price on request |
| 7 | One script in the `Normal` tab, or several? | **One shown by default, with a picker when the project has more** | exactly one: old extra scripts need a home |
| 8 | When does a client see the canvas? | **Only when a manager publishes it, and only items the client may already open; by portal or share link** | never outside in the first release: saves the publication half of P5 |
| 9 | Must P2-A wait for the production workspace on the web (P1-B)? | **No. Its base is `main` with C0 and P1-A.** It is server only and needs P1-A's tables, tree and raw assignments, none of P1-B's screens. P2-B still needs both | base `main` with all of P1: the server work waits for screens it does not use |
| 10 | Must P3-A1 wait for the review and Inbox screens (P2-B)? | **No. Its base is `main` with P2-A.** It is server only: billing, platform console, read-only enforcement and the audit list use none of P2-B's screens. P3-B1 still needs P2-B | base `main` with all of P2: the server work waits for screens it does not use |
