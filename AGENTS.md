# AGENTS.md: Codec Studio

Multi-tenant SaaS workspace for video-editing teams: task management, Frame.io-style review, client sharing, billing. Monorepo: Turborepo + pnpm + TypeScript. This file is the single rules file for every AI coding agent in this repo (Claude Code, Antigravity, others). `CLAUDE.md` only points here.

## 1. Read first (every new session, in this order)
1. `.planning/CONTEXT.md`: locked infrastructure and stack
2. `.planning/ARCHITECTURE.md`: invariants (§1), decisions D1 to D18 (§2), domain model, state machines (§4), authorization (§5), consistency (§6), schema (§7), flows (§8), media (§9), stack (§10), UI guardrails (§11), Gate 1 (§12)
3. `.planning/ROADMAP.md`: current phase and milestone order

Conflicts: ARCHITECTURE > ROADMAP > CONTEXT for product behaviour; CONTEXT > ARCHITECTURE for infrastructure. `.planning/DESIGN.md` and `.planning/STATE.md` (if present) are secondary: visual detail and status log only. Do not read `.planning/FUTURE_*.md` or `.planning/archive/` unless the current roadmap phase names them. `.planning/CONTEXT.md` and the permission matrix (`packages/authz/test/permission-matrix.md`) outrank any role rules you remember from older docs.
Design system: `.planning/design-system/` (canonical UI guide: `.planning/design-system/DESIGN_SYSTEM.md`).

## 2. Repository map and boundaries
Boundaries are enforced by `pnpm turbo boundaries` (tags: `frontend`, `shared`, `server-only`). Never import server-only packages into `apps/web`.
- `apps/web`: Next.js (App Router, Tailwind v4). Proxies `/api/auth/*` and `/api/v1/*` to `apps/api`. Renders actions from server `_perm.actions`.
- `apps/api`: Fastify + Zod. Routes in `src/routes`, commands in `src/commands`, middleware in `src/middleware`.
- `apps/realtime`: Socket.IO (Redis pub/sub); Hocuspocus is parked until Phase 6.
- `apps/worker`: BullMQ (email, FFmpeg HLS, scheduled grace-period job).
- `packages/db`: Drizzle schema, migrations, scoped repository. `packages/domain`: pure state machines and commands. `packages/authz`: `authorize`, `allowedActions`, loader, projections (server-only). `packages/auth`: Better Auth server config. `packages/auth-client`, `packages/shared`, `packages/storage`, `packages/ui`, `packages/billing`, `packages/eslint-config`.
- Tenancy: the workspace comes from the hostname (`<slug>.localhost:3000` in dev). Session cookies are host-only. Invitation links target the workspace origin.

## 3. Hard rules
- Never weaken an invariant (ARCHITECTURE §1) to make a test pass.
- Business state changes go through `@repo/domain` with `expectedRowVersion` (`updateVersioned`). Never write a status column from a route handler or component.
- All DB access goes through the workspace-scoped repository from `@repo/db`. No raw db, `sql` or drizzle imports in apps (ESLint enforces it).
- Authorization only through `@repo/authz`. Never check `role ===` in handlers or components. Every tenant route calls `authorize` before any write; `route-inventory.integration.test.ts` fails on an unguarded route, so classify new routes (public, self, platform or tenant).
- A platform admin has powers only on `/api/v1/platform/*` (D17). Inside a workspace a platform admin acts only as their member role.
- Client and guest responses use the projections (`toClientView`, `toGuestView`). Never return a staff row, storage key, uploader id, internal review state or reviewer seat to them.
- Audit and ledger writes are in the same transaction as the state change. Emails, notifications and activity go through the outbox once A8 ships; until then do not add new direct sends. Realtime invalidations are emitted after commit.
- Use text UUIDs for versions and deliverables in code, URLs and FKs. `version_number` is display-only.
- Library auth endpoints (`/api/auth/*`) are blocked unless classified as kept (see the endpoint classification test). Do not enable a new Better Auth endpoint without classifying it.
- Billing: payment amounts are always computed server-side from stored plan config; confirmation only by the signed provider webhook (`BILLING_WEBHOOK_SECRET`); payment never lifts an admin lock.
- Out of scope until Gate 1 passes: chat, docs, comparison viewer, marker export, QC, watermarks, RLS. Do not start them.
- UI: For these roles (avatar, button, card, dialog, empty state, skeleton, spinner, status badge, table, tabs, toast, tooltip) new and changed screens use `apps/web/src/components/ui/`. The older `@repo/ui` versions are legacy; migrate them as milestones touch them. Do not add a second primitive with the same role in a page. Colours, radii and spacing come from semantic tokens only; raw colour values and arbitrary Tailwind values are lint errors (escape hatch: `apps/web/src/lib/design-tokens.ts`).
- Pin library majors per ARCHITECTURE §10 and §10.1. If an installed version conflicts, stop and report.

## 4. Database safety
- Dev database only. Schema changes are migrations (`packages/db/drizzle`). **Never run `drizzle-kit push`.**
- Roles: `app_migrator` owns the schema and runs DDL; `app_runtime` has DML only and no UPDATE/DELETE on `audit_logs`, `review_decisions`, `editor_ledger_entries`. Never fall back to a superuser connection string.
- Destructive steps (`pnpm db:reset`, orphan purge, anything deleting non-seed data) need an explicit yes from the user after you show what will be affected. A migration must never delete data other than seed data.
- Never print, log or commit passwords, tokens or `.env` contents. Seed passwords come from `SEED_PASSWORD` in `.env`.

## 5. Workflow
- Work on a branch per milestone, named `phase-4.5/<milestone-id>-<slug>`, from the latest `origin/main`. `phase-4.5/setup` is retired: do not branch from it or target it.
- **Before every commit and every push run `git branch --show-current`** and confirm it is your branch. Never commit or push directly to `main`; the pre-push hook blocks it (`ALLOW_SETUP_PUSH=1` is for the user only). Merging happens only through a PR the user merges.
- Plan first: state the milestone, files, migrations and tests, then wait for approval. Exceptions: mechanical route swaps explicitly released from plan approval by the user, and fully specified small fixes; list every decision you made in the PR description.
- Commit and push per layer. Keep diffs small and reviewable.
- Run only the touched test suites plus `pnpm check-types` and `pnpm lint` before reporting. Say exactly what you did not run and why (for example, no local Postgres).
- Open one PR per milestone and stop. Do not enable auto-fix or auto-merge. Do not poll or wait on CI: report once the PR is open; the user checks `gh pr checks <number>`.
- Report: what changed, test results, behaviour visible to the web app, anything deferred, and decisions you made. Screenshots only when the milestone asks for them (ARCHITECTURE §11.4).
- Review-only tasks: do not edit, commit or push. `git fetch origin` first, review the PR's current head, and state the commit SHA you reviewed. Separate verified findings from suspicions.

## 6. Stop and ask when
- A contract in ARCHITECTURE.md is ambiguous or seems wrong.
- Existing code or table names conflict with an invariant or with §7.
- A library version conflicts with §10 or §10.1.
- You are tempted to add an endpoint, status, action or role the docs do not define.
- A change would loosen access (a new way to grant access, a new external response field, a new unauthenticated route).

## 7. Tests
- Assert exact status codes. Never accept `[403, 404]` where only one is correct, never treat any status >= 400 as success, and never assert only that the database is unchanged.
- Query-count tests must assert the count is above zero before comparing 1 row to 50 rows.
- Security changes need a test that fails without the fix. New routes need denial tests (wrong role, unassigned editor, client without a grant, read-only workspace).
- The permission matrix, tenant-fuzz and leak suites must stay green. Do not edit generated snapshots by hand: change the spec, regenerate, review the diff.
- A test that bulk-seeds rows and then calls the authz loader runs `analyzeTestDatabase()` after the seed.
- API integration tests need local Postgres and Redis. CI runs them (`Lint & Typecheck` and `Build & Test` jobs). There is no root `test:e2e` script.

## 8. Commands (from repo root)
- Node.js: use Node 22 LTS (`.nvmrc`, `engines.node: ">=22 <23"`), matching CI; Node 24.15.0 on Windows showed intermittent Vitest worker crashes (`0xC0000409`, see `.planning/investigations/windows-worker-crash.md`).
- `pnpm dev`: web (:3000), api (:4000), realtime (:4001), worker (health :4002)
- `pnpm db:roles`, `pnpm db:migrate`, `pnpm db:seed`; `pnpm db:reset` (guarded, destructive)
- `pnpm check-types`, `pnpm lint`, `pnpm test`; per package: `pnpm --filter @repo/<name> test`
- `pnpm turbo boundaries`
Report any script that differs from this list in your first summary.

## 9. Conventions
- TypeScript strict. Zod schemas are the source of API types.
- Commit messages: imperative and scoped (`authz: add reviewer eligibility check`).
- Never commit secrets, `.env` files or real customer media.
- Each agent works in its own clone and its own branch. Another agent's open branch is off limits.