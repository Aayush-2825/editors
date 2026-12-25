/** The studio's pages while it is not known who is asking: nothing is asked for, and nobody is taken for staff. */
import * as React from "react";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioHome } from "@/components/home/studio-home";
import { NodesPage } from "@/components/hierarchy/nodes-page";
import { ProjectsShell } from "@/components/hierarchy/projects-shell";
import { InboxPage } from "@/components/inbox/inbox-page";
import { ReviewQueuePage } from "@/components/review/review-queue";
import { TasksPage } from "@/components/tasks/tasks-page";
import { TeamPage } from "@/components/team/team-page";
import { UploadsProvider } from "@/components/uploads/uploads-provider";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({ router: { push: vi.fn(), replace: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => mocks.router, usePathname: () => "/projects", useParams: () => ({}) }));
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children, sidebar }: { children: React.ReactNode; sidebar?: { content: React.ReactNode } }) => (
    <main>
      {sidebar?.content}
      {children}
    </main>
  ),
}));

const PAGES: Record<string, () => React.ReactNode> = {
  "/": () => <StudioHome />,
  "/inbox": () => <InboxPage />,
  "/projects/folders/[containerId]": () => <ProjectsShell><NodesPage place={{ parentId: "spring" }} /></ProjectsShell>,
  "/review": () => <ReviewQueuePage />,
  "/tasks": () => <TasksPage />,
  "/team": () => <TeamPage />,
};
const NAMES = Object.keys(PAGES);
const CURRENT = "/api/v1/workspace/current";

/** The address of every request, whichever helper made it. */
let asked: string[];
/** The answer to who is asking; every other question fails. */
let current: () => Promise<Response>;
const answer = (status: number, body: object) => Promise.resolve(Response.json(body, { status }));
const person = (...actions: string[]) => () =>
  answer(200, {
    workspace: { id: "w", name: "Starship", slug: "starship", status: "active" },
    actor: { userId: "u", name: "A", email: "a@x.test", role: "x" },
    _perm: { actions },
  });

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.assign(Element.prototype, { hasPointerCapture: () => false, scrollIntoView: () => {} });
});
beforeEach(() => {
  asked = [];
  vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), "http://starship.localhost:3000");
    asked.push(pathname);
    return pathname === CURRENT ? current() : answer(500, { code: "INTERNAL", message: "raw" });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function open(name: string) {
  renderWithTooltips(
    <NuqsTestingAdapter hasMemory>
      <UploadsProvider>{PAGES[name]!()}</UploadsProvider>
    </NuqsTestingAdapter>,
  );
  await act(async () => {});
}
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

describe.each([
  ["the server fails", () => answer(500, { code: "INTERNAL", message: "raw words of the server" })],
  ["the server cannot be reached", () => Promise.reject(new TypeError("Failed to fetch"))],
])("when %s", (_label, fails) => {
  it.each(NAMES)("%s asks for nothing more, says so, and takes nobody for a client", async (name) => {
    current = fails;
    await open(name);
    expect(await screen.findByRole("alert")).toBeTruthy();
    await settle();
    expect(new Set(asked)).toEqual(new Set([CURRENT]));
    expect(document.body.textContent).not.toMatch(/raw words|Failed to fetch/);
    expect(mocks.router.replace).not.toHaveBeenCalled();
  });

  it.each(NAMES)("%s goes on once it is tried again and answered", async (name) => {
    current = fails;
    await open(name);
    const again = await screen.findByRole("button", { name: "Try again" });
    current = person("view_studio", "view_team");
    fireEvent.click(again);
    await waitFor(() => expect(asked.some((path) => path !== CURRENT)).toBe(true));
    expect(mocks.router.replace).not.toHaveBeenCalled();
  });
});

describe("until there is an answer", () => {
  it.each(NAMES)("%s asks for nothing more", async (name) => {
    current = () => new Promise(() => {});
    await open(name);
    await settle();
    expect(asked).toEqual([CURRENT]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(mocks.router.replace).not.toHaveBeenCalled();
  });
});

describe("an answer that does not say what the person may do", () => {
  it.each(NAMES)("is not taken for leave on %s", async (name) => {
    current = () => answer(200, { workspace: { id: "w", name: "Starship", slug: "starship", status: "active" }, actor: { userId: "u" } });
    await open(name);
    await settle();
    expect(asked).toEqual([CURRENT]);
  });
});
