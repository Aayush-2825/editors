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

/** Collaborator cursor colour for realtime editing (Yjs awareness needs a real colour string). */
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

/** Default pen colour for on-frame annotations (the canvas library takes a string). */
export const annotationStroke = "#D92D27";

/** Fallback avatar chip for an unassigned task. */
export const unassignedChip = {
  background: "#262626",
  text: "#A1A1AA",
  assignedText: "#000000",
} as const;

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
