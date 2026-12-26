import { cssVar } from "@/lib/design-tokens";

/** 2 seconds of a bar that moves, 64 by 36, H.264. Made with ffmpeg; it shows nobody's work. */
const CLIP =
  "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";

/** The address of a clip that is only in the memory of this page. */
export function makeClip(): string {
  const bytes = Uint8Array.from(atob(CLIP), (letter) => letter.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type: "video/mp4" }));
}

const TONES = ["--viz-1", "--viz-2", "--viz-3", "--viz-4", "--viz-5", "--fg-disabled"] as const;

/** One JPEG of 640 by 360, no two alike, with enough in it to weigh what a real one does. */
async function drawPoster(canvas: HTMLCanvasElement, index: number, tones: readonly string[]): Promise<string> {
  const paint = canvas.getContext("2d");
  if (!paint) throw new Error("No canvas to draw on");
  const { width, height } = canvas;
  for (let y = 0; y < height; y += 20) {
    for (let x = 0; x < width; x += 20) {
      paint.fillStyle = tones[(x * 7 + y * 13 + index * 31 + ((x * y) >> 5)) % tones.length]!;
      paint.fillRect(x, y, 20, 20);
    }
  }
  paint.fillStyle = cssVar("--fg-strong");
  paint.font = "600 120px sans-serif";
  paint.fillText(String(index + 1), 40, 220);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!blob) throw new Error("No picture was made");
  return URL.createObjectURL(blob);
}

/** As many posters as asked for, each its own picture, so that each is decoded by itself. */
export async function makePosters(count: number): Promise<string[]> {
  const canvas = Object.assign(document.createElement("canvas"), { width: 640, height: 360 });
  const tones = TONES.map((name) => cssVar(name));
  const urls: string[] = [];
  for (let i = 0; i < count; i++) urls.push(await drawPoster(canvas, i, tones));
  return urls;
}
