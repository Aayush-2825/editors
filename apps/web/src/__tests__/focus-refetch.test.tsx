/** Coming back to a tab reads the staff's lists again: not at once, not what is not theirs to ask for, and nothing for a client. */
import * as React from "react";
import { focusManager, useQuery, useQueryClient } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BaseProviders } from "@/components/base-providers";
import { StudioHome } from "@/components/home/studio-home";
import { ProjectsShell } from "@/components/hierarchy/projects-shell";
import { PortalHome } from "@/components/portal/portal-home";
import { ProjectPage } from "@/components/production/project-page";
import { ReviewQueuePage } from "@/components/review/review-queue";
import { TasksPage } from "@/components/tasks/tasks-page";
import { TooltipProvider } from "@/components/ui/tooltip";
import { UploadsProvider } from "@/components/uploads/uploads-provider";
import { ApiClientError } from "@/lib/api-client";
import { onReturn } from "@/lib/refetch-on-return";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  useParams: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/auth-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth-client")>()),
  hasActiveSession: async () => true,
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/studio/app-studio-frame", () => ({ AppStudioFrame: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));

const CURRENT = "/api/v1/workspace/current";
let asked: string[];
let answers: Record<string, unknown>;

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.assign(Element.prototype, { hasPointerCapture: () => false, scrollIntoView: () => {} });
});
beforeEach(() => {
  // The clock alone: what waits for a timer still runs.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-25T10:00:00Z") });
  focusManager.setFocused(true);
  asked = [];
  answers = {};
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), "http://starship.localhost:3000");
    asked.push(pathname);
    return pathname in answers ? Response.json(answers[pathname]) : Response.json({ code: "FORBIDDEN", message: "raw" }, { status: 403 });
  });
});
afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pass = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1_000);
/** To another tab and back; what that asks for. */
const comeBack = async () => {
  asked = [];
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  return [...asked].sort();
};

/** With the app's own client, whose defaults this is about; a failure is just not tried twice. */
function Once({ children }: { children: React.ReactNode }) {
  const client = useQueryClient();
  const { queries } = client.getDefaultOptions();
  client.setDefaultOptions({ queries: { ...queries, retry: false } });
  return children;
}
const open = (ui: React.ReactNode) =>
  render(
    <BaseProviders>
      <Once>
        <TooltipProvider>{ui}</TooltipProvider>
      </Once>
    </BaseProviders>,
  );

describe("the rule", () => {
  let read = vi.fn<() => Promise<string>>();
  function List({ enabled = true }: { enabled?: boolean }) {
    const { data } = useQuery({ queryKey: ["list"], queryFn: () => read(), staleTime: 0, enabled, ...onReturn });
    return <p>{data ?? "nothing"}</p>;
  }
  beforeEach(() => {
    read = vi.fn<() => Promise<string>>().mockResolvedValue("rows");
  });

  it("reads again after 30 seconds, and once however often one goes to and fro", async () => {
    open(<List />);
    await screen.findByText("rows");
    for (let i = 0; i < 5; i += 1) await comeBack();
    pass(29);
    await comeBack();
    expect(read).toHaveBeenCalledTimes(1);
    pass(1);
    for (let i = 0; i < 5; i += 1) await comeBack();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("never asks what is not to be asked", async () => {
    open(<List enabled={false} />);
    pass(600);
    await comeBack();
    expect(read).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404])("does not ask again what was answered with %i, neither first nor later", async (status) => {
    read.mockRejectedValue(new ApiClientError(status, "NO", "raw"));
    open(<List />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    pass(600);
    await comeBack();
    expect(read).toHaveBeenCalledTimes(1);
    cleanup();
    read.mockReset().mockResolvedValueOnce("rows").mockRejectedValue(new ApiClientError(status, "NO", "raw"));
    open(<List />);
    await screen.findByText("rows");
    for (let i = 0; i < 3; i += 1) {
      pass(600);
      await comeBack();
    }
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("asks again after another failure, but no sooner than after an answer", async () => {
    read.mockResolvedValueOnce("rows").mockRejectedValue(new TypeError("Failed to fetch"));
    open(<List />);
    await screen.findByText("rows");
    pass(30);
    for (let i = 0; i < 3; i += 1) await comeBack();
    expect(read).toHaveBeenCalledTimes(2);
    pass(30);
    await comeBack();
    expect(read).toHaveBeenCalledTimes(3);
  });
});

describe("the pages", () => {
  const show = async (ui: React.ReactNode, search = "") => {
    open(<NuqsTestingAdapter searchParams={search} hasMemory><UploadsProvider>{ui}</UploadsProvider></NuqsTestingAdapter>);
    await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
  };
  const works = (...actions: string[]) => {
    answers[CURRENT] = {
      workspace: { id: "w", name: "Starship", slug: "starship", status: "active" },
      actor: { userId: "u", name: "A", email: "a@x.test", role: "x" },
      _perm: { actions },
    };
  };
  const project = { id: "p1", name: "Brand film", status: "active", dueAt: null, _perm: { actions: ["view"] } };
  beforeEach(() => {
    works("view_studio");
    Object.assign(answers, {
      "/api/v1/workspace/tasks/kanban": { statuses: [], columns: {} },
      "/api/v1/workspace/tasks": { tasks: [], nextCursor: null },
      "/api/v1/workspace/projects": { projects: [], nextCursor: null, _perm: { actions: [] } },
      "/api/v1/workspace/me/view-preferences/tasks": { scope: "tasks", prefs: {} },
      "/api/v1/workspace/home": { widgets: [] },
      "/api/v1/workspace/review-queue": { items: [], nextCursor: null, counts: {}, facets: { clients: [], assignees: [] } },
      "/api/v1/workspace/projects/p1": { project: { ...project, description: null }, statuses: [] },
      "/api/v1/workspace/projects/p1/workspace": { project: { ...project, client: null }, path: [], people: [], peopleCount: 0, tabs: ["normal"], sections: ["edited"], canManageShares: false },
      "/api/v1/workspace/projects/p1/edited": { items: [], nextCursor: null },
    });
  });

  it.each([
    ["Home", () => <StudioHome />, "", (paths: string[]) => paths.join() === "/api/v1/workspace/home"],
    ["the review queue", () => <ReviewQueuePage />, "", (paths: string[]) => paths.join() === "/api/v1/workspace/review-queue"],
    ["the board", () => <TasksPage />, "?view=board", (paths: string[]) => paths.every((path) => /kanban/.test(path))],
    ["the list of tasks", () => <TasksPage />, "?view=list", (paths: string[]) => paths.every((path) => path === "/api/v1/workspace/tasks")],
    ["a project", () => <ProjectsShell><ProjectPage projectId="p1" /></ProjectsShell>, "", (paths: string[]) => paths.some((path) => /p1\/workspace/.test(path))],
  ] as const)("%s is read again, and nothing that was refused", async (_label, page, search, isIt) => {
    await show(page(), search);
    const refused = new Set(asked.filter((path) => !(path in answers)));
    pass(31);
    const again = await comeBack();
    expect(again.length).toBeGreaterThan(0);
    expect(isIt(again), again.join()).toBe(true);
    expect(again.filter((path) => refused.has(path))).toEqual([]);
    expect(await comeBack()).toEqual([]);
  });

  it.each([
    ["Home", () => <StudioHome />],
    ["the review queue", () => <ReviewQueuePage />],
    ["the tasks", () => <TasksPage />],
    ["a project", () => <ProjectsShell><ProjectPage projectId="p1" /></ProjectsShell>],
  ])("%s asks for nothing while it is not known who is there, nor for a client", async (_label, page) => {
    delete answers[CURRENT];
    await show(page());
    pass(600);
    expect(await comeBack()).toEqual([]);
    cleanup();
    works("view");
    await show(page());
    pass(600);
    expect(await comeBack()).toEqual([]);
  });

  it("the portal asks for nothing", async () => {
    answers["/api/v1/workspace/portal"] = { workspace: null, client: null, deliverables: [], versions: [], nextCursor: null };
    answers["/api/v1/workspace/portal/hierarchy"] = { containers: [], projects: [] };
    await show(<PortalHome />);
    expect(asked.some((path) => path in answers && path !== CURRENT), asked.join()).toBe(true);
    pass(600);
    expect(await comeBack()).toEqual([]);
  });
});
