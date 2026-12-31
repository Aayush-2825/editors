# Demo runbook: Codec Studio for friends

How to put Codec Studio on the internet for a few friends, cheaply, after Gate 1 has passed. It is not a production guide: [DEPLOY-CHECKLIST.md](DEPLOY-CHECKLIST.md) holds the checks for that, and this file links to the ones a demo needs.

**Status:** written from the code at `357282e` and from provider pages read on 24 December 2026. Nobody has run it yet. Every config snippet and command here is marked **UNTESTED**: correct this file on the first real run.

## 1. The short answer

- **The whole stack cannot be relied on to run free.** Storage and email fit in free tiers. A server that is always on does not: the one free server that is large enough is an Arm machine with limited availability (section 3). A real domain also costs money, unless a student offer covers it.
- **No code change is needed.** The demo needs a few files on the server that are not committed, and settings in the providers' dashboards.
- **A wildcard certificate is not needed.** A real domain is, with one hostname for each workspace.

| | Primary: small VPS | Fallback: your own PC and a tunnel |
|---|---|---|
| Runs on | OVHcloud VPS-2: 4 vCores, 8 GB RAM, 75 GB disk | a PC with Docker, 8 GB of memory to spare, and a Cloudflare Tunnel |
| Server | $10.00 a month with no commitment, before tax | $0, plus electricity |
| Domain | about $11 a year for a `.com`, so about $1 a month | the same |
| Files (R2) | $0 up to 10 GB | the same |
| Email (Resend) | $0 up to 100 mails a day | the same |
| **Total** | **about $11 a month before tax** | **about $1 a month** |
| Online | always | only while the PC is awake |
| Good for | friends trying it for days or weeks | one evening with everyone present |
| Main limit | 10 GB of files; one video transcodes at a time | the same, and your home connection |

With a free first-year student domain (section 3) the fallback costs nothing for that year.

## 2. What the stack needs

| Need | From the repository | What it means for a demo |
|---|---|---|
| Services | `docker-compose.prod.yml`: Caddy, web, API, realtime, worker, Postgres 16, Redis 7 | one machine runs all of it |
| Memory | limits of 512 MB web, 1 GB API, 512 MB realtime, 2 GB worker, 512 MB Redis; none on Postgres and Caddy | the limits add up to 4.5 GB before Postgres. Take 8 GB. 4 GB may work for short clips with swap, but was not measured |
| CPU | the worker is limited to 1.5 CPUs | the machine needs at least 2, or Docker may refuse to start the worker |
| FFmpeg | installed in the worker image; software encoding (`libx264`), one video at a time, up to three sizes (1080p, 720p, 480p) one after another | no GPU needed. An encode is stopped after four times the clip's length (at least 2 minutes, at most 2 hours), so keep demo clips short |
| Disk | the worker downloads each original to `/tmp/transcode` and writes the previews beside it | keep free space of at least twice the largest upload |
| Processor type | `.github/workflows/docker.yml` publishes images for x86 only | an Arm server must build the images itself |
| Files | browsers upload to, and play from, the object store directly with signed addresses | the store must be reachable from the internet; video does not pass through the server |

### How a workspace maps to a host

The workspace comes from the hostname. With `ROOT_DOMAIN=example.com`:

| Host | Serves |
|---|---|
| `app.example.com` | control plane: sign-in, `/admin` |
| `starship.example.com` | the seeded demo workspace, slug `starship` |
| `api.example.com` | the API |
| `ws.example.com` | realtime (`REALTIME_DOMAIN`). Browsers do not use it: they connect to `/socket.io` and `/yjs` on the page's own host, because the session cookie belongs to that one host |

So:

- **A real domain is required.** `starship.localhost` resolves only on the machine itself, and session cookies are `Secure` in production, so HTTPS is required too.
- **A wildcard DNS record (`*`) is convenient, not required.** One record for each hostname works as well.
- **A wildcard certificate is not required.** Caddy gets an ordinary certificate for each hostname that its config names. For many workspaces, use "Option B" (on-demand certificates, `CADDY_TENANT_TLS=on-demand`), which is blocked on P7-A1s: see [section 11](#11-real-domain-dry-run).
- **Use the domain itself as `ROOT_DOMAIN`** if you may use the fallback. Cloudflare's free certificate covers `example.com` and one level below it, not `starship.demo.example.com` [S1].

## 3. Hosting options compared

Read on 24 December 2026. "Page date" is the date that the page itself shows. Prices are before tax. Check them again before you pay.

### Servers

| Option | Price and terms | Verdict |
|---|---|---|
| **OVHcloud VPS-2** [S2] | 4 vCores, 8 GB, 75 GB. $10.00 a month with no commitment, $8.50 with 12 months paid ahead ($102). Weekly backup included. On that day the order page offered Canada, India and the United Kingdom | **Primary** |
| OVHcloud VPS-1 [S2] | 2 vCores, 4 GB, 40 GB. "Starting at" $4.54 a month, the lowest price, which on VPS-2 is the 12-month one | cheapest paid server; too little memory to recommend untested |
| Hetzner CX33 [S3] | 4 vCPU, 8 GB, 80 GB: €8.99 a month, billed by the hour with a monthly cap | best terms for a short demo, **but every cost-optimized plan was marked "not available"** on its page. Check the order console; if CX33 can be ordered, it is a good replacement |
| netcup VPS 1000 G12.5 [S4] | 4 vCores, 8 GB: from €14.50 a month on a 12-month contract | costs more |
| Hostinger KVM 2 [S5] | 2 vCPU, 8 GB: $8.99 a month, but 24 months ($215.76) are paid at once; renews at $14.99 | wrong terms for a demo |
| DigitalOcean Basic [S6] | 4 GB: $24 a month; 8 GB: $48 a month | too expensive |
| Oracle Cloud Always Free [S7] | $0 for 2 Arm OCPUs and 12 GB in total. "Out of host capacity" errors are documented, and idle servers may be reclaimed. InfoQ reported in July 2026 that the allowance was halved without notice [S8] | large enough, but do not plan a demo around it: Arm needs images built on the server, and the terms changed once already this year |

### Student offers

You may qualify if you are enrolled in a degree or diploma programme; GitHub asks for proof [S9]. **The runbook does not assume that you qualify.**

| Offer | What it gives | Use here |
|---|---|---|
| GitHub Student Developer Pack [S10] | a `.me` domain for a year (Namecheap), or a domain from a list (Name.com) | removes the domain cost for the first year; check the renewal price |
| Azure for Students [S11] | $100 of credit for 12 months, no card; for full-time university students | `B2ats v2`, one of the three VM sizes in its free allowance, has 1 GB of memory [S12], which is far too small; the other two were not checked. The credit could pay for a larger VM for a short time; not priced here |
| DigitalOcean student credit | not on the pack page or on DigitalOcean's own page any more; a third-party guide says that it ended on 31 July 2026 [S13] | do not count on it |

### HTTPS without open ports

Cloudflare Tunnel is available on every Cloudflare plan and needs no open inbound port or public address [S14]. It accepts wildcard hostnames [S15] and supports WebSockets [S16], which chat and scripts need. The domain's DNS must be at Cloudflare for the setup in section 7.

- **Quick Tunnels (`trycloudflare.com`) do not work here.** They give one random hostname that changes each time, and Cloudflare says they are for testing [S17]. The app needs fixed hostnames.
- **Do not send video through the tunnel.** On the Free, Pro and Business plans, Cloudflare's terms let it limit a customer who serves video or other large files through its CDN without a paid service for it [S18]. With R2, browsers fetch video from R2's own address, so it does not pass through the tunnel.

### Files: R2 or MinIO

| | Cloudflare R2 [S19] | MinIO or RustFS on the server |
|---|---|---|
| Cost | free each month: 10 GB stored, 1 million writes, 10 million reads; no charge for downloads | none, but it uses the server's disk and traffic |
| Beyond that | $0.015 per GB each month. Subscriptions that start on or after 1 January 2027 pay $0.0185 | the disk fills up |
| Work | bucket, two tokens, one CORS rule | a public hostname with HTTPS, CORS, and its own backups |
| With a tunnel | fine | video would pass through the tunnel; see the terms above |

**Use R2.** The free amount is an allowance, not a cap: more use is billed. Section 8 sets a cap in the app.

### Email

Mailpit (in `docker-compose.yml`) catches mail on a development machine and delivers nothing, so friends would never get an invitation.

| Provider | Free limits | Notes |
|---|---|---|
| **Resend** [S20] | 100 mails a day, 3,000 a month, 3 domains, SMTP included | **Use this.** Needs a verified domain. A bounce rate over 4% may pause sending [S21]; section 5, step 6 deals with the seeded addresses |
| Brevo [S22] | 300 mails a day | the replacement if 100 is too few. Its limit was read from search excerpts of its own pages, because its help site blocked the reader |
| Gmail with an app password [S23] | 500 mails a day | last resort. It ties the demo to a personal account, and Google itself advises against app passwords |

## 4. Prepare accounts and values

Do this on your own computer, before you touch the server.

1. **Domain.** Buy it, and manage its DNS at Cloudflare (free). A `.com` costs $11.17 a year at Cloudflare's registrar according to a third-party price list [S24], and $11.81 at Porkbun [S25]. Look at the **renewal** price: some cheap endings cost more than twice as much in the second year.
2. **R2.** Create two buckets: one for media, one for backups. Create one token for each, with **Object Read & Write** on that bucket only [S26]. Such a token most likely cannot change CORS (the page lists only object operations), so set CORS yourself on the media bucket. The API tries to set the same rule when it starts; expect `Could not configure storage bucket CORS` in its log, and ignore it if your own rule is in place.

   **UNTESTED**
   ```json
   [
     {
       "AllowedOrigins": ["https://app.example.com", "https://*.example.com"],
       "AllowedMethods": ["GET", "HEAD", "PUT", "POST", "DELETE"],
       "AllowedHeaders": ["*"],
       "ExposeHeaders": ["ETag"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```
3. **Resend.** Add the domain, create the DNS records that it shows, and make an API key that can only send.
4. **Web image.** The browser code gets the domain when the image is **built**, not when it starts. In the GitHub repository, set the Actions variables `NEXT_PUBLIC_ROOT_DOMAIN`, `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_REALTIME_URL`. They were not set on 24 December 2026, so the published web image does not work on a real domain. Then run the workflow "Build and Push Docker Images" by hand, and note the commit SHA: it is the image tag.
5. **Image access.** Check whether the four `agency-*` packages on GitHub are public. If they are private, the server needs `docker login ghcr.io` with a token that can only read packages.

### Environment variables

Names only. The values go into `.env.production` on the server. Never commit that file, print it or paste it into a chat. Values must be safe for a shell and for Compose, because the backup script reads the file with `source` and Compose expands `$`: use only letters and digits in the secrets you make up, and put single quotes around any value that has a space or `<`.

| Variables | Used by | Value for the demo |
|---|---|---|
| `COMPOSE_PROJECT_NAME` | Compose, backup script | a name of its own, such as `codec-demo` (section 7 says why) |
| `GITHUB_REPOSITORY_OWNER`, `TAG` | Compose | the owner in lower case; the commit SHA, not `latest` |
| `ROOT_DOMAIN`, `APP_DOMAIN`, `API_DOMAIN`, `REALTIME_DOMAIN` | API, web, realtime, worker, Caddy | hostnames without `https://` |
| `APP_URL`, `API_URL`, `BETTER_AUTH_URL` | API, realtime, worker | full addresses; `BETTER_AUTH_URL` is the same as `API_URL`. **The web container needs another `API_URL`**: section 5, step 3 |
| `NEXT_PUBLIC_ROOT_DOMAIN`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_REALTIME_URL` | web | the same values as the Actions variables |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | Postgres, backup script | new random password |
| `APP_MIGRATOR_PASSWORD`, `APP_RUNTIME_PASSWORD` | Postgres, on its first start | two different random passwords, safe in a URL |
| `DATABASE_URL` | API, realtime, worker | role `app_runtime`, host `postgres:5432` |
| `MIGRATOR_DATABASE_URL` | migrations and seed only | role `app_migrator`; Compose blanks it for the services |
| `REDIS_URL` | API, realtime, worker | host `redis:6379` |
| `BETTER_AUTH_SECRET` | API, realtime | 32 or more random characters, not the development value |
| `SHARE_LINK_TOKEN_KEYS` | API **and** worker | `<id>:<32 or more random characters>`. One file feeds both, so the value is the same; keep it so |
| `BILLING_WEBHOOK_SECRET` | API | random. The API does not start without it. Give it to nobody |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | API, worker | R2 media bucket; region `auto` |
| `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` | backup script | R2 backup bucket and its own token |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` | worker, API | Resend: port 465 with `SMTP_SECURE=true`, or 587 with `false` [S27]. `EMAIL_FROM` is an address on the verified domain |
| `AUTH_RATE_LIMIT` | API | `on` |
| `RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_MS` | API | see [Rate limits](#rate-limits) |

- **Leave out** `SEED_PASSWORD`, `ALLOW_ADMIN_SEED` and all `SEED_ADMIN_*`: every service would receive them.
- **Leave out** the Google and GitHub sign-in values.
- `TRUST_PROXY`, `NODE_ENV` and the ports are set in `docker-compose.prod.yml`. Do not repeat them.

## 5. Primary: step by step on a VPS

### Step 1. The server

1. Order the VPS with a current Ubuntu LTS and no commitment. Install Docker Engine and its Compose plugin (2.24.4 or later) from Docker's own repository, and the AWS CLI for the backups.
2. Sign in with an SSH key, turn off password sign-in, and turn on automatic security updates.
3. Allow inbound only 22, 80 and 443 (TCP) and 443 (UDP). Ports that Docker publishes bypass `ufw` [S28]. That is safe here only because `docker-compose.prod.yml` publishes nothing but Caddy's ports; never add `ports:` to Postgres or Redis.

### Step 2. DNS

Add `A` records for `app`, `api`, `ws` and `starship` that point to the server. Set them to **DNS only** (grey cloud) at Cloudflare. If you turn the proxy on, you must first follow "With Cloudflare proxying" in the [checklist's proxy notes](DEPLOY-CHECKLIST.md#a9-notes-the-proxy-chain), or all visitors look like one address.

### Step 3. Files on the server

Clone the repository into its own folder, check out the commit whose SHA is in `TAG`, and create `.env.production` with mode `600`. Then add two files that are **not** committed.

**`docker-compose.demo.yml`**, **UNTESTED**:

```yaml
services:
  caddy:
    volumes:
      # Replaces the repository's Caddyfile: same target path.
      - ./Caddyfile.demo:/etc/caddy/Caddyfile:ro
  web:
    environment:
      # Straight to the API container. With the public address, the request goes out
      # through Caddy again, and the API sees one address for every visitor.
      API_URL: "http://api:4000"
```

> **Do not skip the `API_URL` override.** Browsers send every API request to the page's own host, and the web container passes it on to `API_URL`. If that is the public address, Caddy replaces `X-Forwarded-For` with a Docker address and `X-Forwarded-Host` with the API's own host, so **all friends share one rate limit of 120 requests a minute**, wherever they are, and the API no longer sees which workspace host a request came from. This comes from reading the code; step 8 checks it.

**`Caddyfile.demo`**: copy the repository's `Caddyfile` and change only the site blocks. Keep the `log` block at the top, because it keeps share tokens out of the logs. **UNTESTED**:

```caddy
# Keep the global { log { ... } } block of the repository's Caddyfile above this line.

# Already in the repository's Caddyfile; keep it, and import it in every site.
(no_internal) {
	@internal path /internal /internal/*
	respond @internal 404
}

(no_console) {
	# The platform console is not for friends. The API's own check stays the real guard.
	@console path /admin /admin/* /api/v1/platform /api/v1/platform/*
	respond @console 404
}

{$APP_DOMAIN}, starship.{$ROOT_DOMAIN} {
	import no_internal
	import no_console
	encode zstd gzip
	handle /socket.io* {
		reverse_proxy realtime:4001
	}
	handle /yjs* {
		reverse_proxy realtime:4001
	}
	# Not inside a catch-all `handle`: Caddy runs `handle` before `respond`, and the console would stay open.
	reverse_proxy web:3000
}

{$API_DOMAIN} {
	import no_internal
	import no_console
	encode zstd gzip
	reverse_proxy api:4000
}

{$REALTIME_DOMAIN} {
	import no_internal
	reverse_proxy realtime:4001
}
```

Let's Encrypt allows only 5 failed checks per hostname and hour [S29], so make sure that DNS works before Caddy starts.

All commands below use this shell function. **UNTESTED**:

```bash
dc() { docker compose --env-file .env.production -f docker-compose.prod.yml -f docker-compose.demo.yml "$@"; }
dc config --quiet && dc pull
```

Do not print `dc config` without `--quiet`: it shows every secret.

### Step 4. Database: roles and migrations

The first start of an empty Postgres volume creates `app_migrator` and `app_runtime`. The API image contains the migrations. **UNTESTED**:

```bash
dc up -d --wait postgres redis
(
  set -a; . ./.env.production; set +a
  dc run --rm --no-deps -e MIGRATOR_DATABASE_URL api node node_modules/@repo/db/dist/cli/migrate.js
)
```

> **Never use `drizzle-kit push`.** [AGENTS.md](../AGENTS.md) §4 forbids it: it skips the migrations, and with them the rights of `app_runtime`.

On an empty database, the check for void invoices (section 6) has nothing to look at: `workspace_invoices` does not exist until this step.

### Step 5. Demo data

Seed **before** the worker starts, so that no mail goes to the seeded addresses.

`apps/api/src/scripts/seed.ts` creates the workspace "Starship Studio" (`starship`), five people, one project, two tasks, two videos made with FFmpeg, and a finished review. It refuses to run with `NODE_ENV=production`, and it needs FFmpeg, which the API image does not have. A throwaway container solves both without a code change. **UNTESTED**:

```bash
(
  set -a; . ./.env.production; set +a
  read -rsp "Seed password (12 characters or more): " SEED_PASSWORD; echo; export SEED_PASSWORD
  dc run --rm --no-deps -u root \
    -e NODE_ENV=development -e MIGRATOR_DATABASE_URL -e SEED_PASSWORD \
    api sh -c 'apt-get update -qq && apt-get install -y -qq --no-install-recommends ffmpeg && exec node dist/scripts/seed.js'
)
```

- **You choose the password and type it here.** It is not shown, saved in the shell history or written to a file. Keep it in a password manager. Never commit it or paste it into a chat.
- `NODE_ENV=development` applies to this one container only. The seed's refusal protects real data: never do this on a database that holds any.
- The seed runs once. If `starship` exists, it changes nothing.
- **Do not run `seed:admin`.** The demo does not need a platform admin, and the script has a default password that anyone can read in the public repository. If you need the console later, see section 8.

### Step 6. Cap the storage and silence the seeded addresses

Two settings have no screen. The seeded workspace may use 500 GB, and its five people have addresses that end in `.test`, which cannot receive mail: each one would bounce and count against the sending limits.

Run this once, after the seed and before the worker starts. It writes to the demo database. **UNTESTED**:

```bash
dc exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
BEGIN;
-- 4 GB of originals and no extra: previews are not counted, and need room in the free 10 GB too.
UPDATE workspaces
   SET plan_config = plan_config || '{"storageQuotaBytes": 4000000000, "burstPercent": 0}'::jsonb
 WHERE slug = 'starship';

INSERT INTO notification_preferences
  (id, workspace_id, user_id, email_approvals, email_mentions, email_daily_digest, unsubscribe_token)
SELECT gen_random_uuid()::text, w.id, u.id, false, false, false, gen_random_uuid()::text
  FROM workspaces w
  JOIN workspace_members m ON m.workspace_id = w.id
  JOIN users u ON u.id = m.user_id
 WHERE w.slug = 'starship' AND u.email LIKE '%@starship.test'
ON CONFLICT (workspace_id, user_id) DO UPDATE
   SET email_approvals = false, email_mentions = false, email_daily_digest = false;
COMMIT;
ANALYZE;
SQL
```

Some mails ignore these settings. So do not press "forgot password" or ask for a sign-in link for a `.test` address, do not send a review to the seeded guest `owen@nimbusfoods.test`, and leave no plan invoice unpaid.

### Step 7. Start the services: worker first

Run the grace check of section 6 first; it should return no rows. Then:

**UNTESTED**
```bash
dc up -d --wait worker
dc up -d --wait api
dc up -d --wait realtime web
dc up -d caddy
dc ps
```

The worker goes before the API because an older worker does not know the event `workspace.status_changed` ([checklist](DEPLOY-CHECKLIST.md#production-configuration-before-deploy), "Worker before the API"). On a first deploy both are new; keep the order anyway, so that it is a habit.

### Step 8. Check it before you invite anyone

- [ ] `https://starship.example.com` opens with a valid certificate, and `maya@starship.test` can sign in.
- [ ] The three seeded video versions become `ready`, and the hero film plays.
- [ ] A short upload from your own computer works and plays. If it fails at once, check the CORS rule.
- [ ] An invitation to your own second address arrives, and you can join with it.
- [ ] A share link opens in a private window.
- [ ] A chat message appears in a second window without a reload.
- [ ] `https://app.example.com/admin` and `https://api.example.com/api/v1/platform/workspaces` answer `404`.
- [ ] **Client addresses:** sign in from two networks, such as home and a phone on mobile data. The `ip_address` of the two `auth.session.created` rows in `audit_logs` must be two different public addresses. If they are equal or start with `172.30.`, the rate limit is shared by everyone: check the `API_URL` override.

## 6. Later deploys

Only one order is safe:

1. Build the new images, change `TAG`, check out the same commit, and run `dc pull`.
2. Close the site and stop everything that writes: `dc stop caddy web realtime api worker`. The worker matters most: its hourly job voids old storage orders.
3. Take a backup (section 8). Postgres is still running, and nothing can be written after the backup and lost in a restore.
4. **Only if migration 0025 has not run on this database yet:** count the void invoices. The answer must be `0`; if not, stop and report. Delete nothing. **UNTESTED here** (the query is the checklist's):

   ```sql
   SELECT count(*) FROM workspace_invoices WHERE status = 'void';
   ```
5. Run the migrations (step 4 of section 5).
6. **Before the first deploy that contains the grace check** (every current image does): list the workspaces it would lock. This query only reads. On a demo it should return no rows. If it does return some, stop: extending grace needs the platform console (section 8). **UNTESTED here:**

   ```sql
   SELECT w.id, w.slug, w.status, w.lock_source, count(*) AS due, min(i.due_at) AS oldest
     FROM workspaces w JOIN workspace_invoices i ON i.workspace_id = w.id
    WHERE i.storage_gb IS NULL AND i.status IN ('open', 'overdue')
      AND coalesce(i.grace_until, i.due_at + interval '7 days') < now()
      AND w.status IN ('active', 'past_due')
    GROUP BY w.id ORDER BY oldest;
   ```

   It uses the same date as the lock itself (`invoiceLocksAt` in `packages/db/src/expressions.ts`), and is adapted from the description of [Aayush-2825/editors#89](https://github.com/Aayush-2825/editors/pull/89).
7. Start the **worker**, then the API, then the rest (section 5, step 7).
8. If the API went first by mistake, run `events:replay` as the checklist describes.

`SHARE_LINK_TOKEN_KEYS` must be the same for the API and the worker. To change it, put the new key first and keep the old one, or existing share links in mails and "Copy link" stop working.

## 7. Fallback: your own PC and a Cloudflare Tunnel

Use this when no VPS can be ordered, or for a single evening. Everything in section 4 stays the same: R2, Resend, the domain and the web image.

> **Protect your development setup.** `docker-compose.yml` and `docker-compose.prod.yml` both have services named `postgres` and `redis`. In one folder they also share one project name, so starting the demo could replace your development database container. Use a **separate clone in another folder**, and set `COMPOSE_PROJECT_NAME`. Check with `docker compose ls` that the demo is a project of its own.

On Windows, run the commands of this file in WSL2 or Git Bash, not in PowerShell: they are written for Bash. The PC needs Docker Compose 2.24.4 or later too.

Differences from section 5:

1. **No server and no `A` records.** In the Cloudflare dashboard, create a tunnel and copy its token into `.env.tunnel` (mode `600`) as `TUNNEL_TOKEN`, not into `.env.production`: every service would receive it. Add the public hostnames `app`, `api`, `ws` and `starship`, each to `http://caddy:80`. The dashboard creates the DNS records.
2. **Add the tunnel and close Caddy's ports** in `docker-compose.demo.yml`. **UNTESTED**:

   ```yaml
   services:
     caddy:
       ports: !reset []
       volumes:
         - ./Caddyfile.demo:/etc/caddy/Caddyfile:ro
     web:
       environment:
         API_URL: "http://api:4000"
     cloudflared:
       image: cloudflare/cloudflared:latest
       restart: unless-stopped
       command: tunnel --no-autoupdate run
       env_file:
         - .env.tunnel
       networks:
         default:
           ipv4_address: 172.30.0.12
       depends_on:
         - caddy
   ```
3. **Change `Caddyfile.demo`.** Cloudflare ends the HTTPS connection, so Caddy serves plain HTTP inside Docker, and trusts only the tunnel for the visitor's address. **UNTESTED**:

   ```caddy
   # 1. Add this inside the existing global { } block, beside log.
   	servers {
   		trusted_proxies static 172.30.0.12/32
   		trusted_proxies_strict
   	}

   # 2. Put http:// in front of every site address, for example:
   #    http://{$APP_DOMAIN}, http://starship.{$ROOT_DOMAIN} {

   # 3. In the web and API sites, send one visitor address and the real scheme:
   	reverse_proxy web:3000 {
   		header_up X-Forwarded-For {client_ip}
   		header_up X-Forwarded-Proto https
   	}
   ```
4. **Start the tunnel last:** `dc up -d cloudflared`, after all checks that you can do locally.
5. **Keep the PC awake**, plugged in and connected while friends use it. Stop the tunnel when the evening ends: `dc stop cloudflared`.

The check of client addresses in step 8 matters even more here, because there is one proxy more. Friends reach your PC only through the tunnel, but the demo does run on your own machine: do not leave it up unattended for weeks.

## 8. Friend-safety checklist

### Before the first invitation

- [ ] **No real client data.** Only clips that you made or may share; no client names, contracts, rates or invoices. Tell your friends the same: the demo may be erased at any time.
- [ ] **Strong passwords.** Every secret is new and random, and none comes from development or `.env.example`. `SEED_PASSWORD` is used nowhere else.
- [ ] **One account for each friend.** Invite them by email from Team. Do not hand out the seeded accounts: all five share one password, and Maya is the owner. If you must share one, make it an editor or the client.
- [ ] **Sign-up is by invitation only.** The API answers `403 INVITE_REQUIRED` to anyone else; confirm it once in a private window. Cancel invitations that nobody used.
- [ ] **Lowest role that works.** Editors and client reviewers for most friends. Make nobody a second owner.
- [ ] **Platform admin is not exposed.** No admin account exists, and Caddy answers `404` for `/admin` and `/api/v1/platform/*`. If you need the console, create the admin with your own `SEED_ADMIN_EMAIL` and a strong `SEED_ADMIN_PASSWORD`, open the paths to your own address only (`not client_ip <your address>` in the `@console` matcher), turn on two-factor sign-in, and close them afterwards.

### Rate limits

- [ ] **Size `RATE_LIMIT_MAX` for the people behind one network.** Each visible tab makes about 6 requests a minute only to ask whether the workspace is still open. Clicking and playing come on top.

  | People on one network, 2 tabs each | Polling alone, per minute | Left of the default 120 |
  |---|---|---|
  | 3 | 36 | 84 |
  | 5 | 60 | 60 |
  | 10 | 120 | 0 |

  `RATE_LIMIT_MAX=600` is a reasonable start for up to ten friends on one network. It is an estimate, not a measurement. It is still a limit, so a runaway script is stopped.
- [ ] **Leave `AUTH_RATE_LIMIT=on`.** The API does not start in production without it. These limits are fixed in code and count per address: 5 sign-ups in 10 minutes, 10 password sign-ins a minute, and 100 sign-in service requests a minute. With more than five friends in one room, let them join in small groups.

### Storage, billing and email

- [ ] **Storage cap.** The 4 GB cap of step 6 is set; the Billing and storage screen shows it. The app refuses uploads beyond it. Previews are not counted: at the highest settings they take about 75 MB for each minute of 1080p video. The backup bucket counts towards the same free 10 GB.
- [ ] **R2 bill alert.** Set a usage or billing notification in the Cloudflare dashboard, and look at the bucket size once a week.
- [ ] **Billing stays a stub.** The payment providers in `packages/billing` are stand-ins, no Pay button exists, and only a webhook signed with `BILLING_WEBHOOK_SECRET` marks an invoice paid. Add no Stripe or Razorpay keys. Create no plan invoice: an unpaid one makes the workspace read-only 7 days after its due date.
- [ ] **Email limits.** 100 mails a day on Resend. Each friend costs a few mails to join, and reviews, mentions and daily digests come on top. Resend refuses mails over the limit and does not send them later; look at `email_deliveries` if one is missing. Ask friends to turn off emails they do not want in Settings.

### Backups

- [ ] **Decide whether you need any.** For a demo, a fresh seed is the simplest recovery. If friends put work into it, run `scripts/backup-postgres.sh` every night (its header shows the cron line) and prove one restore with `scripts/restore-test.sh`.
- [ ] **Know the limits.** The dump leaves out owners and access rights, so a real restore must also set up the roles and the rights of `app_runtime` again. The videos in R2 are not in any backup. Run `ANALYZE;` after a restore.

## 9. Take it down

Do this when the demo ends. An idle demo still costs money and still has open accounts. **Steps 2 to 4 delete data for good.** Read the project name and the bucket names twice.

1. Tell your friends, and close the site: `dc stop caddy` (and `cloudflared` in the fallback).
2. Delete the containers and the demo database: `dc down --volumes`. First run `docker compose ls`: the project must be the demo, never your development one.
3. Empty and delete both R2 buckets, then delete their tokens.
4. Delete `.env.production`, and `.env.tunnel` in the fallback. On a VPS, delete or reinstall the server, then end the service and switch off its renewal in the provider's panel. Turning a server off does not always stop the bill; Hetzner, for one, charges until the server is deleted [S3].
5. Delete the Resend API key, and the tunnel if you used one.
6. Remove the DNS records. Turn off the domain's renewal if you do not want to keep it.
7. Remove the three Actions variables in GitHub and the read-only package token.
8. A week later, check that no provider has sent a new bill.

## 10. What is not verified

- Nothing in this file has been run: no container, no migration, no seed, no certificate.
- Memory and transcode speed on 8 GB were not measured; the sizes come from the limits in `docker-compose.prod.yml`.
- That a one-off API container finds `node_modules/@repo/db/dist/cli/migrate.js` follows from the Dockerfile and the package's `files` list.
- Whether the GitHub packages are public.
- Whether R2 asks for a payment card before the free allowance can be used. Cloudflare's page only says that R2 must be purchased before a token can be made [S26].
- Hetzner's real availability. Its page drew no prices in the browser either, so the "not available" marks may be a fault of the page.
- Provider prices for your country, and tax.

## 11. Real-domain dry run

A rehearsal of the production Caddy setup on your own domain, before real users. It uses the repository's `Caddyfile` as it is, **not** `Caddyfile.demo`. **Nobody has run it yet.** Use a server and a database that hold nothing you care about. The order of the deploy itself is in the [checklist](DEPLOY-CHECKLIST.md#deploy-order).

### Main domain only (works today)

1. DNS only (grey cloud) `A` records for `app`, `api` and `ws`. In `.env.production` set `APP_DOMAIN`, `API_DOMAIN`, `REALTIME_DOMAIN` and `ROOT_DOMAIN`; leave `CADDY_TENANT_TLS` out.
2. To spare Let's Encrypt's limits while DNS may still be wrong, add `acme_ca https://acme-staging-v02.api.letsencrypt.org/directory` to the global block on the server only (not committed). Browsers do not trust these certificates: use `curl -k`. Remove the line and recreate Caddy when everything else passes.
3. Run `scripts/validate-caddy.sh`, then follow the checklist's deploy order and its smoke list.
4. Check that no other name is served: `curl -sS https://starship.<root domain>` (with an `A` record for it) fails in the TLS handshake.

### On demand, for workspace and custom domains: BLOCKED-ON P7-A1s

Do not start this before the API serves `GET /internal/tls-ask?domain=` and `workspace_domains` exists. Until then Caddy is told no for every name, so nothing gets a certificate.

1. Set `CADDY_TENANT_TLS=on-demand` in `.env.production`. `CADDY_TLS_ASK_URL` is needed only if the address differs from `http://api:4000/internal/tls-ask`.
2. `dc stop caddy` (the one-off check needs its fixed address), validate on the server (checklist step 6), then `dc up -d caddy`.
3. Ask the API from inside the network first: `dc exec caddy wget -S -O- 'http://api:4000/internal/tls-ask?domain=<name>'` answers `200` for an active workspace's name and a non-2xx for a made-up one.
4. A workspace's name opens with a valid certificate; a made-up name fails in the handshake (`dc logs caddy` shows the refusal).
5. A custom domain: add its DNS records, verify it in the app, then open it. An unverified one must fail in the handshake.
6. To turn it off, remove `CADDY_TENANT_TLS` and run `dc up -d caddy`. Certificates already issued stay in the `caddy_data` volume and are no longer served.

## Sources

All read on 24 December 2026.

| | Source | Page date |
|---|---|---|
| S1 | [Cloudflare: Universal SSL limitations](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/) | 2026-10-09 |
| S2 | [OVHcloud: VPS](https://www.ovhcloud.com/en/vps/) and [its configurator for VPS-2](https://www.ovhcloud.com/en/vps/configurator/?planCode=vps-2027-model2) | none shown |
| S3 | [Hetzner: cost-optimized cloud servers](https://www.hetzner.com/cloud/cost-optimized) | none shown |
| S4 | [netcup: VPS](https://www.netcup.com/en/server/vps) | none shown |
| S5 | [Hostinger: VPS hosting](https://www.hostinger.com/vps-hosting) | none shown |
| S6 | [DigitalOcean: Droplet pricing](https://www.digitalocean.com/pricing/droplets) | none shown |
| S7 | [Oracle: Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) | none shown |
| S8 | [InfoQ: Oracle halves the free Ampere A1 limits](https://www.infoq.com/news/2026/07/oracle-cloud-free-tier-limits/) (secondary) | 2026-07-03 |
| S9 | [GitHub: apply to GitHub Education as a student](https://docs.github.com/en/education/about-github-education/github-education-for-students/apply-to-github-education-as-a-student) | none shown |
| S10 | [GitHub Student Developer Pack](https://education.github.com/pack) | none shown |
| S11 | [Azure for Students](https://azure.microsoft.com/en-us/free/students) | none shown |
| S12 | [Microsoft: Basv2 VM sizes](https://learn.microsoft.com/en-us/azure/virtual-machines/sizes/general-purpose/basv2-series) | 2026-07-27 |
| S13 | [Get AI Perks: guide to the student pack](https://www.getaiperks.com/en/ai/github-student-developer-pack) (secondary) | 2026-10-26 |
| S14 | [Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/) | 2026-11-18 |
| S15 | [Cloudflare Tunnel: configuration file](https://developers.cloudflare.com/tunnel/advanced/local-management/configuration-file/) | 2026-11-10 |
| S16 | [Cloudflare Tunnel: FAQ](https://developers.cloudflare.com/cloudflare-one/faq/cloudflare-tunnels-faq/) | 2026-09-16 |
| S17 | [Cloudflare: Quick Tunnels](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/) | 2026-12-21 |
| S18 | [Cloudflare: service-specific terms](https://www.cloudflare.com/service-specific-terms-application-services/) | 2026-12-14 |
| S19 | [Cloudflare R2: pricing](https://developers.cloudflare.com/r2/pricing/) | 2026-12-15 |
| S20 | [Resend: pricing](https://resend.com/pricing) | none shown |
| S21 | [Resend: account quotas and limits](https://resend.com/docs/knowledge-base/account-quotas-and-limits) | none shown |
| S22 | [Brevo: free SMTP server](https://www.brevo.com/free-smtp-server/) and [limits of the Free plan](https://help.brevo.com/hc/en-us/articles/208580669) (search excerpts only) | none shown |
| S23 | [Google: Gmail sending limits](https://support.google.com/mail/answer/22839) and [app passwords](https://support.google.com/accounts/answer/185833) | none shown |
| S24 | [cfdomainpricing.com](https://cfdomainpricing.com/) (third-party list of Cloudflare Registrar prices) | 2026-12-24 |
| S25 | [Porkbun: domain prices](https://porkbun.com/products/domains) | none shown |
| S26 | [Cloudflare R2: API tokens](https://developers.cloudflare.com/r2/api/tokens/) | 2026-12-23 |
| S27 | [Resend: send with SMTP](https://resend.com/docs/send-with-smtp) | none shown |
| S28 | [Docker: packet filtering and firewalls](https://docs.docker.com/engine/network/packet-filtering-firewalls/) | none shown |
| S29 | [Let's Encrypt: rate limits](https://letsencrypt.org/docs/rate-limits/) | 2026-08-05 |
