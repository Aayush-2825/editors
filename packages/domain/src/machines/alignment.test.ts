/**
 * The status lists in `@repo/shared` (API schemas, DB column types) must
 * match the domain's states, so a status the database accepts is always one
 * the machine knows.
 */
import {
  isWorkspaceWritable,
  PAYOUT_REQUEST_STATUSES,
  PROCESSING_STATUSES,
  REVIEW_REQUEST_STATES,
  REVIEW_REQUEST_STATUS_BEFORE,
  REVIEW_STATUSES,
  SHARE_LINK_STORED_STATUSES,
  WORKSPACE_STATUSES,
} from "@repo/shared";
import { describe, expect, it } from "vitest";
import { PAYOUT_REQUEST_STATES } from "./payout-request.js";
import { REVIEW_REQUEST_STATUSES } from "./review-request.js";
import { SHARE_LINK_STATUSES } from "./share-link.js";
import { VERSION_PROCESSING_STATUSES } from "./version-processing.js";
import { VERSION_REVIEW_STATUSES } from "./version-review.js";
import { isBillingWritable, WORKSPACE_BILLING_STATES } from "./workspace-billing.js";

describe("shared status lists match the domain", () => {
  it("workspace statuses", () => {
    expect([...WORKSPACE_STATUSES]).toEqual([...WORKSPACE_BILLING_STATES]);
  });

  it("payout request statuses", () => {
    expect([...PAYOUT_REQUEST_STATUSES]).toEqual([...PAYOUT_REQUEST_STATES]);
  });

  it("version review statuses", () => {
    expect([...REVIEW_STATUSES]).toEqual([...VERSION_REVIEW_STATUSES]);
  });

  it("version processing statuses", () => {
    expect([...PROCESSING_STATUSES]).toEqual([...VERSION_PROCESSING_STATUSES]);
  });

  it("review request statuses", () => {
    expect([...REVIEW_REQUEST_STATES]).toEqual([...REVIEW_REQUEST_STATUSES]);
  });

  it("a request's status_before is a version review status", () => {
    for (const status of REVIEW_REQUEST_STATUS_BEFORE) {
      expect(VERSION_REVIEW_STATUSES).toContain(status);
    }
  });

  it("stored share link statuses plus the derived expired state", () => {
    expect([...SHARE_LINK_STORED_STATUSES, "expired"]).toEqual([...SHARE_LINK_STATUSES]);
  });

  it("isWorkspaceWritable agrees with isBillingWritable", () => {
    for (const state of WORKSPACE_BILLING_STATES) {
      expect(isWorkspaceWritable(state)).toBe(isBillingWritable(state));
    }
  });
});
