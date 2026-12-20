/** Deliverable rows show versions and review status; the queue skips archived videos. */
import * as React from "react";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ReviewQueuePage from "@/app/review/page";
import { ProjectVideosPanel } from "@/components/video/project-videos-panel";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  getCurrentWorkspace: vi.fn(),
  listProjects: vi.fn(),
  listProjectVideos: vi.fn(),
  listProjectFolders: vi.fn(),
  unarchiveVideoAsset: vi.fn(),
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks } };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/" }));
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const version = (versionNumber: number, reviewStatus: string) => ({
  id: `v${versionNumber}`,
  versionNumber,
  reviewStatus,
  transcodeStatus: "ready",
  fileSizeBytes: 1000,
  durationMs: 1000,
  isClientVisible: false,
  createdAt: "2026-12-01T00:00:00Z",
  _perm: { actions: ["view"] },
});
const asset = (id: string, title: string, isArchived: boolean) => ({
  id,
  title,
  isArchived,
  assetKind: "edit",
  folderName: null,
  versions: [version(2, "changes_requested"), version(1, "superseded")],
  _perm: isArchived ? { actions: ["view", "unarchive"], rowVersion: 3 } : { actions: ["view"], rowVersion: 1 },
});

beforeEach(() => {
  mocks.getCurrentWorkspace.mockResolvedValue({
    workspace: { name: "Studio", status: "active" },
    actor: { userId: "u1", role: "project_manager", name: "Maya", email: "m@x.test" },
  });
  mocks.listProjects.mockResolvedValue({ projects: [{ id: "p1", name: "Film" }] });
  mocks.listProjectFolders.mockResolvedValue({ folders: [] });
  // The server does the archived filtering and the counting.
  mocks.listProjectVideos.mockImplementation(async (_projectId, _slug, query: { archived?: string }) => ({
    _perm: { actions: ["view"] },
    nextCursor: null,
    folderCounts: { all: 1, unfiled: 1, archived: 1, folders: [] },
    assets: [asset("d1", "Live cut", false), asset("d2", "Old cut", true)].filter(
      (row) => query?.archived === undefined || row.isArchived === (query.archived === "true"),
    ),
  }));
});
afterEach(cleanup);

describe("deliverable rows", () => {
  it("shows the version stack and the latest review status", async () => {
    renderWithTooltips(<ProjectVideosPanel projectId="p1" />);
    const row = (await screen.findByText("Live cut")).closest("[data-deliverable]") as HTMLElement;
    expect(within(row).getByRole("list", { name: "Versions" }).textContent).toMatch(/v2.*v1.*Superseded/);
    const badge = within(row).getByText("Changes requested");
    expect(badge.getAttribute("data-status")).toBe("urgent");
  });
});

describe("archived filter", () => {
  it("keeps archived videos out of the list until asked, and unarchives from there", async () => {
    mocks.unarchiveVideoAsset.mockResolvedValue({ asset: {} });
    renderWithTooltips(<ProjectVideosPanel projectId="p1" />);
    await screen.findByText("Live cut");
    expect(screen.queryByText("Old cut")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^Archived/ }));
    const row = (await screen.findByText("Old cut")).closest("[data-deliverable]") as HTMLElement;
    expect(screen.queryByText("Live cut")).toBeNull();
    await act(async () => {
      fireEvent.click(within(row).getByRole("button", { name: "Unarchive" }));
    });
    expect(mocks.unarchiveVideoAsset).toHaveBeenCalledWith("d2", 3);
  });
});

describe("review queue", () => {
  it("does not list an archived deliverable", async () => {
    renderWithTooltips(<ReviewQueuePage />);
    expect(await screen.findByText("Live cut")).toBeDefined();
    expect(screen.queryByText("Old cut")).toBeNull();
  });
});
