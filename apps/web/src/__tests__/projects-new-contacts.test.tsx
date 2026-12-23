/** B2c: the new-project dialog offers to give a client's contacts access, off unless ticked. */
import * as React from "react";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { ClientsPage } from "@/components/hierarchy/clients-page";
import { ProjectsShell } from "@/components/hierarchy/projects-shell";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  getCurrentWorkspace: vi.fn(),
  listProjects: vi.fn(),
  listHierarchyClients: vi.fn(),
  listClients: vi.fn(),
  listProjectAccessRequests: vi.fn(),
  createProject: vi.fn(),
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks } };
});
vi.mock("next/navigation", () => ({
  useParams: () => ({}),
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
    _perm: { actions: ["view_studio", "manage_projects", "view_team"] },
  });
  mocks.listProjects.mockResolvedValue({ projects: [], nextCursor: null, _perm: { actions: ["manage_projects", "view_team"] } });
  mocks.listHierarchyClients.mockResolvedValue({ clients: [], unassigned: null, nextCursor: null });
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
  renderWithTooltips(
    <NuqsTestingAdapter searchParams="?new=1" hasMemory>
      <ProjectsShell>
        <ClientsPage />
      </ProjectsShell>
    </NuqsTestingAdapter>,
  );
  fireEvent.change(await screen.findByLabelText("Project name"), { target: { value: "Spring" } });
}
async function choose(client: string) {
  const option = await screen.findByRole<HTMLOptionElement>("option", { name: client });
  fireEvent.change(screen.getByRole("combobox", { name: "Client" }), { target: { value: option.value } });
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
    expect(screen.getByRole("checkbox", BOX).getAttribute("aria-checked")).toBe("false");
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
    expect(screen.getByRole("checkbox", BOX).getAttribute("aria-checked")).toBe("false");
  });
});
