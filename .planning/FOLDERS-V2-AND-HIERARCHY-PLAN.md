# Folders v2 and hierarchy plan: two trees

Planning only. Base: `origin/main` at `16a84f047a25f7c4753a4f88f93a6cec7bc73599`. That is `b2c10e1` (PRs up to #78) plus the docs-only PR #79; every code file is identical to `b2c10e1`. The plan PR is `docs/client-pivot-master-plan`. This file replaces the `FOLDERS-V2-PLAN.md` that HUB-PLAN, B6-PLAN and STORYBOARDS-PLAN refer to and that never landed.

Two trees, two purposes. They share a technique and nothing else.

| | **Tree A: hierarchy** | **Tree B: raw footage** |
|---|---|---|
| Question it answers | Where does this work sit? | Which source files does this work use, and who has them? |
| Shape | Client → project folder → sub-project folder → … → **Production Project** | Raw root of one Production Project → folder → … → file |
| Lives | outside the workspace of a project | inside the `Normal` tab, section 2 |
| Holds | folders and Production Projects, never content | files and folders |
| Who is granted access | nobody: grants stay on Production Projects | assignment to people already in the project |
| Clients and guests | clients see the branches that lead to their work | never |

Built in Phase 1 of `MASTER-EXECUTION-PLAN.md`: **P1-A** (server, both trees) and **P1-B** (web). Lock order: MASTER §5. Everything in the audit comes from reading the code at the base SHA. Nothing was run.

**Words.** "Container" is a folder of Tree A. "Production Project" is a row of `projects`, the only thing that opens the `Normal | Canvas` workspace. "Raw folder" is a folder of Tree B. "Task-scoped" is staff who have a task in a project and no assignment to it. **A task-scoped person sees no Tree A at all** (locked, 22 Dec 2026), as they see only their own part of Tree B.

---

## 1. Current state

### What exists

| Object | Where | Facts that matter here |
|---|---|---|
| `clients` | `packages/db/src/schema/tables.ts:252` | name, company, contact email. No `row_version`, no parent. Routes list and create only (`apps/api/src/routes/workspace.ts:798`, `:838`); there is no update or delete |
| `projects` | `tables.ts:457` | flat; `client_id` null allowed (`ON DELETE SET NULL (client_id)`, raw SQL in 0008); no `row_version`, no `deleted_at` |
| `client_project_access` | `tables.ts:303` | a client user's grant, one row per member and project |
| `project_member_assignments` | `tables.ts:666` | staff on a project; `folder_name` is unenforced and refused by the API |
| `project_folders` | `tables.ts:635` | flat list of names per project, used by **deliverables** through `deliverables.folder_name` (free text, no foreign key) |
| `project_files` | `tables.ts:2002` | raw, reference, music, docs, other. No folder, no poster, no `row_version`, **no delete route** |
| `upload_sessions` | `tables.ts:2038` | `folder_name` for new deliverables; `result_project_file_id` |
| Project list | `apps/api/src/routes/projects.ts` | keyset by `updated_at` (#67) |
| Project files | `apps/api/src/routes/project-files.ts` | list and 600-second download, action `view_project_files`: staff on the project only |
| Project page | `apps/web/src/components/projects/project-workspace-client.tsx` | tabs `kanban`, `list`, `videos`, `shares` |
| Client's view | `GET /api/v1/workspace/portal` (`workspace.ts:111`) | every granted project, then deliverables paged |

### What is missing or wrong

1. No nesting anywhere above a project.
2. Raw footage is one flat list. Nobody can be told "this folder is yours".
3. A raw video has no picture and cannot be played: only deliverable versions are transcoded (`apps/worker/src/video/video-worker.ts`).
4. A video that is planned but not yet cut has no row: a deliverable is born when its first upload completes (`apps/api/src/commands/uploads.ts`, `commitUpload`). The client's "assigned to be edited" list needs one.
5. `PATCH /workspace/videos/assets/:assetId` accepts a folder name that has no `project_folders` row, takes no row version and writes no audit row.
6. `DELETE …/folders/:folderId` clears names without a lock or an audit row. Both defects are old; neither is copied into the new trees.
7. `GET …/projects/:projectId/members` returns `email` to every staff member.

---

# Tree A: Client → Project → Sub-project → Production Project

## 2. Schema

### 2.1 The choice

| Option | For | Against |
|---|---|---|
| **A. `project_containers` beside `projects`** (recommended) | "A container has no content" is a fact of the schema: no content table can reference one. Every existing reader of `projects` stays right. #67, #71, #72 and #73 do not change | two kinds of row in one listing |
| B. `parent_id` and `node_type` on `projects` | one table | every reader must learn to skip containers: the project list, queue, portal, search, workload, share links, chat channels, grants, uploads. One missed filter shows a container as a project or puts a video in it. The rule cannot be a constraint |

`node_type` (`container` or `production`) is still in every API response: it is derived from the table the row came from. The rows of `projects` **are** the leaf Production Projects.

### 2.2 `project_containers` (new)

| Column | Rule |
|---|---|
| `id` | text UUID with the D18 `CHECK` |
| `workspace_id` | FK, cascade |
| `client_id` | null means the "No client" root; composite FK `(workspace_id, client_id)` → `clients`, NO ACTION |
| `root_key` | `GENERATED ALWAYS AS (coalesce(client_id, 'none')) STORED` |
| `parent_id` | null for a container directly under its client |
| `depth smallint` | `CHECK (depth BETWEEN 1 AND 5)` |
| `parent_depth smallint` | `GENERATED ALWAYS AS (depth - 1) STORED` |
| `name` | `CHECK (char_length(btrim(name)) BETWEEN 1 AND 140)`, as project names |
| `created_by_id` | FK users, set null |
| `deleted_at`, `deleted_by_id`, `purge_after` | `CHECK ((deleted_at IS NULL) = (purge_after IS NULL))` |
| `deleted_from_id` | text, no FK: where it hung when it was deleted, for restore |
| `row_version`, `event_seq`, `created_at`, `updated_at` | as elsewhere |

Constraints:

- `CHECK ((parent_id IS NULL) = (depth = 1))`.
- Unique `(workspace_id, root_key, id)` and unique `(workspace_id, root_key, id, depth)`.
- `project_containers_parent_fk`: `(workspace_id, root_key, parent_id, parent_depth)` → `(workspace_id, root_key, id, depth)`, NO ACTION.
- Partial unique index on `(workspace_id, root_key, coalesce(parent_id, ''), lower(name)) WHERE deleted_at IS NULL`: one name per parent, ignoring case.
- Index `(workspace_id, root_key, parent_id) WHERE deleted_at IS NULL`.

**What the parent key gives.** A child is always exactly one level below its parent, in the same workspace and under the same client. A cycle would need a depth that grows all the way round, so the database refuses it, whatever the application does.

**A move is one statement.** `NO ACTION` keys are checked at the end of the statement, so one `UPDATE` sets the new parent on the top row and shifts `depth` for the whole subtree. Two statements would fail between them; the repository helper offers only the single form.

**Generated columns in foreign keys.** PostgreSQL allows a stored generated column in a foreign key as long as no action would have to write it (`SET NULL`, `SET DEFAULT`, `ON UPDATE CASCADE`). That is why these keys are NO ACTION. P1-A proves it first with a from-scratch migration on PostgreSQL 16, the version in both compose files. If it does not hold, the fallback is a plain column with a `CHECK`, not a trigger.

### 2.3 `projects`: placement

| Column | Rule |
|---|---|
| `container_id` | null means directly under the client |
| `root_key` | generated, as above |

FK `(workspace_id, root_key, container_id)` → `project_containers (workspace_id, root_key, id)`, NO ACTION: a project can only sit in a container of its own client. Index `(workspace_id, container_id, updated_at)`.

Project names are not unique today and stay so: adding a rule would fail on real data.

### 2.4 Limits

| Limit | Value | Enforced |
|---|---|---|
| container levels under one client | 5; a Production Project is then at most the sixth step below its client | `CHECK` |
| live containers in one parent | 200 | under the root lock |
| live containers under one client | 500 | under the root lock |

The numbers bound the recursive queries, so no read depends on how large an agency grows.

### 2.5 Soft delete

A container can be deleted only when it is empty: no live container and no project inside (409 `CONTAINER_NOT_EMPTY`). There is no cascade, because the thing at the bottom is paid work.

Deleting **detaches** the row: `parent_id` becomes null, `depth` 1, and `deleted_from_id` remembers the place. So a live tree never contains a deleted row, and a later move never has to shift invisible ones. Restore puts it back if the parent is still live and has no container of that name; otherwise under the client. The Recently deleted screen comes in Phase 3; the 30-day purge too.

Soft delete of a **project** is not part of this plan. It arrives with the HUB3a work in P3-A2, which teaches every reader about it at once. Until then `DELETE /projects/:projectId` and its three 409 codes stay as they are.

### 2.6 Migration and backfill

| Step | What |
|---|---|
| existing projects | `container_id` null. Each becomes a Production Project directly under its client. No row is invented, moved or renamed |
| client-less projects | appear under the staff-only "No client" root |
| `deliverables.folder_name` | **not** turned into sub-projects. A deliverable's requests, share links and tasks are tied to its project by composite keys; moving it would rewrite review history. The names stay as a filter ("Group") in section 1 |
| `project_folders` | unchanged |

Preflight, reported in the PR, nothing deleted:

```sql
-- groups that exist only as text on a deliverable; shown as filters, no repair needed
SELECT count(DISTINCT (d.workspace_id, d.project_id, d.folder_name)) FROM deliverables d
 WHERE d.folder_name IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM project_folders f WHERE f.workspace_id = d.workspace_id
      AND f.project_id = d.project_id AND f.name = d.folder_name);
SELECT count(*) FROM projects WHERE client_id IS NULL;
```

An agency that used groups as sub-projects can turn one into a container by hand: create the container, create the Production Project, upload new work there. An automatic conversion is deferred (§18).

---

## 3. Authz

New resource kind `project_container`. **No new action name**: it reuses `view`, `update`, `delete`, and `manage_projects` for create.

| Action | Owner / PM | Editor, scriptwriter assigned to a project | Task-scoped (task only) | Client | Guest |
|---|---|---|---|---|---|
| `view` a client root | all | those with an **assigned** project below | **no** | their own client | no |
| `view` a container | all, empty ones too | those with an **assigned** project somewhere below | **no** | those with **client-visible work** somewhere below | no |
| `view` a project | as today | as today | as today: the project, never its place in the tree | as today | no |
| create, rename, move, delete a container | yes | no | no | no | no |
| place a project | yes (`update` on the project) | no | no | no | no |

"Task-scoped" is judged **per project**. A person assigned to one project and holding only a task in another sees the tree down to the first, and finds the second in **My projects** and `/tasks` alone.

**A container grants nothing.** Access is still a row of `project_member_assignments`, a task, or a row of `client_project_access`, always on a Production Project. "Give access to everything in here" is a manager's bulk action in the web that writes one row per project through the routes of today. Moving work inside a client therefore never changes who can open it.

### Audience rules

- **Visibility is computed upwards, in SQL.** One recursive query starts from the projects that give a place in the tree and climbs to the client. For staff these are `memberProjectIds` (all, for an owner or PM), **not** `visibleProjectIds`, which also holds the projects of their tasks. Names of hidden branches never leave the database, so there is nothing to forget in a projection.
- **Clients.** A branch appears only when a granted project below it holds something the client can open: today a client-visible version (`hasClientVisibleVersion`), later a visible script, board or canvas publication. A granted but empty project stays in the flat `GET /portal` list, as #71 ships it, and is absent from the tree. The upward SQL of `GET /portal/hierarchy` requires `deleted_at IS NULL` on the deliverable **and** on the version, and leaves out archived work once B6h has landed.
- **Counts count only what the caller may view.** A client or an editor never sees "4 projects" where one opens.
- **No hint.** A hidden container and an unknown id both answer 404. A path ends at the caller's highest visible ancestor, which is their client. For a task-scoped project the path is empty.
- **Task-scoped staff get no container name anywhere**: not in the tree, `nodes`, `path`, breadcrumb, search or an error. The **client's name** is not a container name here: the project lists shipped in #67 and the Edited list already send it, and it stays.
- **Names travel.** A container name is readable by every client contact with visible work below it. The create and rename dialogs say so in one line.
- **No email** in any hierarchy response, including `clients.contact_email`, which stays on `GET /clients` for `view_team`.
- **"No client" is staff only.** A client user with a grant on a client-less project reaches it through the flat portal list, as today.
- **Guests** have no hierarchy. A share view names its deliverable or project, never the path.

### Matrix rows

`view` for each role, task-scoped included, on: a container with an assigned project, one with only a task-scoped project (404 for that person), one with only hidden projects, an empty one, another client's; create, rename, move and delete for each role; every one of them in a read-only workspace (403 `read_only`). Regenerate; never hand-edit. All routes are tenant class, with tenant-fuzz entries.

---

## 4. Lock order

One idea: **every structural change under one client is serialised on that client's row.** `clients` is locked `FOR NO KEY UPDATE`, which does not block the key-share locks of ordinary inserts. For the "No client" root the `workspaces` row takes that part, in the same mode the upload quota uses.

`clients` therefore enters the global order right after `workspaces`, and `project_containers` right before `projects` (MASTER §5).

| Route | Locks, in order |
|---|---|
| create a container | root → insert (name, depth and counts judged under the lock) |
| rename | root → container |
| move a container | root → re-read the subtree → one `UPDATE` |
| delete, restore | root → container |
| create a project in a container | root → the member rows of `grantClientContacts` as today → insert |
| place a project | root → `projects` FOR UPDATE |
| `PATCH /projects/:projectId` with a new `clientId` | both client rows, ascending id → member rows → project → today's chain. `container_id` becomes null in the same update |
| every read | none |

The client-change route reads the current client without a lock, takes both roots, then re-reads. If the client moved in between, it answers 409 `STALE_RESOURCE`.

### Race tests

Each forces both orderings with a held lock.

| Race | Must hold |
|---|---|
| **move × move**: A into B while B goes into A | one 200, one 422 `CONTAINER_MOVE_INVALID`; never a loop |
| move × move of one container | one 200, one 409 `STALE_RESOURCE` |
| two moves that together pass the depth limit | one 200, one 422 `CONTAINER_DEPTH_LIMIT` |
| **move × delete** of the target | moved first: delete answers 409 `CONTAINER_NOT_EMPTY`; deleted first: the move answers 404 |
| **create × delete** of the parent, for a container and for a project | the child exists and the delete is refused, or the parent is gone and create answers 404 |
| create × create with one name | one 201, one 409 `CONTAINER_NAME_TAKEN` |
| place a project × change its client | the project ends in a container of its own client, or in none |
| place × delete the project | 404 or placed; no orphan |
| a grant removed × a client reading the tree | the branch is there or not; never a name without a project under it |

---

## 5. API contracts

All under `/api/v1/workspace`. Lists use the shared cursor. `GET /projects` does not change.

| Method, path | Authorize | Errors beyond the usual |
|---|---|---|
| `GET /hierarchy/clients?search=&cursor=` **new** | `view_studio` | |
| `GET /hierarchy/nodes?clientId=&parentId=&sort=&cursor=` **new** | `view_studio`, then `view` on the parent | 404 |
| `POST /hierarchy/containers` **new** | `manage_projects` | `CONTAINER_NAME_TAKEN`, `CONTAINER_LIMIT` 409; `CONTAINER_DEPTH_LIMIT` 422 |
| `PATCH /hierarchy/containers/:containerId` **new** | `update` | `CONTAINER_NAME_TAKEN` |
| `POST /hierarchy/containers/:containerId/move` **new** | `update` | `CONTAINER_MOVE_INVALID`, `CONTAINER_DEPTH_LIMIT` 422 |
| `DELETE /hierarchy/containers/:containerId` **new** | `delete` | `CONTAINER_NOT_EMPTY` 409 |
| `PUT /projects/:projectId/placement` **new** | `update` on the project, `view` on the target | `PROJECT_MOVED` 409, `CONTAINER_MOVE_INVALID` 422 |
| `POST /projects` | unchanged | optional `containerId` |
| `GET /projects/:projectId/workspace` **new** | `view_studio` (staff only), then the project must be visible to that person (404) | the header of the two-tab workspace; replaces the `/hub` route planned in HUB-PLAN §5.1. Project `view` alone is never the gate: a client holds it, and must not reach the staff roster, `sections` or a Tree A path |
| `GET /portal/hierarchy` **new** | client only, client projection | |

```ts
type Crumb = { nodeType: "client" | "container" | "production"; id: string | "none"; name: string };

// GET /hierarchy/clients
{ clients: { id: string; name: string; counts: { projects: number }; _perm }[],
  unassigned: { counts: { projects: number } } | null,     // the "No client" root, if it holds anything
  nextCursor: string | null }

// GET /hierarchy/nodes
{ path: Crumb[],                                            // from the client down to the parent
  containers: { nodeType: "container"; id; name; counts: { containers; projects }; rowVersion; _perm }[],
  projects:   { nodeType: "production"; id; name; status; dueAt; counts: { videos }; _perm }[],
  nextCursor: string | null }

// PUT /projects/:projectId/placement
{ containerId: string | null; expectedContainerId: string | null }

// GET /projects/:projectId/workspace
{ project: { id, name, status, dueAt, client: { id, name } | null, _perm }, path: Crumb[],
  people: { name: string; role: string }[], peopleCount: number,   // at most 5; no email
  tabs: ("normal" | "canvas")[], sections: ("edited" | "raw" | "script")[], canManageShares: boolean }
```

- For a task-scoped person `GET /hierarchy/clients` answers an empty list, a container answers 404, and `GET …/workspace` answers `path: []`.
- `containers` is complete on the first page (at most 200) and empty on the next ones; only `projects` are paged. The cursor is the ordinary keyset of `updated_at`, or of the name with `sort=name_asc`.
- **Text keys.** `NamedSortKey` in `packages/db/src/pagination.ts` gains `kind: "timestamp" | "text"` exactly as HUB-PLAN §5.2 describes (`left(lower(name), 200) COLLATE "C"`, then `id`). It moves from HUB2a to P1-A because both trees sort by name.
- `placement` compares `expectedContainerId` instead of a row version, so `projects` needs no new version column. It leaves `updated_at` alone: filing a project is not work on it, and the order of #67 must not jump.
- `POST` creates take an `Idempotency-Key` (ARCHITECTURE §6.7). Every other write takes `expectedRowVersion`.
- **Constant queries**: `nodes` is one path query, one container query with counts, one page query and the policy load, for 1 and for 50 rows.
- `tabs` contains `canvas` only once the canvas works (Phase 5). The strip renders when there are two.

### Errors and fixed web copy

| Code | Copy |
|---|---|
| `CONTAINER_NAME_TAKEN` | A folder with this name is already here. |
| `CONTAINER_DEPTH_LIMIT` | Folders can go five levels deep. |
| `CONTAINER_LIMIT` | This client has the most folders it can have. |
| `CONTAINER_MOVE_INVALID` | A folder cannot move into itself or to another client. |
| `CONTAINER_NOT_EMPTY` | Move or delete what is inside first. |
| `PROJECT_MOVED` | Someone else moved this project. Showing where it is now. |

---

## 6. Events and audit

Audit, in the transaction: `project_container.created`, `.renamed`, `.moved` (from and to ids), `.deleted`, `.restored`; `project.placed`. No outbox event and no notification: nobody is waiting for a folder.

---

# Tree B: raw videos and assets, with owners

## 7. Schema

### 7.1 `raw_folders` (new)

Same technique, keyed by project: `id`, `workspace_id`, `project_id` (composite FK to `projects`, cascade), `parent_id`, `depth smallint CHECK (depth BETWEEN 1 AND 8)`, generated `parent_depth`, `name` 1–120, `created_by_id`, `deleted_at`, `deleted_by_id`, `purge_after`, `deletion_id`, `deleted_from_id`, version columns, dates.

- Unique `(workspace_id, project_id, id)` and `(workspace_id, project_id, id, depth)`; parent key `(workspace_id, project_id, parent_id, parent_depth)` → the second one, NO ACTION; `CHECK ((parent_id IS NULL) = (depth = 1))`.
- Partial unique `(workspace_id, project_id, coalesce(parent_id, ''), lower(name)) WHERE deleted_at IS NULL`.
- At most 2,000 live folders in a project and 500 in one parent, checked under the project lock.
- **Deleting a folder** soft-deletes it, everything below it and their files in single statements under one `deletion_id`, and detaches the top row (`parent_id` null, the subtree's depth shifted up) as in §2.5. Restore brings back the whole deletion.

### 7.2 `project_files`: additions

| Column | Rule |
|---|---|
| `raw_folder_id` | null means the raw root; FK `(workspace_id, project_id, raw_folder_id)` → `raw_folders`, NO ACTION |
| `row_version`, `event_seq` | rename, move, delete |
| `deleted_by_id`, `purge_after`, `deletion_id`, `deleted_from_id` | with `CHECK ((deleted_at IS NULL) = (purge_after IS NULL))` |
| unique `(workspace_id, project_id, id)` | target of the assignment key |

Index `(workspace_id, project_id, raw_folder_id, created_at) WHERE deleted_at IS NULL`. `upload_sessions` gains `raw_folder_id` (no FK action: the folder is judged again on completion).

Existing files land at the raw root. Files attached to a task (`task_id` set) are shown there too, with a "Task file" note, so nothing disappears from view.

`task_id` grants a task-scoped person **nothing** in Tree B: a file of their own task stays invisible unless it, or a folder above it, is assigned to them.

Preflight, expected 0 because no code sets it: `SELECT count(*) FROM project_files WHERE deleted_at IS NOT NULL;`

### 7.3 `raw_assignments` (new): one table for files and folders

| Column | Rule |
|---|---|
| `id`, `workspace_id`, `project_id` | |
| `raw_folder_id` | null; FK `(workspace_id, project_id, raw_folder_id)` → `raw_folders`, cascade |
| `project_file_id` | null; FK `(workspace_id, project_id, project_file_id)` → `project_files`, cascade |
| `member_id` | FK `(workspace_id, member_id)` → `workspace_members`, cascade |
| `assigned_by_id`, `created_at` | |

- `CHECK (num_nonnulls(raw_folder_id, project_file_id) = 1)`.
- Partial uniques `(workspace_id, raw_folder_id, member_id)` and `(workspace_id, project_file_id, member_id)`.
- Index `(workspace_id, project_id, member_id)`.

**Why one table and not two.** Two tables (`raw_asset_assignments`, `raw_folder_assignments`) would double every query, matrix row and race, and "what is mine?" would always be a union. The typed nullable columns keep real foreign keys, as `share_links` already does.

**Several people** may share one folder. A single `assignee_id` column would not allow it and would mix ownership into the row version of the file.

### 7.4 `project_file_media` (new): previews

`project_file_id` primary key, `workspace_id`, `status CHECK IN ('pending','processing','ready','failed','unsupported')`, `poster_key`, `proxy_key`, `width`, `height`, `duration_ms`, `size_bytes`, `attempts`, `claimed_until`, `error`.

A separate worker queue at lower priority than `video-transcode` makes a poster and one 720p MP4 (H.264, streamable from the start) for videos, and a 640px image for pictures. Camera originals often do not play in a browser, so without this a raw video could be neither recognised in a list nor played on the canvas. The claim and lease follow `startProcessing`; the request is an outbox event, as `version.transcode_requested` is. Preview bytes are recorded and not charged (§16, Q5).

### 7.5 Planned videos (section 1)

No new column. A **planned video** is a `deliverables` row without a version, created together with its task by one command. `deliverables.current_version_id` is already nullable. Its first upload is an ordinary `new_version` session.

- `payableEditorFor` runs on an `intent === "new_version"` commit only when **both** hold: it is the first version ever (`max(version_number)` is 0 before the insert; **not** `current_version_id IS NULL`, which is also true after a version is soft-deleted), and `payable_editor_id IS NULL`. A choice a manager made before v1 with `PUT /deliverables/:deliverableId/payable-editor` is kept.
- So `payable_editor_id` stays null until the first version is committed, unless a manager sets it, and then follows the rule of D6 at that moment: the task's assignee if that person is an editor, else the uploader. So reassigning a planned video before work starts moves the earning with it. D6 says "at deliverable creation"; the amendment is in MASTER §9.
- A client cannot see a planned video: `clientDeliverableCondition` needs a client-visible version. The leak test pins it.

**New schema objects of P1-A, complete list:** tables `project_containers`, `raw_folders`, `raw_assignments`, `project_file_media`; `projects.{container_id, root_key}`; `project_files.{raw_folder_id, row_version, event_seq, deleted_by_id, purge_after, deletion_id, deleted_from_id}` and one unique; `upload_sessions.raw_folder_id`; the keys, checks and indexes above; and the unique key `(workspace_id, root_key, id)` that `projects` points at.

---

## 8. What an assignment means

Two rules, on purpose different:

| | Rule | Example |
|---|---|---|
| **Ownership** ("whose is it?") | the nearest level that has rows wins | folder `Day 1` is Asha's. `Day 1/Drone` is Ben's. Everything in `Drone` is Ben's; the rest is Asha's |
| **Access** (task-scoped people only) | everything from any assignment, added up | Asha can still open `Drone`: she has `Day 1` |

- An assignment on a file or folder **replaces** the inherited owners for that item and what is below it. Removing the last row there brings the inherited owners back.
- "Nobody, although the parent has an owner" cannot be said. Reassign, or take the parent's assignment away.
- Ownership is a label and a filter. It gives no right to approve, delete or grant, and no payout depends on it.
- **Inherited owners are shown as inherited** ("Asha, from Day 1"), so nobody hunts for the row.
- Moving an item keeps its own rows; inherited ownership follows the new parent. The move dialog says who gains access, when that changes.

---

## 9. Authz

New kinds `raw_folder` and `project_file`. One new action name: **`assign_raw`**.

| Action | Owner / PM | Editor, scriptwriter on the project | Task-scoped staff | Client, guest |
|---|---|---|---|---|
| `view` a folder or file, `download`, play | all | all in the project | only assigned items and everything below them | **never** (404) |
| `create_folder` | yes | yes | no | no |
| `upload` into a folder | yes | yes | no | no |
| `update` (rename, move) | all | what they created or uploaded | no | no |
| `delete` a file | all | what they uploaded | no | no |
| `delete` a folder | yes | no | no | no |
| `assign_raw` | yes | no | no | no |

- **Assigning gives no way into a project.** The person must already see it: on the project, or with a task in it. Otherwise 422 `ASSIGNEE_NOT_IN_PROJECT`; the dialog then offers a manager to add them to the project first, through today's route.
- **The one loosening.** Task-scoped staff cannot open project files today. With an assignment they can open exactly that item and what is below it. This is the client's requirement; it is question 3 of MASTER §10 because it widens access.
- **Losing the project** makes the rows inert at once: the condition below also asks for the project. They are not deleted, so giving access back restores the picture. Removing a member deletes them (cascade).
- `view_project_files` and its two routes stay exactly as they are.

### Audience rules

- **Names of ancestors are hidden.** A task-scoped person's tree starts at the assigned item. The path begins there; the real parent is not named, counted or linked.
- **Owners are shown as name and role.** Never an email, for anyone.
- Task-scoped staff see on an item only themselves and "+2 others", without names.
- **Clients and guests**: no route, count, search hit, notification, storage figure or error text shows that raw footage or an assignment exists. Raw file names often hold internal words ("DO NOT USE").
- Search and the canvas resolver use the same condition as the list: one function, `visibleRawCondition`.

### The condition, and its cost

`visibleRawCondition(ctx, projectId)` is SQL. For managers and project members it is empty. For task-scoped staff it is one recursive query that starts at their assigned folders and walks down, joined with their assigned files. It is bounded by 2,000 folders per project.

It is **not** loaded in `loadActor`: that query already joins assignments, grants and tasks, and a fourth join would multiply its rows. `PolicyRefs` gains `rawFolderIds` and `projectFileIds`, one added query, sent only when asked for. A page of videos costs what it costs today, which `query-count.test.ts` pins.

### Matrix rows

The table above for each role, with: task-scoped editor on an assigned folder (allow), on a grandchild (allow), on a sibling (404), on the parent (404), after losing the task (404); `assign_raw` by an editor (403); client and guest everywhere (404).

---

## 10. Lock order

The project row is the root lock of Tree B. `raw_folders → project_files → raw_assignments` stand after `project_member_assignments` and before `share_links` (MASTER §5).

| Route | Locks, in order |
|---|---|
| create, rename, move, delete or restore a folder | `projects` FOR NO KEY UPDATE → `raw_folders`, ascending id → for delete and restore, `project_files` |
| rename a file | `project_files` FOR UPDATE |
| move files | `projects` FOR SHARE → `project_files` FOR UPDATE, ascending id |
| delete a file | `projects` FOR SHARE → `project_files` FOR UPDATE |
| assign | `workspace_members` FOR SHARE, ascending id → `projects` FOR SHARE → `raw_folders`, then `project_files`, FOR NO KEY UPDATE, ascending id → insert or delete `raw_assignments`. Not FOR SHARE: two changes that swap the same people would both hold the item and wait for each other's rows |
| finish a `project_file` upload | `projects` FOR SHARE → the target `raw_folders` row FOR KEY SHARE, judged under the project lock, **before** `upload_sessions` → `upload_sessions` → insert |
| plan a video | `workspace_members` of the assignee, as `assign` does today → `projects` FOR SHARE → insert the task → insert the deliverable |
| purge (Phase 3) | `projects` FOR SHARE → `raw_folders` FOR UPDATE, ascending id → `project_files` FOR UPDATE, ascending id; **then** `DELETE` the files, then the folders from the deepest up. One deletion per transaction |

`FOR SHARE` and `FOR NO KEY UPDATE` exclude each other, so a file cannot arrive in a folder while that folder is being deleted. Upload initiate keeps its `workspaces` lock and does not touch these tables.

Uploads into one project already share the project lock today; a folder operation waits for a commit, not for a transfer.

### Race tests

| Race | Must hold |
|---|---|
| move folder × move folder, into each other | one 200, one 422; no loop |
| move × delete of the target folder | 409 or 404 as in §4; no live item under a deleted folder |
| create folder × delete parent | the same |
| **upload finishes × its folder is deleted** | the file exists: in the folder if it won, else at the raw root with `relocated: true`. An uploaded file is never lost |
| move file × delete folder | the file moved out in time and lives, or it is deleted with the folder |
| assign × remove the member | no row for a person who is gone |
| assign × delete the item | 404, or the row goes with the item |
| assign twice at once | one row, both 200 |
| lose the project × open an assigned file | 404 from the moment the removal commits |
| first upload × reassign the planned video | the earning goes to whoever was assigned when the version was committed |

---

## 11. API contracts

Under `/api/v1/workspace/projects/:projectId`.

| Method, path | Authorize | Notes and errors |
|---|---|---|
| `GET /raw?folderId=&owner=&kind=&sort=&search=&cursor=` **new** | `view_studio`, then project `view`; rows by `visibleRawCondition` | folders first (at most 500), then files paged |
| `POST /raw/folders` **new** | `create_folder` | `RAW_FOLDER_NAME_TAKEN` 409, `RAW_FOLDER_DEPTH_LIMIT` 422, `RAW_FOLDER_LIMIT` 409 |
| `PATCH /raw/folders/:folderId`, `POST …/move`, `DELETE` **new** | `update`, `delete` | `RAW_MOVE_INVALID` 422 |
| `PATCH /raw/files/:fileId`, `DELETE` **new** | `update`, `delete` | |
| `POST /raw/files/move` **new** | `update` on each | at most 100 ids; all or nothing |
| `GET /raw/files/:fileId/download`, `GET …/playback` **new** | `view` | signed URL after authorization; original, or the 720p preview |
| `PUT /raw/assignments` **new** | `assign_raw` | `{ targets: { kind: "folder" \| "file"; id }[], add: memberId[], remove: memberId[] }`, at most 100 targets; `ASSIGNEE_NOT_IN_PROJECT` 422 |
| `GET /raw/assignees?q=` **new** | `assign_raw` | people who may view the project: id, name, role |
| `GET /edited?status=&assigneeId=&group=&sort=&cursor=` **new** | `view_studio`, then project `view`; `visibleDeliverableCondition` | section 1 |
| `POST /videos/plan` **new** | `create_task`; `assign` when an assignee is named | `{ name, description?, assigneeId?, dueAt?, group? }`, idempotency key |
| `POST /uploads` | unchanged | `project_file` intent gains optional `rawFolderId` |

```ts
// GET /raw
{ path: { id: string; name: string }[],
  folders: { id; name; counts: { folders; files }; owners: Owner[]; ownersFrom: { id; name } | null; rowVersion; _perm }[],
  files: { id; name; kind; mimeType; sizeBytes; createdAt; isTaskFile;
           media: { status; posterUrl: string | null; durationMs: number | null };
           owners: Owner[]; ownersFrom: { id; name } | null; rowVersion; _perm }[],
  nextCursor }
type Owner = { memberId: string; name: string; role: string };   // task-scoped callers: only themselves, plus othersCount

// GET /edited
{ items: { deliverableId; name; description: string | null; group: string | null;
           posterUrl: string | null; durationMs: number | null; versionNumber: number | null;
           status: { source: "task" | "review"; key: string; label: string };
           editor: { name: string } | null; client: { name: string } | null; dueAt; taskId; _perm }[],
  nextCursor }
```

**Task-scoped callers**
- `owner` may only be omitted or `me`. Any other value, `none` included, is **403**, so the filter cannot be used to probe who is in the project or what they own.
- `ownersFrom` follows the hidden-ancestor rule: it is `null` when the folder that gives the ownership lies outside the caller's visible subtree.
- Omitting `folderId` returns their **topmost visible assigned items**, not the rows with `raw_folder_id IS NULL`. A hidden, parent or sibling `folderId` is **404**.

- `owner=me`, a member id, or `none`. The filter works on **effective** owners and returns the topmost matching items, so a folder that is yours shows once and not as 300 files.
- Effective owners of a page come from one recursive query over the folders of the project. Reading `/raw` costs the same number of queries for 1 and 50 rows.
- **Status in section 1** is the task's status when the video has a task (`Backlog`, `In Progress`, `In Review`, `Approved`, with the workspace's own labels), else the review status in the same words. The description is the start of the task's description; a video without a task shows its title only.
- `/edited` is a new route because `GET …/videos` is the contract of #67.
- An editor's default filter in section 2 is "Assigned to me" when they have anything assigned, else "All". The choice lives in the URL.

### Errors and fixed web copy

| Code | Copy |
|---|---|
| `RAW_FOLDER_NAME_TAKEN` | A folder with this name is already here. |
| `RAW_FOLDER_DEPTH_LIMIT` | Folders can go eight levels deep. |
| `RAW_FOLDER_LIMIT` | This project has the most folders it can have. |
| `RAW_MOVE_INVALID` | A folder cannot move into itself. |
| `ASSIGNEE_NOT_IN_PROJECT` | Add this person to the project first. |

---

## 12. Events, audit, notifications

- Audit: `raw_folder.created`, `.renamed`, `.moved`, `.deleted`, `.restored`; `project_file.renamed`, `.moved`, `.deleted`, `.restored`; `raw.assigned`, `raw.unassigned` (member id, target id); `deliverable.planned`.
- Outbox: `project_file.preview_requested` in P1-A. `raw.assigned` (ids only) in P2-A together with the Inbox kind `raw_assigned`, grouped per project over 10 minutes. Before the Inbox exists, writing an event with no reader helps nobody.
- An assignment notifies the person assigned, never the client, never the person who did it.

---

# Both trees

## 13. Web (P1-B)

Look: DESIGN_SYSTEM §12. Flat rows and grids, hairlines, no boxes.

### Routes

| Path | Shows |
|---|---|
| `/projects` | **clients** (level 1), List or Grid. **My projects** (`?view=mine`): a flat list from `GET /projects` of #67; it is the page a person gets when their tree is empty and they cannot create |
| `/projects/clients/[clientId]` (`none` for the client-less root) | what is directly under the client |
| `/projects/folders/[containerId]` | what is in a container |
| `/projects/[projectId]` | the Production Project: `Normal`, later `Canvas` (`?tab=canvas`) |
| `/projects/[projectId]/videos/[versionId]` | unchanged: the review page |
| `/tasks?project=` | the board and list that leave the project page |

A static segment wins over `[projectId]`, and ids are UUIDs, so old links keep working.

### Navigation

- **A task-scoped person** has no left tree and no folder breadcrumb. They move between `/tasks` and **My projects**; the breadcrumb of a project is its name alone.
- **Left tree**, 240px, collapsible: Clients → containers → Production Projects, loaded one level at a time, opened down to the current place. A drawer below 1024px. Arrow keys follow the tree pattern (`role="tree"`).
- **Breadcrumb** in the top bar: Clients / Acme / Spring launch / Reels / Teaser. The middle folds into a menu when it is long.
- **Grid and List** toggle on every level, kept in the URL; the saved preference per person comes with P3-A2.
- Move by drag in the tree or list, and by "Move to…" for the keyboard. The picker shows only valid targets.
- One primary action per page: New client; inside a client or folder, New project, with New folder beside it as secondary. In a Production Project: `Upload` for section 2 stays inside the section; the page's primary is `New video`.

### Production Project, `Normal`

Header: title, status, client, due date, people, then text buttons **Members** and **Shares** that open a right-side panel (the existing components move in), and **Tasks**, a link to `/tasks?project=`. The four old tabs are gone.

One scrolling page, sections separated by space and one hairline:

1. **Edited.** Preview first, then title, one line of description, status, editor, client. A click opens the review page; a planned video without a version opens its task.
2. **Raw videos and assets.** Its own breadcrumb and Grid or List, owners as small initials with a name on hover, filter by owner. Files and whole folders from disk can be dropped anywhere in the section.
3. **Script.** The project's script, inline, with the editor and live sync of #77, loaded when it scrolls near. One script by default and a picker if there are several (MASTER §10, question 7). P1-A adds the filter `?projectId=` to `GET /scripts`; statuses, blocks and approvals come in Phase 4.

### Dropping a folder from disk

The web walks the directory, creates raw folders top-down (a folder of the same name in the same parent is reused), then uploads three files at a time into their folders. Limits for one drop: 8 levels, 500 folders, 2,000 files. Deeper levels are joined into the last one as "A / B" and listed in the tray. The tray sits in the app shell and survives navigation. A drop is refused with its reason before anything is created if the person may not create folders and upload. The upload contract does not change.

### States

| State | What shows |
|---|---|
| No clients yet | "No clients yet." and New client, for managers |
| Editor without projects | "No projects yet. Ask a manager to add you." and Request access |
| Empty container | "Nothing here yet." with New project and New folder, for managers |
| Raw preview being made, failed, not possible | film icon and "Making a preview", "No preview" |
| Task-scoped editor | no tree; **My projects** and `/tasks`; in a project, section 1 with their videos, section 2 only if something is assigned to them, no Members or Shares |
| Read-only workspace | controls stay, `aria-disabled`, with the reason |
| Workspace of a deleted or hidden node | the same 404 page |

---

## 14. Test plan

Failing first; exact status codes.

**Oracle**
- Tree A: for owner, PM, editor on a project, task-scoped editor, scriptwriter and client, the set of nodes reached by walking every page equals `ancestors(projects that give a place in the tree)` computed in the test from raw rows (assigned projects for staff, client-visible work for clients, nothing for a purely task-scoped person), plus empty containers for managers. Random trees, 5 levels, 200 nodes.
- Counts at every node equal the size of that set below it.
- Tree B: what `/raw` reaches equals the per-item answer of `authorize(view)`, for each role. Effective owners equal a plain in-memory walk.
- `/edited` equals the deliverables of `visibleDeliverableCondition`; the union of pages has no gap or repeat.

**Leak** (fixture: a second client, hidden siblings, an empty container, client-less projects, raw folders named with a marker string, assignments to three people)
- Client: `/portal`, `/portal/hierarchy`, share view, search, comments and errors contain no hidden container name, no count above what they open, no marker, no assignment, no email.
- Task-scoped editor: no container name in any hierarchy, workspace, project, task or search response; `path` is empty; no name of the parent of an assigned folder, no sibling, no other assignee's name.
- No hierarchy, workspace, assignee or raw response has an `email` or `contactEmail` key, for any role.
- A planned video is absent from every client and guest response, including counts.

**Behaviour**
- Database alone: inserting a cycle, a wrong depth, a cross-client parent, a project in another client's container, an assignment across projects each fail on the constraint.
- Moving a subtree of 100 containers is one `UPDATE`; a two-statement version fails.
- `PATCH` with a new client clears the placement, reconciles seats and removes grants as today.
- Golden test: every frozen contract listed in **MASTER §2** (#67, #71, #72, #73, #75, #76, #77, A7a uploads), each response and cursor byte-identical to `main` on the old fixture, and cursors made before the change still work. The only differences allowed are the two of §15.
- Ownership table of §8, case by case, with add, override, remove, move.
- First version of a planned video sets the payee; a planned video never enters the queue, the portal or the ledger before that.
- Preview job: claimed once, retried after a lease ends, `unsupported` for a document, never touches another workspace's key.
- Read-only workspace: every write 403 `read_only`; downloads as today.
- Constant query counts (1 and 50 rows, above zero): clients, nodes, workspace, raw, edited. `analyzeTestDatabase()` after bulk seeds.
- Route inventory, tenant fuzz, matrix, migration from scratch, `drizzle-kit check`.

**Races:** §4 and §10, each forcing both orderings.

**Mutation checks** (scratch copy; each must turn a test red)
1. Return containers without the upward visibility query.
2. Count all projects below a node instead of the visible ones.
3. Drop the root lock in `move`, then in `delete`.
4. Drop the client-visible-version condition in the portal tree.
5. Let the nearest-level rule also cut access; then let access also decide ownership.
6. Drop the project condition from `visibleRawCondition` (a person who lost the project still sees files).
7. Return the parent's name in the path of a task-scoped person.
8. Skip the project lock when an upload completes.
9. Add `email` to an owner.
10. Allow `assign_raw` for someone outside the project.
11. Start the upward query from `visibleProjectIds`, so that task projects reveal their folders.

**Web**
- Tree: keyboard, lazy levels, opens to the current node; drawer below 1024px; a move that fails puts the row back and says why.
- Normal: three sections, one primary, no `Card` around a section (checked by the lint rule of DESIGN_SYSTEM §12); the script mounts on scroll.
- Folder drop: 3 levels, one duplicate name, one forbidden type, one failure and retry.

**Manual checklist (needs a browser)**
1. 1440×900, 1280×800, 1024 and 390px: clients, a container, a Production Project.
2. Build Client → Project → Sub-project → Production Project; move the sub-project; use the browser's back button.
3. Drop a real folder with nested footage; watch previews appear.
4. Assign a folder to one editor and a subfolder to another; sign in as each.
5. Sign in as a client with one shared video three levels down.
6. Keyboard only: tree, move, assign.

---

## 15. Contracts touched

| Contract | Change |
|---|---|
| #67 projects, deliverables, tasks, access requests, `folderCounts` | **none** to responses, order or cursors. `POST /projects` accepts an optional `containerId`: a container of the project's client; null or left out files it directly under the client. The web stops using the flat project list as its landing page; the route stays and serves **My projects** |
| #71 members, project files, share links, portal, comments | none to paging. `GET …/projects/:projectId/members` returns `email` only to callers with `view_team` (HUB-PLAN Q6, moved here). `GET …/files` stays flat; its rows gain nothing |
| #72 review queue, `NamedSortKey` | the optional `kind?: "timestamp" \| "text"` (`packages/db/src/pagination.ts`); left out, it is a timestamp, so queue cursors are unchanged |
| #73 candidates, decisions, 0021 checks | none |
| #75, #76, #77 | none. The script section uses `/yjs` as it is. `GET /scripts` accepts an optional `projectId`; without it the list is as before |
| Uploads (A7a) | the `project_file` intent accepts an optional `rawFolderId`; null or left out is the raw root. `relocated: true` appears in the result of a project file only when its folder was deleted during the upload. A planned video is a `new_version` target like any other |
| Share links | `folder` scope keeps working on `folder_name`, that is, on groups of deliverables. **No share scope ever covers a container or a raw folder** |
| The Tasks list after an upload (P3-A2) | **named change**: completing a `new_deliverable` upload without a task adds one task, so task lists, lanes and counts gain that row. The upload result (A7a) is unchanged |
| The board (P3-A2) | **named changes**: a lane is ordered by place and then id (ties were by last change); `GET /tasks/kanban` adds `nextCursor` per lane and `deliverables` per card; a new place in the same lane leaves `updatedAt` alone, so the Tasks list keeps its order |

## 16. Decisions taken here

| # | Question | Decision |
|---|---|---|
| Q1 | Can a container move to another client? | No. Work changes client one Production Project at a time, through the route that reconciles seats and grants |
| Q2 | Can a container hold a video, file, task, script or chat? | No, and the schema cannot express it |
| Q3 | Due dates or statuses on containers? | No. They would be a second truth beside the projects |
| Q4 | Is assignment of raw footage a task? | No. Tasks carry the work and the payout; an assignment says which source material belongs to whom |
| Q5 | Do previews count toward the client's storage? | No. They are recorded, and shown in the preview column of the one storage number (B7d, in C0), so this can change without a migration |
| Q6 | Can one raw file be in two folders? | No. The canvas references it by id where it is needed |

Product forks (depth limits, own table, what an assignment opens, clients and raw footage, previews, scripts per project) were **decided on 22 Dec 2026** and are recorded in MASTER §10.

## 17. Risks

- **The recursive reads** are the new cost. Limits keep them small; P1-A shows `EXPLAIN` for a client with 500 containers and a project with 2,000 folders.
- **Preview jobs** add encoding work per raw file. Own queue, one at a time, after reviews. If the machine falls behind, posters arrive late and nothing else suffers.
- **P1-A is large.** It lands as ordered commits (schema, Tree A, Tree B, planned videos, previews), each green, so a review can stop at any of them.
- The root lock makes two managers wait for each other under one client, for the length of one short transaction.

## 18. Deferred items

| Item | Goes to |
|---|---|
| Recently deleted, restore and purge screens | P3 |
| `raw.assigned` notification | P2-A |
| Restricted folders (hide a container from some staff) | after launch (CLIENT-SCOPE M2) |
| Turn a group into a Production Project | after launch; needs its own plan for review history |
| Move a deliverable to another project | the same |
| Linking raw folders to one planned video | after launch, if owners and the canvas are not enough |
| Client upload into the raw tree ("request files" link) | after launch (decision 4 of MASTER §10: no client upload at launch) |
| Import maps Frame.io folders into Tree B or containers | the import lane |
