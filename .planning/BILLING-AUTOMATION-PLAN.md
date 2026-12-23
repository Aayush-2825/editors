# Billing automation plan: metering, monthly invoices, Razorpay and Stripe

Planning only. Base: `origin/main` at `fa82f8632d38c028751189d6a646b66ae1d2ac78`, which contains P3-A1. The plan PR is `phase-3/p7-plans`.

`MASTER-EXECUTION-PLAN.md` decides phases, PR grouping, branches, migration numbers and, in its §5, the lock order. **Where this text disagrees with it, it wins.** This plan is built in **P7-A, window W4** (its tables in W1), and starts only when it is approved. Nothing before P7 depends on it.

§1 comes from reading the code at the base SHA; nothing was run. What the providers do (§9) was read in their public documentation on 23 Dec 2026 and is **checked again in W4**, because it changes. Nothing here is tax or legal advice; where a rule may apply, it is a question in §14.

**In one paragraph.** P3-A1 shipped the money states: invoices that are open, overdue, paid or void, a grace period, a lock, a console, one storage number. This plan adds what makes them run without a person: once a month the worker writes an invoice from the stored plan, the owner pays **that** invoice on a page of Stripe or Razorpay, and the provider's signed message marks it paid. Codec writes the invoices and the amounts; the provider only collects. No card is charged without the owner pressing Pay.

---

## 0. Scope

**In**

- A monthly invoice per workspace, made from the plan, with lines and a period.
- Usage above the allowance as a line, if paid overage is on.
- Paying an existing invoice through Stripe or Razorpay: real adapters, real signatures, retries.
- Setup fee as an invoice. Invoice and receipt numbers, a receipt that can be printed.
- What the console shows and may do about it.

**Kept exactly as P3-A1 shipped it.** The invoice states and their meaning, 7 days to pay and 7 days of grace, the two reminders, the lock and who lifts it, storage purchases outside dunning, the admin lock, `storageUsage` as the one storage number, `invoiceLocksAt`, manual payments, voiding, extending grace.

**Not in**

| Left out | Why |
|---|---|
| Charging a saved card or mandate by itself | the two providers and Indian rules make it a different design (§9.2); see Q1 |
| Provider subscriptions, tiers or prices kept at the provider | a second copy of the plan (Invariant 16); AGENTS §3: amounts come from our stored plan |
| Paying editors, Stripe Connect, custody | CONTEXT, out of scope for v1 |
| The agency billing its own clients | no scope line |
| Automatic refunds, credit notes, proration | §4.6, Q9, Q10 |
| Charging for bandwidth | CONTEXT includes it in the plan; none is metered (B7 Q7) |
| Self-serve change of plan | no plan catalogue exists; a platform admin sets the plan |

---

## 1. Current state

### What exists

| File | What it does | Verdict |
|---|---|---|
| `packages/db/src/schema/tables.ts` `workspace_invoices` | states `open`, `overdue`, `paid`, `void`; amount, currency, `due_at`, `grace_until`, `storage_gb`, payment method and reference | Keep; add columns (§3) |
| same, `billing_webhook_events` | unique `(provider, event_id)` | Keep; it already makes duplicates harmless |
| same, `storage_usage_snapshots` | one row per workspace and day | Keep; add the day's allowance |
| `apps/api/src/commands/billing.ts` | `createInvoice`, `planPrice`, `storagePrice`, `confirmPayment`, `failPayment` | `confirmPayment` stays the only place money is accepted |
| `apps/api/src/commands/invoices.ts` | record payment, void, extend grace, setup fee | Keep |
| `packages/commands/src/grace.ts` | the one grace check, reminders, voiding stale storage orders | Keep |
| `packages/domain/src/machines/workspace-billing.ts` | the workspace's own states; a payment never lifts an admin lock | Keep |
| `apps/worker/src/billing/*` | hourly grace job, daily snapshot at 08:05 UTC | Extend with one daily job |
| `packages/db/src/repository/storage-usage.ts` | the one storage number | Keep |
| `apps/api/src/routes/billing.ts` | owner routes; `POST /webhooks/billing/:provider`: signature over raw bytes, then lock, claim, apply in one transaction | Keep the shape; the translation in front of it is new |
| `apps/api/src/routes/platform-billing.ts`, `platform.ts` | the console | Extend |
| `packages/billing/src/index.ts` | the `BillingProvider` interface | **Stubs.** Replace the insides |

### What is missing or wrong

1. **The two providers are stand-ins.** `createCheckoutSession` makes up an id and returns our own success address. No money can be taken today.
2. **The webhook does not speak to either provider.** It accepts an envelope of our own (`eventType`, `workspaceId`, `invoiceId`…) with our own headers and one secret for all. Neither provider can send that.
3. **"Pay" creates an invoice every time.** Each press by the owner makes a new plan invoice due in 7 days, and a plan invoice that nobody pays **locks the workspace** after its grace. An abandoned checkout would do that. There is no limit and nothing says "one per month".
4. **`external_id` is neither unique nor used to find anything.**
5. **The provider is called before our row exists.** If the process stops in between, the provider knows a payment we do not.
6. **A first failure is final.** `failPayment` turns a plan invoice `overdue` and the workspace `past_due` at once. Sent for every mistyped card number, that would be wrong (§5.3).
7. **Money that does not fit is only an audit row.** A payment made twice, or with another amount, is recorded as `billing.payment_duplicate` or `billing.payment_mismatch`, and nobody is told.
8. **The allowance of a past day is not kept.** A snapshot has the bytes but not the allowance, so usage above it cannot be worked out later.
9. **Library sizes are what the browser said** (`routes/library.ts`, default 0). A library item is a title and an address; nothing checks that a file is in our storage or how large it is. Fine for a display, not for a bill.
10. **Paid overage can be switched on only by that made-up webhook** (`subscription.overage_enabled`), and nothing charges for it. Neither provider has such an event.
11. **The setup fee has no invoice**, and two routes can write its status (setup fee, settings).
12. **No price for seats exists**, and `countPeopleByWorkspace` counts every member, client reviewers too, who are free (CONTEXT).
13. **Two meanings of a storage price.** `storagePricePerGbCents` buys space **once, for good** (`addStorageQuota`); CONTEXT speaks of a monthly rate for average use. They need two names.
14. **No row for tax, numbers or receipts.** `currency` is free text of 3 to 8 characters without a `CHECK`.
15. **No state machine for invoices.** The states are written by five places, each correct today.
16. **Document drift.** ARCHITECTURE §6.7 protects against disorder "by provider object timestamp". Stripe's documentation says not to do that: events can share a second. §6.2 uses states instead.

---

## 2. What makes an invoice

| Trigger | When | What it contains | Can it lock the workspace? |
|---|---|---|---|
| **Monthly plan** | first day of the workspace's period, by the worker | the plan's price, for the coming month | yes, as today |
| **Usage above the allowance** | a line on the next monthly invoice | the past month, only if paid overage was on | with its invoice |
| **Seats** | a line on the monthly invoice, **only if Q4 is yes** | people beyond the included number | with its invoice |
| **Extra storage** | when the owner buys it, as today | gigabytes × price, once; space is added for good | no, as today |
| **Setup fee** | once, when the platform admin issues it | the agreed amount | no (Q6) |
| **By hand** | the console, as today | amount typed by a platform admin | yes, as today |

"Storage tiers" are the plan itself: `tierName`, `storageQuotaBytes` and `priceCents` per workspace. Changing the tier changes the **next** invoice.

### 2.1 The period

- A period runs from a day of the month to the day before it in the next one. The day is set once per workspace, 1 to 28. Dates are UTC, as the snapshots are.
- The plan is billed **in advance**, usage **afterwards**.
- **One invoice per workspace, kind and period, for ever.** A unique index holds it, voided ones included: when a platform admin voids March, the job does not write March again. A corrected March is an invoice by hand.
- **Not for a workspace that is `read_only` or `suspended`.** Debt does not grow behind a lock (Q8). When it is active again the job writes the current period only, never the missed ones.
- **Off by default.** Every workspace that exists stays manual until a platform admin turns automation on for it.

### 2.2 The usage line

For each day of the past period that has a snapshot: `over = max(0, billed bytes − that day's allowance)`, and 0 if paid overage was off that day.

`amount = sum(over) × monthly price per GB ÷ (days in the period × 1,000,000,000)`

- One GB is 1,000,000,000 bytes (CONTEXT). Whole-number arithmetic (`bigint`); rounded once, at the end, to the nearest cent or paisa.
- The burst band (100 to 110%) counts when paid overage is on and is free when it is off (CONTEXT, confirmable #3; Q3).
- **A day without a snapshot counts as 0.** A gap in our own measuring is not billed. The line says how many days were measured.
- Previews are not counted; deleted files count until they are purged, as `storageUsage` has it.
- **Not switched on for anyone before item 9 of §1 is repaired**: a size that a browser declared must not become money. A library item then counts with the size our storage reports for its file, and an address that is not in our storage counts 0. This is repaired inside `storageUsage`, so the owner's page and the bill keep showing one number. In W4a.

---

## 3. Data model

In **P7-A's one migration** (0031 in MASTER §2; **the number is assigned at merge**, generated last). Tenant tables with `workspace_id` and composite keys, except the counter.

| Table | Change |
|---|---|
| `workspace_invoices` | `kind` (`plan`, `storage`, `setup`); `period_start`, `period_end` (dates, both or neither); `number` (≤ 16 characters, unique); `tax_cents` default 0. Unique `(workspace_id, kind, period_start)` where a period is set. `CHECK (kind = 'storage') = (storage_gb IS NOT NULL)` |
| `workspace_invoice_lines` | `invoice_id`, `position`, `kind` (`plan`, `overage`, `seats`, `storage`, `setup`, `manual`, `tax`), `description` (≤ 200), `quantity`, `amount_cents`, `detail` (days measured, average, price). Written once with the invoice, never changed |
| `billing_payment_attempts` | one visit to a payment page: `invoice_id`, `provider`, `external_id`, `external_payment_id`, `status`, `amount_cents`, `currency`, `url`, `expires_at`, `failure_code`, `outcome` (`applied`, `duplicate`, `mismatch`), `resolved_at`, `resolved_by_id`, `resolution_note` (≤ 500). Unique `(provider, external_id)`; at most one `creating` or `open` per invoice (partial unique index) |
| `workspace_billing_profiles` | one per workspace: `automatic` (default false), `period_day` (1 to 28), `next_period_start`, `tax_rate_bp` (default 0), and what the owner fills in: legal name, address, country, tax number; `row_version` |
| `billing_receipts` | `invoice_id` unique, `number` unique, `issued_at`, and a copy of the seller's and buyer's details as they were |
| `billing_document_counters` | platform table: `(series, year)` and `last_number` |
| `storage_usage_snapshots` | `quota_bytes`, `overage_enabled` (nullable: old days have none and are never billed) |
| `billing_webhook_events` | `outcome` (≤ 40), `attempt_id` nullable |

**Plan settings** (`planConfig`, JSON, set by the platform): `overagePricePerGbCents` (monthly), `setupFeeCents`; `seatPriceCents` and `includedSeats` only if Q4 is yes. `storagePricePerGbCents` keeps its one-time meaning and its name.

**Backfill, in the migration:** `kind = 'storage'` where `storage_gb` is set, else `'plan'`. Old invoices get no number, no period and no lines.

**Preflight** on each database, counts recorded in the PR; anything but 0 stops the work and is reported:

```sql
SELECT 'currency' AS what, count(*) FROM workspace_invoices WHERE currency NOT IN ('USD', 'INR')
UNION ALL
SELECT 'duplicate external id', count(*) FROM (
  SELECT 1 FROM workspace_invoices WHERE external_id IS NOT NULL GROUP BY provider, external_id HAVING count(*) > 1
) d;
```

Then `CHECK (currency IN ('USD', 'INR'))` on invoices and attempts, the same list in Zod (Q2). Both have two decimals, so "cents" also means paise. A currency without decimals would need more than a new entry in the list.

**No provider object is a source of truth.** No table copies a provider's customer, plan or invoice.

---

## 4. States: who may change what

### 4.1 The invoice

The shipped changes move, unchanged, into a pure machine (`packages/domain/src/machines/invoice.ts`), so there is one list instead of five places (Invariant 8). That commit changes no behaviour.

| From → to | Who | How |
|---|---|---|
| (none) → `open` | worker (month), owner (storage), platform admin (by hand, setup fee) | invoice command |
| `open` → `overdue` | grace check; `failPayment` (§5.3) | shipped |
| `open`, `overdue` → `paid` | **a signed provider message**, or a platform admin recording a bank transfer, cash or other | `confirmPayment` only |
| `open`, `overdue` → `void` | platform admin with a reason; the job, for storage orders unpaid for 7 days | shipped |
| `void` → `paid` | a signed provider message: real money is honoured (B7 Q3) | shipped |
| `paid` → anything | **nobody** | a mistake is corrected by a refund outside and a note |
| amount, currency, lines, period, number | **nobody**, ever | void it and write another |
| `grace_until` | platform admin, later only, at most 60 days | shipped |

The owner starts payments and never sets a state. The browser coming back from a payment page changes nothing.

### 4.2 The attempt

`creating → open → succeeded`, or `→ expired`, or `→ abandoned`.

- `succeeded` is reachable **from every state**: if the money came, it came.
- Nothing leaves `succeeded`. A late "expired" or "failed" message does nothing.
- A failed card inside an open payment page leaves the attempt `open` with its `failure_code`: the owner is still there and may try another card.

### 4.3 The workspace

Unchanged. A payment restores a workspace only when nothing else that locks is owed, and **never lifts an admin lock**.

### 4.4 What the platform admin may do

- Turn automation on or off for a workspace, choose the day, set plan, prices, tax rate and paid overage. Each needs the row version and is audited.
- See, before turning it on, exactly the invoice that would be written.
- Issue the setup fee invoice, or record the fee as paid or waived, as today.
- Record a payment made elsewhere, void, extend grace, run the grace check, as today.
- Close a payment problem with a note (paid twice, wrong amount).

### 4.5 What the platform admin may not do

- **Mark a Stripe or Razorpay payment as paid.** Only the signed message does. If it never came, the admin can record a payment with its reference; the row then says a person did it, and who.
- Change the amount, lines, period or number of an invoice.
- Un-pay or delete an invoice, a receipt, an attempt or an audit row.
- Pay for the owner, or see card data. We never have it.
- See content. The console keeps to billing data and totals (D17).

### 4.6 Refunds and disputes

Given back by a person **in the provider's own dashboard**. Its message is recorded and shown in the console; it changes no invoice, no allowance and no lock by itself. Who loses what after a refund is a decision, not an automatic step (Q10).

---

## 5. Paying, retrying, reminding

### 5.1 One press on Pay

1. In a transaction: lock the workspace, read the invoice; it must be `open` or `overdue`. An attempt that is still open with the same provider is returned as it is. Else insert an attempt, `creating`, with the invoice's amount. Commit.
2. **Outside any transaction**: ask the provider for a payment page, with the attempt's id as our reference and as the idempotency key where there is one.
3. In a transaction: store the provider's id and address, `open`. Answer the address.

If step 2 is lost, the message still finds its attempt by our reference (§6.1), and the next press continues. An attempt that stays `creating` for an hour is `abandoned`.

**Another provider, or Void, while a page is open:** ask the provider to expire the page first. If it says the page was already paid, answer 409 `PAYMENT_IN_PROGRESS` and wait for the message. If two payments happen all the same, §5.5.

### 5.2 The months of a normal workspace

| Day | What happens | Who does it |
|---|---|---|
| 0 | invoice written, due on day 7; owner told in Inbox and by email | new |
| before 7 | nothing by itself. The shipped "payment due" notice goes out only when a platform admin presses Run grace check | shipped |
| 7 | not paid: first reminder | shipped |
| 11 | three days left: second reminder | shipped |
| 14 | `overdue`, workspace `read_only` | shipped |
| any | paid: receipt; workspace back if nothing else is owed | shipped, receipt new |

No new dunning schedule. The dates are P3-A1's.

### 5.3 A failed card is not an unpaid invoice

A provider reports each refused card, seconds after the owner typed it and long before the due date. **No native "failed" message calls `failPayment`.** It sets the attempt's `failure_code`, and the billing page says "The last payment didn't go through."

An invoice becomes overdue because of its **date**, through the grace check. This matches CONTEXT (7 days after it is due) and B7 Q2 (a failure gets no grace of its own). `failPayment` stays for the day a saved card is charged and all tries fail (Q1).

### 5.4 Our own retries

| What fails | Then |
|---|---|
| Creating the payment page | the owner sees "Try again"; nothing is owed twice |
| Our answer to a message | the provider sends it again (§9); our claim was rolled back, so it is processed then |
| The monthly job for one workspace | the others continue; it runs again the next day and hourly until written; an alert after 24 hours |
| A message that never comes | a daily check asks the provider about attempts open for more than a day. **It never marks anything paid.** It lists "Paid at the provider, not confirmed here" in the console; a person has the provider send the message again, or records the payment |

The last line is on purpose: AGENTS §3 allows confirmation only by the signed message.

### 5.5 Money that does not fit

Paid twice, another amount, or another currency: the attempt becomes `succeeded` with `outcome` `duplicate` or `mismatch`, the shipped audit row is written, the invoice is not touched, and the console lists it under **Needs attention** until a platform admin closes it with a note. The owner's page says "We received this payment twice. We will contact you."

---

## 6. Webhooks

### 6.1 From a provider's message to `confirmPayment`

1. **Signature first**, over the raw bytes, with that provider's own secret, before anything is parsed. Wrong or missing: 401, nothing recorded. During a change of secret the old and the new are both accepted.
2. Test-mode messages are refused in production.
3. The adapter translates into **the shape the route has today**. An event we do not use: 200, nothing recorded.
4. Find the attempt **by the provider's id, else by our reference inside the signed message.** Never by a workspace id or invoice id someone could type. Not ours: 200 and a log line. (Today an unknown invoice answers 404; a provider account sends everything it has, and 404 would make it repeat for days.)
5. One transaction, as shipped: lock the workspace, claim `(provider, event_id)`, read attempt and invoice again, apply, write audit, event and receipt. A failure rolls the claim back, and the provider tries again.
6. **We keep only what we use**: ids, amounts, currency, status, time. Razorpay's message contains the payer's email and phone number; these are not stored.

### 6.2 Twice, late, and out of order

| Case | What protects |
|---|---|
| the same message twice | the unique `(provider, event_id)` |
| **two different messages about one payment** (both providers do this) | the attempt is `succeeded` once and the invoice `paid` once |
| "failed" or "expired" after "paid" | nothing leaves `succeeded` |
| "paid" before our own step 3 | found by our reference |
| the same message under a new event id (a repeat pressed by hand) | same as the second line |
| an old signed message sent again by someone | Stripe: the signed time, 5 minutes. Razorpay signs no time: the two lines above |

**No decision uses the time of an event.** States only move forward, so order does not matter. This keeps Invariant 10 and replaces the method in ARCHITECTURE §6.7 (§13).

### 6.3 Secrets

`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`; in `apps/api` and the worker only, never in the web, a log or an error. A provider without its secrets is not offered. The API refuses to start in production with half a set.

`BILLING_WEBHOOK_SECRET` and our own envelope stay for tests and local work and are **refused in production** once a real provider is configured.

---

## 7. Endpoints

| Route | Action | Notes |
|---|---|---|
| `GET /workspace/billing/invoices` | `view_billing` | frozen (#71); gains four named fields (§12) |
| `GET /workspace/billing/invoices/:invoiceId` **new** | `view_billing` | lines, period, tax, last attempt in words, receipt number |
| `POST /workspace/billing/invoices/:invoiceId/checkout` **new** | `billing_pay` | `{ provider }`, `Idempotency-Key` → `{ url, expiresAt }` |
| `GET /workspace/billing/invoices/:invoiceId/receipt` **new** | `view_billing` | the copy made at payment; 404 until paid |
| `PATCH /workspace/billing/profile` **new** | `billing_pay` | the owner's own details only; `expectedRowVersion` |
| `POST /workspace/billing/invoices` | `billing_pay` | unchanged for a manual workspace; 409 `PLAN_INVOICED_AUTOMATICALLY` for an automatic one |
| `POST /workspace/billing/storage` | `billing_purchase_storage` | same body and answer; its payment page is an attempt |
| `POST /webhooks/billing/:provider` | signature | §6 |
| `GET /platform/workspaces/:workspaceId/billing` | platform admin | also profile and attempts |
| `GET …/:workspaceId/billing/preview` **new** | platform admin | the next invoice, not written |
| `PATCH …/:workspaceId/billing/automation` **new** | platform admin | `automatic`, `periodDay`, `taxRateBp`; `expectedRowVersion` |
| `POST …/:workspaceId/billing/setup-invoice` **new** | platform admin | amount from `setupFeeCents`; `Idempotency-Key` |
| `POST …/:workspaceId/billing/attempts/:attemptId/resolve` **new** | platform admin | `{ note }`, required |
| `GET /platform/billing/attention` **new** | platform admin | cursor list: paid twice, wrong amount, not confirmed |
| `PATCH …/:workspaceId/settings` | platform admin | the new prices and `overageEnabled`; no longer writes `setupFeeStatus` |

**Errors with fixed web copy**

| Code | Copy |
|---|---|
| `INVOICE_NOT_PAYABLE` 409 | "This invoice is already paid or was cancelled." |
| `PAYMENT_IN_PROGRESS` 409 | "A payment is being confirmed. This can take a few minutes." |
| `PAYMENT_PROVIDER_UNAVAILABLE` 503 | "The payment page couldn't be opened. Try again." |
| `PROVIDER_NOT_AVAILABLE` 422 | "This payment method isn't available for your currency." |
| `PLAN_INVOICED_AUTOMATICALLY` 409 | "Your plan is invoiced every month. Pay the open invoice." |
| `SETUP_FEE_INVOICED` 409 | "The setup fee has an open invoice. Record the payment there, or void it first." |

Which provider takes which currency is a table in the server: `INR → razorpay`, `USD → stripe` at first. The web shows what the server offers.

---

## 8. Authz and audience

**No new action.** MASTER lists none for billing in P7-A, and none is needed.

| Who | Sees | Does |
|---|---|---|
| Owner | invoices, lines, receipts, usage, own details | pay, buy storage, edit own details |
| Manager | no billing (B7 Q9) | — |
| Editor, scriptwriter, client, guest | nothing: 403, or 404 where that is the rule | — |
| Platform admin | billing data and totals of every workspace | §4.4. **Being platform admin grants nothing on tenant routes** (D17) |
| The provider | its own webhook | §6 |

- `billing_pay` and `billing_purchase_storage` stay in the read-only allowlist: a locked workspace can always pay.
- Client and guest answers gain nothing. The leak suites get an open invoice, a failed attempt and an overdue workspace in their fixture.
- **An owner never sees** the note, the recorder, the void reason, a provider's raw failure text, or another workspace's number series.
- The invoice page of the owner shows amounts and dates only. No name of an editor or a client is on an invoice.

---

## 9. The two providers

### 9.1 What differs

| | Stripe | Razorpay |
|---|---|---|
| Payment page | Checkout Session, `mode: payment` | Payment Link, no partial payments |
| Our reference goes in | `client_reference_id` and metadata | `reference_id` (must be unique, at most 40 characters) and notes |
| Page expires | 30 minutes to 24 hours; can be expired by us | `expire_by`, up to 6 months; can be cancelled by us. Shortest time: **check in W4** |
| Signature | `Stripe-Signature`: signed time and body; libraries allow 5 minutes | `X-Razorpay-Signature`: HMAC-SHA256 of the raw body; **no signed time** |
| Event id | `id` in the body | header `x-razorpay-event-id` |
| Paid | `checkout.session.completed` **with `payment_status = paid`**, or later `checkout.session.async_payment_succeeded` | `payment_link.paid`; `payment.captured` may come too |
| Expired | `checkout.session.expired` | `payment_link.expired`, `payment_link.cancelled` |
| Order of messages | not guaranteed | not guaranteed |
| Repeats | up to 3 days | 24 hours, then **the webhook is switched off** |
| Creating twice | idempotency key, kept at least 24 hours | unique reference; how a repeat answers: **check in W4** |
| A page paid twice | not expected for one session | a second payment is refunded by itself |
| Payment authorized but not taken | not used | automatic capture must be on, or it is refunded after some days |

**What follows for us**

- "Completed" is not "paid" at Stripe. The status decides.
- Razorpay switches a webhook off after a day of failures. **An alert after 1 hour without a successful answer** is part of the build, and "what to do after an outage" is in the release note.
- Neither SDK is needed in the web: both pages are a redirect, so no provider script runs in our page. Whether the API uses the two official packages or plain HTTPS is decided in W4 with `npm view`; either way behind `BillingProvider`.

### 9.2 Why no automatic charging now

- **Stripe** charges cards issued in India without the customer only through its Subscriptions with a mandate, not through single payments. That would make Stripe the one that writes invoices, against §0.
- **Razorpay** needs a mandate too. The customer is told at least 24 hours before each charge, and above 15,000 rupees has to approve each one.
- So an Indian agency on a plan above that amount would press a button every month in any case.

Pay by link works the same for everyone, and nothing in it has to be undone if Q1 becomes yes later: a saved method would be one more way to create an attempt.

Sources: Stripe [webhooks](https://docs.stripe.com/webhooks), [idempotent requests](https://docs.stripe.com/api/idempotent_requests), [Checkout Session](https://docs.stripe.com/api/checkout/sessions/object), [India](https://docs.stripe.com/india-recurring-payments); Razorpay [webhooks](https://razorpay.com/docs/webhooks), [validation](https://razorpay.com/docs/webhooks/validate-test), [payment links](https://razorpay.com/docs/payments/payment-links/faqs), [late authorisation](https://razorpay.com/docs/payments/payments/late-authorisation), [UPI recurring](https://razorpay.com/docs/payments/recurring-payments/upi/faqs.md).

---

## 10. Locks, ledger, audit

### 10.1 Lock order

MASTER §5: `workspaces` first, `FOR NO KEY UPDATE`; rule 6: `workspace_invoices` only while the workspace row is held. **All new billing tables follow rule 6**: invoice, then attempts, then receipt, ascending id in each. The counter is last of all.

| Path | Locks, in order |
|---|---|
| Monthly job, one transaction per workspace | `workspaces` → insert invoice and lines → counter |
| Pay, steps 1 and 3 | `workspaces` → `workspace_invoices` → `billing_payment_attempts` |
| Provider message | `workspaces` → claim → `workspace_invoices` → attempt → receipt → counter |
| Record payment, void, extend grace, setup fee | `workspaces` → `workspace_invoices` (→ receipt → counter) |
| Automation, own details | `workspaces` → `workspace_billing_profiles` |
| Grace check | shipped, unchanged |
| Reads, preview, daily check at the provider | none |

- **No provider is called while a lock is held.** A test holds it.
- **The counter** is a row, not a database sequence: a sequence leaves gaps when a transaction fails, and Indian invoice numbers have to be consecutive. Every payment on the platform waits for that row for the length of its last statement. It is always the last lock and nothing is locked after it, so it cannot form a cycle.

### 10.2 Ledger and payee (D6)

**None.** Billing is what the agency pays Codec. The ledger is what the agency owes its editors.

- No billing command reads or writes `editor_ledger_entries`, `payable_editor_id` or a payout.
- An invoice, paid or not, earns nobody anything. Only the final approval of a deliverable does.
- The one touch is indirect: a `read_only` workspace refuses decisions, so nothing is earned while it is locked, and **a payment that restores it earns nothing either**. The person decides again afterwards.
- `payouts_enabled` is not changed by automation.

A test counts ledger rows before and after every billing path; a mutation check guards it.

### 10.3 Audit

In the same transaction as the change (Invariant 9), with the platform admin, or `billing` or `billing-job` as the one who did it.

| Kept as shipped | New |
|---|---|
| `billing.invoice_paid`, `.payment_recorded`, `.payment_mismatch`, `.payment_duplicate`, `.invoice_voided`, `.invoice_voided_stale`, `.grace_extended`, `workspace.*` | `billing.invoice_issued` (kind, period, amount, prices used), `.automation_changed` (before, after), `.prices_changed`, `.profile_updated` (names of fields, not their content), `.attempt_resolved` (note), `.payment_reversed` (refund or dispute at the provider) |

Opening a payment page and a refused card are rows in `billing_payment_attempts`, not in the audit log. New actions are added to `lib/audit-view.ts` with the metadata an owner may read; the rest stays hidden.

### 10.4 Events and notifications

| Event | To | Inbox | Email |
|---|---|---|---|
| `billing.invoice_issued` **new** | owners | yes | yes |
| `billing.payment_confirmed` | owners | yes | **new:** yes, with a link to the receipt |
| `billing.payment_due`, `.grace_reminder`, `.invoice_voided`, `.grace_extended` | as shipped | | |
| `billing.payment_failed` | not sent for a refused card | | |

Emails link to the billing page. They contain no payment address, so a forwarded mail lets nobody pay or look in. Consumers ask `view_billing` again at delivery, as shipped.

---

## 11. Web

- **Owner, Billing:** next invoice and its date; the open invoice with one **Pay** button; invoices with period and number; lines on opening one; Print receipt (a page made for printing; no PDF package); own details.
- Coming back from the provider: "We are confirming your payment", read again for up to a minute, then "This can take a few minutes. You can leave this page." It never says "Paid" before the server does.
- **Console:** automation switch with the preview beside it; attempts; **Needs attention** on top of the billing list.
- Read-only workspace: Pay works, everything else as today.

| State | Shown |
|---|---|
| No price set | "Your plan has no price yet. We will contact you." No button |
| No invoice yet | the date of the first one |
| Payment being confirmed | the sentence above; Pay disabled with it |
| Last try failed | "The last payment didn't go through." and Pay |
| Paid twice | §5.5 |
| Provider not reachable | "Try again"; the invoice stays |

It is built on the billing screens of P3-B, which are being rewritten now (PR #92). This plan changes nothing there.

---

## 12. Test plan

Failing first; exact status codes. Providers are never called in tests: a local server answers with recorded, made-up messages, signed with test secrets.

### 12.1 Races, each forced in both orderings by holding a lock

| Race | Must hold |
|---|---|
| the same message twice, at once | one claim, one payment, one receipt |
| two different "paid" messages for one payment | the same; storage added once |
| "paid" × step 3 of Pay | paid first: found by our reference, step 3 leaves it `succeeded`; step 3 first: found by id |
| "expired" × "paid" | `succeeded` in both orders, invoice paid |
| "paid" × void | paid first: void 409; void first: honoured, `paidAfterVoid`, one receipt |
| "paid" × a bank transfer recorded by an admin | the first pays; the other is `duplicate` and listed |
| "paid" × the grace check | paid first: no lock; lock first: restored, unless another invoice is owed or an admin locked it |
| "paid" × admin lock | the lock stays in both |
| the monthly job twice, at once | one invoice for the period |
| the monthly job × void of that period's invoice | void first: not written again; job first: voided, not written again |
| the monthly job × a change of price | the invoice has the old price or the new one, whole; its lines add up |
| the monthly job × automation switched off | off first: none; job first: one, and no next one |
| the monthly job × the lock | locked first: no invoice; job first: one, and the lock follows its own dates |
| the monthly job × the day's snapshot | the period's last day is there, or counts 0; never half |
| two owners press Pay | one attempt, one address |
| Pay × void; Pay × "paid" | no open page for an invoice that is void or paid, or it is expired at the provider |
| setup fee waived × its invoice paid | waived first: money honoured and listed; paid first: 409 `SETUP_FEE_INVOICED` |
| two workspaces paid at once | consecutive numbers, no gap when one fails |

### 12.2 Tests

- **Amounts, by table:** one day over, all days, none; a missing day; allowance raised mid-month; overage switched on mid-month; 28, 30 and 31 days; rounding at half; largest quota. The sum of lines equals the invoice, always.
- **Periods:** day 28 in February; over a year's end; a missed run; a lock over two months; first period.
- **Machine tables:** every state × every command, for invoice and attempt.
- **Before and after:** the shipped billing, grace, webhook and console suites pass **unchanged** after the machine commit and the `kind` commit.
- **Signature:** changed byte, wrong secret, old secret during a change, old time (Stripe), missing header, test message in production; body that is not JSON.
- **Unknown:** event type, attempt, workspace: 200, nothing changed.
- **Leak:** the owner's answers contain no recorder, note, reason, raw failure or key; other roles nothing; the console nothing of content. No payer's email or phone in `billing_webhook_events`.
- **Tenant:** another workspace's invoice, attempt and receipt answer 404. Route inventory, tenant fuzz, matrix.
- **Ledger:** no row by any billing path.
- **Queries:** lists constant for 1 and 50 rows; the monthly job reads no more per workspace with 50 invoices than with 1.
- Migration from scratch and on a copy with the shipped states.

### 12.3 Mutation checks (scratch copy; each must turn a test red)

1. Accept a message before its signature is checked.
2. Verify the parsed body instead of the raw bytes.
3. Treat `checkout.session.completed` as paid without `payment_status`.
4. Find the invoice by an id from the message that is not our attempt.
5. Drop the amount check; then the currency check.
6. Drop the "paid once" condition.
7. Let "expired" overwrite `succeeded`.
8. Drop the unique period.
9. Take the amount from the request on Pay.
10. Let a payment lift an admin lock.
11. Call `failPayment` for a refused card.
12. Let the daily check at the provider mark an invoice paid.
13. Bill a day that has no snapshot.
14. Invoice a locked workspace.
15. Lock the invoice before the workspace.
16. Call the provider inside the transaction.
17. Use a database sequence for numbers.
18. Write a ledger entry on payment.
19. Let a manager read an invoice; let a platform admin use a tenant route.
20. Store the whole message.

### 12.4 Manual checklist (test accounts of both providers; made by a person)

1. Pay by card in both; the invoice is paid and the receipt has the right number and amount.
2. Refuse a card, then pay with another on the same page.
3. Leave the page; press Pay again.
4. Close the browser right after paying.
5. Pay a locked workspace: it opens by itself. The same with an admin lock: it stays locked.
6. Have the provider send the same message again.
7. Stop the API for some minutes while paying.
8. Console: preview, switch on, wait for the job, compare with the preview.
9. Print a receipt; read it with someone who does the accounts.
10. 390px: billing page and return from the provider.

### 12.5 Golden test

- `GET /workspace/billing/invoices` (#71) gains exactly **`kind`, `periodStart`, `periodEnd`, `number`** in each row. P3-A1 added `graceUntil` and `paymentMethod` the same way, and the golden test names them in one expression. The cursor and order stay.
- MASTER §2 allows an addition only where its §6 names it. The reconciliation line of this plan does that.
- Everything else new is in new routes. No other frozen contract changes.

---

## 13. Amendments the first commit applies

Approving this plan approves these. They change words and methods; **no locked rule is given up**.

| Document | Now | Then |
|---|---|---|
| AGENTS §3 | "confirmation only by the signed provider webhook (`BILLING_WEBHOOK_SECRET`)" | the same rule; "with that provider's own webhook secret". A person must confirm this one, because it is a hard rule's wording |
| ARCHITECTURE §6.7 | "out-of-order protected by provider object timestamp" | "states only move forward; event time decides nothing" |
| ARCHITECTURE F11 | owner's payment creates an invoice | for an automatic workspace it pays the open one |
| MASTER §5 rule 6 | `workspace_invoices` only while `workspaces` is held | also its lines, attempts, receipts and profile; `billing_document_counters` after everything |
| CONTEXT, confirmables 2 and 3 | open | the client's answers to §14 |

**Checked against the locked rules, no conflict found:** amounts from the stored plan, by the server (AGENTS §3); only the signed message confirms a provider payment (AGENTS §3, D17); an admin lock is never lifted by paying (F11); one state change with its audit and event in one transaction (Invariant 9); duplicates and disorder (10); the ledger only grows, and only by approval (14, D6); one entitlements check (15); no second copy at a provider (16).

---

## 14. Windows, review points and size

Inside P7-A. **MASTER's phase order and PRs do not change.**

| Window | Commits | Ends with |
|---|---|---|
| **W1** (with P7-A's other tables) | `db: invoice periods, lines, attempts, receipts` | migration, preflight counts |
| **W4a** | `docs: billing amendments`; `api: a library item counts what storage reports`; `domain: invoice and attempt states` (no change of behaviour); `commands: what can lock is one condition`; `worker: the day's allowance in the snapshot` | shipped suites unchanged |
| **W4b** | `domain: amounts and periods`; `commands: the monthly invoice`; `worker: the monthly job`; `api: automation and preview`; `commands: setup fee as an invoice` | **review point:** amounts, periods, locks, no invoice without the switch (mutations 8, 13 to 15, 17, 18) |
| **W4c** | `billing: Stripe`; `billing: Razorpay`; `api: pay an invoice`; `api: provider messages`; `worker: ask the provider about old attempts`; `api: needs attention` | **review point (MASTER §2: billing providers and webhooks):** §5, §6, mutations 1 to 7, 9 to 12, 16, 20 |
| **W4d** | `commands: receipts`; `web: billing page`; `web: console automation and attention` | green |

The point after W4b is an addition to MASTER's two for P7-A and binds once this plan is approved.

**Effort split into PRs:** about 19 commits and an estimated 5,000 lines without tests. With W2, W3 and the comparison viewer, **P7-A will pass its size cap.** MASTER §2 then splits it at a review point. Proposed: after the branding and domain review; W4 to W6 follow as `phase-7/customisation-billing-2`. The one migration, billing tables included, stays in the first part. The person who merges decides then and records it in MASTER.

**What can be dropped, in order:** the usage line, the second provider, the setup fee invoice. The least that meets the scope line is the monthly invoice, one provider and the receipt.

**Switching on:** deploy with automation off everywhere → look at each preview → one pilot workspace for one month → the others, one at a time.

---

## 15. Open questions for the client

Each can be answered with yes or no. The plan is built on the proposed answer if none comes.

| # | Question | Proposed |
|---|---|---|
| Q1 | Is it fine that the owner presses Pay each month, and no card is charged by itself? | **Yes** for launch (§9.2) |
| Q2 | Are US dollars (Stripe) and Indian rupees (Razorpay) enough for the first day? | **Yes** |
| Q3 | If an agency has paid overage, do we charge from the first GB above its allowance, not only above 110%? | **Yes** (CONTEXT) |
| Q4 | Do agencies pay more for more team members? (Client reviewers are always free.) | **No**, one price per agency |
| Q5 | Is the storage an agency buys extra a **single** payment that lasts for good, as it works today? | **Yes**; "no" makes it a monthly line |
| Q6 | If only the setup fee is unpaid, may the agency keep working? | **Yes** |
| Q7 | Is the plan paid at the start of the month, and usage above the allowance after it? | **Yes** |
| Q8 | While an agency is locked for not paying, do we stop writing new invoices? | **Yes** |
| Q9 | If the plan changes in the middle of a month, does the new price start with the next invoice? | **Yes**, no partial amounts |
| Q10 | Are refunds made by a person at Stripe or Razorpay, and not by the product? | **Yes** |
| Q11 | May only you, and not the agency's owner, switch paid overage on? | **Yes** |
| Q12 | Is bandwidth included in the plan? (CLIENT-SCOPE §9) | **Yes** |
| Q13 | Is the company that sells Codec registered for GST in India? | none; **ask the accountant**. "Yes" needs a tax line and the fields of a tax invoice; until then the paper is called "Invoice" and has no tax |
| Q14 | Does that company already have, or can it open, a business account at both Stripe and Razorpay? | none; **needed before W4c** |
| Q15 | Is a receipt that can be printed or saved as PDF from the browser enough? | **Yes** |

**Numbers, not yes or no, needed before the first invoice:** plan price per currency, setup fee, monthly price per GB above the allowance (CONTEXT, confirmable 2).

---

## 16. Risks

- **A wrong invoice for many agencies at once.** Off by default, a preview, a pilot, one invoice per period by index.
- **Locking someone who paid.** If a message is lost, the invoice looks unpaid. The daily check lists it long before day 14, and grace can be extended.
- **A provider account is not ours to open.** Q14 can hold up W4c; W4a and W4b do not need it.
- **Tax rules** are outside this plan. Numbers are consecutive and at most 16 characters because Indian rules ask for that; whether they apply is Q13.
- **P3-B may change the billing page** before P7. W4d reads it again first.

## 17. Deferred items

| Item | Where |
|---|---|
| Charging a saved method | Q1; one more way to create an attempt |
| Seats | Q4; line kind reserved, no price field until then |
| Credit notes, partial amounts, plans to choose from | after launch |
| Bandwidth | B7 Q7; `egress_bytes` stays 0 |
| Tax invoice fields, exports for the accountant | Q13 |
| Alerts to a platform admin by email | the console list first |
