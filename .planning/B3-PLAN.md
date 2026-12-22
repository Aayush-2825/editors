# B3 plan: Request review, Decide, Review Queue

## Reconciliation addendum (22 Dec 2026)

`MASTER-EXECUTION-PLAN.md` decides phases, PR grouping, branches, migration numbers and, in its §5, the lock order. **Where the text below disagrees with it, it wins.** The server parts B3a and B3d are merged.

| Below | Now |
|---|---|
| §9, separate PRs for the web parts B3b, B3c, B3e | commits of **P2-B** |
| the lock order as stated here | MASTER §5 contains it; nothing here goes backwards in it |
| a "next free" migration number | `0021` shipped; later slots are in MASTER §2 |
| look of the queue and review page | DESIGN_SYSTEM §12: flat, one scrolling side panel |

**Still valid:** contracts, permissions, seats, the decisions of §10, tests. P4-A later gives the same engine a subject adapter (RG1) without changing behaviour.

---

Planning only. Base: `origin/main` at `9fcd84129c06fe0acca1d1034e5fa103e41a7239`. The plan PR is `docs/B3-plan`.

B3 ships as separate PRs, each built from the latest `origin/main` (§9):

1. **B3a** (`phase-4.5/B3a-review-reads`): reviewer candidates, client visibility on request, decision history, length checks.
2. **B3b** (`phase-4.5/B3b-decide`): Decide controls and the review layout, staff and portal.
3. **B3c** (`phase-4.5/B3c-request-dialog`): Request review dialog, cancel and reviewer changes.
4. **B3d** (`phase-4.5/B3d-queue-api`): review queue endpoint.
5. **B3e** (`phase-4.5/B3e-queue-web`): review queue screen.

**§10 records the decisions (Q1 to Q15).** B3a and B3b start only after PR #71 (B2b-2) is merged; B3d does not wait for it (§9).

Everything in the audits below comes from reading the code at the base SHA. Nothing was run.

The Stitch mock-ups of the queue, the review page and the portal were removed (22 Dec 2026); look and layout follow DESIGN_SYSTEM §12. The leakage items noted on them (Messages rail, `#spring-launch`, drawn circle) and the extras the design system overrides (bell, back/forward arrows, grid-first queue, percentage progress) are ignored.

---

## 1. Current state

### What exists

The server side of review shipped in A6 and A8. **No web code calls any of it.**

| File | What it does | Verdict for B3 |
|---|---|---|
| `apps/api/src/routes/reviews.ts` | `POST …/versions/:versionId/review-requests`, `POST …/review-requests/:id/decisions`, `…/cancel`, `PATCH …/reviewers` | Reuse. Additive changes only (§5) |
| `apps/api/src/routes/share-links.ts` (`POST /share/:token/review-requests/:id/decisions`) | Guest decide; `authorize` refuses every guest until B6 | Unchanged |
| `apps/api/src/commands/reviews.ts` | Request, decide, cancel, amend, seat reconciliation | Reuse; `makeClientVisible` in request (Q2) |
| `packages/commands/src/{lock,evaluate,complete,task}.ts` | Lock chain, ANY/ALL rule, completion, supersede, task recompute, D6 earning | Reuse |
| `packages/domain/src/machines/{review-request,version-review}.ts` | State machines, including `expire` | Reuse |
| `packages/shared/src/review-requests.ts`, `review.ts` | Zod bodies, `StaffReviewRequestView`, value sets | Reuse; add option labels |
| `packages/authz/src/actions.ts`, `rules/actions.ts`, `rules/seat-eligibility.ts`, `rules/visibility.ts` | `request_review_internal`, `request_review_client`, `approve`, `request_changes`, `cancel_request`, `amend_reviewers` | Reuse; no new action |
| `packages/authz/src/load/views/external.ts` | Client version view already carries the open **client-stage** request and `_perm` | Reuse |
| `apps/api/src/routes/videos.ts` (version GET) | Staff response carries `openRequest` with seats and `_perm` | Extend (`decisions`) |
| `packages/db/src/schema/tables.ts` | `review_requests`, `review_request_reviewers`, `review_decisions`, partial unique `rr_one_open_per_version` | Reuse |
| `packages/events` (`catalogue.ts`, `routes.ts`, `consumers/deliveries.ts`) | All seven `review.*` events, Inbox rows and emails | Reuse; nothing new |
| `apps/web/src/components/ui/*` | `ActionButton`, `ConfirmButton`, `Dialog`, `VersionStack`, `StatusBadge`, `DataTable`, `SegmentedControl`, `CommentComposer`, `ErrorState`, `EmptyState` | Reuse |
| `apps/web/src/components/review/*`, `app/portal/videos/[versionId]/page.tsx` | The B2a review screen, staff and portal | Extend |
| `apps/web/src/app/review/page.tsx` | Queue built in the browser from the first 12 projects, filtered by transcode status | Replace |
| `apps/api/src/reviews*.integration.test.ts`, `reviewer-eligibility…`, `review-query-count…`, `gate1-scenario…`, `packages/commands/src/review.db.test.ts`, `packages/authz/test/permission-matrix.md`, route inventory, tenant fuzz | Commands, roles, locks, outbox, query counts | Keep green; extend (§8) |

### After PR #71 (B2b-2)

#71 was open when this plan was last patched (read at head `b5473adf532caa960ce8245ba70c144a7c277d8f`); everything else in §1 describes `main`. **B3a's first step is to re-check §1, §7.1 and §9 against the merged code.**

| Area | What #71 changes | Effect on B3 |
|---|---|---|
| Version GET (`routes/videos.ts`) | `comments` leaves the response, staff and client | B3a adds `decisions` to the new shape |
| New `GET /workspace/videos/versions/:versionId/comments` | cursor paged, oldest first, default and cap 200; clients get client-audience notes only | Comment leak tests run against this route |
| `version-page.tsx` | loads every comment page in a second query under `["version", id]` | B3b edits the same file; invalidating `["version"]` still refreshes both |
| `app/portal/videos/[versionId]/page.tsx` | loads comments the same way | B3b edits the same file |
| `api-client.ts`, `use-cursor-list.ts`, `packages/shared/src/pagination.ts`, route inventory, tenant fuzz | additive | merge overlap only |
| `review-surface.tsx`, `comments-panel.tsx`, `review-header.tsx`, `packages/db/src/pagination.ts` | not touched | the layout findings in §7.1 and the `keyset` change in B3d stand |

### What is missing or wrong

1. **No web UI** for request, decide, cancel or amend. `api-client.ts` has no function for them.
2. **No list of eligible reviewers.** `GET /workspace/members` is owner/PM only, so an editor cannot fill a picker, and `GET /projects/:id/members` returns every member with email, not the eligible set.
3. **A client-stage request on a version that is not client-visible is accepted and useless.** `requestReview` never checks `isClientVisible`; `clientContentVisibility` then answers the client reviewer 404, and the Inbox consumer drops the notification for the same reason. The request stays open with nobody able to decide it.
4. **Decision reasons are unreadable.** `review_decisions.reason` is stored and no route returns it. The uploader is told "Changes were requested" and cannot see why.
5. **`message` and `reason` have Zod limits (2000) and no database `CHECK`** (AGENTS checklist 5).
6. **Reason copy has no entry** for `REQUEST_CLOSED`, `ALREADY_DECIDED`, `IDEMPOTENCY_KEY_REUSED`, `IDEMPOTENCY_KEY_REQUIRED` (`lib/reason-copy.ts`).
7. **No review queue endpoint.** No route lists open requests or deliverables across projects.
8. **Web type gap:** `ClientVersionRow` in `api-client.ts` does not declare `openRequest`, which the API sends.
9. **Layout** differs from DESIGN_SYSTEM §6.4: VersionStack is in the header, there is no action row, and the composer sits above the comment list.
10. **Not built, listed under B3 elsewhere:** `expiresAt` and the expiry job (ROADMAP A6; `expiresAt` is in no request body), and the comment audience-change route (B2-PLAN §8). See Q7 and Q8.

---

## 2. Schema

One small migration, **`review_text_limits`** (Q11), from `drizzle-kit generate`. It takes whatever number is next when it is built (0021 at the base SHA).

| Table | Constraint |
|---|---|
| `review_requests` | `review_requests_message_length_check`: `char_length(message) <= 2000` |
| `review_decisions` | `review_decisions_reason_length_check`: `char_length(reason) <= 2000` |

**Preflight**, on each database before the migration is applied; record both counts in the PR:

```sql
SELECT 'review_requests.message' AS col, count(*) FROM review_requests WHERE char_length(message) > 2000
UNION ALL
SELECT 'review_decisions.reason', count(*) FROM review_decisions WHERE char_length(reason) > 2000;
```

The API already refuses longer text, so both should be 0. A non-zero count stops the work and is reported; no data is changed or deleted. Keep the `when` timestamp `drizzle-kit` writes in `meta/_journal.json`: never hand-edit it. If the migration is regenerated after a merge, check it is later than the previous entry's, because the migrator skips older ones.

The cancel reason (500) lives only in audit metadata and gets no column.

No new table, column or index. The queue query (§5.4) reads open requests, few per workspace; B3d records its `EXPLAIN` on seeded data and adds an index only if the plan needs one.

---

## 3. Authz

**No new action, role or resource.**

| Action | Owner / PM | Editor | Scriptwriter | Client | Guest |
|---|---|---|---|---|---|
| `request_review_internal` | yes | own upload, or the deliverable's task is theirs | no | no | no |
| `request_review_client` | yes | no | no | no | no |
| `approve`, `request_changes` | seated and not the uploader | never | never | seated, client stage, version client-visible | refused until B6 |
| `cancel_request`, `amend_reviewers` | yes | if they asked for it | if they asked for it | no | no |
| `set_client_visible` (needed for `makeClientVisible`) | yes | no | no | no | no |
| `view_studio` (the queue) | yes | yes | yes | no (403) | no |

- **Audiences.** Clients and guests never receive seats, rules, internal-stage requests, decisions or reviewer names beyond `requestedBy` on a client-stage request. The new `decisions` field and both new routes are staff only.
- **Task-scoped editor** (no project assignment): may see candidates and request internal review only for deliverables under their task; other versions answer 404. The queue lists only those deliverables. They never see the client facet (Q4).
- **Client:** no queue, no candidates. Decides on the portal version page only. A client whose seat is decided sees the buttons disabled (`state`); a client with no seat sees none.
- **Guest:** no change. The share page shows no decision control, because `_perm` never grants one before B6.
- **Matrix.** The action rows exist. B3a adds only rows that are missing, then regenerates: `approve` / `request_changes` for a client seat on a version that is not client-visible (404); for a decided seat on an open ALL request (409 `ALREADY_DECIDED`); for a task-scoped editor `cancel_request` and `amend_reviewers` on their own request and on another's.
- **New routes** are classified tenant in route inventory and get tenant-fuzz entries.

---

## 4. Lock order

ARCHITECTURE §6.6: `workspaces → workspace_members → invitations → client_project_access → projects → project_access_requests → project_member_assignments → deliverables → upload_sessions → review_requests → versions → tasks`.

`review_request_reviewers` and `review_decisions` are only written while their request row is held and are not locked on their own. B3 adds no lock and no new order.

| Route | Locks, in order |
|---|---|
| `POST …/review-requests` (also with `makeClientVisible`) | seat users' `workspace_members` → their `client_project_access` → their `users` → `projects` (all FOR SHARE) → `deliverables` → open `review_requests` → `versions` → `tasks` (FOR UPDATE). The visibility write is on the version row already held |
| `POST …/decisions` | `deliverables` → `review_requests` → `versions` → `tasks` |
| `POST …/cancel` | same as decide |
| `PATCH …/reviewers` | same as request |
| `GET …/reviewer-candidates`, `GET …/review-queue`, version GET | none |
| `PATCH …/versions/:versionId/visibility` (existing) | the version row only |

### Race tests

Already covered: two ANY reviewers (one 201, one 409), request against demotion and account deletion, amend against demotion, two versions becoming ready, two final approvals paying once.

B3a adds, each forcing both orderings by holding a lock:

| Race | Must hold |
|---|---|
| decide × cancel | one wins; the loser gets 409 (`REQUEST_CLOSED` or `STALE_RESOURCE`); one terminal status; decision row only if decide won |
| decide × amend removing that seat | decide first: amend 409 `SEAT_DECIDED` or `STALE_RESOURCE`; amend first: decide 403 and no decision row |
| decide × newer version ready | ready first: decide 409 `REQUEST_CLOSED`; decide first: the old version keeps its result |
| two requests on one version | one 201, one 409, one open request |
| client request with `makeClientVisible` × visibility set to false | the final flag matches the order of the two audit rows; a failed request leaves the flag unchanged |

---

## 5. API contracts

All under `/api/v1/workspace`. Every route calls `authorize` first. Writes audit in the same transaction.

| Route | Change | Action | Success |
|---|---|---|---|
| `POST /videos/versions/:versionId/review-requests` | adds `makeClientVisible` | `request_review_*`; plus `set_client_visible` when the flag is true | 201 (`Idempotency-Key` required) |
| `POST /review-requests/:requestId/decisions` | none | `approve` / `request_changes` | 201 (`Idempotency-Key` required) |
| `POST /review-requests/:requestId/cancel` | none | `cancel_request` | 200 |
| `PATCH /review-requests/:requestId/reviewers` | none | `amend_reviewers` | 200 |
| `GET /videos/versions/:versionId/reviewer-candidates?stage=` | **new** (Q1) | `request_review_<stage>` or `amend_reviewers` on the open request | 200 |
| `GET /videos/versions/:versionId` (staff) | adds `decisions` (Q5) | `view` | 200 |
| `GET /review-queue` | **new** (Q3) | `view_studio` | 200 |

### 5.1 Existing bodies (unchanged unless marked)

```ts
// request
{ stage: "internal" | "client"; rule?: "any" | "all"; isFinal?: boolean;
  reviewers: ({ userId: string } | { guestEmail: string })[];   // 1..20
  message?: string; dueAt?: string; expectedRowVersion: number;  // the version's
  makeClientVisible?: boolean }                                  // new, client stage only
// decide
{ decision: "approve" | "request_changes"; reason?: string; expectedRowVersion?: number }
// cancel
{ expectedRowVersion: number; reason?: string /* <= 500 */ }
// amend
{ add?: Reviewer[]; remove?: string[] /* seat ids */; expectedRowVersion: number }
```

Staff responses: `{ reviewRequest, version, task }` (decide adds `decision`). Client decide response: `{ version: { id, reviewStatus } }` only.

`makeClientVisible` (Q2): a client-stage request on a version that is not client-visible answers **422 `CLIENT_VISIBILITY_REQUIRED`** unless the flag is true. With it, the command sets the flag in the same transaction and audits `version.client_visibility_changed` with before and after. It is refused (422 `REVIEW_OPTION_NOT_ALLOWED`) on an internal request. Cancelling later does not hide the version again, and the request dialog says so (§7.3).

The web sends `expectedRowVersion` for decide from the staff `openRequest.rowVersion`. Clients omit it: their view has no request row version, and the request id in the path is the real guard (§6.6, A6).

`dueAt` in the past is blocked by the dialog only; the server keeps accepting it (nothing acts on it).

### 5.2 Reviewer candidates

```ts
{ candidates: { userId: string; name: string; role: string; kind: "team" | "client" }[] }
```

- `internal`: owners and PMs, never the uploader. `client`: members of the project's client who hold a grant on it.
- The set is exactly what `seatEligible` accepts, computed with a constant number of queries. Deleted accounts are left out. No email (D1).
- Ordered by name. Not paged: a small list (B2b exemption).
- Guest email seats are not offered (Q9).

### 5.3 Decisions on the version page

```ts
decisions: { requestId: string; stage: "internal" | "client"; decision: "approve" | "request_changes";
             reason: string | null; by: { name: string; role: string | null; kind: "member" | "client" | "guest" };
             createdAt: string }[]   // every request of this version, oldest first
```

Staff only; the client and guest projections are not touched.

### 5.4 Review queue

```
GET /review-queue?view=needs_review|revisions|ready_for_client|approved|delivered
                 &assigneeId=me|none|<userId>&clientId=&reviewer=me&cursor=&limit=
```

```ts
{ items: { deliverableId, name, projectId, projectName,
           client: { id, name } | null,
           version: { id, versionNumber, durationFrames, fpsNum, fpsDen, posterUrl },
           status: ReviewStatus,
           waitingOn: "client" | "team" | null, waitingSince: string | null,
           dueAt: string | null,
           assignee: { id, name } | null }[],
  nextCursor: string | null,
  counts: { needs_review, revisions, ready_for_client, approved, delivered },
  facets: { assignees: {...}[], clients: {...}[] /* owner and PM only */ } }
```

- One row per deliverable, its current version. Archived and deleted deliverables are left out.
- `needs_review`: an open request (`waitingOn` = its stage; since = its `createdAt`). `revisions`: `changes_requested` (`team`, since the request closed). `ready_for_client`: `internal_approved`, owner and PM only. `approved` / `delivered`: split by `delivered_at`; nobody is waited on. Drafts are not listed.
- `dueAt` = the open request's, else the task's. `assignee` = the task's assignee.
- Order: due soonest, undated last, then id. `reviewer=me` keeps requests where the caller holds a pending seat (the B4 "Needs my review" query).
- Cursor: `keyset` in `packages/db/src/pagination.ts` takes a column today. B3d extends it to a named SQL expression so it can order by `coalesce(request due, task due, '9999-12-31')`, keeping microseconds and the scope check.
- Visibility is in the query (`visibleDeliverableCondition`), and `authorize` still checks each row. Posters are signed after that check. Constant query count.

### 5.5 Errors and fixed web copy

Copy for the new `CLIENT_VISIBILITY_REQUIRED` code ships in B3a, with the code. Copy for `REQUEST_CLOSED`, `ALREADY_DECIDED` and both idempotency key codes ships in B3b.

| Status, code | When | Web copy |
|---|---|---|
| 409 `REQUEST_CLOSED` | decide on a closed or replaced request | "This review has already closed. Showing the latest." (new) |
| 409 `ALREADY_DECIDED` | the seat has decided | "You have already decided on this review." (new) |
| 409 `STALE_RESOURCE` | row version moved | existing |
| 409 `INVALID_TRANSITION` | request on a version in the wrong state, or already in review | existing |
| 409 `SEAT_DECIDED` | removing a decided seat | existing |
| 409 `PROJECT_CHANGED` | video moved | existing |
| 409 `IDEMPOTENCY_IN_PROGRESS` | double submit | existing |
| 422 `REASON_REQUIRED` | changes with no reason and no own open comment | existing |
| 422 `REVIEWER_NOT_ELIGIBLE` | seat list | existing. The server message names ids and is never shown |
| 422 `REVIEW_OPTION_NOT_ALLOWED` | rule or final flag | existing |
| 422 `CLIENT_VISIBILITY_REQUIRED` | new (Q2) | "Allow the client to see this version to send it for review." |
| 422 `IDEMPOTENCY_KEY_REUSED`, 400 `IDEMPOTENCY_KEY_REQUIRED` | client bug | generic sentence, listed explicitly |
| 403 `FORBIDDEN` | role, seat, uploader | existing |
| 403 read-only | billing lock | existing read-only copy |
| 404 `NOT_FOUND` | not visible | existing |

---

## 6. Events, audit, notifications

B3 adds **no outbox event, consumer or notification type**. A8 already emits everything:

| Command | Audit | Outbox | Inbox (email) |
|---|---|---|---|
| Request | `review_request.created` (+ `version.client_visibility_changed`, new use) | `review.requested` | each seated user (yes) |
| Decide, still open | `review_request.decided` | `review.decided` | requester (no) |
| Decide, closing | + `review_request.completed`, `task.moved` | `review.decided`, `review.completed` | uploader, assignee, requester (yes); PM "ready to send to the client" after a non-final internal approval (no) |
| Cancel | `review_request.cancelled` | `review.cancelled` | pending seats (no) |
| Amend | `review_request.reviewers_amended` | `review.reviewers_amended` | added seats (yes); PM if nobody can decide (no) |

The actor is never notified of their own action. Making "action required" kinds ignore that rule is B6.

**Dependency on B4.** There is no Inbox page yet (`NAV_FLAGS.inbox` is false). B3 is usable without it: email links already open the version page (`/projects/…` for staff, `/portal/videos/…` for clients), and the queue shows what is waiting. B4 reads the rows A8 has been writing and can use `reviewer=me` for "Needs my review". B3 must emit nothing extra for it.

**Realtime:** review routes publish no invalidation today and B3 adds none (Q14). The version page and queue refetch on focus and after each action.

---

## 7. Web

### 7.1 Layout reconciliation (B3b)

DESIGN_SYSTEM §6.4 against what B2a built:

| Area | Today | B3 |
|---|---|---|
| VersionStack | in `review-header.tsx` | left side of a new 56px action row under the transport, with the status chip |
| Decide buttons | none | right side of the action row (Q6) |
| Composer | above the comment list (`review-surface.tsx`) | pinned at the bottom of the comments panel; list scrolls above it |
| Header | title, versions, visibility, share, archive, download | title and the existing secondary controls; no primary button |
| Older version | chip only | "Superseded" note; no decision buttons (no open request) |

Height budget: `100dvh - 52 - 48 - 56 - 48`, with version stack, actions and composer visible without scrolling at 1440×900 and 1280×800. Below 1024px the panel stacks under the player as today, and the action row wraps with 44px touch targets. Portal and share pages use the same component: the share page passes no actions.

### 7.2 Decide controls (B3b)

- New `components/review/decide-actions.tsx`, driven only by `version._perm`. Editors and scriptwriters get nothing.
- **Approve** ("Approve v2"): `ActionButton` with `confirmLabel="Confirm approval"`, the one primary action.
- **Request changes**: secondary button opening a Dialog with a reason field. Submit sends; on 422 `REASON_REQUIRED` the dialog stays open and shows the copy (Q10).
- One idempotency key per intent: reused on retry after a network failure, new when the body changes.
- Success: refetch version and queue, toast. 409: refetch, fixed toast, keep the frame and tab.
- Status strip: stage ("In review · Team" or "· Client"), due date, requester, request message, and for staff each seat's name and state. Decisions and reasons appear in the Details tab.
- Portal: same buttons, `comfortable` density, no seats, no rule, no internal wording. "Waiting for your review" comes from `openRequest` plus `_perm`.

### 7.3 Request review dialog (B3c)

- "Request review" in the action row, shown from `request_review_internal` / `request_review_client` in `_perm` (at most one is open for a version's state; `state` → disabled with copy, read-only → disabled). Stage follows which one is allowed.
- Reviewer picker: a search box over the candidates list with checkboxes, each tagged `Team` or `Client`. Built from existing primitives; no new dependency.
- Rule selector: managers on an internal request only. Labels from `@repo/shared` ("Any one reviewer", "Everyone must approve"). A client request is always ANY and final, so no selector.
- "This approval is final" checkbox: managers, internal stage, unchecked (D3).
- Due date and message, both optional.
- Choosing a client reviewer shows "Client can see this version". If the version is not yet visible, a required checkbox "Show this version to the client" sets `makeClientVisible`, with the line under it: "The client can still see this version if you cancel the review."
- Submit label "Send request". Errors inline, from the copy map. Candidates loading, empty ("Nobody can review this yet. Give a client contact access to the project.") and error states.
- With a request open: **Cancel request** (`ConfirmButton`) and **Edit reviewers** (same picker; decided seats cannot be removed) from the request's `_perm`.
- The project-header "Request review" (DESIGN_SYSTEM §6.3) stays with the project header in B5.

### 7.4 Review queue (B3e)

- `/review` rebuilt: `DataTable`, compact (44px), columns thumbnail 64×36, name, client and project, version, waiting on with duration, due, assignee. Sort key (due) always visible.
- Left panel, 240px, collapsible: views with counts (Needs review, Revisions, Ready for client, Approved, Delivered), Assigned (Me, Unassigned, people), Clients (owner and PM). View and filters in the URL (`nuqs`).
- Each view holds one status, so there is no status column (DESIGN_SYSTEM §6.5: hidden when every row would repeat it); the page title carries it.
- `J` / `K` move, Enter opens; ignored in text fields.
- `useCursorList` with "Load more". Legacy `@repo/ui` Badge and Skeleton and the raw palette classes go.
- Below 1024px: stacked rows, views in a `SegmentedControl`.
- Grid lens: not in B3 (Q15).

### 7.5 States

| State | Version page | Queue |
|---|---|---|
| Loading | existing `PlayerSkeleton` | row skeletons |
| Empty | — | per view, one line, e.g. "Nothing is waiting for review." |
| Error | `ErrorState` with retry | same |
| No access | existing `RequestAccessState` / "not available to you" | route is staff only |
| Read-only | decision, request, cancel and edit disabled with read-only copy; `ReadOnlyBanner` | browsing works |
| Processing or failed version | no request or decision controls | row shows the thumbnail state |

Density: queue and staff version page `compact`; portal `comfortable`.

---

## 8. Test plan

Failing first; exact status codes.

**API, oracle**
- Candidates: for every member and client in a mixed fixture, being listed equals a request with that seat succeeding; both stages.
- Queue: for owner, PM, project editor, task-scoped editor and scriptwriter, the union of all pages of each view equals the unpaged, `authorize`-filtered expectation, no duplicate or gap, including equal due dates, undated rows and microsecond ties. `counts` equals the union sizes.

**API, leak**
- With an internal request, seats, internal decision reasons and internal comments present: client and guest version GET, the paged comments route, share view, portal and decide responses carry no seat, rule, reason, decider or internal status. `decisions` is absent.
- Queue and candidates: client 403, unauthenticated 401, another workspace's version id 404 and its ids in queue filters return nothing; a task-scoped editor's queue, counts and facets name nothing outside their tasks; no email anywhere.

**API, behaviour**
- `makeClientVisible`: 422 without it, flag and audit row with it, refused on internal, 403 for a non-manager, rolled back when seats are refused; the client is then notified and can decide.
- `CHECK`s: a direct insert of 2001 characters fails.
- Races in §4, looped 50 where not forced.
- Query counts, each comparing 1 row with 50 rows and asserting the count is above zero first: candidates (1 and 50 eligible people), queue page (1 and 50 deliverables), version GET (1 and 50 decisions).
- Route inventory, tenant fuzz, matrix regeneration, existing review and Gate 1 suites.
- Migration: `drizzle-kit check` and from-scratch migrate.

**Mutation checks** (scratch copy; each must turn a test red)
1. Drop `visibleDeliverableCondition` from the queue query.
2. Drop the per-row `authorize` in the queue.
3. Drop the uploader exclusion, then the client grant filter, in candidates.
4. Drop the `set_client_visible` check on `makeClientVisible`.
5. Drop the `isClientVisible` requirement.
6. Add `decisions` to the client response.
7. Remove `FOR UPDATE` on the request in the lock chain.
8. Render the decide buttons without consulting `_perm` (web).

**Web**
- Decide: hidden for editor and scriptwriter; shown for seated PM and client; disabled for `state` and read-only with mapped copy; Approve needs two presses; `REASON_REQUIRED` keeps the dialog; 409 refetches; same key on retry, new key on edit; no server message rendered.
- Dialog: stage from `_perm`; selector and final box only for managers on internal; client tags and visibility notice; checkbox required, with the stays-visible-after-cancel line; labels from shared; cancel and edit from the request's `_perm`.
- Queue: columns, views, URL state, facets hidden for editors, `J`/`K`/Enter, load more, each state.
- Layout: action row order, composer last in the panel, share page has no actions; composer audience tests still pass.

**Manual checklist (needs a browser)**
1. Editor requests internal review from their upload; sees no decision buttons.
2. PM gets the email, opens it, comments, requests changes; editor reads the reason.
3. Editor uploads v2 and requests again; PM approves (two presses).
4. PM requests client review of the hidden v2, ticks the box; client opens the email on a 390px phone and approves.
5. ALL request with two PMs: first approval leaves it open; second closes it.
6. Two tabs: decide in one, then the other shows the closed message.
7. 1440×900 and 1280×800: stack, actions and composer visible without scrolling.
8. Keyboard only: dialog, confirm button, queue.
9. Read-only workspace: disabled controls explain why.
10. Queue on a long seeded list: order, Load more, filters, a task-scoped editor's view.

Not covered: guest decisions (B6), Inbox (B4), realtime.

---

## 9. PR split

| PR | One concern | Contents (commit layers) | Depends on |
|---|---|---|---|
| **B3a** | what the review UI needs from the server | `db: review text limits`; `api: reviewer candidates`; `api, web: client visibility on review request` (with the `CLIENT_VISIBILITY_REQUIRED` copy); `api: decisions on version detail`; `test: review races`; `docs: record B3 deferrals in ROADMAP` (§11) | **#71 merged** |
| **B3b** | deciding | `web: review action row and composer position`; `web: approve and request changes (staff, portal)`; `web: decision history and reason copy` (`REQUEST_CLOSED`, `ALREADY_DECIDED`, `IDEMPOTENCY_KEY_REUSED`, `IDEMPOTENCY_KEY_REQUIRED`); `docs: amend ARCHITECTURE §11.5 and DESIGN_SYSTEM §6.4` | **#71 merged**, B3a (decisions) |
| **B3c** | asking | `shared: review option labels`; `web: request review dialog`; `web: cancel and edit reviewers` | B3a, B3b (action row) |
| **B3d** | the queue's data | `db: keyset over an expression`; `api: review queue` | nothing open; does not wait for #71 |
| **B3e** | the queue's screen | `web: review queue table and saved views` | B3d |

**The B3b amendments:** ARCHITECTURE §11.5: the decide controls sit in the action row under the player, not in the header. DESIGN_SYSTEM §6.4: the same, and Request changes asks for a reason that is required only when the server says so (`REASON_REQUIRED`), replacing "prompts for a note, non-blocking".

**Why #71 first:** B3a and B3b change the version GET and the version and portal pages that #71 rewrites.

**Parallel** (separate worktrees): B3d with #71, B3a or B3b (only the route inventory, tenant fuzz and `api-client.ts` overlap); B3e with B3b or B3c (only `api-client.ts` and `reason-copy.ts` overlap). **Serial:** B3a, then B3b, then B3c; B3b and B3c both edit `review-surface.tsx` and `version-page.tsx`.

---

## 10. Decisions

All fifteen are **decided**, each with the default the plan recommended.

| # | Question | Decided |
|---|---|---|
| Q1 | **Reviewer picker needs a new endpoint** (§5.2). It lets an editor see the names and roles of owners and PMs. Add it? | Yes, names and roles only, no email |
| Q2 | **Client request on a hidden version** reaches nobody. Refuse it, or show the version as part of the request? | Require explicit `makeClientVisible`; atomic and audited; owner and PM only. The dialog states that the version stays visible to the client after a cancel. B6 "Send to client" builds on it |
| Q3 | **New `GET /review-queue`**, instead of the browser reading 12 projects? | Yes |
| Q4 | ROADMAP says queue "workflow statuses". Task workflow columns, or review states? Who sees the client filter? | Review states (the five views; Stitch shows the same four plus "Ready for client"). Client filter for owner and PM |
| Q5 | May staff, including the assigned editor, read every decision and reason, including a client's? | Yes; without it "changes requested" has no explanation |
| Q6 | ARCHITECTURE §11.5 puts the primary action in the header; DESIGN_SYSTEM §6.4 and ROADMAP B3 put it in the action row. Which? | Action row; amend §11.5 in B3b |
| Q7 | `expiresAt` and the expiry job were assigned to B3. The dialog spec has only a due date. Build now? | Defer to after Gate 1 and record in ROADMAP. A due date never closes a request. The guest-only-seats cleanup goes with it |
| Q8 | Comment audience change was moved to B3. Build now? | Defer to B6: it needs a rule for replies and already-seen client history |
| Q9 | Offer guest email reviewers? Guests cannot decide or get email until B6 | No; B6 adds them. The API keeps accepting them |
| Q10 | DESIGN_SYSTEM says the note prompt is non-blocking; ARCHITECTURE F5 and the server require a reason or an own open comment | ARCHITECTURE wins; reason field, required only when the server says so; amend DESIGN_SYSTEM §6.4 wording |
| Q11 | Add the two length `CHECK`s (one migration)? | Yes, with the preflight count in §2 |
| Q12 | ROADMAP names request and decide. Include cancel and edit reviewers? | Yes: the "no reviewers left" notice tells the PM to do exactly these |
| Q13 | Client decisions on the portal version page in B3; portal home redesign ("Ready for your review" hero)? | Decisions in B3b; home redesign stays with B6 |
| Q14 | Publish realtime invalidations for review commands? | Not in B3; focus refetch is enough |
| Q15 | Queue grid lens (ROADMAP: "optional") | Not in B3; table only |

**Risks**

- `makeClientVisible` is the one change that widens who sees something. It is owner/PM only, explicit, audited and mutation-checked.
- The queue is a new cross-project read; a visibility mistake there leaks names. Visibility is in SQL with `authorize` as the second check.
- Ordering by an expression touches the shared pagination helper; its existing tests must stay green.
- The action row changes client and share screens, which use the same component.
- A request whose reviewers are all removed stays open until someone cancels or edits it; B3c is what makes that possible.

## 11. Deferred items

Decided in §10. Compared with ROADMAP at the base SHA, which **does not record all of them yet**; B3a adds the missing lines.

| Item | Goes to | ROADMAP today | Change needed |
|---|---|---|---|
| `expiresAt` and the expiry job | after Gate 1 (Q7) | "A6 decisions": deferred to B3 | move |
| Closing requests whose only seats are guests | with the expiry job | "Later (expiry job)" | none |
| Comment audience change | B6 (Q8) | "A6 decisions": deferred to B3 | move |
| Guest reviewers in the picker | B6 (Q9) | not listed | add |
| Project header "Request review" | B5 | B5 has the project header bar with one primary action by role | none |
| Queue grid lens | later (Q15) | B3: "grid optional" | add under "Later" |
| Realtime invalidation for reviews | later (Q14) | not listed | add |
| Portal home "Ready for your review" hero | B6 (Q13) | B6 has the portal shell and mobile work, not the hero | add |
