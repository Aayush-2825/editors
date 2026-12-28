/** The published canvas as a client and a guest read it (CANVAS-MODE-PLAN §7, §12). */
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { stubBoardDom } from "@/components/canvas/__tests__/board-dom";
import { GuestCanvas } from "@/components/canvas-outside/guest-canvas";
import { PortalCanvas, PortalCanvasLink } from "@/components/canvas-outside/portal-canvas";
import { ApiClientError, type ShareViewResponse } from "@/lib/api-client";
import { GuestShareProvider } from "@/lib/use-guest-share";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  canvas: { portal: vi.fn(), publicationNotes: vi.fn(), addPublicationNote: vi.fn() },
}));
vi.mock("@/lib/canvas-api", () => ({ canvasApi: mocks.canvas }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: vi.fn() }) }));

const items = [
  { ordinal: 0, cardToken: "token-film", kind: "deliverable", x: 0, y: 0, width: 240, height: 184, view: { deliverableId: "secret-d", versionId: "secret-v", name: "Launch film", versionNumber: 2, posterUrl: null } },
  { ordinal: 1, cardToken: "token-dawn", kind: "script_block", x: 320, y: 0, width: 240, height: 128, view: { versionId: "secret-s", type: "narration", text: "Before dawn" } },
];
const publication = { id: "pub", number: 3, publishedAt: "2026-12-01T10:00:00Z", items, edges: [{ from: 0, to: 1, style: "arrow" }], _perm: { actions: ["view", "comment"] } };

beforeAll(() => import("@/components/canvas/canvas-board"));
beforeEach(() => {
  vi.resetAllMocks();
  stubBoardDom();
  mocks.canvas.portal.mockResolvedValue(publication);
  mocks.canvas.publicationNotes.mockResolvedValue({ comments: [{ id: "c1", parentId: null, plainText: "Lovely", ordinal: 1, author: { kind: "client", name: "Dana" }, createdAt: "2026-12-02T10:00:00Z" }], nextCursor: null });
  mocks.canvas.addPublicationNote.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const wrap = (node: React.ReactNode) =>
  renderWithTooltips(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const item = (title: string) => screen.findByRole("group", { name: new RegExp(`: ${title}`) });
const open = async (title: string) => {
  (await item(title)).focus();
  fireEvent.keyDown(document.activeElement!, { key: "Enter" });
};

describe("a client", () => {
  it("is shown the publication, with no change offered and no id on the page", async () => {
    wrap(<PortalCanvas projectId="p" />);
    expect(await item("Launch film")).toBeTruthy();
    expect(await screen.findByText("Lovely")).toBeTruthy();
    for (const name of ["Remove", "Arrow", "Add from project"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(document.body.innerHTML).not.toContain("secret-");
  });

  it("is told only that it is not available where nothing is published", async () => {
    mocks.canvas.portal.mockRejectedValue(new ApiClientError(404, "PUBLICATION_NOT_FOUND", "raw"));
    wrap(<PortalCanvas projectId="p" />);
    expect(await screen.findByText("Not available")).toBeTruthy();
    expect(document.body.textContent).toBe("Not available");
  });

  it("comments on the card that is open, by its number", async () => {
    wrap(<PortalCanvas projectId="p" />);
    await open("Before dawn");
    fireEvent.change(await screen.findByRole("textbox", { name: "Comment on card 2" }), { target: { value: "  Slower  " } });
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    await waitFor(() => expect(mocks.canvas.addPublicationNote).toHaveBeenCalledWith("pub", { body: "Slower", ordinal: 1, cardToken: "token-dawn" }));
  });

  const write = async () => {
    wrap(<PortalCanvas projectId="p" />);
    await open("Before dawn");
    fireEvent.change(await screen.findByRole("textbox", { name: "Comment on card 2" }), { target: { value: "Slower" } });
  };
  const textbox = (name: string) => screen.getByRole("textbox", { name }) as HTMLTextAreaElement;
  const changedCard = () => mocks.canvas.addPublicationNote.mockRejectedValueOnce(new ApiClientError(409, "CANVAS_CARD_CHANGED", "raw"));

  it("reads the canvas again when the card moved, keeps the words, and posts them on the same card", async () => {
    await write();
    changedCard();
    mocks.canvas.portal.mockResolvedValue({ ...publication, items: [{ ...items[1]!, ordinal: 0 }], edges: [] });
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    expect((await screen.findByRole("alert")).textContent).toBe("The canvas changed while you were writing. Your text is kept; check the card and post again.");
    await waitFor(() => expect(textbox("Comment on card 1").value).toBe("Slower"));
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    await waitFor(() => expect(mocks.canvas.addPublicationNote).toHaveBeenLastCalledWith("pub", { body: "Slower", ordinal: 0, cardToken: "token-dawn" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("says that the card has gone, and keeps the words", async () => {
    await write();
    changedCard();
    mocks.canvas.portal.mockResolvedValue({ ...publication, items: [items[0]!], edges: [] });
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("That card is no longer shown. Your text is kept; choose a card, or post it on the whole canvas."));
    expect(textbox("Comment on the canvas").value).toBe("Slower");
  });

  it("has a way in from a project only where something is published", async () => {
    wrap(<PortalCanvasLink projectId="p" />);
    expect((await screen.findByRole("link", { name: "Canvas" })).getAttribute("href")).toBe("/portal/projects/p/canvas");
    cleanup();
    mocks.canvas.portal.mockRejectedValue(new ApiClientError(404, "PUBLICATION_NOT_FOUND", "raw"));
    wrap(<PortalCanvasLink projectId="p" />);
    await waitFor(() => expect(mocks.canvas.portal).toHaveBeenCalledTimes(2));
    expect(document.body.textContent).toBe("");
  });
});

describe("a guest", () => {
  const share = (canvas: unknown) => ({ scope: "canvas", mode: "review", canvas, comments: [], versions: [], deliverables: [] }) as unknown as ShareViewResponse;
  const guest = (canvas: unknown) => wrap(
    <GuestShareProvider value={{ token: "tok", share: share(canvas), reload: async () => undefined } as never}>
      <GuestCanvas />
    </GuestShareProvider>,
  );

  it("reads the cards and the comments, and writes nothing", async () => {
    guest({ ...publication, comments: [{ id: "c1", parentId: null, plainText: "Lovely", ordinal: 0, createdAt: "2026-12-02T10:00:00Z" }] });
    expect(await item("Launch film")).toBeTruthy();
    expect(screen.getByText("Lovely")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.body.innerHTML).not.toContain("secret-");
  });

  it("is told when there is nothing to see", () => {
    guest(null);
    expect(screen.getByText("There is nothing to see here yet.")).toBeTruthy();
  });
});
