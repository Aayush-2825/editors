/** Which routes get the studio's providers. */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RouteProviders } from "@/components/route-providers";

const route = vi.hoisted(() => ({ segment: null as string | null }));
vi.mock("next/navigation", () => ({
  useSelectedLayoutSegment: () => route.segment,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/providers", () => ({
  StaffProviders: ({ children }: { children: React.ReactNode }) => <div data-testid="studio">{children}</div>,
}));

afterEach(cleanup);

describe("RouteProviders", () => {
  it.each(["portal", "share", "admin"])("gives /%s nothing of the studio", (segment) => {
    route.segment = segment;
    render(<RouteProviders>page</RouteProviders>);
    expect(screen.getByText("page")).toBeDefined();
    expect(screen.queryByTestId("studio")).toBeNull();
  });

  it.each([null, "projects", "chat", "settings"])("wraps %s in the studio's", async (segment) => {
    route.segment = segment;
    render(<RouteProviders>page</RouteProviders>);
    await waitFor(() => expect(screen.getByTestId("studio").textContent).toBe("page"));
  });
});
