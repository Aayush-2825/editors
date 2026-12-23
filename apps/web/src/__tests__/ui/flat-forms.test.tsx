import * as React from "react";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  Dialog,
  DialogContent,
  ErrorState,
  LoadMore,
  MediaGlyph,
  PageHeader,
  Select,
  Textarea,
} from "@/components/ui";
import { renderWithTooltips } from "../render";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(cleanup);

const classesOf = (element: Element) => element.getAttribute("class")!.split(" ");
const BOX = /\brounded-(?!control)|\bshadow-/;

describe("flat forms", () => {
  it("a dialog has 2px corners, an edge and no shadow", () => {
    renderWithTooltips(
      <Dialog open>
        <DialogContent flat title="New folder">
          Text
        </DialogContent>
      </Dialog>,
    );
    const dialog = screen.getByRole("dialog", { name: "New folder" });
    expect(dialog.outerHTML).not.toMatch(BOX);
    expect(dialog.className).toContain("rounded-control");
    expect(dialog.className).toContain("border-control");
  });

  it("a dialog starts at its first field, or at itself, and never at Close", () => {
    const { unmount } = renderWithTooltips(
      <Dialog open>
        <DialogContent flat title="New folder">
          <Textarea aria-label="Notes" />
        </DialogContent>
      </Dialog>,
    );
    expect(document.activeElement).toBe(screen.getByRole("textbox"));
    unmount();
    renderWithTooltips(
      <Dialog open>
        <DialogContent flat title="Delete it?">
          Text
        </DialogContent>
      </Dialog>,
    );
    expect(document.activeElement).toBe(screen.getByRole("dialog"));
  });

  it("a select and a text area share the edge and the touch height of an input", () => {
    renderWithTooltips(
      <>
        <Select aria-label="Client" defaultValue="b">
          <option value="a">A</option>
          <option value="b">B</option>
        </Select>
        <Textarea aria-label="Notes" />
      </>,
    );
    const select = screen.getByRole<HTMLSelectElement>("combobox", { name: "Client" });
    expect(select.value).toBe("b");
    for (const field of [select, screen.getByRole("textbox", { name: "Notes" })]) {
      expect(field.className).toMatch(/border-control/);
      expect(field.className).not.toMatch(BOX);
    }
    expect(select.className).toContain("pointer-coarse:min-h-11");
  });

  it("an error is words and a retry, without a box", () => {
    const onRetry = vi.fn();
    renderWithTooltips(<ErrorState flat message="Could not load this." onRetry={onRetry} />);
    const alert = screen.getByRole("alert");
    expect(alert.outerHTML).not.toMatch(/\bbg-surface\b|\brounded-(?!control)/);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("load more is flat too", () => {
    renderWithTooltips(<LoadMore flat />);
    expect(screen.getByRole("button", { name: "Load more" }).className).toContain("rounded-control");
  });

  it("a page header has flat buttons", () => {
    renderWithTooltips(
      <PageHeader flat title="Acme" primaryAction={{ label: "New project" }} secondaryActions={[{ label: "All", href: "/x" }]} />,
    );
    expect(screen.getByRole("button", { name: "New project" }).className).not.toMatch(/rounded-full/);
    expect(screen.getByRole("link", { name: "All" }).className).not.toMatch(/rounded-full/);
  });

  it.each(["client", "folder", "empty-folder", "project", "video", "planned", "image", "sound", "text", "file"] as const)("a %s without a picture is drawn, with a word and no box", (shape) => {
    const { container } = renderWithTooltips(<MediaGlyph shape={shape} label="HEIC" version={2} timecodeMs={5000} />);
    expect(screen.getByText("HEIC")).toBeTruthy();
    expect(screen.getByText("v2")).toBeTruthy();
    expect(screen.getByText("00:05")).toBeTruthy();
    expect(container.querySelector(`svg[data-glyph=${shape}]`)).toBeTruthy();
    expect(classesOf(container.firstElementChild!)).not.toContain("bg-surface");
    // An edge only when it is selected.
    const edge = classesOf(container.querySelector("[data-frame-edge]")!);
    expect(edge).not.toContain("border");
    expect(edge).toEqual(expect.arrayContaining(["group-aria-selected/media:border-2", "group-aria-selected/media:border-fg-strong"]));
    expect(container.innerHTML).not.toMatch(BOX);
  });

  it.each(["text", "file"] as const)("a %s has its type written on the page", (shape) => {
    const { container } = renderWithTooltips(<MediaGlyph shape={shape} badge="PDF" />);
    expect(container.querySelector("svg text")?.textContent).toBe("PDF");
  });
});
