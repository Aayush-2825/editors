> **Overrides (`ARCHITECTURE.md` §0):** `ARCHITECTURE.md` takes precedence over this file for product behaviour; this file takes precedence for infrastructure.

| CONTEXT.md says | Now |
|---|---|
| Notifications/Activity ship with Chat in Phase 5 | Inbox + notifications ship in **4.5B**; Chat stays in Phase 5 |
| Video assets carry versions `v1..vN` | Canonical model is **Deliverable → Version** with immutable UUIDs (§3) |
| `video_annotations` linked to `video_comment_id + video_version_id` | Unchanged, but versions are identified by UUID, never by number |
| Share links with `canApprove` | Link permissions are a **ceiling**; approval also requires reviewer assignment (§5.6) |
| Excalidraw overlay for annotations | Unchanged |


# Project Context & Finalized Architectural Decisions

**Product:** Multi-Tenant SaaS Agency Workspace for Video Editing Teams  
**Status:** Planning & Infrastructure Hardened — Ready for Phase 1 Execution on User Confirmation  
**Visual / UX Inspiration Reference:** [`wesite/`](../wesite) screenshots (dark-obsidian studio theme `#0A0A0C` / `#121216`, warm gold/amber highlights, compact left icon rail, top breadcrumb header, Editor Home KPIs + upload cadence heatmap + clips needing revision, Work/Projects batch cards, status-grouped asset review grid with `v1..v7` version badges, library/editing-kit tree, Guides/SOP reader, slide-over chat drawer).

---

## 1. Locked Technology Stack & Infrastructure

### 1.1 Monorepo & Package Boundaries
- **Tooling:** Turborepo (`turbo@2.11.13`) + `pnpm@10.30.3` + TypeScript (`^5.8.0`).
- **Strict `turbo boundaries` Enforcement** (`turbo.json` + per-package `turbo.json`):
  - `frontend` (`apps/web`, `packages/ui`, `packages/auth-client`): **DENIED** from depending (directly or transitively) on `server-only`.
  - `shared` (`packages/shared`, `packages/typescript-config`, `packages/eslint-config`): **DENIED** from depending on `frontend` or `server-only`.
  - `server-only` (`packages/db`, `packages/auth`, `packages/storage`, `packages/billing`, `packages/domain`, `packages/authz`, `packages/events`, `apps/api`, `apps/realtime`, `apps/worker`): **DENIED** from depending on `frontend`; **DENIED** as dependents of `frontend` or `shared`.
- **Consequence / Invariant:** `apps/web` never imports `@repo/db`, `@repo/auth`, `@repo/storage`, or `@repo/billing` and never holds DB connections, R2 secrets, or Stripe/Razorpay keys. All mutations and authenticated queries go through `apps/api` (or `apps/realtime`).

### 1.2 Runtime Services (Separate Containers from Day 1)
- **`apps/web` (`@repo/web`)**: Next.js App Router with `output: "standalone"` (`mem_limit: 512m` in prod).
- **`apps/api` (`@repo/api`)**: Node.js + **Fastify** REST/JSON API (`mem_limit: 1g` in prod), exposing `/health` and all workspace/auth/billing/task/upload/search endpoints.
- **`apps/realtime` (`@repo/realtime`)**: Node.js server (`mem_limit: 512m` in prod) hosting:
  - **Socket.IO** on `/socket.io` backed by `@socket.io/redis-adapter` (chat, presence, typing, live notifications, task/review live updates).
  - **Hocuspocus** WebSocket sync on `/yjs` (collaborative BlockNote/Yjs scripting).
  - *Invariant (Upgrade Multiplexer):* Single HTTP server explicitly dispatches `upgrade` requests by URL pathname (`/socket.io` -> Socket.IO/Engine.IO; `/yjs` -> Hocuspocus; all others destroyed) so neither WebSocket engine corrupts or hijacks the other's frames.
- **`apps/worker` (`@repo/worker`)**: BullMQ background worker + `:4002/health` server (`cpus: "1.5"`, `mem_limit: 2g`, dedicated `worker_tmp:/tmp/transcode` volume owned by `node:node`), running:
  - Self-hosted **FFmpeg/ffprobe** HLS preview transcoding & sprite generation.
  - Daily storage & bandwidth metering + 80%/100%/110% threshold alerts.
  - Hybrid email notifications, 5–10 min delayed read-suppressed batches, and daily deadline digests.
  - Billing grace-period transitions (`read_only`) and incomplete multipart upload cleanup.

### 1.3 Environments, Networking & Backups
- **Docker Dev (`docker-compose.yml`)**: `postgres:16-alpine`, `redis:7-alpine` (`--appendonly yes --maxmemory-policy noeviction`), `minio` + `minio-init`, `mailpit`.
- **Docker Prod (`docker-compose.prod.yml`)**: `caddy:2` (depends on `service_healthy` for `web`, `api`, `realtime`), `web`, `api`, `realtime`, `worker`, `postgres:16`, `redis:7` (`--appendonly yes --maxmemory 384mb --maxmemory-policy noeviction`, `mem_limit: 512m`), Cloudflare R2.
- **Multi-Tenant Subdomains & Cookie Auth**:
  - Domains: `APP_DOMAIN` (`app.yourdomain.com`), `API_DOMAIN` (`api.yourdomain.com`), `REALTIME_DOMAIN` (`ws.yourdomain.com`), tenant workspaces at `[slug].ROOT_DOMAIN`.
  - Better Auth configures `crossSubDomainCookies` on `.ROOT_DOMAIN` (`HttpOnly`, `SameSite=Lax`, `Secure` in prod) and dynamic `trustedOrigins` validated against active workspace slugs in DB/Redis. *(Dev note: Chrome/Edge handle `*.localhost` cookies across `acme.localhost:3000` -> `localhost:4000`, while Safari requires `api.localhost` or `/api` Next.js rewrite / `lvh.me` during local testing.)*
  - Caddy wildcard TLS (`*.ROOT_DOMAIN`) uses either Cloudflare DNS-01/Origin CA or stock `caddy:2` `on_demand_tls` inside a global `{ on_demand_tls { ask http://api:4000/internal/caddy/allow-domain } }` block (Caddy 2.8+ recommends `permission http http://api:4000/internal/caddy/allow-domain` as the non-deprecated directive equivalent).
  - `docker-compose.prod.yml` pins `NODE_ENV=production` and container-specific ports (`3000` web, `4000` api, `4001` realtime, `4002` worker) inside each service's `environment:` block so `.env.production` never collides across services.
- **PostgreSQL Backups & Restore Drills**:
  - Nightly VPS cron runs `scripts/backup-postgres.sh` (resolves `REPO_ROOT`, dumps via `pg_dump --no-owner --no-acl`, verifies `gzip -t` and non-empty SQL stream, uploads to isolated `BACKUP_S3_BUCKET` with dedicated least-privilege R2 credentials).
  - Weekly/release-gate restore test runs `scripts/restore-test.sh` against an isolated ephemeral `postgres:16` container (`ON_ERROR_STOP=1`, matching prod glibc collation).

---

## 2. Revisited & Finalized Feature Decisions (Features #1–#7)

### Feature #1: Auth, Multi-Tenant RBAC, Share Links & Compliance
- **ORM & Auth:** PostgreSQL 16 + **Drizzle ORM** (`@repo/db`, migrations bundled via `"files": ["dist", "drizzle"]`); **Better Auth** (`@repo/auth` server, `@repo/auth-client` browser).
- **6 Roles (`WORKSPACE_ROLES`):** `platform_admin`, `agency_owner`, `project_manager`, `editor`, `scriptwriter`, `client_reviewer`.
  - *Revisited Fix:* `platform_admin` is a **global SaaS operator flag** (`users.is_platform_admin`, audited globally) rather than a regular workspace-member role; the remaining 5 roles live in `workspace_members` scoped strictly to `(workspace_id, user_id)`.
- **Security & Onboarding:** Optional/enforced 2FA (TOTP + backup codes); **invite-only** workspace membership; workspace creation provisioned/unlocked by `platform_admin` + setup fee tracking.
- **Client Access — Dual Mode (Option A Share Links + Option B Invited Client Portal):**
  - **Option A (Accountless Share Links):** High-entropy random share tokens stored as **SHA-256 hashes** (never plaintext), optional expiry/passcode/download toggle, revocable anytime. Accountless reviewers enter **`name + email`** on guest review entry (matching PRD Flow D) and receive a short-lived signed guest review cookie scoped strictly to that share token's project/asset scope; optional email *reply notifications* (+ opt-in checkbox & RFC 8058 1-click unsubscribe) follow Confirmable #6.
  - **Option B (Agency-Invited Client Portal Accounts):** Agency Owners or PMs can invite end-client contacts (`client_reviewer` role, **free seat** per PRD, bound strictly to `clientId` + optional `client_project_access` allowlist; zero public self-serve signup). Signed-in clients access a dedicated `/portal` view on `[slug].ROOT_DOMAIN` showing live **project/deliverable status updates**, deadlines, and **all client-visible video previews** (`isClientVisible = true`) for direct watching, timestamped commenting, Excalidraw annotations, and `Approve` / `Request changes`. Internal editor names/emails, workloads, payout rates, internal chat, raw ideas/unshared scripts, internal rough cuts (`isClientVisible = false`), internal-only comments (`visibility = 'internal'`), and agency storage/billing remain **strictly hidden** from `client_reviewer`.
- **Compliance (International Clients — GDPR + India DPDP):**
  - Account deletion anonymizes PII (`Deleted User`, strips email/phone/avatar) while preserving project/task/comment integrity.
  - Self-serve/admin workspace JSON + media manifest export.
  - Short-TTL signed URLs (`<= 15 min`), consent tracking, and immutable `audit_logs` (auth, RBAC changes, share-link creation/revocation, billing transitions, deletions).

### Feature #2: Projects, Flat Tasks, Custom Statuses & Strict Transitions
- **Visibility & Structure:** PMs & Agency Owners see all workspace clients and projects; tasks are strictly **flat** (no nested subtask trees) with **1 primary assignee** (`assigneeId`).
- **Deadlines Only — NO Time Tracking:** Deadlines exist solely on Projects (`dueAt`), Tasks (`dueAt`), and optional Video Deliverables (`dueAt`). No timers, timesheets, or hourly tracking.
- **System Status Categories + Custom Fields:**
  - Agencies can customize status labels, colors, and column ordering in `workflow_statuses` (and schema supports `custom_fields` + `custom_field_values` from Day 1; admin builder UI ships post-core).
  - *Revisited Fix:* Every custom status maps to one immutable **system category** (`backlog`, `in_progress`, `in_review`, `changes_requested`, `approved`, `delivered`, `archived`).
  - **Server-Side Transition Guard:** `apps/api` blocks `editor` (and `scriptwriter`) from moving tasks **into or out of** `approved`, `delivered`, or `archived` categories (tested at API layer, not just UI), and `client_reviewer` cannot mutate Kanban task states directly (only video/script review actions).
- **Scale Target (`< 2s` at 100 editors / 10,000 tasks):**
  - List view uses cursor/keyset pagination; Kanban uses per-column paginated queries (`LIMIT 50` + Load More) backed by composite indexes `(workspace_id, status_id, due_at)`, `(workspace_id, assignee_id, status_id)`, and `(workspace_id, project_id, updated_at)`.

### Feature #3: Video Review, Self-Hosted FFmpeg HLS & Excalidraw Annotations
- **Direct 20 GB Resumable Uploads:** Browser uploads directly to R2/MinIO using **S3 Multipart Presigned URLs** (0 media bytes pass through `apps/api` or `apps/web`). Bucket CORS explicitly allows `GET, HEAD, PUT, POST, DELETE` (Uppy 6 `signRequest` performs CreateMultipartUpload, Complete and Abort from the browser) and the `Content-Type` header from `APP_DOMAIN` / `*.ROOT_DOMAIN` and includes **`ExposeHeaders: ["ETag"]`** (required for browser `CompleteMultipartUpload`). Initiate creates an atomic `upload_reservations` row inside a quota-check transaction (metering `originals + stacked versions + chat/asset files + Trash` soft-deleted until purged, using `1 GB = 1,000,000,000` bytes) so concurrent 20 GB uploads cannot exceed the 110% hard cap; `CompleteMultipartUpload` reconciles actual object bytes; R2 24h `AbortIncompleteMultipartUpload` lifecycle rule + BullMQ cleanup prevents orphaned upload bills. Default 20 GB per-file cap (configurable per workspace later).
- **FFmpeg HLS Adaptive Previews (`< 3s` TTFF) + Originals:**
  - `apps/worker` transcodes adaptive HLS ladder (up to `1080p` / `720p` / `480p`, keyframe-aligned 4s segments, `+faststart`), generates VTT scrubbing thumbnail sprites and poster frame, and keeps untouched original file for signed download. Platform-generated HLS preview assets (segments/playlists), poster frames, and VTT thumbnail sprites are **excluded** from billed customer storage.
  - **Object key layout:** originals are stored at `workspaces/{workspaceId}/uploads/{sessionId}/original`. The server fixes the key; it never contains a version number or the client's file name, and each version stores its `original_key`. Derived HLS playlists/segments, poster frames and VTT sprites live under `workspaces/{workspaceId}/derived/{versionId}/{pipelineVersion}/`.
  - *Revisited Fix (Zero VPS Egress + Private Bucket Security):* `apps/api` serves dynamically rewritten **master** `.m3u8` playlists (pointing to authenticated variant routes) and **variant** `.m3u8` / VTT files containing quantized-expiry short-lived presigned R2 segment/init (`EXT-X-MAP`) URLs (cached in Redis within URL TTL), so `hls.js` streams directly from Cloudflare R2 CDN without exposing public buckets or routing video bytes through the VPS!
- **Excalidraw Frame-Accurate Overlay:** Lazy-loaded (`next/dynamic`, `ssr: false`) over paused video at exact `timestampMs` + `frameNumber`. Scene elements stored as **normalized `0..1` coordinates** relative to video aspect ratio in `video_annotations` linked to `video_comment_id` + `video_version_id`.
- **Single-Video & Folder Share Links + Client Portal Feed:** Supports versioned assets (`v1..vN`) and folder views with per-link permissions (`canComment`, `canApprove`, `canDownload`). Video assets/versions include `isClientVisible` (default controlled by workflow/PM) and comments support `visibility: 'internal' | 'client'` so both Option A share links and Option B signed-in Client Portal users never see internal-only rough cuts or internal team notes.

### Feature #4: Workload, Editor Home, Puck Dashboards & CSV Export
- **PM Default + Toggle:** Agency-wide editor workload across all projects by default + `"My Projects Only"` toggle.
- **Workload Metrics:** Active task count (non-terminal categories) alongside separate indicators for `overdue`, `dueSoon` (default 48h window), `inReview`, and `deliveredThisWeek`.
- **Inactivity Alert:** Default **48 business hours** since editor's last meaningful task transition, upload, or feedback action, computed by a shared pure timezone/workday-aware `businessHoursBetween` utility in `@repo/shared` (respecting configurable workspace business days/timezone).
- **Puck (`@puckeditor/core`, MIT) Widget Dashboards:** Config-driven widget registry in `@repo/ui` (including Editor Home KPIs, Upload Cadence heatmap, Clips needing revision, Workload table, Overdue alerts, Storage meter) with per-role workspace defaults + validated Puck JSON layouts stored in DB. Every widget's backing API route enforces caller RBAC and project scope server-side (layout customization never grants unauthorized data access).
- **CSV Export:** Exports both Workload Summary and Filtered Task List with **CSV formula-injection escaping** (`=`, `+`, `-`, `@`, `\t`, `\r` prefixed with `'`).
- **Editor Payout Ledger & Request Workflow (`payoutsEnabled` per workspace):**
  - Workspace-configurable editor compensation profiles (`rate_mode`: `per_deliverable` (replaces `per_approved_clip`), `per_task`, `fixed_project`; plus manual adjustment entries, plus optional per-project/task overrides; all amounts stored in integer minor units `amountCents` + ISO `currency`, never floats).
  - **Idempotent Immutable Ledger (`editor_ledger_entries`):** Earnings accrue inside the triggering transaction, by mode: `per_deliverable` — when a Review Request flagged `is_final = true` completes approved, one earning per deliverable paid to `deliverables.payable_editor_id`; `per_task` — one earning per `(task, editor)` when the system moves the task to `approved`; `fixed_project` — no automatic accrual (the owner records entries manually). Each mode has its own partial unique index (`(workspace_id, deliverable_id) WHERE entry_type = 'earning' AND rate_mode = 'per_deliverable'`; `(workspace_id, task_id, editor_user_id) WHERE entry_type = 'earning' AND rate_mode = 'per_task'`) so revision loops never double-credit an editor; adjustments/clawbacks append explicit adjustment rows.
  - **Concurrency-Safe Payout Requests (`payout_requests`):** `owedNowCents` equals cumulative earnings/adjustments minus `pending` + `approved` + `paid` requests; submitting a payout request acquires a transactional lock (`SELECT ... FOR UPDATE`) to prevent duplicate concurrent requests.
  - **Approval & External Settlement:** `editor` views only their own `Owed now`, `Approved this month`, `Rate per clip`, and request history (also exposed via the `editor-payouts` Puck widget inspired by `wesite/`) and can submit a payout request with payout method details (Wise, ACH/wire, UPI, PayPal). `agency_owner` (see Confirmable #10) reviews requests (`pending` → `approved` → `paid` or `rejected`, releasing funds on reject) and records external transfer reference + optional receipt (all logged to `audit_logs`; zero in-app Stripe Connect / custodial money movement in v1). Hidden from `scriptwriter` and `client_reviewer`.

### Feature #5: Realtime Chat, Hybrid Notifications & Postgres FTS
- **Bundled Scope:** Chat + Notifications + Activity Feed ship together in Phase 5.
- **Realtime Transport:** Socket.IO (`/socket.io` + `@socket.io/redis-adapter`) on `apps/realtime` (single Hocuspocus instance on `/yjs` Day-1 with `@hocuspocus/extension-database`, upgradable via `@hocuspocus/extension-redis` if horizontally scaled later).
- **DM Visibility & Role Exceptions:** Project-based visibility by default; **role exceptions prevent `editor` / `scriptwriter` / `client_reviewer` from initiating cold DMs across unrelated projects or directly to clients unless explicitly enabled by workspace policy**.
- **Hybrid Notifications (DB-First -> BullMQ + Outbox Sweep):**
  - Every notification persists to `notifications` inside Postgres first, then enqueues a BullMQ job for push/email evaluation (with a worker outbox fallback sweep so temporary Redis blips never drop immediate/delayed emails):
    - **Immediate:** Approvals, Change Requests, Billing/Storage threshold alerts.
    - **5–10 Min Read-Suppressed Grace:** `@mentions`, chat DMs, video feedback replies (cancelled if user reads in-app/realtime before delay expires).
    - **Daily Digest:** Upcoming & overdue deadlines (per user/workspace timezone).
    - **Preference-Based:** Task assignments.
    - **Activity Feed Only:** Routine workspace chatter & minor updates.
  - Supports per-category preferences, quiet hours, and RFC 8058 1-click signed email unsubscribe.
- **Search:** Postgres Full-Text Search (`tsvector` + GIN indexes + `pg_trgm` fallback across projects, tasks, messages, scripts, assets).

### Feature #6: Collaborative Scripting (BlockNote MPL-2.0 + Yjs + Idea Conversion)
- **Strict MPL-2.0 License Boundary:** Use ONLY `@blocknote/core`, `@blocknote/react`, and `@blocknote/shadcn` / `@blocknote/mantine` (MPL-2.0). **NEVER install `@blocknote/xl-*` (GPL-3.0)**.
- **Custom Block Schemas & Separate Relational Records:**
  - Yjs BlockNote custom schemas are strictly these blocks: `VideoEmbedBlock`, `ScriptSectionBlock`, `TaskReferenceBlock`, `AssetBlock` (no comment blocks in Yjs). **Six blocks: the four above, `sceneBlock` and `shotBlock`. A block never copies another object's data.**
  - Block-level comments are stored strictly as **relational Postgres `script_comments` rows anchored to `blockId`** (NOT inside Yjs XML), alongside `script_approvals` and 3-tier visibility (`workspace` / `project` / `restricted`) in relational DB tables (with optional `clientVisible` toggle on approved scripts if an agency shares scripts in the Client Portal; default internal-only).
  - *Revisited Security Invariant:* Hocuspocus `onAuthenticate` verifies user session, workspace `read_only` billing state (`connectionConfig.readOnly = true`), and DB-level script visibility (`workspace`/`project`/`restricted`) before allowing room sync.
- **Two-Layer History:**
  - Layer 1: Binary Yjs state + incremental updates/checkpoints in Postgres (`script_yjs_updates` / `script_yjs_snapshots`).
  - Layer 2: Immutable `script_versions` snapshots created every **5 min** (when dirty), on **manual checkpoint**, and on **approval**.
  - *Revisited CRDT Safety:* Restoring a Layer 2 `script_versions` snapshot dispatches the replacement update through the active `apps/realtime` Hocuspocus Y.Doc (never silently mutating Postgres behind live editors).
- **Transactional 1-Click Idea -> Project Conversion:**
  - Idempotent DB transaction (`idempotencyKey` + `outbox_events`) converts an approved script into a Project without duplicates; **PM-controlled task creation** lets the PM review/select `ScriptSectionBlock`s to materialize into flat tasks.

### Feature #7: Storage Metering, Billing & Overdue Grace Period
- **Storage Allowance & Metering:** **500 GB included per agency** (`1 GB = 1,000,000,000` bytes aligning with R2 billing; configurable override per workspace in `workspace_entitlements`). Daily worker job snapshots billed active storage (**`originals + stacked versions + chat/asset files + Trash (soft-deleted until purged)`**, reconciled from DB/R2 records while explicitly **excluding** platform-generated HLS preview assets/segments, poster frames, and VTT thumbnail sprites under the derived preview prefix `workspaces/{workspaceId}/derived/`) and tracks egress bandwidth.
- **Zero-VPS-Egress Bandwidth Tracking:** Because HLS segments and downloads stream directly from R2 (not VPS), bandwidth is metered via Cloudflare R2 / Analytics API egress telemetry per workspace key prefix (`workspaces/{workspaceId}/...`), with API signed-URL telemetry fallback in local MinIO dev. Bandwidth is tracked and included in the base plan.
- **Thresholds & Burst Policy:**
  - **80% (400 GB):** Owner/PM email + workspace banner warning.
  - **100% (500 GB):** Warning + **10% burst allowance (up to 550 GB)**.
  - **> 110% (550 GB):** Hard upload block UNLESS paid overage billing is enabled on the agency subscription.
- **Provider-Independent `BillingProvider`:**
  - **Stripe** preferred Day-1 for international agencies; **Razorpay** adapter for India INR; **Manual Invoice / Setup Fee** mode for pilots (`SetupFeeStatus`: `pending` | `paid` | `waived`).
  - *Revisited Fix:* Idempotent `billing_webhook_events` ledger (`provider + externalEventId` unique constraint) prevents duplicate/out-of-order webhook mutations.
- **7-Day Overdue Grace -> `read_only`:**
  - Invoice past due > **7 calendar days** transitions workspace to `read_only` (zero data deletion).
  - Enforced across BOTH `apps/api` and `apps/realtime` (including Hocuspocus `readOnly` mode): writes/uploads/edits/chat sends return `WORKSPACE_READ_ONLY`, while existing projects, videos, scripts, and client share links remain **viewable/playable**, and billing portal access remains open to self-restore.

---

## 3. Explicit Non-Goals
- **No time tracking**, timers, or hourly timesheets.
- **No nested/recursive subtasks** (flat tasks with 1 primary assignee only).
- **No GPL-3.0 `@blocknote/xl-*` packages**.
- **No external search engines** (Meilisearch/Elasticsearch/Algolia) — Postgres FTS + GIN only.
- **No browser/client access** to `@repo/db`, `@repo/auth`, `@repo/storage`, or `@repo/billing`.
- **No proxied video byte uploads/streams through VPS** — direct R2 presigned multipart & presigned HLS segments only.
- **No automated Stripe Connect / custodial bank payroll disbursements** in v1 (editor payout requests and ledger accounting are in-app; actual money transfers settle externally with recorded payment references).
- **No post-V1 third-party integrations before Gate 3** (Google Drive / Frame.io imports, Premiere/DaVinci plugins, custom agency domains `CNAME`).

---

## 4. Remaining Confirmable Inputs (Non-Blocking Defaults Applied)

All technical architecture is finalized. The items below have safe recommended defaults locked for execution and only require stakeholder confirmation before branding/billing/launch switches flip:

| # | Area | Open Confirmable | Recommended Default Locked Until Changed |
|---|------|------------------|----------------------------------------|
| 1 | Brand & Email | Final product name, production `ROOT_DOMAIN`, and transactional email provider/sender domain | Placeholder `yourdomain.com`; Resend or Postmark via SMTP/API in prod |
| 2 | Pricing Numbers | Exact setup fee, monthly plan price, USD vs INR tiers, and $/GB monthly daily-average overage rate | Stored as dynamic `billing_plans` config rows (no hardcoded prices) |
| 3 | Burst-Band Billing | Whether usage inside the 100%–110% (500–550 GB) burst window incurs daily-average overage charges or is a free soft buffer | Free grace buffer when overage billing disabled; counted toward daily-avg overage if paid overage enabled |
| 4 | Frontend Stack | Confirm Tailwind CSS v4 + shadcn/ui (dark obsidian `wesite/` tokens) + TanStack Query v5 + `hls.js` | **Locked as default** for Phase 1–6 implementation |
| 5 | Script Comment & Approval Storage | Confirm Yjs BlockNote custom schemas stay strictly limited to the 6 blocks (`VideoEmbedBlock`, `ScriptSectionBlock`, `TaskReferenceBlock`, `AssetBlock`, `sceneBlock`, `shotBlock`), while block comments (`script_comments` anchored to `blockId`), approvals (`script_approvals`), and visibility permissions stay strictly in relational Postgres records rather than Yjs XML | **Locked as Postgres-only relational records** |
| 6 | Guest Reviewer Reply Emails | Guest entry captures `name + email` (PRD Flow D); confirm whether accountless reviewers may opt into email *reply notifications* (+ RFC 8058 1-click unsubscribe) vs strictly pull-only review | Opt-in reply notification checkbox on guest review entry/comment + RFC 8058 1-click unsubscribe |
| 7 | GB Unit Convention | Decimal GB (`10^9` bytes, matching Cloudflare R2 billing) vs binary GiB (`1024^3` bytes) | Decimal GB (`1_000_000_000` bytes) enforced via `BYTES_PER_GB` in `@repo/shared` |
| 8 | Post-V1 Integrations | Confirm deferral of Google Drive/Frame.io imports, Premiere/DaVinci Resolve plugins, and custom `CNAME` domains until after Gate 3 | **Deferred post-Gate 3** |
| 9 | Billed Storage & Trash Policy | Confirm billed active storage counts `originals + stacked versions + chat/asset files + Trash (soft-deleted until purged)` while excluding platform-generated HLS preview assets/segments, poster frames, and VTT thumbnail sprites, plus default Trash auto-purge retention window | **Locked billing scope** (derived HLS/poster/thumbnail previews excluded); 30-day Trash auto-purge default |
| 10 | Editor Payout Policy | Confirm whether `agency_owner` alone approves/marks payouts paid (vs delegating to `project_manager`) and whether workspaces default `payoutsEnabled` to `true` or opt-in per agency | `agency_owner`-only payout approval/settlement; `payoutsEnabled` workspace toggle (off unless enabled at agency onboarding) |
