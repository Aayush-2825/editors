/**
 * Generated from the transition tables: every machine × state × command ×
 * actor class, plus reachability, dead ends and the read-only allowlist.
 */
import { describe, expect, it } from "vitest";
import { actorMatches, type Actor } from "../actors.js";
import { InvalidTransitionError, SystemTransitionError } from "../errors.js";
import { deadEndStates, reachableStates, type AnyMachine, type Transition } from "../machine.js";
import { ACTORS, MATRIX_CONTEXT } from "../testing/fixtures.js";
import { MACHINES } from "./index.js";

type AnyRow = Transition<string, string, unknown>;

const machines = Object.entries(MACHINES) as [keyof typeof MACHINES, AnyMachine][];

function expectedAllowed(machine: AnyMachine, state: string, actor: Actor): string[] {
  const commands = machine.transitions
    .filter((row) => row.from === state && actorMatches(actor, row.actors))
    .map((row) => row.command);
  return [...new Set(commands)].sort();
}

function attempt(machine: AnyMachine, from: string, command: string, actor: Actor, context: unknown) {
  try {
    return { result: machine.transition({ from, command, actor, context }) };
  } catch (error) {
    return { error };
  }
}

const isSystemOnlyRow = (row: AnyRow) => row.actors.length === 1 && row.actors[0] === "system";

describe.each(machines)("%s", (key, machine) => {
  const context = MATRIX_CONTEXT[key];
  const cases = machine.states.flatMap((state) =>
    machine.commands.flatMap((command) =>
      ACTORS.map(({ actorClass, actor }) => ({ state, command, actorClass, actor })),
    ),
  );

  it.each(cases)("$state + $command by $actorClass", ({ state, command, actor }) => {
    const row = machine.transitions.find((r) => r.from === state && r.command === command);
    const allowed = expectedAllowed(machine, state, actor);
    const { result, error } = attempt(machine, state, command, actor, context);

    if (!row) {
      expect(error).toBeInstanceOf(InvalidTransitionError);
      expect(error).not.toBeInstanceOf(SystemTransitionError);
      const rejection = error as InvalidTransitionError;
      expect(rejection.code).toBe("INVALID_TRANSITION");
      expect(rejection.reason).toBeUndefined();
      expect(rejection.allowed).toEqual(allowed);
      expect(rejection.allowed).not.toContain(command);
      return;
    }

    if (!actorMatches(actor, row.actors)) {
      const rejection = error as InvalidTransitionError;
      expect(rejection).toBeInstanceOf(InvalidTransitionError);
      expect(rejection.allowed).toEqual(allowed);
      if (actor.kind === "user" && isSystemOnlyRow(row)) {
        expect(rejection).toBeInstanceOf(SystemTransitionError);
        expect(rejection.code).toBe("SYSTEM_TRANSITION");
        expect((rejection as SystemTransitionError).flow).toBe(row.flow);
      } else {
        expect(rejection).not.toBeInstanceOf(SystemTransitionError);
        expect(rejection.code).toBe("INVALID_TRANSITION");
        expect(rejection.reason).toBe("actor_not_allowed");
      }
      return;
    }

    expect(allowed).toContain(command);
    if (row.guard && error) {
      const rejection = error as InvalidTransitionError;
      expect(rejection).toBeInstanceOf(InvalidTransitionError);
      expect(rejection.code).toBe("INVALID_TRANSITION");
      expect(rejection.reason).toEqual(expect.any(String));
      expect(rejection.allowed).toEqual(allowed);
      return;
    }
    expect(error).toBeUndefined();
    expect(result).toMatchObject({ from: state, to: row.to, command });
    for (const effect of row.effects) expect(result?.effects).toContain(effect);
  });

  it("reaches every state from the initial state", () => {
    expect([...reachableStates(machine)].sort()).toEqual([...machine.states].sort());
  });

  it("has no dead end except the states marked terminal", () => {
    expect(deadEndStates(machine)).toEqual([]);
  });

  it("allows nothing from a terminal state", () => {
    for (const state of machine.terminal) {
      for (const { actor } of ACTORS) expect(machine.allowedCommands(state, actor)).toEqual([]);
    }
  });

  it("marks a command system-only exactly when no person may run it", () => {
    for (const command of machine.commands) {
      const rows = machine.transitions.filter((row) => row.command === command);
      expect(machine.isSystemOnly(command)).toBe(rows.every(isSystemOnlyRow));
    }
  });
});

describe("terminal states", () => {
  it("match the approved list", () => {
    const terminal = Object.fromEntries(machines.map(([key, m]) => [key, [...m.terminal].sort()]));
    expect(terminal).toEqual({
      versionProcessing: ["trashed"],
      versionReview: ["approved", "superseded"],
      reviewRequest: ["approved", "cancelled", "changes_requested", "expired", "superseded"],
      task: [],
      shareLink: ["expired", "revoked"],
      notification: ["archived"],
      payoutRequest: ["cancelled", "paid", "rejected"],
      workspaceBilling: [],
      invoice: ["paid"],
      paymentAttempt: ["succeeded"],
    });
  });
});

describe("read-only allowlist (§5.7)", () => {
  it("lets a person run only the allowlisted commands while the workspace is read_only", () => {
    const allowed = machines.flatMap(([key, machine]) =>
      machine.commands
        .filter((command) => !machine.isSystemOnly(command) && machine.isAllowedWhenReadOnly(command))
        .map((command) => `${key}.${command}`),
    );
    expect(allowed.sort()).toEqual(
      [
        "notification.archive",
        "notification.mark_read",
        "notification.mark_unread",
        "shareLink.revoke",
        // Money moves whatever the workspace's state: paying is how a locked one is restored.
        "invoice.mark_overdue",
        "invoice.pay",
        "invoice.void",
        "paymentAttempt.abandon",
        "paymentAttempt.succeed",
        "workspaceBilling.admin_lock",
        "workspaceBilling.lock",
        "workspaceBilling.mark_past_due",
        "workspaceBilling.record_payment",
        "workspaceBilling.suspend",
        "workspaceBilling.unsuspend",
      ].sort(),
    );
  });
});
