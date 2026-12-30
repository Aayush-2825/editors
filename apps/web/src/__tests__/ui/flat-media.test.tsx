import { readFileSync } from "node:fs";
import path from "node:path";
import * as React from "react";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { InlineLabel, InlineSelect, MediaGlyph, MediaGrid, MediaItem, MenuItem, ThumbnailFrame, ViewToggle, type ViewMode } from "@/components/ui";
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

const classes = (el: Element) => el.className.split(/\s+/);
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
        lines={["Fifteen seconds for the launch"]}
        href="/review/1"
        menu={<MenuItem>Rename</MenuItem>}
        meta={[<button key="s" type="button">In review</button>, <InlineLabel key="e" label="Editor" text="Asha" person />]}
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
        <MediaItem picture={null} title="Clip" onOpen={onOpen} menu={<MenuItem>Rename</MenuItem>} meta={[<button key="s" type="button">Backlog</button>]} />
      </MediaGrid>,
    );
    for (const name of ["Actions for Clip", "Backlog"]) {
      const control = screen.getByRole("button", { name });
      expect(control.closest("[data-media-target]")).toBeNull();
      fireEvent.click(control);
    }
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Clip" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("has one compact icon button for its menu, in the line of the title", async () => {
    renderWithTooltips(grid());
    const trigger = screen.getByRole("button", { name: "Actions for Teaser" });
    expect(trigger.textContent).toBe("");
    expect(classes(trigger)).toContain("size-control-flat");
    expect(classes(trigger).filter((name) => /^border/.test(name))).toEqual([]);
    expect(screen.queryByRole("button", { name: "Actions for Trailer" })).toBeNull();
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(await screen.findByRole("menuitem", { name: "Rename" })).toBeTruthy();
  });

  it("shows each piece of metadata as its own item, not as one string", () => {
    renderWithTooltips(grid());
    const meta = document.querySelector("[data-media-meta]")!;
    expect(meta.children).toHaveLength(2);
    expect(meta.textContent).not.toContain("·");
    expect(screen.getByRole("link", { name: /^Teaser/ }).textContent).not.toContain("In review");
  });

  it("puts the pieces under one another, each starting where the title does", () => {
    const pick = (label: string) => (
      <InlineSelect label={label} value="a" onChange={vi.fn()} options={[{ value: "a", label: "A" }]} />
    );
    renderWithTooltips(
      <MediaGrid aria-label="Edited">
        <MediaItem picture={null} title="Teaser" href="/a" meta={[pick("Status"), pick("Editor")]} />
      </MediaGrid>,
    );
    const meta = document.querySelector("[data-media-meta]")!;
    expect(classes(meta)).toEqual(expect.arrayContaining(["flex-col", "items-start"]));
    for (const piece of meta.children) expect(classes(piece)).toContain("has-[select]:-ml-1");
  });

  it("steps the lines under the title down in size and colour", () => {
    renderWithTooltips(grid());
    const line = screen.getByText("Fifteen seconds for the launch");
    expect(classes(line)).toEqual(expect.arrayContaining(["text-caption", "text-fg-muted"]));
  });

  it("gives the whole name of an item whose title is cut short", () => {
    renderWithTooltips(grid());
    expect(classes(screen.getByTitle("Teaser"))).toContain("truncate");
  });

  it("keeps the focus ring clear of the text, all of it", () => {
    renderWithTooltips(grid());
    const link = screen.getByRole("link", { name: /^Teaser/ });
    expect(classes(link)).toEqual(expect.arrayContaining(["outline-offset-4", "pb-1", "row-span-3"]));
  });

  it("has columns by width, and no box around a picture", () => {
    const { container } = renderWithTooltips(grid());
    expect(screen.getByRole("list").className).toContain("grid-cols-media");
    // Wide enough for a name and a status, and never more than four of them.
    const css = readFileSync(path.resolve(import.meta.dirname, "../../styles/theme.css"), "utf8");
    expect(css).toContain("repeat(auto-fill, minmax(min(max(280px, (100% - 48px) / 4), 100%), 1fr))");
    expect(container.innerHTML).not.toMatch(/\b(rounded-(?!control|full)|shadow-)/);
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
    const more = screen.getByRole("button", { name: "In review" });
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
              picture={<ThumbnailFrame flat src={`/${name}.jpg`} />}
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

    it("shows it with a check and an edge around the whole picture, not by colour alone", () => {
      renderWithTooltips(<Host />);
      expect(screen.getByRole("checkbox", { name: "Select A" }).getAttribute("aria-checked")).toBe("true");
      expect(classes(row("A"))).toContain("group/media");
      expect(classes(row("A").querySelector("[data-frame-edge]")!)).toEqual(
        expect.arrayContaining(["inset-0", "group-aria-selected/media:border-2", "group-aria-selected/media:border-fg-strong"]),
      );
    });

    it("gives the checkbox a 44px slot on touch, all of which works", () => {
      renderWithTooltips(<Host />);
      const slot = screen.getByRole("checkbox", { name: "Select B" }).closest("label")!;
      expect(classes(slot)).toEqual(expect.arrayContaining(["pointer-coarse:min-h-11", "pointer-coarse:min-w-11"]));
      fireEvent.click(slot);
      expect(row("B").getAttribute("aria-selected")).toBe("true");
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
  const frame = () =>
    renderWithTooltips(<ThumbnailFrame flat src="/a.jpg" version={2} timecodeMs={125_000} />).container.firstElementChild!;

  it("stands out from the page: a surface step and a hairline, stronger on hover, without a shadow", () => {
    const root = frame();
    expect(classes(root)).toContain("bg-surface");
    expect(classes(root)).not.toContain("bg-media-stage");
    expect(classes(root.querySelector("[data-frame-edge]")!)).toEqual(
      expect.arrayContaining(["absolute", "inset-0", "border", "border-frame", "group-hover/media:border-control"]),
    );
    expect(root.outerHTML).not.toMatch(/\b(shadow|ring)-|\brounded-(?!control)/);
  });

  it.each([
    ["v2", ["top-2", "left-2"]],
    ["02:05", ["right-2", "bottom-2"]],
  ])("keeps %s inside the picture, on a scrim", (text, place) => {
    const root = frame();
    const badge = screen.getByText(text);
    expect(root.contains(badge)).toBe(true);
    expect(classes(badge)).toEqual(expect.arrayContaining(["absolute", "bg-scrim", "rounded-control", ...place]));
  });

  it.each([
    ["missing", undefined, "No preview"],
    ["failed", "failed", "Failed"],
    ["processing", "processing", "Processing"],
  ] as const)("shows the icon of a video in a quiet frame when the picture is %s", (_name, state, word) => {
    const { container } = renderWithTooltips(<ThumbnailFrame flat src={null} state={state} version={2} />);
    expect(container.querySelector("svg[data-glyph=video]")).toBeTruthy();
    expect(screen.getByText(word)).toBeTruthy();
    expect(screen.getByText("v2")).toBeTruthy();
    expect(classes(container.firstElementChild!)).toContain("bg-surface");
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

  it("does not get darker under the pointer when it is on", () => {
    renderWithTooltips(<ViewToggle value="grid" onChange={vi.fn()} />);
    const on = classes(screen.getByRole("button", { name: "Grid" }));
    expect(on).toContain("hover:bg-selected");
    expect(on).not.toContain("hover:bg-raised");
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

describe("the tonal cards of a project", () => {
  afterEach(() => expect(vi.mocked(console.error)).not.toHaveBeenCalled());
  beforeEach(() => void vi.spyOn(console, "error"));

  it("is a video card: its text, two lines of description, and a last row under a hairline", () => {
    renderWithTooltips(
      <MediaGrid aria-label="Edited">
        <MediaItem tonal picture={<ThumbnailFrame flat />} title="Teaser" href="/r/1" lines={["Due 4 Jan"]} note="Fast cuts" meta={[<span key="s">In review</span>]} />
      </MediaGrid>,
    );
    const card = screen.getByRole("listitem");
    expect(card.hasAttribute("data-tonal-panel")).toBe(true);
    expect(classes(card)).toContain("grid-rows-media-card");
    expect(classes(screen.getByText("Fast cuts"))).toContain("line-clamp-2");
    expect(classes(card.querySelector("[data-media-meta]")!)).toEqual(expect.arrayContaining(["border-t", "justify-between"]));
    expect(screen.getByRole("link", { name: /^Teaser/ }).getAttribute("href")).toBe("/r/1");
  });

  it("opens a folder, selects it with the space bar and moves between folders with the arrows", () => {
    layOut(2);
    const open = vi.fn();
    const select = vi.fn();
    renderWithTooltips(
      <MediaGrid aria-label="Raw folders" compact selectable>
        <MediaItem tonal picture={<MediaGlyph shape="folder" />} title="Day 1" lines={["4 files"]} onOpen={open} selected={false} onSelectedChange={select} menu={<MenuItem>Rename</MenuItem>} />
        <MediaItem tonal picture={<MediaGlyph shape="empty-folder" />} title="Day 2" lines={["Empty"]} onOpen={open} selected onSelectedChange={select} />
      </MediaGrid>,
    );
    expect(classes(screen.getByRole("grid", { name: "Raw folders" }))).toContain("grid-cols-folders");
    const first = screen.getByRole("button", { name: /^Day 1/ });
    fireEvent.click(first);
    expect(open).toHaveBeenCalledTimes(1);
    first.focus();
    key(" ");
    expect(select).toHaveBeenCalledWith(true);
    key("ArrowRight");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Day 2/ }));
    expect(screen.getAllByRole("row").map((row) => row.getAttribute("aria-selected"))).toEqual(["false", "true"]);
    expect(screen.getByRole("button", { name: "Actions for Day 1" })).toBeTruthy();
  });
});

describe("the focus ring of a tonal card", () => {
  it("is drawn round the whole card, not inside the link where the picture would cover it", () => {
    renderWithTooltips(
      <MediaGrid aria-label="Videos">
        <MediaItem tonal picture={<span />} title="Reel" onOpen={() => {}} />
        <MediaItem picture={<span />} title="Plain" onOpen={() => {}} />
        <MediaItem tonal picture={<MediaGlyph shape="folder" />} title="Day 1" lines={["Empty"]} onOpen={() => {}} />
      </MediaGrid>,
    );
    const [tonal, plain, folder] = screen.getAllByRole("listitem");
    for (const card of [tonal!, folder!]) {
      expect(card.className).toContain("has-[[data-media-target]:focus-visible]:outline-2");
      expect(card.className).toContain("has-[[data-media-target]:focus-visible]:outline-offset-2");
      const target = card.querySelector("[data-media-target]")!;
      expect(target.className).toContain("focus-visible:outline-none");
      expect(target.className).not.toContain("-outline-offset-2");
    }
    // One without a box keeps its ring on the link.
    expect(plain!.className).not.toContain("focus-visible]:outline");
    expect(plain!.querySelector("[data-media-target]")!.className).toContain("outline-offset-4");
  });
});

it("puts tiles two to a line on a phone only where it is asked to", () => {
  renderWithTooltips(
    <>
      <MediaGrid aria-label="Folders" pairs>
        <MediaItem picture={<span />} title="Spring" onOpen={() => {}} />
      </MediaGrid>
      <MediaGrid aria-label="Videos">
        <MediaItem tonal picture={<span />} title="Reel" onOpen={() => {}} />
      </MediaGrid>
    </>,
  );
  expect(screen.getByRole("list", { name: "Folders" }).className).toContain("max-sm:grid-cols-2");
  expect(screen.getByRole("list", { name: "Videos" }).className).not.toContain("grid-cols-2");
});
