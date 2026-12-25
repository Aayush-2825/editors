/** The server's part of the saved views, for a test of a screen: `apiRequest: mocks.request`. */
import { viewPreferenceSchemas, type ViewPreferenceScope } from "@repo/shared";

export type SavedViews = Partial<Record<ViewPreferenceScope, object>>;

/** Answers the preference routes from `saved`, which it writes to, and refuses what the server would. */
export const serveViews = (saved: SavedViews) => async (path: string, init?: RequestInit) => {
  const scope = /\/me\/view-preferences\/(\w+)$/.exec(path)?.[1] as ViewPreferenceScope | undefined;
  if (!scope) throw new Error(`Not a saved view: ${path}`);
  if (init?.method === "PUT") saved[scope] = viewPreferenceSchemas[scope].parse(JSON.parse(init.body as string));
  return { scope, prefs: saved[scope] ?? {} };
};
