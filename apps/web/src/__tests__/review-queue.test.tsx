/** `/review`: the views, what is in the address, and the keyboard (B3-PLAN §7.4, DESIGN_SYSTEM 6.5). */
import * as React from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReviewQueuePage } from "@/components/review/review-queue";
import { ApiClientError } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({ getCurrentWorkspace: vi.fn(), getReviewQueue: vi.fn() }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks } };
});
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children, sidebar }: { children: React.ReactNode; sidebar?: { content: React.ReactNode } }) => (
    <div>
      {sidebar?.content}
      {children}
    </div>
  ),
}));

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const item = (id: string, name: string, extra = {}) => ({
  deliverableId: id,
  name,
  projectId: "p1",
  projectName: "Spring film",
  client: { id: "c1", name: "Acme" },
  version: { id: `v-${id}`, versionNumber: 3, durationFrames: 100, fpsNum: 25, fpsDen: 1, posterUrl: null },
  status: "in_review",
  waitingOn: "client",
  waitingSince: at(-3),
  dueAt: null,
  assignee: { id: "u2", name: "Priya" },
  ...extra,
});
const page = (items: object[], extra = {}) => ({
  items,
  nextCursor: null,
  counts: { needs_review: 12, revisions: 2, ready_for_client: 0, approved: 1, delivered: 40 },
  facets: { assignees: [{ id: "u1", name: "Maya" }, { id: "u2", name: "Priya" }], clients: [{ id: "c1", name: "Acme" }] },
  ...extra,
});

const onUrlUpdate = vi.fn();
const open = (search = "") =>
  renderWithTooltips(
    <NuqsTestingAdapter searchParams={search} onUrlUpdate={onUrlUpdate} hasMemory>
      <ReviewQueuePage />
    </NuqsTestingAdapter>,
  );
const setWidth = (isWide: boolean) =>
  vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: isWide, addEventListener() {}, removeEventListener() {} }));
const lastQuery = () => mocks.getReviewQueue.mock.calls.at(-1)![0];
const nav = () => within(screen.getByRole("navigation", { name: "Views and filters" }));

beforeEach(() => {
  vi.resetAllMocks();
  setWidth(true);
  mocks.getCurrentWorkspace.mockResolvedValue({
    workspace: { name: "Studio", status: "active" },
    actor: { userId: "u1", role: "project_manager", name: "Maya", email: "m@x.test" },
    _perm: { actions: ["view_studio"] },
  });
  mocks.getReviewQueue.mockResolvedValue(page([item("d1", "Teaser"), item("d2", "Trailer")]));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the table", () => {
  it("has the planned columns, no status column, and the view as its title", async () => {
    mocks.getReviewQueue.mockResolvedValue(page([item("d1", "Teaser", { dueAt: at(-1) }), item("d2", "Trailer", { assignee: null })]));
    open();
    const table = within(await screen.findByRole("grid", { name: "Needs review" }));
    expect(table.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Video", "Name", "Client and project", "Version", "Waiting on", "Due", "Assignee",
    ]);
    const [, first, second] = table.getAllByRole("row");
    for (const text of ["Acme · Spring film", "v3", "Client · 3d ago", "Priya", ", overdue"]) expect(first!.textContent).toContain(text);
    // The list is in the order of the due date, so one without says so.
    expect(second!.textContent).toContain("No date");
    expect(second!.textContent).toContain("Unassigned");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Needs review");
  });

  it("opens the version with a press or Enter, and is a link for a new tab", async () => {
    open();
    const link = await screen.findByRole("link", { name: "Teaser" });
    expect(link.getAttribute("href")).toBe("/projects/p1/videos/v-d1");
    expect(link.tabIndex).toBe(0);
    fireEvent.keyDown(link.closest("tr")!, { key: "Enter" });
    expect(router.push).toHaveBeenCalledExactlyOnceWith("/projects/p1/videos/v-d1");
  });

  it("moves with J and K from anywhere but a field, and holds at the ends", async () => {
    open();
    const rows = (await screen.findAllByRole("row")).slice(1);
    const key = (name: string, target: Element = document.body) => fireEvent.keyDown(target, { key: name });
    key("j");
    expect(document.activeElement).toBe(rows[0]);
    key("j");
    key("j");
    expect(document.activeElement).toBe(rows[1]);
    key("k");
    expect(document.activeElement).toBe(rows[0]);
    const field = document.body.appendChild(document.createElement("input"));
    field.focus();
    key("j", field);
    expect(document.activeElement).toBe(field);
    field.remove();
  });

  it("says where J and K work", async () => {
    open();
    await screen.findByRole("link", { name: "Teaser" });
    fireEvent.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));
    expect(screen.getByRole("dialog").textContent).toContain("J and K work on a focused row, and while no other button, link or field has the focus.");
  });

  it("loads more", async () => {
    mocks.getReviewQueue.mockResolvedValueOnce(page([item("d1", "Teaser")], { nextCursor: "next" }));
    mocks.getReviewQueue.mockResolvedValue(page([item("d2", "Trailer")]));
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    expect(await screen.findByText("Trailer")).toBeDefined();
    expect(screen.getByText("Teaser")).toBeDefined();
    expect(lastQuery()).toMatchObject({ cursor: "next" });
  });
});

describe("the views and filters", () => {
  it("shows the count of each view, and asks for the one that is chosen", async () => {
    open();
    await screen.findByText("Teaser");
    expect(nav().getByRole("button", { name: "Needs review 12" }).getAttribute("aria-current")).toBe("true");
    fireEvent.click(nav().getByRole("button", { name: "Revisions 2" }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ view: "revisions" }));
    expect(onUrlUpdate.mock.calls.at(-1)![0].queryString).toBe("?view=revisions");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Revisions");
  });

  it("reads the view and the filters from the address", async () => {
    open("?view=approved&assignee=none&client=c1");
    await screen.findByText("Teaser");
    expect(lastQuery()).toEqual({ view: "approved", cursor: undefined, assigneeId: "none", clientId: "c1" });
  });

  it("offers me once, and people by name", async () => {
    open();
    await screen.findByText("Teaser");
    const assigned = within(nav().getByRole("list", { name: "Assigned" }));
    expect(assigned.getAllByRole("button").map((entry) => entry.textContent!.trim())).toEqual(["Everyone", "Me", "Unassigned", "Priya"]);
    fireEvent.click(assigned.getByRole("button", { name: "Me" }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ assigneeId: "me" }));
  });

  it("has no filter by client for someone the server names no client to", async () => {
    mocks.getReviewQueue.mockResolvedValue(page([item("d1", "Teaser")], { facets: { assignees: [], clients: [] } }));
    open();
    await screen.findByText("Teaser");
    expect(nav().queryByRole("list", { name: "Clients" })).toBeNull();
  });
});

describe("the other states", () => {
  it.each([
    ["", "Nothing is waiting for review."],
    ["?view=ready_for_client", "Nothing is ready to send to a client."],
  ])("says in one line that the view %s is empty", async (search, line) => {
    mocks.getReviewQueue.mockResolvedValue(page([]));
    open(search);
    expect(await screen.findByText(line)).toBeDefined();
  });

  it("lets one clear filters that match nothing", async () => {
    mocks.getReviewQueue.mockResolvedValue(page([]));
    open("?assignee=u2");
    fireEvent.click(await screen.findByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(lastQuery()).not.toHaveProperty("assigneeId"));
  });

  it("lets one try again after a failure, in fixed words", async () => {
    mocks.getReviewQueue.mockRejectedValueOnce(new ApiClientError(500, "INTERNAL", "server words"));
    open();
    expect((await screen.findByRole("alert")).textContent).toContain("Could not load the review queue.");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(await screen.findByText("Teaser")).toBeDefined();
  });

  it("sends a client to the portal and asks for nothing", async () => {
    mocks.getCurrentWorkspace.mockResolvedValue({ workspace: { name: "Studio" }, actor: { userId: "u9" }, _perm: { actions: [] } });
    open();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/portal"));
    expect(mocks.getReviewQueue).not.toHaveBeenCalled();
  });

  it("stacks the rows on a small screen, with the views above", async () => {
    setWidth(false);
    open();
    const list = within(await screen.findByRole("list", { name: "Needs review" }));
    expect(screen.queryByRole("table")).toBeNull();
    expect(list.getAllByRole("link")[0]!.textContent).toContain("Teaser v3Acme · Spring filmNo date · Client · 3d ago · Priya");
    fireEvent.keyDown(document.body, { key: "j" });
    expect(document.activeElement?.tagName).toBe("A");
    fireEvent.click(screen.getByRole("radio", { name: "Delivered 40" }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ view: "delivered" }));
  });
});
