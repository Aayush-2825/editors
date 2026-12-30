# UI/UX design spec (OV0, not yet approved)

Base: `origin/main` `3da2b82` (audit screenshots are from `061c6f7`, before #126, #127, #129). Read with `audit/AUDIT.md` (what is wrong), `audit/RESEARCH.md` (what others do), `OV-API-SPEC.md` (server), `DESIGN_SYSTEM_PROPOSED_CHANGES.md` (tokens and rules) and `mockups/`. `DESIGN_SYSTEM.md` still rules until a change is approved. Stitch references (`C:\dev\stitch-refs`, 21 screens) are used for panel hierarchy, spacing and density only; no image, field or merged route is taken from them.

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

Raw folders: compact horizontal cards, 240px minimum. Edited: Grid / List toggle.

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
- **Top bar:** breadcrumb, `Normal | Canvas` and the project tabs, presence avatars (the existing presence line, as faces), published state in words, `Show as list`, `Client preview`, **`Publish`** (owner and PM, `publish_version`; opens the same preview dialog).
- **Floating dock, bottom centre:** Select `V`, Hand `H` | Note `N`, Arrow `L`, Section `S`, Draw `D` | Undo, Redo.
- **Draw sub-bar**, above the dock while `Draw` is on: pen, line, arrow, rect, ellipse, text, six colour tokens, three widths, Done. `Esc` leaves. See `OV-API-SPEC.md` §7.
- **Project Assets:** a floating drawer at the top left, closed to a `Project Assets 12` button. Open: search; Videos, Raw, Frames, Script, Tasks; drag onto the board or press Enter (lands at the centre of the view). It floats over the board and takes no width.
- **Inspector rail:** nothing selected → board comments; item → title, state, open, comments, note colour, width/height, layer order; several → align, distribute, `Tidy`.
- **View, bottom right:** zoom percent, **Fit view**, snap toggle (8-unit grid), minimap. Micro-grid: dots every 24 units, hidden under 50% zoom.
- **Objects:** tonal panel surface (`PROPOSED` P2). Arrow handles on the middle of each edge. Badges never overlap: version top left, duration bottom right, audience and comment count in the caption line below the picture.
- **Publish dialog:** what stays behind, and the `include annotation layer` box, unchecked.
- **390:** list view; no editing.

### 3.2 Scripts (`OV3`)
Centred column, sticky header in two rows: (1) back arrow and `Scripts /` breadcrumb, title, review state in words, running time **`0:34 of 1:00`** (today's `RunningTimeLine`), `Publish version`, `⋯` (details, client link, make project, archive, delete); (2) width toggle, `Outline`, and **`+ Video` `+ Picture` `+ File`** (today's insert controls, shown when the editor can type). Media embeds: 16:9, max 480px, one caption line. Tables: full column width, `--bg-chrome` header, hairline rows, horizontal scroll under 600.
Right rail: **exactly four tabs, `Comments · Shots · Versions · Assets`**, equal width, never scrolling sideways. A review request and its decision stand at the top of Comments.

### 3.3 Storyboards (`OV4`)
- **Editor grid:** `repeat(auto-fill, minmax(230px, 1fr))`, frames in the board's ratio, tonal panel surface.
- Under each frame: `Shot 04 · 8s`, caption (2 lines), **linked tags** `Script`, `Video`, `Task` as flat `#2A2A34` chips (radius 2, not pills, not underlined links), from the ids already on the frame. Staff only.
- Header: `Play animatic`, **`Upload images`** (today's `Add pictures`, never inside `⋯`), primary `Add frame`, `⋯`.
- **One comments rail** (340) with tabs `Comments | Frame details`.
- **Presentation | 3-Col Gallery** toggle. Presentation: one hero frame, caption, previous/next, and a filmstrip of the shots along the bottom. 3-Col Gallery: the whole board, three across. **Portal and guest use this same screen** with their own comment rules: no tags, no team notes, no audience control. It replaces a comment box under every frame.
- Keys: `←` `→` previous and next, `Esc` closes the lightbox.
- **Animatic:** browser only; steps by `durationMs` (null → 2 s, shown as such). No audio, no export, no new endpoint.
- **Phone:** hero, filmstrip scrolls sideways, comments below.

## 4. `OV5a`
- **Home:** dashboard in tonal panels. A slim **Needs attention** strip across the top (one line when all clear); then Waiting on review, Due soon, Team; then **Uploads in 14 days** (today's heatmap) and the full **Storage** breakdown (meter, Used, Free, In your plan). Figures stay text inside one panel, never boxes in a box. Waiting rows get a 64×36 poster (`review-queue` already sends `posterUrl`). Widget order and visibility stay the user's layout.
- **Projects and clients:** grid default with `MediaGlyph`; list rows show counts and state.
- **Tasks:** lanes 288px; board scrolls horizontally with the last lane visibly continuing; card meta wraps instead of clipping; at 390 lane tabs.
- **Edited and Raw:** one `FilterBar` per section; selection bar appears in place of it.
- **Video Review transport:** `-1f`, play, `+1f`, timecode; volume (today mute only), playback speed (new, `playbackRate`), full screen, a shortcuts popover. Frame stepping exists today; `OV5a` restyles it and claims no accuracy. Comments keep `Reply` and `Resolve`. A **`Compare v1/v2`** slot is reserved over the stage and renders nothing until the `P7-A3` comparison viewer ships (no dead control).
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
| **OV1** shell and tokens | ladder (P1), `PageFrame`, two-row header, project header and four tabs, tree toggle, Raw folder cards, `MediaGrid` columns, tonal panel primitive, button edges and CTA heights, **Notifications settings nav rail: pass the role to the shell** | `apps/web/src/app/theme` CSS, `lib/design-tokens.ts`, `components/ui/{page-frame,page-header,section,media-grid,button}.tsx`, `components/settings/notification-settings-client.tsx`, `components/studio/app-studio-frame.tsx`, `components/shell/*`, `components/production/project-page.tsx`, design tests | every screen changes colour at once; `app-studio-frame` imports legacy `@repo/ui` |
| **OV-API** | `OV-API-SPEC.md` | `packages/shared/src/{drawing,canvas,canvas-limits,videos}.ts`, `packages/db`, `packages/commands`, `packages/authz` specs, `apps/api/src/{routes/canvas.ts,routes/videos.ts,lib/canvas-external.ts}` | leak through publication; migration slot race |
| **OV2** canvas | §3.1 | `components/{canvas,project-canvas,canvas-outside,drawing}/*` | spike stop rule; Excalidraw weight; keyboard parity |
| **OV3** scripts | §3.2 | `components/scripts/*`, `components/review/script-document.tsx` | BlockNote styling; live editing (Yjs) must not remount on width change |
| **OV4** storyboards | §3.3 | `components/storyboards/*`, `components/{portal,guest}/*board*` | portal/guest leak tests; lazy images |
| **OV5a** | §4, including the transport layout and `-1f`/`+1f` | `components/{home,hierarchy,tasks,production,review}/*` | review player is timing-sensitive; do not set `<video poster>` |
| **OV5b** | §5 | `components/{portal,guest,settings,payouts,platform,auth}/*`, `lib/audit-copy.ts` | money screens need the ConfirmButton flows re-tested |

Each PR: lint, types, touched tests, contrast test, and screenshots at 1440, 1920 and 390 against the mockups.
