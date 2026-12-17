# Deploy checklist

Checks that CI cannot make: they need real infrastructure (R2, SMTP, a second realtime node, the Caddy proxy chain). Tick each one on staging before the first production deploy that depends on it, and record the date and who ran it. Add new items here when a milestone finds one.

## Production configuration (before deploy)

- [ ] **R2 CORS** (before A7a deploys): the bucket's CORS rule allows `PUT`, `POST`, `DELETE`, `GET` and `HEAD` from the app origins, allows the `Content-Type` header, and exposes `ETag`. Multipart create and abort are `POST` and `DELETE`; without them uploads fail at the preflight.
- [ ] **`BILLING_WEBHOOK_SECRET`** is set. The API refuses to start in production without it, and the webhook answers `401` to any delivery that is unsigned, badly signed or outside the ±5 minute timestamp window (A9).
- [ ] **`BETTER_AUTH_SECRET`** is at least 32 characters and differs from staging.
- [ ] **`AUTH_RATE_LIMIT`** is unset or `on`. The API refuses to start in production with `off` (A9).
- [ ] **Cookies**: `NODE_ENV=production`, so session cookies carry `Secure` and the `__Secure-` prefix. They are host-only (no `Domain=`): check in the browser that a session cookie set on the control plane is not sent to a workspace host.
- [ ] **Trusted proxy hops**: `TRUST_PROXY` names the proxy hops in front of the API (Caddy and the web container; see the A9 notes below). Never `true`.

## Staging runs

- [ ] **One real R2 upload** (R2, not MinIO or RustFS; CI uses a fake): a part over 32 MiB; `ETag` is readable by the browser; the `POST` and `DELETE` preflights pass; `HeadObject` reports the expected content type; abort deletes the object.
- [ ] **Real BullMQ and SMTP**: an event goes outbox → relay → email consumer → SMTP and arrives; its `email_deliveries` row ends `sent`; a duplicate delivery of the same event sends nothing; the nightly reconciliation marks a row stuck in `sending` as `unknown` and does not resend it.
- [ ] **`pnpm events:replay` on non-empty data**: a dry run first and read its counts; then the real run; then a second real run that changes nothing (consumers are idempotent).
- [ ] **Live realtime eviction** with a real auth handshake across two realtime instances: a member connected to each instance is disconnected on removal and on role change, and leaves the project's chat-channel rooms when their grant or assignment is removed.
- [ ] **Client IP through the proxy chain** (A9): from two different networks, the API sees two different client IPs (check the `auth.session.created` audit rows' `ip_address`). A forged `X-Forwarded-For` sent by the browser does not appear. If every request shows the same address, all users share one rate-limit bucket.
- [ ] **Rate limits** (A9): six magic-link requests for one address inside 15 minutes; the sixth gets `429 RATE_LIMITED` with `Retry-After`, and only five emails arrive.
- [ ] **Unsigned billing webhook** (A9): `POST /api/v1/webhooks/billing/manual` without a signature gets `401 INVALID_SIGNATURE` and changes nothing.
