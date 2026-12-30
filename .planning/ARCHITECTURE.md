# Codec Studio — Architecture & Production Contract v1.3

**Location:** `.planning/ARCHITECTURE.md` · **Status:** Approved for Phase 4.5 · **Replaces:** ARCHITECTURE v1.0, FLOWS.md, Codec-Studio-Agent-Prompts.md (now in `.planning/archive/`)

---

## 0. How to use this document

**The coding agent reads exactly three files, in this order:**

1. `CONTEXT.md` — locked infrastructure (containers, domains, storage, HLS pipeline, billing provider abstraction).
2. `ARCHITECTURE.md` (this file) — invariants, decisions, domain model, state machines, authorization, consistency, schema, flow contracts, UI guardrails.
3. `ROADMAP.md` — what to build now (4.5A → 4.5B) and in what order.

**Do not read** `FUTURE_REVIEW_PRO.md`, `FUTURE_CHAT_DOCS.md` or anything in `archive/` unless the current roadmap phase explicitly says so.

**Precedence:** this file > `ROADMAP.md` > `CONTEXT.md` for product behaviour; `CONTEXT.md` > this file for infrastructure. Explicit overrides of `CONTEXT.md`:

| CONTEXT.md says | Now |
|---|---|
| Notifications/Activity ship with Chat in Phase 5 | Inbox + notifications ship in **4.5B**; Chat stays in Phase 5 |
| Video assets carry versions `v1..vN` | Canonical model is **Deliverable → Version** with immutable UUIDs (§3) |
| `video_annotations` linked to `video_comment_id + video_version_id` | Unchanged, but versions are identified by UUID, never by number |
| Share links with `canApprove` | Link permissions are a **ceiling**; approval also requires reviewer assignment (§5.6) |
| Excalidraw overlay for annotations | Unchanged |

**Agent stop rule:** if an implementation question is not answered by an invariant (§1), a locked decision (§2) or a contract in this file, **stop and ask**. Do not invent domain behaviour.

---

## 1. System invariants (never violated, by any module or agent)

1. Every tenant row has `workspace_id`; every query runs through the workspace-scoped repository (§5.3). Cross-workspace references are structurally impossible (composite FKs, §7). Non-tenant infrastructure tables (auth tables, `workspaces`, `processed_events`) are exempt and reachable only via `globalRepo`.
2. A Deliverable has one immutable UUID. Every Version belongs to exactly one Deliverable and has its own immutable UUID; `version_number` is display-only.
3. Media processing status, review status and (later) QC status are separate fields.
4. Only an immutable version can be reviewed: a deliverable version, a published script version or a published storyboard version. Project files and canvases are never reviewable. Decisions, seats and completion follow one path.
5. A version enters review **only** through a Review Request. Upload, transcode completion, comments and annotations never start a review.
6. Only reviewers assigned to an **open** Review Request may decide on it. The uploader of a version can never decide on it. `editor` and `scriptwriter` can never decide on any review.
7. Historical review decisions, comments and audit records are immutable (soft-delete of comments leaves a tombstone).
8. Every business state transition goes through a `@repo/domain` service with an optimistic concurrency check. No route handler or component writes a status column.
9. The command transaction commits together: the state change, its audit record, any ledger entry, and its outbox event.
10. Event consumers tolerate duplicate and out-of-order delivery.
11. The UI renders actions only from server-provided `_perm.actions`; the server re-authorizes every command regardless.
12. Client and guest responses are produced by dedicated projections that cannot contain internal fields.
13. Content visibility (client-visible flag, comment audience, link scope) is checked on every access, not only when shared.
14. Ledger entries are append-only and unique per earning trigger.
15. Billing restrictions are enforced server-side in API, realtime and upload presign, through one entitlements service.
16. No module stores a competing copy of another module's source of truth (reference by ID).

---

## 2. Locked product decisions

| # | Decision | Locked value |
|---|---|---|
| D1 | Editor identity visible to clients | **Name + role, never email.** Applies to comments, portal, notifications, emails. |
| D2 | Internal review before client review | **Required by default**; workspace toggle `requireInternalReview` (owner only). **Gate 1: locked to required** (one constant in the `@repo/authz` loader, no column). The per-workspace setting is deferred. |
| D3 | Client-stage approval rule | **ANY** one assigned client reviewer. Internal stage default also ANY; PM may choose ALL per request. |
| D4 | Blocking QC | **Nothing blocks in Phase 4.5** (QC is not built yet). When QC ships (Review Pro): resolution & aspect-ratio mismatches block *Request review*; everything else warns. QC profile is versioned. |
| D5 | Share-link watermarks | **Opt-in per link, default ON for Presentation links.** Ships with Review Pro, not 4.5. Marketed as a deterrent/accountability overlay, never as DRM. |
| D6 | Payout liability trigger | Ledger credit accrues when a Review Request flagged `is_final = true` completes **approved**. Client-stage requests are final. Internal requests are final only if the PM marks "Final approval — no client review". **One earning per deliverable:** payee = `deliverables.payable_editor_id` (set at deliverable creation; for a planned video (a deliverable created before its first version) it is set, by the same rule, when the first version is committed. The rule: the task assignee if the task has one, else the uploader when that user is an editor; PM/owner may change it before final approval; if still null at final approval, no earning accrues and the PM gets an Inbox item to set it, after which accrual is triggered). Later approvals of newer versions never pay again; paid revision work is a manual `adjustment` ledger entry by the owner. **`rate_mode` is kept**: `per_deliverable` (the rule above; replaces `per_approved_clip`), `per_task` (one earning per `(task, editor)` created when the system moves the task to `approved`), `fixed_project` (no automatic accrual; the owner records entries manually). Ledger unique indexes are partial per mode. **Payee route (A8a):** `PUT /api/v1/workspace/deliverables/:deliverableId/payable-editor` `{ userId \| null, expectedRowVersion }` (action `set_payable_editor`, owner and PM, blocked while read-only). The payee must be an active editor who can see the deliverable (assigned to its project, or the assignee of its task), else `422 PAYEE_NOT_EDITOR`; if a final approval already paid nothing, setting a payee accrues the earning in the same transaction; once an earning exists the payee is fixed (`409 EARNING_ACCRUED`). |
| D7 | New version while a request is open | Allowed. When the new version reaches `processing_status = ready` (**not** at upload completion), in that same transaction the open request on the previous current version is closed `superseded`. If transcode fails nothing is superseded and the previous review continues. Comments and decisions are preserved. Uploads to a `delivered` deliverable are refused (`409 DELIVERABLE_DELIVERED`) until a PM/owner reopens it: `authorize` denies `upload` with reason `state` and code `DELIVERABLE_DELIVERED` (HTTP 409 per §5.4), and `_perm` shows the upload disabled. |
| D8 | Old comments on new versions | Never moved or re-timed. (A linked carry-over checklist is a Review Pro feature.) |
| D9 | Comment audience defaults | Staff top-level comments: **internal**. Client/guest comments: **client**. Replies inherit the parent's audience. Only PM/owner can change audience. |
| D10 | Guest reviewer identity | Guests may comment with name + email. Guests may **decide** only after verifying their email by 6-digit OTP, and only if that email is an assigned reviewer on the open client-stage request. Verification is bound to the guest's session (signed cookie or `guest_sessions`), never to a shared `email_verified` flag on `guest_identities`: anyone can type someone else's address. |
| D11 | Duplicate uploads | System suggests "new version of X"; never merges automatically. |
| D12 | Read-only exceptions | Allowlist in §5.7. |
| D13 | Single-owner payout | If the requester is also the **only** owner, self-settlement is allowed, flagged `self_settled = true` and audited. If another owner exists, a different owner must settle. |
| D14 | Existing dev data | **Wipe and re-seed** (§7.4). No merge tool in Phase 4.5. |
| D15 | Chat & Docs in Gate 1 | **Not in Gate 1.** Scripts ship in Phase 4, chat in Phase 6, inside the project workspace. No chat post, thread or document is created automatically before its phase. |
| D16 | Frame precision claim | "Timecode within ±1 frame on supported browsers" for 4.5. "Frame-accurate" is not claimed until the Review Pro validation suite passes (§9). |
| D17 | Platform admin in 4.5 | Platform admins may use only `/platform/*` (workspace metadata and the manual billing console, F11). They have **no** access to tenant content routes; `@repo/authz` denies them. Platform admins may read aggregate usage numbers (for example total storage bytes per workspace), never content rows. On tenant routes the flag grants nothing: a platform admin who is also a member acts only as that member. The tenant owner keeps self-serve plan payment (`POST /api/v1/workspace/billing/invoices`, action `billing_pay`): the amount comes from the server, the request takes an `Idempotency-Key`, and only the signed provider webhook marks it paid. It pays the unpaid plan invoice and creates one only for a manual workspace that has none; for an automatic workspace with nothing unpaid it answers 409. The grace check is a state transition, so it is not a tenant route: it runs from `/platform/*` and hourly in the worker. Storage purchases (`POST /api/v1/workspace/billing/storage`, `billing_purchase_storage`) follow the same rules. Support grants arrive in Phase 7. |
| D18 | Identifier type | All ids stay `text` holding UUID strings (matches existing tables and Better Auth `generateId`). New tables use `text` primary keys generated with `randomUUID()` plus `CHECK (id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')`. Wherever §7.2 shows `uuid(...)` read `text(...)`. Exceptions: `outbox_events.id` and `processed_events.event_id` are bigint. |

---

## 3. Domain model

```
Workspace
 ├─ Client ─ ClientProjectGrant (client_reviewer user ↔ project)
 │   └─ ProjectContainer (nested folders, navigation only: grants nothing, holds no content)
 ├─ Project ("Production Project"; sits under its client or in one of its containers) ─ ProjectMember (staff user ↔ project, role inherited from workspace)
 │   ├─ Task (flat, 1 assignee, workflow status → system category)
 │   │    └─ Deliverable (0..n per task; may also exist without task)
 │   │         ├─ Version (immutable UUID, version_number display)
 │   │         │    ├─ Comment (+ Annotation) — pinned to version + frame
 │   │         │    └─ (decisions live on ReviewRequest)
 │   │         └─ current_version_id
 │   ├─ ReviewRequest (one version, stage, rule, is_final, due)
 │   │    ├─ ReviewRequestReviewer (user | guest email)
 │   │    └─ ReviewDecision (immutable)
 │   ├─ RawFolder (nested) ─ ProjectFile (raw, reference, music, docs — not reviewable)
 │   │    └─ RawAssignment (folder or file ↔ staff member who already sees the project)
 │   └─ ShareLink (scope: deliverable | project-deliverables) ─ GuestIdentity
 ├─ Notification (recipient-scoped)
 ├─ LedgerEntry / PayoutRequest
 └─ UsageSnapshot / BillingState
```

**Production Project** is a row of `projects`: the only thing that holds work and opens a workspace. A **container** is a folder above it (`project_containers`), a **raw folder** a folder inside it (`raw_folders`).

**Identity rules**
- URLs use UUIDs: `/p/{projectId}/d/{deliverableId}/v/{versionId}?f={frame}&c={commentId}`.
- `version_number` is assigned at upload completion as `max(version_number)+1` within the deliverable under a row lock on the deliverable; unique `(deliverable_id, version_number)`.
- Deliverable `current_version_id` points to the newest version whose `processing_status = ready`.

---

## 4. State machines (`@repo/domain`)

Every machine is a typed transition table `{ from, to, command, actors, guard, effects }`. The same table produces server validation, `allowedActions`, and the generated permission-matrix tests. Invalid transitions return `409 INVALID_TRANSITION` with `allowed: string[]`.

### 4.1 Version — two independent fields

**processing_status:** `uploading → processing → ready` | `processing → failed` | `failed → processing` (retry) | any → `trashed`

**review_status:** `draft → in_review → changes_requested | internal_approved | approved` · `internal_approved → in_review` (client-stage request opened) · `in_review → draft` (internal-stage request cancelled/expired) · `in_review → internal_approved` (client-stage request cancelled/expired) · `draft|in_review|changes_requested|internal_approved → superseded` (a newer **ready** version exists)

Rules: a version can enter `in_review` only if `processing_status = ready`. A non-final (`is_final=false`) internal approval sets `internal_approved`; **only a completed `is_final=true` approval sets terminal `approved`**. `approved` and `superseded` are terminal for review. An approved version stays approved when a newer version becomes ready (history preserved); the deliverable's status follows its current version. `changes_requested` has no exit except `superseded`: the fix is always a new version, and a version is never re-reviewed after changes were requested.

### 4.2 Review Request

`open → approved | changes_requested | cancelled | superseded | expired`

| Rule | Behaviour |
|---|---|
| ANY | First `approve` → request `approved`. First `request_changes` → request `changes_requested`. |
| ALL | Every assigned reviewer must `approve` → `approved`. Any `request_changes` → `changes_requested` immediately. |
| Reviewer removed from project/grant | Their assignment becomes `ineligible`; for ALL, request recomputes over eligible reviewers; if none remain → PM notified, request stays open. |
| Add reviewer after creation | Explicit `amend_reviewers` command by the requester, a PM or an owner; audited. |
| Expiry | Optional `expires_at`; worker transitions to `expired`, version back to `draft`. |
| One open request per version | Partial unique index `(version_id) WHERE status = 'open'`. |
| Stage | `internal` or `client`. Client stage requires (if D2) a completed internal request on the same version, i.e. version `internal_approved` (or `draft` only when `requireInternalReview` is off). |

### 4.3 Task (system categories)

`backlog → in_progress → in_review → changes_requested → in_progress … → approved → delivered → archived`

| Transition | Trigger | User-callable? |
|---|---|---|
| backlog → in_progress | assignee/PM, or auto on first upload | yes |
| in_progress → in_review | Review Request opened on a deliverable of the task | **no (system)** |
| in_review → changes_requested | Request completes `changes_requested` | **no** |
| changes_requested → in_progress | assignee/PM, or auto on new upload | yes |
| in_review → in_progress | Request cancelled/superseded with no other open request | **no** |
| in_review → approved | Recompute (below) finds every deliverable's current version `approved` | **no** |
| approved → in_progress | A new version becomes ready, or a new deliverable is added, on the task | **no (system)** |
| delivered → in_progress | PM/owner **Reopen** (audited, reason required) | yes (PM/owner) |
| approved → delivered | PM/owner via Deliver command | yes (PM/owner) |
| any → archived | PM/owner | yes |

**`recomputeTaskStatus(task)`** runs in the same transaction after any request completion/cancel/supersede, version-ready, or deliverable add/remove. It never touches `backlog`, `delivered`, `archived`. Otherwise: (1) no deliverables → unchanged; (2) any deliverable has an open request → `in_review`; (3) else every deliverable's current version `approved` → `approved`; (4) else if the task is currently in category `in_review` or `approved` → `in_progress`; (5) else unchanged. `changes_requested` is set **only** by the completion of a request with `changes_requested` (when no other request is open), never by recompute, so a manual `changes_requested → in_progress` move by assignee/PM is not undone. **Status row choice:** system transitions target a category; if the task is already in that category its `status_id` is unchanged, otherwise the lowest-`position` workflow status in that category is used.

Kanban drop into a system-only column opens the corresponding flow (e.g. *Request review* dialog) or snaps back with the reason.

### 4.4 Other machines
- **ShareLink:** `active → revoked | expired`.
- **Notification:** `unread ↔ read`, `→ archived`.
- **PayoutRequest:** `pending → approved → paid` · `pending → rejected | cancelled`.
- **Workspace billing:** `active → past_due → read_only → active`; `suspended` (platform admin only). `past_due` stays writable; `pilot` is not a state. A platform admin may also turn an overdue lock into their own (`read_only → read_only`, `admin_lock`, with a reason), so that a payment does not lift it.

---

## 5. Authorization

### 5.1 Command entry classes

| Class | Authenticated by | Then applies |
|---|---|---|
| User command | Better Auth session (member or client) or signed guest session | workspace scope → `authorize()` → domain rules |
| Provider callback | Provider signature + replay protection: event id ledger; timestamp tolerance where the provider signs a time; otherwise a replay must change nothing, judged only by signed content | resolves workspace from provider object → domain rules |
| System command | Internal service identity + explicit `workspaceId` + `reason` | domain rules (no user authorization) |
| Unauthenticated public | Sign-in, OTP verify, magic-link callback, guest entry, unsubscribe | rate limits + token validation only |

### 5.2 Actor model

```ts
type Actor =
  | { kind: 'member'; userId: string; workspaceId: string; role: 'agency_owner'|'project_manager'|'editor'|'scriptwriter'; epoch: number }
  | { kind: 'client'; userId: string; workspaceId: string; clientId: string; epoch: number }
  | { kind: 'guest'; guestId: string; shareLinkId: string; workspaceId: string; email: string; emailVerified: boolean }
  | { kind: 'platform_admin'; userId: string; supportGrantId?: string } // no tenant data without an active, consented, read-only support grant
  | { kind: 'system'; service: 'worker'|'relay'|'billing'; workspaceId: string; reason: string };
```
Project membership, assigned task ids and client grants are **loaded**, not embedded (they change). Clients remain Better Auth organization members with role `client_reviewer` (existing model); `loadActor` maps them to `kind:'client'` and loads their `client_project_access` grants. `epoch` = `workspace_members.permission_epoch` (§5.8).

### 5.3 Tenant isolation in Phase 4.5 (RLS deferred to Gate 3)

- `@repo/db` exports **no** raw `db` to apps. Apps get `scoped(ctx)` which returns query builders that inject `where workspace_id = ctx.workspaceId` on every read and set `workspace_id` on every insert; the repository **injects** `workspace_id` into every read, update and delete predicate (including joins on tenant tables) and sets it on inserts, throwing if a caller supplies a different one. The `globalRepo` escape hatch (non-tenant tables only) is importable solely from `auth` and `platform` modules, enforced by lint. Apps may import only a fixed set of typed predicate helpers from `@repo/db` (`eq, and, or, not, inArray, isNull, isNotNull, gt, gte, lt, lte, like, ilike, asc, desc, count`); the raw `sql` template is **not** exported to apps.
- Workers use `systemScope(workspaceId, reason)` — same helper, explicit tenant.
- ESLint `no-restricted-imports` blocks `drizzle-orm` query construction and the raw client outside `packages/db`.
- Composite FKs `(workspace_id, x_id) → x(workspace_id, id)` make cross-tenant links impossible regardless of code bugs.
- Test: a fuzz suite calls every endpoint with IDs from workspace B while authenticated in A → always 404.
- **Gate 3:** add Postgres RLS (`pgTable.withRLS`, `SET LOCAL app.workspace_id`, separate migration/app roles, `FORCE ROW LEVEL SECURITY`, USING + WITH CHECK) as defense in depth; the scoped repository already sets the variable, so enabling RLS is additive.

### 5.4 `authorize()` and batched policy context

Resolving the tenant comes first: a signed-in user with no membership in the requested workspace gets **403**, before any resource is looked up. Denials for a particular resource follow `authorize` (404, 403 or 409).

```ts
// @repo/authz
loadPolicyContext(repo: ScopedRepository, actor: Actor, refs: {
  projectIds?, taskIds?, deliverableIds?, versionIds?, requestIds?, shareLinkIds?,
  commentIds?, commentVersionIds?,   // commentVersionIds: every comment of those versions
  payoutRequestIds?
}): Promise<PolicyContext>
authorize(ctx: PolicyContext, resource: ResourceRef, action: Action): Decision          // pure
allowedActions(ctx: PolicyContext, resource: ResourceRef): { actions: Action[]; denied: Partial<Record<Action, DenyReason>> } // pure

type Decision = { allow: true } | { allow: false; status: 403 | 404; reason: DenyReason; code?: StateDenyCode };
type StateDenyCode = 'INVALID_TRANSITION' | 'DELIVERABLE_DELIVERED';   // domain error codes a `state` denial may carry
type DenyReason = 'not_found' | 'not_member' | 'role' | 'state' | 'separation_of_duties'
                | 'not_assigned_reviewer' | 'visibility' | 'read_only' | 'link_permission' | 'email_unverified';
```

**Error mapping:** `not_found`, `not_member` and `visibility` answer **404**; `role`, `state`, `separation_of_duties`, `not_assigned_reviewer`, `read_only`, `link_permission` and `email_unverified` answer **403**. A `state` denial that carries a domain error `code` answers **409** with that code instead (for example `INVALID_TRANSITION` for a command the transition table does not allow from the current state, `DELIVERABLE_DELIVERED` for D7); `state` denials without a code stay 403. `allowedActions` reports the same `state` reason either way, so the UI shows the action disabled. `@repo/authz` exports `httpDenial(decision)` for this mapping.

**No N+1:** `loadPolicyContext` runs a fixed number of queries regardless of list size (≤ 6): actor memberships/grants, including project assignments and the ids (and projects) of tasks assigned to the actor (once per request, cached on the request), resources by id list, open review requests + reviewer rows for `versionIds`, task assignees, share-link scope. List endpoints call it **once per page**. A test asserts query count is constant for page sizes 1 and 50.

### 5.5 Separation of duties (enforced in `authorize`, tested in matrix)

1. Uploader ≠ decider on that version.
2. `editor`, `scriptwriter` never decide reviews; never create share links; never change visibility.
3. Decider must be an eligible reviewer on the open request.
4. Only PM/owner start client-stage requests, deliver, change comment audience, make versions client-visible.
5. Payout settlement: owner only; self-settlement only under D13.
6. Platform admin has no tenant read access without an active support grant (owner-approved, ≤ 1 h, read-only, bannered, audited).

### 5.6 Review permission matrix (deny by default)

| Action | Owner / PM | Editor (assigned project) | Scriptwriter (assigned) | Client (granted project) | Guest (link) |
|---|---|---|---|---|---|
| Upload version | ✅ | ✅ | ✅ (parity) | ❌ | ❌ |
| View version | ✅ | ✅ | ✅ | only `is_client_visible` | only client-visible versions in link scope |
| Download original | ✅ | ✅ | ✅ | if workspace allows | if link `can_download` |
| Comment (client audience) | ✅ | replies to existing client threads only | replies to existing client threads only | ✅ | if link `can_comment` |
| Comment (internal) | ✅ | ✅ | ✅ | ❌ | ❌ |
| Resolve comment | ✅ | ✅ | ❌ | own only | ❌ |
| Request review (internal) | ✅ | ✅ own uploads / assigned task | ❌ | ❌ | ❌ |
| Request review (client) | ✅ | ❌ | ❌ | ❌ | ❌ |
| Decide | ✅ if assigned reviewer & not uploader | ❌ | ❌ | ✅ if assigned reviewer on a client-stage request | ✅ if link `can_approve` **and** verified email is an assigned reviewer on a client-stage request |
| Share link create/revoke | ✅ | ❌ | ❌ | ❌ | ❌ |

Link permissions are a ceiling; they never grant more than the request assignment.

**Deleting a deliverable** (PM, owner, or its creator) is denied with reason `state` once it is `approved` or delivered, or has any review request or ledger row: those rows are kept for good (append-only, `NO ACTION` FKs). The UI offers **Archive** instead.

**Other actions (A5.3b).** Today's route rules, as actions. Visibility applies first, so a project an editor is not on answers 404. "Staff" is owner, PM, editor and scriptwriter.

| Resource · action | Who | Notes |
|---|---|---|
| project · `update`, `delete`, `manage_access`, `delete_folder`, `upload_client_visible`, `create_closed_task` | owner, PM | `create_closed_task`: a task in an approved, delivered or archived column |
| project · `view_members` | staff | |
| project · `create_task`, `create_folder` | staff | editors and scriptwriters need project membership, not only a task |
| task · `update` | staff who see it | status changes are still domain commands |
| project · `assign`, task · `assign` | owner, PM | naming or changing a task's assignee grants access to the task; sending the current assignee back is not a change |
| task · `delete` | staff who see it | approved, delivered and archived: owner, PM |
| version · `comment_client` | owner, PM, client; guest if the link allows | a new top-level comment the client can read (D9) |
| any · guest without a name | view and download only | a link without a passcode, before the guest form |
| deliverable · `update` | staff who see it | `state` when archived |
| deliverable · `manage_upload` | owner, PM | completing, aborting or signing parts of an upload someone else started; whoever started it needs only `upload` |
| deliverable · `upload_client_visible` | owner, PM | sharing at upload time is a visibility change (§5.5 #2) |
| version · `set_download_access` | owner, PM | |
| version · `delete_version` | owner, PM, uploader | `state` with review history, or as the current version of an approved or delivered deliverable |
| member · `update_member`, `remove_member` | owner; PM for editors, scriptwriters and clients | |
| payout_request · `payout_reject` | owner | pending only |
| workspace · `view`, `manage_notifications` | any member or client | `view` covers the current-workspace read and search; search results are limited to what the caller may view, and clients match names only, through the client projections |
| workspace · `view_studio`, `save_dashboard` | staff | `view_studio` covers reading chat, scripts, guides and the library, and marking a channel or guide read |
| workspace · `send_message`, `comment_script` | staff | posting, editing own messages, reactions and DMs; script comments and resolving them |
| workspace · `manage_channels`, `moderate_messages` | owner, PM | creating channels; pinning, and deleting someone else's message |
| workspace · `write_script` | owner, PM, scriptwriter | create, edit, snapshot and restore |
| workspace · `approve_script` | owner, PM | converting a script into a project takes `manage_projects` |
| workspace · `claim_project` | owner, PM | claiming is a self-assignment |
| workspace · `manage_projects`, `view_team`, `manage_team`, `view_team_workload`, `view_share_links`, `view_all_payouts`, `manage_library`, `manage_guides` | owner, PM | `manage_projects` includes workflow statuses and custom fields; `view_team` includes the member, client and audit-log lists and the activity feed, `manage_team` creating a client |
| workspace · `grant_privileged_role`, `manage_payouts`, `view_billing` | owner | granting the owner or PM role |
| workspace · `view_payouts` | owner, PM, editor | |
| workspace · `request_payout` | editor | |

**Granting access (A5.3b).** Project assignments, task assignees, folder restrictions, client grants, share links, client visibility, invitations and role changes all give someone access. Only owners and PMs may grant it, and nobody may grant more than their own role allows (a PM manages editors, scriptwriters and clients only).

Better Auth's organization endpoints that our own routes replace are off (`DISABLED_AUTH_PATHS` in `@repo/auth`, which also holds `organization/delete`): they would skip `authorize`, workspace status and audit. It also holds `leave` and `reject-invitation` (membership changes with no audit, epoch bump or eviction) and `list`, `set-active` and `list-user-invitations` (they return billing fields and invitation internals to any member). Member and invitation extra fields are `input: false`. A new library endpoint fails a test until it is blocked or listed as kept.

A project with an approved or delivered deliverable is not deleted (`409`); it is archived. Project assignments cover the whole project; per-folder assignment is deferred past Gate 1.

**Chat and scripts (parity, redesigned in their own phase).** Which channel or script someone may open is a row rule on top of the actions above, unchanged from before:
- Channels: workspace channels for all staff; project channels for owners, PMs and staff on the project (assignment or a task in it); DMs for their two members. Messages: authors edit their own; a DM between editors or scriptwriters needs a shared project.
- Scripts: see `script` and `script_version` below (P4-A). Old approvals still go through `approve_script` (`POST .../approve`) until reviews replace them; `PATCH` takes no `approvalStatus`.

**Hierarchy: `project_container` (P1-A).** The kind reuses `view`, `update` and `delete`; creating one is `manage_projects`. A container grants nothing: access stays on Production Projects.

| Action | Owner / PM | Editor, scriptwriter assigned to a project | Task-scoped (task only) | Client | Guest |
|---|---|---|---|---|---|
| `view` a client root | all | those with an **assigned** project below | **no** | their own client | no |
| `view` a container | all, empty ones too | those with an **assigned** project somewhere below | **no** | those with **client-visible work** somewhere below | no |
| create, rename, move, delete a container | ✅ | ❌ | ❌ | ❌ | ❌ |
| place a project | ✅ (`update` on the project) | ❌ | ❌ | ❌ | ❌ |

- "Task-scoped" is judged per project. Task-scoped staff get no container name anywhere, and the `path` of a task-scoped project is empty.
- Visibility is computed upwards in SQL from `memberProjectIds` (never `visibleProjectIds`, which adds task projects). Counts cover only what the caller may view. A hidden container and an unknown id both answer 404.
- No hierarchy response carries an email address.

**Raw footage: `raw_folder`, `project_file` (P1-A).** One new action name, `assign_raw`. `view_project_files` and its two routes are unchanged.

| Action | Owner / PM | Editor, scriptwriter on the project | Task-scoped staff | Client, guest |
|---|---|---|---|---|
| `view` a folder or file, `download`, play | all | all in the project | only assigned items and everything below them | **never** (404) |
| `create_folder` | ✅ | ✅ | ❌ | ❌ (404) |
| `upload` into a folder | ✅ | ✅ | ❌ | ❌ (404) |
| `update` (rename, move) | all | what they created or uploaded | ❌ | ❌ (404) |
| `delete` a file | all | what they uploaded | ❌ | ❌ (404) |
| `delete` a folder | ✅ | ❌ | ❌ | ❌ (404) |
| `assign_raw` | ✅ | ❌ | ❌ | ❌ (404) |

- Assigning gives no way into a project: the person must already see it, else `422 ASSIGNEE_NOT_IN_PROJECT`. Losing the project makes the assignment inert at once.
- Ownership is the nearest level that has assignments; access (task-scoped staff only) is every assignment added up. Ownership gives no right to approve, delete or grant, and no payout depends on it.
- A task-scoped person's path starts at the assigned item: nothing above or beside it is named or counted, and other owners appear only as a number. Owners are shown as name and role, never an email.

**Scripts: `script`, `script_version` (P4-A).** `script` is the live document, `script_version` one version of it. A client is told `403` on the script routes before anything is looked up, as on every page of the team.

| Action on a `script` | Owner / PM | Editor | Scriptwriter | Client, guest |
|---|---|---|---|---|
| `view` | every script | per visibility | per visibility | **never** (404) |
| `update`, `publish_version` | ✅ | ❌ | scripts they may view | ❌ (404) |
| `comment_internal`, `export` | ✅ | ✅ | ✅ | ❌ (404) |
| `convert`, `share_link_create`, `archive`, `unarchive` | ✅ | ❌ | ❌ | ❌ (404) |
| `manage_access` | ✅ | ❌ | the creator | ❌ (404) |
| `delete` | ✅ | ❌ | the creator | ❌ (404) |

| Action on a `script_version` | Owner / PM | Editor | Scriptwriter | Client | Guest |
|---|---|---|---|---|---|
| `view`, `comment` | ✅ | who may view the script | who may view the script | published, client-visible, in a granted project | published, client-visible, through that script's link |
| `request_review_internal` | ✅ | ❌ | what they published | ❌ | ❌ |
| `request_review_client`, `set_client_visible`, `set_download_access` | ✅ | ❌ | ❌ | ❌ | ❌ |
| `approve`, `request_changes` | seated, not the publisher | never | never | seated, client stage | seated, verified, link `can_approve` |
| `resolve` | ✅ | ✅ | ✅ | their own comment | ❌ |

- On the workspace: `create_script` is owner, PM and scriptwriter; `manage_templates` is owner and PM. They stay out of the workspace's `_perm`.
- `visibility` decides who on the team sees a script: `workspace` everyone; `project` people assigned to the project (a task there does not open it); `restricted` the people in `script_members`. Owners, PMs and the creator always do. Lists use `scriptViewCondition`, the same rule in SQL.
- A hidden script, version, comment or request answers exactly as an unknown id does, reason included.
- Only the live server (`apps/realtime`) opens a script's document. The API asks it over Redis for the text as everyone has it (`POST …/versions`) and for a restore, which replaces the text inside the open document as an edit and keeps the old one as a version. No answer within ten seconds is `503 LIVE_SCRIPT_UNAVAILABLE`, and nothing is published.
- What a block or card points at is asked of `POST /references/resolve` (team only): an item is available exactly when `view` allows it, and every other item is `{ available: false }` with no kind and no reason. One policy load, one query for each kind (a second for the text of a script's blocks).
- Sharing (`PUT …/access`), moving, archiving and deleting tell the live server, which asks again for everyone who has the script open; it also asks for all of them every minute, for what nobody sends a message about. An archived script answers a change with `409 SCRIPT_ARCHIVED`.
- A script version needs no internal review before the client's (D2 is about videos). It is "ready" once it is published; one that was not (a snapshot before a restore, or older than `0027`) can only be viewed.
- A script that was ever sent for review is not deleted, by anyone: `409 SCRIPT_HAS_REVIEW_HISTORY`. It is archived. An archived script takes no edit, version or review, and nobody outside sees it.
- A video's link opens no script, and a script's link no video and no other script. It shows the newest version that is shown to clients, and nothing (`script: null`) while there is none or the script is archived.
- A client or guest gets a version's document through `outsideScriptBlocks`, an allow-list of blocks and of their properties. A comment beside a block they do not get says `blockId: null`, and writing beside one answers as for a block that is not there (`422 BLOCK_NOT_FOUND`).
- A comment on a script version that a client may read never goes back to the team only (`409 COMMENT_SEEN`): when a script was opened is not written down, as it is for a video.
- A review of a script goes through the same commands, seats, rules and errors as a video's (`packages/commands`, one adapter for each kind of subject); `subject { kind, id, containerId, title }` on a request says what it is about. The script must be in a project (`422 SCRIPT_NEEDS_PROJECT`), because seats and client access come from it. It pays nobody, moves no task, and is in no video list, count or report; the Inbox lists it.
- Publishing a version replaces the older ones: their open requests become `superseded`, approvals stand, and the new one starts hidden from the client. Hiding a version is refused while its client is being asked (`409 REVIEW_OPEN`). The script's own approval status is only ever written by this.

**Scope and stage notes (A5.1):**
- *Assigned project* means a `project_member_assignments` row for the project (any folder). Owners and PMs are workspace-wide.
- Task assignment is **task-scoped**: an editor or scriptwriter assigned a task, without project membership, may view that task's project (the project itself) and the task, and may see and act on (upload, `request_review_*`, comment, …) only the deliverables under tasks assigned to them. Other deliverables, tasks and comments in the project answer 404; creating a new deliverable in the project needs project membership.
- Clients, like guests, decide only on **client-stage** requests; an internal-stage request is invisible to them (404).
- *Upload version* keeps what the app does today (A5.2 parity): scriptwriters upload versions, within the same project and task scope as editors.

### 5.7 Read-only workspace (billing lock)

Blocked: starting an upload (one that had started may finish or be cancelled, B7 Q5), creating/editing projects, tasks, comments, decisions, share links, payouts.
Reading stays allowed, including studio, team, payout and billing pages (A5.3b).
**Allowed (allowlist):** sign-in/out, session revoke, 2FA/security settings, revoke share links, revoke members, mark notifications read/archive, billing page + the owner paying the plan or buying storage (`billing_pay`, `billing_purchase_storage`) + provider portal + webhooks, data export, viewing and playback, existing share-link viewing (with entering a name, a passcode or an emailed code), one's own read marks in chat and guides. Every route that changes something is classified in `route-inventory.integration.test.ts`; one that is not fails it.

### 5.8 Revocation semantics

| Event | Effect |
|---|---|
| Member removed from workspace | `permission_epoch++`; membership row removed; sockets for that user in that workspace evicted (all instances: the API publishes on Redis `realtime:access` after commit, every realtime node acts on its own sockets only, and the durable `member.access_changed` event is republished by the realtime-access consumer); **global auth session untouched** (user may belong to other workspaces) |
| Project membership / client grant removed | `permission_epoch++`; the user's sockets leave the chat-channel rooms of the affected projects (there are no project rooms: a project's chat is a channel, room `ws:{ws}:channel:{id}`); reviewer assignments for that project marked `ineligible` |
| Role changed | `permission_epoch++`; cached decisions invalidated; the user's pending reviewer assignments on open requests become `ineligible` if the new role cannot decide (e.g. PM → editor); ALL-rule requests recompute over eligible reviewers and, if none remain, the PM is notified (request stays open) |
| Share link revoked | New guest sessions and new playback/download authorizations denied immediately; already-issued signed URLs stay valid until their expiry (≤ 15 min playlist/segment TTL, ≤ 5 min download TTL) |
| Version made internal | Removed from portal/link listings; next playlist authorization denied |
| Workspace suspended | No new playback or upload authorization; its sockets are disconnected |
| Workspace locked or unlocked | `workspace.status_changed`, written in the command's transaction, reaches every realtime node through the realtime-access consumer within seconds; a node that missed it reads the status of the workspaces open on it once a minute. A `/yjs` connection whose right to write no longer matches is closed with 4423; the editor connects again by itself, read-only or writable |

Requests carry the actor's `epoch`; if it differs from the current one, the server reloads the context (no stale grants).

### 5.9 Projections (client-leak prevention)

- `toStaffView`, `toClientView`, `toGuestView` per resource. Client/guest types are separate TypeScript types that **do not declare** internal fields (`email` of staff, rates, `audience='internal'` comments, non-client-visible versions, workload).
- Comments are filtered by audience **independently** of the parent version's visibility.
- Tombstones (Invariant 7): when `deleted_at IS NOT NULL`, every projection returns `body = null`, `plainText = null`, and no annotation payload; only id, author kind, timestamps and reply count remain. Contract test asserts deleted text never appears in any payload, including search and notification text.
- Notifications and emails render from the recipient's projection.
- Contract test: snapshot every client/guest endpoint response; fail on any key in the forbidden list.
- **Review status outside the studio:** client and guest views show only `in_preparation`, `awaiting_review` (client-stage request open), `changes_requested` (asked at the client stage), `approved` and `delivered`. Internal-stage states, decisions and reviewer seats never appear.

### 5.10 `_perm` payload (exact shape)

```ts
type Perm<A extends string> = {
  actions: A[];                                   // what the UI may render as enabled
  denied?: Partial<Record<A, DenyReason>>;        // optional, for disabled-with-tooltip cases (state, read_only)
  rowVersion?: number;                            // echo back on the command for optimistic locking; absent for projects and comments
};

// Example: GET /versions/{id}  (as PM who is an assigned reviewer, not uploader; workspace active)
{
  "id": "6b1c…",
  "deliverableId": "a91e…",
  "versionNumber": 3,
  "processingStatus": "ready",
  "reviewStatus": "in_review",
  "openRequest": { "id": "rr_…", "stage": "internal", "rule": "any", "isFinal": false, "dueAt": "…",
                   "reviewers": [{ "kind": "user", "name": "Priya", "role": "project_manager", "state": "pending" }] },
  "_perm": { "actions": ["view","download","comment","comment_internal","comment_client","resolve","set_client_visible",
                         "cancel_request","amend_reviewers","approve","request_changes","set_download_access"],
             "denied": { "request_review_internal": "state", "request_review_client": "state",
                         "delete_version": "state" },
             "rowVersion": 7 }
}
// Same version as the editor who uploaded it and requested the review:
"_perm": { "actions": ["view","download","comment","comment_internal","resolve","cancel_request","amend_reviewers"],
           "denied": { "request_review_internal": "state", "delete_version": "state" }, "rowVersion": 7 }
```

Rule: hide actions not in `actions`; show disabled-with-tooltip only for reasons `state` and `read_only`.

---

## 6. Consistency, events and concurrency

### 6.1 What commits synchronously (one Postgres transaction)

| Command | In-transaction writes |
|---|---|
| Decide (final approval) | decision row · request status · version review_status · deliverable status · task transition · **ledger earning** (if `is_final`) · **audit** · outbox event |
| Request review | request + reviewer rows · version/task transitions · audit · outbox |
| Upload complete | version row (number assigned) · upload session closed · storage reservation reconciled · outbox |
| Version ready (worker) | `current_version_id` · supersede previous open request (D7) · task recompute (§4.3) · outbox |
| Send to client | client-visible flag · client-stage request · share link (create/reuse) · audit · outbox |
| Share link revoke | link status · guest sessions revoked · audit · outbox |
| Request project access (B2c) | request row · audit · outbox `project.access_requested` (Inbox: the project's PMs, else owners) |
| Decide project access (B2c) | request status · assignment (approve) · audit · outbox `project.access_decided` (Inbox: the editor) |

**An audit row always says who.** `actor_user_id` holds the user, client users included. When no user acted it is null and `metadata.actor` is `{ kind: "system" | "guest", id }`: the cause of a system move, or the guest. A console command that writes an action the workspace has too marks it `metadata.actor = { kind: "platform" }`. A move of a request, version, task, project, script, payout, invoice or workspace records the status before and after.

**What a workspace reads of it** (`GET /workspace/audit-logs`, `GET /workspace/activity`; owners and PMs) is a view, not the row (`apps/api/src/lib/audit-view.ts`): actor, target with its video and project, change, and the metadata keys named there. Anything not named is not shown, so a new action shows its name, actor and target until its keys are added. Billing and workspace entries, amounts and storage are the owner's only. Nobody in the workspace gets a reason, a payment reference, an IP address, a user agent or the name of a platform admin.

**Audit and ledger are never asynchronous.** Product wording: *"Workflow changes are committed transactionally, with reliable asynchronous propagation to notifications, email, activity and dashboards."*

### 6.2 Asynchronous via transactional outbox (durable)

Notifications (Inbox rows), emails (immediate, delayed read-suppressed, digests), activity feed entries, dashboard aggregates, search index (Phase 5), chat system posts (Phase 5).

### 6.3 Realtime invalidation — direct, post-commit (not via queue)

After the transaction commits, the command handler publishes to Redis:
```ts
{ workspaceId, rooms: string[], queryKeys: unknown[][], aggregate: { type, id, seq } }
```
`apps/realtime` forwards to authorized rooms; the web client calls `queryClient.invalidateQueries` per key and ignores messages whose `seq` ≤ last seen for that aggregate. This path is **best-effort**: clients also refetch on reconnect and window focus, so a lost message only delays freshness. Inbox badge updates are pushed by the notification consumer after it inserts rows.

### 6.4 Event shape and relay

```ts
type DomainEvent<T> = {
  id: string;                // outbox_events.id (bigint, serialized as string)
  workspaceId: string;
  type: string;              // 'review.decided'
  schemaVersion: number;     // starts at 1
  aggregateType: string;     // 'review_request'
  aggregateId: string;
  aggregateSeq: number;      // aggregate row's event_seq, incremented in the command tx
  actor: { kind: string; id: string } | null;
  occurredAt: string;
  payload: T;
};
```
Relay (in `apps/worker`): `SELECT … FROM outbox_events WHERE status='pending' AND next_attempt_at <= now() ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED` → set `status='claimed', claimed_until=now()+30s` → publish to BullMQ, one queue per consumer (`inbox`, `email`, `realtime-access`, plus `video-transcode`) with `jobId = evt-<id>` so duplicates collapse (BullMQ refuses custom job ids that are all digits or contain `:`, so the bigint id cannot be used as is; the transcode queue keeps `jobId = versionId`). Consumer jobs: 8 attempts, exponential backoff, completed jobs kept 24 h, failed jobs kept → `status='published'`. Expired claims return to `pending`. Exponential backoff to 10 attempts → `status='dead'` + alert. `pnpm events:replay --consumer <inbox|email|realtime-access|transcode> --from <time> [--to] [--workspace] [--include-dead] [--dry-run]` re-enqueues published events the consumer has not processed (a failed job is retried, a lost one added again, a waiting one left alone; `--include-dead` returns dead events to `pending` for the relay). It never duplicates work, and it skips rows the A7a migration carried over (payloads with `legacyId`).

**Email consumer (at most once):** it never holds a transaction open during SMTP and records `processed_events` only when every recipient of the event is final. Transaction 1 inserts the missing `email_deliveries` rows (`ON CONFLICT DO NOTHING`), decides suppression (preferences, quiet hours, no address) and moves `pending`/`failed` rows to `sending`; each send happens outside any transaction and ends the row `sent` or `failed`; a failure throws so BullMQ retries only the `failed` rows. A row stuck in `sending` is never resent: a nightly job marks `sending` rows older than an hour `unknown` with an `[alert]`.

### 6.5 Consumers

- **DB consumers** (notifications, activity, aggregates): write their effect **and** `processed_events(consumer, event_id)` in one transaction; skip if already present. `last_seq` checks apply **only** to state-snapshot projections (aggregate counters, dashboard rollups). Append-only feeds (Inbox, activity) rely solely on `processed_events` deduplication and must be order-independent, so a late-arriving lower-seq event is never dropped. Delivery order across workers is not guaranteed; no consumer may assume it.
- **External consumers** (email): `email_deliveries(event_id, recipient, template)` unique row first, provider idempotency key = that row id; status updated from provider response; nightly reconciliation of `sending` rows older than 1 h.
- Metrics: outbox lag (oldest pending age), queue depth, dead count — alert if lag > 60 s or dead > 0.

### 6.6 Optimistic locking and race rules

- Tables with state: `tasks`, `deliverables`, `versions`, `review_requests`, `share_links`, `payout_requests`, `workspaces` have `row_version int not null default 0` and `event_seq int not null default 0`.
- Every state command includes `expectedRowVersion`; update uses `WHERE id=$1 AND workspace_id=$2 AND row_version=$3`, sets `row_version = row_version + 1`. 0 rows → `409 STALE_RESOURCE` with current resource in body.
- **Concurrent decisions:** decide locks the request row (`SELECT … FOR UPDATE`), re-checks `status='open'` and reviewer eligibility, inserts the decision (unique `(request_id, reviewer_id)`, where `reviewer_id` is `review_request_reviewers.id`), evaluates the rule. Second decider after closure → `409 REQUEST_CLOSED`.
- **Decide exception (A6):** `expectedRowVersion` is optional on decide and is checked only when sent. The real checks are: request `open`, the caller's seat `pending` and eligible, and the request id in the path (a decision always names its request, so a stale tab can never decide a later request on the same version). Every decision still bumps the request's `row_version` and `event_seq`, including one that leaves an ALL request open. Cancel and amend-reviewers keep `expectedRowVersion` required.
- **Review error codes (A6):** `409 REQUEST_CLOSED` (decide on a request that is no longer open), `409 ALREADY_DECIDED` (seat already decided; a `state` deny code), `409 SEAT_DECIDED` (amend removes a seat that has a decision), `422 REASON_REQUIRED` (request_changes with no reason and no own open comment), `422 REVIEWER_NOT_ELIGIBLE` (seat list), `422 REVIEW_OPTION_NOT_ALLOWED` (`rule: all` / `isFinal` by a non-manager, or non-default options on a client-stage request), `422 FRAME_OUT_OF_RANGE` (comment frame outside `0..duration_frames`).
- **Seat ineligibility (A6):** the commands that move `permission_epoch` (role change, member removal, project assignment or client grant removal) call seat reconciliation in their own transaction: seats whose holder can no longer decide become `ineligible` (one-way; restore with `amend_reviewers`), ALL requests recompute, and a request left with no eligible seat stays open and is audited `no_eligible_reviewers`.
- **Lock order (one global order).** Every transaction that takes more than one of these row locks takes them in this order:

  > `workspaces → clients → workspace_members → invitations → client_project_access → project_containers → projects → project_access_requests → project_member_assignments → raw_folders → project_files → raw_assignments → share_links → guest_identities → guest_sessions → scripts → storyboards → canvases → deliverables → upload_sessions → review_requests → script_versions → storyboard_versions → versions → storyboard_frames → canvas_items → canvas_edges → tasks → workflow_statuses → comments`

  1. Inside one table: ascending id.
  2. `workspaces` and `clients` are only ever locked `FOR NO KEY UPDATE`. `FOR UPDATE` would block every insert below them.
  3. Read without a lock to learn which rows to take; lock in order; read again and judge again.
  4. A foreign key locks its target too (`FOR KEY SHARE`), which waits behind `FOR UPDATE`. A command that inserts rows pointing at several tables takes those targets itself, in this order, first.
  5. A row inserted in the same transaction cannot be waited for, so inserting out of order is safe. Locking an existing row out of order is not.
  6. `users` rows go with `workspace_members`. `workspace_invoices` are locked only while the `workspaces` row is held.
  7. **Outside the order:** `channels`, `messages`, `import_*`, view preferences, dashboard and branding settings. No transaction holds one of these together with a row of the line.
  8. `comments` is last: a command takes a comment row after everything else, or only that row. A hard delete of a comment, if one is ever added, locks the `canvas_items` that reference it **before** the comment.
- **Consequences of the lock order (A6).** What is judged again under the locks: `deletedAt`, the project of the deliverable, the current version, the client of the project. `reviews.request` and `reviews.amend` lock the seat users' member and grant rows, their `users` rows and the project (FOR SHARE) before the deliverable chain; commands that move access (role, removal, grant, assignment, client change, account deletion) hold the member, grant, user or project row (FOR UPDATE or by writing it) and reconcile seats after, so a seat is either refused or found and reconciled, never missed; `PATCH /projects/:id` locks the project FOR UPDATE and compares `client_id` inside the transaction; `DELETE /projects/:id` locks the project, then its deliverables, then its tasks; `DELETE /tasks/:id` locks the task's deliverables before the task; `deleteVersion` locks deliverable → open requests → versions → task and decides from those rows. Seat reconciliation takes every project, then **every container of every open request it found, `scripts` before `deliverables` and by id inside each**, before the first request, version or task: one person can sit on a script and on a video, and two such removals would otherwise wait for each other. Account deletion anonymises first and reconciles seats after; a deleted account cannot be given a seat. **Any route that deletes grants or assignments locks the affected `workspace_members` rows FOR UPDATE, ascending id, before it deletes anything** (`PUT /members/:id/client-access`, `PUT /projects/:id/client-access`, `PUT /projects/:id/member-assignments`, `PATCH /members/:id/role`, `DELETE /members/:id`); `DELETE /projects/:id` first locks the members holding a grant or assignment on that project, then the project. The last-owner rule is checked inside the transaction: `PATCH /members/:id/role` and `DELETE /members/:id` lock the target and every owner row (ascending id) and re-count there.
- **Project access requests (B2c).** Assignment rows are only written while the member row is held, so assigning, removing, demoting and approving serialise on it. Asking takes the requester's member row (`FOR NO KEY UPDATE`, which serialises the cap of ten pending). Approving takes member (`FOR UPDATE`) → project (`FOR SHARE`) → request, re-checks that the person is still an editor there, then assigns through the same command as `PUT /projects/:id/member-assignments`; declining takes the request only.
- **Invitations (A9.1).** Member removal already holds the member row when it cancels the address's pending invitation (member → invitation). Accept holds no member row (see below), so it takes the invitation first without breaking the order. The caller's `users` row (accept, `FOR SHARE`) is taken after the invitation lock; nothing holds a `users` row and then waits for an invitation.
  - **One pending invitation per address.** The partial unique index `invitations_pending_workspace_email_uidx` on `(workspace_id, lower(email)) WHERE status = 'pending'` makes this a database fact, so there are never two pending rows to lock together and no advisory lock is needed. Migration 0019 first cancels older duplicate pending rows (a status update only, no delete; the newest of each address stays pending) and reports how many it found.
  - **Accept** answers in this order: unknown id **or** an invitation addressed to someone else → the same `404 INVITATION_NOT_FOUND` (the caller learns nothing about an invitation that is not theirs); then `403 EMAIL_UNVERIFIED`; workspace `403` (suspended, read-only); then not pending → `409 INVITATION_NOT_PENDING` (even when it has also expired); pending and expired → `410 INVITATION_EXPIRED`. Inside one transaction it locks the invitation row `FOR UPDATE`, re-checks status, expiry and email under the lock, locks the caller's `users` row `FOR SHARE` and refuses a deleted account (`401`, so account deletion, which updates that row, and accept take turns), checks membership with a **plain select that takes no lock on member rows**, inserts the member and any client grants, and sets `accepted` with `WHERE status = 'pending' RETURNING`; an empty result rolls back with `409 INVITATION_NOT_PENDING`. Why the plain select is enough: accept can only reach the insert if no member row is visible, and a member removal that is still running keeps its row visible until it commits (accept then answers `409 ALREADY_WORKSPACE_MEMBER`, and removal waits for the invitation lock, never the reverse). After a removal commits it has already canceled the invitation, so accept finds it not pending. The insert is the only place accept can wait on a member row, and only for a member that another transaction is inserting; a unique violation there (23505 on `workspace_members_workspace_user_uidx`) maps to `409 ALREADY_WORKSPACE_MEMBER`, and a foreign-key violation (23503, the user row is gone) to `401`, never `500`.
  - **Cancel** (`DELETE /workspace/invitations/:id`): `UPDATE … SET status='canceled' WHERE id=$1 AND workspace_id=$2 AND status='pending' RETURNING`. An empty result is `409 INVITATION_NOT_PENDING`, with no audit row and no change; it can no longer rewrite an accepted invitation.
  - **Send / resend** (`POST /workspace/invitations`): in one transaction cancel the address's pending row (case-insensitive), then insert. A unique violation on the index (a parallel send won) rolls that transaction back and retries once; a second violation is `409 INVITATION_SEND_CONFLICT`.
  - **Member removal** keeps cancelling the address's pending invitation under the member lock.
  - New codes: `INVITATION_NOT_PENDING` (409) and `ALREADY_WORKSPACE_MEMBER` (409) are in `@repo/shared` and the web's fixed error copy.
- Kanban reorder (position only) does not bump `row_version` (no conflicts on simple reorders); status changes do.

### 6.7 Idempotency keys

| Endpoint | Mechanism |
|---|---|
| All `POST` create commands | `Idempotency-Key` header (UUID, client-generated). Table `idempotency_keys(workspace_id, actor_id, key, request_hash, status, response_status, response_body, created_at)`. **Protocol:** (1) `INSERT … status='in_progress'` first; unique violation → if stored hash differs `422`, if `in_progress` → `409 IDEMPOTENCY_IN_PROGRESS` (+`Retry-After`), if `completed` → replay stored response. (2) The command transaction sets `status='completed'` and stores the response **in the same transaction** as the command. (3) On a 5xx/exception the claim is deleted; `in_progress` claims older than 60 s are reclaimable. `request_hash` = sha256(method + route template + path params + canonical JSON body). TTL 24 h. |
| Upload completion | `upload_sessions.status` (`open → completing → completed`) under row lock; repeated completion returns the existing version |
| Provider webhooks | `billing_webhook_events` unique `(provider, external_event_id)`; payment and invoice states only move forward; event time never orders them (the overage switches keep their order by `occurredAt`) |
| Ledger | partial unique indexes: `(workspace_id, deliverable_id) WHERE entry_type='earning' AND rate_mode='per_deliverable'` and `(workspace_id, task_id, editor_user_id) WHERE entry_type='earning' AND rate_mode='per_task'` (entries also store `review_request_id` for traceability) |
| Send to client | reuses active link with identical scope + permissions |

---

## 7. Schema (Drizzle) — target for Phase 4.5A

Naming assumes existing `video_assets` / `video_versions` / `video_comments` / `video_annotations` / `share_links` tables (adjust to actual names; report differences before migrating).

### 7.1 Diff summary

| Table | Change |
|---|---|
| `video_assets` | **Rename → `deliverables`**; add `kind` removed (project files move out); add `payable_editor_id`, `task_id`, `current_version_id`, `status`, `row_version`, `event_seq`; unique `(workspace_id, id)` |
| `video_versions` | **Rename → `versions`**; add `version_number`, `processing_status`, `review_status`, `uploaded_by`, `fps_num`, `fps_den`, `duration_frames`, `pts_offset_ms`, `content_sha256_partial`, `row_version`; drop any single `status` column |
| `project_files` | **New** (non-reviewable files) |
| `review_requests`, `review_request_reviewers`, `review_decisions` | **New** |
| `video_comments` | **Rename → `comments`**; add `audience` (replaces `visibility`), `frame` (replaces `timestamp_ms`/`frame_number`), `frame_end` (nullable), `author_user_id` + `guest_identity_id` (CHECK exactly one set; replace `guest_name`/`guest_email`), `body` jsonb + `plain_text`, `deleted_at`; FK → `versions` |
| `video_annotations` | FK → `comments`, `versions` (UUIDs) |
| `share_links` | `can_approve` default **false**; add `label`, `mode`, `scope_type`, `scope_id`, `status`, `can_comment`, `can_approve`, `can_download`, `last_opened_at`, `row_version` |
| `guest_identities` | **New** (per link, email, verified_at) |
| `upload_sessions` | **New** (server-side resumability) |
| `notifications` | add `type`, `actor`, `target_type`, `target_id`, `target_url`, `project_id`, `action`, `group_key`, `read_at`, `archived_at` |
| `outbox_events` | **Replace** the existing table (text id, `event_type`, `idempotency_key`) with the §7.2 shape in A8: port `scripts.ts` to the new outbox, then drop the old shape |
| `processed_events`, `email_deliveries`, `idempotency_keys` | **New** |
| `tasks` | add `row_version`, `event_seq` |
| `workspace_members` | add `permission_epoch` |
| `editor_ledger_entries` | add `deliverable_id`, `review_request_id`; replace unique index (§6.7) |
| `payout_requests` | add `self_settled`, `row_version` |
| `workspaces` | add `row_version`, `event_seq`; status enum becomes `active \| past_due \| read_only \| suspended` |
| `tasks` | `position` int → text (fractional-indexing key) |
| `video_approvals` | **Drop** (superseded by `review_request_reviewers` + `review_decisions`) |
| `notifications` | drop `is_read` (keep `read_at`) |
| `upload_reservations` | keyed by `upload_sessions.id` (one source of truth); `upload_sessions.reservation_id` references it |

### 7.2 Core definitions

```ts
// packages/db/src/schema/review.ts
import { pgTable, uuid, text, integer, boolean, timestamp, pgEnum, index, uniqueIndex, unique, foreignKey, jsonb, bigint } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const processingStatus = pgEnum('processing_status', ['uploading', 'processing', 'ready', 'failed', 'trashed']);
export const reviewStatus     = pgEnum('review_status', ['draft', 'in_review', 'changes_requested', 'internal_approved', 'approved', 'superseded']);
export const requestStatus    = pgEnum('review_request_status', ['open', 'approved', 'changes_requested', 'cancelled', 'superseded', 'expired']);
export const reviewStage      = pgEnum('review_stage', ['internal', 'client']);
export const approvalRule     = pgEnum('approval_rule', ['any', 'all']);
export const commentAudience  = pgEnum('comment_audience', ['internal', 'client']);
export const reviewerState    = pgEnum('reviewer_state', ['pending', 'approved', 'changes_requested', 'ineligible']);

const tenant = { workspaceId: uuid('workspace_id').notNull() };
const versioning = { rowVersion: integer('row_version').notNull().default(0), eventSeq: integer('event_seq').notNull().default(0) };
const stamps = { createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
                 updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow() };

export const deliverables = pgTable('deliverables', {
  id: uuid('id').primaryKey().defaultRandom(), ...tenant,
  projectId: uuid('project_id').notNull(),
  taskId: uuid('task_id'),
  payableEditorId: uuid('payable_editor_id'),
  name: text('name').notNull(),
  currentVersionId: uuid('current_version_id'),
  status: reviewStatus('status').notNull().default('draft'), // mirrors current version
  isArchived: boolean('is_archived').notNull().default(false),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }), // 'delivered' = not null; reopen clears it (audited)
  ...versioning, ...stamps,
}, (t) => [
  unique('deliverables_ws_id').on(t.workspaceId, t.id),
  foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [projects.workspaceId, projects.id] }),
  foreignKey({ columns: [t.workspaceId, t.taskId], foreignColumns: [tasks.workspaceId, tasks.id] }),
  index('deliverables_project').on(t.workspaceId, t.projectId, t.updatedAt),
]);

export const versions = pgTable('versions', {
  id: uuid('id').primaryKey().defaultRandom(), ...tenant,
  deliverableId: uuid('deliverable_id').notNull(),
  versionNumber: integer('version_number').notNull(),
  uploadedBy: uuid('uploaded_by').notNull(),
  processingStatus: processingStatus('processing_status').notNull().default('uploading'),
  reviewStatus: reviewStatus('review_status').notNull().default('draft'),
  isClientVisible: boolean('is_client_visible').notNull().default(false),
  originalKey: text('original_key').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  fpsNum: integer('fps_num'), fpsDen: integer('fps_den'),
  durationFrames: integer('duration_frames'),
  ptsOffsetMs: integer('pts_offset_ms').notNull().default(0),
  width: integer('width'), height: integer('height'),
  contentSha256Partial: text('content_sha256_partial'),
  ...versioning, ...stamps,
}, (t) => [
  unique('versions_ws_id').on(t.workspaceId, t.id),
  uniqueIndex('versions_number').on(t.deliverableId, t.versionNumber),
  foreignKey({ columns: [t.workspaceId, t.deliverableId], foreignColumns: [deliverables.workspaceId, deliverables.id] }),
]);

export const reviewRequests = pgTable('review_requests', {
  id: uuid('id').primaryKey().defaultRandom(), ...tenant,
  projectId: uuid('project_id').notNull(),
  deliverableId: uuid('deliverable_id').notNull(),
  versionId: uuid('version_id').notNull(),
  stage: reviewStage('stage').notNull(),
  rule: approvalRule('rule').notNull().default('any'),
  isFinal: boolean('is_final').notNull().default(false),
  status: requestStatus('status').notNull().default('open'),
  requestedBy: uuid('requested_by').notNull(),
  message: text('message'),
  dueAt: timestamp('due_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  ...versioning, ...stamps,
}, (t) => [
  unique('rr_ws_id').on(t.workspaceId, t.id),
  foreignKey({ columns: [t.workspaceId, t.versionId], foreignColumns: [versions.workspaceId, versions.id] }),
  uniqueIndex('rr_one_open_per_version').on(t.versionId).where(sql`${t.status} = 'open'`),
  index('rr_project_status').on(t.workspaceId, t.projectId, t.status),
]);

export const reviewRequestReviewers = pgTable('review_request_reviewers', {
  id: uuid('id').primaryKey().defaultRandom(), ...tenant,
  requestId: uuid('request_id').notNull(),
  userId: uuid('user_id'),            // member or client
  guestEmail: text('guest_email'),    // lowercased; guests matched after OTP verification
  state: reviewerState('state').notNull().default('pending'),
  ...stamps,
}, (t) => [
  foreignKey({ columns: [t.workspaceId, t.requestId], foreignColumns: [reviewRequests.workspaceId, reviewRequests.id] }),
  uniqueIndex('rrr_user').on(t.requestId, t.userId).where(sql`${t.userId} is not null`),
  uniqueIndex('rrr_guest').on(t.requestId, t.guestEmail).where(sql`${t.guestEmail} is not null`),
  // CHECK exactly one of user_id / guest_email — add via sql migration
]);

export const reviewDecisions = pgTable('review_decisions', {
  id: uuid('id').primaryKey().defaultRandom(), ...tenant,
  requestId: uuid('request_id').notNull(),
  reviewerId: uuid('reviewer_id').notNull(),          // review_request_reviewers.id
  decision: text('decision', { enum: ['approve', 'request_changes'] }).notNull(),
  reason: text('reason'),
  decidedByKind: text('decided_by_kind', { enum: ['member', 'client', 'guest'] }).notNull(),
  decidedById: uuid('decided_by_id').notNull(),       // user id or guest_identity id
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('rd_once').on(t.requestId, t.reviewerId)]); // immutable: app DB role has no UPDATE/DELETE grant

export const comments = pgTable('comments', {
  id: uuid('id').primaryKey().defaultRandom(), ...tenant,
  versionId: uuid('version_id').notNull(),
  parentId: uuid('parent_id'),
  audience: commentAudience('audience').notNull(),
  frame: integer('frame'), frameEnd: integer('frame_end'),
  body: jsonb('body').notNull(), plainText: text('plain_text').notNull(),
  authorUserId: text('author_user_id'), guestIdentityId: text('guest_identity_id'), // CHECK: exactly one is set
  resolvedAt: timestamp('resolved_at', { withTimezone: true }), resolvedBy: uuid('resolved_by'),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...stamps,
}, (t) => [
  foreignKey({ columns: [t.workspaceId, t.versionId], foreignColumns: [versions.workspaceId, versions.id] }),
  index('comments_version').on(t.versionId, t.frame),
]);

export const uploadSessions = pgTable('upload_sessions', {
  id: uuid('id').primaryKey().defaultRandom(), ...tenant,
  userId: uuid('user_id').notNull(),
  intent: text('intent', { enum: ['new_version', 'new_deliverable', 'project_file'] }).notNull(),
  targetDeliverableId: uuid('target_deliverable_id'),
  newDeliverableName: text('new_deliverable_name'),
  projectId: uuid('project_id').notNull(),
  objectKey: text('object_key').notNull(),
  s3UploadId: text('s3_upload_id').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  reservationId: uuid('reservation_id').notNull(),
  status: text('status', { enum: ['open', 'completing', 'completed', 'aborted', 'expired'] }).notNull().default('open'),
  resultVersionId: uuid('result_version_id'),
  resultProjectFileId: uuid('result_project_file_id'),
  // A7a additions: taskId, folderName, isClientVisible, fileName (sanitised, never in the key), contentType (canonical, from the extension),
  // partSizeBytes, partialHash (stored, untrusted), projectFileKind, failureCode, storageCleanedAt. s3UploadId is nullable until `started`.
  // upload_reservations.id = upload_sessions.id; upload_reservations.upload_id is unused (nullable).
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  ...stamps,
});

export const outboxEvents = pgTable('outbox_events', {
  id: bigint('id', { mode: 'bigint' }).primaryKey().generatedAlwaysAsIdentity(), ...tenant, // monotonic, index-ordered polling
  type: text('type').notNull(), schemaVersion: integer('schema_version').notNull().default(1),
  aggregateType: text('aggregate_type').notNull(), aggregateId: uuid('aggregate_id').notNull(), aggregateSeq: integer('aggregate_seq').notNull(),
  actor: jsonb('actor'), payload: jsonb('payload').notNull(),
  status: text('status', { enum: ['pending', 'claimed', 'published', 'dead'] }).notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  claimedUntil: timestamp('claimed_until', { withTimezone: true }),
  lastError: text('last_error'),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('outbox_pending').on(t.nextAttemptAt).where(sql`${t.status} in ('pending','claimed')`)]); // partial index

export const processedEvents = pgTable('processed_events', {
  consumer: text('consumer').notNull(), eventId: bigint('event_id', { mode: 'bigint' }).notNull(),
  processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('processed_once').on(t.consumer, t.eventId)]);

export const idempotencyKeys = pgTable('idempotency_keys', {
  ...tenant, actorId: uuid('actor_id').notNull(), key: uuid('key').notNull(),
  requestHash: text('request_hash').notNull(), status: text('status', { enum: ['in_progress', 'completed'] }).notNull().default('in_progress'), responseStatus: integer('response_status'), responseBody: jsonb('response_body'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('idem_unique').on(t.workspaceId, t.actorId, t.key)]);
```
### 7.2b Additional constraints (raw SQL in the migration; Drizzle's builder lacks DEFERRABLE)

```sql
ALTER TABLE versions     ADD CONSTRAINT versions_ws_deliv_id UNIQUE (workspace_id, deliverable_id, id);
ALTER TABLE deliverables ADD CONSTRAINT deliverables_ws_proj_id UNIQUE (workspace_id, project_id, id);
-- current version must belong to this deliverable
ALTER TABLE deliverables ADD CONSTRAINT deliverables_current_version_fk
  FOREIGN KEY (workspace_id, id, current_version_id) REFERENCES versions (workspace_id, deliverable_id, id)
  DEFERRABLE INITIALLY DEFERRED;
-- request's project/deliverable/version must be consistent (replaces the single-column version FK above)
ALTER TABLE review_requests ADD CONSTRAINT rr_version_consistent
  FOREIGN KEY (workspace_id, deliverable_id, version_id) REFERENCES versions (workspace_id, deliverable_id, id);
ALTER TABLE review_requests ADD CONSTRAINT rr_deliverable_project_consistent
  FOREIGN KEY (workspace_id, project_id, deliverable_id) REFERENCES deliverables (workspace_id, project_id, id);
ALTER TABLE review_request_reviewers ADD CONSTRAINT rrr_ws_req_id UNIQUE (workspace_id, request_id, id);
ALTER TABLE review_decisions ADD CONSTRAINT rd_request_fk
  FOREIGN KEY (workspace_id, request_id) REFERENCES review_requests (workspace_id, id);
ALTER TABLE review_decisions ADD CONSTRAINT rd_reviewer_fk
  FOREIGN KEY (workspace_id, request_id, reviewer_id) REFERENCES review_request_reviewers (workspace_id, request_id, id);
ALTER TABLE comments ADD CONSTRAINT comments_ws_ver_id UNIQUE (workspace_id, version_id, id);
ALTER TABLE comments ADD CONSTRAINT comments_parent_fk
  FOREIGN KEY (workspace_id, version_id, parent_id) REFERENCES comments (workspace_id, version_id, id);
```
Every table in §7.1 also carries the `(workspace_id, x_id)` composite FKs to its parents. A schema test enumerates all `*_id` columns and fails if any lacks a composite FK.

(`projects`, `tasks` gain `unique(workspace_id, id)`; `share_links`, `guest_identities`, `project_files`, `notifications`, `email_deliveries` follow the same pattern.)

### 7.3 DB roles (Phase 4.5)
`app_migrator` (DDL) and `app_runtime` (DML). `app_runtime` has no `UPDATE/DELETE` on `audit_logs`, `review_decisions`, `editor_ledger_entries`. Scheduled in **A4**; test helpers that must delete audit rows use the migrator connection.

### 7.4 Data migration decision

**Recommended (locked, D14): wipe and re-seed.** The current data is test content (placeholder titles, test scripts, 38 one-version assets). Steps: export nothing → drop dev/staging DB → run migrations → run `pnpm db:seed` (new seed with realistic names: workspace "Starship Studio", client "Nimbus Foods", project "Spring Launch", tasks "Hero film 60s", "Reel 1 – 9:16"; users Owner, PM, Editor, Scriptwriter, Client; one deliverable with v1–v2 and a closed review history) → delete orphaned R2 objects under the workspace prefix.

**Only if real pilot data must be kept** (requires owner sign-off), run in one migration per step with a dry-run report first:
1. `video_assets` → `deliverables` (same UUIDs). Assets whose type is reference/raw → insert into `project_files` (same UUID), delete from deliverables.
2. `video_versions` → `versions` (same UUIDs); `version_number` = row_number by `created_at` per deliverable; `processing_status` from old status (`ready`→ready, `transcoding`→processing, `failed`→failed); `review_status` = `draft` (no trustworthy review history), except versions with a recorded approval → `approved`.
3. `video_comments` → `comments` (same UUIDs): `version_id` unchanged (UUIDs preserved); `audience` from old `visibility`; `frame = round(timestamp_ms/1000 * fps_num/fps_den)`.
4. `video_annotations`: no FK value changes (UUIDs preserved); re-point FK constraints to new tables.
5. `tasks`: set `deliverables.task_id` where old asset had a task link; tasks in "In review" without an open request → `in_progress`.
6. `share_links`: map old folder/asset scope to `scope_type/scope_id`; links whose scope contains no client-visible version → `revoked` with reason `migration_empty_scope`; old `revoked` text flags → `status`.
7. Notifications: truncate (they're display-only today).
8. Verify: counts per table, FK integrity, random sample URL resolution.

---

## 8. Flow contracts — Phase 4.5 scope

Universal: entry class rules (§5.1) · scoped repository · `authorize` · domain transition with `expectedRowVersion` · idempotency key on creates · one transaction (§6.1) · post-commit realtime invalidation (§6.3).

### F1 Sign in
- **Actors:** anyone (public entry). **Checks:** OTP 6 digits, 10 min TTL, 5 attempts; magic link single-use 15 min; callback URL in `trustedOrigins`; 2FA if enforced.
- **Effects:** host-only session cookie (no `Domain=`; control plane and each workspace host keep their own session, moved between hosts by the one-time handoff); audit `auth.signed_in{method}`.
- **Errors:** expired/used token → in-app page `/auth/link-expired` with "Send a new link" (never marketing site). Multi-workspace user → picker. Client → `/portal`.
- **Tests:** link reuse fails gracefully; redirect to foreign slug rejected; OTP lockout.

### F2 Upload (intent → session → complete → process)
- **Actors:** editor (assigned to project), PM, owner. **Preconditions:** project active; not read-only; intent chosen; for `new_version` the deliverable exists and is not archived.
- **Initiate:** `POST /uploads` `{intent, projectId, targetDeliverableId?|newDeliverableName?, fileName, size, mime, partialHash}` → checks quota reservation, size cap, MIME/extension allowlist, deliverable not `delivered`/archived; returns `{sessionId, objectKey, duplicateSuggestion?}`. The **server fixes the object key** (`workspaces/{workspaceId}/uploads/{sessionId}/original`; object keys never contain version numbers or client file names, and versions store `original_key`); the client never chooses it. Duplicate suggestion when filename similarity ≥ 0.8 or identical `partialHash` within project.
- **Transfer (Uppy 6, `signRequest` mode):** Uppy performs the S3 multipart calls itself against R2 using signed requests. `POST /uploads/{id}/sign` receives each request Uppy wants signed and **allowlists only multipart operations** (CreateMultipartUpload, UploadPart, ListParts, CompleteMultipartUpload, AbortMultipartUpload) for **that session's exact key**; any other key/bucket/operation, a non-`open` session, or parts beyond the reserved size → 403. The agent must read the Uppy 6 docs for the **installed minor** (Context7) before wiring this; if `signRequest` cannot meet the allowlist, fall back to a thin custom chunked uploader against the same session endpoints. The S3 `uploadId` is recorded on the session via `POST /uploads/{id}/started {uploadId}` (validated by `ListParts` on the session key). Resume after restart: `GET /uploads/{id}` returns session state plus `ListParts`; Golden Retriever is a convenience only.
- **Complete:** after Uppy's CompleteMultipartUpload succeeds the client calls `POST /uploads/{id}/complete` (idempotent §6.7). Server locks the session (`open → completing`), verifies the finalized object with `HeadObject` (exists, size = declared), then creates the version (`version_number` under the deliverable lock), reconciles the reservation, closes the session, enqueues transcode, and moves the task `backlog|changes_requested → in_progress`. Object not finalized → `409 UPLOAD_NOT_FINALIZED`. A janitor job aborts multiparts of expired sessions (plus an R2 lifecycle rule). Completion does **not** supersede anything (D7).
- **Processing:** worker sets `processing_status=ready` (or `failed`). On ready, one transaction: set `current_version_id`; supersede the open request on the previous current version and mark that version `superseded` unless it is `approved` (D7); `recomputeTaskStatus` (§4.3); outbox `version.ready` → uploader Inbox "v3 is ready — Request review". On failed: nothing is superseded, the previous review continues, uploader notified.
- **Tests:** two uploads with intent new_version → one deliverable, v1, v2; project file never appears in review surfaces; resume after reload continues from server parts; duplicate completion returns the same version; quota exceeded refused before upload.

**A7a contract (approved):** routes are under `/api/v1/workspace/uploads`: `POST /` (requires `Idempotency-Key`), `POST /:id/sign`, `POST /:id/started`, `GET /:id`, `POST /:id/complete` (body `{}`; idempotent through the session status, no header), `POST /:id/abort` (idempotent; allowed in a read-only workspace). An upload creates no version or deliverable row before complete. A deliverable may exist earlier as a planned video, created by its own command. Complete creates the deliverable (new_deliverable) and the version, assigns `version_number`, and writes the transcode request in one transaction. Complete is three steps: claim (short tx, `open → completing`, stale after 60 s), `HeadObject` outside any transaction, commit (locks project, deliverable, session, then versions and task, and re-validates). Each signed URL lives about 10 minutes, apart from the 24 h session TTL. New error codes: `UPLOAD_NOT_OPEN`, `UPLOAD_EXPIRED` (403 on sign, 410 on complete), `UPLOAD_KEY_NOT_ALLOWED`, `UPLOAD_OPERATION_NOT_ALLOWED`, `UPLOAD_ID_MISMATCH`, `PART_OUT_OF_RANGE`, `UPLOAD_ALREADY_STARTED` (409), `UPLOAD_ID_INVALID` (422), `UPLOAD_NOT_FINALIZED` (409), `UPLOAD_COMPLETING` (409, `Retry-After: 2`), `UPLOAD_COMPLETED` (409), `UPLOAD_SIZE_MISMATCH` and `UPLOAD_TYPE_MISMATCH` (422, the object is deleted and the session aborted), `UNSUPPORTED_MEDIA_TYPE` (422), `TOO_MANY_OPEN_UPLOADS` (429, 10 per user), `TASK_CLOSED` (409, initiate for a delivered or archived task), `DELIVERABLE_DELIVERED` and `DELIVERABLE_ARCHIVED` (409 on complete when the target moved on after the session began; the session returns to `open`). A transient failure after the claim (storage error, failed commit) also returns the session to `open`; the 60 s stale reclaim is the fallback. File names are sanitised (length, no path separators or control characters) and downloads use `Content-Disposition` with `filename*`. The janitor deletes only keys derived from the stored session key under `workspaces/{ws}/uploads/{id}/`. Until A8, the transcode request is a row in the old `outbox_events` (`version.transcode_requested`) drained by a worker relay; A8 replaces the table and the relay, not the call site.

### F3 Request review
- **Actors:** internal stage — assignee editor (own deliverable/task), PM, owner. Client stage — PM, owner.
- **Preconditions:** version `processing_status=ready`; no open request; internal stage: `review_status=draft`; client stage: `review_status=internal_approved` (or `draft` when `requireInternalReview` is off), and ≥1 client reviewer (user grant or guest email).
- **Checks:** reviewers have project access (members/clients) — guests are emails on the client stage; uploader cannot be listed as reviewer.
- **Effects (tx):** request + reviewers; version `in_review`; task `in_review`; audit; outbox `review.requested`. **Async:** Inbox items + immediate email to reviewers.
- **Tests:** comment/annotation never creates a request; editor cannot start client stage (403); second open request on same version → 409.

### F4 Comment / annotate
- **Actors:** per matrix §5.6. **Defaults:** D9. **Checks:** client/guest cannot post `internal`; frame within `0..duration_frames`; annotation coordinates normalized `0..1`.
- **Effects:** comment row; outbox `comment.created` → mention notifications (5–10 min read-suppressed email); a request's requester sees a grouped Inbox item ("6 comments on Hero film v3").
- **Tests:** guest `internal` → 403; client never receives internal comments on a client-visible version.

### F5 Decide (approve / request changes)
- **Actors:** eligible assigned reviewer on the open request (§5.6), never the uploader.
- **Preconditions:** request `open`; version is the request's version; `expectedRowVersion` matches; request_changes requires ≥1 open comment by this reviewer on this version **or** a reason.
- **Effects (tx, §6.1):** decision; rule evaluation (§4.2); on completion → version/deliverable/task transitions; if `is_final` and approved → ledger earning; audit; outbox `review.decided` (+ `review.completed`). **Async:** Inbox + immediate email to uploader, assignee, requester; on internal approval with client stage pending → PM Inbox "Send to client".
- **Tests:** editor/uploader → 403; concurrent approve vs request_changes on ANY → exactly one wins, other gets 409; ALL with 2 reviewers needs both; earning created once under retries.

### F6 Send to client
- **Actors:** PM, owner. **Preconditions:** D2 satisfied; at least one recipient: client users with grant and/or guest emails.
- **Single command:** set `is_client_visible=true` on the version · create client-stage request (`is_final=true`) with reviewers · create or reuse share link (scope = deliverable, mode review, perms) when guest emails are present · audit · outbox `delivery.sent_to_client` → emails with link/portal deep link.
- **Checks:** a link can't be created for a scope containing zero client-visible versions (`422 EMPTY_SCOPE`).
- **Tests:** client sees exactly that version; internal sibling versions hidden; making it internal again removes it on next request.

### F7 Guest review via share link
- **Entry:** token (hashed lookup), passcode (argon2), status active, not expired → name + email → signed guest session cookie `{guestId, linkId, scope, exp}` named `cs_guest_{linkId}` with `Path` scoped to that link's route, so two links open in two tabs never overwrite each other (rate limited per IP/link).
- **Comment:** allowed if `can_comment` (unverified email shown as "unverified").
- **Decide:** requires `can_approve` + OTP-verified email + email is a reviewer on the open client-stage request (D10).
- **Tests:** revoked link → every route incl. playlists 401 for new authorizations; guest with valid link but email not assigned → cannot decide; verification OTP lockout.

### F8 Deliver
- **Actors:** PM, owner. **Preconditions:** final request approved; task `approved`.
- **Effects:** task `delivered`; `deliverables.delivered_at` set; optional enable original download on link/portal; audit; outbox → client notified "Final files ready". Download authorizations audited as `asset.download_authorized` (not "downloaded").

### F9 Kanban / task transitions
- Drag between columns calls `POST /tasks/{id}/transition {toStatusId, expectedRowVersion}`; reorder calls `POST /tasks/{id}/reorder {beforeId?, afterId?}` (fractional index). System-only targets return `409 SYSTEM_TRANSITION` + `{flow: 'request_review'}` → UI opens that dialog or snaps back with reason. Optimistic UI with rollback on 4xx.
- **Tests:** editor drag to Approved → snap-back + message; two users moving the same card → second gets `STALE_RESOURCE`; keyboard drag works; state persists after reload.

### F10 Inbox
- **Sources:** notification consumer only. Types (4.5): `review_requested`, `review_decided`, `changes_requested`, `version_ready`, `version_failed`, `comment_mention`, `comments_grouped`, `task_assigned`, `send_to_client_ready`, `delivered`, `payout_*`, `billing_*`. **Added in A8 (not in the list above):** `review_closed` (a request you still had a pending seat on was cancelled or superseded), `payable_editor_missing` (a final approval paid nothing for `no_payee` or `no_rate`), `no_eligible_reviewers` (nobody left who can decide). "The PM" of a PM item is the requester if they are an owner or PM, else the PMs assigned to the project, else every owner. Recipients are re-checked when the consumer runs (`loadPolicyContext` + `authorize(view)`) and the text is written for the recipient's audience: a client never sees an internal state, and people appear by name only (D1). The actor never notifies themselves. Guests get no Inbox row or email in A8; B6 sends link emails from the send-to-client command.
- **Tabs:** Needs my review (open requests where I'm pending reviewer — computed live, not from notification rows) · Mentions · Assigned to me · Updates.
- **Item:** actor, sentence with linked objects, project, time, primary action (from `_perm` of the target), mark read/unread, archive. Open = mark read + deep link + cancel pending email. Grouping by `group_key` within 10 min.
- **Access re-check at open:** target no longer accessible → "This item is no longer available".
- **Tests:** reading within delay window cancels the email; cross-tab read sync; no notification for inaccessible targets.

### F11 Manual billing console (platform admin)
- Table of workspaces: plan, setup fee status, latest usage snapshot (GB), included, status, amount due (manual), actions: record payment, record setup fee paid/waived, set status `past_due`/`read_only`/`active`, extend grace. All audited. Read-only enforcement (§5.7) works end-to-end from manual status changes. Automated metering/webhooks are Phase 7. The plan price the owner pays is `planConfig.priceCents` and `currency`, set from the platform workspace settings; while it is unset, payment answers `409 PLAN_PRICE_NOT_SET`. The owner pays an invoice: the amount stored on the invoice, never one from the request.
- **Storage purchases:** `gigabytes` (1–1000) × `planConfig.storagePricePerGbCents` (`409 STORAGE_PRICE_NOT_SET` while unset). The invoice records `storage_gb`; at most 3 may be unpaid (`409 STORAGE_INVOICE_LIMIT`). Storage is optional, so its invoices are outside the grace check and `invoice.payment_failed`.
- **Payment confirmation:** `invoice.paid` must carry the invoice's amount and currency, else nothing changes and the mismatch is audited. The invoice is marked paid once, its storage added once, in one transaction. It restores a workspace only when no other plan invoice is overdue (one a platform admin gave more time counts from that date on), and never lifts an admin lock (`workspaces.lock_source` = `overdue` or `admin`).

### F12 Payout accrual & settlement
- Earning only via F5 final approval (D6). Editor "Owed now" lists contributing deliverables. Settlement per D13.

---

## 9. Media pipeline & playback timing

### 9.1 Review proxy (CFR) and timing metadata
- `ffprobe -show_streams -show_format -of json` → store `fps_num/fps_den` from `r_frame_rate` (or `avg_frame_rate` if VFR detected), `start_time` → `pts_offset_ms`, width/height, duration.
- HLS ladder encoded as **constant frame rate** at the source rational rate (`-fps_mode cfr -r {num}/{den}`), `-start_at_zero` / output timestamps normalized so proxy frame 0 = source frame 0; 2-second GOP aligned to segment boundaries.
- `duration_frames = round(duration_s * num/den)`.
- **VFR detection and clamping:** treat the source as VFR when `|r_frame_rate − avg_frame_rate| / avg_frame_rate > 0.01`. For VFR (phone footage often reports bogus rates like 600/1 or 90000/1) use `avg_frame_rate` snapped to the nearest standard rate {24000/1001, 24, 25, 30000/1001, 30, 50, 60000/1001, 60}. **Clamp the proxy rate to ≤ 60 fps**; reject sources whose snapped rate cannot be determined with a clear error rather than transcoding at an absurd rate. The original's probed timing is stored unchanged.

### 9.2 Player timing (Phase 4.5 — "±1 frame")
- hls.js for playback; `requestVideoFrameCallback` where available reads `metadata.mediaTime` (frame presentation timestamp) → `frame = round(mediaTime * num / den)`; fallback to `timeupdate`/`currentTime` where rVFC is unavailable → `frame = floor(currentTime * num / den + 1e-6)` (`currentTime` is anywhere inside a frame, so rounding would report the next one).
- Seeks target frame centre: `t = (frame + 0.5) * den / num`.
- Comments store `frame` (integer, source-aligned) — never floating seconds.
- Timecode display: non-drop-frame `HH:MM:SS:FF` in 4.5. Drop-frame, VFR sources, frame stepping, WebCodecs-based exact stepping → `FUTURE_REVIEW_PRO.md`.
- **Validation (4.5):** fixture files with burned-in frame numbers at 23.976, 25, 29.97, 30 fps; automated Playwright test on **Chromium in CI**: seek to N, capture canvas, compare the burned-in number → |error| ≤ 1. Safari/WebKit (native HLS, and headless Linux WebKit lacks H.264/AAC) is a **manual pre-release checklist**, not a CI gate.

### 9.3 Worker security boundary
- Container runs as `node:node`, read-only root FS except `/tmp/transcode`; CPU/memory limits (CONTEXT); per-job timeout (e.g. 4× media duration, max 2 h); `ulimit` on file size.
- FFmpeg invoked with `-protocol_whitelist file,pipe` (prevents crafted playlists/concat inputs from fetching URLs) and explicit demuxer selection after ffprobe validation; reject inputs whose probed format/codec is not on the allowlist (container: mp4, m4v, mov, mxf, mkv, webm, avi, mts, m2ts; video: h264, hevc, prores, dnxhd, vp9, av1; audio: aac, pcm, mp3, opus).
- Worker DB role limited to its tables; network egress only to Postgres, Redis, R2.
- Idempotent jobs: output prefix `workspaces/{workspaceId}/derived/{versionId}/{pipelineVersion}/`; re-runs overwrite the same prefix; DB writes keyed by `(version_id, pipeline_version)`.
- Concurrency: max 1 transcode per CPU core allocated (CONTEXT `cpus: 1.5` → 1 concurrent job); queue priority: short files first.

---

### 9.4 Playback authorization (HLS)
- Playlists (`.m3u8`) and segments are **never public**. The browser requests playlists from `GET /playback/{versionId}/master.m3u8` on the API; the server runs `authorize(view)` and returns a playlist **rewritten at request time** so each segment/key URL is a short-lived (≤ 15 min) presigned R2 URL (or a token verified by an edge Worker, if CONTEXT.md already defines one — keep that scheme as long as it meets these rules). Media bytes are served by R2/CDN, **not proxied through Fastify**.
- Live/ongoing playback re-requests the playlist before token expiry; revocation therefore takes effect within one token TTL (§5.8), and new authorizations are denied immediately.
- Derived objects live under non-guessable prefixes (`workspaces/{workspaceId}/derived/{versionId}/{pipelineVersion}/`) in a private bucket; no static `.m3u8` is ever served from a public path.

## 10. Technology stack (pin majors in pnpm `catalog:`)

Kept from CONTEXT: Turborepo, pnpm, Next.js App Router, Fastify, Drizzle, Postgres 16, Redis 7, BullMQ, Socket.IO + Redis adapter, Hocuspocus, hls.js 1.x, FFmpeg, R2/MinIO, Better Auth, Tailwind v4, shadcn/ui, TanStack Query v5, Puck, Excalidraw.

| Concern | Library (major) | Decision notes |
|---|---|---|
| Identity & workspace membership | **better-auth 1.x** + `organization`, `twoFactor`, `emailOTP`, `magicLink` plugins | Organization = workspace; org roles = workspace roles. Project membership, client grants, reviewer assignments, link permissions live in `@repo/authz` tables — org membership never implies project visibility. |
| Resource authorization | `@repo/authz` (internal) | §5 |
| State machines | `@repo/domain` typed tables | XState not used in 4.5 |
| API contracts | **zod** + `fastify-type-provider-zod` + `@fastify/swagger` → **openapi-typescript** + **openapi-fetch** | One source of request/response types |
| Server state | **@tanstack/react-query 5** | invalidation via §6.3 |
| Tables / long lists | **@tanstack/react-table 8**, **@tanstack/react-virtual 3** | |
| URL state | **nuqs 2** | tabs, filters, `f`, `c` params |
| Forms | **react-hook-form 7** + `@hookform/resolvers` (zod) | |
| Uploads | **Uppy 6** (`@uppy/core`, `@uppy/aws-s3` in `signRequest` mode, `@uppy/dashboard`), optional `@uppy/golden-retriever` | Uppy 6 rewrote `@uppy/aws-s3`; do not follow Uppy ≤5 examples. Server-side `upload_sessions` is the source of truth. |
| Kanban DnD | **@dnd-kit/core 6** + **@dnd-kit/sortable 10** + `@dnd-kit/utilities` | Stable, widely deployed API with keyboard sensor. The newer `@dnd-kit/react` API is a later migration, not mixed in. |
| Ordering | **fractional-indexing 3** | |
| Rich text (comments in 4.5, chat in 5) | **TipTap 3** (`@tiptap/react`, `@tiptap/starter-kit`, `@tiptap/extension-mention`, `@tiptap/suggestion`, `@tiptap/extension-placeholder`) | See §10.1 |
| Docs (Phase 6) | **BlockNote ≥ 0.39** MPL packages only | |
| Email | **react-email** + provider (Confirmable #1) | |
| UI primitives | shadcn/ui (Radix), **sonner**, **cmdk** (Phase 5), **lucide-react** | |
| Observability | **@sentry/nextjs**, **@sentry/node**, **pino** | |
| Testing | **vitest**, **@playwright/test**, **testcontainers** | |

### 10.1 One TipTap/ProseMirror version across Chat, comments and Docs
- BlockNote **0.57.1 is already installed** (scripts editor, a Phase 6 feature). Keep it as-is: do not extend the scripts feature or add BlockNote surfaces before Phase 6. Derive the pin from it: pin all `@tiptap/*` packages to the minor BlockNote's lockfile resolves (currently 3.35.x) in the pnpm catalog. Before adding any TipTap surface (comment composer, chat), run `npm view @blocknote/core@0.57.1 dependencies peerDependencies`, confirm `@hocuspocus/provider` 4.x satisfies BlockNote's peer range, and report the result.
- Add `pnpm.overrides` for `@tiptap/core`, `@tiptap/pm`, `prosemirror-model`, `prosemirror-state`, `prosemirror-view`, `prosemirror-transform`, `yjs`, `y-prosemirror` → single versions. CI check: `pnpm why prosemirror-model` must list one version.
- `@hocuspocus/provider`: use the major allowed by the installed `@blocknote/core` peer range; do not force a newer major ahead of BlockNote.
- Chat/comment composer is **non-collaborative** TipTap (keeps `UndoRedo`); collaborative docs use BlockNote's collaboration setup (no standalone undo extension).
- Shared nodes (mention, reference card) defined once in `packages/ui/editor-nodes` and registered in both editors.

---

## 11. UI guardrails (eliminating "slop")

### 11.1 Layout shell (every authenticated page)
```
┌ Rail 56px ┬──────────────── Header 48px: breadcrumb · page actions · search · inbox · avatar ┐
│ icons +   ├────────────────────────────────────────────────────────────────────────────────┤
│ tooltips  │ <PageHeader title status meta primaryAction secondaryActions tabs/>           │
│           │ <PageBody max-w (list: 1280px, detail: fluid, reader: 760px) px-6 py-6>       │
│           │   content  [optional <SidePanel w-[360px]> for detail/context]                │
└───────────┴────────────────────────────────────────────────────────────────────────────────┘
```
- Layout sizes are **Tailwind v4 `@theme` tokens** in `packages/ui/theme.css` (`--spacing-rail: 3.5rem`, `--spacing-header: 3rem`, `--spacing-sidepanel: 22.5rem`, `--container-reader: 47.5rem`, `--container-list: 80rem`); the pixel values in the diagram are those tokens. Components use `w-sidepanel`, `h-header`, etc. — never `w-[360px]`; the arbitrary-value ban (§11.3) applies to `packages/ui` too.
- One `<PageHeader>` per page; **exactly one** `primaryAction` (accent color). Secondary actions are ghost/outline buttons or in an overflow menu.
- Read-only workspace → `<ReadOnlyBanner>` under header on every page.

### 11.2 Mandatory primitives (`@repo/ui`; raw HTML buttons/inputs forbidden in apps)
`AppShell`, `PageHeader`, `Section`, `DataTable` (TanStack), `Card`, `StatusBadge`, `UserChip` (name + role, never email for client views), `VersionStack`, `Timecode`, `EmptyState`, `ErrorState`, `LoadingSkeleton` (variants: table, cards, detail, player), `NoAccessState`, `ReadOnlyBanner`, `ConfirmDialog`, `ActionButton` (renders from `_perm`), `InboxItem`, `FormField`, `Toast` (sonner).

### 11.3 Tokens and rules
- **Colours, type, radii, icons and layout:** `.planning/design-system/DESIGN_SYSTEM.md`, whose §12 is the rule for new screens. Timecodes and numbers use `tabular-nums`.
- **Lint:** forbid arbitrary Tailwind values (`[...]`), raw hex colors, inline styles in `apps/web` (ESLint + `eslint-plugin-tailwindcss` / custom rule); forbid `role ===` checks in components (`no-restricted-syntax`).
- **States:** every data view renders exactly one of `LoadingSkeleton | ErrorState | NoAccessState | EmptyState | content`. `EmptyState` = icon + one sentence of what will appear + the single action that fills it (or none if the user can't act).
- **Copy:** sentence case, verbs on buttons ("Request review", "Send to client"), no marketing text, no placeholder names, no internal IDs shown.
- **Motion:** 150–200ms ease-out for overlays; no decorative animation.

### 11.4 Screen definitions of done
The three critical surfaces — **Deliverables list, Version review, Inbox** — ship with all seven captures (populated, empty, loading, error, no-access, read-only, mobile 390 px). Every other screen ships populated plus the 1–2 states that matter for it (e.g. empty, or read-only). The agent posts them at each checkpoint.

### 11.5 Key screens (4.5)
- **Deliverables list:** one row per deliverable — name, `VersionStack` (v3 · 3), status badge, last activity, primary row action from `_perm`.
- **Version page:** player left, one scrolling `SidePanel` right: comments, then details, then versions, no tabs; the primary action by role/state sits in the action row under the player, not in the header (editor draft → *Request review*; reviewer → *Approve* + *Request changes*; PM after internal approval → *Send to client*).
- **Project page:** two tabs, `Normal` and `Canvas`; the strip shows once Canvas works. `Normal` is one scrolling page: Edited, Raw, Script.
- **Inbox:** two-pane (list + preview), tabs per F10.
- **Kanban:** on Tasks (`/tasks`), not on the project page; columns from workflow statuses; system-only columns show a lock icon with tooltip.

---

## 12. Gate 1 certification

### 12.1 End-to-end scenario (Playwright, seeded users Owner, PM, Editor, Client, plus a Guest email)
1. PM creates project + task "Hero film 60s" assigned to Editor → Editor Inbox "Assigned to me".
2. Editor uploads `hero_v1.mov` (new deliverable) → v1 processing → ready; no reviewer notified.
3. Editor requests internal review (PM) → task `in_review`; PM "Needs my review".
4. Editor calls approve API → 403. Editor's page shows no decision buttons.
5. PM comments at frame 768 (no drawing until Phase 5.5); requests changes → task `changes_requested`; Editor notified.
6. Editor uploads v2 as new version → same deliverable; v1 history intact.
7. Editor requests review → PM approves (internal, not final) → PM Inbox "Send to client".
8. PM sends to client: Client (portal) + Guest email (link) → both see only v2.
9. Guest comments (unverified) → allowed; Guest tries approve without OTP → refused; verifies OTP → approves → request approved (ANY) → task `approved` → one ledger earning.
10. PM delivers → Client notified; download authorized and audited.
11. Repeat step 9's decision via retry and from a second tab → no duplicate earning, `REQUEST_CLOSED`.
12. Throughout: every audit entry has actor/target/before→after; other open tabs update without reload.

### 12.2 Test matrix (must pass)
Generated permission matrix (roles × actions × states) · tenant fuzz (cross-workspace IDs → 404) · projection snapshots (forbidden keys) · concurrency (decide race, stale task move) · idempotency (create retries, upload complete, webhook replay) · relay (crash after claim → redelivered once; poison event → dead + alert) · realtime eviction on membership removal across 2 instances · read-only allowlist · timing fixtures (±1 frame) · query-count constancy for list endpoints.

---

## 13. Agent operating rules

1. Work only on the current roadmap milestone. Do not start items from `FUTURE_*.md`.
2. Before coding a milestone: list files to change, migrations, tests; wait for approval.
3. After each milestone: run `check-types`, `lint`, `test`, E2E subset; post test summary + screenshots (§11.4).
4. Stop and ask when: a contract here is ambiguous; existing code conflicts with an invariant; a migration would delete non-seed data; a library version conflicts with §10.1.
5. Never weaken an invariant to make a test pass.

---

## Changelog
- **P4-A, W5:** a published script version is reviewed like a video's version: request, decide, cancel, amend, visibility, candidates (§5.6). Seat reconciliation locks scripts before deliverables (§6.6). `review.*` events name either a video or a `subject`; new events `script.version_published` and `script.converted`. **Deploy the worker before the API**: an old worker refuses the new payloads.
- **P4-A, W3:** script routes ask the `script` kinds; a hidden script is `404`, no longer `403`; versions and restore go through the live document; `script_members` decides who a restricted script is shared with (§5.6).
- **P4-A, amendments A2 and A3:** Invariant 4 names the three kinds of version that can be reviewed (script and storyboard versions become reviewable in their phases); D15 names the phases of scripts and chat.
- **P2-B, B3b:** §11.5 puts the decide controls of the version page in the action row under the player.
- **P1-B, amendment A7:** §11.3 leaves colours, type, radii, icons and layout to DESIGN_SYSTEM; §11.5 has one scrolling side panel on the version page, the project page with `Normal` and `Canvas`, and Kanban on Tasks.
- **B2 planning:** §9.2 gives the `currentTime` fallback rounding (`floor`); §11.5 version page tabs are Comments, Details, Versions; §12.1 step 5 is a comment without a drawing (drawing returns in Phase 5.5).
- **v1.3, A9:** F1 says the session cookie is host-only, as the code and AGENTS.md always had it (the `.ROOT_DOMAIN` wording was stale).
- **v1.3, A8b:** Inbox, email and realtime-access consumers (`@repo/events/consumers`); the payee route and ledger rules of D6 are written into the decision (A8a); F10 gains `review_closed`, `payable_editor_missing` and `no_eligible_reviewers`; §6.4 records the `evt-<id>` BullMQ job id, the at-most-once email consumer and the full `events:replay` options; §5.8 says what "project rooms evicted" means (chat-channel rooms) and how eviction reaches every instance; `member.access_changed` is written on the seven access-changing routes.
- **v1.3, A6:** review endpoints (request, decide, cancel, amend, supersede at version-ready); decide takes an optional `expectedRowVersion` (§6.6); new review error codes and seat-ineligibility hooks (§6.6); `payable_editor_id` is set only to an editor: the task assignee if the task has one, else the uploader; null when that person is not an editor (D6).
- **v1.3, A5.3b-6:** script writes apply the visibility row rule; `PATCH /scripts/:id` no longer accepts `approvalStatus` (§5.6).
- **v1.3, A5.3b PR 4:** which reads and writes `view`, `view_studio`, `view_team` and `manage_team` cover (§5.6). No new actions.
- **v1.3, A5.3b:** actions for the rest of today's routes (§5.6 "Other actions"), a `member` resource, and `_perm` examples with `set_download_access` and `delete_version` (§5.10).
- **v1.3, A5.3a-2:** server-priced storage purchases (F11); payment confirmation rules and `lock_source`; the `subscription.storage_purchased` webhook is removed.
- **v1.3, A5.3a:** tenant owner invoice route stays (`billing_pay`, D17, §5.7); plan price in `planConfig` (F11); no membership is 403 (§5.4); guest verification is bound to the session (D10).
- **v1.3, A5.1 review:** §5.10 examples follow the transition tables (PM may cancel, amend reviewers and set client visibility; the requester may amend reviewers); clients decide on and see client-stage requests only (§5.6); `state` denials may carry a domain code and then answer 409 (§5.4 error mapping, D7); `amend_reviewers` by requester, PM or owner (§4.2); task assignment is task-scoped and the loader loads assigned task ids (§5.2, §5.4, §5.6).
- **v1.3:** resolved the agent's pre-flight questions: client-stage cancel returns to `internal_approved`; `changes_requested` is a dead end for that version; task recompute no longer re-enters `changes_requested`; status-row selection; `delivered_at`; D17 (platform admin locked out of tenant routes), D18 (text UUID ids); `rate_mode` handling; scoped-repository injection and allowed helpers; comments author columns; reviewer_id wording; workspace-prefixed object keys; DB roles scheduled in A4; BlockNote 0.57.1 kept as legacy; billing states match code.
- **v1.2:** added `internal_approved` review status (internal→client path no longer deadlocks); supersede moved to version-ready; task `recomputeTaskStatus` and reopen transitions; one earning per deliverable with defined payee; Uppy 6 `signRequest` protocol rewritten with HeadObject finalization; composite FK additions (§7.2b); bigint outbox id + partial index; `last_seq` only for snapshots; idempotency in-progress claims; editor client-audience comments limited to replies; role-downgrade reviewer ineligibility; per-link guest cookies; tombstone projection rule; playback authorization (§9.4); layout `@theme` tokens; VFR detection/clamp; Chromium-only CI timing test; BlockNote not installed before Phase 6; reduced screenshot requirement.
- **v1.1:** locked decisions D1–D16, 4.5A/4.5B split, scoped repository (RLS deferred), outbox split, schema, UI guardrails.