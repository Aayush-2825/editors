/** Home (HUB-PLAN B8b, D2, D3): the widgets the server gives a role, and nothing of anybody else's. */
import * as React from "react";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceHomeClient } from "@/components/home/workspace-home-client";
import { ApiClientError } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  api: {
    getCurrentWorkspace: vi.fn(),
    getHome: vi.fn(),
    getReviewQueue: vi.fn(),
    getMe: vi.fn(),
    listPlatformWorkspaces: vi.fn(),
    createAuthHandoff: vi.fn(),
    getWorkload: vi.fn(),
    getDashboardLayout: vi.fn(),
    getPayoutSummary: vi.fn(),
    getWorkspaceBilling: vi.fn(),
    listAuditLogs: vi.fn(),
  },
  hasActiveSession: vi.fn(),
  router: { push: vi.fn(), replace: vi.fn() },
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks.api } };
});
vi.mock("@/lib/auth-client", () => ({
  hasActiveSession: mocks.hasActiveSession,
  getApiBaseUrl: () => "http://localhost:4000",
  getRootDomain: () => "localhost",
  authClient: {},
}));
vi.mock("next/navigation", () => ({ useRouter: () => mocks.router, usePathname: () => "/" }));
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(cleanup);

const { api, router } = mocks;
const LEAK = { email: "leak@people.test", rateCents: 987654, currency: "USD" };
const person = (userId: string, name: string, extra = {}) => ({
  userId, name, role: "editor", inProgress: 1, inReview: 0, overdue: 0, dueSoon: 0, deliveredThisWeek: 0, workload: 1,
  inactive: false, lastActivityAt: new Date(Date.now() - 4 * 86_400_000).toISOString(), ...LEAK, ...extra,
});
const task = (taskId: string, title: string, dueAt: string | null = null) => ({ taskId, title, projectId: "p1", projectName: "Brand film", dueAt });
const days = Array.from({ length: 14 }, (_, i) => ({ date: `2026-12-${String(i + 1).padStart(2, "0")}`, count: i === 13 ? 4 : i === 12 ? 1 : 0 }));

const summary = {
  people: 5, inProgress: 11, inReview: 12, overdue: 13, dueSoon: 14, deliveredThisWeek: 15, workload: 23,
  alerts: { overdue: 1, due_soon: 1, inactive: 1 },
};
const MANAGER = [
  { type: "needs_attention", size: "full", data: { overdue: [person("priya", "Priya", { overdue: 7 })], inactive: [person("omar", "Omar", { inactive: true })] } },
  { type: "kpi_summary", size: "full", data: summary },
  { type: "team_table", size: "full", data: { people: [person("priya", "Priya"), person("zoe", "Zoe")], total: 12 } },
  { type: "upload_cadence", size: "half", data: { days } },
];
const STORAGE = { type: "storage_meter", size: "half", data: { usedBytes: 200e9, quotaBytes: 800e9, burstBytes: 880e9 } };
const EARNINGS = { type: "my_earnings", size: "half", data: { owedNowCents: 120050, approvedThisMonthCents: 30000, totalEarnedCents: 1500000 } };
const MAKER = [
  { type: "clips_needing_revision", size: "full", data: { tasks: [task("t1", "Fix the intro")] } },
  { type: "due_this_week", size: "half", data: { tasks: [task("t2", "Cut the hero", "2020-01-01T23:59:59Z")] } },
  { type: "my_tasks", size: "full", data: { ...person("me", "Eli", { workload: 2 }), tasks: [task("t3", "Grade")] } },
];

function signIn(actions: string[], widgets: object[]) {
  api.getCurrentWorkspace.mockResolvedValue({
    workspace: { id: "w", name: "Starship", slug: "starship", status: "active" },
    actor: { userId: "me", name: "Eli", role: "x" },
    allowedProjectIds: [],
    _perm: { actions },
  });
  api.getHome.mockResolvedValue({ widgets });
}
const OWNER_CAN = ["view_studio", "view_team", "view_team_workload", "view_billing", "view_payouts"];
// `view_payouts` too: a manager may open Payouts, but has no earnings of their own.
const MANAGER_CAN = ["view_studio", "view_team", "view_team_workload", "view_payouts"];
const EDITOR_CAN = ["view_studio", "view_payouts"];

beforeEach(() => {
  vi.resetAllMocks();
  mocks.hasActiveSession.mockResolvedValue(true);
  api.getReviewQueue.mockResolvedValue({
    items: [{
      deliverableId: "d1", name: "Teaser", projectId: "p1", projectName: "Brand film", client: null, assignee: null, dueAt: null,
      waitingOn: "team", waitingSince: null, version: { id: "v1", versionNumber: 2, posterUrl: null },
    }],
    counts: { needs_review: 6 },
    facets: { assignees: [], clients: [] },
    nextCursor: null,
  });
});

const open = () => renderWithTooltips(<WorkspaceHomeClient mode="tenant" />);
const headings = () => screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);
const loaded = () => screen.findAllByRole("heading", { level: 2 });
const section = (name: string) => within(screen.getByRole("region", { name }));

describe("what each role sees", () => {
  it("an owner: the team, what waits for review, and the storage", async () => {
    signIn(OWNER_CAN, [...MANAGER, STORAGE]);
    open();
    await loaded();
    expect(headings()).toEqual(["Needs attention", "Team at a glance", "Waiting on review", "Team", "Uploads in 14 days", "Storage"]);
    expect(section("Storage").getByRole("meter").getAttribute("aria-valuenow")).toBe("25");
    expect(section("Storage").getByText(/200 GB of 800 GB/)).toBeDefined();
  });

  it("a manager: the same without the storage", async () => {
    signIn(MANAGER_CAN, MANAGER);
    open();
    await loaded();
    expect(headings()).toEqual(["Needs attention", "Team at a glance", "Waiting on review", "Team", "Uploads in 14 days"]);
  });

  it("an editor: their own work, and earnings of their own", async () => {
    signIn(EDITOR_CAN, [...MAKER, MANAGER[3]!, EARNINGS]);
    open();
    await loaded();
    expect(headings()).toEqual(["Changes to make", "Due this week", "Waiting on review", "My tasks", "Uploads in 14 days", "My earnings"]);
    expect(section("My earnings").getByText("1,200.50")).toBeDefined();
    expect(section("My earnings").getByRole("link", { name: "Payouts" }).getAttribute("href")).toBe("/payouts");
    expect(api.getReviewQueue.mock.calls[0]![0]).toMatchObject({ view: "needs_review", assigneeId: "me" });
  });

  it("no earnings where the server sends none", async () => {
    signIn(EDITOR_CAN, MAKER);
    open();
    await loaded();
    expect(screen.queryByText(/earn|owed|payout/i)).toBeNull();
  });

  it("a kind of widget this app does not know is left out", async () => {
    signIn(MANAGER_CAN, [{ type: "recent_activity", size: "full", data: { secret: "x" } }, MANAGER[1]!]);
    open();
    await loaded();
    expect(headings()).toEqual(["Team at a glance", "Waiting on review"]);
  });
});

describe("what must not be seen", () => {
  it("storage and earnings stay hidden from who may not see them, even were they sent", async () => {
    signIn(MANAGER_CAN, [...MANAGER, STORAGE, EARNINGS]);
    open();
    await loaded();
    expect(screen.queryByRole("meter")).toBeNull();
    expect(document.body.textContent).not.toMatch(/storage|\bGB\b|earn|owed|1,200/i);
    cleanup();
    // The storage is the owner's to see; earnings are not theirs either.
    signIn(OWNER_CAN, [...MANAGER, STORAGE, EARNINGS]);
    open();
    await loaded();
    expect(screen.getByRole("meter")).toBeDefined();
    expect(document.body.textContent).not.toMatch(/earn|owed|1,200/i);
  });

  it.each([["owner", OWNER_CAN, [...MANAGER, STORAGE]], ["manager", MANAGER_CAN, MANAGER], ["editor", EDITOR_CAN, MAKER]] as const)(
    "%s: no address or rate, and nothing but Home and the review queue is asked for",
    async (_role, can, widgets) => {
      signIn([...can], [...widgets]);
      open();
      await loaded();
      await screen.findByText("Teaser v2");
      for (const secret of ["@", "leak", "9,876", "987654", "$"]) expect(document.body.innerHTML, secret).not.toContain(secret);
      for (const call of ["getWorkload", "getDashboardLayout", "getPayoutSummary", "getWorkspaceBilling", "listAuditLogs"] as const) {
        expect(api[call]).not.toHaveBeenCalled();
      }
    },
  );
});

describe("the widgets", () => {
  it("lead from who needs attention to their work, three at most", async () => {
    const many = ["A", "B", "C", "D"].map((name) => person(name, `Person ${name}`, { overdue: 2 }));
    signIn(MANAGER_CAN, [{ ...MANAGER[0], data: { overdue: many, inactive: [many[0]] } }]);
    open();
    await loaded();
    const attention = section("Needs attention");
    expect(attention.getAllByRole("listitem")).toHaveLength(3);
    expect(attention.getByRole("link", { name: "View all" }).getAttribute("href")).toBe("/team?tab=workload&alert=overdue");
    fireEvent.click(attention.getByRole("button", { name: /Person A/ }));
    expect(router.push).toHaveBeenCalledWith("/team?tab=workload&person=A");
  });

  it("say that all is clear when nobody needs it", async () => {
    signIn(MANAGER_CAN, [{ ...MANAGER[0], data: { overdue: [], inactive: [] } }]);
    open();
    expect(await screen.findByText("All clear: nobody is late or inactive.")).toBeDefined();
  });

  it("show the numbers of the server as they came", async () => {
    signIn(MANAGER_CAN, [MANAGER[1]!]);
    open();
    await loaded();
    const terms = section("Team at a glance").getAllByRole("term").map((term) => term.textContent);
    const values = section("Team at a glance").getAllByRole("definition").map((value) => value.textContent);
    expect(Object.fromEntries(terms.map((term, i) => [term, values[i]]))).toEqual({
      People: "5", "In progress": "11", "In review": "12", Overdue: "13", "Due soon": "14", "Delivered this week": "15",
    });
  });

  it("open the team from the table, and all of it", async () => {
    signIn(MANAGER_CAN, [MANAGER[2]!]);
    open();
    await loaded();
    expect(section("Team").getByRole("link", { name: "View all" }).getAttribute("href")).toBe("/team?tab=workload");
    fireEvent.click(section("Team").getByText("Zoe").closest("tr")!);
    expect(router.push).toHaveBeenCalledWith("/team?tab=workload&person=zoe");
  });

  it("ask somebody who is alone to invite the team", async () => {
    signIn(MANAGER_CAN, [{ ...MANAGER[2], data: { people: [person("me", "Eli")], total: 1 } }]);
    open();
    expect((await screen.findByRole("link", { name: "Invite your team" })).getAttribute("href")).toBe("/team");
  });

  it("lead from a task to the task, and say when it is late", async () => {
    signIn(EDITOR_CAN, MAKER);
    open();
    const row = await screen.findByRole("link", { name: /Cut the hero/ });
    expect(row.getAttribute("href")).toBe("/tasks?project=p1&task=t2");
    expect(row.textContent).toMatch(/overdue/);
    expect(section("My tasks").getByRole("link", { name: "View all" }).getAttribute("href")).toBe("/tasks?assignee=me");
  });

  it("say so in one line when there is no work", async () => {
    signIn(EDITOR_CAN, MAKER.map((widget) => ({ ...widget, data: { ...widget.data, tasks: [] } })));
    open();
    expect(await screen.findByText("No changes to make.")).toBeDefined();
    expect(screen.getByText("Nothing is due this week.")).toBeDefined();
    expect(screen.getByText("No open tasks.")).toBeDefined();
  });

  it("take the whole row when nothing stands beside them", async () => {
    const isWide = (title: string) => {
      const heading = screen.getByRole("heading", { name: title });
      const cell = [...document.querySelector(".lg\\:grid-cols-2")!.children].find((child) => child.contains(heading))!;
      return cell.classList.contains("lg:col-span-2");
    };
    signIn(MANAGER_CAN, MANAGER);
    open();
    await loaded();
    expect(isWide("Uploads in 14 days")).toBe(true);
    cleanup();
    signIn(OWNER_CAN, [...MANAGER, STORAGE]);
    open();
    await loaded();
    expect(["Uploads in 14 days", "Storage"].map(isWide)).toEqual([false, false]);
    cleanup();
    // What is sent but not shown is no neighbour.
    signIn(MANAGER_CAN, [...MANAGER, STORAGE]);
    open();
    await loaded();
    expect(isWide("Uploads in 14 days")).toBe(true);
    cleanup();
    signIn(EDITOR_CAN, MAKER);
    open();
    await loaded();
    expect(["Due this week", "Waiting on review", "My tasks"].map(isWide)).toEqual([false, false, true]);
  });

  describe("of the uploads", () => {
    /** Fourteen days up to Friday 25 December 2026, as the server sends them. */
    const until25 = (counts: Record<string, number>) => ({
      type: "upload_cadence",
      size: "half",
      data: {
        days: Array.from({ length: 14 }, (_, index) => {
          const date = `2026-12-${12 + index}`;
          return { date, count: counts[date] ?? 0 };
        }),
      },
    });
    const calendar = async (counts: Record<string, number>) => {
      signIn(MANAGER_CAN, [until25(counts)]);
      open();
      return within(await screen.findByRole("table", { name: "Uploads by day" }));
    };
    const day = (table: ReturnType<typeof within>, name: string) =>
      table.getAllByRole("cell").find((cell: HTMLElement) => cell.textContent?.startsWith(name))!;
    const shade = (cell: HTMLElement) => /bg-[a-z]+(-\d)?/.exec(cell.innerHTML)?.[0];

    it("stand under their weekday, a week a row", async () => {
      const table = await calendar({ "2026-12-25": 3 });
      expect(table.getAllByRole("columnheader").slice(1).map((head) => head.textContent)).toEqual([
        "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
      ].map((name) => expect.stringContaining(name)));
      const rows = table.getAllByRole("row").slice(1);
      expect(rows.map((row) => within(row).getByRole("rowheader").textContent)).toEqual(["7 Dec", "14 Dec", "21 Dec"]);
      // The 12th is a Saturday and the 25th a Friday; there is nothing before or after them.
      const texts = (row: HTMLElement) => within(row).getAllByRole("cell").map((cell) => cell.textContent);
      expect(texts(rows[0]!)).toEqual(["", "", "", "", "", "12 Dec: 0", "13 Dec: 0"]);
      expect(texts(rows[2]!)).toEqual(["21 Dec: 0", "22 Dec: 0", "23 Dec: 0", "24 Dec: 0", "25 Dec: 3", "", ""]);
    });

    it("are darker for few than for many, however few the most is", async () => {
      const quiet = await calendar({ "2026-12-22": 1 });
      expect(shade(day(quiet, "22 Dec"))).toBe("bg-viz-2");
      expect(shade(day(quiet, "23 Dec"))).not.toMatch(/viz/);
      cleanup();
      const busy = await calendar({ "2026-12-22": 1, "2026-12-23": 12, "2026-12-24": 6 });
      expect(["22 Dec", "24 Dec", "23 Dec"].map((name) => shade(day(busy, name)))).toEqual(["bg-viz-2", "bg-viz-3", "bg-viz-5"]);
    });

    it("say the number of a day that is tapped, where a finger opens no tooltip", async () => {
      await calendar({ "2026-12-25": 3 });
      const tap = (date: string) => fireEvent.click(document.querySelector(`[data-day="${date}"]`)!);
      const said = () => document.querySelector("[data-tapped-day]")?.textContent;
      expect(said()).toBeUndefined();
      tap("2026-12-25");
      expect(said()).toBe("Fri 25 Dec: 3 uploads");
      tap("2026-12-24");
      expect(said()).toBe("Thu 24 Dec: no uploads");
    });

    it("are small squares, one stop of the keyboard, whose number shows on focus", async () => {
      const table = await calendar({ "2026-12-25": 3 });
      const square = (date: string) => document.querySelector<HTMLElement>(`[data-day="${date}"]`)!;
      expect(square("2026-12-25").className.split(" ")).toContain("size-4.5");
      expect(document.querySelectorAll('[data-day][tabindex="0"]')).toHaveLength(1);
      square("2026-12-25").focus();
      expect((await screen.findByRole("tooltip")).textContent).toBe("Fri 25 Dec: 3 uploads");
      fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
      expect(document.activeElement).toBe(square("2026-12-18"));
      fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
      expect(document.activeElement).toBe(square("2026-12-17"));
      expect(square("2026-12-17").tabIndex).toBe(0);
      expect(table.getAllByRole("row")).toHaveLength(4);
    });

    it("are summed up in words, with the busiest day when there is one", async () => {
      await calendar({ "2026-12-22": 1, "2026-12-23": 4 });
      expect(section("Uploads in 14 days").getByText("5 uploads, most on Wed 23 Dec")).toBeDefined();
      cleanup();
      await calendar({ "2026-12-22": 2, "2026-12-23": 2 });
      expect(section("Uploads in 14 days").getByText("4 uploads")).toBeDefined();
      cleanup();
      await calendar({});
      expect(section("Uploads in 14 days").getByText("No uploads")).toBeDefined();
    });
  });

  it("keep Home when only the review queue fails", async () => {
    api.getReviewQueue.mockRejectedValueOnce(new ApiClientError(500, "INTERNAL", "raw words"));
    signIn(MANAGER_CAN, MANAGER);
    open();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load what waits for review.");
    expect(screen.getByRole("heading", { name: "Team" })).toBeDefined();
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect((await screen.findByRole("link", { name: /Teaser v2/ })).getAttribute("href")).toBe("/projects/p1/videos/v1");
  });
});

describe("who comes to it", () => {
  it("somebody signed out goes to sign in, and nothing is asked for", async () => {
    mocks.hasActiveSession.mockResolvedValue(false);
    open();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/sign-in"));
    expect(api.getCurrentWorkspace).not.toHaveBeenCalled();
    expect(api.getHome).not.toHaveBeenCalled();
  });

  it("a client goes to the portal, and Home is not asked for", async () => {
    signIn(["view"], []);
    open();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/portal"));
    expect(api.getHome).not.toHaveBeenCalled();
  });

  it("a Home that did not load can be asked for again", async () => {
    signIn(MANAGER_CAN, MANAGER);
    api.getHome.mockRejectedValueOnce(new ApiClientError(500, "INTERNAL", "raw words"));
    open();
    expect((await screen.findByRole("alert")).textContent).toContain("Could not load Home.");
    expect(document.body.textContent).not.toContain("raw words");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Team" })).toBeDefined();
  });
});

describe("the studios of somebody, on the root domain", () => {
  const me = (isPlatformAdmin: boolean, memberships: object[]) => ({ user: { id: "me", name: "Eli", email: "eli@people.test", isPlatformAdmin }, memberships });
  const membership = { id: "m1", workspaceId: "w", workspaceName: "Starship", workspaceSlug: "starship", workspaceStatus: "active", role: "editor" };
  const launch = () => renderWithTooltips(<WorkspaceHomeClient mode="control-plane" />);

  it("lists them, each opened with a hand-off", async () => {
    api.getMe.mockResolvedValue(me(false, [membership]));
    api.createAuthHandoff.mockReturnValue(new Promise(() => {}));
    launch();
    const row = await screen.findByRole("button", { name: /Starship/ });
    expect(row.textContent).toMatch(/Editor/);
    fireEvent.click(row);
    expect(api.createAuthHandoff).toHaveBeenCalledWith("starship", "/");
    expect(api.listPlatformWorkspaces).not.toHaveBeenCalled();
    expect(screen.queryByRole("link", { name: "Platform admin" })).toBeNull();
    expect(document.body.innerHTML).not.toContain("@");
  });

  it("gives a platform admin every studio and the console", async () => {
    api.getMe.mockResolvedValue(me(true, []));
    api.listPlatformWorkspaces.mockResolvedValue({ workspaces: [{ id: "w2", name: "Moon", slug: "moon", status: "read_only", memberCount: 3 }] });
    launch();
    expect((await screen.findByRole("button", { name: /Moon/ })).textContent).toMatch(/3 members.*Read-only/);
    expect(screen.getByRole("link", { name: "Platform admin" }).getAttribute("href")).toBe("/admin");
  });

  it("says so when there is none", async () => {
    api.getMe.mockResolvedValue(me(false, []));
    launch();
    expect(await screen.findByText("You are in no studio yet.")).toBeDefined();
    expect(screen.getByRole("link", { name: "Accept an invitation" }).getAttribute("href")).toBe("/accept-invite");
  });
});
