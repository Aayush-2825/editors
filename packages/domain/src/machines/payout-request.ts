import { defineMachine, fail, pass, type Guard } from "../machine.js";

/** §4.4 */
export const PAYOUT_REQUEST_STATES = ["pending", "approved", "paid", "rejected", "cancelled"] as const;
export type PayoutRequestState = (typeof PAYOUT_REQUEST_STATES)[number];

export const PAYOUT_REQUEST_COMMANDS = ["approve", "mark_paid", "reject", "cancel"] as const;
export type PayoutRequestCommand = (typeof PAYOUT_REQUEST_COMMANDS)[number];

export interface PayoutContext {
  readonly requesterId: string;
  /** User ids of every current owner of the workspace. */
  readonly ownerUserIds: readonly string[];
}

/**
 * D13: an owner settles someone else's request. An owner settling their own
 * request may do so only as the sole owner, and the row is flagged
 * `self_settled` (and audited).
 */
export const d13SettlementGuard: Guard<PayoutContext> = (context, actor) => {
  if (actor.kind !== "user" || !context.ownerUserIds.includes(actor.userId)) {
    return fail("owner_required");
  }
  if (actor.userId !== context.requesterId) return pass;
  const otherOwners = context.ownerUserIds.filter((id) => id !== actor.userId);
  if (otherOwners.length > 0) return fail("another_owner_must_settle");
  return { ok: true, effects: ["self_settled"] };
};

export const payoutRequestMachine = defineMachine<PayoutRequestState, PayoutRequestCommand, PayoutContext>({
  name: "payout_request",
  states: PAYOUT_REQUEST_STATES,
  commands: PAYOUT_REQUEST_COMMANDS,
  initial: "pending",
  terminal: ["paid", "rejected", "cancelled"],
  transitions: [
    {
      from: "pending",
      to: "approved",
      command: "approve",
      actors: ["owner"],
      guard: d13SettlementGuard,
      effects: ["audit"],
    },
    {
      from: "approved",
      to: "paid",
      command: "mark_paid",
      actors: ["owner"],
      guard: d13SettlementGuard,
      effects: ["audit"],
    },
    { from: "pending", to: "rejected", command: "reject", actors: ["owner"], effects: ["audit"] },
    { from: "pending", to: "cancelled", command: "cancel", actors: ["requester"], effects: ["audit"] },
  ],
});
