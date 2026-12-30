import { actorMatches } from "../actors.js";
import { defineMachine, fail, pass, type Guard } from "../machine.js";

/** §4.4 workspace billing. `pilot` is not a state. */
export const WORKSPACE_BILLING_STATES = ["active", "past_due", "read_only", "suspended"] as const;
export type WorkspaceBillingState = (typeof WORKSPACE_BILLING_STATES)[number];

export const WORKSPACE_BILLING_COMMANDS = [
  "mark_past_due",
  "lock",
  "record_payment",
  "suspend",
  "unsuspend",
  "admin_lock",
] as const;
export type WorkspaceBillingCommand = (typeof WORKSPACE_BILLING_COMMANDS)[number];

/** `past_due` stays writable; `read_only` applies the §5.7 allowlist. */
export const WRITABLE_BILLING_STATES: readonly WorkspaceBillingState[] = ["active", "past_due"];

export function isBillingWritable(state: WorkspaceBillingState): boolean {
  return WRITABLE_BILLING_STATES.includes(state);
}

export interface WorkspaceBillingContext {
  /** Required by `admin_lock` (audited). */
  readonly reason?: string;
  /** The locked row's `status`, read by `admin_lock`. */
  readonly status?: WorkspaceBillingState;
  /** The locked row's `lock_source`, read by `record_payment` and `admin_lock`. */
  readonly lockSource?: "overdue" | "admin" | null;
}

type Ctx = WorkspaceBillingContext | undefined;

/** A payment lifts only an overdue lock; a platform admin's lock stays theirs to lift. */
const notAdminLocked: Guard<Ctx> = (context, actor) =>
  actorMatches(actor, ["system"]) && context?.lockSource === "admin" ? fail("admin_locked") : pass;

const reasonGiven: Guard<Ctx> = (context) =>
  context?.reason?.trim() ? pass : fail("reason_required");

/**
 * `admin_lock` says why, and there is nothing to take over from a lock that is the admin's already.
 * A `lock_source` on a workspace that is not locked says nothing.
 */
const canAdminLock: Guard<Ctx> = (context, actor) =>
  context?.status === "read_only" && context.lockSource === "admin" ? fail("admin_locked") : reasonGiven(context, actor);

/**
 * The system moves that lock a workspace whose invoice is past the grace
 * period: `active → past_due → read_only`, or `past_due → read_only`. Used by
 * the grace check and the worker so both apply the same audited steps.
 */
export function overdueLockPath(state: WorkspaceBillingState): WorkspaceBillingCommand[] {
  if (state === "active") return ["mark_past_due", "lock"];
  if (state === "past_due") return ["lock"];
  return [];
}

/**
 * Driven by the billing webhook (`system`) and the manual billing console
 * (F11, `platform_admin`). Suspension is platform-admin only.
 */
export const workspaceBillingMachine = defineMachine<WorkspaceBillingState, WorkspaceBillingCommand, Ctx>({
  name: "workspace.billing",
  states: WORKSPACE_BILLING_STATES,
  commands: WORKSPACE_BILLING_COMMANDS,
  initial: "active",
  terminal: [],
  transitions: [
    {
      from: "active",
      to: "past_due",
      command: "mark_past_due",
      actors: ["system", "platform_admin"],
      effects: ["audit"],
      allowedWhenReadOnly: true,
    },
    {
      from: "past_due",
      to: "read_only",
      command: "lock",
      actors: ["system", "platform_admin"],
      effects: ["audit"],
      allowedWhenReadOnly: true,
    },
    {
      from: ["past_due", "read_only"],
      to: "active",
      command: "record_payment",
      actors: ["system", "platform_admin"],
      guard: notAdminLocked,
      effects: ["audit"],
      allowedWhenReadOnly: true,
    },
    {
      from: ["active", "past_due", "read_only"],
      to: "suspended",
      command: "suspend",
      actors: ["platform_admin"],
      effects: ["audit"],
      allowedWhenReadOnly: true,
    },
    // Platform console: lock an active workspace directly, or take over an
    // overdue lock so that the next payment does not lift it, with a reason. The
    // grace check and webhook keep the stepped path (`overdueLockPath`).
    {
      from: ["active", "read_only"],
      to: "read_only",
      command: "admin_lock",
      actors: ["platform_admin"],
      guard: canAdminLock,
      effects: ["audit"],
      allowedWhenReadOnly: true,
    },
    {
      from: "suspended",
      to: "active",
      command: "unsuspend",
      actors: ["platform_admin"],
      effects: ["audit"],
      allowedWhenReadOnly: true,
    },
  ],
});
