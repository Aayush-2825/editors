"use client";

import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NuqsAdapter } from "nuqs/adapters/next/app";
import { Toaster } from "@repo/ui";
import { onSessionBoundary } from "@/lib/session-boundary";

/** `codec.rail.pinned.<email>` was written before the key used the user id. */
function removeStoredEmails() {
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith("codec.") && key.includes("@")) window.localStorage.removeItem(key);
    }
  } catch {
    // Storage can be blocked, and then there is nothing in it.
  }
}

/**
 * Drops every query, finished or not. Nothing is refetched from here: what is
 * still on screen asks again when it next renders.
 */
function clearCache(client: QueryClient) {
  client.getMutationCache().clear();
  void client.cancelQueries();
  client.removeQueries();
}

/** What every page has, whoever opens it. Clients and guests get nothing more (`RouteProviders`). */
export function BaseProviders({ children }: { children: React.ReactNode }) {
  const [queryClient] = React.useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 60_000,
            gcTime: 5 * 60_000,
            retry: 1,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  React.useEffect(() => {
    removeStoredEmails();
    return onSessionBoundary(() => {
      clearCache(queryClient);
      removeStoredEmails();
    });
  }, [queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      {/* URL state for the pages that keep it there; its router hook needs a boundary. */}
      <NuqsAdapter>{children}</NuqsAdapter>
      {/* At the top: the composer and its "Post note" are at the bottom of every review page. */}
      <Toaster
        position="top-center"
        offset={{ top: 12 }}
        mobileOffset={{ top: 8, left: 16, right: 16 }}
        closeButton
      />
    </QueryClientProvider>
  );
}
