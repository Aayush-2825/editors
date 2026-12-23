# Hub plan: Project Hub, Kanban, project header (B5)

## Reconciliation addendum (21 Dec 2026)

`MASTER-EXECUTION-PLAN.md` now decides order, branches, migration numbers and the lock order; `FOLDERS-V2-AND-HIERARCHY-PLAN.md` decides both trees; `CANVAS-MODE-PLAN.md` the canvas. **Where the text below disagrees with them, they win.** This plan described a hub with a section panel over flat projects. That hub is not built.

| Below | Now |
|---|---|
| §7.1 project panel, section routes, "No tabs anywhere in the Hub" | clients and folder pages, a tree at the left, and a project page with `Normal` and `Canvas` (FOLDERS-V2-AND-HIERARCHY-PLAN §13) |
| §5.1 `GET …/projects/:projectId/hub` and its `sections` | `GET …/projects/:projectId/workspace` with `tabs` and `sections` |
| §5.2 sort and search added to `GET …/videos` | on the new `GET …/projects/:projectId/edited`; the videos route stays as #67 shipped it. The text sort key is built as described here, in P1-A |
| Tasks, Shares, Members as hub sections | Tasks: the page `/tasks`; Shares and Members: side panels from the project header |
| §2.1 preference scopes | the list in MASTER, P3-A2 |
| §2.4 and `FOLDERS-V2-PLAN.md`, a file that never landed | `FOLDERS-V2-AND-HIERARCHY-PLAN.md`; the deliverables' `folderName` stays a flat group |
| §7.3 limits of a folder drop (6 levels) | 8 levels; files go into the raw tree |
| §9 PR split | P1 (HUB1, HUB2a, HUB2c); P3-A2 server and P3-B2 web (HUB2b, HUB3, K1, K2) |

**Still valid:** Kanban contracts and races (§4, §5.3), soft delete, restore and purge (§2.2) with "B7d before HUB3a" (B7d is in C0 now), task comments, §2.3a position keys, the rules for bulk actions, and the leak and mutation tests of §8. Soft delete now also covers projects and folders.

---

Planning only. Base: `origin/main` at `a76eb1cd7d2711a23c0a327cfedd5b907eab15be`. The plan PR is `docs/plan-pack-1`.

The Hub ships as separate PRs, each built from the latest `origin/main` (§9):

1. **HUB1**: project shell, left navigation panel, section routes, project header.
2. **HUB2a**, **HUB2b**, **HUB2c**: sort and search on the server; Grid and List with saved preferences and the selection bar; batch upload.
3. **K1a**, **K1b**: Kanban API; Kanban screen.
4. **HUB3a**, **HUB3b**: soft delete and restore; the Recently deleted screen.
5. **K2**: task attachments and team-only task comments.

Scope source: `.planning/CLIENT-SCOPE.md` §2 M1 and M2 (it arrives in its own docs PR; it is not on `main` at the base SHA). Nested folders belong to `.planning/FOLDERS-V2-AND-HIERARCHY-PLAN.md`. That file is on no remote branch at the time of writing, so this plan names only what it needs from it (§2.4) and does not design it.

Everything in the audits below comes from reading the code at the base SHA. Nothing was run.

---

## 1. Current state

### What exists

| File | What it does | Verdict |
|---|---|---|
| `apps/web/src/components/projects/project-workspace-client.tsx` (723 lines) | The whole project page: four tabs (`kanban`, `list`, `videos`, `shares`), filters, CSV link, create task dialog, task inspector, members dialog, optimistic drag | split; the tabs go |
| `apps/web/src/components/video/project-videos-panel.tsx` (1043) | Flat folder strip by `folderName`, Archived filter, folder create, delete, download and share, move, archive, delete, sequential multi-file upload, duplicate dialog, rows | split into Assets parts; behaviour kept |
| `apps/web/src/components/video/project-shares-panel.tsx` (467) | Link list, create dialog, revoke | becomes the Shares section; the registry is B6 |
| `apps/web/src/components/projects/access-requests-panel.tsx` (86) | Every pending access request of the workspace, mounted on the projects directory | stays there; a project slice appears in Members |
| `apps/web/src/components/projects/project-members-dialog.tsx` (172) | Members with client grant and project assignment toggles | becomes the Members section |
| `apps/web/src/components/projects/task-views.tsx` (294), `task-inspector-panel.tsx` (252), `task-move-errors.ts` | Board with HTML5 drag, list, inspector, fixed copy for refused moves | board replaced in K1b; list and inspector kept |
| `apps/web/src/lib/nav-registry.ts` | Single source for the app rail, filtered by role, flag and `_perm` | the pattern for the project panel |
| `apps/web/src/components/shell/context-panel.tsx`, `use-persisted-flag.ts` | Right panel slot; booleans in `localStorage` | reused; preferences move to the server (§2.1) |
| `apps/web/src/lib/use-cursor-list.ts` | Cursor lists with Load more | reused |
| `apps/api/src/routes/videos.ts:315` | `GET …/projects/:projectId/videos`: cursor page, `folderName`, `unfiled`, `archived`, `folderCounts` (#67) | contract kept, gains optional parameters |
| `apps/api/src/routes/project-folders.ts` (531) | Folders, asset rename and move, project members, assignments, client grants | folder routes belong to Folders v2 |
| `apps/api/src/routes/project-files.ts` (106) | List and download raw, reference, music and doc files | kept; **no delete route** |
| `apps/api/src/routes/tasks.ts` (616), `commands/tasks.ts` (196), `lib/order-keys.ts` | Task list (#67), kanban, create, patch, `move`, delete; `transition` command; fractional keys | extended (§5) |
| `packages/domain/src/machines/task.ts` | Task machine on system categories, `assertSameCategoryMove`, recompute | unchanged |
| `apps/api/src/commands/deliverables.ts` (208) | Archive and unarchive under the §6.6 locks; **hard** delete | delete changes in HUB3a |

### What is missing or wrong

1. **Deletes are permanent.** The scope document says Recently deleted has data and no UI. The columns exist (`deliverables.deleted_at`, `versions.deleted_at`, `project_files.deleted_at`) and reads filter on them, but no command ever sets them. `deleteDeliverable` and `deleteVersion` run SQL `DELETE`, and the route then removes the stored objects (`videos.ts`, `deleteStoredFiles`). There is nothing to restore today. HUB3a is a server change, not a screen.
2. **The page loads everything at once**: workspace, project, board and 50 tasks before any tab is open.
3. **Every drop goes to the top.** The board sends `position: 0` for each move (`project-workspace-client.tsx:325`), so a card cannot be placed between two others.
4. **A reorder rewrites `updated_at`** (`commands/tasks.ts`, the same-status branch). The task list (#67) sorts by `updated_at`, so reordering the board shuffles the list.
5. **Unlocked reads** in `tasks.transition` and the same-status `PATCH /tasks/:id` (ROADMAP, B5).
6. **Kanban is not paged.** `limitPerColumn` caps a lane and `hasMore` says so, but there is no way to ask for the rest.
7. **Board order is not a total order**: `position`, then `updated_at`. Two equal keys swap when one of them is edited.
8. Lists sort one way and cannot be searched. `keyset()` takes a `timestamptz` column, or with #72 a named `timestamptz` expression; the cursor payload allows only a timestamp. Sorting by name needs a text key.
9. Uploads run one after another with one progress bar, and only from the panel's own drop area.
10. View choices do not follow the person: booleans in `localStorage`, nothing per section.
11. **Every staff role sees every member's email**, client contacts included: `GET …/projects/:id/members` selects `users.email` and is open to all staff (`view_members`), and the dialog prints it.
12. `GET …/folders` accepts a repeated name by answering the existing folder with 200. Folders v2 decides that.

### Component map

| Today | Becomes | PR |
|---|---|---|
| `project-workspace-client.tsx`: header, RequestAccessState | `ProjectShell` in `app/projects/[projectId]/layout.tsx`, with `ProjectHeader` and `ProjectNav` | HUB1 |
| its `kanban` tab and drag code | Tasks section, Board lens (`task-board.tsx`) | K1b |
| its `list` tab | Tasks section, List lens | HUB1 moves it unchanged |
| its filters, CSV link, create dialog | Tasks toolbar | HUB1 |
| `TaskInspectorPanel` | context-panel slot of the Tasks section | HUB1; attachments and comments in K2 |
| `project-videos-panel.tsx`: folder strip | folder tree under Assets in the panel, plus breadcrumbs | Folders v2, mounted in HUB1 |
| its rows, stack, badges | `asset-list.tsx`, `asset-grid.tsx` over one `useAssets` hook | HUB2b |
| its per-row buttons | one row menu and the selection bar, from the same action list | HUB2b |
| its upload form, `DuplicateDialog` | `UploadDropzone` over the section and a shell-level `UploadTray` | HUB2c |
| its folder share dialog, `review/share-dialog.tsx`, the create dialog of `project-shares-panel.tsx` | one `ShareDialog` | B6 |
| `project-shares-panel.tsx` list | Shares section | HUB1 moves it; B6 rebuilds it |
| `access-requests-panel.tsx` | unchanged on the projects directory; `projectId` slice on top of Members | HUB1 |
| `project-members-dialog.tsx` | Members section (page, not dialog) | HUB1 |
| nothing | Scripts, Storyboards, Chat | their own plans; hidden until then |
| nothing | Recently deleted | HUB3b |

---

## 2. Schema

Four small migrations from `drizzle-kit generate`, one per PR, each taking the next free number (0021 is taken by #73).

### 2.1 `user_view_preferences` (HUB2b)

| Column | Rule |
|---|---|
| `workspace_id`, `user_id` | FKs, cascade; part of the key |
| `scope` | `CHECK` in `hub_assets`, `hub_tasks`, `hub_storyboards`, `hub_scripts`, `hub_shares`, `hub_nav` |
| `prefs` jsonb | `CHECK` object and `pg_column_size <= 4096`; its shape is a strict Zod schema per scope |
| `updated_at` | |

Primary key `(workspace_id, user_id, scope)`. It holds choices only (`lens`, `sort`, `cardSize`, `showDetails`, `collapsed`), never ids of projects or folders, so it cannot leak a name to someone who lost access.

### 2.2 Soft delete (HUB3a)

| Table | New |
|---|---|
| `deliverables`, `versions`, `project_files` | `deleted_by_id` (FK users, set null); `purge_after timestamptz`; `CHECK ((deleted_at IS NULL) = (purge_after IS NULL))` |
| `deliverables`, `versions`, `project_files` | partial index `(workspace_id, purge_after) WHERE deleted_at IS NOT NULL` |

Preflight (expected 0, because nothing sets the column; a non-zero count stops the work):

```sql
SELECT 'deliverables' AS t, count(*) FROM deliverables WHERE deleted_at IS NOT NULL
UNION ALL SELECT 'versions', count(*) FROM versions WHERE deleted_at IS NOT NULL
UNION ALL SELECT 'project_files', count(*) FROM project_files WHERE deleted_at IS NOT NULL;
```

### 2.3 Lists (HUB2a, K1a)

Indexes only, added if `EXPLAIN` on seeded data needs them: `deliverables (workspace_id, project_id, (left(lower(name), 200)) COLLATE "C", id)` (the HUB2a key, §5.2); `tasks (workspace_id, status_id, position, id)`.

### 2.3a Position column type

`tasks.position` is `text COLLATE "C"` (the `orderKey` type in `tables.ts`, migration 0011): a fractional-indexing key, default `'a0'`, compared by byte. It is **never a number**. Requests carry neighbour ids, not positions (`{ beforeId, afterId }`, §5.3); the server computes the key. The web's `position: 0` (`project-workspace-client.tsx:325`) and the old `/move` body field disappear with K1b. `storyboard_frames.position` and any later ordered list use the same type, and cursor keys over it are text keys (§5.2).

### 2.4 Needed from Folders v2

- A stable folder id, an ordered child list, a breadcrumb path, and a counts response keyed by folder id.
- Where `folders` sits in the lock order. This plan adds no folder lock.
- The videos list's folder filter and `folderCounts`. Folders v2 changes both on purpose; HUB2a does not, so the two merge in either order if HUB2a only adds parameters.

### 2.5 Task comments (K2)

`comments` gains a task subject through **CMT1**, a small PR of its own (nullable `version_id`, `task_id`, the subject `CHECK`; defined in `STORYBOARDS-PLAN.md` §2.3), so K2 does not wait for Scripts v2. Attachments need no table: `project_files.task_id` exists.

**New schema objects, complete list:** table `user_view_preferences`; columns `deleted_by_id` and `purge_after` on three tables; three consistency `CHECK`s; three partial indexes; up to two list indexes; (column `comments.task_id` and its FK arrive in CMT1).

---

## 3. Authz

### New actions

| Action | Resource | Who |
|---|---|---|
| `restore` | deliverable, version | owner, PM; the person who deleted it, while they can still see the project |
| `delete_project_file` | project | owner, PM; the uploader of that file (checked in the command) |
| `save_view_preferences` | workspace | any member or client; on the read-only allowlist |

`view_deleted` is not an action: the Recently deleted list is the rows on which the caller may `restore`.

### Existing actions

| Action | Owner / PM | Editor | Scriptwriter | Client | Guest |
|---|---|---|---|---|---|
| project `view` (the Hub) | yes | on the project, or a task in it | same | no: the portal | no |
| `update` task (move, reorder) | yes | tasks they see | tasks they see | no | no |
| task to approved, delivered, archived | machine: PM, owner, system | no | no | no | no |
| `view_members` | yes | yes | yes | no | no |
| `view_share_links` (Shares in the panel) | yes | no | no | no | no |
| `manage_access` (Members controls) | yes | no | no | no | no |

### Audience rules

- **The Hub is staff only.** Clients and guests never load a Hub route; a client on `/projects/…` is sent to the portal, as today. No Hub response is projected for them, so no new external projection exists.
- **Deleted content is invisible to clients and guests at once**: portal, share view, playlists and search already filter `deleted_at IS NULL`. After HUB3a they filter rows that exist, so the leak tests in §8 become necessary.
- **Task-scoped staff** (a task, no assignment) see Tasks and the deliverables under their tasks. Folder names, counts, files, shares and Recently deleted name nothing else. The panel shows them only Assets and Tasks.
- **Emails.** `…/members` returns `email` only to callers with `view_team` (owner, PM). Others get name and role. This changes a field other staff receive today (Q6).
- **Task comments are team only.** There is no audience control, and the column is forced to `internal` by a `CHECK`.
- **The panel is not security.** The server decides which sections exist (§5.1), and every route still authorizes.

### Matrix rows

`restore` for owner, PM, the deleter, another editor (403), task-scoped editor outside the task (404), client and guest (404); `delete_project_file`; `save_view_preferences`; `view` on a deleted deliverable and version (404 for every role, through the version, comment and request refs). Regenerate; never hand-edit. New routes are tenant class and get tenant-fuzz entries.

---

## 4. Lock order

ARCHITECTURE §6.6 stays as it is. No new position. Files and preferences are locked alone.

| Route | Locks, in order |
|---|---|
| `POST …/tasks/:id/transition` | the task's `deliverables` are not touched; `tasks` row FOR UPDATE, then re-read status and judge |
| `POST …/tasks/:id/reorder` | `tasks` row FOR UPDATE, then the neighbours are read without a lock. Equal keys are allowed and broken by id |
| `PATCH …/tasks/:id` | `tasks` FOR UPDATE, re-read, then write (closes the unlocked read) |
| delete deliverable or version (soft) | unchanged: `deliverables` → open `review_requests` → `versions` → `tasks` |
| restore | the same four |
| purge job | the same four, one deliverable per transaction. B6 puts `share_links` before `deliverables` in §6.6, so purge also locks that deliverable's links first (B6-PLAN §4) |
| delete or restore a project file | `project_files` row |
| preferences, every GET | none |

### Race tests

| Race | Must hold |
|---|---|
| two people move one card | one 200, one 409 `STALE_RESOURCE`; one audit row |
| move × the system recompute after a decision | the loser sees the winner's category; never a manual move out of a state the review flow just set |
| two reorders into one gap | both 200; both keys lie between the neighbours; the order is the same on every read |
| restore × purge | restored row keeps its files, or restore answers 404; never a live row without objects |
| delete × request review | the request exists and delete is refused (`state`), or the row is deleted and the request answers 404 |
| delete × transcode finishing | a deleted version never becomes `current_version_id` |

---

## 5. API contracts

| Method, path | Authorize | Errors beyond the usual |
|---|---|---|
| `GET /api/v1/workspace/projects/:projectId/hub` **new** | project `view` | 404 |
| `GET …/projects/:projectId/videos` (+ `sort`, `search`, `status`) | unchanged | `INVALID_CURSOR` 400 |
| `GET …/tasks/kanban` (reworked) | `view_studio`, project `view` | |
| `GET …/tasks/kanban/columns/:statusId` **new** | same | 404 |
| `POST …/tasks/:taskId/transition` **new** (F9) | `update` | `SYSTEM_TRANSITION`, `INVALID_TRANSITION`, `STALE_RESOURCE` 409 |
| `POST …/tasks/:taskId/reorder` **new** (F9) | `update` | `NEIGHBOUR_MOVED` 409 |
| `POST …/tasks/:taskId/move` | removed in K1b, when its last caller goes | |
| `GET …/projects/:projectId/deleted` **new** | project `view`, rows by `restore` | |
| `POST …/videos/assets/:id/restore`, `…/versions/:id/restore`, `…/files/:id/restore` **new** | `restore`; files as `delete_project_file` | `RESTORE_CONFLICT` 409 |
| `DELETE …/projects/:projectId/files/:fileId` **new** | `delete_project_file` | |
| `GET`, `PUT …/me/view-preferences/:scope` **new** | `save_view_preferences` | 422 unknown key |
| `GET`, `POST …/tasks/:taskId/comments` **new** (K2) | task `view`, `comment_internal` | |
| `GET …/project-access-requests?projectId=` | as today, one optional filter | |

### 5.1 Hub header and sections

```ts
{
  project: { id, name, status, dueAt, client: { id, name } | null, _perm },
  people: { name: string; role: string }[],          // at most 5, then peopleCount
  peopleCount: number,
  sections: ("assets" | "tasks" | "scripts" | "storyboards" | "chat" | "shares" | "members" | "deleted")[],
  counts: { tasksOpen: number; reviewsOpen: number }, // only what the caller may list
}
```

`sections` comes from the caller's permissions and from feature flags, so a section appears when its page works (no dead links). It is a list of at most eight fixed names: no extra query per section.

### 5.2 Sort, search, filter (Assets)

- `sort`: `created_desc` (default, today's order), `created_asc`, `updated_desc`, `name_asc`, `name_desc`. `search`: 1 to 120 characters on the deliverable name. `status`: the review statuses of #72.
- **#67 and #71 stay byte-identical.** Without the new parameters the query, order, response and cursors are today's: filters that are unset are left out of the cursor scope (`packages/db/src/pagination.ts`, `scopeOf`), so old cursors stay valid.
- `folderCounts` still ignores `search`, `status` and `sort`, as its type comment promises.
- **Text keys.** `NamedSortKey` (#72) gains `kind: "timestamp" | "text"`. A text key has its own cursor payload branch (`t`, at most 200 characters, no NUL). **The key is truncated deterministically inside the expression, not only in the cursor:** the sort key is `(left(lower(deliverables.name), 200)) COLLATE "C"`, then `id`. Order, comparison and cursor value use that one expression, so the keyset stays exact and the cursor is bounded. The index uses the same expression: `(workspace_id, project_id, (left(lower(name), 200)) COLLATE "C", id)`. Names that share their first 200 characters tie on the key and are ordered by `id`; the PR reports how many such names exist (expected 0). The cursor value is bound with `COLLATE "C"` on both sides of every comparison, as `tasks.position` already is. The existing payload is unchanged. This is the only touch on the shared helper; its existing tests must pass unmodified.
- Grid and List read the same endpoint.

### 5.3 Kanban

- `GET …/tasks/kanban` keeps `statuses` and `columns[].{tasks,totalCount,hasMore}`, and adds `nextCursor` per column. `GET …/columns/:statusId?cursor=` returns the next page of one lane with the same filters.
- Order is `(position, id)`, through the text key of §5.2.
- Each card gains `deliverables: { count, latest: { versionNumber, posterUrl, reviewStatus, isClientVisible } | null }`, loaded in two queries for the page, from what the caller may view.

```ts
// transition
{ toStatusId: string; expectedRowVersion: number; reason?: string; beforeId?: string | null; afterId?: string | null }
// reorder (never bumps row_version, never writes updated_at)
{ beforeId: string | null; afterId: string | null }
```

`SYSTEM_TRANSITION` carries `{ flow: "request_review" }`; the web opens the B3c dialog for the card's deliverable, or snaps back.

### 5.4 Errors and fixed web copy

| Code | Copy |
|---|---|
| `SYSTEM_TRANSITION` | This column is set by the review flow. Request a review on the deliverable instead. (today's) |
| `STALE_RESOURCE` (task) | This task changed. The board has been refreshed. (today's) |
| `NEIGHBOUR_MOVED` | Someone else moved a card here. Showing the latest order. |
| `RESTORE_CONFLICT` | This item cannot be restored: the video it belongs to was removed. |
| deny `state` on `delete_deliverable` | Reviewed or approved work is kept. Archive it instead. |

---

## 6. Events, audit, notifications

- Audit, in the same transaction: `video.asset_deleted`, `video.version_deleted` (exist, now with `purgeAfter`), `video.asset_restored`, `video.version_restored`, `project_file.deleted`, `project_file.restored`, `media.purged` (system actor). `task.moved` stays; a reorder writes no audit row.
- No new outbox event. `task.assigned` for status notifications is defined in DASHBOARDS-CUSTOMISATION-PLAN §6.
- Purge is a daily worker job: rows with `purge_after < now()`, object deletion first, then the row. A failed deletion keeps the row for the next run.
- **Storage.** Deleted files count against the quota until purge, and the delete dialog says so. The meter's one source is B7-PLAN §5.4.

---

## 7. Web

### 7.1 Layout

- App rail (64px), then the **project panel** (240px, collapsible to 0 with a visible reopen control), then the section. Below 1024px the panel is a drawer opened from the header; below 768px sections are a select at the top.
- Panel order: Assets (with the folder tree), Tasks, Scripts, Storyboards, Chat, Shares, Members, then Recently deleted at the bottom. Only names from `sections` render.
- No tabs anywhere in the Hub. Board and List are a SegmentedControl in the Tasks toolbar; Grid and List the same in Assets.
- Header: title, status, client, due date, avatars, at most one primary action: PM and owner `Request review` (from the selected deliverable) in Assets and `New task` in Tasks; editor `Upload version` in Assets.
- Routes: `/projects/[id]` redirects to `/projects/[id]/assets`; then `/tasks`, `/shares`, `/members`, `/deleted`. Folder, lens, sort, search and filters live in the URL, so a view can be linked. A saved preference applies only when the URL says nothing.
- **Doc amendments, made in HUB1:** DESIGN_SYSTEM §6.3 (tabs replaced by the panel; Pipeline lens dropped; Activity goes to B8 as a section) and §4.1 (a project panel beside the rail); ARCHITECTURE §11.5 (the page list).

### 7.2 Selection bar

Select with the checkbox, Shift-click, or `X`; `Esc` clears. The bar shows the count and only actions that **every** selected item allows in `_perm`: move, archive, delete, download. Share opens B6's dialog for exactly one item. Bulk actions run as single calls, four at a time, and report "9 of 10 moved" with the failed rows still selected. No bulk endpoint (Q5).

### 7.3 Uploads

Dropping anywhere in Assets uploads to the open folder. The tray sits in the app shell, so it survives section changes: one row per file with progress, pause, retry and cancel, and a total. Three files at once. **Dropping a folder from disk builds the folder tree** (Frame.io parity, and the fallback if the import of IMPORT-PLAN is a no-go): the web walks the dropped directory, creates the folders top-down through the Folders v2 API (reusing a folder of the same name in the same parent), then uploads each file into its folder. Limits per drop: 6 levels, 500 folders, 2,000 files; deeper levels are joined into the last one as "A / B" and listed in the tray. Needs `create_folder` and `upload`; without them the drop is refused with the reason before anything is created. Until Folders v2 is merged, a folder drop offers "Upload N files without folders". The duplicate question is asked once per batch ("Add as new versions", "Add as new videos", "Ask each time"). The server contract (`commands/uploads.ts`) does not change.

### 7.4 States

| State | What shows |
|---|---|
| No access | `RequestAccessState` as today, without the panel |
| Task-scoped editor | Assets and Tasks only |
| Empty Assets | "No videos yet." and Upload, for those who may upload |
| Search finds nothing | "Nothing matches." and Clear search |
| Read-only workspace | controls stay visible, `aria-disabled`, with the reason; lens and sort still work |
| Lane the caller may not drop into | lock icon with its reason |
| Recently deleted | rows with "Deleted by … , removed for good in 12 days", Restore when allowed |

Density: compact in staff sections (44px rows, 12px card padding); comfortable in Members.

---

## 8. Test plan

Failing first; exact status codes.

**API, oracle**
- Assets: for each sort, with and without search and status, the union of all pages equals the unpaged expectation filtered by `authorize`, with no gap or repeat, including equal names, names differing by case, and microsecond ties.
- Kanban: the union of each lane's pages equals its tasks in `(position, id)` order, for owner, PM, project editor, task-scoped editor and scriptwriter. `totalCount` equals the union.
- `sections` equals the sections whose own list answers 200 for that caller.
- Recently deleted equals the rows on which `restore` is allowed.

**API, leak**
- A deleted client-visible version: portal, share view, playlists, comments, downloads, search, review queue (#72), kanban card, Inbox links all answer 404 or omit it, for client and guest.
- Task-scoped editor: `hub`, kanban, assets search, counts and deleted list name nothing outside their tasks.
- `…/members` has no `email` for an editor or scriptwriter.
- Task comments never appear in a client, guest or search response.

**API, behaviour**
- Default videos and tasks responses are byte-identical to `main` (golden test), and a cursor made before the change still works.
- Reorder leaves `row_version` and `updated_at` alone; transition bumps once.
- Delete keeps objects; purge removes them after 30 days and writes the audit row; reviewed, approved and delivered work is still refused.
- Read-only: preferences 200, everything else 403 `read_only`.
- Constant query counts (1 and 50 rows, above zero): hub, assets page, kanban, one lane, deleted list.
- Route inventory, tenant fuzz, matrix, migration from scratch, `drizzle-kit check`.

**Race tests:** §4, each forcing both orderings with a held lock.

**Mutation checks** (scratch copy; each must turn a test red)
1. Drop `deleted_at IS NULL` from the share view, then from the portal list, then from search.
2. Drop `visibleTaskCondition` from the kanban lane query.
3. Drop `FOR UPDATE` in `transition`.
4. Return `email` to an editor.
5. Let the purge delete the row before the objects.
6. Offer an action in the selection bar that one selected item denies.
7. Render the panel from a constant instead of `sections`.

**Web**
- Panel: only served sections; keyboard order; collapsed state saved; drawer below 1024px.
- Lens, sort and search restore from the URL, then from the preference.
- Board: mouse and keyboard move, snap-back with each copy, focus returns to the card, load more per lane.
- Selection bar hides actions not shared by all; partial failure keeps the failed rows selected.
- Upload tray survives a section change; one duplicate question per batch.

**Manual checklist (needs a browser)**
1. 1440×900, 1280×800, 1024 and 390px: panel, header and toolbar.
2. Drag a card between two others with the mouse, then with the keyboard only.
3. Two windows: move the same card in both.
4. Drop ten files on a folder, change section, come back.
5. Delete a video, restore it, play it.
6. An editor with one task opens the project.

---

## 9. PR split

| PR | One concern | Contents | Depends on |
|---|---|---|---|
| **HUB1** | the shell | `api: project hub read`; `web: project panel and header`; `web: move sections off tabs`; `api, web: member emails for managers only`; `docs: amend DESIGN_SYSTEM 6.3 and ARCHITECTURE 11.5` | B3b merged (both edit project entry points); Folders v2 API for the tree, or the flat list until then |
| **HUB2a** | finding things | `db: text sort keys`; `api: sort, search and status on the videos list` | **#72 merged** (`NamedSortKey`) |
| **HUB2b** | looking at things | `db, api: view preferences`; `web: grid and list`; `web: selection bar` | HUB1, HUB2a |
| **HUB2c** | batch upload | `web: upload tray and drop anywhere`; `web: folder drop builds the tree` | HUB1; Folders v2 for the tree part |
| **K1a** | board data | `api: transition and reorder under locks`; `api: lane paging`; `api: deliverable summary on cards` | HUB2a (text keys) |
| **K1b** | board screen | `web: dnd-kit board`; `web: request review from a refused drop`; `api: remove tasks move` | HUB1, K1a, B3c |
| **HUB3a** | deletion that can be undone | `db: purge columns`; `api: soft delete, restore, project file delete`; `worker: purge` | **B7d merged first**, so deleted files are counted from the first day (B7-PLAN §5.4); best before real customer data |
| **HUB3b** | its screen | `web: recently deleted` | HUB1, HUB3a |
| **K2** | work on a task | `api: task comments and attachments`; `web: inspector` | **CMT1** (STORYBOARDS-PLAN §9), not Scripts v2 |

**Contracts touched**

| Contract | Change |
|---|---|
| #67 (projects, deliverables, tasks, access requests; `folderCounts`) | additive query parameters; defaults byte-identical. Kanban gets its cursor here, as ROADMAP planned |
| #71 (project members and the rest) | `email` becomes manager only on project members; paging unchanged |
| #72 (`NamedSortKey`, queue) | `NamedSortKey` gains `kind`, default `timestamp`; queue cursors unchanged. Soft-deleted rows must drop out of the queue (tested) |
| #73 (candidates, `decisions`, `makeClientVisible`) | none |

**Order note:** B7d lands before HUB3a. **Parallel:** HUB3a with anything except B7d; HUB2a with HUB1; HUB2c with K1a. **Serial:** HUB1 before every other web PR.

Libraries: `@dnd-kit/core` 6 and `@dnd-kit/sortable` 10 are the ROADMAP pins and are not installed at the base SHA. K1b reads the current documentation before wiring them.

---

## 10. Open questions

| # | Question | Recommended default |
|---|---|---|
| Q1 | How long is a deleted item kept? | 30 days, one constant, shown in the UI |
| Q2 | Who restores? | Owner, PM, and whoever deleted it |
| Q3 | Do deleted files count toward storage until purged? | Yes; the delete dialog says so. "Delete now" for owners can come later |
| Q4 | Preferences on the server or in the browser? | Server: the scope asks for a remembered choice, and AGENTS.md item 15 limits browser storage |
| Q5 | A bulk endpoint for move, archive and delete? | No: single calls keep per-item versions, audit and denials. Add one if selections above 50 become common |
| Q6 | Hide member emails from editors and scriptwriters? | Yes. They see client contacts' addresses today |
| Q7 | Keep the Pipeline lens of DESIGN_SYSTEM §6.3? | No. Board and List cover the scope |
| Q8 | Does moving a card to Archived archive its videos? | No, as today |
| Q9 | Where does workspace-wide Tasks (`/projects` directory board) go? | Unchanged in this plan; it reuses K1b's board |
| Q10 | Build HUB3a early? | Yes: until it lands, every delete is final |
| Q11 | Task comments are a Must in M1. Do they wait for Scripts v2? | No (decided): the comments half of RG2 is split out as CMT1, so K2 depends only on CMT1 |

**Risks**

- HUB3a turns hidden assumptions into live paths: every read that forgot `deleted_at` becomes a leak. The sweep in §8 covers each read path by name.
- Purge destroys media. It deletes only rows past `purge_after`, one per transaction, and logs each.
- HUB1 moves a lot of code. It changes no behaviour besides emails, so its diff can be reviewed as moves.
- Folders v2 may land before or after HUB1. The tree mounts in one component, so either order works.

## 11. Deferred items

| Item | Goes to |
|---|---|
| Restricted folders, Collections | after launch (scope M2) |
| Activity section | B8 |
| Nested subtasks | not planned (CONTEXT non-goal) |
| Saved filters shared with the team | later |
| Realtime board updates | after the B4 Inbox sockets; focus refetch until then |
| Custom fields as columns and filters | DASHBOARDS-CUSTOMISATION-PLAN |
