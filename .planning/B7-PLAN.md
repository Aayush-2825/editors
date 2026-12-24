# B7 plan: Billing console, storage meter, settings shell

## Reconciliation addendum (22 Dec 2026)

`MASTER-EXECUTION-PLAN.md` decides phases, PR grouping, branches, migration numbers and, in its §5, the lock order. **Where the text below disagrees with it, it wins.**

| Below | Now |
|---|---|
| **B7d**, one storage number | **C0**, ahead of Phase 1, its own PR, no migration: P1 adds raw footage uploads, so the total must include project files from the first demo. **P3-A1** only verifies it |
| **B7a** | **shipped** in PR #76 (`ebaa8ca`): §5.2, §5.3 and item 11 of §1 describe what it fixed |
| B7b, B7f (server) | commits of **P3-A1** (slot `0025`, invoice fields), with #76's deferred items and the lock mode of `commands/workspaces.ts` |
| B7c, B7e, B7f (web) | **P3-B1** |
| "Lands before HUB3a" | still true: soft delete is in **P3-A2**, after both |
| §5.4 previews | raw footage previews (P1-A) join the preview column: shown, never billed |
| §5.4 deleted items | a soft-deleted item counts until purged; P3-A2 adds its own line and the test |
| automatic billing | planned in a separate file written during P3, built in P7-A |

**Still valid:** money states, console commands, the sum of §5.4, alerts of §5.5, locks, races, tests.

---

Planning only. Base: `origin/main` at `a76eb1cd7d2711a23c0a327cfedd5b907eab15be`. The plan PR is `docs/plan-pack-1`.

B7 ships as separate PRs, each built from the latest `origin/main` (§9):

1. **B7a** (first): storage invoices that never expire, and the grace check that never locks.
2. **B7b**, **B7c**: platform console commands; its screen.
3. **B7d**: one storage number and its alerts.
4. **B7e**: settings shell with the Billing and storage pane.
5. **B7f**: read-only, visible and enforced everywhere.

Sources: ROADMAP B7, ARCHITECTURE F11, §4.4, §5.7 and Invariant 15, DESIGN_SYSTEM §6.8 and §6.12, `.planning/CLIENT-SCOPE.md` M3 and M10. Automatic monthly invoices, gateways and receipts are scope chunk C12, not B7.

Everything in the audits below comes from reading the code at the base SHA. Nothing was run.

---

## 1. Current state

### What exists

| File | What it does | Verdict |
|---|---|---|
| `packages/domain/src/machines/workspace-billing.ts` (116 lines) | `active`, `past_due`, `read_only`, `suspended`; `overdueLockPath`; admin lock needs a reason; a payment never lifts an admin lock | kept |
| `apps/api/src/commands/billing.ts` (375) | Invoices, prices, `runGraceCheck`, `confirmPayment`, `failPayment` | kept; the grace logic moves to a shared command |
| `apps/worker/src/billing/metering.ts` (184), `grace-worker.ts` (26) | Daily snapshot function; hourly grace enforcement, its own copy of the lock steps | one copy |
| `apps/api/src/routes/billing.ts` (453) | Owner billing page, invoices with a cursor (#71), checkout, storage purchase, signed webhook | kept; totals and alerts change |
| `apps/api/src/routes/platform-billing.ts` (93), `routes/platform.ts` (442) | Console read, create invoice, run grace check; workspaces, status, settings (prices, setup fee) | extended |
| `apps/api/src/commands/workspaces.ts` (141) | Versioned, audited status moves | reused |
| `packages/db/src/lookups.ts:167` `sumBilledStorageByWorkspace` | Versions, library resources and project files | becomes the only sum |
| `packages/shared/src/phase7.ts` | 80, 100 and 110 percent levels, 7 grace days, `computeStorageQuotaState` | extended |
| `packages/authz/src/rules/read-only.ts` | The §5.7 allowlist | kept |
| `apps/web/src/app/admin/page.tsx` (1187), `app/billing/page.tsx` (341), `app/settings/*` | Platform page; owner billing page; security and notification pages | rebuilt on `@/components/ui` |

### What is missing or wrong

1. **Abandoned checkouts block purchases.** Three unpaid storage invoices refuse a fourth (`STORAGE_INVOICE_LIMIT`), and nothing ever voids one.
2. **A failed plan payment never locks.** `failPayment` marks the invoice `overdue`. Both grace checks read only `open` invoices (`commands/billing.ts`, `metering.ts`), so the workspace stays `past_due` and writable for good. `it.todo` in `billing-pay.integration.test.ts:105`.
3. **The storage number has four versions:**

| Reader | Versions | Library resources | Project files | Reserved uploads |
|---|---|---|---|---|
| owner page (`routes/billing.ts`) | yes | yes | **no** | no |
| platform console (`lookups.ts`) | yes | yes | yes | no |
| worker snapshot (`metering.ts`) | yes | yes | yes | no |
| home widget (`routes/workload.ts`) | yes, previews included | no | no | yes |

   An owner can read 70% while the console reads 85%.
4. **Alerts are sent by a GET.** The 80, 100 and 110 percent notices go out only when an owner opens the billing page.
5. **Two hard limits disagree.** Uploads stop at `quota × (1 + burstPercent)` (`commands/uploads.ts:272`); the meter says blocked at a fixed 110%, after rounding, so 109.5% reads as 110.
6. The console can create an invoice and run the grace check. It cannot record a payment, void an invoice, extend grace, or record the setup fee on its own.
7. `GET /platform/workspaces` and `/platform/billing` are not paged (ROADMAP).
8. An owner invitation that expired cannot be sent again from the console.
9. The read-only state is enforced in the API, but a Hocuspocus connection opened before the lock keeps writing: the status is read only when it connects (`apps/realtime/src/index.ts`, `onAuthenticate`).
10. Settings is two separate pages; Billing is a third place.
11. **Opposite lock order.** Both grace checks update the invoice first and then lock the workspace (`commands/billing.ts`, `metering.ts:144`), while a payment locks the workspace first and then the invoice. A payment that arrives during the hourly check can deadlock. Two places also lock `workspaces` with `FOR UPDATE` (`commands/billing.ts:103`, `metering.ts:144`), which ARCHITECTURE §6.6 forbids.

---

## 2. Schema

One migration in B7b, from `drizzle-kit generate`. B7a needs none.

| Table | New |
|---|---|
| `workspace_invoices` | `grace_until timestamptz` null: extends the lock date for this invoice; `CHECK (grace_until IS NULL OR grace_until > due_at)` |
| `workspace_invoices` | `voided_at timestamptz`, `void_reason text` `CHECK (char_length <= 500)`; `CHECK (status <> 'void' OR voided_at IS NOT NULL)`, so an invoice paid after it was voided keeps the date (Q3) |
| `workspace_invoices` | `payment_method text` `CHECK IN ('provider','bank_transfer','cash','other')` null; `payment_reference text` `CHECK (char_length <= 160)`; `recorded_by_id` (FK users, set null) |

`status = 'void'` is already in `INVOICE_STATUSES`.

`storage_usage_snapshots` already has its unique index per workspace and day (`storage_snapshots_ws_date_uidx`); B7d only turns the worker's read-then-write into an upsert on it.

Preflight (must be 0, or the work stops and reports; nothing is deleted without a yes):

```sql
SELECT count(*) FROM workspace_invoices WHERE status = 'void';
```

**New schema objects, complete list:** six columns on `workspace_invoices`, five `CHECK`s (grace date, void date, method, two text lengths). No new table: `planConfig` already holds price, currency, storage price and quota.

---

## 3. Authz

**No new tenant action.** The console stays behind `requirePlatformAdmin`, which is not an `authorize` action: a platform admin has no tenant read access (§5.5 #6, D17).

| Who | May |
|---|---|
| Platform admin | console reads and every command in §5.1; sees names, plan, totals, invoices. Never projects, files, comments, thumbnails or member emails beyond the owner's address |
| Owner | `view_billing`, `billing_pay`, `billing_purchase_storage` (unchanged) |
| PM, editor, scriptwriter | none of it. They see the read-only banner with neutral copy |
| Client, guest | nothing. Their screens never mention billing, plans or arrears |

### Audience rules

- Amounts, invoices, prices and storage totals go to the owner only. `workload.ts` sends `storage` to every staff caller today; B7d limits it to callers with `view_billing`.
- The banner has two texts: the owner's names the reason and links to Billing; everyone else's says "This workspace is read-only. Contact your workspace owner."
- A suspended workspace answers as it does today.
- Payment references and void reasons are platform data. The owner sees the method and date, not the internal note.

### Read-only allowlist additions

None in B7. HUB-PLAN adds `save_view_preferences`.

### Matrix and inventory

The matrix gains no action; it gains rows for `view_billing` fields on the workload read. New console routes are **platform** class in the route inventory and get entries in `platform-lockout.integration.test.ts` (tenant users 403, admins without content access).

---

## 4. Lock order

`workspaces` stays first in §6.6. Invoices are locked only while the workspace row is held.

| Command | Locks, in order |
|---|---|
| grace check (both callers) | `workspaces` FOR NO KEY UPDATE, **before** any invoice (today it comes after) → its due `workspace_invoices`, ascending id |
| `confirmPayment`, `failPayment`, record payment | `workspaces` FOR NO KEY UPDATE (today) → the invoice |
| void, extend grace | the same |
| void stale storage invoices (job) | the same, one workspace per transaction |
| create invoice for storage | `workspaces` FOR NO KEY UPDATE |
| set plan, status, setup fee | `workspaces` through `updateVersioned` |
| snapshot | none; upsert on the unique key |

### Race tests

| Race | Must hold |
|---|---|
| `invoice.paid` × the void job | paid first: not voided; voided first: the payment is recorded as `paid_after_void`, quota is added, one audit row says so (Q3) |
| `invoice.paid` × grace lock | ends `active`, whichever came first; no deadlock (red on today's lock order) |
| admin lock × payment | stays `read_only`: a payment never lifts an admin lock |
| extend grace × the hourly check | extended first: not locked |
| two admins record one payment | one paid row, quota added once |
| lock × upload initiate | the upload is refused, or its session started before the lock and can still finish (Q5) |

---

## 5. API contracts

### 5.1 Platform console (F11)

Every command takes `Idempotency-Key`, writes its audit row in the transaction, and answers the new workspace row with `rowVersion`.

| Method, path (under `/api/v1/platform/workspaces/:workspaceId`) | Body | Errors |
|---|---|---|
| `POST /billing/invoices/:invoiceId/record-payment` **new** | `{ method, reference?, paidAt? }` | `INVOICE_NOT_PAYABLE` 409 |
| `POST /billing/invoices/:invoiceId/void` **new** | `{ reason }` | `INVOICE_NOT_VOIDABLE` 409 |
| `POST /billing/invoices/:invoiceId/extend-grace` **new** | `{ until }`, at most 60 days ahead | `INVOICE_NOT_PAYABLE` 409 |
| `POST /setup-fee` **new** | `{ status: "paid" \| "waived", reference? }` | `STALE_RESOURCE` 409 |
| `POST /owner-invitation/resend` **new** | `{}` | the A9.1 invitation errors |
| `PATCH /settings`, `PATCH /status` | unchanged | unchanged |
| `GET /platform/workspaces`, `/platform/billing` | + `cursor`, `limit`, `search`, `status` | `INVALID_CURSOR` |

Recording a payment calls `confirmPayment` with an event id `manual:<uuid>` and the invoice's own amount and currency, so a manual payment and a webhook run the same code: quota once, unlock when nothing else is owed, never over an admin lock.

### 5.2 Stale storage invoices (B7a)

Hourly, in the grace job: storage invoices in `open` older than 7 days become `void`. The limit of three then counts only live ones. Plan invoices are never voided by a job.

### 5.3 Grace (B7a)

One function in `packages/commands`, called by the worker and by the console's "Run grace check":

- due = plan invoices in `open` **or `overdue`** whose `coalesce(grace_until, due_at + 7 days)` has passed;
- each `open` one becomes `overdue`; then `overdueLockPath` runs once for the workspace;
- a workspace already `read_only` or `suspended` is left alone.

`grace_until` arrives with B7b; until then the expression is `due_at + 7 days`. For a failed payment the seven days count from the invoice's due date, not from the failure (Q2).

### 5.4 One storage number (B7d)

`storageUsage(workspaceId)` in `packages/db`, built from `sumBilledStorageByWorkspace`, and the only sum in the product:

- **billed** = versions (originals) + library resources + project files, **including deleted items until they are purged** (HUB-PLAN Q3) and, later, storyboard images, script files and chat attachments as each plan adds its source to this one function;
- **previews** = derived objects, shown, never billed;
- **reserved** = open upload reservations, used by the upload gate only.

Readers: owner page, console, workload widget, snapshot job, upload gate. SQL aggregates replace reading every row into memory.

The hard stop becomes one function too: `quota × (1 + burstPercent / 100)`, compared in bytes and never after rounding. With the default burst of 10 the number is unchanged.

### 5.5 Alerts

The snapshot job sends them: at 80, 100 and at the hard stop, once per crossing: when today's level is higher than the level of the snapshot before it, so no extra state is stored. The GET sends nothing. Types and preferences stay (`storage_alert`, always emailed). The meter's colours are DESIGN_SYSTEM §6.8: info, attention from 80%, urgent from 95%. 95% has no notification.

### 5.6 Errors and fixed web copy

| Code | Copy |
|---|---|
| `STORAGE_INVOICE_LIMIT` | You have three unpaid storage orders. Pay or wait: unpaid orders are cancelled after 7 days. |
| `INVOICE_NOT_PAYABLE` | This invoice is already paid or void. |
| `INVOICE_NOT_VOIDABLE` | A paid invoice cannot be voided. |
| `PLAN_PRICE_NOT_SET`, `STORAGE_PRICE_NOT_SET` | unchanged |
| `QUOTA_EXCEEDED` | Storage is full. Ask your workspace owner to add space. (the owner's copy links to Billing) |

---

## 6. Events, audit, notifications

- Audit: `billing.payment_recorded` (method, reference, admin), `billing.invoice_voided` (admin or system, reason), `billing.grace_extended` (from, until), `workspace.setup_fee_recorded`, `workspace.grace_read_only` (exists), `invitation.resent` (exists).
- **New outbox event `workspace.status_changed`** `{ workspaceId, from, to }`. The realtime consumer uses it to downgrade open sockets and Hocuspocus connections (§7.3). No content, no reason.
- Owner notices: payment recorded, invoice voided by an admin, grace extended. Not for jobs voiding an abandoned checkout.

---

## 7. Web

### 7.1 Console (B7c)

`/admin`, its own shell (DESIGN_SYSTEM §4.3). Workspaces table: name, plan, setup fee, storage ("1.4 of 2.0 TB"), status, amount due, oldest due date. A row opens a side panel: plan and prices, invoices with Record payment, Void, Extend grace, status changes, owner invitation. Every money or status action uses `ConfirmButton` with the workspace name and amount. Prices are typed in major units and sent in cents.

### 7.2 Settings shell (B7e)

Two panes: a list on the left (Security, Notifications; for owners Billing and storage), the pane on the right; comfortable density. `/billing` redirects to `/settings/billing`, and the rail's Billing entry points there. Below 768px the list is its own screen.

Billing and storage pane, in order: a strip when usage is at least 85% or the workspace is not active; plan card; storage meter with the breakdown (Videos, Files, Library, In Recently deleted) and Add storage; recent invoices with Pay. Later panes (Workspace and branding, Statuses and fields, Templates) are in DASHBOARDS-CUSTOMISATION-PLAN. No empty pane is shown before it works.

### 7.3 Read-only (B7f)

- `ReadOnlyBanner` in the App shell for `read_only`, and an attention strip for `past_due` (owner only, with the lock date).
- Every primary action reads its `_perm` denial `read_only` and shows `aria-disabled` with the reason. A sweep lists each mutating control in the app against it.
- Realtime: on `workspace.status_changed` the server closes `/yjs` connections of that workspace with a code the client understands, and they reconnect read-only; chat emits are refused as today. Depends on the message forwarding fix in SCRIPTS-V2-PLAN only for being testable end to end.
- The portal and share pages disable comment and decide with neutral copy.

| State | What shows |
|---|---|
| No plan price | plan card without Pay: "Your plan has no price yet. Contact support." |
| Payment started, not confirmed | "Waiting for confirmation" on the invoice; no promise of time |
| Locked by the platform | the owner sees "Locked by support", with no Pay button as the way out |

---

## 8. Test plan

Failing first; exact status codes.

**API and worker, oracle**
- Storage: a workspace with every kind of stored object, deleted and live, previews and reservations; each reader in §1.3's table returns the number computed by hand.
- Grace: a table of (invoice kind, status, due date, grace extension, workspace status, lock source) against the expected end state, run through the worker and through the console. Both must match.
- Meter: level and upload gate agree at each byte around 80%, 100% and the hard stop.

**API, leak**
- Console responses contain no project, deliverable, file, comment or member email, with such data present.
- PM, editor, scriptwriter, client: 403 or 404 on every billing read; no amount, plan name or storage total in workload, current workspace or portal responses.
- The read-only refusal to a guest or client carries no billing word.
- Tenant users on console routes: 403. Another workspace's invoice id under a console path: 404.

**API, behaviour**
- The `it.todo` at `:105` becomes a passing test.
- A storage invoice of 7 days and 1 minute is void, one of 6 days is not, a plan invoice never.
- Record payment adds quota once, unlocks an overdue lock, leaves an admin lock.
- The billing GET writes nothing: row counts before and after are equal.
- One alert per crossing; none for the next snapshot; another after falling and rising.
- Lock reaches uploads within 5 seconds, and every allowlisted action still answers 200.
- Console lists: paged, oracle and constant query count (1 and 50 workspaces).
- Idempotent replay of each command. Migration from scratch, `drizzle-kit check`.

**Race tests:** §4, both orderings forced.

**Mutation checks** (scratch copy; each must turn a test red)
1. Read only `open` invoices in the grace check.
2. Void plan invoices in the job.
3. Drop project files from the sum.
4. Let a payment lift an admin lock.
5. Compare the rounded percentage in the upload gate.
6. Remove `view_billing` from the workload storage field.
7. Keep a Yjs connection writable after the status event.

**Web**
- Console: confirm text names workspace and amount; each command's errors; cents conversion (0.1 + 0.2 cases).
- Settings: panes by role; redirect from `/billing`; meter text and colour at 79, 80, 95, 100.
- Banner: owner and non-owner copy; each disabled control has its reason.

**Manual checklist (needs a browser)**
1. Set a workspace to `read_only` in the console; in another window an editor's upload is refused and the banner appears.
2. Record a payment; the workspace unlocks; the owner gets the notice.
3. Buy storage three times without paying; see the limit; move the clock or wait for the job.
4. Settings at 390px.

---

## 9. PR split

| PR | One concern | Contents | Depends on |
|---|---|---|---|
| **B7a** | money states that resolve | `commands: one grace check, overdue included`; `worker: void stale storage invoices` | nothing. Ships alone, first |
| **B7b** | console commands | `db: invoice grace, void and payment fields`; `api: record payment, void, extend grace, setup fee`; `api: page platform lists`; `api: resend owner invitation` | B7a |
| **B7c** | console screen | `web: platform billing console` | B7b; after B6g if that lands first (PlatformShell) |
| **B7d** | one storage number | `db: storage usage in SQL`; `api, worker: every reader uses it`; `worker: alerts from snapshots` | nothing open. **Lands before HUB3a**, so deleted files are counted from the first day |
| **B7e** | settings | `web: settings shell`; `web: billing and storage pane` | B7d |
| **B7f** | read-only everywhere | `events: workspace status changed`; `realtime: downgrade on lock`; `web: banner and reasons` | B7a |

**Contracts touched**

| Contract | Change |
|---|---|
| #67 | none |
| #71 | `GET …/billing/invoices` keeps its cursor and gains the new invoice columns (owner sees method and date). Platform lists get the same cursor contract for the first time |
| #72, #73 | none |

**Parallel:** B7a, B7d and B7f. **Serial:** B7a, B7b, B7c.

---

## 10. Open questions

| # | Question | Recommended default |
|---|---|---|
| Q1 | Who may take console actions? | Platform admins as today. A second approver for money is later |
| Q2 | Does a failed payment get its own grace? | No: 7 days from the due date, extendable by hand |
| Q2b | Is an overdue plan invoice still inside its grace chased? | **Decided 23 Dec 2026 for P3-A1; the client may change it.** Yes, twice, by Inbox and email: once when it becomes overdue (its due date has passed) and once when three days of grace remain. Once for each invoice and kind, whatever the job repeats or the grace is extended to. Not once the workspace is locked. Quiet hours do not hold these mails back |
| Q3 | Money arrives for a voided storage order | Honour it: mark paid, add the space, audit. Refusing a real payment is worse |
| Q4 | One hard stop: fixed 110% or the plan's burst? | The plan's `burstPercent`; 110% is its default |
| Q5 | An upload that started before the lock | May complete; new ones are refused. The file is already in storage |
| Q6 | Do deleted files count until purged? | Yes, shown as their own line |
| Q7 | Is bandwidth inside the storage price? (scope §9) | Unanswered by the client. B7 meters none; `egress_bytes` stays 0 |
| Q8 | Default quota, largest file, currencies (scope §9) | Keep today's values (500 GB default, USD unless set) until the client answers |
| Q9 | May a PM see storage usage? | No, matching `view_billing`. A PM sees "Storage is full" when it matters |

**Risks**

- B7a starts locking workspaces that today are never locked. Before it is deployed, list the workspaces it would lock (a read-only query in the PR) and extend grace where that is not wanted.
- B7d can raise the number an owner sees, because project files were missing. Say so in the release note.
- Manual payments are typed by a person. The audit row and the confirm text carry the amount and the workspace.

## 11. Deferred items

| Item | Goes to |
|---|---|
| Automatic monthly invoices, Razorpay and Stripe, receipts, GST fields | scope chunk C12 |
| Bandwidth metering | after Q7 is answered |
| Support access grants (§5.5 #6) | its own plan |
| Audit log pane | B8 |
| Data export and workspace deletion | hardening, Gate 3 |
