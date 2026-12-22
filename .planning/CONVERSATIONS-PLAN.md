# Conversations plan: mentions, then chat

## Reconciliation addendum (21 Dec 2026)

`MASTER-EXECUTION-PLAN.md` now decides order, branches, migration numbers and the lock order; `FOLDERS-V2-AND-HIERARCHY-PLAN.md` decides both trees; `CANVAS-MODE-PLAN.md` the canvas. **Where the text below disagrees with them, they win.** Part A is built in **P4-B** (migration 0028), part B in **Phase 6** (0030). CV0 shipped as #75.

| Below | Now |
|---|---|
| §7B "`/chat` and the Hub's Chat section" | `/chat` and the **right-side drawer** of a Production Project, over `Normal` and `Canvas`. The socket opens with the drawer |
| Part A "after Gate 1" as its own chunk | with the scripts screens, so mentions work on scripts from the first day |
| §4B pointer to STORYBOARDS §4 | MASTER §5; `channels` and `messages` stay outside the order |
| §5B `POST /references/resolve` | the same route, built in P4-A |
| §9 PR split | commits of P4-B, P6-A and P6-B |

**Still valid:** who may be mentioned, one refusal for unknown and invisible people, the bridge, the message log, references checked twice, all of §3B, and Client Chat as its own surface. The drawer is for staff only: clients and guests never mount the staff chat provider or its socket.

---

Planning only. Base: `origin/main` at `a76eb1cd7d2711a23c0a327cfedd5b907eab15be`. The plan PR is `docs/plan-pack-1`.

Two parts, months apart:

- **Part A, Conversations v1** (scope chunk C6): mentions on review comments, the "discuss this" bridge, digests. PRs **CV0** to **CV4**.
- **Part B, channels, DMs and Client Chat** (C9): a rebuild of the legacy chat against `FUTURE_CHAT_DOCS.md`. PRs **CH1** to **CH7**.

ARCHITECTURE D15 keeps chat outside Gate 1. Part A may start after Gate 1; Part B after Scripts and Storyboards (scope §10). One thing is urgent and has no gate: **CV0** closes a leak in the chat that is live on `main`.

Sources: `.planning/CLIENT-SCOPE.md` M6 and M8 (it arrives in its own docs PR), `FUTURE_CHAT_DOCS.md`, `FUTURE_REVIEW_PRO.md`, ARCHITECTURE F4, F10, §5.8, D1, D9, Invariant 16. Everything in the audits below comes from reading the code at the base SHA. Nothing was run.

---

## 1. Current state

### What exists

| File | What it does | Verdict |
|---|---|---|
| `apps/api/src/commands/comments.ts` | Comments with audience (D9), one-level replies, TipTap JSON plus `plain_text` | extended in part A |
| `packages/events/src/catalogue.ts`, `consumers/inbox.ts`, `email.ts`, `access.ts` | Outbox events, Inbox rows re-checked with `authorize(view)`, email, socket eviction | the only path for new notifications. **No `comment.created` event yet**, though F4 names it |
| `apps/worker/src/digest/*` | 08:00 UTC deadline email | replaced by one daily digest |
| `packages/db` `notification_preferences` | `email_mentions`, `email_daily_digest`, quiet hours (nothing reads a time zone) | extended |
| `apps/api/src/routes/chat.ts` (931 lines) | Ten routes, below | rebuilt |
| `packages/db` `channels` (1249), `channel_members` (1281), `messages` (1310), `message_reactions` (1434) | See below | evolved in place |
| `packages/db/src/chat-access.ts`, `packages/shared` `canAccessChatChannel` | Who may open a channel: DM by membership, project channel by assignment or task | the rule stays, moves into `authorize` |
| `apps/realtime/src/index.ts` (309–390) | `channel:join`, `channel:leave`, `chat:typing`, `chat:refresh`; Redis fan-out on `codec:chat-events`; eviction on access change | kept in shape, payloads change |
| `apps/web/src/app/chat/page.tsx`, `components/chat/chat-realtime-provider.tsx` | The page; hidden from the rail by a flag | rebuilt on `@/components/ui` |

Legacy routes: `GET` and `POST /channels`, `POST /dms`, `GET` and `POST /channels/:id/messages`, `POST /channels/:id/read`, `PATCH` and `DELETE /messages/:id`, `POST /messages/:id/reactions`, `POST /messages/:id/pin`.

### What is missing or wrong

1. **A mention in a project channel goes to people who may not open that channel.** `POST …/messages` (`chat.ts:647` onward) looks through **every** staff member of the workspace for `@name` in the text. The only filter is the role (`canAccessWorkspaceChat`). Someone outside the project gets a notification and an email with the channel's name and the first 140 characters of the message. The same holds for a private project's name. Found by reading; needs a failing test first.
2. The match is by text: "@Sam" notifies every Sam, and "@samples" does too.
3. Attachments are `{ title, url, … }` **sent by the browser** and shown to others as sent (breaks Invariant 16; a link can say one thing and open another).
4. Notifications go out directly from the request, not through the outbox: a failure after the insert loses them, a retry sends them twice.
5. No idempotent send: a repeated request makes a second message.
6. Order is `created_at`; the cursor is a time plus an id. Two messages in one instant, or a late commit, can be skipped by a reader who polls.
7. Read state is a time (`last_read_at`), with the same flaw.
8. Plain text only; no reference to work; no search inside chat; no rate limit per channel.
9. Chat permissions are workspace actions (`send_message`, `manage_channels`, `moderate_messages`) plus a helper outside `authorize`, so `_perm` cannot describe a channel.
10. There is no client side of chat. Clients are refused everywhere, which is right today.
11. Comments know nothing of mentions: "@Sam" in a review comment is text.

---

# Part A: mentions, the bridge, digests

## 2. Schema (part A)

Migrations from `drizzle-kit generate`, next free numbers.

| Object | Rule |
|---|---|
| **`comment_mentions`** (CV1) | `workspace_id`, `comment_id` (composite FK, cascade), `user_id` (FK), `created_at`; primary key `(comment_id, user_id)`; index `(workspace_id, user_id, created_at)` |
| `comments.about_comment_id` (CV3) | null; composite FK `(workspace_id, about_comment_id)`; `CHECK (about_comment_id IS NULL OR audience = 'internal')` |
| `notification_preferences.time_zone` (CV4) | IANA name, null means the workspace's zone (`workspaces.time_zone`, DASHBOARDS-CUSTOMISATION-PLAN §2; whichever lands first adds it) |
| `notification_preferences.digest_sent_for` (CV4) | `date` null: the last local day a digest was sent, so a retry cannot send a second |

A mention in `comments.body` is a TipTap node `{ type: "mention", attrs: { userId } }`: an id, never a name. `plain_text` holds the name as it was written, for search and email. At most 20 mentions a comment.

No preflight: new objects only.

## 3. Authz and audience rules (part A)

**No new action.** Mentioning is part of `comment_internal` or `comment_client`; the bridge needs `comment_internal`.

### Who can be mentioned

Candidates are the people who may see **that comment**, worked out on the server from the subject, the audience and the author:

| Author | Audience | May mention |
|---|---|---|
| staff | internal | staff who may `view` the version: owners, PMs, staff on the project, the task's assignee |
| owner or PM (audience control, D9) | client | the above, and client users with a grant on the project, if the version is client-visible |
| editor or scriptwriter replying in a client thread | client | the same as the row above |
| client | client | owners and PMs; staff who already wrote a client-audience comment on this deliverable; colleagues from the same client with a grant |
| guest | client | nobody: no autocomplete, "@" is plain text |

Guests are never mentionable: they have no account, no Inbox, and their address must not appear.

### Rules

- **Autocomplete and submit use one function.** A client's candidate list is therefore also the limit of what a client can learn: name and role (D1), never an email, never "there is an editor called X on this project" beyond the table.
- **A mention never grants access.** It adds no assignment, no seat, no link.
- **A mention of someone who cannot see the comment** is refused: 422 `MENTION_NOT_VISIBLE`. An id that does not exist, belongs to another workspace, or belongs to someone who was removed gives the **same** answer, so the route is not a way to look people up. The composer keeps the text. Typed names that were not picked from the list stay plain text and notify no one.
- Managers (`view_team`) typing a name that is not a candidate see "Sam is not on this project" with a link to Members. Others see nothing.
- **Editing**: added mentions are checked again and notify; removed ones drop their unread Inbox row.
- **Audience change** (B6h): to client: mentions stay, since a client may see staff by name and role; if a mentioned person would not be a candidate for a manager at the new audience, the change is refused and names them. To internal: mentions of client users are removed with their Inbox rows.
- **Access lost after writing**: the consumer checks `view` again at delivery, the Inbox checks at open ("This item is no longer available"), and the name in the old text stays text.
- A client never sees an internal comment, so never learns they were discussed in one. Internal threads linked by the bridge are not counted or hinted at in any client or guest response.

### Matrix rows

No new cells. The candidate list gets its own oracle (§8).

## 4. Lock order (part A)

Nothing new. `comments` and `comment_mentions` are written after the `FOR SHARE` read of the version that the comment command will take from B6 on. Candidates are re-checked inside that transaction, after the locks.

| Race | Must hold |
|---|---|
| mention × the person loses the project | the comment exists; no Inbox row and no email, or both were sent before |
| mention of a client × the version is hidden | 422, or written before and then filtered at delivery |
| the same comment sent twice with one key | one comment, one notification |

## 5. API contracts (part A)

| Method, path | Authorize | Notes |
|---|---|---|
| `GET …/videos/versions/:versionId/mention-candidates?audience=&q=` **new** | `comment_internal` or `comment_client` | `{ candidates: { userId, name, role, kind: "team" \| "client" }[] }`, at most 20, name prefix |
| `GET /api/v1/portal/versions/:versionId/mention-candidates` **new** | `comment` | the client row of the table |
| `POST …/comments` (staff, portal) | unchanged | body gains `mentions: string[]`; the server writes the nodes it verified and turns unknown ones into text |
| `PATCH …/comments/:id` | unchanged | the same |
| `POST …/comments/:commentId/discuss` **new** | `comment_internal` | creates an internal comment with `about_comment_id` |

- Comment views gain `mentions: { userId, name }[]` for staff and `{ name }[]` for clients and guests. Nothing else changes, and pages and cursors of #71 stay as they are.
- With scripts and boards, the same two routes exist per subject; the function takes a subject (STORYBOARDS-PLAN §5.1).
- Copy for `MENTION_NOT_VISIBLE`: "Someone you mentioned cannot see this comment. Remove the mention or change who can see it."

### The bridge

A team often needs to talk about a client's note without the client reading it. Replies inherit the client audience, so today they must leave the thread. **Discuss with team** on any client-audience comment opens a linked internal thread: one per comment, shown under it for staff only, marked "Team only". From Part B on it can also open as a channel thread, by reference.

## 6. Events, notifications, digests (part A)

- **New event `comment.created`** (ids: comment, version, deliverable, project, audience, parent, mentioned user ids). No text, no names.
- Inbox kinds (F10): `comment_mention` at once; `comments_grouped` ("6 comments on Hero film v3") for the requester, the uploader and thread participants, grouped over 10 minutes. A person mentioned in a comment gets the mention and is left out of the group for it.
- Email for mentions waits 10 minutes and is dropped if the item was read. It contains the comment text only when the reader may see it at sending time.
- The author is never notified. Guests get nothing from mentions.
- **Digest** (CV4): one mail a day per person and workspace at 08:00 in their zone, weekdays, replacing the deadline digest: reviews waiting for you, unread mentions, due today and overdue. Empty means no mail. Each line is checked with `authorize(view)` when the mail is built. **Clients get a digest of their own only** (reviews waiting, replies to them), off by default (Q4). Quiet hours move the mail, never drop it.
- Preferences: mentions (Inbox always; email on or off), comment groups, digest. Mandatory kinds are unchanged.

## 7. Web (part A)

- Composer: `@` opens a listbox (arrows, Enter, Esc; announced), `Team` and `Client` tags on each person. Changing the audience re-checks the mentions already there and marks the ones that no longer fit before sending.
- The audience border and words from DESIGN_SYSTEM §6.4 stay. With a client mentioned the send button reads "Send to client".
- Inbox: the Mentions tab of B4 opens the comment at its frame.
- The panel stays **one scrolling panel** (scope §10).

---

# Part B: channels, DMs, Client Chat

## 2B. Schema

The four tables evolve; nothing is rebuilt from empty. Migrations in CH1 unless named.

| Table | Change |
|---|---|
| `channels` | `kind` gains `client` (CH6); `last_seq bigint NOT NULL DEFAULT 0`; version columns; `permission_epoch int`; `dm_key text` (sorted member ids) with a partial unique per workspace, so two people have one DM; partial unique: one `project` and one `client` channel marked `is_default` per project; `CHECK`: `project` and `client` need `project_id`, `dm` and `workspace` must not have one |
| `channel_members` | `last_read_seq bigint NOT NULL DEFAULT 0`; `notify text CHECK IN ('all','mentions','none')`, default `mentions`; `left_at` |
| `messages` | `seq bigint NOT NULL`, unique `(channel_id, seq)`; `client_message_id text`, unique `(channel_id, author_user_id, client_message_id)`; `body_json jsonb`, `plain_text text`; `search tsvector` generated, GIN index; `body` stays until its readers are gone |
| `message_mentions` **new** | as `comment_mentions` |
| `message_references` **new** (CH3) | `message_id`, `ordinal`, `kind CHECK IN ('project','task','deliverable','version','comment','script_block','storyboard_frame','file')`, one nullable typed column per target with composite FKs (cascade), `frame int` for a version; `CHECK` that exactly the columns of the kind are set. At most 10 a message. No title, status or URL |
| `message_reactions` | `emoji` limited to a fixed set by `CHECK` |

**Backfill:** `seq` by `(created_at, id)` per channel; `last_read_seq` from `last_read_at`; `body_json` from `body`; old attachments whose URL names an object of this workspace become references, every other one becomes its title as plain text, and the URL is dropped.

Preflight, reported in the PR: rows in each table, attachments that will become text, DMs between the same two people (merging them is not done automatically).

**New schema objects, complete list.** Part A: table `comment_mentions`; columns `comments.about_comment_id`, `notification_preferences.time_zone`, `.digest_sent_for`. Part B: tables `message_mentions`, `message_references`; `channels.{last_seq, permission_epoch, dm_key, is_default, row_version, event_seq}`; `channel_members.{last_read_seq, notify, left_at}`; `messages.{seq, client_message_id, body_json, plain_text, search}`; the uniques, `CHECK`s and indexes named above.

## 3B. Authz

New resource kinds. **New actions, complete list:**

| Kind | Actions |
|---|---|
| `channel` | `view`, `post`, `manage_channel`, `add_member`, `archive` |
| `message` | `view`, `edit_message`, `delete_message`, `react`, `pin_message` |
| `workspace` | `create_channel`, `create_dm` |

`send_message`, `manage_channels` and `moderate_messages` are removed when the last caller goes.

| Action | Owner / PM | Editor | Scriptwriter | Client | Guest |
|---|---|---|---|---|---|
| `view` a workspace channel | yes | yes | yes | **never** | never |
| `view` a project channel | yes | assigned to the project, or with a task in it | same | **never** | never |
| `view` a DM | its members only, owners included | same | same | never | never |
| `view` a client channel | yes | assigned to the project | same | active grant on the project | never |
| `post`, `react` | where they may view | same | same | client channel | never |
| `create_channel`, `manage_channel`, `add_member`, `archive` | yes | no | no | no | no |
| `create_dm` | with staff | with staff | with staff | no | no |
| `edit_message` | own | own | own | own | never |
| `delete_message` | own; any outside a DM | own | own | own | never |

### Audience rules

- **Client Chat is its own surface.** One default client channel per project, created by a manager's action, never automatically (Q7). It looks different everywhere: the `Client` tag, the client border on the composer, "Everyone from the client can read this".
- A client never sees the existence, name, count or unread state of any other channel. `GET /channels` for a client queries `kind = 'client'` in SQL; nothing is filtered after loading.
- In a client channel staff appear as **name and role**, never an email. Members are listed only as the people who wrote, plus owners and PMs.
- **References re-check access twice.** On send: the sender must be able to view the target, and in a client channel the target must be visible to the client (422 `REFERENCE_NOT_VISIBLE`, same answer for an unknown id). On render: per reader, `{ available: false }` with no title, type or project when the reader may not view it. A card in a client channel uses the client projection.
- Mentions follow part A, with the channel's readers as candidates.
- Owners do not read DMs. Export and erasure (hardening, Gate 3) are the only other way in.
- Someone removed from a project keeps none of its history.

## 4B. Lock order

`channels` and `messages` are **outside** the §6.6 order (the line is in `STORYBOARDS-PLAN.md` §4). No transaction holds a channel lock together with a business row: sends read membership and references first without locks, then lock the channel alone.

| Route | Locks, in order |
|---|---|
| send | membership and references read and checked → `channels` FOR UPDATE → `seq = last_seq + 1` → insert |
| read marker | one `UPDATE … SET last_read_seq = greatest(last_read_seq, $1)` |
| create DM | insert on `dm_key`, on conflict read |
| default project channel | inserted in the transaction that creates the project |
| archive, members | `channels` FOR UPDATE |

| Race | Must hold |
|---|---|
| 50 sends at once into one channel | seq 1 to 50, no gap, no repeat |
| the same `client_message_id` twice, at once | one message; both answers carry it |
| send × removal from the project | written before, or 404; never delivered to a closed socket |
| a reader asking "after seq n" while others send | sees every message exactly once |
| two people opening a DM with each other | one DM |

## 5B. API contracts

| Method, path | Notes |
|---|---|
| `GET /channels` | channels the caller may view, with `lastSeq`, `lastReadSeq`, `_perm`; cursor |
| `POST /channels`, `PATCH`, `POST …/archive`, `PUT …/members` | managers |
| `POST /dms` | `{ userIds }`, 1 to 8, staff |
| `GET /channels/:id/messages?before=&after=&around=` | by `seq`, at most 100; tombstones included |
| `POST /channels/:id/messages` | `{ clientMessageId, body, mentions, references, threadParentId? }`, body JSON at most 16 KB and 4,000 characters |
| `PATCH`, `DELETE /messages/:id`, `PUT`, `DELETE …/reactions/:emoji`, `PUT …/pin` | delete leaves a tombstone |
| `POST /channels/:id/read` | `{ seq }`, never goes back |
| `POST /references/resolve` | the route of SCRIPTS-V2-PLAN, one implementation |
| `GET /search` | gains messages, the access rule inside the query |
| `GET`, `POST /api/v1/portal/channels/:id/messages` | the client projection |

Rate limit: 20 messages per 10 seconds per person and channel (429). Attachments are project files, uploaded and counted as today, sent as references. Link previews: not in the first release (Q6).

## 6B. Events and realtime

- Outbox: `chat.message_created` (ids, mentioned ids), `chat.channel_access_changed`. Edits, reactions and reads go through Redis only: losing one is repaired by the next fetch.
- A socket event carries channel id and `seq`; for staff channels it may carry the message. **For client channels it carries ids only**, and the client fetches through the projection.
- Reconnect: the client sends its last `seq` and fetches the rest.
- Access change bumps `permission_epoch` and removes the person from the room within 5 seconds (§5.8, as today).
- Notifications: DMs and mentions at once; other messages by the channel's `notify`. Email only for DMs and mentions, after 10 minutes unread.
- Review events posted into project channels (D15 allows it from this phase): one line per request, decision and delivery, as a reference, off by default per channel.

## 7B. Web

- `/chat` and the Hub's Chat section are one component; the Hub opens the project's channel. Message list, composer, and one right panel for a thread.
- Composer: TipTap 3 at the pinned versions; `/` or the paperclip to add a reference; paste a link of this product and it becomes a card.
- Cards: task (status, assignee), version at a timestamp (opens the player there), comment, script block, board frame. Unavailable: "Not available to you".
- States: sending, failed with Retry (same `client_message_id`), offline, new messages below, read-only workspace (read, no post), archived channel.

---

## 8. Test plan

Failing first; exact status codes.

**Oracle**
- Mention candidates: for every (author role, audience, version visibility, person), the list equals the people for whom `authorize view` on the resulting comment is true, cut by the client row of the table. Submit accepts exactly that set.
- Channel list equals the rule table for every role × kind × membership, and equals what the socket lets join.
- `seq` paging: the union of pages in both directions equals the channel.
- A resolved card is `available` exactly when `authorize view` allows.

**Leak**
- **CV0**: a project channel message "@Name" for a workspace member outside the project gives no notification and no email. Red on today's code.
- Client and guest responses with internal comments, bridge threads, mentions of staff, and other clients' people present: nothing, including counts.
- `MENTION_NOT_VISIBLE` and `REFERENCE_NOT_VISIBLE`: identical for unseen, unknown and foreign ids.
- A client on every chat route and socket event with an internal channel id: 404, and no such id anywhere in their responses.
- No email address in any chat, mention or card response, and no comment or message text in an event payload.
- Digest and email text for someone who lost access between event and send: not sent, or the line is missing.

**Behaviour**: grouping; read suppression; one digest per local day across a daylight-saving change; edit adds and removes mentions; idempotent send; tombstones; query counts constant (1 and 50 comments with mentions; 1 and 50 channels; 1 and 100 messages with cards); route inventory, tenant fuzz, matrix; migration from seeded legacy chat.

**Race tests:** §4 and §4B, both orderings.

**Mutation checks** (scratch copy; each must turn a test red)
1. Return workspace staff instead of channel readers in the legacy mention loop.
2. Skip the candidate check on submit (autocomplete only).
3. Answer 404 for an unknown id and 422 for an unseen one.
4. Drop the re-check in the Inbox consumer.
5. Let a bridge thread inherit the client audience.
6. Assign `seq` outside the channel lock.
7. Put the message body into a client-channel socket event.
8. Return the card title with `available: false`.
9. Filter channels after the query for a client.
10. Add an email to a candidate.

**Web**: listbox by keyboard and screen reader names; audience change flags old mentions; retry keeps the id; client composer words; unread after reconnect.

**Manual checklist (needs a browser)**
1. Mention a colleague and a client in one comment; check both Inboxes and emails.
2. Discuss a client note with the team; look at the same page as the client.
3. Two windows on one channel, one offline for a minute.
4. Remove someone from a project while they read its channel.
5. Client Chat at 390px.

---

## 9. PR split

| PR | One concern | Contents | Depends on |
|---|---|---|---|
| **CV0** | close the leak | `api: notify only people who can open the channel`, whole-name match | nothing. **Now** |
| **CV1** | mentions on the server | `db: comment mentions`; `api: candidates, mentions on comments` | B6h for the audience change |
| **CV2** | they notify, and the composer | `events: comment.created, mention and grouped Inbox`; `web: mention composer` | CV1, B4 |
| **CV3** | the bridge | `db, api: team thread about a client comment`; `web: discuss with team` | CV1 |
| **CV4** | one digest | `db: time zone`; `worker: daily digest`; `web: preferences` | CV2 |
| **CH1** | a sound message log | `db: seq, client ids, read marker, body json`; `api: send, page and read by seq` | CV2; after C7 and C8 |
| **CH2** | chat through `authorize` | `authz: channel and message`; `api: chat commands through the outbox`; `realtime: events with seq` | CH1 |
| **CH3** | references | `db: message references`; `api: cards, replace attachments` | CH2, SCRIPTS-V2 SV3 |
| **CH4** | the screen | `web: chat and the Hub section` | CH3, HUB1 |
| **CH5** | finding | `db: message search`; `api, web: search in chat` | CH2 |
| **CH6** | Client Chat | `db: client channels`; `api: portal chat`; `web: client chat` | CH4, B6g |
| **CH7** | work in chat | `events: review lines in project channels`; `web: channel settings` | CH4 |

**Contracts touched**

| Contract | Change |
|---|---|
| #67 | none |
| #71 | comment pages gain `mentions` per item; order, cursors, roots and the audience filter unchanged |
| #72 | none |
| #73 | none. Candidates for mentions are not reviewer candidates: different rule, different route |

**Parallel:** CV3 with CV2; CH5 with CH4. **Serial:** CH1, CH2, CH3, CH4, CH6.

The items of `FUTURE_REVIEW_PRO.md` (drawing, comparison) are not here; B8 owns them.

---

## 10. Open questions

| # | Question | Recommended default |
|---|---|---|
| Q1 | Refuse, or silently drop, a mention of someone who cannot see the comment? | Refuse with one fixed message. Dropping it lets the author believe the person was told |
| Q2 | Whom may a client mention? | Owners, PMs, staff who already spoke to them, their own colleagues |
| Q3 | "@everyone", "@project"? | No in part A. In channels, managers only, later |
| Q4 | Email digest for clients? | Off by default; they can turn it on |
| Q5 | Fix the legacy chat or switch it off until C9? | CV0 now, and keep it hidden. Switching the routes off is safer still if nobody uses them |
| Q6 | Link previews? | Not in the first release: server-side fetching needs the SSRF work of FUTURE_CHAT_DOCS |
| Q7 | Create client channels automatically? | No: a manager opens one, with a warning of who will read it. Internal project channels are automatic |
| Q8 | May owners read DMs? | No |
| Q9 | Message edit limit? | None, marked "edited"; in client channels 15 minutes |
| Q10 | Old DMs between the same two people | Keep both, show the newer, and link the older one read-only |

**Risks**

- Chat is the widest new leak surface in the product. Hence access in SQL, one rule function, and cards that hold ids only.
- The legacy tables have data of unknown quality. CH1's migration runs on a copy first and reports counts.
- `seq` under a row lock limits one channel to one writer at a time. At agency sizes that is thousands of messages a minute; the race test shows the number.
- TipTap JSON from the browser is untrusted: the server keeps an allow-list of nodes and rebuilds the rest as text.

## 11. Deferred items

| Item | Goes to |
|---|---|
| Huddles, voice, servers, bots, custom emoji, AI summaries | do not build (scope M6) |
| Scheduled messages, link previews | after CH7 |
| Mentions in scripts and board comments | same code, when their comments land |
| Chat with guests | not planned |
| Data export and erasure of messages | hardening, Gate 3 |
