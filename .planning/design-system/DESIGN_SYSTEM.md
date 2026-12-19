# Codec Studio design system (Gate 1)

Location in repo: `.planning/design-system/DESIGN_SYSTEM.md`. Source of truth for every UI agent.
The Stitch screens are mood references only. Where they disagree with this file, this file wins (section 11 lists the differences).

## 1. Principles

1. **State and ownership, not storage.** Screens answer "what needs me?" before "where is the file?".
2. **One primary action per page.** `PageHeader` enforces it with `primaryAction` and `secondaryActions` slots.
3. **Colour means state, never decoration.** Every status colour is paired with a dot or icon and a text label.
4. **The media surface is neutral.** The player stage is always `--media-stage` with white controls, so chrome never skews a colour grade.
5. **Audience is never ambiguous.** Anything that can reach a client is labelled "Client can see" in words.
6. **No dead controls, no "Coming soon".** A control or tab exists only when it works and the role may use it.
7. **Server decides, UI explains.** Permissions come from `_perm`; the UI shows the reason from a fixed copy map, never a raw server message.
8. **Dense where staff work, calm where clients work.** Two density modes (section 2.7).

## 2. Tokens

All values below are the **dark theme**. Components use semantic names only, never hex and never palette names (`vermilion`). A light theme later means redefining the same variables under `:root[data-theme="light"]`. No `dark:` variants in components.

### 2.1 Surfaces and borders

| Token | Dark value | Use |
|---|---|---|
| `--bg-canvas` | `#050505` | page canvas |
| `--media-stage` | `#050505` | player stage and thumbnails' letterbox; stays dark in any theme |
| `--bg-inset` | `#0C0C0E` | recessed Kanban lanes, inactive tiles |
| `--bg-surface` | `#111113` | cards |
| `--bg-raised` | `#18181C` | controls, nav pills, inner wells, tiles |
| `--bg-selected` | `#26262C` | selected tab, segment, list row |
| `--border-subtle` | `#1F1F24` | decorative separators only |
| `--border-control` | `#6B6B75` | input, button-outline and chip boundaries (at least 3:1 on surface and raised) |
| `--overlay-scrim` | `rgba(0,0,0,0.6)` | dialog backdrop |

The Stitch greys `#161619`, `#1A1A1E` and `#1D1D22` collapse into `--bg-raised` or `--bg-inset`; they were not distinguishable. Unfilled progress tracks use `--track-hatch`.

### 2.2 Text and accent

| Token | Dark value | Use |
|---|---|---|
| `--fg-strong` | `#FFFFFF` | page titles, active nav icon |
| `--fg-primary` | `#F4F4F5` | body text (avoids pure-white halation on black) |
| `--fg-secondary` | `#A1A1AA` | secondary text |
| `--fg-muted` | `#8E8E98` | captions; never below 12px |
| `--fg-disabled` | `#5A5A63` | disabled text only; never the sole disabled signal |
| `--accent-bg` / `--accent-fg` | `#FFFFFF` / `#050505` | the one primary CTA and the active rail circle. Nothing else is solid white |
| `--focus-ring` | `#FFFFFF` | 2px ring, 2px offset, on every focusable element |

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

Tint is the solid colour at 14% alpha composited over the surface it sits on. Text on a tint uses `-fg`, which has explicit values (checked at 4.5:1 or better on the tint over both `--bg-surface` and `--bg-raised`):

| Token | Dark value | Note |
|---|---|---|
| `--status-urgent-fg` | `#FF7A59` | lighter than solid; the solid `#FA4A1D` is for dots, bars and fills only |
| `--status-attention-fg` | `#FFD12E` | same as solid |
| `--status-success-fg` | `#4ADE80` | same as solid |
| `--status-progress-fg` | `#C084FC` | same as solid |
| `--status-info-fg` | `#60A5FA` | same as solid |
| `--status-neutral-fg` | `#A1A1AA` | same as solid |

Rules:
- Default chip is **tinted** (tint background, `-fg` text, leading dot). Solid chips only for the single hero status on a page (portal hero, review status bar).
- Vermilion is never used as a decorative or "danger-looking" accent on a normal action (no red dot on "Request changes").
- Status colours never encode quantity. Charts use the `--viz-1` to `--viz-5` single-hue ramp: `#1B2A3D`, `#24476B`, `#2F6AA3`, `#4A8AD0`, `#60A5FA`.
- Do not put white text on solid vermilion: white on `#FA4A1D` is about 3.5:1, which fails AA for body text. Use `--status-urgent-on`.
- Role badges are neutral; Client uses info tint, never status colours.

### 2.4 Typography

Fonts: `Plus Jakarta Sans` (400, 500, 600, 700) and `JetBrains Mono` (500), both through `next/font`, self-hosted, Latin subset.
Check before relying on it: the Plus Jakarta Sans font file must contain the `tnum` OpenType feature (list GSUB features with `fontTools`). If it does not, numeric table columns use the mono font at 13px.

| Role | Size / line / weight | Tracking |
|---|---|---|
| display | 28 / 34 / 700 | -0.01em |
| h1 | 22 / 28 / 700 | -0.01em |
| h2 | 17 / 24 / 600 | 0 |
| h3 | 15 / 20 / 600 | 0 |
| body | 14 / 20 / 400 (portal: 15 / 22) | 0 |
| body-sm | 13 / 18 / 400 | 0 |
| caption | 12 / 16 / 500 | 0 |
| mono | 12 or 13 / 16 / 500 | 0 |

Mono is only for timecodes, version labels (`v2`) and audit before/after values. Metrics and tables use `font-variant-numeric: tabular-nums`. Minimum text size is 12px.

### 2.5 Spacing, radii, layout constants

- Spacing scale: 4, 8, 12, 16, 20, 24, 32. `rail-w` 64, `rail-gap` 10, `topbar-h` 52, page gutter 16 (24 from 1440 up).
- Radii: `sm` 4, `tile` 8, `well` 16, `bento` 24, `full` 9999.
- **Concentric rule:** a child's radius is the parent's radius minus the padding between them, never below 4. `bento` is for top-level page cards with padding of at least 20. Kanban lanes are `bento`, Kanban cards are `well`, rows and inputs are `tile`, buttons and chips are `full`.
- **Viewport layouts:** no `h-screen` single-viewport layouts except Review; tables scroll with the page, with sticky headers.

### 2.6 Motion

120ms ease-out for hover and press, 200ms for panels, 160ms for Kanban snap-back. All motion off under `prefers-reduced-motion`.

### 2.7 Density

`data-density="comfortable"` (client portal, guest, settings) and `"compact"` (staff lists, Kanban, queues, tables).
- Row height: 56 / 44. Card padding: 20 / 12. Control height: 40 / 32. On touch devices every hit area is at least 44px.
- Default is `compact` inside the staff app and `comfortable` in the portal, guest and settings screens (`AppStudioFrame density="comfortable"`).
- Card padding is the `p-card` utility (`--card-pad`), never a fixed step. `@repo/ui` Card and the dashboard cards read it. Exception: `components/ui/card` keeps 20 because a `bento` radius needs it (2.5).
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
- Floating left rail, 64px wide, 40px circular icon buttons with a 44px hit area. Active item is a solid white circle with `--accent-fg` icon.
- Rail items come from one data-driven registry filtered by role and feature flag: Home, Inbox (badge, capped at 99+), Projects, Review queue, Payouts (owner and editor; hidden from scriptwriter and platform admin), Billing (owner), Team, Settings, and `+ New` pinned at the bottom. Chat and Scripts stay out until built.
- Every rail item has `aria-label`, a tooltip after 300ms hover or focus with name, and shortcut where one exists, and a "pin labels" toggle that expands the rail to 208px with text. Default is collapsed. The pin choice persists per user.
- Top bar, 52px: breadcrumbs, `Search or Cmd+K` pill, avatar menu. **No back/forward arrows** (the browser has them). **No separate bell**: the Inbox rail icon carries the unread badge. A "Customize" control appears on Home only, and only once Home customization exists.
- Right context-panel slot: reusable region, 340 to 420px, collapsible, used by the review comments panel and later by details. Below 1280px it becomes an overlay.

### 4.2 Breakpoints
- 1280 and up: full shell. 1024 to 1279: rail collapsed, context panel as overlay. Below 1024: rail replaced by a bottom tab bar (Home, Inbox, Projects, Review, More).
- Mobile scope for Gate 1: **Client Portal, Guest Share, Deliverable Review (watch, comment, approve), Inbox**. Everything else is usable but desktop-first: Kanban becomes lane tabs, tables become stacked rows, dashboards stack in one column.

### 4.3 Other shells
- **Client Portal**: top bar with studio brand and client user chip, no rail, content max width 1120, centered, `comfortable` density.
- **Guest Share**: one deliverable, no navigation, no account chrome.
- **Platform Admin** (`/admin`): own shell, 3px `--status-info` stripe across the top and a persistent "Platform admin" label so it can never be mistaken for a tenant. Text-labelled side list (Workspaces, Users, Billing events, System). Dense tables. It never renders client media thumbnails.

## 5. Components

Build these once in `apps/web/src/components/ui/`. Screens compose them; screens do not restyle them.

- **Button**: variants `primary` (accent), `secondary` (raised, `--border-control`), `ghost`, `destructive` (outlined `--status-urgent`). Pill. Loading state keeps width. `aria-disabled` instead of `disabled` when a reason tooltip exists, so keyboard users can focus it and read the reason.
- **ConfirmButton**: first press morphs the label to the confirm wording ("Confirm approval") for 4 seconds, announced via `aria-live`; Esc, blur or timeout reverts. Used for Approve, money actions and anything that closes a request.
- **StatusBadge**: takes a status name and label, renders dot + label, tinted by default.
- **Tabs** and **SegmentedControl**: selected state is `--bg-selected` with `--fg-strong`, never solid white.
- **Card**, **Well**: per the radii rule.
- **PageHeader**: title, meta, `primaryAction` (max one), `secondaryActions`, optional tabs.
- **DataTable**: sticky header, compact 44 or comfortable 56 rows, tabular numbers, keyboard row navigation, cursor pagination ("Load more", no infinite scroll), empty and error states.
- **ThumbnailFrame**: 16:9 or 9:16 letterboxed on `--media-stage`, timecode badge bottom right, version chip top left. `alt=""` (the title is adjacent). States: image, `processing` (spinner and "Processing"), `failed` and `missing` (film icon). Alt text must never render over a broken image.
- **Timecode**: `MM:SS` in lists, `MM:SS:FF` in the player and when editing a comment's time. Store frames or milliseconds. Details shows the version's fps.
- **VersionChip** and **VersionStack**: mono labels, latest marked, older versions show a "Superseded" note and Approve is disabled on them.
- **CommentComposer**: see section 6.4.
- **Tooltip**, **Toast** (polite live region), **Dialog**, **EmptyState** (icon, one line, at most one action), **Skeleton** (matches final shape), **ReadOnlyBanner**, **Avatar** and **AvatarStack** (max 4 then `+N`).

## 6. Screen rules

### 6.1 Home (owner and PM)
- Order by usefulness: Needs your action, Studio Snapshot, Waiting on Review, Editors and Workload, then Pipeline, Storage and Plan, Upload Cadence.
- **Needs your action**: solid `--status-urgent-solid` fill with `--status-urgent-on` text only when at least one item has severity `critical` (client-facing overdue, payment failure). Otherwise a normal surface card with a vermilion count chip. With zero items it shrinks to a single "All clear" row. Show at most 3 rows and "View all N". "Inactive editor" is not urgent; it lives as a status in the Workload table.
- Money actions (payout "Approve") open a confirm step that names payee and amount.
- Charts: cadence heatmap uses the viz ramp with a legend and a numeric tooltip; every chart has an `aria-label` summary and a text/table fallback. Pipeline bars show count and percent as text.
- Heights: no card forces vertical scroll before the first two rows of cards are visible at 1280x800.

### 6.2 Home (editor)
"My queue", dense list, thumbnail 56px wide: sections **Revisions to do** (top, urgent tint), **In progress**, **Waiting on review**. Each row: title, project, due, open-note count, one row action (`Upload version` on revisions). A small own-earnings card. No team dashboards, no heatmap.Scriptwriters share this queue layout with their next assigned task as the hero and no earnings card.

### 6.3 Project Hub, Work tab
- Header: title, status chip, due date, deliverable count, `AvatarStack`. One primary action by role (editor: `Upload version`; PM: `Request review`), the other becomes secondary.
- Tabs: Work, Files, Shares, Activity. Lens control: Board, List, Pipeline (same items, three views). Filter button with an active-filter count.
- **Board**: lanes Editing, In Review, Revisions, Approved; Delivered is a collapsed lane. Lane min width 272, horizontal scroll beyond the viewport. Cards default **compact** (about 72px: 64x36 thumbnail, title on one line, one state line, assignee, due, version chip). A "Large cards" toggle gives the mock's layout, persisted per user.
- A lane shows a lock icon only when the viewer cannot drop into it, and its tooltip says why. A client-visibility eye icon has the tooltip "Client can see this version" and, in list lens, the text.
- **Move failure (409 or 403)**: moves are optimistic. On refusal the card animates back (160ms), a toast says "Couldn't move: <fixed reason>. Showing the latest.", the lane refetches, focus returns to the card, and the live region announces it. Drag has a keyboard equivalent (`Move to…` menu on the card).
- Empty lane: dashed inset with one line, no illustration.

### 6.4 Deliverable Review
- Layout: player column flexible, comments panel 340 to 420px (context-panel slot). Under the player: transport row 48px, then action row 56px with VersionStack and status chip on the left and Request changes / Approve on the right. The composer is pinned at the bottom of the comments panel.
- Vertical budget: player height is `calc(100dvh - 52px - 48px - 56px - 48px)` at most, letterboxed on `--media-stage`. Version stack, actions and composer are visible without scrolling at 1440x900 and 1280x800.
- Timeline markers: colour encodes **comment state** (open = `attention`, resolved = hollow `--fg-muted`); shape encodes **audience** (circle client, diamond internal). No red on the timeline. Markers are keyboard focusable and open the comment.
- Player keys: Space play, `,` and `.` step a frame, `J` `K` `L` shuttle, arrows seek 5s, `C` focus composer.
- **Request review (B3)**: a secondary action in the action row for roles that may ask for review (the project header carries the same action). It opens a Dialog with a searchable reviewer picker (each person labelled `Team` or `Client`), a rule selector (options and wording come from the shared contract, not hard-coded in the web app), and a due date. Picking any client reviewer shows "Client can see this version" in the dialog. Submit label: "Send request". Errors use the fixed copy map.
- **On-frame drawing annotations are deferred to Phase 5.5.** Gate 1 builds no canvas drawing and renders no "Draw" button. The transport row exposes a named, empty `annotationControls` slot in the component API so Phase 5.5 does not reshuffle the layout.
- **Approve** uses ConfirmButton ("Confirm approval") and then closes the request. **Request changes** with zero open notes prompts for a note, non-blocking.
- **Composer**: a pinned timecode chip (`@ 00:14:08`, toggle to unpin for a general note). For staff, an audience control with explicit words: `Team only` (default) and `Client can see`. Choosing "Client can see" turns the composer border `--status-info`, shows "Visible to client", and the send button reads "Post to client". The choice never persists across deliverables. Clients and guests see no audience control at all.
- Comment rows: audience shown as a text tag (`Team` neutral, `Client` info), never colour alone. Panel tabs: Comments, Details, Versions. Filters: All, Open, Team, Client.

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
Plan card, usage meters, invoice table. A meter always shows text ("1.4 of 2.0 TB, 70% used"); the bar is `info` until 80%, `attention` from 80%, `urgent` from 95%. Overage toggle uses ConfirmButton. Payment failure is a critical banner (solid urgent allowed).

### 6.9 Audit log (owner, PM)
DataTable, compact. Columns: when, actor (avatar and name, or a `System` chip, never blank), action in words, target as a link. Row expand shows **before → after** in mono with `+` and `-` glyphs plus tint (not colour alone). Filters: actor, action, target type, date range. Cursor pagination. Export CSV. Rows are read-only.

### 6.10 Payouts (owner, editor)
- **Owner view** (P1 → P2 → P3): (1) **Pending requests** DataTable (editor, amount, deliverable or task, requested date, status) with `ConfirmButton` naming payee and amount for approve/settle; (2) **Editor balances** with a `Send tip` action (`agency_owner` only, also via `ConfirmButton`); (3) **Rates** and payout **history** with CSV export. Totals come from the ledger; earned amounts are never editable in the UI.
- **Editor view** (P1 → P2 → P3): (1) **Amount owed** balance card (earned, pending, paid) with one primary `Request payout` action (`ConfirmButton`); (2) **Pending requests** list; (3) **Earnings ledger** table. One earning appears per approved task; the UI never shows a "retry" that could create a second one.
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
- A unit test computes WCAG contrast for the token pairs in sections 2.1 to 2.3 and fails below the stated ratios. For status chips it composites the 14% tint over `--bg-surface` and over `--bg-raised` first, then checks `-fg` against that result (4.5:1).
- A unit test asserts every status name has `-solid`, `-fg`, `-tint` and `-on`.
- A unit test asserts the nav registry has no entry without a route, a role filter and a flag (no "Coming soon").
- `PageHeader` type-checks at most one `primaryAction`.

## 10. Later (not Gate 1)

Light theme; Script tab and Chat (feature-flagged); folders; Excalidraw in Phase 6 stays light-touch (CSS tokens, `roughness: 0`, trimmed `UIOptions`, native frames, `renderEmbeddable`; no fork, no custom toolbar).

## 11. Where this file overrides the Stitch screens

1. Seven near-identical greys become five surface tokens.
2. Selected tab and segment are `--bg-selected`, not solid white. Solid white is only the primary CTA and the active rail circle.
3. Full-bleed vermilion hero only for critical items; otherwise a tinted card.
4. No white text directly on solid vermilion.
5. Chips are tinted by default; solid chips are rare.
6. Editing is `progress` (violet), not white.
7. The upload heatmap uses the viz ramp, not status colours.
8. Kanban cards are compact by default; the large 16:9 card is a toggle.
9. Review Queue defaults to a table with a visible sort key and "waiting on".
10. No bell icon, no back/forward arrows, no Customize on non-Home pages.
11. Timeline markers: colour is state, shape is audience; no red.
12. Portal progress shows counts, not percentages; every delivered row has a download or a caption.
13. Broken thumbnails use `ThumbnailFrame` states, never alt text over black.
14. Body text 14px minimum; Plus Jakarta Sans tracking is -0.01em at most.
