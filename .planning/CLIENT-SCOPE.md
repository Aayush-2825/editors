# Codec Studio — Client Scope and Delivery Plan

## Reconciliation addendum (21 Dec 2026)

`MASTER-EXECUTION-PLAN.md` now decides order, branches, migration numbers and the lock order; `FOLDERS-V2-AND-HIERARCHY-PLAN.md` decides both trees; `CANVAS-MODE-PLAN.md` the canvas. **Where the text below disagrees with them, they win.** The client's decisions of 21 December supersede these parts:

| Below | Now |
|---|---|
| §2 M2 and §8 "No tabs", the left panel with eight sections | A Production Project has **exactly two tabs, `Normal` and `Canvas`**. `Normal` is one page: Edited, Raw, Script. The left panel is the tree of clients, folders and projects |
| §2 M2 "Nested folders" as one thing | **Two trees**: folders above projects, and raw footage folders inside a project with people assigned to files or folders |
| §2 M4 "Infinite whiteboard canvas: Post" | **L-Must**, Phase 5, before Gate 2 |
| §2 M6 Chat as a hub section | a right-side drawer in the project, plus `/chat` |
| §6 and §7 chunks C1 to C14, §5 unit counts | seven phases with seventeen PRs, after C0 (B6a, B7d, SV1b) |
| §4 "unboxed layout" | sharpened into DESIGN_SYSTEM §12 |

**Still valid:** the tiers of every other row, §3 deferred items and their lines, §4 non-negotiables, §9 unanswered questions, §10 decisions 2 to 4. In §10.1, scripts and storyboards still come before channels.

---

Version 1, 20 Dec 2026. Sources: PRD "Agency Workspace for Video Editing Teams" (24 Nov 2026), the client's positioning (replace Frame.io, Discord/Slack, Notion, Drive and storyboard tools), and `main` at `a76eb1c` (#71 merged). Status words: **Done** (merged), **In flight** (open PR or plan), **Partial** (legacy code exists, needs rework), **New** (nothing in the repo).

Tiers: **L-Must** = needed to launch. **L-Should** = launch if time allows, never at the cost of a Must. **Post** = after launch, with a sales line (section 3).

## 1. Positioning

One workspace replaces Frame.io, Slack/Discord, Notion, Google Drive and a storyboard tool. The reason to switch is not any one module; it is that everything is **linked** ("the production thread"):

script block → storyboard frame → shot → task → deliverable → version → timestamped comment → approval → client share → payout.

A chat message can link to a video timestamp, a task, a script block or a storyboard frame. Every link respects the viewer's audience: a client never sees an internal script, board, comment or channel, and nobody sees an email address they should not.

## 2. Launch scope by module

### M1 Workspace, clients, projects, tasks
| Item | Tier | Status | Where |
|---|---|---|---|
| Workspaces, roles, clients, projects, invitations, grants, seat eligibility | L-Must | Done | Phase 4.5A, A9.1, B2c |
| Tasks, statuses (renamable/addable), list and Kanban | L-Must | Partial | B5 (Kanban); `workflowStatuses` exists |
| Task assignee, due date, priority, attachments, comments, activity log | L-Must | Partial | B5, B8 |
| Optional time tracking per task (timer or manual hours) | L-Should | New | Dashboards plan |

### M2 Project Hub (Frame.io-style, no tabs)
| Item | Tier | Status | Where |
|---|---|---|---|
| Left project navigation panel: Assets with folder tree, Tasks, Scripts, Storyboards, Chat, Shares, Members, Recently deleted | L-Must | New | HUB plan, replaces the tabbed project page |
| Nested folders, move, breadcrumbs, create, rename, delete | L-Must | New (today: flat `folderName`) | Folders v2 |
| Grid and List with a remembered per-user choice, sort, search and filter, selection bar, appearance menu | L-Must | New | HUB |
| Version stacks | L-Must | Done (deliverable and versions) | |
| Batch upload progress, drag-and-drop anywhere | L-Should | Partial | HUB |
| Recently deleted (restore) | L-Should | server work needed: deletes are permanent today (HUB3a) | HUB |
| Restricted folders, Collections | Post | New | |

### M3 Video storage and review
| Item | Tier | Status | Where |
|---|---|---|---|
| Resumable uploads, previews, versions, frame-accurate timestamps, resolve/reopen | L-Must | Done | A7, B2a |
| Request review, reviewer picker, approve / request changes, decision history | L-Must | In flight | B3a (#73), B3b, B3c |
| Review Queue | L-Must | In flight | B3d (#72), B3e |
| Share links with passcode and expiry; client and guest review without an account | L-Must | Partial | B6 (guest OTP, send to client) |
| Side-by-side version comparison | L-Must (PRD module 4) | New (parked in Phase 5.5) | Review Pro subset |
| Drawing and pin annotations | L-Should | New (deferred, `annotationControls` slot only) | Review Pro subset |
| Storage meter | L-Must | Partial | B7 |
| Frame-step keys, J/K/L, drop-frame display | L-Should | New | Review Pro subset |
| Watermarks (deterrent only), safe zones, waveform, QC | Post | New | |

### M4 Storyboards (not in the PRD; client requirement)
| Item | Tier | Status |
|---|---|---|
| Boards linked to a project or deliverable; ordered frames (image upload or paste, caption, shot number, duration, notes); drag reorder | L-Must | New |
| Team-only or client-visible per board (same audience model as comments) | L-Must | New |
| Comments pinned to a frame; approval through the review machinery (a board version is a reviewable object) | L-Must | New |
| Link a frame to a script block, a task and the final deliverable; show the delivered clip beside its frame | L-Must | New |
| Share a board with a client (link, passcode, expiry) | L-Must | New |
| Export: PDF and shot-list CSV | L-Must | New |
| **Unique:** animatic playback (frames with durations, total runtime estimate) | L-Should | New |
| **Unique:** "frame coverage" (which frames have an uploaded cut, which do not) | L-Should | New |
| Infinite whiteboard canvas | Post (a different product) | |

### M5 Scripts and ideas (Notion-style)
| Item | Tier | Status |
|---|---|---|
| Block editor, templates (Hook / Body / CTA), statuses (Idea, Drafted, Approved, Shot, Edited), version history, block comments | L-Must | Partial (BlockNote editor, `scripts`, `script_versions`, `script_comments`, `script_approvals` exist) |
| Several people editing at once | L-Must | Partial (broken: realtime does not forward socket messages to Hocuspocus; first item of Phase 6) |
| Approval through the review machinery (replaces the instant approval row) | L-Must | New |
| Ideas board; "turn idea into a project" in one click | L-Must | New |
| Scene and shot blocks; "create storyboard frame from this block"; "create task from this block" | L-Must | New |
| Embedded video at a timestamp | L-Should | New |
| Drag videos, pictures, files and notes of the project into the script | L-Must | New (SCRIPTS-V2 §12.1) |
| Running time, two-column view, shot list from the script, agency templates | L-Must | New (SCRIPTS-V2 §12.2) |
| Footage coverage per shot, hook variants to planned videos | L-Should | New (SCRIPTS-V2 §12.2) |
| Notion databases, relations, formulas, AI writing | Post (do not build) | |

### M6 Conversations (Discord/Slack habits, kept inside the work)
| Item | Tier | Status |
|---|---|---|
| Threaded replies on comments (exists), **@mentions** with autocomplete limited to people who may see that comment; mentions notify | L-Must | New |
| "Discuss this" bridge: a comment or frame opens a linked thread | L-Should | New |
| Project channels (auto-created), DMs, threads, reactions, attachments from workspace storage, search, read state, notification settings | L-Must (PRD module 6) | Partial (legacy `chat.ts`, `/chat` page, `channels`, `channel_members`, `messages`, `message_reactions` exist) |
| Messages link to a task, video timestamp, script block or frame (reference cards that re-check access at render) | L-Must | New |
| Client Chat (separate surface, client-visible only; staff shown as name and role) | L-Should | New |
| Voice, huddles, stages, servers, bots, custom emoji, AI summaries | **Do not build** | |

### M7 Dashboards and team management
| Item | Tier | Status |
|---|---|---|
| Owner/PM and Editor Home | L-Must | In plan (B8b; Puck removed) |
| Master dashboard: every editor in one table (in progress, overdue, in review, delivered this week, workload), filters, drill-in (read-only), alerts, CSV export | L-Must | Partial (`workload.ts`, CSV helper exist; no UI) |
| Configurable widgets per role, set by the platform admin | L-Must (PRD) | New (the old user-customisable Puck dashboard is removed) |
| Team: roles, invitations with resend and cancel, grants, capacity and assignments | L-Must | Partial (B8a) |
| Payouts and ledger | L-Must | Done (existing, redesign parked) |

### M8 Notifications and activity
| Item | Tier | Status |
|---|---|---|
| Inbox, email, preferences | L-Must | Partial (events and email consumers done; Inbox UI is B4) |
| Email digests | L-Must | Partial (digest preference kind exists) |
| Workspace activity feed, audit log UI | L-Must | New (B8) |

### M9 Per-agency customisation (configuration, never per-agency code)
| Item | Tier | Status |
|---|---|---|
| Custom statuses and which trigger notifications | L-Must | Partial (`workflow.ts`) |
| Custom fields on projects and tasks | L-Must | Partial (`workflow.ts`) |
| Templates: project, task, script, storyboard | L-Must | Partial (workflow templates exist) |
| Dashboard layout per role (widget library) | L-Must | New |
| Branding: logo, colours | L-Should | New |
| Custom domain (`work.agency.com`) | L-Should | New |
| Role permission adjustments within the role table | Post | |

### M10 Billing and operations
| Item | Tier | Status |
|---|---|---|
| Manual billing console, read-only enforcement, storage meter, setup-fee status | L-Must | Planned (B7) |
| Daily storage metering, 80% and 100% alerts, automatic monthly invoices, Razorpay and Stripe, receipts | L-Must (PRD) | New (gateway abstraction in `packages/billing`) |
| Overdue grace then read-only | L-Must | Partial |

### M11 Migration and integrations
| Item | Tier | Status |
|---|---|---|
| Import from Frame.io (projects, folders, files, comments) via its V4 API | L-Should | New (own plan; isolated worker) |
| Import from Google Drive | Post | |
| Premiere Pro / After Effects upload plugins | Post | |

### M12 Platform, hardening, compliance
Security review, load test (100 editors, 10,000 tasks), RLS, observability, backups and restore test, delete-my-data, terms and privacy, pilot with the owner's own team. L-Must. Gate 3.

## 3. Deferred, with one line of sales framing

State "planned" and give no dates. Do not sell DRM.

| Item | Line |
|---|---|
| Restricted folders | "Per-folder access arrives in the Studio release." |
| Custom metadata engine | "Custom fields today; a full metadata engine next." |
| Play Queue and autoplay | "Playlist review mode is planned." |
| DRM, forensic watermarking | "Dynamic watermarks deter leaks today; forensic marking is on the roadmap." |
| SSO | "SSO is part of Enterprise." |
| S3 Storage Connect | "Bring your own bucket is part of Enterprise." |
| Upload Links | "Request-files links are planned." |
| Voice and huddles | "Chat lives next to the work; use your call tool of choice." |

## 4. Non-negotiables

- `authorize` first, visibility in SQL, audience projections (`toStaffView`, `toClientView`, `toGuestView`), cursor scoping, no emails to clients or guests, media URLs signed after authorization.
- Contracts of PRs #71, #72 and #73 stay intact. Folders v2 changes the folder contract on purpose and states exactly how.
- New objects that clients can see (boards, scripts, channels) follow the same pattern as video versions: audience flag, leak test, mutation checks.
- Design: unboxed layout, one primary action per page, status colours encode state only, no dead controls.
- Pricing figures in the marketing mockups are placeholders and must not ship.

## 5. Gap audit (PR-sized units; read the ratios)

| Bucket | Units |
|---|---|
| Done | 18 (Phase 4.5A: 10; Phase 4.5B: B1, B1.2, B1c-a, B2a, B2.1, B2c, B2b-1, B2b-2) |
| In flight | 2 (B3a #73, B3d #72) plus the B3 plan |
| Left from the original Gate 1 plan | 14 (B3b, B3c, B3e, B4, B5, B6, B7, B8, B8a, B8b, B9, B1c-b, B1c-c, B1c-d) |
| Existing work that changes | Hub shell (5 components move into the nav panel); `folderName` in 20 non-test files (API, authz, shared, web) and the folder, count and cursor contracts of #67 and #71; review panel tabs; B8b grows to the master dashboard |
| New from the PRD and client | about 50: plan pack 7; Folders v2 3; Hub 4; B1.3 1; Conversations v1 3; Scripts v2 5; Storyboards 6; Channels and DMs 6; Dashboards, customisation, time tracking 6; Review Pro subset 4; Billing automation 4; Import 3 (isolated); Hardening 4 |

Original plan: 34 units, 18 done. Everything left to launch: about 14 plus about 50.

## 6. Delivery workflow (fast-paced)

**Roles.** Claude Code builds. Antigravity reviews authz-touching work and builds isolated tooling (Playwright for Gate 1, seeds, the importer, exports, docs). I plan, write prompts and review reports. You do design, manual browser checks and client communication.

**Three kinds of prompt.**
1. **Plan pack** (docs only): several plan files in one PR, reviewed in one pass. Plan-first stays for new schema or authz.
2. **Build chunk**: one prompt builds a stack of PRs from one approved plan. Each PR is one concern and stacked on the one before. The agent self-reviews against the AGENTS.md checklist per PR and stops only at the stop rules below.
3. **Review chunk**: Antigravity reviews the whole stack in one pass with the review script. One consolidated fix batch follows. Then merge in order.

**Stop rules inside a chunk.** Stop and report if: a plan question is open; a leak or authz question has no plan answer; a test cannot be made to fail first; CI-equivalent local checks fail twice; a destructive step is needed; the next PR would touch another chunk's files. Otherwise continue to the next PR without waiting.

**Limits.** Claude Code's five-hour window is the real constraint. Each chunk is sized for about one window (3 to 5 PRs). After each PR the agent pushes and updates a progress note in the PR description, so a chunk can resume in the next window.

**Kept unchanged.** Tests first with the failure shown. Mutation checks on anything that guards visibility. Checklist per PR. No commits to `main`. No auto-merge. No `drizzle-kit push`. Destructive dev-DB steps need your separate yes.

**Trade-off.** Bigger chunks mean bigger reviews. The mitigation is stacked PRs of one concern each, CI on each, and Antigravity's pass at the end of the chunk, not one per PR.

## 7. Chunk plan

| # | Chunk | Contains | Needs first |
|---|---|---|---|
| PP1 | Plan pack 1 (docs) | Folders v2 (in progress), Hub and Kanban, B6, B7, Storyboards, Scripts v2, Conversations, Dashboards and customisation (incl. time tracking), Import | now |
| R1 | Review of #72 and #73 | Antigravity review, one fix batch each, merge | Antigravity back |
| D0 | Design patch | Stitch output into `DESIGN_SYSTEM.md` (unboxed layout, nav panel) | your Stitch screens |
| C1 | UI foundation and review UI | B1.3 → B3b → B3c → B3e | R1, D0 |
| C2 | Folders v2 and Hub | F1, F2, F3, HUB1 (panel), HUB2 (grid, list, selection), K1 (Kanban, project header), HUB3 (recently deleted, preferences) | PP1 approved, D0; F1 and F2 can start beside C1 |
| C3 | Inbox and sharing | B4, B6 | C2 |
| C4 | Console, audit, team, home | B7, B8, B8a, B8b (incl. master dashboard), B1c-b, B1c-c, B1c-d | C3 |
| C5 | **Gate 1** | B9 (Antigravity writes the UI Playwright and §12.2 matrix) | C4 |
| C6 | Conversations v1 | Mentions with audience-safe autocomplete, notifications, "discuss this" bridge, digests | Gate 1 |
| C7 | Scripts v2 | Fix sync, templates, statuses, shot blocks, version history, ideas board, approval via reviews | Gate 1 |
| C8 | Storyboards | S1 schema and API, S2 board editor, S3 links to scripts, tasks and deliverables, S4 share and approval, S5 export, S6 animatic | C7 (shared linking, review generalisation) |
| C9 | Channels and DMs | The Phase 5 rebuild, reference cards, Client Chat | C6 |
| **Gate 2** | Scripts, storyboards, channels certified | | C7, C8, C9 |
| C10 | Dashboards v2 and customisation | Widget library per role, custom fields and statuses, templates, branding, custom domain, time tracking | Gate 1 (can run beside C7) |
| C11 | Review Pro subset | Comparison viewer, drawing annotations, stepping | Gate 1 |
| C12 | Billing automation | Daily metering, alerts, Razorpay and Stripe, invoices | B7 |
| C13 | Import | Frame.io importer (Antigravity, isolated worker) | Folders v2 |
| C14 | Hardening and pilot | RLS, load tests, observability, restore test, delete-my-data, security review | all |
| **Gate 3** | Launch gate | | C14 |

**Demo slices.** Demo A after C3: upload, nested folders, review, approve, passcode share. Demo B after C8: plus scripts, storyboards, mentions. Demo C after C9: plus channels.

**Rough duration.** Gate 1 about 4 to 5 weeks of working time; Gate 2 about 4 to 5 more; Gate 3 about 4 more with C10 to C13 overlapping. This is my estimate at the current pace, not a commitment; limits and manual checks move it.

## 8. Client constraints and trade-offs

- **No tabs** in the hub; the review panel becomes one scrolling panel with Comments first and Details and Versions as sections (decided).
- "Same as Frame.io" is unbounded, so this document is the parity list. Ask the client to sign it. We match structure and behaviour, not Adobe's visuals or branding.
- The PRD says all modules launch together. Gates 1 to 3 order the work; they do not delay the launch date, but each gate must pass before the next module is demonstrated to real customers.
- The PRD's own warning applies: this is six products in one. Anything not in an L-Must row waits for a signed change.
- Mentions, boards, scripts and channels are new places for audience leaks. They get plan-first, leak tests and mutation checks.
- Frame.io import depends on their V4 API terms; the plan checks this first.

## 9. PRD open questions still unanswered

Product name and domain; bandwidth in or outside the storage price; maximum file size and default storage; currencies and gateways on day one; data location for Indian clients; Google Drive import; editor plugins.

## 10. Decisions taken (20 Dec)

1. Scripts and storyboards come before channels.
2. The review panel is one scrolling panel, not tabs.
3. Script and storyboard approvals go through the review machinery.
4. Frame.io import is L-Should with its own plan.
