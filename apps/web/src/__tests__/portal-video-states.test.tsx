/** The portal video page's loading and refusal states use fixed copy. */
import * as React from "react";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PortalVideoReviewPage from "@/app/portal/videos/[versionId]/page";
import { ApiClientError } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  getPortalContext: vi.fn(),
  getVideoVersionDetail: vi.fn(),
  listVideoComments: vi.fn(),
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks } };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useParams: () => ({ versionId: "v1" }),
}));
vi.mock("@/components/shell/client-portal-shell", () => ({
  ClientPortalShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

beforeEach(() => {
  mocks.getPortalContext.mockResolvedValue({ workspace: { name: "Studio" } });
  mocks.listVideoComments.mockResolvedValue({ comments: [], nextCursor: null });
});
afterEach(cleanup);

describe("portal video page", () => {
  it("shows the player skeleton while loading", () => {
    mocks.getVideoVersionDetail.mockReturnValue(new Promise(() => {}));
    renderWithTooltips(<PortalVideoReviewPage />);
    expect(screen.getByRole("status", { name: "Loading video" })).toBeDefined();
  });

  it("asks the portal for one video, since it only shows the workspace name", () => {
    mocks.getVideoVersionDetail.mockReturnValue(new Promise(() => {}));
    renderWithTooltips(<PortalVideoReviewPage />);
    expect(mocks.getPortalContext).toHaveBeenCalledWith(undefined, { limit: 1 });
  });

  it("says a missing or hidden video is not available", async () => {
    mocks.getVideoVersionDetail.mockRejectedValue(new ApiClientError(404, "VERSION_NOT_FOUND", "server words"));
    renderWithTooltips(<PortalVideoReviewPage />);
    expect(await screen.findByText("This video is not available to you.")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offers a retry for a failure, without the server's words", async () => {
    mocks.getVideoVersionDetail.mockRejectedValue(new ApiClientError(500, "INTERNAL", "server words"));
    renderWithTooltips(<PortalVideoReviewPage />);
    expect(await screen.findByRole("button", { name: "Try again" })).toBeDefined();
    expect(screen.queryByText(/server words/)).toBeNull();
  });
});
