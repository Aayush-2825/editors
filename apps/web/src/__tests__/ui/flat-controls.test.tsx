import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { InboxIcon, PlusIcon } from "lucide-react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  Button,
  EmptyState,
  IconButton,
  Input,
  STATUS_NAMES,
  SectionHeader,
  StatusLabel,
  Toolbar,
  ToolbarItem,
  ToolbarSeparator,
} from "@/components/ui";
import { flatButtonVariants } from "@/components/ui/button";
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

const classes = (el: Element) => el.className.split(/\s+/);

describe("Button, flat", () => {
  it.each(["primary", "secondary", "ghost", "destructive"] as const)(
    "%s has the 2px radius, the flat height and a 44px touch target",
    (variant) => {
      renderWithTooltips(<Button flat variant={variant}>Save</Button>);
      const names = classes(screen.getByRole("button", { name: "Save" }));
      expect(names).toEqual(expect.arrayContaining(["rounded-control", variant === "primary" ? "h-control-cta" : "h-control-flat", "pointer-coarse:min-h-11"]));
      expect(names).not.toContain("rounded-full");
    },
  );

  it("says it is under the pointer by its edge as well as its fill, which in a drawer is the same", () => {
    renderWithTooltips(<Button flat>Save</Button>);
    expect(classes(screen.getByRole("button"))).toEqual(
      expect.arrayContaining(["border-frame", "bg-raised", "hover:bg-selected", "hover:border-fg-secondary"]),
    );
  });

  it("keeps the reason, loading and click behaviour of Button", () => {
    const onClick = vi.fn();
    renderWithTooltips(<Button flat disabledReason="Read only" onClick={onClick}>Save</Button>);
    fireEvent.click(screen.getByRole("button"));
    expect(onClick).not.toHaveBeenCalled();
    expect(screen.getByRole("button").getAttribute("aria-disabled")).toBe("true");
  });

  it("leaves a button without `flat` as it was", () => {
    renderWithTooltips(<Button>Save</Button>);
    const names = classes(screen.getByRole("button"));
    expect(names).toEqual(expect.arrayContaining(["rounded-full", "h-control", "px-4", "hover:bg-selected"]));
    expect(names).not.toContain("rounded-control");
  });
});

describe("IconButton", () => {
  it("is named by its label, hides the icon and is 44px in both directions on touch", () => {
    const onClick = vi.fn();
    renderWithTooltips(<IconButton label="New folder" icon={<PlusIcon />} onClick={onClick} />);
    const button = screen.getByRole("button", { name: "New folder" });
    expect(classes(button)).toEqual(
      expect.arrayContaining(["size-control-flat", "pointer-coarse:min-h-11", "pointer-coarse:min-w-11"]),
    );
    expect(button.querySelector("svg")?.closest('[aria-hidden="true"]')).toBeTruthy();
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("shows its name in a tooltip on keyboard focus", async () => {
    renderWithTooltips(<IconButton label="New folder" icon={<PlusIcon />} />);
    fireEvent.focus(screen.getByRole("button"));
    expect((await screen.findByRole("tooltip")).textContent).toBe("New folder");
  });

  it("shows the reason instead of the name when it is blocked", async () => {
    renderWithTooltips(<IconButton label="New folder" icon={<PlusIcon />} disabledReason="Read only" />);
    fireEvent.focus(screen.getByRole("button", { name: "New folder" }));
    expect((await screen.findByRole("tooltip")).textContent).toBe("Read only");
  });
});

describe("Input, flat", () => {
  it("has a --border-control edge, the 2px radius and a 44px touch target", () => {
    render(<Input flat aria-label="Name" />);
    const names = classes(screen.getByRole("textbox", { name: "Name" }));
    expect(names).toEqual(
      expect.arrayContaining(["border", "border-control", "rounded-control", "h-control-flat", "pointer-coarse:min-h-11"]),
    );
    expect(names).not.toContain("rounded-tile");
  });

  it("does not pass `flat` to the DOM, and leaves other inputs as they were", () => {
    render(<Input flat aria-label="A" />);
    expect(screen.getByRole("textbox").hasAttribute("flat")).toBe(false);
    cleanup();
    render(<Input aria-label="B" />);
    expect(classes(screen.getByRole("textbox"))).toEqual(expect.arrayContaining(["rounded-tile", "h-control"]));
  });
});

describe("StatusLabel", () => {
  it.each(STATUS_NAMES)("%s shows a word and an icon, never colour alone", (status) => {
    const { container } = render(<StatusLabel status={status} label="In review" />);
    expect(container.textContent).toBe("In review");
    expect(container.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
  });

  it("gives every status its own icon", () => {
    const shapes = STATUS_NAMES.map((status) => {
      const { container } = render(<StatusLabel status={status} label="x" />);
      return container.querySelector("svg")?.innerHTML;
    });
    expect(new Set(shapes).size).toBe(STATUS_NAMES.length);
  });

  it("has no fill", () => {
    const { container } = render(<StatusLabel status="urgent" label="Overdue" />);
    expect(container.innerHTML).not.toMatch(/\bbg-/);
  });
});

describe("EmptyState, flat", () => {
  it("is one line and one action without a box", () => {
    const { container } = render(
      <EmptyState flat icon={<InboxIcon />} message="Nothing here yet." action={<button type="button">New folder</button>} />,
    );
    expect(screen.getByText("Nothing here yet.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "New folder" })).toBeTruthy();
    expect((container.firstElementChild as Element).className).not.toMatch(/\b(border|bg|rounded|shadow)/);
  });

  it("leaves other empty states as they were", () => {
    const { container } = render(<EmptyState icon={<InboxIcon />} message="Nothing" />);
    expect(classes(container.firstElementChild as Element)).toEqual(
      expect.arrayContaining(["rounded-well", "border-dashed", "bg-inset"]),
    );
  });
});

describe("SectionHeader", () => {
  it("is a heading with its count beside it, and not in its name", () => {
    render(<SectionHeader title="Raw videos" count={12} />);
    expect(screen.getByRole("heading", { level: 2, name: "Raw videos" })).toBeTruthy();
    expect(screen.getByText("12")).toBeTruthy();
  });

  it("takes a level, an id, and one text action as a button or a link", () => {
    const onClick = vi.fn();
    render(<SectionHeader id="raw" level={3} title="Raw videos" action={{ label: "Upload", onClick }} />);
    expect(screen.getByRole("heading", { level: 3 }).id).toBe("raw");
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    expect(onClick).toHaveBeenCalledTimes(1);
    cleanup();
    render(<SectionHeader title="Tasks" action={{ label: "View all", href: "/tasks" }} />);
    expect(screen.getByRole("link", { name: "View all" }).getAttribute("href")).toBe("/tasks");
  });

  it("shows a count of zero", () => {
    render(<SectionHeader title="Raw videos" count={0} />);
    expect(screen.getByText("0")).toBeTruthy();
  });
});

describe("Toolbar", () => {
  const bar = (
    <Toolbar aria-label="Folder">
      <ToolbarItem><Button flat>New project</Button></ToolbarItem>
      <ToolbarSeparator />
      <ToolbarItem><IconButton label="New folder" icon={<PlusIcon />} /></ToolbarItem>
      <ToolbarItem><Button flat disabledReason="Read only">Move</Button></ToolbarItem>
    </Toolbar>
  );

  it("is a named toolbar with one tab stop", () => {
    renderWithTooltips(bar);
    expect(screen.getByRole("toolbar", { name: "Folder" })).toBeTruthy();
    expect(screen.getByRole("separator")).toBeTruthy();
    const buttons = screen.getAllByRole("button");
    fireEvent.focus(buttons[0]!);
    expect(buttons.filter((b) => b.tabIndex === 0)).toHaveLength(1);
  });

  it("moves with the arrows, Home and End, and reaches a blocked button", async () => {
    renderWithTooltips(bar);
    const [first, second, third] = screen.getAllByRole("button");
    first!.focus();
    fireEvent.keyDown(first!, { key: "ArrowRight" });
    await waitFor(() => expect(document.activeElement).toBe(second));
    fireEvent.keyDown(second!, { key: "End" });
    await waitFor(() => expect(document.activeElement).toBe(third));
    fireEvent.keyDown(third!, { key: "Home" });
    await waitFor(() => expect(document.activeElement).toBe(first));
  });
});

it("gives a link that looks like a flat button the size of one", () => {
  render(<Button flat>Shares</Button>);
  const size = [...screen.getByRole("button").classList].filter((name) => /^(h|px)-/.test(name));
  expect(size).toHaveLength(2);
  expect(flatButtonVariants({ variant: "ghost" }).split(" ")).toEqual(expect.arrayContaining(size));
});
