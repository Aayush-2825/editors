# Gate 1 results (B9)

Run on 25 December 2026, on `main` at `c1876f6` (PRs 103, 104, 105 and 107 merged, migrations up to `0026`), plus the fixes listed below.

**Result: accepted, with one known gap.** Every line passes except one half of step 12: other open tabs update without a reload for people who are notified, but not for people who are not.

**Known gap, accepted by the project owner on 25 December 2026:** the workspace-wide live broadcast of `ARCHITECTURE.md` §6.3 is not built (finding 1). Gate 1 does not wait for it. A PR after Gate 1 takes a scoped refetch on focus together with the session limit per internet address (finding 5).

How it was run: a new database, seeded fresh, with its own Redis, storage and mail server. Google Chrome (headless, driven by a script) at 1440x900 and at 390x844 with touch. Each size had its own project. The web app ran as the development server. "Both" means both sizes.

## §12.1 The scenario

| # | Line | Role | Size | Result | Evidence |
|---|---|---|---|---|---|
| 1 | Project and task "Hero film 60s" for the Editor; Inbox "Assigned to me" | Manager, Editor | Both | **Pass** | The task appeared in the Editor's open Inbox without a reload. Made with "New video", which plans the video and its task together. |
| 2 | v1 goes processing to ready; no reviewer notified | Editor | Both | **Pass** | Both states seen. Until review was asked for, only the uploader had a notification about v1. |
| 3 | Internal review; task `in_review`; "Needs my review" | Editor, Manager | Both | **Pass** | Appeared in the Manager's open Inbox without a reload. |
| 4 | Editor's approve call is 403; no decision buttons | Editor | Both | **Pass** | `403 FORBIDDEN`, request still open, no buttons on the page. |
| 5 | Comment at frame 768; changes requested; Editor notified | Manager, Editor | Both | **Pass** | Stored at frame 768, for the team only. Task `changes_requested`, Editor's Inbox updated live. |
| 6 | v2 on the same video; v1 history intact | Editor | Both | **Pass** | v1 superseded, with its comment and decision. |
| 7 | Manager approves, not final; Inbox "Send to client" | Editor, Manager | Both | **Pass** | No earning. Task `in_progress`, as §4.3 says. |
| 8 | Sent to the Client and a Guest; both see only v2 | Manager, Client, Guest | Both | **Pass** | Both got mail. v1 is 404 for the Client and absent from the Guest's response. On the phone run the link had a passcode. |
| 9 | Guest comments; approval without a code refused; with the code it counts | Guest | Both | **Pass** | `403 email_unverified`, then approved with the mailed code. Task `approved`, one earning of $75.00. |
| 10 | Delivered; Client told; download authorised and audited | Manager, Client | Both | **Pass** | Mail "Final files ready", `hero_v2.mov` downloaded, `asset.download_authorized` in the audit log. |
| 11 | Retry and second tab: no second earning, `REQUEST_CLOSED` | Guest, Client | Both | **Pass** | Same key: the first answer again. Second tab and the Client's old tab: `409 REQUEST_CLOSED`. Still one decision and one earning. |
| 12a | Every audit entry has actor, target, before and after | Owner, Manager | Both | **Pass after fixes** | No entry of the run lacks an actor or a target. Three changes had no before and after: fixed (B, C). The old pay rate and the old value of the payout switch are now stored in the metadata of the entry, for Owners only; the API sends them to nobody and no screen shows them yet. The Manager sees no amounts; Editor and Client are refused. Actions outside the scenario: finding 3. |
| 12b | Other open tabs update without reload | All | Both | **Fail, accepted as a known gap** | Passes for people who are notified, after fix A. An Owner's open project page, version page and task board did not change. The version page catches up when its tab gets the focus; the board needs a reload. Finding 1. |

The Owner's part was to turn payouts on, set the rate, watch open pages, and read the audit log.

## Demo 3

| Line | Role | Size | Result | Evidence |
|---|---|---|---|---|
| Who is late and what is waiting | Owner | Both | **Pass** | Home: "Priya Natarajan, 3 open tasks, 2 overdue", and "Waiting on review: Reel 1". |
| A manager drags a task | Manager | Both | **Pass** | Mouse and keyboard on desktop, finger and keyboard on the phone. "In Review" refuses a card and says why. |
| A deleted video comes back | Manager, Editor | Both | **Pass** | It leaves the project and answers 404, then is restored with its version and note. The Editor can play it. An approved, delivered or reviewed video cannot be deleted, by design. |
| An unpaid workspace turns read-only everywhere within seconds | All five | Both | **Pass** | Ten open pages locked in 2.9 to 6.0 s and opened again 5.7 to 8.6 s after the payment. A write that worked before the lock got `403 read_only` for each role, and nothing was written. The Client could still watch. |

The hourly unpaid check was started by hand through the worker's own queue. The invoice and the payment were made through the platform API, not the console's pages.

**Role sweep:** 22 pages each for Owner, Manager and Editor, 9 for the Client and 3 for the Guest, at both sizes. No sideways scrolling, page errors or 5xx answers. The Client is sent from the studio's pages to the portal (Payouts says it is not available), and the Guest to sign-in. A first phone sweep, run while the type check kept the machine busy, had one 503 from `/get-session`: the rate limiter refuses when its counter takes over a second, by design. The repeat had none.

## §12.2 Test matrix

Run against separate test databases. All **Pass**.

| Item | Tests |
|---|---|
| Permission matrix | `packages/authz/test/matrix.test.ts` |
| Tenant fuzz | `apps/api/test/tenant-fuzz.test.ts` |
| Projection snapshots | `packages/authz/test/views.test.ts` |
| Concurrency | `review-races`, `concurrency` (`apps/api/src/*.integration.test.ts`) |
| Idempotency | `gate1-scenario`, `uploads`, `billing-webhook` (same folder) |
| Relay | `apps/worker/src/outbox-relay.integration.test.ts` |
| Realtime eviction, two instances | `apps/realtime/src/access-eviction.test.ts` |
| Read-only allowlist | `route-inventory`, `workspace-access` (`apps/api/src`) |
| Timing fixtures | `packages/shared/src/timing.test.ts` |
| Constant query counts | `review-query-count`, `pagination-lists` (`apps/api/src`) |

| Suite | Result |
|---|---|
| API, whole suite at `d1cb554` | 2,438 passed, 1 todo; golden contracts 51 passed |
| Web, whole suite | 1,705 passed |
| `authz` 141, `shared` 220, `domain` 2,092, `commands` 49, `events` 34, `storage` 74, `auth` 18 | All passed |
| `db` 250, `realtime` 88 (1 todo), `worker` 181 | All passed |
| Lint, types, boundaries, production web build | Passed |

Runs that were not clean, for the record:

- An earlier full API run, as three parts at once, had 8 failures in `hierarchy-reads`, `inbox` and `reviews-locking`: seven timeouts, and a query count straight after them. Each file passed alone, and so did the full run above, with five workers.
- `auth`, two `db` tests and some API files failed at first because my test database was not migrated or lacked settings. They passed once that was put right.

## Fixed in this PR

Each has a test that failed first.

| | Commit | What was wrong |
|---|---|---|
| A | `b959873` | An open version page, the review queue and the tasks did not change when a notification arrived. |
| B | `fb0714b` | The audit entry of a delivery had no before and after. |
| C | `2c126b0` | The audit entries of a pay rate and of the payout switch did not keep the old value. It is stored now (`before` and `after` in the metadata) and not shown yet: the API leaves both out for everyone. If a screen shows them later, it must be to Owners only. |
| D | `6ced297` | The audit log called an earning, a restore and an exported report "made a change to". |

`d1cb554` corrects a type error in the test of B.

## Findings, not fixed

### 1. Medium: people who are not notified see old data until they reload
- **Status:** known gap, accepted for Gate 1. The first step is done in PR #110: staff lists that are older than 30 seconds are read again when their tab gets the focus. The broadcast of §6.3 is still open, so a tab that stays in view does not change.
- **Where:** §6.3 is not built. No command publishes `queryKeys`; the web app reacts only to `notification:new` (`apps/web/src/components/notifications/notification-provider.tsx`). The fallback on focus is off by default (`apps/web/src/components/base-providers.tsx:40`), and the portal and share pages open no socket (`apps/web/src/components/route-providers.tsx`).
- **Repro:** open `/tasks` as the Owner. Create a task as the Manager. The Owner's board does not show it, also after leaving the tab and coming back.
- **Proposal:** after Gate 1, a PR that refetches on focus for chosen queries, done together with finding 5 because it adds requests. Then build §6.3: publish the message after commit, forward it in `apps/realtime` to authorised rooms, and invalidate the keys in the web app.

### 2. Low: search can return different rows for the same question
- **Where:** `apps/api/src/routes/search.ts:172`, `:189`, `:204` sort by `updatedAt` alone, with a limit.
- **Repro:** run `golden-contracts` on a Postgres with `fsync=off` and `max_connections=300`: two tests fail on row order. With default settings all pass.
- **Proposal:** add `id` as the second sort key and record the golden contract again. It is a frozen contract, so it was left alone.

### 3. Low: five other audit actions keep no before and after
- **Where:** `comment.audience_changed` (`apps/api/src/commands/comments.ts:243`), `share_link.updated` (`apps/api/src/commands/share-links.ts:212`), `deliverable.reopened` (`apps/api/src/commands/deliverables.ts:94`), `workspace.settings_updated` (`apps/api/src/routes/platform.ts:375`), `member.client_access_updated` (`apps/api/src/routes/workspace.ts:915`).
- **Repro:** change who sees a comment, then open Settings, Audit log: the entry does not say what it was before.
- **Proposal:** read the old value under the lock that each command already takes, store `before` and `after`, and add the action to `CHANGES` in `apps/api/src/lib/audit-view.ts`.

### 4. Low: the Owner's audit log does not show the amount of an earning
- **Where:** `packages/commands/src/ledger.ts:111` and `:167` keep the amount inside `after`; `apps/api/src/lib/audit-view.ts` shows only top-level amounts.
- **Repro:** approve a video as the last reviewer, then open the audit log as the Owner: "recorded an earning for Hero film 60s", with no amount.
- **Proposal:** have `shownOf` read `after.amountCents` and `after.currency` for this action, for owners only, with a test that a manager still sees none.

### 5. Low: people behind one internet address share a session limit
- **Status:** fixed in PR #110: 100 requests a minute for each session, 1,000 for each address (`.planning/DEPLOY-CHECKLIST.md`).
- **Where:** `/get-session` allows 100 requests a minute per IP address (`AUTH_FLOW_RULES` in `apps/api/src/plugins/auth-rate-limit.ts`).
- **Repro:** three people at one address opened about 70 full pages in 52 seconds; some requests got 429. No page broke and nobody was signed out.
- **Proposal:** count this one path per session cookie, with a higher limit per address.

### 6. Low: a guest's old tab mails a code for a closed review
- **Where:** `press` in `apps/web/src/components/guest/guest-decide.tsx` asks for the code before it reads the review again.
- **Repro:** open the link in two tabs, approve in the first, press Approve in the second. A code dialog opens and another mail is sent. Nothing can be decided twice.
- **Proposal:** call `reload()` first, and say "This review is closed." when there is no open request.

## Not run

- Other browsers (Safari, Firefox), a real phone, and a production deployment. The production build was made, but the browser run used the development server.
- The platform console's pages, sign-in with Google, and mail outside the test mailbox.
- The code dialog of finding 6 was not completed to the end.
