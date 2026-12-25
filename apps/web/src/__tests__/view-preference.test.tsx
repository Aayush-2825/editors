/** What a person chose of a list, kept by the server: the one hook of all seven scopes. */
import * as React from "react";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { VIEW_PREFERENCE_SCOPES, viewPreferenceSchemas, type ViewPreferenceScope } from "@repo/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BaseProviders } from "@/components/base-providers";
import { announceSessionBoundary } from "@/lib/session-boundary";
import { useLens, useViewPreference, type ViewPreferences } from "@/lib/use-view-preference";
import { ApiClientError } from "@/lib/api-client";

const mocks = vi.hoisted(() => ({ request: vi.fn(), toast: vi.fn() }));
vi.mock("@/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-client")>()),
  apiRequest: mocks.request,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ push: mocks.toast }) }));

const PATH = (scope: string) => `/api/v1/workspace/me/view-preferences/${scope}`;
/** What the server holds, by scope; it takes only what its own schema takes. */
let saved: Partial<Record<ViewPreferenceScope, object>>;
const serve = async (path: string, init?: RequestInit) => {
  const scope = path.split("/").at(-1) as ViewPreferenceScope;
  if (init?.method === "PUT") {
    const parsed = viewPreferenceSchemas[scope].safeParse(JSON.parse(init.body as string));
    if (!parsed.success) throw new ApiClientError(422, "INVALID_PREFERENCES", "raw");
    saved[scope] = parsed.data;
  }
  return { scope, prefs: saved[scope] ?? {} };
};
const puts = () => mocks.request.mock.calls.filter(([, init]) => init?.method === "PUT").map(([path, init]) => [path, JSON.parse(init.body)]);

beforeEach(() => {
  saved = {};
  mocks.toast.mockReset();
  mocks.request.mockReset().mockImplementation(serve);
});
afterEach(cleanup);

/** A list with a lens, its address kept beside it. */
function List({ address = null }: { address?: "grid" | "list" | null }) {
  const [url, setUrl] = React.useState(address);
  const { lens, isReady, setLens } = useLens("clients", url, setUrl, "list");
  if (!isReady) return <p>Reading</p>;
  return (
    <>
      <p>{`${lens} at ${url}`}</p>
      <button onClick={() => setLens("grid")}>Grid</button>
      <button onClick={() => setLens("list")}>List</button>
    </>
  );
}
const show = (ui: React.ReactElement, client = new QueryClient()) => ({ client, ...render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>) });
/** From here on the server answers each request only when its turn is called. */
const held = () => {
  const waiting: (() => void)[] = [];
  mocks.request.mockImplementation((path: string, init?: RequestInit) => new Promise((resolve) => waiting.push(() => resolve(serve(path, init)))));
  return waiting;
};
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("the lens of a list", () => {
  it("is what was saved, and nothing else is shown before that is known", async () => {
    saved = { clients: { lens: "grid" } };
    show(<List />);
    expect(screen.getByText("Reading")).toBeTruthy();
    expect(await screen.findByText("grid at null")).toBeTruthy();
    expect(puts()).toEqual([]);
  });

  it("is what the address says when it says something, at once, and following a link saves nothing", async () => {
    saved = { clients: { lens: "grid" } };
    show(<List address="list" />);
    expect(screen.getByText("list at list")).toBeTruthy();
    await act(async () => {});
    expect(screen.getByText("list at list")).toBeTruthy();
    expect(puts()).toEqual([]);
  });

  it("is the usual one for who never chose, and when the choice cannot be read", async () => {
    const { unmount } = show(<List />);
    expect(await screen.findByText("list at null")).toBeTruthy();
    unmount();
    mocks.request.mockRejectedValue(new TypeError("Failed to fetch"));
    show(<List />);
    expect(await screen.findByText("list at null")).toBeTruthy();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("goes to the address and to the server when chosen, with all else that was saved", async () => {
    saved = { clients: { sort: "name_asc", lens: "list" } };
    const { unmount } = show(<List />);
    await screen.findByText("list at null");
    press("Grid");
    expect(screen.getByText("grid at grid")).toBeTruthy();
    await waitFor(() => expect(puts()).toEqual([[PATH("clients"), { sort: "name_asc", lens: "grid" }]]));
    unmount();
    // As after a reload at an address that says nothing.
    show(<List />);
    expect(await screen.findByText("grid at null")).toBeTruthy();
  });
});

describe("saving", () => {
  it("is done in the order it was chosen, so the last choice stays", async () => {
    const { client } = show(<List />);
    await screen.findByText("list at null");
    const waiting = held();
    press("Grid");
    press("List");
    await waitFor(() => expect(waiting).toHaveLength(1));
    await act(async () => waiting[0]!());
    await waitFor(() => expect(waiting).toHaveLength(2));
    await act(async () => waiting[1]!());
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(puts().map(([, body]) => body.lens)).toEqual(["grid", "list"]);
    expect(saved.clients).toEqual({ lens: "list" });
  });

  it("does not wipe what could not be read: it is read first", async () => {
    saved = { clients: { sort: "name_asc" } };
    mocks.request.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    show(<List />);
    await screen.findByText("list at null");
    press("Grid");
    await waitFor(() => expect(saved.clients).toEqual({ sort: "name_asc", lens: "grid" }));
  });

  it("keeps the choice on screen when it fails, and says that it is not kept", async () => {
    show(<List />);
    await screen.findByText("list at null");
    mocks.request.mockRejectedValue(new ApiClientError(500, "INTERNAL", "raw words of the server"));
    press("Grid");
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({ message: "This view could not be saved for next time.", tone: "attention" }));
    expect(screen.getByText("grid at grid")).toBeTruthy();
  });

  it("carries a choice that failed to the next list, and saves it with the next choice", async () => {
    saved = { clients: { lens: "list" } };
    const { client, rerender } = show(<List key="first" />);
    await screen.findByText("list at null");
    mocks.request.mockRejectedValue(new ApiClientError(500, "INTERNAL", "raw"));
    press("Grid");
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
    function Sort() {
      const { prefs, save } = useViewPreference("clients");
      return <button onClick={() => save({ sort: "name_asc" })}>{`Sort ${prefs.lens}`}</button>;
    }
    rerender(<QueryClientProvider client={client}><List key="next" /><Sort /></QueryClientProvider>);
    expect(screen.getByText("grid at null")).toBeTruthy();
    mocks.request.mockImplementation(serve);
    press("Sort grid");
    await waitFor(() => expect(saved.clients).toEqual({ lens: "grid", sort: "name_asc" }));
    expect(mocks.toast).toHaveBeenCalledTimes(1);
  });

  it("does not go back to waiting when what was saved could not be read and is read again for the save", async () => {
    mocks.request.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const seen: string[] = [];
    function Tree() {
      const { prefs, isReady, save } = useViewPreference("tree");
      const text = isReady ? (prefs.collapsed ? "Closed" : "Open") : "Reading";
      React.useEffect(() => void seen.push(text), [text]);
      return isReady ? <button onClick={() => save({ collapsed: true })}>{text}</button> : <p>{text}</p>;
    }
    show(<Tree />);
    await screen.findByRole("button", { name: "Open" });
    const waiting = held();
    press("Open");
    await waitFor(() => expect(waiting).toHaveLength(1));
    expect(screen.getByRole("button", { name: "Closed" })).toBeTruthy();
    await act(async () => waiting[0]!());
    await waitFor(() => expect(waiting).toHaveLength(2));
    await act(async () => waiting[1]!());
    expect(saved.tree).toEqual({ collapsed: true });
    expect(seen).toEqual(["Reading", "Open", "Closed"]);
  });

  it("shows the choice in the next list that opens, before the server has answered", async () => {
    saved = { clients: { lens: "list" } };
    const { client, rerender } = show(<List key="first" />);
    await screen.findByText("list at null");
    mocks.request.mockImplementation(() => new Promise(() => {}));
    press("Grid");
    await waitFor(() => expect(puts()).toHaveLength(1));
    rerender(<QueryClientProvider client={client}><List key="next" /></QueryClientProvider>);
    expect(screen.getByText("grid at null")).toBeTruthy();
  });

  it("does not go back to an earlier choice when that one is answered", async () => {
    const { client, rerender } = show(<List key="first" />);
    await screen.findByText("list at null");
    const waiting = held();
    press("Grid");
    press("List");
    await waitFor(() => expect(waiting).toHaveLength(1));
    await act(async () => waiting[0]!());
    await waitFor(() => expect(waiting).toHaveLength(2));
    rerender(<QueryClientProvider client={client}><List key="next" /></QueryClientProvider>);
    expect(screen.getByText("list at null")).toBeTruthy();
  });

  it("keeps a choice that was made before it was known what was saved", async () => {
    saved = { clients: { sort: "name_asc", lens: "list" } };
    const waiting = held();
    const { client, rerender } = show(<List key="first" address="list" />);
    press("Grid");
    await act(async () => waiting[0]!());
    await waitFor(() => expect(puts()).toEqual([[PATH("clients"), { sort: "name_asc", lens: "grid" }]]));
    rerender(<QueryClientProvider client={client}><List key="next" /></QueryClientProvider>);
    expect(screen.getByText("grid at null")).toBeTruthy();
  });

  it("puts nothing back in the cache that was emptied for the next person while it was on its way", async () => {
    let client!: QueryClient;
    const keep = (value: QueryClient) => void (client = value);
    function Probe() {
      const value = useQueryClient();
      React.useEffect(() => keep(value), [value]);
      return null;
    }
    const { rerender } = render(<BaseProviders><Probe /><List /></BaseProviders>);
    await screen.findByText("list at null");
    const waiting = held();
    press("Grid");
    await waitFor(() => expect(waiting).toHaveLength(1));
    rerender(<BaseProviders><Probe /></BaseProviders>);
    act(() => announceSessionBoundary("auth"));
    expect(client.getQueryCache().getAll()).toEqual([]);
    await act(async () => waiting[0]!());
    // It was saved, for who chose it.
    expect(saved.clients).toEqual({ lens: "grid" });
    expect(client.getQueryCache().getAll()).toEqual([]);
  });

  it("takes every scope's own choices, as the server does", async () => {
    const choices: { [S in ViewPreferenceScope]: ViewPreferences[S] } = {
      clients: { lens: "grid" },
      containers: { lens: "grid" },
      edited: { lens: "list" },
      raw: { lens: "list" },
      tasks: { lens: "list" },
      shares: { showDetails: false },
      tree: { collapsed: true },
    };
    function Save<S extends ViewPreferenceScope>({ scope }: { scope: S }) {
      const { prefs, save } = useViewPreference(scope);
      return <button onClick={() => save(choices[scope])}>{`${scope} ${JSON.stringify(prefs)}`}</button>;
    }
    show(<>{VIEW_PREFERENCE_SCOPES.map((scope) => <Save key={scope} scope={scope} />)}</>);
    for (const scope of VIEW_PREFERENCE_SCOPES) press(`${scope} {}`);
    // At once, before the server has answered.
    for (const scope of VIEW_PREFERENCE_SCOPES) expect(screen.getByRole("button", { name: `${scope} ${JSON.stringify(choices[scope])}` })).toBeTruthy();
    await waitFor(() => expect(saved).toEqual(choices));
    expect(mocks.toast).not.toHaveBeenCalled();
  });
});
