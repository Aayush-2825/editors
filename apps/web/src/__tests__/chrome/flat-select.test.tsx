/** Choices open the app's own flat list, not the system's (fix/ui-chrome). */
import * as React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InlineSelect } from "@/components/ui/inline-select";

afterEach(cleanup);

const view = (onChange = vi.fn()) => {
  render(
    <InlineSelect
      label="Status"
      value="todo"
      onChange={onChange}
      options={[
        { value: "", label: "All" },
        { value: "todo", label: "To do" },
        { value: "done", label: "Done", blocked: "set by review" },
      ]}
    />,
  );
  return onChange;
};
const open = () => fireEvent.keyDown(screen.getByRole("combobox", { name: "Status" }), { key: "Enter" });

describe("InlineSelect", () => {
  it("has no native select, and opens a flat list from the keyboard", () => {
    view();
    expect(document.querySelector("select option:not([value=''])")?.closest("select")?.getAttribute("aria-hidden") ?? "true").toBe("true");
    expect(screen.getByRole("combobox", { name: "Status" }).tagName).toBe("BUTTON");
    open();
    const list = screen.getByRole("listbox");
    expect(list.className).toContain("rounded-control");
    expect(list.className).toContain("layer-floating");
    expect(screen.getByRole("option", { name: "Done (set by review)" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("answers with the value of the row chosen, an empty one too", () => {
    const onChange = view();
    open();
    fireEvent.keyDown(screen.getByRole("option", { name: "All" }), { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("");
  });
});
