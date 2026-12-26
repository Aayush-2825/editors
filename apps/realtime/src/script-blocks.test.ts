import { eachScriptBlock, SCRIPT_BLOCK_DEPTH, scriptBlockText, type ScriptBlock } from "@repo/shared";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { groupOf, replaceScript, scriptBlocks } from "./script-blocks.js";
import { EDITOR_DOCUMENT } from "./script-text.fixture.js";
import { fillEmptyScript, SCRIPT_FRAGMENT, scriptPlainText } from "./script-text.js";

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

describe("a document as blocks", () => {
  const blocks = scriptBlocks(open(EDITOR_DOCUMENT));
  const all = [...eachScriptBlock(blocks)];

  it("holds every block of what the web editor wrote, with its id, properties and what is below it", () => {
    expect(blocks[0]).toMatchObject({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/), type: "heading", props: { level: 1, textAlignment: "left" },
      content: [{ type: "text", text: "Cold open", styles: {} }], children: [],
    });
    expect(blocks[1]!.content).toEqual([
      { type: "text", text: "INT. KITCHEN ", styles: { bold: true } },
      { type: "text", text: "- DAY", styles: {} },
      { type: "link", href: "https://x.test/ref", content: [{ type: "text", text: "reference", styles: {} }] },
    ]);
    expect(blocks[2]).toMatchObject({ type: "bulletListItem", children: [{ type: "bulletListItem", content: [{ text: "black" }] }] });
    expect(all.find((block) => block.type === "scriptSection")!.props).toMatchObject({ title: "Hook section" });
    expect(all.find((block) => block.type === "taskReference")).not.toHaveProperty("content");
  });

  it("has the same words as the text of the script", () => {
    const words = all.map(scriptBlockText).filter(Boolean).join("\n");
    expect(words).toBe(scriptPlainText(open(EDITOR_DOCUMENT)).split("\n").filter(Boolean).join("\n"));
    expect(words).toContain("Shot\tLens");
  });

  it("goes back into a document and comes out the same", () => {
    const doc = new Y.Doc();
    doc.getXmlFragment(SCRIPT_FRAGMENT).insert(0, [groupOf(blocks)]);
    expect(scriptBlocks(doc)).toEqual(blocks);
    expect(scriptPlainText(doc)).toBe(scriptPlainText(open(EDITOR_DOCUMENT)));
  });

  it("drops the zero character, and writes a very deep document flat", () => {
    expect(scriptBlocks(filled("a\0b"))[0]!.content).toEqual([{ type: "text", text: "ab", styles: {} }]);
    const doc = new Y.Doc();
    let into: Y.XmlFragment = doc.getXmlFragment(SCRIPT_FRAGMENT);
    doc.transact(() => {
    for (let n = 0; n < 5_000; n += 1) {
      const [group, container, paragraph] = ["blockGroup", "blockContainer", "paragraph"].map((name) => new Y.XmlElement(name)) as [Y.XmlElement, Y.XmlElement, Y.XmlElement];
      into.insert(into.length, [group]);
      group.insert(0, [container]);
      container.setAttribute("id", String(n));
      container.insert(0, [paragraph]);
      paragraph.insert(0, [new Y.XmlText(`line ${n}`)]);
      into = container;
    }
    });
    const deep = scriptBlocks(doc);
    const depthOf = (block: ScriptBlock): number => 1 + Math.max(0, ...block.children.map(depthOf));
    expect(depthOf(deep[0]!)).toBe(SCRIPT_BLOCK_DEPTH);
    expect([...eachScriptBlock(deep)].map(scriptBlockText)).toEqual(Array.from({ length: 5_000 }, (_, n) => `line ${n}`));
  });
});

describe("replaceScript", () => {
  it("leaves exactly the other document's content, formatting included", () => {
    const doc = filled("Something\nelse");
    replaceScript(doc, open(EDITOR_DOCUMENT));
    expect(scriptBlocks(doc)).toEqual(scriptBlocks(open(EDITOR_DOCUMENT)));
    expect(doc.getXmlFragment(SCRIPT_FRAGMENT).toString()).toBe(open(EDITOR_DOCUMENT).getXmlFragment(SCRIPT_FRAGMENT).toString());
  });

  it("is an edit: a copy that had not heard of it keeps the paragraph it added", () => {
    const here = filled("One");
    const there = new Y.Doc();
    Y.applyUpdate(there, Y.encodeStateAsUpdate(here));
    const [container, paragraph] = [new Y.XmlElement("blockContainer"), new Y.XmlElement("paragraph")];
    paragraph.insert(0, [new Y.XmlText("added there")]);
    container.insert(0, [paragraph]);
    (there.getXmlFragment(SCRIPT_FRAGMENT).get(0) as Y.XmlElement).push([container]);
    replaceScript(here, filled("Restored"));
    Y.applyUpdate(here, Y.encodeStateAsUpdate(there));
    Y.applyUpdate(there, Y.encodeStateAsUpdate(here));
    expect(scriptPlainText(here).split("\n").sort()).toEqual(["Restored", "added there"]);
    expect(scriptPlainText(there)).toBe(scriptPlainText(here));
  });
});
