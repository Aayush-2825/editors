import { describe, expect, it } from "vitest";
import { pageQuerySchema } from "./pagination.js";

describe("pageQuerySchema", () => {
  it("defaults to 50 and allows 1 to 100", () => {
    expect(pageQuerySchema.parse({}).limit).toBe(50);
    expect(pageQuerySchema.parse({ limit: "1" }).limit).toBe(1);
    expect(pageQuerySchema.parse({ limit: "100" }).limit).toBe(100);
    for (const limit of ["0", "101", "1.5", "x"]) expect(pageQuerySchema.safeParse({ limit }).success).toBe(false);
  });
});
