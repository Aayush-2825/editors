/**
 * DESIGN_SYSTEM.md section 9: no raw colour literals and no Tailwind arbitrary
 * values in app code. The sanctioned escape hatch is src/lib/design-tokens.ts;
 * the token definitions live in src/styles/theme.css (CSS, not linted).
 */

const HEX =
  "(?<![\\w&])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|(?![0-9]{3,4}(?![\\w-]))[0-9a-fA-F]{3,4})(?![\\w-])";
const COLOR_FN = "\\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix)\\(";
// A string that is entirely a hex colour, numeric ones included ("#000", "#1111").
// Prose such as "Order #1042" is not entirely a colour, so it stays allowed.
const HEX_WHOLE = "^#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})$";
// A hex colour inside any Tailwind bracket, variant brackets included: data-[color=#fff]:p-1.
const HEX_IN_BRACKET = "\\[[^\\]\\s]*#[0-9a-fA-F]{3,8}(?![\\w-])";
// Value brackets: bg-[#000], w-[37px], a value bracket whose content contains "=" (an "=" does not make it a variant),
// md:grid-cols-[1fr_auto]. Only the variant brackets data-, aria-, group-data-, has- and
// supports- are exempt. Selector variants such as [&>svg]: have no name before the bracket.
const ARBITRARY =
  "(?:^|[\\s:\"'`!])(?!(?:data|aria|group-data|has|supports)-\\[)-?[a-z][a-z0-9-]*-\\[(?![>&*:~+])[^\\]\\s]+\\]";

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
    HEX_WHOLE,
    "Raw hex colour. Use a semantic token class (bg-surface, text-fg-secondary) or src/lib/design-tokens.ts.",
  ),
  ...rule(
    HEX_IN_BRACKET,
    "Raw hex colour inside a Tailwind bracket. Use a semantic token class or src/lib/design-tokens.ts.",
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
