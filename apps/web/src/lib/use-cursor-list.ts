/** Cursor-paged lists: a list the person pages through, or all of it for a picker. */
import * as React from "react";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { COMMENT_PAGE_SIZE, MAX_PAGE_SIZE } from "@repo/shared";
import { api } from "@/lib/api-client";
import { onReturn } from "@/lib/refetch-on-return";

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
  /** Rows after which no further page is asked for. */
  cap = PICKER_CAP,
): Promise<FetchedList<P, T>> {
  const first = await fetchPage({ limit: MAX_PAGE_SIZE });
  const items = [...itemsOf(first)];
  let cursor = first.nextCursor;
  while (cursor && items.length < cap) {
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

export const fetchAllMembers = () =>
  fetchAll(
    (page) => api.listMembers(undefined, page),
    (page) => page.members,
  );

export const MEMBERS_CUT = `Only the first ${PICKER_CAP} members are listed.`;

export const fetchAllClients = () =>
  fetchAll(
    (page) => api.listClients(undefined, page),
    (page) => page.clients,
  );

export const CLIENTS_CUT = `Only the ${PICKER_CAP} newest clients are listed.`;

/**
 * Every comment of a version, however many: the player places each on the
 * timeline. In timeline order, general notes last.
 */
export async function fetchAllComments<T extends { id: string; frame?: number | null; frameNumber?: number | null }>(
  versionId: string,
  signal?: AbortSignal,
): Promise<T[]> {
  const { items } = await fetchAll(
    ({ cursor }) => api.listVideoComments<T>(versionId, { cursor, limit: COMMENT_PAGE_SIZE }, signal),
    (page) => page.comments,
    Number.POSITIVE_INFINITY,
  );
  const at = (row: T) => row.frameNumber ?? row.frame ?? Number.MAX_SAFE_INTEGER;
  return items.sort((a, b) => at(a) - at(b));
}

export function useCursorList<P extends Page, T extends { id: string }>({
  queryKey,
  fetchPage,
  itemsOf,
  enabled = true,
  refetchInterval,
  isReadOnReturn = false,
}: {
  queryKey: readonly unknown[];
  /** Pass `signal` to the request, so a list left behind stops asking. */
  fetchPage: (cursor: string | undefined, signal: AbortSignal) => Promise<P>;
  itemsOf: (page: P) => T[];
  /** False while something the request needs is not known; `loading` until then. */
  enabled?: boolean;
  /** How long until the pages shown are read again, for rows that change by themselves. */
  refetchInterval?: (items: T[]) => number | false;
  /** Read again on coming back to the tab (`onReturn`): a list of the staff that others change. */
  isReadOnReturn?: boolean;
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
    enabled,
    refetchInterval: ({ state }) => refetchInterval?.(state.data?.pages.flatMap(itemsOf) ?? []) ?? false,
    ...(isReadOnReturn ? onReturn : {}),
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
