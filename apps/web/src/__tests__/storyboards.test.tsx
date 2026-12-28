/** Storyboards on the web (STORYBOARDS-PLAN §7, §8). */
import * as React from "react";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GuestBoard } from "@/components/guest/guest-board";
import { GuestReview } from "@/components/guest/guest-review";
import { FrameGrid } from "@/components/storyboards/frame-grid";
import { FramePanel } from "@/components/storyboards/frame-panel";
import { ApiClientError, type ShareViewResponse } from "@/lib/api-client";
import { differsFromVersion, moveTarget, parseSeconds } from "@/lib/storyboard-frames";
import { uploadFrameImage } from "@/lib/storyboard-upload";
import type { Frame } from "@/lib/storyboard-wire";
import { GuestShareProvider } from "@/lib/use-guest-share";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  board: { updateFrame: vi.fn(), startImage: vi.fn(), completeImage: vi.fn(), draftNotes: vi.fn(), shareExport: vi.fn(), getShareExport: vi.fn() },
  push: vi.fn(),
}));
vi.mock("@/lib/storyboard-api", () => ({ boardApi: mocks.board }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: mocks.push }) }));

const frame = (over: Partial<Frame> = {}): Frame => ({
  id: "f1", shotNumber: "1", caption: "Door opens", notes: "", durationMs: 2000, imageId: null,
  scriptId: null, scriptBlockId: null, taskId: null, deliverableId: null, rowVersion: 3, image: null, ...over,
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.board.draftNotes.mockResolvedValue({ comments: [], nextCursor: null });
});
afterEach(cleanup);

describe("the rules of a board's frames", () => {
  const frames = [{ id: "a" }, { id: "b" }, { id: "c" }];

  it("names the neighbours a moved frame lands between", () => {
    expect(moveTarget(frames, "a", 2)).toEqual({ afterId: "c", beforeId: null });
    expect(moveTarget(frames, "c", 0)).toEqual({ afterId: null, beforeId: "a" });
    expect(moveTarget(frames, "a", 0)).toBeNull();
    expect(moveTarget(frames, "a", 3)).toBeNull();
  });

  it("reads seconds, and refuses what is not a length", () => {
    expect([parseSeconds(""), parseSeconds("2.5"), parseSeconds("-1"), parseSeconds("601"), parseSeconds("x")]).toEqual([null, 2500, undefined, undefined, undefined]);
  });

  it("takes a freshly signed address of the same picture for no change", () => {
    const image = (signature: string) => ({ width: 1, height: 1, thumbUrl: null, displayUrl: `https://s/key?sig=${signature}` });
    expect(differsFromVersion([frame({ image: image("a") })], [frame({ image: image("b") })])).toBe(false);
    expect(differsFromVersion([frame({ caption: "Door shuts" })], [frame()])).toBe(true);
    // Notes are the team's and are not part of a version.
    expect(differsFromVersion([frame({ notes: "later" })], [frame()])).toBe(false);
  });

  it("asks for nothing when the picture is not one the server takes", async () => {
    await expect(uploadFrameImage("s1", new File(["x"], "a.svg", { type: "image/svg+xml" }))).rejects.toThrow("PNG, JPEG or WebP");
    expect(mocks.board.startImage).not.toHaveBeenCalled();
  });
});

describe("moving frames with the keyboard", () => {
  it("moves the focused frame with Alt and an arrow", () => {
    const onMove = vi.fn();
    renderWithTooltips(<FrameGrid frames={[frame(), frame({ id: "f2", shotNumber: "2" })]} ratio="16:9" selectedId="f1" onSelect={() => {}} onMove={onMove} />);
    fireEvent.keyDown(screen.getByRole("button", { name: /^Frame 1/ }), { key: "ArrowRight", altKey: true });
    expect(onMove).toHaveBeenCalledWith("f1", 1);
  });
});

describe("a frame that someone else changed", () => {
  it("keeps what was typed, sends only that, and says so", async () => {
    mocks.board.updateFrame.mockRejectedValue(new ApiClientError(409, "STALE_RESOURCE", "server words"));
    renderWithTooltips(<FramePanel storyboardId="s1" projectId="p1" ratio="16:9" frame={frame()} editable mayComment={false} refresh={async () => {}} onDeleted={() => {}} />);
    fireEvent.change(screen.getByLabelText("Caption"), { target: { value: "My words" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save frame" }));
    });
    expect(mocks.board.updateFrame).toHaveBeenCalledWith("s1", "f1", { caption: "My words", expectedRowVersion: 3 });
    expect((screen.getByLabelText("Caption") as HTMLTextAreaElement).value).toBe("My words");
    expect(mocks.push.mock.calls[0]![0].message).toMatch(/^Someone changed this frame/);
    expect(mocks.push.mock.calls[0]![0].message).not.toContain("server words");
  });
});

describe("a board on a share link", () => {
  const share = (actions: string[], downloadEnabled: boolean) =>
    ({
      scope: "storyboard", mode: "review", workspaceStatus: "active", requiresGuestEntry: false, canComment: false, canDecide: false,
      storyboard: {
        comments: [{ id: "c1", parentId: null, plainText: "Too dark", author: { name: "Gale" }, frameId: "f1", createdAt: "2026-12-01T00:00:00Z", resolvedAt: null }],
        version: {
          id: "v1", title: "Opening", aspectRatio: "16:9", projectId: "p1", versionNumber: 1, reviewStatus: "awaiting_review", downloadEnabled, publishedAt: "2026-12-01T00:00:00Z", openRequest: null, _perm: { actions },
          frames: [{ id: "f1", shotNumber: "1", caption: "Door opens", durationMs: 2000, image: null }],
        },
      },
    }) as unknown as ShareViewResponse;
  const mount = (value: ShareViewResponse) =>
    renderWithTooltips(
      <GuestShareProvider value={{ token: "tok", share: value, reload: async () => value }}>
        <GuestBoard />
      </GuestShareProvider>,
    );

  it("shows the frames with their comments, and no PDF unless both the version and the link allow it", () => {
    mount(share(["view"], true));
    expect(screen.getByText("Door opens")).toBeTruthy();
    expect(screen.getByText("Too dark")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Make PDF" })).toBeNull();
    cleanup();
    mount(share(["view", "download"], false));
    expect(screen.queryByRole("button", { name: "Make PDF" })).toBeNull();
  });

  it("is shown for what the server sends a board's link, which calls its scope a folder", () => {
    const value = { ...share(["view"], true), scope: "folder", deliverables: [], versions: [], comments: [] } as ShareViewResponse;
    renderWithTooltips(
      <GuestShareProvider value={{ token: "tok", share: value, reload: async () => value }}>
        <GuestReview />
      </GuestShareProvider>,
    );
    expect(screen.getByText("Door opens")).toBeTruthy();
  });

  it("makes the PDF on the link's own route", async () => {
    mocks.board.shareExport.mockResolvedValue({ export: { id: "e1", status: "pending", url: null } });
    mocks.board.getShareExport.mockResolvedValue({ export: { id: "e1", status: "ready", url: "https://storage.test/a.pdf" } });
    mount(share(["view", "download"], true));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Make PDF" }));
    });
    expect(mocks.board.shareExport).toHaveBeenCalledWith("tok", "v1", 4);
    await waitFor(() => expect(screen.getByRole("link", { name: "Download PDF" }).getAttribute("href")).toBe("https://storage.test/a.pdf"));
  });
});
