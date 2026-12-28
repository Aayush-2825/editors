/** One picture onto a board: ask for a place, put the bytes there, say that they are there. */
import { CopyError } from "./reason-copy";
import { boardApi } from "./storyboard-api";
import { imageProblem } from "./storyboard-frames";

export async function uploadFrameImage(storyboardId: string, file: File): Promise<string> {
  if (imageProblem(file)) throw new CopyError("Use a PNG, JPEG or WebP image up to 25 MB.");
  const { image, uploadUrl } = await boardApi.startImage(storyboardId, { contentType: file.type, size: file.size });
  const put = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": file.type }, body: file });
  if (!put.ok) throw new CopyError("The picture could not be uploaded. Try again.");
  await boardApi.completeImage(storyboardId, image.id);
  return image.id;
}
