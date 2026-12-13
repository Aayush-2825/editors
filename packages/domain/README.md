# `@repo/domain`

State machines for every stateful resource (ARCHITECTURE §4). Server-only and pure: no database, no I/O. Lint (`@repo/eslint-config/domain`) and turbo boundaries (`server-only` tag) enforce this.

## Machines

| Export | Resource | States |
|---|---|---|
| `versionProcessingMachine` | `versions.processing_status` | uploading, processing, ready, failed, trashed |
| `versionReviewMachine` | `versions.review_status` | draft, in_review, changes_requested, internal_approved, approved, superseded |
| `reviewRequestMachine` | `review_requests.status` | open, approved, changes_requested, cancelled, superseded, expired |
| `taskMachine` | task system category | backlog … archived (archived restores to backlog) |
| `shareLinkMachine` | share link | active, revoked, expired |
| `notificationMachine` | notification | unread, read, archived |
| `payoutRequestMachine` | payout request (D13 guard) | pending, approved, paid, rejected, cancelled |
| `workspaceBillingMachine` | `workspaces.status` | active, past_due, read_only, suspended |

Helpers: `evaluateRule` (ANY/ALL), `completionCommand`, `recomputeTaskStatus`, `chooseStatusRow`, `versionReturnCommand`, `isBillingWritable`.

## Use

```ts
const result = taskMachine.transition({
  from: task.category,
  command: "deliver",
  actor: userActor(userId, classesFromAuthz),
});
// persist result.to with expectedRowVersion, run result.effects in the same transaction
```

`transition` throws `InvalidTransitionError` (`INVALID_TRANSITION`, with `allowed`), or `SystemTransitionError` (`SYSTEM_TRANSITION`, with `flow`) when a person asks for a move only the system makes. `StaleResourceError` (`STALE_RESOURCE`) is thrown by the versioned update added in A3.2.

Actor classes (`owner`, `pm`, `assignee`, `requester`, `reviewer`, `recipient`, `platform_admin`, `system`) are resolved by `@repo/authz` from row data; this package only checks membership.

## Tests

`pnpm --filter @repo/domain test`. `src/machines/matrix.test.ts` is generated from the tables (every state × command × actor class); `src/machines/tables.test.ts` pins each table to the document.
