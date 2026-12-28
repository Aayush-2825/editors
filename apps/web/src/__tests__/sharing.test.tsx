/** The one share dialog and the Shares panel (B6-PLAN §7). */
import * as React from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ShareDialog, type ShareTarget } from "@/components/share/share-dialog";
import { ProjectSharesPanel } from "@/components/video/project-shares-panel";
import { ApiClientError } from "@/lib/api-client";
import { GENERIC_ERROR } from "@/lib/reason-copy";
import { renderWithTooltips } from "./render";
import { holdView, serveViews, type SavedViews } from "./saved-views";

const mocks = vi.hoisted(() => ({
  api: {
    createShareLink: vi.fn(),
    listShareLinks: vi.fn(),
    getShareLink: vi.fn(),
    getShareLinkUrl: vi.fn(),
    updateShareLink: vi.fn(),
    revokeShareLink: vi.fn(),
    listProjectVideos: vi.fn(),
    listProjectFolders: vi.fn(),
  },
  push: vi.fn(),
  writeText: vi.fn(),
  request: vi.fn(),
}));
/** What the person chose before, by list. */
let saved: SavedViews;
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiRequest: mocks.request, api: { ...actual.api, ...mocks.api } };
});
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: mocks.push }) }));

const { api } = mocks;
const refusal = (status: number, code: string) => new ApiClientError(status, code, "server words");
const press = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};
const submit = async () => {
  await act(async () => {
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
  });
};
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const said = () => mocks.push.mock.calls.map(([toast]) => toast.message);

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.assign(Element.prototype, { hasPointerCapture: () => false, scrollIntoView: () => {} });
  Object.defineProperty(navigator, "clipboard", { value: { writeText: mocks.writeText }, configurable: true });
});
beforeEach(() => {
  vi.resetAllMocks();
  saved = {};
  mocks.request.mockImplementation((path: string, init?: RequestInit) => serveViews(saved)(path, init));
  mocks.writeText.mockResolvedValue(undefined);
  api.createShareLink.mockResolvedValue({ shareLink: {}, token: "tok" });
  api.listProjectVideos.mockResolvedValue({ assets: [{ id: "d1", title: "Teaser" }, { id: "d2", title: "Trailer" }], nextCursor: null });
  api.listProjectFolders.mockResolvedValue({ folders: [{ id: "f1", name: "Selects" }] });
});
afterEach(cleanup);

describe("the share dialog", () => {
  const onClose = vi.fn();
  const onCreated = vi.fn();
  const mount = (target: ShareTarget = { kind: "video", projectId: "p1", assetId: "d1", name: "Teaser" }) =>
    renderWithTooltips(<ShareDialog target={target} onClose={onClose} onCreated={onCreated} />);

  it("makes a link to a video, without approvals or downloads unless asked for, and shows it", async () => {
    mount();
    expect(screen.queryByLabelText("Shows")).toBeNull();
    await submit();
    expect(api.createShareLink).toHaveBeenCalledExactlyOnceWith({
      scope: "video", mode: "review", projectId: "p1", assetId: "d1", canComment: true, canApprove: false, canDownload: false,
    });
    expect(screen.getByLabelText<HTMLInputElement>("Link").value).toBe(`${window.location.origin}/share/tok`);
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    // The old dialogs said that it would not be shown again.
    expect(document.body.textContent).not.toMatch(/not shown again/i);
    await press("Copy link");
    expect(mocks.writeText).toHaveBeenCalledWith(`${window.location.origin}/share/tok`);
    await press("Done");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("sends the passcode, the last day and what is allowed", async () => {
    mount();
    fireEvent.click(screen.getByRole("checkbox", { name: "Allow approvals by the people you ask" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Allow downloads" }));
    type("Passcode (optional)", "test-pass");
    type("Last day (optional)", "2999-01-04");
    await submit();
    expect(api.createShareLink.mock.calls[0]![0]).toMatchObject({
      canApprove: true, canDownload: true, passcode: "test-pass", expiresAt: "2999-01-04T23:59:59.000Z",
    });
  });

  it("does not send a passcode that is too short or a day that has passed", async () => {
    mount();
    type("Passcode (optional)", "abc");
    expect(screen.getByText("Use at least 4 characters for the passcode.")).toBeDefined();
    await submit();
    type("Passcode (optional)", "");
    type("Last day (optional)", "2020-01-01");
    await submit();
    expect(api.createShareLink).not.toHaveBeenCalled();
  });

  it("allows only downloads on a link to watch", async () => {
    mount();
    fireEvent.change(screen.getByLabelText("Mode"), { target: { value: "presentation" } });
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    await submit();
    expect(api.createShareLink.mock.calls[0]![0]).toMatchObject({ mode: "presentation", canComment: false, canApprove: false });
  });

  it("offers the videos and groups of a project, and starts with the group it was opened for", async () => {
    mount({ kind: "project", projectId: "p1", group: "Selects" });
    expect(screen.getByLabelText<HTMLSelectElement>("Group").value).toBe("Selects");
    await submit();
    expect(api.createShareLink.mock.calls[0]![0]).toMatchObject({ scope: "folder", folderName: "Selects" });
  });

  it.each([
    [422, "EMPTY_SCOPE", "Nothing here is visible to the client yet. Share a version with the client first."],
    [500, "SOMETHING_NEW", "Could not create the link. Try again."],
  ])("stays open on %s %s, in fixed words", async (status, code, copy) => {
    api.createShareLink.mockRejectedValue(refusal(status, code));
    mount();
    await submit();
    expect(screen.getByRole("alert").textContent).toBe(copy);
    expect(copy).not.toBe(GENERIC_ERROR);
  });
});

describe("the Shares panel", () => {
  const DAY = 86_400_000;
  const link = (extra = {}) => ({
    id: "l1", rowVersion: 4, scope: "video", mode: "review", assetId: "d1", projectId: "p1", folderName: null, hasPasscode: true,
    expiresAt: "2999-01-04T23:59:59.000Z", canComment: true, canApprove: false, canDownload: true, revokedAt: null,
    createdAt: "2026-12-01T00:00:00Z", label: null,
    target: { type: "deliverable", name: "Teaser", projectId: "p1", projectName: "Spring film" },
    status: "active", createdBy: "Maya", lastOpenedAt: new Date(Date.now() - 3 * DAY).toISOString(), guestCount: 2, undeliveredCount: 0,
    _perm: { actions: ["view", "share_link_revoke"] },
    ...extra,
  });
  const OWNER = { actions: ["view", "share_link_create"] };
  const mount = async (links: object[] = [link()], perm: object = OWNER) => {
    api.listShareLinks.mockResolvedValue({ _perm: perm, shareLinks: links, nextCursor: null });
    renderWithTooltips(<ProjectSharesPanel projectId="p1" />);
    await waitFor(() => expect(screen.queryByRole("status", { name: "Loading" })).toBeNull());
  };
  const menu = async (item?: string, name = "Teaser") => {
    fireEvent.keyDown(screen.getByRole("button", { name: `Actions for ${name}` }), { key: "Enter" });
    await screen.findByRole("menu");
    if (item) {
      await act(async () => {
        fireEvent.click(screen.getByRole("menuitem", { name: item }));
      });
    }
  };

  it("names a link to a canvas, a board or a script as what it is", async () => {
    const to = (id: string, type: string, name: string) => link({ id, target: { type, name, projectId: "p1", projectName: "Spring film" } });
    api.listShareLinks.mockResolvedValue({ _perm: { actions: ["view"] }, shareLinks: [to("c", "canvas", "Spring film"), to("b", "storyboard", "Opening"), to("s", "script", "Voiceover")], nextCursor: null });
    renderWithTooltips(<ProjectSharesPanel projectId="p1" />);
    for (const name of ["Canvas of Spring film", "Storyboard: Opening", "Script: Voiceover"]) expect(await screen.findByText(name)).toBeTruthy();
  });

  it("says of each link what it shows, allows, when it was opened and ends, and who made it", async () => {
    await mount([link(), link({ id: "l2", label: "For the board", status: "revoked", lastOpenedAt: null, guestCount: 0, undeliveredCount: 1 })]);
    const [first, second] = within(screen.getByRole("list", { name: "Share links" })).getAllByRole("listitem");
    for (const text of ["Teaser", "Active", "Comments · Downloads · Passcode", "Opened 3 days ago", "Ends 4 Jan 2999", "By Maya", "2 guests"]) {
      expect(first!.textContent).toContain(text);
    }
    expect(first!.textContent).not.toContain("Email not delivered");
    for (const text of ["For the board", "Teaser", "Revoked", "Never opened", "Email not delivered"]) expect(second!.textContent).toContain(text);
  });

  it("copies the address of a link again, and asks for it only then", async () => {
    api.getShareLinkUrl.mockResolvedValue({ url: "https://x.test/share/abc" });
    await mount();
    expect(api.getShareLinkUrl).not.toHaveBeenCalled();
    await menu("Copy link");
    expect(mocks.writeText).toHaveBeenCalledWith("https://x.test/share/abc");
    expect(said()).toEqual(["Link copied."]);
  });

  it("shows the address where the browser does not let it be copied", async () => {
    api.getShareLinkUrl.mockResolvedValue({ url: "https://x.test/share/abc" });
    mocks.writeText.mockRejectedValue(new Error("NotAllowedError"));
    await mount();
    await menu("Copy link");
    expect(screen.getByLabelText<HTMLInputElement>("Link").value).toBe("https://x.test/share/abc");
  });

  it("explains a link made before addresses were kept", async () => {
    api.getShareLinkUrl.mockRejectedValue(refusal(409, "LINK_URL_UNAVAILABLE"));
    await mount();
    await menu("Copy link");
    expect(said()).toEqual(["This link was made before links could be copied again. Create a new one."]);
  });

  it("changes only what was changed, and says what a new passcode does", async () => {
    api.updateShareLink.mockResolvedValue({});
    await mount();
    await menu("Edit…");
    await submit();
    expect(api.updateShareLink).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("Nothing is changed yet.");
    type("Label (optional)", "For the board");
    type("New passcode (optional)", "test-pass");
    expect(screen.getByText("Everyone who has opened the link has to enter the new passcode.")).toBeDefined();
    fireEvent.click(screen.getByRole("checkbox", { name: "Allow downloads" }));
    await submit();
    expect(api.updateShareLink).toHaveBeenCalledExactlyOnceWith("l1", {
      expectedRowVersion: 4, label: "For the board", passcode: "test-pass", canDownload: false,
    });
  });

  it("takes away the last day and the passcode", async () => {
    api.updateShareLink.mockResolvedValue({});
    await mount();
    await menu("Edit…");
    type("Last day (optional)", "");
    fireEvent.click(screen.getByRole("checkbox", { name: "Remove the passcode" }));
    await submit();
    expect(api.updateShareLink.mock.calls[0]![1]).toEqual({ expectedRowVersion: 4, expiresAt: null, passcode: null });
  });

  it("revokes after saying how many people lose access", async () => {
    api.revokeShareLink.mockResolvedValue({});
    await mount();
    await menu("Revoke…");
    expect(screen.getByText(/^2 guests lose access at once\. Reviews that are open stay open\./)).toBeDefined();
    expect(api.revokeShareLink).not.toHaveBeenCalled();
    await submit();
    expect(api.revokeShareLink).toHaveBeenCalledExactlyOnceWith("l1", 4);
    expect(api.listShareLinks).toHaveBeenCalledTimes(2);
  });

  it("does not call a revoke failed because the list could not be read again", async () => {
    api.revokeShareLink.mockResolvedValue({});
    await mount();
    await menu("Revoke…");
    api.listShareLinks.mockRejectedValue(refusal(500, "INTERNAL"));
    await submit();
    expect(said()).toContain("Share link revoked.");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("names the guests and the addresses no mail reached", async () => {
    api.getShareLink.mockResolvedValue({
      shareLink: {
        ...link(),
        guests: [{ name: "Gale", email: "g@x.test", verified: true, lastSeenAt: new Date(Date.now() - 2 * DAY).toISOString() }],
        undelivered: ["dan@x.test"],
      },
    });
    await mount();
    await menu("Guests…");
    const dialog = within(await screen.findByRole("dialog"));
    expect(await dialog.findByText("Gale")).toBeDefined();
    expect(dialog.getByText("g@x.test · Address confirmed · Seen 2 days ago")).toBeDefined();
    expect(dialog.getByText("dan@x.test")).toBeDefined();
  });

  it("in a read-only workspace makes and copies nothing, but still revokes", async () => {
    await mount([link()], { actions: ["view"], denied: { share_link_create: "read_only" } });
    expect(screen.getByRole("button", { name: "New share link" }).getAttribute("aria-disabled")).toBe("true");
    await menu();
    expect(screen.getByRole("menuitem", { name: "Copy link" }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("menuitem", { name: "Revoke…" }).getAttribute("aria-disabled")).toBeNull();
  });

  it("offers nothing on a revoked link that nobody opened", async () => {
    await mount([link({ status: "revoked", guestCount: 0, _perm: { actions: ["view"], denied: { share_link_revoke: "state" } } })]);
    expect(screen.queryByRole("button", { name: /Actions for/ })).toBeNull();
  });

  it("shows no link before it is known whether its details are left out", async () => {
    saved = { shares: { showDetails: false } };
    const { serve, settle, release } = holdView(saved, "shares");
    mocks.request.mockImplementation(serve);
    api.listShareLinks.mockResolvedValue({ _perm: OWNER, shareLinks: [link()], nextCursor: null });
    renderWithTooltips(<ProjectSharesPanel projectId="p1" />);
    await waitFor(() => expect(api.listShareLinks).toHaveBeenCalled());
    await settle();
    expect(screen.queryByRole("list", { name: "Share links" })).toBeNull();
    await release();
    expect(await screen.findByRole("list", { name: "Share links" })).toBeTruthy();
    expect(screen.queryByText(/Passcode/)).toBeNull();
  });

  it("leaves the details out in a read-only workspace too, for the next time", async () => {
    const readOnly = { actions: ["view"], denied: { share_link_create: "read_only" } };
    await mount([link()], readOnly);
    fireEvent.click(screen.getByRole("checkbox", { name: "Show details" }));
    await waitFor(() => expect(saved).toEqual({ shares: { showDetails: false } }));
    cleanup();
    await mount([link()], readOnly);
    expect(screen.queryByText(/Passcode/)).toBeNull();
  });

  it("shows the details of each link or leaves them out, as the person left it", async () => {
    await mount([link({ hasPasscode: true, guestCount: 2, undeliveredCount: 1 })]);
    expect(screen.getByText(/Passcode/)).toBeTruthy();
    expect(screen.getByText("2 guests")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Show details" }));
    expect(screen.queryByText(/Passcode/)).toBeNull();
    expect(screen.queryByText("2 guests")).toBeNull();
    await waitFor(() => expect(saved).toEqual({ shares: { showDetails: false } }));
    cleanup();
    await mount([link({ hasPasscode: true, undeliveredCount: 1 })]);
    expect(screen.queryByText(/Passcode/)).toBeNull();
    // What somebody has to see to is never left out.
    expect(screen.getByText("Active")).toBeTruthy();
    expect(screen.getByText("Email not delivered")).toBeTruthy();
  });
});
