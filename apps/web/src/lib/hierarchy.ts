/** Tree A in the web app: addresses, query keys and words (FOLDERS-V2-AND-HIERARCHY-PLAN §13). */
import { CONTAINER_LIMITS, type HierarchyCrumb, type ProjectStatus } from "@repo/shared";
import type { StatusName } from "@/components/ui/status";
import type { HierarchyContainerRow, HierarchyPlace, HierarchyProjectRow } from "@/lib/api-client";

/** Everything under it is read again after a change to the tree. */
export const HIERARCHY_KEY = ["hierarchy"] as const;

export const keyOfPlace = (place: HierarchyPlace) =>
  place.parentId === undefined ? `client:${place.clientId}` : `container:${place.parentId}`;

export const crumbHref = ({ nodeType, id }: Pick<HierarchyCrumb, "nodeType" | "id">): string => {
  const name = encodeURIComponent(id);
  if (nodeType === "client") return `/projects/clients/${name}`;
  return nodeType === "container" ? `/projects/folders/${name}` : `/projects/${name}`;
};

export const PROJECT_STATUS: Record<ProjectStatus, { label: string; status: StatusName }> = {
  active: { label: "Active", status: "progress" },
  on_hold: { label: "On hold", status: "attention" },
  completed: { label: "Completed", status: "success" },
  archived: { label: "Archived", status: "neutral" },
};

type Path = readonly HierarchyCrumb[];

/** Whether `depth` levels of folders leave room for it. What it holds deeper only the server knows. */
export const fitsAt = (node: HierarchyContainerRow | HierarchyProjectRow, depth: number) =>
  depth + (node.nodeType === "production" ? 0 : node.counts.containers > 0 ? 2 : 1) <= CONTAINER_LIMITS.depth;

/** A place takes what is not there already, not itself or above it, and of the same client. */
export const canMoveTo = (node: HierarchyContainerRow | HierarchyProjectRow, from: Path, to: Path) =>
  from[0]?.id === to[0]?.id &&
  from.at(-1)?.id !== to.at(-1)?.id &&
  !to.some((step) => step.id === node.id) &&
  fitsAt(node, to.length - 1);

/** `1 video`, `2 videos`. */
export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** What is in a folder, in words; nothing for an empty one but that. */
export const insideOf = (counts: { containers: number; projects: number }) =>
  [
    counts.containers > 0 ? plural(counts.containers, "folder") : null,
    counts.projects > 0 ? plural(counts.projects, "project") : null,
  ]
    .filter(Boolean)
    .join(", ") || "Empty";

/** The day of a date field as the end of it in UTC, which is how a deadline is stored. */
export const endOfDay = (day: string): string | null => (day ? new Date(`${day}T23:59:59Z`).toISOString() : null);

/** Today as a date field writes it, in the zone a deadline is stored in. */
export const today = () => new Date().toISOString().slice(0, 10);

/** A due date is stored at the end of its day in UTC, so it is read in UTC too. */
export function dueText(dueAt: string | null): string | null {
  if (dueAt === null) return null;
  const date = new Date(dueAt);
  if (Number.isNaN(date.getTime())) return null;
  const year = date.getUTCFullYear() === new Date().getUTCFullYear() ? undefined : ("numeric" as const);
  return `Due ${date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year, timeZone: "UTC" })}`;
}

/** A task on `/tasks`, among those of its project. */
export const taskHref = (projectId: string, taskId: string) =>
  `/tasks?project=${encodeURIComponent(projectId)}&task=${encodeURIComponent(taskId)}`;
