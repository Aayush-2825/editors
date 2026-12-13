# Codec Studio — Notification System, Agency Onboarding Payments, Subscription Billing & Storage Purchases

## 1. Product and Billing Architecture

The system should be designed around three connected but independent domains.

### A. Notification System

Handles:
- Project notifications.
- Task assignments and updates.
- Video review feedback.
- Chat and mentions.
- Client updates.
- Storage warnings.
- Billing and payment notifications.
- Workspace restrictions and account status.

### B. Agency Billing System

Handles payments made by agencies to Codec Studio:

- Initial onboarding/setup fee.
- Subscription charges.
- Subscription renewals.
- Storage capacity add-ons.
- Storage usage overages.
- Payment failures.
- Invoices and receipts.
- Billing history.
- Subscription changes and cancellations.

### C. Storage Entitlement and Metering

Handles:
- Included storage entitlement.
- Purchased storage capacity.
- Actual storage consumption.
- Daily usage measurements.
- Monthly average storage usage.
- Bandwidth consumption.
- Storage threshold alerts.
- Upload restrictions.
- Paid overage.
- Storage-related billing.

These three domains should communicate through well-defined events but must not become one tightly coupled system.

**Important distinction:** Agency subscription billing is money paid to Codec Studio. The Editor Payout Ledger and payout request workflow in Phase 4 are separate money-out workflows belonging to the agency. Do not mix their transactions, balances or payment states.

---

# PART A — NOTIFICATION SYSTEM

## 2. Notification System Architecture

Preserve the existing Phase 5 architecture:

- Socket.IO at `/socket.io`.
- Redis Pub/Sub adapter.
- Project-scoped rooms.
- Presence and typing.
- Database-first notifications.
- BullMQ delayed jobs.
- Hybrid in-app and email notifications.
- Postgres full-text search.
- Read-suppressed notification delivery.
- Quiet hours.
- Daily deadline digest.
- RFC 8058 one-click email unsubscribe.

The notification system should be event-driven.

### Expected architecture

```text
User Action / System Event
          |
          v
   Application API
          |
          v
Validate Permissions
          |
          v
  Database Transaction
     |           |
     |           |
 Domain Data   Notification
   Change       Record
     |           |
     +-----+-----+
           |
           v
      Event Delivery
           |
     +-----+------+
     |            |
     v            v
 Socket.IO      BullMQ
     |            |
     v            v
 In-app       Email Worker
 Notification     |
                  v
             Email Delivery
```

The notification record should be persisted before attempting delivery.

Do not make an important notification depend entirely on a successful WebSocket connection.

If someone is offline, their notification should still exist when they return.

### Notification delivery channels

1. In-app notification center.
2. Real-time browser notifications while the user is using Codec Studio.
3. Email notifications.
4. Daily email digests.
5. Future browser/mobile push notifications.

Do not attempt to implement every channel in the first release.

The current roadmap should prioritize in-app delivery and email.

## 3. Types of Notifications

Organize notification events into distinct categories.

### A. Project Notifications

Examples:

- You have been added to a project.
- You have been removed from a project.
- Project Manager reassigned.
- Project deadline changed.
- Project marked as completed.
- New project update.
- Important project announcement.

Recipient:
- Relevant Project Manager.
- Assigned project members.
- Authorized client participants for client-visible updates.

### B. Task Notifications

Examples:

- New task assigned to you.
- Task reassigned.
- Task due date changed.
- Task due soon.
- Task overdue.
- Someone mentioned you in a task.
- Task status changed.
- Task completed.
- Task returned for revision.

Recipient:
- Task assignee.
- Project Manager.
- Relevant collaborators where appropriate.

Do not notify every workspace member about every task update.

### C. Video Review Notifications

These are particularly important for Codec Studio.

Examples:

- New video uploaded.
- Video processing completed.
- Video processing failed.
- New version submitted for review.
- Client added a comment.
- Client replied to a review thread.
- Someone mentioned you in a review comment.
- Feedback resolved.
- Feedback reopened.
- Changes requested.
- Video approved.
- Deliverable marked as delivered.

Recipient routing must depend on the review's visibility.

For example:

A client-visible comment should notify the authorized editor and Project Manager.

An internal comment should notify only authorized agency members.

Internal review comments must never generate client-facing notification content.

### D. Chat Notifications

- New direct message.
- New group message.
- @ Mention.
- Thread reply.
- Reply to a followed thread.
- Important announcement.

Use the existing Phase 5 DM visibility policy and project membership checks.

### E. Billing Notifications

These should go to the Agency Owner or authorized billing contact.

Examples:

- Onboarding invoice generated.
- Setup fee payment received.
- Subscription activated.
- Subscription renewal approaching.
- Payment successful.
- Payment failed.
- Invoice overdue.
- Subscription payment retry.
- Grace period started.
- Workspace entering read-only mode.
- Workspace access restored.
- Subscription cancelled.

Editors and ordinary project clients must not receive agency subscription invoices or billing information.

### F. Storage Notifications

Examples:

- Storage usage reached 80%.
- Storage usage reached 100%.
- Storage usage entered the 10% burst allowance.
- Storage exceeded 110%.
- Paid overage was enabled.
- Storage add-on purchased.
- Storage capacity increased.
- Storage add-on cancellation scheduled.
- Storage-related invoice generated.

Recipients:
- Agency Owner.
- Authorized billing contact.
- Optionally designated storage administrators.

Avoid sending billing details to editors who only need to know that further uploads are temporarily restricted.

## 4. Notification Center Interface

Provide a dedicated notification center in the main application navigation.

### Recommended layout

```text
Notifications                    Mark all as read

[All] [Unread] [Mentions] [Projects]
[Tasks] [Reviews] [Billing] [Storage]

TODAY

New video feedback
Nike Campaign · 2 minutes ago

The client commented on V3 at 00:32.
[Open Review]

Task assigned
Nike Campaign · 15 minutes ago

You have been assigned: Edit campaign intro.
[Open Task]

Video approved
YouTube Series · 30 minutes ago

The client approved Version 4.
[Open Deliverable]

YESTERDAY

Storage usage warning
Workspace Billing · Yesterday

Your agency has used 80% of its storage allowance.
[View Usage]
```

### Features

- Mark individual notification as read.
- Mark all as read.
- Filter by notification category.
- Filter by workspace/project where applicable.
- Open the related resource.
- Clear notifications from the current view.
- Preserve notification history according to the configured retention policy.
- Display unread notification counts.
- Group related notifications where appropriate.

### Notification Center vs Activity Feed

These should be distinct concepts.

**Notification Center:** What requires my attention?

Examples:
- Someone assigned me a task.
- I was mentioned.
- A client added feedback.
- My payment failed.
- My storage is nearly full.

**Activity Feed:** What happened in the workspace or project?

Examples:
- Rahul uploaded Version 3.
- Priya changed a due date.
- A project member was added.
- A deliverable was approved.

Do not force users to treat every activity entry as an unread notification.

## 5. Notification Timing and Delivery Logic

Preserve the exact notification timing principles already defined in Phase 5.

| Notification type | Expected delivery |
|---|---|
| Important approval events | Immediate |
| Important change requests | Immediate |
| @ Mentions | In-app immediately; email after 5–10 minutes if unread |
| Direct messages | In-app immediately; email after 5–10 minutes if unread |
| Video comments | In-app immediately; email after 5–10 minutes if unread |
| Thread replies | In-app according to follow/mention settings |
| Upcoming deadlines | Daily digest |
| Non-urgent activity | In-app or configurable digest |

### Read-suppressed email delivery

Example:

1. Someone mentions Rahul in a project conversation.
2. Notification is saved in the database.
3. Rahul immediately receives an in-app notification.
4. BullMQ schedules an email notification after the configured 5–10-minute grace period.
5. If Rahul reads the relevant message before the job runs, cancel the email job.
6. If Rahul does not read it, deliver the email.

The in-app notification must not disappear merely because the email was suppressed.

### Quiet hours

Users should be able to configure:

- Start time.
- End time.
- Timezone.
- Working days.
- Notification delivery preferences.

Non-urgent email notifications should respect quiet hours.

Important account, billing and security events should not silently disappear. They should remain visible in-app and use the appropriate essential-service email policy.

### Notification grouping and deduplication

Do not generate dozens of notifications when several related events happen quickly.

For example:

Instead of five separate emails:

"Rahul commented."
"Rahul replied."
"Rahul edited a comment."
"Rahul added another comment."

Group related activity into an appropriate project notification or digest.

Each notification should have a deduplication key so retries and duplicated domain events do not create duplicate notifications.

## 6. Notification Preferences

Every user should have a notification preferences page.

### Preferences

| Category | Controls |
|---|---|
| Direct Messages | All or priority-only |
| Mentions | Immediate |
| Thread Replies | Followed threads and mentions |
| Project Activity | All or important updates |
| Task Activity | Assigned tasks and relevant updates |
| Video Reviews | Feedback, changes and approvals |
| Billing | Account owner/billing contact only |
| Storage | Account owner/billing contact and selected administrators |
| Email Digests | Enable/disable |
| Quiet Hours | Configurable schedule |

Allow project-level notification settings where appropriate.

For example, someone may want immediate notifications for one important project but only mentions and assigned-task notifications for another.

Do not allow users to disable essential billing and account-access notices required to operate their subscription.

---

# PART B — FIRST AGENCY ONBOARDING PAYMENT

## 7. How an Agency Becomes a Codec Studio Customer

The first onboarding payment must be treated separately from recurring subscription renewals.

The roadmap already provides the following foundation in Phase 1:

- `workspaces`
- `status`
- `planConfig`
- `setupFeeStatus`
- `payoutsEnabled`

Gate 1 explicitly specifies manual pilot onboarding and invoice tracking.

Gate 3 introduces automated billing through Stripe, Razorpay and Manual providers.

Preserve this release boundary.

## 8. First-Time Agency Onboarding Workflow

The expected user journey should be:

```text
Agency Owner Visits Codec Studio
              |
              v
         Sign Up
              |
              v
      Create Workspace
              |
              v
     Verify Email / Account
              |
              v
    Enter Agency Information
              |
              v
    Select / Discuss Plan
              |
              v
       Onboarding Review
              |
              v
      Setup Fee Invoice
              |
              v
       Make First Payment
              |
              v
    Payment Confirmation
              |
              v
     Workspace Activation
              |
              v
      Complete Onboarding
              |
              v
     Invite Agency Members
```

The exact amount and pricing structure are not specified in the existing roadmap. Do not hardcode prices into the onboarding implementation.

### Step 1: Agency registration

Agency Owner registers using their account.

Collect:
- Owner name.
- Work email.
- Agency name.
- Agency website, if available.
- Country.
- Billing address.
- Contact information.

### Step 2: Workspace creation

Create the workspace using the existing Phase 1 tenant architecture.

Initially, its status should indicate that onboarding is incomplete or pending activation.

Store:
- Workspace identity.
- Workspace slug.
- Owner.
- Selected plan configuration.
- Setup fee status.
- Billing contact.
- Onboarding state.

The workspace should not automatically receive unrestricted operational access merely because registration succeeded.

### Step 3: Agency onboarding details

Collect required agency information:

- Agency name.
- Agency type.
- Number of expected team members.
- Expected storage needs.
- Intended usage.
- Billing details.
- Relevant tax information where applicable.

### Step 4: Plan selection and quote

Show the agency:
- Selected plan.
- Included storage.
- Included member capacity, if applicable.
- Enabled features.
- One-time onboarding/setup fee.
- Recurring subscription amount.
- Billing frequency.
- Additional storage pricing.
- Applicable taxes and total payable.

The user should be able to understand what they are paying for before proceeding.

### Step 5: Initial invoice

The first invoice should clearly separate:

| Invoice line item | Type |
|---|---|
| Agency onboarding/setup fee | One-time |
| Initial subscription period | Recurring subscription |
| Optional storage add-on | Recurring add-on |
| Applicable taxes | Tax |

Do not combine a one-time setup fee into the recurring subscription amount without retaining the separate line-item identity.

The setup fee must never automatically recur on future subscription renewals.

---

## 9. Gate 1: Manual Onboarding and Invoice Tracking

For the Early Pilot release, follow the existing roadmap.

Do not build unnecessary automated payment infrastructure before the billing gate.

### How it works

1. Agency Owner registers.
2. Codec Studio creates the workspace.
3. An administrator reviews the onboarding request.
4. An invoice is generated or recorded manually.
5. Agency receives payment instructions and invoice information.
6. Agency completes payment through the configured manual process.
7. Authorized administrator verifies the payment.
8. Administrator records payment amount, date, reference and proof where applicable.
9. `setupFeeStatus` is updated.
10. Workspace is activated once all required onboarding conditions are satisfied.

### Manual billing interface

Provide an internal administrative view containing:

- Workspace name.
- Owner.
- Selected plan.
- Setup fee amount.
- Invoice reference.
- Invoice issue date.
- Payment due date.
- Payment status.
- Amount received.
- Payment date.
- External transaction reference.
- Verified by.
- Notes.

### Suggested setup fee states

- Not Required.
- Pending.
- Invoiced.
- Paid.
- Waived.
- Overdue.
- Refunded.

These are proposed normalized application states; map them to the existing schema rather than introducing unnecessary duplicate fields.

### Important rules

- Only authorized administrators can mark a manual payment as received.
- Every manual payment confirmation must have an audit record.
- Payment status must not be changed simply because the user clicked a confirmation button.
- Waiving a setup fee must require authorization and an audit reason.
- An invoice should retain its historical details even if the agency later changes its plan.

---

# PART C — AUTOMATED SUBSCRIPTION AND PAYMENT SYSTEM

## 10. Gate 3: Automated Payment Architecture

The existing roadmap already locks:

- Provider-independent `BillingProvider`.
- Stripe adapter.
- Razorpay adapter.
- Manual provider.
- Idempotent `billing_webhook_events` ledger.
- Automated billing.
- Seven-calendar-day grace period.
- Read-only enforcement.

Preserve this architecture.

### Recommended provider responsibilities

**Razorpay**
- Preferred integration candidate for Indian payment collection.
- Hosted payment links.
- Recurring subscription collection.
- Webhook-based updates.

**Stripe**
- Subscription billing.
- Hosted checkout.
- Customer billing portal.
- Invoice management.
- Subscription changes and proration.

**Manual**
- Pilot and exceptional manual invoices.
- Verified external payments.
- Administrative reconciliation.

Do not expose provider-specific payment logic throughout the application.

All providers must implement the same normalized billing interface.

### Example architecture

```text
                 Codec Studio
                      |
                      v
                Billing Service
                      |
                      v
               BillingProvider
                      |
          +-----------+-----------+
          |           |           |
          v           v           v
        Stripe    Razorpay      Manual
          |           |           |
          +-----------+-----------+
                      |
                      v
                Webhook/API
                      |
                      v
            Signature Verification
                      |
                      v
           Idempotent Event Ledger
                      |
                      v
              Billing Worker
                      |
             +--------+--------+
             |                 |
             v                 v
        Billing State     Notifications
             |
             v
     Workspace Enforcement
```

---

## 11. Subscription Lifecycle

Once an agency has completed the onboarding requirements, it should have a subscription associated with its workspace.

The subscription determines:
- Active plan.
- Billing period.
- Included storage.
- Included features.
- Member capacity, if applicable.
- Subscription start/end dates.
- Renewal date.
- Payment status.
- Active add-ons.

### Subscription states

Define normalized internal states, for example:

- Pending.
- Active.
- Past Due.
- Grace Period.
- Read Only.
- Cancelled.

Use provider events to update the internal state, not frontend redirects.

### First automated subscription payment

The automated workflow should be:

1. Agency Owner selects the plan.
2. Codec Studio calculates the first invoice.
3. Billing Service creates a provider checkout/subscription request.
4. Agency completes payment.
5. Payment provider processes it.
6. Provider sends the relevant webhook.
7. Codec Studio verifies the webhook.
8. Event is persisted in the webhook ledger.
9. Billing Worker processes the event.
10. Invoice/payment state is updated.
11. Subscription is activated when all required initial charges are successful.
12. Workspace access is activated.
13. Receipt and confirmation notification are generated.

Stripe explicitly recommends handling checkout fulfilment through server-side webhook events rather than trusting the success-page redirect. Apply the same principle to the Razorpay integration.

### Recurring renewal

At every billing renewal:

1. Provider creates or attempts the renewal charge.
2. Provider sends the payment event.
3. Codec Studio records the event.
4. Successful payment marks the invoice paid.
5. Subscription remains active.
6. Next billing period is recorded.
7. Invoice and receipt appear in Billing History.
8. Owner receives a confirmation notification according to preferences.

### Failed renewal payment

If payment fails:

1. Invoice becomes unpaid/overdue according to its billing state.
2. Subscription enters the appropriate past-due/grace state.
3. Agency Owner receives an immediate billing warning.
4. User is directed to Billing & Usage.
5. Payment method can be updated or payment retried.
6. Provider retry events are synchronized with Codec Studio.
7. The seven-calendar-day grace period is enforced according to the roadmap.
8. If unresolved, the workspace enters read-only mode.

Do not activate an account merely because the user returns to a success URL. The server must establish the authoritative payment state.

---

## 12. Billing Dashboard

The Agency Owner should have a dedicated Billing & Usage page.

Recommended navigation:

```text
Workspace Settings
    |
    └── Billing & Usage
           |
           ├── Overview
           ├── Current Plan
           ├── Invoices
           ├── Payment History
           ├── Payment Methods
           ├── Storage & Usage
           ├── Storage Add-ons
           └── Billing Details
```

### Billing Overview

Show:

- Current plan.
- Subscription status.
- Current billing period.
- Next renewal date.
- Current recurring amount.
- Included storage.
- Additional storage purchased.
- Outstanding invoice amount.
- Upcoming payment.
- Payment status.

### Invoices

Each invoice should contain:

- Invoice number.
- Invoice date.
- Due date.
- Billing period.
- Itemized charges.
- Tax details.
- Total amount.
- Payment status.
- Payment reference.
- Download invoice option.

### Payment history

Display:
- Setup fee payment.
- Subscription payments.
- Storage add-on payments.
- Storage overage charges.
- Refunds and adjustments.

Keep the records separate by transaction type.

---

# PART D — STORAGE ENTITLEMENTS AND PURCHASES

## 13. How Storage Should Work

Codec Studio should use pooled storage at the workspace level.

Storage belongs to the agency workspace, not to individual editors.

For example:

Nike Agency Workspace:

- Included plan storage: determined by subscription.
- Purchased storage add-ons: additional capacity.
- Total workspace capacity: combined entitlement.
- Storage usage: all billable workspace resources.

An editor should not need to purchase storage personally.

Agency Owner or authorized billing personnel should manage storage purchases.

### What counts toward billed storage?

Your existing roadmap explicitly includes:

**Counted:**
- Original uploaded videos.
- Stacked video versions.
- Chat and asset files.
- Files in Trash while soft-deleted and not yet purged.

**Excluded:**
- Platform-generated HLS previews.
- HLS segments.
- Poster frames.
- VTT thumbnail sprites.

Preserve these distinctions in the storage metering implementation.

Use the roadmap's defined unit:

`1 GB = 10^9 bytes`.


### Storage usage display

The workspace dashboard should show:

- Included capacity.
- Purchased capacity.
- Current storage consumption.
- Percentage utilized.
- Remaining storage.
- Monthly average usage.
- Storage usage by project.
- Storage usage by category.
- Egress bandwidth consumption.

Example:

```text
Storage & Usage

Current Capacity       500 GB
Used Storage           410 GB
Remaining               90 GB

Usage                   82%

Included Storage        500 GB
Additional Storage       0 GB

Status                  Near Limit

[Buy More Storage]
[View Usage Breakdown]
```

Illustrative figures only, not recommended plan pricing or entitlements.

## 14. Storage Purchase Options

I recommend separating two ways to increase storage capacity.

### A. Recurring Storage Add-on

This is the primary purchase option.

An agency buys additional capacity that becomes part of its recurring workspace entitlement.

Example:

- Current included storage: 500 GB.
- Agency purchases another storage block.
- New entitlement: original quota + purchased capacity.

The actual block sizes and prices should be configurable in the billing plan catalogue.

Recommended behaviour:

1. Agency Owner opens Storage & Usage.
2. Clicks Buy More Storage.
3. Selects the available capacity add-on.
4. Reviews additional capacity.
5. Reviews the price and next renewal amount.
6. Confirms purchase.
7. Provider processes payment.
8. Webhook confirms successful payment.
9. Billing record is updated.
10. Workspace storage entitlement increases.
11. The UI shows the new capacity immediately after confirmation.
12. Owner receives a receipt and confirmation notification.

### Add-on billing behaviour

I recommend recurring add-ons aligned with the base subscription period.

When capacity is added partway through a billing period:
- Increase the quota after successful purchase.
- Calculate the current-period prorated charge.
- Charge the recurring add-on on subsequent subscription renewals.

Dropbox provides a comparable pattern for additional storage purchases, including immediate capacity changes and prorated billing. Frame.io also offers additional storage capacity alongside plan entitlements.

Do not silently remove capacity that an agency is currently using.

If an agency wants to reduce or cancel an add-on:
- Allow scheduling the reduction for the next renewal.
- Check the storage usage against the future entitlement.
- Warn the owner about potential upload restrictions.
- Do not delete files automatically.

### B. Paid Storage Overage

This should be distinct from purchasing additional capacity.

An agency can explicitly enable paid overage for situations where it occasionally needs more storage than its included entitlement.

The system then:
- Tracks usage above the entitled capacity.
- Calculates the billable overage according to the configured pricing rules.
- Adds the charge to the applicable invoice.
- Displays the projected or accumulated overage.
- Notifies the billing contact.

Paid overage must be an explicit opt-in.

Before enabling it, show:
- Applicable price per unit.
- How usage is measured.
- Billing calculation.
- Billing period.
- Any configured spending limit.
- When the overage will appear on an invoice.

Do not silently enable automatic overage charges.

---

## 15. The 80%, 100% and 110% Storage Enforcement System

Preserve the exact quota enforcement logic from Phase 7.

Your roadmap defines:

- 80% threshold notification.
- 100% threshold notification.
- 10% burst allowance.
- Example 550 GB upper limit for 500 GB entitlement.
- More than 110% upload blocking unless paid overage is enabled.

### Storage enforcement flow

```text
       Storage Entitlement
               |
               v
         Usage Monitoring
               |
       +-------+-------+
       |       |       |
       v       v       v
     80%      100%    110%
       |       |       |
       v       v       v
     Warn    Warn   Check Paid
                     Overage
                       |
                +------+------+
                |             |
                v             v
              Enabled       Disabled
                |             |
                v             v
            Allow and      Block New
             Meter         Uploads
```

### At 80%

- Send an in-app notification.
- Send an email to the Agency Owner/billing contact according to the relevant delivery policy.
- Display a storage warning banner.
- Show current usage and remaining capacity.
- Provide a Buy More Storage action.

### At 100%

- Notify the Agency Owner again.
- Display that the included allowance has been exhausted.
- Clearly indicate remaining burst capacity.
- Suggest purchasing additional storage or enabling paid overage.

### Between 100% and 110%

Allow the configured 10% burst capacity.

This is temporary headroom, not an increase in the permanent plan entitlement.

Make clear to users whether usage in this band is subject to the configured overage billing rules. Do not describe it as free storage unless the pricing policy explicitly says so.

### Above 110%

If paid overage is disabled:

- Block new upload reservations.
- Block new video-version uploads.
- Block other new billable file uploads.
- Explain why the upload is blocked.
- Display current usage and required action.
- Allow authorized billing users to buy storage or enable paid overage.

If paid overage is enabled:

- Permit the operation according to the configured spending and pricing limits.
- Continue metering usage.
- Record overage.
- Notify the billing contact.

### Important distinction

Exceeding the storage upload quota should not automatically put the entire workspace into read-only mode.

Storage enforcement should primarily block new uploads.

Previously uploaded resources should remain accessible under their existing permissions.

The seven-day overdue subscription grace period and storage quota enforcement are separate policies.

---

## 16. Monthly Storage Metering

The roadmap specifies daily storage and bandwidth measurements, with monthly daily-average storage overage.

The calculation should be clearly defined.

### Daily measurement

A scheduled worker measures actual billable workspace storage.

Example:

| Day | Billed storage |
|---|---:|
| Day 1 | 400 GB |
| Day 2 | 410 GB |
| Day 3 | 430 GB |
| Day 4 | 450 GB |
| Day 5 | 420 GB |

Continue this measurement for each day in the billing period.

### Monthly daily-average formula

\[
\text{Monthly Average Storage}
=
\frac{\sum \text{Daily Billed Storage}}{\text{Number of Days}}
\]

The measured usage should use the existing storage inclusion/exclusion rules.

### Overage calculation

Let:

- \(Q\) = included entitlement, including active recurring capacity add-ons.
- \(A\) = monthly average billed storage.

Then:

\[
\text{Average Overage} = \max(0,A-Q)
\]

If paid overage is enabled:

\[
\text{Storage Overage Charge}
=
\text{Average Overage}
\times
\text{Configured Rate}
\]

Use the billing system's configured unit and rounding rules.

The exact rate and pricing unit remain commercial decisions, not values to invent in the code.

### Important metering requirements

- Store daily usage snapshots.
- Use consistent measurement times.
- Use decimal GB as already specified.
- Track current usage separately from monthly-average usage.
- Reconcile storage usage with actual R2/MinIO object data.
- Avoid counting the same physical storage object multiple times.
- Count soft-deleted Trash items until they are permanently purged.
- Exclude generated preview assets and other specified derived files.
- Keep historical usage records for billing reconciliation.

### Bandwidth metering

Track egress bandwidth separately from stored capacity.

Display:
- Current-period bandwidth consumption.
- Usage history.
- Project contribution where available.
- Applicable bandwidth entitlement.
- Any overage according to the configured commercial policy.

Do not invent bandwidth thresholds or charges that are not yet defined in the plan.

The current roadmap requires egress tracking; the specific pricing and enforcement policy still needs to be finalized.

---

# PART E — BILLING FAILURE AND WORKSPACE ENFORCEMENT

## 17. Seven-Day Grace Period

The existing Phase 7 requirement is:

`7 calendar days overdue grace → read_only`

This must operate consistently across `apps/api` and `apps/realtime`.

### Example workflow

An agency's renewal invoice becomes overdue.

**Day 0 — Payment becomes overdue**

- Invoice is marked overdue.
- Workspace enters the configured grace state.
- Agency Owner receives a payment warning.
- Billing dashboard displays the outstanding amount.
- User can update payment method and retry payment.

**Day 3**

- Reminder notification.
- Email notification.
- Clear information about remaining grace period.

**Day 6**

- Final warning.
- Clearly explain what happens at the end of the grace period.

**After seven calendar days**

If the invoice remains overdue:

- Workspace transitions to `read_only`.
- New uploads are blocked.
- Project/task mutations are blocked.
- New comments and other write operations are blocked.
- Unauthorized billing changes remain unavailable.
- Authorized users can still access billing and resolve the outstanding payment.
- Existing permitted read access and video playback remain available.
- Existing share links remain usable for reading/playback within their original permissions.

These restrictions should be enforced server-side, not only through frontend UI.

### Payment recovered

When a delayed payment is confirmed:

1. Webhook is received.
2. Signature is verified.
3. Billing event is persisted.
4. Invoice is reconciled.
5. Subscription state is recalculated.
6. Workspace read-only restriction is removed when all required billing conditions are satisfied.
7. Normal write access is restored.
8. Owner receives a payment confirmation and access-restored notification.

Do not delete files, projects or comments merely because an invoice is overdue.

---

# PART F — TECHNICAL IMPLEMENTATION AND DATA MODEL

## 18. Database and Billing Records

Reuse existing records wherever possible.

The roadmap already specifies:

- `workspaces`
- `planConfig`
- `setupFeeStatus`
- `notifications`
- `notification_preferences`
- `billing_webhook_events`

The following are logical entities to support if equivalent structures do not already exist.

### Billing

| Entity | Responsibility |
|---|---|
| `billing_customers` | Provider customer mappings |
| `subscriptions` | Workspace subscription state |
| `billing_invoices` | Setup, recurring and overage invoices |
| `billing_payments` | Payment transaction records |
| `storage_entitlements` | Included and purchased storage capacity |
| `storage_addons` | Purchased capacity additions |
| `storage_usage_daily` | Daily usage measurements |
| `storage_overage_records` | Calculated billable overage |
| `billing_webhook_events` | Idempotent provider event ledger |

### Notifications

| Entity | Responsibility |
|---|---|
| `notifications` | Persisted recipient notification records |
| `notification_preferences` | User notification settings |
| `notification_deliveries` | Channel-specific delivery attempts/status, if needed |
| `notification_digest_jobs` | Scheduled digest processing, if not handled directly by BullMQ |

Do not duplicate the same business state across multiple tables.

### Important billing fields

Maintain:
- Workspace ID.
- Customer provider ID.
- Subscription provider ID.
- Invoice provider ID.
- Payment provider ID.
- Amount.
- Currency.
- Invoice type.
- Payment status.
- Billing period.
- Payment date.
- Due date.
- Provider event ID.
- Created/updated timestamps.

Every invoice and payment must be associated with a workspace and its corresponding business operation.

### Notification metadata

Each notification should have enough information to identify:

- Notification ID.
- Workspace ID.
- Recipient ID.
- Actor ID, when applicable.
- Notification category.
- Notification type.
- Related project/task/video/message/invoice.
- Creation time.
- Read time.
- Delivery status.
- Deduplication key.

The notification payload must not contain information that an unauthorized user can access.

## 19. Webhook Reliability and Security

Payment webhooks are business-critical.

Both Stripe and Razorpay can deliver events asynchronously, and integrations must tolerate retries and duplicates.

Implement:

1. Provider signature verification.
2. Raw request body verification where required.
3. Durable event persistence.
4. Provider event ID uniqueness.
5. Idempotent processing.
6. Safe handling of out-of-order events.
7. Retryable background processing.
8. Failed-event monitoring.
9. Reconciliation with the provider's payment APIs.

Never issue storage capacity or activate a subscription twice because the same event was delivered twice.

Never mark a payment successful based exclusively on a client-side callback.

Use the internal `BillingProvider` abstraction so that Stripe, Razorpay and Manual produce the same internal billing state.

Do not allow provider-specific webhook event names or statuses to spread throughout application business logic.

## 20. Role-Based Billing Access

| Actor | Billing and storage permissions |
|---|---|
| Agency Owner | Full subscription, invoice, storage purchase and payment management |
| Project Manager | View permitted project usage and relevant operational restrictions |
| Editor | See upload availability/restriction messages, but not agency billing information |
| Scriptwriter | See relevant operational restrictions only |
| Client Reviewer | No agency billing access |
| Guest Reviewer | No billing access |

If your existing RBAC allows a separate authorized billing administrator, support that permission without unnecessarily broadening Agency Owner permissions.

The Agency Owner should be able to nominate an appropriate billing contact to receive invoices and billing notifications.

---

# PART G — USER INTERACTION EXAMPLES

## 21. Scenario 1: First Agency Onboarding

An agency owner creates an account.

1. Agency information is submitted.
2. Workspace is created in pending onboarding status.
3. Admin reviews the agency.
4. An onboarding invoice is created.
5. Agency receives payment instructions.
6. Agency pays.
7. Payment is verified and recorded.
8. Setup fee status is updated to paid.
9. Workspace is activated.
10. Agency Owner can invite team members and start managing projects.

In Gate 1, the payment verification and invoice tracking are manual.

In Gate 3, this process can use the configured automated payment provider.

## 22. Scenario 2: Agency Subscription Renewal

1. Subscription reaches its renewal date.
2. Provider attempts payment.
3. Payment succeeds.
4. Webhook confirms the payment.
5. Billing records are updated.
6. Invoice is marked paid.
7. Subscription remains active.
8. Owner receives a receipt/confirmation.
9. The next billing period is recorded.

## 23. Scenario 3: Agency Reaches 80% Storage

1. Daily metering detects the threshold.
2. Notification record is created.
3. Socket.IO delivers the in-app warning.
4. Email notification is scheduled/delivered according to preferences.
5. Agency Owner opens Storage & Usage.
6. The dashboard explains current consumption.
7. Owner purchases additional storage if required.

## 24. Scenario 4: Agency Exceeds 110% Storage

1. Upload reservation checks the current entitlement and usage.
2. Usage exceeds 110%.
3. System checks paid overage configuration.
4. If disabled, new billable uploads are rejected.
5. Existing project and video access remain available.
6. Owner receives an alert and sees the upgrade/purchase options.
7. Owner purchases capacity or enables permitted overage.
8. Payment is confirmed.
9. Storage entitlement or overage permission updates.
10. Uploads resume.

## 25. Scenario 5: Subscription Payment Failure

1. Provider reports payment failure.
2. Webhook is validated and processed.
3. Invoice becomes overdue.
4. Workspace enters the grace period.
5. Owner receives an immediate notification.
6. Reminders are sent during the seven-day grace period.
7. If payment is still unresolved, workspace enters read-only mode.
8. Owner resolves the invoice.
9. Payment is confirmed.
10. Workspace access is restored.

---

# PART H — IMPLEMENTATION ALIGNMENT WITH THE EXISTING RELEASE GATES

## 26. Gate 1 — Early Pilot

Preserve the existing manual billing scope.

Expected behaviour:
- Agency onboarding.
- Workspace creation.
- Setup fee status management.
- Manual invoice tracking.
- Manual payment confirmation.
- Manual workspace activation.
- Existing project and task operations.
- No dependency on automated storage billing.

Do not implement incomplete automated payment logic just to make pilot onboarding appear automated.

## 27. Gate 2 — Expanded Pilot

Implement the existing Phase 5 notification architecture.

Expected behaviour:
- Database-backed notifications.
- Realtime in-app notifications.
- Socket.IO and Redis Pub/Sub.
- BullMQ email notifications.
- Email read-suppression.
- User notification preferences.
- Quiet hours.
- Daily deadline digests.
- Notification Activity Feed.
- Project and review notification routing.

Billing and storage alerts should be integrated with the notification architecture when the relevant billing/metering functionality is introduced.

## 28. Gate 3 — Production Launch

Implement:

- `BillingProvider`.
- Stripe adapter.
- Razorpay adapter.
- Manual adapter.
- Idempotent billing webhook ledger.
- Daily storage metering.
- Monthly daily-average storage calculation.
- Egress bandwidth tracking.
- 80%/100%/110% thresholds.
- 10% burst allowance.
- Paid overage.
- Storage capacity expansion.
- Subscription renewal handling.
- Invoice/payment reconciliation.
- Seven-calendar-day grace period.
- Read-only enforcement.
- Payment recovery.
- Billing-related notifications.

Preserve the existing production verification requirements, including provider webhook replay, grace-transition tests, load tests, security audits and backup/restore verification.

---

# 29. Important Decisions to Finalize Before Implementation

The current roadmap does not provide commercial pricing or every billing interaction. Explicitly finalize the following rather than inventing values in code.

### Agency onboarding
1. Is the setup fee mandatory for every new workspace?
2. Can it be waived?
3. Is the first subscription period charged with the setup fee or separately?
4. What information is required before workspace activation?
5. Can a workspace be manually activated without a setup payment?

### Subscription
6. Will subscriptions be fixed workspace plans, member-based, or a combination?
7. Which billing frequencies are supported?
8. What is the cancellation policy?
9. How are plan upgrades and downgrades charged?
10. What happens to plan features when a subscription is cancelled?

### Storage
11. What capacity blocks can agencies purchase?
12. Are storage add-ons recurring?
13. What is the overage rate and calculation unit?
14. Is paid overage capped by a maximum monthly spending limit?
15. Is the 100–110% burst band unbilled or subject to overage billing?
16. How are storage reductions handled when existing usage exceeds the new quota?
17. Will bandwidth eventually have separately billable overages?

### Notifications
18. Which notifications can users mute?
19. Which billing alerts must always reach the billing contact?
20. Should client reviewers receive email notifications for all relevant review events or only important ones?
21. How long are notification records retained?
22. Which notification types appear in the Activity Feed?

---

# 30. Final Product Direction

Codec Studio should provide an understandable and predictable experience throughout the agency lifecycle.

**For an Agency Owner:**

Sign up, complete onboarding, pay the setup fee, activate the workspace, manage the subscription, monitor storage and purchase extra capacity when required.

**For an Editor:**

Receive relevant project, task and review notifications, upload work when storage capacity permits, and never need to handle the agency's subscription billing.

**For a Project Manager:**

Receive relevant project updates, monitor delivery, coordinate tasks and identify operational restrictions without having access to unnecessary billing controls.

**For a Client:**

Receive relevant review and delivery updates without seeing the agency's financial or storage billing details.

**For Codec Studio administrators:**

Manage pilot onboarding, invoices, billing providers, workspace status, payment reconciliation and exceptional billing situations with a complete audit trail.

### Non-negotiable architectural principles

1. Notifications must be database-first and permission-aware.
2. Email delivery must be asynchronous and deduplicated.
3. One-time onboarding charges must be separate from recurring subscriptions.
4. Provider webhooks must be the authoritative source for automated payment confirmation.
5. Workspace storage must be a pooled entitlement.
6. Additional capacity and paid overage must be separate billing concepts.
7. Storage enforcement must not be confused with subscription payment enforcement.
8. Payment failures must follow the configured grace period and read-only policy.
9. Existing data must never be deleted automatically to resolve billing issues.
10. Editor payouts must remain completely separate from Codec Studio's own agency subscription billing.

**Final guiding principle: Users should always understand what they are paying for, how much storage they have, why they have received a notification, what happens when a payment fails, and exactly what they need to do to restore normal access.**
