# Import plan: from Frame.io (V4 API)

## Reconciliation addendum (22 Dec 2026)

`MASTER-EXECUTION-PLAN.md` decides phases, PR grouping, branches, migration numbers and, in its §5, the lock order. **Where the text below disagrees with it, it wins.** The import stays an **L-Should lane** beside the phases: earliest after P3, only after IM0, not counted in the seventeen PRs.

| Below | Now |
|---|---|
| nested folders, `FOLDERS-V2-PLAN` | containers and the raw tree of `FOLDERS-V2-AND-HIERARCHY-PLAN.md`; raw folders go to 8 levels |
| next free migration number | slot `0033`, if it is built |
| lock order | MASTER §5; `import_*` tables stay outside it |

**Still valid:** the go or no-go on terms, the mapping, the token and leak rules.

---

Planning only. Base: `origin/main` at `a76eb1cd7d2711a23c0a327cfedd5b907eab15be`. The plan PR is `docs/plan-pack-1`.

The importer ships as separate PRs, each built from the latest `origin/main` (§9):

1. **IM0**: go or no-go: terms, app registration, a recorded test account.
2. **IM1**: connection and isolated worker.
3. **IM2**: scan and preview.
4. **IM3**: files, folders, versions.
5. **IM4**: comments and people.
6. **IM5**: screens.

Scope: `.planning/CLIENT-SCOPE.md` M11 and C13 (L-Should), which it says depends on the V4 API terms. CONTEXT non-goals allow no Frame.io import before Gate 3. It needs nested folders (`.planning/FOLDERS-V2-AND-HIERARCHY-PLAN.md`, on no remote branch at the time of writing) and comes after it.

What this plan says about the repo comes from reading the code at the base SHA. What it says about Frame.io comes from its public V4 documentation, read for this plan (sources in §12). **Nothing was called, run or downloaded.** Facts that the documentation does not state are marked **unknown** and belong to IM0.

---

## 1. Current state

### What exists in the repo

| File | What it does | Verdict |
|---|---|---|
| Any Frame.io code | none | new |
| `apps/api/src/commands/uploads.ts` | Quota reservation, upload session, completion: creates deliverable, version, audit, outbox | the same command finishes an imported file; it must not be bypassed |
| `apps/worker/src/video/*` | Probe, HLS, poster | unchanged; imported versions enter the same queue |
| `packages/db` `versions` (797), `project_files` (2000) | `uploaded_by` NOT NULL; `content_sha256_partial`; frame rate and duration from the probe | extended |
| `packages/db` `comments` (914) | Author is exactly one of a user or a guest (`comments_one_author`); `frame` is a source frame | author rule extended |
| `packages/db` `upload_reservations` | Reserved bytes count against the quota gate | reused for the whole job |
| `packages/auth/src/auth.ts` | Encrypts OAuth tokens of its own accounts | pattern only; import tokens are not login accounts |
| `apps/worker` | One process for relay, consumers, mail, billing, video | the importer does **not** run in it |

### What Frame.io V4 offers

| Topic | Documented |
|---|---|
| Structure | account → workspace → project (with `root_folder_id`) → folders → files and version stacks |
| Listing | `GET /v4/accounts`, `…/workspaces`, `…/workspaces/{id}/projects`, `…/folders/{id}/children?type=file,folder,version_stack`, `…/version_stacks/{id}/children`, `…/files/{id}/comments` |
| Paging | an opaque `after` in `links.next`; page size at most 100, default 50; other parameters must be sent again |
| Originals | `include=media_links.original` gives a download URL; 403 without permission; null where downloads are off or the file is protected; may be watermarked |
| Sign-in | Adobe identity, OAuth 2.0 with offline access; access tokens live about an hour. Server-to-server credentials only for accounts run in the Adobe Admin Console |
| Limits | about 100 requests a minute per user for children, comments, stacks and projects; more for files; headers `x-ratelimit-limit`, `-remaining`, `-window`; 429 asks for exponential back-off |
| Webhooks | exist; at most 1,000 a minute, dropped when late |

### What is missing or unclear

1. **Terms**: nothing was found about bulk export to another product. This decides whether the feature may exist (IM0).
2. **Accounts not yet on V4** do not appear with V4 sign-in. Some agencies will see nothing.
3. **How comment times count.** The migration page describes a frame number starting at 1, and its own example has `12.3`. The two cannot both hold. A wrong guess moves every comment.
4. **No "internal" flag on comments** was found. An imported comment could have been written for the team or for the client, and nothing says which.
5. How long a download URL or a refresh token lives is not stated.
6. The order of a version stack's children is described as giving the version number, with no number field and no stated default order.
7. No "changed since" listing: a second run must read everything again.

---

## 2. Schema

Migrations from `drizzle-kit generate`, next free numbers.

**`import_connections`** (IM1): `id`, `workspace_id` with unique `(workspace_id, provider)`, `provider CHECK IN ('frameio')`, `external_account_id`, `external_account_name`, `connected_by_id`, `access_token_enc`, `refresh_token_enc`, `token_key_id`, `expires_at`, `status CHECK IN ('active','expired','revoked')`, dates, version columns. Tokens are encrypted with authenticated encryption and a dedicated key that only the API and the importer hold. They are deleted when the connection ends, and 30 days after the last job.

**`import_jobs`** (IM2): `id`, `workspace_id`, `connection_id`, `status CHECK IN ('scanning','ready','running','paused','completed','completed_with_errors','failed','cancelled')`, `selection jsonb` (external project ids and their target), `options jsonb`, `totals jsonb` (found, done, failed, bytes), `reserved_bytes bigint`, `started_by_id`, `error_code`, `finished_at`, version columns. Partial unique: one job per workspace in `scanning`, `running` or `paused`.

**`import_items`** (IM2)

| Column | Rule |
|---|---|
| `id`, `workspace_id`, `job_id` | composite FK, cascade |
| `external_kind` | `CHECK IN ('project','folder','version_stack','file','comment')` |
| `external_id`, `external_parent_id` | |
| `ordinal` | order inside its parent |
| `status` | `CHECK IN ('found','queued','copying','done','skipped','failed')` |
| `skip_reason`, `error_code`, `attempts` | fixed codes, no provider text |
| `size_bytes`, `name`, `payload jsonb` | what the mapping needs, at most 64 KB |
| `target_project_id`, `target_folder_id`, `target_deliverable_id`, `target_version_id`, `target_file_id`, `target_comment_id` | composite FKs, set null |

Unique `(workspace_id, external_kind, external_id)`: one object of Frame.io is imported at most once per workspace, and `job_id` names the last job that touched it. **This key is the idempotency of the whole feature** (§5.3). The same project cannot be imported twice into two places.

**`import_people`** (IM4): `id`, `workspace_id`, `provider`, `external_user_id`, `display_name`, `mapped_user_id` null; unique `(workspace_id, provider, external_user_id)`. The email, if the provider sends one, is used to propose a match during the scan and is **not stored**.

**Changes to existing tables**

| Table | Change | Why |
|---|---|---|
| `versions`, `project_files` | `source CHECK IN ('upload','import')` default `upload` | audit, filters, the separation rule (Q3) |
| `comments` | `import_person_id` (composite FK); `comments_one_author` becomes "exactly one of three"; `imported_at` | an old author is not a user here and must not become one |

**New schema objects, complete list:** tables `import_connections`, `import_jobs`, `import_items`, `import_people`; columns `versions.source`, `project_files.source`, `comments.import_person_id`, `comments.imported_at`; one FK and one replaced `CHECK` on `comments`. No preflight: every old row satisfies the new rule.

---

## 3. Authz

### New action

| Action | Resource | Owner | PM | Editor, scriptwriter | Client, guest |
|---|---|---|---|---|---|
| `manage_imports` | workspace | yes | no (Q4) | no | no |

It covers connect, disconnect, scan, start, pause, cancel and the report. Each target project is also checked with `upload` and `create_folder`, and creating projects with `manage_projects`. Not on the read-only allowlist: a locked workspace cannot start, and a running job pauses.

The importer process acts as the `system` actor with `cause: import` and the id of the person who started the job. It may create only what that person could.

### Audience rules

**Nothing becomes visible to a client by importing.** This is the rule the whole mapping follows:

- Versions arrive with `is_client_visible = false` and `client_download_enabled = false`, review status `draft`. No approval, status or share link of Frame.io is taken over as one here; the old status is kept as text in the item's payload and shown in the report.
- Comments arrive with **audience `internal`**, every one, because the source does not say who was meant to read them. A manager can change a thread with the audience action of B6h, one thread at a time. There is no bulk switch to the client (Q2).
- No seat, assignment, grant, invitation or guest identity is created. A person is mapped to an existing member by the owner's choice only, never by a matching email alone.
- Imported authors appear by the name they had, marked "Imported". They cannot be mentioned, notified or given access.
- No notification, email, Inbox row or digest line results from an import, except one "Import finished" to the person who started it.
- Review requests, earnings and payouts are never created. `payable_editor_id` stays null.
- Names of projects, folders and files on the other side are shown only to the owner, in the preview and the report.

### Matrix and inventory

Rows for `manage_imports`. Connection and job routes are tenant class; the OAuth callback is its own class (signed state, session required). Tenant fuzz for every route.

---

## 4. Lock order

Nothing new. Each imported object is one short transaction that calls the normal command.

| Step | Locks, in order |
|---|---|
| start a job | `workspaces` FOR NO KEY UPDATE (quota, like `reserveUpload`) → insert reservation, commit; then `import_jobs` FOR UPDATE in a separate transaction (release the reservation on failure) |
| claim an item | `import_items` FOR UPDATE SKIP LOCKED, alone, then commit |
| finish a file | the upload command's own locks (`projects` FOR SHARE → `deliverables` → `versions` insert); the item row is updated afterwards in a separate transaction |
| write a comment thread | `versions` FOR SHARE → insert; the item row afterwards in a separate transaction |
| cancel | `import_jobs` FOR UPDATE; running copies notice at their next check |

Import tables are outside the §6.6 order: no transaction holds an import row and a business row together. Start a job keeps quota reservation and the `import_jobs` update in separate short transactions (releasing the reservation on failure). For each item, the item is claimed and committed, then the normal command runs in its own transaction, then the item is updated in a third.

| Race | Must hold |
|---|---|
| two workers, one item | one target row |
| cancel × a file finishing | it is complete or absent; its bytes are counted or released; no stray object |
| job × the workspace is locked | pauses; resumes by hand after unlock |
| job × the target project is deleted | remaining items are skipped with a reason |
| job × normal uploads near the quota | never above the hard stop together |
| token refresh by two workers | one refresh; the other uses its result |

---

## 5. Contracts

### 5.1 Mapping

| Frame.io | Here | Notes |
|---|---|---|
| Account, workspace | nothing | the owner picks projects; the workspace name can be a prefix |
| Project | project | new, or an existing one chosen by the owner. No client is set |
| Folder | folder (Folders v2), same tree | deeper than the local limit: joined into the last level as "A / B", listed in the report |
| Version stack | one deliverable | named as the head version |
| File in a stack | version 1…n in the stack's order | order checked in IM0; all versions of a stack are copied oldest first, so the newest becomes current |
| Single video file | deliverable with version 1 | |
| Audio, image, document | project file | never a version |
| Comment | comment, `internal`, with its time | §5.2 |
| Reply | reply; deeper levels flattened under the same root in order of time | the model has one level |
| Completed | `resolved_at` | who completed it goes into the report only |
| Drawing, anchor | text line "[Drawing on the original]" at the end | annotations come with B8; the raw data stays in the item payload |
| Labels, status, fields, shares, members, presentations | not imported | named in the report with counts |
| Original creation date | in the report and as "Originally added" text | `created_at` stays the truth of this system |

### 5.2 Time of a comment

Frames here are counted from 0 on the file's own timeline, with the probed rational frame rate. IM0 finds out what Frame.io counts with a calibration clip: burned-in frame numbers, comments on known frames, at 23.976, 25 and 29.97, plus one clip with a start timecode. The converter is written from that record and has a fixture test per rate. A comment beyond the end of the file becomes a general comment with its original time in the text. Until the calibration is done no comment is imported.

### 5.3 Idempotency

- Every object is looked up by its key in `import_items` first. `done` with a living target is skipped. So a crashed job, a second click and a second job next month all continue instead of copying twice.
- A file is written to an object key made from the item id, so a repeated copy overwrites its own half-finished object. The size is compared with the source, then the partial hash is stored.
- A later run adds what is new: files, versions on top of a stack, comments. It never deletes or rewrites anything here, and edits made here stay.
- If someone deleted an imported video here, a later run does not bring it back, and the report says so.

### 5.4 Rate limits and failures

- One token bucket per connected user in Redis, shared by all importer workers, set to 60% of the documented limit and corrected from the response headers.
- 429: wait as the headers say, else exponential back-off from 1 second with jitter. 5xx: 30 seconds and more. Five attempts per item, then `failed`, and the job goes on.
- 401: refresh once, then the job pauses with "Connect again". 403 or no download link: `skipped`, reason `no_download_permission`.
- A download URL is requested **just before** copying and again after a failure: its lifetime is unknown.
- At most 2 files at once per workspace and 4 in the process. Copying uses its own queue and never delays customer uploads or transcoding: imported versions are transcoded with lower priority.

### 5.5 Isolation

- **Its own process** (`apps/importer`), own container, own queue, own database role: the import tables, and the upload and comment commands through `@repo/commands`. No mail, no billing, no realtime.
- Outgoing connections only to an allow-list of hosts (the API, Adobe's sign-in, the media hosts recorded in IM0). Private, loopback and link-local addresses are refused after DNS resolution, and redirects are checked again: a download URL is data from outside.
- Files stream to storage; nothing is run. The declared type is ignored and the bytes decide, as for uploads. Size is cut off at the declared size plus 1%.
- Names are cleaned like upload names. Comment text is stored as plain text nodes.
- Tokens, download URLs and names never reach a log.

### 5.6 Routes (under `/api/v1/workspace/imports`)

| Method, path | Notes |
|---|---|
| `POST /frameio/connect` → `GET /frameio/callback` | OAuth with state and PKCE; state bound to session and workspace, 10 minutes, single use |
| `GET /connections`, `DELETE /connections/:id` | no token in any response; delete revokes |
| `GET /connections/:id/projects` | live list, paged |
| `POST /jobs` | `{ connectionId, projects: { externalId, target: "new" \| projectId }[], options }` starts the scan |
| `GET /jobs`, `GET /jobs/:id`, `GET /jobs/:id/items?status=` | cursor lists |
| `POST /jobs/:id/start` | after the scan; reserves the bytes; idempotency key |
| `POST /jobs/:id/pause`, `/resume`, `/cancel`, `/retry-failed` | |
| `GET /jobs/:id/report.csv` | |
| `GET`, `PUT /people` | map authors to members |

### 5.7 Errors and fixed web copy

| Code | Copy |
|---|---|
| `IMPORT_NOTHING_VISIBLE` | Frame.io returned no projects. Your account may not be on its new version yet, or you may not have access. |
| `IMPORT_NO_SPACE` 409 | These files need {x} and you have {y} free. Choose fewer projects or add storage. |
| `IMPORT_RUNNING` 409 | An import is already running. |
| `IMPORT_RECONNECT` | Frame.io signed us out. Connect again to continue. |
| `no_download_permission` (item) | Frame.io does not allow downloading this file. |

---

## 6. Events, audit, notifications

- The commands write their normal events with `cause: import`. The Inbox and email consumers **drop** events with that cause; only `version.transcode_requested` is acted on. No `comment.created` is written for imported comments.
- New event `import.finished` `{ jobId, startedBy, outcome }`: one Inbox row for that person.
- Audit: `import.connected`, `.disconnected`, `.job_started` (counts, bytes, targets), `.job_finished`, `.person_mapped`. One row per imported file exists already from the upload command.

---

## 7. Web

Settings, pane **Import**, owner only. Four steps on one page, each reachable again: Connect, Choose projects, Check, Import.

- **Check** shows what will happen before anything is copied: projects, folders, videos, versions, files, comments, total size against free space, and what will **not** come over. A fixed notice: "Everything arrives hidden from clients. Comments arrive as Team only."
- While running: counts and bytes, Pause, Cancel. It survives closing the page. Cancel keeps what has arrived.
- **Report**: skipped and failed items with the reason, Retry failed, CSV.
- Imported items carry a small "Imported" text in their details, not a badge on every card.

| State | What shows |
|---|---|
| Not connected | what it does, Connect |
| Scan finds nothing | the copy of `IMPORT_NOTHING_VISIBLE` |
| Paused: locked, signed out, out of space | the reason and the one action that resolves it |
| Finished with errors | "412 of 418 files" and the six |

---

## 8. Test plan

Failing first. **CI never calls Frame.io**: a fake server answers from the recordings of IM0 (cleaned of names and tokens), including 429, 5xx, expired links and a wrong size.

**Oracle**
- A source tree as data → the expected projects, folders, deliverables, versions, files and comments. After a run, after a second run, and after a run killed at each step and started again, the result is equal.
- Comment frames against the calibration record, per frame rate.
- Reserved plus stored bytes equal the sum of the copied files at every checkpoint.

**Leak**
- Client with a grant on the target project, and a guest with an old project link: after an import they see exactly what they saw before: lists, counts, comments, search, emails.
- No imported comment has the client audience.
- No Inbox row or email besides the one to the starter; no seat, grant, assignment, identity, ledger row or payout.
- PM, editor, client: 403 or 404 on every import route; external names in no other response.
- Tokens and download URLs in no log, response, event or audit row.
- Workspace B cannot use A's connection, job or items.

**Behaviour**: quota refusal before copying; pause on lock; skip on 403; person mapping applied to comments already imported; delete here, import again, stays deleted; tokens deleted on disconnect; SSRF attempts (private address, redirect to one, DNS change); constant query counts on lists.

**Race tests:** §4.

**Mutation checks** (scratch copy; each must turn a test red)
1. Import comments with the client audience.
2. Keep the version visible as it was shared before.
3. Drop the unique key of `import_items`.
4. Write the target and the item in two transactions.
5. Let the Inbox consumer handle `cause: import`.
6. Skip the address check after a redirect.
7. Count frames from 1.
8. Map people by email without asking.

**Manual checklist (needs a browser and a Frame.io test account)**
1. Connect, choose one small project, compare the trees side by side.
2. Open three videos with comments at known frames.
3. Stop the importer in the middle; start it; compare.
4. Revoke access at Adobe while it runs.
5. Open the target project as a client.

**Not covered:** accounts with thousands of projects; Frame.io's behaviour on accounts without V4.

---

## 9. PR split

| PR | One concern | Contents | Depends on |
|---|---|---|---|
| **IM0** | may we, and how exactly | `docs: frame.io import findings`: terms read by a person, app registered, calibration and stack-order record, cleaned recordings, the OpenAPI file pinned | the client's yes; a test account |
| **IM1** | connect, in isolation | `db: import connections`; `api: oauth and connections`; `importer: process, allow-list, rate limiter` | IM0 |
| **IM2** | look before copying | `db: jobs and items`; `importer: scan`; `api: jobs, preview` | IM1 |
| **IM3** | files | `db: source`; `importer: folders, stacks, files through the upload command`; `events: drop import cause` | IM2, **Folders v2**, B7d |
| **IM4** | comments and people | `db: import people, comment author`; `importer: comments`; `api: mapping` | IM3 |
| **IM5** | the screens | `web: import pane, check, progress, report` | IM3, B7e |

**Contracts touched**

| Contract | Change |
|---|---|
| #67 | none. Imported rows appear in the lists like any other |
| #71 | comment author views gain `imported: true` for staff; a client sees an imported comment only after a manager changed its audience, with the name and the kind `member` |
| #72 | none. A draft version without a request is in no waiting view |
| #73 | none |

**Serial** throughout. Nothing else in the product waits for it, so it can run beside other chunks.

---

## 10. Open questions

| # | Question | Recommended default |
|---|---|---|
| Q1 | Do the terms allow it? | Nobody writes IM1 before a person has read the Adobe developer and Frame.io terms and the client agrees. If not: a guided manual import (download there, batch upload here, HUB2c) |
| Q2 | Import comments as client-visible when they came from a client's share? | No. The source cannot prove it. Everything is Team only |
| Q3 | Who is the uploader of an imported version? | The mapped member, else the owner who started the job, with `source = import`. The separation rule (§5.5 #3) stays as it is, so another manager approves it |
| Q4 | May a PM import? | Owner only: it connects an outside account and can fill the storage |
| Q5 | All versions or only the newest? | All, with a "newest only" option that shows the saved size |
| Q6 | Continuous sync? | No. Import is a move, repeatable by hand. Webhooks are dropped when late, so they cannot be the base of a sync |
| Q7 | Other sources (Google Drive, scope §9; Vimeo, Dropbox)? | `provider` leaves room. Nothing else until the client asks |
| Q8 | Does the copied traffic cost the agency? | Not metered; it counts as storage |
| Q9 | Watermarked or protected originals | Skip, with the reason. Never take a proxy in silence; offer it as an option later |

**Risks**

- The terms, the price of the API and its limits belong to someone else and can change. Hence IM0 first and the pinned description file.
- Large accounts: at 60 requests a minute (§5.4), a project with 5,000 files needs about an hour and a half for its comments alone. The Check step shows an estimate from the counts.
- A wrong frame base would move every comment by one or more frames. That is why no comment is imported before the calibration.
- The connection's tokens open the agency's whole Frame.io account. They are encrypted, held by two processes, and deleted early.

## 11. Deferred items

| Item | Goes to |
|---|---|
| Drawings | after B8 annotations; the raw data is kept for 90 days |
| Labels and fields to custom fields | after DASHBOARDS-CUSTOMISATION-PLAN D6 |
| Share links, collections, presentations | not planned |
| Export from here to other tools | its own plan (delete and export my data, Gate 3) |

## 12. Sources read

- Getting started, authentication and migration guides: <https://developer.frame.io/platform/docs/getting-started>, <https://developer.frame.io/platform/docs/guides/authentication/overview>, <https://developer.frame.io/platform/docs/resources/migration>
- V4 API reference pages for projects, folders, files, version stacks and comments, and the webhooks guide, on `developer.frame.io`.
- Not readable when tried: Adobe's own pages on sign-in endpoints and on terms. IM0 covers both.
