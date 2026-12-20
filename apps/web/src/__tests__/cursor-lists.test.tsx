/** B2b-1: paged lists ask for more on request, and a cut picker says it was cut. */
import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccessRequestsPanel } from "@/components/projects/access-requests-panel";
import { ProjectVideosPanel } from "@/components/video/project-videos-panel";
import { fetchAll, PICKER_CAP, useCursorList } from "@/lib/use-cursor-list";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  listProjectVideos: vi.fn(),
  listProjectFolders: vi.fn(),
  deleteProjectFolder: vi.fn(),
  listProjectAccessRequests: vi.fn(),
}));

vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks } };
});

const rows = (from: number, count: number) => Array.from({ length: count }, (_, n) => ({ id: `r${from + n}` }));
const LOAD_MORE = { name: "Load more" };

afterEach(cleanup);
beforeEach(() => vi.clearAllMocks());

describe("fetchAll", () => {
  it("reads every page and says nothing is left out", async () => {
    const fetchPage = vi.fn(async ({ cursor }: { cursor?: string }) =>
      cursor ? { rows: rows(100, 5), nextCursor: null } : { rows: rows(0, 100), nextCursor: "c1" },
    );
    const result = await fetchAll(fetchPage, (page) => page.rows);
    expect([result.items.length, result.truncated]).toEqual([105, false]);
    expect(fetchPage.mock.calls).toEqual([[{ limit: 100 }], [{ cursor: "c1", limit: 100 }]]);
  });

  it("stops at the cap and reports the cut", async () => {
    let page = 0;
    const fetchPage = vi.fn(async () => ({ rows: rows(page * 100, 100), nextCursor: `c${++page}` }));
    const result = await fetchAll(fetchPage, (next) => next.rows);
    expect([result.items.length, result.truncated]).toEqual([PICKER_CAP, true]);
    expect(fetchPage).toHaveBeenCalledTimes(PICKER_CAP / 100);
  });
});

describe("useCursorList", () => {
  interface Page {
    rows: { id: string }[];
    nextCursor: string | null;
  }
  const itemsOf = (page: Page) => page.rows;

  function list(fetchPage: (cursor: string | undefined, signal: AbortSignal) => Promise<Page>) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return renderHook(() => useCursorList({ queryKey: ["t"], fetchPage, itemsOf }), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
  }

  it("keeps a row that comes again on the next page once", async () => {
    const hook = list(async (cursor) =>
      cursor ? { rows: [{ id: "b" }, { id: "c" }], nextCursor: null } : { rows: [{ id: "a" }, { id: "b" }], nextCursor: "n" },
    );
    await waitFor(() => expect(hook.result.current.items).toHaveLength(2));
    act(() => hook.result.current.loadMore());
    await waitFor(() => expect(hook.result.current.hasMore).toBe(false));
    expect(hook.result.current.items.map((row) => row.id)).toEqual(["a", "b", "c"]);
  });

  it("hands the request's AbortSignal to fetchPage, aborted when the list is left", async () => {
    let seen: AbortSignal | undefined;
    const hook = list((_cursor, signal) => {
      seen = signal;
      return new Promise<Page>(() => {});
    });
    await waitFor(() => expect(seen).toBeInstanceOf(AbortSignal));
    expect(seen!.aborted).toBe(false);
    hook.unmount();
    expect(seen!.aborted).toBe(true);
  });
});

const video = (id: string, title: string) => ({
  id,
  title,
  isArchived: false,
  assetKind: "edit",
  folderName: "Selects",
  _perm: { actions: ["view"] },
  versions: [
    { id: `v-${id}`, versionNumber: 1, transcodeStatus: "ready", fileSizeBytes: 1, _perm: { actions: ["view"] } },
  ],
});

describe("videos panel", () => {
  const COUNTS = { all: 70, unfiled: 0, archived: 3, folders: [{ folderName: "Selects", count: 70 }] };

  beforeEach(() => {
    mocks.listProjectFolders.mockResolvedValue({ folders: [] });
    mocks.listProjectVideos.mockImplementation(async (_id, _slug, query: { cursor?: string }) => ({
      _perm: { actions: ["view"] },
      folderCounts: COUNTS,
      assets: query.cursor ? [video("d2", "Second")] : [video("d1", "First")],
      nextCursor: query.cursor ? null : "next",
    }));
  });

  it("adds the next page on Load more and counts from the server", async () => {
    renderWithTooltips(<ProjectVideosPanel projectId="p1" />);
    await screen.findByText("First");
    expect(screen.getByRole("button", { name: /^All cuts/ }).textContent).toContain("70");
    expect(screen.getByRole("button", { name: /^Archived/ }).textContent).toContain("3");
    fireEvent.click(screen.getByRole("button", LOAD_MORE));
    await screen.findByText("Second");
    expect(screen.getByText("First")).toBeTruthy();
    expect(screen.queryByRole("button", LOAD_MORE)).toBeNull();
  });

  it("lists in the strip only folders with something in them, and every folder in the move menu", async () => {
    mocks.listProjectFolders.mockResolvedValue({
      folders: [{ id: "f1", name: "Selects" }, { id: "f2", name: "Empty" }],
    });
    mocks.listProjectVideos.mockResolvedValue({
      _perm: { actions: ["view"] },
      folderCounts: { all: 1, unfiled: 0, archived: 1, folders: [{ folderName: "Selects", count: 1 }] },
      assets: [{ ...video("d1", "First"), _perm: { actions: ["view", "update"] } }],
      nextCursor: null,
    });
    // jsdom has no layout; the open menu scrolls to its selection.
    Element.prototype.scrollIntoView = () => {};
    renderWithTooltips(<ProjectVideosPanel projectId="p1" />);
    await screen.findByText("First");
    expect(screen.getByRole("button", { name: /^Selects/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Empty/ })).toBeNull();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "" }), { key: "ArrowDown" });
    expect(await screen.findByRole("option", { name: "Empty" })).toBeTruthy();
  });

  describe.each([
    ["with no videos", "Empty", 0],
    ["with only archived videos", "Old cuts", 1],
  ])("a folder %s", (_case, name, archived) => {
    async function show(actions: string[]) {
      mocks.listProjectFolders.mockResolvedValue({
        folders: [{ id: "f1", name: "Selects" }, { id: "f9", name }],
      });
      mocks.listProjectVideos.mockResolvedValue({
        _perm: { actions },
        folderCounts: { all: 1, unfiled: 0, archived, folders: [{ folderName: "Selects", count: 1 }] },
        assets: [video("d1", "First")],
        nextCursor: null,
      });
      mocks.deleteProjectFolder.mockResolvedValue({ deleted: true });
      renderWithTooltips(<ProjectVideosPanel projectId="p1" />);
      await screen.findByText("First");
    }

    it("can be deleted by someone who may delete folders, and still has no filter button", async () => {
      await show(["view", "delete_folder"]);
      expect(screen.queryByRole("button", { name: new RegExp(`^${name}`) })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: `Delete folder ${name}` }));
      await waitFor(() => expect(mocks.deleteProjectFolder).toHaveBeenCalledWith("p1", "f9"));
    });

    it("offers nothing to someone who may not", async () => {
      await show(["view"]);
      expect(screen.queryByRole("button", { name: `Delete folder ${name}` })).toBeNull();
      expect(screen.queryByText(name)).toBeNull();
    });
  });

  it("asks the server for the folder instead of filtering what it has", async () => {
    renderWithTooltips(<ProjectVideosPanel projectId="p1" />);
    await screen.findByText("First");
    fireEvent.click(screen.getByRole("button", { name: /^Selects/ }));
    await waitFor(() =>
      expect(mocks.listProjectVideos).toHaveBeenLastCalledWith(
        "p1",
        undefined,
        { archived: "false", folderName: "Selects", cursor: undefined },
        expect.any(AbortSignal),
      ),
    );
  });
});

describe("access requests panel", () => {
  const request = (id: string, name: string) => ({
    id,
    project: { id: "p1", name: "Film" },
    user: { name, role: "editor" },
    message: null,
    status: "pending",
    rowVersion: 0,
    createdAt: "",
  });

  it("adds the next page on Load more", async () => {
    mocks.listProjectAccessRequests.mockImplementation(async (_slug, page: { cursor?: string }) =>
      page.cursor
        ? { requests: [request("r2", "Sam")], nextCursor: null }
        : { requests: [request("r1", "Ada")], nextCursor: "next" },
    );
    renderWithTooltips(<AccessRequestsPanel />);
    await screen.findByText("Ada");
    fireEvent.click(screen.getByRole("button", LOAD_MORE));
    await screen.findByText("Sam");
    expect(screen.getByText("Ada")).toBeTruthy();
    expect(screen.queryByRole("button", LOAD_MORE)).toBeNull();
  });
});
