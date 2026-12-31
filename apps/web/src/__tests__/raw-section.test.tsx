/** Raw videos and assets of a project (FOLDERS-V2-AND-HIERARCHY-PLAN §8, §11, §13). */
import * as React from "react";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { RawSection } from "@/components/production/raw-section";
import { UploadTray } from "@/components/uploads/upload-tray";
import { UploadsProvider } from "@/components/uploads/uploads-provider";
import { ApiClientError, type Perm } from "@/lib/api-client";
import { file as diskFile, fromDisk } from "./disk";
import { FakeDirectory } from "./fake-directory";
import { renderWithTooltips } from "./render";
import { holdView, serveViews, type SavedViews } from "./saved-views";
import { chooseValue, openList, optionsOf, valueOf } from "./choose";

const mocks = vi.hoisted(() => ({
  api: {
    listRaw: vi.fn(),
    listRawAssignees: vi.fn(),
    createRawFolder: vi.fn(),
    renameRaw: vi.fn(),
    deleteRaw: vi.fn(),
    moveRawFolder: vi.fn(),
    moveRawFiles: vi.fn(),
    assignRaw: vi.fn(),
    getRawFileUrl: vi.fn(),
    getRawManifest: vi.fn(),
    getRawDownloadLinks: vi.fn(),
  },
  uploadFile: vi.fn(),
  pickFiles: vi.fn(),
  saveFiles: vi.fn(),
  toast: vi.fn(),
  request: vi.fn(),
}));
/** What the person chose before, by list. */
let saved: SavedViews;
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiRequest: mocks.request, api: { ...actual.api, ...mocks.api } };
});
vi.mock("@/lib/video-upload", () => ({ uploadFile: mocks.uploadFile }));
vi.mock("@/lib/pick-files", () => ({ pickFiles: mocks.pickFiles }));
vi.mock("@/lib/save-files", () => ({ saveFiles: mocks.saveFiles }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: mocks.toast }) }));

const ALL = ["view", "create_folder", "upload", "update", "delete", "download", "assign_raw"];
const asha = { memberId: "m-asha", name: "Asha", role: "editor" };
const ben = { memberId: "m-ben", name: "Ben", role: "editor" };
const own = (extra: object = {}) => ({ owners: [], othersCount: 0, ownersFrom: null, rowVersion: 3, _perm: { actions: ALL }, ...extra });
const folder = (id: string, name: string, extra: object = {}) => ({ id, name, counts: { folders: 1, files: 20 }, ...own(extra) });
const clip = (id: string, name: string, extra: object = {}) => ({
  id,
  name,
  kind: "raw",
  mimeType: "video/mp4",
  sizeBytes: 5 * 1024 * 1024,
  createdAt: "2026-12-01T00:00:00Z",
  isTaskFile: false,
  media: { status: "none", posterUrl: null, durationMs: null },
  ...own(extra),
});
const page = (extra = {}) => ({ path: [], folders: [], files: [], nextCursor: null, ...extra });

// What the server sends for a project. It never lists `assign_raw` there: see `UNLISTED` in `@repo/authz`.
const MANAGER: Perm = {
  actions: [
    "view",
    "upload",
    "upload_client_visible",
    "share_link_create",
    "update",
    "delete",
    "view_members",
    "view_project_files",
    "manage_access",
    "create_folder",
    "delete_folder",
    "create_task",
    "create_closed_task",
    "assign",
  ],
};
const EDITOR: Perm = { actions: ["view", "upload", "view_members", "view_project_files", "create_folder", "create_task"] };
const READS = ["view", "view_members", "view_project_files"];
const LOCKED_MANAGER: Perm = {
  actions: READS,
  denied: Object.fromEntries(MANAGER.actions.filter((action) => !READS.includes(action)).map((action) => [action, "read_only"])),
};
const TASK_ONLY: Perm = { actions: ["view"] };

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.assign(Element.prototype, { hasPointerCapture: () => false, scrollIntoView: () => {} });
});
afterEach(cleanup);

const day1 = folder("day1", "Day 1", { owners: [asha] });
const files = [
  clip("f1", "A001.mov", { media: { status: "ready", posterUrl: "http://s/poster.jpg", durationMs: 61_000 }, owners: [ben] }),
  clip("f2", "IMG_1.HEIC"),
];
beforeEach(() => {
  vi.resetAllMocks();
  saved = {};
  mocks.request.mockImplementation((path: string, init?: RequestInit) => serveViews(saved)(path, init));
  mocks.api.listRaw.mockImplementation((_project: string, { folderId }: { folderId?: string }) =>
    Promise.resolve(
      folderId === "day1"
        ? page({ path: [{ id: "day1", name: "Day 1" }], folders: [folder("drone", "Drone", { owners: [ben] })] })
        : page({ folders: [day1, folder("day2", "Day 2")], files }),
    ),
  );
  mocks.api.listRawAssignees.mockResolvedValue({ assignees: [asha, ben] });
  mocks.uploadFile.mockResolvedValue({ kind: "project_file" });
});

const view = (perm: Perm = MANAGER, search = "", limited = false) => {
  const onUrlUpdate = vi.fn();
  renderWithTooltips(
    <NuqsTestingAdapter searchParams={search} onUrlUpdate={onUrlUpdate} hasMemory>
      <UploadsProvider>
        <RawSection projectId="p1" perm={perm} limited={limited} />
        <UploadTray />
      </UploadsProvider>
    </NuqsTestingAdapter>,
  );
  return onUrlUpdate;
};
const section = () => screen.findByRole("region", { name: "Raw videos and assets" });
const lastQuery = () => mocks.api.listRaw.mock.lastCall![1];
async function choose(title: string, action: string) {
  fireEvent.keyDown(await screen.findByRole("button", { name: `Actions for ${title}` }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: action }));
}

describe("what is shown", () => {
  it("draws the poster of a clip and names what has none", async () => {
    mocks.api.listRaw.mockResolvedValue(
      page({
        folders: [day1],
        files: [
          ...files,
          clip("f3", "B001.mov", { media: { status: "processing", posterUrl: null, durationMs: null } }),
          clip("f4", "C001.mov", { media: { status: "failed", posterUrl: null, durationMs: null } }),
          clip("f5", "DSC_1.ARW", { media: { status: "unsupported", posterUrl: null, durationMs: null } }),
          clip("f6", "Brief.pdf"),
        ],
      }),
    );
    view();
    const grid = await screen.findByRole("grid", { name: "Raw files" });
    expect(grid.querySelector("img")!.getAttribute("src")).toBe("http://s/poster.jpg");
    for (const label of [/^HEIC, /, "Making a preview", "No preview", /^ARW, /, /^PDF, /]) {
      expect(within(grid).getByText(label)).toBeTruthy();
    }
    // Folders stand above, in cards of their own.
    expect(within(screen.getByRole("grid", { name: "Raw folders" })).getByText("1 folder, 20 files")).toBeTruthy();
  });

  it("opens a folder, keeps it in the address and moves the focus to where one is", async () => {
    const onUrlUpdate = view();
    fireEvent.click(await screen.findByRole("button", { name: /^Day 1/ }));
    const trail = await screen.findByRole("navigation", { name: "Raw folder" });
    expect(await within(trail).findByText("Day 1")).toBeTruthy();
    expect(onUrlUpdate.mock.lastCall![0]).toMatchObject({ queryString: "?folder=day1", options: { history: "push" } });
    expect(document.activeElement).toBe(trail.parentElement);
    fireEvent.click(within(trail).getByRole("button", { name: "Raw" }));
    expect(await screen.findByRole("button", { name: /^Day 2/ })).toBeTruthy();
  });

  it("offers a way out of a folder that is gone", async () => {
    mocks.api.listRaw.mockImplementation((_project, { folderId }) =>
      folderId ? Promise.reject(new ApiClientError(404, "NOT_FOUND", "x")) : Promise.resolve(page({ files })),
    );
    view(MANAGER, "?folder=old");
    fireEvent.click(await screen.findByRole("button", { name: "Back to all raw files" }));
    expect(await screen.findByText("A001.mov")).toBeTruthy();
  });

  it("plays a file, and shows its type where a browser cannot", async () => {
    mocks.api.getRawFileUrl.mockImplementation((_project, id) =>
      id === "f1"
        ? Promise.resolve({ url: "http://s/v.mp4", mimeType: "video/mp4" })
        : Promise.reject(new ApiClientError(404, "MEDIA_UNAVAILABLE", "server words")),
    );
    view();
    fireEvent.click(await screen.findByRole("button", { name: /^A001/ }));
    expect((await screen.findByLabelText("A001.mov", { selector: "video" })).getAttribute("src")).toBe("http://s/v.mp4");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(await screen.findByRole("button", { name: /^IMG_1/ }));
    expect(await screen.findByText("There is no preview of this file.")).toBeTruthy();
  });
});

it.each([
  ["A.mov", "video", null],
  ["A.HEIC", "image", null],
  ["A.wav", "sound", null],
  ["notes.txt", "text", "TXT"],
  ["look.cube", "file", "CUBE"],
])("draws %s as %s", async (name, shape, onPage) => {
  mocks.api.listRaw.mockResolvedValue(page({ files: [clip("f", name)] }));
  view();
  await screen.findByRole("button", { name: `Actions for ${name}` });
  const drawing = (await section()).querySelector("svg[data-glyph]")!;
  expect(drawing.getAttribute("data-glyph")).toBe(shape);
  expect(drawing.parentElement!.querySelector("[data-badge]")?.textContent ?? null).toBe(onPage);
});

describe("whose", () => {
  it("lets a manager filter by person, in the address", async () => {
    const onUrlUpdate = view();
    const owner = await screen.findByRole("combobox", { name: "Owner" });
    openList(owner);
    expect(await screen.findByRole("option", { name: "Asha" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    for (const [, query] of mocks.api.listRaw.mock.calls) expect(query).not.toHaveProperty("owner");
    chooseValue(owner, "m-asha");
    await waitFor(() => expect(lastQuery()).toMatchObject({ owner: "m-asha" }));
    expect(onUrlUpdate.mock.lastCall![0].queryString).toBe("?owner=m-asha");
  });

  it("starts an editor with what is assigned to them, and lets them see the rest", async () => {
    view(EDITOR);
    const owner = await screen.findByRole("combobox", { name: "Owner" });
    await screen.findByText("A001.mov");
    expect(valueOf(owner)).toBe("me");
    expect(lastQuery()).toMatchObject({ owner: "me" });
    expect(optionsOf(owner).map((option) => option.text)).toEqual(["All owners", "Assigned to me", "Nobody assigned"]);
    expect(mocks.api.listRawAssignees).not.toHaveBeenCalled();
    chooseValue(owner, "all");
    await waitFor(() => expect(lastQuery()).not.toHaveProperty("owner"));
  });

  it("starts a manager of a read-only workspace with everything, and does not ask for names the server refuses", async () => {
    view(LOCKED_MANAGER);
    expect(await screen.findByText("A001.mov")).toBeTruthy();
    expect(valueOf(screen.getByRole("combobox", { name: "Owner" }))).toBe("all");
    for (const [, query] of mocks.api.listRaw.mock.calls) expect(query).not.toHaveProperty("owner");
    expect(mocks.api.listRawAssignees).not.toHaveBeenCalled();
  });

  it("starts an editor with nothing assigned with everything", async () => {
    mocks.api.listRaw.mockImplementation((_project, { owner }) => Promise.resolve(owner === "me" ? page() : page({ files })));
    view(EDITOR);
    expect(await screen.findByText("A001.mov")).toBeTruthy();
    expect(valueOf(screen.getByRole("combobox", { name: "Owner" }))).toBe("all");
  });

  it("gives someone with only a task no filter, no upload and no name but their own", async () => {
    mocks.api.listRaw.mockResolvedValue(
      page({ files: [clip("f1", "A001.mov", { owners: [asha], othersCount: 2, _perm: { actions: ["view", "download"] } })] }),
    );
    view(TASK_ONLY, "?owner=m-ben", true);
    expect(await screen.findByRole("img", { name: "Asha, Editor; 2 others" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Owner" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Upload" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    for (const [, query] of mocks.api.listRaw.mock.calls) expect(query).not.toHaveProperty("owner");
    fireEvent.drop(await section(), { dataTransfer: fromDisk({ Shoot: {} }) });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ message: "You cannot add files to this project." })));
    expect(mocks.api.createRawFolder).not.toHaveBeenCalled();
  });

  it("changes the owners of one item, and says where inherited ones come from", async () => {
    mocks.api.listRaw.mockResolvedValue(page({ files: [clip("f1", "A001.mov", { owners: [asha], ownersFrom: { id: "day1", name: "Day 1" } })] }));
    mocks.api.assignRaw.mockResolvedValue({});
    view();
    await choose("A001.mov", "Owners…");
    expect(await screen.findByText("Now Asha, from Day 1. Whoever you choose here takes their place.")).toBeTruthy();
    const box = await screen.findByRole("checkbox", { name: /Asha/ });
    expect(box.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("checkbox", { name: /Ben/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(mocks.api.assignRaw).toHaveBeenCalledWith("p1", { targets: [{ kind: "file", id: "f1" }], add: ["m-ben"], remove: [] }),
    );
  });

  it("changes several at once: a box is mixed when only some are that person's", async () => {
    mocks.api.assignRaw.mockResolvedValue({});
    view();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Day 1" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select A001.mov" }));
    expect(screen.getByRole("status").textContent).toBe("2 selected");
    fireEvent.click(screen.getByRole("button", { name: "Owners…" }));
    const box = await screen.findByRole("checkbox", { name: /Asha/ });
    expect(box.getAttribute("aria-checked")).toBe("mixed");
    fireEvent.click(box);
    fireEvent.click(screen.getByRole("checkbox", { name: /Ben/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Ben/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(mocks.api.assignRaw).toHaveBeenCalledWith("p1", {
        targets: [
          { kind: "folder", id: "day1" },
          { kind: "file", id: "f1" },
        ],
        add: ["m-asha"],
        remove: ["m-ben"],
      }),
    );
  });
});

describe("folders and files", () => {
  it("makes, renames and deletes with the version it was shown", async () => {
    for (const call of ["createRawFolder", "renameRaw", "deleteRaw"] as const) mocks.api[call].mockResolvedValue({});
    view(MANAGER, "?folder=day1");
    await choose("Raw", "New folder…");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Night" } });
    fireEvent.click(screen.getByRole("button", { name: "Create folder" }));
    await waitFor(() => expect(mocks.api.createRawFolder).toHaveBeenCalledWith("p1", { parentId: "day1", name: "Night" }, expect.any(String)));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await choose("Drone", "Rename");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Air" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(mocks.api.renameRaw).toHaveBeenCalledWith("p1", { kind: "folder", id: "drone" }, { name: "Air", expectedRowVersion: 3 }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await choose("Drone", "Delete");
    expect(screen.getByText("What is in it is deleted too: 1 folder, 20 files.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(mocks.api.deleteRaw).toHaveBeenCalledWith("p1", { kind: "folder", id: "drone" }, 3));
  });

  it("moves by the picker, which leaves the folder itself out and says who can open it then", async () => {
    mocks.api.moveRawFolder.mockResolvedValue({});
    view();
    await choose("Day 2", "Move to…");
    const tree = await screen.findByRole("tree", { name: "Folders" });
    fireEvent.click(await within(tree).findByText("Day 1"));
    expect(within(tree).queryByText("Day 2")).toBeNull();
    expect(screen.getByText("Asha has this folder and can open what you move here.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Move here" }));
    await waitFor(() => expect(mocks.api.moveRawFolder).toHaveBeenCalledWith("p1", "day2", { parentId: "day1", expectedRowVersion: 3 }));
  });

  it("drags what is selected into a folder together", async () => {
    mocks.api.moveRawFiles.mockResolvedValue({});
    view(MANAGER, "?raw=list");
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select A001.mov" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select IMG_1.HEIC" }));
    const row = (name: string) => screen.getByText(name).closest("li")!;
    const dataTransfer = { types: [], setData: vi.fn() };
    fireEvent.dragStart(row("A001.mov"), { dataTransfer });
    // The same drag carries ids for the script, and no name or address.
    expect(dataTransfer.setData).toHaveBeenCalledWith("application/x-codec-script-media", expect.not.stringContaining("A001"));
    fireEvent.dragOver(row("Day 1"), { dataTransfer });
    fireEvent.drop(row("Day 1"), { dataTransfer });
    await waitFor(() =>
      expect(mocks.api.moveRawFiles).toHaveBeenCalledWith(
        "p1",
        [
          { id: "f1", expectedRowVersion: 3 },
          { id: "f2", expectedRowVersion: 3 },
        ],
        "day1",
      ),
    );
    expect(mocks.uploadFile).not.toHaveBeenCalled();
  });

  it("shows a read-only workspace why nothing can be added", async () => {
    view({ actions: ["view"], denied: { create_folder: "read_only" } });
    expect((await screen.findByRole("button", { name: "Upload" })).getAttribute("aria-disabled")).toBe("true");
  });
});

it("takes a folder of three levels into the open folder, and retries the file that failed", async () => {
  mocks.api.createRawFolder.mockImplementation((_project, { name }) => Promise.resolve({ folder: { id: `new-${name}`, name } }));
  mocks.uploadFile.mockImplementation(({ file }: { file: File }) =>
    file.name === "x.mov" && mocks.uploadFile.mock.calls.filter(([options]) => options.file.name === "x.mov").length === 1
      ? Promise.reject(new ApiClientError(503, "STORAGE_UNAVAILABLE", "x"))
      : Promise.resolve({ kind: "project_file" }),
  );
  view(MANAGER, "?folder=day1");
  await screen.findByText("Drone");
  fireEvent.drop(await section(), {
    dataTransfer: fromDisk({ drone: { "Take 1": { Best: { "x.mov": diskFile("x.mov") } }, "y.wav": diskFile("y.wav") } }),
  });
  const targets = () => mocks.uploadFile.mock.calls.map(([{ file, target }]) => [file.name, target.rawFolderId, target.projectFileKind]);
  await waitFor(() => expect(targets()).toHaveLength(2));
  // The folder that is there is used, whatever its capitals.
  expect(mocks.api.createRawFolder.mock.calls.map(([, input]) => input)).toEqual([
    { parentId: "drone", name: "Take 1" },
    { parentId: "new-Take 1", name: "Best" },
  ]);
  expect(targets()).toEqual(expect.arrayContaining([["x.mov", "new-Best", "raw"], ["y.wav", "drone", "music"]]));
  fireEvent.click(await screen.findByRole("button", { name: "Retry failed" }));
  await waitFor(() => expect(screen.getByText("2 uploaded")).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Show files" }));
  expect(screen.getByText("Raw / Day 1 / drone / Take 1 / Best")).toBeTruthy();
});

it("shows the folders of a drop also when none of its files arrives", async () => {
  mocks.uploadFile.mockRejectedValue(new Error("Network error"));
  mocks.api.createRawFolder.mockImplementation((_project: string, { name }: { name: string }) => {
    mocks.api.listRaw.mockResolvedValue(page({ folders: [folder("shoot", name)] }));
    return Promise.resolve({ folder: folder("shoot", name) });
  });
  mocks.api.listRaw.mockResolvedValue(page());
  view();
  await screen.findByText("Nothing here yet. Drop files or folders here.");
  fireEvent.drop(await section(), { dataTransfer: fromDisk({ Shoot: { "A001.mov": diskFile("A001.mov") } }) });

  expect(await screen.findByText("0 uploaded, 1 failed")).toBeTruthy();
  expect(await within(await section()).findByRole("button", { name: "Actions for Shoot" })).toBeTruthy();
});

it.each(["Retry failed", "Retry A001.mov"])("keeps the keyboard in the tray after %s, which goes away", async (name) => {
  mocks.uploadFile.mockRejectedValueOnce(new Error("Network error"));
  view();
  fireEvent.drop(await section(), { dataTransfer: fromDisk({ "A001.mov": diskFile("A001.mov") }) });
  fireEvent.click(await screen.findByRole("button", { name: "Show files" }));
  const retry = await screen.findByRole("button", { name });
  retry.focus();
  fireEvent.click(retry);
  expect(await screen.findByText("1 uploaded")).toBeTruthy();
  expect(screen.queryByRole("button", { name })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Hide files" }));
});

describe("a whole folder to the disk", () => {
  let disk: FakeDirectory;
  const picker = vi.fn();
  beforeEach(() => {
    disk = new FakeDirectory();
    picker.mockReset().mockImplementation(async () => disk.handle);
    vi.stubGlobal("showDirectoryPicker", picker);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("bytes")));
    mocks.api.getRawManifest.mockResolvedValue({ files: [{ id: "f1", path: "A001.mov", sizeBytes: 5 }], nextCursor: null });
    mocks.api.getRawDownloadLinks.mockResolvedValue({
      files: [{ id: "f1", fileName: "A001.mov", url: "https://storage.test/f1" }],
      expiresInSeconds: 300,
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
  const manifestAsked = () => mocks.api.getRawManifest.mock.calls.map(([project, query]) => [project, query]);

  it("takes everything, the open folder, or a folder of the list", async () => {
    view();
    await press("Download all");
    expect(await screen.findByText("1 downloaded")).toBeTruthy();
    await choose("Day 1", "Download folder");
    await waitFor(() => expect(Object.keys(disk.tree())).toEqual(["Raw/A001.mov", "Day 1/A001.mov"]));
    cleanup();

    view(MANAGER, "?folder=day1");
    await press("Download folder");
    await waitFor(() => expect(Object.keys(disk.tree())).toContain("Day 1 (2)/A001.mov"));
    expect(manifestAsked()).toEqual([["p1", {}], ["p1", { folderId: "day1" }], ["p1", { folderId: "day1" }]]);
    expect(picker).toHaveBeenCalledWith(expect.objectContaining({ mode: "readwrite" }));
  });

  it("works in a read-only workspace, and for someone with only a task", async () => {
    const readOnly = { _perm: { actions: ["view"], denied: { update: "read_only", delete: "read_only", assign_raw: "read_only" } } };
    mocks.api.listRaw.mockResolvedValue(page({ folders: [folder("day1", "Day 1", readOnly)] }));
    view(LOCKED_MANAGER);
    expect((await screen.findByRole("button", { name: "Download all" })).getAttribute("aria-disabled")).toBeNull();
    fireEvent.keyDown(screen.getByRole("button", { name: "Actions for Day 1" }), { key: "Enter" });
    const item = await screen.findByRole("menuitem", { name: "Download folder" });
    expect(item.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(item);
    expect(await screen.findByText("1 downloaded")).toBeTruthy();
    cleanup();

    view(TASK_ONLY, "", true);
    expect(await screen.findByRole("button", { name: "Download all" })).toBeTruthy();
  });

  it("offers it only where the server lists the right to see it, and where there is something", async () => {
    view({ actions: [] });
    await screen.findByRole("button", { name: "Actions for A001.mov" });
    expect(screen.queryByRole("button", { name: "Download all" })).toBeNull();
    cleanup();

    const hidden = folder("day3", "Day 3", { _perm: { actions: ["update"] } });
    mocks.api.listRaw.mockResolvedValue(page({ folders: [hidden, folder("day4", "Day 4", { counts: { folders: 1, files: 0 } })] }));
    view();
    for (const name of ["Day 3", "Day 4"]) {
      fireEvent.keyDown(await screen.findByRole("button", { name: `Actions for ${name}` }), { key: "Enter" });
      await screen.findByRole("menuitem", { name: "Rename" });
      expect(screen.queryByRole("menuitem", { name: "Download folder" })).toBeNull();
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    }
    cleanup();

    mocks.api.listRaw.mockResolvedValue(page());
    view();
    await screen.findByText("Nothing here yet. Drop files or folders here.");
    expect(screen.queryByRole("button", { name: "Download all" })).toBeNull();
  });

  it("does nothing when the picker is closed, and says so when the folder cannot be used", async () => {
    picker.mockRejectedValueOnce(new DOMException("x", "AbortError"));
    view();
    await press("Download all");
    await waitFor(() => expect(picker).toHaveBeenCalledTimes(1));
    expect(mocks.toast).not.toHaveBeenCalled();
    picker.mockRejectedValueOnce(new DOMException("x", "SecurityError"));
    await press("Download all");
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ message: "That folder cannot be used. Choose another one.", tone: "urgent" }));
    expect(mocks.api.getRawManifest).not.toHaveBeenCalled();
  });

  it("takes one folder at a time", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    view();
    await press("Download all");
    await screen.findByText("Downloading Raw: 1 of 1");
    await press("Download all");
    expect(mocks.toast).toHaveBeenCalledWith({ message: "One folder is downloaded at a time. Wait for it, or cancel it.", tone: "urgent" });
    expect(picker).toHaveBeenCalledTimes(1);
  });

  it("asks before it replaces a download that still has files to get", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 404 })));
    view();
    await press("Download all");
    await screen.findByText("0 downloaded, 1 failed");

    await choose("Day 1", "Download folder");
    let dialog = await screen.findByRole("dialog", { name: "Replace the download of Raw?" });
    expect(within(dialog).getByText("1 file of it has not been downloaded. What has arrived stays on your disk.")).toBeTruthy();
    expect(picker).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: "Retry failed files" })).toBeTruthy();

    // Confirmed, but then the picker is closed: the old one is still there.
    picker.mockRejectedValueOnce(new DOMException("x", "AbortError"));
    await choose("Day 1", "Download folder");
    dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: "Retry failed files" })).toBeTruthy();
    expect(manifestAsked()).toHaveLength(1);

    vi.stubGlobal("fetch", vi.fn(async () => new Response("bytes")));
    await choose("Day 1", "Download folder");
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Replace" }));
    expect(await screen.findByText("1 downloaded")).toBeTruthy();
    expect(manifestAsked()).toEqual([["p1", {}], ["p1", { folderId: "day1" }]]);

    // Nothing is left of this one, so nothing is asked.
    await press("Download all");
    await waitFor(() => expect(manifestAsked()).toHaveLength(3));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lists the files where the browser has no picker", async () => {
    vi.stubGlobal("showDirectoryPicker", undefined);
    view();
    await press("Download all");
    expect(await screen.findByRole("button", { name: "Save A001.mov" })).toBeTruthy();
    expect(screen.getByText(/^This browser cannot save a whole folder/)).toBeTruthy();
  });
});

describe("how the raw files are shown", () => {
  const press = (name: string) => fireEvent.click(within(screen.getByRole("group", { name: "View" })).getByRole("button", { name }));
  const isRows = async () => (await screen.findByLabelText("Raw files")).querySelector("[data-row-target]") !== null;

  it("is not shown before it is known how", async () => {
    saved = { raw: { lens: "list" } };
    const { serve, settle, release } = holdView(saved, "raw");
    mocks.request.mockImplementation(serve);
    view();
    await waitFor(() => expect(mocks.api.listRaw).toHaveBeenCalled());
    await settle();
    expect(screen.queryByLabelText("Raw files")).toBeNull();
    await release();
    expect(await isRows()).toBe(true);
  });

  it("is as the person left it, also while the workspace is read-only, and the address goes first", async () => {
    view(LOCKED_MANAGER);
    expect(await isRows()).toBe(false);
    press("List");
    expect(await isRows()).toBe(true);
    await waitFor(() => expect(saved).toEqual({ raw: { lens: "list" } }));
    cleanup();
    view(LOCKED_MANAGER);
    expect(await isRows()).toBe(true);
    cleanup();
    view(LOCKED_MANAGER, "?raw=grid");
    expect(await isRows()).toBe(false);
    expect(saved).toEqual({ raw: { lens: "list" } });
  });
});
