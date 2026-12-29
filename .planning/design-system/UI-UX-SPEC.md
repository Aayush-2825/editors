# UI/UX design spec (OV0, not yet approved)

Base: `origin/main` `061c6f7`. Read with `audit/AUDIT.md` (what is wrong), `audit/RESEARCH.md` (what others do), `OV-API-SPEC.md` (server), `DESIGN_SYSTEM_PROPOSED_CHANGES.md` (tokens and rules) and `mockups/`. `DESIGN_SYSTEM.md` still rules until a change is approved. Stitch inputs: none on disk.

## 1. Information architecture: one home per feature

| Feature | Home | Also reachable from | Not there any more |
|---|---|---|---|
| What needs me | Home | Inbox badge | |
| Notifications, mentions | Inbox | | settings copy that mentions a bell |
| Clients, folders, projects | Projects + tree | Cmd+K | |
| A project's edited videos, raw files, script, storyboards | Project `Normal`, four sections in that order | tree, Cmd+K | |
| Canvas | Project `Canvas` tab (studio) | | |
| Members of a project | people avatars in the title row → side panel | Team | header text button |
| Share links | `Share` button in the title row → side panel | a video's `⋯` | header text button |
| Tasks of a project | `Tasks n` link at the right of the tab row → `/tasks?project=` | Home | header text button |
| Storyboards of a project | `Normal` section 4; `⋯ → All storyboards` | tree | header text button |
| Recently deleted (project) | title row `⋯` | Settings → Recently deleted | header text button |
| Recently deleted (workspace) | Settings | | |
| New video | the one primary button of the title row; `Upload` stays on the Edited section | rail `+ New` | |
| Review a video | Video Review (studio) | Review queue, Inbox, cards | |
| Review queue | `/review` | Home | |
| Scripts | `/scripts`; editor (reading) | project section | |
| Shot list, versions, review, comments, assets of a script | editor right rail, tabbed | | a second button row under the title |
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
Row 2  Normal | Canvas                                                               Tasks 7 →
```
At 390: row 1 is title, `New video`, `⋯` (Share, Members, Details inside); row 2 the tabs. State and client sit on one caption line under the title, which is not a row of controls.

## 2. `PageFrame`: four archetypes, two header rows

One component, `apps/web/src/components/ui/page-frame.tsx`: `<PageFrame archetype="reading|workspace|studio|dashboard" header={…} tabs={…} rail={…}>`. Screens stop setting their own `max-w-*`.

| Route | Archetype | Right rail | Below 1024 |
|---|---|---|---|
| `/` | dashboard | none | one column |
| `/inbox` | reading (760) | none | full |
| `/projects`, clients, folders | workspace | tree on the left | tree is a drawer |
| `/projects/[id]` Normal | workspace | Members / Shares panel | panel is a sheet |
| `/projects/[id]` Canvas | studio | assets (left), inspector/comments (right) | list view |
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

Shared studio anatomy: 48px top bar (back, title, state, audience in words, primary action) · left tool dock 48px · left drawer 280px · stage · right rail 340px (`SidePanel`, one at a time) · bottom-right view controls.

### 3.1 Canvas (`OV2`)
- **Dock:** Select `V`, Hand `H`, Note `N`, Arrow `L`, Section `S`, Draw `D`, Assets `A`. Undo and redo under it.
- **Assets drawer:** search; tabs Videos, Raw, Frames, Script, Tasks; drag onto the board or press Enter (lands at the centre of the view).
- **Inspector rail:** nothing selected → board comments; item → title, state, open, comments, note colour, width/height, layer order; several → align left/centre/right/top/middle/bottom, distribute, `Tidy` (grid of the selection).
- **View:** zoom percent (menu: fit, 100%, selection), minimap toggle, snap toggle (8-unit grid, edges and centres with guide lines). Micro-grid: dots every 24 units, hidden under 50% zoom.
- **Objects:** board-object surface (PROPOSED P2). Arrow handles on the middle of each edge, shown on hover, focus and selection. **Badges never overlap:** version top left, play centre, duration bottom right, audience/comment count in the caption line **below** the picture.
- **Draw mode:** dock turns into pen, line, arrow, rect, ellipse, text, colour (six tokens), width (three), Done. `Esc` leaves. See `OV-API-SPEC.md` §7.
- **Publish:** `Client preview` → dialog with what stays behind and the `include annotation layer` box, unchecked.
- **390:** list view; no editing.

### 3.2 Scripts (`OV3`)
Centred column, sticky 48px bar (breadcrumb, title, state, width toggle, `Publish version`, `⋯` with client link, make project, archive, delete). Media embeds: 16:9 framed, **max 480px wide**, one caption line with name, version, `Watch`. Tables: full column width, `--bg-chrome` header, hairline rows, tabular figures, horizontal scroll under 600. Right rail tabs: Comments · Review · Shots · Versions · Assets.

### 3.3 Storyboards (`OV4`)
- Grid: `repeat(auto-fill, minmax(280px, 1fr))`, frames 16:9 (or the board's ratio), board-object surface.
- Under each frame: `Shot 04 · 8s`, caption (2 lines), **linked badges** `Script`, `Video`, `Task` from the four ids already on the frame; a badge opens the thing. Staff only: portal and guest answers carry ids we do not turn into badges.
- Inspector rail: frame fields, links, comments on that frame; nothing selected → board comments and review.
- **Lightbox:** `←` `→` previous/next, `Esc`, caption and comments beside.
- **Animatic:** browser only; steps through frames by `durationMs` (null → 2 s, shown as such), play/pause, scrub bar with one segment per frame. No audio, no export, no new endpoint.
- **Portal and guest:** presentation view = one large frame, filmstrip below, comments for the shown frame at the side (below on phones); `Grid` toggle for the whole board. Replaces a comment box under every frame.

## 4. `OV5a`
- **Home:** dashboard, three columns at 1440: Needs attention + Waiting on review | Due soon + My tasks | Team + Storage + Uploads. Stat row stays text, not boxes. Waiting rows get a 64×36 poster (`review-queue` already sends `posterUrl`).
- **Projects and clients:** grid default with `MediaGlyph`; list rows show counts and state.
- **Tasks:** lanes 288px; board scrolls horizontally with the last lane visibly continuing; card meta wraps instead of clipping; at 390 lane tabs.
- **Edited and Raw:** one `FilterBar` per section; selection bar appears in place of it.
- **Video Review:** poster until first frame; `Details` becomes a rail tab (Comments | Details | Versions) so it can never be squeezed under the composer; one primary (`Approve`, `Deliver` or `Upload version` by state), secondaries `Request changes`, `Share`; `Archive`, `Download`, visibility in `⋯`; audience state stays in words. Transport row reserves `annotationControls` for `P7-A3` drawings.

## 5. `OV5b`
- **Portal:** hero, then `Also waiting`, then one list per kind with posters; counts, no percentages.
- **Guest:** one deliverable; `Add your name to comment` opens once, then the composer stays.
- **Settings:** security and notifications move off boxed cards to `Section`; notification copy says Inbox; settings pages pass the role to the shell.
- **Billing and payouts:** dashboard; owner sees workspace totals (sum of the editors' balances already in the answer), editor sees their own.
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
| Animatic, lightbox, filmstrip | stored `durationMs`, images | Web |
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
Coordinate first: branches `fix/ui-bugs-batch-1`, `fix/next-dev-issue` and `phase-7/billing-automation` are checked out on this machine and may own some audit bugs; MASTER §2 forbids two agents in the same files.

| PR | Scope | Main files | Risks |
|---|---|---|---|
| **OV1** shell and tokens | ladder (P1), `PageFrame`, two-row header, project header, `MediaGrid` columns, notification-page role | `apps/web/src/app/theme` CSS, `lib/design-tokens.ts`, `components/ui/{page-frame,page-header,section,media-grid}.tsx`, `components/studio/app-studio-frame.tsx`, `components/shell/*`, `components/production/project-page.tsx`, design tests | every screen changes colour at once; `app-studio-frame` imports legacy `@repo/ui` |
| **OV-API** | `OV-API-SPEC.md` | `packages/shared/src/{drawing,canvas,canvas-limits,videos}.ts`, `packages/db`, `packages/commands`, `packages/authz` specs, `apps/api/src/{routes/canvas.ts,routes/videos.ts,lib/canvas-external.ts}` | leak through publication; migration slot race |
| **OV2** canvas | §3.1 | `components/{canvas,project-canvas,canvas-outside,drawing}/*` | spike stop rule; Excalidraw weight; keyboard parity |
| **OV3** scripts | §3.2 | `components/scripts/*`, `components/review/script-document.tsx` | BlockNote styling; live editing (Yjs) must not remount on width change |
| **OV4** storyboards | §3.3 | `components/storyboards/*`, `components/{portal,guest}/*board*` | portal/guest leak tests; lazy images |
| **OV5a** | §4 | `components/{home,hierarchy,tasks,production,review}/*` | review player is timing-sensitive; do not set `<video poster>` |
| **OV5b** | §5 | `components/{portal,guest,settings,payouts,platform,auth}/*`, `lib/audit-copy.ts` | money screens need the ConfirmButton flows re-tested |

Each PR: lint, types, touched tests, contrast test, and screenshots at 1440, 1920 and 390 against the mockups.
