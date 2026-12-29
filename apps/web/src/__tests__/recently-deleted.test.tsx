/** Recently deleted (HUB3b): what can still be brought back, of the workspace and of one project. */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RESTORE_REASONS, restoreErrorCopy } from "@/components/deleted/deleted-api";
import { ProjectDeletedPage } from "@/components/deleted/project-deleted-page";
import { HierarchyContext, type HierarchyContextValue } from "@/components/hierarchy/hierarchy-context";
import { DeletedSettings } from "@/components/settings/deleted-settings";
import { ApiClientError } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({ request: vi.fn(), getProjectWorkspace: vi.fn(), toast: vi.fn(), session: { perm: {} as object | undefined } }));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiRequest: mocks.request, api: { ...actual.api, getProjectWorkspace: mocks.getProjectWorkspace } };
});
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: mocks.toast }) }));
vi.mock("@/components/providers", () => ({
  useWorkspaceSession: () => ({ currentWorkspace: mocks.session.perm && { workspace: { name: "Starship" }, _perm: mocks.session.perm } }),
}));
vi.mock("@/components/studio/app-studio-frame", () => ({ AppStudioFrame: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

const DAY = 86_400_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const item = (kind: string, id: string, name: string, extra: object = {}) => ({
  kind,
  id,
  name,
  deletedAt: inDays(-3.01),
  purgeAfter: inDays(26.5),
  deletedBy: { id: "u1", name: "Priya" },
  ...extra,
});
const ALL = "/api/v1/workspace/deleted";
const MANAGER = { actions: ["view", "view_studio", "manage_projects"] };

/** What the server has, by path without its query. */
const answers: Record<string, unknown> = {};
beforeEach(() => {
  for (const at of Object.keys(answers)) delete answers[at];
  mocks.toast.mockReset();
  mocks.session.perm = MANAGER;
  mocks.request.mockReset().mockImplementation(async (at: string) => answers[at.split("?")[0]!] ?? { items: [], nextCursor: null });
});
afterEach(cleanup);

const list = () => screen.findByRole("list", { name: "Recently deleted" });
const posts = () => mocks.request.mock.calls.filter(([, init]) => init?.method === "POST").map(([at]) => at);
const asked = () => mocks.request.mock.calls.map(([at]) => at as string);

describe("of the workspace", () => {
  it("says what each was, who deleted it and when, and when it goes for good", async () => {
    answers[ALL] = {
      items: [item("project", "p1", "Brand film"), item("project_container", "c1", "Spring", { deletedBy: null, purgeAfter: inDays(0.5) })],
      nextCursor: null,
    };
    renderWithTooltips(<DeletedSettings />);
    expect(screen.getByRole("heading", { level: 1, name: "Recently deleted" })).toBeTruthy();
    const [project, folder] = within(await list()).getAllByRole("listitem");
    expect(project!.textContent).toMatch(/^Brand filmProject · Deleted by Priya 3 days ago · Removed for good in 27 days/);
    expect(project!.querySelectorAll("time")[1]!.title).toBe(
      new Date(inDays(26.5)).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }),
    );
    expect(folder!.textContent).toMatch(/^SpringFolder · Deleted 3 days ago · Removed for good within a day/);
  });

  it("restores a project and a folder, and reads the list again", async () => {
    answers[ALL] = { items: [item("project", "p 1", "Brand film"), item("project_container", "c1", "Spring")], nextCursor: null };
    renderWithTooltips(<DeletedSettings />);
    await list();
    answers[ALL] = { items: [item("project_container", "c1", "Spring")], nextCursor: null };
    fireEvent.click(screen.getByRole("button", { name: "Restore Brand film" }));
    await waitFor(() => expect(screen.queryByText("Brand film")).toBeNull());
    expect(mocks.toast).toHaveBeenCalledWith({ message: "Brand film is back.", tone: "success" });
    // The button that had the focus is gone.
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "Recently deleted" }));
    fireEvent.click(screen.getByRole("button", { name: "Restore Spring" }));
    await waitFor(() => expect(posts()).toEqual(["/api/v1/workspace/projects/p%201/restore", "/api/v1/workspace/hierarchy/containers/c1/restore"]));
  });

  it("asks once, however often it is pressed", async () => {
    answers[ALL] = { items: [item("project", "p1", "Brand film")], nextCursor: null };
    renderWithTooltips(<DeletedSettings />);
    await list();
    let done: (answer: object) => void = () => {};
    mocks.request.mockImplementation((at: string) => (at.endsWith("/restore") ? new Promise((resolve) => (done = resolve)) : Promise.resolve(answers[ALL])));
    const restore = screen.getByRole("button", { name: "Restore Brand film" });
    fireEvent.click(restore);
    fireEvent.click(restore);
    await act(async () => done({}));
    expect(posts()).toHaveLength(1);
  });

  it("goes on a page at a time, also past a page with nothing this person may restore", async () => {
    mocks.request.mockImplementation(async (at: string) =>
      at.includes("cursor=next") ? { items: [item("project", "p1", "Brand film")], nextCursor: null } : { items: [], nextCursor: "next" },
    );
    renderWithTooltips(<DeletedSettings />);
    const more = await screen.findByRole("button", { name: "Load more" });
    expect(screen.queryByText("No deleted projects or folders.")).toBeNull();
    fireEvent.click(more);
    expect(within(await list()).getByText("Brand film")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("says when there is nothing, and when it could not be read", async () => {
    const { unmount } = renderWithTooltips(<DeletedSettings />);
    expect(await screen.findByText("No deleted projects or folders.")).toBeTruthy();
    unmount();
    mocks.request.mockRejectedValue(new TypeError("Failed to fetch"));
    renderWithTooltips(<DeletedSettings />);
    expect(await screen.findByText("Could not load what was deleted.")).toBeTruthy();
    mocks.request.mockResolvedValue({ items: [item("project", "p1", "Brand film")], nextCursor: null });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await list()).toBeTruthy();
  });

  it("is still listed in a workspace that is read-only, and says why nothing can be restored", async () => {
    mocks.session.perm = { actions: ["view", "view_studio"], denied: { manage_projects: "read_only" } };
    answers[ALL] = { items: [item("project", "p1", "Brand film")], nextCursor: null };
    renderWithTooltips(<DeletedSettings />);
    await list();
    expect(screen.getByRole("link", { name: "Recently deleted" }).getAttribute("aria-current")).toBe("page");
    const restore = screen.getByRole("button", { name: "Restore Brand film" });
    fireEvent.click(restore);
    expect(posts()).toEqual([]);
    fireEvent.focus(restore);
    expect((await screen.findByRole("tooltip")).textContent).toContain("This workspace is read-only. Contact your workspace owner.");
  });

  it.each([
    ["someone who does not manage projects", { actions: ["view", "view_studio", "view_team"] }],
    ["nobody known yet", undefined],
  ])("is neither offered to nor asked for by %s", async (_name, perm) => {
    mocks.session.perm = perm;
    renderWithTooltips(<DeletedSettings />);
    await act(async () => {});
    expect(screen.queryByRole("link", { name: "Recently deleted" })).toBeNull();
    expect(asked()).toEqual([]);
  });
});

describe("the storage it takes", () => {
  const BILLING = "/api/v1/workspace/billing";

  it("is told to whoever sees billing, also when the workspace is read-only", async () => {
    mocks.session.perm = { actions: ["view", "view_studio", "view_billing"], denied: { manage_projects: "read_only" } };
    answers[BILLING] = { deletedBytes: 12e9 };
    renderWithTooltips(<DeletedSettings />);
    expect(await screen.findByText("Deleted files across the whole workspace take 12 GB of your storage until they are removed for good. This includes what was deleted from inside projects, which is not listed here.")).toBeTruthy();
  });

  it("is told to nobody else, and not asked for", async () => {
    answers[BILLING] = { deletedBytes: 12e9 };
    renderWithTooltips(<DeletedSettings />);
    await screen.findByText("No deleted projects or folders.");
    expect(asked()).not.toContain(BILLING);
    expect(screen.queryByText(/of your storage/)).toBeNull();
  });

  it("is left out when there is none, or it could not be read", async () => {
    mocks.session.perm = { actions: [...MANAGER.actions, "view_billing"] };
    answers[BILLING] = { deletedBytes: 0 };
    const { unmount } = renderWithTooltips(<DeletedSettings />);
    await screen.findByText("No deleted projects or folders.");
    await waitFor(() => expect(asked()).toContain(BILLING));
    expect(screen.queryByText(/of your storage/)).toBeNull();
    unmount();
    mocks.request.mockImplementation(async (at: string) => {
      if (at === BILLING) throw new ApiClientError(500, "INTERNAL", "raw");
      return { items: [], nextCursor: null };
    });
    renderWithTooltips(<DeletedSettings />);
    await screen.findByText("No deleted projects or folders.");
    expect(screen.queryByText(/of your storage/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("of a project", () => {
  const OF_PROJECT = "/api/v1/workspace/projects/p1/deleted";
  const ACME = [{ nodeType: "client", id: "acme", name: "Acme" }];
  const setPlace = vi.fn();
  const project = (perm: object, path: object[] = ACME) =>
    mocks.getProjectWorkspace.mockReset().mockResolvedValue({ project: { id: "p1", name: "Brand film", _perm: perm }, path });
  const show = (perm: object = MANAGER) =>
    renderWithTooltips(
      <HierarchyContext.Provider value={{ perm, hasTree: true, actions: {}, setPlace } as unknown as HierarchyContextValue}>
        <ProjectDeletedPage projectId="p1" />
      </HierarchyContext.Provider>,
    );
  beforeEach(() => {
    setPlace.mockReset();
    project({ actions: ["view"] });
  });

  it("restores a video, a version, a raw file and a raw folder", async () => {
    answers[OF_PROJECT] = {
      items: [item("deliverable", "d1", "Hero"), item("version", "v2", "Teaser v2"), item("project_file", "f1", "A001.mov"), item("raw_folder", "r1", "Day 1")],
      nextCursor: null,
    };
    show();
    const rows = within(await list()).getAllByRole("listitem");
    expect(rows.map((row) => /^(.*) · Deleted/.exec(row.textContent!)?.[1])).toEqual(["HeroVideo", "Teaser v2Version", "A001.movRaw file", "Day 1Raw folder"]);
    for (const name of ["Hero", "Teaser v2", "A001.mov", "Day 1"]) {
      const before = posts().length;
      fireEvent.click(screen.getByRole("button", { name: `Restore ${name}` }));
      await waitFor(() => expect(posts()).toHaveLength(before + 1));
      await waitFor(() => expect(screen.getByRole("button", { name: `Restore ${name}` }).getAttribute("aria-busy")).not.toBe("true"));
    }
    expect(posts()).toEqual([
      "/api/v1/workspace/videos/assets/d1/restore",
      "/api/v1/workspace/videos/versions/v2/restore",
      "/api/v1/workspace/projects/p1/raw/files/f1/restore",
      "/api/v1/workspace/projects/p1/raw/folders/r1/restore",
    ]);
  });

  it("says where it is, and leads back to the project", async () => {
    show();
    expect(await screen.findByRole("heading", { level: 1, name: "Recently deleted" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Brand film" }).getAttribute("href")).toBe("/projects/p1");
    expect(setPlace).toHaveBeenLastCalledWith({ path: [...ACME, { nodeType: "production", id: "p1", name: "Brand film" }] });
  });

  it("tells who does not manage projects that it is only what they deleted", async () => {
    const words = /Only what you deleted is listed/;
    const { unmount } = show({ actions: ["view", "view_studio"] });
    expect(await screen.findByText(words)).toBeTruthy();
    unmount();
    show();
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByText(words)).toBeNull();
  });

  it("names nothing, and asks for nothing more, of a project this person does not see", async () => {
    mocks.getProjectWorkspace.mockReset().mockRejectedValue(new ApiClientError(404, "NOT_FOUND", "raw"));
    show();
    expect(await screen.findByText("This page is not available to you.")).toBeTruthy();
    expect(asked()).toEqual([]);
  });

  it("restores nothing while the workspace is read-only", async () => {
    project({ actions: ["view"], denied: { update: "read_only" } });
    answers[OF_PROJECT] = { items: [item("deliverable", "d1", "Hero")], nextCursor: null };
    show({ actions: ["view", "view_studio", "view_billing"], denied: { manage_projects: "read_only" } });
    await list();
    const restore = screen.getByRole("button", { name: "Restore Hero" });
    fireEvent.click(restore);
    expect(posts()).toEqual([]);
    fireEvent.focus(restore);
    expect((await screen.findByRole("tooltip")).textContent).toContain("This workspace is read-only. Open Billing to fix it.");
  });
});

describe("why it could not be restored", () => {
  const conflict = (message: string) => new ApiClientError(409, "RESTORE_CONFLICT", message);

  it("has a sentence of its own for every reason the server gives", () => {
    const commands = path.resolve(import.meta.dirname, "../../../api/src/commands");
    const given = readdirSync(commands)
      .filter((name) => name.endsWith(".ts") && !name.includes(".test."))
      .flatMap((name) => [...readFileSync(path.join(commands, name), "utf8").matchAll(/restoreConflict\("([^"]+)"\)/g)].map((match) => match[1]!));
    expect(given.length).toBeGreaterThan(4);
    expect([...new Set(given)].sort()).toEqual([...RESTORE_REASONS].sort());
    for (const reason of RESTORE_REASONS) expect(restoreErrorCopy(conflict(reason))).toBe(reason);
  });

  it("never shows words of the server that are not known here", () => {
    expect(restoreErrorCopy(conflict("raw words of the server"))).toBe("This cannot be restored: the place it was in is gone or taken.");
    expect(restoreErrorCopy(new ApiClientError(404, "NOT_FOUND", "raw"))).toBe("This is no longer available.");
    expect(restoreErrorCopy(new ApiClientError(500, "INTERNAL", "raw"))).toBe("Could not restore this. Try again.");
  });

  it("is told, and the list is read again", async () => {
    answers[ALL] = { items: [item("project_container", "c1", "Spring")], nextCursor: null };
    renderWithTooltips(<DeletedSettings />);
    await list();
    const before = asked().length;
    mocks.request.mockImplementation(async (at: string) => {
      if (at.endsWith("/restore")) throw conflict("This folder cannot be restored: a folder of that name is in its place.");
      return answers[ALL];
    });
    fireEvent.click(screen.getByRole("button", { name: "Restore Spring" }));
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({ message: "This folder cannot be restored: a folder of that name is in its place.", tone: "urgent" }),
    );
    await waitFor(() => expect(asked().length).toBe(before + 2));
    expect(screen.getByRole("button", { name: "Restore Spring" })).toBeTruthy();
  });
});
