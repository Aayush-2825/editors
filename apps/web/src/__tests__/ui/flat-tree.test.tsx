import * as React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodecIcon } from "@/components/icons/codec-icons";
import { Tree, type TreeNode } from "@/components/ui";

afterEach(cleanup);

const NODES: TreeNode[] = [
  {
    id: "acme",
    label: "Acme",
    children: [
      { id: "spring", label: "Spring launch", children: [{ id: "teaser", label: "Teaser" }] },
      { id: "autumn", label: "Autumn", children: [] },
    ],
  },
  { id: "bolt", label: "Bolt", hasChildren: true },
  { id: "cove", label: "Cove" },
];

interface HostProps {
  nodes?: TreeNode[];
  open?: string[];
  selectedId?: string;
  onSelect?: (node: TreeNode) => void;
  onToggle?: (id: string, expanded: boolean) => void;
}

function Host({ nodes = NODES, open = [], onToggle, ...rest }: HostProps) {
  const [expanded, setExpanded] = React.useState(new Set(open));
  return (
    <Tree
      aria-label="Clients"
      nodes={nodes}
      expandedIds={expanded}
      onToggle={(id, next) => {
        onToggle?.(id, next);
        setExpanded((prev) => {
          const copy = new Set(prev);
          if (next) copy.add(id);
          else copy.delete(id);
          return copy;
        });
      }}
      {...rest}
    />
  );
}

const item = (name: string) => screen.getByRole("treeitem", { name });
const names = () => screen.getAllByRole("treeitem").map((el) => el.getAttribute("aria-label"));
const focused = () => document.activeElement?.getAttribute("aria-label");
const press = (key: string, init = {}) => fireEvent.keyDown(document.activeElement!, { key, ...init });

describe("Tree: roles", () => {
  it("is a named tree that says level, place and state of every row", () => {
    render(<Host open={["acme", "spring"]} selectedId="teaser" />);
    expect(screen.getByRole("tree", { name: "Clients" })).toBeTruthy();
    expect(names()).toEqual(["Acme", "Spring launch", "Teaser", "Autumn", "Bolt", "Cove"]);
    const attrs = (name: string) =>
      ["aria-level", "aria-posinset", "aria-setsize", "aria-expanded", "aria-selected"].map((a) => item(name).getAttribute(a));
    expect(attrs("Acme")).toEqual(["1", "1", "3", "true", "false"]);
    expect(attrs("Teaser")).toEqual(["3", "1", "1", null, "true"]);
    expect(attrs("Bolt")).toEqual(["1", "2", "3", "false", "false"]);
  });

  it("gives no expanded state to a folder known to be empty", () => {
    render(<Host open={["acme"]} />);
    expect(item("Autumn").getAttribute("aria-expanded")).toBeNull();
  });

  it("indents one step for each level", () => {
    render(<Host open={["acme", "spring"]} />);
    const indent = (name: string) => item(name).style.paddingInlineStart;
    expect(indent("Acme")).toBe("calc(var(--tree-indent) * 0)");
    expect(indent("Spring launch")).toBe("calc(var(--tree-indent) * 1)");
    expect(indent("Teaser")).toBe("calc(var(--tree-indent) * 2)");
  });

  it("is a link when the node has an address", () => {
    render(<Host nodes={[{ id: "p", label: "Teaser", href: "/projects/p" }]} selectedId="p" />);
    expect(item("Teaser").tagName).toBe("A");
    expect(item("Teaser").getAttribute("href")).toBe("/projects/p");
    expect(item("Teaser").getAttribute("aria-current")).toBe("page");
  });

  it("marks the selected row with a bar as well as a fill", () => {
    render(<Host selectedId="cove" />);
    expect(item("Cove").className).toContain("before:w-0.5");
    expect(item("Bolt").className).not.toContain("before:w-0.5");
  });

  it("has 28px rows that grow to 44px on touch", () => {
    render(<Host />);
    expect(item("Acme").className.split(/\s+/)).toEqual(
      expect.arrayContaining(["min-h-tree-row", "pointer-coarse:min-h-11"]),
    );
  });
});

describe("Tree: keyboard", () => {
  it("has one tab stop: the selected row, or the first", () => {
    render(<Host selectedId="cove" />);
    const stops = () => screen.getAllByRole("treeitem").filter((el) => el.tabIndex === 0);
    expect(stops()).toEqual([item("Cove")]);
    cleanup();
    render(<Host />);
    expect(stops()).toEqual([item("Acme")]);
  });

  it("moves over the visible rows with Up, Down, Home and End, and stops at the ends", () => {
    render(<Host open={["acme"]} />);
    item("Acme").focus();
    press("ArrowUp");
    expect(focused()).toBe("Acme");
    press("ArrowDown");
    expect(focused()).toBe("Spring launch");
    press("End");
    expect(focused()).toBe("Cove");
    press("ArrowDown");
    expect(focused()).toBe("Cove");
    press("ArrowUp");
    expect(focused()).toBe("Bolt");
    press("Home");
    expect(focused()).toBe("Acme");
  });

  it("opens with Right, then goes to the first child, and does nothing on a leaf", () => {
    render(<Host />);
    item("Acme").focus();
    press("ArrowRight");
    expect(item("Acme").getAttribute("aria-expanded")).toBe("true");
    expect(focused()).toBe("Acme");
    press("ArrowRight");
    expect(focused()).toBe("Spring launch");
    item("Cove").focus();
    press("ArrowRight");
    expect(focused()).toBe("Cove");
  });

  it("closes with Left, or goes to the parent from a leaf or a closed folder", () => {
    render(<Host open={["acme", "spring"]} />);
    item("Teaser").focus();
    press("ArrowLeft");
    expect(focused()).toBe("Spring launch");
    press("ArrowLeft");
    expect(item("Spring launch").getAttribute("aria-expanded")).toBe("false");
    expect(focused()).toBe("Spring launch");
    press("ArrowLeft");
    expect(focused()).toBe("Acme");
  });

  it.each(["Enter", " "])("chooses the row with %j", (name) => {
    const onSelect = vi.fn();
    render(<Host onSelect={onSelect} />);
    item("Cove").focus();
    press(name);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0]![0]).toMatchObject({ id: "cove" });
  });

  it("jumps to the next row that starts with a typed letter, and wraps", () => {
    render(<Host open={["acme"]} />);
    item("Acme").focus();
    press("a");
    expect(focused()).toBe("Autumn");
    press("A");
    expect(focused()).toBe("Acme");
  });

  it("leaves browser shortcuts alone", () => {
    render(<Host />);
    item("Acme").focus();
    expect(press("ArrowRight", { altKey: true })).toBe(true);
    expect(press("b", { ctrlKey: true })).toBe(true);
    expect(focused()).toBe("Acme");
    expect(item("Acme").getAttribute("aria-expanded")).toBe("false");
  });
});

describe("Tree: pointer and lazy levels", () => {
  it("opens from the chevron without choosing the row", () => {
    const onSelect = vi.fn();
    const onToggle = vi.fn();
    render(<Host onSelect={onSelect} onToggle={onToggle} />);
    fireEvent.click(item("Acme").querySelector("[data-tree-toggle]")!);
    expect(onToggle).toHaveBeenCalledWith("acme", true);
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(item("Acme"));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("does not follow the link when its chevron is pressed", () => {
    render(<Host nodes={[{ id: "a", label: "Acme", href: "/a", hasChildren: true }]} />);
    expect(fireEvent.click(item("Acme").querySelector("[data-tree-toggle]")!)).toBe(false);
  });

  it("asks for an unknown level, is busy until it comes, then shows it", () => {
    const onToggle = vi.fn();
    const { rerender } = render(<Host onToggle={onToggle} />);
    item("Bolt").focus();
    press("ArrowRight");
    expect(onToggle).toHaveBeenCalledWith("bolt", true);
    expect(item("Bolt").getAttribute("aria-busy")).toBe("true");
    press("ArrowRight");
    expect(focused()).toBe("Bolt");
    rerender(
      <Host nodes={NODES.map((n) => (n.id === "bolt" ? { ...n, children: [{ id: "x", label: "Promo" }] } : n))} />,
    );
    expect(item("Bolt").getAttribute("aria-busy")).toBeNull();
    press("ArrowRight");
    expect(focused()).toBe("Promo");
  });

  it("keeps a tab stop when the focused row goes away", () => {
    const { rerender } = render(<Host />);
    item("Cove").focus();
    rerender(<Host nodes={NODES.slice(0, 2)} />);
    expect(screen.getAllByRole("treeitem").filter((el) => el.tabIndex === 0)).toEqual([item("Acme")]);
  });
});

describe("Tree: codec icons", () => {
  const folder = <CodecIcon name="folder" />;
  const nodes: TreeNode[] = [{ id: "a", label: "Acme", href: "/a", icon: folder, children: [{ id: "b", label: "Brand", href: "/b", icon: folder }] }];

  it("makes each row the group its icon lights and moves with", () => {
    render(<Host nodes={nodes} open={["a"]} />);
    for (const row of screen.getAllByRole("treeitem")) expect(row.className.split(" ")).toContain("group/ic");
  });

  it("keeps the closed folder on an expanded current row, whose flap stays tipped to say it is open", () => {
    render(<Host nodes={nodes} open={["a"]} selectedId="a" />);
    const row = item("Acme");
    expect([row.getAttribute("aria-expanded"), row.getAttribute("aria-current")]).toEqual(["true", "page"]);
    expect(row.querySelector("[data-codec-icon]")!.getAttribute("data-codec-icon")).toBe("folder");
    expect(row.querySelector("[data-codec-icon]")!.getAttribute("class")!.split(" ")).not.toContain("size-4");
  });
});
