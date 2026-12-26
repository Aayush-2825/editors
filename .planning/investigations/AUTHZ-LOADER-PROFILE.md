# Investigation: what authorization costs a request

- **Branch:** `docs/authz-loader-profile`, base `origin/main` at `f8b539c98bc2d51b241043e89a872ec509682347`
- **Scope:** measurement and a plan. Nothing in the product changed. New files: this one and `apps/api/src/scripts/profile-authz.ts`.
- **Environment:** Windows 11, Node v22.24.0, Postgres 16.16 in Docker on the same machine, pool of 10, `app_runtime` role. A bare `select 1` takes 0.8 ms from Node.
- **Data:** two throwaway databases from `createTestDatabase`, dropped afterwards. The dev database was neither read nor written.

## Summary

1. **"6 to 7 queries" is right, and it is only the start.** `requireRequestAuthz` sends 6 queries for staff and 7 for a client, one after another. `loadPolicyContext` then adds 1 to 10, so authorization sends 6 to 17 of a request's 10 to 28 queries.
2. **Authorization is most of the database time on eight of the ten routes** (55 to 86 %). The exceptions are the guest share view (33 to 43 %) and home (28 to 39 %).
3. **The number of queries does not grow with the data.** Every route sent the same number at 1x and at 20x. There is no N+1.
4. **The cost is round trips, not rows.** Postgres spends 0.1 to 2.4 ms on a loader query, mostly planning it; at 20x the times are the same within noise. What helps is fewer queries in sequence.
5. **Two of the identity queries are repeats:** the workspace and the user are each read twice in a row.
6. **Two queries multiply rows.** `loadActor` multiplies a person's project assignments by their tasks: 50 assignments and 200 tasks return 10,000 rows and take 26 ms; one row with arrays takes 2 ms. C2 multiplies each deliverable's review requests by its ledger rows. That one stayed small here and was not tried with more.
7. **Recommended:** steps 1 to 5 of the plan. They change no rule, and they take the edited list from 14 round trips in sequence to 8 and the review page from 17 to 10.

## 1. Results

"Authorization" is identity + actor + context. "In sequence" is the longest chain of queries that did not overlap, the shorter of the two sizes: queries sent together can miss each other by chance, which makes a chain look longer. "Repeated" counts queries sent again with the same text and values. Times are medians of 25 runs, in ms, 1x / 20x.

| Route | As | Queries | Identity + actor + context | In sequence | Repeated | Authorization ms | Its share of database time | Database ms | Request p50 ms | Request p95 ms |
|---|---|---|---|---|---|---|---|---|---|---|
| project workspace | pm | 10 | 5 + 1 + 2 = 8 | 10 | 0 | 9.5 / 8.6 | 76 / 75 % | 12.5 / 11.4 | 19.8 / 17.5 | 26.7 / 35.1 |
| project workspace | editor | 10 | 5 + 1 + 2 = 8 | 10 | 0 | 9.1 / 8.6 | 75 / 76 % | 12.1 / 11.3 | 19.8 / 18.5 | 39.8 / 34.8 |
| edited list | pm | 14 | 5 + 1 + 6 = 12 | 14 | 1 | 16.6 / 14.9 | 78 / 76 % | 21.3 / 19.7 | 30.5 / 34.4 | 55.0 / 60.1 |
| edited list | editor | 14 | 5 + 1 + 6 = 12 | 14 | 1 | 16.8 / 15.3 | 78 / 75 % | 21.6 / 20.2 | 32.4 / 39.1 | 50.6 / 62.3 |
| raw list | pm | 13 | 5 + 1 + 4 = 10 | 13 | 1 | 12.8 / 11.4 | 59 / 60 % | 21.7 / 19.0 | 30.8 / 26.6 | 52.2 / 44.8 |
| raw list | editor | 13 | 5 + 1 + 4 = 10 | 13 | 1 | 15.5 / 13.1 | 64 / 63 % | 24.4 / 20.8 | 34.8 / 29.1 | 58.7 / 41.1 |
| tasks | pm | 12 | 5 + 1 + 5 = 11 | 12 | 2 | 15.0 / 13.2 | 86 / 85 % | 17.4 / 15.6 | 27.7 / 24.7 | 43.9 / 42.6 |
| tasks | editor | 12 | 5 + 1 + 5 = 11 | 12 | 2 | 15.0 / 13.1 | 84 / 84 % | 17.8 / 15.6 | 27.5 / 24.7 | 42.0 / 44.9 |
| tasks board | pm | 28 | 5 + 1 + 5 = 11 | 16 | 2 | 15.1 / 12.3 | 23 / 22 % | 65.6 / 55.1 | 41.1 / 39.9 | 79.0 / 88.4 |
| tasks board | editor | 28 | 5 + 1 + 5 = 11 | 16 | 2 | 14.9 / 13.4 | 21 / 21 % | 70.2 / 62.5 | 45.4 / 43.3 | 76.7 / 73.9 |
| review page | pm | 17 | 5 + 1 + 5 = 11 | 17 | 0 | 17.4 / 14.5 | 66 / 68 % | 26.4 / 21.4 | 42.5 / 30.7 | 57.3 / 56.6 |
| review page | editor | 17 | 5 + 1 + 5 = 11 | 17 | 0 | 17.1 / 14.1 | 66 / 68 % | 25.9 / 20.7 | 40.0 / 29.1 | 52.1 / 52.1 |
| review page | client | 23 | 6 + 1 + 10 = 17 | 20 | 1 | 28.1 / 22.3 | 71 / 70 % | 39.4 / 32.0 | 48.2 / 38.0 | 82.1 / 84.5 |
| inbox (updates) | pm | 13 | 5 + 1 + 3 = 9 | 12 | 1 | 10.4 / 8.7 | 67 / 64 % | 15.7 / 13.5 | 22.9 / 20.4 | 34.8 / 28.5 |
| inbox (updates) | editor | 13 | 5 + 1 + 3 = 9 | 12 | 1 | 10.7 / 8.8 | 68 / 66 % | 15.7 / 13.5 | 24.3 / 20.4 | 39.3 / 32.7 |
| inbox (needs review) | pm | 14 | 5 + 1 + 6 = 12 | 13 | 1 | 19.0 / 16.8 | 80 / 77 % | 23.7 / 21.7 | 33.7 / 32.0 | 51.4 / 48.7 |
| portal home | client | 22 | 6 + 1 + 6 = 13 | 18 | 1 | 17.1 / 15.2 | 57 / 55 % | 29.9 / 27.7 | 34.6 / 38.4 | 45.2 / 64.9 |
| guest share view | guest | 18 | 0 + 1 + 5 = 6 | 14 | 0 | 12.4 / 9.3 | 43 / 33 % | 29.0 / 28.3 | 30.8 / 34.6 | 56.1 / 69.6 |
| tree | pm | 14 | 5 + 1 + 4 = 10 | 14 | 1 | 10.9 / 9.7 | 70 / 70 % | 15.5 / 14.0 | 25.6 / 24.3 | 42.7 / 41.8 |
| tree | editor | 13 | 5 + 1 + 3 = 9 | 13 | 1 | 10.2 / 9.4 | 65 / 65 % | 15.5 / 14.5 | 22.9 / 23.1 | 36.9 / 35.0 |
| home | owner | 19 | 5 + 1 + 1 = 7 | 19 | 1 | 7.1 / 6.1 | 31 / 29 % | 22.9 / 20.9 | 35.1 / 32.6 | 54.8 / 48.0 |
| home | pm | 17 | 5 + 1 + 1 = 7 | 17 | 1 | 7.3 / 7.0 | 39 / 36 % | 18.7 / 19.6 | 28.1 / 30.8 | 45.2 / 42.1 |
| home | editor | 22 | 5 + 1 + 1 = 7 | 22 | 2 | 6.9 / 6.8 | 28 / 28 % | 24.8 / 24.4 | 36.5 / 35.9 | 67.7 / 56.8 |

The tasks board is an eleventh row, shown because the tasks page has both views. On it, authorization is a small part: the route sends two queries for each of seven lanes.

How to read the times:

- **Differences between 1x and 20x are noise.** The identity queries cannot depend on the size of the data, yet they took 4.1 to 4.8 ms at 1x and 3.6 to 4.1 ms at 20x. Medians of whole requests moved by up to 30 % the same way. Treat differences smaller than that as nothing.
- **"Request" is longer than "database"** because it includes Fastify, Zod, the rules and signing URLs. It is measured with `app.inject`, so without HTTP, the Next.js proxy or a browser.
- One or two runs per size were left out for the client's review page and the guest share view. They sent five more queries, because an opening is written down again after a while (15 seconds for a version, 5 minutes for a link). That is how the product works; the usual view is described here.

### What "20x" holds

| | 1x (the seed plus a few rows) | 20x |
|---|---|---|
| Projects, deliverables, tasks, versions | 1, 2, 2, 3 | 20, 40, 40, 60 |
| Members, project assignments, clients | 5, 3, 1 | 100, 60, 10 |
| Comments, review requests, decisions | 4, 4, 3 | 118, 80, 60 |
| Raw folders, raw files, notifications | 1, 2, 10 | 20, 40, 200 |
| Workspaces, containers, share links | 1, 1, 2 | 1, 1, 2 |

This is still a small workspace. It shows that the shape does not change with the data, not how the queries behave with 100,000 rows.

### Where a loader query spends its time

`EXPLAIN (ANALYZE)`, median of 15, 20x, as the editor. Another session was running tests on the server during this part.

| Query | Planning ms | Execution ms | Rows |
|---|---|---|---|
| `loadActor` | 0.37 | 0.25 | 200 |
| C1 workspace | 0.08 | 0.04 | 2 |
| C2 deliverables, list of 20 / review page | 0.36 / 0.80 | 0.20 / 0.26 | 40 / 3 |
| C3 projects, list of 20 / review page | 0.78 / 1.85 | 0.27 / 0.50 | 20 / 1 |
| C4 versions, list of 20 / review page | 0.11 / 0.19 | 0.03 / 0.12 | 10 / 1 |
| C5 requests, review page | 0.30 | 0.07 | 0 |

C3 is the most expensive query to plan, because it nests the subqueries of C2 inside its own.

## 2. Each authorization query

Times are the range of medians over the routes at 20x, measured on the wire.

### Identity: `requireAuthenticatedActor` and `resolveVerifiedTenantContext`

| | Loads | ms | Can it run in parallel or be merged? | Needed for |
|---|---|---|---|---|
| I1 | `users` by id: name, email, flags, `deleted_at` | 0.9–1.2 | with I2: neither needs the other | every signed-in request |
| I2 | `workspaces` by slug: id, status | 0.6–0.8 | with I1 | every signed-in request |
| I3 | `workspaces` by slug, whole row | 0.6–0.8 | **repeats I2** | nothing I2 could not have answered |
| I4 | `users` by id: `deleted_at` | 0.6–0.8 | **repeats I1** | nothing I1 did not answer |
| I5 | `workspace_members`, whole row | 0.7–0.8 | needs the ids of I1 and I2; one statement can join all three | every signed-in request |
| I6 | `client_project_access`, clients only | 0.6 | **`loadActor` reads the same rows** | `TenantContext.allowedProjectIds`: `GET /workspace` returns it, and `assertClientScope` (`packages/auth/src/rbac.ts`) checks it, which no app calls. `authorize` never reads it |

The session costs no query: the cookie cache answers it, and without the cookie Redis does (still 10 queries for the project workspace, with an in-memory stand-in for Redis).

### The actor

| | Loads | ms | Can it be merged? | Needed for |
|---|---|---|---|---|
| A | `loadActor`: role, epoch, client, assignments, client access, tasks | 1.3–2.2 | It joins three independent lists, so rows multiply. Three arrays in one row would not. | Role and epoch: always. Assignments and tasks: only editors and scriptwriters. A project manager's assignments are fetched and then dropped (20 rows at 20x), because their grants are workspace-wide. |
| G | `loadGuestActor`: the guest behind a session | 0.9 | The route reads the same session just before, to check the cookie | guests with a session |

### The context: `loadPolicyContext`

| | Loads | ms | Depends on | Needed only for |
|---|---|---|---|---|
| C1 | workspace status, owners, the actor's current epoch, asked-for members and payouts | 0.9–1.8 | nothing | Status and epoch: every decision. Owners: only settling a payout (`rules/actions.ts:393`). |
| C2 | deliverables, their links, whether requests or ledger rows exist | 1.7–2.4 | nothing: it uses subqueries, not ids from C1 | The requests and ledger joins: only deletes (`rules/actions.ts:251-261`). They are two independent joins (`context.ts:323-324`), so a deliverable with *r* requests and *l* ledger rows returns *r × l* rows. |
| C3 | projects, tasks, comments on tasks, links | 1.5–3.9 | nothing | every decision about work |
| C4 | asked-for versions with comments, and client-visible siblings | 1.2–2.3 | nothing | The siblings: only what clients and guests may see (`rules/visibility.ts:144`). On the edited list, staff pay for this query and no rule reads the answer. |
| C5 | open requests and reviewer seats | 0.9–1.5 | nothing | review actions, and what clients see of a request |
| C6 | containers, and whether each leads to work | 0.8 | the actor's current grants, so C1 | tree routes |
| C7 | raw folders and files, and whether each is assigned | 1.8–3.8 | the actor's current grants, so C1 | raw routes |
| D | `loadDeleted` (`context.ts:574`): soft-deleted items, one query for each kind asked about, so up to 6 in sequence | not measured | nothing | "Recently deleted" and restoring (`routes/recently-deleted.ts`). None of the ten routes asks for it, so it sent nothing here. |

- **Parallel:** C2 to C5 never wait for each other's ids, and neither do the up to 6 queries of `loadDeleted`. They run one after another only because each is awaited.
- **After C1:** C1 says whether the grants are out of date (§5.8). C6 and C7 use the grants, so they must follow it.
- **"Only for some actions" saves less than it looks.** A route that answers `_perm` asks about every action, so it needs every fact. Only a load that feeds a single `view` could leave facts out.

## 3. Each route, query by query

Codes are those of section 2. `I` is I1 to I5 (plus I6 for a client). Queries after "→" wait for those before; "∥" run together today. **Bold** marks a query sent before with the same values.

| Route | Order today | What the route's own queries load | What could change |
|---|---|---|---|
| Project workspace | I → A → C1 → C3 → R1 → R2 | R1 project and client; R2 its people | R1 ∥ R2 |
| Edited list | I → A → C1 → C3 → R1 → R2 → **C1** → C2 → C3 → C4 | R1 the page of videos; R2 their versions | C2 ∥ C3 ∥ C4; R2 ∥ the second load, both need only R1's ids |
| Raw list | I → A → C1 → C3 → R1 → R2 → **C1** → C7 → R3 | R1 folders; R2 files; R3 who the items are assigned to | R3 ∥ the second load |
| Tasks | I → A → C1 → **C1** → C3 → R1 → **C1** → C3 | R1 the page of tasks | The first two loads can be one: every context carries the workspace |
| Tasks board | I → A → C1 → **C1** → C3 → R1 → 7 counts ∥, then 7 pages ∥ → R16 → R17 → **C1** → C3 | R1 lanes; a count and a page per lane; R16 videos; R17 versions | As tasks. The lanes use 7 of the 10 connections at once |
| Review page, staff | I → A → C1 → C2 → C3 → C4 → C5 → R1 … R6 | R1 version and video; R2 all versions; R3 uploaders; R4 annotations; R5 open request; R6 decisions | C2 to C5 ∥; R2 to R6 ∥ after R1 |
| Review page, client | I → A → C1 to C5 → R1 → R2 → R3 → (**C1**, C2 to C5) ∥ (3 view queries) | R1, R2 as above; R3 openings to write down; view data | C2 to C5 ∥, in both loads |
| Inbox, updates | I → A → C1 → R1 → R2 → (**C1**, C3) ∥ R3 → R4 | R1 notifications; R2 grouped counts; R3 names; R4 channels | R4 was sent with an impossible condition (`false`) and could be skipped when there are no channels |
| Inbox, needs review | I → A → C1 → R1 → (**C1**, C2 to C5) ∥ R2 | R1 the reviewer's queue; R2 names | C2 to C5 ∥ |
| Portal home | I → A → C1 → R1 … R5 → (**C1**, C2 to C5) ∥ (4 view queries) | R1 workspace; R2 client; R3 projects; R4 deliverables; R5 versions; view data, starting with the projects by id | R1 ∥ R2 ∥ R3; C2 to C5 ∥ |
| Guest share view | R1 … R7 → G → R8 → (C1 to C5) ∥ (4 view queries) | R1 link by token; R2 link; R3 project; R4 workspace; R5 guest session; R6 deliverables; R7 versions; R8 openings | R1 and R2 read the same link, R5 and G the same session |
| Tree | I → A → C1 → R1 → R2 → R3 → R4 → **C1** → C3 → C6 (seen for the manager only, see below) | R1 client; R2 containers with counts; R3 projects; R4 video counts | R2 ∥ R3; C3 ∥ C6 |
| Home | I → A → C1 → 10 to 15 widget queries, one by one | time zone (read 2 to 3 times), people, workload, waiting reviews, four activity counts, upload dates, storage | The widgets do not need each other; the zone can be read once |

The tree asks for containers for every role (`routes/hierarchy.ts:241`). C6 was missing for the editor only because this test data gives that editor no container to see, and an empty list sends no query. An editor with containers sends 14 queries, like the manager.

## 4. Candidates, tried outside the product

Run against the 20x database, medians of 60 (25 for the last row), with no other test database in use when the run started. These are replays of the SQL, not changes to the loader. They are timed in Node, so they are longer than the times on the wire in section 1.

| Candidate | Today | Candidate |
|---|---|---|
| Identity without the repeats (I1, I3, I5) | 5.7 ms | 3.7 ms |
| Identity: I1 and I3 together, then I5 | 5.7 ms | 2.7 ms |
| Identity in one statement | 5.7 ms | **1.7 ms** |
| Context of the edited list: C1, then the rest together | 10.9 ms | **6.4 ms** (all together: 5.0) |
| Context of the review page: C1, then the rest together | 12.9 ms | **6.9 ms** (all together: 5.5) |
| Context of one project (C1, C3) | 3.3 ms | 3.2 ms: nothing to gain with two queries |
| `loadActor` as one row, 10 assignments and 20 tasks (200 rows) | 4.0 ms | 2.1 ms |
| `loadActor` as one row, 50 assignments and 200 tasks (10,000 rows) | 25.8 ms | **2.1 ms** |

**Under load.** With 20 callers sharing the pool of 10, "C1, then the rest together" did not reduce throughput: 600 loads a second against 526 for the edited list, and 391 against 370 for the review page. Each was one trial, so read it as "no harm seen", not as a gain. The advantage is mostly gone when the pool is full.

## 5. Plan

Each step is its own PR. The oracle, leak and matrix tests must pass **unchanged** in every step.

| Step | Change | Round trips saved | Risk |
|---|---|---|---|
| 1 | **Tests first.** For every role and every kind of ref, compare the whole `PolicyContext` of the new code with a frozen copy of today's loader. Add the missing order-of-refusal tests (below). | none | None: tests only |
| 2 | **Identity without the repeats**, then in one statement (I1 to I6) | 4, clients 5 | **Medium.** The order of refusals must stay: 401 no session, 401 deleted account, 400/403 slug, 404 workspace, 403 suspended, 403 not a member. Today the slug is read after the account check. |
| 3 | **`loadActor` in one row**, with assignments and tasks only for roles that use them | none; stops the growth | **Medium.** These are the grants. A wrong filter gives or takes access. |
| 4 | **C2 to C7 together after C1**, except inside a transaction. The queries of `loadDeleted` too, which still run one by one after C7 | 1 to 3 per load with 3 or more queries; up to 5 for "Recently deleted" | **Medium.** Same SQL, different timing. One load can then hold 6 of the pool's 10 connections. |
| 5 | **Tasks: one load for the workspace and the project** | 1 | **Low.** Same decisions from one context. Which refusal comes first must stay. |
| 6 | **Route queries together**, and home's zone read once | varies, most on home | **Low** for authorization, but it uses more connections per request. Measure the pool first. |

### Rules the steps must keep

- **Never merge `loadActor` with C1.** C1 reads the epoch *after* the grants were read, which is how a revocation in between is noticed (§5.8). In one statement the check would compare a value with itself and always pass.
- **Know what the epoch does not cover.** `permission_epoch` moves only when a member's role or client changes, when an assignment or a client grant is removed (the triggers of `0014_permission_epoch_triggers.sql`), and when a project is deleted or restored (`bumpPermissionEpochs`, `commands/member-locks.ts:22`). A removed member has no row left, and the loader gives them nothing. **Reassigning a task does not move it**, although `rules/visibility.ts:98-103` decides from the task ids cached with the actor. An editor who loses a task between `loadActor` and the decision is still let in for that request; the next one reads the tasks again. That is so today. No step may widen it, for example by keeping an actor longer than one request.
- **Never share C1 between two loads of a request** without deciding it on purpose. The repeat looks like waste, but it is the second epoch check, made just before the rows are shown. Merging two loads made at the same moment, as in step 5, is different and safe.
- **Stay in sequence inside a transaction**, which has one connection. `pg` 8.23.1 deprecates sending a query while another runs on the same client, and version 9 will refuse it. Its warning is no safety net: it comes only when a third query is sent while one runs and one waits. The callers are `POST /projects` (`routes/projects.ts:331`) and the inbox and email consumers, which resolve their recipients inside a transaction.
- **The loader cannot tell today that it is in a transaction.** `ScopedRepository` has no marker for it, so step 4 must pass one or expose one. Setting it in `ScopedRepository.transaction` alone is not enough: `runConsumer` (`packages/db/src/outbox.ts:174-187`) opens the transaction itself and builds an ordinary repository on it.
- **A fact that was not loaded must not read as "no".** `hasHistory: false` *allows* a delete, and `hasLedgerEntries` is optional with "absent means no". A *partial* list is as bad: if `ownerUserIds` held only the caller, the guard of D13 (`packages/domain/src/machines/payout-request.ts:26-28`) would take them for the only owner and `authorize` would let them settle their own payout. The payout command reads the owners again in its transaction (`commands/payouts.ts:52-55`), but `authorize` must not lean on that.
- **Keep guests' and clients' rows out of reach until the decision.** Running a route's rows alongside the load is fine only if nothing is signed or answered before `authorize`.

### Callers outside the request

The loaders also decide who else is involved, so steps 3 and 4 reach further than the routes:

- **Reviewer seats:** `loadActor` decides who may be seated, and whose seat becomes ineligible (`commands/reviews.ts:317, 978`), inside the command's transaction.
- **Notifications:** both loaders decide who hears of an event (`packages/events/src/consumers/deliveries.ts:737-739`).
- **Mail to guests:** `loadPolicyContext` decides whether a guest's link still shows the version (`deliveries.ts:878`).

A mistake here sends a title or a link to someone who may not see the work, and no route test would notice.

### Which tests prove each step

| Test | 2 | 3 | 4 | 5 | 6 |
|---|---|---|---|---|---|
| New: old and new `PolicyContext` are equal | | x | x | | |
| `packages/authz` `matrix`, `load`, `views`, `containers`, `raw`, `authorize`, `allowed-actions` | | x | x | | |
| `packages/authz` `query-count` (exact counts) | | x | x | | |
| Oracles: `pagination`, `pagination-lists`, `hierarchy-reads`, `raw-reads`, `review-queue` | x | x | x | x | x |
| Leaks: `external-leak`, `deleted-readers` | x | x | x | | x |
| Tenancy: `tenant-isolation`, `tenant-fuzz`, `platform-lockout` | x | x | x | x | |
| Revocation: `permission-epoch`, `authz-middleware`, and the stale actor test in `load` | x | x | x | | |
| Refusals: `api` (404 workspace, 403 suspended), `workspace-access` | x | | | x | |
| Reviewer seats: `reviewer-eligibility`, `reviews-locking`, `review-races` | | x | | | |
| Recipients: `reviews-consumers`, `client-mails`, and `guest-mail` in `apps/worker` | | x | x | | |
| `guest-sessions` | | | x | | x |
| Exact answers: `golden-contracts`, `golden-hierarchy` | x | x | x | x | x |
| `board`, `inbox`, `home`, `review-query-count` | | | x | x | x |

**Gaps to fill in step 1.** I found no test for these:

- the 401 for a session whose account was deleted, by its message, and the order of the refusals when two apply at once;
- a revocation that lands between `loadActor` and `loadPolicyContext`, or between the two loads of one request, over HTTP. It must be one that moves the epoch: a role downgrade (manager to editor), a removed project assignment (for an editor with no task in that project), a removed client grant, and a changed client. A reassigned task does not move the epoch, so it cannot prove this check;
- the loader inside a transaction sending one query at a time. Call `loadPolicyContext` directly with a transaction's repository and several kinds of ref at once (versions, containers, raw items, deleted items), record when each query starts and ends, and assert that none overlap. `POST /projects` would not show it, because it sends only C1 and then C3; nor would waiting for the warning of `pg`. Run the same refs outside a transaction and assert that they *do* overlap, so the test cannot pass by accident. Cover a repository built the way `runConsumer` builds it;
- `loadActor` for someone with many assignments *and* many tasks, checked for rows and not only for queries.

Step 4 keeps every query count, so `query-count` needs no edit. Steps 2 and 5 lower the counts of whole requests; a test that pins such a number would need a reviewed change.

### What the plan gives

Queries in sequence, counted from section 3 for steps 2, 4 and 5. This is arithmetic, not a measurement.

| Route | Today | After |
|---|---|---|
| Project workspace | 10 | 6 |
| Edited list | 14 | 8 |
| Raw list | 13 | 9 |
| Tasks / board | 12 / 16 | 7 / 11 |
| Review page, staff / client | 17 / 20 | 10 / 10 |
| Inbox, updates / needs review | 12 / 13 | 8 / 6 |
| Portal home | 18 | 12 |
| Guest share view | 14 | 13 |
| Tree, manager / editor (without containers) | 14 / 13 | 9 / 9 |
| Home, owner / manager / editor | 19 / 17 / 22 | 15 / 13 / 18 |

Each round trip saved is worth about 0.8 ms here, and one network round trip plus planning in production.

### Considered and not recommended

- **Caching grants or decisions between requests**, in memory or Redis. It would save the most, but a missed invalidation is a leak.
- **Loading facts by action.** The facts are joins in queries that are sent anyway, so it saves little, and forgetting one can allow a delete.
- **Skipping C4 for staff lists.** The answer is unused, but after step 4 it runs beside slower queries and costs almost no time.
- **Prepared statements**, to save planning. Plausible, since planning is most of the server's work, but lists of ids change the text and a pooler in front of Postgres may not support them. Worth its own measurement.

## 6. Not measured

- **A real network.** Postgres ran on the same machine. With 2 ms between API and database, sequence matters more than anything here shows.
- **Production sizes and plans.** 20x is 40 deliverables. Nothing here says how the queries behave with many workspaces or 100,000 rows.
- **Real Redis, HTTP, the Next.js proxy, the browser.** Sessions came from an in-memory stand-in, requests from `app.inject`.
- **Concurrent requests to whole routes.** Only two context loads were tried under load, once each.
- **The plan itself.** No step is implemented. Section 4 replays SQL by hand, and its one-statement identity and one-row actor were not compared with today's results for equality.
- **Writes, sockets, the worker**, and any route not listed. The loaders' use in `packages/events` and in the review commands was read, not measured.
- **Cold starts.** Five warm-up rounds were left out.
- **CPU and memory** in Node, beyond the gap between request and database time.
- **The scriptwriter role, and an anonymous guest** without a session.
- **Linux**, which CI and production use.

## 7. Running it again

The script fills and reads only databases named like those of `createTestDatabase`, and refuses any other. Creating and dropping them is left to a small runner, because app code may not import `@repo/db/testing`. Save it anywhere outside the repository as `run.mjs`:

```js
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

const [root, out] = process.argv.slice(2);
const { createTestDatabase } = await import(pathToFileURL(`${root}/packages/db/dist/testing.js`).href);
const script = (args, urls) =>
  new Promise((resolve, reject) => {
    const { PATH, SystemRoot, TEMP, TMP } = process.env;
    const env = { PATH, SystemRoot, TEMP, TMP, NODE_ENV: "test", DATABASE_URL: urls.runtime, MIGRATOR_DATABASE_URL: urls.migrator };
    spawn(process.execPath, [`${root}/apps/api/dist/scripts/profile-authz.js`, ...args], { stdio: "inherit", env })
      .on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${args[0]} exited with ${code}`))));
  });

for (const scale of [1, 20]) {
  const database = await createTestDatabase("authz_profile");
  try {
    await script(["fill", `--scale=${scale}`], database.urls);
    await database.analyze();
    await script(["measure", `--scale=${scale}`, "--runs=25", `--out=${out}/profile-${scale}.json`], database.urls);
  } finally {
    await database.drop();
  }
}
```

From the root of a checkout with dependencies installed, with Postgres up and an env file that has the database URLs:

```sh
pnpm turbo build --filter=@repo/api
node --env-file=.env <path>/run.mjs "$PWD" <folder for the results>
```

It prints the tables of section 1 and writes every query, with its SQL, to `profile-1.json` and `profile-20.json`. Redis is not needed. Run it while nothing else uses the server: the first attempts here were disturbed by other test suites, and were discarded.
