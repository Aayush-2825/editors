# Dashboards and customisation plan

## Reconciliation addendum (22 Dec 2026)

`MASTER-EXECUTION-PLAN.md` decides phases, PR grouping, branches, migration numbers and, in its §5, the lock order. **Where the text below disagrees with it, it wins.**

| Below | Now |
|---|---|
| §9, "with C4 (B8b)": D1, D2, D3 | server in **P3-A2** (slot `0026`, with `workspaces.time_zone`), web in **P3-B2** |
| D4 to D9 | **P7-A** (slot `0031`) |
| D10, time tracking | not at launch |
| lock order | MASTER §5; dashboard and branding settings stay outside it |
| widgets as cards | flat sections of DESIGN_SYSTEM §12; a widget is a titled section, never a box |
| sub-projects and templates | containers of FOLDERS-V2-AND-HIERARCHY-PLAN |

**Still valid:** the numbers and their definitions, who may see what, schema of §2, tests.

---

Planning only. Base: `origin/main` at `a76eb1cd7d2711a23c0a327cfedd5b907eab15be`. The plan PR is `docs/plan-pack-1`.

Separate PRs, each built from the latest `origin/main` (§9):

1. With C4 (B8b): **D1** correct numbers, **D2** the master dashboard, **D3** the two Homes and the end of Puck.
2. With C10: **D4** widgets per role, **D5** statuses, **D6** custom fields, **D7** templates, **D8** branding, **D9** custom domain.
3. **D10** time tracking, only if the client confirms it (Q1).

Rule for the whole chunk (scope M9): **configuration, never code for one agency**.

Sources: `.planning/CLIENT-SCOPE.md` M1, M7, M9, ROADMAP B8a and B8b, DESIGN_SYSTEM §6.1, §6.2 and §6.12. Everything in the audits below comes from reading the code at the base SHA. Nothing was run.

---

## 1. Current state

### What exists

| File | What it does | Verdict |
|---|---|---|
| `apps/api/src/routes/workload.ts` (506 lines) | `GET /workload`, `/workload/export.csv`, `/tasks/export.csv` (5,000 rows at most) | numbers redefined, queries rewritten |
| `apps/api/src/routes/workflow.ts` (185) | List, create and edit statuses; list and create custom fields | extended |
| `apps/api/src/services/workflow-service.ts` (44) | `ensureWorkspaceWorkflowStatuses`: copies `DEFAULT_WORKFLOW_STATUSES` when a workspace has none | made safe |
| `packages/db` `workflow_statuses` (484) | Label, `system_category` (seven fixed), colour, integer position, `is_default` | extended |
| `packages/db` `custom_field_definitions` (576), `custom_field_values` (600) | Fields by workspace; values for tasks only | extended |
| `packages/shared/src/projects.ts` | Task create and update accept `customFields` | accepted and **ignored** by the API today |
| `packages/domain/src/machines/task.ts` | Runs on categories, not on status rows | unchanged: this is what makes custom statuses safe |
| `packages/db` `dashboard_layouts` (1227), `routes/dashboards.ts` (100) | One Puck layout per **user** | removed in D3 |
| `packages/shared/src/phase4.ts` | Eight widget types, Puck layout schema, business hours | list reused, schema replaced |
| `apps/web/src/components/dashboard/studio-puck-dashboard.tsx`, `home/workspace-home-client.tsx` | Puck dashboard and Home | replaced |
| `toCsvString` | CSV with formula escaping | reused |
| `routes/platform.ts` | Platform admin: workspaces, settings | gains the dashboard setting |

There are **no templates** besides the constant list of default statuses (the scope says "partial"), no branding, no custom domains and no time tracking.

### What is missing or wrong

1. **The workload loads everything**: every task and every version of the workspace, filtered in memory. The scope's load test is 100 editors and 10,000 tasks.
2. **"Delivered this week" counts edits.** It counts approved and delivered tasks whose `updated_at` is in the last 7 days, so fixing a typo in an old task delivers it again.
3. Email addresses are in the workload response and its CSV.
4. "48 hours inactive" uses UTC office hours for everyone; no workspace has a time zone.
5. Storage in the workload is one of four different sums (B7-PLAN §1).
6. The set of "my projects" is worked out apart from `authorize`.
7. **Two defaults**: setting `isDefault` on one status leaves the old one set.
8. Seeding defaults has no lock: two first requests can insert the set twice.
9. Editing a status and creating a field write no audit row. There is no delete, no reorder, and a status that is in use cannot be replaced.
10. Adding a custom field with a used key answers 500 from the unique index.
11. Nothing says which status changes notify someone. There are no task events in the outbox.
12. Custom field values exist in the schema with no reader or writer.

---

## 2. Schema

Migrations from `drizzle-kit generate`, next free numbers, one per PR.

| PR | Object | Rule |
|---|---|---|
| D1 | `workspaces.time_zone text NOT NULL DEFAULT 'UTC'` | IANA name, checked by Zod against the runtime's list |
| D1 | index `deliverables (workspace_id, delivered_at) WHERE delivered_at IS NOT NULL` | delivered this week |
| D4 | **`workspace_dashboard_configs`** | `(workspace_id, role)` primary key; `role CHECK IN ('agency_owner','project_manager','editor','scriptwriter')`; `layout jsonb`; `updated_by_admin_id`; version columns |
| D5 | `workflow_statuses` | `notify_assignee boolean`, `notify_managers boolean` default false; `archived_at`; version columns; partial unique `(workspace_id) WHERE is_default`; unique `(workspace_id, lower(label)) WHERE archived_at IS NULL` |
| D6 | `custom_field_definitions` | `target CHECK IN ('task','project')` default `task`; unique becomes `(workspace_id, target, key)`; `position`; `archived_at`; version columns |
| D6 | `custom_field_values` | `task_id` drops NOT NULL; `project_id` with composite FK; `CHECK` exactly one is set; partial unique per target |
| D7 | **`work_templates`** | `id`, `workspace_id`, `kind CHECK IN ('project','task','storyboard')`, `name`, `description`, `content jsonb` with a strict Zod schema per kind and 256 KB at most, `archived_at`, version columns; unique `(workspace_id, kind, lower(name))`. Script templates are `script_templates` (SCRIPTS-V2-PLAN) |
| D8 | **`workspace_branding`** | `workspace_id` primary key, `display_name`, `logo_object_key`, `logo_dark_object_key`, `accent_hex` `CHECK (~ '^#[0-9a-f]{6}$')`, version columns |
| D9 | **`workspace_domains`** | `id`, `workspace_id` unique, `hostname` unique and lower case, `verification_token_hash`, `status CHECK IN ('pending','verified','failed','disabled')`, `verified_at`, `last_checked_at`, version columns |
| D10 | **`time_entries`** | `id`, `workspace_id`, `task_id`, `user_id`, `started_at`, `ended_at` null, `minutes`, `note`, `source CHECK IN ('timer','manual')`; partial unique one running entry per user |

`dashboard_layouts` is unused after D3. Dropping it, and `save_dashboard`, is a later migration with an explicit yes.

Preflight for D5 (each must be 0, or the migration first keeps the lowest position as default and adds a number to a repeated label; both are listed in the PR):

```sql
SELECT count(*) FROM (SELECT 1 FROM workflow_statuses WHERE is_default GROUP BY workspace_id HAVING count(*) > 1) d;
SELECT count(*) FROM (SELECT 1 FROM workflow_statuses GROUP BY workspace_id, lower(label) HAVING count(*) > 1) d;
```

**New schema objects, complete list:** tables `workspace_dashboard_configs`, `work_templates`, `workspace_branding`, `workspace_domains`, `time_entries`; `workspaces.time_zone`; `workflow_statuses.{notify_assignee, notify_managers, archived_at, row_version, event_seq}` and two partial uniques; `custom_field_definitions.{target, position, archived_at, row_version, event_seq}` with a changed unique; `custom_field_values.project_id` with its FK, `CHECK` and two partial uniques; one index on `deliverables`.

---

## 3. Authz

### New actions (kind `workspace`)

| Action | Owner | PM | Editor | Scriptwriter | Client, guest |
|---|---|---|---|---|---|
| `manage_workflow` (statuses, fields) | yes | yes | no | no | no |
| `manage_templates` (with SCRIPTS-V2-PLAN) | yes | yes | no | no | no |
| `manage_branding` | yes | no | no | no | no |
| `manage_domain` | yes | no | no | no | no |
| `track_time` (D10) | yes | yes | own, on tasks they see | same | no |
| `view_team_time` (D10) | yes | yes | no | no | no |

Reused: `view_team_workload` (master dashboard: owner, PM), `view_studio` (own Home), `update` on task and project (field values). `save_dashboard` goes away.

The dashboard configuration is set by the **platform admin** on a console route (platform class, no tenant action). It is the only thing in this plan a platform admin touches, and it names widget types only.

### Audience rules

- **A widget can never show more than its reader may load.** Each widget type has a minimum action in code. The configuration chooses and orders widgets; the server drops a widget whose action the reader lacks, and each widget's data comes from an endpoint that authorizes on its own. A wrong configuration shows less, never more.
- The platform admin sees widget names and roles, never a preview with tenant data (D17).
- **Master dashboard**: owners and PMs only. Names and roles; no email column; no rate, ledger amount or payout, also not for PMs (payout widgets need `manage_payouts`).
- **Drill-in is read-only** and shows that person's tasks and deliverables. It is a filter, not a way to act as them.
- An editor's Home holds their own numbers. No rank, no average of others, no team totals.
- **Custom fields are team data.** No field name or value reaches a client or guest response, share view, portal or email. There is no "visible to client" switch in this plan (Q5).
- Custom status labels are internal. Clients and guests see client-stage words only, as today.
- Branding is public by nature: name, logo and accent appear on the portal, share pages, sign-in on the custom domain, and email.
- A hostname lookup tells an anonymous visitor the branding of that workspace and nothing else.
- Time entries: own, or team for managers. Never shown to clients.

### Matrix rows

The table above, plus each widget type × role (server drops it or not), and platform routes for tenant users (403). Tenant fuzz for every new route.

---

## 4. Lock order

The line is in `STORYBOARDS-PLAN.md` §4. `workflow_statuses` stands **after** `tasks` there (D5): a transition locks the task, then its status. Other configuration rows are leaves, locked alone or after `workspaces`.

| Route | Locks, in order |
|---|---|
| first seeding of statuses | `workspaces` FOR NO KEY UPDATE, read again, insert |
| make default, reorder, archive a status | `workspaces` FOR NO KEY UPDATE → `workflow_statuses`, ascending id |
| archive with replacement | `workspaces` FOR NO KEY UPDATE → `workflow_statuses` (ascending id), mark `archived_at` and commit first; then `tasks` of that status move in separate transactions (batches of 500, ascending id, locking no status) |
| create a project from a template | `projects` insert → tasks, folders, script, board inserts |
| task create or transition | `tasks` FOR UPDATE, then its status FOR SHARE, so a status cannot be archived under it |
| set a field value | the task or project row as today, then the value |
| verify a domain | `workspace_domains` row |
| start a timer | none; the partial unique decides |

Archiving a status takes `workspaces`, then statuses, then tasks; a transition takes the task, then the status. To avoid the opposite order, the batch step locks no status: the status is marked `archived_at` and **committed first**, then tasks are moved. A task that arrives in between is refused by its own re-check.

| Race | Must hold |
|---|---|
| two first requests on a new workspace | one set of statuses |
| two "make default" | one default |
| archive a status × move a task into it | the move is refused, or the task is moved to the replacement |
| archive the last status of a category × anything | 409 `STATUS_REQUIRED` |
| two workspaces claim one hostname | one verified owner |
| start a timer twice | one running entry |

---

## 5. API contracts

### 5.1 The numbers (D1)

One definition each, in SQL, used by the dashboard, the Homes, the CSV and the alerts:

| Number | Definition |
|---|---|
| In progress | tasks of the person in `in_progress` or `changes_requested` |
| In review | tasks in `in_review` |
| Overdue | open tasks with `due_at` before now |
| Due soon | open tasks due in the next 48 hours |
| Delivered this week | deliverables with `delivered_at` since Monday 00:00 in the workspace's zone, for the payable editor, else the task's assignee |
| Last activity | newest of: own upload, own comment, own task move (from the audit log). Not edits by others |
| Inactive | has open tasks and no activity for 48 working hours in the workspace's zone |
| Workload | open tasks against a capacity, if B8a stores one; otherwise the count |

`delivered_at` is written by B6f. Until then the column shows approved deliverables and is labelled "Approved this week".

### 5.2 Routes

| Method, path (under `/api/v1/workspace`) | Authorize | Notes |
|---|---|---|
| `GET /team-dashboard` **new** | `view_team_workload` | rows per person: cursor, sort by any column, filters role, project, client, alert; `summary` |
| `GET /team-dashboard/:userId` **new** | same | drill-in: their tasks and deliverables, paged |
| `GET /team-dashboard/export.csv` **new** | same | same filters; no email; row limit stated in the file when it is reached |
| `GET /home` **new** | `view_studio` | `{ widgets: { type, size, data }[] }` for the caller's role |
| `GET /workload`, `/workload/export.csv` | removed in D3 | |
| `GET`, `POST`, `PATCH /workflow-statuses`, `POST …/reorder`, `POST …/:id/archive` | read `view_studio`; write `manage_workflow` | archive: `{ replacementStatusId }`, same category |
| `GET`, `POST`, `PATCH /custom-fields`, `POST …/:id/archive` | same | type and key never change |
| `PUT /tasks/:id/custom-fields`, `PUT /projects/:id/custom-fields` | `update` | one typed value per field |
| `GET`, `POST`, `PATCH`, `DELETE /templates` | staff; `manage_templates` | |
| `POST /projects` | today's action | optional `templateId` |
| `GET`, `PUT /branding`, `POST /branding/logo` | `manage_branding` | |
| `GET`, `POST`, `DELETE /domain`, `POST /domain/verify` | `manage_domain` | |
| `GET`, `PUT /api/v1/platform/workspaces/:id/dashboards/:role` | platform admin | |
| `GET /api/v1/public/branding?host=` | none, rate limited | name, logo URL, accent |
| time entries (D10) | `track_time` | |

### 5.3 Widgets (D4)

```ts
type WidgetType =
  | "needs_attention" | "kpi_summary" | "team_table" | "alerts" | "upload_cadence"
  | "clips_needing_revision" | "my_tasks" | "my_reviews" | "due_this_week"
  | "my_earnings" | "storage_meter" | "recent_activity";

interface WidgetDefinition {
  type: WidgetType;
  minAction: WorkspaceAction;              // enforced by the server
  roles: readonly MemberRole[];            // where it may be configured at all
  sizes: readonly ("half" | "full")[];
  load(ctx): Promise<unknown>;             // constant number of queries
}
// layout: at most 10 { type, size }, in order
```

The registry is one object in `packages/shared` (types, roles, sizes) and one in the API (loaders), and a type test ties them. Without a stored row a role gets the default layout in code. Unknown types in a stored layout are skipped, so a widget can be removed from the code. No free text, HTML, URL or query in a layout.

### 5.4 Statuses (D5)

- A status belongs to one system category for good. Labels, colour, order and notifications are free. Categories decide behaviour (§4.3); names never do.
- Every category keeps at least one live status, because the review flow moves tasks by category.
- Colours come from the design system's set of named status tones, so contrast holds; today's free hex values map to the nearest tone, listed in the PR.

### 5.5 Custom fields (D6)

Types stay as they are (`CUSTOM_FIELD_TYPES`): text, number, select, date, boolean, url. A `url` value must be http or https. Values are checked against the type and, for select, the options. An archived option stays on old rows. A required field is asked for at creation and **never blocks the system** (uploads, reviews and recompute ignore it). At most 30 fields a target. Task list and board can show up to two fields; filter by select fields only.

### 5.6 Templates (D7)

- **Project**: folders, tasks (title, description, offset in days, priority, role hint), script template id, board template id, field defaults. No people and no client: an assignment is a grant, so it is always a person's act.
- **Task**: title, description, checklist text, priority, fields. **Storyboard**: frames without images.
- "Save as template" copies structure and never names of people, comments, files or dates.
- Creating from a template is one transaction with one audit row naming the template.

### 5.7 Branding and domain (D8, D9)

- Logo: PNG or WebP up to 1 MB, re-encoded by the worker; SVG refused. Accent: the server computes the text colour on it and refuses one that cannot reach 4.5:1. The accent replaces the primary action colour on **external** pages only; the studio app keeps the design system.
- Domain: the owner enters `work.agency.com`, adds a CNAME and a TXT record, presses Verify. A daily check disables a domain whose record is gone. Certificates come from the edge, on demand, **only for verified hostnames**.
- **Stage one serves the portal, the share pages and client sign-in** on the custom domain. The studio stays on the main one (Q7). Links in client and guest email use it when verified.
- The workspace is resolved from the hostname, and a session for another workspace's portal shows nothing there. Cookies belong to the host; trusted origins are read from verified domains, never from a wildcard.

### 5.8 Errors and fixed web copy

| Code | Copy |
|---|---|
| `STATUS_REQUIRED` 409 | Keep at least one status in this group. The review flow uses it. |
| `STATUS_IN_USE` 409 | Choose a status for the tasks that use this one. |
| `STATUS_NAME_TAKEN`, `FIELD_KEY_TAKEN` 409 | That name is already used. |
| `FIELD_VALUE_INVALID` 422 | Check the value for "{field}". |
| `ACCENT_CONTRAST` 422 | This colour is too hard to read with text on it. Try a darker or lighter one. |
| `DOMAIN_NOT_VERIFIED` 409 | We cannot find the record yet. DNS changes can take a few hours. |
| `DOMAIN_TAKEN` 409 | This domain cannot be used. (no word about who has it) |

---

## 6. Events, audit, notifications

- **New events** (ids only): `task.assigned` `{ taskId, projectId, assigneeId, previousAssigneeId }`, `task.status_changed` `{ taskId, projectId, fromStatusId, toStatusId, cause }`. System moves emit it too, with `cause`.
- `task.status_changed` notifies only if the **new** status has `notify_assignee` or `notify_managers`, the person did not cause it, and the review flow did not already tell them about the same change (a decision and its task move share a cause id).
- Inbox kinds `task_assigned` and `task_updated` exist; both start to come from the outbox, and direct calls for them are removed.
- **Alerts** on the dashboard are computed on read. One notification a day per manager lists new alerts (in the digest of CONVERSATIONS-PLAN); no mail per alert.
- Audit: `workflow_status.updated`, `.archived`, `.reordered`, `custom_field.created`, `.updated`, `.archived`, `template.*`, `branding.updated`, `domain.added`, `.verified`, `.removed`, `dashboard_config.updated` (platform actor), `team_dashboard.exported`.

---

## 7. Web

- **Master dashboard** (`/team/dashboard`, also the `team_table` widget): DataTable, compact. Columns: person and role, in progress, in review, overdue, due soon, delivered this week, workload bar with a number, last activity. Alerts are a filter chip row above ("3 overdue", "1 inactive"). A row opens the context panel with that person's work. Export CSV in the menu. No cards with large numbers that repeat the table.
- **Home, owner and PM**: needs attention first (DESIGN_SYSTEM §6.1), then the configured widgets. **Home, editor** (§6.2): what to fix, what is due, own uploads, earnings.
- **Platform console**: per workspace and role, a list of widgets with add, remove, reorder by keyboard, and a picture of the layout with empty boxes.
- **Settings panes** (shell from B7e): Statuses and fields; Templates; Branding; Domain.
- Puck leaves: the component, `dashboard/layout` routes, its schema and the dependency.

| State | What shows |
|---|---|
| A widget fails | its box says "Could not load" with Retry; the others stay |
| No editors | "Invite your first editor" for those who may |
| Nothing overdue | the chip is absent, not "0 overdue" |
| Domain waiting | the two records with Copy, and when it was last checked |
| Read-only workspace | dashboards work; settings show the reason |

Below 768px the table becomes stacked rows, and the settings list is its own screen.

---

## 8. Test plan

Failing first; exact status codes.

**Oracle**
- Every number in §5.1 against a plain in-memory count over a seeded workspace with random tasks, zones and dates, including the week's edge at Monday 00:00 in Asia/Kolkata and a daylight-saving change. The dashboard, the Home, the CSV and the drill-in all give the same number.
- Union of dashboard pages, for each sort, equals the members.
- Widgets returned = configured ∩ allowed, for every role and every widget.

**Leak**
- PM: no payout, rate or ledger figure in any dashboard response. Editor: no name or number of another person in `/home`; 403 on the dashboard and its drill-in.
- A layout that names a widget above the role is stored, and the response does not contain it.
- Custom field names and values, template names and status labels in portal, share, guest and email output: none.
- `public/branding`: same answer shape for an unknown host; nothing but the three fields.
- A session from workspace A on workspace B's domain: no data.
- Platform admin: no tenant content from the configuration routes.

**Behaviour**
- Editing an approved task does not change "delivered this week".
- Statuses: one default, replacement moves all tasks and writes one audit row with the count, last status of a category refused, the review flow still finds its status after a rename.
- Fields: each type accepts and refuses; required blocks people and not the system; `customFields` in task create is stored, not ignored.
- Template: creates the same structure twice; a failure half way leaves nothing.
- Query counts constant: dashboard with 1 and 100 people, Home with each widget, 1 and 10,000 tasks (time is measured and reported, not asserted).
- CSV: formula text is escaped; the cap is stated.
- Route inventory, tenant fuzz, matrix, migrations with a dirty seed.

**Race tests:** §4.

**Mutation checks** (scratch copy; each must turn a test red)
1. Count by `updated_at` again.
2. Trust the layout without `minAction`.
3. Add the email to a row.
4. Drop the category check when archiving a status.
5. Seed without the lock.
6. Render a custom field in the client projection.
7. Accept an unverified host as trusted origin.
8. Use UTC for the week.

**Web**: sort and filter in the URL; alert chips; drill-in is read-only; widget failure is isolated; keyboard reorder of statuses and widgets; domain states.

**Manual checklist (needs a browser, and for D9 a real domain)**
1. Dashboard with 30 people at 1280 and 390px.
2. Change a PM's layout in the console; reload as the PM.
3. Rename and archive a status with tasks in it, then approve a review.
4. Portal with a brand colour in light and dark.
5. Add a domain, break the record, wait for the check.

---

## 9. PR split

| PR | One concern | Contents | Depends on |
|---|---|---|---|
| **D1** | numbers that mean something | `db: workspace time zone`; `api: workload in SQL with one definition each` | B6f for `delivered_at` (label until then) |
| **D2** | the master dashboard | `api: team dashboard, drill-in, csv`; `web: team dashboard` | D1 |
| **D3** | Homes | `api: home`; `web: owner, PM and editor Home`; `web, api: remove Puck` | D1. This is ROADMAP B8b |
| **D4** | widgets per role | `db: dashboard configs`; `api: configured home`; `web: console layout editor` | D3, B7c |
| **D5** | statuses | `db: status defaults, archive, notify`; `api: reorder, archive with replacement`; `events: task events`; `web: statuses pane` | K1a, B7e |
| **D6** | custom fields | `db: field targets`; `api: values for tasks and projects`; `web: fields` | D5 |
| **D7** | templates | `db: work templates`; `api: create from template`; `web: templates pane` | D6, SCRIPTS-V2 SV4; board templates after S2 |
| **D8** | branding | `db: branding`; `api, worker: logo`; `web: pane and external theme` | B6g, B7e |
| **D9** | custom domain | `db: domains`; `api: verify, host resolution`; `infra: certificates`; `web: pane` | D8, security review |
| **D10** | time tracking | `docs: amend CONTEXT`; `db, api: time entries`; `web: timer` | Q1 answered yes |

**Contracts touched**

| Contract | Change |
|---|---|
| #67 | task list and kanban items gain `customFields` (D6), additive; filter parameters join the cursor scope only when set |
| #71 | none. New lists use its cursor contract |
| #72 | none. The Homes read `review-queue` for "needs review" and do not count again |
| #73 | none |

**Parallel:** D5 with D8; D2 with D3 once D1 is in. **Serial:** D1 first; D5, D6, D7.

---

## 10. Open questions

| # | Question | Recommended default |
|---|---|---|
| Q1 | Build time tracking? CONTEXT says "No time tracking, timers, or hourly timesheets"; the scope lists it as optional | Not in the launch. If the client insists: a timer and manual entries on tasks, own and team totals, no link to payouts, and an amendment to CONTEXT first |
| Q2 | Who sets the widgets: the platform admin only, or also owners? | The platform admin only, as the PRD says. Owners see the result |
| Q3 | May an editor see how they compare? | No |
| Q4 | Capacity per person | Wait for B8a. Until then the plain number of open tasks, no invented percentage |
| Q5 | Show some custom fields to clients? | No. If asked later: a flag per field, its own leak tests |
| Q6 | Do status notifications replace today's? | They add to the review flow's and never repeat it |
| Q7 | The whole app on the custom domain? | Portal, share and client sign-in first. The studio would need sessions, 2FA and realtime on many hosts |
| Q8 | Colours: free or from a set? | A set for statuses; free with a contrast check for the brand accent |
| Q9 | Workspace time zone: who sets it? | The owner in Settings, guessed from the browser on first sign-in and shown for confirmation |
| Q10 | May a project have its own statuses? | No: one set per workspace |

**Risks**

- The dashboard shows people's output to their managers. It must be right, and it must not invent measures (no scores, no ranks).
- D9 touches authentication, cookies and certificates. It needs the current documentation of the auth library and the edge, and its own security review before merge.
- Archiving a status moves many tasks. It is batched, audited and cannot cross categories.
- Templates copied from real projects can carry client names in titles. The dialog shows the content before saving.

## 11. Deferred items

| Item | Goes to |
|---|---|
| Role permission adjustments | after launch (scope M9) |
| Metadata engine beyond custom fields | after launch (scope §3) |
| Automations on status change | later |
| Utilisation and forecasting charts | later, after a capacity exists |
| Custom email sender domain | with D9 or later; needs its own DNS records |
| Dropping `dashboard_layouts` | a later migration with an explicit yes |
