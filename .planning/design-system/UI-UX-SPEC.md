# UI/UX design spec (OV0, approved 2026-12-30, PR #128)

Base: `origin/main` `3da2b82` (audit screenshots are from `061c6f7`, before #126, #127, #129). Read with `audit/AUDIT.md` (what is wrong), `audit/RESEARCH.md` (what others do), `OV-API-SPEC.md` (server), `DESIGN_SYSTEM_PROPOSED_CHANGES.md` (tokens and rules) and `mockups/`. The approved changes are copied into `DESIGN_SYSTEM.md`, which rules. Stitch references (`C:\dev\stitch-refs`, 21 screens) are used for panel hierarchy, spacing and density only; no image, field or merged route is taken from them.

## 0. References, precedence, icons

**Visual finish reference for `OV1`–`OV5b`:** `C:\dev\stitch-refs\` (21 PNGs, on the owner's machine only, never committed). Use them for layout, hierarchy, component styling, density and icon placement.

Precedence, highest first:
1. Real APIs and this spec: data, routes, fields, roles, behaviour. **No invented fields, routes or merged screens.**
2. `DESIGN_SYSTEM.md` with the approved changes: tokens and rules.
3. The Stitch screens: finish.
4. `mockups/`: superseded wherever they differ from 1–3. They were not updated after the second review.

Never copy a generated image, a brand asset or Stitch markup. Things on those screens that nothing backs and that are **not** built: Storyboards in the nav rail, `4K ProRes` / `120fps` badges, a "Canvas connections" list, `VO` and `SUPER` as stored block types.

**Icons:** `lucide-react` only, stroke 1.5, sizes as `DESIGN_SYSTEM.md` §12.3 (18 rail, 16 rows and toolbars, 14 in text). Every lane uses them on the nav rail, search field, folders, and primary and studio action buttons. An icon-only control has a name and a tooltip.

**Nav rail:** the items of `lib/nav-registry.ts` (Home, Inbox, Projects, Tasks, Review queue, Payouts, Billing, Team, Settings, New), filtered as today. `Scripts` and `Chat` join (§4.1 of the design system: "when their phase ships"; both routes exist), shown only to roles those pages already serve.

## 1. Information architecture: one home per feature

| Feature | Home | Also reachable from | Not there any more |
|---|---|---|---|
| What needs me | Home | Inbox badge | |
| Notifications, mentions | Inbox | | settings copy that mentions a bell |
| Clients, folders, projects | Projects + tree | Cmd+K | |
| A project's edited videos, raw files, script | Project `Normal`, three sections in that order | tree, Cmd+K | |
| A project's storyboards and scripts | project tabs `Storyboards` and `Scripts` | `/scripts`, tree | header text button |
| Canvas | Project `Canvas` tab (studio) | | |
| Client and project tree | toggle in the top bar, 240px drawer | `/projects` | |
| Members of a project | people avatars in the title row → side panel | Team | header text button |
| Share links | `Share` button in the title row → side panel | a video's `⋯` | header text button |
| Tasks of a project | `Tasks n` link at the right of the tab row → `/tasks?project=` | Home | header text button |
| Recently deleted (project) | title row `⋯` | Settings → Recently deleted | header text button |
| Recently deleted (workspace) | Settings | | |
| New video | the one primary button of the title row; no `Upload` on Edited | rail `+ New`, drop on Edited | Edited `Upload` button |
| Review a video | Video Review (studio) | Review queue, Inbox, cards | |
| Review queue | `/review` | Home | |
| Scripts | `/scripts`; editor (reading) | project section | |
| Shot list, versions, comments, assets of a script | editor right rail, four tabs | | a second button row under the title |
| Review of a script | state in the header; request and decision at the top of Comments | Inbox | a `Review` tab |
| Outline of a script | `Outline` menu in the script header | | a rail tab |
| Storyboard frames | storyboard editor (studio) | project section | |
| Board comments, frame details, links | storyboard inspector rail | frame lightbox | |
| Chat and DMs | `/chat`; rail drawer on canvas and project | Inbox | "Open chat" in notification settings |
| Payouts | `/payouts` | Home (editor earnings) | |
| Plan, storage, invoices | Settings → Billing | `/billing` redirects there | a second billing page |
| Team, workload | `/team` | | |
| Guides, Library | rail `More` group (they exist as routes) | | |
| Audit, security, notifications | Settings | | |

### 1.1 The project header

Before: description, meta, six buttons, tabs, toolbar, section title (six rows at 1440; eight at 390).

```
Row 1  Spring Launch  ● Active  Nimbus Foods · Due 12 Jan   (D)(P)(T)   [Details]  [Share]  [New video]  ⋯
Row 2  Normal | Canvas | Storyboards | Scripts                                      Tasks 7 →
```
At 390: row 1 is title, `New video`, `⋯` (Share, Members, Details inside); row 2 the tabs. State and client sit on one caption line under the title, which is not a row of controls.

`Storyboards` uses the existing `/projects/[id]/storyboards`. `Scripts` lists `GET /scripts?projectId=` (the filter exists); it needs a web route, no endpoint. `OV1` checks that the new-video dialog takes files and adds a file field if it does not.

Raw folders in Grid: large drawn folders (`DESIGN_SYSTEM.md` §12.10: A empty, B holding something, C video only), in a plain frame and not a tonal card, 240px minimum and two to a line on a phone; List keeps its rows. `/projects` draws its folders the same way in Grid. Approved by user on 2026-12-30. Edited: Grid / List toggle.

## 2. `PageFrame`: four archetypes, two header rows

The component exists on `main` since #129 (`components/ui/page-frame.tsx`, prop `variant`). `OV1` extends it (`PROPOSED` P3) and moves screens onto it; screens stop setting their own `max-w-*`.

| Route | Archetype | Right rail | Below 1024 |
|---|---|---|---|
| `/` | dashboard | none | one column |
| `/inbox` | reading (760) | none | full |
| `/projects`, clients, folders | workspace | tree on the left | tree is a drawer |
| `/projects/[id]` Normal | workspace | Members / Shares panel | panel is a sheet |
| `/projects/[id]` Canvas | studio | inspector/comments 340 | list view |
| video review (staff) | studio | comments 340–380 | stacked, composer pinned |
| `/review` | workspace | none | rows |
| `/scripts` | workspace | none | rows |
| `/scripts/[id]` | reading | 320: Comments, Review, Shots, Versions, Assets | rail is a sheet |
| `/projects/[id]/storyboards` | workspace | none | |
| `/storyboards/[id]` | studio | 340 inspector/comments | sheet |
| `/tasks` | workspace (lanes scroll) | inspector | one lane at a time |
| `/team`, `/payouts`, `/settings/audit` | workspace | person / row panel | stacked rows |
| `/settings/*` | reading + settings list on the left | none | list, then page |
| `/settings/billing`, `/admin` | dashboard | workspace panel | stacked |
| `/chat` | studio | thread | one pane |
| `/library`, `/guides` | workspace | none | |
| portal home | reading-wide (1120, unchanged) | none | |
| portal and share: video | studio | comments | stacked |
| portal and share: script | reading | comments | below |
| portal and share: storyboard, canvas | studio | comments | filmstrip / list |
| auth, legal | reading (auth card stays 420) | none | |

Rules: `reading` text is 720–760px and **centred in the space left of the rail**; `workspace` uses the full width, and grids add columns (cards 280px min, five at ≥1920 instead of four — a change to §12.5 `MediaGrid`); `dashboard` stops at 1440 and centres.

### 2.1 Scripts width toggle
`Standard` (740) | `Wide` (1040) | `Two-Column` (today's AV view, 1100). `Document / Two columns / Shot list` is replaced by this control; Shot list moves to the rail.

## 3. Studios

Shared studio anatomy: 48px top bar (back, title, state, audience in words, primary action) · stage · one docked right rail 340px (380 from 1900) · view controls bottom right. No docked left tool rail or drawer.

### 3.1 Canvas (`OV2`)
- **Width:** app rail 48 + inspector 340 leaves a **1052px board at 1440** (floor: 1050). The inspector can be collapsed for more.
- **One 48px bar, three groups that never overlap:** left, breadcrumb and project title; middle, `Normal · Canvas · Storyboards · Scripts`; right, presence avatars (three, then `+N`), a short publish state (`Published` or `Not published`, with a dot; date and "changed since" in its tooltip), `Client preview`, **`Publish`** (owner and PM, `publish_version`; opens the preview dialog), `⋯` (`Show as list`). Below 1280 the middle group becomes one menu. Nothing wraps or clips at 1280, 1440 or 1920.
- **Floating dock, bottom centre:** Select `V`, Hand `H` | Note `N`, Arrow `L`, Section `S`, Draw `D` | Undo, Redo.
- **Draw mode is hidden until `Draw` (`D`) is on.** Then a sub-bar stands above the dock: pen, line, arrow, rectangle, ellipse, text, **eraser** | six colour swatches (`ink, urgent, attention, success, info, progress`) | three widths (`thin, regular, thick`) | Done. `Esc` leaves. The eraser removes whole drawings, never part of a stroke (`DELETE …/canvas/shapes`, undoable).
- **Project Assets:** a floating drawer at the top left, closed to a `Project Assets` button with its count. Open: search; Videos, Raw, Frames, Script, Tasks; drag onto the board or press Enter. It takes no width.
- **Cards:** every kind the canvas already has: video, raw file, storyboard frame, **script**, **script block**, **task** (title, state, assignee, due), note. Script and task cards are team only.
- **Right rail, two tabs `Inspector | Comments`, never stacked.**
  - *Inspector:* a thumbnail preview of the selected card, title, state, `Open`; width and height, layer order. A **note** adds a colour picker with the **four** note tones (`neutral, one, two, three`). An **edge** shows its label (120 max), line or arrow, and its colour (colour needs `OV-API`). Several cards: align, distribute, `Tidy`.
  - *Comments:* the selected card's, or the board's when nothing is selected; composer **pinned to the bottom**.
- **View, bottom right:** zoom percent, Fit view, snap (8-unit grid), minimap. Dots every 24 units, hidden under 50% zoom.
- **Objects:** tonal panel surface. Arrow handles on the middle of each edge. Badges never overlap.
- **Publish dialog:** what stays behind, and the `include annotation layer` box, unchecked.
- **390:** list view; no editing.

### 3.2 Scripts (`OV3`)
- **One 48px studio bar**, no second row and no app top bar: back and `Scripts /`, title, state, **`0:34 of 1:00`**, width toggle, `+ Video` `+ Picture` `+ File` (when the editor can type), `Publish version`, `⋯` (Outline, details, client link, make project, archive, delete). Below 1280 the three inserts become one `+ Add` menu. At 390 it may take two rows.
- **Reading column** by block type:
  - `sceneBlock`: a mono bar on `--bg-surface`: location and time of day. At its right, the time range **computed** from the shot durations before and inside it; shown only when every one of those is set.
  - `VO` and `SUPER` are **not block types**. A paragraph whose text starts `VO:` gets a 2px `--accent-text` left bar; one starting `SUPER:` is a callout strip. Display only: nothing is stored or rewritten.
  - A client or guest gets no `sceneBlock` or `shotBlock` (the projection leaves them out), so they see no scene bars or timing.
- Media embeds: 16:9, max 480px, one caption line. Tables: full column width, `--bg-chrome` header, hairline rows, horizontal scroll under 600.
- **Right rail:** exactly four tabs, `Comments · Shots · Versions · Assets`, never scrolling sideways. A review request and its decision stand at the top of Comments. **Composer pinned to the bottom.**

### 3.3 Storyboards (`OV4`)
- **One 48px studio bar**, no app top bar above it: `Storyboards /` and board name, state, ratio · frames · runtime, view toggle, then (staff) `Play animatic`, **`Upload images`** (today's `Add pictures`, never inside `⋯`), primary `Add frame`, `⋯`.
- **Staff default: the shot grid, four columns at 1440** (`Grid | Presentation` toggle).
- **Portal and guest default: Presentation** (hero frame with previous/next, filmstrip of the shots along the bottom) with a `3-Col Gallery` toggle. No linked tags, team notes or audience control. `Download PDF` only where it is offered today.
- Every card and hero carries a **`Shot 01`** tag (its position) top left, and its duration bottom right.
- Linked `Script`, `Video`, `Task` as flat `#2A2A34` chips (staff only), from the ids already on the frame.
- **One right rail**, tabs `Comments | Frame details` (portal and guest: comments only), **composer pinned to the bottom**.
- Keys: `←` `→`, `Esc`. **Animatic:** browser only; steps by `durationMs` (null → 2 s, shown as such).
- **Phone:** one column or hero plus sideways filmstrip; comments below.

## 4. `OV5a`
- **Project hub, Edited cards (`OV1`):** each video is one tonal card (`--bg-surface`, 1px `--border-subtle`, radius 4): picture to the edges, 12px padding, title and due, two lines of description, then a hairline and a **bottom row aligned across the grid**: status (still changeable where allowed) left, editor right. The client is in the page header, not on each card.
- **Home**, top to bottom:
  - `Needs attention` strip, `Studio healthy` right-aligned when its list is empty (the list covers late and inactive people only; the words claim no more than that in its tooltip).
  - **Six KPI tiles:** People, In progress, In review, Overdue, Due soon, Delivered (this week): today's "Team at a glance" figures. 6 across, 3 then 2 on narrower screens.
  - Waiting on review (64×36 poster) beside Team workload (table rows, no inner box); Due soon and My tasks as the role has them.
  - **Uploads in 14 days**, cells stretching across the panel's width, beside **Storage** (meter, Used, Free, In your plan).
  - Widget order and visibility stay the user's saved layout.
- **Projects and clients:** grid default with `MediaGlyph`; list rows show counts and state.
- **Tasks:** lanes 288px; board scrolls horizontally with the last lane visibly continuing; card meta wraps instead of clipping; at 390 lane tabs.
- **Edited and Raw:** one `FilterBar` per section; selection bar appears in place of it.
- **Video Review bar above the player:** its own row above the `#050505` stage, never over the picture: draw tools (pen, arrow, rectangle, ellipse, text, eraser, colour swatches, widths) at the left, `Compare v1/v2` at the right. Both arrive with `P7-A3` (drawing is staff only; the eraser acts on the drawing not yet posted). `OV5a` builds the row; while it has nothing to hold it **is not rendered**: no placeholder, no dead control.
- **Video Review transport:** `-1f`, **play filled `--accent-bg`**, `+1f`, timecode; volume (today mute only), playback speed (new, `playbackRate`), full screen, a shortcuts popover. Frame stepping exists today; `OV5a` restyles it and claims no accuracy. Comments keep `Reply` and `Resolve`. A **`Compare v1/v2`** slot is reserved over the stage and renders nothing until the `P7-A3` comparison viewer ships (no dead control).
- **Video Review:** poster until first frame; `Details` becomes a rail tab (Comments | Details | Versions) so it can never be squeezed under the composer; one primary (`Approve`, `Deliver` or `Upload version` by state), secondaries `Request changes`, `Share`; `Archive`, `Download`, visibility in `⋯`; audience state stays in words. Transport row reserves `annotationControls` for `P7-A3` drawings (staff only).

## 5. `OV5b`
- **Portal:** hero, then `Also waiting`, then one list per kind with posters, in tonal cards; counts, no percentages.
- **Guest:** one deliverable; `Add your name to comment` opens once, then the composer stays.
- **Settings:** sections are tonal panels, one level deep (no legacy `Card` inside them); (notification copy was fixed by #127; the missing nav rail is `OV1`).
- **Billing and payouts:** dashboard (Billing already is, #129). #127 heads the figures `Your earnings`; the owner still gets no workspace totals, so add them (sum of the editors' balances already in the answer).
- **Platform:** unchanged layout, new tokens.
- **Auth:** 420px card, radius 2, tokens; legal pages get real text or are unlinked.
- **Empty states:** one `EmptyState` (icon, one line, one action) everywhere.
- **390 sweep:** one header row + one tab row; action rows collapse into `⋯`; bottom tabs always complete; every control 44px.

## 6. API coverage

`E` = exists today. `OV-API` = in the small server PR. `Web` = browser only.

| Planned feature | Endpoint / source | Status |
|---|---|---|
| Project header counts, people | `GET /projects/:projectId/workspace`, `…/members` | E (check the task count is in the workspace answer in OV1; else count from `GET /tasks?projectId=`) |
| Share panel | `GET/POST /share-links` | E |
| Storyboards section on project | `GET /projects/:projectId/storyboards` | E |
| Members panel | `…/members`, `…/member-assignments`, `…/client-access` | E |
| Home columns, posters | `GET /home`, `GET /review-queue`, `GET /dashboard/layout` | E |
| Canvas board, items, arrows | `GET/POST/PATCH/DELETE …/canvas[/items\|/edges]` | E |
| Asset drawer | `…/edited`, `…/raw`, `…/storyboards`, `/scripts`, `/tasks` | E (several calls; no unified search) |
| Card content | `POST /references/resolve` | E |
| Resize, note colour | `PATCH …/canvas/items` (`width`, `height`, `tone`) | E |
| Snap, align, tidy, minimap, zoom, undo | — | Web |
| Board comments | `…/canvas/comments` | E |
| Sections, edge colour | — | **OV-API** |
| Drawing shapes | — (`…/canvas/shapes`) | **OV-API** |
| Annotation in publication | — | **OV-API** |
| Client preview / publish | `…/canvas/publications[/preview]` | E |
| Script editor, versions, diff, review | `/scripts`, `/script-versions/:id[/diff\|/comments]` | E |
| Script media embeds | `POST /references/resolve` | E |
| Script assets tab | resolver over the references in the document | E |
| Width choice persisted | view preference `scripts` | **OV-API** (optional) |
| Storyboard frames, links, task from frame | `/storyboards/:id/frames…`, `…/links`, `…/task` | E |
| Linked badges | frame fields + resolver | E |
| Animatic, lightbox, filmstrip, gallery | stored `durationMs`, images | Web |
| Project `Scripts` tab | `GET /scripts?projectId=` | E (web route new) |
| Publish, presence, undo/redo, fit view | publications, canvas presence | E / Web |
| Frame stepping | player | E (restyle in OV5a) |
| Volume, speed, shortcuts popover | `<video>` | Web |
| Compare v1/v2 | — | `P7-A3` |
| Portal / guest storyboard comments | `/portal/storyboard-versions/:id`, `/share/:token/storyboard-versions/:versionId/comments` | E |
| Video poster | `posterUrl` on the version | E |
| Drawing on a frame | comment POST `annotation` | **OV-API** / P7-A |
| Payout workspace totals | `editors[]` of the payouts answer | Web |
| Deleted-in-projects counts | — | **OV-API** (optional) |
| Guides, Library | `/guides`, `/library` | E |
| Audit actions in words | `lib/audit-copy.ts` | Web |

Not planned because nothing backs it: live cursors, voice comments, scene AI, animatic audio or MP4 export, unified asset search, per-canvas permissions.

## 7. PR plan

Order: `OV1` → `OV-API` (may run beside OV1) → `OV2` (needs OV-API) · `OV3` · `OV4` · `OV5a` → `OV5b`. `OV3`, `OV4`, `OV5a` touch different folders and can run in parallel after `OV1`.
`fix/next-dev-issue` (#126), `fix/ui-bugs-batch-1` (#127) and `phase-7/billing-automation` (#129) have merged; see `audit/AUDIT.md` for what they fixed. `P7-A3` (comparison, drawings) comes after `OV5a` in the player files.

| PR | Scope | Main files | Risks |
|---|---|---|---|
| **OV1** shell and tokens | ladder (P1), `PageFrame`, two-row header, project header and four tabs, tree toggle, Raw folder cards, `MediaGrid` columns, tonal panel primitive, nav rail items and lucide icons, button edges and CTA heights, **Notifications settings nav rail: pass the role to the shell** | `apps/web/src/app/theme` CSS, `lib/design-tokens.ts`, `components/ui/{page-frame,page-header,section,media-grid,button}.tsx`, `components/settings/notification-settings-client.tsx`, `components/studio/app-studio-frame.tsx`, `components/shell/*`, `components/production/project-page.tsx`, design tests | every screen changes colour at once; `app-studio-frame` imports legacy `@repo/ui` |
| **OV-API** | `OV-API-SPEC.md` | `packages/shared/src/{drawing,canvas,canvas-limits,videos}.ts`, `packages/db`, `packages/commands`, `packages/authz` specs, `apps/api/src/{routes/canvas.ts,routes/videos.ts,lib/canvas-external.ts}` | leak through publication; migration slot race |
| **OV2** canvas | §3.1 | `components/{canvas,project-canvas,canvas-outside,drawing}/*` | spike stop rule; Excalidraw weight; keyboard parity |
| **OV3** scripts | §3.2 | `components/scripts/*`, `components/review/script-document.tsx` | BlockNote styling; live editing (Yjs) must not remount on width change |
| **OV4** storyboards | §3.3 | `components/storyboards/*`, `components/{portal,guest}/*board*` | portal/guest leak tests; lazy images |
| **OV5a** | §4 (not the project Edited cards, which are `OV1`), including the transport layout and `-1f`/`+1f` | `components/{home,hierarchy,tasks,production,review}/*` | review player is timing-sensitive; do not set `<video poster>` |
| **OV5b** | §5 | `components/{portal,guest,settings,payouts,platform,auth}/*`, `lib/audit-copy.ts` | money screens need the ConfirmButton flows re-tested |

Each PR: lint, types, touched tests, contrast test, and screenshots at 1440, 1920 and 390 against the mockups.
