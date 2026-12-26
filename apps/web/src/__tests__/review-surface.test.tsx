import * as React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ReviewSurface, type ReviewSurfaceProps } from "@/components/review/review-surface";
import type { ReviewNote } from "@/components/review/notes";
import { renderWithTooltips } from "./render";

vi.mock("hls.js", () => ({ default: { isSupported: () => false } }));

type FrameCallback = (now: number, metadata: { mediaTime: number }) => void;
let frameCallbacks: FrameCallback[] = [];
const present = (mediaTime: number) =>
  act(() => {
    const pending = frameCallbacks;
    frameCallbacks = [];
    pending.forEach((callback) => callback(0, { mediaTime }));
  });

let paused = true;
const play = vi.fn(function (this: HTMLVideoElement) {
  paused = false;
  this.dispatchEvent(new Event("play"));
  return Promise.resolve();
});
const pause = vi.fn(function (this: HTMLVideoElement) {
  if (paused) return;
  paused = true;
  this.dispatchEvent(new Event("pause"));
});

beforeAll(() => {
  Object.assign(HTMLVideoElement.prototype, {
    requestVideoFrameCallback: (callback: FrameCallback) => frameCallbacks.push(callback),
    cancelVideoFrameCallback: () => {},
  });
  HTMLMediaElement.prototype.play = play;
  HTMLMediaElement.prototype.pause = pause;
  Object.defineProperty(HTMLMediaElement.prototype, "paused", { configurable: true, get: () => paused });
});
afterEach(() => {
  cleanup();
  frameCallbacks = [];
  paused = true;
  play.mockClear();
  pause.mockClear();
  vi.useRealTimers();
});

const note = (over: Partial<ReviewNote>): ReviewNote => ({
  id: "c1",
  parentId: null,
  frame: 25 * 14 + 8,
  body: "Trim this",
  author: "Priya",
  audience: "internal",
  resolved: false,
  perm: { actions: ["view"] },
  ...over,
});

const NOTES = [
  note({}),
  note({ id: "c2", audience: "client", resolved: true, author: "Nadia", frame: 500, body: "Done now" }),
  note({ id: "c3", frame: null, body: "Overall" }),
  note({ id: "c4", parentId: "c1", frame: null, body: "A reply" }),
];

const props = (over: Partial<ReviewSurfaceProps> = {}): ReviewSurfaceProps => ({
  src: "/master.m3u8",
  version: { id: "v1", fpsNum: 25, fpsDen: 1, durationFrames: 1000, transcodeStatus: "ready" },
  deliverableId: "d1",
  viewer: "staff",
  canChooseAudience: true,
  canComment: true,
  notes: NOTES,
  onPost: vi.fn().mockResolvedValue(undefined),
  onResolve: vi.fn().mockResolvedValue(undefined),
  ...over,
});

const video = () => document.querySelector("video")!;
const mount = (over: Partial<ReviewSurfaceProps> = {}) => {
  renderWithTooltips(<ReviewSurface {...props(over)} />);
  present(0);
};
const key = (value: string, init: KeyboardEventInit = {}, target: Element | Window = window) => {
  let handled = false;
  act(() => {
    handled = !fireEvent.keyDown(target, { key: value, ...init });
  });
  return handled;
};
/** The frame the clock seeked to, read back from `currentTime`. */
const seeked = () => Math.floor(video().currentTime * 25);

describe("player keys", () => {
  it("plays and pauses with Space, steps with , and ., seeks 5s with arrows", () => {
    mount();
    expect(key(" ")).toBe(true);
    expect(play).toHaveBeenCalledTimes(1);
    key(" ");
    expect(paused).toBe(true);

    key(".");
    key(".");
    expect(seeked()).toBe(2);
    key(",");
    expect(seeked()).toBe(1);
    key("ArrowRight");
    expect(seeked()).toBe(126);
    key("ArrowLeft");
    expect(seeked()).toBe(1);
  });

  it("shuttles with L, pauses with K and plays backwards with J by seeking", () => {
    mount();
    key("l");
    expect([paused, video().playbackRate]).toEqual([false, 1]);
    key("l");
    expect(video().playbackRate).toBe(2);
    key("l");
    key("l");
    expect(video().playbackRate).toBe(4);
    key("k");
    expect([paused, video().playbackRate]).toEqual([true, 1]);

    key("ArrowRight");
    key("ArrowRight");
    vi.useFakeTimers();
    key("j");
    act(() => vi.advanceTimersByTime(1000));
    expect(seeked()).toBe(225);
    key("j");
    act(() => vi.advanceTimersByTime(1000));
    expect(seeked()).toBe(175);
    key("k");
    act(() => vi.advanceTimersByTime(1000));
    expect(seeked()).toBe(175);
  });

  it.each(["", "plaintext-only", "true"])("leaves a contenteditable=%j field alone", (value) => {
    // jsdom has no `isContentEditable`; this is the browser's rule for these three.
    Object.defineProperty(HTMLElement.prototype, "isContentEditable", {
      configurable: true,
      get(this: HTMLElement) {
        const host = this.closest("[contenteditable]");
        return host !== null && host.getAttribute("contenteditable") !== "false";
      },
    });
    mount();
    const field = document.body.appendChild(document.createElement("div"));
    field.setAttribute("contenteditable", value);
    const inner = field.appendChild(document.createElement("span"));
    expect(key("l", {}, inner)).toBe(false);
    field.remove();
    delete (HTMLElement.prototype as { isContentEditable?: boolean }).isContentEditable;
  });

  it("focuses the composer with C without typing it", () => {
    mount();
    expect(key("c")).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole("textbox"));
  });

  it("leaves typing, shortcuts with modifiers, dialogs and focused buttons alone", () => {
    mount();
    const box = screen.getByRole("textbox");
    for (const value of [" ", ",", ".", "ArrowRight", "c", "j", "k", "l"]) {
      expect(key(value, {}, box), value).toBe(false);
    }
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      expect(key("l", init)).toBe(false);
    }
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.setAttribute("role", "dialog");
    const inside = dialog.appendChild(document.createElement("span"));
    expect(key(" ", {}, inside)).toBe(false);
    dialog.remove();

    // Speech input presses single keys where the focus is; only the arrows still mean the video there.
    const link = document.body.appendChild(document.createElement("a"));
    link.href = "/x";
    const button = screen.getByRole("button", { name: "Next frame" });
    const scrubber = screen.getByRole("slider");
    for (const control of [button, link, scrubber]) {
      for (const value of [" ", ",", ".", "c", "j", "k", "l", "Enter"]) expect(key(value, {}, control), `${control.tagName} ${value}`).toBe(false);
    }
    link.remove();
    expect(key("ArrowRight", {}, scrubber)).toBe(false);
    expect(play).not.toHaveBeenCalled();
    expect(video().currentTime).toBe(0);
  });
});

describe("turning the single keys off", () => {
  const toggle = () => {
    fireEvent.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Use single-key shortcuts in this browser" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
  };
  afterEach(() => window.localStorage.clear());

  it("stops every one of them at once, leaves the arrows, and is remembered", () => {
    mount();
    toggle();
    for (const value of [" ", ",", ".", "c", "j", "k", "l"]) expect(key(value), value).toBe(false);
    expect(play).not.toHaveBeenCalled();
    expect(key("ArrowRight")).toBe(true);
    cleanup();
    mount();
    expect(key(" ")).toBe(false);
    toggle();
    expect(key(" ")).toBe(true);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("works until the page is loaded again where the browser keeps nothing", () => {
    const blocked = () => {
      throw new DOMException("blocked", "SecurityError");
    };
    const spies = [vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked), vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked)];
    try {
      mount();
      toggle();
      expect(key(" ")).toBe(false);
      expect(play).not.toHaveBeenCalled();
      toggle();
      expect(key(" ")).toBe(true);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe("the player's own controls", () => {
  /** jsdom has none of these; this is as much of them as the controls use. */
  const giveTracks = (...tracks: { kind: string; mode: string }[]) => {
    const list = Object.assign(new EventTarget(), { [Symbol.iterator]: () => tracks[Symbol.iterator]() });
    vi.spyOn(HTMLMediaElement.prototype, "textTracks", "get").mockReturnValue(list as unknown as TextTrackList);
    return { tracks, tell: (event: string) => act(() => void list.dispatchEvent(new Event(event))) };
  };
  afterEach(() => vi.restoreAllMocks());

  it("names the video", () => {
    mount();
    expect(video().getAttribute("aria-label")).toBe("Review video");
  });

  it("mutes, and says what the button does next", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    expect(video().muted).toBe(true);
    act(() => void video().dispatchEvent(new Event("volumechange")));
    fireEvent.click(screen.getByRole("button", { name: "Unmute" }));
    expect(video().muted).toBe(false);
  });

  it("offers no captions while the video has none", () => {
    giveTracks({ kind: "metadata", mode: "hidden" });
    mount();
    expect(document.querySelector("track")).toBeNull();
    expect(screen.queryByRole("button", { name: /caption/i })).toBeNull();
  });

  it("offers the captions that arrive, and turns them on and off", () => {
    const { tracks, tell } = giveTracks();
    mount({ captions: [{ src: "/en.vtt", language: "en", label: "English" }] });
    const track = document.querySelector("video > track")!;
    expect([track.getAttribute("kind"), track.getAttribute("srclang"), track.getAttribute("label")]).toEqual(["captions", "en", "English"]);
    expect(screen.queryByRole("button", { name: "Captions" })).toBeNull();
    tracks.push({ kind: "captions", mode: "disabled" }, { kind: "subtitles", mode: "disabled" });
    tell("addtrack");
    const button = screen.getByRole("button", { name: "Captions" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button);
    tell("change");
    expect(tracks.map(({ mode }) => mode)).toEqual(["showing", "disabled"]);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button);
    expect(tracks.map(({ mode }) => mode)).toEqual(["disabled", "disabled"]);
  });

  it("fills the screen with its controls where the browser can, and offers it nowhere else", () => {
    mount();
    expect(screen.queryByRole("button", { name: "Full screen" })).toBeNull();
    cleanup();
    let full: Element | null = null;
    const request = vi.fn(() => {
      full = document.querySelector(".review-player");
      document.dispatchEvent(new Event("fullscreenchange"));
      return Promise.resolve();
    });
    const exit = vi.fn(() => {
      full = null;
      document.dispatchEvent(new Event("fullscreenchange"));
      return Promise.resolve();
    });
    Object.defineProperties(document, {
      fullscreenEnabled: { configurable: true, value: true },
      fullscreenElement: { configurable: true, get: () => full },
      exitFullscreen: { configurable: true, value: exit },
    });
    Object.defineProperty(Element.prototype, "requestFullscreen", { configurable: true, value: request });
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Full screen" }));
    expect(full!.contains(video()) && full!.contains(screen.getByRole("slider"))).toBe(true);
    expect(screen.queryByRole("button", { name: "Keyboard shortcuts" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Exit full screen" }));
    expect(exit).toHaveBeenCalledTimes(1);
    for (const name of ["fullscreenEnabled", "fullscreenElement", "exitFullscreen"]) delete (document as unknown as Record<string, unknown>)[name];
    delete (Element.prototype as Partial<Element>).requestFullscreen;
  });

  it("gives the scrubber and the markers 44px to press, and draws them no larger", () => {
    mount();
    expect(screen.getByRole("slider").classList).toContain("h-11");
    const marker = screen.getByRole("button", { name: /Open team comment/ });
    expect(marker.classList).toContain("size-11");
    expect(marker.firstElementChild!.classList).toContain("size-2.5");
  });
});

describe("timeline markers", () => {
  const marker = (name: string) => screen.getByRole("button", { name });

  it("shows state by colour and audience by shape, never red", () => {
    mount();
    const open = marker("Open team comment by Priya at 00:00:14:08");
    const resolved = marker("Resolved client comment by Nadia at 00:00:20:00");
    expect([open.dataset.state, open.dataset.shape]).toEqual(["open", "diamond"]);
    expect([resolved.dataset.state, resolved.dataset.shape]).toEqual(["resolved", "circle"]);
    const dot = (el: HTMLElement) => el.firstElementChild!.className;
    expect(dot(open)).toContain("bg-status-attention");
    expect(dot(open)).toContain("rotate-45");
    expect(dot(resolved)).toContain("border-fg-muted");
    expect(dot(resolved)).toContain("rounded-full");
    expect(dot(open) + dot(resolved)).not.toContain("urgent");
    // General notes and replies have none.
    expect(screen.getAllByRole("button", { name: /comment by .* at / })).toHaveLength(2);
  });

  it("seeks and opens its note", () => {
    mount();
    fireEvent.click(marker("Open team comment by Priya at 00:00:14:08"));
    expect(seeked()).toBe(358);
    expect(document.querySelector('[data-note="c1"]')!.getAttribute("aria-current")).toBe("true");
  });
});

describe("the stage", () => {
  // jsdom lays nothing out: the heights themselves are on the PR's manual checklist.
  it("is capped by the review-stage rule, ready or processing", () => {
    mount();
    expect(video().classList).toContain("review-stage");
    expect(video().classList).toContain("object-contain");
    expect(video().getAttribute("style")).toBeNull();

    cleanup();
    mount({ version: { id: "v1", fpsNum: null, fpsDen: null, durationFrames: null, transcodeStatus: "processing" } });
    expect(screen.getByRole("status").classList).toContain("review-stage");
  });

  it("takes its cap from the chrome variables in theme.css", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
    const rule = css.slice(css.indexOf("@utility review-stage"));
    for (const name of ["--topbar-h", "--review-header-h", "--review-transport-chrome", "--control-h-flat", "--review-action-h", "--review-gutters"]) {
      expect(css).toContain(`${name}:`);
      expect(rule).toContain(`var(${name})`);
    }
    expect(rule).toContain("min(56.25vw, 45dvh)");
    expect(rule).toContain("min-height: 240px");
    expect(rule).toContain("var(--banner-h, 0px)");
    const panel = css.slice(css.indexOf("@utility review-panel"));
    expect(panel).toContain("var(--banner-h, 0px)");
  });

  it("limits the comments panel and scrolls the list, not the composer", () => {
    mount();
    const panel = screen.getByRole("complementary", { name: "Comments" });
    expect(panel.classList).toContain("review-panel");
    const list = screen.getByText("Trim this").closest("[data-scroll]")!;
    expect(list.className).toContain("lg:overflow-y-auto");
    expect(panel.contains(list)).toBe(true);
    const note = screen.getByRole("textbox", { name: "Note" });
    expect(list.contains(note)).toBe(false);
    // The composer is last, at the foot of the panel.
    expect(panel.lastElementChild!.contains(note)).toBe(true);
  });
});

describe("the review surface", () => {
  it.each(["staff", "external"] as const)("offers %s no drawing, no decisions and nothing coming soon", (viewer) => {
    mount({ viewer, canChooseAudience: viewer === "staff" });
    expect(screen.queryByRole("button", { name: /draw|sketch|annotate|approve|request changes/i })).toBeNull();
    expect(screen.queryByText(/coming soon/i)).toBeNull();
    expect(screen.queryByRole("radio", { name: "Team" }) !== null).toBe(viewer === "staff");
    expect(screen.queryByRole("radio", { name: "Client can see" }) !== null).toBe(viewer === "staff");
  });

  it("lists notes with replies under their thread, and filters open ones", () => {
    mount();
    expect(screen.getByText("A reply")).toBeDefined();
    expect(screen.getByText("Done now")).toBeDefined();
    fireEvent.click(screen.getByRole("radio", { name: "Open" }));
    expect(screen.queryByText("Done now")).toBeNull();
    expect(screen.getByText("Trim this")).toBeDefined();
  });

  it("posts the presented frame and resolves only where allowed", async () => {
    const onPost = vi.fn().mockResolvedValue(undefined);
    const onResolve = vi.fn().mockResolvedValue(undefined);
    mount({ onPost, onResolve, notes: [note({ perm: { actions: ["view", "resolve"] } }), NOTES[1]!] });
    expect(screen.getAllByRole("button", { name: /^(Resolve|Reopen)$/ })).toHaveLength(1);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
    });
    expect(onResolve).toHaveBeenCalledWith(expect.objectContaining({ id: "c1" }), true);

    present(360 / 25);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Here" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Post note" }));
    });
    expect(onPost).toHaveBeenCalledWith({ body: "Here", frame: 360, visibility: "internal" });
  });

  it("shows a processing state, not a player, until the version has a rate", () => {
    mount({ version: { id: "v1", fpsNum: null, fpsDen: null, durationFrames: null, transcodeStatus: "processing" } });
    expect(video()).toBeNull();
    expect(screen.getByText(/Processing/)).toBeDefined();
  });

  it("keeps a half-written note while the panel is closed, and C opens it", () => {
    vi.useFakeTimers();
    mount();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Half a" } });
    fireEvent.click(screen.getByRole("button", { name: "Close the panel" }));
    expect(screen.queryByRole("complementary")).toBeNull();
    key("c");
    act(() => void vi.runAllTimers());
    expect(document.activeElement).toBe(screen.getByRole("textbox"));
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Half a");
  });

  it("hands the focus from the button that closes the panel to the one that opens it, and back", () => {
    mount();
    const press = (name: string) => {
      const button = screen.getByRole("button", { name });
      button.focus();
      fireEvent.click(button);
      return document.activeElement!;
    };
    const opens = press("Close the panel");
    expect(opens.getAttribute("aria-label")).toBe("Open the panel");
    expect(opens.getAttribute("aria-expanded")).toBe("false");
    const closes = press("Open the panel");
    expect(closes.getAttribute("aria-label")).toBe("Close the panel");
    expect(closes.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(closes.getAttribute("aria-controls")!)).toBe(screen.getByRole("complementary"));
  });

  it("has no panel in presentation mode", () => {
    mount({ presentation: true });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText("Trim this")).toBeNull();
  });
});

describe("the chosen audience", () => {
  const radio = () => screen.getByRole("radio", { name: "Client can see" });
  const chosen = () => radio().getAttribute("aria-checked");
  const remount = (over: Partial<ReviewSurfaceProps>) => {
    cleanup();
    mount(over);
  };
  const maya = { audienceScope: "maya:w1", deliverableId: "keep" };

  it("survives a version switch and resets for another deliverable", () => {
    mount(maya);
    fireEvent.click(radio());
    remount({ ...maya, version: { ...props().version, id: "v2" } });
    expect(chosen()).toBe("true");
    remount({ ...maya, deliverableId: "other" });
    expect(chosen()).toBe("false");
    remount(maya);
    expect(chosen()).toBe("false");
  });

  it.each([
    ["another user", "priya:w1"],
    ["another workspace", "maya:w2"],
    ["an unknown session", undefined],
  ])("is never inherited by %s in the same tab", (_name, audienceScope) => {
    mount(maya);
    fireEvent.click(radio());
    remount({ ...maya, audienceScope });
    expect(chosen()).toBe("false");
    // Nor handed back afterwards.
    remount(maya);
    expect(chosen()).toBe("false");
  });

  it("is dropped by a mounted composer when the user changes under it", () => {
    const view = renderWithTooltips(<ReviewSurface {...props(maya)} />);
    present(0);
    fireEvent.click(radio());
    view.rerender(<ReviewSurface {...props({ ...maya, audienceScope: "priya:w1" })} />);
    expect(chosen()).toBe("false");
  });
});
