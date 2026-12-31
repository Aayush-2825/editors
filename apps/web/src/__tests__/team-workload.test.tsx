/** `/team?tab=workload` (HUB-PLAN B8b, DASHBOARDS-CUSTOMISATION-PLAN D2): the team's numbers, one person's work, the CSV. */
import * as React from "react";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import TeamRoute from "@/app/team/page";
import { ApiClientError } from "@/lib/api-client";
import { renderWithTooltips } from "./render";
import { chooseValue, openList } from "./choose";

const mocks = vi.hoisted(() => ({
  api: {
    getCurrentWorkspace: vi.fn(),
    listMembers: vi.fn(),
    listInvitations: vi.fn(),
    listClients: vi.fn(),
    listProjects: vi.fn(),
    getTeamDashboard: vi.fn(),
    getTeamPerson: vi.fn(),
    getWorkload: vi.fn(),
    getWorkloadCsvUrl: vi.fn(),
    getWorkspaceBilling: vi.fn(),
    getPayoutSummary: vi.fn(),
  },
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks.api } };
});
vi.mock("next/navigation", () => {
  const router = { push: vi.fn(), replace: vi.fn() };
  return { useRouter: () => router, usePathname: () => "/team", useSearchParams: () => new URLSearchParams() };
});
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.assign(Element.prototype, { hasPointerCapture: () => false, scrollIntoView: () => {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const { api } = mocks;
const MANAGER = ["view_studio", "view_team", "manage_team", "view_team_workload"];
/** With fields the server does not send: were they ever sent, they must not be shown. */
const LEAK = { email: "leak@people.test", rateCents: 987654, owedNowCents: 876543 };
const person = (userId: string, name: string, extra = {}) => ({
  userId,
  name,
  role: "editor",
  inProgress: 2,
  inReview: 1,
  overdue: 0,
  dueSoon: 0,
  deliveredThisWeek: 3,
  workload: 5,
  inactive: false,
  lastActivityAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
  ...LEAK,
  ...extra,
});
const summary = (alerts = {}) => ({
  people: 2,
  inProgress: 4,
  inReview: 2,
  overdue: 7,
  dueSoon: 1,
  deliveredThisWeek: 6,
  workload: 10,
  alerts: { overdue: 1, due_soon: 0, inactive: 1, ...alerts },
});
const answer = (people: object[], extra = {}) => ({
  people,
  nextCursor: null,
  summary: summary(),
  timeZone: "Asia/Kolkata",
  weekStart: "2026-12-20T18:30:00.000Z",
  ...extra,
});

function signIn(actions: string[]) {
  api.getCurrentWorkspace.mockResolvedValue({
    workspace: { id: "w", name: "Starship", slug: "starship", status: "active" },
    actor: { userId: "maya", name: "Maya", role: "x" },
    allowedProjectIds: [],
    _perm: { actions },
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  signIn(MANAGER);
  api.listMembers.mockResolvedValue({ members: [], nextCursor: null });
  api.listInvitations.mockResolvedValue({ invitations: [], nextCursor: null });
  api.listClients.mockResolvedValue({ clients: [{ id: "acme", name: "Acme" }], nextCursor: null });
  api.listProjects.mockResolvedValue({ projects: [{ id: "p1", name: "Brand film", clientId: "acme" }], nextCursor: null });
  api.getTeamDashboard.mockResolvedValue(
    answer([person("priya", "Priya", { overdue: 7 }), person("omar", "Omar", { inactive: true, lastActivityAt: null, role: "scriptwriter" })]),
  );
  api.getTeamPerson.mockResolvedValue({
    person: person("priya", "Priya", { overdue: 7 }),
    tasks: [
      { id: "t1", title: "Cut the hero", projectId: "p1", projectName: "Brand film", status: "Doing", category: "in_progress", priority: "high", dueAt: "2020-01-01T23:59:59Z" },
    ],
    tasksNextCursor: null,
    deliverables: [{ id: "d1", name: "Teaser", projectId: "p1", projectName: "Brand film", status: "approved", deliveredAt: null }],
    deliverablesNextCursor: null,
  });
});

const open = (search = "?tab=workload") => {
  const onUrlUpdate = vi.fn();
  const view = renderWithTooltips(
    <NuqsTestingAdapter searchParams={search} onUrlUpdate={onUrlUpdate} hasMemory>
      <TeamRoute />
    </NuqsTestingAdapter>,
  );
  return { ...view, address: () => onUrlUpdate.mock.calls.at(-1)?.[0].queryString as string | undefined };
};
const lastAsked = () => api.getTeamDashboard.mock.calls.at(-1)![0];
const csv = () => new URL((screen.getByRole("link", { name: "Export CSV" }) as HTMLAnchorElement).href);

describe("the workload tab", () => {
  it("is reached from the page, and only by someone who may see workloads", async () => {
    const { address } = open("");
    const tab = await screen.findByRole("tab", { name: "Workload" });
    expect(api.getTeamDashboard).not.toHaveBeenCalled();
    fireEvent.mouseDown(tab, { button: 0 });
    expect(await screen.findByText("Priya")).toBeDefined();
    expect(address()).toBe("?tab=workload");

    cleanup();
    api.getTeamDashboard.mockClear();
    signIn(MANAGER.filter((action) => action !== "view_team_workload"));
    open();
    expect(await screen.findByRole("heading", { name: "Members" })).toBeDefined();
    expect(screen.queryByRole("tab", { name: "Workload" })).toBeNull();
    expect(api.getTeamDashboard).not.toHaveBeenCalled();
  });

  it("reads the new dashboard, never the old one, billing or payouts", async () => {
    open();
    await screen.findByText("Priya");
    expect(lastAsked()).toEqual({ sort: "name", direction: "asc" });
    for (const call of ["getWorkload", "getWorkloadCsvUrl", "getWorkspaceBilling", "getPayoutSummary"] as const) {
      expect(api[call]).not.toHaveBeenCalled();
    }
  });

  it("shows each person's numbers, and in words who is inactive", async () => {
    open();
    const row = (await screen.findByText("Priya")).closest("tr")!;
    const cells = within(row).getAllByRole("cell").map((cell) => cell.textContent);
    expect(cells.slice(1)).toEqual(["Editor", "2", "1", "7", "0", "3", "5", "3 hours ago"]);
    expect(within(screen.getByText("Omar").closest("tr")!).getByText("Never")).toBeDefined();
    expect(within(screen.getByText("Omar").closest("tr")!).getByText("Inactive")).toBeDefined();
  });

  it("shows no address, rate or payout, even one that was sent", async () => {
    const { container } = open("?tab=workload&person=priya");
    await screen.findByText("Cut the hero");
    for (const secret of ["@", "leak", "987", "9,876", "876", "8,765", "$"]) {
      expect(document.body.innerHTML, secret).not.toContain(secret);
    }
    expect(container.textContent).not.toMatch(/\b(rate|payout|earn|email)/i);
  });

  it("filters by an alert that somebody has, and by it again to stop", async () => {
    const { address } = open();
    const overdue = await screen.findByRole("button", { name: "Overdue: 1 person" });
    expect(overdue.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("button", { name: /Due soon/ })).toBeNull();
    fireEvent.click(overdue);
    await waitFor(() => expect(lastAsked()).toEqual({ alert: "overdue", sort: "name", direction: "asc" }));
    expect(address()).toBe("?tab=workload&alert=overdue");
    expect(screen.getByRole("button", { name: "Overdue: 1 person" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Overdue: 1 person" }));
    await waitFor(() => expect(address()).toBe("?tab=workload"));
  });

  it("filters by role, project and client, sorts, and exports exactly that", async () => {
    open("?tab=workload&alert=inactive");
    await screen.findByText("Priya");
    chooseValue(screen.getByLabelText("Role"), "scriptwriter");
    openList(screen.getByLabelText("Project"));
    await screen.findByRole("option", { name: "Brand film" });
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    chooseValue(screen.getByLabelText("Project"), "p1");
    openList(screen.getByLabelText("Client"));
    await screen.findByRole("option", { name: "Acme" });
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    chooseValue(screen.getByLabelText("Client"), "acme");
    chooseValue(screen.getByLabelText("Sort by"), "workload");
    const filters = { role: "scriptwriter", projectId: "p1", clientId: "acme", alert: "inactive", sort: "workload", direction: "desc" };
    await waitFor(() => expect(lastAsked()).toEqual(filters));
    expect(csv().pathname).toBe("/api/v1/workspace/team-dashboard/export.csv");
    expect(Object.fromEntries(csv().searchParams)).toEqual(filters);
    chooseValue(screen.getByLabelText("Order"), "asc");
    await waitFor(() => expect(lastAsked()).toEqual({ ...filters, direction: "asc" }));
  });

  it("asks for the next people with the cursor and the same filters", async () => {
    api.getTeamDashboard.mockImplementation(({ cursor }: { cursor?: string }) =>
      Promise.resolve(cursor ? answer([person("zoe", "Zoe")]) : answer([person("priya", "Priya")], { nextCursor: "c1" })),
    );
    open("?tab=workload&role=editor");
    await screen.findByText("Priya");
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText("Zoe")).toBeDefined();
    expect(lastAsked()).toEqual({ role: "editor", sort: "name", direction: "asc", cursor: "c1" });
  });

  it("offers to clear filters that nobody matches", async () => {
    api.getTeamDashboard.mockResolvedValue(answer([]));
    const { address } = open("?tab=workload&role=editor");
    expect(await screen.findByText("Nobody matches these filters.")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(address()).toBe("?tab=workload"));
  });

  it("can be asked for again, with none of the server's words", async () => {
    api.getTeamDashboard.mockRejectedValueOnce(new ApiClientError(500, "INTERNAL", "relation tasks"));
    open();
    expect((await screen.findByRole("alert")).textContent).toContain("Could not load the workload.");
    expect(document.body.textContent).not.toContain("relation");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Priya")).toBeDefined();
  });

  it("is a list of rows on a narrow screen, with what is wrong in words", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    open();
    const row = await screen.findByRole("button", { name: /Priya/ });
    expect(row.textContent).toMatch(/7 overdue/);
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("one person's work", () => {
  it("opens from the row, in the address, and closes", async () => {
    const { address } = open();
    fireEvent.click((await screen.findByText("Priya")).closest("tr")!);
    const panel = await screen.findByRole("complementary", { name: "Priya" });
    expect(address()).toBe("?tab=workload&person=priya");
    expect(api.getTeamPerson.mock.calls[0]!.slice(0, 2)).toEqual(["priya", {}]);
    const task = await within(panel).findByRole("link", { name: /Cut the hero/ });
    expect(task.getAttribute("href")).toBe("/tasks?project=p1&task=t1");
    expect(task.textContent).toMatch(/Doing/);
    expect(task.textContent).toMatch(/overdue/);
    expect(within(panel).getByText(/Teaser/)).toBeDefined();
    expect(within(panel).getByText("Approved")).toBeDefined();
    fireEvent.click(within(panel).getByRole("button", { name: "Close Priya" }));
    await waitFor(() => expect(address()).toBe("?tab=workload"));
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("opens with the keyboard", async () => {
    open();
    fireEvent.keyDown((await screen.findByText("Omar")).closest("tr")!, { key: "Enter" });
    await waitFor(() => expect(api.getTeamPerson.mock.calls[0]![0]).toBe("omar"));
  });

  it("changes nothing: there is nothing in it to press but links, more and close", async () => {
    open("?tab=workload&person=priya");
    const panel = await screen.findByRole("complementary");
    await within(panel).findByText("Cut the hero");
    expect(within(panel).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["Close Priya"]);
  });

  it("asks for more tasks and more videos each with its own cursor", async () => {
    const first = await api.getTeamPerson();
    api.getTeamPerson.mockReset();
    api.getTeamPerson.mockImplementation((_id: string, query: { tasksCursor?: string; deliverablesCursor?: string }) => {
      if (query.tasksCursor) return Promise.resolve({ ...first, tasks: [{ ...first.tasks[0], id: "t2", title: "Grade" }], deliverablesNextCursor: "d-2" });
      if (query.deliverablesCursor) return Promise.resolve({ ...first, deliverables: [{ ...first.deliverables[0], id: "d2", name: "Trailer" }] });
      return Promise.resolve({ ...first, tasksNextCursor: "t-2", deliverablesNextCursor: "d-2" });
    });
    open("?tab=workload&person=priya");
    fireEvent.click(await screen.findByRole("button", { name: "More tasks" }));
    expect(await screen.findByText("Grade")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "More videos" }));
    expect(await screen.findByText("Trailer")).toBeDefined();
    expect(screen.getByText("Cut the hero")).toBeDefined();
    expect(screen.getByText("Teaser")).toBeDefined();
    expect(api.getTeamPerson.mock.calls.map(([, query]) => query)).toEqual([{}, { tasksCursor: "t-2" }, { deliverablesCursor: "d-2" }]);
  });

  it("leaves out what matters least beside the panel, and says when in short", async () => {
    open("?tab=workload&person=priya");
    await screen.findByRole("complementary", { name: "Priya" });
    const table = screen.getByRole("grid", { name: "Workload of the team" });
    const heads = within(table).getAllByRole("columnheader").map((head) => head.textContent);
    expect(heads).not.toContain("Due soon");
    expect(heads).not.toContain("Delivered this week");
    expect(heads.at(-1)).toBe("Last active");
    expect(table.textContent).toMatch(/\d+[mhd] ago/);
  });

  it("keeps every number from 1024 to 1279px, where the panel lies over the page", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: Number(/min-width: (\d+)px/.exec(query)?.[1]) <= 1100,
      addEventListener() {},
      removeEventListener() {},
    }));
    open("?tab=workload&person=priya");
    await screen.findByRole("dialog", { name: "Priya" });
    const heads = within(screen.getByRole("grid", { name: "Workload of the team", hidden: true }))
      .getAllByRole("columnheader", { hidden: true })
      .map((head) => head.textContent);
    expect(heads).toEqual(expect.arrayContaining(["Due soon", "Delivered this week"]));
  });

  it("says so when the person is not there, and names nobody", async () => {
    api.getTeamPerson.mockRejectedValue(new ApiClientError(404, "NOT_FOUND", "Not found."));
    open("?tab=workload&person=gone");
    expect(await screen.findByText("This page is not available to you.")).toBeDefined();
  });
});
