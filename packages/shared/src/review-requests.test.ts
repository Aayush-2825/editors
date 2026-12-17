import { describe, expect, it } from "vitest";
import { amendReviewersSchema, createReviewRequestSchema, decideReviewRequestSchema } from "./review-requests.js";

describe("review request schemas", () => {
  it("lowercases a guest email and rejects a seat with both identities", () => {
    const ok = createReviewRequestSchema.parse({
      stage: "client",
      reviewers: [{ guestEmail: "Gina@Example.com" }],
      expectedRowVersion: 0,
    });
    expect(ok.reviewers[0]).toEqual({ guestEmail: "gina@example.com" });
    expect(
      createReviewRequestSchema.safeParse({
        stage: "client",
        reviewers: [{ userId: "u", guestEmail: "g@example.com" }],
        expectedRowVersion: 0,
      }).success,
    ).toBe(false);
  });

  it("needs at least one reviewer and a row version to create", () => {
    expect(createReviewRequestSchema.safeParse({ stage: "internal", reviewers: [], expectedRowVersion: 0 }).success).toBe(false);
    expect(createReviewRequestSchema.safeParse({ stage: "internal", reviewers: [{ userId: "u" }] }).success).toBe(false);
  });

  it("decide takes the row version only when sent", () => {
    expect(decideReviewRequestSchema.safeParse({ decision: "approve" }).success).toBe(true);
    expect(decideReviewRequestSchema.safeParse({ decision: "approve", expectedRowVersion: -1 }).success).toBe(false);
  });

  it("amend needs a change", () => {
    expect(amendReviewersSchema.safeParse({ expectedRowVersion: 1 }).success).toBe(false);
    expect(amendReviewersSchema.safeParse({ remove: ["seat"], expectedRowVersion: 1 }).success).toBe(true);
  });
});
