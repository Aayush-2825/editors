import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DataTable, type DataTableColumn } from "@/components/ui";

afterEach(cleanup);

interface Item {
  id: string;
  name: string;
}
const ITEMS: Item[] = ["Alpha", "Beta", "Gamma"].map((name) => ({ id: name, name }));
const pressed = vi.fn();
const COLUMNS: DataTableColumn<Item>[] = [
  { id: "name", header: "Name", cell: ({ name }) => <a href={`#${name}`}>{name}</a> },
  { id: "act", header: "Actions", cell: ({ name }) => <button onClick={pressed}>{`Act on ${name}`}</button> },
];
const table = (rows: Item[], onRowActivate?: (row: Item) => void) => (
  <DataTable caption="Things" columns={COLUMNS} rows={rows} getRowId={({ id }) => id} onRowActivate={onRowActivate} />
);
const rowOf = (name: string) => screen.getByText(name).closest("tr")!;
const stops = () => screen.getAllByRole("row").filter((row) => row.tabIndex === 0);

describe("a table whose rows open", () => {
  const onActivate = vi.fn();
  beforeEach(() => vi.clearAllMocks());

  it("is a grid, and Enter on a row opens it", () => {
    render(table(ITEMS, onActivate));
    expect(screen.getByRole("grid", { name: "Things" })).toBeTruthy();
    fireEvent.keyDown(rowOf("Beta"), { key: "Enter" });
    expect(onActivate).toHaveBeenCalledWith(ITEMS[1]);
  });

  it("leaves the keys of what stands in a cell alone", () => {
    render(table(ITEMS, onActivate));
    for (const control of [screen.getByRole("link", { name: "Beta" }), screen.getByRole("button", { name: "Act on Beta" })]) {
      control.focus();
      for (const key of ["Enter", "ArrowDown", "ArrowUp", "Home", "End"]) {
        // `true` is: nobody stopped it, so the browser does with it what it does.
        expect(fireEvent.keyDown(control, { key }), key).toBe(true);
        expect(document.activeElement).toBe(control);
      }
    }
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("leaves shortcuts with a modifier to the browser", () => {
    render(table(ITEMS, onActivate));
    expect(fireEvent.keyDown(rowOf("Alpha"), { key: "ArrowDown", metaKey: true })).toBe(true);
  });

  it("keeps one row in the tab order: the last that had the focus", () => {
    const { rerender } = render(table(ITEMS, onActivate));
    expect(stops()).toEqual([rowOf("Alpha")]);
    rowOf("Alpha").focus();
    fireEvent.keyDown(rowOf("Alpha"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(rowOf("Beta"));
    expect(stops()).toEqual([rowOf("Beta")]);
    fireEvent.keyDown(rowOf("Beta"), { key: "End" });
    expect(stops()).toEqual([rowOf("Gamma")]);
    // It has left the list; the table can still be reached.
    rerender(table(ITEMS.slice(0, 2), onActivate));
    expect(stops()).toEqual([rowOf("Alpha")]);
  });
});

it("is a table to be read when its rows open nothing: no row takes the focus", () => {
  render(table(ITEMS));
  expect(screen.getByRole("table", { name: "Things" })).toBeTruthy();
  expect(rowOf("Alpha").hasAttribute("tabindex")).toBe(false);
});
