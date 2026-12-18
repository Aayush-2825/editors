import { ACTOR_CLASSES, actorMatches, type Actor, type ActorClass } from "./actors.js";
import { InvalidTransitionError, SystemTransitionError } from "./errors.js";

/**
 * Side effects a transition asks its caller to perform in the same
 * transaction (audit, recompute) or to record on the row (self_settled).
 * The domain never performs them.
 */
export const EFFECTS = ["audit", "recompute_task", "self_settled"] as const;
export type Effect = (typeof EFFECTS)[number];

export type GuardResult =
  | { readonly ok: true; readonly effects?: readonly Effect[] }
  | { readonly ok: false; readonly reason: string };

/**
 * Method syntax keeps the parameter bivariant, so any machine is assignable
 * to `AnyMachine` for code that walks every table (tests, `allowedActions`).
 */
export type Guard<Ctx> = {
  check(context: Ctx, actor: Actor): GuardResult;
}["check"];

export const pass: GuardResult = Object.freeze({ ok: true });
export const fail = (reason: string): GuardResult => ({ ok: false, reason });

/** One row of a transition table: `{ from, to, command, actors, guard, effects }` (§4). */
export interface TransitionDefinition<S extends string, C extends string, Ctx> {
  readonly from: S | readonly S[];
  readonly to: S;
  readonly command: C;
  readonly actors: readonly ActorClass[];
  readonly guard?: Guard<Ctx>;
  readonly effects?: readonly Effect[];
  /** For a system-only command: the user flow that leads there (F9). */
  readonly flow?: string;
  /** A person may run it while the workspace is `read_only` (§5.7 allowlist). */
  readonly allowedWhenReadOnly?: boolean;
}

/** A table row with a single `from`. */
export interface Transition<S extends string, C extends string, Ctx> {
  readonly from: S;
  readonly to: S;
  readonly command: C;
  readonly actors: readonly ActorClass[];
  readonly guard: Guard<Ctx> | undefined;
  readonly effects: readonly Effect[];
  readonly flow: string | undefined;
  readonly allowedWhenReadOnly: boolean;
}

export interface MachineDefinition<S extends string, C extends string, Ctx> {
  readonly name: string;
  readonly states: readonly S[];
  readonly commands: readonly C[];
  readonly initial: S;
  /** States with no way out. Every other state must have one. */
  readonly terminal: readonly S[];
  readonly transitions: readonly TransitionDefinition<S, C, Ctx>[];
}

export type TransitionInput<S extends string, C extends string, Ctx> = {
  readonly from: S;
  readonly command: C;
  readonly actor: Actor;
} & (undefined extends Ctx ? { readonly context?: Ctx } : { readonly context: Ctx });

/** A request that names the target state rather than the command (Kanban drop, status select). */
export type TransitionToInput<S extends string, Ctx> = {
  readonly from: S;
  readonly to: S;
  readonly actor: Actor;
} & (undefined extends Ctx ? { readonly context?: Ctx } : { readonly context: Ctx });

export interface TransitionResult<S extends string, C extends string> {
  readonly from: S;
  readonly to: S;
  readonly command: C;
  readonly effects: readonly Effect[];
}

export interface Machine<S extends string, C extends string, Ctx> {
  readonly name: string;
  readonly states: readonly S[];
  readonly commands: readonly C[];
  readonly initial: S;
  readonly terminal: readonly S[];
  readonly transitions: readonly Transition<S, C, Ctx>[];
  /** Applies one command, or throws `InvalidTransitionError` / `SystemTransitionError`. */
  transition(input: TransitionInput<S, C, Ctx>): TransitionResult<S, C>;
  /**
   * Applies the row that moves `from` to `to`:
   * - a row this actor may run → `transition()` with that row's command;
   * - only system rows, asked by a person → `SystemTransitionError` (with the row's `flow`);
   * - no row → `InvalidTransitionError` with `command: "move"` and `to`.
   */
  transitionTo(input: TransitionToInput<S, Ctx>): TransitionResult<S, C>;
  /** Commands this actor may run from `state`, sorted. Guards are not evaluated. */
  allowedCommands(state: S, actor: Actor): C[];
  /** Rows that move `from` to `to` (Kanban maps a column drop to a command this way). */
  transitionsBetween(from: S, to: S): Transition<S, C, Ctx>[];
  /** Every row of `command` names only the `system` actor. */
  isSystemOnly(command: C): boolean;
  isAllowedWhenReadOnly(command: C): boolean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any table, whatever its context type
export type AnyMachine = Machine<string, string, any>;

/** States reachable from `initial` by following the table. */
export function reachableStates<S extends string>(
  machine: Pick<Machine<S, string, unknown>, "initial" | "transitions">,
): Set<S> {
  const seen = new Set<S>([machine.initial]);
  const queue: S[] = [machine.initial];
  for (let state = queue.shift(); state !== undefined; state = queue.shift()) {
    for (const row of machine.transitions) {
      if (row.from === state && !seen.has(row.to)) {
        seen.add(row.to);
        queue.push(row.to);
      }
    }
  }
  return seen;
}

/** Non-terminal states whose only rows (if any) lead back to themselves. */
export function deadEndStates<S extends string>(
  machine: Pick<Machine<S, string, unknown>, "states" | "terminal" | "transitions">,
): S[] {
  return machine.states.filter(
    (state) =>
      !machine.terminal.includes(state) &&
      !machine.transitions.some((row) => row.from === state && row.to !== state),
  );
}

function invalidDefinition(name: string, message: string): Error {
  return new Error(`defineMachine(${name}): ${message}`);
}

function sameMembers(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value) => b.includes(value));
}

export function defineMachine<S extends string, C extends string, Ctx = undefined>(
  definition: MachineDefinition<S, C, Ctx>,
): Machine<S, C, Ctx> {
  const { name, states, commands, initial, terminal } = definition;
  const unique = (values: readonly string[]) => new Set(values).size === values.length;

  if (!unique(states)) throw invalidDefinition(name, "duplicate state");
  if (!unique(commands)) throw invalidDefinition(name, "duplicate command");
  if (!states.includes(initial)) throw invalidDefinition(name, `unknown initial "${initial}"`);
  for (const state of terminal) {
    if (!states.includes(state)) throw invalidDefinition(name, `unknown terminal "${state}"`);
  }

  const rows: Transition<S, C, Ctx>[] = [];
  for (const row of definition.transitions) {
    const froms: readonly S[] = typeof row.from === "string" ? [row.from as S] : (row.from as readonly S[]);
    if (froms.length === 0) throw invalidDefinition(name, `"${row.command}" has no from state`);
    if (!commands.includes(row.command)) {
      throw invalidDefinition(name, `unknown command "${row.command}"`);
    }
    if (!states.includes(row.to)) throw invalidDefinition(name, `unknown state "${row.to}"`);
    if (row.actors.length === 0) throw invalidDefinition(name, `"${row.command}" has no actors`);
    for (const actorClass of row.actors) {
      if (!ACTOR_CLASSES.includes(actorClass)) {
        throw invalidDefinition(name, `unknown actor "${actorClass}"`);
      }
    }
    if (row.flow !== undefined && !sameMembers(row.actors, ["system"])) {
      throw invalidDefinition(name, `"${row.command}" has a flow but is not system-only`);
    }
    for (const from of froms) {
      if (!states.includes(from)) throw invalidDefinition(name, `unknown state "${from}"`);
      if (terminal.includes(from)) {
        throw invalidDefinition(name, `terminal state "${from}" has transition "${row.command}"`);
      }
      if (rows.some((existing) => existing.from === from && existing.command === row.command)) {
        throw invalidDefinition(name, `duplicate row "${from}" + "${row.command}"`);
      }
      rows.push(
        Object.freeze({
          from,
          to: row.to,
          command: row.command,
          actors: Object.freeze([...row.actors]),
          guard: row.guard,
          effects: Object.freeze([...(row.effects ?? [])]),
          flow: row.flow,
          allowedWhenReadOnly: row.allowedWhenReadOnly ?? false,
        }),
      );
    }
  }

  for (const command of commands) {
    const [first, ...rest] = rows.filter((row) => row.command === command);
    if (!first) throw invalidDefinition(name, `command "${command}" has no rows`);
    for (const row of rest) {
      if (
        row.allowedWhenReadOnly !== first.allowedWhenReadOnly ||
        row.flow !== first.flow ||
        !sameMembers(row.actors, first.actors)
      ) {
        throw invalidDefinition(name, `rows of "${command}" disagree on actors, flow or read-only`);
      }
    }
  }

  const allowedCommands = (state: S, actor: Actor): C[] =>
    [
      ...new Set(
        rows
          .filter((row) => row.from === state && actorMatches(actor, row.actors))
          .map((row) => row.command),
      ),
    ].sort();

  const rowsOf = (command: C) => rows.filter((row) => row.command === command);

  const machine: Machine<S, C, Ctx> = {
    name,
    states: Object.freeze([...states]),
    commands: Object.freeze([...commands]),
    initial,
    terminal: Object.freeze([...terminal]),
    transitions: Object.freeze(rows),

    transition(input) {
      const { from, command, actor } = input;
      const context = (input as { context?: Ctx }).context as Ctx;
      const details = { machine: name, from, command, allowed: allowedCommands(from, actor) };
      const row = rows.find((candidate) => candidate.from === from && candidate.command === command);

      if (!row) throw new InvalidTransitionError(details);
      if (!actorMatches(actor, row.actors)) {
        if (actor.kind === "user" && sameMembers(row.actors, ["system"])) {
          throw new SystemTransitionError({ ...details, flow: row.flow });
        }
        throw new InvalidTransitionError({ ...details, reason: "actor_not_allowed" });
      }

      let effects = row.effects;
      if (row.guard) {
        const verdict = row.guard(context, actor);
        if (!verdict.ok) throw new InvalidTransitionError({ ...details, reason: verdict.reason });
        if (verdict.effects?.length) effects = [...new Set([...effects, ...verdict.effects])];
      }
      return { from, to: row.to, command, effects };
    },

    transitionTo(input) {
      const { from, to, actor } = input;
      const context = (input as { context?: Ctx }).context;
      const candidates = rows.filter((row) => row.from === from && row.to === to);
      const details = { machine: name, from, to, allowed: allowedCommands(from, actor) };

      if (candidates.length === 0) throw new InvalidTransitionError({ ...details, command: "move" });

      const runnable = candidates.find((row) => actorMatches(actor, row.actors));
      if (runnable) {
        return machine.transition({ from, command: runnable.command, actor, context } as TransitionInput<
          S,
          C,
          Ctx
        >);
      }

      const [first] = candidates as [Transition<S, C, Ctx>, ...Transition<S, C, Ctx>[]];
      const command = candidates.length === 1 ? first.command : "move";
      if (actor.kind === "user" && candidates.every((row) => sameMembers(row.actors, ["system"]))) {
        throw new SystemTransitionError({ ...details, command: first.command, flow: first.flow });
      }
      throw new InvalidTransitionError({ ...details, command, reason: "actor_not_allowed" });
    },

    allowedCommands,

    transitionsBetween(from, to) {
      return rows.filter((row) => row.from === from && row.to === to);
    },

    isSystemOnly(command) {
      const ofCommand = rowsOf(command);
      return ofCommand.length > 0 && ofCommand.every((row) => sameMembers(row.actors, ["system"]));
    },

    isAllowedWhenReadOnly(command) {
      return rowsOf(command).some((row) => row.allowedWhenReadOnly);
    },
  };
  return Object.freeze(machine);
}
