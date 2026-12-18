/**
 * The one sanctioned escape hatch for computed or non-CSS colour values
 * (DESIGN_SYSTEM.md section 9). ESLint bans raw colour literals and arbitrary
 * Tailwind values everywhere else. Every value here mirrors a variable in
 * `src/styles/theme.css`; add one only when a CSS variable cannot reach the
 * consumer (the viewport meta tag, canvas drawing, third-party props).
 */

/** Browser chrome colour; mirrors `--bg-canvas`. */
export const themeColor = "#050505";

/** Read a theme variable at runtime for canvas or third-party consumers. */
export function cssVar(name: `--${string}`, element?: Element): string {
  if (typeof document === "undefined") return "";
  const target = element ?? document.documentElement;
  return getComputedStyle(target).getPropertyValue(name).trim();
}

/** Layout constants for places that need numbers (virtualisation, measuring). */
export const layout = {
  railWidth: 64,
  railWidthExpanded: 208,
  railGap: 10,
  topbarHeight: 52,
  panelMin: 340,
  panelMax: 420,
  portalMaxWidth: 1120,
} as const;
