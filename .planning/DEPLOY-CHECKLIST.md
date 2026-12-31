# Deploy checklist

Checks that CI cannot make: they need real infrastructure (R2, SMTP, a second realtime node, the Caddy proxy chain). Tick each one on staging before the first production deploy that depends on it, and record the date and who ran it. Add new items here when a milestone finds one.

Hosting a small demo for friends: [DEMO-RUNBOOK.md](DEMO-RUNBOOK.md) (cheap setup, costs, deploy order, safety checklist).

## Deploy order

Do these in this order on staging, then on production. Stop at the first step that does not give the stated answer. Run them in Bash on the server, from the clone, with the new images pulled (`TAG`) and the same commit checked out. **Not run on a real server yet.**

```bash
dc() { docker compose --env-file .env.production -f docker-compose.prod.yml "$@"; }   # add -f docker-compose.demo.yml on the demo
set -o pipefail   # a failed backfill must not be hidden by `tee`
pg() { dc exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'; }
```

1. **Stop writers and back up** (not needed on an empty database): `dc stop caddy web realtime api worker`, then `scripts/backup-postgres.sh`. Make the pre-migration checks under "Production configuration" below.
2. **Currency preflight, before migrating** (skip on an empty database, where the table does not exist): `pg < scripts/currency-preflight.sql`. Every `STOP` row must be `0`: a currency row above `0` makes migration 0033 fail, and a duplicate external id means two invoices claim one payment. Record the counts.
3. **Migrate:**
   ```bash
   dc up -d --wait postgres redis
   ( set -a; . ./.env.production; set +a
     dc run --rm --no-deps -e MIGRATOR_DATABASE_URL api node node_modules/@repo/db/dist/cli/migrate.js )
   ```
4. **Currency preflight again:** `pg < scripts/currency-preflight.sql`. No `STOP` row above `0`; read any `REVIEW` row (a workspace invoiced in two currencies) before switching automatic billing on for it.
5. **Library sizes, dry run** (writes nothing; asks storage about each item): `dc run --rm -T --no-deps worker node dist/scripts/library-sizes-cli.js | tee ~/library-sizes-dry.txt`. A person reads it: the counts, every workspace crossing a level, and `failed` (must be empty). The file holds workspace ids and item titles: keep it off the repository.
6. **Caddy validate**, with the server's own settings, while Caddy is stopped: `dc run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`. In the repository, `scripts/validate-caddy.sh` checks both TLS modes. `CADDY_TENANT_TLS` stays unset (main domain only) until P7-A1s has shipped.
7. **Start, worker first:** `dc up -d --wait worker`, then `api`, then `realtime web`, then `dc up -d caddy`. Caddy must be recreated, not only restarted, when `.env.production` or its volumes changed; `up -d` does that.
8. **Smoke list** (`APP` is the app's hostname):
   - [ ] `dc ps` shows every service healthy (`caddy` has no health check: `Up`).
   - [ ] `https://APP` has a valid certificate; sign in works.
   - [ ] `curl -s -o /dev/null -w '%{http_code}\n' https://APP/internal/caddy/allow-domain` prints `404`.
   - [ ] `curl -s -X POST https://APP/api/v1/webhooks/billing/stripe -H 'Content-Type: application/json' -H 'Stripe-Signature: t=1,v1=no' -d '{}'` answers `401 INVALID_SIGNATURE`; the same for `razorpay` with `X-Razorpay-Signature: no`.
   - [ ] For each configured provider, send a test delivery from its dashboard: it answers `200`.
   - [ ] A short upload works and plays.
   - [ ] A chat message appears in a second window without a reload.
   - [ ] An invitation mail arrives.

**Writing the library sizes** is a separate decision, after step 5 has been read: `dc run --rm -T --no-deps worker node dist/scripts/library-sizes-cli.js --apply | tee ~/library-sizes-applied.txt`. It prints the counts and the old figures (their only record) before the first write. Paid overage is not switched on for anyone before this has run.

## Production configuration (before deploy)

Still open from P3-A1 (recorded again when P3-A2 started): migration 0025 needs 0 void invoices with the worker stopped; the grace-check query runs on staging and on production; the worker is deployed before the API. They are the three items below that name them.

- [ ] **R2 CORS** (before A7a deploys): the bucket's CORS rule allows `PUT`, `POST`, `DELETE`, `GET` and `HEAD` from the app origins, allows the `Content-Type` header, and exposes `ETag`. Multipart create and abort are `POST` and `DELETE`; without them uploads fail at the preflight.
- [ ] **Payment providers**: each of Stripe and Razorpay has all of its variables, the same on the API and the worker, or none (payments are then recorded by hand). The API refuses to start in production with half a set. Its webhook address is registered at the provider, and a delivery that is unsigned or badly signed answers `401`. `BILLING_WEBHOOK_SECRET` is not used in production.
- [ ] **Migration 0033 preflight** (P7-A2): `scripts/currency-preflight.sql` on staging and production, before migrating (Deploy order, step 2); every `STOP` row must be 0. It includes the two counts of BILLING-AUTOMATION-PLAN §3.
- [ ] **Migration 0034** (OV-API): `SELECT count(*) FROM video_annotations WHERE NOT (CASE WHEN jsonb_typeof(elements) = 'array' THEN jsonb_array_length(elements) <= 200 AND octet_length(elements::text) <= 262144 ELSE false END);` is 0 before it runs (the table must exist already). A row there fails the new check: stop and report.
- [ ] **Library sizes** (P7-A2): dry run, have a person read the list, then `--apply` (Deploy order, step 5; `pnpm billing:library-sizes` on a development machine). Paid overage is not switched on for anyone before this has run (BILLING-AUTOMATION-PLAN §2.3).
- [ ] **`SHARE_LINK_TOKEN_KEYS`** is set, the same for the API and the worker: `<id>:<secret of 32 or more characters>[,…]`, the current key first. Both refuse to start in production without it. A key that links were made with stays in the list (P2-A).
- [ ] **`BETTER_AUTH_SECRET`** is at least 32 characters and differs from staging.
- [ ] **`AUTH_RATE_LIMIT`** is unset or `on`. The API refuses to start in production with `off` (A9).
- [ ] **Cookies**: `NODE_ENV=production`, so session cookies carry `Secure` and the `__Secure-` prefix. They are host-only (no `Domain=`): check in the browser that a session cookie set on the control plane is not sent to a workspace host.
- [ ] **Trusted proxy hops**: `TRUST_PROXY` names the proxy hops in front of the API (Caddy and the web container; see the A9 notes below). Never `true`.
- [ ] **Migration 0019** (A9.1, invitations pending unique index): run it with writes quiesced; the index build takes a SHARE lock.
- [ ] **Migration 0025** (P3-A1, invoice states): `SELECT count(*) FROM workspace_invoices WHERE status = 'void';` is 0 just before it runs, with the worker stopped: its hourly job voids old storage orders, and a void invoice without `voided_at` fails the new check. If it is not 0, stop and report; nothing is deleted.
- [ ] **Migration 0026** (P3-A2, soft delete): `SELECT (SELECT count(*) FROM deliverables WHERE deleted_at IS NOT NULL) d, (SELECT count(*) FROM versions WHERE deleted_at IS NOT NULL) v;` is 0 and 0 before it runs (nothing wrote the column until now). A row there fails the new check: stop and report.
- [ ] **Worker before the API** (P3-A1): a worker of the version before does not know `workspace.status_changed` and marks it `dead`, so open scripts would wait for the realtime sweep (a minute). If the API went first, run `pnpm events:replay --consumer realtime-access --include-dead` afterwards.
- [ ] **The first deploy with the grace check of #76** starts locking workspaces that were never locked. List them first (the read-only query is in the description of the P3-A1 pull request), **on staging and on production**, and extend the grace of those that should stay writable.
- [ ] **Cloudflare proxied DNS** (A9, only if records are proxied): Caddy's `servers { trusted_proxies static <Cloudflare ranges>; trusted_proxies_strict }` lists every range from cloudflare.com/ips (IPv4 and IPv6), and the API side matches the hops that append to `X-Forwarded-For` (see "A9 notes: the proxy chain" below). Without it every request appears to come from a Cloudflare edge address.

- [ ] **Shared-IP rate limit** (P3-B1): open portal, guest and staff pages ask for the workspace status every 10 seconds, about 6 requests a minute for each visible tab. The API allows `RATE_LIMIT_MAX` requests (120 by default) per `RATE_LIMIT_WINDOW_MS` (a minute) for each IP address, so everyone behind one network shares them. Size `RATE_LIMIT_MAX` before a demo or an office with several people behind one address; the sign-in limits are separate and fixed in code. Coming back to a tab reads the lists on it again when they are older than 30 seconds, which adds a few requests for each return. A realtime status event (server work) should replace the polling.
- [ ] **Session reads** (Gate 1, finding 5): nothing to set. `/api/auth/get-session` with a session cookie allows 100 requests a minute for each session and 1,000 for each IP address, and is no longer counted in the 100 a minute that all sign-in requests of one address share. That is about ten people busy at once behind one address; more than that needs `SESSION_READS_PER_IP` in `apps/api/src/plugins/auth-rate-limit.ts` raised. Without a cookie, and for every sign-in, code and password request, the limits are as they were.

## Staging runs

- [ ] **One real R2 upload** (R2, not MinIO or RustFS; CI uses a fake): a part over 32 MiB; `ETag` is readable by the browser; the `POST` and `DELETE` preflights pass; `HeadObject` reports the expected content type; abort deletes the object.
- [ ] **Real BullMQ and SMTP**: an event goes outbox → relay → email consumer → SMTP and arrives; its `email_deliveries` row ends `sent`; a duplicate delivery of the same event sends nothing; the nightly reconciliation marks a row stuck in `sending` as `unknown` and does not resend it.
- [ ] **`pnpm events:replay` on non-empty data**: a dry run first and read its counts; then the real run; then a second real run that changes nothing (consumers are idempotent).
- [ ] **Live realtime eviction** with a real auth handshake across two realtime instances: a member connected to each instance is disconnected on removal and on role change, and leaves the project's chat-channel rooms when their grant or assignment is removed.
- [ ] **Client IP through the proxy chain** (A9): from two different networks, the API sees two different client IPs (check the `auth.session.created` audit rows' `ip_address`). A forged `X-Forwarded-For` sent by the browser does not appear. If every request shows the same address, all users share one rate-limit bucket.
- [ ] **Rate limits** (A9): six magic-link requests for one address inside 15 minutes; the sixth gets `429 RATE_LIMITED` with `Retry-After`, and only five emails arrive.
- [ ] **Unsigned billing webhook** (A9): `POST /api/v1/webhooks/billing/manual` without a signature gets `401 INVALID_SIGNATURE` and changes nothing.
- [ ] **`ANALYZE` after a restore or bulk load**: run `ANALYZE;` on the database after any restore from backup or bulk load (seed import, `pnpm events:replay` on large data, a data migration). Fresh planner statistics are missing until then, and the authz loader and list queries can pick a bad plan.


## P3-B1 notes: what shipped and what did not

- **Polling and the rate limit:** see "Shared-IP rate limit" above; the demo numbers are in [DEMO-RUNBOOK.md](DEMO-RUNBOOK.md#rate-limits).
- **Audit log:** it ships as a plain list, newest first, with a "Load more" button. Table paging and filters are deferred, and so are the row expand, the CSV export and the project Activity tab.
- **B1c-b and B1c-c:** never defined in any file of the repository or its history, so there is nothing to deploy or test for them. Only B1c-d shipped (verify email, workspace picker, request access).

## A9 notes: the proxy chain

The API takes the client address from `X-Forwarded-For`, reading it right to left and skipping only the hops named in `TRUST_PROXY` (Fastify `trustProxy`, an address list). That address keys the auth rate limits and is written to audit rows. Each proxy that appends to the header is a hop, and the hop list must match the real chain exactly: one hop too few and everyone shares one proxy's address (one rate-limit bucket); one too many and the client can choose its own address.

- **Without Cloudflare proxying** (DNS only): browser → Caddy (172.30.0.10) → API, or browser → Caddy → web (172.30.0.11) → API for server-side calls. `TRUST_PROXY=172.30.0.10,172.30.0.11` (as in `docker-compose.prod.yml`). Caddy trusts no upstream (the default) and drops any `X-Forwarded-For` the browser sends.
- **With Cloudflare proxying** (orange cloud): browser → Cloudflare edge → Caddy → (web →) API. Caddy's direct peer is now a Cloudflare address, so:
  1. In the Caddyfile global options, trust Cloudflare and read the header right to left (the left-most entry is whatever the client sent):
     ```caddy
     {
     	servers {
     		trusted_proxies static <every range from https://www.cloudflare.com/ips-v4 and https://www.cloudflare.com/ips-v6>
     		trusted_proxies_strict
     	}
     }
     ```
     Stock Caddy only has the `static` source: when Cloudflare changes its list, this changes too (add it to the ops calendar).
  2. Then make the hop count match, one of:
     - **Recommended:** send the API one address. In the API and web site blocks, `reverse_proxy api:4000 { header_up X-Forwarded-For {client_ip} }` (and the same for `web:3000`). Caddy has already resolved `{client_ip}` through the trusted Cloudflare hop, so `TRUST_PROXY` stays `172.30.0.10,172.30.0.11`.
     - Or keep Caddy appending (the header reaches the API as `client, cloudflare-edge`) and add every Cloudflare range to `TRUST_PROXY` as well, so the edge entry is skipped. Keep the two lists identical.
  3. Never trust `CF-Connecting-IP` or `X-Forwarded-For` from anything but the Cloudflare ranges: a request that reaches the VPS directly (bypassing Cloudflare) must not be believed. Firewalling 80/443 to the Cloudflare ranges is the simplest guard.
- **With a Cloudflare Tunnel** (no open ports): Caddy's direct peer is the `cloudflared` container, so trust only its fixed address, not Cloudflare's ranges, and send `{client_ip}` as in step 2. `TRUST_PROXY` stays the same. An example is in [DEMO-RUNBOOK.md](DEMO-RUNBOOK.md#7-fallback-your-own-pc-and-a-cloudflare-tunnel).
- **Check on staging** (the "Client IP through the proxy chain" item above): two networks give two different `ip_address` values in `auth.session.created` and in `member.invited` audit rows, both the real public addresses; neither is a Cloudflare or Docker address; a forged `X-Forwarded-For: 1.2.3.4` from the browser never appears.
