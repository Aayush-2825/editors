/**
 * DESIGN_SYSTEM.md section 9: no raw colour literals and no Tailwind arbitrary
 * values in app code. The sanctioned escape hatch is src/lib/design-tokens.ts;
 * the token definitions live in src/styles/theme.css (CSS, not linted).
 */

const HEX =
  "(?<![\\w&])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|(?![0-9]{3,4}(?![\\w-]))[0-9a-fA-F]{3,4})(?![\\w-])";
const COLOR_FN = "\\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix)\\(";
// bg-[#000], w-[37px], md:grid-cols-[1fr_auto]. Variants such as data-[state=open]: contain "=" and are not values.
const ARBITRARY = "(?:^|[\\s:\"'`!])-?[a-z][a-z0-9-]*-\\[(?![>&*:~+])[^\\]=\\s]+\\]";

const rule = (re, message) => [
  { selector: `Literal[value=/${re}/]`, message },
  { selector: `TemplateElement[value.raw=/${re}/]`, message },
];

export const designRestrictions = [
  ...rule(
    HEX,
    "Raw hex colour. Use a semantic token class (bg-surface, text-fg-secondary) or src/lib/design-tokens.ts.",
  ),
  ...rule(
    COLOR_FN,
    "Raw colour function. Use a semantic token class or src/lib/design-tokens.ts.",
  ),
  ...rule(
    ARBITRARY,
    "Tailwind arbitrary value. Use a theme token or scale value, or src/lib/design-tokens.ts.",
  ),
];

/**
 * Files that predate the design system and still carry raw values. Each one is
 * migrated onto tokens and primitives and then removed from this list; new files
 * must never be added. See the B1 PR description for the follow-up.
 */
export const LEGACY_FILES = [
  "src/app/admin/page.tsx",
  "src/app/billing/page.tsx",
  "src/app/chat/page.tsx",
  "src/app/global-error.tsx",
  "src/app/guides/page.tsx",
  "src/app/library/page.tsx",
  "src/app/portal/page.tsx",
  "src/app/review/page.tsx",
  "src/app/scripts/[scriptId]/page.tsx",
  "src/app/scripts/page.tsx",
  "src/app/share/[token]/page.tsx",
  "src/app/team/page.tsx",
  "src/components/auth/auth-frame.tsx",
  "src/components/auth/cinematic-scene.tsx",
  "src/components/auth/sign-in-form.tsx",
  "src/components/auth/svg-reel.tsx",
  "src/components/auth/totp-qr.tsx",
  "src/components/chat/quick-chat-drawer.tsx",
  "src/components/dashboard/studio-puck-dashboard.tsx",
  "src/components/design-board/design-board-client.tsx",
  "src/components/home/workspace-home-client.tsx",
  "src/components/projects/project-workspace-client.tsx",
  "src/components/projects/projects-directory-client.tsx",
  "src/components/projects/task-views.tsx",
  "src/components/scripts/script-blocknote-editor.tsx",
  "src/components/studio/app-studio-frame.tsx",
  "src/components/video/excalidraw-overlay.tsx",
  "src/components/video/video-review-player.tsx",
];
