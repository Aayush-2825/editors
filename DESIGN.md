# Codec Studio — Design System (`DESIGN.md`)

> Source of truth for **Round 3: "Design-led, not text-led"**.  
> Built for video editors, colorists, and agency owners. Precision, alignment, and visual clarity over prose.

---

## 1. Typography

- **One primary family:** `Geist` (variable sans-serif).
- **Mono:** `Geist Mono` with `font-variant-numeric: tabular-nums` **only** for timecode and IDs.
- **No serif faces.** No uppercase tracked labels anywhere. **Sentence case throughout.**
- **Weights allowed:** `400`, `500`, `600` only. Never `700+`.
- **Minimum font size:** `12px`. Nothing smaller than `12px`.
- **Alignment:** Left-align on a `4px` baseline grid. Tabular figures (`tabular-nums`) on all numbers, timecodes, and table columns; numbers in tables are right-aligned. No centred paragraphs (centred single words/lines in empty states are allowed).

| Role | Size / Line-height | Weight | Tracking | Use |
|---|---|---|---|---|
| Display | `48px / 1.0` (`32px` mobile) | `500` | `-0.035em` | One per screen — page title only (max `48px`) |
| Stat number | `56px / 1.0`, tabular | `500` | `-0.03em` | Big numbers inside gauges and tiles |
| Title | `28px / 1.15` | `500` | `-0.025em` | Section and tile headings |
| Heading | `20px / 1.25` | `500` | `-0.015em` | Sub-sections, dialog titles |
| Body large | `16px / 1.5` | `400` | `0` | Rare |
| Body | `14px / 1.45` | `400` | `0` | Default |
| Label | `13px / 1.3` | `500` | `0` | Buttons, field labels, row names |
| Caption | `12px / 1.35` | `400` | `+0.005em` | Metadata, timestamps |

---

## 2. Color & Surface Tokens

Flat dark neutral surfaces. Depth comes from fill steps (`#0A0A0A` → `#111111` → `#181818`), never shadows or muddy blooms.

| Token | Value | Use |
|---|---|---|
| `--background` (Canvas) | `#0A0A0A` | App & page canvas |
| `--card` / `--popover` (Panel) | `#111111` | Panels, tiles, drawers, dialogs |
| `--secondary` / `--muted` (Raised) | `#181818` | Inputs, segmented tracks, hover fills |
| `--border` / `--input` (Hairline) | `#262626` | 1px structural borders |
| `--foreground` (Primary text) | `#EDEDED` | Primary text (never `#FFFFFF`) |
| `--muted-foreground` (Secondary text) | `#A3A3A3` | Secondary text |
| `--tertiary-foreground` (Tertiary text) | `#8A8A8A` | Captions, placeholders, subtle glyphs |
| `--studio-red` | `#D92D27` | Primary action (max 1 per view) & playhead only |
| `--studio-success` | `#34A873` | Enabled / verified / approved status icon |
| `--studio-warning` | `#E0A526` | Pending / read-only / caution status icon |
| `--studio-info` | `#5B8DEF` | Info status icon |

- **Film grain:** `<= 2%` opacity, **only** on the Sign-in visual panel.
- **Radii:** `6px` (`--radius-md`) for controls/buttons/inputs/clips, `12px` (`--radius-lg`) for panels. **No pill badges.**
- **Clip colours (medium saturation, people/clients/projects only — never for status):**
  - `orange` (`#C96D3B`), `yellow` (`#C89632`), `green` (`#3B9A6D`), `teal` (`#319A93`), `blue` (`#4F7CD1`), `violet` (`#8660C9`), `pink` (`#C25589`), `red` (`#C2443E`).
  - Applied to avatar backgrounds, `3px` left-edge markers, timeline clips, and small scope tags.

---

## 3. Iconography & Inline SVG System

- **Stroke weight:** `1.5px` (`stroke-width="1.5"`), `currentColor`, `24px` grid (`viewBox="0 0 24 24"`), rendered at `16px` or `20px`.
- **Base icon set:** `lucide-react` (`strokeWidth={1.5}`).
- **Custom inline SVG primitives (`aria-hidden` when decorative, CSS-variable themed, transform/opacity motion only):**
  - **Brand mark:** Geometric cinema frame + playhead aperture.
  - **Role glyphs (`RoleGlyph`):** Distinct `24px`-grid glyphs for `platform_admin`, `agency_owner`, `project_manager`, `editor`, `scriptwriter`, `client_reviewer`.
  - **Status glyphs (`StatusGlyph`):** Shield filled green = 2FA enabled; shield outlined grey = 2FA disabled; check/clock/alert glyphs with tooltip + `aria-label` (never colour-only, never a pill).
  - **Gauges (`RingGauge`, `ArcGauge`):** Tabular Stat number inside (`56px` or tile-scaled), max 3-word label.
  - **Diagrams (`InviteFlowDiagram`, `AvatarStack`):** 3-dot connected invitation flow (`Sent` → `Opened` → `Joined`); overlapping clip-coloured avatar stack.
  - **Empty-state illustrations (`160–240px`):** Custom 1.5px-stroke SVG illustrations for Invitations, Audit Log, No Studios, and Search/Filter empty states.

---

## 4. Information Design, Text Budget & Show/Hide Rules

**Visible word count budget per screen** (excluding user data like names/emails):
- **Sign in:** `<= 35` words
- **Studio Home:** `<= 50` words
- **Team & Access:** `<= 70` words

**Replace prose with design:**
- Status → icon + colour + tooltip + `aria-label` (never a pill, never colour alone).
- Numbers → gauge / ring / arc / bar with number inside + `<= 3`-word label.
- Flows & relationships → 3-dot SVG diagram, avatar stack, role glyph.
- Empty states → `160–240px` custom SVG illustration + 1 short line + primary action.
- Remove explanatory subtitles, descriptions, and helper copy unless preventing an error (move useful context into tooltips).

**Show / hide rule:**
- *Always visible:* what the user came to do + primary action.
- *On hover or focus:* secondary actions, destructive actions, row menus.
- *In a side inspector (`320px`) or menu:* settings, IDs, scope lists, role selector.
- *Removed:* anything that only describes the product.

**Size by importance:**
- Exactly **1** element at `>= 40px` per screen, up to **3** elements at `20–28px`, everything else at `12–14px`. Primary visual occupies `40–50%` of the first viewport.

---

## 5. Component & Motion Rules

- **Buttons:** `40px` (`h-10`) default (`44px` touch target on mobile), `6px` radius, `1px` active press. Red `#D92D27` only for the single primary action per view when enabled; neutral when disabled.
- **Inputs:** `44px` (`h-11`), `#181818` fill, `1px` `#262626` border brightening on hover, red caret.
- **Segmented tabs:** `#181818` track (`6px` radius), `#111111` or raised active segment with `1px` hairline border, `16px` icon + sentence-case label + optional tabular count.
- **Motion:** `150–250ms` `cubic-bezier(0.23, 1, 0.32, 1)` (`ease-out`), animating `transform` and `opacity` (plus SVG `stroke-dashoffset` for gauges). Respect `prefers-reduced-motion: reduce`.

---

## 6. The Control Room — Instruments & Ballistics

**Core concept:** Every number and system state is an instrument (LED level meter, member frame strip, mini timeline, zero-padded timecode numeral, render bar, film leader, colour bars). Everything outside the instruments stays calm and flat.

| Fact in the product | Instrument |
|---|---|
| Storage used of 500 GB | **LevelMeter** — vertical ladder (20 segments, 6px high, 3px gap, 24px wide; scale ticks at 0, 25, 50, 75, 100%; zones: 0–70% green, 70–90% amber, >90% red; dim `#262626` at 0 GB with peak-hold tick at bottom; horizontal variant on mobile) |
| Two-factor coverage across team | **MemberFrameStrip** — 16:9 frames (28px wide, 4px gap, wraps after 12 with `+n` frame); filled with member's clip colour when 2FA is on, hollow hairline when off; tooltip + `aria-label` (`"X of Y members have two-factor"`) |
| Invitation progress | **InviteTimeline** — three 40px clip blocks (`Sent`, `Opened`, `Joined`) on a hairline track; past stages filled in clip colour, current stage has red playhead notch, future stages hollow |
| Counts (members, invites, events) | **CountNumeral** — zero-padded tabular numerals in `Geist Mono` (`03`, `01`) |
| Loading and submitting | **RenderBar** — 24 segments with mono frame counter (`F00`–`F24`); indeterminate sweep replaces spinners |
| Empty or waiting states | **FilmLeader** — 160–240px SVG circle with crosshair and sweeping line (static under `prefers-reduced-motion`) |
| Brand motif | **ColourBars** — 8 clip colours as 4px segments, used at most once per screen |
| Tabs | Segmented or underlined tabs with a sliding playhead underline |

### Layout Grid & Rhythm
- **Desktop grid:** 12 columns, `24px` gutters, `1200px` max-width, `40px` page padding (`16px` mobile), `8px` vertical rhythm.
- **Studio Home tiles:** Equal height (`232px` desktop, `160px` stacked mobile), `24px` padding, `12px` radius, `1px` `#262626` hairline border. Structure: label + icon (top), instrument (centre), numeral (bottom).

### Motion Tokens
- **Hover / focus:** `150ms` `cubic-bezier(0.23, 1, 0.32, 1)`
- **Panels / tabs / playhead underline:** `250ms` `cubic-bezier(0.23, 1, 0.32, 1)`
- **Meter fill:** `600ms` audio-style ballistics (fast attack with slight overshoot, slow release)
- **Reduced motion:** All transitions and sweeps snap immediately to their final resting state under `prefers-reduced-motion: reduce`.

### Icon Rules
- Single `1.5px` stroke set (`lucide-react` base + custom 24px-grid SVGs using `currentColor`), rendered at `16px` or `20px`.
- Every status instrument pairs colour with an icon/shape, tooltip, and `aria-label`.
