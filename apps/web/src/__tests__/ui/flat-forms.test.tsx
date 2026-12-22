import * as React from "react";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  Dialog,
  DialogContent,
  ErrorState,
  LoadMore,
  PageHeader,
  PlaceholderFrame,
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

  it("a thing without a picture has the frame of one, with an icon and a word", () => {
    const { container } = renderWithTooltips(<PlaceholderFrame icon={<svg />} label="HEIC" timecodeMs={5000} />);
    expect(screen.getByText("HEIC")).toBeTruthy();
    expect(screen.getByText("00:05")).toBeTruthy();
    expect(container.querySelector("[data-frame-edge]")).toBeTruthy();
    expect(container.innerHTML).not.toMatch(BOX);
  });
});
