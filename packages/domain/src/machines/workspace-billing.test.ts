import { describe, expect, it } from "vitest";
import { SYSTEM_ACTOR, userActor, type Actor } from "../actors.js";
import { InvalidTransitionError } from "../errors.js";
import {
  WORKSPACE_BILLING_STATES,
  isBillingWritable,
  overdueLockPath,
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

  it("admin_lock locks an active workspace directly, platform admin only, with a reason", () => {
    expect(
      workspaceBillingMachine.transition({
        from: "active",
        command: "admin_lock",
        actor: admin,
        context: { reason: "Chargeback" },
      }),
    ).toEqual({ from: "active", to: "read_only", command: "admin_lock", effects: ["audit"] });

    for (const context of [undefined, {}, { reason: "   " }]) {
      expect(() =>
        workspaceBillingMachine.transition({ from: "active", command: "admin_lock", actor: admin, context }),
      ).toThrow(expect.objectContaining({ code: "INVALID_TRANSITION", reason: "reason_required" }));
    }
    for (const actor of [SYSTEM_ACTOR, owner]) {
      expect(() =>
        workspaceBillingMachine.transition({
          from: "active",
          command: "admin_lock",
          actor,
          context: { reason: "Chargeback" },
        }),
      ).toThrow(expect.objectContaining({ code: "INVALID_TRANSITION", reason: "actor_not_allowed" }));
    }
    for (const from of ["past_due", "suspended"] as const) {
      expect(workspaceBillingMachine.allowedCommands(from, admin)).not.toContain("admin_lock");
    }
  });

  it("admin_lock locks an active workspace that still carries an old admin lock source", () => {
    expect(
      workspaceBillingMachine.transitionTo({ from: "active", to: "read_only", actor: admin, context: { status: "active", reason: "Chargeback", lockSource: "admin" } }),
    ).toMatchObject({ to: "read_only", command: "admin_lock" });
  });

  it("admin_lock takes over an overdue lock, with a reason, and not a lock that is already the admin's", () => {
    const lock = (context: { reason?: string; lockSource: "overdue" | "admin" }, actor: Actor = admin) => () =>
      workspaceBillingMachine.transitionTo({ from: "read_only", to: "read_only", actor, context: { status: "read_only", ...context } });

    expect(lock({ reason: "Chargeback", lockSource: "overdue" })()).toMatchObject({ to: "read_only", command: "admin_lock", effects: ["audit"] });
    expect(lock({ reason: " ", lockSource: "overdue" })).toThrow(expect.objectContaining({ reason: "reason_required" }));
    expect(lock({ reason: "Chargeback", lockSource: "admin" })).toThrow(expect.objectContaining({ reason: "admin_locked" }));
    expect(lock({ reason: "Chargeback", lockSource: "overdue" }, SYSTEM_ACTOR)).toThrow(expect.objectContaining({ reason: "actor_not_allowed" }));
  });

  it("the platform console reaches read_only from active in one step only through admin_lock", () => {
    expect(
      workspaceBillingMachine.transitionTo({ from: "active", to: "read_only", actor: admin, context: { reason: "x" } })
        .command,
    ).toBe("admin_lock");
    expect(() =>
      workspaceBillingMachine.transitionTo({ from: "active", to: "read_only", actor: SYSTEM_ACTOR }),
    ).toThrow(expect.objectContaining({ code: "INVALID_TRANSITION", reason: "actor_not_allowed" }));
  });

  it("overdueLockPath walks the system to read_only in audited steps", () => {
    expect(overdueLockPath("active")).toEqual(["mark_past_due", "lock"]);
    expect(overdueLockPath("past_due")).toEqual(["lock"]);
    expect(overdueLockPath("read_only")).toEqual([]);
    expect(overdueLockPath("suspended")).toEqual([]);

    for (const start of WORKSPACE_BILLING_STATES) {
      let state = start;
      for (const command of overdueLockPath(start)) {
        const result = workspaceBillingMachine.transition({ from: state, command, actor: SYSTEM_ACTOR });
        expect(result.effects).toContain("audit");
        state = result.to;
      }
      expect(state).toBe(start === "active" || start === "past_due" ? "read_only" : start);
    }
  });
});

describe("lock origin", () => {
  const pay = (lockSource: "overdue" | "admin", actor: Actor) =>
    workspaceBillingMachine.transition({
      from: "read_only",
      command: "record_payment",
      actor,
      context: { lockSource },
    });

  it("lets a payment lift an overdue lock only", () => {
    expect(pay("overdue", SYSTEM_ACTOR).to).toBe("active");
    expect(() => pay("admin", SYSTEM_ACTOR)).toThrow();
  });
});
