import * as React from "react";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MediaGrid, MediaItem, ThumbnailFrame, ViewToggle, type ViewMode } from "@/components/ui";
import { renderWithTooltips } from "../render";

beforeAll(() => {
  // Tooltips and the checkbox measure themselves; jsdom has no ResizeObserver.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const key = (name: string) => fireEvent.keyDown(document.activeElement!, { key: name });
const names = ["A", "B", "C", "D", "E", "F", "G"];

/** jsdom has no layout: put the items in rows of `columns`. */
function layOut(columns: number) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const at = [...document.querySelectorAll("[data-media-target]")].indexOf(this);
    return new DOMRect(0, Math.floor(at / columns) * 100, 100, 100);
  });
}

describe("MediaGrid and MediaItem", () => {
  const grid = (onOpen = vi.fn()) => (
    <MediaGrid aria-label="Edited">
      <MediaItem
        picture={<ThumbnailFrame flat src="/a.jpg" />}
        title="Teaser"
        lines={["Fifteen seconds for the launch", "In review"]}
        href="/review/1"
        trailing={<button type="button">More</button>}
      />
      <MediaItem picture={<ThumbnailFrame flat />} title="Trailer" onOpen={onOpen} />
    </MediaGrid>
  );

  it("is a named list whose items are links or buttons, named by their text", () => {
    renderWithTooltips(grid());
    const items = within(screen.getByRole("list", { name: "Edited" })).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    const link = within(items[0]!).getByRole("link", { name: /^Teaser/ });
    expect(link.getAttribute("href")).toBe("/review/1");
    expect(link.textContent).toContain("Fifteen seconds for the launch");
    expect(within(items[1]!).getByRole("button", { name: /Trailer/ })).toBeTruthy();
  });

  it("keeps the picture out of the name, also when there is no image", () => {
    renderWithTooltips(
      <MediaGrid aria-label="Raw">
        <MediaItem picture={<ThumbnailFrame flat timecodeMs={5000} />} title="Clip" lines={["1.2 GB"]} onOpen={vi.fn()} />
      </MediaGrid>,
    );
    // A browser puts a space between the lines; jsdom, without layout, does not.
    expect(screen.getByRole("button", { name: /^Clip ?1\.2 GB$/ })).toBeTruthy();
  });

  it("keeps its controls outside the link, so that neither triggers the other", () => {
    const onOpen = vi.fn();
    renderWithTooltips(
      <MediaGrid aria-label="Raw">
        <MediaItem picture={null} title="Clip" onOpen={onOpen} trailing={<button type="button">More</button>} />
      </MediaGrid>,
    );
    const more = screen.getByRole("button", { name: "More" });
    expect(more.closest("[data-media-target]")).toBeNull();
    fireEvent.click(more);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Clip" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("has columns by width, and no box around a picture", () => {
    const { container } = renderWithTooltips(grid());
    expect(screen.getByRole("list").className).toContain("grid-cols-media");
    expect(container.innerHTML).not.toMatch(/\b(rounded-(?!control)|shadow-)/);
  });

  it("moves by item sideways, by row up and down, and to the ends", () => {
    renderWithTooltips(
      <MediaGrid aria-label="Raw">
        {names.map((name) => (
          <MediaItem key={name} picture={null} title={name} onOpen={vi.fn()} />
        ))}
      </MediaGrid>,
    );
    layOut(3);
    const at = () => document.activeElement!.textContent;
    screen.getByRole("button", { name: "A" }).focus();
    const walk = (...keys: string[]) => keys.map((k) => (key(k), at()));
    expect(walk("ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp")).toEqual(["B", "E", "D", "A"]);
    expect(walk("ArrowUp", "ArrowLeft")).toEqual(["A", "A"]);
    expect(walk("End", "ArrowDown", "ArrowRight", "Home")).toEqual(["G", "G", "G", "A"]);
  });

  it("goes down into a last row that is shorter", () => {
    renderWithTooltips(
      <MediaGrid aria-label="Raw">
        {names.map((name) => (
          <MediaItem key={name} picture={null} title={name} onOpen={vi.fn()} />
        ))}
      </MediaGrid>,
    );
    layOut(3);
    screen.getByRole("button", { name: "F" }).focus();
    key("ArrowDown");
    expect(document.activeElement!.textContent).toBe("G");
  });

  it("leaves the arrows alone inside a control of an item", () => {
    renderWithTooltips(grid());
    const more = screen.getByRole("button", { name: "More" });
    more.focus();
    key("ArrowRight");
    expect(document.activeElement).toBe(more);
  });

  describe("with selection", () => {
    function Host({ onOpen = () => {} }: { onOpen?: () => void }) {
      const [selected, setSelected] = React.useState<string[]>(["A"]);
      return (
        <MediaGrid aria-label="Raw" selectable>
          {["A", "B"].map((name) => (
            <MediaItem
              key={name}
              picture={null}
              title={name}
              onOpen={onOpen}
              selected={selected.includes(name)}
              onSelectedChange={(on) => setSelected((s) => (on ? [...s, name] : s.filter((n) => n !== name)))}
            />
          ))}
        </MediaGrid>
      );
    }
    const row = (name: string) => screen.getByRole("button", { name }).closest('[role="row"]')!;

    it("is a grid that says what is selected", () => {
      renderWithTooltips(<Host />);
      expect(screen.getByRole("grid", { name: "Raw" }).getAttribute("aria-multiselectable")).toBe("true");
      expect(row("A").getAttribute("aria-selected")).toBe("true");
      expect(row("B").getAttribute("aria-selected")).toBe("false");
    });

    it("shows it with a check and a 2px bar, not by colour alone", () => {
      renderWithTooltips(<Host />);
      expect(screen.getByRole("checkbox", { name: "Select A" }).getAttribute("aria-checked")).toBe("true");
      expect(row("A").querySelector("[data-selection-bar]")!.className).toMatch(/\bh-0\.5\b.*\bbg-fg-strong\b/);
      expect(row("B").querySelector("[data-selection-bar]")!.className).not.toMatch(/\bbg-fg-strong\b/);
    });

    it("changes with the checkbox, and with Space on the item, which does not open it", () => {
      const onOpen = vi.fn();
      renderWithTooltips(<Host onOpen={onOpen} />);
      fireEvent.click(screen.getByRole("checkbox", { name: "Select B" }));
      expect(row("B").getAttribute("aria-selected")).toBe("true");
      screen.getByRole("button", { name: "B" }).focus();
      expect(key(" ")).toBe(false);
      expect(row("B").getAttribute("aria-selected")).toBe("false");
      expect(onOpen).not.toHaveBeenCalled();
    });
  });

  it("offers no selection to an item that cannot be selected", () => {
    renderWithTooltips(
      <MediaGrid aria-label="Raw" selectable>
        <MediaItem picture={null} title="Locked" onOpen={vi.fn()} />
      </MediaGrid>,
    );
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("row").getAttribute("aria-selected")).toBeNull();
  });
});

describe("ThumbnailFrame, flat", () => {
  it("has no radius and no pill, with its badges in place", () => {
    const { container } = renderWithTooltips(<ThumbnailFrame flat src="/a.jpg" version={2} timecodeMs={125_000} />);
    expect(container.innerHTML).not.toMatch(/\brounded/);
    expect(screen.getByText("v2")).toBeTruthy();
    expect(screen.getByText("02:05")).toBeTruthy();
  });

  it("leaves other frames as they were", () => {
    const { container } = renderWithTooltips(<ThumbnailFrame src="/a.jpg" />);
    expect((container.firstElementChild as Element).className).toContain("rounded-tile");
  });
});

describe("ViewToggle", () => {
  function Host({ onChange = () => {} }: { onChange?: (view: ViewMode) => void }) {
    const [view, setView] = React.useState<ViewMode>("list");
    return (
      <ViewToggle
        value={view}
        onChange={(next) => {
          onChange(next);
          setView(next);
        }}
      />
    );
  }
  const button = (name: string) => screen.getByRole("button", { name });

  it("is a named pair, Grid and List, that says which is on", () => {
    renderWithTooltips(<Host />);
    expect(within(screen.getByRole("group", { name: "View" })).getAllByRole("button")).toHaveLength(2);
    expect(button("List").getAttribute("aria-pressed")).toBe("true");
    expect(button("Grid").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button("Grid"));
    expect(button("List").getAttribute("aria-pressed")).toBe("false");
    expect(button("Grid").getAttribute("aria-pressed")).toBe("true");
  });

  it("marks the active one with a line, not colour alone", () => {
    renderWithTooltips(<Host />);
    expect(button("List").className).toContain("after:h-0.5");
    expect(button("Grid").className).not.toContain("after:h-0.5");
  });

  it("says nothing when the active one is pressed again", () => {
    const onChange = vi.fn();
    renderWithTooltips(<Host onChange={onChange} />);
    fireEvent.click(button("List"));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(button("Grid"));
    expect(onChange.mock.calls).toEqual([["grid"]]);
  });
});
