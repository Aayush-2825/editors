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
  return { ...actual, api: { ...actual.api, ...mocks.api } };
});
vi.mock("@/lib/save-files", () => ({ saveFiles: mocks.saveFiles }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: vi.fn() }) }));

const row = (id: string, name: string, posterUrl: string | null = null, actions = ["view", "download"]) => ({
  id,
  name,
  kind: "raw",
  mimeType: "application/octet-stream",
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
const asked = () => mocks.api.getRawFileUrl.mock.calls.map(([, id, use]) => `${id} ${use}`);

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

  it("keeps the preview when the original cannot be drawn", async () => {
    view();
    const dialog = await open("still.png");
    fireEvent.click(within(dialog).getByRole("button", { name: "View original" }));
    await waitFor(() => expect(dialog.querySelector('img[src="http://s/still"]')).toBeTruthy());
    fireEvent.error(dialog.querySelector('img[src="http://s/still"]')!);
    expect(picture("still.png")).toBe("http://s/still-poster.jpg");
    expect(within(dialog).getByText("This browser cannot show this file.")).toBeTruthy();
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
    expect(dialog.querySelector('[data-glyph="sound"]')).toBeTruthy();
    expect(asked()).toEqual(["song playback"]);
  });

  it("says so when the browser cannot play it", async () => {
    view();
    const dialog = await open("song.wav");
    fireEvent.error(await screen.findByLabelText("song.wav", { selector: "audio" }));
    expect(within(dialog).getByText("This browser cannot show this file.")).toBeTruthy();
    expect(dialog.querySelector("audio")).toBeNull();
  });
});

describe("what has no preview", () => {
  it.each([
    ["IMG_1.HEIC", "image"],
    ["DSC_1.ARW", "image"],
    ["logo.svg", "image"],
    ["page.html", "file"],
    ["Brief.pdf", "text"],
  ])("draws %s as %s and offers the download", async (name, glyph) => {
    mocks.api.listRaw.mockResolvedValue(page([row("x", name)]));
    view();
    const dialog = await open(name);
    expect(await within(dialog).findByText("There is no preview of this file.")).toBeTruthy();
    expect(dialog.querySelector(`[data-glyph="${glyph}"]`)).toBeTruthy();
    expect(dialog.querySelector("img, video, audio, iframe, object, embed")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /^View/ })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Download" })).toBeTruthy();
  });

  it("draws the placeholder where the server hands out what the browser cannot draw", async () => {
    mocks.api.getRawFileUrl.mockResolvedValue({ url: "http://s/heic", mimeType: "image/heic" });
    view();
    const dialog = await open("IMG_1.HEIC");
    fireEvent.error(await within(dialog).findByRole("img", { name: "IMG_1.HEIC" }));
    expect(dialog.querySelector('[data-glyph="image"]')).toBeTruthy();
    expect(dialog.querySelector("img")).toBeNull();
  });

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
