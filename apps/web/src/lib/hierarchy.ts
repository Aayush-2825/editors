/** Tree A in the web app: addresses, query keys and words (FOLDERS-V2-AND-HIERARCHY-PLAN §13). */
import type { HierarchyCrumb, ProjectStatus } from "@repo/shared";
import type { StatusName } from "@/components/ui/status";
import type { HierarchyPlace } from "@/lib/api-client";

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

/** A due date is stored at the end of its day in UTC, so it is read in UTC too. */
export function dueText(dueAt: string | null): string | null {
  if (dueAt === null) return null;
  const date = new Date(dueAt);
  if (Number.isNaN(date.getTime())) return null;
  const year = date.getUTCFullYear() === new Date().getUTCFullYear() ? undefined : ("numeric" as const);
  return `Due ${date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year, timeZone: "UTC" })}`;
}
