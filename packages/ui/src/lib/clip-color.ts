export type ClipColorKey =
  | "orange"
  | "yellow"
  | "green"
  | "teal"
  | "blue"
  | "violet"
  | "pink"
  | "red";

export interface ClipColorToken {
  key: ClipColorKey;
  label: string;
  hex: string;
  textHex: string;
  softBg: string;
  borderHex: string;
}

/**
 * Fixed 8-colour NLE clip colour set at medium saturation for dark surfaces.
 * Used exclusively to identify people, clients, and projects (never status).
 */
export const CLIP_COLORS: readonly ClipColorToken[] = [
  {
    key: "orange",
    label: "Orange",
    hex: "#C96D3B",
    textHex: "#E39B72",
    softBg: "rgba(201, 109, 59, 0.16)",
    borderHex: "rgba(201, 109, 59, 0.36)",
  },
  {
    key: "yellow",
    label: "Yellow",
    hex: "#C89632",
    textHex: "#E0B65E",
    softBg: "rgba(200, 150, 50, 0.16)",
    borderHex: "rgba(200, 150, 50, 0.36)",
  },
  {
    key: "green",
    label: "Green",
    hex: "#3B9A6D",
    textHex: "#64BC92",
    softBg: "rgba(59, 154, 109, 0.16)",
    borderHex: "rgba(59, 154, 109, 0.36)",
  },
  {
    key: "teal",
    label: "Teal",
    hex: "#319A93",
    textHex: "#5DBDB7",
    softBg: "rgba(49, 154, 147, 0.16)",
    borderHex: "rgba(49, 154, 147, 0.36)",
  },
  {
    key: "blue",
    label: "Blue",
    hex: "#4F7CD1",
    textHex: "#7DA2E6",
    softBg: "rgba(79, 124, 209, 0.16)",
    borderHex: "rgba(79, 124, 209, 0.36)",
  },
  {
    key: "violet",
    label: "Violet",
    hex: "#8660C9",
    textHex: "#AA8AE0",
    softBg: "rgba(134, 96, 201, 0.16)",
    borderHex: "rgba(134, 96, 201, 0.36)",
  },
  {
    key: "pink",
    label: "Pink",
    hex: "#C25589",
    textHex: "#DA81AB",
    softBg: "rgba(194, 85, 137, 0.16)",
    borderHex: "rgba(194, 85, 137, 0.36)",
  },
  {
    key: "red",
    label: "Red",
    hex: "#C2443E",
    textHex: "#DE746F",
    softBg: "rgba(194, 68, 62, 0.16)",
    borderHex: "rgba(194, 68, 62, 0.36)",
  },
] as const;

function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function getClipColor(id: string | null | undefined): ClipColorToken {
  if (!id) return CLIP_COLORS[4]!;
  const index = hashString(id) % CLIP_COLORS.length;
  return CLIP_COLORS[index]!;
}

export function getInitials(name: string | null | undefined): string {
  if (!name) return "?";
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
}
