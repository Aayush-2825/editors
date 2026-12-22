/**
 * SV1b: the editor shows and writes the live document, and nothing else. The real
 * BlockNote editor runs here; only the network side of the provider is replaced.
 */
import * as React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

interface FakeProvider {
  configuration: {
    name: string;
    document: Y.Doc;
    onSynced?: () => void;
    onDisconnect?: () => void;
    onAuthenticationFailed?: (event: { reason: string }) => void;
  };
  destroyed: boolean;
}
const providers = vi.hoisted(() => [] as unknown[]) as FakeProvider[];
vi.mock("@hocuspocus/provider", () => ({
  HocuspocusProvider: class {
    destroyed = false;
    awareness = undefined;
    constructor(public configuration: FakeProvider["configuration"]) {
      providers.push(this as never);
    }
    destroy() {
      this.destroyed = true;
    }
  },
}));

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
  cleanup();
  providers.length = 0;
});

const open = (props: Partial<React.ComponentProps<typeof ScriptBlockNoteEditor>> = {}) =>
  render(
    <React.StrictMode>
      <ScriptBlockNoteEditor
        scriptId="s1"
        editable
        userName="Ada"
        realtimeWsOrigin="ws://live.test"
        {...props}
      />
    </React.StrictMode>,
  );
/** Tiptap puts its editor on the element it renders. */
const surface = (container: HTMLElement) =>
  (container.querySelector(".ProseMirror") as unknown as { editor: { commands: { insertContent: (text: string) => boolean } } }).editor;
const write = (container: HTMLElement, text: string) => act(() => void surface(container).commands.insertContent(text));

describe("ScriptBlockNoteEditor", () => {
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

  it("says so when the live server refuses the script", async () => {
    open();
    await settle();
    act(() => live()[0]!.configuration.onAuthenticationFailed?.({ reason: "FORBIDDEN" }));
    expect(screen.getByRole("status").textContent).toBe("This script could not be opened. Reload the page to try again.");
  });
});
