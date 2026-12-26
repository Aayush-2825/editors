/** The previews ffmpeg really makes (FOLDERS-V2-AND-HIERARCHY-PLAN §7.4). */
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MediaRejectedError } from "./media-policy.js";
import { renderPreview } from "./preview.js";

const { runs } = vi.hoisted(() => ({ runs: [] as { cmd: string; args: readonly string[] }[] }));
vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  const { promisify: promised } = await import("node:util");
  const real = promised(actual.execFile);
  const spy = (...call: Parameters<typeof actual.execFile>) => actual.execFile(...call);
  // `promisify` uses this and not the function itself.
  Object.defineProperty(spy, promised.custom, {
    value: (cmd: string, args: string[], options: object) => {
      runs.push({ cmd, args });
      return real(cmd, args, options);
    },
  });
  return { ...actual, execFile: spy };
});

const exec = promisify(execFile);
let dir: string;
beforeAll(async () => void (dir = await mkdtemp(path.join(os.tmpdir(), "preview-"))));
afterAll(() => rm(dir, { recursive: true, force: true }));

/** Renders a file made by ffmpeg, under a name without extension as the worker keeps it. */
async function preview(name: string, make: string[] | string) {
  const work = path.join(dir, name.replace(".", "-"));
  const out = path.join(work, "out");
  await mkdir(out, { recursive: true });
  const source = path.join(work, name);
  if (typeof make === "string") await writeFile(source, make);
  else await exec("ffmpeg", ["-y", "-f", "lavfi", "-i", ...make, source]);
  await copyFile(source, path.join(work, "input"));
  runs.length = 0;
  return { out, result: await renderPreview(path.join(work, "input"), out) };
}
async function streams(file: string) {
  const { stdout } = await exec("ffprobe", ["-v", "quiet", "-print_format", "json", "-show_streams", file]);
  return (JSON.parse(stdout) as { streams: { codec_name: string; width?: number; height?: number; pix_fmt?: string }[] }).streams;
}

beforeEach(() => void (runs.length = 0));
const commands = () => runs.map((run) => run.cmd);
const packets = async (file: string) => {
  const { stdout } = await exec("ffprobe", ["-v", "quiet", "-print_format", "json", "-select_streams", "v:0", "-show_entries", "packet=size,flags", file]);
  return (JSON.parse(stdout) as { packets: { size: string; flags: string }[] }).packets;
};

describe("a clip a browser plays as it is", () => {
  it.each([
    ["phone.mp4", ["-c:a", "aac"]],
    ["quicktime.mov", ["-c:a", "aac"]],
    ["silent.mp4", ["-an"]],
  ])("%s: is copied, picture and sound, with the index first", async (name, audio) => {
    const make = ["testsrc=duration=2:size=1280x720:rate=25", "-f", "lavfi", "-i", "sine=duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", ...audio];
    const { out, result } = await preview(name, make);
    expect(commands()).toEqual(["ffprobe", "ffmpeg", "ffmpeg"]);
    const { args } = runs.at(-1)!;
    expect(args.join(" ")).toContain("-c copy");
    expect(args).not.toContain("libx264");
    expect(result).toMatchObject({ proxy: "proxy.mp4", width: 1280, height: 720 });
    const proxy = path.join(out, "proxy.mp4");
    expect((await packets(proxy)).map((p) => p.size)).toEqual((await packets(path.join(out, "..", name))).map((p) => p.size));
    const bytes = await readFile(proxy);
    expect(bytes.indexOf("moov")).toBeLessThan(bytes.indexOf("mdat"));
  }, 30_000);

  it("keeps its picture when only the sound has to change", async () => {
    const { out } = await preview("pcm.mov", ["testsrc=duration=2:size=640x360:rate=25", "-f", "lavfi", "-i", "sine=duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le"]);
    expect(runs.at(-1)!.args).not.toContain("libx264");
    expect((await streams(path.join(out, "proxy.mp4"))).map((s) => s.codec_name)).toEqual(["h264", "aac"]);
  }, 30_000);
});

describe("a clip that has to be encoded", () => {
  const h264 = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"];
  it.each([
    ["taller than 720 lines", "tall.mp4", ["testsrc=duration=1:size=1920x1080:rate=25", ...h264]],
    ["10-bit", "ten.mp4", ["testsrc=duration=1:size=640x360:rate=25", "-c:v", "libx264", "-pix_fmt", "yuv420p10le"]],
    ["4:4:4", "chroma.mp4", ["testsrc=duration=1:size=640x360:rate=25", "-c:v", "libx264", "-pix_fmt", "yuv444p"]],
    ["another codec", "hevc.mp4", ["testsrc=duration=1:size=640x360:rate=25", "-c:v", "libx265", "-pix_fmt", "yuv420p"]],
    ["another container", "clip.mkv", ["testsrc=duration=1:size=640x360:rate=25", ...h264]],
    ["above 60 fps", "fast.mp4", ["testsrc=duration=1:size=640x360:rate=120", ...h264]],
    ["far above the proxy's own bit rate", "heavy.mp4", ["nullsrc=duration=1:size=640x360:rate=25,geq=random(1)*255:128:128", ...h264, "-crf", "1"]],
  ])("%s", async (_why, name, make) => {
    const { out } = await preview(name, make);
    expect(runs.at(-1)!.args).toContain("libx264");
    expect((await streams(path.join(out, "proxy.mp4")))[0]).toMatchObject({ codec_name: "h264", pix_fmt: "yuv420p" });
  }, 60_000);

  it("has a keyframe every two seconds, so that a seek is quick", async () => {
    const { out } = await preview("seek.mkv", ["testsrc=duration=5:size=320x180:rate=30000/1001", ...h264]);
    const keys = (await packets(path.join(out, "proxy.mp4"))).flatMap((p, i) => (p.flags.startsWith("K") ? [i] : []));
    expect(keys).toEqual([0, 60, 120]);
  }, 30_000);
});

describe("renderPreview", () => {
  it("asks ffprobe once", async () => {
    await preview("once.mkv", ["testsrc=duration=1:size=320x180:rate=25", "-c:v", "libx264"]);
    expect(commands().filter((cmd) => cmd === "ffprobe")).toHaveLength(1);
    await preview("once.png", ["testsrc=size=320x180", "-frames:v", "1"]);
    expect(commands()).toEqual(["ffprobe", "ffmpeg"]);
  }, 30_000);

  it("a 10-bit camera original: a small poster, and a 720p H.264 that starts before it is all there", async () => {
    const { out, result } = await preview("camera.mov", ["testsrc=duration=2:size=1920x1080:rate=25", "-c:v", "prores_ks", "-pix_fmt", "yuv422p10le"]);
    expect(result).toMatchObject({ poster: "poster.jpg", proxy: "proxy.mp4", width: 1920, height: 1080 });
    expect(result.durationMs).toBeGreaterThan(1800);
    const [poster] = await streams(path.join(out, "poster.jpg"));
    expect(poster).toMatchObject({ codec_name: "mjpeg", width: 640, height: 360 });
    const [video] = await streams(path.join(out, "proxy.mp4"));
    expect(video).toMatchObject({ codec_name: "h264", width: 1280, height: 720, pix_fmt: "yuv420p" });
    const bytes = await readFile(path.join(out, "proxy.mp4"));
    expect(bytes.indexOf("moov")).toBeGreaterThan(0);
    expect(bytes.indexOf("moov")).toBeLessThan(bytes.indexOf("mdat"));
  }, 60_000);

  it.each([
    ["wide.png", "1600x900", { width: 640, height: 360 }],
    ["tall.jpg", "900x1600", { width: 360, height: 640 }],
    ["small.webp", "120x80", { width: 120, height: 80 }],
  ])("a picture, %s: one image within 640 pixels, never enlarged", async (name, size, shown) => {
    const { out, result } = await preview(name, [`testsrc=size=${size}`, "-frames:v", "1"]);
    const [width, height] = size.split("x").map(Number);
    expect(result).toEqual({ poster: "poster.jpg", proxy: null, width, height, durationMs: null });
    expect((await streams(path.join(out, "poster.jpg")))[0]).toMatchObject({ codec_name: "mjpeg", ...shown });
  }, 30_000);

  it.each([
    ["a document", "notes.mov", "%PDF-1.7 not a video"],
    ["a playlist that points elsewhere", "list.mov", "#EXTM3U\n#EXTINF:1,\nhttp://127.0.0.1:9/secret.ts\n"],
  ])("%s is refused", async (_name, file, content) => {
    await expect(preview(file, content)).rejects.toBeInstanceOf(MediaRejectedError);
  });
});
