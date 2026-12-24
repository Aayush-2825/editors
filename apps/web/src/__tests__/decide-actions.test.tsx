/** Deciding on a review: who is offered it, how it is confirmed, and what a refusal does (B3-PLAN §7.2). */
import * as React from "react";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DecideActions } from "@/components/review/decide-actions";
import { ApiClientError, type Perm } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const push = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push }) }));

const send = vi.fn();
const refresh = vi.fn();
const SEATED: Perm = { actions: ["view", "approve", "request_changes"] };

const mount = (perm: Perm = SEATED, expectedRowVersion?: number) =>
  renderWithTooltips(
    <DecideActions versionNumber={2} perm={perm} expectedRowVersion={expectedRowVersion} send={send} refresh={refresh} />,
  );
const press = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};
const askForChanges = async (reason?: string) => {
  if (!screen.queryByRole("dialog")) await press("Request changes");
  if (reason !== undefined) fireEvent.change(screen.getByLabelText("What should change?"), { target: { value: reason } });
  await act(async () => {
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
  });
};
const refusal = (status: number, code: string) => new ApiClientError(status, code, "server words");

beforeEach(() => {
  vi.resetAllMocks();
  send.mockResolvedValue({});
  refresh.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("who may decide", () => {
  it("is what the server says: nothing for an editor, or anyone without a seat", () => {
    mount({ actions: ["view", "comment", "request_review_internal"] });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each([
    ["state", "You have already decided on this review."],
    ["read_only", "This workspace is read-only. Contact your workspace owner."],
  ])("shows both disabled for %s, and says why", async (reason, copy) => {
    mount({ actions: ["view"], denied: { approve: reason, request_changes: reason } });
    for (const name of ["Approve v2", "Request changes"]) {
      const button = screen.getByRole("button", { name });
      expect(button.getAttribute("aria-disabled")).toBe("true");
      await press(name);
    }
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.focus(screen.getByRole("button", { name: "Approve v2" }));
    expect((await screen.findAllByText(copy)).length).toBeGreaterThan(0);
  });
});

describe("approving", () => {
  it("takes two presses, then reads the version again", async () => {
    mount();
    await press("Approve v2");
    expect(send).not.toHaveBeenCalled();
    await press("Confirm approval");
    expect(send).toHaveBeenCalledExactlyOnceWith({ decision: "approve" }, expect.any(String));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith({ message: "Your approval is recorded.", tone: "success" });
  });

  it("sends the row version for staff only", async () => {
    mount(SEATED, 4);
    await press("Approve v2");
    await press("Confirm approval");
    expect(send.mock.calls[0]![0]).toEqual({ decision: "approve", expectedRowVersion: 4 });
  });

  it.each(["REQUEST_CLOSED", "ALREADY_DECIDED", "STALE_RESOURCE"])("reads again and says so on %s", async (code) => {
    send.mockRejectedValue(refusal(409, code));
    mount();
    await press("Approve v2");
    await press("Confirm approval");
    expect(refresh).toHaveBeenCalledTimes(1);
    const [{ message, tone }] = push.mock.calls[0]!;
    expect(tone).toBe("urgent");
    expect(message).not.toBe("server words");
    expect(message).toMatch(/latest|already decided/);
  });

  it("does not call an approval failed because the page could not be read again", async () => {
    refresh.mockRejectedValue(new TypeError("Failed to fetch"));
    mount();
    await press("Approve v2");
    await press("Confirm approval");
    expect(push).toHaveBeenCalledExactlyOnceWith({ message: "Your approval is recorded.", tone: "success" });
  });

  it("uses the same key again after a lost answer, and a new one after an answer", async () => {
    send.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockRejectedValueOnce(refusal(503, "UNAVAILABLE"));
    mount();
    for (let i = 0; i < 4; i++) {
      await press("Approve v2");
      await press("Confirm approval");
    }
    const keys = send.mock.calls.map(([, key]) => key);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toBe(keys[0]);
    expect(keys[3]).not.toBe(keys[0]);
  });
});

describe("asking for changes", () => {
  it("sends the reason, and closes", async () => {
    mount();
    await askForChanges("  Trim the intro ");
    expect(send).toHaveBeenCalledExactlyOnceWith({ decision: "request_changes", reason: "Trim the intro" }, expect.any(String));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(refresh).toHaveBeenCalled();
  });

  it("asks for a reason only when the server does, in the dialog, with a new key for the new words", async () => {
    send.mockRejectedValueOnce(refusal(422, "REASON_REQUIRED"));
    mount();
    await askForChanges();
    expect(send.mock.calls[0]![0]).toEqual({ decision: "request_changes" });
    expect(screen.getByRole("alert").textContent).toBe("Say why, or leave a note on this version, before requesting changes.");
    expect(refresh).not.toHaveBeenCalled();
    await askForChanges("The logo is old");
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]![1]).not.toBe(send.mock.calls[0]![1]);
  });

  it("keeps the words when someone else was faster", async () => {
    send.mockRejectedValueOnce(refusal(409, "STALE_RESOURCE"));
    mount();
    await askForChanges("Trim the intro");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await press("Request changes");
    expect(screen.getByLabelText<HTMLTextAreaElement>("What should change?").value).toBe("Trim the intro");
  });

  it("never shows the server's words", async () => {
    send.mockRejectedValue(refusal(500, "INTERNAL"));
    mount();
    await askForChanges("x");
    expect(screen.getByRole("alert").textContent).toBe("Could not request changes. Try again.");
  });
});
