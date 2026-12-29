# Codec Studio — Pilot & Production Launch Runbook

This guide explains step-by-step how to take Codec Studio from local development to **Pilot** and **Production Launch**.

---

## 1. Pre-Flight Verification (Local / CI)
Run these commands from the repository root before any release:

```bash
# 1. Verify package boundaries (frontend / shared / server-only)
pnpm turbo boundaries

# 2. Build, typecheck, lint, and run all unit + integration tests
pnpm turbo run build check-types lint test

# 3. Verify zero GPL-3.0 BlockNote packages in lockfile
rg "@blocknote/xl-" pnpm-lock.yaml || echo "OK: MPL-2.0 only"
```

---

## 2. Environment Configuration (`.env` / Production Secrets)
Copy `.env.example` to `.env` on your production host and fill in real values:

| Variable | Purpose | Notes |
| --- | --- | --- |
| `ROOT_DOMAIN` | Base wildcard domain | e.g. `codecstudio.app` (dev: `localhost`) |
| `NEXT_PUBLIC_ROOT_DOMAIN` | Client-side subdomain helper | Same as `ROOT_DOMAIN` |
| `APP_URL` / `API_URL` | Control-plane & API URLs | e.g. `https://app.codecstudio.app` |
| `NEXT_PUBLIC_REALTIME_URL` | Realtime port in development | Not read in production: chat and scripts use the page's own host, so every site that serves pages must send `/socket.io*` and `/yjs*` to `realtime:4001` (see `Caddyfile`) |
| `DATABASE_URL` | PostgreSQL 16 connection string | Managed Postgres or Compose `postgres` |
| `REDIS_URL` | Redis 7 (`noeviction` policy) | Required for sessions, handoffs, BullMQ, Socket.IO |
| `BETTER_AUTH_SECRET` | 32+ char random secret | `openssl rand -hex 32` |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Cloudflare R2 / S3 / RustFS | CORS must expose `ETag` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | Transactional email (invites, 2FA, digests) | Resend / Postmark / SES in prod |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe keys (USD) | API and worker. All or none. Webhook address `/api/v1/webhooks/billing/stripe` |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Razorpay keys (INR) | API and worker. All or none. Webhook address `/api/v1/webhooks/billing/razorpay` |
| `SHARE_LINK_TOKEN_KEYS` | `<id>:<32+ random characters>`, current key first | Share link tokens are derived from it; the API and the worker need the same value. To rotate, put a new key in front and keep the old one until its links are gone; after a leak, revoke the links whose `token_key_id` names it |

---

## 3. Infrastructure & Deployment (`docker-compose.prod.yml`)
1. **DNS:** Point `app.<ROOT_DOMAIN>`, `api.<ROOT_DOMAIN>`, `ws.<ROOT_DOMAIN>`, and wildcard `*.<ROOT_DOMAIN>` to your server IP.
2. **Start Production Stack:**
   ```bash
   docker compose -f docker-compose.prod.yml up -d --build
   ```
   Caddy automatically provisions wildcard/on-demand TLS certificates after calling `GET /internal/caddy/allow-domain` on `apps/api`.
3. **Push Database Schema & FTS Indexes:**
   ```bash
   pnpm db:migrate
   ```
   Ensure `pg_trgm` and GIN `to_tsvector` indexes are created in Postgres for unified `/search`.

---

## 4. Database Backup & Restore Drill (Required Before Pilot)
Run the automated backup and ephemeral restore verification scripts:

```bash
# Take a verified gzipped Postgres backup (+ optional S3 upload)
./scripts/backup-postgres.sh

# Test restoring into an isolated ephemeral Postgres 16 container
./scripts/restore-test.sh /path/to/backup.sql.gz
```

---

## 5. Onboarding Your First Pilot Agency
1. Sign in as the **Platform Admin** at `https://app.<ROOT_DOMAIN>/admin`.
2. Click **Provision Workspace** and enter:
   - Agency Name & Subdomain Slug (e.g. `aperture` → `https://aperture.<ROOT_DOMAIN>`)
   - Agency Owner Name & Email
   - Setup Fee Status (`paid` or `waived` for pilot)
3. Copy the generated Owner Invitation link (or let SMTP deliver it) and send it to the agency owner.
4. Inside the agency workspace, the **Agency Owner**:
   - Invites **Project Managers**, **Editors**, **Scriptwriters**, and **Client Reviewers** from `/team`.
   - Sets editor rates on `/payouts`.
   - Uploads studio SOPs on `/guides` and Editing Kit assets on `/library`.
   - Monitors billed storage (`originals` + `library`, excluding derived `previews/`) and invoices on `/billing`.

---

## 6. Storage Quotas, Metering & 7-Day Grace Period
- **Thresholds:** `80%` (warning), `100%` (soft limit), `110%` (hard upload block unless `overageEnabled: true`).
- **Billing Webhooks:** Point Stripe or Razorpay webhooks to `https://api.<ROOT_DOMAIN>/api/v1/webhooks/billing/stripe` (or `/razorpay`). Each event is claimed in `billing_webhook_events` (unique per provider and event id) in the same transaction that applies it, so a duplicate delivery, even a concurrent one, is a no-op. The body is parsed only after the signature passes. `subscription.overage_enabled` and `subscription.overage_disabled` must carry `occurredAt` (ISO 8601); one older than a toggle already recorded for the workspace changes nothing.
- **Grace Period:** If an open invoice remains unpaid 7 calendar days past `dueAt`, the workspace automatically transitions to `read_only` (preserving video playback, client review, and share links while pausing mutations) until `invoice.paid` restores `active`.
