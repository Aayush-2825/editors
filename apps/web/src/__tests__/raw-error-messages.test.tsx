/** A server message is never shown: the words come from the reason-copy map (DESIGN_SYSTEM 7). */
import * as React from "react";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientError } from "@/lib/api-client";
import { CopyError, errorCopy, GENERIC_ERROR } from "@/lib/reason-copy";

const RAW = "relation video_assets: internal server text";

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  getShareView: vi.fn(),
  createGuestSession: vi.fn(),
  getCurrentWorkspace: vi.fn(),
  listProjects: vi.fn(),
  listProjectVideos: vi.fn(),
  listProjectFolders: vi.fn(),
  createProjectFolder: vi.fn(),
  listEdited: vi.fn(),
}));

vi.mock("@repo/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@repo/ui")>();
  return { ...actual, toast: Object.assign(vi.fn(), { success: vi.fn(), info: vi.fn(), error: mocks.toastError }) };
});
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks } };
});
vi.mock("next/navigation", () => ({
  useParams: () => ({ token: "tok" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/share/tok",
}));
// The studio frame loads the session and the rail; the queue's own request is what is under test.
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import PublicShareReviewPage from "@/app/share/[token]/page";
import ReviewQueuePage from "@/app/review/page";
import { EditedSection } from "@/components/production/edited-section";
import { ShareDialog } from "@/components/review/share-dialog";
import { renderWithTooltips } from "./render";

const refusal = (status: number, code: string) => new ApiClientError(status, code, RAW);
const toasted = () => mocks.toastError.mock.calls.map((call) => String(call[0]));
const shownToast = async (copy: string) => {
  await waitFor(() => expect(toasted()).toContain(copy));
  expect(toasted().join(" ")).not.toContain(RAW);
};

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

describe("errorCopy", () => {
  it("uses the map by code, then the caller's fallback, never the server text", () => {
    expect(errorCopy(refusal(403, "FORBIDDEN"), "Could not load videos.")).toBe("You do not have permission to do that.");
    expect(errorCopy(refusal(500, "SOMETHING_NEW"), "Could not load videos.")).toBe("Could not load videos.");
    expect(errorCopy(refusal(500, "SOMETHING_NEW"))).toBe(GENERIC_ERROR);
    expect(errorCopy(new Error(RAW), "Could not load videos.")).toBe("Could not load videos.");
  });

  it("passes through a sentence the web app wrote itself", () => {
    expect(errorCopy(new CopyError("Sign in to continue."), "Fallback.")).toBe("Sign in to continue.");
  });
});

describe("screens never show a server message", () => {
  it("share page: load refusal", async () => {
    mocks.getShareView.mockRejectedValue(refusal(410, "SOMETHING_NEW"));
    renderWithTooltips(<PublicShareReviewPage />);
    await screen.findByText("Share link is invalid or expired.");
    expect(document.body.textContent).not.toContain(RAW);
  });

  it("share page: guest entry refusal", async () => {
    mocks.getShareView.mockResolvedValue({ requiresPasscode: true, deliverables: [], versions: [], comments: [] });
    mocks.createGuestSession.mockRejectedValue(refusal(403, "INVALID_PASSCODE"));
    renderWithTooltips(<PublicShareReviewPage />);
    fireEvent.submit((await screen.findByRole("button", { name: "Open video" })).closest("form")!);
    await shownToast("That passcode is not right.");
  });

  it("project page: group refusal", async () => {
    mocks.listProjectVideos.mockResolvedValue({ assets: [], nextCursor: null, folderCounts: { all: 0, unfiled: 0, archived: 0, folders: [] } });
    mocks.listProjectFolders.mockResolvedValue({ folders: [] });
    mocks.listEdited.mockResolvedValue({ items: [], nextCursor: null });
    mocks.createProjectFolder.mockRejectedValue(refusal(500, "SOMETHING_NEW"));
    renderWithTooltips(
      <NuqsTestingAdapter>
        <EditedSection projectId="p" perm={{ actions: ["create_folder"] }} canShare={false} onOpenPanel={() => {}} />
      </NuqsTestingAdapter>,
    );
    fireEvent.keyDown(await screen.findByRole("button", { name: "Actions for Edited" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "New group…" }));
    fireEvent.change(await screen.findByLabelText("Group name"), { target: { value: "Selects" } });
    fireEvent.click(screen.getByRole("button", { name: "Create group" }));
    expect((await screen.findByRole("alert")).textContent).toBe(GENERIC_ERROR);
    expect(document.body.textContent).not.toContain(RAW);
  });

  it("review queue: load refusal", async () => {
    mocks.getCurrentWorkspace.mockRejectedValue(refusal(500, "SOMETHING_NEW"));
    mocks.listProjects.mockResolvedValue({ projects: [] });
    renderWithTooltips(<ReviewQueuePage />);
    await shownToast("Could not load review queue.");
  });

  it("share dialog: create refusal", async () => {
    renderWithTooltips(<ShareDialog onCreateShareLink={() => Promise.reject(refusal(500, "SOMETHING_NEW"))} />);
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    fireEvent.submit(screen.getByRole("button", { name: "Generate link" }).closest("form")!);
    await shownToast(GENERIC_ERROR);
  });
});
