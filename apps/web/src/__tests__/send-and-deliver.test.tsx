/** "Send to client" and Deliver on the version page (B6-PLAN §7). */
import * as React from "react";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FinalFiles } from "@/components/portal/final-files";
import { DeliverActions } from "@/components/review/deliver-actions";
import { SendToClient, splitEmails } from "@/components/review/send-to-client";
import { ApiClientError, type ClientVersionRow, type Perm } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  api: { listReviewerCandidates: vi.fn(), sendToClient: vi.fn(), setVideoClientDownload: vi.fn(), deliverVideo: vi.fn(), getVideoDownloadUrl: vi.fn() },
  push: vi.fn(),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks.api } };
});
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: mocks.push }) }));

const { api } = mocks;
const refresh = vi.fn();
const refusal = (status: number, code: string) => new ApiClientError(status, code, "server words");
const press = async (name: string) => {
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
});
beforeEach(() => {
  vi.resetAllMocks();
  refresh.mockResolvedValue(undefined);
  api.listReviewerCandidates.mockResolvedValue({ candidates: [{ userId: "c1", name: "Nadia", role: "client_reviewer", kind: "client" }] });
  api.sendToClient.mockResolvedValue({ shareLink: null });
  api.setVideoClientDownload.mockResolvedValue({});
  api.deliverVideo.mockResolvedValue({});
});
afterEach(cleanup);

describe("sending", () => {
  // As the server sends it: `send_to_client` is never named in a `_perm`. It is allowed
  // exactly when these two are (`UNLISTED` in packages/authz/src/allowed-actions.ts).
  const MAY: Perm = { actions: ["view", "request_review_client", "set_client_visible"], rowVersion: 6 };
  const mount = (perm: Perm = MAY, { available = true, canInvite = true } = {}) =>
    renderWithTooltips(
      <SendToClient version={{ id: "v3", versionNumber: 3, _perm: perm }} available={available} canInvite={canInvite} refresh={refresh} />,
    );
  const open = async (options = {}) => {
    mount(MAY, options);
    await press("Send to client");
    await screen.findByRole("checkbox", { name: /Nadia/ });
  };

  it("is not offered to someone the server does not allow, nor while a review is open", () => {
    mount({ actions: ["view", "set_client_visible"], denied: { request_review_client: "state" } });
    mount({ actions: ["view", "request_review_client"] });
    mount(MAY, { available: false });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("is locked, not gone, in a read-only workspace", async () => {
    mount({ actions: ["view"], denied: { request_review_client: "read_only", set_client_visible: "read_only" } });
    await press("Send to client");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("tells what the client will see, and sends it to a contact", async () => {
    await open();
    expect(api.listReviewerCandidates).toHaveBeenCalledWith("v3", "client");
    expect(screen.getByText("The client will see v3. It stays visible after a cancel.")).toBeDefined();
    await submit();
    expect(api.sendToClient).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: /Nadia/ }));
    // No address, no link, so nothing to set about one.
    expect(screen.queryByText("Link settings")).toBeNull();
    await submit();
    expect(api.sendToClient).toHaveBeenCalledExactlyOnceWith(
      "v3",
      { expectedRowVersion: 6, clientUserIds: ["c1"], guestEmails: [] },
      expect.any(String),
    );
    expect(said()).toEqual(["Sent. Nadia will get an email."]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(refresh).toHaveBeenCalled();
  });

  it("sends to addresses with a link of their own settings, then says who gets mail and offers the link", async () => {
    api.sendToClient.mockResolvedValue({ shareLink: { id: "l1", reused: false, url: "https://x.test/share/abc" } });
    await open();
    fireEvent.click(screen.getByRole("checkbox", { name: /Nadia/ }));
    type("Email addresses (optional)", "Dan@x.test, dan@x.test");
    fireEvent.click(screen.getByText("Link settings"));
    type("Passcode (optional)", "test-pass");
    fireEvent.click(screen.getByRole("checkbox", { name: "Allow downloads" }));
    type("Due date (optional)", "2999-01-04");
    type("Message (optional)", "The end is new");
    await submit();
    expect(api.sendToClient.mock.calls[0]![1]).toEqual({
      expectedRowVersion: 6,
      clientUserIds: ["c1"],
      guestEmails: ["dan@x.test"],
      message: "The end is new",
      dueAt: "2999-01-04T23:59:59.000Z",
      link: { canComment: true, canDownload: true, passcode: "test-pass" },
    });
    expect(screen.getByText("Nadia and dan@x.test will get an email.")).toBeDefined();
    expect(screen.getByLabelText<HTMLInputElement>("Link").value).toBe("https://x.test/share/abc");
  });

  it("says so when there is no address of the link to give", async () => {
    api.sendToClient.mockResolvedValue({ shareLink: { id: "l1", reused: true, url: null } });
    await open();
    type("Email addresses (optional)", "dan@x.test");
    await submit();
    expect(said()).toEqual(["Sent. dan@x.test will get an email."]);
  });

  it("names what is not an address, and holds at ten", async () => {
    await open();
    type("Email addresses (optional)", "dan@x.test nadia@");
    expect(screen.getByText("Not an email address: nadia@")).toBeDefined();
    await submit();
    type("Email addresses (optional)", Array.from({ length: 11 }, (_, i) => `g${i}@x.test`).join("\n"));
    expect(screen.getByText("Send to 10 addresses at most.")).toBeDefined();
    await submit();
    expect(api.sendToClient).not.toHaveBeenCalled();
  });

  it("has no addresses where links may not be made", async () => {
    await open({ canInvite: false });
    expect(screen.queryByLabelText("Email addresses (optional)")).toBeNull();
  });

  it("keeps everything on a refusal, and the key on a lost answer", async () => {
    api.sendToClient
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(refusal(409, "REQUEST_ALREADY_OPEN"));
    await open();
    type("Email addresses (optional)", "dan@x.test");
    await submit();
    expect(screen.getByRole("alert").textContent).toBe("It could not be sent. Try again.");
    await submit();
    expect(screen.getByRole("alert").textContent).toBe("This version already has an open review.");
    expect(screen.getByLabelText<HTMLTextAreaElement>("Email addresses (optional)").value).toBe("dan@x.test");
    const keys = api.sendToClient.mock.calls.map((call) => call[2]);
    expect(keys[1]).toBe(keys[0]);
  });

  it("reads addresses by commas, spaces, semicolons and lines, once each", () => {
    expect(splitEmails(" A@x.test,b@x.test;\n c@x.test a@x.test ")).toEqual(["a@x.test", "b@x.test", "c@x.test"]);
    expect(splitEmails("  ")).toEqual([]);
  });
});

describe("delivering", () => {
  const mount = (assetPerm: Perm, version = {}) =>
    renderWithTooltips(
      <DeliverActions
        asset={{ id: "d1", title: "Teaser", _perm: assetPerm }}
        version={{ id: "v3", isClientVisible: true, clientDownloadEnabled: false, _perm: { actions: ["set_download_access"], rowVersion: 6 }, ...version }}
        refresh={refresh}
      />,
    );
  const MAY: Perm = { actions: ["deliver"], rowVersion: 2 };

  it("offers nothing to someone who may not", () => {
    mount({ actions: ["view"] }, { _perm: { actions: ["view"] } });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("opens the download first, then delivers", async () => {
    const order: string[] = [];
    api.setVideoClientDownload.mockImplementation(async () => void order.push("download"));
    api.deliverVideo.mockImplementation(async () => void order.push("deliver"));
    mount(MAY);
    await press("Deliver");
    await submit();
    expect(order).toEqual(["download", "deliver"]);
    expect(api.setVideoClientDownload).toHaveBeenCalledWith("v3", true, 6);
    expect(api.deliverVideo).toHaveBeenCalledWith("d1", 2);
    expect(said()).toEqual(["Delivered."]);
  });

  it("does not open the download when told not to, or when it is open", async () => {
    mount(MAY);
    await press("Deliver");
    fireEvent.click(screen.getByRole("checkbox", { name: "Let the client download this version" }));
    await submit();
    cleanup();
    mount(MAY, { clientDownloadEnabled: true });
    await press("Deliver");
    expect(screen.queryByRole("checkbox")).toBeNull();
    await submit();
    expect(api.setVideoClientDownload).not.toHaveBeenCalled();
    expect(api.deliverVideo).toHaveBeenCalledTimes(2);
  });

  it("warns when the client cannot see the version", async () => {
    mount(MAY, { isClientVisible: false });
    await press("Deliver");
    expect(screen.getByText(/^The client cannot see this version\./)).toBeDefined();
  });

  it("changes the client's download by itself, also after delivery", async () => {
    mount({ actions: ["reopen"], denied: { deliver: "state" } }, { clientDownloadEnabled: true });
    expect(screen.queryByRole("button", { name: "Deliver" })).toBeNull();
    await press("Client can download");
    expect(api.setVideoClientDownload).toHaveBeenCalledExactlyOnceWith("v3", false, 6);
    expect(refresh).toHaveBeenCalled();
  });
});

describe("the final files", () => {
  const row = (id: string, status: "approved" | "delivered", deliveredAt: string | null = null) => ({
    id, projectId: "p1", name: `Film ${id}`, folderName: null, status, deliveredAt, versionCount: 1,
    currentVersion: { id: `v-${id}`, versionNumber: 1, reviewStatus: status }, _perm: { actions: ["view"] },
  });
  const cut = (id: string, actions: string[]) => ({ id: `v-${id}`, deliverableId: id, _perm: { actions } }) as unknown as ClientVersionRow;

  it("has a download or a reason on every row", async () => {
    api.getVideoDownloadUrl.mockResolvedValue({ downloadUrl: "https://files.test/a" });
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    renderWithTooltips(
      <FinalFiles
        deliverables={[row("a", "delivered", "2026-12-04T10:00:00Z"), row("b", "delivered"), row("c", "approved")]}
        versions={[cut("a", ["view", "download"]), cut("b", ["view"]), cut("c", ["view"])]}
        projectName={() => "Spring film"}
      />,
    );
    const rows = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(rows[0]).toContain("Spring film · Delivered 4 Dec 2026");
    expect(rows[1]).toContain("Preparing delivery");
    expect(rows[2]).toContain("Not delivered yet");
    expect(screen.getAllByRole("button")).toHaveLength(1);
    await press("Download Film a");
    expect(api.getVideoDownloadUrl).toHaveBeenCalledExactlyOnceWith("v-a");
    expect(open).toHaveBeenCalledWith("https://files.test/a", "_blank", "noopener,noreferrer");
    open.mockRestore();
  });
});
