# Stitch Screens Reference Pack — Starship Studio Workspace

- **Stitch Project ID:** `14702930646284822534` ("Starship Studio Workspace")
- **Raw exports:** `.planning/design-system/stitch-screens/raw/` (gitignored)
- **Stripped HTML (Claude-Code-readable):** `.planning/design-system/stitch-screens/stripped/` (`data:image/...;base64,...` replaced with `"placeholder://image"`)
- **PNG screenshots:** None attached in Stitch project (`"screenshot": {}` on all 22 nodes; HTML-only).
- **Skipped early drafts (3):** `Studio Overview` (`node_10266543502281715856`), `Studio Overview (Bento)` (`node_17148422040646845144`), `Studio Overview (Bento Rail)` (`node_1108331071605353029`).
- **Latest sync (6 new screens):** 2 Gate 1 auth screens (`stripped/gate-1/`) + 4 marketing screens (`stripped/marketing/`); no superseded signup or sign-in/invite drafts remained in Stitch.

---

## Stitch leakage

- Ignore the **Messages** rail item, the **`#spring-launch`** mention, and the **drawn circle annotation** (Phase 5 and Phase 5.5).
- `/signup` is in `stripped/marketing/WorkspaceSignup.html` (`marketing/WorkspaceSignup.html`) and **B1c** reads it from there.

---

## Screen Inventory

| Screen | Node ID | Phase | Stripped HTML Path | Stripped Size | Stitch Quirks / React Notes |
|---|---|---|---|---|---|
| Master Dashboard | `node_440572108455041939` | Gate 1 | `stripped/gate-1/MasterDashboard.html` | 46.7 KB (47,793 B) | Home screen; keep `Customize` (`tune`) header action here only; use calm empty Hero state when no active deliverable is pinned. |
| Project Hub — Spring Launch | `node_13722291834081483922` | Gate 1 | `stripped/gate-1/ProjectHub.html` | 52.1 KB (53,356 B) | Remove leaked `Customize` (`tune`) header button (Home only); ensure high-contrast Revisions pills and responsive bento wrapping. |
| Deliverable Review — Nimbus Hero 30s | `node_3139348830613042720` | Gate 1 | `stripped/gate-1/DeliverableReview.html` | 31.6 KB (32,386 B) | Remove leaked `Customize` (`tune`) header button; keep video stage, comments composer (timecode and audience), version stack, `annotationControls` slot, no drawing, within `100dvh` viewport without page scroll cutoff. |
| Review Queue | `node_14252240988328238466` | Gate 1 | `stripped/gate-1/ReviewQueue.html` | 39.9 KB (40,847 B) | Remove leaked `Customize` (`tune`) header button; normalize any default `rounded-xl`/`rounded-2xl` utilities to locked `well`/`bento` tokens; keep Revisions pills high-contrast. |
| Client Review Portal — Nimbus Foods | `node_2960300741605984252` | Gate 1 | `stripped/gate-1/ClientPortal.html` | 17.8 KB (18,239 B) | External client view (no staff left rail); fit approval/changes decision bar cleanly in viewport and ensure `toClientView` projection fields only. |
| Inbox | `node_179438844019912835` | Gate 1 | `stripped/gate-1/Inbox.html` | 29.2 KB (29,870 B) | Triage list + detail pane; keep unread vermilion dot aligned and normalize any default Tailwind radii to `tile`/`well`/`bento`. |
| Payouts & Request Payout | `node_5170362364067942439` | Gate 1 | `stripped/gate-1/Payouts.html` | 27.3 KB (27,958 B) | Ledger & payout request modal/drawer trigger; ensure server-computed amounts and tabular `JetBrains Mono` alignment on figures. |
| Team & Members | `node_11419939996318625614` | Gate 1 | `stripped/gate-1/TeamMembers.html` | 33.9 KB (34,694 B) | Member roster & invite flow; render role badges/actions strictly from server `_perm.actions` (never client `role ===` checks). |
| Settings — Billing & Storage | `node_18241639621533404743` | Gate 1 | `stripped/gate-1/SettingsBilling.html` | 28.2 KB (28,842 B) | Remove leaked `Customize` (`tune`) header button; keep storage meter (`rounded-l-full`/`rounded-r-full`) and plan cards bound to stored plan config. |
| Mobile Web App — 4-Screen Showcase | `node_10848813186187420200` | Gate 1 | `stripped/gate-1/MobileShowcase.html` | 35.0 KB (35,811 B) | 4-frame horizontal showcase on `#09090B` stage backdrop; extract responsive breakpoints/bottom-nav patterns for real mobile viewports (`< 768px`). |
| Sign In & Accept Invite | `node_5724290848907877212` | Gate 1 | `stripped/gate-1/SignInAcceptInvite.html` | 17.4 KB (17,845 B) | Dual-frame `/login` + `/invite` on `#09090B` stage backdrop; latest version (no "Protected by 2FA for staff accounts" / "Locked to this invitation" copy); `DESIGN_SYSTEM.md` tokens/overrides win over Stitch, tenant URLs use `<slug>.<domain>`, and auth endpoints follow classified Better Auth allowlist. |
| Codec Studio — Password Reset & 2FA Verification | `node_9990810104420632834` | Gate 1 | `stripped/gate-1/PasswordReset2FA.html` | 15.9 KB (16,234 B) | Dual-frame password reset + TOTP 2FA verification on `#09090B` stage backdrop; `DESIGN_SYSTEM.md` tokens/overrides win over Stitch, normalize `rounded-sm`, and bind to Better Auth reset/2FA flows (QR image stripped to `placeholder://image`). |
| Messages — #spring-launch | `node_8242453595544026917` | Phase 5-6 reference | `stripped/phase-5-6/Messages.html` | 36.4 KB (37,244 B) | **Out of scope for Gate 1**; reference only for Phase 5-6 chat/channel layout and viewport-fit message composer. |
| Project Hub — Script & Storyboard | `node_8926986535761716512` | Phase 5-6 reference | `stripped/phase-5-6/ScriptStoryboard.html` | 30.2 KB (30,923 B) | **Out of scope for Gate 1**; reference only for Phase 5-6 collaborative docs/storyboard (`Hocuspocus`). |
| Project Hub — Visual Canvas | `node_12892548691927596922` | Phase 5-6 reference | `stripped/phase-5-6/VisualCanvas.html` | 35.0 KB (35,836 B) | **Out of scope for Gate 1**; reference only for Phase 5-6 Excalidraw-style visual canvas. |

---

## Marketing (out of scope for Gate 1 / B2–B9; separate post-Gate 1 track per ROADMAP.md)

> **Scope note:** Out of scope for Gate 1 / B2–B9 (`ROADMAP.md` puts the marketing site on a separate post-Gate 1 track, before public launch). All pricing figures and storage rates on these mockups are **placeholders and must not ship** — real billing amounts are computed server-side from stored plan config. Tenant URLs use `<slug>.<domain>` (host-only cookies; `<slug>.localhost:3000` in dev). `DESIGN_SYSTEM.md` tokens/overrides win over Stitch.

| Screen | Node ID | Scope | Stripped HTML Path | Stripped Size | Stitch Quirks / React Notes |
|---|---|---|---|---|---|
| Codec Studio — Marketing Landing Page | `node_15737318380491904046` | Marketing (Desktop, 1440×4618) | `stripped/marketing/MarketingLanding.html` | 58.2 KB (59,608 B) | Public landing page; `DESIGN_SYSTEM.md` tokens/overrides win over Stitch (`#4A8AD0` is `--viz-4` for charts, not a general UI fill — override with `--status-info-solid` `#60A5FA` or agreed token); all pricing figures (`$140`, `$499`, `$0.12`, etc.) are placeholders and must not ship. |
| Codec Studio — Mobile Marketing Landing | `node_2738755684201544167` | Marketing (Mobile, 390×3168) | `stripped/marketing/MobileMarketingLanding.html` | 29.0 KB (29,653 B) | Mobile counterpart of landing page; `DESIGN_SYSTEM.md` tokens/overrides win over Stitch (review `#4A8AD0` UI fill, normalize `rounded-sm`/`rounded-xl`/`rounded-2xl`); pricing figures are placeholders and must not ship. |
| Codec Studio — Pricing & Storage Estimator | `node_2841182349124248490` | Marketing (Desktop, 1440×1968) | `stripped/marketing/PricingStorageEstimator.html` | 26.7 KB (27,306 B) | Interactive `/pricing` estimator; `DESIGN_SYSTEM.md` tokens/overrides win over Stitch (review `#4A8AD0` UI fill and collapse `#1A1A1E` slider track to `--bg-raised`/`--bg-inset`); pricing figures and storage rates are placeholders and must not ship (real billing amounts must come from stored plan config). |
| Codec Studio — Workspace Signup | `node_14621017144149881915` | Marketing / Onboarding (Desktop, 1440×900) | `stripped/marketing/WorkspaceSignup.html` | 18.6 KB (19,092 B) | Latest `/signup` draft (plain agency copy, `starship.codec.studio` subdomain preview); `DESIGN_SYSTEM.md` tokens/overrides win over Stitch; tenant URLs use `<slug>.<domain>` (host-only cookies, `<slug>.localhost:3000` in dev) and pricing figures (`$90`, `$140`, `$260`, `$499`) are placeholders and must not ship. |

---

## Unified Token Check (Earlier 13 Screens: Gate 1 + Phase 5-6)

- **Hex Colors:** All Stitch config greys (`#161619`, `#1A1A1E`, `#1D1D22`) appear in `<script id="tailwind-config">` across all 13 screens — per `DESIGN_SYSTEM.md`, collapse those three into `--bg-raised` (`#18181C`) or `--bg-inset` (`#0C0C0E`). All other locked dark palette hexes are consistent: `#050505`, `#0C0C0E`, `#111113`, `#18181C`, `#1F1F24`, `#8E8E98`, `#A1A1AA`, `#FFFFFF`, `#FA4A1D`, `#FFD12E`, `#4ADE80`.
  - **One extra showcase hex:** `#09090B` in `MobileShowcase.html` (`<body>` and `<main>` inline `style="background-color: #09090B;"`), used solely as the outer presentation stage behind the 4 mobile frames — **do not** add `#09090B` to `src/styles/theme.css`; use `--bg-canvas` (`#050505`). (`#1042` in `Payouts.html` is text `In request #1042`, not a color.)
- **Fonts:** `Plus Jakarta Sans` (`400;500;600;700`) and `JetBrains Mono` (`500`), plus `Material Symbols Outlined` for icons. **No extra font families appeared.**
- **Border Radii:** All 13 screens define the locked custom radii in `tailwind-config` (`sm`: `4px`, `tile`: `8px`, `well`: `16px`, `bento`: `24px`, `full`: `9999px`). Some screens also use Tailwind default classes (`rounded-sm`, `rounded-lg`, `rounded-xl`, `rounded-2xl`, `rounded-3xl`, `rounded-l-full`, `rounded-r-full`); map those to the locked tokens (`tile` / `well` / `bento` / `full`) when implementing in React.

---

## Token Audit — 6 Newly Added Auth & Marketing Screens (vs. `DESIGN_SYSTEM.md`)

Checked against `DESIGN_SYSTEM.md` tokens: `#050505`, `#0C0C0E`, `#111113`, `#18181C`, `#26262C`, `#1F1F24`, `#6B6B75`, `#FFFFFF`, `#F4F4F5`, `#A1A1AA`, `#8E8E98`, `#5A5A63`, `#FA4A1D`, `#FF7A59`, `#FFD12E`, `#4ADE80`, `#C084FC`, `#60A5FA` (plus chart ramp `--viz-1`..`--viz-5`: `#1B2A3D`, `#24476B`, `#2F6AA3`, `#4A8AD0`, `#60A5FA`), `Plus Jakarta Sans`, `JetBrains Mono`. **`DESIGN_SYSTEM.md` tokens/overrides always win over Stitch.**

- **Off-token hex colors found (4, plus 1 chart-ramp reuse):**
  - `#161619` (`'nav-pill'` in `<script id="tailwind-config">`) — all 6 new screens. Collapse into `--bg-raised` (`#18181C`) or `--bg-inset` (`#0C0C0E`) per `DESIGN_SYSTEM.md`.
  - `#1A1A1E` (`'well'` in `<script id="tailwind-config">`; also `.studio-slider` track background in `PricingStorageEstimator.html`) — all 6 new screens. Collapse into `--bg-raised` (`#18181C`) or `--bg-inset` (`#0C0C0E`) per `DESIGN_SYSTEM.md`.
  - `#1D1D22` (`'tile-low'` in `<script id="tailwind-config">`) — all 6 new screens. Collapse into `--bg-raised` (`#18181C`) or `--bg-inset` (`#0C0C0E`) per `DESIGN_SYSTEM.md`.
  - `#09090B` (`body { background-color: #09090B; }` outer presentation backdrop) — `SignInAcceptInvite.html`, `PasswordReset2FA.html` (same showcase backdrop as `MobileShowcase.html`; use `#050505` `--bg-canvas` in app).
  - `#4A8AD0` (`.fill-storage-blue` CSS rule) — `MarketingLanding.html`, `MobileMarketingLanding.html`, `PricingStorageEstimator.html`. Note: `#4A8AD0` exists in `DESIGN_SYSTEM.md` as `--viz-4` (charts only, not general UI fills); override with `--status-info-solid` (`#60A5FA`) or agreed UI token in React.
- **Fonts:** All 6 screens load only `Plus Jakarta Sans` (`400;500;600;700`) and `JetBrains Mono` (`500`). **No extra font families found.** (Note: `Material Symbols Outlined` is not loaded on these 6 screens.)
- **Default Tailwind radii to normalize:** `MobileMarketingLanding.html` (`rounded-sm`, `rounded-xl`, `rounded-2xl`) and `PasswordReset2FA.html` (`rounded-sm`). The other 4 new screens use only `rounded-full` plus custom Stitch tokens.
- **Note on stripped images:** `MarketingLanding.html` (2 base64 blobs stripped, 58.2 KB remaining due to 954 lines of rich desktop landing DOM), `MobileMarketingLanding.html` (1 stripped), `PasswordReset2FA.html` (1 stripped). `PricingStorageEstimator.html`, `WorkspaceSignup.html`, and `SignInAcceptInvite.html` had 0 embedded base64 images. All 6 files (and all 19 total stripped files) have `0` remaining `data:` URIs.
