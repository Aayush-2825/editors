/** The client's home: what waits for them, their folders and projects, the final files (DESIGN_SYSTEM 6.7). */
import * as React from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PortalFrame } from "@/components/portal/portal-frame";
import { PortalHome } from "@/components/portal/portal-home";
import { unnamed } from "./names";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  api: { getPortalContext: vi.fn(), getPortalHierarchy: vi.fn(), getMe: vi.fn(), listPortalScripts: vi.fn() },
  hasActiveSession: vi.fn(),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks.api } };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/auth-client", () => ({
  hasActiveSession: mocks.hasActiveSession,
  authClient: {
    signOut: vi.fn(),
    getSession: async () => ({ data: (await mocks.hasActiveSession()) ? { user: { id: "u1" } } : null, error: null }),
  },
  getApiBaseUrl: () => "",
}));

const { api } = mocks;
interface Video {
  id: string;
  project?: string;
  status?: string;
  waits?: boolean;
  due?: string | null;
  actions?: string[];
}
const pageOf = (videos: Video[], extra = {}) => ({
  workspace: { id: "w", name: "Studio", slug: "studio", status: "active" },
  client: { id: "c", name: "Northstar", company: null },
  projects: [],
  deliverables: videos.map(({ id, project = "p1", status = "awaiting_review" }) => ({
    id, projectId: project, name: `Film ${id}`, folderName: null, status, deliveredAt: null, versionCount: 1,
    currentVersion: { id: `v-${id}`, versionNumber: 2, reviewStatus: status }, _perm: { actions: ["view"] },
  })),
  versions: videos.map(({ id, waits = false, due = null, actions = [] }) => ({
    id: `v-${id}`, deliverableId: id, versionNumber: 2, processingStatus: "ready", posterUrl: null,
    openRequest: waits ? { id: `r-${id}`, message: null, dueAt: due, requestedBy: null } : null,
    _perm: { actions: ["view", ...(waits ? ["approve"] : []), ...actions] },
  })),
  nextCursor: null,
  ...extra,
});
const TREE = {
  client: { id: "c", name: "Northstar" },
  containers: [
    { id: "f1", parentId: null, name: "Spring", counts: { containers: 1, projects: 1 } },
    { id: "f2", parentId: "f1", name: "Social", counts: { containers: 0, projects: 1 } },
  ],
  projects: [
    { id: "p1", containerId: null, name: "Launch film", status: "active", dueAt: "2999-01-04T23:59:59Z", counts: { videos: 3 } },
    { id: "p2", containerId: "f2", name: "Reels", status: "active", dueAt: null, counts: { videos: 1 } },
  ],
};

const onUrlUpdate = vi.fn();
const mount = async (videos: Video[], search = "") => {
  api.getPortalContext.mockResolvedValue(pageOf(videos));
  renderWithTooltips(
    <NuqsTestingAdapter searchParams={search} onUrlUpdate={onUrlUpdate} hasMemory>
      <PortalFrame><PortalHome /></PortalFrame>
    </NuqsTestingAdapter>,
  );
  await waitFor(() => expect(screen.queryByRole("status", { name: "Loading" })).toBeNull());
};
const press = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.hasActiveSession.mockResolvedValue(true);
  api.getMe.mockResolvedValue({ user: { name: "Nadia", email: "n@x.test" } });
  api.getPortalHierarchy.mockResolvedValue(TREE);
  api.listPortalScripts.mockResolvedValue({ scripts: [], nextCursor: null });
});
afterEach(cleanup);

describe("what waits for the client", () => {
  it("leads with the most urgent one, and lists the others by when they are due", async () => {
    await mount([
      { id: "a", waits: true },
      { id: "b", waits: true, due: "2999-03-01T23:59:59Z" },
      { id: "c", waits: true, due: "2999-02-01T23:59:59Z" },
      // Someone else was asked about this one.
      { id: "d" },
    ]);
    const hero = within(screen.getByRole("region", { name: "Ready for your review" }));
    expect(hero.getByRole("heading", { name: "Film c" })).toBeDefined();
    expect(hero.getByText("Launch film")).toBeDefined();
    expect(hero.getByText("Due 1 Feb 2999")).toBeDefined();
    expect(hero.getByRole("link", { name: "Watch & review" }).getAttribute("href")).toBe("/portal/videos/v-c");
    const others = within(screen.getByRole("list", { name: "Also waiting on you" })).getAllByRole("link");
    expect(others.map((link) => link.getAttribute("href"))).toEqual(["/portal/videos/v-b", "/portal/videos/v-a"]);
  });

  it("has one primary action, and none when nothing waits", async () => {
    await mount([{ id: "a", status: "in_preparation" }]);
    expect(await screen.findByRole("heading", { name: "You're all caught up" })).toBeDefined();
    expect(screen.queryByRole("link", { name: "Watch & review" })).toBeNull();
  });
});

it("does not say there is nothing to do while a script is in review", async () => {
  api.listPortalScripts.mockResolvedValue({
    scripts: [{ id: "s-v1", title: "Pilot", project: null, versionNumber: 1, reviewStatus: "awaiting_review", publishedAt: "2026-12-22T10:00:00Z" }],
    nextCursor: null,
  });
  await mount([{ id: "a", status: "in_preparation" }]);
  expect(await screen.findByRole("heading", { name: "A script is in review" })).toBeDefined();
  expect(screen.queryByRole("heading", { name: "You're all caught up" })).toBeNull();
  expect(screen.getByRole("link", { name: "Read the script" }).getAttribute("href")).toBe("/portal/scripts/s-v1");
});

it("gives every control of the page a name", async () => {
  await mount([{ id: "a", waits: true }, { id: "b", waits: true }]);
  expect(unnamed()).toEqual([]);
});

describe("folders and projects", () => {
  it("leaves each row's icon at its own size, and lights it from the row", async () => {
    await mount([{ id: "a" }]);
    for (const name of [/Spring/, /Launch film/]) {
      const row = screen.getByRole("button", { name });
      expect(row.className.split(" ")).toContain("group/ic");
      const holder = row.querySelector("[data-codec-icon]")!.parentElement!;
      expect(holder.className.split(" ")).toContain("[&>.lucide]:size-4");
      expect(holder.className.split(" ")).not.toContain("[&>svg]:size-4");
    }
  });

  it("counts what is approved, in words", async () => {
    await mount([{ id: "a", status: "approved" }, { id: "b", status: "delivered" }, { id: "c" }]);
    expect(screen.getByRole("button", { name: /Launch film/ }).textContent).toContain("2 of 3 approved · Due 4 Jan 2999");
    expect(screen.getByRole("button", { name: /Spring/ }).textContent).toContain("1 folder, 1 project");
    expect(document.body.textContent).not.toContain("%");
  });

  it("reads every page, so a waiting video on a later one is featured and counted", async () => {
    api.getPortalContext.mockImplementation(async (_slug: unknown, page: { cursor?: string } = {}) =>
      page.cursor ? pageOf([{ id: "b", waits: true }]) : pageOf([{ id: "a", status: "approved" }], { nextCursor: "n" }),
    );
    renderWithTooltips(<NuqsTestingAdapter><PortalFrame><PortalHome /></PortalFrame></NuqsTestingAdapter>);
    expect(await screen.findByRole("heading", { name: "Film b" })).toBeDefined();
    expect(screen.getByRole("button", { name: /Launch film/ }).textContent).toContain("1 of 2 approved");
  });

  it("goes down to every video and back up, in the address", async () => {
    await mount([{ id: "a" }, { id: "z", project: "p2", status: "in_preparation" }]);
    await press(/Spring/);
    const update = { queryString: "?folder=f1", options: expect.objectContaining({ history: "push" }) };
    await waitFor(() => expect(onUrlUpdate).toHaveBeenLastCalledWith(expect.objectContaining(update)));
    expect(screen.queryByRole("heading", { name: "You're all caught up" })).toBeNull();
    await press(/Social/);
    await press(/Reels/);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Reels" }));
    expect(within(screen.getByRole("list", { name: "Videos of Reels" })).getByRole("link").getAttribute("href")).toBe("/portal/videos/v-z");
    const above = within(screen.getByRole("navigation", { name: "Folders above" }));
    expect(above.getAllByRole("button").map((button) => button.textContent)).toEqual(["All projects", "Spring", "Social"]);
    await press("Spring");
    expect(screen.getByRole("heading", { name: "Spring" })).toBeDefined();
    await press("All projects");
    expect(screen.getByRole("heading", { name: "Your projects" })).toBeDefined();
  });

  it.each(["?folder=gone", "?project=gone"])("says that %s is not theirs", async (search) => {
    await mount([{ id: "a" }], search);
    expect(screen.getByRole("heading", { name: "This folder is not available to you" })).toBeDefined();
    await press("All projects");
    expect(screen.getByRole("heading", { name: "Your projects" })).toBeDefined();
  });
});

describe("the page as a whole", () => {
  it("lists the final files by the same rule as everywhere", async () => {
    await mount([{ id: "a", status: "delivered", actions: ["download"] }, { id: "b", status: "approved" }]);
    const rows = within(screen.getByRole("list", { name: "Approved and delivered" })).getAllByRole("listitem");
    expect(within(rows[0]!).getByRole("button", { name: "Download Film a" })).toBeDefined();
    expect(rows[1]!.textContent).toContain("Not delivered yet");
  });

  it("shows whose portal it is, and who is signed in", async () => {
    await mount([]);
    expect(await screen.findByText("Studio")).toBeDefined();
    expect(screen.getByText("Northstar")).toBeDefined();
    expect(screen.getByRole("button", { name: "Account menu" })).toBeDefined();
  });

  it("says in neutral words that the studio is read-only, and nothing of a late payment", async () => {
    api.getPortalContext.mockResolvedValue(pageOf([]));
    const status = (value: string) => ({ workspace: { id: "w", name: "Studio", slug: "studio", status: value } });
    for (const [value, shown] of [["read_only", true], ["past_due", false]] as const) {
      await mount([]);
      cleanup();
      api.getPortalContext.mockResolvedValue(pageOf([], status(value)));
      renderWithTooltips(<NuqsTestingAdapter><PortalFrame><PortalHome /></PortalFrame></NuqsTestingAdapter>);
      await screen.findByText("Studio");
      expect(Boolean(screen.queryByText("This workspace is read-only right now. You can still watch."))).toBe(shown);
      expect(document.body.textContent).not.toMatch(/billing|payment|past due/i);
      cleanup();
    }
  });

  it("asks for a sign-in instead of failing", async () => {
    mocks.hasActiveSession.mockResolvedValue(false);
    await mount([]);
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/sign-in?redirect=/portal");
    expect(api.getPortalContext).not.toHaveBeenCalled();
  });

  it("can be tried again after a failure, in its own words", async () => {
    api.getPortalHierarchy.mockRejectedValueOnce(new Error("server words"));
    await mount([{ id: "a", waits: true }]);
    expect((await screen.findByRole("alert")).textContent).toContain("Your videos could not be loaded.");
    await press("Try again");
    expect(await screen.findByRole("heading", { name: "Ready for your review" })).toBeDefined();
  });
});
