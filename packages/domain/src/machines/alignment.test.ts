/**
 * The status lists in `@repo/shared` (API schemas, DB column types) must
 * match the domain's states, so a status the database accepts is always one
 * the machine knows.
 */
import {
  isWorkspaceWritable,
  PAYOUT_REQUEST_STATUSES,
  WORKSPACE_STATUSES,
} from "@repo/shared";
import { describe, expect, it } from "vitest";
import { PAYOUT_REQUEST_STATES } from "./payout-request.js";
import { isBillingWritable, WORKSPACE_BILLING_STATES } from "./workspace-billing.js";

describe("shared status lists match the domain", () => {
  it("workspace statuses", () => {
    expect([...WORKSPACE_STATUSES]).toEqual([...WORKSPACE_BILLING_STATES]);
  });

  it("payout request statuses", () => {
    expect([...PAYOUT_REQUEST_STATUSES]).toEqual([...PAYOUT_REQUEST_STATES]);
  });

  it("isWorkspaceWritable agrees with isBillingWritable", () => {
    for (const state of WORKSPACE_BILLING_STATES) {
      expect(isWorkspaceWritable(state)).toBe(isBillingWritable(state));
    }
  });
});
