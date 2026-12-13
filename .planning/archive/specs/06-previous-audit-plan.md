## Final plan (all 4 audits incorporated) — review only, no implementation

### Audit status / evidence
- Planning/product context read: `.planning/{CONTEXT,ROADMAP,DESIGN,STATE}.md`, `PRODUCT.md`, `AGENTS.md`.
- Antigravity brain checked (`C:\Users\aayus\.gemini\antigravity\brain`, most recent relevant `...\1a7850c2-.../walkthrough.md`, 2026-12-08): confirms Phase 7/reference workflows already landed; no conflicting product direction.
- 4 background audits completed: marketing/onboarding, chat/realtime, video review/upload/share, project/assets/notifications/billing.

### Current git state (push prerequisite)
- Branch `round-1-portals-rbac`, remote `origin https://github.com/Aayush-2825/editors.git` (fetch/push).
- Dirty/uncommitted WIP across these issue areas (`.env.example`, `Caddyfile`, API chat/index, realtime, web chat/studio frame/api-client/tenant, worker, db tables/shared index; untracked `PRODUCT.md`, `todo.md`, onboarding route/components/service, marketing components, chat components, realtime-url + test, `packages/db/src/schema/relations.ts`).
- **I will not push or change code until you approve and switch agent mode.**

---

## 0) “Push initial code first” (proposed, safest)
**Recommendation: Option A (baseline snapshot).**
1. Confirm no secrets (`.env*` ignored content only; commit `.env.example` only).
2. Create `baseline/pre-issue-fixes` from current state; commit in reviewable chunks:
   - docs/config: `PRODUCT.md`, `.env.example`, `Caddyfile` (+ `todo.md` only if you want it tracked)
   - schema/shared: `packages/db/src/schema/*`, `packages/shared/src/index.ts`
   - backend: `apps/api/src/index.ts`, `apps/api/src/routes/chat.ts`, `apps/api/src/routes/onboarding.ts`, `apps/api/src/services/workspace-provisioning.ts`, `apps/realtime/src/index.ts`, `apps/worker/src/index.ts`
   - web: chat/marketing/onboarding/components, `realtime-url.ts` + test, `tenant.ts`, `api-client.ts`, `app-studio-frame.tsx`
3. Run `pnpm turbo boundaries` + `pnpm turbo run check-types lint test` (or affected-package minimum) before push.
4. `git push -u origin baseline/pre-issue-fixes`; then branch `fix/issue-batch-1` for fixes.
- **Option B:** push `round-1-portals-rbac` HEAD only, stash WIP (loses baseline fidelity). **Option C:** explicit include/exclude list you provide.

---

## 1) Marketing / onboarding page
**Evidence:** control-plane `/` renders `MarketingLanding`; tenant hosts render `WorkspaceHomeClient`. `/` is already public in `proxy.ts`. Demo form is draft-only (clipboard, explicitly not sent). No public sign-up; real onboarding is platform-admin provisioning (`/admin`) + invite acceptance (`/accept-invite`, origin-forced to tenant host, DPDP consent). Untracked `/onboarding` exists but is not public (`proxy.ts` has no `/onboarding` prefix). Marketing CSS is bespoke/hardcoded (drifts from `@repo/ui` tokens / DESIGN spacing-card rules).

**Plan**
- Keep `page.tsx` host branching and tenant isolation unchanged.
- Decide onboarding route (needs your pick):
  - **1a (protected, invite-only-consistent):** keep `/onboarding` post-auth/internal; don’t add to `PUBLIC_PREFIXES`.
  - **1b (public request-access):** add `/onboarding` to `PUBLIC_PREFIXES`, wire to a real submit path (API route + rate limit/validation) or config-gated mailto/booking URL; never imply submission when nothing is sent.
  - **1c (merge):** remove/avoid parallel `/onboarding` and route public CTA to “Request access” + “Accept invitation / Sign in”.
- CTA/content: distinct intents for agency buyer vs invited user vs client reviewer; add “How access works” matching real invite/tenant flow; keep claims honest (no pricing/checkout/testimonials/time-tracking/domain claims).
- Refactor `marketing-landing.tsx` into `components/marketing/landing/*` + typed `content.ts`; align styling to tokens/DESIGN (`4/8/12/16/24/32`, `rounded-2xl border border-border bg-[#141417]` where appropriate).
- Tests: update `marketing-landing.test.tsx`, keep `tenant.test.ts`; adjust sign-in/UI route tests if copy/links change.

---

## 2) Chat / websocket / features (highest-confidence root causes)
**Evidence-backed causes (ranked)**
1. **`apps/web/src/components/chat/quick-chat-drawer.tsx` has a likely syntax error** (`.then(...);` followed by dangling `.catch(...)`) — can break build/runtime for the drawer.
2. **Global realtime provider is disabled unless quick drawer is open**: `AppStudioFrame` sets `enabled={mode==="tenant" && Boolean(realtimeWorkspaceSlug) && quickChatOpen}`.
3. **Two disconnected socket implementations**: chat page creates its own socket; drawer uses `ChatRealtimeProvider` (different lifecycle/state/handlers).
4. **Realtime is signal-only**: server rebroadcasts `chat:refresh`/typing; no server-emitted message payload on DB writes; sender must emit after REST. Join/ack handling can leave stale state.
5. **Origin/env mismatch risk**: `getRealtimeSocketOrigin()` hardcodes `:4001` only for `localhost/*.localhost`; otherwise same-origin (matches Caddy `/socket.io*` in prod) — breaks non-`.localhost` dev hosts or deployments expecting `NEXT_PUBLIC_REALTIME_URL` (present but unused).
6. **Strict auth**: realtime requires workspace slug + Better Auth session cookie + active member + `canAccessWorkspaceChat`; client reviewers intentionally blocked.

**Current gaps:** read-state API/UI missing (`lastReadAt` unused), reply counts page-local, attachments are project-link only, no file/video/timestamp attachment UX, no message-to-task/video deep links/AI summaries, notifications created for DM/mention but no realtime notification push / email delivery pipeline, no channel admin/member sync/archive.

**Plan**
- **P0 stabilize (small):** fix drawer syntax/type issue; add chat component typecheck/test guard. Unify on one provider/hook used by chat page + quick drawer. Enable provider on tenant chat surfaces (or lazy on first mount), not only when drawer opens. Add structured `connect_error` logging/UI reason (origin, slug, auth hint) and `/health`/connection indicator.
- **P1 server-authoritative realtime:** standardize join ack (mark joined only on `ok`, retry/reset on fail). Keep DB access checks on join/typing/refresh. Emit canonical events after REST mutations (created/edited/deleted/reaction/pin) from server/service layer (or a single publish path) so delivery doesn’t depend on sender socket. Define shared event payload schema in `packages/shared`.
- **P1 config:** make origin resolution explicit/documented for dev (`*.localhost`, `127.0.0.1`, LAN) and prod (same-origin via Caddy). Use/align `NEXT_PUBLIC_REALTIME_URL` or remove ambiguity; preserve host-only cookies.
- **P2 feature gaps (map spec, no rewrite):** unread counts + `lastReadAt` update/read APIs; authoritative reply counts/permalinks; safe project/video/timestamp attachments with permission checks; search filters (sender/date/channel); channel admin (rename/archive/members/project sync) with RBAC. No client-reviewer access to internal chat.
- **P3 (defer unless requested):** file uploads in chat, message-to-task, video timestamp deep links, AI summaries, moderation/audit/compliance exports.
- **QA/tests:** two-user send/receive, reconnect, channel switch, unauthorized workspace, drawer+page consistency, mobile; realtime auth/join tests; web route tests.

---

## 3) Video review / upload / share
**Evidence:** upload reservations/multipart, versions, transcode worker, HLS rewrite/playback, comments/annotations/approvals, share links, portal isolation all exist. Gaps: no polling/refetch for queued/processing, no failure reason/retry UI, no stale reservation sweeper, no per-part retry/resume; approvals are append-only (no canonical review state); comments lack resolve/reopen/thread/edit/delete UI/API; annotation save tied to comment; `notifyOnReplies` unused; share link token only on create, no regenerate/edit metadata/access logs; `/review` is basic.

**Plan (risk-ordered)**
- **S1 (no schema):** poll/refetch while uploading/queued/processing; surface `transcodeError` + retry/requeue action; manager-only `clientDownloadEnabled` toggle; clear portal/guest download capability display; copy/open share link UX via safe metadata.
- **S2:** per-part retry/backoff + cancel/abort cleanup; idempotent completion; clearer quota/CORS/ETag errors; worker sweeper for stale reservations past `expiresAt` (abort multipart, mark expired, reconcile quota).
- **S3 (small schema):** canonical `review_status` on version/asset + decision rules; keep `video_approvals` as history; resolve/reopen comment endpoints/UI (uses existing `resolvedAt`); approval note capture.
- **S4:** lightweight task↔asset/version deliverable linkage; approval/request-changes posts activity and optionally moves task via existing workflow guards; richer `/review` filters (review state/assignee/due/client-visible).
- **S5/S6 (defer unless requested):** threaded replies + notifications, time-range comments, annotation-only saves, side-by-side compare, share-link regenerate/edit/access logs/watermark/presentation polish.
- Preserve: `client_reviewer` isolation (`isClientVisible`, client-visible comments only), download `403` unless `clientDownloadEnabled`, `originals/` vs `previews/`, quota, API RBAC.

---

## 4) Project / assignment / asset management
**Evidence:** `projects` has only basic fields; tasks have single `assigneeId`; no `project_members` table (only `projectMemberAssignments` with optional `folderName`, no role/unique, semantics mixed with folder assignment); workspace library is metadata-only `workspaceResources` (URL/size, no S3 object flow); workload aggregates counts but no capacity/estimates; `myProjectsOnly` blends assignment rows + task assignee and is client-side filtered in places.

**Plan (migration-first)**
- **S1 schema/contracts:** canonical `project_members` (or formalized assignment) with unique `(workspaceId,projectId,memberId)`, role (`primary_pm|member|watcher`), join metadata; `projects.primaryPmMemberId`; separate folder-scope assignment from project membership. Additive migration + shared Zod + relations.
- **S2 brief/intake:** extend project DTOs/UI for structured brief (objectives/deliverables/references/acceptance criteria/budget/rate/priority) — manager-only.
- **S3 team/permissions UX:** project-member management endpoints + UI (primary PM invariant, role/folder scope explicit). Define/apply one `myProjectsOnly` rule server-side in `projects.ts`/`workload.ts`; remove client-side-only filtering for scoped lists.
- **S4 tasks/workload:** optional estimate fields/reviewer; validate assignee is project member (per agreed rule); workload capacity/utilization while preserving non-manager studio-wide `403` and CSV manager-only.
- **S5 assets/library (product-scope decision):** either real S3-backed library uploads/metadata/folders/tags with quotas/audit, or unified asset model linked to projects/tasks. Reuse upload reservation/quota patterns; don’t mix with video preview semantics.
- **S6 activity:** project-scoped activity endpoint + timeline; human-readable task/project history.

---

## 5) Notifications / payment system
**Evidence:** notification tables/APIs/preferences/unsubscribe exist; chat creates DM/mention notifications. No full producer/outbox/worker delivery pipeline; no notification center UI wired (frame takes prop only). Billing has summary/invoices/webhook/manual/grace-check; worker has metering/grace functions but no scheduler. No project-level payment state.

**Plan**
- **S1 event matrix + producer:** standard service to insert notification + enqueue email/outbox idempotently. Map spec events to existing types; add additive types only with schema/shared/migration/preference support.
- **S2 call sites:** wire into chat mention/DM, video comment/approval, task assignment/status, upload complete, deadline scanner, payout/invoice state changes. Dedupe/rate-limit digests.
- **S3 delivery worker:** BullMQ immediate/digest processors honoring preferences/quiet hours/unsubscribe; outbox sweep/retry; Mailpit in dev.
- **S4 UI:** notification bell/center (read/read-all/deep links), preferences UI, activity surface.
- **S5 billing/metering hardening:** schedule daily storage snapshot + grace enforcement in worker/cron; single shared quota calculation (originals vs previews vs reservations vs deleted); keep billing owner-only and manual-provider source-of-truth unless you request real provider checkout.
- **S6 (product decision):** project-level invoice/payment/blocked state only if required; otherwise keep workspace-level billing/payout status.

---

## Cross-cutting guardrails / verification
- Preserve invariants: host-only cookies, tenant slug/origin rules, Fastify-enforced RBAC, `client_reviewer` isolation, no server-only imports into `apps/web`, no GPL `@blocknote/xl-*`, no invented pricing/claims.
- `pnpm turbo boundaries` clean; targeted package tests + `pnpm turbo run check-types lint test` before/after slices.
- Add tests for: realtime auth/origin/join/refresh, chat notification emission, review permission transitions, membership/PM invariants + `myProjectsOnly`, notification prefs/unsubscribe, billing webhook idempotency/quota/grace.
- Manual smoke: control-plane landing/onboarding, tenant sign-in, two-user chat connect/send/reconnect, upload→process→review→revise→approve + share link rules, notification bell/email, billing/payout pages.

## Suggested execution order
1. Approve git baseline push (A/B/C) and do it (after mode switch).
2. Issue 2 P0/P1 websocket fix (unblocks chat).
3. Issue 1 marketing/onboarding (public entry).
4. Issue 3 S1–S3 review flow.
5. Issue 4 S1–S3 project/membership correctness.
6. Issue 5 S1–S5 notifications + metering.
7. Defer S4–S6/Phase 3 items unless you mark them must-have.

**Decisions I need from you (reply with choices):**
1. Git push: **A / B / C** (if C, list include/exclude files). Also include `todo.md` in baseline commit: yes/no.
2. Onboarding route: **1a / 1b / 1c**.
3. Start order: **websocket first** (recommended) or different.
4. Must-have now vs defer: Issue 3 S5–S6, Issue 4 S5 unified asset manager, Issue 5 S6 project-level payment status, chat Phase 3 items.  

After you review/answer, switch to an implementation-capable agent mode and I’ll execute this plan.