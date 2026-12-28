/** The page of a share link (B6-PLAN §5.2, §7): watch, say who you are, enter the code, decide. */
import * as React from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GuestFrame } from "@/components/guest/guest-frame";
import { GuestReview } from "@/components/guest/guest-review";
import { ApiClientError, type ShareViewResponse } from "@/lib/api-client";
import { STATE_POLL_MS } from "@/lib/state-poll";
import { unnamed } from "./names";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  api: {
    getShareView: vi.fn(),
    createGuestSession: vi.fn(),
    sendGuestCode: vi.fn(),
    confirmGuestCode: vi.fn(),
    decideAsGuest: vi.fn(),
    postShareComment: vi.fn(),
  },
  push: vi.fn(),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks.api } };
});
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: mocks.push }) }));
vi.mock("hls.js", () => ({ default: { isSupported: () => false } }));

const { api } = mocks;
const refusal = (status: number, code: string, after?: number) => new ApiClientError(status, code, "server words", undefined, after);

const REQUEST = { id: "r1", versionId: "v3", stage: "client", status: "open", message: "Is the end right?", dueAt: null, requestedBy: { name: "Maya", role: "owner" } };
const version = (extra = {}) => ({
  id: "v3", deliverableId: "d1", versionNumber: 3, processingStatus: "ready", reviewStatus: "awaiting_review",
  durationFrames: 240, fpsNum: 24, fpsDen: 1, width: 1920, height: 1080, createdAt: "2026-12-01T00:00:00Z",
  posterUrl: null, openRequest: REQUEST, _perm: { actions: ["view"] }, ...extra,
});
const deliverable = (id: string, name: string, versionId: string) => ({
  id, projectId: "p1", name, folderName: null, status: "awaiting_review", deliveredAt: null, versionCount: 1,
  currentVersion: { id: versionId, versionNumber: 3, reviewStatus: "awaiting_review" }, _perm: { actions: ["view"] },
});
const share = (extra = {}) =>
  ({
    workspaceName: "Studio", scope: "video", mode: "review", requiresPasscode: false, requiresGuestEntry: true, guest: null,
    deliverables: [deliverable("d1", "Teaser", "v3")], versions: [version()], comments: [], nextCursor: null,
    canComment: true, canDecide: true, workspaceStatus: "active", ...extra,
  }) as unknown as ShareViewResponse;
const READ_ONLY = "This workspace is read-only right now. You can still watch.";
const LOCKED = { workspaceStatus: "read_only", canComment: false, canDecide: false };
const GALE = { requiresGuestEntry: false, guest: { name: "Gale", email: "g@x.test" } };
const unverified = (extra = {}) =>
  share({ ...GALE, verification: { email: "g@x.test", verified: false }, versions: [version({ _perm: { actions: ["view", "comment"] } })], ...extra });
const verified = (actions = ["view", "comment", "approve", "request_changes"], extra = {}) =>
  share({ ...GALE, verification: { email: "g@x.test", verified: true }, versions: [version({ _perm: { actions }, ...extra })] });

const mount = async (...answers: (ShareViewResponse | Error)[]) => {
  for (const answer of answers) {
    if (answer instanceof Error) api.getShareView.mockRejectedValueOnce(answer);
    else api.getShareView.mockResolvedValueOnce(answer);
  }
  renderWithTooltips(<GuestFrame token="tok"><GuestReview /></GuestFrame>);
  await waitFor(() => expect(screen.queryByRole("status", { name: "Loading video" })).toBeNull());
};
const press = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = async () => {
  await act(async () => {
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
  });
};
const said = () => mocks.push.mock.calls.map(([toast]) => toast.message);
const deciding = () => screen.queryAllByRole("button", { name: /^(Approve v\d|Request changes)/ });

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  HTMLMediaElement.prototype.pause = () => {};
});
beforeEach(() => {
  vi.resetAllMocks();
  api.createGuestSession.mockResolvedValue({});
  api.sendGuestCode.mockResolvedValue({ sent: true });
  api.confirmGuestCode.mockResolvedValue({});
  api.decideAsGuest.mockResolvedValue({});
});
afterEach(cleanup);

describe("names", () => {
  it.each([
    ["the review", share()],
    ["the passcode page", share({ requiresPasscode: true, deliverables: [], versions: [] })],
  ])("gives every control of %s one", async (_name, answer) => {
    await mount(answer);
    expect(unnamed()).toEqual([]);
    for (const video of document.querySelectorAll("video")) expect(video.getAttribute("aria-label")).toBeTruthy();
  });
});

describe("a link that does not open", () => {
  it.each([
    ["revoked or unknown", refusal(404, "SHARE_LINK_NOT_FOUND"), "This link is not available."],
    ["of a closed studio", refusal(403, "WORKSPACE_SUSPENDED"), "This link is not available."],
    ["expired", refusal(410, "SHARE_LINK_EXPIRED"), "This link has expired. Ask the studio for a new one."],
  ])("%s says so in the shell, with nothing to press", async (_name, error, copy) => {
    await mount(error);
    expect(screen.getByText(copy).closest("main")).not.toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("can be tried again when the answer was lost", async () => {
    await mount(new TypeError("Failed to fetch"), share());
    expect(screen.queryByText("Failed to fetch")).toBeNull();
    await press("Try again");
    expect(await screen.findByRole("heading", { name: "Teaser" })).toBeDefined();
  });

  it("asks for the passcode, and says beside it when it is wrong", async () => {
    await mount(share({ requiresPasscode: true, deliverables: [], versions: [] }), share(GALE));
    api.createGuestSession.mockRejectedValueOnce(refusal(401, "INVALID_PASSCODE"));
    type("Your name", "Gale");
    type("Your email", "g@x.test");
    type("Passcode", "wrong");
    await press("Open the review");
    expect(screen.getByRole("alert").textContent).toBe("That passcode is not right.");
    type("Passcode", "test-pass");
    await press("Open the review");
    expect(api.createGuestSession).toHaveBeenLastCalledWith("tok", { name: "Gale", email: "g@x.test", passcode: "test-pass" });
    expect(screen.getByText("Reviewing as Gale")).toBeDefined();
  });
});

describe("watching and commenting", () => {
  it("shows the video before it asks for anything", async () => {
    await mount(share());
    expect(screen.getByRole("heading", { name: "Teaser" })).toBeDefined();
    expect(document.querySelector("video")).not.toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks for a name before the first comment, then has the composer", async () => {
    await mount(share(), unverified());
    await press("Add your name to comment");
    await submit();
    expect(api.createGuestSession).not.toHaveBeenCalled();
    type("Your name", "Gale");
    type("Your email", "g@x.test");
    await submit();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Post note" })).toBeDefined();
    expect(api.sendGuestCode).not.toHaveBeenCalled();
  });

  it("names a note as the server does, and never by another entrant of the same address", async () => {
    const note = (id: string, name: string) => ({
      id, versionId: "v3", parentId: null, frame: 24, plainText: `From ${id}`, annotations: [],
      author: { kind: "guest", name, role: null }, createdAt: "2026-12-01T00:00:00Z", resolvedAt: null, _perm: { actions: ["view"] },
    });
    await mount({ ...unverified(), comments: [note("c1", "Gale"), note("c2", "Robin")] } as unknown as ShareViewResponse);
    const notes = screen.getAllByRole("listitem").filter((item) => /^.*From c/.test(item.textContent ?? ""));
    expect(notes[0]!.textContent).toContain("Gale");
    expect(notes[0]!.textContent).not.toContain("Robin");
    expect(notes[1]!.textContent).toContain("Robin");
    expect(screen.getByText("Reviewing as Gale")).toBeDefined();
  });

  it("has only the video in a presentation", async () => {
    await mount(share({ mode: "presentation" }));
    expect(deciding()).toEqual([]);
    expect(screen.queryByRole("button", { name: "Add your name to comment" })).toBeNull();
    expect(screen.queryByText("Is the end right?")).toBeNull();
  });

  it("offers nothing that writes where the studio is read-only, and says so once without why", async () => {
    await mount(share({ ...LOCKED, ...GALE, versions: [version({ _perm: { actions: ["view"], denied: { comment: "read_only" } } })] }));
    expect(screen.getByRole("status", { name: "" }).textContent).toBe(READ_ONLY);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(deciding()).toEqual([]);
    expect(document.querySelector("video")).not.toBeNull();
  });

  it("asks nobody for a name where the studio is read-only", async () => {
    await mount(share({ ...LOCKED }));
    expect(screen.getByText(READ_ONLY)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Add your name to comment" })).toBeNull();
    expect(deciding()).toEqual([]);
  });

  it("asks nobody for a name where the link takes no notes", async () => {
    await mount(share({ canComment: false }));
    expect(screen.queryByRole("button", { name: "Add your name to comment" })).toBeNull();
    expect(screen.queryByText(READ_ONLY)).toBeNull();
  });

  it("says before the passcode that the studio is read-only", async () => {
    await mount(share({ ...LOCKED, requiresPasscode: true, deliverables: [], versions: [] }));
    expect(screen.getByText(READ_ONLY)).toBeDefined();
    expect(screen.getByRole("button", { name: "Open the review" })).toBeDefined();
  });

  it("finds the studio read-only when a note is refused, and takes the composer away", async () => {
    await mount(
      unverified(),
      unverified({ ...LOCKED, versions: [version({ _perm: { actions: ["view"], denied: { comment: "read_only" } } })] }),
    );
    api.postShareComment.mockRejectedValueOnce(refusal(403, "WORKSPACE_READ_ONLY"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Too dark" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Post note" }));
    });
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    expect(screen.getByText(READ_ONLY)).toBeDefined();
  });

  it("lets one of several videos be chosen", async () => {
    await mount(
      share({
        scope: "folder",
        deliverables: [deliverable("d1", "Teaser", "v3"), deliverable("d2", "Trailer", "w1")],
        versions: [version(), version({ id: "w1", deliverableId: "d2", openRequest: null, reviewStatus: "approved" })],
      }),
    );
    fireEvent.change(screen.getByLabelText("Video"), { target: { value: "d2" } });
    expect(screen.getByRole("heading", { name: "Trailer" })).toBeDefined();
    expect(screen.getByText("Approved")).toBeDefined();
    expect(deciding()).toEqual([]);
  });

  it("reads every page of a long group", async () => {
    await mount(
      share({ nextCursor: "n" }),
      share({ deliverables: [deliverable("d2", "Trailer", "w1")], versions: [version({ id: "w1", deliverableId: "d2" })] }),
    );
    expect(within(screen.getByLabelText("Video")).getAllByRole("option").map((option) => option.textContent)).toEqual(["Teaser", "Trailer"]);
  });
});

describe("deciding", () => {
  const code = async (digits = "123456") => {
    type("Code", digits);
    await submit();
  };

  it("sends no code until Approve is pressed, then approves with it", async () => {
    await mount(unverified(), verified(), share({ ...GALE, versions: [version({ openRequest: null, reviewStatus: "approved" })] }));
    expect(api.sendGuestCode).not.toHaveBeenCalled();
    await press("Approve v3");
    expect(api.sendGuestCode).toHaveBeenCalledExactlyOnceWith("tok");
    expect(screen.getByRole("dialog", { name: "Enter your code to approve v3" })).toBeDefined();
    expect(api.decideAsGuest).not.toHaveBeenCalled();
    await code("123 456");
    expect(api.confirmGuestCode).toHaveBeenCalledExactlyOnceWith("tok", "123456");
    expect(api.decideAsGuest).toHaveBeenCalledExactlyOnceWith("tok", "r1", { decision: "approve" }, expect.any(String));
    expect(said()).toEqual(["Your approval is recorded."]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Approved")).toBeDefined();
    expect(deciding()).toEqual([]);
  });

  it("opens the form for changes after the code, when that was pressed", async () => {
    await mount(unverified(), verified());
    await press("Request changes");
    await code();
    expect(api.decideAsGuest).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Request changes to v3" })).toBeDefined();
    api.getShareView.mockResolvedValue(verified(["view"]));
    type("What should change?", "Hold the last shot");
    await submit();
    expect(api.decideAsGuest).toHaveBeenCalledExactlyOnceWith(
      "tok", "r1", { decision: "request_changes", reason: "Hold the last shot" }, expect.any(String),
    );
  });

  it("asks who it is first, and goes on to the code by itself", async () => {
    await mount(share(), unverified());
    await press("Approve v3");
    expect(api.sendGuestCode).not.toHaveBeenCalled();
    type("Your name", "Gale");
    type("Your email", "g@x.test");
    await submit();
    expect(api.sendGuestCode).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog", { name: "Enter your code to approve v3" }).textContent).toContain("g@x.test");
  });

  it("keeps the dialog on a wrong code", async () => {
    await mount(unverified());
    api.confirmGuestCode.mockRejectedValue(refusal(422, "CODE_INVALID"));
    await press("Approve v3");
    await code();
    expect(screen.getByRole("alert").textContent).toBe("That code is not right. Check the email and try again.");
    expect(api.decideAsGuest).not.toHaveBeenCalled();
  });

  it.each([
    [refusal(429, "CODE_RATE_LIMITED", 40), "A code was sent a moment ago. Try again in a minute."],
    [refusal(429, "CODE_RATE_LIMITED", 3000), "Too many codes were sent. Try again later."],
    [refusal(503, "MAIL_UNAVAILABLE"), "The code could not be sent. Try again in a moment."],
  ])("still takes a code when no new one was sent (%s)", async (error, copy) => {
    await mount(unverified());
    api.sendGuestCode.mockRejectedValueOnce(error);
    await press("Approve v3");
    expect(screen.getByText(copy)).toBeDefined();
    await press("Send a new code");
    expect(screen.getByText("A new code is on its way.")).toBeDefined();
    expect(screen.queryByText(copy)).toBeNull();
  });

  it.each([["Approve v3"], ["Request changes"]])("does not decide on what it cannot read again (%s)", async (name) => {
    await mount(unverified(), new TypeError("Failed to fetch"));
    await press(name);
    await code();
    expect(said()).toEqual(["Your email is confirmed. Reload the page to continue."]);
    expect(api.decideAsGuest).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    // Nothing waits to open by itself later either.
    expect(screen.getByRole("button", { name: "Approve v3" })).toBeDefined();
  });

  it.each([
    ["the link takes no decision", unverified({ canDecide: false })],
    ["the studio is read-only", unverified({ ...LOCKED })],
    ["a confirmed guest may no longer decide", verified(undefined, {})],
  ])("offers no decision where %s", async (_name, answer) => {
    await mount({ ...answer, canDecide: false });
    expect(deciding()).toEqual([]);
    expect(api.sendGuestCode).not.toHaveBeenCalled();
  });

  it("says that the review closed while the code was typed, with where it stands", async () => {
    await mount(unverified(), share({ ...GALE, verification: { email: "g@x.test", verified: true }, versions: [version({ openRequest: null, reviewStatus: "changes_requested" })] }));
    await press("Approve v3");
    await code();
    expect(said()).toEqual(["This review is closed."]);
    expect(screen.getByText("Changes requested")).toBeDefined();
    expect(api.decideAsGuest).not.toHaveBeenCalled();
  });

  it("tells someone who was not asked nothing about who was", async () => {
    await mount(unverified(), verified(["view", "comment"]));
    await press("Approve v3");
    await code();
    expect(api.decideAsGuest).not.toHaveBeenCalled();
    expect(said()).toEqual(["Your email is confirmed. There is nothing for you to decide here."]);
    expect(deciding()).toEqual([]);
  });

  it("asks a confirmed guest for no code again", async () => {
    await mount(verified());
    expect(screen.getByText("Waiting for your review")).toBeDefined();
    await press("Approve v3");
    await press("Confirm approval");
    expect(api.sendGuestCode).not.toHaveBeenCalled();
    expect(api.decideAsGuest).toHaveBeenCalledTimes(1);
  });

  it("asks for the code again when the browser holds another guest by now", async () => {
    await mount(verified(), unverified());
    api.decideAsGuest.mockRejectedValue(new ApiClientError(403, "FORBIDDEN", "server words", "email_unverified"));
    await press("Approve v3");
    await press("Confirm approval");
    expect(said()).toEqual(["Confirm your email first."]);
    expect(api.getShareView).toHaveBeenCalledTimes(2);
    await press("Approve v3");
    expect(screen.getByRole("dialog", { name: "Enter your code to approve v3" })).toBeDefined();
  });

  it("gives way to the closed link when it was revoked meanwhile", async () => {
    await mount(verified(), refusal(404, "SHARE_LINK_NOT_FOUND"));
    api.decideAsGuest.mockRejectedValue(refusal(404, "SHARE_LINK_NOT_FOUND"));
    await press("Approve v3");
    await press("Confirm approval");
    expect(await screen.findByText("This link is not available.")).toBeDefined();
    expect(document.querySelector("video")).toBeNull();
  });
});

describe("a studio locked while the link is open", () => {
  it("is said within seconds, and deciding goes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await mount(verified(), unverified(LOCKED));
      expect(deciding().length).toBeGreaterThan(0);
      expect(screen.queryByText(READ_ONLY)).toBeNull();

      await act(() => vi.advanceTimersByTimeAsync(STATE_POLL_MS + 100));
      expect(screen.getByText(READ_ONLY)).toBeDefined();
      expect(deciding()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a link in a hidden or closed tab", () => {
  it("is not read again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await mount(verified());
      api.getShareView.mockResolvedValue(verified());
      const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      api.getShareView.mockClear();
      await act(() => vi.advanceTimersByTimeAsync(STATE_POLL_MS * 6));
      expect(api.getShareView).not.toHaveBeenCalled();

      hidden.mockReturnValue(false);
      await act(() => vi.advanceTimersByTimeAsync(STATE_POLL_MS + 100));
      expect(api.getShareView).toHaveBeenCalled();

      cleanup();
      api.getShareView.mockClear();
      await act(() => vi.advanceTimersByTimeAsync(STATE_POLL_MS * 6));
      expect(api.getShareView).not.toHaveBeenCalled();
      hidden.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("deciding on a board's link", () => {
  const boardLink = (actions: string[], extra = {}, open = true) =>
    share({
      ...GALE, scope: "folder", deliverables: [], versions: [], verification: { email: "g@x.test", verified: actions.includes("approve") },
      storyboard: {
        comments: [],
        version: { id: "b1", title: "Opening", aspectRatio: "16:9", projectId: "p1", versionNumber: 2, reviewStatus: open ? "awaiting_review" : "approved", downloadEnabled: false, publishedAt: "2026-12-01T00:00:00Z", openRequest: open ? REQUEST : null, _perm: { actions }, frames: [] },
      },
      ...extra,
    });

  it("approves after the first code, though the board is not among the videos", async () => {
    await mount(boardLink(["view"]), boardLink(["view", "approve", "request_changes"]), boardLink(["view"], {}, false));
    await press("Approve v2");
    type("Code", "123456");
    await submit();
    expect(api.decideAsGuest).toHaveBeenCalledExactlyOnceWith("tok", "r1", { decision: "approve" }, expect.any(String));
    expect(said()).toEqual(["Your approval is recorded."]);
  });
});
