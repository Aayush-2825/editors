/** The API reads a block of a live script as the live server would write it into a version. */
import path from "node:path";
import { pathToFileURL } from "node:url";
import { eachScriptBlock, scriptBlockText, type ScriptBlock } from "@repo/shared";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { liveScriptBlocks } from "./script-yjs.js";

/** The live server's own decoder. Named at run time: a test may look into an app, the package may not. */
let realtime: { scriptBlocks: (doc: Y.Doc) => ScriptBlock[]; groupOf: (blocks: readonly ScriptBlock[]) => Y.XmlElement };
beforeAll(async () => {
  realtime = await import(/* @vite-ignore */ pathToFileURL(path.resolve(import.meta.dirname, "../../../apps/realtime/src/script-blocks.ts")).href);
});

const words = (text: string, styles: Record<string, boolean> = {}) => ({ type: "text" as const, text, styles });
const block = (id: string, type: string, rest: Partial<ScriptBlock> = {}): ScriptBlock => ({ id, type, props: {}, children: [], ...rest });
const DOCUMENT: ScriptBlock[] = [
  block("a", "paragraph", { content: [words("Open "), words("wide", { bold: true }), { type: "link", href: "https://x.test", content: [words(" here")] }, words("\nnext\0line")] }),
  block("b", "heading", { props: { level: 2 }, content: [words("Act")], children: [block("c", "bulletListItem", { content: [words("inside")], children: [block("d", "paragraph")] })] }),
  block("e", "codeBlock", { content: [words("one\ntwo")] }),
  block("f", "table", { content: { type: "tableContent", rows: [{ cells: [{ type: "tableCell", props: {}, content: [words("l")] }, { type: "tableCell", props: {}, content: [words("r")] }] }, { cells: [{ type: "tableCell", props: {}, content: [words("under")] }] }] } }),
  block("g", "scriptSection", { props: { title: "Scene\0 one", notes: "team only" } }),
];

function written(blocks: readonly ScriptBlock[]) {
  const doc = new Y.Doc();
  doc.getXmlFragment("document-store").insert(0, [realtime.groupOf(blocks)]);
  return doc;
}

describe("a block of a live script", () => {
  it("has the id, type and words the live server's decoder gives it", () => {
    const doc = written(DOCUMENT);
    const expected = [...eachScriptBlock(realtime.scriptBlocks(doc))].map((each) => ({ id: each.id, type: each.type, text: scriptBlockText(each) }));
    expect(expected).toHaveLength(7);
    expect([...liveScriptBlocks([Y.encodeStateAsUpdate(doc)]).values()]).toEqual(expected);
  });

  it("is read from both stored states merged, and from none as nothing", () => {
    const doc = written([block("a", "paragraph", { content: [words("first")] })]);
    const older = Y.encodeStateAsUpdate(doc);
    const group = doc.getXmlFragment("document-store").get(0) as Y.XmlElement;
    const paragraph = new Y.XmlElement("paragraph");
    const more = new Y.XmlElement("blockContainer");
    more.setAttribute("id", "z");
    more.insert(0, [paragraph]);
    group.insert(1, [more]);
    expect([...liveScriptBlocks([older, Y.encodeStateAsUpdate(doc), null]).keys()]).toEqual(["a", "z"]);
    expect(liveScriptBlocks([null, null]).size).toBe(0);
  });
});
