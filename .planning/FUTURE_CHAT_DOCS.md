# FUTURE_CHAT_DOCS.md — Phases 5 & 6 (parked; do not read or build before Gate 1)

## Reconciliation addendum (22 Dec 2026)

`MASTER-EXECUTION-PLAN.md` decides phases, PR grouping, branches, migration numbers and, in its §5, the lock order. **Where the text below disagrees with it, it wins.** ARCHITECTURE and ROADMAP still name this file, so it stays. Chat is built from `CONVERSATIONS-PLAN.md` in **Phase 6**, scripts from `SCRIPTS-V2-PLAN.md` in **Phase 4**; where they differ from this file, they win. Still parked and only here or in those two plans: workspace documents and wiki, server-side link previews (needs SSRF protection), AI features, huddles, scheduled messages.

---

Authoritative sources when these phases start: this file + ARCHITECTURE.md v1.1 + CONTEXT.md decisions #1–#7. The original chat spec (`archive/chat-spec.txt`) is background only; where it conflicts with this file, this file wins.

## Chat (Phase 5)

### Scope
Team Chat (internal channels, DMs) and Client Chat (separate surface, client-visible only). Messages are a **projection of work, not a second source of truth**: references (project, task, deliverable, version+frame, comment) store IDs only (invariant 16) and re-check access at render and at send.

### Fixed rules
- **Identity:** Client Chat shows staff as name + role only (D1).
- **Ordering & dedupe:** per-conversation `seq` assigned in the insert transaction; client sends `client_message_id` (unique per conversation) → idempotent retries.
- **Read state:** `last_read_seq` per member per conversation (watermark), not per-message flags.
- **Composer:** TipTap 3 with the pinned versions in ARCHITECTURE §10.1; store TipTap JSON + `plain_text`.
- **Realtime:** Socket.IO rooms per conversation; membership change → `permission_epoch++` and eviction (ARCHITECTURE §5.8).
- **Links:** server-side link previews with SSRF protection (block private/loopback/link-local ranges, redirects re-validated, size/time caps).
- **Search:** Postgres FTS filtered by access **in SQL**.
- **Deletion:** tombstones; GDPR export/erasure path.
- **read_only:** posting blocked; reading allowed (allowlist, ARCHITECTURE §5.7).
- **Rate limits:** per user per conversation; attachments counted against storage quota.
- **Gate-1 coupling removed (D15):** only in this phase may the system auto-create project channels, post review events into chat, and offer task threads.

### Trimmed first release
Channels, DMs, threads, mentions, reactions, reference cards, unread badges, search. Defer: AI summaries/features, huddles, scheduled messages.

### Acceptance (additional)
Client never sees internal channel names or staff emails; revoked member loses socket within 5 s; duplicate send with same `client_message_id` yields one message.

## Docs & Scripts (Phase 6)
BlockNote ≥ 0.39 (MPL packages only; no `@blocknote/xl-*`), Hocuspocus on `/yjs`, four custom blocks, `script_comments` relational, script approval goes through Review Request machinery (a script version is a reviewable object with the same decision rules — no instant "Approved" toast). Doc skeletons in project templates are introduced here, not earlier.
