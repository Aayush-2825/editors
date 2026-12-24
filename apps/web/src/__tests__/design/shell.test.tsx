import * as React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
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

  it("has a search field that opens search, also on Cmd+K and Ctrl+K, and no bell or back arrows", () => {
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

/** DESIGN_SYSTEM 12: what the staff shell draws, everything in it on and every menu open. */
describe("the flat staff shell", () => {
  const USER = { name: "Maya Rao", email: "maya@starship.test" };
  const WORKSPACES = [
    { id: "w1", name: "Starship", active: true, onSelect: vi.fn() },
    { id: "w2", name: "Moonbase", active: false, onSelect: vi.fn() },
  ];
  const onSignOut = vi.fn();
  const shell = (over: Partial<React.ComponentProps<typeof AppShell>> = {}) =>
    render(
      <AppShell
        brand="Starship"
        items={ITEMS}
        pinKey="u1"
        newEntries={[NEW_PROJECT]}
        breadcrumbs={[{ label: "Projects", href: "/projects" }, { label: "Acme" }]}
        onSearch={vi.fn()}
        menu={{ user: USER, workspaces: WORKSPACES, links: [{ label: "Security", href: "/settings/security" }], onSignOut }}
        sidebar={{ title: "Projects", name: "the project tree", content: <p>tree</p> }}
        {...over}
      >
        content
      </AppShell>,
    );

  const bar = () => screen.getByRole("navigation", { name: "Primary mobile" });
  const top = () => screen.getByRole("banner");
  const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
  const openMenu = (trigger: HTMLElement) => {
    act(() => trigger.focus());
    fireEvent.keyDown(trigger, { key: "Enter" });
    return screen.findByRole("menu");
  };
  const classesOf = (element: Element) => (element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
  const bare = (word: string) => word.replace(/^(?:[a-z-]+(?:\[[^\]]*\])?:|\[[^\]]*\]:)+/, "");
  const all = (root: Element) => [root, ...root.querySelectorAll("*")];

  beforeAll(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    Object.assign(Element.prototype, { hasPointerCapture: () => false, scrollIntoView: () => {} });
  });

  /** Each part of the shell as it is drawn, labels pinned or not. */
  const PARTS: [string, boolean, () => HTMLElement | Promise<HTMLElement>][] = [
    ["the rail", false, rail],
    ["the rail with labels", true, rail],
    ["the top bar", false, top],
    ["the bottom tab bar", false, bar],
    ["the sidebar", false, () => screen.getByText("tree").closest("aside")!],
    ["the New menu", false, () => openMenu(within(rail()).getByRole("button", { name: "New" }))],
    ["the account menu", false, () => openMenu(screen.getByRole("button", { name: "Account menu" }))],
    ["the More menu", false, () => openMenu(screen.getByRole("button", { name: "More" }))],
  ];

  describe.each(PARTS)("%s", (_name, pinned, part) => {
    const draw = async () => {
      if (pinned) window.localStorage.setItem("codec.rail.pinned.u1", "1");
      shell();
      return all(await part());
    };

    it("has no card, no pill and no shadow", async () => {
      const wrong = (await draw()).flatMap((element) =>
        classesOf(element).filter((word) => {
          const name = bare(word);
          if (name === "rounded-full") return element.getAttribute("role") !== "img";
          return (/^rounded/.test(name) && name !== "rounded-control") || /^(?:drop-|inset-)?shadow/.test(name);
        }),
      );
      expect(wrong).toEqual([]);
    });

    it("draws a line on four sides only around a control or a floating layer, at 3:1", async () => {
      const boxed = (await draw()).filter((element) => classesOf(element).includes("border"));
      expect(boxed.filter((element) => !classesOf(element).includes("border-control"))).toEqual([]);
      expect(boxed.filter((element) => !element.matches("button, [role=menu]"))).toEqual([]);
      // 2.85:1 on the selected fill (12.2).
      expect(boxed.filter((element) => classesOf(element).some((word) => bare(word) === "bg-selected"))).toEqual([]);
    });

    it("never takes the focus ring away", async () => {
      const without = (await draw()).filter((element) => classesOf(element).some((word) => /^outline-(?:none|hidden|0|transparent)$/.test(bare(word))));
      expect(without).toEqual([]);
    });

    it("draws thin icons of 16 or 18px", async () => {
      for (const icon of (await draw()).filter((element) => element.matches("svg.lucide"))) {
        expect(icon.getAttribute("stroke-width")).toBe("1.5");
        const sized = classesOf(icon).filter((word) => /^size-/.test(word));
        // An IconButton sizes its icon from outside.
        expect(sized.length === 0 ? ["size-4"] : sized).toEqual([expect.stringMatching(/^size-(?:4|4\.5)$/)]);
      }
    });
  });

  it("gives every target 44px: always in the rail and the tab bar, on touch in the top bar and the menus", async () => {
    shell();
    const reaches = (element: Element, words: string[]) => words.some((word) => classesOf(element).includes(word));
    const targets = (root: HTMLElement) => [...root.querySelectorAll("a, button")];
    expect(targets(rail()).length).toBe(ITEMS.length + 2);
    for (const target of targets(rail())) expect(classesOf(target)).toEqual(expect.arrayContaining(["min-h-11", "w-full"]));
    for (const target of targets(bar())) expect(classesOf(target)).toEqual(expect.arrayContaining(["min-h-14", "min-w-11"]));
    for (const target of targets(top())) expect([target.outerHTML, reaches(target, ["pointer-coarse:min-h-11", "size-11"])]).toEqual([target.outerHTML, true]);
    for (const target of within(await openMenu(screen.getByRole("button", { name: "Account menu" }))).getAllByRole("menuitem")) {
      expect(classesOf(target)).toContain("pointer-coarse:min-h-11");
    }
  });

  it("draws the focus ring inside what reaches the edge of the screen, where it would be cut off", async () => {
    shell();
    for (const root of [rail(), bar(), await openMenu(screen.getByRole("button", { name: "More" }))]) {
      const targets = [...root.querySelectorAll("a, button, [role=menuitem]")];
      expect(targets.length).toBeGreaterThan(0);
      for (const target of targets) expect(classesOf(target)).toContain("-outline-offset-2");
    }
  });

  it("separates its parts with one hairline each", () => {
    shell();
    expect(classesOf(rail())).toEqual(expect.arrayContaining(["border-r", "border-subtle"]));
    expect(classesOf(top())).toEqual(expect.arrayContaining(["border-b", "border-subtle"]));
    expect(classesOf(bar())).toEqual(expect.arrayContaining(["border-t", "border-subtle"]));
  });

  it("marks the page one is on with a bar and not with colour alone, in the rail and in the tab bar", () => {
    shell();
    for (const nav of [rail(), bar()]) {
      const marked = [...nav.querySelectorAll("[data-active-bar]")].map((mark) => mark.closest("a")?.getAttribute("aria-label"));
      expect(marked).toEqual(["Home"]);
    }
  });

  it("says in the tab bar and in words under More that the page is there", async () => {
    shell({ items: ITEMS.map((entry) => ({ ...entry, active: entry.id === "team" })) });
    const more = screen.getByRole("button", { name: "More" });
    expect(more.querySelector("[data-active-bar]")).not.toBeNull();
    const team = within(await openMenu(more)).getByRole("menuitem", { name: "Team" });
    expect(team.getAttribute("aria-current")).toBe("page");
    expect(team.textContent).toBe("TeamCurrent");
  });

  it("keeps the order of the list: the first group from the top, the second at the foot", () => {
    shell();
    const [first, second] = within(rail()).getAllByRole("list");
    const names = (list: HTMLElement) => within(list).getAllByRole("link").map((link) => link.getAttribute("href"));
    expect(names(first!)).toEqual(["/", "/inbox", "/projects"]);
    expect(names(second!)).toEqual(["/team"]);
  });

  it("moves through a menu with the arrows, and Escape closes it and gives the focus back", async () => {
    shell();
    const trigger = screen.getByRole("button", { name: "Account menu" });
    const menu = await openMenu(trigger);
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((entry) => entry.textContent)).toEqual(["StarshipCurrent", "Moonbase", "Security", "Sign out"]);
    await vi.waitFor(() => expect(document.activeElement).toBe(items[0]));
    press("ArrowDown");
    await vi.waitFor(() => expect(document.activeElement).toBe(items[1]));
    press("End");
    await vi.waitFor(() => expect(document.activeElement).toBe(items[3]));
    press("ArrowUp");
    await vi.waitFor(() => expect(document.activeElement).toBe(items[2]));
    press("Escape");
    await vi.waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(onSignOut).not.toHaveBeenCalled();
  });

  it("cuts a long studio name, breadcrumb or tab short, so that 390px does not scroll sideways", () => {
    const long = "The Very Long Name Of A Studio That Nobody Shortened";
    shell({ brand: long, sidebar: undefined, items: ITEMS.map((entry) => ({ ...entry, shortLabel: long })) });
    expect(classesOf(within(top()).getByText(long))).toEqual(expect.arrayContaining(["min-w-0", "flex-1", "truncate"]));
    for (const label of within(bar()).getAllByText(long)) expect(classesOf(label)).toEqual(expect.arrayContaining(["max-w-full", "truncate"]));
  });

  it("keeps a pinned label clear of the count, which reaches 12px past the icon", () => {
    window.localStorage.setItem("codec.rail.pinned.u1", "1");
    shell();
    expect(classesOf(within(rail()).getByText("99+"))).toContain("-right-3");
    expect(classesOf(within(rail()).getByRole("link", { name: /Inbox/ }))).toContain("xl:gap-4");
  });

  it("draws no edge around the search icon when it stands alone on a phone", () => {
    shell();
    expect(classesOf(screen.getByRole("button", { name: /Search/ }))).toEqual(expect.arrayContaining(["border-control", "max-md:border-transparent"]));
  });

  it("holds the same for the files as they are written, states that no test draws included", () => {
    for (const name of ["app-shell", "bottom-tab-bar", "rail", "sidebar", "top-bar"]) {
      const source = readFileSync(path.resolve(import.meta.dirname, `../../components/shell/${name}.tsx`), "utf8");
      expect([name, source.match(/rounded-(?!control\b)[\w-]+|\bshadow-[\w-]+|outline-(?:none|hidden|0|transparent)\b/g)]).toEqual([name, null]);
    }
  });
});
