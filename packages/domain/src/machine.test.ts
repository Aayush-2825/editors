import { describe, expect, it } from "vitest";
import { SYSTEM_ACTOR, userActor } from "./actors.js";
import {
  DomainError,
  InvalidTransitionError,
  StaleResourceError,
  SystemTransitionError,
} from "./errors.js";
import {
  deadEndStates,
  defineMachine,
  fail,
  pass,
  reachableStates,
  type MachineDefinition,
} from "./machine.js";

type S = "a" | "b" | "c";
type C = "go" | "back" | "auto";

const base: MachineDefinition<S, C, { ok?: boolean } | undefined> = {
  name: "test",
  states: ["a", "b", "c"],
  commands: ["go", "back", "auto"],
  initial: "a",
  terminal: ["c"],
  transitions: [
    { from: "a", to: "b", command: "go", actors: ["pm"], effects: ["audit"] },
    {
      from: "b",
      to: "a",
      command: "back",
      actors: ["pm", "owner"],
      guard: (context) =>
        context?.ok ? { ok: true, effects: ["self_settled"] } : fail("not_ok"),
    },
    { from: "b", to: "c", command: "auto", actors: ["system"], flow: "some_flow" },
  ],
};

const pm = userActor("u1", ["pm"]);
const editor = userActor("u2", ["assignee"]);

describe("defineMachine validation", () => {
  const broken = (patch: Partial<MachineDefinition<S, C, unknown>>) => () =>
    defineMachine({ ...(base as MachineDefinition<S, C, unknown>), ...patch });

  it("accepts the base table", () => {
    expect(broken({})).not.toThrow();
  });

  it.each([
    ["duplicate state", { states: ["a", "a", "b", "c"] as S[] }, /duplicate state/],
    ["duplicate command", { commands: ["go", "go", "back", "auto"] as C[] }, /duplicate command/],
    ["unknown initial", { initial: "x" as S }, /unknown initial/],
    ["unknown terminal", { terminal: ["x" as S] }, /unknown terminal/],
    [
      "unknown to",
      { transitions: [...base.transitions, { from: "a", to: "x" as S, command: "auto", actors: ["system"] }] },
      /unknown state "x"/,
    ],
    [
      "unknown from",
      { transitions: [...base.transitions, { from: "x" as S, to: "a", command: "auto", actors: ["system"] }] },
      /unknown state "x"/,
    ],
    [
      "unknown command",
      { transitions: [...base.transitions, { from: "a", to: "b", command: "fly" as C, actors: ["pm"] }] },
      /unknown command/,
    ],
    [
      "duplicate row",
      { transitions: [...base.transitions, { from: "a", to: "c", command: "go", actors: ["pm"] }] },
      /duplicate row/,
    ],
    [
      "terminal with an exit",
      { transitions: [...base.transitions, { from: "c", to: "a", command: "back", actors: ["pm", "owner"] }] },
      /terminal state "c"/,
    ],
    [
      "no actors",
      { transitions: [...base.transitions, { from: "a", to: "c", command: "auto", actors: [] }] },
      /has no actors/,
    ],
    [
      "unknown actor",
      {
        transitions: [
          ...base.transitions,
          { from: "a", to: "c", command: "auto", actors: ["janitor" as "system"] },
        ],
      },
      /unknown actor/,
    ],
    [
      "flow on a user command",
      { transitions: [{ ...base.transitions[0]!, flow: "x" }, ...base.transitions.slice(1)] },
      /has a flow but is not system-only/,
    ],
    ["command without rows", { transitions: base.transitions.slice(0, 2) }, /"auto" has no rows/],
    [
      "rows of one command disagree",
      {
        transitions: [
          ...base.transitions,
          { from: "a", to: "c", command: "auto", actors: ["system"], allowedWhenReadOnly: true, flow: "some_flow" },
        ],
      },
      /disagree/,
    ],
    [
      "empty from list",
      { transitions: [...base.transitions, { from: [], to: "c", command: "auto", actors: ["system"], flow: "some_flow" }] },
      /no from state/,
    ],
  ])("rejects %s", (_label, patch, message) => {
    expect(broken(patch as Partial<MachineDefinition<S, C, unknown>>)).toThrow(message);
  });
});

describe("transition", () => {
  const machine = defineMachine(base);

  it("returns the target and the row's effects", () => {
    expect(machine.transition({ from: "a", command: "go", actor: pm })).toEqual({
      from: "a",
      to: "b",
      command: "go",
      effects: ["audit"],
    });
  });

  it("adds effects a passing guard asks for", () => {
    expect(machine.transition({ from: "b", command: "back", actor: pm, context: { ok: true } }).effects).toEqual([
      "self_settled",
    ]);
  });

  it("a failing guard throws INVALID_TRANSITION with its reason and the allowed list", () => {
    try {
      machine.transition({ from: "b", command: "back", actor: pm, context: {} });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidTransitionError);
      expect(error).toMatchObject({ code: "INVALID_TRANSITION", reason: "not_ok", allowed: ["back"] });
    }
  });

  it("an unknown move lists what the actor may do instead", () => {
    expect(() => machine.transition({ from: "a", command: "back", actor: pm })).toThrow(
      expect.objectContaining({ code: "INVALID_TRANSITION", allowed: ["go"], reason: undefined }),
    );
  });

  it("a person asking for a system move gets SYSTEM_TRANSITION with the flow", () => {
    expect(() => machine.transition({ from: "b", command: "auto", actor: pm })).toThrow(
      expect.objectContaining({ code: "SYSTEM_TRANSITION", flow: "some_flow", allowed: ["back"] }),
    );
  });

  it("an actor outside the row is refused as INVALID_TRANSITION", () => {
    expect(() => machine.transition({ from: "a", command: "go", actor: editor })).toThrow(
      expect.objectContaining({ code: "INVALID_TRANSITION", reason: "actor_not_allowed", allowed: [] }),
    );
    expect(() => machine.transition({ from: "a", command: "go", actor: SYSTEM_ACTOR })).toThrow(
      expect.objectContaining({ code: "INVALID_TRANSITION", reason: "actor_not_allowed" }),
    );
  });

  it("a user with several classes matches any of them", () => {
    expect(machine.allowedCommands("b", userActor("u3", ["assignee", "owner"]))).toEqual(["back"]);
  });

  it("finds rows between two states and reports system-only and read-only commands", () => {
    expect(machine.transitionsBetween("a", "b").map((row) => row.command)).toEqual(["go"]);
    expect(machine.isSystemOnly("auto")).toBe(true);
    expect(machine.isSystemOnly("go")).toBe(false);
    expect(machine.isAllowedWhenReadOnly("go")).toBe(false);
  });

  it("the table is frozen", () => {
    expect(Object.isFrozen(machine.transitions)).toBe(true);
    expect(Object.isFrozen(machine.transitions[0])).toBe(true);
  });
});

describe("reachability helpers", () => {
  it("find unreachable states and dead ends", () => {
    const machine = defineMachine<S | "d", "go" | "stay", undefined>({
      name: "gaps",
      states: ["a", "b", "c", "d"],
      commands: ["go", "stay"],
      initial: "a",
      terminal: ["c"],
      transitions: [
        { from: "a", to: "b", command: "go", actors: ["pm"] },
        { from: "b", to: "b", command: "stay", actors: ["pm"] },
        { from: "d", to: "c", command: "go", actors: ["pm"] },
      ],
    });
    expect([...reachableStates(machine)].sort()).toEqual(["a", "b"]);
    expect(deadEndStates(machine)).toEqual(["b"]);
  });

  it("pass and fail build guard results", () => {
    expect(pass).toEqual({ ok: true });
    expect(fail("x")).toEqual({ ok: false, reason: "x" });
  });
});

describe("errors", () => {
  it("all map to HTTP 409 with a stable code", () => {
    const invalid = new InvalidTransitionError({ machine: "m", from: "a", command: "c", allowed: [] });
    const system = new SystemTransitionError({ machine: "m", from: "a", command: "c", allowed: [] });
    const stale = new StaleResourceError({
      resource: "task",
      id: "t1",
      expectedRowVersion: 3,
      current: { id: "t1", rowVersion: 4 },
    });
    for (const error of [invalid, system, stale]) {
      expect(error).toBeInstanceOf(DomainError);
      expect(error).toBeInstanceOf(Error);
      expect(error.httpStatus).toBe(409);
    }
    expect(invalid.code).toBe("INVALID_TRANSITION");
    expect(system).toBeInstanceOf(InvalidTransitionError);
    expect(system).toMatchObject({ code: "SYSTEM_TRANSITION", reason: "system_only", flow: undefined });
    expect(stale).toMatchObject({
      code: "STALE_RESOURCE",
      resource: "task",
      expectedRowVersion: 3,
      current: { rowVersion: 4 },
    });
  });
});

describe("transitionTo", () => {
  const machine = defineMachine(base);

  it("runs the row this actor may run, with its guard and effects", () => {
    expect(machine.transitionTo({ from: "a", to: "b", actor: pm })).toEqual({
      from: "a",
      to: "b",
      command: "go",
      effects: ["audit"],
    });
    expect(machine.transitionTo({ from: "b", to: "a", actor: pm, context: { ok: true } })).toMatchObject({
      command: "back",
      effects: ["self_settled"],
    });
  });

  it("reports a failed guard under the row's command", () => {
    const error = (() => {
      try {
        machine.transitionTo({ from: "b", to: "a", actor: pm, context: {} });
      } catch (caught) {
        return caught as InvalidTransitionError;
      }
    })();
    expect(error).toBeInstanceOf(InvalidTransitionError);
    expect(error).toMatchObject({ command: "back", reason: "not_ok" });
  });

  it("refuses a person a system-only target with SYSTEM_TRANSITION and the row's flow", () => {
    expect(() => machine.transitionTo({ from: "b", to: "c", actor: pm })).toThrow(SystemTransitionError);
    try {
      machine.transitionTo({ from: "b", to: "c", actor: pm });
    } catch (caught) {
      expect(caught).toMatchObject({
        code: "SYSTEM_TRANSITION",
        command: "auto",
        to: "c",
        flow: "some_flow",
        allowed: ["back"],
      });
    }
    expect(machine.transitionTo({ from: "b", to: "c", actor: SYSTEM_ACTOR }).command).toBe("auto");
  });

  it("refuses an actor outside the only row with actor_not_allowed and that row's command", () => {
    try {
      machine.transitionTo({ from: "a", to: "b", actor: editor });
      expect.unreachable();
    } catch (caught) {
      expect(caught).not.toBeInstanceOf(SystemTransitionError);
      expect(caught).toMatchObject({
        code: "INVALID_TRANSITION",
        command: "go",
        to: "b",
        reason: "actor_not_allowed",
        allowed: [],
      });
    }
  });

  it("refuses a target no row reaches with command \"move\" and the target", () => {
    for (const [from, to] of [
      ["a", "c"],
      ["a", "a"],
      ["c", "a"],
    ] as const) {
      try {
        machine.transitionTo({ from, to, actor: pm });
        expect.unreachable();
      } catch (caught) {
        expect(caught).toBeInstanceOf(InvalidTransitionError);
        expect(caught).not.toBeInstanceOf(SystemTransitionError);
        expect(caught).toMatchObject({
          code: "INVALID_TRANSITION",
          command: "move",
          from,
          to,
          allowed: machine.allowedCommands(from, pm),
          reason: undefined,
        });
      }
    }
  });
});
