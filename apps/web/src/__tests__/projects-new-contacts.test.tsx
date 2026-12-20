/** B2c: the new-project dialog offers to give a client's contacts access, off unless ticked. */
import * as React from "react";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectsDirectoryClient } from "@/components/projects/projects-directory-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  getCurrentWorkspace: vi.fn(),
  listProjects: vi.fn(),
  getKanbanBoard: vi.fn(),
  listTasks: vi.fn(),
  listClients: vi.fn(),
  listMembers: vi.fn(),
  listProjectAccessRequests: vi.fn(),
  createProject: vi.fn(),
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks } };
});
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("new=1"),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/projects",
}));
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
afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrentWorkspace.mockResolvedValue({
    workspace: { id: "w", name: "W", status: "active" },
    actor: { name: "A", email: "a@x.test", role: "agency_owner", isPlatformAdmin: false },
    allowedProjectIds: [],
  });
  mocks.listProjects.mockResolvedValue({ projects: [], _perm: { actions: ["manage_projects", "view_team"] } });
  mocks.getKanbanBoard.mockResolvedValue({ statuses: [], columns: {} });
  mocks.listTasks.mockResolvedValue({ tasks: [], nextCursor: null, hasMore: false });
  mocks.listMembers.mockResolvedValue({ members: [] });
  mocks.listProjectAccessRequests.mockResolvedValue({ requests: [] });
  mocks.listClients.mockResolvedValue({
    clients: [
      { id: "c1", name: "Acme", company: null, contactCount: 3 },
      { id: "c2", name: "Empty Co", company: null, contactCount: 0 },
    ],
  });
  mocks.createProject.mockResolvedValue({ project: { id: "p1" }, grantedContacts: 0 });
});

const BOX = { name: /Give this client's contacts access/ };

async function open() {
  renderWithTooltips(<ProjectsDirectoryClient />);
  fireEvent.change(await screen.findByLabelText("Project name"), { target: { value: "Spring" } });
}
async function choose(client: string) {
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Client" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("option", { name: client }));
}
const submit = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Create project" }));
  await waitFor(() => expect(mocks.createProject).toHaveBeenCalled());
  return mocks.createProject.mock.calls[0]![0];
};

describe("client contacts on a new project", () => {
  it("is not offered without a client or for one with no contacts", async () => {
    await open();
    expect(screen.queryByRole("checkbox", BOX)).toBeNull();
    await choose("Empty Co");
    expect(screen.queryByRole("checkbox", BOX)).toBeNull();
  });

  it("starts unticked and then asks for nothing", async () => {
    await open();
    await choose("Acme");
    const box = screen.getByRole("checkbox", BOX) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.getByText("Give this client's contacts access (3 people)")).toBeTruthy();
    expect(await submit()).not.toHaveProperty("grantClientContacts");
  });

  it("asks for access when ticked", async () => {
    await open();
    await choose("Acme");
    fireEvent.click(screen.getByRole("checkbox", BOX));
    expect(await submit()).toMatchObject({ clientId: "c1", grantClientContacts: true });
  });

  it("forgets the tick when the client changes", async () => {
    await open();
    await choose("Acme");
    fireEvent.click(screen.getByRole("checkbox", BOX));
    await choose("Empty Co");
    await choose("Acme");
    expect((screen.getByRole("checkbox", BOX) as HTMLInputElement).checked).toBe(false);
  });
});
