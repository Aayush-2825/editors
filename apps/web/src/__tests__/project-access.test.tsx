/** B2c: an editor asks for a project from the link they were given; a PM decides. */
import * as React from "react";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccessRequestsPanel } from "@/components/projects/access-requests-panel";
import { ProjectWorkspaceClient } from "@/components/projects/project-workspace-client";
import { RequestAccessState } from "@/components/projects/request-access-state";
import { ApiClientError } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  listProjects: vi.fn(),
  getProject: vi.fn(),
  getCurrentWorkspace: vi.fn(),
  getKanbanBoard: vi.fn(),
  listTasks: vi.fn(),
  requestProjectAccess: vi.fn(),
  listProjectAccessRequests: vi.fn(),
  decideProjectAccessRequest: vi.fn(),
  push: vi.fn(),
}));

vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: mocks.push }) }));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  const { push, ...api } = mocks;
  void push;
  return { ...actual, api: { ...actual.api, ...api } };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/" }));
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const EDITOR = { projects: [], _perm: { actions: ["request_project_access"] } };
const ASK = { name: "Request access" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listProjects.mockResolvedValue(EDITOR);
  mocks.requestProjectAccess.mockResolvedValue({ status: "received" });
});
afterEach(cleanup);

const state = () => renderWithTooltips(<RequestAccessState projectId="p9" fallback="This video is not available to you." />);

describe("request access state", () => {
  it("sends the message and then shows that the request went", async () => {
    state();
    fireEvent.change(await screen.findByRole("textbox"), { target: { value: "  Cutting the teaser  " } });
    fireEvent.click(screen.getByRole("button", ASK));

    expect(await screen.findByText(/Request sent/)).toBeTruthy();
    expect(mocks.requestProjectAccess).toHaveBeenCalledWith("p9", { message: "Cutting the teaser" }, expect.any(String));
    expect(screen.queryByRole("button", ASK)).toBeNull();
  });

  it("caps the message at 500 characters", async () => {
    state();
    expect((await screen.findByRole("textbox")).getAttribute("maxlength")).toBe("500");
  });

  it("offers nothing to someone the server does not let ask", async () => {
    mocks.listProjects.mockResolvedValue({ projects: [], _perm: { actions: [] } });
    state();
    expect(await screen.findByText("This video is not available to you.")).toBeTruthy();
    expect(screen.queryByRole("button", ASK)).toBeNull();
  });

  it("offers nothing on a project they already have", async () => {
    mocks.listProjects.mockResolvedValue({ ...EDITOR, projects: [{ id: "p9" }] });
    state();
    expect(await screen.findByText("This video is not available to you.")).toBeTruthy();
    expect(screen.queryByRole("button", ASK)).toBeNull();
  });

  it("keeps the button after a failure and says why in fixed copy", async () => {
    mocks.requestProjectAccess.mockRejectedValue(new ApiClientError(403, "WORKSPACE_READ_ONLY", "raw"));
    state();
    fireEvent.click(await screen.findByRole("button", ASK));
    await waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith({ message: "This workspace is read-only until billing is settled.", tone: "urgent" }),
    );
    expect(screen.getByRole("button", ASK)).toBeTruthy();
  });

  it("is what a project link shows to someone without the project", async () => {
    const missing = new ApiClientError(404, "NOT_FOUND", "raw");
    mocks.getCurrentWorkspace.mockResolvedValue({ workspace: { name: "Starship", status: "active" } });
    mocks.getProject.mockRejectedValue(missing);
    mocks.getKanbanBoard.mockRejectedValue(missing);
    mocks.listTasks.mockRejectedValue(missing);
    renderWithTooltips(<ProjectWorkspaceClient projectId="p9" />);
    expect(await screen.findByRole("button", ASK)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Members" })).toBeNull();
  });
});

const request = {
  id: "r1",
  project: { id: "p1", name: "Launch film" },
  user: { name: "Priya", role: "editor" },
  message: "Cutting the teaser",
  status: "pending",
  rowVersion: 3,
  createdAt: "2026-12-18T10:00:00Z",
};

describe("access requests panel", () => {
  beforeEach(() => {
    mocks.listProjectAccessRequests.mockResolvedValue({ requests: [request] });
    mocks.decideProjectAccessRequest.mockResolvedValue({ request });
  });

  it.each([
    ["Approve", "approve"],
    ["Decline", "decline"],
  ])("%s sends the version it was shown and reloads", async (name, decision) => {
    const onApproved = vi.fn();
    renderWithTooltips(<AccessRequestsPanel onApproved={onApproved} />);
    expect(await screen.findByText("Launch film")).toBeTruthy();
    expect(screen.getByText("Priya")).toBeTruthy();
    expect(screen.getByText("Cutting the teaser")).toBeTruthy();
    mocks.listProjectAccessRequests.mockResolvedValue({ requests: [] });
    fireEvent.click(screen.getByRole("button", { name }));

    await waitFor(() => expect(screen.queryByText("Launch film")).toBeNull());
    expect(mocks.decideProjectAccessRequest).toHaveBeenCalledWith("r1", { decision, expectedRowVersion: 3 });
    expect(onApproved).toHaveBeenCalledTimes(decision === "approve" ? 1 : 0);
  });

  it("says when the person changed and shows the latest", async () => {
    mocks.decideProjectAccessRequest.mockRejectedValue(new ApiClientError(409, "MEMBER_CHANGED", "raw"));
    renderWithTooltips(<AccessRequestsPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(mocks.push).toHaveBeenCalledWith({ message: "This person's membership changed. Showing the latest.", tone: "urgent" }),
    );
    await waitFor(() => expect(mocks.listProjectAccessRequests).toHaveBeenCalledTimes(2));
  });

  it("is absent when nothing is waiting", async () => {
    mocks.listProjectAccessRequests.mockResolvedValue({ requests: [] });
    const { container } = renderWithTooltips(<AccessRequestsPanel />);
    await waitFor(() => expect(mocks.listProjectAccessRequests).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});
