import { describe, expect, it } from "vitest";
import { invitationErrorMessage } from "@/lib/auth-errors";

describe("invitationErrorMessage", () => {
  it("has fixed copy for the two codes A9.1 adds, whatever the server's message says", () => {
    expect(invitationErrorMessage({ status: 409, code: "INVITATION_NOT_PENDING" }, "x")).toBe(
      "This invitation was withdrawn or already used. Ask your studio to send a new one.",
    );
    expect(invitationErrorMessage({ status: 409, code: "ALREADY_WORKSPACE_MEMBER" }, "x")).toBe(
      "This account is already a member of this workspace.",
    );
  });

  it("has fixed copy for a send that lost a race twice", () => {
    expect(invitationErrorMessage({ status: 409, code: "INVITATION_SEND_CONFLICT" }, "x")).toBe(
      "Another invitation to this address was sent at the same time. Refresh and check the pending list.",
    );
  });

  it("falls back for any other code", () => {
    expect(invitationErrorMessage({ status: 500, code: "INTERNAL_SERVER_ERROR" }, "Could not accept invitation.")).toBe(
      "Could not accept invitation.",
    );
    expect(invitationErrorMessage(null, "Could not accept invitation.")).toBe("Could not accept invitation.");
  });
});
