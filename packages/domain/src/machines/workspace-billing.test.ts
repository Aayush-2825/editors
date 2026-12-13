import { describe, expect, it } from "vitest";
import { SYSTEM_ACTOR, userActor } from "../actors.js";
import { InvalidTransitionError } from "../errors.js";
import {
  WORKSPACE_BILLING_STATES,
  isBillingWritable,
  workspaceBillingMachine,
} from "./workspace-billing.js";

const admin = userActor("admin-1", ["platform_admin"]);
const owner = userActor("owner-1", ["owner"]);

describe("workspace billing", () => {
  it("past_due stays writable; read_only and suspended do not", () => {
    expect(WORKSPACE_BILLING_STATES.filter(isBillingWritable)).toEqual(["active", "past_due"]);
  });

  it("walks active -> past_due -> read_only -> active on payment", () => {
    let state = workspaceBillingMachine.initial;
    for (const command of ["mark_past_due", "lock", "record_payment"] as const) {
      state = workspaceBillingMachine.transition({ from: state, command, actor: SYSTEM_ACTOR }).to;
    }
    expect(state).toBe("active");
  });

  it("a payment while past_due returns the workspace to active", () => {
    expect(
      workspaceBillingMachine.transition({ from: "past_due", command: "record_payment", actor: SYSTEM_ACTOR }).to,
    ).toBe("active");
  });

  it("only a platform admin suspends or lifts a suspension", () => {
    for (const from of ["active", "past_due", "read_only"] as const) {
      expect(workspaceBillingMachine.transition({ from, command: "suspend", actor: admin }).to).toBe(
        "suspended",
      );
      expect(() =>
        workspaceBillingMachine.transition({ from, command: "suspend", actor: SYSTEM_ACTOR }),
      ).toThrow(InvalidTransitionError);
    }
    expect(workspaceBillingMachine.allowedCommands("suspended", SYSTEM_ACTOR)).toEqual([]);
    expect(workspaceBillingMachine.allowedCommands("suspended", admin)).toEqual(["unsuspend"]);
  });

  it("a payment does not lift a suspension", () => {
    expect(() =>
      workspaceBillingMachine.transition({ from: "suspended", command: "record_payment", actor: SYSTEM_ACTOR }),
    ).toThrow(InvalidTransitionError);
  });

  it("workspace members cannot change billing state", () => {
    for (const state of WORKSPACE_BILLING_STATES) {
      expect(workspaceBillingMachine.allowedCommands(state, owner)).toEqual([]);
    }
  });
});
