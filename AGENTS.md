# AGENTS.md — Codec Studio Monorepo Guide

Guidance for AI coding agents working in this repository.

## 1. Repository & Planning Docs
Read these before making architectural or UI changes:
- `.planning/CONTEXT.md` — Product decisions, security invariants, non-goals, and scale targets.
- `.planning/ROADMAP.md` — Phased execution plan (Phases 0–7) across 3 release gates.
- `.planning/DESIGN.md` — Visual hierarchy, role-specific home layouts, spacing (`4, 8, 12, 16, 24, 32 px`), and card rules.
- `.planning/STATE.md` — Current implementation status and verification history.

## 2. Monorepo Structure & Boundaries (`turbo boundaries`)
Package boundaries are strictly enforced (`frontend` / `shared` / `server-only`). Never import server-only packages (`@repo/db`, `@repo/auth`, `@repo/storage`, `@repo/billing`) into `apps/web`:
- `apps/web` — Next.js 16 (App Router, Tailwind v4, `@repo/ui`, `@repo/auth-client`). Proxies `/api/auth/*` and `/api/v1/*` to `apps/api`.
- `apps/api` — Fastify v5 + Zod (`fastify-type-provider-zod`), Better Auth mount, REST API (`/api/v1/*`).
- `apps/worker` — BullMQ worker for email dispatch (Mailpit/SMTP) and FFmpeg HLS video transcoding (`1080p/720p/480p`, poster, VTT sprites).
- `apps/realtime` — Socket.IO (`/socket.io`, Redis Pub/Sub) and future Hocuspocus (`/yjs`).
- `packages/shared` — Shared Zod schemas, RBAC helpers, CSV formula escaping, and tenant host utilities.
- `packages/db` — Drizzle ORM schema (`packages/db/src/schema/tables.ts`), migrations (`drizzle/`), and Postgres pool.
- `packages/auth` — Better Auth server configuration (`createAuth`), host-only cookies, 2FA, invite-only enforcement.
- `packages/auth-client` — Browser-safe Better Auth client + role hint helpers.
- `packages/storage` — S3/R2/RustFS multipart upload & presigned URL client (`originals/` vs `previews/`).
- `packages/ui` — Shared dark-obsidian design tokens and UI primitives (`PriorityHeroCard`, `KpiTileCard`, `HatchedBarChart`, `DashboardListCard`, `StudioShell`).
- `packages/billing` — Billing provider abstractions.

## 3. Essential Commands
Run from repo root:
- `pnpm dev` — Start local web (`:3000`), api (`:4000`), realtime (`:4001`, Socket.IO `/socket.io` + Hocuspocus `/yjs`), worker (health `:4002`), and package watches.
- `pnpm turbo run build check-types lint test` — Full-workspace verification across all 13 packages.
- `pnpm turbo boundaries` — Verify package boundary tags (`frontend`, `shared`, `server-only`).
- `pnpm --filter @repo/db exec drizzle-kit push --force` — Push Drizzle schema changes to local Postgres.
- `pnpm --filter @repo/api test` — Run API integration tests (requires local Postgres + Redis).

## 4. Non-Negotiable Invariants
1. **Multi-Tenancy & Host-Only Cookies:**
   - Control plane runs on `localhost:3000` (prod `app.<rootDomain>`); agency workspaces run on `<slug>.localhost:3000` (prod `<slug>.<rootDomain>`).
   - `crossSubDomainCookies.enabled` is `false`: session cookies are host-only. Invitation links MUST target `<slug>.localhost:3000/accept-invite?id=...` (and `/accept-invite` redirects to the invited workspace origin before sign-up/sign-in).
   - `apps/web/src/proxy.ts` redirects signed-out visitors on protected routes to `/sign-in`.
2. **6-Role RBAC (`platform_admin`, `agency_owner`, `project_manager`, `editor`, `scriptwriter`, `client_reviewer`):**
   - Always enforce permissions on the Fastify API (never UI-only).
   - `editor` & `scriptwriter`: `403` on studio-wide workload (`myProjectsOnly=false`) and workload CSV export; cannot transition tasks into/out of `approved`/`delivered`/`archived`. Scriptwriters can upload scripts/references/cuts and delete only their own assets.
   - `client_reviewer`: isolated to `/portal` and `/portal/videos/[versionId]`; sees only `isClientVisible = true` versions and `client`-visible comments/annotations; downloads (`GET .../download`) return `403` unless `clientDownloadEnabled = true`.
   - Payouts: only `editor` can request payouts; only `agency_owner` can set rates, send tips, or approve/reject/mark paid (`platform_admin` gets no tenant payout actions).
   - Invitations: existing workspace members are rejected (`409`) on invite creation & accept; accepting an invite cancels other pending invites for that email/workspace; a workspace can never lose its last `agency_owner` (`409 LAST_OWNER_PROTECTED`).
3. **Design Rules (`.planning/DESIGN.md`):**
   - Spacing scale: `4, 8, 12, 16, 24, 32 px` only (`24px` between sections, `16px` between cards, `8px` under headings).
   - Uniform `rounded-2xl border border-border bg-[#141417]` cards with no nested borders and no charts inside `PriorityHeroCard`.
   - Brand name: `"Codec Studio"` on sign-in and platform admin; the agency's workspace name inside its workspace.
