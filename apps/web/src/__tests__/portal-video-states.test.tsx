/** The portal video page's loading and refusal states use fixed copy. */
import * as React from "react";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PortalVideoReviewPage from "@/app/portal/videos/[versionId]/page";
import { ApiClientError } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

// One object, as Next gives: the page reads again when it changes.
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
const mocks = vi.hoisted(() => ({
  getPortalContext: vi.fn(),
  getVideoVersionDetail: vi.fn(),
  listVideoComments: vi.fn(),
  decideReviewRequest: vi.fn(),
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks } };
});
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useParams: () => ({ versionId: "v1" }),
}));
vi.mock("@/components/shell/client-portal-shell", () => ({
  ClientPortalShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

beforeEach(() => {
  vi.clearAllMocks();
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

describe("a client's review", () => {
  const detail = (actions: string[], openRequest: object | null) => ({
    deliverable: { id: "d1", projectId: "p1", name: "Launch teaser" },
    version: {
      id: "v1",
      deliverableId: "d1",
      versionNumber: 3,
      processingStatus: "processing",
      reviewStatus: "awaiting_review",
      openRequest,
      _perm: { actions },
    },
    versions: [{ id: "v1", versionNumber: 3 }],
  });
  const request = {
    id: "r1",
    versionId: "v1",
    stage: "client",
    status: "open",
    message: "Ready for you",
    dueAt: null,
    requestedBy: { name: "Maya", role: "project_manager" },
  };

  it("says it waits for them, and takes their decision without a row version", async () => {
    mocks.getVideoVersionDetail.mockResolvedValue(detail(["view", "approve", "request_changes"], request));
    mocks.decideReviewRequest.mockResolvedValue({});
    renderWithTooltips(<PortalVideoReviewPage />);
    expect(await screen.findByText("Waiting for your review")).toBeDefined();
    expect(screen.getByText("Ready for you")).toBeDefined();
    for (const name of ["Approve v3", "Confirm approval"]) {
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name }));
      });
    }
    expect(mocks.decideReviewRequest).toHaveBeenCalledWith("r1", { decision: "approve" }, expect.any(String));
    await waitFor(() => expect(mocks.getVideoVersionDetail).toHaveBeenCalledTimes(2));
  });

  it("shows no seats, no rule and no word of the team's own review", async () => {
    mocks.getVideoVersionDetail.mockResolvedValue(detail(["view"], request));
    renderWithTooltips(<PortalVideoReviewPage />);
    expect(await screen.findByText("In review")).toBeDefined();
    expect(screen.queryByRole("list", { name: "Reviewers" })).toBeNull();
    expect(screen.queryByRole("button", { name: /approve|request changes/i })).toBeNull();
    expect(document.body.textContent).not.toMatch(/internal|team|any one|everyone/i);
  });
});
