/** Asking the team for a review, and changing or cancelling what was asked (B3-PLAN §7.3). */
import * as React from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { APPROVAL_RULE_LABEL } from "@repo/shared";
import { OpenRequestActions, RequestReview } from "@/components/review/request-review";
import { SendToClient } from "@/components/review/send-to-client";
import { ApiClientError, type OpenReviewRequest, type Perm } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  api: { listReviewerCandidates: vi.fn(), requestReview: vi.fn(), cancelReviewRequest: vi.fn(), amendReviewers: vi.fn() },
  push: vi.fn(),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks.api } };
});
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: mocks.push }) }));

const refresh = vi.fn();
const EDITOR: Perm = { actions: ["view", "request_review_internal"], rowVersion: 7 };
const MANAGER: Perm = { actions: ["view", "request_review_internal", "set_client_visible"], rowVersion: 7 };
const MAYA = { userId: "u1", name: "Maya", role: "project_manager", kind: "team" };
const OWEN = { userId: "u2", name: "Owen", role: "agency_owner", kind: "team" };
const refusal = (status: number, code: string) => new ApiClientError(status, code, "server words");

const button = (perm: Perm, reviewStatus = "draft", available = true) => (
  <RequestReview
    version={{ id: "v2", versionNumber: 2, reviewStatus: reviewStatus as "draft", _perm: perm }}
    available={available}
    refresh={refresh}
  />
);
const press = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};
const tick = (name: string) => fireEvent.click(screen.getByRole("checkbox", { name: new RegExp(name) }));
const send = async () => {
  await act(async () => {
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
  });
};
const open = async (perm: Perm = EDITOR) => {
  const view = renderWithTooltips(button(perm));
  await press("Request review");
  await screen.findByRole("checkbox", { name: /Maya/ });
  return view;
};

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.api.listReviewerCandidates.mockResolvedValue({ candidates: [MAYA, OWEN] });
  mocks.api.requestReview.mockResolvedValue({});
  mocks.api.cancelReviewRequest.mockResolvedValue({});
  mocks.api.amendReviewers.mockResolvedValue({});
  refresh.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("the button", () => {
  it.each([
    ["to someone who may never ask", { actions: ["view"] }, "draft", true],
    ["where the state alone refuses it", { actions: ["view"], denied: { request_review_internal: "state" } }, "approved", true],
    ["while a review is open or the file is not ready", EDITOR, "draft", false],
  ] as const)("is not shown %s", (_, perm, status, available) => {
    renderWithTooltips(button(perm as unknown as Perm, status, available));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says that changes need a new version", async () => {
    renderWithTooltips(button({ actions: ["view"], denied: { request_review_internal: "state" } }, "changes_requested"));
    fireEvent.focus(screen.getByRole("button", { name: "Request review" }));
    expect((await screen.findAllByText("Upload a new version to ask for another review.")).length).toBeGreaterThan(0);
  });

  it("is locked, with the reason, in a read-only workspace", async () => {
    renderWithTooltips(button({ actions: ["view"], denied: { request_review_internal: "read_only" } }));
    await press("Request review");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("the primary action", () => {
  const look = (perm: Perm) => {
    renderWithTooltips(
      <>
        {button(perm)}
        <SendToClient version={{ id: "v2", versionNumber: 2, _perm: perm }} available canInvite refresh={refresh} />
      </>,
    );
    return screen.getAllByRole("button").map((element) => [element.textContent, element.classList.contains("bg-accent-bg") ? "primary" : "secondary"]);
  };

  it("is Send to client where the team's review may be skipped, and never both", () => {
    const both: Perm = { actions: ["view", "request_review_internal", "request_review_client", "set_client_visible"], rowVersion: 7 };
    expect(look(both)).toEqual([["Request review", "secondary"], ["Send to client", "primary"]]);
  });

  it("is Request review where the client cannot be asked yet", () => {
    expect(look({ ...MANAGER, denied: { request_review_client: "state" } })).toEqual([["Request review", "primary"]]);
  });
});

describe("asking", () => {
  it("offers the team, each with a role, and sends whom an editor chose and nothing about the rule", async () => {
    await open();
    expect(mocks.api.listReviewerCandidates).toHaveBeenCalledWith("v2", "internal");
    expect(screen.getByText("Project manager · Team")).toBeDefined();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "This approval is final" })).toBeNull();
    tick("Maya");
    await send();
    expect(mocks.api.requestReview).toHaveBeenCalledExactlyOnceWith(
      "v2",
      { stage: "internal", reviewers: [{ userId: "u1" }], expectedRowVersion: 7 },
      expect.any(String),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(refresh).toHaveBeenCalled();
  });

  it("gives a manager the rule, in the shared words, and the final word, not ticked", async () => {
    await open(MANAGER);
    expect(screen.getByRole("radio", { name: APPROVAL_RULE_LABEL.any }).getAttribute("aria-checked")).toBe("true");
    const final = screen.getByRole("checkbox", { name: "This approval is final" });
    expect(final.getAttribute("aria-checked")).toBe("false");
    tick("Maya");
    tick("Owen");
    fireEvent.click(screen.getByRole("radio", { name: APPROVAL_RULE_LABEL.all }));
    fireEvent.click(final);
    fireEvent.change(screen.getByLabelText("Due date (optional)"), { target: { value: "2999-01-04" } });
    fireEvent.change(screen.getByLabelText("Message (optional)"), { target: { value: " Look at the end " } });
    await send();
    expect(mocks.api.requestReview.mock.calls[0]![1]).toEqual({
      stage: "internal",
      reviewers: [{ userId: "u1" }, { userId: "u2" }],
      rule: "all",
      isFinal: true,
      dueAt: "2999-01-04T23:59:59.000Z",
      message: "Look at the end",
      expectedRowVersion: 7,
    });
  });

  it("needs somebody, and no day that has passed", async () => {
    await open();
    await send();
    expect(screen.getByRole("group", { name: "Reviewers" }).getAttribute("aria-describedby")).toBe(screen.getByText("Choose at least one reviewer.").id);
    tick("Maya");
    expect(screen.queryByText("Choose at least one reviewer.")).toBeNull();
    fireEvent.change(screen.getByLabelText("Due date (optional)"), { target: { value: "2020-01-01" } });
    expect(screen.getByText("Choose today or a later day.")).toBeDefined();
    await send();
    expect(mocks.api.requestReview).not.toHaveBeenCalled();
  });

  it("narrows the list by name and keeps who is ticked", async () => {
    await open();
    tick("Maya");
    const search = screen.getByRole("searchbox", { name: "Search people" });
    fireEvent.change(search, { target: { value: "ow" } });
    expect(screen.queryByRole("checkbox", { name: /Maya/ })).toBeNull();
    fireEvent.change(search, { target: { value: "zz" } });
    expect(screen.getByText("Nobody by that name.")).toBeDefined();
    fireEvent.change(search, { target: { value: "" } });
    expect(screen.getByRole("checkbox", { name: /Maya/ }).getAttribute("aria-checked")).toBe("true");
  });

  it("says when nobody can be asked", async () => {
    mocks.api.listReviewerCandidates.mockResolvedValue({ candidates: [] });
    renderWithTooltips(button(EDITOR));
    await press("Request review");
    expect(await screen.findByText(/^Nobody can review this yet\./)).toBeDefined();
  });

  it("lets one try again when the people did not load", async () => {
    mocks.api.listReviewerCandidates.mockRejectedValueOnce(refusal(500, "INTERNAL"));
    renderWithTooltips(button(EDITOR));
    await press("Request review");
    expect((await screen.findByRole("alert")).textContent).toContain("The people could not be loaded.");
    await press("Try again");
    expect(await screen.findByRole("checkbox", { name: /Maya/ })).toBeDefined();
  });

  it("keeps the dialog and its words when somebody else asked first, though the button has gone", async () => {
    mocks.api.requestReview.mockRejectedValue(refusal(409, "INVALID_TRANSITION"));
    const view = await open();
    tick("Maya");
    fireEvent.change(screen.getByLabelText("Message (optional)"), { target: { value: "Look" } });
    await send();
    expect(refresh).toHaveBeenCalled();
    view.rerender(button({ actions: ["view"], denied: { request_review_internal: "state" } }, "in_review", false));
    expect(screen.getByRole("alert").textContent).toBe("Not available in its current state.");
    expect(screen.getByLabelText<HTMLTextAreaElement>("Message (optional)").value).toBe("Look");
  });

  it("sends the same key again after a lost answer, and a new one for other words", async () => {
    mocks.api.requestReview.mockRejectedValue(new TypeError("Failed to fetch"));
    await open();
    tick("Maya");
    await send();
    await send();
    fireEvent.change(screen.getByLabelText("Message (optional)"), { target: { value: "Look" } });
    await send();
    const keys = mocks.api.requestReview.mock.calls.map((call) => call[2]);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });
});

describe("an open request", () => {
  const seat = (id: string, userId: string, name: string, state = "pending") => ({
    id, kind: "user", userId, guestEmail: null, name, role: "project_manager", state,
  });
  const request = (extra = {}) =>
    ({
      id: "r1", versionId: "v2", stage: "internal", rule: "all", isFinal: false, status: "open", message: null, dueAt: null,
      requestedBy: { id: "u9", name: "Priya" }, rowVersion: 3,
      reviewers: [seat("s1", "u1", "Maya"), seat("s3", "u3", "Tom", "approved")],
      _perm: { actions: ["cancel_request", "amend_reviewers"] },
      ...extra,
    }) as unknown as OpenReviewRequest;
  const mount = (value = request()) => renderWithTooltips(<OpenRequestActions request={value} refresh={refresh} />);

  it("offers nothing to someone who may not change it", () => {
    mount(request({ _perm: { actions: ["view"] } }));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("is cancelled with two presses", async () => {
    mount();
    await press("Cancel request");
    expect(mocks.api.cancelReviewRequest).not.toHaveBeenCalled();
    await press("Confirm cancel");
    expect(mocks.api.cancelReviewRequest).toHaveBeenCalledExactlyOnceWith("r1", { expectedRowVersion: 3 });
    expect(refresh).toHaveBeenCalled();
  });

  it("changes only the seats that were touched, and never one that has decided", async () => {
    mount();
    await press("Edit reviewers");
    const dialog = within(await screen.findByRole("dialog"));
    await dialog.findByRole("checkbox", { name: /Owen/ });
    // Maya has a seat, so she is there once.
    expect(dialog.getAllByRole("checkbox")).toHaveLength(3);
    expect(dialog.getByRole<HTMLButtonElement>("checkbox", { name: /Tom/ }).disabled).toBe(true);
    await send();
    expect(mocks.api.amendReviewers).not.toHaveBeenCalled();
    tick("Maya");
    tick("Owen");
    await send();
    expect(mocks.api.amendReviewers).toHaveBeenCalledExactlyOnceWith("r1", {
      add: [{ userId: "u2" }],
      remove: ["s1"],
      expectedRowVersion: 3,
    });
  });

  it("does not leave a review without a reviewer", async () => {
    mount(request({ reviewers: [seat("s1", "u1", "Maya")] }));
    await press("Edit reviewers");
    await screen.findByRole("checkbox", { name: /Owen/ });
    tick("Maya");
    await send();
    expect(screen.getByRole("alert").textContent).toBe("Keep at least one reviewer, or cancel the request.");
    expect(mocks.api.amendReviewers).not.toHaveBeenCalled();
  });

  it("tags the client's people in a client review", async () => {
    mocks.api.listReviewerCandidates.mockResolvedValue({
      candidates: [{ userId: "c1", name: "Nadia", role: "client_reviewer", kind: "client" }],
    });
    mount(request({ stage: "client", reviewers: [{ ...seat("s4", "", "dan@x.test"), kind: "guest", userId: null, guestEmail: "dan@x.test" }] }));
    await press("Edit reviewers");
    expect((await screen.findByRole("checkbox", { name: /Nadia/ })).closest("li")!.textContent).toBe("NadiaClient");
    expect(screen.getByRole("checkbox", { name: /dan@x.test/ }).closest("li")!.textContent).toBe("dan@x.testGuest");
    expect(mocks.api.listReviewerCandidates).toHaveBeenCalledWith("v2", "client");
  });
});
