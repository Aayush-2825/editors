/**
 * The durable request for the preview of a project file, written in the
 * transaction that makes the file (FOLDERS-V2-AND-HIERARCHY-PLAN §7.4). A file
 * that has no preview says so at once and asks nobody.
 */
import { projectFileMedia, type ScopedRepository } from "@repo/db";
import { mayHavePreview } from "@repo/shared";
import { SYSTEM_SOURCE } from "./audit.js";
import { appendEvent, eventActorOf } from "./events.js";

export async function requestPreviewIn(tx: ScopedRepository, file: { id: string; eventSeq: number; name: string }): Promise<void> {
  const wanted = mayHavePreview(file.name);
  await tx.insert(projectFileMedia).values({
    projectFileId: file.id,
    workspaceId: tx.workspaceId,
    status: wanted ? "pending" : "unsupported",
  });
  if (!wanted) return;
  await appendEvent(tx, {
    type: "project_file.preview_requested",
    aggregate: { id: file.id, seq: file.eventSeq },
    actor: eventActorOf(SYSTEM_SOURCE("preview_requested")),
    payload: { workspaceId: tx.workspaceId, projectFileId: file.id },
  });
}
