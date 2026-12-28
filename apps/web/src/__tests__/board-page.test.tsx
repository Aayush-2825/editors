/** The board's editor: moves that follow each other, and pictures while a version is being read. */
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BoardPage } from "@/components/storyboards/board-page";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  board: { get: vi.fn(), frames: vi.fn(), versions: vi.fn(), getVersion: vi.fn(), versionNotes: vi.fn(), draftNotes: vi.fn(), moveFrame: vi.fn(), startImage: vi.fn() },
}));
vi.mock("@/lib/storyboard-api", () => ({ boardApi: mocks.board }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: vi.fn() }) }));
vi.mock("@/components/providers", () => ({ useWorkspaceSession: () => null }));
vi.mock("@/components/studio/app-studio-frame", () => ({ AppStudioFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("next/navigation", () => ({ useParams: () => ({ storyboardId: "s1" }), useRouter: () => ({ push: vi.fn() }) }));

const frame = (id: string, shotNumber: string) => ({
  id, shotNumber, caption: id, notes: "", durationMs: null, imageId: null, scriptId: null, scriptBlockId: null, taskId: null, deliverableId: null, rowVersion: 1, image: null,
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.board.get.mockResolvedValue({ storyboard: { id: "s1", projectId: "p1", title: "Opening", aspectRatio: "16:9", status: "draft", archivedAt: null, rowVersion: 1, _perm: { actions: ["view", "update"] } } });
  mocks.board.frames.mockResolvedValue({ frames: [frame("a", "1"), frame("b", "2"), frame("c", "3")] });
  mocks.board.versions.mockResolvedValue({ versions: [{ id: "v1", storyboardId: "s1", versionNumber: 1 }], nextCursor: null });
  mocks.board.getVersion.mockResolvedValue({
    version: { id: "v1", storyboardId: "s1", aspectRatio: "16:9", versionNumber: 1, label: "First", reviewStatus: "approved", rowVersion: 1, isClientVisible: false, clientDownloadEnabled: false, openRequest: null, decisions: [], _perm: { actions: ["view"] } },
    frames: [],
  });
  mocks.board.versionNotes.mockResolvedValue({ comments: [], nextCursor: null });
});
afterEach(cleanup);

const setUp = (search = "") =>
  renderWithTooltips(
    <NuqsTestingAdapter searchParams={search} hasMemory>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BoardPage />
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );

describe("the board editor", () => {
  it("sends one move at a time, so a second does not carry a row version already used", async () => {
    mocks.board.moveFrame.mockReturnValue(new Promise(() => {}));
    setUp();
    const first = await screen.findByRole("button", { name: /^Frame 1/ });
    await act(async () => {
      fireEvent.keyDown(first, { key: "ArrowRight", altKey: true });
    });
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("button", { name: /a$/ }), { key: "ArrowRight", altKey: true });
    });
    expect(mocks.board.moveFrame).toHaveBeenCalledTimes(1);
  });

  it("adds no pasted picture to the draft while a published version is being read", async () => {
    setUp("?version=v1");
    await screen.findByText("Reading v1. A published version cannot be changed.");
    await act(async () => {
      fireEvent.paste(window, { clipboardData: { files: [new File(["x"], "a.png", { type: "image/png" })] } });
    });
    expect(mocks.board.startImage).not.toHaveBeenCalled();
  });
});
