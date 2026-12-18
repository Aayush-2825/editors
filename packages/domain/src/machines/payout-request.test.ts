import { describe, expect, it } from "vitest";
import { SYSTEM_ACTOR, userActor } from "../actors.js";
import { InvalidTransitionError } from "../errors.js";
import { payoutRequestMachine, type PayoutRequestCommand } from "./payout-request.js";

const settle = [
  ["pending", "approve"],
  ["approved", "mark_paid"],
] as const;

describe("payout request: D13 settlement", () => {
  for (const [from, command] of settle) {
    describe(command, () => {
      it("another owner settles someone else's request", () => {
        const result = payoutRequestMachine.transition({
          from,
          command,
          actor: userActor("owner-a", ["owner"]),
          context: { requesterId: "editor-1", ownerUserIds: ["owner-a", "owner-b"] },
        });
        expect(result.effects).toEqual(["audit"]);
      });

      it("the sole owner may settle their own request, flagged self_settled", () => {
        const result = payoutRequestMachine.transition({
          from,
          command,
          actor: userActor("owner-a", ["owner", "requester"]),
          context: { requesterId: "owner-a", ownerUserIds: ["owner-a"] },
        });
        expect([...result.effects].sort()).toEqual(["audit", "self_settled"]);
      });

      it("an owner cannot settle their own request while another owner exists", () => {
        const attempt = () =>
          payoutRequestMachine.transition({
            from,
            command,
            actor: userActor("owner-a", ["owner", "requester"]),
            context: { requesterId: "owner-a", ownerUserIds: ["owner-a", "owner-b"] },
          });
        expect(attempt).toThrow(InvalidTransitionError);
        expect(attempt).toThrow(expect.objectContaining({ reason: "another_owner_must_settle" }));
      });

      it("the owner class alone is not enough: the user must be a current owner", () => {
        const attempt = () =>
          payoutRequestMachine.transition({
            from,
            command,
            actor: userActor("former-owner", ["owner"]),
            context: { requesterId: "editor-1", ownerUserIds: ["owner-a"] },
          });
        expect(attempt).toThrow(expect.objectContaining({ reason: "owner_required" }));
      });
    });
  }

  it("the system cannot settle", () => {
    expect(() =>
      payoutRequestMachine.transition({
        from: "pending",
        command: "approve",
        actor: SYSTEM_ACTOR,
        context: { requesterId: "editor-1", ownerUserIds: ["owner-a"] },
      }),
    ).toThrow(expect.objectContaining({ reason: "actor_not_allowed" }));
  });

  it("only the requester cancels, and only while pending", () => {
    const requester = userActor("editor-1", ["requester"]);
    const context = { requesterId: "editor-1", ownerUserIds: ["owner-a"] };
    expect(payoutRequestMachine.allowedCommands("pending", requester)).toEqual(["cancel"]);
    const commands: PayoutRequestCommand[] = ["cancel"];
    for (const command of commands) {
      expect(() =>
        payoutRequestMachine.transition({ from: "approved", command, actor: requester, context }),
      ).toThrow(InvalidTransitionError);
    }
  });
});
