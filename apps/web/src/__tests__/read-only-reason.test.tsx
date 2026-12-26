/**
 * Why a control is off in a locked workspace. The owner is sent to Billing; everyone else is
 * told whom to ask, and nothing about money. Who is the owner comes from the `_perm` of the
 * workspace (`view_billing`), never from a role: every fixture has the same, meaningless one.
 */
import * as React from "react";
import { act, cleanup, screen } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import ChatPage from "@/app/chat/page";
import TeamManagementPage from "@/app/team/page";
import { ClientsPage } from "@/components/hierarchy/clients-page";
import { NodesPage } from "@/components/hierarchy/nodes-page";
import { ProjectsShell } from "@/components/hierarchy/projects-shell";
import { ProjectPage } from "@/components/production/project-page";
import { ScriptSection } from "@/components/production/script-section";
import { ProjectMembersPanel } from "@/components/projects/project-members-panel";
import { TasksPage } from "@/components/tasks/tasks-page";
import { ProjectSharesPanel } from "@/components/video/project-shares-panel";
import { READ_ONLY, readOnlyReason } from "@/lib/reason-copy";
import { unnamed } from "./names";
import { renderWithTooltips } from "./render";

const OWNER = "This workspace is read-only. Open Billing to fix it.";
const EVERYONE_ELSE = "This workspace is read-only. Contact your workspace owner.";

const mocks = vi.hoisted(() => ({
  api: Object.fromEntries(
    [
      "getCurrentWorkspace", "listHierarchyClients", "listHierarchyNodes", "listProjects", "listProjectAccessRequests",
      "getProject", "getProjectWorkspace", "listEdited", "listProjectVideos", "listProjectFolders", "listProjectMembers",
      "listRaw", "listShareLinks", "listMembers", "listTasks", "listWorkflowStatuses", "getKanbanBoard", "listScripts",
      "listInvitations", "listClients", "listChannels", "listChannelMessages", "markChannelRead",
    ].map((name) => [name, vi.fn()]),
  ),
  session: { currentWorkspace: null as unknown },
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  // Nothing was chosen of any list.
  return { ...actual, apiRequest: async () => ({ prefs: {} }), api: { ...actual.api, ...mocks.api } };
});
vi.mock("@/components/providers", () => ({ useWorkspaceSession: () => mocks.session }));
vi.mock("@/lib/auth-client", () => ({
  hasActiveSession: () => Promise.resolve(true),
  getApiBaseUrl: () => "http://localhost:4000",
  getRootDomain: () => "localhost",
  authClient: {},
}));
vi.mock("@/lib/use-near", () => ({ useNear: () => [{ current: null }, true] }));
vi.mock("@/components/chat/chat-realtime-provider", () => ({
  useChatRealtime: () => ({ socket: null, connectionState: "connected", connectionError: null, reconnect: () => {}, joinChannel: () => {}, onChannelJoined: () => () => {} }),
}));
vi.mock("next/navigation", () => {
  const router = { push: vi.fn(), replace: vi.fn() };
  return { useRouter: () => router, usePathname: () => "/", useParams: () => ({}), useSearchParams: () => new URLSearchParams() };
});
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: vi.fn() }) }));
vi.mock("@/components/studio/app-studio-frame", () => ({ AppStudioFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.assign(Element.prototype, { hasPointerCapture: () => false, scrollIntoView: () => {} });
});
afterEach(cleanup);

const lockedPerm = (...names: string[]) => ({ actions: ["view"], denied: Object.fromEntries(names.map((name) => [name, "read_only"])) });
const project = {
  id: "p1", name: "Brand film", status: "active", isAssignedToMe: false, statuses: [],
  _perm: lockedPerm("update", "create_task", "upload", "create_folder", "manage_access", "share_link_create", "write_script"),
};

function signIn(isOwner: boolean) {
  const { api } = mocks as { api: Record<string, ReturnType<typeof vi.fn>> };
  const current = {
    workspace: { id: "w", name: "Starship", slug: "starship", status: "read_only" },
    actor: { userId: "u", name: "A", email: "a@x.test", role: "x" },
    allowedProjectIds: [],
    _perm: {
      actions: ["view_studio", "view_team", ...(isOwner ? ["view_billing"] : [])],
      denied: { manage_projects: "read_only", manage_team: "read_only" },
    },
  };
  mocks.session.currentWorkspace = current;
  const empty = { nextCursor: null };
  api.getCurrentWorkspace!.mockResolvedValue(current);
  api.listHierarchyClients!.mockResolvedValue({ clients: [{ id: "acme", name: "Acme", counts: { projects: 1 } }], unassigned: null, ...empty });
  api.listHierarchyNodes!.mockResolvedValue({ path: [{ nodeType: "client", id: "acme", name: "Acme" }], containers: [], projects: [], ...empty });
  api.listProjects!.mockResolvedValue({ projects: [project], ...empty, _perm: lockedPerm("claim_project") });
  api.listProjectAccessRequests!.mockResolvedValue({ requests: [], ...empty });
  api.getProject!.mockResolvedValue({ project, statuses: [] });
  api.getProjectWorkspace!.mockResolvedValue({
    project, path: [{ nodeType: "client", id: "acme", name: "Acme" }], people: [], peopleCount: 0, tabs: [], sections: ["edited", "raw"], canManageShares: true,
  });
  api.listEdited!.mockResolvedValue({ items: [], ...empty });
  api.listProjectVideos!.mockResolvedValue({ assets: [], ...empty, folderCounts: { all: 0, unfiled: 0, archived: 0, folders: [] } });
  api.listProjectFolders!.mockResolvedValue({ folders: [] });
  api.listProjectMembers!.mockResolvedValue({ members: [{ id: "m1", userId: "u1", name: "Priya", role: "editor" }], ...empty });
  api.listRaw!.mockResolvedValue({ path: [], folders: [], files: [], ...empty });
  api.listShareLinks!.mockResolvedValue({ shareLinks: [], ...empty, _perm: project._perm });
  api.listMembers!.mockResolvedValue({ members: [], ...empty });
  api.listTasks!.mockResolvedValue({ tasks: [], hasMore: false, ...empty });
  api.listWorkflowStatuses!.mockResolvedValue({ statuses: [] });
  api.getKanbanBoard!.mockResolvedValue({ statuses: [], columns: {} });
  api.listScripts!.mockResolvedValue({ scripts: [], _perm: project._perm });
  api.listInvitations!.mockResolvedValue({ invitations: [], ...empty, _perm: { actions: [] } });
  api.listClients!.mockResolvedValue({ clients: [], ...empty });
  api.listChannels!.mockResolvedValue({ channels: [], _perm: lockedPerm("manage_channels", "send_message") });
  api.listChannelMessages!.mockResolvedValue({ messages: [], hasMore: false });
}

/** What the tooltip of each button with this name says, when the keyboard reaches it. */
async function reasonsOf(name: string | RegExp) {
  const buttons = await screen.findAllByRole("button", { name });
  return buttons.map((button) => {
    expect(button.getAttribute("aria-disabled")).toBe("true");
    act(() => button.focus());
    const said = screen.getByRole("tooltip").textContent;
    act(() => button.blur());
    return said;
  });
}

const inProjects = (page: React.ReactNode) => <ProjectsShell>{page}</ProjectsShell>;

/** Every place that knows who is reading, with a button of it that the lock holds back. */
const PLACES: [string, () => React.ReactNode, string | RegExp, string?][] = [
  ["the clients", () => inProjects(<ClientsPage />), "New client"],
  ["my projects", () => inProjects(<ClientsPage />), "Claim Brand film", "?view=mine"],
  ["a client's folder", () => inProjects(<NodesPage place={{ clientId: "acme" }} />), "New project"],
  ["a project: its header", () => inProjects(<ProjectPage projectId="p1" />), /video/i],
  ["a project: Edited and Raw", () => inProjects(<ProjectPage projectId="p1" />), "Upload"],
  ["a project: Script", () => <ScriptSection projectId="p1" />, "New script"],
  ["a project: Members", () => <ProjectMembersPanel projectId="p1" perm={project._perm} />, "Add Priya"],
  ["a project: Shares", () => <ProjectSharesPanel projectId="p1" />, "New share link"],
  ["the tasks", () => <TasksPage />, "New task", "?project=p1"],
  ["the team", () => <TeamManagementPage />, /New client|Invite member/],
  ["the chat", () => <ChatPage />, "Create channel"],
];

describe("readOnlyReason", () => {
  it("sends the owner to Billing and everyone else to the owner", () => {
    expect(readOnlyReason(true)).toBe(OWNER);
    expect(readOnlyReason(false)).toBe(EVERYONE_ELSE);
    expect(READ_ONLY).toBe(EVERYONE_ELSE);
  });
});

describe.each(PLACES)("%s, in a read-only workspace", (_place, page, name, search = "") => {
  beforeEach(() => vi.clearAllMocks());
  const open = () => renderWithTooltips(<NuqsTestingAdapter searchParams={search} hasMemory>{page()}</NuqsTestingAdapter>);

  it("sends the owner to Billing", async () => {
    signIn(true);
    open();
    const said = await reasonsOf(name);
    expect(said.length).toBeGreaterThan(0);
    expect(new Set(said)).toEqual(new Set([OWNER]));
  });

  it("gives every control a name", async () => {
    signIn(false);
    open();
    await screen.findAllByRole("button", { name });
    expect(unnamed()).toEqual([]);
  });

  it("tells someone else to ask the owner, with no word of billing", async () => {
    signIn(false);
    open();
    expect(new Set(await reasonsOf(name))).toEqual(new Set([EVERYONE_ELSE]));
  });
});
