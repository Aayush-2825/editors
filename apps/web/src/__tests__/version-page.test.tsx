import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { VersionPage } from "@/components/review/version-page";
import { ApiClientError, type VideoVersionDetailResponse } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  getCurrentWorkspace: vi.fn(),
  listProjects: vi.fn(),
  getVideoVersionDetail: vi.fn(),
  listVideoComments: vi.fn(),
  archiveVideoAsset: vi.fn(),
  unarchiveVideoAsset: vi.fn(),
  toggleVideoVisibility: vi.fn(),
  createVideoComment: vi.fn(),
  decideReviewRequest: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("hls.js", () => ({ default: { isSupported: () => false } }));
vi.mock("@repo/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@repo/ui")>()),
  toast: mocks.toast,
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  const { push, replace, toast, ...api } = mocks;
  void [push, replace, toast];
  return { ...actual, api: { ...actual.api, ...api } };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
  usePathname: () => "/",
}));
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

type FrameCallback = (now: number, metadata: { mediaTime: number }) => void;
let frameCallbacks: FrameCallback[] = [];
const present = (mediaTime: number) =>
  act(() => {
    const pending = frameCallbacks;
    frameCallbacks = [];
    pending.forEach((callback) => callback(0, { mediaTime }));
  });

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.assign(HTMLVideoElement.prototype, {
    requestVideoFrameCallback: (callback: FrameCallback) => frameCallbacks.push(callback),
    cancelVideoFrameCallback: () => {},
  });
  HTMLMediaElement.prototype.pause = () => {};
});
afterEach(() => {
  cleanup();
  frameCallbacks = [];
});

const versionRow = (id: string, versionNumber: number) => ({
  id,
  assetId: "d1",
  versionNumber,
  fileSizeBytes: 52_428_800,
  durationMs: 41_708,
  fps: 24,
  fpsNum: 24000,
  fpsDen: 1001,
  durationFrames: 1000,
  width: 1920,
  height: 1080,
  transcodeStatus: "ready" as const,
  transcodeError: null,
  reviewStatus: "in_review" as const,
  isClientVisible: false,
  createdById: "u1",
  createdAt: "2026-12-01T00:00:00Z",
});

const detail = (archive: { actions: string[]; denied?: Record<string, string> } = { actions: ["view", "archive"] }) =>
  ({
    asset: {
      id: "d1",
      projectId: "p1",
      title: "Launch teaser",
      _perm: { ...archive, rowVersion: 7 },
    },
    version: {
      ...versionRow("v2", 2),
      uploadedBy: { name: "Priya", role: "editor" },
      _perm: { actions: ["view", "comment", "comment_client", "set_client_visible"], rowVersion: 3 },
    },
    versions: [versionRow("v2", 2), versionRow("v1", 1)],
    posterUrl: null,
    annotations: [],
    openRequest: null,
    decisions: [],
  }) as unknown as VideoVersionDetailResponse;

/** The comments route, read apart from the version. */
const COMMENTS = [
  {
    id: "c1",
    versionId: "v2",
    parentId: null,
    authorDisplayName: "Priya",
    timestampMs: null,
    frameNumber: 240,
    body: "Trim this",
    visibility: "internal",
    resolvedAt: null,
    createdAt: "2026-12-01T00:00:00Z",
    _perm: { actions: ["view", "resolve"] },
  },
];

const urls: URLSearchParams[] = [];
function open(searchParams = "") {
  mocks.listVideoComments.mockResolvedValue({ comments: COMMENTS, nextCursor: null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithTooltips(
    <QueryClientProvider client={client}>
      <NuqsTestingAdapter
        searchParams={searchParams}
        hasMemory
        onUrlUpdate={(event) => urls.push(event.searchParams)}
      >
        <VersionPage projectId="p1" versionId="v2" />
      </NuqsTestingAdapter>
    </QueryClientProvider>,
  );
}
const ready = () => screen.findByRole("heading", { name: "Launch teaser" });
const video = () => document.querySelector("video")!;
const press = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  urls.length = 0;
  mocks.getCurrentWorkspace.mockResolvedValue({
    workspace: { id: "w1", name: "Studio", status: "active" },
    actor: { userId: "u1", role: "project_manager", name: "Maya", email: "m@x.test" },
  });
  mocks.getVideoVersionDetail.mockResolvedValue(detail());
  mocks.archiveVideoAsset.mockResolvedValue({ asset: {} });
});

describe("the panel", () => {
  const panel = () => screen.getByRole("complementary", { name: "Comments, details and versions" });

  it("is one scroll without tabs: Comments, then Details, then Versions, and no drawing or coming soon", async () => {
    open();
    await ready();
    expect(screen.queryByRole("tab")).toBeNull();
    const scroll = panel().querySelector("[data-scroll]")!;
    expect([...scroll.querySelectorAll("h2")].map((h) => h.textContent)).toEqual(["Comments", "Details", "Versions"]);
    expect(screen.getByText("Trim this")).toBeDefined();
    expect(screen.queryByRole("button", { name: /draw|sketch|annotate/i })).toBeNull();
    expect(screen.queryByText(/coming soon/i)).toBeNull();
  });

  it("shows the exact rate and the rest of the file's details", async () => {
    open();
    await ready();
    const details = within(screen.getByRole("region", { name: "Details" }));
    for (const text of ["23.976 fps", "1920 × 1080", "00:00:41:16", "50.0 MB", "Priya (Editor)", "In review"]) {
      expect(details.getByText(text), text).toBeDefined();
    }
  });

  it("lists what was decided, with the reason", async () => {
    mocks.getVideoVersionDetail.mockResolvedValue({
      ...detail(),
      decisions: [
        {
          requestId: "r0",
          stage: "client",
          decision: "request_changes",
          reason: "The logo is old",
          by: { name: "Nadia", role: null, kind: "client" },
          createdAt: "2026-12-02T00:00:00Z",
        },
      ],
    });
    open();
    await ready();
    const decisions = within(screen.getByRole("list", { name: "Decisions" }));
    expect(decisions.getByText("Nadia asked for changes")).toBeDefined();
    expect(decisions.getByText("The logo is old")).toBeDefined();
  });

  it("lists the versions and opens one", async () => {
    open();
    await ready();
    const versions = within(screen.getByRole("list", { name: "All versions" }));
    fireEvent.click(versions.getByRole("button", { name: /Version 1/ }));
    expect(mocks.push).toHaveBeenCalledWith("/projects/p1/videos/v1");
  });
});

describe("the review", () => {
  const request = (extra = {}) => ({
    id: "r1",
    versionId: "v2",
    stage: "client",
    rule: "any",
    isFinal: true,
    status: "open",
    message: "Look at the end card",
    dueAt: "2027-01-04T23:59:59Z",
    requestedBy: { id: "u9", name: "Priya" },
    reviewers: [
      { id: "s1", kind: "user", userId: "u1", guestEmail: null, name: "Maya", role: "project_manager", state: "pending" },
      { id: "s2", kind: "user", userId: "u5", guestEmail: null, name: "Nadia", role: "client_reviewer", state: "approved" },
    ],
    rowVersion: 5,
    ...extra,
  });
  const inReview = (actions: string[]) => {
    const data = detail();
    data.version._perm.actions.push(...actions);
    return { ...data, openRequest: request() } as unknown as VideoVersionDetailResponse;
  };
  const bar = () => within(screen.getByRole("group", { name: "Review" }));

  it("stands under the player: versions and status, then Request changes and Approve", async () => {
    mocks.getVideoVersionDetail.mockResolvedValue(inReview(["approve", "request_changes"]));
    open();
    await ready();
    expect(bar().getByText("In review · Client")).toBeDefined();
    expect(bar().getAllByRole("button").map((button) => button.textContent)).toEqual([
      "v2Latest",
      "v1Superseded",
      "Request changes",
      "Approve v2",
    ]);
    const order = video().compareDocumentPosition(screen.getByRole("group", { name: "Review" }));
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("says who asked, until when, why, and what each reviewer has said", async () => {
    mocks.getVideoVersionDetail.mockResolvedValue(inReview([]));
    open();
    await ready();
    expect(screen.getByText(/^Asked by Priya · Due 4 Jan/)).toBeDefined();
    expect(screen.getByText("Look at the end card")).toBeDefined();
    const seats = within(screen.getByRole("list", { name: "Reviewers" })).getAllByRole("listitem");
    expect(seats.map((seat) => seat.textContent)).toEqual(["MayaWaiting", "NadiaApproved"]);
  });

  it("offers no decision to someone the server does not allow one", async () => {
    mocks.getVideoVersionDetail.mockResolvedValue(inReview([]));
    open();
    await ready();
    expect(screen.queryByRole("button", { name: /approve|request changes/i })).toBeNull();
  });

  it("decides on the request with its row version, and keeps the frame", async () => {
    mocks.getVideoVersionDetail.mockResolvedValue(inReview(["approve", "request_changes"]));
    mocks.decideReviewRequest.mockResolvedValue({});
    open("?f=100");
    await ready();
    present(0);
    await press("Approve v2");
    await press("Confirm approval");
    expect(mocks.decideReviewRequest).toHaveBeenCalledWith("r1", { decision: "approve", expectedRowVersion: 5 }, expect.any(String));
    await waitFor(() => expect(mocks.getVideoVersionDetail).toHaveBeenCalledTimes(2));
    expect(Math.floor(video().currentTime * (24000 / 1001))).toBe(100);
  });
});

describe("the address", () => {
  it("opens on the frame and note it names", async () => {
    open("?f=100&c=c1");
    await ready();
    present(0);
    expect(Math.floor(video().currentTime * (24000 / 1001))).toBe(100);
    expect(document.querySelector('[data-note="c1"]')!.getAttribute("aria-current")).toBe("true");
  });

  it("records the note and frame that were opened", async () => {
    open();
    await ready();
    present(0);
    fireEvent.click(screen.getByRole("button", { name: "Open team comment by Priya at 00:00:10:00" }));
    await waitFor(() => expect([urls.at(-1)?.get("f"), urls.at(-1)?.get("c")]).toEqual(["240", "c1"]));
  });
});

describe("archive", () => {
  it("takes two presses and sends the row version", async () => {
    open();
    await ready();
    await press("Archive");
    expect(mocks.archiveVideoAsset).not.toHaveBeenCalled();
    await press("Confirm archive");
    expect(mocks.archiveVideoAsset).toHaveBeenCalledWith("d1", 7);
    await waitFor(() => expect(mocks.getVideoVersionDetail).toHaveBeenCalledTimes(2));
  });

  it("is cancelled by Escape and by leaving the button", async () => {
    open();
    await ready();
    for (const cancel of [
      (b: HTMLElement) => fireEvent.keyDown(b, { key: "Escape" }),
      (b: HTMLElement) => fireEvent.blur(b),
    ]) {
      await press("Archive");
      cancel(screen.getByRole("button", { name: "Confirm archive" }));
      expect(screen.getByRole("button", { name: "Archive" })).toBeDefined();
    }
    expect(mocks.archiveVideoAsset).not.toHaveBeenCalled();
  });

  it("refetches and says so when someone else changed it", async () => {
    mocks.archiveVideoAsset.mockRejectedValue(new ApiClientError(409, "STALE_RESOURCE", "server words"));
    open();
    await ready();
    await press("Archive");
    await press("Confirm archive");
    expect(mocks.toast.error).toHaveBeenCalledWith("Someone else changed this. Showing the latest.");
    await waitFor(() => expect(mocks.getVideoVersionDetail).toHaveBeenCalledTimes(2));
  });

  it("is not offered to a role that may never archive", async () => {
    mocks.getVideoVersionDetail.mockResolvedValue(detail({ actions: ["view"] }));
    open();
    await ready();
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
  });
});

describe("the client switch", () => {
  it("sends the row version of the version on screen, not the video's", async () => {
    mocks.toggleVideoVisibility.mockResolvedValue({ version: {} });
    open();
    await ready();
    await press("Internal only");
    expect(mocks.toggleVideoVisibility).toHaveBeenCalledWith("v2", true, 3);
    await waitFor(() => expect(mocks.getVideoVersionDetail).toHaveBeenCalledTimes(2));
  });
});

describe("an approved version", () => {
  const primaries = () => screen.getAllByRole("button").filter((button) => button.className.includes("bg-accent-bg"));
  const approved = (perm: object, assetPerm: object) => {
    const base = detail();
    return {
      ...base,
      asset: { ...base.asset, _perm: { rowVersion: 7, ...assetPerm } },
      version: { ...base.version, reviewStatus: "approved", isClientVisible: true, _perm: { rowVersion: 3, ...perm } },
    };
  };
  const ASKS = ["request_review_internal", "request_review_client", "set_client_visible", "set_download_access"];

  it("has Deliver as its one primary action in a read-only workspace", async () => {
    mocks.getVideoVersionDetail.mockResolvedValue(
      approved(
        { actions: ["view"], denied: Object.fromEntries(ASKS.map((action) => [action, "read_only"])) },
        { actions: ["view"], denied: { deliver: "read_only" } },
      ),
    );
    open();
    expect(await screen.findByRole("button", { name: "Deliver" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send to client" }).getAttribute("aria-disabled")).toBe("true");
    expect(primaries().map((button) => button.textContent)).toEqual(["Deliver"]);
  });

  it("has Deliver as its one primary action where the client may also be asked again", async () => {
    mocks.getVideoVersionDetail.mockResolvedValue(approved({ actions: ["view", ...ASKS] }, { actions: ["view", "deliver"] }));
    open();
    expect(await screen.findByRole("button", { name: "Deliver" })).toBeTruthy();
    expect(primaries().map((button) => button.textContent)).toEqual(["Deliver"]);
  });
});

describe("loading and refusal", () => {
  it("sends a client to the portal", async () => {
    mocks.getVideoVersionDetail.mockResolvedValue({ deliverable: {}, version: {} });
    open();
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/portal/videos/v2"));
  });

  it("shows fixed copy, never the server's", async () => {
    mocks.getVideoVersionDetail.mockRejectedValue(new ApiClientError(500, "INTERNAL", "db exploded"));
    open();
    expect(await screen.findByRole("alert")).toBeDefined();
    expect(screen.queryByText(/db exploded/)).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeDefined();
  });

  it("says a missing or hidden video is not available", async () => {
    // The refusal asks who may request access; nothing here may reach the network.
    mocks.listProjects.mockResolvedValue({ projects: [], _perm: { actions: [] } });
    mocks.getVideoVersionDetail.mockRejectedValue(new ApiClientError(404, "VERSION_NOT_FOUND", "nope"));
    open();
    expect(await screen.findByText("This video is not available to you.")).toBeDefined();
  });
});

describe("the chosen audience", () => {
  const radio = () => screen.getByRole("radio", { name: "Client can see" });

  it("is kept for the signed-in user only", async () => {
    const as = (userId: string) =>
      mocks.getCurrentWorkspace.mockResolvedValue({
        workspace: { id: "w1", name: "Studio", status: "active" },
        actor: { userId, role: "project_manager", name: userId, email: `${userId}@x.test` },
      });
    const reopen = async () => {
      cleanup();
      open();
      await ready();
      return radio().getAttribute("aria-checked");
    };
    as("u1");
    open();
    await ready();
    fireEvent.click(radio());
    expect(await reopen()).toBe("true");
    as("u2");
    expect(await reopen()).toBe("false");
  });
});

describe("unarchive", () => {
  const archived = () => {
    const data = detail({ actions: ["view", "unarchive"] }) as unknown as { asset: { isArchived: boolean } };
    data.asset.isArchived = true;
    return data as unknown as VideoVersionDetailResponse;
  };

  it("replaces Archive on an archived video and sends its row version", async () => {
    mocks.getVideoVersionDetail.mockResolvedValue(archived());
    mocks.unarchiveVideoAsset.mockResolvedValue({ asset: {} });
    open();
    await ready();
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
    await press("Unarchive");
    expect(mocks.unarchiveVideoAsset).toHaveBeenCalledWith("d1", 7);
  });

  it("is not offered on a video that is not archived", async () => {
    mocks.getVideoVersionDetail.mockResolvedValue(detail({ actions: ["view", "archive"], denied: { unarchive: "state" } }));
    open();
    await ready();
    expect(screen.queryByRole("button", { name: "Unarchive" })).toBeNull();
  });
});
