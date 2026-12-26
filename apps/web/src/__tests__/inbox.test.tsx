/** `/inbox`: tabs, what waits, opening, read and done, the keyboard (ARCHITECTURE F10, DESIGN_SYSTEM 6.6). */
import * as React from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InboxPage } from "@/components/inbox/inbox-page";
import { ApiClientError } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  getCurrentWorkspace: vi.fn(),
  getInbox: vi.fn(),
  getInboxCount: vi.fn(),
  readInboxItem: vi.fn(),
  archiveInboxItem: vi.fn(),
}));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
const toast = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks } };
});
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => toast }));
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const review = (id: string, title: string, extra = {}) => ({
  kind: "review",
  id,
  title,
  actor: { name: "Maya" },
  project: { id: "p1", name: "Spring film" },
  linkUrl: `/projects/p1/videos/${id}`,
  createdAt: at(-3),
  dueAt: null,
  _perm: { actions: ["view", "approve"] },
  ...extra,
});
const told = (id: string, title: string, extra = {}) => ({
  kind: "notification",
  id,
  type: "review_decided",
  available: true,
  title,
  body: null,
  groupSize: 1,
  isRead: false,
  actor: null,
  project: { id: "p1", name: "Spring film" },
  linkUrl: `/projects/p1/videos/${id}`,
  createdAt: at(-1),
  _perm: null,
  ...extra,
});

/** What the server holds, by tab. Reads and archives change it, as they do there. */
let store: Record<string, ReturnType<typeof told>[] | ReturnType<typeof review>[]>;
let onUrlUpdate = vi.fn();
const open = (search = "") => {
  onUrlUpdate = vi.fn();
  return renderWithTooltips(
    <NuqsTestingAdapter searchParams={search} onUrlUpdate={onUrlUpdate} hasMemory>
      <InboxPage />
    </NuqsTestingAdapter>,
  );
};
const setWidth = (isWide: boolean) =>
  vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: isWide, addEventListener() {}, removeEventListener() {} }));
const key = (name: string, extra = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key: name, ...extra });
const listed = (name: string) => within(screen.getByRole("list", { name })).getAllByRole("listitem");
const row = (title: string) => screen.getByText(title).closest("li")!;
const target = (title: string) => row(title).querySelector<HTMLElement>("[data-row-target]")!;
const menu = async (title: string) => {
  fireEvent.keyDown(screen.getByRole("button", { name: `Actions for ${title}` }), { key: "Enter" });
  return within(await screen.findByRole("menu"));
};

beforeEach(() => {
  vi.resetAllMocks();
  setWidth(false);
  store = {
    needs_review: [review("r1", "Teaser v3", { dueAt: at(-1) }), review("r2", "Trailer v1", { _perm: { actions: ["view"] } })],
    mentions: [],
    assigned: [],
    updates: [
      told("n1", "Maya approved Teaser"),
      told("n2", "Ready to send to the client: Trailer", { type: "send_to_client_ready", body: "Trailer v1 passed internal review." }),
      told("n3", "This item is no longer available", { available: false, linkUrl: null, project: null }),
      told("n4", "Review requested: Teaser", { type: "review_requested", linkUrl: "/projects/p1/videos/r1", isRead: false }),
    ],
  };
  mocks.getCurrentWorkspace.mockResolvedValue({
    workspace: { name: "Studio", slug: "studio", status: "active" },
    actor: { userId: "u1", role: "project_manager", name: "Maya", email: "m@x.test" },
    _perm: { actions: ["view_studio"] },
  });
  mocks.getInbox.mockImplementation(async ({ tab }: { tab: string }) => ({ items: store[tab], nextCursor: null }));
  mocks.getInboxCount.mockImplementation(async () => {
    const unread = (tab: string) => store[tab]!.filter((item) => "isRead" in item && !item.isRead).length;
    return {
      counts: { needs_review: store.needs_review!.length, mentions: unread("mentions"), assigned: unread("assigned"), updates: unread("updates") },
    };
  });
  const updates = () => store.updates as ReturnType<typeof told>[];
  mocks.readInboxItem.mockImplementation(async (id: string, read: boolean) => {
    store.updates = updates().map((item) => (item.id === id ? { ...item, isRead: read } : item));
    return { ok: true };
  });
  mocks.archiveInboxItem.mockImplementation(async (id: string) => {
    store.updates = updates().filter((item) => item.id !== id);
    return { ok: true };
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("what waits for one's review", () => {
  it("is the first tab, with the count, who asked, the due date and the one action", async () => {
    open();
    await screen.findByText("Teaser v3");
    expect(await screen.findByRole("radio", { name: "Needs my review 2", checked: true })).toBeTruthy();
    expect(screen.getAllByRole("radio").map((tab) => tab.textContent)).toEqual([
      "Needs my review 2", "Mentions", "Assigned to me", "Updates 4",
    ]);
    for (const text of ["Asked by Maya", "Spring film", ", overdue", "3 days ago"]) expect(row("Teaser v3").textContent).toContain(text);
    const action = screen.getByRole("link", { name: "Review: Teaser v3" });
    expect(action.getAttribute("href")).toBe("/projects/p1/videos/r1");
    // Without `approve` there is nothing to promise.
    expect(screen.getByRole("link", { name: "Open: Trailer v1" })).toBeTruthy();
  });

  it("reads the update that asked for it, and no other, when the review is opened", async () => {
    store.updates = [...(store.updates as ReturnType<typeof told>[]), told("n6", "Review requested: Trailer", { type: "review_requested" })];
    open();
    await screen.findByText("Teaser v3");
    await screen.findByRole("radio", { name: "Updates 5" });
    fireEvent.click(target("Teaser v3"));
    await waitFor(() => expect(mocks.readInboxItem).toHaveBeenCalledExactlyOnceWith("n4", true));
    expect(await screen.findByRole("radio", { name: "Updates 4" })).toBeTruthy();
  });

  it("cannot be marked done: E says why", async () => {
    open();
    await screen.findByText("Teaser v3");
    key("j");
    key("e");
    expect(toast.push).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: "This stays here until you have reviewed it." }));
    expect(mocks.archiveInboxItem).not.toHaveBeenCalled();
  });
});

describe("updates", () => {
  it("are asked for by the address, with what needs action on top", async () => {
    open("?tab=updates");
    await screen.findByText("Maya approved Teaser");
    expect(listed("Needs action")).toHaveLength(1);
    expect(within(row("Ready to send to the client: Trailer")).getByRole("link", { name: /^Send to client: / }).getAttribute("href")).toBe(
      "/projects/p1/videos/n2",
    );
    expect(listed("Updates").map((item) => item.textContent)).toEqual([
      expect.stringContaining("Maya approved Teaser"),
      expect.stringContaining("no longer available"),
      expect.stringContaining("Review requested"),
    ]);
  });

  it("says in words that one is unread, and in how many pieces it came", async () => {
    store.updates = [told("n1", "Maya commented on Teaser", { groupSize: 3 }), told("n5", "Old news", { isRead: true })];
    open("?tab=updates");
    await screen.findByText("Old news");
    expect(target("Maya commented on Teaser").textContent).toContain("Unread: ");
    expect(target("Maya commented on Teaser").textContent).toContain("3 updates");
    expect(target("Old news").textContent).not.toContain("Unread");
  });

  it("names the person only where the sentence does not", async () => {
    store.updates = [
      told("n1", "Maya approved Teaser", { actor: { name: "Maya" } }),
      told("n5", "Final files ready: Trailer", { actor: { name: "Priya" } }),
    ];
    open("?tab=updates");
    await screen.findByText("Maya approved Teaser");
    expect(row("Maya approved Teaser").textContent!.match(/Maya/g)).toHaveLength(1);
    expect(row("Final files ready: Trailer").textContent).toContain("Priya");
  });

  it("has no link where the item is gone, and can still be marked done", async () => {
    open("?tab=updates");
    await screen.findByText("Maya approved Teaser");
    const gone = row("This item is no longer available");
    expect(within(gone).queryByRole("link")).toBeNull();
    fireEvent.click((await menu("This item is no longer available")).getByRole("menuitem", { name: "Done" }));
    await waitFor(() => expect(mocks.archiveInboxItem).toHaveBeenCalledExactlyOnceWith("n3"));
    expect(screen.queryByText("This item is no longer available")).toBeNull();
  });

  it("asks for nothing about a video that is out of reach", async () => {
    store.updates = [told("n2", "This item is no longer available", { type: "send_to_client_ready", available: false, linkUrl: null })];
    open("?tab=updates");
    await screen.findByText("This item is no longer available");
    expect(screen.queryByRole("list", { name: "Needs action" })).toBeNull();
  });

  it("marks one read, and unread again", async () => {
    open("?tab=updates");
    await screen.findByText("Maya approved Teaser");
    fireEvent.click((await menu("Maya approved Teaser")).getByRole("menuitem", { name: "Mark as read" }));
    await waitFor(() => expect(target("Maya approved Teaser").textContent).not.toContain("Unread"));
    fireEvent.click((await menu("Maya approved Teaser")).getByRole("menuitem", { name: "Mark as unread" }));
    await waitFor(() => expect(mocks.readInboxItem.mock.calls).toEqual([["n1", true], ["n1", false]]));
    expect(target("Maya approved Teaser").textContent).toContain("Unread");
  });
});

describe("the keyboard", () => {
  it("moves with J and K, and E marks done and goes on to the next", async () => {
    open("?tab=updates");
    await screen.findByText("Maya approved Teaser");
    key("j");
    expect(document.activeElement).toBe(target("Ready to send to the client: Trailer"));
    key("j");
    key("e");
    await waitFor(() => expect(screen.queryByText("Maya approved Teaser")).toBeNull());
    expect(mocks.archiveInboxItem).toHaveBeenCalledExactlyOnceWith("n1");
    expect(document.activeElement).toBe(target("This item is no longer available"));
    key("k");
    expect(document.activeElement).toBe(target("Ready to send to the client: Trailer"));
  });

  it("does nothing from a button or a link that is no row, or once it is turned off", async () => {
    open("?tab=updates");
    await screen.findByText("Maya approved Teaser");
    key("j");
    screen.getByRole("button", { name: "Actions for Maya approved Teaser" }).focus();
    const held = document.activeElement;
    key("e");
    key("j");
    expect(document.activeElement).toBe(held);
    fireEvent.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));
    // A row is a link or a button, so "while no button or link has the focus" would be wrong here.
    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" }).textContent).toContain(
      "J and K work on a focused row, and while no other button, link or field has the focus. E works on a focused row only.",
    );
    expect(screen.getByText("Mark the focused row as done")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Use single-key shortcuts in this browser" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    target("Maya approved Teaser").focus();
    key("e");
    key("k");
    expect(document.activeElement).toBe(target("Maya approved Teaser"));
    expect(mocks.archiveInboxItem).not.toHaveBeenCalled();
    window.localStorage.clear();
  });

  it("does nothing for E held down, with Ctrl, or away from a row", async () => {
    open("?tab=updates");
    await screen.findByText("Maya approved Teaser");
    key("e");
    key("j");
    key("e", { repeat: true });
    key("e", { ctrlKey: true });
    await act(async () => {});
    expect(mocks.archiveInboxItem).not.toHaveBeenCalled();
  });

  it("brings an item back when the server refuses, with fixed words", async () => {
    mocks.archiveInboxItem.mockRejectedValue(new ApiClientError(500, "INTERNAL", "raw text"));
    open("?tab=updates");
    await screen.findByText("Maya approved Teaser");
    key("j");
    key("j");
    key("e");
    await waitFor(() => expect(toast.push).toHaveBeenCalledOnce());
    expect(toast.push.mock.calls[0]![0].message).not.toContain("raw text");
    expect(await screen.findByText("Maya approved Teaser")).toBeTruthy();
  });
});

describe("the preview", () => {
  it("shows the whole item beside the list on a wide window, and reads it", async () => {
    setWidth(true);
    open("?tab=updates");
    await screen.findByText("Maya approved Teaser");
    const preview = within(screen.getByRole("complementary", { name: "Preview" }));
    expect(preview.getByText("Choose an item to read it here.")).toBeTruthy();
    fireEvent.click(target("Ready to send to the client: Trailer"));
    expect(preview.getByRole("heading", { name: "Ready to send to the client: Trailer" })).toBeTruthy();
    expect(preview.getByRole("link", { name: "Send to client" }).getAttribute("href")).toBe("/projects/p1/videos/n2");
    await waitFor(() => expect(mocks.readInboxItem).toHaveBeenCalledExactlyOnceWith("n2", true));
    // It stays where it was while it is looked at.
    await waitFor(() => expect(preview.getByRole("button", { name: "Mark as unread" })).toBeTruthy());
    expect(listed("Needs action")).toHaveLength(1);
    fireEvent.click(preview.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(preview.getByText("Choose an item to read it here.")).toBeTruthy());
  });

  it("is not there on a narrow one, where a row is the link", async () => {
    open("?tab=updates");
    await screen.findByText("Maya approved Teaser");
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(target("Maya approved Teaser").getAttribute("href")).toBe("/projects/p1/videos/n1");
  });
});

describe("states", () => {
  it("puts the tab in the address and reads that list", async () => {
    open();
    await screen.findByText("Teaser v3");
    fireEvent.click(screen.getByRole("radio", { name: "Mentions" }));
    expect(await screen.findByText("Nobody has mentioned you.")).toBeTruthy();
    expect(onUrlUpdate.mock.calls.at(-1)![0].queryString).toBe("?tab=mentions");
  });

  it("says one is caught up only when nothing waits and nothing is unread", async () => {
    store.needs_review = [];
    open();
    expect(await screen.findByText("No review waits for you.")).toBeTruthy();
    cleanup();
    store.updates = [];
    open();
    expect(await screen.findByText("You're caught up.")).toBeTruthy();
  });

  it("offers another try when the list cannot be read", async () => {
    mocks.getInbox.mockRejectedValue(new ApiClientError(500, "INTERNAL", "raw text"));
    open();
    const again = await screen.findByRole("button", { name: /try again/i });
    expect(document.body.textContent).not.toContain("raw text");
    mocks.getInbox.mockResolvedValue({ items: [review("r1", "Teaser v3")], nextCursor: null });
    fireEvent.click(again);
    expect(await screen.findByText("Teaser v3")).toBeTruthy();
  });

  it("sends a client to the portal and asks for nothing", async () => {
    mocks.getCurrentWorkspace.mockResolvedValue({ workspace: { slug: "studio" }, actor: { role: "client" }, _perm: { actions: ["view"] } });
    open();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/portal"));
    expect(mocks.getInbox).not.toHaveBeenCalled();
    expect(mocks.getInboxCount).not.toHaveBeenCalled();
  });
});
