import * as React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "@/components/shell/app-shell";
import { BottomTabBar } from "@/components/shell/bottom-tab-bar";
import { ClientPortalShell } from "@/components/shell/client-portal-shell";
import { Tooltip } from "@/components/ui/tooltip";
import { formatBadge, type ShellNavItem } from "@/components/shell/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/" }));

const item = (over: Partial<ShellNavItem> & Pick<ShellNavItem, "id" | "label" | "href">): ShellNavItem => ({
  shortLabel: over.label,
  icon: "home",
  active: false,
  section: "primary",
  ...over,
});

const ITEMS: ShellNavItem[] = [
  item({ id: "home", label: "Home", href: "/", active: true, tab: true }),
  item({ id: "inbox", label: "Inbox", href: "/inbox", icon: "inbox", badge: 120, tab: true }),
  item({ id: "projects", label: "Projects", href: "/projects", icon: "projects", tab: true }),
  item({ id: "team", label: "Team", href: "/team", icon: "team", section: "utility" }),
];

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

const rail = () => screen.getByRole("navigation", { name: "Primary" });
const NEW_PROJECT = { id: "project", label: "New project", href: "/projects?new=1", action: "manage_projects" } as const;

describe("formatBadge", () => {
  it("caps at 99+", () => {
    expect(formatBadge(7)).toBe("7");
    expect(formatBadge(99)).toBe("99");
    expect(formatBadge(100)).toBe("99+");
  });
});

describe("AppShell", () => {
  it("renders every rail item with an aria-label and marks the active page", () => {
    render(<AppShell brand="Starship" items={ITEMS} pinKey="u1">content</AppShell>);
    const links = within(rail()).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("aria-label"))).toEqual([
      "Home",
      "Inbox, 99+ unread",
      "Projects",
      "Team",
    ]);
    expect(within(rail()).getByRole("link", { name: "Home" }).getAttribute("aria-current")).toBe("page");
  });

  it("starts collapsed and the pin toggle expands labels and persists", () => {
    const { unmount } = render(
      <AppShell brand="Starship" items={ITEMS} pinKey="u1">content</AppShell>,
    );
    const toggle = within(rail()).getByRole("button", { name: "Pin labels" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(within(rail()).getByRole("button", { name: "Pin labels" }).getAttribute("aria-pressed")).toBe("true");
    expect(window.localStorage.getItem("codec.rail.pinned.u1")).toBe("1");
    unmount();
    render(<AppShell brand="Starship" items={ITEMS} pinKey="u1">content</AppShell>);
    expect(within(rail()).getByRole("button", { name: "Pin labels" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps the pin choice per user", () => {
    window.localStorage.setItem("codec.rail.pinned.u1", "1");
    render(<AppShell brand="Starship" items={ITEMS} pinKey="u2">content</AppShell>);
    expect(within(rail()).getByRole("button", { name: "Pin labels" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("has a search pill that opens search, also on Cmd+K and Ctrl+K, and no bell or back arrows", () => {
    const onSearch = vi.fn();
    render(<AppShell brand="Starship" items={ITEMS} pinKey="u1" onSearch={onSearch}>content</AppShell>);
    fireEvent.click(screen.getByRole("button", { name: /Search/ }));
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(onSearch).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("button", { name: /notification|bell/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /back|forward/i })).toBeNull();
    expect(screen.queryByText(/customize/i)).toBeNull();
  });

  it("shows + New only when there is something to create", () => {
    const { rerender } = render(
      <AppShell brand="Starship" items={ITEMS} pinKey="u1">content</AppShell>,
    );
    expect(within(rail()).queryByRole("button", { name: "New" })).toBeNull();
    rerender(
      <AppShell
        brand="Starship"
        items={ITEMS}
        pinKey="u1"
        newEntries={[{ id: "project", label: "New project", href: "/projects?new=1", action: "manage_projects" }]}
      >
        content
      </AppShell>,
    );
    expect(within(rail()).getByRole("button", { name: "New" })).toBeTruthy();
  });

  it("renders the context-panel slot and the banner", () => {
    render(
      <AppShell
        brand="Starship"
        items={ITEMS}
        pinKey="u1"
        banner={<p>banner</p>}
        contextPanel={<aside aria-label="Comments">panel</aside>}
      >
        content
      </AppShell>,
    );
    expect(screen.getByText("banner")).toBeTruthy();
    expect(screen.getByRole("complementary", { name: "Comments" })).toBeTruthy();
  });
});

describe("BottomTabBar", () => {
  it("shows the tab items and tucks the rest under More", () => {
    render(<BottomTabBar items={ITEMS} />);
    const bar = screen.getByRole("navigation", { name: "Primary mobile" });
    expect(within(bar).getAllByRole("link").map((a) => a.getAttribute("aria-label"))).toEqual([
      "Home",
      "Inbox, 99+ unread",
      "Projects",
    ]);
    expect(within(bar).getByRole("button", { name: "More" })).toBeTruthy();
  });

  it("offers + New in the More sheet when there is something to create", () => {
    render(<BottomTabBar items={ITEMS} newEntries={[NEW_PROJECT]} />);
    const more = screen.getByRole("button", { name: "More" });
    fireEvent.keyDown(more, { key: "Enter" });
    const entry = screen.getByRole("menuitem", { name: "New project" });
    expect(entry.getAttribute("href") ?? entry.querySelector("a")?.getAttribute("href")).toBe("/projects?new=1");
  });

  it("has no More button when there is nothing under it and nothing to create", () => {
    render(<BottomTabBar items={ITEMS.filter((i) => i.tab)} />);
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
  });
});

describe("navigation landmarks", () => {
  it("names the rail Primary and the bottom bar Primary mobile, so they are told apart", () => {
    render(<AppShell brand="Starship" items={ITEMS} pinKey="u1">content</AppShell>);
    expect(screen.getByRole("navigation", { name: "Primary" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Primary mobile" })).toBeTruthy();
  });
});

describe("rail tooltips", () => {
  const tooltipContent = () => document.querySelector("[data-side]") as HTMLElement | null;

  it("shows the tooltip on an unpinned rail", () => {
    render(<AppShell brand="Starship" items={ITEMS} pinKey="u1">content</AppShell>);
    act(() => within(rail()).getByRole("link", { name: "Home" }).focus());
    expect(tooltipContent()?.textContent).toContain("Home");
  });

  it("keeps the tooltip when labels are pinned, hiding it only where the label is visible (xl)", () => {
    window.localStorage.setItem("codec.rail.pinned.u1", "1");
    render(<AppShell brand="Starship" items={ITEMS} pinKey="u1">content</AppShell>);
    act(() => within(rail()).getByRole("link", { name: "Home" }).focus());
    const tip = tooltipContent();
    expect(tip?.textContent).toContain("Home");
    expect(tip?.className).toContain("xl:hidden");
  });

  it("does not add xl:hidden when labels are not pinned", () => {
    render(<AppShell brand="Starship" items={ITEMS} pinKey="u1">content</AppShell>);
    act(() => within(rail()).getByRole("link", { name: "Home" }).focus());
    expect(tooltipContent()?.className ?? "").not.toContain("xl:hidden");
  });

  it("shows the shortcut only where one exists", () => {
    const items = [item({ id: "inbox", label: "Inbox", href: "/inbox", shortcut: "G I" }), item({ id: "home", label: "Home", href: "/" })];
    render(<AppShell brand="Starship" items={items} pinKey="u1">content</AppShell>);
    act(() => within(rail()).getByRole("link", { name: "Inbox" }).focus());
    expect(tooltipContent()?.textContent).toContain("G I");
    cleanup();
    render(<AppShell brand="Starship" items={items} pinKey="u1">content</AppShell>);
    act(() => within(rail()).getByRole("link", { name: "Home" }).focus());
    expect(tooltipContent()?.querySelector("kbd")).toBeNull();
  });
});

describe("TooltipProvider", () => {
  it("is mounted once by the shells, so a Tooltip inside them needs no provider of its own", () => {
    render(
      <AppShell brand="Starship" items={ITEMS} pinKey="u1">
        <Tooltip content="Hint"><button type="button">Inside app shell</button></Tooltip>
      </AppShell>,
    );
    expect(screen.getByRole("button", { name: "Inside app shell" })).toBeTruthy();
    cleanup();
    render(
      <ClientPortalShell workspaceName="Acme">
        <Tooltip content="Hint"><button type="button">Inside portal shell</button></Tooltip>
      </ClientPortalShell>,
    );
    expect(screen.getByRole("button", { name: "Inside portal shell" })).toBeTruthy();
  });

  it("Tooltip does not create a provider per instance", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() =>
      render(<Tooltip content="Hint"><button type="button">Bare</button></Tooltip>),
    ).toThrow(/Tooltip.*Provider/i);
    spy.mockRestore();
  });
});
