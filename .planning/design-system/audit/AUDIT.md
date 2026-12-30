# OV0 full-app audit

Base `origin/main` `061c6f7`. Captured 29 Dec 2026 (the machine's date) on throwaway Postgres, Redis and rustfs containers with seeded demo data, Next.js **dev** server, headless Chromium. Viewports 1440×900, 1920×1080, 390×844. Roles: owner, project manager, editor, script writer, client, guest, platform admin, signed out. 195 screenshots in `shots/` (WebP, desktop scaled to 960 wide). The 69 earlier PNGs in `codec-screenshots` were the first pass.

## How to read it
- **Dead gutter:** empty width to the right of the last visible text or control inside `main`, as a percentage of `main`, at 1440 / 1920. An automated approximation. A row stretched across the page counts as used even when its middle is empty, so `0`-`2` does not mean the width is well used (projects, scripts, review queue).
- **Header rows:** rows of title, meta and controls above the content at 1440 / 390, counted by eye.
- **Clipping, overlap, empty state, mobile, severity:** judged from the screenshots. "Not seen" means the seed never made that list empty.
- **Under 44px:** automated count of buttons, links, fields and tabs on the 390 page (inline text links included).
- **Console:** dev server only. No production build was audited.

## Fixed after the capture

The table and screenshots show `061c6f7`. `main` at `3da2b82` has since merged #126, #127 and #129. Marked below from their code and descriptions; **not re-captured**.

## Route by route

| Route | Roles captured | Target archetype | Dead gutter % 1440 / 1920 | Header rows | Clipping | Overlap | Empty state | 390 | Console | Severity |
|---|---|---|---|---|---|---|---|---|---|---|
| `/` | owner, manager, editor, writer | dashboard | 2 / 1 | 2 / 2 | none | none | good: "All clear" line | stats and team table restack; long scroll | none | Low |
| `/inbox` | owner | reading | 2 / 1 | 3 / 4 | none | none | weak: icon and one line, no action | segment control wraps to two rows | none | Low |
| `/projects` | owner | workspace | 2 / 1 | 4 / 4 | none | none | not seen | tree becomes a drawer; fine | none | Low |
| `/projects/clients/[id]` | owner | workspace | 2 / 1 | 2 / 3 | 390: folder name cut | none | not seen | name truncated with room to wrap | none | Low |
| `/projects/folders/[id]` | owner | workspace | 2 / 1 | 2 / 3 | 390: names and breadcrumb cut | none | not seen | breadcrumb reads "C… / Nimb… / Spring 202…"; 1 controls under 44px | none | Medium |
| `/projects/[id]` | owner, manager, editor, writer | workspace | 0 / 0 | **8 / 11** | card descriptions cut; breadcrumb collapses | none | weak: blank tile for a video with no cut | header fills the first screen at 390; 5 controls under 44px | none | **High** |
| `/projects/[id]?tab=canvas` | owner | studio | 1 / 1 | **8 / 11** | board starts below the fold at 390; titles cut | none on the board | owner sees an empty "Not available" card (cause not checked) | list view only; same header stack; 1 controls under 44px | none | **High** |
| `/projects/[id]/deleted` | owner | workspace | 3 / 2 | 3 / 3 | 390: breadcrumb | none | n/a | fine; 1 controls under 44px | none | Low |
| `/tasks` | owner, editor | workspace | 0 / 2 | 4 / 6 | **Approved lane meta cut; lanes cut at the edge** | none | weak: "No tasks" text in empty lanes | one lane and a sliver; filters take three rows; 1 controls under 44px | none | **High** |
| `/review` | owner | workspace | 2 / 1 | 2 / 3 | 390: third segment at the edge | none | not seen | rows restack well | none | Low |
| `/projects/[id]/videos/[id]` | owner, manager, editor | studio | 2 / 1 | 2 / 4 | **1440: `Details` squeezed under the composer (owner, with comments)** | composer over Details | weak: black player until frame one | actions take two rows before the player | HLS 404 (seed) | **High** |
| `/scripts` | owner, writer | workspace | 2 / 1 | 3 / 4 | **390: titles cut to "Spri…"** | none | not seen | title column loses to the meta column | none | Medium |
| `/scripts/[id]` | owner, writer | reading | 2 / 1 | 5 / 8 | 390: title scrolls under the bar | none | n/a | eight rows of controls before text | none | **High** (double "Approved" fixed by #127) |
| `/projects/[id]/storyboards` | owner | workspace | 2 / 1 | 3 / 3 | none | none | not seen | fine | none | Low |
| `/storyboards/[id]` | owner | studio | 2 / 1 | 5 / 7 | 390: captions cut at two lines | none | not seen | two-up frames; action rows wrap | none | Medium |
| `/chat` | owner | studio | 3 / 2 | 2 / 2 | none | none | good: "No messages yet" | thread is not visible beside the list; boxed panels; 2 controls under 44px | none | Medium |
| `/team` | owner, manager | workspace | 2 / 1 | 3 / 3 | none | none | not seen | rows restack well | none | Low; client reviewer label fixed by #127 |
| `/payouts` | owner, manager, editor | workspace | 2 / 1 | 2 / 2 | none | none | ~~owner and manager see $0.00 while $850 is pending~~ fixed by #127 | forms stack; long | none | Low after #127 |
| `/billing` | owner | dashboard | 34 / 51 | 2 / 2 | none | none | n/a | fine | none | fixed by #129 (`PageFrame` dashboard) |
| `/library` | owner | workspace | 2 / 2 | 2 / 3 | 390: workspace name cut | none | good words, boxed card | top bar is crowded; 8 controls under 44px | none | Medium |
| `/guides` | owner | workspace | 22 / 26 | 1 / 1 | none | none | good words, boxed card | top-bar button replaces the title | none | Medium |
| `/settings` | owner, manager, editor | reading | 74 / 81 | 2 / 2 | none | none | weak: "Choose a section." in an empty page | list only; fine | none | Medium |
| `/settings/security` | owner | reading | 19 / 40 | 2 / 2 | none | none | n/a | long stack of boxed cards; 3 controls under 44px | none | Medium |
| `/settings/notifications` | owner | reading | 15 / 24 | 2 / 3 | none | none | n/a | **bottom bar shows only "More"**; desktop rail empty; 3 controls under 44px | none | **High**: nav rail still missing (`OV1`); copy fixed by #127 |
| `/settings/billing` | owner | dashboard | 34 / 51 | 2 / 3 | none | none | n/a | fine | none | fixed by #129 (`PageFrame` dashboard) |
| `/settings/audit` | owner | workspace | 62 / 72 | 2 / 3 | none | none | ~~"made a change to something"~~ fixed by #127 | fine | none | Medium |
| `/settings/deleted` | owner | reading | 34 / 39 | 2 / 3 | none | none | says 0.48 GB deleted, then "Nothing was deleted lately" | fine | none | fixed by #127 (words) |
| `/portal` | client | dashboard (portal 1120) | 2 / 2 | 1 / 1 | 390: script and board names cut | none | not seen | good | none | Low |
| `/portal/videos/[id]` | client | studio | 4 / 4 | 2 / 2 | none | none | black player | actions are clear | HLS 404 (seed) | Medium |
| `/portal/scripts/[id]` | client | reading | 29 / 29 | 3 / 3 | none | none | n/a | good; dev badge "1 Issue" | **React missing `key`** ("1 Issue"), fixed by #126 | Medium |
| `/portal/storyboards/[id]` | client | studio | 2 / 2 | 3 / 3 | none | none | an empty comment box beside every frame | 4,000 px of frames and boxes | none | **High** (lazy shots fixed by #127; layout open) |
| `/portal/projects/[id]/canvas` | client | studio | 0 / 0 | 4 / 3 | titles cut with ellipsis | **390: list rows overlap ("Leads to" over titles)** | n/a | list is unreadable in places | none | **High** |
| `/share/[token]` video | guest | studio | 2 / 2 | 2 / 2 | none | none | black player | good | HLS 404 (seed) | Medium |
| `/share/[token]` script | guest | reading | 37 / 37 | 3 / 3 | none | none | n/a | good; dev badge "1 Issue" | **React missing `key`** ("1 Issue"), fixed by #126 | Medium |
| `/share/[token]` storyboard | guest | studio | 2 / 2 | 4 / 4 | none | none | not seen | 4,400 px single column | none | **High** (lazy shots fixed by #127; layout open) |
| `/share/[token]` canvas | guest | studio | 0 / 0 | 4 / 3 | titles cut with ellipsis | none | n/a | list view reads well | none | Low |
| `/admin` | platform | dashboard | 3 / 2 | 3 / 4 | none | none | good: "No requests yet" | table drops columns; fine | none | Low |
| `/sign-in` | public | reading | 36 / 39 | 1 / 1 | none | none | n/a | fine; boxed card; 4 controls under 44px | none | Low |
| `/forgot-password` | public | reading | 36 / 39 | 1 / 1 | none | none | n/a | fine; 1 controls under 44px | none | Low |
| `/reset-password` | public | reading | 36 / 39 | 1 / 1 | none | none | n/a | fine; 1 controls under 44px | none | Low |
| `/verify-email` | public | reading | 36 / 39 | 1 / 1 | none | none | n/a | fine; 1 controls under 44px | none | Low |
| `/accept-invite` | public | reading | 36 / 39 | 1 / 1 | none | none | n/a | fine; 2 controls under 44px | none | Low |
| `/auth/link-expired` | public | reading | 36 / 39 | 1 / 1 | none | none | n/a | fine; 2 controls under 44px | none | Low |
| `/auth/workspaces` | public | reading | 36 / 39 | 1 / 1 | none | none | signed out it shows sign-in | fine; 4 controls under 44px | none | Low |
| `/request-access` | public | reading | 36 / 39 | 1 / 1 | none | none | n/a | fine; 2 controls under 44px | none | Low |
| `/` (root host) | public | outside the app frame | 2 / 2 | 1 / 1 | none | none | n/a | header buttons wrap to two lines; red CTA is off-token; 14 controls under 44px | none | Medium |
| `/contact` | public | reading | 33 / 37 | 1 / 1 | none | none | **one-line stub** | fine | none | Medium |
| `/privacy` | public | reading | 29 / 34 | 1 / 1 | none | none | **one-line stub** | fine | none | Medium |
| `/terms` | public | reading | 29 / 34 | 1 / 1 | none | none | **one-line stub** | fine | none | Medium |

## Across the app
1. **The page never says how wide it is.** Fixed `max-w-*` per screen: 24-26% dead at 1920 on Guides and Notifications, 40-51% on Security and Billing, 72-81% on Settings index and Audit log, while the script editor keeps a left-aligned column.
2. **Surfaces barely separate from the page.** Largest tone step from the page today is 1.18:1 (see `../DESIGN_SYSTEM_PROPOSED_CHANGES.md`).
3. **Header stacking** on project, script and storyboard.
4. **Legacy boxed cards** on library, guides, chat, security, notifications and auth.
5. **Black players** wherever a cut has no first frame yet.

## Bug map

| Reported | What it is | Where | Lane |
|---|---|---|---|
| `1 Issue` badge | React "unique `key`" warning: the `checkListItem` branch renders an array without keys | `components/review/script-document.tsx:113`, portal and guest script | ~~OV3~~ **fixed by #126** |
| Blank portal and guest storyboard shots | Capture artefact: `loading="lazy"` images were never scrolled into view. With scrolling they load. The page still needs a presentation view | `components/storyboards/frame-picture.tsx` | **fixed by #127** (eager loading); presentation view still **OV4** |
| Duplicate labels | A script-block card uses the text's first line as title and the whole text as body | canvas `outside-canvas.tsx` `titleOf` | **OV2** |
| Payouts `$0.00` | `myRow` falls back to `editors[0]`, so a non-editor sees one row's zeros as totals | `payouts-workspace-client.tsx:141` | **fixed by #127** ("Your earnings", no fallback); owner totals still **OV5b** |
| Notifications copy | Mentions a top-bar bell that does not exist; "Open chat" under in-app notifications | `notification-settings-client.tsx` | **fixed by #127** |
| Notifications page has no navigation | The page passes no role to the shell | same file | **open: OV1** (rail not shown, the role is not passed to the shell; checked on `3da2b82`) |
| Recently deleted mismatch | Storage counts deleted files; the list only holds projects and folders | Settings → Recently deleted | **fixed by #127** (words); counts **OV-API**, optional |
| Audit log copy | Unknown action falls back to "made a change to something" (seen for `seed.completed`, a seed-only action) | `lib/audit-copy.ts` | **fixed by #127** |
| Tasks clipping | Lane card meta does not wrap; last lane is cut | tasks board | **OV5a** |
| Mobile headers | Up to 11 rows; breadcrumbs collapse to single letters | project, script, storyboard, library | **OV1**, then **OV3**/**OV4** |
| Video Review black player | No poster by design (the first presented frame calibrates the clock). The seed also has no HLS, so it stays black here | `review-player.tsx` | **OV5a** (poster image over the video) |
| Clipped `Details` | One scrolling panel; the composer covers it | `review-surface.tsx` | **OV5a** (rail tabs) |
| Portal canvas list overlap at 390 | Found in this audit | canvas list view | **OV2** |

## Not checked
- Playback, seeking and frame comments on a real stream (the seeded videos have no HLS).
- A production build, a real phone, Safari, Firefox, screen readers, keyboard order.
- Error, offline, quota and permission-denied states; dialogs, menus and open side panels; a brand-new empty workspace.
- Project manager, editor and script writer only on the routes listed in their rows; the rest were captured as owner.
- The script writer's project page shows `New video`, `Upload` and `Recently deleted`. Not checked against the permission matrix, so not filed as a bug.
- The canvas "Not available" card: cause not investigated (it may be the seed).
- The rows marked fixed by #126, #127 and #129 were not re-captured.
- #127 also fixed two things this table did not list: the doubled "Approved" on a script header and client reviewers shown as "In-house".
