import { deliverables, inArray, projects, tasks, type ScopedRepository } from "@repo/db";
import { ApiHttpError } from "./errors.js";

const REFERENCES = {
  project: { table: projects, code: "PROJECT_NOT_FOUND", message: "Project not found." },
  task: { table: tasks, code: "TASK_NOT_FOUND", message: "Task not found." },
  asset: { table: deliverables, code: "ASSET_NOT_FOUND", message: "Video asset not found." },
} as const;

/** 404 for an id in a request body that does not exist in this workspace. */
export async function assertInWorkspace(
  repo: ScopedRepository,
  kind: keyof typeof REFERENCES,
  ids: string | readonly string[] | null | undefined,
): Promise<void> {
  const wanted = [...new Set(typeof ids === "string" ? [ids] : (ids ?? []))];
  if (wanted.length === 0) return;

  const { table, code, message } = REFERENCES[kind];
  const found = await repo.select({ id: table.id }).from(table).where(inArray(table.id, wanted));
  if (found.length !== wanted.length) {
    throw new ApiHttpError(404, code, message);
  }
}
