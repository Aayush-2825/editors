import { describe, expect, it } from "vitest";
import {
  createAccessRequestSchema,
  updateAccessRequestSchema,
} from "./onboarding.js";

describe("access request schemas", () => {
  it("normalizes email and applies defaults", () => {
    const parsed = createAccessRequestSchema.parse({
      name: "Agency Lead",
      email: "  LEAD@Example.COM ",
      agencyName: "Studio Nine",
    });
    expect(parsed.email).toBe("lead@example.com");
    expect(parsed.teamSize).toBe("2-10");
    expect(parsed.buyingRoute).toBe("agency");
    expect(parsed.source).toBe("marketing");
  });

  it("rejects malformed payloads", () => {
    expect(
      createAccessRequestSchema.safeParse({
        name: "A",
        email: "not-an-email",
        agencyName: "",
      }).success,
    ).toBe(false);
    expect(
      updateAccessRequestSchema.safeParse({ status: "unknown" }).success,
    ).toBe(false);
  });
});
