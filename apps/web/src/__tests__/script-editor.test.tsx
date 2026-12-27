/**
 * SV1b: the editor shows and writes the live document, and nothing else. The real
 * BlockNote editor runs here; only the network side of the provider is replaced.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import * as React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

interface FakeProvider {
  configuration: {
    name: string;
    document: Y.Doc;
    onSynced?: () => void;
    onClose?: (data: { event: { code: number; reason: string } }) => void;
    onAuthenticated?: (data: { scope: "read-write" | "readonly" }) => void;
    onAuthenticationFailed?: (event: { reason: string }) => void;
  };
  destroyed: boolean;
  /** How often it was told to connect now, and to stop. */
  connects: number;
  disconnects: number;
}
const providers = vi.hoisted(() => [] as unknown[]) as FakeProvider[];
vi.mock("@hocuspocus/provider", () => ({
  HocuspocusProvider: class {
    destroyed = false;
    connects = 0;
    disconnects = 0;
    awareness = undefined;
    constructor(public configuration: FakeProvider["configuration"]) {
      providers.push(this as never);
    }
    connect() {
      this.connects += 1;
    }
    disconnect() {
      this.disconnects += 1;
    }
    destroy() {
      this.destroyed = true;
    }
  },
}));

const resolveReferences = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, api: { ...actual.api, resolveReferences } };
});

import { ScriptBlockNoteEditor } from "@/components/scripts/script-blocknote-editor";

/** What the live server writes for a script with this text and no document (`fillEmptyScript`). */
const FILLED = "AQ4BAAcBDmRvY3VtZW50LXN0b3JlAwpibG9ja0dyb3VwBwABAAMOYmxvY2tDb250YWluZXIHAAEBAwlwYXJhZ3JhcGgHAAECBgQAAQMKRmlyc3QgbGluZSgAAQECaWQBdwZsaW5lLTGHAQEDDmJsb2NrQ29udGFpbmVyBwABDwMJcGFyYWdyYXBoKAABDwJpZAF3BmxpbmUtMocBDwMOYmxvY2tDb250YWluZXIHAAESAwlwYXJhZ3JhcGgHAAETBgQAARQKVGhpcmQgbGluZSgAARICaWQBdwZsaW5lLTMA";
const EMPTY = "AQQBAAcBDmRvY3VtZW50LXN0b3JlAwpibG9ja0dyb3VwBwABAAMOYmxvY2tDb250YWluZXIHAAEBAwlwYXJhZ3JhcGgoAAEBAmlkAXcGbGluZS0xAA==";
const bytes = (state: string) => Uint8Array.from(atob(state), (c) => c.charCodeAt(0));
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 30)));
const live = () => providers.filter((provider) => !provider.destroyed);
const textOf = (doc: Y.Doc) => doc.getXmlFragment("document-store").toString();
const sync = async (provider: FakeProvider, state: string) => {
  act(() => {
    Y.applyUpdate(provider.configuration.document, bytes(state));
    provider.configuration.onSynced?.();
  });
  await settle();
};

beforeAll(() => {
  window.matchMedia ??= (() => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  })) as never;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  providers.length = 0;
  statuses.mockClear();
});

const statuses = vi.fn();
const close = (code: number) => act(() => live()[0]!.configuration.onClose?.({ event: { code, reason: "" } }));
const open = (props: Partial<React.ComponentProps<typeof ScriptBlockNoteEditor>> = {}) =>
  render(
    <React.StrictMode>
      <ScriptBlockNoteEditor
        scriptId="s1"
        editable
        userName="Ada"
        realtimeWsOrigin="ws://live.test"
        onStatusChange={statuses}
        {...props}
      />
    </React.StrictMode>,
    // A card in the text asks the server what it points to.
    { wrapper: ({ children }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider> },
  );
/** Tiptap puts its editor on the element it renders. */
const surface = (container: HTMLElement) =>
  (container.querySelector(".ProseMirror") as unknown as { editor: { commands: { insertContent: (text: string) => boolean } } }).editor;
const write = (container: HTMLElement, text: string) => act(() => void surface(container).commands.insertContent(text));

describe("ScriptBlockNoteEditor", () => {
  it("stands in a column that can be read, with every heading below the title of the page", async () => {
    open();
    await sync(live()[0]!, FILLED);
    const column = document.querySelector(".script-column")!;
    expect(column.className.split(" ")).toEqual(expect.arrayContaining(["max-w-3xl", "w-full"]));
    expect(column.className).not.toMatch(/\brounded-|\bborder\b/);
    const css = readFileSync(path.resolve(import.meta.dirname, "../styles/theme.css"), "utf8");
    const title = Number(css.match(/--text-h1:\s*(\d+)px/)![1]);
    const levels = [...css.matchAll(/--level:\s*(\d+)px/g)].map((match) => Number(match[1]));
    expect(levels).toHaveLength(3);
    for (const level of levels) expect(level).toBeLessThan(title);
    // BlockNote leaves `data-level` out for a first-level heading.
    const rules = [...css.matchAll(/(\.script-column \[data-content-type="heading"\][^{]*)\{[^}]*--level:\s*(\d+)px/g)];
    const sizeOf = (level?: string) => {
      const heading = document.createElement("div");
      heading.dataset.contentType = "heading";
      if (level) heading.dataset.level = level;
      const parent = document.createElement("div");
      parent.className = "script-column";
      parent.append(heading);
      return Number(rules.filter(([, selector]) => heading.matches(selector!.trim())).at(-1)![2]);
    };
    expect([undefined, "1", "2", "3", "4"].map(sizeOf)).toEqual([18, 18, 16, 15, 15]);
    // Its own style sheet asks for Inter on the editor itself, whatever the theme says.
    expect(css).toMatch(/\.script-column \.bn-editor \{[^}]*font-family: var\(--font-sans\)/);
  });

  it("turns a heading into a paragraph from the size it had, not from BlockNote's 45px", () => {
    const css = readFileSync(path.resolve(import.meta.dirname, "../styles/theme.css"), "utf8");
    const rules = [...css.matchAll(/(\.script-column \[data-prev-level[^{]*)\{[^}]*--prev-level:\s*(\d+)px/g)];
    const sizeFrom = (level: string) => {
      const block = document.createElement("div");
      block.dataset.prevLevel = level;
      const parent = document.createElement("div");
      parent.className = "script-column";
      parent.append(block);
      return Number(rules.filter(([, selector]) => block.matches(selector!.trim())).at(-1)?.[2]);
    };
    expect(["1", "2", "3", "4"].map(sizeFrom)).toEqual([18, 16, 15, 15]);
  });

  it("keeps one live provider, also when React mounts it twice", async () => {
    open();
    await settle();
    expect(live()).toHaveLength(1);
    expect(live()[0]!.configuration.name).toBe("script:s1");
  });

  it("offers nothing to type in before the first sync, then shows the live text", async () => {
    const { container } = open();
    await settle();
    expect(container.querySelector("[contenteditable]")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Opening the live script…");
    await sync(live()[0]!, FILLED);
    expect(container.querySelector('[contenteditable="true"]')?.textContent).toContain("First line");
  });

  it("writes what is typed to the live document", async () => {
    const { container } = open();
    await settle();
    await sync(live()[0]!, FILLED);
    write(container, "Typed here");
    expect(textOf(live()[0]!.configuration.document)).toContain("Typed here");
    expect(textOf(live()[0]!.configuration.document)).toContain("First line");
  });

  it("two people who start an empty script at once both keep their text", async () => {
    const docs: Y.Doc[] = [];
    const screens: HTMLElement[] = [];
    for (const name of ["Ada", "Ben"]) {
      const known = live().length;
      const { container } = open({ userName: name });
      await settle();
      const mine = live()[known]!;
      await sync(mine, EMPTY);
      write(container, `from ${name}`);
      docs.push(mine.configuration.document);
      screens.push(container);
    }
    const updates = docs.map((doc) => Y.encodeStateAsUpdate(doc));
    act(() => {
      Y.applyUpdate(docs[0]!, updates[1]!);
      Y.applyUpdate(docs[1]!, updates[0]!);
    });
    await settle();
    for (const [index, doc] of docs.entries()) {
      for (const text of [textOf(doc), screens[index]!.textContent!]) {
        expect(text).toContain("from Ada");
        expect(text).toContain("from Ben");
      }
    }
  });

  it("ignores a provider it has already replaced", async () => {
    const { container, rerender } = open();
    await settle();
    const old = live()[0]!;
    rerender(
      <React.StrictMode>
        <ScriptBlockNoteEditor scriptId="s2" editable userName="Ada" realtimeWsOrigin="ws://live.test" onStatusChange={statuses} />
      </React.StrictMode>,
    );
    await settle();
    expect(old.destroyed).toBe(true);
    statuses.mockClear();
    await sync(old, FILLED);
    act(() => old.configuration.onClose?.({ event: { code: 4403, reason: "FORBIDDEN" } }));
    expect(container.querySelector(".ProseMirror")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Opening the live script…");
    expect(statuses).not.toHaveBeenCalled();
  });

  it.each([
    ["the connection fails", () => close(1006)],
    ["nothing answers in ten seconds", () => act(() => void vi.advanceTimersByTime(10_000))],
  ])("says that the server cannot be reached when %s, and tries again on request", async (_name, fail) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { container } = open();
    await settle();
    const first = live()[0]!;
    fail();
    expect(screen.getByRole("status").textContent).toContain("The live server cannot be reached.");
    expect(statuses).toHaveBeenLastCalledWith("unreachable");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(first.destroyed).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("Opening the live script…");
    await sync(live()[0]!, FILLED);
    expect(container.querySelector('[contenteditable="true"]')?.textContent).toContain("First line");
    act(() => void vi.advanceTimersByTime(10_000));
    expect(statuses).toHaveBeenLastCalledWith("live");
  });

  it("keeps the text editable through a dropped connection, and says so until it is back", async () => {
    const { container } = open();
    await settle();
    await sync(live()[0]!, FILLED);
    close(1006);
    expect(screen.getByRole("status").textContent).toContain("You are offline.");
    expect(statuses).toHaveBeenLastCalledWith("offline");
    write(container, "Typed offline");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    // The same provider: a new one would drop what was typed offline.
    expect([live().length, live()[0]!.connects, live()[0]!.disconnects]).toEqual([1, 1, 0]);
    await sync(live()[0]!, FILLED);
    expect(screen.queryByRole("status")).toBeNull();
    expect(container.querySelector('[contenteditable="true"]')?.textContent).toContain("Typed offline");
  });

  it("closes the script for good when the person's access changed (4403)", async () => {
    const { container } = open();
    await settle();
    await sync(live()[0]!, FILLED);
    close(4403);
    expect(screen.getByRole("status").textContent).toBe("Your access to this script changed. Reload the page to continue.");
    expect(container.querySelector(".ProseMirror")).toBeNull();
    expect(live()[0]!.disconnects).toBe(1);
    close(1006);
    expect(statuses).toHaveBeenLastCalledWith("evicted");
  });

  it("stops at a script that is too large (4413), and leaves the text on screen to copy", async () => {
    const { container } = open();
    await settle();
    await sync(live()[0]!, FILLED);
    write(container, "The part that is not saved");
    close(4413);
    expect(screen.getByRole("status").textContent).toContain("This script is too large to save.");
    expect(container.querySelector('[contenteditable="true"]')).toBeNull();
    expect(container.querySelector(".ProseMirror")!.textContent).toContain("The part that is not saved");
    expect(live()[0]!.disconnects).toBe(1);
    close(1006);
    expect(statuses).toHaveBeenLastCalledWith("too-large");
  });

  it("does not let someone type when the server says the script is read-only", async () => {
    const { container } = open();
    await settle();
    act(() => live()[0]!.configuration.onAuthenticated?.({ scope: "readonly" }));
    await sync(live()[0]!, FILLED);
    expect(container.querySelector(".ProseMirror")!.textContent).toContain("First line");
    expect(container.querySelector('[contenteditable="true"]')).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("You can read this script but not change it.");
  });

  it("says so when the live server refuses the script", async () => {
    open();
    await settle();
    act(() => live()[0]!.configuration.onAuthenticationFailed?.({ reason: "FORBIDDEN" }));
    expect(screen.getByRole("status").textContent).toBe("This script could not be opened. Reload the page to try again.");
  });
});

describe("a card that the script already holds when it opens", () => {
  it("is asked for and shown, with nothing typed", async () => {
    resolveReferences.mockResolvedValue({ items: [{ kind: "deliverable", id: "d1", available: false }] });
    const held = new Y.Doc();
    Y.applyUpdate(held, bytes(FILLED));
    const group = held.getXmlFragment("document-store").get(0) as Y.XmlElement;
    const container = new Y.XmlElement("blockContainer");
    container.setAttribute("id", "card-1");
    const card = new Y.XmlElement("videoEmbed");
    card.setAttribute("deliverableId", "d1");
    container.insert(0, [card]);
    group.insert(group.length, [container]);

    open();
    await settle();
    const provider = live()[0]!;
    act(() => {
      Y.applyUpdate(provider.configuration.document, Y.encodeStateAsUpdate(held));
      provider.configuration.onSynced?.();
    });
    await settle();
    expect(await screen.findByText("Not available")).toBeTruthy();
    expect(resolveReferences).toHaveBeenCalledWith([{ kind: "deliverable", id: "d1" }], expect.anything());
  });
});

describe("a link somebody else wrote into a script", () => {
  it.each(["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "ftp://files.test/a", "tel:123", "/settings"])("is neither followed nor opened: %s", async (href) => {
    const opened = vi.spyOn(window, "open").mockImplementation(() => null);
    const { container } = open({ editable: false });
    await sync(live()[0]!, FILLED);
    await write(container, "x");
    await act(async () => {
      (surface(container) as unknown as { commands: { insertContent: (content: object) => boolean } }).commands.insertContent({
        type: "text",
        text: "unsafe",
        marks: [{ type: "link", attrs: { href } }],
      });
    });
    await settle();
    // The document holds it; the page does not.
    expect(textOf(live()[0]!.configuration.document)).toContain("unsafe</link>");
    const anchor = container.querySelector("a")!;
    expect(anchor.textContent).toBe("unsafe");
    expect(anchor.getAttribute("href")).toBe("");
    // False: the browser's own following, which would load the page again, is called off too.
    expect(fireEvent.click(anchor)).toBe(false);
    expect(opened).not.toHaveBeenCalled();
    opened.mockRestore();
  });
});
