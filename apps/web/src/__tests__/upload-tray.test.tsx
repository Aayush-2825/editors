/** Uploads: the tray, three at a time, and a folder from disk (FOLDERS-V2-AND-HIERARCHY-PLAN §13). */
import * as React from "react";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UploadsProvider, useUploadQueue } from "@/components/uploads/uploads-provider";
import { UploadTray } from "@/components/uploads/upload-tray";
import { ApiClientError } from "@/lib/api-client";
import { DROP_LIMITS, folderMaker, planDrop, readDrop, readPicked, type DropPlan } from "@/lib/folder-drop";
import { patiently } from "@/lib/patiently";
import { announceSessionBoundary } from "@/lib/session-boundary";
import type { UploadQueue } from "@/lib/upload-queue";
import type { UploadFileOptions } from "@/lib/video-upload";
import { file, fromDisk } from "./disk";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({ uploadFile: vi.fn(), listRaw: vi.fn(), createRawFolder: vi.fn() }));
vi.mock("@/lib/video-upload", () => ({ uploadFile: mocks.uploadFile }));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, listRaw: mocks.listRaw, createRawFolder: mocks.createRawFolder } };
});

interface Running extends UploadFileOptions {
  finish: (result?: unknown) => void;
  fail: (error: unknown) => void;
}
let running: Running[];
let queue: UploadQueue;

beforeEach(() => {
  vi.resetAllMocks();
  running = [];
  mocks.uploadFile.mockImplementation(
    (options: UploadFileOptions) =>
      new Promise((resolve, reject) => {
        running.push({ ...options, finish: (result = { kind: "project_file" }) => resolve(result), fail: reject });
        options.signal?.addEventListener("abort", () => reject(new DOMException("x", "AbortError")));
      }),
  );
});
afterEach(cleanup);

function Grab() {
  const current = useUploadQueue()!;
  React.useEffect(() => {
    queue = current;
  }, [current]);
  return null;
}
const show = (page: React.ReactNode = <UploadTray />) =>
  renderWithTooltips(
    <UploadsProvider>
      <Grab />
      {page}
    </UploadsProvider>,
  );
const jobs = (...names: string[]) =>
  names.map((name) => ({
    file: file(name),
    place: "Raw",
    target: () => ({ intent: "project_file" as const, projectId: "p1" }),
  }));
const settle = (work: () => void) => act(async () => work());

describe("the tray", () => {
  it("is not there without uploads, then takes three at a time", async () => {
    show();
    expect(screen.queryByRole("region", { name: "Uploads" })).toBeNull();
    await settle(() => queue.add(jobs("a", "b", "c", "d", "e")));
    expect(screen.getByText("Uploading 1 of 5")).toBeTruthy();
    expect(running.map((upload) => upload.file.name)).toEqual(["a", "b", "c"]);
    await settle(() => running[1]!.finish());
    expect(running.map((upload) => upload.file.name)).toEqual(["a", "b", "c", "d"]);
    expect(screen.getByText("Uploading 2 of 5")).toBeTruthy();
  });

  it("shows each file, retries what failed and says once how it ended", async () => {
    show();
    await settle(() => queue.add(jobs("a.mov", "b.mov")));
    fireEvent.click(screen.getByRole("button", { name: "Show files" }));
    await settle(() => running[0]!.onProgress!(41.7));
    expect(screen.getByRole("progressbar", { name: "Uploading a.mov" }).getAttribute("aria-valuenow")).toBe("41");
    await settle(() => running[0]!.fail(new ApiClientError(403, "QUOTA_EXCEEDED", "server words")));
    await settle(() => running[1]!.finish());
    expect(screen.getByText("The workspace is out of storage.")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Uploads finished: 1 uploaded, 1 failed.");
    await settle(() => fireEvent.click(screen.getByRole("button", { name: "Retry a.mov" })));
    expect(running.map((upload) => upload.file.name)).toEqual(["a.mov", "b.mov", "a.mov"]);
    await settle(() => running[2]!.finish());
    expect(screen.getByText("2 uploaded")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("region", { name: "Uploads" })).toBeNull();
  });

  it("cancels one, or all that is left", async () => {
    show();
    await settle(() => queue.add(jobs("a", "b", "c", "d", "e")));
    fireEvent.click(screen.getByRole("button", { name: "Show files" }));
    await settle(() => fireEvent.click(screen.getByRole("button", { name: "Cancel a" })));
    expect(running[0]!.signal!.aborted).toBe(true);
    expect(running.at(-1)!.file.name).toBe("d");
    await settle(() => fireEvent.click(screen.getByRole("button", { name: "Cancel all" })));
    expect(running.every((upload) => upload.signal!.aborted)).toBe(true);
    expect(running).toHaveLength(4);
    expect(screen.getByText("0 uploaded, 5 cancelled")).toBeTruthy();
  });

  it("refuses an empty file by itself, with nothing to retry", async () => {
    show();
    await settle(() => queue.add([{ ...jobs("a")[0]!, file: file("empty.mov", "") }]));
    fireEvent.click(screen.getByRole("button", { name: "Show files" }));
    expect(screen.getByText("This file is empty.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
    expect(running).toHaveLength(0);
  });

  it("goes on while the page around it changes", async () => {
    const Pages = () => {
      const [page, setPage] = React.useState(1);
      return (
        <div key={page}>
          <button onClick={() => setPage(2)}>Go</button>
          <UploadTray />
        </div>
      );
    };
    show(<Pages />);
    await settle(() => queue.add(jobs("a")));
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(screen.getByText("Uploading 1 of 1")).toBeTruthy();
    expect(running[0]!.signal!.aborted).toBe(false);
  });

  it("stops and forgets everything when the session ends", async () => {
    show();
    await settle(() => queue.add(jobs("secret.mov")));
    await settle(() => announceSessionBoundary("auth"));
    expect(running[0]!.signal!.aborted).toBe(true);
    expect(screen.queryByRole("region", { name: "Uploads" })).toBeNull();
    expect(queue.getSnapshot().rows).toEqual([]);
  });

  it("asks about a file that looks like another cut", async () => {
    show();
    await settle(() => queue.add(jobs("teaser v3.mp4")));
    let answer: unknown;
    await settle(() => {
      void running[0]!
        .onDuplicate!({ deliverableId: "d1", name: "Teaser", nextVersionNumber: 3, match: "name", matchedVersionNumber: null })
        .then((choice) => (answer = choice));
    });
    await settle(() => fireEvent.click(screen.getByRole("button", { name: "Add as v3" })));
    expect(answer).toBe("new_version");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("a folder from disk", () => {
  const planOf = async (tree: Parameters<typeof fromDisk>[0], depth = 0) => planDrop(await readDrop(fromDisk(tree)), depth) as DropPlan;

  it("keeps three levels, an empty folder too, and leaves the litter of the system", async () => {
    const plan = await planOf({
      Shoot: { "Day 1": { Drone: { "a.mov": file("a.mov") }, "b.mov": file("b.mov"), ".DS_Store": file(".DS_Store") }, Empty: {} },
      "notes.txt": file("notes.txt"),
    });
    expect(plan.folders).toEqual([["Shoot"], ["Shoot", "Day 1"], ["Shoot", "Empty"], ["Shoot", "Day 1", "Drone"]]);
    expect(plan.files.map(({ path, file: { name } }) => [...path, name].join("/"))).toEqual([
      "Shoot/Day 1/Drone/a.mov",
      "Shoot/Day 1/b.mov",
      "notes.txt",
    ]);
  });

  it("joins the levels past the eighth, counted from the raw root", async () => {
    const plan = await planOf({ A: { B: { C: { "x.mov": file("x.mov") } } } }, 6);
    expect(plan.folders).toEqual([["A"], ["A", "B"], ["A", "B / C"]]);
    expect(plan.files[0]!.path).toEqual(["A", "B / C"]);
    expect(plan.joined).toEqual(["B / C"]);
    expect(await planOf({ A: {} }, 8)).toEqual({ refused: "Folders can go eight levels deep." });
  });

  it("refuses a drop that is too large before anything is made", async () => {
    const many = Object.fromEntries(Array.from({ length: DROP_LIMITS.files + 1 }, (_, n) => [`${n}.mov`, file(`${n}.mov`)]));
    expect(await planOf(many)).toEqual({ refused: "At most 2,000 files can be added at once." });
    const folders = Object.fromEntries(Array.from({ length: DROP_LIMITS.folders + 1 }, (_, n) => [`f${n}`, {}]));
    expect(await planOf(folders)).toEqual({ refused: "At most 500 folders can be added at once." });
  });

  it("reads a picked folder the same way", () => {
    const picked = Object.defineProperty(file("a.mov"), "webkitRelativePath", { value: "Shoot/Day 1/a.mov" });
    expect(readPicked([picked, file("b.mov")])).toMatchObject({
      folders: [["Shoot", "Day 1"]],
      files: [{ path: ["Shoot", "Day 1"] }, { path: [] }],
    });
  });

  it("uses a folder of the same name, makes each other one once, and tries a failed one again", async () => {
    mocks.listRaw.mockResolvedValue({ folders: [{ id: "f-shoot", name: "shoot" }] });
    mocks.createRawFolder.mockImplementation((_project, { name }: { name: string }) => Promise.resolve({ folder: { id: `new-${name}`, name } }));
    const ensure = folderMaker("p1", null);
    const [a, b] = await Promise.all([ensure(["Shoot", "Day 1"]), ensure(["Shoot", "Day 1"])]);
    expect([a, b]).toEqual(["new-Day 1", "new-Day 1"]);
    expect(mocks.createRawFolder.mock.calls.map(([, input]) => input)).toEqual([{ parentId: "f-shoot", name: "Day 1" }]);

    mocks.createRawFolder.mockRejectedValueOnce(new ApiClientError(500, "INTERNAL", "x"));
    await expect(ensure(["Shoot", "Day 1", "Drone"])).rejects.toThrow();
    expect(await ensure(["Shoot", "Day 1", "Drone"])).toBe("new-Drone");
    // A folder this drop made is empty, so nobody is asked what is in it.
    expect(mocks.listRaw).toHaveBeenCalledTimes(2);
  });

  it("takes the folder that someone else made at the same moment", async () => {
    mocks.listRaw.mockResolvedValueOnce({ folders: [] }).mockResolvedValueOnce({ folders: [{ id: "theirs", name: "Day 1" }] });
    mocks.createRawFolder.mockRejectedValue(new ApiClientError(409, "RAW_FOLDER_NAME_TAKEN", "x"));
    expect(await folderMaker("p1", null)(["Day 1"])).toBe("theirs");
  });

  it("fails the one file that is refused, and goes on with the others", async () => {
    show();
    await settle(() => queue.add(jobs("a.mov", "b.exe", "c.mov")));
    fireEvent.click(screen.getByRole("button", { name: "Show files" }));
    await settle(() => running[1]!.fail(new ApiClientError(422, "UNSUPPORTED_MEDIA_TYPE", "x")));
    await settle(() => (running[0]!.finish(), running[2]!.finish()));
    const failed = within(screen.getByRole("list", { name: "Files" })).getAllByRole("listitem")[0]!;
    expect(failed.textContent).toContain("b.exe");
    expect(failed.textContent).toContain("This file type cannot be uploaded");
    expect(screen.getByText("2 uploaded, 1 failed")).toBeTruthy();
  });
});

it("waits as long as the server asks when there are too many requests", async () => {
  vi.useFakeTimers();
  try {
    const ask = vi.fn().mockRejectedValueOnce(new ApiClientError(429, "RATE_LIMITED", "x", undefined, 7)).mockResolvedValue("ok");
    const answer = patiently(ask);
    await vi.advanceTimersByTimeAsync(6_900);
    expect(ask).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(await answer).toBe("ok");
    // Another 429, such as too many open uploads, is the caller's.
    await expect(patiently(() => Promise.reject(new ApiClientError(429, "TOO_MANY_OPEN_UPLOADS", "x")))).rejects.toThrow();
  } finally {
    vi.useRealTimers();
  }
});

