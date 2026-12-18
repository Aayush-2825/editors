import { describe, expect, it } from "vitest";
import { STATUS_NAMES, STATUS_PARTS, readTokens } from "./helpers";

const tokens = readTokens();

describe("status tokens", () => {
  it("defines the six status names from DESIGN_SYSTEM 2.3", () => {
    expect([...STATUS_NAMES].sort()).toEqual(
      ["attention", "info", "neutral", "progress", "success", "urgent"].sort(),
    );
  });

  it.each(STATUS_NAMES.flatMap((n) => STATUS_PARTS.map((p) => [n, p] as const)))(
    "status %s has the %s token",
    (name, part) => {
      expect(tokens.has(`--status-${name}-${part}`)).toBe(true);
    },
  );

  it.each(STATUS_NAMES)("status %s is mapped into the Tailwind theme", (name) => {
    for (const part of ["", "-fg", "-tint", "-on"]) {
      expect(tokens.theme.has(`--color-status-${name}${part}`)).toBe(true);
    }
  });

  it("defines tint as exactly 14% of the solid colour", () => {
    for (const name of STATUS_NAMES) {
      const tint = tokens.raw.get(`--status-${name}-tint`) ?? "";
      expect(tint).toContain(`var(--status-${name}-solid) 14%`);
    }
  });
});
