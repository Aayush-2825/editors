import { parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { INTERNAL_TENANT_ROLES } from "@repo/shared";
import { TEAM_ALERTS, TEAM_SORTS, type TeamFilters, type TeamSort } from "@/lib/team-wire";

const URL_STATE = {
  role: parseAsStringLiteral(INTERNAL_TENANT_ROLES),
  project: parseAsString,
  client: parseAsString,
  alert: parseAsStringLiteral(TEAM_ALERTS),
  sort: parseAsStringLiteral(TEAM_SORTS).withDefault("name"),
  dir: parseAsStringLiteral(["asc", "desc"]),
  /** Whose work is open beside the table. */
  person: parseAsString,
};

export const NO_FILTERS = { role: null, project: null, client: null, alert: null } as const;

/** Words start at A; numbers and times at the most. */
export const isWords = (sort: TeamSort) => sort === "name" || sort === "role";

/** What the workload tab shows, all of it in the address, and the same as the server and the CSV are asked it. */
export function useWorkloadUrl() {
  const [url, setUrl] = useQueryStates(URL_STATE);
  const { role, project, client, alert, sort } = url;
  const direction = url.dir ?? (isWords(sort) ? "asc" : "desc");
  const filters: TeamFilters = {
    ...(role ? { role } : {}),
    ...(project ? { projectId: project } : {}),
    ...(client ? { clientId: client } : {}),
    ...(alert ? { alert } : {}),
    sort,
    direction,
  };
  return { url, setUrl, filters, direction, isFiltered: Boolean(role || project || client || alert) };
}
