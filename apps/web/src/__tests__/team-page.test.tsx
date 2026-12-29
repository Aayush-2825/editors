/** `/team`, the people (HUB-PLAN B8a): who is in, who is invited, and what may be done with them. */
import * as React from "react";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import TeamRoute from "@/app/team/page";
import { ApiClientError } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  api: {
    getCurrentWorkspace: vi.fn(),
    listMembers: vi.fn(),
    listInvitations: vi.fn(),
    listClients: vi.fn(),
    listProjects: vi.fn(),
    listAuditLogs: vi.fn(),
    createInvitation: vi.fn(),
    revokeInvitation: vi.fn(),
    updateMemberRole: vi.fn(),
    updateClientAccess: vi.fn(),
    removeMember: vi.fn(),
    getTeamDashboard: vi.fn(),
  },
  toast: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks.api } };
});
vi.mock("next/navigation", () => {
  const router = { push: vi.fn(), replace: mocks.replace };
  return { useRouter: () => router, usePathname: () => "/team", useSearchParams: () => new URLSearchParams() };
});
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: mocks.toast }) }));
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

const { api, toast } = mocks;
const OWNER = ["view_studio", "view_team", "manage_team", "grant_privileged_role", "view_team_workload", "view_billing"];
const MANAGER = OWNER.filter((action) => !["grant_privileged_role", "view_billing"].includes(action));
const LOCKED_READS = ["view_studio", "view_team", "view_team_workload"];
const member = (id: string, name: string, role: string, extra = {}) => ({
  id: `m-${id}`,
  userId: id,
  name,
  email: `${id}@people.test`,
  role,
  employmentType: role === "client_reviewer" ? "client_contact" : "in_house",
  clientId: null,
  projectIds: [],
  twoFactorEnabled: false,
  createdAt: "2026-12-01T00:00:00Z",
  ...extra,
});
const invitation = (id: string, role: string, extra = {}) => ({
  id,
  email: `${id}@invited.test`,
  role,
  employmentType: "in_house",
  clientId: null,
  projectIds: [],
  status: "pending",
  inviterId: "maya",
  createdAt: "2026-12-20T00:00:00Z",
  expiresAt: "2099-01-01T00:00:00Z",
  ...extra,
});

function signIn(actions: string[], denied: Record<string, string> = {}) {
  api.getCurrentWorkspace.mockResolvedValue({
    workspace: { id: "w", name: "Starship", slug: "starship", status: "active" },
    actor: { userId: "maya", name: "Maya", email: "maya@people.test", role: "x" },
    allowedProjectIds: [],
    _perm: { actions, denied },
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  signIn(OWNER);
  api.listMembers.mockResolvedValue({
    members: [
      member("maya", "Maya", "agency_owner", { twoFactorEnabled: true }),
      member("noor", "Noor", "project_manager"),
      member("priya", "Priya", "editor"),
      member("sofia", "Sofia", "client_reviewer", { clientId: "acme", projectIds: ["p1"] }),
    ],
    nextCursor: null,
  });
  api.listInvitations.mockResolvedValue({
    invitations: [
      invitation("i-editor", "editor"),
      invitation("i-client", "client_reviewer", { employmentType: "client_contact", clientId: "acme", projectIds: ["p1"], expiresAt: "2026-12-21T00:00:00Z" }),
      invitation("i-owner", "agency_owner"),
      invitation("i-old", "scriptwriter", { status: "accepted" }),
    ],
    nextCursor: null,
    _perm: { actions: [] },
  });
  api.listClients.mockResolvedValue({ clients: [{ id: "acme", name: "Acme" }, { id: "zed", name: "Zed" }], nextCursor: null });
  api.listProjects.mockResolvedValue({
    projects: [
      { id: "p1", name: "Brand film", clientId: "acme" },
      { id: "p2", name: "Teaser", clientId: "acme" },
      { id: "p3", name: "Podcast", clientId: "zed" },
    ],
    nextCursor: null,
  });
  for (const call of ["createInvitation", "revokeInvitation", "updateMemberRole", "updateClientAccess", "removeMember"] as const) {
    api[call].mockResolvedValue({});
  }
});

const open = () =>
  renderWithTooltips(
    <NuqsTestingAdapter hasMemory>
      <TeamRoute />
    </NuqsTestingAdapter>,
  );
const pending = () => screen.findByRole("list", { name: "Pending invitations" });
/** Opens the menu of a row and chooses from it. */
const openMenu = async (name: string | RegExp) =>
  fireEvent.keyDown(await screen.findByRole("button", { name }), { key: "Enter" });
const choose = async (row: string | RegExp, item: string) => {
  await openMenu(row);
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
};
const forbidden = () => new ApiClientError(403, "FORBIDDEN", "policy says no: grant_privileged_role", "role");

describe("the members", () => {
  it("are named with their role, type and client", async () => {
    open();
    const row = (await screen.findByText("Sofia")).closest("tr")!;
    expect(within(row).getByText("Client reviewer")).toBeDefined();
    expect(await within(row).findByText(/Acme/)).toBeDefined();
    expect(within(row).getByText(/1 project\b/)).toBeDefined();
    expect(within((await screen.findByText("Priya")).closest("tr")!).getByText("In-house")).toBeDefined();
  });

  it("call a client reviewer a client contact, whatever was stored for them", async () => {
    const stored = { employmentType: "in_house", clientId: "acme", projectIds: ["p1"] };
    api.listMembers.mockResolvedValue({ members: [member("sofia", "Sofia", "client_reviewer", stored)], nextCursor: null });
    open();
    const row = (await screen.findByText("Sofia")).closest("tr")!;
    expect(within(row).getByText("Client contact")).toBeDefined();
    expect(within(row).queryByText("In-house")).toBeNull();
  });

  it("show no address of a member or of somebody invited, anywhere", async () => {
    const { container } = open();
    await screen.findByText("Priya");
    await pending();
    expect(container.innerHTML).not.toContain("@");
    expect(container.innerHTML).not.toContain(".test");
  });

  it("are asked for only by someone who may see the team", async () => {
    signIn(["view_studio"]);
    open();
    expect(await screen.findByText("Only the owner and project managers can see the team.")).toBeDefined();
    expect(api.listMembers).not.toHaveBeenCalled();
    expect(api.listInvitations).not.toHaveBeenCalled();
    expect(api.getTeamDashboard).not.toHaveBeenCalled();
  });

  it("never include a client, who is sent to the portal", async () => {
    signIn(["view"]);
    open();
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/portal"));
    expect(api.listMembers).not.toHaveBeenCalled();
  });

  it("can be asked for again when they did not load", async () => {
    api.listMembers.mockRejectedValueOnce(new ApiClientError(500, "INTERNAL", "SELECT failed"));
    open();
    expect((await screen.findByRole("alert")).textContent).toContain("Could not load the members.");
    expect(document.body.textContent).not.toContain("SELECT");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Priya")).toBeDefined();
  });
});

describe("what may be done with a member", () => {
  it("an owner may change a manager; a manager may not", async () => {
    open();
    expect(await screen.findByRole("button", { name: "Actions for Noor" })).toBeDefined();
    cleanup();
    signIn(MANAGER);
    open();
    expect(await screen.findByRole("button", { name: "Actions for Priya" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Actions for Noor" })).toBeNull();
  });

  it("nobody is offered anything about themselves", async () => {
    open();
    await screen.findByRole("button", { name: "Actions for Noor" });
    expect(screen.queryByRole("button", { name: "Actions for Maya" })).toBeNull();
  });

  it("changes a role, with a client only for a client reviewer", async () => {
    open();
    await choose("Actions for Priya", "Change role");
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Role"), { target: { value: "scriptwriter" } });
    fireEvent.change(within(dialog).getByLabelText("Type"), { target: { value: "freelancer" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Change role" }));
    await waitFor(() =>
      expect(api.updateMemberRole).toHaveBeenCalledWith("m-priya", { role: "scriptwriter", employmentType: "freelancer" }),
    );
  });

  it("offers a manager no role that only an owner may give", async () => {
    signIn(MANAGER);
    open();
    await choose("Actions for Priya", "Change role");
    const roles = within(await screen.findByLabelText("Role")).getAllByRole("option").map((option) => option.textContent);
    expect(roles).toEqual(["Editor", "Scriptwriter", "Client reviewer"]);
  });

  it("says in its own words why the last owner stays", async () => {
    api.listMembers.mockResolvedValue({ members: [member("lee", "Lee", "agency_owner")], nextCursor: null });
    api.removeMember.mockRejectedValue(new ApiClientError(409, "LAST_OWNER_PROTECTED", "Cannot remove the last agency_owner"));
    open();
    await choose("Actions for Lee", "Remove from workspace");
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe("A workspace needs at least one owner. Make someone else an owner first.");
  });

  // The server takes a removal in a locked workspace: a studio that cannot pay may still let people go.
  it.each([
    ["an owner", [...LOCKED_READS, "view_billing"], "Noor", "This workspace is read-only. Open Billing to fix it."],
    ["a manager", LOCKED_READS, "Priya", "This workspace is read-only. Contact your workspace owner."],
  ])("lets %s remove somebody while the workspace is read-only, and nothing else", async (_who, actions, name, reason) => {
    signIn(actions, { manage_team: "read_only", ...(actions.includes("view_billing") && { grant_privileged_role: "read_only" }) });
    open();
    await openMenu(`Actions for ${name}`);
    const change = await screen.findByRole("menuitem", { name: "Change role" });
    expect(change.getAttribute("aria-disabled")).toBe("true");
    expect(within(screen.getByRole("menu")).getByText(reason)).toBeDefined();
    const remove = screen.getByRole("menuitem", { name: "Remove from workspace" });
    expect(remove.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(remove);
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(api.removeMember).toHaveBeenCalledWith(`m-${name.toLowerCase()}`));
  });

  it("offers no removal to who may not manage the team", async () => {
    signIn(["view_studio", "view_team"]);
    open();
    await screen.findByText("Priya");
    expect(screen.queryByRole("button", { name: "Actions for Priya" })).toBeNull();
  });

  it("gives a client reviewer projects of their own client, by name", async () => {
    open();
    await choose("Actions for Sofia", "Project access");
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("checkbox", { name: "Teaser" }));
    expect(within(dialog).getByRole("checkbox", { name: "Brand film" }).getAttribute("aria-checked")).toBe("true");
    expect(within(dialog).queryByText("Podcast")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateClientAccess).toHaveBeenCalledWith("m-sofia", ["p1", "p2"]));
  });
});

describe("inviting", () => {
  it("sends an editor with no client", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Invite member" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Email"), { target: { value: " New@People.test " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send invitation" }));
    await waitFor(() =>
      expect(api.createInvitation).toHaveBeenCalledWith({ email: "new@people.test", role: "editor", employmentType: "in_house" }),
    );
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ message: "Invitation sent.", tone: "success" }));
  });

  it("asks for the client of a client reviewer, and sends the projects chosen", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Invite member" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Email"), { target: { value: "c@people.test" } });
    fireEvent.change(within(dialog).getByLabelText("Role"), { target: { value: "client_reviewer" } });
    const send = within(dialog).getByRole("button", { name: "Send invitation" });
    fireEvent.click(send);
    expect(within(dialog).getByLabelText("Client").getAttribute("aria-invalid")).toBe("true");
    expect(within(dialog).getByText("Choose the client this person reviews for.")).toBeTruthy();
    expect(api.createInvitation).not.toHaveBeenCalled();
    await within(dialog).findByRole("option", { name: "Acme" });
    fireEvent.change(within(dialog).getByLabelText("Client"), { target: { value: "acme" } });
    fireEvent.click(await within(dialog).findByRole("checkbox", { name: "Brand film" }));
    fireEvent.click(send);
    await waitFor(() =>
      expect(api.createInvitation).toHaveBeenCalledWith({
        email: "c@people.test",
        role: "client_reviewer",
        employmentType: "client_contact",
        clientId: "acme",
        projectIds: ["p1"],
      }),
    );
  });

  it("stays open with fixed words when the person is already in", async () => {
    api.createInvitation.mockRejectedValue(new ApiClientError(409, "ALREADY_WORKSPACE_MEMBER", "raw words"));
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Invite member" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Email"), { target: { value: "a@people.test" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send invitation" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe("This person is already a member of this workspace.");
  });
});

describe("a pending invitation (ARCHITECTURE 6.6)", () => {
  it("is listed only while it waits, and says when it has run out", async () => {
    open();
    const rows = within(await pending()).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => within(row).queryByText("Expired") !== null)).toEqual([false, true, false]);
    expect(await within(rows[1]!).findByText(/Acme/)).toBeDefined();
  });

  it("is sent again without a client when it has none", async () => {
    open();
    await choose(/^Actions for the Editor invitation/, "Send again");
    await waitFor(() => expect(api.createInvitation).toHaveBeenCalledTimes(1));
    const [body] = api.createInvitation.mock.calls[0]!;
    expect(body).toEqual({ email: "i-editor@invited.test", role: "editor", employmentType: "in_house" });
    expect("clientId" in body).toBe(false);
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ message: "Invitation sent again.", tone: "success" }));
  });

  it("is sent again to the same client and projects", async () => {
    open();
    await choose(/^Actions for the Client reviewer invitation/, "Send again");
    await waitFor(() =>
      expect(api.createInvitation).toHaveBeenCalledWith({
        email: "i-client@invited.test",
        role: "client_reviewer",
        employmentType: "client_contact",
        clientId: "acme",
        projectIds: ["p1"],
      }),
    );
  });

  describe("sent again by keyboard", () => {
    /** The server withdraws the old invitation, so the list comes back with another in its place. */
    const listed = (...invitations: object[]) =>
      api.createInvitation.mockImplementation(async () => {
        api.listInvitations.mockResolvedValue({ invitations, nextCursor: null, _perm: { actions: [] } });
        return {};
      });
    const sendAgain = async () => {
      open();
      const button = await screen.findByRole("button", { name: /^Actions for the Editor invitation/ });
      button.focus();
      fireEvent.keyDown(button, { key: "Enter" });
      const item = await screen.findByRole("menuitem", { name: "Send again" });
      item.focus();
      fireEvent.keyDown(item, { key: "Enter" });
      await waitFor(() => expect(button.isConnected).toBe(false));
      return button;
    };

    it("leaves focus on the menu of the invitation that took its place", async () => {
      listed(invitation("i-owner", "agency_owner"), invitation("i-new", "editor", { email: "I-Editor@invited.test" }));
      await sendAgain();
      const [, replacement] = within(await pending()).getAllByRole("listitem");
      await waitFor(() => expect(document.activeElement).toBe(within(replacement!).getByRole("button")));
    });

    it("leaves focus on the heading when none took its place", async () => {
      listed(invitation("i-owner", "agency_owner"));
      await sendAgain();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Pending invitations" })));
    });

    it("leaves focus on the members when nobody is waited for any more", async () => {
      listed();
      await sendAgain();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Members" })));
    });

    it("does not take focus from where the reader went meanwhile", async () => {
      let answer = () => {};
      api.createInvitation.mockImplementation(
        () =>
          new Promise((resolve) => {
            answer = () => {
              api.listInvitations.mockResolvedValue({ invitations: [invitation("i-new", "editor", { email: "i-editor@invited.test" })], nextCursor: null, _perm: { actions: [] } });
              resolve({});
            };
          }),
      );
      open();
      await choose(/^Actions for the Editor invitation/, "Send again");
      await waitFor(() => expect(api.createInvitation).toHaveBeenCalled());
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      const elsewhere = screen.getByRole("button", { name: "Invite member" });
      elsewhere.focus();
      answer();
      await waitFor(async () => expect(within(await pending()).getAllByRole("listitem")).toHaveLength(1));
      expect(document.activeElement).toBe(elsewhere);
    });
  });

  it("offers a manager neither sending nor withdrawing one for an owner", async () => {
    signIn(MANAGER);
    open();
    await openMenu(/^Actions for the Owner invitation/);
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["Copy link"]);
  });

  it("says who may send it when the server refuses, and reads what is allowed again", async () => {
    // The page still thinks this person is an owner.
    api.createInvitation.mockRejectedValue(forbidden());
    open();
    await choose(/^Actions for the Owner invitation/, "Send again");
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        message: "Only an owner can invite an owner or a project manager.",
        tone: "urgent",
      }),
    );
    await waitFor(() => expect(api.listInvitations.mock.calls.length).toBeGreaterThan(1));
    await waitFor(() => expect(api.getCurrentWorkspace.mock.calls.length).toBeGreaterThan(1));
    expect(JSON.stringify(toast.mock.calls)).not.toContain("policy says no");
  });

  it("is told from the next one by client, sender and time, never by address", async () => {
    api.listInvitations.mockResolvedValue({
      invitations: [
        invitation("i-1", "editor", { createdAt: "2026-12-20T09:00:00Z" }),
        invitation("i-2", "editor", { createdAt: "2026-12-20T09:20:00Z" }),
        invitation("i-3", "editor", { createdAt: "2026-12-20T09:00:00Z", inviterId: "noor" }),
        invitation("i-4", "client_reviewer", { clientId: "acme", projectIds: ["p1"], createdAt: "2026-12-20T09:00:00Z" }),
        invitation("i-5", "client_reviewer", { clientId: "zed", projectIds: ["p3"], createdAt: "2026-12-20T09:00:00Z" }),
      ],
      nextCursor: null,
      _perm: { actions: [] },
    });
    open();
    await screen.findByRole("button", { name: /invitation for Acme, sent 20 Dec, \d\d:\d\d by Maya$/ });
    const names = within(await pending()).getAllByRole("button").map((button) => button.getAttribute("aria-label")!);
    expect(new Set(names).size).toBe(5);
    expect(names[2]).toMatch(/^Actions for the Editor invitation, sent 20 Dec, \d\d:\d\d by Noor$/);
    expect(names.join()).not.toMatch(/@|\.test/);

    for (const name of names) {
      await choose(name, "Withdraw invitation");
      const dialog = await screen.findByRole("dialog");
      expect(dialog.textContent).toContain(name.replace("Actions for the ", ""));
      expect(dialog.textContent).not.toMatch(/@|\.test/);
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
  });

  it("is not sent again to a client reviewer whose client is gone", async () => {
    api.listInvitations.mockResolvedValue({
      invitations: [invitation("i-gone", "client_reviewer", { employmentType: "client_contact", projectIds: ["p1"] })],
      nextCursor: null,
      _perm: { actions: [] },
    });
    open();
    await openMenu(/^Actions for the Client reviewer invitation/);
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["Copy link", "Withdraw invitation"]);
  });

  it("is withdrawn after a question", async () => {
    open();
    await choose(/^Actions for the Editor invitation/, "Withdraw invitation");
    const dialog = await screen.findByRole("dialog");
    expect(api.revokeInvitation).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Withdraw invitation" }));
    await waitFor(() => expect(api.revokeInvitation).toHaveBeenCalledWith("i-editor"));
  });
});
