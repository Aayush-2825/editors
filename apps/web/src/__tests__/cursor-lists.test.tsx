/** B2b-1: paged lists ask for more on request, and a cut picker says it was cut. */
import * as React from "react";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccessRequestsPanel } from "@/components/projects/access-requests-panel";
import { ProjectVideosPanel } from "@/components/video/project-videos-panel";
import { fetchAll, PICKER_CAP } from "@/lib/use-cursor-list";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  listProjectVideos: vi.fn(),
  listProjectFolders: vi.fn(),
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

  it("asks the server for the folder instead of filtering what it has", async () => {
    renderWithTooltips(<ProjectVideosPanel projectId="p1" />);
    await screen.findByText("First");
    fireEvent.click(screen.getByRole("button", { name: /^Selects/ }));
    await waitFor(() =>
      expect(mocks.listProjectVideos).toHaveBeenLastCalledWith("p1", undefined, {
        archived: "false",
        folderName: "Selects",
        cursor: undefined,
      }),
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
