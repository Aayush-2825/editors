/** A review video whose signed addresses expire is loaded again where it was, for staff, clients and guests. */
import * as React from "react";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import PortalVideoReviewPage from "@/app/portal/videos/[versionId]/page";
import { GuestFrame } from "@/components/guest/guest-frame";
import { GuestReview } from "@/components/guest/guest-review";
import { ReviewPlayer } from "@/components/review/review-player";
import { VersionPage } from "@/components/review/version-page";
import { renderWithTooltips } from "./render";

const MINUTE = 60_000;
const SRC = "/api/v1/workspace/videos/versions/v1/hls/master.m3u8";

type Handler = (event: string, data: unknown) => void;
interface Player {
  config: { startPosition: number };
  loadSource: ReturnType<typeof vi.fn<(url: string) => void>>;
  destroyed: boolean;
  emit: (event: string, data?: unknown) => void;
}
const fake = vi.hoisted(() => ({ players: [] as Player[], isSupported: true }));

vi.mock("hls.js", async (importOriginal) => {
  const { default: Real } = await importOriginal<typeof import("hls.js")>();
  return {
    default: class {
      static isSupported = () => fake.isSupported;
      static Events = Real.Events;
      static ErrorTypes = Real.ErrorTypes;
      static ErrorDetails = Real.ErrorDetails;
      config = { startPosition: -1 };
      destroyed = false;
      private media: HTMLVideoElement | null = null;
      private handlers: [string, Handler][] = [];
      constructor() {
        fake.players.push(this as unknown as Player);
      }
      on(event: string, handler: Handler) {
        this.handlers.push([event, handler]);
      }
      emit(event: string, data?: unknown) {
        for (const [name, handler] of this.handlers) if (name === event) handler(event, data);
      }
      // Loading into an attached element empties it, and says so with no `pause`.
      loadSource = vi.fn(() => {
        if (this.media) empty(this.media);
      });
      attachMedia(media: HTMLVideoElement) {
        this.media = media;
      }
      stopLoad() {}
      destroy() {
        this.destroyed = true;
      }
    },
  };
});

const mocks = vi.hoisted(() => ({
  getShareView: vi.fn(),
  getVideoVersionDetail: vi.fn(),
  listVideoComments: vi.fn(),
  getCurrentWorkspace: vi.fn(),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...mocks } };
});
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: vi.fn() }) }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useParams: () => ({ versionId: "v1" }),
  usePathname: () => "/",
}));
vi.mock("@/components/studio/app-studio-frame", () => ({
  AppStudioFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

let paused = true;
const empty = (media: HTMLVideoElement) => {
  paused = true;
  media.currentTime = 0;
  media.playbackRate = 1;
};
const fetched = vi.fn<(input: RequestInfo | URL) => Promise<Response>>();

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.defineProperty(HTMLMediaElement.prototype, "paused", { configurable: true, get: () => paused });
  HTMLMediaElement.prototype.play = function () {
    paused = false;
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  };
  HTMLMediaElement.prototype.pause = function () {
    if (paused) return;
    paused = true;
    this.dispatchEvent(new Event("pause"));
  };
});
beforeEach(() => {
  vi.useFakeTimers();
  fake.players.length = 0;
  fake.isSupported = true;
  paused = true;
  fetched.mockReset().mockResolvedValue(new Response("{}"));
  vi.stubGlobal("fetch", fetched);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const video = () => document.querySelector("video")!;
const player = () => fake.players.at(-1)!;
const loads = () => player().loadSource.mock.calls.map(([url]) => url);
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const emit = (event: string, data?: unknown) => act(() => player().emit(event, data));

/** A fragment is refused. hls.js does not ask again for a 4xx, and does not call it fatal at first. */
const refuseFragment = (code = 403) =>
  emit("hlsError", { type: "networkError", details: "fragLoadError", fatal: false, response: { code } });
const failManifest = (code: number) =>
  emit("hlsError", { type: "networkError", details: "manifestLoadError", fatal: true, response: { code } });
/**
 * A fragment hls.js asks for again itself for half a minute, without a word, before it gives up.
 * It is first asked for before the one ahead of it is said to be buffered.
 */
const giveUpOnFragment = async (sn = 3) => {
  emit("hlsFragLoading", { frag: { sn: sn - 1 } });
  emit("hlsFragLoading", { frag: { sn } });
  emit("hlsFragBuffered", { frag: { sn: sn - 1 } });
  await pass(35_000);
  emit("hlsError", { type: "networkError", details: "fragLoadError", fatal: true, frag: { sn }, response: { code: 503 } });
};
const buffer = () => emit("hlsFragBuffered", { frag: { sn: 0 } });
/** Plays from `at`, as after a while of watching. */
const watch = async (at: number) => {
  buffer();
  act(() => void video().play());
  await pass(15 * MINUTE);
  video().currentTime = at;
};
const reloadButton = () => screen.queryByRole("button", { name: "Reload video" });

const open = () => renderWithTooltips(<ReviewPlayer src={SRC} onVideo={() => {}} onToggle={() => {}} />);

describe("an expired address", () => {
  it("is loaded again once when a fragment is refused, at the same time and still playing", async () => {
    open();
    expect(loads()).toEqual([SRC]);
    await watch(754.2);
    refuseFragment();
    // The sound of the same moment is refused too.
    refuseFragment();
    await pass(MINUTE);
    expect(loads()).toEqual([SRC, SRC]);
    expect(player().config.startPosition).toBe(754.2);
    expect(paused).toBe(false);
    expect(reloadButton()).toBeNull();
  });

  it.each([401, 403, 410])("is loaded again on a fatal %i", async (code) => {
    open();
    await watch(20);
    failManifest(code);
    await pass(100);
    expect(loads()).toHaveLength(2);
    expect(player().config.startPosition).toBe(20);
  });

  it("stays paused when it was, and keeps the speed when it was not", async () => {
    open();
    await watch(30);
    video().playbackRate = 2;
    refuseFragment();
    await pass(100);
    expect([paused, video().playbackRate]).toEqual([false, 2]);

    buffer();
    video().currentTime = 31;
    act(() => video().pause());
    await pass(MINUTE);
    refuseFragment();
    await pass(100);
    expect(loads()).toHaveLength(3);
    expect(player().config.startPosition).toBe(31);
    expect(paused).toBe(true);
  });

  it("is renewed as often as a long session needs", async () => {
    open();
    for (let quarter = 1; quarter <= 6; quarter++) {
      await watch(quarter * 900);
      refuseFragment();
      await pass(100);
      expect(loads()).toHaveLength(1 + quarter);
    }
    expect(reloadButton()).toBeNull();
  });

  it("is renewed as often after server errors that lie far apart", async () => {
    open();
    for (let turn = 1; turn <= 6; turn++) {
      await watch(turn * 900);
      await giveUpOnFragment(turn * 225);
      await pass(100);
      expect(loads()).toHaveLength(1 + turn);
    }
    expect(reloadButton()).toBeNull();
  });

  it("is renewed as often when it is one fragment that fails, but loads in between", async () => {
    open();
    for (let turn = 1; turn <= 6; turn++) {
      await watch(900);
      await giveUpOnFragment(225);
      await pass(100);
      emit("hlsFragBuffered", { frag: { sn: 225 } });
      expect(loads()).toHaveLength(1 + turn);
    }
    expect(reloadButton()).toBeNull();
  });

  it("leaves to hls.js what it asks for again itself", async () => {
    open();
    await watch(20);
    refuseFragment(503);
    await pass(MINUTE);
    expect(loads()).toHaveLength(1);
  });

  it("does not go back to an old place once the viewer has moved to the start", async () => {
    open();
    await watch(500);
    refuseFragment();
    await pass(100);
    buffer();
    video().currentTime = 500;
    act(() => void video().dispatchEvent(new Event("seeking")));
    act(() => video().pause());
    video().currentTime = 0;
    act(() => void video().dispatchEvent(new Event("seeking")));
    await pass(MINUTE);
    refuseFragment();
    await pass(100);
    expect(loads()).toHaveLength(3);
    expect(player().config.startPosition).toBeLessThanOrEqual(0);
  });
});

describe("an address that stays refused", () => {
  /** Every load is refused at once, though what comes before the refused fragment loads well. */
  const exhaust = async (fail = () => (buffer(), refuseFragment())) => {
    for (let turn = 0; turn < 20; turn++) {
      fail();
      await pass(10_000);
    }
  };

  it("is asked for three times more, further apart each time, then says so with a button", async () => {
    open();
    await watch(42);
    const waits: number[] = [];
    for (let turn = 0; turn < 3; turn++) {
      refuseFragment();
      const before = loads().length;
      let waited = 0;
      while (loads().length === before && waited < MINUTE) {
        await pass(100);
        waited += 100;
      }
      waits.push(waited);
    }
    expect(waits[1]).toBeGreaterThan(waits[0]!);
    expect(waits[2]).toBeGreaterThan(waits[1]!);
    expect(reloadButton()).toBeNull();

    await exhaust();
    expect(loads()).toHaveLength(4);
    expect(screen.getByRole("alert").textContent).toContain("The video stopped loading.");
    expect(reloadButton()!.className).toContain("min-h-11");
    expect(paused).toBe(true);
  });

  it("is not asked for without end when its playlist cannot be read either", async () => {
    open();
    await watch(42);
    await exhaust(() => failManifest(500));
    expect(loads()).toHaveLength(4);
    expect(reloadButton()).not.toBeNull();
  });

  it("is not asked for without end when hls.js takes long to give up on a fragment", async () => {
    open();
    await watch(42);
    for (let turn = 0; turn < 10; turn++) {
      await giveUpOnFragment();
      await pass(10_000);
    }
    // The first follows a long good run and starts the count.
    expect(loads()).toHaveLength(4);
    expect(reloadButton()).not.toBeNull();
  });

  it("is not asked for without end when two fragments fail in turn, each slowly", async () => {
    open();
    for (let turn = 0; turn < 10; turn++) {
      await giveUpOnFragment(turn % 2 ? 13 : 3);
      await pass(10_000);
    }
    expect(loads()).toHaveLength(4);
    expect(reloadButton()).not.toBeNull();
  });

  /** Buffers for a while, paused, before it comes to the broken fragment. */
  const reachBrokenFragment = async () => {
    buffer();
    await pass(40_000);
    await giveUpOnFragment(9);
    await pass(10_000);
  };

  it("is not asked for without end when a paused viewer is far from the broken fragment", async () => {
    open();
    for (let turn = 0; turn < 10; turn++) await reachBrokenFragment();
    expect(loads()).toHaveLength(4);
    expect(reloadButton()).not.toBeNull();
  });

  it("gets every retry again after Reload video, for the same fragment too", async () => {
    open();
    for (let turn = 0; turn < 10; turn++) await reachBrokenFragment();
    act(() => void fireEvent.click(reloadButton()!));
    const pressed = loads().length;
    // One retry goes to the playlist; then the source serves well, up to the same fragment.
    failManifest(500);
    await pass(100);
    expect(loads()).toHaveLength(pressed + 1);
    for (let turn = 0; turn < 10; turn++) await reachBrokenFragment();
    expect(loads()).toHaveLength(pressed + 1 + 3);
    expect(reloadButton()).not.toBeNull();
  });

  it("leaves the keyboard on the player when its button goes", async () => {
    open();
    await watch(42);
    await exhaust();
    reloadButton()!.focus();
    act(() => void fireEvent.click(reloadButton()!));
    await pass(100);
    expect(reloadButton()).toBeNull();
    const focused = document.activeElement!;
    expect(focused).toBe(screen.getByRole("group", { name: "Video player" }));
    expect(focused.contains(video())).toBe(true);
  });

  it("starts again where it was, playing, when the button is pressed", async () => {
    open();
    await watch(42);
    await exhaust();
    act(() => void fireEvent.click(reloadButton()!));
    await pass(100);
    expect(loads()).toHaveLength(5);
    expect(player().config.startPosition).toBe(42);
    expect(paused).toBe(false);
    expect(reloadButton()).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("a long pause", () => {
  it("loads a new address before it plays on, from the same frame", async () => {
    open();
    await watch(63);
    act(() => video().pause());
    // The address is good for fifteen minutes; nine is already too old to go on with.
    await pass(9 * MINUTE);
    expect(loads()).toHaveLength(1);
    act(() => void video().play());
    await pass(100);
    expect(loads()).toEqual([SRC, SRC]);
    expect(player().config.startPosition).toBe(63);
    expect(paused).toBe(false);
  });

  it("counts a page left open before its first play, and not a short pause", async () => {
    open();
    await pass(11 * MINUTE);
    act(() => void video().play());
    await pass(100);
    expect(loads()).toHaveLength(2);
    act(() => video().pause());
    await pass(7 * MINUTE);
    act(() => void video().play());
    await pass(100);
    expect(loads()).toHaveLength(2);
  });
});

describe("a browser that plays HLS itself", () => {
  it("is given the address again at the same time when the video fails, and only three times", async () => {
    fake.isSupported = false;
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("maybe");
    const given = vi.spyOn(HTMLMediaElement.prototype, "src", "set").mockImplementation(function (this: HTMLVideoElement) {
      empty(this);
    });
    open();
    expect(given).toHaveBeenCalledTimes(1);
    act(() => void video().dispatchEvent(new Event("loadeddata")));
    await pass(15 * MINUTE);
    act(() => void video().play());
    await pass(MINUTE);
    const before = given.mock.calls.length;
    video().currentTime = 88;
    act(() => void video().dispatchEvent(new Event("error")));
    await pass(100);
    expect(given).toHaveBeenCalledTimes(before + 1);
    act(() => void video().dispatchEvent(new Event("loadedmetadata")));
    expect(video().currentTime).toBe(88);
    expect(paused).toBe(false);

    for (let turn = 0; turn < 10; turn++) {
      act(() => void video().dispatchEvent(new Event("error")));
      await pass(10_000);
    }
    expect(given).toHaveBeenCalledTimes(before + 3);
    expect(reloadButton()).not.toBeNull();
  });
});

describe("leaving the page", () => {
  it("cancels a waiting renewal, destroys the player and leaves no listener on the video", async () => {
    const view = open();
    refuseFragment();
    await pass(100);
    refuseFragment();
    expect(vi.getTimerCount()).toBe(1);
    expect(loads()).toHaveLength(2);
    const element = video();
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(player().destroyed).toBe(true);

    await pass(11 * MINUTE);
    act(() => void element.play());
    await pass(MINUTE);
    expect(loads()).toHaveLength(2);
  });
});

describe("each audience renews through the address it first loaded", () => {
  const perm = { actions: ["view"] };
  const media = { durationFrames: 24_000, fpsNum: 24, fpsDen: 1 };
  const external = {
    id: "v1", deliverableId: "d1", versionNumber: 1, processingStatus: "ready", reviewStatus: "awaiting_review",
    ...media, posterUrl: null, openRequest: null, createdAt: "2026-12-01T00:00:00Z", _perm: perm,
  };
  /** Everything that can end in a request: the player's loads, and any fetch of the page's. */
  const renewEveryWay = async () => {
    const first = loads()[0]!;
    fetched.mockClear();
    await watch(12);
    refuseFragment();
    await pass(100);
    buffer();
    act(() => video().pause());
    await pass(11 * MINUTE);
    act(() => void video().play());
    await pass(100);
    expect(loads()).toHaveLength(3);
    expect(new Set(loads())).toEqual(new Set([first]));
    return [...loads(), ...fetched.mock.calls.map(([input]) => String(input))];
  };

  it("a guest: the share link's, never a staff endpoint", async () => {
    mocks.getShareView.mockResolvedValue({
      workspaceName: "Studio", scope: "video", mode: "review", requiresPasscode: false, requiresGuestEntry: true, guest: null,
      deliverables: [{
        id: "d1", projectId: "p1", name: "Teaser", folderName: null, status: "awaiting_review", deliveredAt: null, versionCount: 1,
        currentVersion: { id: "v1", versionNumber: 1, reviewStatus: "awaiting_review" }, _perm: perm,
      }],
      versions: [external], comments: [], nextCursor: null, canComment: true, canDecide: false, workspaceStatus: "active",
    });
    renderWithTooltips(<GuestFrame token="tok"><GuestReview /></GuestFrame>);
    await pass(100);
    for (const url of await renewEveryWay()) expect(url).toMatch(/\/api\/v1\/share\/tok\/hls\/v1\/master\.m3u8$/);
    expect(mocks.getVideoVersionDetail).not.toHaveBeenCalled();
  });

  it("a client: the one the portal page opened, and no other request", async () => {
    mocks.listVideoComments.mockResolvedValue({ comments: [], nextCursor: null });
    mocks.getVideoVersionDetail.mockResolvedValue({
      deliverable: { id: "d1", projectId: "p1", name: "Teaser" },
      version: external,
      versions: [{ id: "v1", versionNumber: 1 }],
    });
    renderWithTooltips(<PortalVideoReviewPage />);
    await pass(100);
    mocks.getVideoVersionDetail.mockClear();
    const urls = await renewEveryWay();
    expect(urls).toHaveLength(3);
    for (const url of urls) expect(url).toMatch(/\/api\/v1\/workspace\/videos\/versions\/v1\/hls\/master\.m3u8$/);
    expect(mocks.getVideoVersionDetail).not.toHaveBeenCalled();
    expect(mocks.getCurrentWorkspace).not.toHaveBeenCalled();
  });

  it("staff: the version's", async () => {
    mocks.getCurrentWorkspace.mockResolvedValue({
      workspace: { id: "w1", name: "Studio", status: "active" },
      actor: { userId: "u1", role: "project_manager", name: "Maya", email: "m@x.test" },
    });
    mocks.listVideoComments.mockResolvedValue({ comments: [], nextCursor: null });
    mocks.getVideoVersionDetail.mockResolvedValue({
      asset: { id: "d1", projectId: "p1", title: "Teaser", _perm: { ...perm, rowVersion: 1 } },
      version: {
        ...media, id: "v1", assetId: "d1", versionNumber: 1, transcodeStatus: "ready", transcodeError: null, reviewStatus: "in_review",
        isClientVisible: false, createdAt: "2026-12-01T00:00:00Z", uploadedBy: { name: "Priya", role: "editor" },
        _perm: { ...perm, rowVersion: 1 },
      },
      versions: [], posterUrl: null, annotations: [], openRequest: null, decisions: [],
    });
    renderWithTooltips(
      <NuqsTestingAdapter hasMemory>
        <VersionPage projectId="p1" versionId="v1" />
      </NuqsTestingAdapter>,
    );
    await pass(100);
    for (const url of await renewEveryWay()) expect(url).toMatch(/\/api\/v1\/workspace\/videos\/versions\/v1\/hls\/master\.m3u8$/);
  });
});
