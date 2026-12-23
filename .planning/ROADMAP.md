# Codec Studio — Roadmap v1.1

## Reconciliation addendum (22 Dec 2026)

`MASTER-EXECUTION-PLAN.md` now decides order, branches, migration numbers and the lock order; `FOLDERS-V2-AND-HIERARCHY-PLAN.md` decides both trees; `CANVAS-MODE-PLAN.md` the canvas. **Where the text below disagrees with them, they win.** The read order for agents is `.planning/README.md`; this file keeps the history and the deferred items.

| Below | Now |
|---|---|
| Milestones B3 to B9 as single PRs | C0 (B6a, B7d), P2 and P3 (P3-A1, P3-A2, P3-B1, P3-B2, then RD1); Gate 1 is at the end of P3-B2 |
| "Phase 5 Chat", "Phase 5.5", "Phase 6 Docs & Scripts", "Phase 7" | P6 chat, P7 comparison and drawings, P4 scripts, P7 billing and hardening. **Order: scripts, then storyboards and canvas, then chat** |
| Phases without a canvas, or a canvas after Gate 2 | the canvas is in P5, before Gate 2 |
| B5 "tabs from the registry" on the project page | `Normal` and `Canvas` only |
| "First item" of Phase 6 (script sync) | done in #77; the rest, **SV1b in C0** |

**Still valid:** the A-series decisions, every "Later", "B6 also" and "Gate 3" note, and "Deferred items" at the end (MASTER §8 says which PR takes each). A phase number **in this file** ("Phase 5") is not a phase of the master plan ("P5").

---

**Read order for the agent:** CONTEXT.md → ARCHITECTURE.md → this file. Section numbers (§) refer to ARCHITECTURE.md.

Phases 0–4 are built but defective. Phase 4.5 is a **blocking stabilization**: no new feature work until Gate 1 passes (§12).

---

## Phase 4.5A — Core Integrity (blocking; no new UI beyond fixes)

**Goal:** the server enforces the domain. After 4.5A, review security is correct and the model is right, even if screens are still ugly.

| # | Milestone | Done when |
|---|---|---|
| A1 | **Wipe & re-seed** (§7.4). Drop dev DB, run migrations, new seed script (5 users, realistic data) | `pnpm db:reset && pnpm db:seed` yields a clean demo workspace; orphan R2 objects removed |
| A2 | **`@repo/db` scoped repository** (§5.3) + ESLint ban on raw client + composite FKs | Cross-workspace fuzz suite passes (404 everywhere) |
| A3 | **`@repo/domain`** state-machine tables (§4) + `row_version` handling + `409` contracts | Transition tests generated from tables; invalid transitions rejected |
| A4 | **Schema migration** (§7): deliverables, versions, review_requests (+reviewers, decisions), comments audience/frame, upload_sessions, outbox, processed_events, idempotency_keys | Migrations apply on empty DB; Drizzle types compile |
| A5 | **`@repo/authz`**: Actor union, `loadPolicyContext`, `authorize`, `allowedActions`, projections `toStaff/Client/GuestView` (§5) | Generated permission matrix (roles × actions × states) green; list endpoints constant query count |
| A6 | **Review security fix**: decide / request-review / comment / share endpoints go through domain + authz only; old endpoints removed | E2E steps 3–4 and 9 of §12.1: editor/uploader decide → 403; guest needs verified assigned email |
| A7 | **Upload sessions** (§8 F2): intent, Uppy 6 `signRequest`, server-side resume, idempotent complete, version numbering, supersede (D7) | Two uploads → one deliverable v1,v2; duplicate completion safe |
| A8 | **Outbox relay + consumers + audit/ledger in-tx** (§6) | Crash-after-claim redelivered once; dead-letter alert; earning created once |
| A9 | **Auth error pages** (F1): `/auth/link-expired`, magic-link failure, workspace picker. **Auth hardening (found in A2.2a review):** sign-up is bound to an invitation (invitation id + matching email required; uninvited, mismatched and expired all return the same generic 403, so invitation status can't be probed by email); strict per-IP rate limits on sign-up, OTP and magic-link endpoints. **Billing webhook hardening (found in A2 review):** `BILLING_WEBHOOK_SECRET` is required in production (startup fails without it) and `/api/v1/webhooks/billing/:provider` refuses unsigned or badly signed deliveries; today an unset secret skips verification. (Acceptance itself is done: since A5.3b our accept route is the only one, and it requires a verified, matching email and a writable workspace.) | No auth error ever lands on the marketing site; a forwarded invitation link alone cannot join a workspace; anonymous callers cannot tell whether an email is invited; an unsigned billing webhook gets 401 and changes nothing |

**v1.3 clarifications**
- A2 and A3 may run before A4's renames (constraints survive renames); A4 extends the seed with a closed review history.
- A4 also: DB roles `app_migrator`/`app_runtime` (§7.3), `tasks.position` → text, drop `video_approvals`, text-UUID `CHECK`s (D18), `deliverables.delivered_at`.
- A5 also: lock platform admins out of tenant routes (D17).
- A8 also: replace the existing `outbox_events` and port `scripts.ts`.
- Until A6/A8 land, task moves create **no** earnings (the old drag-to-approved accrual violates D6); say so in the A3 PR.

**A5 decisions**
- A5 ships as A5.1 (`@repo/authz` core, pure), A5.2 (`loadPolicyContext`, projections, query-count proof), A5.3a (middleware, D17 lockout, platform billing endpoints under `/api/v1/platform/workspaces/:id/billing/*`) and A5.3b (route-by-route swap to `authorize`, web `_perm`, removal of the old role checks).
- **Behaviour changes at A5.3b** (routes switch to `authorize`):
  - Upload needs a project assignment or an assigned task: an unassigned editor or scriptwriter gets `not_member` (404). Today any of them can upload to any project.
  - A deliverable that is approved or delivered, or has review or ledger history, can be archived but not deleted (§5.6).
- A5 increments `permission_epoch` on member removal, role change, and project assignment or client grant removal. It does not change reviewer seats or sockets.
- A5.3b also: on `/admin`, drop the shell's workspace search and switcher (they call tenant routes; see `apps/web/src/__tests__/platform-pages.test.ts`), and stop the shell showing platform-admin navigation on tenant pages.
- **A5.3b ships as eight PRs**, each based on the merged one before: PR 0 foundation (actions, loader, route inventory), 1 reviews, comments and share links, 2 videos, deliverables and uploads, 3 projects and tasks, 4 members and clients (3 and 4 may merge if small), 5 notifications, settings, search and the admin shell, 6 billing and payouts, 7 chat, scripts, guides, library and cleanup. (5 and 6 shipped together, on branch `A5.3b-4-notifications-settings`.)
- **A5.3b decisions** (approved):
  - Missing actions are added to `@repo/authz` and recorded in ARCHITECTURE §5.6. Script and chat access rules move there unchanged in PR 7, with parity tests only.
  - `POST /api/v1/workspace/videos/assets/:assetId/archive` (with `expectedRowVersion` and an audit row) is added; unarchive is B2c.
  - A client with no project grant sees nothing.
  - A link without a passcode stays viewable before a name is entered, as a view-only guest; expiry, revocation and link permissions still apply.
  - Staff responses keep their shapes and gain `_perm`. Client and guest responses use the projections, which gain folder name and poster URL; poster URLs are signed after authorization (§9.4), never raw storage keys.
  - A single version may be deleted by its uploader or a manager, unless it has review or ledger history or is the current version of an approved or delivered deliverable.
  - Every web read-only check moves to `reason: "read_only"` in the same PR as its API change.
  - PR 1's leak test fails on storage keys, uploader ids, internal task data, internal review states and reviewer seats, with an open internal review in the fixture.
  - Screenshots for PR 1 and PR 5 only; the other PRs rely on component and API tests.
  - Claiming a project is owner/PM only. The rule changed with PR 1; the claim route switches in PR 2.
- **A5.3b PR 2 also closes the access-grant gaps** found by scanning every route that grants access. Rule: only owners and PMs grant access, and nobody grants more than their own role allows (ARCHITECTURE §5.6). `apps/api/src/access-grants.integration.test.ts` has a test per route; the broken ones are `it.fails` until fixed.

  | Route | Rule it follows today | PR 2 work |
  |---|---|---|
  | `PUT /projects/:projectId/member-assignments` | owner, PM | switch to `manage_access` |
  | `PUT /projects/:projectId/client-access` | owner, PM | switch to `manage_access` |
  | `PUT /members/:memberId/client-access` | owner, PM | switch to `manage_team` |
  | `POST /projects/:projectId/claim` | **any editor or scriptwriter, any project** | switch to `claim_project` (owner, PM); hide Claim in the web app |
  | `POST /tasks` with `assigneeId` | **any staff, any project, any assignee** (assignment gives project access) | assigning needs owner or PM (new task action `assign`); creating needs project membership (`create_task`) |
  | `PATCH /tasks/:taskId` `assigneeId` | **any staff, any task, including themselves** | `assign` |
  | folder restrictions (`folderName` on assignments) | owner, PM set them; **no read route enforces them** and `@repo/authz` gives the whole project | **done** (PR 3): `folderName` is refused and gone from the UI. The column stays and any old row grants the whole project. Per-folder access is deferred past Gate 1 (B2) |
  | `POST /share-links` | owner, PM | switches in PR 1 |
  | `PATCH /videos/versions/:versionId/visibility`, `/download-access` | owner, PM | `set_client_visible` (PR 1), `set_download_access` |
  | `POST /videos/upload/initiate` with `isClientVisible` | **any uploader** | `upload_client_visible` (owner, PM) |
  | `POST /invitations` (role, client, project grants) | owner any; PM editor, scriptwriter, client | switch to `manage_team` and `grant_privileged_role` |
  | `POST /invitations/:invitationId/accept` | the verified invited email; applies what the invitation holds | none |
  | `PATCH /members/:memberId/role`, `DELETE /members/:memberId` | owner any; PM editors, scriptwriters, clients | `update_member`, `remove_member`, `grant_privileged_role` |
  | `/api/auth/organization/invite-member` | **a PM can invite a PM**; skips workspace status, client checks | **done** (org-endpoints PR): blocked |
  | `/api/auth/organization/update-member-role` | **a PM can promote to PM or demote a PM**; no audit row | **done**: blocked |
  | `/api/auth/organization/remove-member` | **a PM can remove a PM**; no audit row | **done**: blocked |
  | `/api/auth/organization/update` | **an owner can set `status`, lifting a billing lock**, and the other platform fields | **done**: blocked; `status`, `setupFeeStatus`, `payoutsEnabled` are not client input |
  | `/api/auth/organization/delete` | an owner can delete the whole workspace | **done**: blocked |

  The web app calls none of the `/api/auth/organization/*` endpoints. The org-endpoints PR (before PR 2) also blocked `create`, `accept-invitation` (it added members to a `read_only` workspace; the web app uses our accept route), `cancel-invitation`, `get-invitation`, `list-invitations`, `list-members`, `get-full-organization`, `get-organization`, `get-active-member` and `get-active-member-role` (a client could read staff emails through the member reads).
- A6 also: mark reviewer seats `ineligible` when a member or client grant is removed or a role change means the user can no longer decide; ALL-rule requests recompute over eligible reviewers, and the PM is notified when none remain (§4.2, §5.8).
- **A6 decisions** (approved): shared review code lives in the server-only `@repo/commands` (used by the API and the worker). Seat ineligibility hooks into the commands that bump the epoch (role change, member removal, assignment and grant removal), not into the DB triggers. A6 writes audit rows only; outbox events, consumers and the D6 earning are A8 (`it.todo` tests listed in the A6 PR). `payable_editor_id` is set only to an editor: the task assignee if the task has one, else the uploader; null when that person is not an editor. Deferred: `expiresAt` and the expiry job (B3), comment resolve route (B2a), comment audience-change route (B3), request/decide UI (B3).
- B6 also: `422 EMPTY_SCOPE` when creating a share link whose scope has no client-visible version (F6).
- B6 also (from the Gate 1 scenario test, PR #47):
  - "Send to client" is one command (today it is three PM calls: `PATCH /visibility`, the client-stage request, `POST /share-links`).
  - Action-required Inbox kinds (such as `send_to_client_ready`) do not skip the acting user; the generic actor exclusion stays for the other kinds. The assigned PM is added to the owners as recipients, not substituted for them. Turns the `it.fails` of §12.1 step 7 green.
  - The editor's `isClientVisible` upload flag is ignored today; it becomes `403` or is removed (only PM or owner make a version client-visible).
  - F8 Deliver (approved → delivered, "Final files ready" to the client, `asset.download_authorized` audited) is built here; the §12.1 step 10 `it.todo` waits for it.
- B8 also (from the Gate 1 scenario test, PR #47): writes by the system (upload completion, the worker, recomputes) carry an explicit system actor, not a null `actor_user_id`; `review_request.decided` records the status before→after. Turns the `it.fails` of §12.1 step 12 green. **Server done in P3-A1** (the actor of such a write is in `metadata.actor`); the pane and the tab are P3-B1.
- Later: per-workspace `requireInternalReview` setting (D2 is locked to required, so a one-person workspace cannot reach the client stage today).
- Later: `Idempotency-Key` on `POST /share-links`. A replayed 201 would have to store the raw token in `idempotency_keys`, and only its hash is kept at rest; needs a derived-token design first (A6 made the create atomic with its audit row instead).
- Later: `Idempotency-Key` on comment create (approved in A6 Q7, not built). The response differs for staff, clients and guests and is composed after the transaction, so the stored replay body needs a per-audience projection inside the transaction. The frame range check (422 FRAME_OUT_OF_RANGE) did ship.
- **A7 ships as A7a (sessions, uploads API, outbox relay, janitor, web; branch `A7a-upload-sessions`) and A7b (VFR and media pipeline, derived layout with stored-key validation, project-file list and download; branch `A7b-media`).** Production R2 CORS must be updated by hand (POST, DELETE, `Content-Type`) before A7a deploys.
- A7: upload complete idempotency (a retried complete after a crash between commit and enqueue), and the post-commit transcode enqueue: a crash after the commit leaves a `processing` version nothing will encode. Needs an outbox-backed enqueue.
- A7 also (deferred from the A6 re-review of PR #37; the lock order of ARCHITECTURE §6.6 applies to all of these):
  - upload/initiate: re-check delivered or archived under the lock, and the storage call made under the deliverable lock
  - upload/complete: reads before the transaction; unconditional reservation update; same-reservation concurrent test; returns ready when skipped
  - abort: reads versions unlocked
  - worker `startProcessing`: unlocked read; race with a concurrent mark-ready or delete
- A7a notes carried forward: **done in A8** (A8a: janitor and relay attempt counters, the `dead` state and the `[alert]`; the encode claim is `versions.transcode_claimed_until` and `transcode_attempts`, taken in `startProcessing` under the version lock, not a `transcoding_started_at` column).
  - Deploy checklist: after the production R2 CORS update, run one real upload on staging (R2, not MinIO): a part over 32 MiB, check `ETag` is exposed, `POST`/`DELETE` preflights pass, `HeadObject` content type matches, and the object is deleted by abort. R2 and RustFS differ on multipart edge cases, and CI uses a fake.
- B2c: unlocked reads in `deleteDeliverable`. B5: unlocked reads in `tasks.transition` and the same-status `PATCH /tasks/:id`. Take them under the §6.6 lock order and re-validate after locking. Deferred from the PR #64 review: archive and unarchive still read `shared` (`isClientVisible`) before the transaction, and the `deleteDuring` test does not race `delivered_at`.
- Later (expiry job): a request whose only seats are guests stays open after its share link is revoked or expires; the job must close or flag it, since no member change reconciles guest seats.
- B6 (found in the A9 review): the guest cookie is one name with `Path=/` instead of `cs_guest_{linkId}` scoped to the link's route (F7), and the share passcode is a salted SHA-256 instead of argon2 (F7). Fix both with the guest OTP.
- Gate 3: owner 2FA enforcement (A9 Q4). ARCHITECTURE says "2FA if enforced" but defines no setting; enforcing it needs a workspace setting (for example `require2faForOwners`) and a sign-in check, so it waits for the Gate 3 hardening.
- Gate 3: accept checks workspace status before its transaction; a suspension landing mid-accept can add a member to a suspended workspace. Harmless (access is still gated); closing it needs `workspaces` locked first.
- B6: re-check the share link (status, expiry, `can_approve`) inside the decide transaction, not only before it; today a link revoked between `authorize` and the commit still lets a guest decision through once guests can decide.
- Note only: the idempotency claim expires after 60s, so a command slower than that can run twice under one key; and two worker retries of one transcode can overwrite the same S3 preview objects (identical bytes, so harmless today).
- Note only (PR #64 review): `toggleVersion` still bumps `updatedAt` on a no-op visibility or download-access change, though no audit row is written.
- Later: deactivate and anonymise users who hold review decisions instead of hard-deleting them (`review_request_reviewers.user_id` is NO ACTION).
- A8 also (done in A8b): realtime sockets are evicted when access moves. The seven access-changing routes write `member.access_changed` in their transaction and publish on `realtime:access` after commit; every realtime node acts on its own sockets (`io.local`): disconnect on member removal or role change, leave the project's chat-channel rooms on grant or assignment removal (there are no project rooms, §5.8). The web chat provider reconnects once after a server disconnect and stops on `FORBIDDEN`.
- A8b done: Inbox, email and realtime-access consumers; `pnpm events:replay`; the A6/A8a `it.todo` consumer tests; the nightly reconciliation of emails stuck in `sending` (marked `unknown`, never resent).
- Deferred to B4: the existing direct sends (`task_assigned`, video comments, chat, billing notices) still bypass the outbox and the email consumer, so they ignore `email_deliveries` and the `source_event_id` dedupe. B4 moves them behind events together with the Inbox rebuild. A8 adds no new direct send.
- B2a: ARCHITECTURE §12.1 step 5 is now a comment without a drawing; B2a changes the Gate 1 scenario test (`gate1-scenario.integration.test.ts`) to match.
- B2b: cursor pagination on list endpoints. A5 proves a constant query count for whole lists (1 vs 50 rows) without pagination. Moved out of B2b: `tasks/kanban` (B5); notifications and their unread count (B4); audit logs and activity (B8); platform lists (B7); chat (Phase 5); scripts, guides and library (Phase 6). Exempt: small configuration lists, versions of one deliverable, aggregates, exports and `search`.
- B2b hardening (low): `decodeCursor` round-trip check (`encode(decoded) === cursor`) to reject non-canonical base64url; dev-only warning when `unique()` drops a duplicate id in `useCursorList`; `fetchAll`/`fetchAllProjects` should take an `AbortSignal` and cap after dedupe; abort-on-filter-switch test for `useCursorList`; cursor scope string has no `workspaceId` (informational, tenancy stays in SQL).
- Guard (`access-requests` / B2b): `access-requests` `nextCursor` is computed before the `authorize` post-filter; revisit if `manage_projects` ever stops implying workspace-wide view.
- B2c: unarchive a deliverable (A5.3b adds archive only).
- After Gate 1: per-folder project assignment, enforced on reads, if still wanted (A5.3b removed the unenforced `folderName` field; ARCHITECTURE §5.6 defers it).
- B2c: a "request access" flow for editors, to ask a PM for a project they are not assigned to (claiming is owner/PM only from A5.3b).
- B2c (UX): when a PM adds a project for a client, offer "give this client's contacts access", off by default (A5.3b makes client grants strict).
- B2c: audit rows, in the same transaction, for `PATCH …/versions/:versionId/visibility` and `…/download-access`. Their `expectedRowVersion` is B6.
- B6: decide what clients and share links see of an archived deliverable. B2c pins today's behaviour (they still see it) with a test.
- B6: `expectedRowVersion` on the version visibility and download-access routes.

**Baseline chores** (not tied to a milestone)
- Flaky parallel test run: one `pnpm test` had 5 `@repo/db` suites fail to load while every test that ran passed (seen 2026-12-14 in A5.3a). A second parallel run, `pnpm --filter @repo/db test` alone and `turbo run test --concurrency=1` were clean. Cause not found; suspect contention creating throwaway test databases.
- **Done** (PR #38): CI runs the `apps/worker` tests (with a Mailpit service), the `apps/web` tests and the `apps/realtime` tests (`Worker Build & Test`, `Web Build & Test`, `Realtime Build & Test`).
- API suite times out under parallel load locally.

**Exit criteria 4.5A:** API-level Playwright/Vitest run of §12.1 steps 1–12 passes with seeded users, using only HTTP (no UI), plus the §12.2 matrix subset (permissions, tenant fuzz, concurrency, idempotency, relay).

---

## Phase 4.5B — Workflows & UI

**Goal:** every flow in §8 is usable in the product, with guardrails from §11.

| # | Milestone | Done when |
|---|---|---|
| B1 | **Design system pass** (§11): AppShell, PageHeader, primitives, tokens, lint rules; ReadOnlyBanner | Lint blocks arbitrary values/hex; one primary action per page |
| B1.1 | **Migrate `@repo/ui` duplicate primitives** to `components/ui`, Button first, with visual review; after Gate 1 | Legacy `@repo/ui` duplicates migrated to `components/ui`, Button first, with visual review |
| B1c | **Auth screens**: sign-in, invite accept, password reset, 2FA, workspace signup; includes production Host allow-list (root and tenant domains only) and confirming emailed links use the configured base URL | All listed auth screens shipped; production Host allow-list limited to root and tenant domains; emailed links confirmed to use configured base URL |
| B1c-d | **Remaining auth screens**: restyle `/verify-email`, `/auth/workspaces`, `/request-access` to the new auth layout | `/verify-email`, `/auth/workspaces`, and `/request-access` restyled to the new auth layout |
| B2a | **Version page**: VersionStack, Comments/Details/Versions tabs, comment composer and resolve, `ActionButton` from `_perm`, timing per §9.2, duplicate-row fix; then, as its own PR, the browser timing test | Duplicate-row problem gone; timing fixtures ≤ ±1 frame |
| B2.1 | **B2.1 cleanup** (small, before B2c): no raw error text sweep with lint rule, remove Home Customize/Puck entry points and the broken Upload Cadence card, add `--track-hatch` token | Raw error text sweep and lint rule green; Customize/Puck entry points and broken Upload Cadence card removed; `--track-hatch` token defined |
| B2c | **Lists and access** (built after B2a): unarchive, editor access request, client-contact offer | A PM can approve a request; unarchive is audited |
| B2b | **Pagination** (built after B2c) | Every list in scope pages; the union of pages matches what the caller may see |
| B3 | **Request review + Decide UI** (F3, F5): dialogs, reviewer picker, rule selector, due date. Also: Review Queue rebuild (workflow statuses, assigned, clients, waiting-on, due-soon sort; table default, grid optional). Reconcile the review layout: VersionStack in the action row, composer pinned at the bottom of the comments panel | Editor sees no decision buttons; PM/clients do when eligible |
| B4 | **Inbox rebuild** (F10): tabs, grouping, actions, read/unread/archive, email suppression | "Needs my review" works from live data; cross-tab sync |
| B5 | **Kanban** (F9): `@dnd-kit/core`+`sortable`, transition vs reorder endpoints, system-column locks; Work tab incl. deliverable rows (11.5). Also: Project header bar (title, status, due, avatars, one primary action by role), tabs from the registry (Shares appears with B6, Activity after B8; no dead tabs), compact lanes | Keyboard + mouse drag; snap-back messages; stale move → 409 handled |
| B6 | **Send to client + share registry** (F6, F7, F8): single command, link scope validation, guest OTP, revoke semantics, Shares tab shows scope/status/last opened. Guest verification is bound to the session (signed cookie or `guest_sessions`), never a shared `email_verified` on `guest_identities` (D10). Also: move `ClientPortalShell`, `GuestShell` and `PlatformShell` into real route `layout.tsx` files; mobile (390px) for Client Portal and guest (the portal has no bottom nav) | Client and guest see only the sent version |
| B7 | **Do first:** (1) a job that voids a storage invoice still unpaid after 7 days, so abandoned checkouts stop counting against the limit of three (three of them block further purchases today); (2) fix the grace check, which reads only `open` invoices: a failed plan payment marks the invoice `overdue` and the workspace `past_due`, and nothing ever locks it (`it.todo` in `billing-pay.integration.test.ts`). Then: **manual billing console** (F11) + read-only enforcement UI; set each workspace's plan price (`priceCents`); platform endpoint to resend an expired owner invitation; set the storage price (`storagePricePerGbCents`) from the console. Also: workspace Settings shell (2 panes) with the Billing & Storage pane (85% storage warning strip, storage wells, recent invoices); panes appear only when they work | Status change locks uploads in <5 s; allowlist actions still work |
| B8 | **Audit log UI**: actor, action, target link, before→after. Also: Audit Log pane in Settings; Activity tab | No entry without actor and target |
| B8a | **Team & Members rebuild**: pending invitations with Resend/Cancel and the A9.1 errors; only columns the API supports; 2FA status and Last Active when data exists | Pending invitations support Resend/Cancel with fixed A9.1 error copy; only API-backed columns shown |
| B8b | **Home rebuild** (Owner/PM and Editor); remove Puck code | Owner/PM and Editor Home views rebuilt; Puck code removed |
| B9 | **Gate 1 certification**: full §12.1 scenario via UI Playwright + §12.2 matrix + screenshots (§11.4). Also: a 390x844 run for Client Portal, guest, review and Inbox, plus the screenshots | All green on a fresh seed |

---

## Gate 1 (end of 4.5B)
Review workflow, task/Kanban, uploads, Inbox, sharing, manual billing, audit — verified by §12. **Chat and Docs are not part of Gate 1** (D15).

- **Client scope:** see `.planning/CLIENT-SCOPE.md` for launch tiers, delivery chunks and deferred sales framing.

## Separate track — Marketing site
- **Marketing site** (`/`, `/pricing`, mobile landing): after Gate 1, before public launch; needs its own short design rules; pricing numbers are placeholders and must not ship.
- `components/marketing` is exempt from the design lint rule until it gets its own rules.

## Phase 5 — Chat & Communication
Read `FUTURE_CHAT_DOCS.md` §Chat then. Builds on Inbox and outbox. TipTap 3 composer (shared pinned versions, ARCHITECTURE §10.1).

## Phase 5.5 subset (launch)
Comparison viewer (L-Must) and drawings (L-Should; existing drawing data is kept).

## Phase 5.5 — Review Pro
Read `FUTURE_REVIEW_PRO.md` then: frame-accurate stepping validation, QC with spec snapshots, marker export, watermarks, safe zones, waveform.

## Phase 6 — Docs & Scripts
Read `FUTURE_CHAT_DOCS.md` §Docs then (BlockNote ≥ 0.39 on pinned TipTap 3). Gate 2 after this phase.

**First item:** collaborative script editing does not sync, because `apps/realtime` hands the socket to Hocuspocus `handleConnection` but never forwards the socket's messages to it. Fix the forwarding and add an end-to-end test: two clients edit the same script and each sees the other's change.

## Phase 7 — Billing automation & hardening
Stripe/Razorpay webhooks (idempotency per §6.7), metering, **Postgres RLS (defense in depth)**, support-grant tooling, load tests. Gate 3.

- authz loader plan stability (query 3, nested IN chain): re-check with `EXPLAIN` on realistic data before Gate 3.
- Per-user rate limit on `POST /access-requests` (deferred from the PR #64 review), alongside the global limiter, the uniform 202s, the 10-pending cap and the 500-character DB check.

---

## Deferred items

- **#75:** trim or reject a blank name in `mentionsPerson`; add a reply (`threadParentId`) mention-denial test and a constant query-count test; re-check `canAccessWorkspaceChat` on DM peer notifications (goes to CH2).
- **#76:** the two lock-wait polling loops (`billing-grace.integration.test.ts`, worker `grace.integration.test.ts`) must throw on timeout; overdue plan invoices still inside grace send no owner reminders: decide in B7b.
- **#77:** eviction rechecks run only on access-change events, so an event in the window between `authorizeScript` and connection registration waits for the next access change or a reconnect: add a periodic recheck in SV2; `connection.readOnly` is not cleared on promotion until reconnect (fail-closed).
- **#73:** `CLIENT_VISIBILITY_REQUIRED` web copy goes to B3b; `toggleVersion` does not check `deliverables.isArchived` (B6h decides).
- **RG1:** verify reconcile takes tasks in ascending id when several deliverables belong to different tasks (add a deadlock test).
- **#72:** none.

---

## Parked until needed (do not build now)
Marker export, FFmpeg QC, watermarks, drop-frame/VFR exactness, WebCodecs stepping, task threads, auto-created chat channels, doc skeleton templates, AI features, analytics beyond the existing dashboards, Payouts page redesign (live page stays; wrong data gets fixed), staff mobile screens beyond the four, Home customization (Puck; if revived it must use theme tokens), Team Last Active and 2FA columns until data exists, restricted folders, custom metadata engine, Play Queue and autoplay, DRM and forensic watermarking, SSO, S3 Storage Connect, Upload Links, voice and huddles.

Also parked, kept from audit notes removed on 22 Dec 2026: uploading a file straight into chat, turning a chat message into a task, moderation and compliance export of chat, access logs for share links.