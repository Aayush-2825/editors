import { describe, expect, it } from "vitest";
import { cn } from "@/lib/cn";

describe("cn", () => {
  it("keeps the colour of a text when only its size changes", () => {
    expect(cn("text-body-sm text-status-attention", "text-body")).toBe("text-status-attention text-body");
    expect(cn("text-body text-fg-secondary")).toBe("text-body text-fg-secondary");
  });
});
