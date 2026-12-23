import * as React from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import ClientPortalPage from "@/app/portal/page";
import PublicShareReviewPage from "@/app/share/[token]/page";
import { ProjectSharesPanel } from "@/components/video/project-shares-panel";
import { externalNotes } from "@/components/review/notes";
import { toPlayerVersion } from "@/lib/external-review";
import { renderWithTooltips } from "./render";
import type { ClientCommentRow, ClientDeliverableRow, ClientVersionRow } from "@/lib/api-client";

const api = vi.hoisted(() => ({
  getPortalContext: vi.fn(),
  getMe: vi.fn(),
  getShareView: vi.fn(),
  listShareLinks: vi.fn(),
  listProjectVideos: vi.fn(),
  listProjectFolders: vi.fn(),
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...api } };
});
vi.mock("hls.js", () => ({ default: { isSupported: () => false } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  useParams: () => ({ token: "t" }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/auth-client", () => ({
  getApiBaseUrl: () => "http://localhost:4000",
  getRootDomain: () => "localhost",
  hasActiveSession: vi.fn().mockResolvedValue(true),
  authClient: { signOut: vi.fn() },
}));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
beforeEach(() => vi.clearAllMocks());

const version = (actions: string[]): ClientVersionRow => ({
  id: "v1",
  deliverableId: "d1",
  versionNumber: 1,
  processingStatus: "processing",
  reviewStatus: "in_preparation",
  durationFrames: 48,
  fpsNum: 24,
  fpsDen: 1,
  width: 1920,
  height: 1080,
  createdAt: "2026-12-01T00:00:00Z",
  posterUrl: null,
  openRequest: null,
  _perm: { actions },
});

const deliverable = (status: ClientDeliverableRow["status"]): ClientDeliverableRow => ({
  id: "d1",
  projectId: "p1",
  name: "Launch teaser",
  folderName: null,
  status,
  deliveredAt: null,
  versionCount: 1,
  currentVersion: { id: "v1", versionNumber: 1, reviewStatus: status ?? "in_preparation" },
  _perm: { actions: ["view"] },
});

const comment: ClientCommentRow = {
  id: "c1",
  versionId: "v1",
  parentId: null,
  frame: 24,
  plainText: "Tighten the intro",
  annotations: [],
  author: { kind: "guest", name: "Gale", role: null },
  createdAt: "2026-12-01T00:00:00Z",
  resolvedAt: null,
  _perm: { actions: ["view"] },
};

describe("player adapter", () => {
  it("passes the exact rate and the stored frame through", () => {
    const ntsc = { ...version([]), fpsNum: 24000, fpsDen: 1001, durationFrames: 2000 };
    expect(toPlayerVersion(ntsc)).toMatchObject({ fpsNum: 24000, fpsDen: 1001, durationFrames: 2000 });
    expect(externalNotes([{ ...comment, frame: 1800 }])[0]).toMatchObject({
      frame: 1800,
      body: "Tighten the intro",
      author: "Gale",
      audience: "client",
    });
  });

  it("keeps a general note without a frame", () => {
    expect(externalNotes([{ ...comment, frame: null }])[0]!.frame).toBeNull();
  });
});

describe("portal", () => {
  const portal = (status: ClientDeliverableRow["status"]) => ({
    workspace: { id: "w", name: "Studio", slug: "studio", status: "active" },
    client: { id: "c", name: "Northstar", company: null },
    projects: [{ id: "p1", name: "Film", status: "active", dueAt: null, _perm: { actions: ["view"] } }],
    deliverables: [deliverable(status)],
    versions: [version(["view"])],
  });

  it.each([
    ["awaiting_review", "Waiting for your approval"],
    ["in_preparation", "Latest video"],
    ["approved", "All caught up"],
  ] as const)("a %s video reads '%s'", async (status, label) => {
    api.getPortalContext.mockResolvedValue(portal(status));
    api.getMe.mockResolvedValue({ user: { name: "Nadia", email: "n@x.test" } });
    render(<ClientPortalPage />);
    expect(await screen.findByText(label)).toBeDefined();
    // Approved or not, the video can still be opened.
    expect(screen.getAllByRole("link").some((a) => a.getAttribute("href") === "/portal/videos/v1")).toBe(true);
  });
});

describe("share page", () => {
  const share = (actions: string[], guest: { name: string; email: string } | null) => ({
    requiresPasscode: false,
    requiresGuestEntry: !guest,
    guest,
    workspaceName: "Studio",
    scope: "video",
    mode: "review",
    deliverables: [deliverable("in_preparation")],
    versions: [{ ...version(actions), processingStatus: "ready" as const }],
    comments: [comment],
  });

  it("offers notes and download only when the server allows them", async () => {
    api.getShareView.mockResolvedValue(share(["view"], null));
    render(<PublicShareReviewPage />);
    expect(await screen.findByText("Tighten the intro")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Post note" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
  });

  it("shows them to a guest who may", async () => {
    api.getShareView.mockResolvedValue(
      share(["view", "comment", "download"], { name: "Gale", email: "g@x.test" }),
    );
    render(<PublicShareReviewPage />);
    expect(await screen.findByRole("button", { name: "Post note" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Download" })).toBeDefined();
  });
});

describe("shares panel", () => {
  const link = (actions: string[]) => ({
    id: "l1",
    rowVersion: 0,
    scope: "video",
    mode: "review",
    assetId: null,
    projectId: "p1",
    folderName: null,
    hasPasscode: false,
    expiresAt: null,
    canComment: true,
    canApprove: false,
    canDownload: false,
    revokedAt: null,
    createdAt: "2026-12-01T00:00:00Z",
    _perm: { actions },
  });

  beforeEach(() => {
    api.listProjectVideos.mockResolvedValue({ assets: [] });
    api.listProjectFolders.mockResolvedValue({ folders: [] });
  });

  it("follows the server: no create when read-only, revoke still offered", async () => {
    api.listShareLinks.mockResolvedValue({
      _perm: { actions: ["view"], denied: { share_link_create: "read_only" } },
      shareLinks: [link(["share_link_revoke"])],
    });
    renderWithTooltips(<ProjectSharesPanel projectId="p1" />);
    expect(await screen.findByRole("button", { name: /Revoke/ })).toBeDefined();
    expect(screen.queryByRole("button", { name: /New share link/ })).toBeNull();
  });
});
