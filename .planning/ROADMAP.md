# Execution Roadmap & Release Gates

This roadmap sequences **Phase 0 through Phase 7** across the **3 locked release gates**. Each phase has strict scope boundaries, architectural invariants, and automated verification criteria.

---

## Release Gate Overview
- **Gate 1 — Early Pilot Release** *(end of Phase 4)*: Features #1–#4 live (Subdomain Auth/RBAC + Invited Client Portal, Projects/Tasks, 20 GB Video Review + FFmpeg HLS + Excalidraw + Share Links, Workload + Puck Dashboards + Editor Payout Requests + CSV) with manual pilot setup/invoice tracking.
- **Gate 2 — Expanded Pilot Release** *(end of Phase 6)*: Features #5–#6 live (Realtime Chat + Hybrid Notifications/Activity Feed + Postgres FTS + Collaborative BlockNote/Yjs Scripting + Transactional Idea->Project Conversion).
- **Gate 3 — Production Launch** *(end of Phase 7)*: Feature #7 + Hardening live (Automated Daily-Avg Storage/Bandwidth Metering, 80/100/110% Enforcement, Stripe + Razorpay Webhooks, 7-Day Grace -> `read_only`, Load/Security/Restore Verification).

---

## Phase 0: Monorepo Boundaries, Infrastructure & Planning *(Active — Finishing Now)*
- **Scope:** Lock `turbo boundaries` (`frontend` / `shared` / `server-only`), split `@repo/auth-client` from `@repo/auth`, align Docker/Compose/Caddy/CI/Backup-Restore scripts, and finalize `.planning/` specs.
- **Deliverables:**
  - `packages/auth-client` + updated `apps/web` dependencies.
  - `turbo.json` boundaries + all 13 workspace `turbo.json` tag files.
  - `packages/typescript-config/nextjs.json` + `packages/db/package.json` (`files: ["dist", "drizzle"]`).
  - Hardened `docker-compose.yml`, `docker-compose.prod.yml`, `apps/web/Dockerfile`, `apps/worker/Dockerfile`, `.env.example`, `Caddyfile`, `.github/workflows/docker.yml`, `scripts/backup-postgres.sh`, `scripts/restore-test.sh`.
- **Verification:** `pnpm turbo run check-types`, `pnpm turbo run build`, `pnpm turbo boundaries`, `docker compose config -q`, `docker compose -f docker-compose.prod.yml config -q`, prod Docker builds (`api`, `realtime`, `worker`) non-root `whoami`, Caddyfile validation via `caddy:2`.

---

## Phase 1: Core Platform, Multi-Tenant Auth, RBAC & Subdomains *(Feature #1)*
- **Scope:** Scaffold Next.js (`apps/web`), Fastify (`apps/api`), Drizzle (`@repo/db`), Better Auth (`@repo/auth` + `@repo/auth-client`), and tenant middleware.
- **Deliverables:**
  - Drizzle schema + initial migrations: `users` (`isPlatformAdmin`), `workspaces` (`slug`, `status`, `planConfig`, `setupFeeStatus`, `payoutsEnabled`), `workspace_members` (5 tenant roles + optional `clientId`), `client_project_access`, `invitations` (including invite-only `client_reviewer` onboarding), `sessions`, `audit_logs`, `consent_records`.
  - Better Auth integration with optional/enforced 2FA, invite-only join flow, `crossSubDomainCookies` on `.ROOT_DOMAIN`, dynamic `trustedOrigins`.
  - `[slug].ROOT_DOMAIN` tenant resolution in Next.js + Fastify + Caddy `allow-domain` internal verification endpoint, scoped `/portal` shell for signed-in `client_reviewer` accounts, plus `/api/health` on `apps/web` bypassing tenant host redirects (switching `apps/web/tsconfig.json` to `@repo/typescript-config/nextjs.json` and updating `apps/web/Dockerfile` + `docker-compose.prod.yml` `web` healthchecks to `/api/health`).
  - GDPR/DPDP compliance endpoints: user PII anonymization on deletion, workspace export job, immutable audit trails.
  - Dark-obsidian studio UI shell (`apps/web` + `@repo/ui` design tokens aligned with `wesite/`).
  - Wire `lint` (ESLint 9 via `@repo/eslint-config`) and `test` (Vitest) scripts across workspace packages (`apps/*`, `packages/*`) so `pnpm turbo run lint` and `pnpm turbo run test` execute alongside `check-types` and `build`.
- **Verification:** Tenant isolation tests (cross-tenant ID access denied), 6-role RBAC matrix tests, cookie/origin tests across subdomains, 2FA + invite-only integration tests, plus workspace `lint` and `test` gates passing.

---

## Phase 2: Projects, Flat Tasks & Server-Enforced Workflows *(Feature #2)*
- **Scope:** Client organizations, Projects, flat Tasks, custom workflow statuses mapped to system categories, custom field schema, List + Kanban views.
- **Deliverables:**
  - Drizzle tables: `clients`, `projects`, `workflow_statuses` (with immutable `systemCategory`), `tasks` (`assigneeId`, `dueAt`, `statusId`, `position`), `custom_field_definitions`, `custom_field_values`.
  - Fastify domain services enforcing `editor` (and `scriptwriter`) cannot transition into OR out of `approved` / `delivered` / `archived` categories (`client_reviewer` acts only via video/script review endpoints); `platform_admin`/`agency_owner`/`project_manager` visibility & assignment rules; Client Portal read endpoints exposing live project & deliverable status updates strictly for that client's projects (masking internal-only editor details/rates).
  - List view (keyset pagination) + Kanban board (per-column paginated columns + drag/drop with optimistic rollback on server 403) + inline filters.
- **Verification:** API RBAC transition guard tests (`editor` -> `approved`/`delivered` returns `403`), `< 2s` query/render benchmark seeded with 100 editors and 10,000 tasks.

---

## Phase 3: Video Upload, Self-Hosted FFmpeg HLS, Excalidraw & Share Links *(Feature #3)*
- **Scope:** Direct 20 GB multipart upload to R2/MinIO, BullMQ FFmpeg transcoding worker, frame-accurate player, lazy Excalidraw annotations, accountless client share links.
- **Deliverables:**
  - `@repo/storage` S3/R2 multipart presign (bucket CORS with `ExposeHeaders: ["ETag"]`) + atomic `upload_reservations` quota check (against billed `originals + stacked versions + chat/asset files + Trash`, excluding platform-generated HLS preview assets/segments, poster frames, and VTT thumbnail sprites) + complete + abort + 24h incomplete multipart cleanup.
  - `apps/worker` FFmpeg/ffprobe pipeline producing multi-bitrate HLS (`1080p/720p/480p`), VTT scrubbing sprites, poster frames, and metadata (`durationMs`, `fps`, `width`, `height`), with `ffmpeg` installed in `apps/worker/Dockerfile` (HLS preview assets/segments, poster frames, and VTT thumbnail sprites excluded from billed customer storage).
  - `apps/api` signed master + variant `.m3u8` / VTT playlist rewriter (direct quantized-TTL R2 presigned segment URLs, zero VPS media proxying).
  - Frame-accurate `hls.js` player + lazy-loaded Excalidraw overlay (`next/dynamic`, normalized `0..1` coordinates) + threaded timestamped comments (`visibility: 'internal' | 'client'`) + version switcher (`v1..vN`) + `isClientVisible` gating for signed-in Client Portal direct video previews.
  - Option A Accountless Share Links (`SHA-256` token hashes, single-video & folder share views, optional passcode/expiry/download toggle, guest `name + email` entry + signed guest review cookie, optional opt-in reply notifications with RFC 8058 unsubscribe) alongside Option B Client Portal direct previews.
- **Verification:** Multipart upload + quota reservation tests, real FFmpeg HLS playback test (`< 3s` TTFF check), Excalidraw annotation save/render round-trip across aspect ratios, guest share-link & Client Portal isolation/visibility security tests.

---

## Phase 4: Workload, Editor Home, Puck Dashboards, Editor Payouts & CSV Export *(Feature #4)* -> **GATE 1: EARLY PILOT**
- **Scope:** Agency workload aggregation, 48-business-hour inactivity detection, Editor Home KPIs, `@puckeditor/core` customizable dashboards, lightweight Editor Payout Ledger & Request workflow, sanitized CSV exports.
- **Deliverables:**
  - Workload API + `"My Projects Only"` toggle: active count, `overdue`, `dueSoon`, `inReview`, `deliveredThisWeek`, and `48 business hours` inactivity flag (timezone/workday aware).
  - `@repo/ui` modular Widget Registry + `@puckeditor/core` config editor with Zod-validated per-role defaults & user overrides (including `editor-payouts` widget).
  - Editor Home widgets (`wesite/` style KPIs, upload cadence heatmap, clips needing revision, `Your payouts` balance & request shortcut).
  - Editor Payout Ledger & Request workflow (`editor_compensation_profiles`, `editor_ledger_entries` with idempotent single-credit accrual on task approval, `payout_requests` with transactional `SELECT ... FOR UPDATE` balance locking, and `agency_owner` approve/reject/mark-paid settlement with external reference & audit logs).
  - CSV export endpoints (Workload Summary + Filtered Task List) with formula-injection escaping (`=`, `+`, `-`, `@`, `\t`, `\r`).
- **Gate 1 Exit Criteria:** All Phase 1–4 tests passing (including idempotent payout accrual, concurrent payout request lock, and client portal isolation tests); manual pilot onboarding (`SetupFeeStatus`) ready; staging restore test via `scripts/restore-test.sh` passing; **Early Pilot Launch approved**.

---

## Phase 5: Realtime Chat, Hybrid Notifications, Activity Feed & Postgres FTS *(Feature #5)*
- **Scope:** Socket.IO (`/socket.io` + Redis Pub/Sub), channels/DMs/threads, DM visibility policies, DB-first hybrid notifications + BullMQ email digests, Activity Feed, Postgres FTS.
- **Deliverables:**
  - `apps/realtime` Socket.IO auth middleware + Redis adapter + project-scoped rooms + presence + typing.
  - DM policy engine enforcing project visibility + role exceptions (`editor`/`scriptwriter` cold-DM blocks).
  - `notifications` + `notification_preferences` + BullMQ delayed jobs (immediate approvals/changes, 5–10 min read-suppressed grace for `@mentions`/DMs/video comments, daily deadline digest, quiet hours, RFC 8058 1-click unsubscribe).
  - Postgres `tsvector` + GIN + `pg_trgm` unified search endpoint across projects, tasks, messages, scripts, and assets.
- **Verification:** Multi-instance Socket.IO Redis Pub/Sub test, DM policy boundary tests, read-suppression cancellation timing tests, FTS relevance/tenant-isolation tests.

---

## Phase 6: Collaborative Scripting (BlockNote + Yjs + Hocuspocus) & Idea Conversion *(Feature #6)* -> **GATE 2: EXPANDED PILOT**
- **Scope:** BlockNote (MPL-2.0 only) collaborative editor on Hocuspocus `/yjs`, custom script/media blocks, two-layer version history, 3-tier visibility, transactional Idea -> Project conversion.
- **Deliverables:**
  - Hocuspocus server mounted on `apps/realtime` `/yjs` via explicit HTTP `upgrade` dispatcher, authenticating session, `read_only` billing mode, and 3-tier visibility (`workspace`/`project`/`restricted`) in `onAuthenticate`.
  - BlockNote MPL-2.0 custom Yjs schemas strictly limited to the 4 blocks (`VideoEmbedBlock`, `ScriptSectionBlock`, `TaskReferenceBlock`, `AssetBlock`) + relational Postgres `script_comments` rows anchored to `blockId` and `script_approvals` (no comment blocks in Yjs, and no `@blocknote/xl-*` GPL-3.0 packages).
  - Two-layer history: Yjs binary state/checkpoints + immutable 5-min/manual/approval `script_versions`, with version restore dispatched through live `apps/realtime` Y.Doc.
  - Transactional 1-click Idea -> Project conversion (`idempotencyKey` + `outbox_events`) + PM-controlled task creation from script sections.
- **Gate 2 Exit Criteria:** Dependency license audit confirms zero GPL-3.0 `@blocknote/xl-*`; concurrent Yjs sync + crash/recovery tests pass; Hocuspocus visibility boundary test passes; **Expanded Pilot Release approved**.

---

## Phase 7: Storage Metering, Automated Billing, Grace Period & Hardening *(Feature #7)* -> **GATE 3: PRODUCTION LAUNCH**
- **Scope:** Daily storage & bandwidth metering, 80/100/110% quota enforcement, provider-independent `BillingProvider` (Stripe + Razorpay + Manual), 7-day grace -> `read_only`, production hardening.
- **Deliverables:**
  - Worker daily metering cron computing billed R2 usage (`originals + stacked versions + chat/asset files + Trash` soft-deleted until purged, **excluding** platform-generated HLS preview assets/segments, poster frames, and VTT thumbnail sprites under derived preview prefixes, using `1 GB = 10^9 bytes`), monthly daily-average overage, and egress bandwidth tracking.
  - Threshold alerts at 80% / 100%, 10% burst allowance (550 GB), and >110% upload block unless paid overage enabled.
  - `@repo/billing` `BillingProvider` interface + Stripe adapter + Razorpay adapter + idempotent `billing_webhook_events` ledger.
  - 7-calendar-day overdue grace job -> `read_only` enforcement across `apps/api` and `apps/realtime` (preserving read/playback & share links).
  - Load test (`100` editors / `10k` tasks, concurrent HLS playback, Socket.IO/Hocuspocus stress), full backup/restore drill, and security audit.
- **Gate 3 Exit Criteria:** End-to-end Stripe/Razorpay webhook replay & grace-transition tests pass; load/latency targets verified; `scripts/restore-test.sh` passes on production-like snapshot; **Production Launch approved**.
