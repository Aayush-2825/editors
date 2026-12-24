/** With the app's own API client and providers, where a 401 empties the query cache, the portal's shell still stops asking. */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BaseProviders } from "@/components/base-providers";
import { PortalFrame } from "@/components/portal/portal-frame";
import { STATE_POLL_MS } from "@/lib/state-poll";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/portal",
  useSearchParams: () => new URLSearchParams(),
}));

// Before the imports: the auth client keeps the `fetch` it finds.
const asked = vi.hoisted(() => {
  const paths: string[] = [];
  globalThis.fetch = (input) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
    paths.push(pathname);
    return Promise.resolve(
      pathname.endsWith("/get-session")
        ? Response.json({ session: { id: "s1" }, user: { id: "u1", name: "Nadia", email: "n@x.test" } })
        : Response.json({ code: "UNAUTHENTICATED", message: "server words" }, { status: 401 }),
    );
  };
  return paths;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("a session cookie of an account that is gone does not keep the shell asking", async () => {
  vi.useFakeTimers();
  render(<BaseProviders><PortalFrame>The page</PortalFrame></BaseProviders>);
  await act(() => vi.advanceTimersByTimeAsync(STATE_POLL_MS * 12));
  // Twice, not once: the first refusal empties the cache, and itself with it. The second is kept.
  expect(asked.filter((path) => path === "/api/v1/me")).toHaveLength(2);
  expect(asked).toHaveLength(4);
  expect(screen.getByText("The page")).toBeDefined();
  expect(screen.queryByRole("status")).toBeNull();
});
