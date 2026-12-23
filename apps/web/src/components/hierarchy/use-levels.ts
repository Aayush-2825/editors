"use client";

import { useQueries } from "@tanstack/react-query";
import { MAX_PAGE_SIZE } from "@repo/shared";
import { api, type HierarchyNodesResponse, type HierarchyPlace } from "@/lib/api-client";
import { HIERARCHY_KEY, keyOfPlace } from "@/lib/hierarchy";

/** One level of the tree for each place that is open, read when it opens. By `keyOfPlace`. */
export function useLevels(places: readonly HierarchyPlace[]): ReadonlyMap<string, HierarchyNodesResponse> {
  return useQueries({
    queries: places.map((place) => ({
      queryKey: [...HIERARCHY_KEY, "level", keyOfPlace(place)],
      queryFn: ({ signal }: { signal: AbortSignal }) => api.listHierarchyNodes({ ...place, limit: MAX_PAGE_SIZE }, signal),
    })),
    combine: (results) =>
      new Map(results.flatMap((result, index) => (result.data ? [[keyOfPlace(places[index]!), result.data] as const] : []))),
  });
}

/** `client:acme` or `container:spring`, as a place again. */
export function placeOfKey(key: string): HierarchyPlace {
  const id = key.slice(key.indexOf(":") + 1);
  return key.startsWith("client:") ? { clientId: id } : { parentId: id };
}
