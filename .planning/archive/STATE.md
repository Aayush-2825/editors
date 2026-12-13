# Current Execution State

**Active Phase:** Post-Phase 7 Upgrade Cycle — *Upgrades, New Building & Bug Fixing* (in progress)  
**Status:** Addressed the five reported product issues: (1) the marketing/agency-onboarding surface is no longer boilerplate (hero CTAs + a demo-request composer that formats, copies, and explicitly states that no email is sent, with the marketing landing spec test green); (2) the realtime service now actually starts in development (`apps/realtime` ran `tsc --watch` only, so the Socket.IO server never booted and chat websockets could never connect) — verified with a live websocket upgrade and the expected `UNAUTHORIZED` rejection for anonymous clients; (3) review decisions now move the linked task automatically (`Approved` / `Changes Requested`) with an audit trail; (4) the notification system is live end-to-end (DB-first `notifications`, Redis pub/sub → Socket.IO `notification:new`, per-user notification centre in the header bell, `/settings/notifications` preferences page, quiet hours, RFC-8058 unsubscribe, daily deadline digest job at 08:00 UTC); (5) billing/payments were completed for Gate 1 + Gate 3 (storage purchase flow, grace-period reminders, read-only enforcement with recovery, storage threshold alerts at 80/100/110%, and a platform-wide billing console). Verified across all 13 packages (`turbo boundaries`: 236 files / 0 issues; `build` 11/11, `check-types`, `lint` 0 errors, `test` 134/134: 41 API, 15 Auth, 40 Shared, 16 Web, 10 Worker, 6 UI, 4 Storage, 2 DB).  
**Framework Scaffolding Lock:** Phase 1 packages are implemented and verified (`next`, `react`, `tailwindcss`, `@tanstack/react-query`, `fastify`, `zod`, `drizzle-orm`, `better-auth`, `ioredis`, `bullmq`, `nodemailer`, `eslint`, `vitest`).

---

## Completed in Phase 0
- Audited and reconciled all user decisions across Turns 1–12 (including Editor Payout Ledger & Request workflow and Agency-Invited Client Portal alongside Option A Share Links) and visual inspiration in `wesite/`.
- Authored finalized planning specs in `.planning/CONTEXT.md` and `.planning/ROADMAP.md`.
- Separated browser-safe auth contracts into `@repo/auth-client` (`packages/auth-client`) and removed server-only package dependencies (`@repo/auth`, `@repo/billing`, `@repo/db`, `@repo/storage`) from `apps/web`.
- Enforced Turborepo package boundaries (`frontend`, `shared`, `server-only`) in `turbo.json` and per-package `turbo.json` configurations, plus `NEXT_PUBLIC_*` env tracking on `apps/web`.
- Added `packages/typescript-config/nextjs.json` and updated `packages/db` (`"files": ["dist", "drizzle"]`) for `pnpm deploy`.
- Hardened Docker/Compose/Caddy/CI/Backup tooling:
  - `apps/web/Dockerfile` (`NEXT_PUBLIC_REALTIME_URL`, `NEXT_PUBLIC_ROOT_DOMAIN` args/envs).
  - `apps/worker/Dockerfile` (`/tmp/transcode` created and owned by `node:node`).
  - `docker-compose.yml` & `docker-compose.prod.yml` (`noeviction` Redis policy, `web` healthcheck & memory limit, `caddy` healthy `depends_on`, pinned service `NODE_ENV=production` & container ports `3000/4000/4001/4002`, `worker` `cpus: "1.5"` & `worker_tmp:/tmp/transcode`, `postgres` healthcheck DB flag).
  - `.env.example` & `.github/workflows/docker.yml` (`ROOT_DOMAIN`, `NEXT_PUBLIC_ROOT_DOMAIN`, `BACKUP_S3_*`, web-scoped `build_args`, lowercase GHCR owner normalization).
  - `Caddyfile` (control-plane routing + valid brace-wrapped `{ on_demand_tls { ask ... } }` wildcard tenant subdomain TLS guidance, noting Caddy 2.8+ `permission http http://api:4000/internal/caddy/allow-domain` as the non-deprecated directive equivalent).
  - `scripts/backup-postgres.sh` (caller-PWD/repo-root resolution, upfront CLI checks, temp-file trap cleanup, `gzip -t` + non-empty stream verification, aligned `BACKUP_S3_*` vars) + `scripts/restore-test.sh` (caller-PWD relative dump path support, strict `.sql.gz` key filtering in S3 listing, ephemeral `postgres:16` isolated restore drill).

## Completed in Phase 1 (Implemented & Verified)
- Installed Phase 1 dependencies across all 14 workspace projects (`next@16.4.6`, `react@19`, `tailwindcss@4.3.5`, `@tanstack/react-query@5.108.4`, `lucide-react`, `fastify@5.12.8`, `fastify-type-provider-zod@7.0.0`, `zod@4.6.7`, `drizzle-orm@0.45.4`, `drizzle-kit@0.31.11`, `pg@8.23.1`, `better-auth@1.7.29`, `ioredis@6.1.0`, `bullmq@6.7.10`, `nodemailer@10.6.1`, `eslint@9.39.x`, `vitest@5.1.2`).
- Implemented `@repo/shared`, `@repo/db` (`packages/db/drizzle/0000_familiar_dragon_lord.sql` applied), `@repo/auth` (Better Auth + 2FA + Redis secondaryStorage + RBAC + invite-only), and `@repo/auth-client` (browser-safe `organizationClient()` + `twoFactorClient()`).
- Implemented Fastify v5 API (`apps/api`) with Better Auth multi-cookie handler (`getSetCookie()`), Caddy `/internal/caddy/allow-domain`, subdomain tenant/RBAC middleware, `read_only` guards, GDPR PII anonymization/export/consents, audit logs, and BullMQ email producer + consumer (`apps/worker` -> Mailpit/SMTP).
- Implemented bespoke dark-obsidian `@repo/ui` and responsive `@repo/web` (`src/proxy.ts` subdomain router, `/sign-in`, `/forgot-password`, `/reset-password`, `/verify-email`, `/accept-invite`, `/admin`, `/`, `/team`, `/settings/security`, and isolated Client Portal `/portal`).
- Verified by independent swarm verifier: `pnpm turbo run check-types` (`11/11`), `lint` (`11/11`), `test` (`18/18` tasks), `build` (`11/11`), `pnpm turbo boundaries` (`131` files, `0` issues), live Postgres/Redis/Mailpit integration, non-root production Dockerfiles (`api`, `worker`, `web`), and 18/18 Playwright E2E renders (`1440x900` desktop & `390x844` mobile).

## Completed in Phase 2 (Implemented & Static/Unit Verified)
- **Shared Contracts & RBAC (`@repo/shared`):** Added [projects.ts](file:///c:/Users/aayus/OneDrive/Desktop/Maan's/packages/shared/src/projects.ts) with `WORKFLOW_SYSTEM_CATEGORIES`, `DEFAULT_WORKFLOW_STATUSES`, `canManageProjectsAndWorkflow`, `canMutateTasks`, `canTransitionTaskCategory` (blocking `editor`/`scriptwriter` from moving into or out of `approved`/`delivered`/`archived`), and Zod schemas.
- **Database Schema & Migration (`@repo/db`):** Added `projects`, `workflow_statuses`, `tasks` (with composite scale indexes `(workspace_id, status_id, due_at)`, `(workspace_id, assignee_id, status_id)`, `(workspace_id, project_id, updated_at)`, `(workspace_id, status_id, position)`), `custom_field_definitions`, and `custom_field_values` + generated `drizzle/0001_kind_diamondback.sql`.
- **Fastify API (`@repo/api`):** Added `workflow-service.ts`, `routes/projects.ts`, `routes/workflow.ts`, and `routes/tasks.ts` (keyset cursor pagination on `/tasks`, per-column paginated `/tasks/kanban`, server-side 403 transition guards, audit logging) and updated `/api/v1/workspace/portal` to return client-scoped projects & deliverable statuses without internal editor details.
- **Control Room UI (`@repo/web`):** Added `/projects` directory, `/projects/[projectId]` Board (drag-and-drop with optimistic rollback on 403) + List (keyset pagination) + `320px` `TaskInspectorPanel`, `Projects` nav item in `AppStudioFrame`, and live scoped deliverables on `/portal`.

## Completed in Phase 3 (Implemented & Verified)
- **Shared Video & Annotation Contracts (`@repo/shared`):** Added [videos.ts](file:///c:/Users/aayus/OneDrive/Desktop/Maan's/packages/shared/src/videos.ts) with 20 GB upload cap, `normalizeExcalidrawElements` / `denormalizeExcalidrawElements` (`0..1` coordinates), timecode formatting, and Zod schemas.
- **Object Storage Client (`@repo/storage`):** Implemented S3/R2 multipart upload, presigned part/get URLs, quantized-TTL helper, `ensureBucketCors` (`ExposeHeaders: ["ETag"]`), and `originals/` vs `previews/` key separation.
- **Database Migration (`@repo/db`):** Added `video_assets`, `video_versions`, `upload_reservations`, `video_comments`, `video_annotations`, `video_approvals`, and `share_links` + applied `0002_sloppy_johnny_storm.sql`.
- **Fastify Video & Share API (`@repo/api`):** Added `routes/videos.ts` (atomic `upload_reservations` 110% quota check, multipart upload, HLS/VTT playlist rewriter, `isClientVisible` gating, comments/annotations, review approvals) and `routes/share-links.ts` (`SHA-256` tokenHash, optional passcode, signed guest review cookie).
- **Worker FFmpeg Pipeline (`@repo/worker`):** Enabled `ffmpeg` in `apps/worker/Dockerfile` and implemented `video/transcode.ts` + `video/video-worker.ts` (adaptive HLS `1080p`/`720p`/`480p`, poster frame, VTT thumbnail sprites).
- **Control Room Video Review UI (`@repo/web`):** Added `ProjectVideosPanel` (`Videos` tab on `/projects/[projectId]`), `VideoReviewPlayer` (`hls.js` + lazy `ExcalidrawOverlay` + frame-stepping + share link dialog), `/projects/[projectId]/videos/[versionId]`, and public `/share/[token]`.

## Completed in Phase 4 & Design Polish
- Enforced strict 6-role RBAC across payouts, workload/CSV exports, invitations, and client portal isolation (`/portal/videos/[versionId]`, `clientDownloadEnabled` gate).
- Applied `.planning/DESIGN.md` dark-obsidian visual hierarchy (`PriorityHeroCard`, `KpiTileCard`, `HatchedBarChart`, `DashboardListCard`, `LevelMeter`) across Editor, Agency Owner, Project Manager, Scriptwriter, Client Reviewer, and Platform Admin (`Workspaces needing attention`).
- Authored root `AGENTS.md` and `CLAUDE.md` guides for future coding agents.

## Completed in Phase 5 (Implemented & Verified)
- **Shared Contracts (`@repo/shared`):** Added `phase5.ts` (`CHANNEL_KINDS`, `NOTIFICATION_TYPES`, Zod schemas, `canAccessWorkspaceChat`, `canSendDirectMessage` DM policy).
- **Database Schema (`@repo/db`):** Added `channels`, `channel_members`, `messages`, `notifications`, and `notification_preferences`, plus `pg_trgm` and GIN `to_tsvector` FTS indexes (`messages_body_fts_idx`, `tasks_title_fts_idx`, `projects_name_fts_idx`, `video_assets_title_fts_idx`).
- **Realtime Service (`@repo/realtime`):** Implemented Socket.IO (`/socket.io`) with `@socket.io/redis-adapter`, Better Auth session/membership auth middleware (rejecting `client_reviewer`), `channel:join`, `chat:typing`, and `chat:message`.
- **Fastify API (`@repo/api`):** Added `routes/chat.ts`, `routes/notifications.ts`, and `routes/search.ts` (`/channels`, `/dms`, `/notifications`, `/notification-preferences`, `/activity`, `/search`, `/api/v1/notifications/unsubscribe/:token`) plus `phase5.integration.test.ts`.
- **Control Room UI (`@repo/web`):** Added `/chat` (Socket.IO live messaging + DM starter), `Chat` nav rail item (internal roles only), and top-bar `Search workspace` dialog.

## Completed in Phase 6 (Implemented & Verified)
- **Multi-Tenant Login Handoff & Control-Plane UX:** Added Redis-backed single-use `POST /api/v1/auth/handoff` and `GET /api/v1/auth/handoff/consume` (`apps/api/src/routes/me.ts`), auto-handoff on sign-in for single-workspace non-admin users (`sign-in-form.tsx`), handoff on workspace switcher/cards (`AppStudioFrame`, `WorkspaceHomeClient`), and hid `"Admin"` from non-platform-admins.
- **Discord-Like Chat & RBAC:** Added `message_reactions`, `channels.description`, `messages.attachments`, `isPinned`, `editedAt`, presence tracking (`presence:update`), `@mention` notifications, thread drawer, emoji reactions, and owner/PM channel/pin/moderation RBAC.
- **Collaborative Scripting & Idea Conversion:** Added `scripts`, `script_versions`, `script_comments`, `script_approvals`, and `outbox_events` (`packages/db`), `Hocuspocus` `/yjs` server (`apps/realtime`), `/api/v1/workspace/scripts` + `convert-to-project` (`apps/api/src/routes/scripts.ts`), and `/scripts` + `/scripts/[scriptId]` UI (`apps/web`). Confirmed zero GPL-3.0 `@blocknote/xl-*` dependencies.

## Completed in Phase 7 & Reference UI Adaptation (Launch Ready)
- **Shared Contracts & Billing (`@repo/shared`, `@repo/billing`):** Added `phase7.ts` (`BYTES_PER_GB_DECIMAL`, `computeStorageQuotaState`, `isDerivedPreviewKey`, Zod schemas, and RBAC helpers `canManageBilling`, `canManageLibrary`, `canAuthorGuides`, `canClaimProject`) and `BillingProvider` adapters (`StripeBillingAdapter`, `RazorpayBillingAdapter`, `ManualBillingAdapter`, `verifyHmacSha256`).
- **Database & Metering (`@repo/db`, `@repo/worker`):** Added `storage_usage_snapshots`, `billing_webhook_events`, `workspace_invoices`, `workspace_resources`, `studio_guides`, and `guide_reads`, plus `computeWorkspaceStorageUsage` (excluding `previews/`) and `enforceOverdueGracePeriods` (7-day overdue → `read_only`).
- **Fastify API (`@repo/api`):** Added `routes/billing.ts` (`/api/v1/workspace/billing`, `/billing/invoices`, `/billing/run-grace-check`, `/api/v1/webhooks/billing/:provider`), `routes/library.ts`, `routes/guides.ts`, and `POST /api/v1/workspace/projects/:projectId/claim`, with `phase7.integration.test.ts`.
- **Reference-Inspired Studio UI (`@repo/web`):** Added `/review` (Review Queue), `/library` (Resource & Editing Kit Library), `/guides` (Studio Guides & SOPs), `/billing` (Storage Quota & Invoices), `"Available to claim"` section on `/projects`, and the slide-over Quick Studio Chat drawer in `AppStudioFrame`.
- **Pilot & Production Launch Runbook:** Authored `docs/LAUNCH_RUNBOOK.md`.

## Completed in the Post-Phase-7 Upgrade Cycle
- **Realtime availability (bug fix):** `apps/realtime/package.json` now runs `scripts/dev-node-service.mjs` (with a new `apps/realtime/tsconfig.build.json`), so the Socket.IO + Hocuspocus server boots in development and after edits. Before this, `pnpm dev` only type-checked the package and the chat websocket could never connect.
- **Notification pipeline (`@repo/api`, `@repo/worker`, `@repo/realtime`, `@repo/web`):**
  - `apps/api/src/services/notifications.ts` — DB-first `notify()` / `notifyMany()` with Redis idempotency (`SET NX` dedupe key), realtime publish, preference-aware email decisions (approvals / mentions / digest / always) and quiet-hour suppression.
  - `packages/shared/src/phase5.ts` — `NOTIFICATIONS_CHANNEL`, `notificationServerEventSchema`, new notification types, `EMAILABLE_NOTIFICATION_TYPES`, `canConnectToWorkspaceRealtime()` (client reviewers may connect for notifications but never join chat channels).
  - `apps/realtime/src/index.ts` — subscribes to the notification channel and emits `notification:new` to `ws:{workspaceId}:user:{userId}` rooms.
  - `apps/worker` — new `notification_email` job type, email template, validation, and a daily deadline digest (`apps/worker/src/digest/`) scheduled at 08:00 UTC with quiet-hour handling.
  - `apps/web` — `NotificationProvider`, a live header bell with unread badge, mark-read / mark-all-read, notification settings page (`/settings/notifications`).
  - Events that now notify: chat DMs, @mentions, task assignments, video comments, video approvals / change requests.
- **Billing & payments (Gate 1 + Gate 3 completion):**
  - `POST /api/v1/workspace/billing/storage` (storage purchase; capacity is granted only by the confirmed payment webhook `subscription.storage_purchased`).
  - Grace-period reminders with days remaining, read-only transition notice, payment-failed and payment-recovered notifications, and access restoration on `invoice.paid`.
  - Storage threshold alerts at 80% / 100% / 110% (once per threshold per day).
  - `GET /api/v1/platform/billing` billing console (per-agency storage, quota, amount due, invoice counts) rendered in the platform admin console.
  - `apps/web/src/app/billing/page.tsx` — read-only banner, payment status check, and storage purchase control.
- **Video review flow (PRD module 4):** approving or requesting changes now updates the linked task status (`Approved` / `Changes Requested`) with an audit entry; editors and scriptwriters cannot drive restricted transitions, while a client reviewer decision moves the task as the authoritative business decision.
- **Marketing & agency onboarding:** hero and client-section `Request a demo` CTAs, a demo-request composer (name, work email, agency, buying route) that produces a copyable request and states that no email is sent, and a passing `marketing-landing` spec test.

## Immediate Next Step
1. Continue the upgrade cycle against the remaining PRD gaps (ordered list below).

## Remaining PRD Gaps (priority order)
1. **Chat depth** — chat-to-task conversion, saved messages, decision log, unanswered-question tracking, and the client/team channel split from the communication spec.
2. **Asset management** — the project `Files` tab (per-client/per-project folders, metadata, asset ownership) and the workload-driven project assignment flow.
3. **Upload resilience** — persist multipart reservations and uploaded part ETags so an interrupted upload resumes after a refresh, plus side-by-side version comparison.
4. **Billing commercial decisions** — published prices, plan tiers, and the 80/100/110% overage band still need product-owner answers (the PRD deliberately leaves them open).
5. **Migration hygiene** — `notifications.dedupe_key` / `actor_id` columns were intentionally *not* added (schema changes need explicit authorization); idempotency currently uses Redis keys instead.

## Blockers
- None (`minio/minio:latest` pull denied on Docker Hub in Compose; MinIO is not used until Phase 3).
