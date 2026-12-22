/** The previews ffmpeg really makes (FOLDERS-V2-AND-HIERARCHY-PLAN §7.4). */
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MediaRejectedError } from "./media-policy.js";
import { renderPreview } from "./preview.js";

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
  return { out, result: await renderPreview(path.join(work, "input"), out) };
}
async function streams(file: string) {
  const { stdout } = await exec("ffprobe", ["-v", "quiet", "-print_format", "json", "-show_streams", file]);
  return (JSON.parse(stdout) as { streams: { codec_name: string; width?: number; height?: number; pix_fmt?: string }[] }).streams;
}

describe("renderPreview", () => {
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
