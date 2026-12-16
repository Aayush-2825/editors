import { describe, expect, it } from "vitest";
import { assertAllowedMedia, assertJobKeys, decideFrameRate, MediaRejectedError } from "./media-policy.js";

describe("decideFrameRate", () => {
  it("keeps a constant source rate unchanged", () => {
    expect(decideFrameRate({ rFrameRate: "30000/1001", avgFrameRate: "30000/1001" })).toEqual({
      source: { num: 30000, den: 1001 },
      proxy: { num: 30000, den: 1001 },
      vfr: false,
    });
  });

  it("treats a difference of 1% or less as constant", () => {
    expect(decideFrameRate({ rFrameRate: "30/1", avgFrameRate: "30/1" }).vfr).toBe(false);
    expect(decideFrameRate({ rFrameRate: "2500/100", avgFrameRate: "2490/100" }).vfr).toBe(false);
  });

  it("detects VFR and snaps the average to a standard rate, ignoring a bogus r_frame_rate", () => {
    const decision = decideFrameRate({ rFrameRate: "90000/1", avgFrameRate: "2997/100" });
    expect(decision).toEqual({ source: { num: 30000, den: 1001 }, proxy: { num: 30000, den: 1001 }, vfr: true });
    expect(decideFrameRate({ rFrameRate: "600/1", avgFrameRate: "24/1" }).source).toEqual({ num: 24, den: 1 });
  });

  it("clamps the proxy to 60 fps by halving and keeps the source timing", () => {
    expect(decideFrameRate({ rFrameRate: "120/1", avgFrameRate: "120/1" })).toEqual({
      source: { num: 120, den: 1 },
      proxy: { num: 60, den: 1 },
      vfr: false,
    });
    const ntsc = decideFrameRate({ rFrameRate: "120000/1001", avgFrameRate: "120000/1001" });
    expect(ntsc.proxy).toEqual({ num: 60000, den: 1001 });
    const vfr = decideFrameRate({ rFrameRate: "1000/1", avgFrameRate: "118/1" });
    expect(vfr.vfr).toBe(true);
    expect(vfr.proxy.num / vfr.proxy.den).toBeLessThanOrEqual(60);
  });

  it("accepts exactly 60 fps without halving", () => {
    expect(decideFrameRate({ rFrameRate: "60/1", avgFrameRate: "60/1" }).proxy).toEqual({ num: 60, den: 1 });
  });

  it("rejects a source with no usable rate, and a VFR average below 1 fps", () => {
    expect(() => decideFrameRate({ rFrameRate: "0/0", avgFrameRate: "0/0" })).toThrow(MediaRejectedError);
    expect(() => decideFrameRate({})).toThrow("no usable frame rate");
    expect(() => decideFrameRate({ rFrameRate: "600/1", avgFrameRate: "1/2" })).toThrow(MediaRejectedError);
  });
});

describe("decideFrameRate bounds", () => {
  it("rejects a constant source below 1 fps, like a variable one", () => {
    expect(() => decideFrameRate({ rFrameRate: "1/2", avgFrameRate: "1/2" })).toThrow(MediaRejectedError);
    expect(() => decideFrameRate({ rFrameRate: "1/2" })).toThrow(MediaRejectedError);
    expect(decideFrameRate({ rFrameRate: "1/1", avgFrameRate: "1/1" }).source).toEqual({ num: 1, den: 1 });
  });

  it("rejects a source above 1000 fps, but a bogus r_frame_rate on a VFR source is replaced by the average", () => {
    expect(() => decideFrameRate({ rFrameRate: "1001/1", avgFrameRate: "1001/1" })).toThrow(MediaRejectedError);
    expect(() => decideFrameRate({ rFrameRate: "90000/1" })).toThrow(MediaRejectedError);
    expect(decideFrameRate({ rFrameRate: "1000/1", avgFrameRate: "1000/1" }).proxy).toEqual({ num: 125, den: 4 });
    expect(decideFrameRate({ rFrameRate: "90000/1", avgFrameRate: "30/1" }).source).toEqual({ num: 30, den: 1 });
  });

  it("rejects a numerator or denominator above 2147483647", () => {
    expect(() => decideFrameRate({ rFrameRate: "2147483648/2147483647" })).toThrow(MediaRejectedError);
    expect(() => decideFrameRate({ rFrameRate: "30/2147483648" })).toThrow(MediaRejectedError);
    expect(() => decideFrameRate({ rFrameRate: "4294967296/4294967296" })).toThrow(MediaRejectedError);
    expect(decideFrameRate({ rFrameRate: "2147483647/2147483647" }).source).toEqual({ num: 2147483647, den: 2147483647 });
  });

  it("reduces by the GCD when halving, so no needless 2x denominator survives", () => {
    expect(decideFrameRate({ rFrameRate: "240/1" }).proxy).toEqual({ num: 60, den: 1 });
    expect(decideFrameRate({ rFrameRate: "240000/1001" }).proxy).toEqual({ num: 60000, den: 1001 });
    expect(decideFrameRate({ rFrameRate: "300/1" }).proxy).toEqual({ num: 75, den: 2 });
  });
});

describe("assertAllowedMedia", () => {
  const ok = { formatName: "mov,mp4,m4a,3gp,3g2,mj2", videoCodec: "h264", audioCodec: "aac" };

  it.each([
    ["mov,mp4,m4a,3gp,3g2,mj2", "mov"],
    ["matroska,webm", "matroska"],
    ["avi", "avi"],
    ["mpegts", "mpegts"],
    ["mxf", "mxf"],
  ])("allows container %s", (formatName, demuxer) => {
    expect(assertAllowedMedia({ ...ok, formatName })).toBe(demuxer);
  });

  it.each(["hls", "concat", "flv", "gif", "image2", "rtsp", "", undefined])("rejects container %s", (formatName) => {
    expect(() => assertAllowedMedia({ ...ok, formatName })).toThrow(MediaRejectedError);
  });

  it.each(["h264", "hevc", "prores", "dnxhd", "vp9", "av1"])("allows video codec %s", (videoCodec) => {
    expect(() => assertAllowedMedia({ ...ok, videoCodec })).not.toThrow();
  });

  it.each(["mpeg4", "vp8", "wmv3", "mjpeg", "png", undefined])("rejects video codec %s", (videoCodec) => {
    expect(() => assertAllowedMedia({ ...ok, videoCodec })).toThrow(MediaRejectedError);
  });

  it.each(["aac", "mp3", "opus", "pcm_s16le", "pcm_s24le", undefined])("allows audio %s", (audioCodec) => {
    expect(() => assertAllowedMedia({ ...ok, audioCodec })).not.toThrow();
  });

  it.each(["ac3", "wmav2", "flac"])("rejects audio %s", (audioCodec) => {
    expect(() => assertAllowedMedia({ ...ok, audioCodec })).toThrow(MediaRejectedError);
  });
});

describe("assertJobKeys", () => {
  const job = {
    workspaceId: "ws-1",
    versionId: "ver-1",
    originalObjectKey: "workspaces/ws-1/uploads/s/original",
    previewPrefix: "workspaces/ws-1/derived/ver-1/p1",
  };

  it("accepts this version's derived folder", () => {
    expect(() => assertJobKeys(job)).not.toThrow();
  });

  it.each([
    ["another workspace", { previewPrefix: "workspaces/ws-2/derived/ver-1/p1" }],
    ["another version", { previewPrefix: "workspaces/ws-1/derived/ver-2/p1" }],
    ["the legacy previews layout", { previewPrefix: "workspaces/ws-1/previews/a/v1" }],
    ["an encoded dot", { previewPrefix: "workspaces/ws-1/derived/ver-1/%2e%2e/p1" }],
    ["an encoded slash", { previewPrefix: "workspaces/ws-1/derived/ver-1/p1%2Fx" }],
    ["an encoded backslash (upper case)", { previewPrefix: "workspaces/ws-1/derived/ver-1/p1%5Cx" }],
    ["an empty segment", { previewPrefix: "workspaces/ws-1/derived/ver-1//p1" }],
    ["a query", { previewPrefix: "workspaces/ws-1/derived/ver-1/p1?x=1" }],
    ["a fragment", { previewPrefix: "workspaces/ws-1/derived/ver-1/p1#x" }],
    ["an original with an encoded dot", { originalObjectKey: "workspaces/ws-1/uploads/%2E%2E/original" }],
    ["an original with an empty segment", { originalObjectKey: "workspaces/ws-1//uploads/original" }],
    ["traversal", { previewPrefix: "workspaces/ws-1/derived/ver-1/../../ws-2/derived/x/p1" }],
    ["a bare version folder", { previewPrefix: "workspaces/ws-1/derived/ver-1/" }],
    ["an original in another workspace", { originalObjectKey: "workspaces/ws-2/uploads/s/original" }],
  ])("rejects %s", (_name, patch) => {
    expect(() => assertJobKeys({ ...job, ...patch })).toThrow(MediaRejectedError);
  });
});
