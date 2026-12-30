# Codec Studio design system (Gate 1)

Location in repo: `.planning/design-system/DESIGN_SYSTEM.md`. Source of truth for every UI agent.
The first mock-ups (Stitch exports) used boxed cards and were removed on 22 Dec 2026; they remain in git history. `C:\dev\stitch-refs\` (on the owner's machine, never committed) is the finish reference for `OV1`–`OV5b`, below real APIs, `UI-UX-SPEC.md` and these rules (`UI-UX-SPEC.md` §0). Section 11 keeps the rules that came out of reviewing them.

> **Flat and minimal is a hard rule (client decision, 21 Dec 2026). Section 12 holds it, and wins over any older sentence here.** Screens that shipped before it keep their look until a PR of `MASTER-EXECUTION-PLAN.md` touches them; from then on section 12 applies to the whole screen. The primitives come in P1-B.

## 1. Principles

1. **State and ownership, not storage.** Screens answer "what needs me?" before "where is the file?".
2. **One primary action per page.** `PageHeader` enforces it with `primaryAction` and `secondaryActions` slots.
3. **Colour means state, never decoration.** Every status colour is paired with a dot or icon and a text label.
4. **The media surface is neutral.** The player stage is always `--media-stage` with white controls, so chrome never skews a colour grade.
5. **Audience is never ambiguous.** Anything that can reach a client is labelled "Client can see" in words.
6. **No dead controls, no "Coming soon".** A control or tab exists only when it works and the role may use it.
7. **Server decides, UI explains.** Permissions come from `_perm`; the UI shows the reason from a fixed copy map, never a raw server message.
8. **Dense where staff work, calm where clients work.** Two density modes (section 2.7).
9. **Structure is space and a hairline; a box only as a tonal panel in the places section 12.8 names.** Small type, small thin icons (section 12).

## 2. Tokens

All values below are the **dark theme**. Components use semantic names only, never hex and never palette names (`vermilion`). A light theme later means redefining the same variables under `:root[data-theme="light"]`. No `dark:` variants in components.

### 2.1 Surfaces and borders

"Studio Graphite": a ladder of four cool greys, each one step lighter than the one below it. Components read the role names, not the steps.

| Step | Dark value | Roles that read it |
|---|---|---|
| `--surface-0` | `#0B0B0E` | `--bg-canvas` |
| `--surface-1` | `#15151B` (panel) | `--bg-chrome`, `--bg-surface` |
| `--surface-2` | `#1F1F27` (object) | `--bg-inset`, `--bg-object` |
| `--surface-3` | `#2A2A34` (raised) | `--bg-raised`, `--bg-selected`, `--bg-floating` |

| Token | Dark value | Use |
|---|---|---|
| `--bg-canvas` | step 0 | page canvas |
| `--bg-chrome` | step 1 | what stands around the work: rail, project tree, top bar, bottom tab bar, headers of tables and lanes |
| `--bg-surface` | step 1 | side panels, drawers, tonal panels on the page, the frame of a picture |
| `--bg-inset` | step 2 | text fields, filters, code; not containers |
| `--bg-object` | step 2 | an item standing on a panel region, rail or board (12.8) |
| `--media-stage` | `#050505` | player stage and thumbnails' letterbox; stays dark in any theme |
| `--bg-raised` | step 3 | secondary buttons, hover of a row |
| `--bg-selected` | step 3 | selected tab, segment, list row, active item of the rail and tree |
| `--bg-floating` | step 3 | menus, dialogs, popovers, tooltips, toasts |
| `--border-subtle` | `#34343F` | structural hairlines. Draw each border once: where two parts meet, one of them has it |
| `--border-frame` | `#44444F` | the resting edge of a picture, a secondary button, a segmented control and a floating layer |
| `--border-control` | `#767686` | fields, selects, checkboxes and toggles only (3:1 on all four steps) |
| `--overlay-scrim` | `rgba(0,0,0,0.6)` | dialog backdrop |
| `--folder-back` | `#3C3489` | Codec drawings (12.3, 12.10): the face behind. Depth only: too dark to carry a shape |
| `--folder-front` | `#7F77DD` | Codec drawings: the face in front, and the shape of a two-tone icon |
| `--folder-clip` | `#5DCAA5` | Codec drawings: green accent (video, a go-ahead) |
| `--folder-photo` | `#F0997B` | Codec drawings: coral accent (picture, roof, lid) |
| `--folder-page` | `#FAC775` | Codec drawings: amber accent (script, document) |
| `--folder-ink` | `--bg-surface` | Codec drawings: the marks and gaps cut out of the faces |
| `--icon-secondary` | `#6058C4` | the second part of a two-tone icon (12.3, 18 to 24px): 3:1 on `--bg-canvas` and `--bg-surface`, a step below `--folder-front`. Large drawings keep `--folder-back` |

The largest step from the page is 1.38 (canvas to raised). Canvas to panel is only 1.08, so a panel that meets the page always carries the hairline: tone alone is never the separator. Hover and selection share step 3, so what is selected also has a bar or a check (12.2).

Two utilities keep hover and selection visible inside what floats. `layer-floating` paints step 3 and moves `--bg-raised` and `--bg-selected` inside it to step 2. `layer-drawer` paints step 1. Unfilled progress tracks use `--track-hatch`.

### 2.2 Text and accent

| Token | Dark value | Use |
|---|---|---|
| `--fg-strong` | `#FFFFFF` | page titles, active nav icon |
| `--fg-primary` | `#F0F0F5` | body text (avoids pure-white halation on black) |
| `--fg-secondary` | `#A1A1B0` | secondary text |
| `--fg-muted` | `#9494A3` | captions; never below 12px; 4.5:1 or better on all four steps |
| `--fg-disabled` | `#5A5A66` | disabled text only; never the sole disabled signal |
| `--accent-bg` / `--accent-fg` | `#5E6AD2` / `#FFFFFF` | the one primary CTA. No other control has this fill, except the 16px box of a ticked or mixed checkbox, which also has a tick or a line |
| `--accent-bg-hover` | `#4F5BC4` | the primary CTA under the pointer |
| `--accent-text` | `#8B95F2` | accent words and links, and the 2px bar of what is active. Never a fill |
| `--focus-ring` | `#8B95F2` | 2px ring, 2px offset, on every focusable element |

### 2.3 Status system

Each status has four tokens:: `--status-<name>-solid` (dot, bar, solid chip), `--status-<name>-fg` (text on dark), `--status-<name>-tint` (chip and row background, 14% alpha of solid). Text placed on a solid fill uses `--status-<name>-on` (`#050505`).

| Name | Solid | Means | Used for |
|---|---|---|---|
| `urgent` | `#FA4A1D` | blocked on us, overdue, failed | overdue, changes requested, payment failed |
| `attention` | `#FFD12E` | waiting on someone, nearing a limit | in review, read-only, inactive editor, usage 80% or more |
| `success` | `#4ADE80` | done and accepted | approved, paid |
| `progress` | `#C084FC` | being worked on | editing |
| `info` | `#60A5FA` | informational, outbound | delivered, "Client can see" |
| `neutral` | `#A1A1AA` | no state | draft, archived |

Tint is the solid colour at 14% alpha composited over the surface it sits on. Text on a tint uses `-fg`, which has explicit values (checked at 4.5:1 or better on the tint over all four steps):

| Token | Dark value | Note |
|---|---|---|
| `--status-urgent-fg` | `#FF7A59` | lighter than solid; the solid `#FA4A1D` is for dots, bars and fills only |
| `--status-attention-fg` | `#FFD12E` | same as solid |
| `--status-success-fg` | `#4ADE80` | same as solid |
| `--status-progress-fg` | `#CD9BFD` | lighter than solid |
| `--status-info-fg` | `#7AB2FB` | lighter than solid |
| `--status-neutral-fg` | `#B0B0B9` | lighter than solid |

Rules:
- Default chip is **tinted** (tint background, `-fg` text, leading dot). Solid chips only for the single hero status on a page (portal hero, review status bar).
- Vermilion is never used as a decorative or "danger-looking" accent on a normal action (no red dot on "Request changes").
- Status colours never encode quantity. Charts use the `--viz-1` to `--viz-5` ramp from graphite to indigo: `#262633`, `#333A73`, `#4A55AE`, `#5E6AD2`, `#8B95F2`.
- Do not put white text on solid vermilion: white on `#FA4A1D` is about 3.5:1, which fails AA for body text. Use `--status-urgent-on`.
- Role badges are neutral; Client uses info tint, never status colours.

### 2.4 Typography

Fonts: `Plus Jakarta Sans` (400, 500, 600, 700) and `JetBrains Mono` (500), both through `next/font`, self-hosted, Latin subset.
Check before relying on it: the Plus Jakarta Sans font file must contain the `tnum` OpenType feature (list GSUB features with `fontTools`). If it does not, numeric table columns use the mono font at 13px.

| Role | Size / line / weight | Tracking |
|---|---|---|
| display | 22 / 28 / 600; portal hero and sign-in only | -0.01em |
| h1 | 18 / 24 / 600; page title | -0.01em |
| h2 | 14 / 20 / 600; section title | 0 |
| h3 | 13 / 18 / 600 | 0 |
| body | 13 / 18 / 400 (portal, guest, script text: 15 / 22) | 0 |
| body-sm | 12 / 16 / 400 | 0 |
| caption | 12 / 16 / 500 | 0 |
| mono | 12 or 13 / 16 / 500 | 0 |

Mono is only for timecodes, version labels (`v2`) and audit before/after values. Metrics and tables use `font-variant-numeric: tabular-nums`. Minimum text size is 12px.

The space of Plus Jakarta Sans is only 0.17em wide, so `--word-gap` (0.1em) is added to every element, form controls included, and taken back in mono. Figures are `tabular-nums` everywhere, from the body.

### 2.5 Spacing, radii, layout constants

- Spacing scale: 4, 8, 12, 16, 20, 24, 32. `rail-w` 48, `topbar-h` 52, page gutter 16 (24 from 1440 up).
- Radii: **0** for every part of the layout (sections, lists, rows, lanes, side rails, pictures); `panel` **4** for a tonal panel on the page (12.8). `sm` **2** for controls and floating layers (buttons, inputs, menus, dialogs, drawers). `full` only for avatars and status dots, not for count badges.
- `tile`, `well` and `bento` are legacy. New and changed screens do not use them; the tokens go when their last user does. The concentric rule goes with them.
- **Viewport layouts:** studio pages (4.4) and Review are single-viewport; elsewhere tables scroll with the page, with sticky headers.

### 2.6 Motion

120ms ease-out for hover and press, 200ms for panels, 160ms for Kanban snap-back. A Codec drawing or icon (12.3) makes its one gesture in 200ms (`--dur-art`) on `ease-snap`, a slight overshoot; parts that follow one another are 25ms apart. Nothing loops. All motion off under `prefers-reduced-motion`: movement is written `motion-safe:`, so that nothing jumps to its moved place either.

### 2.7 Density

`data-density="comfortable"` (client portal, guest, settings) and `"compact"` (staff lists, Kanban, queues, tables).
- Row height: 44 / 36. Control height: 36 / 28. A `FilterBar` is 36 at any density (`--toolbar-h`). On touch devices every hit area is at least 44px, whatever the drawn size.
- Default is `compact` inside the staff app and `comfortable` in the portal, guest and settings screens (`AppStudioFrame density="comfortable"`).
- `p-card` and `--card-pad` serve the screens not yet moved to section 12. New sections have no inner padding: the page gutter is the edge.
- Page gutter: 16 below 1440px wide, 24 from 1440 up, at either density.
- Staff page headers: 16 between header and content blocks (12 on a project page), 4 between a title and its subtitle.

## 3. Light-theme readiness checklist

- Component CSS reads only semantic variables from section 2.
- Tailwind theme maps semantic names (`bg-surface`, `text-fg-secondary`, `border-control`, `text-status-urgent`).
- Shadows are not used for elevation in dark; elevation is the surface step. A light theme adds shadow tokens (`--shadow-card`, `--shadow-pop`) set to `none` in dark.
- Images and media never depend on theme.

## 4. Shells and navigation

Four shells, each its own layout: **App** (staff), **Client Portal**, **Guest Share**, **Platform Admin**.

### 4.1 App shell
- Brand label shows the agency's workspace name inside tenant routes, and \"Codec Studio\" on auth pages and /admin.
- Left rail, 48px wide, 18px icons with a 44px hit area, a hairline on its right side. It and the tree stand on `--bg-chrome`. Active item: `--fg-strong` icon on `--bg-selected` and a 2px `--accent-text` bar at the edge. No circle, no floating pill.
- On `/projects` and below, the **tree of clients, folders and projects** stands beside the rail (240px, collapsible, a drawer below 1024px).
- Rail items come from one data-driven registry filtered by role and feature flag: Home, Inbox (badge, capped at 99+), Projects, Review queue, Payouts (owner and editor; hidden from scriptwriter and platform admin), Billing (owner), Team, Settings, and `+ New` pinned at the bottom. Tasks, Scripts and Chat are on it for the four staff roles.
- Every rail item has `aria-label`, a tooltip after 300ms hover or focus with name, and shortcut where one exists, and a "pin labels" toggle that expands the rail to 208px with text. Default is collapsed. The pin choice persists per user.
- **Studio bar:** canvas, script, storyboard and review replace the top bar with one 48px studio bar; `Cmd+K` still works.
- Top bar, 52px: breadcrumbs, a plain `Search or Cmd+K` field, avatar menu. A hairline below. **No back/forward arrows** (the browser has them). **No separate bell**: the Inbox rail icon carries the unread badge. A "Customize" control appears on Home only, and only once Home customization exists.
- Right context-panel slot: reusable region, 340 to 420px, collapsible, used by the review panel, by Members and Shares of a project, by canvas comments and by chat. One at a time. Below 1280px it becomes an overlay.

### 4.2 Breakpoints
- 1280 and up: full shell. 1024 to 1279: rail collapsed, context panel as overlay. Below 1024: rail replaced by a bottom tab bar (Home, Inbox, Projects, Review, More).
- Mobile scope for Gate 1: **Client Portal, Guest Share, Deliverable Review (watch, comment, approve), Inbox**. Everything else is usable but desktop-first: Kanban becomes lane tabs, tables become stacked rows, dashboards stack in one column.

### 4.3 Other shells
- **Client Portal**: top bar with studio brand and client user chip, no rail, content max width 1120, centered, `comfortable` density.
- **Guest Share**: one deliverable, no navigation, no account chrome.
- **Platform Admin** (`/admin`): own shell, 3px `--status-info` stripe across the top and a persistent "Platform admin" label so it can never be mistaken for a tenant. Text-labelled side list (Workspaces, Users, Billing events, System). Dense tables. It never renders client media thumbnails.

### 4.4 Width archetypes and the header budget
`PageFrame` (`components/ui/page-frame.tsx`) sets the width; screens do not set their own `max-w-*`.

| Variant | Width |
|---|---|
| `reading` | centred, 760px at most, optional right rail; Scripts add `Standard \| Wide \| Two-Column` |
| `workspace` | full width, page gutter only |
| `studio` | full bleed; docked right rail 340px (380 from 1900); no page scroll |
| `dashboard` | 1440px at most, centred, 1 / 2 / 3 columns below 1024 / from 1024 / from 1440. `split` is Billing's five parts, three and two from 1280 |

**Two-row header budget:** between the top bar and the first content there are at most two rows: (1) title, state, meta, one primary action, `⋯`; (2) tabs or filters. A description is not a row.

## 5. Components

Build these once in `apps/web/src/components/ui/`. Screens compose them; screens do not restyle them.

- **Button**: variants `primary` (accent), `secondary` (raised, `--border-frame`: uploads, exports, downloads, Cancel), `ghost`, `destructive` (outlined `--status-urgent`). Radius `sm`, never a pill. In staff screens 28px high, the primary CTA 32px; 44px at least on a phone or with a coarse pointer. Loading state keeps width. `aria-disabled` instead of `disabled` when a reason tooltip exists, so keyboard users can focus it and read the reason. The player's Play button is also filled `--accent-bg`, beside the page's one primary action. A secondary button is known by its word or icon, not by its edge.
- **ConfirmButton**: first press morphs the label to the confirm wording ("Confirm approval") for 4 seconds, announced via `aria-live`; Esc, blur or timeout reverts. Used for Approve, money actions and anything that closes a request.
- **StatusBadge**: takes a status name and label, renders dot + label **without a fill** by default; tinted only where the status is the message (portal hero, review bar).
- **Tabs** and **SegmentedControl**: selected state is `--bg-selected` with `--fg-strong` and a 2px `--accent-text` line, never the accent fill.
- **Card**, **Well**: legacy (section 12). Not used in new or changed screens.
- **PageHeader**: title, meta, `primaryAction` (max one), `secondaryActions`, optional tabs.
- **DataTable**: sticky header, compact 36 or comfortable 44 rows, header on `--bg-chrome`, hairlines between rows, no outer border, tabular numbers, keyboard row navigation, cursor pagination ("Load more", no infinite scroll), empty and error states.
- **ThumbnailFrame**: 16:9 or 9:16 letterboxed on `--media-stage`, timecode badge bottom right, version chip top left. `alt=""` (the title is adjacent). States: image, `processing` (spinner and "Processing"), `failed` and `missing` (film icon). Alt text must never render over a broken image.
- **Timecode**: `MM:SS` in lists, `MM:SS:FF` in the player and when editing a comment's time. Store frames or milliseconds. Details shows the version's fps.
- **VersionChip** and **VersionStack**: mono labels, latest marked, older versions show a "Superseded" note and Approve is disabled on them.
- **CommentComposer**: see section 6.4.
- **Tooltip**, **Toast** (polite live region), **Dialog**, **EmptyState** (a drawing of 112 to 140px or a small icon, one line, at most one action), **Skeleton** (matches final shape), **ReadOnlyBanner**, **Avatar** and **AvatarStack** (max 4 then `+N`).

## 6. Screen rules

### 6.1 Home (owner and PM)
- Order by usefulness: Needs your action, Studio Snapshot, Waiting on Review, Editors and Workload, then Pipeline, Storage and Plan, Upload Cadence.
- **Needs your action**: solid `--status-urgent-solid` fill with `--status-urgent-on` text only when at least one item has severity `critical` (client-facing overdue, payment failure). Otherwise a flat section with a vermilion count. With zero items it shrinks to a single "All clear" row. Show at most 3 rows and "View all N". "Inactive editor" is not urgent; it lives as a status in the Workload table.
- Money actions (payout "Approve") open a confirm step that names payee and amount.
- Charts: cadence heatmap is a calendar whose cells stretch to the panel's width in the viz ramp, with a legend and a numeric tooltip on hover and focus; every chart has an `aria-label` summary and a text/table fallback. Pipeline bars show count and percent as text.
- Heights: the first two sections are visible without scrolling at 1280x800. Sections, not cards (section 12).

### 6.2 Home (editor)
"My queue", dense list, thumbnail 56px wide: sections **Revisions to do** (top, urgent tint), **In progress**, **Waiting on review**. Each row: title, project, due, open-note count, one row action (`Upload version` on revisions). A small own-earnings section. No team dashboards, no heatmap.Scriptwriters share this queue layout with their next assigned task as the hero and no earnings section.

### 6.3 Projects, the Production Project and Tasks
- **Above a project**: `/projects` lists clients; a client and a folder show folders, then Production Projects. Grid or List. Folders carry a name and a count, nothing else; in Grid a folder is the drawn folder of 12.10, standing in a plain frame and not in a panel, and the tiles (clients, folders, projects) stand two to a line on a phone.
- **Production Project**: one header row with title, status, client, due date, people (opens Members), `Details`, `Share` (opens the Shares panel), one primary `New video` and `⋯` (Members, Recently deleted). **Tabs `Normal`, `Canvas`, `Storyboards`, `Scripts`**, with `Tasks n →` at the right of the row.
- **`Normal`** is one scrolling page with a hairline and 48px of space between sections: (1) **Edited**: Grid or List; a grid card is a tonal panel with the picture to its edges, title, due, two lines of description, then a hairline and status (left) and editor (right), aligned across the grid. There is no `Upload` button: `New video` takes files (where a role may upload but not create, that primary reads `Upload`), and dropping on the section stays. (2) **Raw videos and assets**: Grid or List; in Grid, folders are large drawn folders (12.10), not panels, with the name, what it holds, the owner and `⋯` below, two to a line on a phone, then files; List keeps its rows. (3) **Script**: the document itself, at reading width, without a frame. The client and project tree is a toggle in the top bar, a 240px drawer.
- **`Canvas`**: `CANVAS-MODE-PLAN.md`.
- The board and list of tasks are the page `/tasks`, filtered by project. Lens: Board, List. Lanes are columns divided by hairlines, not boxes; the rules for the board below apply there.
- **Board**: lanes Editing, In Review, Revisions, Approved; Delivered is a collapsed lane. Lane min width 256, horizontal scroll beyond the viewport. Items are flat rows with a hairline, default **compact** (about 64px: 64x36 thumbnail, title on one line, one state line, assignee, due, version chip). A "Large view" toggle shows 16:9 pictures, persisted per user.
- A lane shows a lock icon only when the viewer cannot drop into it, and its tooltip says why. A client-visibility eye icon has the tooltip "Client can see this version" and, in list lens, the text.
- **Move failure (409 or 403)**: moves are optimistic. On refusal the item animates back (160ms), a toast says "Couldn't move: <fixed reason>. Showing the latest.", the lane refetches, focus returns to the item, and the live region announces it. Drag has a keyboard equivalent (`Move to…` menu on the item).
- Empty lane: one line of text, no border, fill or illustration.

### 6.4 Deliverable Review
- Layout: player column flexible, comments panel 340 to 420px (context-panel slot). Under the player: transport row 48px, then action row 56px with VersionStack and status chip on the left and Request changes / Approve on the right. The composer is pinned at the bottom of the comments panel.
- Vertical budget: player height is `calc(100dvh - 52px - 48px - 56px - 48px)` at most, letterboxed on `--media-stage`. Version stack, actions and composer are visible without scrolling at 1440x900 and 1280x800.
- Timeline markers: colour encodes **comment state** (open = `attention`, resolved = hollow `--fg-muted`); shape encodes **audience** (circle client, diamond internal). No red on the timeline. Markers are keyboard focusable and open the comment.
- Player keys: Space play, `,` and `.` step a frame, `J` `K` `L` shuttle, arrows seek 5s, `C` focus composer.
- **Request review (B3)**: a secondary action in the action row for roles that may ask for review (the project header carries the same action). It opens a Dialog with a searchable reviewer picker (each person labelled `Team` or `Client`), a rule selector (options and wording come from the shared contract, not hard-coded in the web app), and a due date. Picking any client reviewer shows "Client can see this version" in the dialog. Submit label: "Send request". Errors use the fixed copy map.
- **On-frame drawing annotations are deferred to Phase 5.5.** Gate 1 builds no canvas drawing and renders no "Draw" button. The transport row exposes a named, empty `annotationControls` slot in the component API so Phase 5.5 does not reshuffle the layout.
- **Approve** uses ConfirmButton ("Confirm approval") and then closes the request. **Request changes** opens a Dialog with a reason, which is required only when the server says so (`REASON_REQUIRED`).
- **Composer**: a pinned timecode chip (`@ 00:14:08`, toggle to unpin for a general note). For staff, an audience control with explicit words: `Team only` (default) and `Client can see`. Choosing "Client can see" turns the composer border `--status-info`, shows "Visible to client", and the send button reads "Post to client". The choice never persists across deliverables. Clients and guests see no audience control at all.
- Comment rows: audience shown as a text tag (`Team` neutral, `Client` info), never colour alone. **One scrolling panel**, no tabs: Comments first, then Details, then Versions, divided by hairlines. Filters: All, Open, Team, Client.

### 6.5 Review Queue
- Default lens is a **compact table**; a grid lens is optional. Columns: thumbnail 64x36, name, client and project, version, **waiting on** (Client or Team) with waiting duration, due, assignee, status. The sort key is always a visible column.
- Left panel (statuses, assigned, clients) is collapsible saved views, 240px. Keyboard: `J` `K` move, Enter opens.
- No row repeats an identical chip 12 times; when every row has the same status the status column is hidden and the page title carries it.

### 6.6 Inbox
List of items: kind icon, actor, object, relative time, unread dot. **Needs action** items are pinned on top with their inline primary action and are never hidden by the acting-user rule. Groups: Needs action, Updates. `J` `K` navigate, `E` marks done. Empty state: "You're caught up."

### 6.7 Client Portal
- First block "Ready for your review": the most urgent item as a hero (large thumbnail, project, title, one status chip, one primary `Watch & review`), then "Also waiting on you (N)".
- Progress is shown as counts ("9 of 12 approved") with a bar, never an unexplained percentage.
- "Approved & Delivered": every row has a download button or a caption ("Preparing delivery", "Not delivered yet"); never a missing control.
- Body text at least 14px (15 preferred), 44px touch targets, single column below 768px. Approve uses ConfirmButton. No internal notes ever render here.

### 6.8 Billing (owner)
Plan, usage meters, invoice table, as flat sections. A meter always shows text ("1.4 of 2.0 TB, 70% used"); the bar is `info` until 80%, `attention` from 80%, `urgent` from 95%. Overage toggle uses ConfirmButton. Payment failure is a critical banner (solid urgent allowed).

### 6.9 Audit log (owner, PM)
DataTable, compact. Columns: when, actor (avatar and name, or a `System` chip, never blank), action in words, target as a link. Row expand shows **before → after** in mono with `+` and `-` glyphs plus tint (not colour alone). Filters: actor, action, target type, date range. Cursor pagination. Export CSV. Rows are read-only.

### 6.10 Payouts (owner, editor)
- **Owner view** (P1 → P2 → P3): (1) **Pending requests** DataTable (editor, amount, deliverable or task, requested date, status) with `ConfirmButton` naming payee and amount for approve/settle; (2) **Editor balances** with a `Send tip` action (`agency_owner` only, also via `ConfirmButton`); (3) **Rates** and payout **history** with CSV export. Totals come from the ledger; earned amounts are never editable in the UI.
- **Editor view** (P1 → P2 → P3): (1) **Amount owed** (earned, pending, paid) with one primary `Request payout` action (`ConfirmButton`); (2) **Pending requests** list; (3) **Earnings ledger** table. One earning appears per approved task; the UI never shows a "retry" that could create a second one.
- Status chips: requested = `attention`, paid = `success`, failed or rejected = `urgent`. Amounts are right-aligned, tabular, with the currency symbol. Hidden from scriptwriters and platform admins (rail item and route).

### 6.11 Team (owner, PM)
- Header: title, member counts, and one primary `Invite` button opening the Invite dialog (email, role, and project access for client roles).
- Priority order (P1 → P2 → P3): (1) **Pending invitations** section at the top with state chips (`pending` attention) and `Cancel` / `Resend` actions; (2) **Members** DataTable (avatar and name, role, active tasks, status); (3) **Removed members** (tab or collapsed section below).
- Role change and removal use `ConfirmButton`. Removing or demoting the last owner shows the fixed copy for `LAST_OWNER_PROTECTED`.
- Invitation outcomes (`INVITATION_NOT_PENDING`, `ALREADY_WORKSPACE_MEMBER`, `INVITATION_SEND_CONFLICT`) come from the fixed copy map, never raw `err.message`.

### 6.12 Platform Admin
See 4.3. Every mutating action uses ConfirmButton and writes an audit entry. Tables are plain and dense.

## 7. State rules

- **Loading**: skeleton matching the final layout, not a spinner, after 150ms.
- **Empty**: one icon, one line, at most one action.
- **Error**: inline message, retry, and the request id when present.
- **Forbidden**: if the role can never do it, hide the control. If it depends on state (read-only workspace, closed request, superseded version), show it with `aria-disabled` and a tooltip with the reason from a fixed copy map keyed by the denial code.
- **ReadOnlyBanner**: below the top bar, `attention` tint, not dismissible, states why and (for owners) links to Billing. Primary actions in read-only state are disabled with the same reason.
- **409 anywhere**: refetch, toast with fixed copy, keep the user's place.

## 8. Accessibility (WCAG 2.2 AA)

- Text contrast 4.5:1, large text and UI boundaries 3:1. `--border-subtle` is decorative only; any control that needs a visible boundary uses `--border-control`.
- Status is never colour-only. Icon-only controls have `aria-label`. Focus ring on everything focusable, never removed.
- Toasts and 409 refusals use a polite live region. Kanban, timeline markers, player and tables work by keyboard.
- Reduced motion respected. Tooltips are reachable by keyboard focus.

## 9. Lint and test rules (B1 delivers these)

- ESLint bans raw hex, `rgb()`, `hsl()`, `oklch()` literals and Tailwind arbitrary values (`bg-[#...]`, `w-[37px]`). Sanctioned escape hatch for computed values: `apps/web/src/lib/design-tokens.ts` only. Token definitions live in one CSS theme file, which is exempt.
- A unit test computes WCAG contrast for the token pairs in sections 2.1 to 2.3 and fails below the stated ratios, on every one of the four steps. For status chips it composites the 14% tint over `--bg-surface` and over `--bg-raised` first, then checks `-fg` against that result (4.5:1).
- A unit test asserts every status name has `-solid`, `-fg`, `-tint` and `-on`.
- A unit test asserts the nav registry has no entry without a route, a role filter and a flag (no "Coming soon").
- `PageHeader` type-checks at most one `primaryAction`.
- P1-B adds the flat-layout rule of section 12.6.

## 10. Later (not Gate 1)

Light theme. Folders, scripts, canvas and chat have their phases in `MASTER-EXECUTION-PLAN.md`. Excalidraw is for drawings on video frames (P7) and is the **input tool** of the canvas draw mode (trimmed, lazy, staff only): it never stores or renders, each finished element is converted to the shared drawing schema and drawn by our SVG renderer. It stays light-touch (CSS tokens, `roughness: 0`, trimmed `UIOptions`; no fork); the canvas is React Flow. If the `OV2` spike fails its stop rule (`OV-API-SPEC.md` §7), five small custom tools replace it.

## 11. Rules from the review of the first mock-ups

1. Seven near-identical greys become four steps (2.1).
2. Selected tab and segment are `--bg-selected`, not the accent fill. That is only the primary CTA.
3. Full-bleed vermilion hero only for critical items; otherwise a flat section with a count.
4. No white text directly on solid vermilion.
5. Chips are tinted by default; solid chips are rare.
6. Editing is `progress` (violet), not white.
7. The upload heatmap uses the viz ramp, not status colours.
8. Kanban items are flat and compact by default; the large 16:9 view is a toggle.
9. Review Queue defaults to a table with a visible sort key and "waiting on".
10. No bell icon, no back/forward arrows, no Customize on non-Home pages.
11. Timeline markers: colour is state, shape is audience; no red.
12. Portal progress shows counts, not percentages; every delivered row has a download or a caption.
13. Broken thumbnails use `ThumbnailFrame` states, never alt text over black.
14. Body text is 13px in staff screens and 15px for clients, never below 12px; Plus Jakarta Sans tracking is -0.01em at most.
15. No bento grid, no pills, and no box but a tonal panel where section 12.8 allows it (section 12).

## 12. Flat and minimal (hard rule)

The reference is the calm of a professional review tool: the work is the only thing with weight. We match its restraint, not its brand.

### 12.1 Never

1. A box around a page section, list, form, chart, meter or empty state: no border on four sides, no filled background, no shadow. The tonal panels of 12.8 are the exception.
2. A rounded container, except a tonal panel. Layout has radius 0.
3. A container inside a container.
4. Pills for buttons, tabs, filters or navigation.
5. An icon in a circle or a tinted square. A decorative icon beside a title.
6. A fill to show a status in a list. An icon (or a dot) and a word do it.
7. More than one hairline between two things, or a hairline where space is enough.

### 12.2 Instead

| Need | Use |
|---|---|
| Separate two sections | 32 to 48px of space; one `--border-subtle` hairline when the content on both sides looks alike |
| Separate rows | a 1px hairline between them, none above the first or below the last |
| Show a group | a 14px section title and its count |
| Show hover, selection | `--bg-raised`, `--bg-selected`, edge to edge. Selection also has `aria-selected` (or `aria-current`) and a 2px `--accent-text` bar, a check or a tint, so it never looks like the 2px `--focus-ring` |
| Show a control's edge | `--border-control` (3:1) on fields; `--border-frame` on secondary buttons, segmented controls and floating layers |
| Float above the page | menu, popover, dialog: `--bg-floating`; drawer: `--bg-surface`. Radius 2, separated by a `--border-control` edge or by `--overlay-scrim`. `--border-subtle` alone (about 1.2:1) is not enough. The only boxes there are |
| Emphasise | weight and `--fg-strong`, not size or colour |

### 12.3 Icons

Three tiers, by size. There is no third-party icon, illustration or animation package besides `lucide-react`.

| Tier | Size | Source | What |
|---|---|---|---|
| 1. Object art | 48 to 160px | `components/icons/codec-art.tsx`, `components/ui/folder-art.tsx` | Folders, files and things without a picture, sign-in and access emblems, empty states |
| 2. Two-tone icons | 18 to 24px | `components/icons/codec-icons.tsx` | Navigation, settings, top bar, page actions, views, statuses, visibility, compact twins of tier 1 |
| 3. Micro controls | 16px and below | `lucide-react`, stroke **1.5** | `×`, chevrons, `…`, inline `+`, checks, the player's steps, drawing tools, undo and redo, zoom, carets |

- **One grammar.** Tiers 1 and 2 grow from the three folders of 12.10: flat shapes, the `--folder-*` colours, crisp small radii, no gradient, shadow or blur, no hairline detail that is lost at 18px.
- **At rest, one family.** A filled primary button keeps a one-colour lucide glyph: periwinkle would not read on the accent fill. A two-tone icon is periwinkle with its second part in `--icon-secondary`; no two touching parts share a fill. The second part takes its accent (green, amber or coral) while the icon is *lit*: pointed at, focused, open, pressed or current. Colour still says something: here, "this one". Two exceptions keep their colour always: status icons, which use the `--status-*` tokens and keep their word (2.3), and the compact twins of coloured objects (a full folder, a script, a picture, a storyboard, a PDF).
- **No halos.** Parts are told apart by their fills or by a cut in the shape, never by an ink stroke around one: the ground under an icon is not always the ink.
- **One gesture each**, on the `poke` variant, `motion-safe:` only (2.6): while pointed at or focused from the keyboard. Being current changes colour and moves nothing; an open folder of a tree stays open. The control holding the icon is marked `group/ic` (a tile `group/media`).
- **Decoration only.** Every drawing is `aria-hidden`; the control or the words beside it carry the name. An icon alone has a name and a tooltip. If the word is short, use the word and no icon. 12.1.5 still holds: no icon in a circle, none decorating a title.
- There is no bell: notifications are an inbox or an envelope (4.1).
- Tier 3 keeps 14px inside text and 16px in rows and toolbars, `--fg-secondary`, `--fg-strong` when active.

### 12.4 Pictures

Video previews are the only large, colourful things on a page: radius 0, on `--bg-surface`, inside a 1px `--border-frame` hairline that becomes `--border-control` on hover, so that a dark picture still has an edge. What has no picture is a `MediaGlyph`: the same 16:9 frame on `--bg-surface` with a 1px `--border-subtle` hairline and one 24px `lucide` icon in the middle, stroke 1.5. A client is a briefcase, a project a clapperboard, a video a piece of film (its edge dashed while it is only planned), sound a wave; an empty folder has a quieter icon than a full one. The word that says why there is no picture, and the type of a document, stand at its bottom left; counts are a line under the title. Where the frame is a thumbnail in a row the icon is 16px and there are no words. Sound that is opened is one line, an icon and the player, not a picture. Version and duration stand inside the picture, 8px from its edge, on `--overlay-scrim` with radius 2. A grid is pictures with 16px of space beside and 24px under them, and two or three lines under them, aligned to the picture's left edge: the title 13px, the rest 12px `--fg-muted`. What an item says about itself is separate pieces under one another, not one string with dots: for a video its status, which one changes there, its editor and its client; its actions open from one icon button at the right of the title. Selection is a 2px `--fg-strong` edge around the whole picture **and** a check, with `aria-selected`; the focus ring is a 2px outline around the whole item, 4px clear of it, so the two never look alike.

### 12.5 Primitives (B1.3, built in P1-B, `apps/web/src/components/ui/`)

| Primitive | Rule |
|---|---|
| `Section` | title (14/20/600), optional count, at most one action at the right: a link as text, a command as a secondary button; no padding, border or background; `divided` adds one hairline above |
| `Hairline` | 1px `--border-subtle`, horizontal or vertical, `role="separator"` only where it separates content |
| `RowList`, `Row` | 36 or 44px (at least 44px on `pointer: coarse`), hairline between rows, hover edge to edge, keyboard movement, one trailing menu |
| `MediaGrid`, `MediaItem` | 12.4; columns by width, 280px at least, four at most and five from 1920px |
| `TonalPanel` | 12.8 |
| `PageFrame` | 4.4 |
| Board lane | 288px wide, one `--border-subtle` line between two lanes, its title and count on `--bg-chrome`; cards are rows with a hairline between them |
| `Tree` | 28px rows (44px on `pointer: coarse`, so touch targets never overlap), 12px indent, 14px chevron, `role="tree"`, lazy children |
| `Breadcrumbs` | text and `/`, 13px, middle folded into a menu |
| `ViewToggle` | two 16px icons, Grid and List; `aria-pressed`, and the active one has an underline, a border or a fill, not colour alone |
| `UnderlineTabs` | words with a 2px line under the active one; replaces the filled tabs for `Normal` and `Canvas` |
| `FilterBar` | the row above a list: search, filters (`InlineSelect field`), a view toggle, an export. Everything in it is 36px high (44px on touch) with the same `--bg-inset` fill and `--border-control` edge |
| `SidePanel` | 340 to 420px, hairline at its left side, one at a time |
| `InlineSelect`, `InlineText` | reads as text, with a subtle caret (select) or underline (text) that is **always** shown; hover and focus add more, for a select a `--border-control` hairline. `InlineLabel` is the same without a control, for someone who cannot change it |
| `OwnerStack` | 18px initials, name and role on hover and focus; never an email |
| `StatusBadge`, `Button`, `DataTable`, `PageHeader` | changed as section 5 says, same props |

`Card` and `Well` stay for screens that have not moved. Each web PR moves the screens it touches; P7-B removes both.

### 12.6 How it is enforced

- **Lint** (P1-B, in the design rules of `apps/web/eslint`): in files that P1-B and later PRs add or change, `rounded-tile`, `rounded-well`, `rounded-bento`, `rounded-lg` and larger, `shadow-*`, and an import of `Card` or `Well` are errors. Files not yet moved are on a list that may only get shorter.
- **Tonal panel** (12.8): `TonalPanel`, `rounded-panel` and `bg-object` are errors outside the folders of the places named there; a panel written inside a panel is an error, and one nested at run time logs `console.error`. That fails only the tests that spy on `console.error` and assert on it, not every render test. `shadow-*` and `backdrop-blur-*` are errors everywhere.
- **Token test**: `--radius-control` is 2px, `--radius-panel` 4px; no layout primitive sets a radius.
- **Review question** for every screen: remove one line, one icon and one fill. If nothing is lost, they go.

### 12.7 What minimal does not mean

These rules outrank 12.1 to 12.6:

- Text is never below 12px; contrast 4.5:1, field edges 3:1; an icon-only button's icon 3:1; the focus ring is always visible.
- A touch target is 44px, even when the icon is 16px.
- "Client can see" is always in words. The client-facing composer keeps its `--status-info` border: that line is a warning, not decoration.
- Status is an icon (or a dot) **and** a word.
- An action used daily is visible, not hidden in a menu or behind hover alone.
- Portal and guest screens keep 15px text and more space. They are flat too.

### 12.8 Tonal panels

Fill `--bg-surface` on the page, or `--bg-object` for an item standing on a panel region, rail or board. 1px `--border-subtle`. Radius 4 for panels, 2 for objects and controls. **No shadow, no blur, no gradient, no pill.** Allowed on:

- Home panels, the Home KPI tiles and the `Needs attention` strip
- Task cards
- Settings sections
- Portal cards
- Comment items
- Canvas board objects (cards, notes), Storyboard frames and filmstrip thumbnails
- Edited video cards on the Project Hub (the drawn folders of 12.10 are not panels)

**One level deep.** A tonal panel never holds another. Inside one, things are rows with hairlines or plain text. A comment item is a panel only when it stands on a rail or the page.

- Layout regions are not containers: rail, top bar, docked side rails, stage and page are divided by one hairline, radius 0.
- Fields, buttons and segmented controls inside a panel are controls, not containers.
- One exception: a canvas section is a tinted area (colour token at 8%, 1px hairline) that holds board objects. It is the board's only grouping.
- Selected object: 2px `--accent-text` edge, and resize handles on the canvas.
- Everywhere else (lists, tables, forms outside Settings, empty states, page sections on Projects) stays as 12 has it.

### 12.9 Canvas toolbar

A **floating dock**, bottom centre of the board: one row of 32px (44px touch) buttons, radius 4, fill `--bg-surface`, 1px `--border-frame`, no shadow, not a pill. Every button has a name, tooltip and shortcut. `Draw` opens a second bar of the same kind above it. The Project Assets panel is a floating, collapsible drawer of the same surface at the top left. Zoom, Fit view, Snap and minimap sit bottom right. On a narrow board the dock keeps icons and drops words.

### 12.10 The drawn folder

Approved by user on 2026-12-30. A folder in a grid (`/projects`, the Raw folders of a project, the portal and the folder pickers) is a flat drawing in a 16:9 frame, not a panel. There are three:

| | Drawing | Where | Pointed at |
|---|---|---|---|
| **A** layered | indigo back with its tab, periwinkle front | an empty folder; with no accent it is also the `Projects` icon and the small folder of trees and rows | the front lip tips forward |
| **B** peeking | A with three cards: green with a play mark, amber with lines, coral with a picture | a folder that holds something | the cards fan out, 25ms apart: green up and left, amber up, coral up and right |
| **C** film | A with a strip of film in its pocket, a white play mark on it, the front left clean | video only: Raw footage where the folder's data says so, a video that is planned, Review | the film rises out of the folder and tilts |

The cards are decoration, `aria-hidden`, and never stand for real frames: until the API gives thumbnails nothing here implies them. In rows, menus and trees at 20px or more a folder is the two-tone icon of 12.3; at 16px and below it is the `lucide` icon.

