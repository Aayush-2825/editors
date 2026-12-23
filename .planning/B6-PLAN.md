# B6 plan: Send to client, guest review, share registry, Deliver

## Reconciliation addendum (22 Dec 2026)

`MASTER-EXECUTION-PLAN.md` decides phases, PR grouping, branches, migration numbers and, in its §5, the lock order. **Where the text below disagrees with it, it wins.**

| Below | Now |
|---|---|
| §9, separate PRs | **B6a** is in **C0** (slot `0022`), with B7d and SV1b, its own PR; B6b, B6c, B6e, B6f, B6h are commits of **P2-A** (slot `0024`); B6d, B6e web and B6g of **P2-B** |
| §6.6 insertion "written once in STORYBOARDS-PLAN" | the one line is MASTER §5. The PR LO0 is dropped |
| `FOLDERS-V2-PLAN.md` | `FOLDERS-V2-AND-HIERARCHY-PLAN.md`. No share scope covers a container or a raw folder |
| portal look, share dialog | DESIGN_SYSTEM §12; clients see folders from `GET /portal/hierarchy` |

**Still valid:** schema of §2, leak rules of §3, routes of §5, races and tests of §8.

---

Planning only. Base: `origin/main` at `a76eb1cd7d2711a23c0a327cfedd5b907eab15be`. The plan PR is `docs/plan-pack-1`.

B6 ships as separate PRs, each built from the latest `origin/main` (§9):

1. **B6a**: guest sessions, per-link cookie, argon2 passcodes.
2. **B6b**: guest verification code, guest decisions, revoke semantics.
3. **B6c**, **B6d**: the Send to client command; its dialog.
4. **B6e**: share registry.
5. **B6f**: Deliver (F8) and audited downloads.
6. **B6g**: portal and guest shells, 390px, the portal's review block.
7. **B6h**: visibility and audience clean-up.

Sources: ROADMAP B6 and its follow-up lines, ARCHITECTURE F6, F7, F8, §5.8 and D10, B3-PLAN §11, `.planning/CLIENT-SCOPE.md` M3. Everything in the audits below comes from reading the code at the base SHA. Nothing was run.

---

## 1. Current state

### What exists

| File | What it does | Verdict |
|---|---|---|
| `apps/api/src/routes/share-links.ts` (792 lines) | Staff list, create, revoke; guest view, entry, playlists, comments, decisions, download | split into staff and guest files; list contract kept |
| `apps/api/src/commands/share-links.ts` (146), `commands/guests.ts` (94) | Create and revoke with audit and outbox; guest entry with the cap of 20 new addresses per link per hour | kept |
| `packages/db` `share_links` | Typed scope columns with `share_links_scope_check`, `status`, `last_opened_at`, `row_version` | extended |
| `packages/db` `guest_identities` | One per link and email; `verified_at`, `otp_hash`, `otp_expires_at`, `otp_attempts` | the OTP columns must not be used (D10) |
| `apps/api/src/commands/reviews.ts` | Request, decide, cancel, amend; accepts `guestEmail` seats; decides as a guest | reused |
| `packages/authz/src/rules/actions.ts` | A guest decides with `can_approve` and a verified email (`link_permission`, `email_unverified`) | reused; the fact comes from the session |
| `packages/events` | `share_link.created`, `share_link.revoked`; Inbox kind `send_to_client_ready` | extended |
| `apps/web`: `components/review/share-dialog.tsx`, the folder dialog in `project-videos-panel.tsx`, the create dialog in `project-shares-panel.tsx` | Three dialogs that create links | one |
| `apps/web/src/app/portal`, `app/share/[token]` | Portal home and version page; share page | shells and mobile |

### What is missing or wrong

1. **Sending to a client is three calls**: visibility, client-stage request, share link. A failure in the middle leaves a visible version with no request. #73 joins the first two with `makeClientVisible`.
2. **One guest cookie for every link**: `codec_guest_review`, `Path=/` (`share-links.ts:64`). Opening a second link signs the guest out of the first.
3. **The session lives only in the signed cookie** (7 days, with name and email in it). A guest session cannot be revoked or bound to a verification.
4. **The passcode is SHA-256 salted with the link id, compared with `!==`** (`share-links.ts:78`, `:567`).
5. **No code is ever sent**, so no guest can decide (`email_unverified`).
6. **The decide transaction does not read the link again.** A link revoked between `authorize` and commit still admits the decision (ROADMAP).
7. **`last_opened_at` is never written** and the list omits it, along with `label` and `status`.
8. **A link can be created over nothing**: no `422 EMPTY_SCOPE`.
9. **The raw token is gone after creation** (only `token_hash` is stored). "Reuse the active link" (F6) cannot email or copy a link nobody can rebuild. This shapes §2.2.
10. `…/visibility` and `…/download-access` take no `expectedRowVersion`.
11. The download URL lives 900 s; ARCHITECTURE §5.8 allows 5 minutes.
12. An editor can send `isClientVisible` on upload and have it ignored or refused, depending on the route.
13. Three red or pending tests wait here: `gate1-scenario.integration.test.ts:301` (Inbox), `:362` (guest approval), `:377` (deliver).

---

## 2. Schema

Migrations from `drizzle-kit generate`, next free numbers.

### 2.1 `guest_sessions` (B6a)

| Column | Rule |
|---|---|
| `id` | text UUID with the D18 `CHECK` |
| `workspace_id`, `share_link_id` | composite FK to `share_links (workspace_id, id)`, cascade |
| `guest_identity_id` | composite FK `(workspace_id, guest_identity_id)`, cascade |
| `token_hash` | SHA-256 of 32 random bytes, unique |
| `verified_at` | set by the right code in **this** session |
| `otp_hash`, `otp_expires_at`, `otp_attempts` | `CHECK (otp_attempts BETWEEN 0 AND 5)`; hash and expiry are both null or both set |
| `otp_last_sent_at`, `otp_sends` | resend limit |
| `expires_at`, `revoked_at`, `last_seen_at`, `created_at` | `expires_at` at most 7 days after creation |

Index `(workspace_id, share_link_id) WHERE revoked_at IS NULL`.

The OTP columns and `verified_at` on `guest_identities` stay and are never written or read. Dropping them is a destructive step for a later migration that needs an explicit yes.

### 2.2 `share_links` additions (B6a, B6c)

| Column | Why |
|---|---|
| `passcode_algo text` `CHECK IN ('sha256','argon2id')`, default `'sha256'` for old rows, null when there is no passcode | verify old links, rehash on the next right entry |
| `token_key_id text` null | set when the token is **derived**: `base64url(HMAC-SHA256(key, link id))`. The email worker and "Copy link" rebuild the URL without a stored token. Null for old links, whose token cannot be rebuilt |
| `archived_reason` | not added: `status` and the audit row are enough |

The key is a new secret in its own variable, not the cookie secret, and `token_key_id` names it so it can be rotated: old links keep their key until revoked. The secret never reaches a log, an event or a response.

### 2.3 Other

- `deliverables.delivered_at` exists; B6f adds nothing.
- `NOTIFICATION_TYPES` gains `delivered`; `OUTBOX` types in §6. No table change.

**New schema objects, complete list:** table `guest_sessions` with its index and `CHECK`s; columns `share_links.passcode_algo` and `share_links.token_key_id`, with one `CHECK`.

---

## 3. Authz

### New actions

| Action | Resource | Who |
|---|---|---|
| `send_to_client` | version | owner, PM. Implies, and is checked together with, `set_client_visible`, `request_review_client` and, when a link is needed, `share_link_create` |

`deliver` (deliverable, task) exists with no route; B6f gives it one. `change_audience` exists with no route; B6h gives it one.

| Action | Owner / PM | Editor | Scriptwriter | Client | Guest |
|---|---|---|---|---|---|
| `send_to_client` | yes | no | no | no | no |
| `share_link_create`, `share_link_revoke`, `view_share_links` | yes | no | no | no | no |
| `approve`, `request_changes` | seated, not the uploader | never | never | seated, client stage | link `can_approve`, **this session** verified, email seated on the open client-stage request |
| `comment` | yes | yes | yes | yes | link `can_comment` and a name; the address is shown to staff as "unverified" until a code is entered |
| `download` | yes | yes | yes | version allows it | link `can_download` and the version allows it |
| `deliver` | yes | no | no | no | no |
| `change_audience` | yes | no | no | no | no |

### Audience rules

- A link is a ceiling: link permission **and** version flag **and** seat.
- A guest sees only client-visible versions in the link's scope, client-stage status words and client-audience comments. The existing projections do this; B6 adds no field to them except `verification` (§5.2), which describes the guest's own session.
- **Guests never learn who else was invited**: no list of seats, no "this address is not a reviewer". A verified guest without a seat simply has no decide action (`not_assigned_reviewer`, hidden control).
- Guest email addresses are shown to owners and PMs only. Editors see "Guest" and the display name.
- The registry never returns a token. Copy link is a separate call (§5.4) for holders of `share_link_create`, audited.
- Client contacts get the portal link; guests get the share link. Neither email names an internal person beyond the sender's name, nor any internal status.
- **Archived deliverables** (ROADMAP asks B6 to decide): hidden from clients and links (Q4). The B2c test that pins today's behaviour flips.

### Matrix rows

`send_to_client` for each role; guest `approve` with: no verification (403 `email_unverified`), verified in another session (403), verified without a seat (403), link without `can_approve` (403 `link_permission`), revoked link (404); archived deliverable for client and guest (404); `change_audience`.

---

## 4. Lock order

B6 adds one insertion to ARCHITECTURE §6.6, between assignments and deliverables: `share_links → guest_identities → guest_sessions`. The whole line is written once, in `STORYBOARDS-PLAN.md` §4, and amended by PR **LO0** there; no B6 PR edits §6.6.

| Route | Locks, in order |
|---|---|
| guest entry | `share_links` FOR UPDATE (today) → identity → insert session |
| request a code, verify a code | `share_links` FOR SHARE → `guest_sessions` FOR UPDATE |
| guest decide | `share_links` FOR SHARE, re-check status, expiry and `can_approve` → `guest_sessions` FOR SHARE, re-check `verified_at`, `revoked_at` → then today's chain |
| revoke a link | `share_links` FOR UPDATE → its `guest_sessions` (ascending id) |
| delete a link | `share_links` FOR UPDATE → its `guest_sessions` (ascending id) |
| send to client | seat users' members → grants → users → project (FOR SHARE, as `request` today) → the reusable link, if any, FOR UPDATE → `deliverables` → open `review_requests` → `versions` → `tasks`. A **new** link row is inserted after the deliverable is locked: inserting it earlier takes a key-share lock on the deliverable that two senders could not both upgrade |
| deliver | `deliverables` → `versions` → `tasks` |
| change audience | `versions` FOR SHARE → the `comments` row and its replies, ascending id |
| list, copy link | none |

**Cascade.** Deleting a deliverable or project cascades into `share_links`, so both commands lock the affected link rows themselves, each with its own race test. The two go forward in the one line (MASTER §5; the numbers are positions in it):
- **project deletion:** `workspace_members → projects` FOR UPDATE `→ share_links` FOR UPDATE `→ deliverables → tasks` (`projects` 7 → `share_links` 13, then on).
- **deliverable deletion:** `share_links → deliverables` (13 → 19).

### Race tests

| Race | Must hold |
|---|---|
| guest decide × link revoke | revoke first: 404 and no decision row; decide first: the decision stands and the session is revoked after |
| guest decide × link expiry edited, × `can_approve` removed | the same, both orderings |
| two wrong codes at once on attempt 4 | attempts end at 5, never above; the code is dead |
| the right code × a resend | one winner; the old code is dead once the new one is stored |
| two sends of one version | one 201, one 409 `REQUEST_ALREADY_OPEN`; one request, one new link at most |
| send × newer version ready | the request lands on the version named, or 409 `STALE_RESOURCE` |
| deliver × reopen, deliver × new upload | a delivered deliverable refuses the upload (D7) |
| delete deliverable × guest decide | no deadlock; one wins |

---

## 5. API contracts

| Method, path | Authorize | Success | Errors |
|---|---|---|---|
| `POST …/videos/versions/:versionId/send-to-client` **new** | `send_to_client` | 201 | `CLIENT_RECIPIENT_REQUIRED` 422, `REVIEWER_NOT_ELIGIBLE` 422, `REQUEST_ALREADY_OPEN`, `STALE_RESOURCE`, `INVALID_TRANSITION` 409 |
| `GET …/share-links` (+ optional `status`, `scopeType`) | `view_share_links` | 200 | |
| `GET …/share-links/:id` **new** | `view_share_links` | 200 | |
| `GET …/share-links/:id/url` **new** | `share_link_create` on its scope | 200 | `LINK_URL_UNAVAILABLE` 409 for old links |
| `PATCH …/share-links/:id` **new** | `share_link_create` on its scope | 200 | `STALE_RESOURCE` |
| `POST …/share-links` | unchanged | 201 | **`EMPTY_SCOPE` 422** |
| `DELETE …/share-links/:id` | unchanged | 200 | unchanged |
| `GET /api/v1/share/:token` | adds `workspaceStatus`, `active` or `read_only` (a late bill shows as `active`), and `canComment` and `canDecide` (P3-A1): what the link offers its visitor. True only for a review link with that permission, while it shows a version and the workspace takes changes. Says nothing of who was asked; `requiresGuestEntry` and `verification` name the step still missing | 200 | unchanged |
| `POST /api/v1/share/:token/guest` | unchanged body | 200 | unchanged |
| `POST /api/v1/share/:token/verification` **new** | guest session | 202 | `CODE_RATE_LIMITED` 429 |
| `POST /api/v1/share/:token/verification/confirm` **new** | guest session | 200 | `CODE_INVALID` 422, `CODE_EXPIRED` 410, `CODE_LOCKED` 429 |
| `POST …/deliverables/:id/deliver` **new** (F8) | `deliver` | 200 | `INVALID_TRANSITION`, `STALE_RESOURCE` 409 |
| `PATCH …/comments/:id/audience` **new** (B6h) | `change_audience` | 200 | |
| `PATCH …/versions/:id/visibility`, `…/download-access` | unchanged | 200 | **`expectedRowVersion` required** |

### 5.1 Send to client

```ts
// Idempotency-Key required
{
  expectedRowVersion: number,
  clientUserIds: string[],      // 0..20, from #73's candidates, stage=client
  guestEmails: string[],        // 0..10, lower-cased by the server
  message?: string,             // up to 2000, matches #73's CHECK
  dueAt?: string,
  link?: { passcode?: string; expiresAt?: string; canComment: boolean; canDownload: boolean },
}
// 201
{ reviewRequest, version, task, shareLink: { id, reused: boolean, url: string } | null }
```

One transaction: `is_client_visible = true`, client-stage request with `is_final = true` and its seats, the link when there is a guest, audit rows, `delivery.sent_to_client`. It calls the same `requestReview` command with #73's `makeClientVisible`, so seats, rules and errors are the same code.

**Reuse:** an active, unexpired link with the same scope (this deliverable), mode `review`, the same three permissions and no passcode change, and a non-null `token_key_id`. Otherwise a new link. The response says which.

A version that is already client-visible and has no open request can be sent again. `internal_approved` is still required first, as today.

### 5.2 Verification

- Six digits from a CSPRNG, argon2id hash, 10 minutes, 5 attempts, then the code is dead. One mail per 60 s, five per session per day, and the existing IP limit.
- The answer to `verification` is always 202 with the same body, whether or not the address has a seat.
- The share view gains `verification: { email: string; verified: boolean }` for the caller's own session, so the page can offer "Enter your code to approve".
- Cookie: `cs_guest_{linkId}`, opaque token, `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/api/v1/share/{token}`. Name, email and verification are read from the row. Old `codec_guest_review` cookies are ignored: guests enter their name once more. Say so in the release note.
- Guests without a session keep view access to links without a passcode, as today.

### 5.3 Revoke semantics (§5.8)

In one transaction the link is revoked and every session gets `revoked_at`. From the next request: view, playlist, comment, download and decide answer 404. Signed media URLs already issued live out their time: playlists and segments at most 15 minutes, downloads at most 5 (the TTL drops from 900 to 300 s). A revoked link never comes back; make a new one. Open review requests stay open, and the dialog says how many guest reviewers lose access.

### 5.4 Registry item

```ts
{ id, label, scope: { type, name, projectId, projectName }, mode,
  status: "active" | "expired" | "revoked", canComment, canApprove, canDownload,
  hasPasscode, expiresAt, createdBy: string | null, createdAt, lastOpenedAt, revokedAt,
  guestCount: number, rowVersion, _perm }
```

Every field of today's list stays (#71). The detail adds guests: `{ name, email, verified, lastSeenAt }`, for owners and PMs. `last_opened_at` is written at most once per 5 minutes per link, without touching `row_version`.

### 5.5 Errors and fixed web copy

| Code | Copy |
|---|---|
| `EMPTY_SCOPE` | Nothing here is visible to the client yet. Share a version with the client first. |
| `CLIENT_RECIPIENT_REQUIRED` | Choose a client contact or add an email address. |
| `LINK_URL_UNAVAILABLE` | This link was made before links could be copied again. Create a new one. |
| `CODE_INVALID` | That code is not right. Check the email and try again. |
| `CODE_EXPIRED`, `CODE_LOCKED` | That code no longer works. Send a new one. |
| `CODE_RATE_LIMITED` | A code was sent a moment ago. Try again in a minute. |

---

## 6. Events, audit, notifications

| Event | Payload (ids only) | Effect |
|---|---|---|
| `delivery.sent_to_client` **new** | request, version, deliverable, project, `shareLinkId`, `guestSeatIds` | email to client seats (portal link) and guests (share link, rebuilt from `token_key_id`) |
| `deliverable.delivered` **new** | deliverable, project | "Final files ready" to client contacts with a grant, and to guests who decided |

- **The verification code has no event**: it must not sit in the outbox. The API sends that mail itself, with an `email_deliveries` row that stores no body.
- **Action-required Inbox kinds keep the actor** (ROADMAP): `send_to_client_ready` is delivered to the acting PM too, and the project's assigned PMs are added to the owners. This turns the test at `:301` green. The exclusion stays for every other kind.
- Guests get email only as reviewers on a request or as deciders. Every guest mail has a "stop these emails" link that sets a flag on the identity. No digest.
- Email stays at most once. A failed send shows in the registry as "Email not delivered" from `email_deliveries`.
- Audit: `version.sent_to_client`, `share_link.url_copied`, `share_link.updated`, `guest.verified`, `deliverable.delivered`, `asset.download_authorized` (F8: every original download by a client or guest), `comment.audience_changed`.

---

## 7. Web

- **Send dialog** (B6d). The primary action of a version that is `internal_approved`, for owners and PMs. Fields: client contacts (from #73's candidates, tagged `Client`), email addresses, message, due date. A collapsed "Link settings" section appears once there is an email address. A fixed line lists what will happen: "The client will see v3. It stays visible after a cancel." Submit: "Send to client". After success: who was emailed, and Copy link.
- **Guest reviewers** appear in B3c's picker only here, not in the general request dialog.
- **Guest page.** Watch without an account; name and email before commenting; the code only when pressing Approve or Request changes. The order is verify, then decide, so nothing is lost: the pressed action opens after the code.
- **Shares section** (HUB-PLAN §7): table with scope, status, permissions, last opened, expiry, created by; row menu Copy link, Edit, Revoke. Edit changes label, expiry, passcode and permissions only.
- **One `ShareDialog`** replaces the three. This ends the documented `@repo/ui` deferral for the share dialog.
- **Shells** (B6g): `ClientPortalShell`, `GuestShell` and `PlatformShell` move into route `layout.tsx` files. Portal home leads with "Ready for your review" (DESIGN_SYSTEM §6.7). 390px: player, comments and decide reachable with one thumb; 44px targets.

| State | What shows |
|---|---|
| Revoked or unknown link | one page, same words for both: "This link is not available." |
| Expired link | "This link has expired. Ask the studio for a new one." |
| Wrong passcode | inline error; attempts limited by the server |
| Request closed while typing the code | "This review is closed." with the current status |
| Read-only workspace | watching works; comment and decide are disabled with a neutral line that does not mention billing |

---

## 8. Test plan

Failing first; exact status codes.

**API, oracle**
- For every combination of link permission, session state (none, named, verified, verified in another session, revoked) and seat (none, pending, decided, ineligible), the guest's `_perm.actions` equals what the matching command answers.
- The registry, unpaged, equals every link of the caller's workspace with the derived status; the project filter equals the links whose scope is in that project.
- Reuse: a table of link differences, each with the expected `reused` value.

**API, leak**
- Guest and client responses with an internal request, internal comments, sibling versions and other guests present: none of it, no other guest's name or address, in view, comment, decide, verification and error responses.
- `verification` answers the same status, body and timing class for a seated and an unseated address.
- The token, the code and the signing key appear in no log line, event payload, `email_deliveries` row or registry response.
- Editor and scriptwriter: 403 on the registry; no guest email in version, comment or decision responses.
- Revoked: view, master and variant playlist, comments, decide, download each answer 404 for an existing session.

**API, behaviour**
- Send: every part rolls back when a seat is refused; visible flag, request, link, audit and one event on success; replay with the same key returns the same link.
- Two links in two tabs keep two sessions.
- Old SHA-256 passcodes still work once and are then argon2id; a wrong passcode takes the same code path.
- OTP: expiry, attempt limit, resend limit, code from another session.
- Deliver turns the task delivered, stamps `delivered_at`, notifies; a download by the client writes its audit row.
- Gate 1 scenario steps 7, 9 (guest variant) and 10 turn green.
- Constant query counts: registry 1 and 50 links, detail 1 and 50 guests.
- Route inventory (the two verification routes are public-token class), tenant fuzz, matrix, migration.

**Race tests:** §4, both orderings forced.

**Mutation checks** (scratch copy; each must turn a test red)
1. Remove the link re-check inside decide.
2. Read `verified_at` from the identity instead of the session.
3. Drop the seat check for a verified guest.
4. Drop the session update from revoke.
5. Drop `EMPTY_SCOPE`.
6. Compare the passcode against the old hash without rehashing; accept any algorithm.
7. Return 404 for an unseated address in `verification`.
8. Reuse a link with different permissions.
9. Insert the link before locking the deliverable (the deadlock test must fail).

**Web**
- Dialog: defaults, required recipient, link settings only with an address, success list, each error copy.
- Guest page: code asked only to decide; the pending action resumes; closed request; no decide control without `_perm`.
- Registry: each status; Copy link hidden for old links with the reason; Revoke confirms with the count.

**Manual checklist (needs a browser and a real inbox)**
1. Send to one contact and one outside address; open both mails on a phone.
2. Approve as the guest with the code; watch the PM's Inbox.
3. Revoke while the guest watches: playback stops within 15 minutes, reload fails at once.
4. Two links in two tabs; comment in both.
5. Passcode link from before the change.
6. Portal and share page at 390px, including the keyboard over the composer.

---

## 9. PR split

| PR | One concern | Contents | Depends on |
|---|---|---|---|
| **B6a** | who the guest is | `db: guest sessions`; `api: per-link guest session cookie`; `api: argon2 passcodes` | nothing open |
| **B6b** | guests deciding | `api: guest verification code`; `api: link re-check in decide`; `api: revoke ends sessions`; `web: guest decide flow` | B6a, **B3b** (decide controls) |
| **B6c** | sending | `db: derived share tokens`; `api: send to client`; `events: sent_to_client mail`; `api: empty scope`; `events: action-required keeps the actor` | B6a, **#73** |
| **B6d** | its dialog | `web: send to client dialog`; `web: one share dialog` | B6c, B3c |
| **B6e** | the registry | `api: share link detail, edit, url`; `web: shares section` | B6c, HUB1 |
| **B6f** | delivering | `api: deliver and audited downloads`; `web: deliver action, final files` | B6c |
| **B6g** | the outside shells | `web: portal, guest and platform layouts`; `web: portal review block`; `web: 390px` | B6b |
| **B6h** | visibility clean-up | `api: row version on visibility and download access`; `api: archived work hidden outside`; `api: comment audience change`; `api: refuse client visible on editor upload` | B6a |

**Contracts touched**

| Contract | Change |
|---|---|
| #67 | none |
| #71 | share-link list gains fields and two optional filters, cursor scope unchanged without them; the guest view gains `verification`; portal comments unchanged |
| #72 | none. Archived and delivered views keep their meaning |
| #73 | `makeClientVisible` and candidates are reused as they are. `send-to-client` is a new route beside `POST …/review-requests`, which stays |
| Folders v2 | a folder-scoped link must move from `folder_name` to a folder id there. B6 never builds a link on `folder_name` itself: Send uses deliverable scope |

**Parallel:** B6a with HUB1; B6h with B6c; B6f with B6e. **Serial:** B6a, B6b; B6c, B6d, B6e.

Libraries: argon2 needs a package (Node 22 has none built in). B6a compares the maintained options through their current documentation and pins one; parameters follow the OWASP minimum at the time.

---

## 10. Open questions

| # | Question | Recommended default |
|---|---|---|
| Q1 | Store sessions in a table, or extend the signed cookie? | Table: revocation, "last seen" and the OTP need a row |
| Q2 | How can a stored link be emailed or copied again? | Derive the token from a dedicated key and the link id (§2.2). The alternative, an encrypted token column, has the same key risk and one more thing to lose |
| Q3 | Does a verification last for the session? | Yes, up to 7 days, and only for that link |
| Q4 | Do clients and links still see an archived deliverable? | No. Archiving means taking it off the table; delivered work is not archived by itself |
| Q5 | Must a guest verify to comment? | No (F7). Staff see "unverified" |
| Q6 | May Send skip internal review? | No, D2 stays. A one-person studio is covered by D2's setting when it ships; until then a second manager approves |
| Q7 | Change a comment's audience after the client saw it? | Internal to client: allowed, with its replies chosen one by one. Client to internal: allowed only while no client or guest session opened the version after the comment; otherwise refused with a reason |
| Q8 | Links for scripts and boards? | Their plans add scope types; B6 keeps `scope_type` a closed list and the dialog generic |
| Q9 | Should a project or folder link keep growing as new client-visible versions appear? | Yes, as today; the dialog says so |
| Q10 | Custom sender name on client email? | The workspace name, with the product's address. Own domains are in DASHBOARDS-CUSTOMISATION-PLAN |

**Risks**

- B6a signs every current guest out once.
- The derived token makes one secret worth every link made after it. It lives only in the API and the worker, is rotated by key id, and a leak is answered by revoking links with that key id.
- A guest decision is the first write by someone without an account that moves a request and can create an earning (D6). Hence the re-check under lock and three mutation checks on it.
- Email delivery decides whether a client ever sees the work. The registry must show a failed send.

## 11. Deferred items

| Item | Goes to |
|---|---|
| Expiry job for requests | after Gate 1 (B3-PLAN Q7) |
| Request-files links | after launch (scope §3) |
| Watermark on client playback | after launch; forensic marking is not planned |
| Magic link instead of a code | later |
| Link view analytics beyond last opened | later |
| Dropping the unused OTP columns on `guest_identities` | a later migration with an explicit yes |
