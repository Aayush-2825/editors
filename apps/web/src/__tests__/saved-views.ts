/** The server's part of the saved views, for a test of a screen: `apiRequest: mocks.request`. */
import { act } from "@testing-library/react";
import { viewPreferenceSchemas, type ViewPreferenceScope } from "@repo/shared";

export type SavedViews = Partial<Record<ViewPreferenceScope, object>>;

/** Answers the preference routes from `saved`, which it writes to, and refuses what the server would. */
export const serveViews = (saved: SavedViews) => async (path: string, init?: RequestInit) => {
  const scope = /\/me\/view-preferences\/(\w+)$/.exec(path)?.[1] as ViewPreferenceScope | undefined;
  if (!scope) throw new Error(`Not a saved view: ${path}`);
  if (init?.method === "PUT") saved[scope] = viewPreferenceSchemas[scope].parse(JSON.parse(init.body as string));
  return { scope, prefs: saved[scope] ?? {} };
};

/** As `serveViews`, but what was saved of `scope` is not told before `release`. */
export const holdView = (saved: SavedViews, scope: ViewPreferenceScope) => {
  const waiting: (() => void)[] = [];
  const serve = (path: string, init?: RequestInit) =>
    path.endsWith(`/${scope}`) && init?.method !== "PUT"
      ? new Promise((resolve) => waiting.push(() => resolve(serveViews(saved)(path, init))))
      : serveViews(saved)(path, init);
  return {
    serve,
    /** Time enough for all else to be answered and drawn. */
    settle: () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 30))),
    release: () => act(async () => waiting.splice(0).forEach((answer) => answer())),
  };
};
