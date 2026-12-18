/**
 * The one sanctioned escape hatch for computed or non-CSS colour values
 * (DESIGN_SYSTEM.md section 9). ESLint bans raw colour literals and arbitrary
 * Tailwind values everywhere else. A colour here either mirrors a variable in
 * `src/styles/theme.css` (the comment says which) or is a deliberate exception
 * listed in `colorExceptions` with its reason. A test enforces that split.
 * Add a value only when a CSS variable cannot reach the consumer (the viewport
 * meta tag, canvas drawing, third-party props).
 */

/**
 * Exports whose colours are deliberately not theme tokens, with why. Every other
 * colour in this file must equal a value declared in theme.css.
 */
export const colorExceptions = [
  { export: "collabColors", reason: "Yjs awareness stores a literal colour string shared with other clients, so it cannot be a CSS variable." },
  { export: "googleBrand", reason: "Third-party brand mark; the colours belong to the brand." },
  { export: "qrColors", reason: "Scanners need dark modules on a light ground regardless of theme." },
  { export: "sceneColors", reason: "Canvas art on the sign-in visual panel; drawn pixels cannot read CSS variables." },
  { export: "reelColors", reason: "SVG film-reel art on the sign-in visual panel, a fixed illustration." },
] as const;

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

/**
 * Collaborator cursor colour for realtime editing. This is the Yjs awareness
 * exception: the value is sent to other clients as a plain string, so a CSS
 * variable would not resolve on their side. Listed in `colorExceptions`.
 */
export const collabColors = { default: "#FACC15" } as const;

/** Third-party brand marks keep their own colours. */
export const googleBrand = {
  blue: "#4285F4",
  green: "#34A853",
  yellow: "#FBBC05",
  red: "#EA4335",
} as const;

/** QR modules need real colours: dark on light, as scanners expect. */
export const qrColors = { dark: "#0A0A0A", light: "#EDEDED" } as const;

/**
 * Default pen colour for on-frame annotations (the canvas library takes a string).
 * Mirrors `--status-urgent-solid` in theme.css: an annotation is a flagged mark.
 */
export const annotationStroke = "#FA4A1D";

/** Canvas drawing on the sign-in visual panel. */
export function rgbaString(rgb: readonly [number, number, number], alpha: number): string {
  return `rgba(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}, ${alpha})`;
}

export const sceneColors = {
  floor: "#070707",
  floorClear: "rgba(7, 7, 7, 0)",
  clear: "rgba(0,0,0,0)",
  vignette: "rgba(5,5,5,0.78)",
  gridLine: "rgba(255,255,255,0.08)",
  waveBaseline: "rgba(255,255,255,0.12)",
} as const;

/** SVG film-reel art on the sign-in visual panel. */
export const reelColors = {
  frame: "#1E1E1E",
  grid: "#181818",
  cell: "#141414",
  cellStroke: "#2E2E2E",
  mark: "#EDEDED",
} as const;
