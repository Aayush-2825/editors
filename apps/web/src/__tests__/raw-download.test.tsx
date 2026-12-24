/** A whole raw folder to the disk (MASTER-EXECUTION-PLAN, RD1): the manifest, links in batches, the files, the tray. */
import * as React from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UploadTray } from "@/components/uploads/upload-tray";
import { UploadsProvider, useFolderDownload } from "@/components/uploads/uploads-provider";
import { ApiClientError } from "@/lib/api-client";
import type { FolderDownload } from "@/lib/raw-download";
import { announceSessionBoundary } from "@/lib/session-boundary";
import { FakeDirectory } from "./fake-directory";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({ getRawManifest: vi.fn(), getRawDownloadLinks: vi.fn(), saveFiles: vi.fn(), fetch: vi.fn() }));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, getRawManifest: mocks.getRawManifest, getRawDownloadLinks: mocks.getRawDownloadLinks } };
});
vi.mock("@/lib/save-files", () => ({ saveFiles: mocks.saveFiles }));

type ManifestFile = { id: string; path: string; sizeBytes: number };
const bytesOf = (id: string) => `bytes of ${id}`;
const entry = (id: string, path = `${id}.mov`, sizeBytes = bytesOf(id).length): ManifestFile => ({ id, path, sizeBytes });
const many = (count: number, from = 0) => Array.from({ length: count }, (_, index) => entry(`f${from + index}`));

let disk: FakeDirectory;
let download: FolderDownload;
/** Links that storage no longer takes. */
let expired: Set<string>;
/** What storage answers for a file instead of its contents: a status, or a rejection. */
let trouble: Map<string, number | Error>;
let round: number;

const idOf = (url: string) => new URL(url).pathname.slice(1);
const asked = () => mocks.getRawDownloadLinks.mock.calls.map(([, ids]) => ids as string[]);
const fetched = () => mocks.fetch.mock.calls.map(([url]) => idOf(url as string));
const manifest = (...pages: ManifestFile[][]) =>
  mocks.getRawManifest.mockImplementation((_project: string, { cursor }: { cursor?: string }) => {
    const at = Number(cursor ?? 0);
    return Promise.resolve({ files: pages[at], nextCursor: at + 1 < pages.length ? String(at + 1) : null });
  });

beforeEach(() => {
  vi.resetAllMocks();
  disk = new FakeDirectory();
  expired = new Set();
  trouble = new Map();
  round = 0;
  mocks.getRawDownloadLinks.mockImplementation((_project: string, ids: string[]) => {
    round += 1;
    return Promise.resolve({
      files: ids.map((id) => ({ id, fileName: `${id}.mov`, url: `https://storage.test/${id}?signature=secret-${round}` })),
      expiresInSeconds: 300,
    });
  });
  mocks.fetch.mockImplementation((url: string, { signal }: RequestInit) => {
    if (signal?.aborted) return Promise.reject(new DOMException("x", "AbortError"));
    const problem = trouble.get(idOf(url));
    if (problem instanceof Error) return Promise.reject(problem);
    if (expired.has(url)) return Promise.resolve(new Response("expired", { status: 403 }));
    return Promise.resolve(problem ? new Response("no", { status: problem }) : new Response(`bytes of ${idOf(url)}`));
  });
  vi.stubGlobal("fetch", mocks.fetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function Grab() {
  const current = useFolderDownload()!;
  React.useEffect(() => {
    download = current;
  }, [current]);
  return null;
}
const show = () =>
  renderWithTooltips(
    <UploadsProvider>
      <Grab />
      <UploadTray />
    </UploadsProvider>,
  );
const start = (into: FakeDirectory | null = disk) =>
  act(async () => download.start({ projectId: "p1", folderId: "day1", name: "Day 1", into: into?.handle ?? null }));
const tray = () => screen.getByRole("region", { name: "Downloads" });
const press = (name: string) => act(async () => void fireEvent.click(within(tray()).getByRole("button", { name })));
const says = (text: string | RegExp) => waitFor(() => expect(within(tray()).getByText(text)).toBeTruthy());

describe("the manifest and its links", () => {
  it("reads every page, then asks for links 200 at a time, each file once", async () => {
    manifest(many(300), many(150, 300));
    show();
    await start();
    await says("450 downloaded");
    expect(mocks.getRawManifest.mock.calls.map(([project, query]) => [project, query])).toEqual([
      ["p1", { folderId: "day1" }],
      ["p1", { folderId: "day1", cursor: "1" }],
    ]);
    expect(asked().map((ids) => ids.length)).toEqual([200, 200, 50]);
    expect(new Set(asked().flat()).size).toBe(450);
    expect(Object.keys(disk.tree())).toHaveLength(450);
  });

  it("leaves the folder out for everything there is", async () => {
    manifest([entry("a")]);
    show();
    await act(async () => download.start({ projectId: "p1", folderId: null, name: "Raw", into: disk.handle }));
    await says("1 downloaded");
    expect(mocks.getRawManifest.mock.calls[0]![1]).toEqual({});
    expect(disk.tree()).toEqual({ "Raw/a.mov": "bytes of a" });
  });

  it("does not read a list for ever that says its first page comes next", async () => {
    mocks.getRawManifest.mockResolvedValue({ files: [entry("a")], nextCursor: "same" });
    show();
    await start();
    await says("The list of files could not be read.");
    expect(mocks.getRawManifest.mock.calls.length).toBeLessThan(4);
  });

  it("says so when there is no file, and makes no folder on the disk", async () => {
    manifest([]);
    show();
    await start();
    await says("Day 1 has no files to download.");
    expect(disk.inside.size).toBe(0);
    expect(asked()).toEqual([]);
  });

  it("stops at once when the list is refused, and starts it again when asked", async () => {
    manifest([entry("a")]);
    mocks.getRawManifest.mockRejectedValueOnce(new ApiClientError(404, "NOT_FOUND", "server words"));
    show();
    await start();
    await says("This is no longer available.");
    expect(mocks.getRawManifest).toHaveBeenCalledTimes(1);
    await press("Resume remaining");
    await says("1 downloaded");
  });
});

it("cancels while the files are listed, and lists them again", async () => {
  mocks.getRawManifest.mockImplementationOnce(() => new Promise(() => {}));
  show();
  await start();
  await says("Listing the files of Day 1…");
  await press("Cancel");
  await says("Day 1 was not downloaded");
  manifest([entry("a")]);
  mocks.getRawManifest.mockClear();
  await act(async () => {
    download.resume();
    download.resume();
  });
  await says("1 downloaded");
  expect(mocks.getRawManifest).toHaveBeenCalledTimes(1);
});

describe("a server that stumbles", () => {
  const badGateway = () => new ApiClientError(502, "HTTP_502", "server words");
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));

  it("asks again for the page of the list that failed, and only for that one", async () => {
    manifest([entry("a")], [entry("b")]);
    const answer = mocks.getRawManifest.getMockImplementation()!;
    let failures = 1;
    mocks.getRawManifest.mockImplementation((project: string, query: { cursor?: string }) =>
      query.cursor === "1" && failures-- > 0 ? Promise.reject(badGateway()) : answer(project, query),
    );
    show();
    await start();
    await wait(1500);
    expect(within(tray()).getByText("2 downloaded")).toBeTruthy();
    expect(mocks.getRawManifest.mock.calls.map(([, { cursor }]) => cursor)).toEqual([undefined, "1", "1"]);
  });

  it("asks again for links when the connection drops while they are renewed", async () => {
    manifest(many(4));
    const links = mocks.getRawDownloadLinks.getMockImplementation()!;
    mocks.fetch.mockImplementation((url: string) =>
      Promise.resolve(url.endsWith("secret-1") ? new Response("expired", { status: 403 }) : new Response(bytesOf(idOf(url)))),
    );
    let asks = 0;
    mocks.getRawDownloadLinks.mockImplementation((project: string, ids: string[]) => {
      asks += 1;
      return asks === 2 ? Promise.reject(new TypeError("Failed to fetch")) : links(project, ids);
    });
    show();
    await start();
    await wait(1500);
    expect(within(tray()).getByText("4 downloaded")).toBeTruthy();
  });

  it.each([
    ["502", badGateway, "The list of files could not be read."],
    ["a lost connection", () => new TypeError("Failed to fetch"), "The list of files could not be read."],
  ])("gives up after three more tries of %s, further apart each time", async (_name, problem, note) => {
    mocks.getRawManifest.mockImplementation(() => Promise.reject(problem()));
    show();
    await start();
    expect(mocks.getRawManifest).toHaveBeenCalledTimes(1);
    for (const [ms, calls] of [[1000, 2], [1999, 2], [1, 3], [3999, 3], [1, 4]] as const) {
      await wait(ms);
      expect(mocks.getRawManifest).toHaveBeenCalledTimes(calls);
    }
    await wait(60_000);
    expect(mocks.getRawManifest).toHaveBeenCalledTimes(4);
    expect(within(tray()).getByText(note)).toBeTruthy();
    expect(within(tray()).getByRole("button", { name: "Resume remaining" })).toBeTruthy();
  });

  it("does not ask again once it is cancelled", async () => {
    mocks.getRawManifest.mockImplementation(() => Promise.reject(badGateway()));
    show();
    await start();
    await press("Cancel");
    await wait(60_000);
    expect(mocks.getRawManifest).toHaveBeenCalledTimes(1);
  });
});

describe("a storage that refuses fresh links", () => {
  it("stops with its reason after a few files, whatever the size of the folder", async () => {
    manifest(many(300));
    mocks.fetch.mockImplementation(() => Promise.resolve(new Response("no", { status: 403 })));
    show();
    await start();
    await says("Storage is refusing the downloads. Try again in a few minutes.");
    await says("Stopped: 0 of 300 downloaded");
    // One batch, then one link for each file that asked.
    expect(asked().length).toBeLessThanOrEqual(5);
    expect(asked().slice(1).every((ids) => ids.length === 1)).toBe(true);
    expect(fetched().length).toBeLessThanOrEqual(9);

    mocks.fetch.mockImplementation((url: string) => Promise.resolve(new Response(bytesOf(idOf(url)))));
    await press("Resume remaining");
    await says("300 downloaded");
  });

  it("asks for the one file alone when only one is refused, and keeps the others' links", async () => {
    manifest(many(250));
    trouble.set("f5", 403);
    show();
    await start();
    await says("249 downloaded, 1 failed");
    expect(asked().filter((ids) => ids.length === 1)).toEqual([["f5"], ["f5"]]);
    expect(asked()).toHaveLength(4);
  });
});

it("does not blame the storage for a few refused files among many that arrive", async () => {
  manifest(many(120));
  for (const id of ["f5", "f40", "f80", "f110"]) trouble.set(id, 403);
  show();
  await start();
  await says("116 downloaded, 4 failed");
});

describe("a link that runs out", () => {
  it("gets fresh links for what is left of the batch, and goes on", async () => {
    manifest(many(10));
    const first: string[] = [];
    mocks.fetch.mockImplementation((url: string) => {
      // From the fifth file on, the links of the first round are refused.
      if (url.endsWith("secret-1")) {
        first.push(idOf(url));
        if (first.length > 4) return Promise.resolve(new Response("expired", { status: 403 }));
      }
      return Promise.resolve(new Response(`bytes of ${idOf(url)}`));
    });
    show();
    await start();
    await says("10 downloaded");
    // One new link that works shows that the others of its batch are over too.
    const [batch, alone, ...rest] = asked();
    expect(batch).toHaveLength(10);
    expect(alone).toHaveLength(1);
    expect(asked().length).toBeLessThanOrEqual(5);
    expect(rest.some((ids) => ids.includes("f8") && ids.includes("f9"))).toBe(true);
    expect(Object.keys(disk.tree())).toHaveLength(10);
  });

  it("does not try a link it knows to be too old", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
    manifest(many(5));
    let served = 0;
    mocks.fetch.mockImplementation((url: string) => {
      served += 1;
      if (served === 3) vi.setSystemTime(1_000_000 + 300_000);
      return Promise.resolve(new Response(`bytes of ${idOf(url)}`));
    });
    show();
    await start();
    await says("5 downloaded");
    expect(asked()).toEqual([["f0", "f1", "f2", "f3", "f4"], expect.arrayContaining(["f3", "f4"])]);
    expect(mocks.fetch.mock.calls.filter(([url]) => /f[34]\?signature=secret-1/.test(url as string))).toEqual([]);
  });

  it("gives a file up after three links, and the others go on", async () => {
    manifest([entry("bad"), entry("good")]);
    trouble.set("bad", 403);
    show();
    await start();
    await says("1 downloaded, 1 failed");
    expect(fetched().filter((id) => id === "bad")).toHaveLength(3);
    expect(asked()).toHaveLength(3);
    expect(disk.tree()).toEqual({ "Day 1/good.mov": "bytes of good" });
  });

  it("tries a dropped connection again with the same link", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    manifest([entry("a")]);
    mocks.fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    show();
    await start();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(within(tray()).getByText("1 downloaded")).toBeTruthy();
    expect(asked()).toHaveLength(1);
    expect(fetched()).toEqual(["a", "a"]);
  });
});

describe("on the disk", () => {
  it("keeps files of one path apart and cleans names the disk refuses", async () => {
    manifest([entry("id-000001", "Cam: A/take?.mov"), entry("id-000002", "Cam: A/take?.mov"), entry("id-000003", "Cam: A/TAKE*.mov"), entry("id-000004", "end. ")]);
    show();
    await start();
    await says("4 downloaded");
    expect(disk.tree()).toEqual({
      "Day 1/Cam_ A/take_.mov": "bytes of id-000001",
      "Day 1/Cam_ A/take_ (000002).mov": "bytes of id-000002",
      "Day 1/Cam_ A/TAKE_ (000003).mov": "bytes of id-000003",
      "Day 1/end": "bytes of id-000004",
    });
  });

  it("writes into a folder of its own, and never over what is there", async () => {
    const theirs = await disk.getDirectoryHandle("Day 1", { create: true });
    await theirs.getFileHandle("a.mov", { create: true });
    (theirs.inside.get("a.mov") as { text: string }).text = "mine";
    manifest([entry("a")]);
    show();
    await start();
    await says("1 downloaded");
    expect(disk.tree()).toEqual({ "Day 1/a.mov": "mine", "Day 1 (2)/a.mov": "bytes of a" });
  });

  it("leaves nothing of a file that did not arrive whole", async () => {
    manifest([entry("a"), entry("b")]);
    disk.broken.set("a.mov", "UnknownError");
    show();
    await start();
    await says("1 downloaded, 1 failed");
    expect(disk.tree()).toEqual({ "Day 1/b.mov": "bytes of b" });
  });

  it("takes away nothing of another file when a folder cannot be made", async () => {
    manifest([entry("a", "a.mov"), entry("b", "Drone/a.mov")]);
    trouble.set("b", 500);
    disk.broken.set("Drone", "UnknownError");
    show();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await start();
    expect(disk.tree()).toEqual({ "Day 1/a.mov": "bytes of a" });
    // Only now, with the other file there, does it come to the folder.
    trouble.clear();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(within(tray()).getByText("1 downloaded, 1 failed")).toBeTruthy();
    expect(disk.tree()).toEqual({ "Day 1/a.mov": "bytes of a" });
  });

  it("makes a new folder on a retry when the first was deleted", async () => {
    manifest([entry("a"), entry("b", "Drone/b.mov")]);
    trouble.set("b", 404);
    show();
    await start();
    await says("1 downloaded, 1 failed");
    await disk.removeEntry("Day 1");
    trouble.clear();
    await press("Retry failed files");
    await says("Show files");
    await press("Show files");
    await says("The folder on your disk was moved or deleted. Try again to make a new one.");
    await press("Retry failed files");
    await says("2 downloaded");
    expect(disk.tree()).toEqual({ "Day 1/Drone/b.mov": "bytes of b" });
  });

  it("stays in its folder when only one file of it cannot be found", async () => {
    manifest([entry("a"), entry("b")]);
    disk.broken.set("a.mov", "NotFoundError");
    show();
    await start();
    await says("1 downloaded, 1 failed");
    await press("Retry failed files");
    await says("2 downloaded");
    expect(disk.tree()).toEqual({ "Day 1/a.mov": "bytes of a", "Day 1/b.mov": "bytes of b" });
  });

  it.each([
    ["short", "bytes"],
    ["long", "bytes of a and of another"],
  ])("does not take a file that came too %s for a whole one", async (_name, body) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    manifest([entry("a")]);
    mocks.fetch.mockImplementation(() => Promise.resolve(new Response(body)));
    show();
    await start();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(within(tray()).getByText("0 downloaded, 1 failed")).toBeTruthy();
    expect(fetched()).toHaveLength(3);
    expect(disk.tree()).toEqual({});
    await press("Show files");
    expect(within(tray()).getByText("It did not arrive whole.")).toBeTruthy();
  });

  it("waits for the answer when the browser asks whether it may write", async () => {
    manifest([entry("a"), entry("b")]);
    disk.broken.set("a.mov", "NotAllowedError");
    disk.broken.set("b.mov", "NotAllowedError");
    show();
    await start();
    await says("The browser may no longer write to that folder.");
    disk.broken.clear();
    mocks.fetch.mockClear();

    disk.permission = "denied";
    await press("Resume remaining");
    await says("The browser may no longer write to that folder.");
    expect(fetched()).toEqual([]);

    let answer: (state: string) => void = () => {};
    disk.permission = new Promise<string>((resolve) => (answer = resolve));
    await press("Resume remaining");
    expect(fetched()).toEqual([]);
    await act(async () => answer("granted"));
    await says("2 downloaded");
  });

  it("starts nothing when it is closed while the browser asks", async () => {
    manifest([entry("a")]);
    disk.broken.set("a.mov", "NotAllowedError");
    show();
    await start();
    await says("The browser may no longer write to that folder.");
    mocks.fetch.mockClear();
    let answer: (state: string) => void = () => {};
    disk.permission = new Promise<string>((resolve) => (answer = resolve));
    await press("Resume remaining");
    await press("Close");
    await act(async () => answer("granted"));
    expect(fetched()).toEqual([]);
    expect(mocks.getRawManifest).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("region", { name: "Downloads" })).toBeNull();
  });

  it("stops when the disk is full, says so, and goes on when there is room", async () => {
    manifest(many(20));
    disk.broken.set("f4.mov", "QuotaExceededError");
    show();
    await start();
    await says("There is no room left on this disk.");
    expect(fetched().length).toBeLessThan(12);
    await press("Resume remaining");
    await says("20 downloaded");
    expect(Object.keys(disk.tree())).toHaveLength(20);
    expect(disk.asked).toEqual(["readwrite"]);
  });
});

it("leaves out what is denied, says why, and downloads the rest", async () => {
  manifest([entry("gone"), entry("broken"), entry("good")]);
  const denied: Record<string, string> = { gone: "not_found", broken: "unavailable" };
  mocks.getRawDownloadLinks.mockImplementation((_project: string, ids: string[]) =>
    Promise.resolve({
      files: ids.map((id) => (denied[id] ? { id, denied: denied[id] } : { id, fileName: "x", url: `https://storage.test/${id}?s` })),
      expiresInSeconds: 300,
    }),
  );
  show();
  await start();
  await says("1 downloaded, 2 left out");
  await press("Show files");
  expect(within(tray()).getByText("It was deleted, or is no longer shared with you.")).toBeTruthy();
  expect(within(tray()).getByText("The original cannot be downloaded.")).toBeTruthy();
  expect(within(tray()).queryByRole("button", { name: /Retry|Resume/ })).toBeNull();
  expect(disk.tree()).toEqual({ "Day 1/good.mov": "bytes of good" });
  expect(asked()).toHaveLength(1);
});

describe("the tray", () => {
  /** Every download waits until it is let go. */
  const held = () => {
    const open: { id: string; finish: () => void }[] = [];
    mocks.fetch.mockImplementation(
      (url: string, { signal }: RequestInit) =>
        new Promise((resolve, reject) => {
          open.push({ id: idOf(url), finish: () => resolve(new Response(`bytes of ${idOf(url)}`)) });
          signal!.addEventListener("abort", () => reject(new DOMException("x", "AbortError")));
        }),
    );
    return open;
  };

  it("is not there without a download, then shows how far it is, three at a time", async () => {
    show();
    expect(screen.queryByRole("region", { name: "Downloads" })).toBeNull();
    const open = held();
    manifest(many(4));
    await start();
    await waitFor(() => expect(open).toHaveLength(3));
    await says("Downloading Day 1: 1 of 4");
    await act(async () => open[0]!.finish());
    await waitFor(() => expect(open).toHaveLength(4));
    await says("Downloading Day 1: 2 of 4");
    expect(within(tray()).getByRole("progressbar", { name: "Downloading Day 1" }).getAttribute("aria-valuenow")).toBe("25");
  });

  it("cancels, keeps what has arrived, and resumes only what remains", async () => {
    show();
    const open = held();
    manifest(many(5));
    await start();
    await waitFor(() => expect(open).toHaveLength(3));
    await act(async () => open[0]!.finish());
    await waitFor(() => expect(open).toHaveLength(4));
    within(tray()).getByRole("button", { name: "Cancel" }).focus();
    await press("Cancel");
    await says("Stopped: 1 of 5 downloaded");
    expect(tray().contains(document.activeElement)).toBe(true);
    expect(disk.tree()).toEqual({ "Day 1/f0.mov": "bytes of f0" });

    mocks.fetch.mockClear();
    mocks.fetch.mockImplementation((url: string) => Promise.resolve(new Response(`bytes of ${idOf(url)}`)));
    await press("Resume remaining");
    await says("5 downloaded");
    expect(fetched().sort()).toEqual(["f1", "f2", "f3", "f4"]);
    expect(Object.keys(disk.tree())).toHaveLength(5);
    expect(mocks.getRawManifest).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status").textContent).toBe("Download finished: 5 downloaded.");
  });

  it("resumes at once without the cancelled try taking the new file away", async () => {
    show();
    // One file, so that there is room to begin it a second time.
    manifest(many(1));
    // Half of it arrives, and no more.
    mocks.fetch.mockImplementation((_url: string, { signal }: RequestInit) => {
      const body = new ReadableStream({
        start(stream) {
          stream.enqueue(new TextEncoder().encode("half"));
          signal!.addEventListener("abort", () => stream.error(new DOMException("x", "AbortError")));
        },
      });
      return Promise.resolve(new Response(body));
    });
    await start();
    await waitFor(() => expect(Object.keys(disk.tree())).toHaveLength(1));
    let tidied = () => {};
    disk.tidying = new Promise((resolve) => (tidied = resolve));
    mocks.fetch.mockImplementation((url: string) => Promise.resolve(new Response(`bytes of ${idOf(url)}`)));
    act(() => {
      download.cancel();
      download.resume();
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    await act(async () => tidied());
    await says("1 downloaded");
    expect(disk.tree()).toEqual({ "Day 1/f0.mov": "bytes of f0" });
  });

  it("says you are offline and keeps the rest to resume, instead of failing every file", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    manifest(many(50));
    mocks.fetch.mockRejectedValue(new TypeError("Failed to fetch"));
    show();
    await start();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(within(tray()).getByText("You are offline.")).toBeTruthy();
    expect(within(tray()).getByText("Stopped: 0 of 50 downloaded")).toBeTruthy();
    expect(fetched().length).toBeLessThanOrEqual(9);
    expect(within(tray()).getByRole("button", { name: "Resume remaining" })).toBeTruthy();
  });

  it("retries only the files that failed", async () => {
    manifest([entry("a"), entry("b"), entry("c")]);
    trouble.set("b", 404);
    show();
    await start();
    await says("2 downloaded, 1 failed");
    trouble.clear();
    mocks.fetch.mockClear();
    await press("Retry failed files");
    await says("3 downloaded");
    expect(fetched()).toEqual(["b"]);
  });

  it("leaves what was cancelled alone when the failed files are tried again", async () => {
    show();
    manifest(many(6));
    const open = held();
    const waiting = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation((url: string, init: RequestInit) =>
      idOf(url) === "f0" ? Promise.resolve(new Response("no", { status: 404 })) : waiting(url, init),
    );
    await start();
    await waitFor(() => expect(open).toHaveLength(3));
    await press("Cancel");
    await says("1 failed");
    mocks.fetch.mockReset().mockImplementation((url: string) => Promise.resolve(new Response(`bytes of ${idOf(url)}`)));
    await press("Retry failed files");
    await says("Stopped: 1 of 6 downloaded");
    expect(fetched()).toEqual(["f0"]);
  });

  it("stops with the reason when the links are refused, not once for every file", async () => {
    manifest(many(50));
    mocks.getRawDownloadLinks.mockRejectedValue(new ApiClientError(404, "NOT_FOUND", "server words"));
    show();
    await start();
    await says("This is no longer available.");
    expect(mocks.getRawDownloadLinks.mock.calls.length).toBeLessThanOrEqual(3);
    expect(screen.queryByText("server words")).toBeNull();
  });

  it("closes, and forgets everything when the session ends", async () => {
    show();
    manifest([entry("a")]);
    await start();
    await says("1 downloaded");
    await press("Close");
    expect(screen.queryByRole("region", { name: "Downloads" })).toBeNull();

    const open = held();
    await start();
    await waitFor(() => expect(open).toHaveLength(1));
    const { signal } = mocks.fetch.mock.lastCall![1] as RequestInit;
    act(() => announceSessionBoundary("workspace"));
    expect(screen.queryByRole("region", { name: "Downloads" })).toBeNull();
    expect(signal!.aborted).toBe(true);
  });

  it("asks before the tab closes, only while something is being downloaded", async () => {
    show();
    const open = held();
    manifest([entry("a")]);
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);
    await start();
    await waitFor(() => expect(open).toHaveLength(1));
    expect(leave()).toBe(true);
    await act(async () => open[0]!.finish());
    await says("1 downloaded");
    expect(leave()).toBe(false);
  });
});

describe("a browser that cannot write a folder", () => {
  it("lists the files with their folders, and saves one at a time, each with a link of its own", async () => {
    manifest([entry("a", "Drone/a.mov"), entry("b"), entry("c")]);
    show();
    await start(null);
    await says("This browser cannot save a whole folder. Save the files one by one, or use Chrome or Edge on a computer.");
    expect(within(tray()).getByText("Drone/a.mov")).toBeTruthy();
    expect(asked()).toEqual([]);

    await press("Save next file");
    await says("1 of 3 saved");
    await press("Save c.mov");
    await says("2 of 3 saved");
    expect(asked()).toEqual([["a"], ["c"]]);
    expect(mocks.saveFiles.mock.calls.map(([files]) => files)).toEqual([
      [{ fileName: "a.mov", url: "https://storage.test/a?signature=secret-1" }],
      [{ fileName: "c.mov", url: "https://storage.test/c?signature=secret-2" }],
    ]);
    expect(mocks.fetch).not.toHaveBeenCalled();
    await press("Save next file");
    await says("3 of 3 saved");
    expect(within(tray()).queryByRole("button", { name: /^(Save next|Resume|Retry|Cancel)/ })).toBeNull();

    // Whether the browser kept it is not known here.
    await press("Save c.mov again");
    await says("3 of 3 saved");
    expect(asked().at(-1)).toEqual(["c"]);
    expect(mocks.saveFiles).toHaveBeenCalledTimes(4);
  });
});

it("never writes a link to the console or the page", async () => {
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
  manifest([entry("a"), entry("bad")]);
  trouble.set("bad", 403);
  show();
  await start();
  await says("1 downloaded, 1 failed");
  await press("Show files");
  expect(JSON.stringify(spies.flatMap((spy) => spy.mock.calls))).not.toContain("signature");
  expect(document.body.innerHTML).not.toContain("signature");
  expect(JSON.stringify(download.getSnapshot())).not.toContain("signature");
});
