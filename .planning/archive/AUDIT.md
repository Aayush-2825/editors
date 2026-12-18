# Re-baseline Audit (2026-12-09)

| Feature | Status | Gap / next change |
|---|---|---|
| Slice 2 onboarding | Present in `d5f3e2f`; live flow unverified | Preserve; verify separately. |
| Root marketing | Partial | Host split exists, no dedicated public layout; replace fake composer with `/request-access` in Slice B. |
| Projects/tasks/assets | Basic/partial | Validate complete scoping and Files lifecycle in Slice E. |
| Video review | Partial | Verify resumable upload, version lifecycle and isolation in Slice D. |
| Chat REST | Basic | Server-side access exists; mutation events not consistently canonical; publisher is fire-and-forget. |
| Chat realtime UI | Not accepted | Shared provider; join refcount precedes ACK, retry/backfill mismatch; needs live two-user test. |
| Realtime origins/read-only | Incomplete | Dev port misses 127/LAN; socket does not enforce read_only for chat. |
| Notifications/billing | Partial | Idempotency/delayed email/metering/webhook/recovery acceptance remains for Slice F. |
| DB chain/FTS | Unverified | Scratch-local migrate + API boot; preserve four GIN indexes. |

Sources read: planning docs, `AGENTS.md`, `PRODUCT.md`, full `prd_text.txt`; reference screenshots in `wesite/`. Optional Part XI remains deferred; time tracking conflicts with locked context. Dirty worktree preserved. No live acceptance claimed.