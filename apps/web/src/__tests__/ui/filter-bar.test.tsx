/** One chrome for the row of filters above a list: one height, one fill, one edge. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FilterBar, FormDialog, InlineSelect, Input, SectionHeader, SegmentedControl, ViewToggle } from "@/components/ui";
import { flatButtonVariants } from "@/components/ui/button";
import { renderWithTooltips } from "../render";

afterEach(cleanup);

const classes = (el: Element) => el.className.split(/\s+/);
const css = readFileSync(path.resolve(import.meta.dirname, "../../styles/theme.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const block = (start: string) => css.slice(css.indexOf(start)).match(/\{([^}]*)\}/)?.[1] ?? "";
const EDGE = ["border", "border-control", "bg-inset", "h-control-flat"];

describe("FilterBar", () => {
  it("makes every flat control in it 36px high, and 44px in the console", () => {
    render(<FilterBar data-testid="bar">x</FilterBar>);
    expect(classes(screen.getByTestId("bar"))).toEqual(expect.arrayContaining(["filter-bar", "flex-wrap"]));
    expect(css).toMatch(/--toolbar-h:\s*36px;/);
    expect(block("@utility filter-bar")).toMatch(/--control-h-flat:\s*var\(--toolbar-h\);/);
    expect(block('[data-density="console"] {')).toMatch(/--toolbar-h:\s*44px;/);
  });

  it("has a field, a filter and a toggle with the same height, fill and edge, 44px on touch", () => {
    renderWithTooltips(
      <FilterBar>
        <Input flat type="search" aria-label="Search" />
        <InlineSelect field label="Status" value="all" options={[{ value: "all", label: "All statuses" }]} onChange={vi.fn()} />
        <SegmentedControl aria-label="Show" value="a" options={[{ value: "a", label: "A" }, { value: "b", label: "B" }]} onChange={vi.fn()} />
        <ViewToggle value="grid" onChange={vi.fn()} />
      </FilterBar>,
    );
    const select = screen.getByRole("combobox", { name: "Status" });
    expect(classes(screen.getByRole("searchbox"))).toEqual(expect.arrayContaining([...EDGE, "rounded-control", "pointer-coarse:min-h-11"]));
    expect(classes(select.parentElement!)).toEqual(expect.arrayContaining([...EDGE, "rounded-control", "pointer-coarse:min-h-11"]));
    // The select covers the edge too, so that all 44px answer to a finger.
    expect(classes(select)).toContain("cover-edge");
    expect(classes(screen.getByRole("radio", { name: "B" }))).toEqual(expect.arrayContaining(["border", "border-frame", "bg-inset", "h-control-flat", "pointer-coarse:min-h-11"]));
    expect(classes(screen.getByRole("button", { name: "List" }))).toEqual(
      expect.arrayContaining(["border", "border-frame", "bg-inset", "size-control-flat", "pointer-coarse:min-h-11"]),
    );
  });

  it("keeps a filter as text where it stands in a row", () => {
    renderWithTooltips(<InlineSelect label="Status" value="a" options={[{ value: "a", label: "A" }]} onChange={vi.fn()} />);
    expect(classes(screen.getByRole("combobox").parentElement!)).toContain("border-transparent");
  });
});

describe("button hierarchy", () => {
  it("gives a secondary button the fill of controls and a hairline, and only the primary one the accent", () => {
    const secondary = flatButtonVariants({ variant: "secondary" }).split(/\s+/);
    expect(secondary).toEqual(expect.arrayContaining(["border", "border-frame", "bg-raised"]));
    for (const variant of ["secondary", "ghost", "destructive"] as const) {
      expect(flatButtonVariants({ variant })).not.toContain("accent-bg");
    }
  });

  it("draws the command of a section, and Cancel in a dialog, as secondary", () => {
    renderWithTooltips(<SectionHeader title="Raw" action={{ label: "Upload", onClick: vi.fn() }} />);
    expect(classes(screen.getByRole("button", { name: "Upload" }))).toEqual(expect.arrayContaining(["border-frame", "bg-raised"]));
    cleanup();
    renderWithTooltips(<FormDialog title="New folder" submitLabel="Create" onSubmit={vi.fn()} onClose={vi.fn()} />);
    expect(classes(screen.getByRole("button", { name: "Cancel" }))).toEqual(expect.arrayContaining(["border-frame", "bg-raised"]));
    expect(classes(screen.getByRole("button", { name: "Create" }))).toContain("bg-accent-bg");
  });
});

describe("words and figures", () => {
  it("widens the narrow space of the typeface everywhere, form controls included, but not in mono", () => {
    // Its space is 0.17em, which at 13px reads as none.
    expect(css).toMatch(/--word-gap:\s*0\.1em;/);
    expect(block("*,\n  ::before,\n  ::after,\n  ::placeholder {".replace(/\n/g, css.includes("\r\n") ? "\r\n" : "\n"))).toMatch(/word-spacing:\s*var\(--word-gap\);/);
    expect(css).toMatch(/\.font-mono,\s*code,\s*kbd,\s*pre\s*\{\s*--word-gap:\s*0em;/);
  });

  it("sets no tracking on text and gives every figure the same width", () => {
    const body = block("\n  body {".replace(/\n/, css.includes("\r\n") ? "\r\n" : "\n"));
    expect(body).toMatch(/letter-spacing:\s*normal;/);
    expect(body).toMatch(/font-variant-numeric:\s*tabular-nums;/);
    expect(body).toMatch(/-webkit-font-smoothing:\s*antialiased;/);
  });
});
