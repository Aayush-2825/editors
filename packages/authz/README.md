# `@repo/authz`

Authorization for every user command and read (ARCHITECTURE §5). Server-only.

| Export | What it is |
|---|---|
| `Actor` | The caller: `member`, `client`, `guest`, `platform_admin` or `system` (§5.2). |
| `PolicyContext` | The rows a decision reads, loaded once per request or list page (§5.4). |
| `authorize(ctx, ref, action)` | Pure. `{ allow: true }` or `{ allow: false, status, reason }`. |
| `allowedActions(ctx, ref)` | Pure. The actions `authorize` allows on a resource, plus the deny reason of the others. |
| `toPerm(result, rowVersion)` | The `_perm` payload (§5.10). |

Status codes: `not_found`, `not_member` and `visibility` answer **404**; every other reason answers **403**.

## Rules

`authorize` checks, in order: the actor can see the resource (tenant, project scope, link scope,
client visibility), then the §5.6 matrix and §5.5 separation of duties, then the state of the
resource, and last the §5.7 read-only allowlist. So `read_only` and `state` are reported only to
someone who could otherwise act, which is what the UI shows as a disabled control.

Transitions with a state machine (`cancel_request`, `amend_reviewers`, task `deliver`/`reopen`/
`archive`, `share_link_revoke`, `payout_settle`) take their actors from the `@repo/domain` tables:
authz only resolves which actor classes the caller holds.

Platform admins are denied every tenant resource (D17). A platform admin who is also a member
of the workspace is loaded as that member.

## Tests

`pnpm --filter @repo/authz test`. `test/matrix.test.ts` is generated from the declarative
spec in `test/matrix/spec.ts` (roles × actions × states); `test/permission-matrix.md` is its
reviewable snapshot.
