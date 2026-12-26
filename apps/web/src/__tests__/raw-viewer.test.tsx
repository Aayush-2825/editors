/** The viewer of raw files: pictures, sound, what has no preview, and stepping through a folder. */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { RawSection } from "@/components/production/raw-section";
import { ApiClientError } from "@/lib/api-client";
import { renderWithTooltips } from "./render";

const mocks = vi.hoisted(() => ({
  api: { listRaw: vi.fn(), listRawAssignees: vi.fn(), getRawFileUrl: vi.fn() },
  saveFiles: vi.fn(),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiRequest: async () => ({ prefs: {} }), api: { ...actual.api, ...mocks.api } };
});
vi.mock("@/lib/save-files", () => ({ saveFiles: mocks.saveFiles }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: vi.fn() }) }));

const row = (id: string, name: string, posterUrl: string | null = null, actions = ["view", "download"]) => ({
  id,
  name,
  kind: "raw",
  // An upload has a stored type only when it is a video.
  mimeType: name.endsWith(".mov") ? "video/quicktime" : "application/octet-stream",
  sizeBytes: 5 * 1024 * 1024,
  createdAt: "2026-12-01T00:00:00Z",
  isTaskFile: false,
  media: { status: posterUrl ? "ready" : "unsupported", posterUrl, durationMs: null },
  owners: [],
  othersCount: 0,
  ownersFrom: null,
  rowVersion: 0,
  _perm: { actions },
});
const page = (files: unknown[], nextCursor: string | null = null) => ({ path: [], folders: [], files, nextCursor });
const still = row("still", "still.png", "http://s/still-poster.jpg");
const song = row("song", "song.wav");
const heic = row("heic", "IMG_1.HEIC");
const TYPES: Record<string, string> = { png: "image/png", gif: "image/gif", wav: "audio/wav", mov: "video/mp4" };
const refused = () => Promise.reject(new ApiClientError(404, "MEDIA_UNAVAILABLE", "server words"));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(cleanup);
beforeEach(() => {
  vi.resetAllMocks();
  mocks.api.listRaw.mockResolvedValue(page([still, song, heic]));
  mocks.api.listRawAssignees.mockResolvedValue({ assignees: [] });
  mocks.api.getRawFileUrl.mockImplementation((_project: string, id: string) => {
    const mimeType = { still: TYPES.png, loop: TYPES.gif, song: TYPES.wav, clip: TYPES.mov }[id];
    return mimeType ? Promise.resolve({ url: `http://s/${id}`, mimeType }) : refused();
  });
});

const view = (limited = false) =>
  renderWithTooltips(
    <NuqsTestingAdapter hasMemory>
      <RawSection projectId="p1" perm={{ actions: ["view"] }} limited={limited} />
    </NuqsTestingAdapter>,
  );
async function open(name: string) {
  fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^${name}`) }));
  return screen.findByRole("dialog", { name });
}
const press = (key: string, init = {}) => fireEvent.keyDown(document.activeElement!, { key, ...init });
const picture = (name: string) => screen.getByRole("img", { name }).getAttribute("src");
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
};
type Media = { url: string; mimeType: string };
const sourceOf = (dialog: HTMLElement, url: string) => dialog.querySelector(`[src="${url}"]`);
const isLoading = (dialog: HTMLElement) => dialog.querySelector('[aria-busy="true"]') !== null;
const asked = () => mocks.api.getRawFileUrl.mock.calls.map(([, id, use]) => `${id} ${use}`);

/** The address fails, is asked for once more by itself, and fails again. */
async function breakTwice(dialog: HTMLElement, url: string) {
  await waitFor(() => expect(sourceOf(dialog, url)).toBeTruthy());
  const asks = asked().length;
  const first = sourceOf(dialog, url)!;
  fireEvent.error(first);
  await waitFor(() => expect(asked()).toHaveLength(asks + 1));
  await waitFor(() => expect(sourceOf(dialog, url) !== null && sourceOf(dialog, url) !== first).toBe(true));
  fireEvent.error(sourceOf(dialog, url)!);
  expect(await within(dialog).findByText("This file could not be shown.")).toBeTruthy();
  expect(asked()).toHaveLength(asks + 1);
}

describe("a picture", () => {
  it("shows its preview first, asks for the original only when wanted, and keeps the preview until that is there", async () => {
    view();
    const dialog = await open("still.png");
    expect(picture("still.png")).toBe("http://s/still-poster.jpg");
    expect(asked()).toEqual([]);

    fireEvent.click(within(dialog).getByRole("button", { name: "View original" }));
    await waitFor(() => expect(dialog.querySelector('img[src="http://s/still"]')).toBeTruthy());
    expect(asked()).toEqual(["still playback"]);
    expect(dialog.querySelector('img[src="http://s/still-poster.jpg"]')).toBeTruthy();
    expect(within(dialog).getByText("Loading the original")).toBeTruthy();

    fireEvent.load(dialog.querySelector('img[src="http://s/still"]')!);
    expect(picture("still.png")).toBe("http://s/still");
    expect(dialog.querySelector('img[src="http://s/still-poster.jpg"]')).toBeNull();
    expect(within(dialog).queryByText("Loading the original")).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "View preview" }));
    expect(picture("still.png")).toBe("http://s/still-poster.jpg");
  });

  it("shows the original at once where there is no preview", async () => {
    mocks.api.listRaw.mockResolvedValue(page([row("loop", "loop.gif")]));
    view();
    const dialog = await open("loop.gif");
    await waitFor(() => expect(picture("loop.gif")).toBe("http://s/loop"));
    expect(within(dialog).queryByRole("button", { name: /^View/ })).toBeNull();
  });

  it("goes on to the original when the preview does not load", async () => {
    view();
    const dialog = await open("still.png");
    fireEvent.error(within(dialog).getByRole("img", { name: "still.png" }));
    await waitFor(() => expect(picture("still.png")).toBe("http://s/still"));
  });

  it("keeps the preview when the original cannot be drawn, and lets one try again", async () => {
    view();
    const dialog = await open("still.png");
    fireEvent.click(within(dialog).getByRole("button", { name: "View original" }));
    await breakTwice(dialog, "http://s/still");
    expect(picture("still.png")).toBe("http://s/still-poster.jpg");
    expect(within(dialog).queryByText("Loading the original")).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("takes the new address when the old one has expired, though the old one has failed before that came", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      view();
      const dialog = await open("still.png");
      const toggle = (name: string) => fireEvent.click(within(dialog).getByRole("button", { name }));
      toggle("View original");
      await waitFor(() => expect(sourceOf(dialog, "http://s/still")).toBeTruthy());
      fireEvent.load(sourceOf(dialog, "http://s/still")!);
      toggle("View preview");
      vi.setSystemTime(Date.now() + 16 * 60_000);
      const fresh = deferred<Media>();
      mocks.api.getRawFileUrl.mockReturnValueOnce(fresh.promise);
      toggle("View original");
      fireEvent.error(sourceOf(dialog, "http://s/still")!);
      expect(within(dialog).queryByRole("button", { name: "Try again" })).toBeNull();
      fresh.resolve({ url: "http://s/still-2", mimeType: "image/png" });
      await waitFor(() => expect(sourceOf(dialog, "http://s/still-2")).toBeTruthy());
      fireEvent.load(sourceOf(dialog, "http://s/still-2")!);
      expect(picture("still.png")).toBe("http://s/still-2");
      expect(asked()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is not loaded again when the list signs a new address", async () => {
    let signed = 0;
    const pending = { ...row("b", "b.mov"), media: { status: "pending", posterUrl: null, durationMs: null } };
    mocks.api.listRaw.mockImplementation(() => Promise.resolve(page([row("still", "still.png", `http://s/poster-${++signed}`), pending])));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      view();
      await open("still.png");
      const before = picture("still.png");
      const asks = mocks.api.listRaw.mock.calls.length;
      await vi.advanceTimersByTimeAsync(10_500);
      await waitFor(() => expect(mocks.api.listRaw.mock.calls.length).toBeGreaterThan(asks));
      expect(picture("still.png")).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("sound", () => {
  it("plays the original", async () => {
    view();
    const dialog = await open("song.wav");
    const player = await screen.findByLabelText("song.wav", { selector: "audio" });
    expect(player.getAttribute("src")).toBe("http://s/song");
    expect(player.hasAttribute("controls")).toBe(true);
    // A strip as high as its controls, not a picture of sound.
    const strip = player.closest("[data-audio-strip]")!;
    expect(strip.className.split(" ")).toEqual(expect.arrayContaining(["bg-surface", "border", "border-subtle"]));
    expect(strip.querySelector('[data-glyph="sound"]')).toBeTruthy();
    expect(dialog.querySelector(".aspect-video")).toBeNull();
    expect(asked()).toEqual(["song playback"]);
  });

  it("says so when the browser cannot play it", async () => {
    view();
    const dialog = await open("song.wav");
    await breakTwice(dialog, "http://s/song");
    expect(dialog.querySelector("audio")).toBeNull();
    expect(dialog.querySelector('[data-glyph="sound"]')).toBeTruthy();
  });
});

describe.each([
  ["song.wav", "audio/wav", "audio"],
  ["A001.mov", "video/mp4", "video"],
  ["loop.gif", "image/gif", "img"],
])("the address of %s", (name, mimeType, element) => {
  const reply = (n: number): Media => ({ url: `http://s/address-${n}`, mimeType });
  const shown = (dialog: HTMLElement) => dialog.querySelector(element)?.getAttribute("src");
  beforeEach(() => mocks.api.listRaw.mockResolvedValue(page([row("x", name)])));

  it("is waited for without a word about a missing preview", async () => {
    const first = deferred<Media>();
    mocks.api.getRawFileUrl.mockReturnValueOnce(first.promise);
    view();
    const dialog = await open(name);
    expect(isLoading(dialog)).toBe(true);
    expect(dialog.querySelector("[data-glyph]")).toBeNull();
    expect(within(dialog).queryByText(/no preview/i)).toBeNull();
    first.resolve(reply(1));
    await waitFor(() => expect(shown(dialog)).toBe("http://s/address-1"));
    expect(isLoading(dialog)).toBe(false);
  });

  it("is asked for once more when it fails, then by a button of 44px", async () => {
    let n = 0;
    mocks.api.getRawFileUrl.mockImplementation(() => Promise.resolve(reply(++n)));
    view();
    const dialog = await open(name);
    await waitFor(() => expect(shown(dialog)).toBe("http://s/address-1"));
    fireEvent.error(dialog.querySelector(element)!);
    await waitFor(() => expect(shown(dialog)).toBe("http://s/address-2"));
    expect(within(dialog).queryByRole("button", { name: "Try again" })).toBeNull();
    fireEvent.error(dialog.querySelector(element)!);
    const again = await within(dialog).findByRole("button", { name: "Try again" });
    expect(within(dialog).getByText("This file could not be shown.")).toBeTruthy();
    expect(again.className).toContain("pointer-coarse:min-h-11");
    expect(n).toBe(2);
    fireEvent.click(again);
    await waitFor(() => expect(shown(dialog)).toBe("http://s/address-3"));
    expect(within(dialog).queryByText("This file could not be shown.")).toBeNull();
  });
});

describe("what has no preview", () => {
  it.each([
    ["IMG_1.HEIC", "image"],
    ["DSC_1.ARW", "image"],
    ["logo.svg", "image"],
    ["still.heif", "image"],
    ["still.cr3", "image"],
    ["page.html", "file"],
    ["page.htm", "file"],
    ["feed.xml", "file"],
    ["code.js", "file"],
    ["data.bin", "file"],
    ["noname", "file"],
    ["song.aiff", "sound"],
    ["Brief.pdf", "text"],
  ])("draws %s as %s, offers the download and asks for no address", async (name, glyph) => {
    mocks.api.listRaw.mockResolvedValue(page([row("x", name)]));
    view();
    const dialog = await open(name);
    expect(await within(dialog).findByText("There is no preview of this file.")).toBeTruthy();
    expect(dialog.querySelector(`[data-glyph="${glyph}"]`)).toBeTruthy();
    expect(dialog.querySelector("img, video, audio, iframe, object, embed")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /^View/ })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Download" })).toBeTruthy();
    expect(asked()).toEqual([]);
  });

  it("asks for no address of a HEIC, also when the server would hand one out", async () => {
    mocks.api.getRawFileUrl.mockResolvedValue({ url: "http://s/heic", mimeType: "image/heic" });
    view();
    const dialog = await open("IMG_1.HEIC");
    expect(within(dialog).getByText("There is no preview of this file.")).toBeTruthy();
    expect(dialog.querySelector('[data-glyph="image"]')).toBeTruthy();
    expect(dialog.querySelector("img")).toBeNull();
    expect(asked()).toEqual([]);
  });

  it.each(["image/svg+xml", "text/html", "image/heic", "image/tiff", "application/octet-stream", "", undefined])(
    "never draws what is handed out as %s",
    async (mimeType) => {
      mocks.api.listRaw.mockResolvedValue(page([row("loop", "loop.gif"), still]));
      mocks.api.getRawFileUrl.mockResolvedValue({ url: "http://s/unsafe", mimeType });
      view();
      const dialog = await open("loop.gif");
      expect(await within(dialog).findByText("There is no preview of this file.")).toBeTruthy();
      expect(dialog.querySelector("img, video, audio")).toBeNull();
      expect(dialog.querySelector('[data-glyph="image"]')).toBeTruthy();
      expect(within(dialog).getByRole("button", { name: "Download" })).toBeTruthy();

      press("ArrowRight");
      fireEvent.click(await within(dialog).findByRole("button", { name: "View original" }));
      expect(await within(dialog).findByText("The original cannot be shown here.")).toBeTruthy();
      expect(picture("still.png")).toBe("http://s/still-poster.jpg");
      expect(sourceOf(dialog, "http://s/unsafe")).toBeNull();
    },
  );

  it("does not call a failed request a missing preview, and tries again", async () => {
    mocks.api.getRawFileUrl.mockRejectedValueOnce(new Error("Network error"));
    view();
    const dialog = await open("song.wav");
    expect(await within(dialog).findByText("Could not load this file.")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(await screen.findByLabelText("song.wav", { selector: "audio" })).toBeTruthy();
  });
});

describe("the keyboard", () => {
  it("steps with the arrows, stops at both ends, and closes with Escape back to where it was opened", async () => {
    view();
    const opener = await screen.findByRole("button", { name: /^still\.png/ });
    opener.focus();
    await open("still.png");
    press("ArrowLeft");
    expect(screen.getByRole("dialog", { name: "still.png" })).toBeTruthy();
    press("ArrowRight");
    expect(await screen.findByRole("dialog", { name: "song.wav" })).toBeTruthy();
    press("ArrowRight");
    const last = await screen.findByRole("dialog", { name: "IMG_1.HEIC" });
    expect(within(last).getByRole("status").textContent).toBe("IMG_1.HEIC, 3 of 3");
    press("ArrowRight");
    expect(screen.getByRole("dialog", { name: "IMG_1.HEIC" })).toBeTruthy();
    press("ArrowLeft");
    expect(await screen.findByRole("dialog", { name: "song.wav" })).toBeTruthy();
    press("Escape");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it("leaves the arrows to the player that has the focus, and to the browser's own shortcuts", async () => {
    view();
    await open("song.wav");
    const player = await screen.findByLabelText("song.wav", { selector: "audio" });
    fireEvent.keyDown(player, { key: "ArrowRight" });
    for (const modifier of ["altKey", "ctrlKey", "metaKey", "shiftKey"]) press("ArrowLeft", { [modifier]: true });
    expect(screen.getByRole("dialog", { name: "song.wav" })).toBeTruthy();
  });

  it("has a button for each arrow that keeps the focus at the end of the folder", async () => {
    view();
    await open("song.wav");
    const next = screen.getByRole("button", { name: "Next" });
    expect(next.getAttribute("aria-disabled")).toBeNull();
    next.focus();
    fireEvent.click(next);
    expect(await screen.findByRole("dialog", { name: "IMG_1.HEIC" })).toBeTruthy();
    expect(document.activeElement).toBe(next);
    expect(next.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(await screen.findByRole("dialog", { name: "song.wav" })).toBeTruthy();
  });

  it("keeps working when the button that had the focus goes away with its file", async () => {
    view();
    const dialog = await open("still.png");
    within(dialog).getByRole("button", { name: "View original" }).focus();
    press("ArrowRight");
    await screen.findByLabelText("song.wav", { selector: "audio" });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    press("ArrowRight");
    expect(await screen.findByRole("dialog", { name: "IMG_1.HEIC" })).toBeTruthy();
  });

  it("has targets of 44px on touch", async () => {
    view();
    const dialog = await open("still.png");
    const buttons = within(dialog).getAllByRole("button");
    expect(buttons.map((button) => button.textContent || button.getAttribute("aria-label"))).toEqual(
      expect.arrayContaining(["View original", "Previous", "Next", "Download", "Close"]),
    );
    for (const button of buttons) {
      expect(button.className).toContain("pointer-coarse:min-h-11");
      expect(button.className).toContain("pointer-coarse:min-w-11");
    }
  });

  it("goes on into the next page of a long folder", async () => {
    mocks.api.listRaw.mockImplementation((_project: string, { cursor }: { cursor?: string }) =>
      Promise.resolve(cursor ? page([heic]) : page([still, song], "more")),
    );
    view();
    const dialog = await open("still.png");
    expect(within(dialog).getByRole("status").textContent).toBe("still.png, 1 of 2+");
    expect(mocks.api.listRaw.mock.calls.every(([, query]) => query.cursor === undefined)).toBe(true);
    press("ArrowRight");
    await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe("song.wav, 2 of 3"));
    press("ArrowRight");
    expect(await screen.findByRole("dialog", { name: "IMG_1.HEIC" })).toBeTruthy();
  });

  it("asks once for a next page that fails, and again by the button", async () => {
    let asks = 0;
    mocks.api.listRaw.mockImplementation((_project: string, { cursor }: { cursor?: string }) =>
      !cursor ? Promise.resolve(page([song], "more")) : ++asks === 1 ? Promise.reject(new Error("Network error")) : Promise.resolve(page([heic])),
    );
    view();
    await open("song.wav");
    const next = await screen.findByRole("button", { name: "Next" });
    await waitFor(() => expect(next.getAttribute("aria-disabled")).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asks).toBe(1);
    fireEvent.click(next);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("song.wav, 1 of 2"));
  });
});

describe("stepping while something is under way", () => {
  it("ends the request of the file one leaves", async () => {
    mocks.api.getRawFileUrl.mockReturnValueOnce(new Promise(() => {}));
    mocks.api.listRaw.mockResolvedValue(page([song, still]));
    view();
    await open("song.wav");
    const signal = mocks.api.getRawFileUrl.mock.calls[0]![3] as AbortSignal | undefined;
    expect(signal?.aborted).toBe(false);
    press("ArrowRight");
    await screen.findByRole("dialog", { name: "still.png" });
    await waitFor(() => expect(signal?.aborted).toBe(true));
  });

  it("never shows a late answer for the file one has left", async () => {
    const late = deferred<Media>();
    mocks.api.listRaw.mockResolvedValue(page([song, row("loop", "loop.gif")]));
    // An answer that comes although the request was ended.
    mocks.api.getRawFileUrl.mockImplementation((_project: string, id: string) =>
      id === "song" ? late.promise : Promise.resolve({ url: "http://s/loop", mimeType: "image/gif" }),
    );
    view();
    const dialog = await open("song.wav");
    press("ArrowRight");
    await waitFor(() => expect(picture("loop.gif")).toBe("http://s/loop"));
    late.resolve({ url: "http://s/song", mimeType: "audio/wav" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(picture("loop.gif")).toBe("http://s/loop");
    expect(dialog.querySelector("audio")).toBeNull();
    expect(sourceOf(dialog, "http://s/song")).toBeNull();
  });

  it.each(["loaded", "failed"])("starts the next picture afresh after an original that %s", async (end) => {
    mocks.api.listRaw.mockResolvedValue(page([still, row("other", "other.png", "http://s/other-poster.jpg")]));
    view();
    const dialog = await open("still.png");
    fireEvent.click(within(dialog).getByRole("button", { name: "View original" }));
    await waitFor(() => expect(sourceOf(dialog, "http://s/still")).toBeTruthy());
    if (end === "loaded") fireEvent.load(sourceOf(dialog, "http://s/still")!);
    else await breakTwice(dialog, "http://s/still");
    press("ArrowRight");
    await screen.findByRole("dialog", { name: "other.png" });
    expect(picture("other.png")).toBe("http://s/other-poster.jpg");
    expect(within(dialog).getByRole("button", { name: "View original" })).toBeTruthy();
    for (const text of ["This file could not be shown.", "Loading the original"]) expect(within(dialog).queryByText(text)).toBeNull();
    expect(asked()).not.toContain("other playback");
  });
});

describe("who sees what", () => {
  it("takes someone with only a task through what is assigned to them and asks for nothing else", async () => {
    mocks.api.listRaw.mockResolvedValue(page([song, row("clip", "A001.mov")]));
    view(true);
    await open("song.wav");
    await screen.findByLabelText("song.wav", { selector: "audio" });
    press("ArrowRight");
    await screen.findByLabelText("A001.mov", { selector: "video" });
    press("ArrowRight");
    expect(screen.getByRole("status").textContent).toBe("A001.mov, 2 of 2");
    expect(asked()).toEqual(["song playback", "clip playback"]);
  });

  it("has no step for a single file, and no download without the right to it", async () => {
    mocks.api.listRaw.mockResolvedValue(page([row("song", "song.wav", null, ["view"])]));
    view(true);
    await open("song.wav");
    for (const name of ["Previous", "Next", "Download"]) expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("downloads the file one has stepped to", async () => {
    view();
    await open("still.png");
    press("ArrowRight");
    const dialog = await screen.findByRole("dialog", { name: "song.wav" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Download" }));
    await waitFor(() => expect(mocks.saveFiles).toHaveBeenCalledWith([{ url: "http://s/song", fileName: "song.wav" }]));
    expect(asked()).toContain("song download");
  });
});
