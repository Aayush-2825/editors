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

  it("keeps the spaces at the end of the last line, and drops only empty lines after it", () => {
    expect(scriptPlainText(filled("One\nTwo  \n\n"))).toBe("One\nTwo  ");
    expect(scriptPlainText(filled("Tab\t"))).toBe("Tab\t");
  });

  it("does not stall on a long run of empty lines", () => {
    const text = `${"\n".repeat(200_000)}x`;
    const doc = new Y.Doc();
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText(text)]);
    doc.getXmlFragment("document-store").insert(0, [paragraph]);
    const started = performance.now();
    expect(scriptPlainText(doc)).toHaveLength(200_001);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("drops the zero character, which Postgres refuses in text", () => {
    expect(scriptPlainText(filled("a\u0000b"))).toBe("ab");
  });
});

/** What BlockNote leaves when nothing was typed: one paragraph with its default props. */
const skeleton = (blocks: string[] = ["paragraph"]) => {
  const doc = new Y.Doc();
  const group = new Y.XmlElement("blockGroup");
  doc.getXmlFragment("document-store").insert(0, [group]);
  for (const name of blocks) {
    const container = new Y.XmlElement("blockContainer");
    container.setAttribute("id", `block-${name}`);
    const block = new Y.XmlElement(name);
    block.setAttribute("textColor", "default");
    container.insert(0, [block]);
    group.push([container]);
  }
  return doc;
};
const groupsIn = (doc: Y.Doc) => doc.getXmlFragment("document-store").length;

describe("fillEmptyScript on a document with no words in it", () => {
  it.each([
    ["an editor's empty paragraph", () => skeleton()],
    ["several empty paragraphs", () => skeleton(["paragraph", "paragraph"])],
    ["the empty paragraph this function wrote itself", () => filled("")],
  ])("puts the text in place of %s", (_name, make) => {
    const doc = make();
    fillEmptyScript(doc, "One\n\nTwo");
    expect(scriptPlainText(doc)).toBe("One\n\nTwo");
    // The editor's schema has one group at the top.
    expect(groupsIn(doc)).toBe(1);
  });

  it("changes the document in one transaction", () => {
    const doc = skeleton();
    let transactions = 0;
    doc.on("afterTransaction", (transaction: Y.Transaction) => {
      if (transaction.changed.size > 0) transactions += 1;
    });
    fillEmptyScript(doc, "One");
    expect([scriptPlainText(doc), transactions]).toEqual(["One", 1]);
  });

  it("does the same each time, so a tab from an earlier load does not double it", () => {
    const stored = Y.encodeStateAsUpdate(skeleton());
    const [first, second] = [new Y.Doc(), new Y.Doc()];
    for (const doc of [first, second]) {
      Y.applyUpdate(doc, stored);
      fillEmptyScript(doc, "One\nTwo");
    }
    Y.applyUpdate(first, Y.encodeStateAsUpdate(second));
    expect(scriptPlainText(first)).toBe("One\nTwo");
  });

  it("keeps a card that has no words, beside the text", () => {
    const doc = skeleton(["taskReference", "paragraph"]);
    fillEmptyScript(doc, "One");
    expect(scriptPlainText(doc)).toBe("One");
    expect(doc.getXmlFragment("document-store").toString()).toContain("taskreference");
    expect(groupsIn(doc)).toBe(1);
  });

  it("leaves an emptied script empty", () => {
    const doc = skeleton();
    const before = stateOf(doc);
    fillEmptyScript(doc, "");
    expect(stateOf(doc)).toBe(before);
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
