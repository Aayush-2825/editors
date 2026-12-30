"use client";

import { useToast } from "@/components/ui";
import { useUploadQueue } from "@/components/uploads/uploads-provider";
import type { Perm } from "@/lib/api-client";
import { planDrop, type Dropped } from "@/lib/folder-drop";
import { locked, offers } from "@/lib/perm";
import { disabledCopy } from "@/lib/reason-copy";

/** The name of a video that is named after its file. */
export const nameOfFile = (file: File) => file.name.replace(/\.[^.]+$/, "").slice(0, 200) || file.name;

/** Each file is a video of its own, in the group given. What may not be uploaded is said, and nothing starts. */
export function useVideoUpload(projectId: string, perm: Perm, group: string | null) {
  const { push } = useToast();
  const uploads = useUploadQueue();
  /** `name` is for a single file that the person named. */
  return (dropped: Dropped, name?: string, into: string | null = group) => {
    const refusal = !offers(perm, "upload")
      ? "You cannot upload videos to this project."
      : locked(perm, "upload")
        ? disabledCopy("upload", "read_only")
        : null;
    // The folders say nothing here, but the limits of one drop are the same.
    const plan = refusal ? { refused: refusal } : planDrop({ folders: [], files: dropped.files.map(({ file }) => ({ path: [], file })) }, 0);
    if ("refused" in plan) return push({ message: plan.refused, tone: "urgent" });
    uploads?.add(
      plan.files.map(({ file }) => ({
        file,
        place: into ? `Edited, ${into}` : "Edited",
        target: () => ({
          intent: "new_deliverable" as const,
          projectId,
          newDeliverableName: name ?? nameOfFile(file),
          folderName: into,
        }),
      })),
    );
  };
}
