"use client";

import * as React from "react";
import { api, type ShareViewResponse } from "@/lib/api-client";
import { fetchAll } from "@/lib/use-cursor-list";

/** Everything the link shows: a group can be longer than one page. */
export async function readShare(token: string): Promise<ShareViewResponse> {
  const { items, first } = await fetchAll(
    (page) => api.getShareView(token, page),
    (page) =>
      page.deliverables.map((deliverable) => ({
        id: deliverable.id,
        deliverable,
        versions: page.versions.filter((version) => version.deliverableId === deliverable.id),
        comments: page.comments,
      })),
  );
  const shown = new Set(items.flatMap((item) => item.versions.map(({ id }) => id)));
  const comments = new Map(items.flatMap((item) => item.comments.map((comment) => [comment.id, comment])));
  return {
    ...first,
    deliverables: items.map((item) => item.deliverable),
    versions: items.flatMap((item) => item.versions),
    comments: [...comments.values()].filter((comment) => shown.has(comment.versionId)),
  };
}

export interface GuestShare {
  token: string;
  share: ShareViewResponse;
  /** Reads the link again. A link that is gone takes the page's place; any other failure is thrown and changes nothing. */
  reload: () => Promise<ShareViewResponse>;
}

const GuestShareContext = React.createContext<GuestShare | null>(null);
export const GuestShareProvider = GuestShareContext.Provider;

/** The link this page was opened with, from the layout. */
export function useGuestShare(): GuestShare {
  const value = React.useContext(GuestShareContext);
  if (!value) throw new Error("useGuestShare must be used within GuestFrame.");
  return value;
}
