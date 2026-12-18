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
