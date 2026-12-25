/**
 * B2b-2: the remaining lists. A list that is paged asks for more on request; a
 * view that sums or places what it reads (portal, comment timeline, pickers)
 * reads every page.
 */
import * as React from "react";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BillingSettings as BillingPage } from "@/components/settings/billing-settings";
import TeamManagementPage from "@/app/team/page";
import { PayoutsWorkspaceClient } from "@/components/payouts/payouts-workspace-client";
import { ProjectMembersPanel } from "@/components/projects/project-members-panel";
import { ProjectSharesPanel } from "@/components/video/project-shares-panel";
import { fetchAllComments } from "@/lib/use-cursor-list";
import { renderWithTooltips } from "./render";

const api = vi.hoisted(() => ({
  getCurrentWorkspace: vi.fn(),
  getMe: vi.fn(),
  getPayoutSummary: vi.fn(),
  getWorkspaceBilling: vi.fn(),
  listBillingInvoices: vi.fn(),
  listMembers: vi.fn(),
  listInvitations: vi.fn(),
  listClients: vi.fn(),
  listAuditLogs: vi.fn(),
  listProjectMembers: vi.fn(),
  listShareLinks: vi.fn(),
  listProjectVideos: vi.fn(),
  listProjectFolders: vi.fn(),
  listVideoComments: vi.fn(),
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  // Nothing was chosen of any list.
  return { ...actual, apiRequest: async () => ({ prefs: {} }), api: { ...actual.api, ...api } };
});
vi.mock("@/lib/auth-client", () => ({
  getApiBaseUrl: () => "http://localhost:4000",
  getRootDomain: () => "localhost",
  hasActiveSession: () => Promise.resolve(true),
  authClient: {},
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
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
});
afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  api.getCurrentWorkspace.mockResolvedValue({
    workspace: { id: "w", name: "Studio", status: "active" },
    actor: { userId: "u0", role: "agency_owner", name: "Maya", email: "maya@x.test" },
  });
  api.getMe.mockResolvedValue({ user: { name: "Nadia", email: "n@x.test" } });
});

/** Two pages of `key`, chosen by the cursor the caller passes. */
const twoPages = <T,>(key: string, first: T[], second: T[], extra: object = {}) =>
  (cursor?: string) =>
    Promise.resolve({ ...extra, [key]: cursor ? second : first, nextCursor: cursor ? null : "n1" });

const more = async () => fireEvent.click(await screen.findByRole("button", { name: "Load more" }));

const member = (n: number) => ({
  id: `m${n}`,
  userId: `u${n}`,
  role: "editor",
  employmentType: "in_house",
  clientId: null,
  name: `Person ${n}`,
  email: `p${n}@x.test`,
  projectIds: [],
  hasProjectAccess: true,
  isAssignedToProject: false,
});

describe("team page", () => {
  const invitation = (n: number) => ({
    id: `i${n}`,
    email: `invite${n}@x.test`,
    role: "editor",
    status: "pending",
    inviterId: `u${n}`,
    clientId: null,
    projectIds: [],
    createdAt: "2026-12-01T00:00:00Z",
    expiresAt: "2099-01-01T00:00:00Z",
  });
  const openTeam = () =>
    renderWithTooltips(
      <NuqsTestingAdapter>
        <TeamManagementPage />
      </NuqsTestingAdapter>,
    );
  beforeEach(() => {
    api.getCurrentWorkspace.mockResolvedValue({
      workspace: { id: "w", name: "Studio", status: "active" },
      actor: { userId: "u0", name: "Maya", email: "maya@x.test" },
      _perm: { actions: ["view_studio", "view_team", "manage_team"] },
    });
    const members = twoPages("members", [member(1)], [member(2)]);
    const invitations = twoPages("invitations", [invitation(1)], [invitation(2)], { _perm: { actions: ["manage_team"] } });
    api.listMembers.mockImplementation((_slug, page: { cursor?: string } = {}) => members(page.cursor));
    api.listInvitations.mockImplementation((_slug, page: { cursor?: string } = {}) => invitations(page.cursor));
    api.listClients.mockResolvedValue({ clients: [], nextCursor: null });
    api.listAuditLogs.mockResolvedValue({ auditLogs: [] });
  });

  it("loads more members", async () => {
    openTeam();
    await screen.findByText("Person 1");
    expect(screen.queryByText("Person 2")).toBeNull();
    await more();
    expect(await screen.findByText("Person 2")).toBeDefined();
    expect(screen.getByText("Person 1")).toBeDefined();
  });

  it("reads every page of invitations for the pending ones", async () => {
    openTeam();
    const list = await screen.findByRole("list", { name: "Pending invitations" });
    expect(list.querySelectorAll("li")).toHaveLength(2);
  });

  it("reads every client for the names and the picker", async () => {
    const clients = twoPages("clients", [{ id: "c1", name: "First" }], [{ id: "c2", name: "Second client" }]);
    api.listClients.mockImplementation((_slug, page: { cursor?: string } = {}) => clients(page.cursor));
    api.listMembers.mockResolvedValue({ members: [{ ...member(1), role: "client_reviewer", clientId: "c2" }], nextCursor: null });
    openTeam();
    expect((await screen.findAllByText(/^Second client/)).length).toBeGreaterThan(0);
  });
});

it("project members panel loads more", async () => {
  const members = twoPages("members", [member(1)], [member(2)]);
  api.listProjectMembers.mockImplementation((_id, _slug, page: { cursor?: string } = {}) => members(page.cursor));
  renderWithTooltips(<ProjectMembersPanel projectId="p1" perm={{ actions: ["manage_access"] }} />);
  await screen.findByText("Person 1");
  await more();
  expect(await screen.findByText("Person 2")).toBeDefined();
});

it("share links load more", async () => {
  const link = (n: number) => ({
    id: `l${n}`,
    scope: "folder",
    mode: "review",
    target: { type: "folder", name: `Folder ${n}`, projectId: "p1", projectName: "Film" },
    label: null,
    status: "active",
    guestCount: 0,
    undeliveredCount: 0,
    rowVersion: 0,
    _perm: { actions: [] },
  });
  const links = twoPages("shareLinks", [link(1)], [link(2)], { _perm: { actions: [] } });
  api.listShareLinks.mockImplementation((_id, _slug, page: { cursor?: string } = {}) => links(page.cursor));
  api.listProjectVideos.mockResolvedValue({ assets: [], nextCursor: null });
  api.listProjectFolders.mockResolvedValue({ folders: [] });
  renderWithTooltips(<ProjectSharesPanel projectId="p1" />);
  await screen.findByText("Folder 1");
  await more();
  expect(await screen.findByText("Folder 2")).toBeDefined();
});

it("billing invoices load more", async () => {
  const invoice = (n: number) => ({
    id: `i${n}`,
    amountCents: n * 100,
    currency: "USD",
    provider: "stripe",
    status: "paid",
    dueAt: "2026-12-01T00:00:00Z",
  });
  const invoices = twoPages("invoices", [invoice(1)], [invoice(2)], { _perm: { actions: [] } });
  api.listBillingInvoices.mockImplementation((_slug, page: { cursor?: string } = {}) => invoices(page.cursor));
  api.getCurrentWorkspace.mockResolvedValue({ workspace: { name: "S", status: "active" }, _perm: { actions: ["view_billing"] } });
  api.getWorkspaceBilling.mockResolvedValue({
    planConfig: { tierName: "standard", storageQuotaBytes: 1e9, burstPercent: 10, overageEnabled: false },
    workspaceStatus: "active",
    billedBytes: 0,
    previewBytes: 0,
    quotaState: { percentUsed: 0, level: "ok" },
    snapshots: [],
    invoices: [],
    _perm: { actions: [] },
  });
  renderWithTooltips(<BillingPage />);
  await screen.findByText(/\$1\.00/);
  expect(screen.getByText("Invoices (1+)")).toBeDefined();
  await more();
  expect(await screen.findByText(/\$2\.00/)).toBeDefined();
  expect(screen.getByText("Invoices (2)")).toBeDefined();
});

it("payout requests and ledger each load more", async () => {
  const request = (n: number) => ({
    id: `r${n}`,
    rowVersion: 0,
    editorName: `Requester ${n}`,
    amountCents: 100,
    currency: "USD",
    payoutMethod: "Wise",
    payoutDetails: "handle",
    status: "paid",
    externalReference: null,
    createdAt: "2026-12-01T00:00:00Z",
    _perm: { actions: ["view"] },
  });
  const entry = (n: number) => ({
    id: `e${n}`,
    editorName: "Priya",
    entryType: "tip",
    amountCents: 100,
    currency: "USD",
    note: `Ledger note ${n}`,
    createdAt: "2026-12-01T00:00:00Z",
  });
  api.getPayoutSummary.mockImplementation((_editor, _slug, query: { ledgerCursor?: string; requestsCursor?: string } = {}) =>
    Promise.resolve({
      payoutsEnabled: true,
      editors: [],
      ledgerEntries: [entry(query.ledgerCursor ? 2 : 1)],
      ledgerNextCursor: query.ledgerCursor ? null : "l1",
      requests: [request(query.requestsCursor ? 2 : 1)],
      requestsNextCursor: query.requestsCursor ? null : "q1",
      _perm: { actions: ["view_payouts"] },
    }),
  );
  renderWithTooltips(<PayoutsWorkspaceClient />);
  await screen.findByText(/Requester 1/);
  expect(screen.getAllByRole("button", { name: "Load more" })).toHaveLength(2);
  fireEvent.click(screen.getAllByRole("button", { name: "Load more" })[0]!);
  expect(await screen.findByText(/Requester 2/)).toBeDefined();
  await more();
  expect(await screen.findByText(/Ledger note 2/)).toBeDefined();
});

describe("comments of a version", () => {
  it("reads past the picker cap, in timeline order", async () => {
    let page = 0;
    api.listVideoComments.mockImplementation(async () => {
      page += 1;
      return {
        comments: Array.from({ length: 200 }, (_, n) => ({ id: `c${page}-${n}`, frame: 10 - page })),
        nextCursor: page < 4 ? `n${page}` : null,
      };
    });
    const comments = await fetchAllComments("v1");
    expect(comments).toHaveLength(800);
    expect(comments[0]).toMatchObject({ id: "c4-0" });
    await waitFor(() => expect(api.listVideoComments).toHaveBeenCalledTimes(4));
  });
});
