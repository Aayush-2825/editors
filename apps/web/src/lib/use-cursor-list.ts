/** Cursor-paged lists: a list the person pages through, or all of it for a picker. */
import * as React from "react";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { MAX_PAGE_SIZE } from "@repo/shared";
import { api } from "@/lib/api-client";

interface Page {
  nextCursor: string | null;
}

/** Most rows a picker takes on; past it the person is told the list is cut. */
export const PICKER_CAP = 500;

export interface FetchedList<P, T> {
  items: T[];
  /** True when rows are left out: whoever shows `items` must say so. */
  truncated: boolean;
  /** For what comes with the list, such as `_perm`. */
  first: P;
}

/** A row that moved to another page while we were reading is kept once. */
function unique<T extends { id: string }>(rows: T[]): T[] {
  return [...new Map(rows.map((row) => [row.id, row])).values()];
}

export async function fetchAll<P extends Page, T extends { id: string }>(
  fetchPage: (page: { cursor?: string; limit: number }) => Promise<P>,
  itemsOf: (page: P) => T[],
): Promise<FetchedList<P, T>> {
  const first = await fetchPage({ limit: MAX_PAGE_SIZE });
  const items = [...itemsOf(first)];
  let cursor = first.nextCursor;
  while (cursor && items.length < PICKER_CAP) {
    const next = await fetchPage({ cursor, limit: MAX_PAGE_SIZE });
    items.push(...itemsOf(next));
    cursor = next.nextCursor;
  }
  return { items: unique(items), truncated: Boolean(cursor), first };
}

/** The projects for a picker. Show `PROJECTS_CUT` when the result is truncated. */
export const fetchAllProjects = (slug?: string | null) =>
  fetchAll(
    (page) => api.listProjects(slug, page),
    (page) => page.projects,
  );

export const PROJECTS_CUT = `Only the ${PICKER_CAP} most recently updated projects are listed.`;

export function useCursorList<P extends Page, T extends { id: string }>({
  queryKey,
  fetchPage,
  itemsOf,
}: {
  queryKey: readonly unknown[];
  /** Pass `signal` to the request, so a list left behind stops asking. */
  fetchPage: (cursor: string | undefined, signal: AbortSignal) => Promise<P>;
  itemsOf: (page: P) => T[];
}) {
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) => fetchPage(pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // Another filter keeps what came with the last one (counts, actions) on screen.
    placeholderData: keepPreviousData,
    // These lists change under other people's hands; a remount asks again.
    staleTime: 0,
  });
  const pages = query.data?.pages;
  const items = React.useMemo(() => unique(pages?.flatMap(itemsOf) ?? []), [pages, itemsOf]);
  const { refetch, fetchNextPage } = query;
  return {
    items,
    first: pages?.[0],
    /** No rows for this filter yet. */
    loading: query.isPending || query.isPlaceholderData,
    error: query.error,
    hasMore: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    loadMore: React.useCallback(() => void fetchNextPage(), [fetchNextPage]),
    /** Reads every page shown again. */
    reload: React.useCallback(async () => {
      await refetch();
    }, [refetch]),
  };
}
