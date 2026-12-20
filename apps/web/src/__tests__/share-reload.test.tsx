/** A list that cannot be read again after a change is reported as that, not as the change failing. */
import * as React from "react";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectSharesPanel } from "@/components/video/project-shares-panel";
import { ApiClientError } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  api: { listProjectVideos: vi.fn(), listProjectFolders: vi.fn(), revokeShareLink: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn() },
  reload: vi.fn(),
  list: {} as Record<string, unknown>,
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks.api } };
});
vi.mock("@repo/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@repo/ui")>();
  return { ...actual, toast: mocks.toast };
});
vi.mock("@/lib/use-cursor-list", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/use-cursor-list")>();
  return { ...actual, useCursorList: () => mocks.list };
});

afterEach(cleanup);

describe("shares panel", () => {
  it("a rejecting reload after a revoke does not say the revoke failed", async () => {
    mocks.api.listProjectVideos.mockResolvedValue({ assets: [], nextCursor: null });
    mocks.api.listProjectFolders.mockResolvedValue({ folders: [] });
    mocks.api.revokeShareLink.mockResolvedValue({});
    mocks.reload.mockRejectedValue(new ApiClientError(500, "INTERNAL", "server words"));
    const link = {
      id: "l1",
      rowVersion: 0,
      scope: "folder",
      mode: "review",
      folderName: "Cuts",
      assetId: null,
      revokedAt: null,
      _perm: { actions: ["share_link_revoke"] },
    };
    mocks.list = {
      items: [link],
      first: { _perm: { actions: [] } },
      loading: false,
      error: null,
      hasMore: false,
      loadingMore: false,
      loadMore: () => {},
      reload: mocks.reload,
    };
    renderWithTooltips(<ProjectSharesPanel projectId="p1" />);
    fireEvent.click(await screen.findByRole("button", { name: /Revoke/ }));
    await vi.waitFor(() => expect(mocks.toast.error).toHaveBeenCalled());
    expect(mocks.toast.success).toHaveBeenCalledWith("Share link revoked.");
    expect(mocks.toast.error.mock.calls.map(([text]) => text)).not.toContain("Could not revoke share link.");
  });
});
