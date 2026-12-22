import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { EDITOR_DOCUMENT } from "./script-text.fixture.js";
import { fillEmptyScript, scriptPlainText } from "./script-text.js";

const open = (state: string) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(Buffer.from(state, "base64")));
  return doc;
};
const filled = (text: string) => {
  const doc = new Y.Doc();
  fillEmptyScript(doc, text);
  return doc;
};
const stateOf = (doc: Y.Doc) => Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");

describe("scriptPlainText", () => {
  it("is one line per block of a document the web editor wrote", () => {
    expect(scriptPlainText(open(EDITOR_DOCUMENT))).toBe(
      ["Cold open", "INT. KITCHEN - DAYreference", "coffee", "black", "Shot\tLens", "1\t35mm", "Hook section", "line one", "line two", "", "a < b && c"].join("\n"),
    );
  });

  it("leaves out a section's notes and the copied title of another object (SCRIPTS-V2-PLAN 5.3)", () => {
    const text = scriptPlainText(open(EDITOR_DOCUMENT));
    expect(text).not.toContain("NOTES");
    expect(text).not.toContain("TASKTITLE");
    expect(text).not.toContain("https://");
  });

  it("drops the zero character, which Postgres refuses in text", () => {
    expect(scriptPlainText(filled("a\u0000b"))).toBe("ab");
  });
});

describe("fillEmptyScript", () => {
  it("gives the text back unchanged", () => {
    expect(scriptPlainText(filled("One\n\n# Two"))).toBe("One\n\n# Two");
  });

  // The web editor's tests open these two (`script-editor.test.tsx`): change them together.
  it("writes exactly the documents the web editor is tested on", () => {
    expect(stateOf(filled("First line\n\nThird line"))).toBe(
      "AQ4BAAcBDmRvY3VtZW50LXN0b3JlAwpibG9ja0dyb3VwBwABAAMOYmxvY2tDb250YWluZXIHAAEBAwlwYXJhZ3JhcGgHAAECBgQAAQMKRmlyc3QgbGluZSgAAQECaWQBdwZsaW5lLTGHAQEDDmJsb2NrQ29udGFpbmVyBwABDwMJcGFyYWdyYXBoKAABDwJpZAF3BmxpbmUtMocBDwMOYmxvY2tDb250YWluZXIHAAESAwlwYXJhZ3JhcGgHAAETBgQAARQKVGhpcmQgbGluZSgAARICaWQBdwZsaW5lLTMA",
    );
    expect(stateOf(filled(""))).toBe(
      "AQQBAAcBDmRvY3VtZW50LXN0b3JlAwpibG9ja0dyb3VwBwABAAMOYmxvY2tDb250YWluZXIHAAEBAwlwYXJhZ3JhcGgoAAEBAmlkAXcGbGluZS0xAA==",
    );
  });

  it("writes the same document every time, so two loads merge into one", () => {
    const first = filled("One\nTwo");
    Y.applyUpdate(first, Y.encodeStateAsUpdate(filled("One\nTwo")));
    expect(scriptPlainText(first)).toBe("One\nTwo");
  });

  it("leaves a document that has content alone", () => {
    const doc = open(EDITOR_DOCUMENT);
    const before = stateOf(doc);
    fillEmptyScript(doc, "Something else");
    expect(stateOf(doc)).toBe(before);
  });
});
