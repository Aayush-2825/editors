import { defineMachine } from "../machine.js";

/** §4.4 workspace billing. `pilot` is not a state. */
export const WORKSPACE_BILLING_STATES = ["active", "past_due", "read_only", "suspended"] as const;
export type WorkspaceBillingState = (typeof WORKSPACE_BILLING_STATES)[number];

export const WORKSPACE_BILLING_COMMANDS = [
  "mark_past_due",
  "lock",
  "record_payment",
  "suspend",
  "unsuspend",
] as const;
export type WorkspaceBillingCommand = (typeof WORKSPACE_BILLING_COMMANDS)[number];

/** `past_due` stays writable; `read_only` applies the §5.7 allowlist. */
export const WRITABLE_BILLING_STATES: readonly WorkspaceBillingState[] = ["active", "past_due"];

export function isBillingWritable(state: WorkspaceBillingState): boolean {
  return WRITABLE_BILLING_STATES.includes(state);
}

/**
 * Driven by the billing webhook (`system`) and the manual billing console
 * (F11, `platform_admin`). Suspension is platform-admin only.
 */
export const workspaceBillingMachine = defineMachine<WorkspaceBillingState, WorkspaceBillingCommand>({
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
