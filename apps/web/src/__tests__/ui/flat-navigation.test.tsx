import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  Breadcrumbs,
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
  Row,
  RowList,
  UnderlineTabs,
  UnderlineTabsContent,
  UnderlineTabsList,
  UnderlineTabsTrigger,
} from "@/components/ui";
import { renderWithTooltips } from "../render";

beforeAll(() => {
  // Menus and tooltips measure themselves; jsdom has no ResizeObserver.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(cleanup);

const key = (name: string) => fireEvent.keyDown(document.activeElement!, { key: name });

describe("RowList and Row", () => {
  const list = (onSelect = vi.fn()) => (
    <RowList aria-label="Folders">
      <Row title="Reels" meta="3 projects" onSelect={onSelect} trailing={<button type="button">More</button>} />
      <Row title="Teaser" href="/projects/p1" current />
      <Row title="Archive" onSelect={onSelect} />
    </RowList>
  );

  it("is a named list whose rows are buttons or links", () => {
    render(list());
    const items = within(screen.getByRole("list", { name: "Folders" })).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(within(items[0]!).getByRole("button", { name: /Reels/ })).toBeTruthy();
    expect(within(items[1]!).getByRole("link", { name: /Teaser/ }).getAttribute("href")).toBe("/projects/p1");
  });

  it("draws hairlines between rows only", () => {
    render(list());
    expect(screen.getByRole("list").className.split(/\s+/)).toEqual(
      expect.arrayContaining(["divide-y", "divide-subtle"]),
    );
  });

  it("moves between rows with the arrows, Home and End, and stops at the ends", () => {
    render(list());
    screen.getByRole("button", { name: /Reels/ }).focus();
    key("ArrowDown");
    expect(document.activeElement).toBe(screen.getByRole("link", { name: /Teaser/ }));
    key("End");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Archive/ }));
    key("ArrowDown");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Archive/ }));
    key("Home");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Reels/ }));
  });

  it("leaves the arrows alone inside the trailing control", () => {
    render(list());
    const more = screen.getByRole("button", { name: "More" });
    more.focus();
    key("ArrowDown");
    expect(document.activeElement).toBe(more);
  });

  it("does not select the row when its trailing control is pressed", () => {
    const onSelect = vi.fn();
    render(list(onSelect));
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Reels/ }));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("marks the current row in words for assistive technology and with a bar", () => {
    render(list());
    const link = screen.getByRole("link", { name: /Teaser/ });
    expect(link.getAttribute("aria-current")).toBe("true");
    expect(link.closest("li")!.className).toContain("before:w-0.5");
  });
});

describe("the details of a Row", () => {
  const classes = (row: HTMLElement) => row.className.split(/\s+/);

  it("are a line of their own under the title below 1024px, in the same target", () => {
    render(<RowList aria-label="Tasks"><Row title="Grade" details="Due 4 Jan" meta="To do" onSelect={vi.fn()} /></RowList>);
    const row = screen.getByRole("button", { name: /Grade/ });
    expect(classes(row)).toEqual(expect.arrayContaining(["max-lg:flex-wrap", "pointer-coarse:min-h-11"]));
    expect(classes(screen.getByText("Due 4 Jan"))).toEqual(expect.arrayContaining(["max-lg:order-last", "max-lg:basis-full", "min-w-0"]));
  });

  it("change nothing of a row without them", () => {
    render(<RowList aria-label="Folders"><Row title="Reels" meta="3 projects" onSelect={vi.fn()} /></RowList>);
    expect(screen.getByRole("button").className).not.toContain("max-lg");
  });
});

describe("Breadcrumbs", () => {
  const deep = [
    { label: "Clients", href: "/projects" },
    { label: "Acme", href: "/projects/clients/a" },
    { label: "Spring launch", href: "/projects/folders/s" },
    { label: "Reels", href: "/projects/folders/r" },
    { label: "Teaser" },
  ];

  it("is a named navigation whose last item is the current page and not a link", () => {
    render(<Breadcrumbs items={deep.slice(3)} />);
    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(nav).getByRole("link", { name: "Reels" }).getAttribute("href")).toBe("/projects/folders/r");
    expect(within(nav).getByText("Teaser").getAttribute("aria-current")).toBe("page");
    expect(within(nav).queryByRole("link", { name: "Teaser" })).toBeNull();
  });

  it("separates with a slash that is not read out", () => {
    render(<Breadcrumbs items={deep.slice(3)} />);
    expect(screen.getByText("/").getAttribute("aria-hidden")).toBe("true");
  });

  it("folds the middle of a long path into a menu that works by keyboard", async () => {
    render(<Breadcrumbs items={deep} />);
    expect(screen.getByRole("link", { name: "Clients" })).toBeTruthy();
    expect(screen.queryByText("Acme")).toBeNull();
    const more = screen.getByRole("button", { name: "Show 2 hidden levels" });
    more.focus();
    fireEvent.keyDown(more, { key: "Enter" });
    const item = await screen.findByRole("menuitem", { name: "Acme" });
    expect(item.getAttribute("href")).toBe("/projects/clients/a");
    expect(screen.getByRole("menuitem", { name: "Spring launch" })).toBeTruthy();
  });

  it("shows a path of four whole, and nothing for an empty one", () => {
    render(<Breadcrumbs items={deep.slice(1)} />);
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    const { container } = render(<Breadcrumbs items={[]} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("UnderlineTabs", () => {
  const tabs = (
    <UnderlineTabs defaultValue="normal">
      <UnderlineTabsList aria-label="Project view">
        <UnderlineTabsTrigger value="normal">Normal</UnderlineTabsTrigger>
        <UnderlineTabsTrigger value="canvas">Canvas</UnderlineTabsTrigger>
      </UnderlineTabsList>
      <UnderlineTabsContent value="normal">Normal page</UnderlineTabsContent>
      <UnderlineTabsContent value="canvas">Canvas page</UnderlineTabsContent>
    </UnderlineTabs>
  );

  it("is a tab list whose panel is named by its tab", () => {
    render(tabs);
    expect(screen.getByRole("tablist", { name: "Project view" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Normal" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel", { name: "Normal" }).textContent).toBe("Normal page");
  });

  it("moves and selects with the arrows", async () => {
    render(tabs);
    screen.getByRole("tab", { name: "Normal" }).focus();
    key("ArrowRight");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Canvas" })));
    expect(screen.getByRole("tab", { name: "Canvas" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").textContent).toBe("Canvas page");
  });

  it("marks the active tab with the shared look: a fill and a 2px line under it", () => {
    render(tabs);
    const names = screen.getByRole("tab", { name: "Normal" }).className;
    expect(names).toContain("data-[state=active]:bg-selected");
    expect(names).toContain("data-[state=active]:after:bg-accent-text");
    expect(names).not.toContain("accent-bg");
  });
});

describe("Menu", () => {
  const menu = (onSelect = vi.fn(), onDelete = vi.fn()) => (
    <Menu>
      <MenuTrigger asChild>
        <IconButton label="Folder actions" icon={<svg />} />
      </MenuTrigger>
      <MenuContent>
        <MenuLabel>Reels</MenuLabel>
        <MenuItem onSelect={onSelect}>Rename</MenuItem>
        <MenuSeparator />
        <MenuItem destructive onSelect={onDelete}>Delete</MenuItem>
      </MenuContent>
    </Menu>
  );
  const openMenu = async () => {
    const trigger = screen.getByRole("button", { name: "Folder actions" });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    await screen.findByRole("menu");
    return trigger;
  };

  it("opens from the keyboard, moves with the arrows and selects with Enter", async () => {
    const onDelete = vi.fn();
    renderWithTooltips(menu(vi.fn(), onDelete));
    const trigger = await openMenu();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Rename" })));
    key("ArrowDown");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Delete" })));
    key("Enter");
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("closes on Escape and gives focus back to its trigger", async () => {
    renderWithTooltips(menu());
    const trigger = await openMenu();
    key("Escape");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("floats on --bg-floating behind a --border-frame edge", async () => {
    renderWithTooltips(menu());
    await openMenu();
    expect(screen.getByRole("menu").className.split(/\s+/)).toEqual(
      expect.arrayContaining(["layer-floating", "border", "border-frame", "rounded-control"]),
    );
  });
});
