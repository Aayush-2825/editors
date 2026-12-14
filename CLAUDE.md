# Codec Studio

Multi-tenant SaaS workspace for video-editing teams: task management, Frame.io-style review, client sharing, billing. Monorepo: Turborepo + pnpm + TypeScript (apps/web, apps/api, apps/realtime, apps/worker; packages/db, domain, authz, events, ui, shared).

## Read first (in this order, every new session)
1. `.planning/CONTEXT.md` — locked infrastructure and stack
2. `.planning/ARCHITECTURE.md` — invariants, decisions, domain model, state machines, authz, schema, flow contracts, UI guardrails
3. `.planning/ROADMAP.md` — current phase and milestone order

Do **not** read `.planning/FUTURE_*.md` or `.planning/archive/` unless the current roadmap phase names them. If sources conflict: ARCHITECTURE > ROADMAP > CONTEXT for product behaviour; CONTEXT > ARCHITECTURE for infrastructure.

## Current phase
Phase 4.5 (blocking stabilization): 4.5A Core Integrity, then 4.5B Workflows & UI. No work from later phases until Gate 1 passes (ARCHITECTURE §12).

## Hard rules
- Before every commit and every push, run `git branch --show-current` and confirm it is the milestone branch. Never commit or push directly to `phase-4.5/setup` or `main`; changes reach them only through a merged PR. The pre-push hook in `.githooks/pre-push` rejects those pushes (`ALLOW_SETUP_PUSH=1` overrides it). Install it once per clone: `cp .githooks/pre-push "$(git rev-parse --git-path hooks)/pre-push"` (Git Bash).
- Never weaken an invariant (ARCHITECTURE §1) to make a test pass.
- All business state changes go through `@repo/domain` with `expectedRowVersion`. Never write a status column from a route handler or component.
- All DB access goes through the workspace-scoped repository from `@repo/db`. No raw client in apps.
- Authorization only via `@repo/authz`. Never check `role ===` in components or handlers; the UI renders actions from server `_perm.allowedActions`.
- Client and guest responses use the dedicated projections (`toClientView`, `toGuestView`). Never return a staff row to them.
- Audit and ledger writes happen in the same transaction as the state change. Emails, notifications and activity go through the outbox. Realtime invalidations are emitted directly after commit.
- Use UUIDs for versions and deliverables in code, URLs and FKs. `version_number` is display-only.
- Phase 4.5 does not include: chat, docs, comparison viewer, marker export, QC, watermarks, RLS. Do not start them.
- Pin library majors per ARCHITECTURE §10 and §10.1 (Uppy 6 signing modes, one TipTap 3 / ProseMirror version). If an installed version conflicts, stop and report.
- UI: use only `@repo/ui` primitives and the tokens in ARCHITECTURE §11. One primary action per page. No arbitrary Tailwind values, raw hex, or placeholder copy.

## Workflow per milestone
1. State the milestone ID. List files to change, migrations, and tests. **Wait for approval** before coding.
2. Implement on a branch named `phase-4.5/<milestone-id>-<slug>` (e.g. `phase-4.5/A5-authz`).
3. Run before reporting done:
   - `pnpm check-types`
   - `pnpm lint`
   - `pnpm test`
   - `pnpm test:e2e` (relevant subset)
4. Report: what changed, test results, anything deferred, and for UI work screenshots per ARCHITECTURE §11.4 (all seven states for Deliverables, Version review and Inbox; populated plus the 1–2 relevant states elsewhere).
5. Open a PR per milestone. Keep diffs small and reviewable.

## Stop and ask when
- A contract in ARCHITECTURE.md is ambiguous or seems wrong.
- Existing code or table names conflict with an invariant or with ARCHITECTURE §7.
- A migration would delete data other than seed data.
- A library version conflicts with §10 / §10.1.
- You are tempted to add an endpoint, status, or role that the docs don't define.

## Commands
- Dev: `pnpm dev`
- DB: `pnpm db:migrate`, `pnpm db:reset`, `pnpm db:seed`
- Checks: `pnpm check-types`, `pnpm lint`, `pnpm test`, `pnpm test:e2e`
- Events: `pnpm events:replay --consumer <name> --from <iso-time>`

(Adjust command names to match the repo's actual package.json scripts; report differences in your first summary.)

## Conventions
- TypeScript strict. Zod schemas are the source of API types (OpenAPI generated; web uses openapi-fetch).
- Tests live next to code; permission-matrix and tenant-fuzz suites live in `packages/authz/test` and `apps/api/test`.
- Commit messages: imperative, scoped (`authz: add reviewer eligibility check`).
- Never commit secrets, `.env` files, or real customer media.