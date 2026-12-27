import { describe, expect, it } from "vitest";
import { outsideScriptBlocks, strippedScriptBlocks, type ScriptBlock, type ScriptReference } from "./scripts.js";

const words = (text: string) => [{ type: "text" as const, text, styles: { bold: true } }];
const block = (id: string, type: string, over: Partial<ScriptBlock> = {}): ScriptBlock => ({ id, type, props: {}, children: [], ...over });
const nothing = () => false;
const idsOf = (blocks: readonly ScriptBlock[]): unknown[] => blocks.map(({ id, children }) => (children.length > 0 ? [id, idsOf(children)] : id));

describe("a version as a client or guest reads it", () => {
  it("keeps the text, its looks and where a section stands, and of a section never the team's notes", () => {
    const heading = block("h", "heading", { props: { level: 2, textColor: "red" }, content: words("EXT. PIER") });
    const table = block("t", "table", {
      content: { type: "tableContent", rows: [{ cells: [{ type: "tableCell", props: { colspan: 1, note: "SECRET" }, content: words("Shot") }] }] },
    });
    const section = block("s", "scriptSection", { props: { title: "Scene 1", durationSeconds: "15", notes: "SECRET", mood: "SECRET" } });
    const shown = outsideScriptBlocks([heading, table, section], nothing);
    expect(shown).toEqual([
      heading,
      { ...table, content: { type: "tableContent", rows: [{ cells: [{ type: "tableCell", props: { colspan: 1 }, content: words("Shot") }] }] } },
      { ...section, props: { title: "Scene 1", durationSeconds: "15" } },
    ]);
  });

  it("drops what a property it does not know says, on any block", () => {
    const [shown] = outsideScriptBlocks([block("p", "paragraph", { props: { textColor: "red", assignee: "SECRET" }, content: words("Hello") })], () => true);
    expect(shown!.props).toEqual({ textColor: "red" });
  });

  it("drops a mark on the words that it does not know, and keeps the words", () => {
    const marked = { type: "text" as const, text: "Hello", styles: { italic: true, comment: "SECRET" } };
    const said = outsideScriptBlocks([block("p", "paragraph", { content: [marked, { type: "link", href: "https://x.test", content: [marked] }] })], nothing)[0]!.content;
    const kept = { ...marked, styles: { italic: true } };
    expect(said).toEqual([kept, { type: "link", href: "https://x.test", content: [kept] }]);
  });

  it("removes every card of the team, files, and kinds of block nobody has judged, whatever `mayOpen` says", () => {
    const kinds = ["taskReference", "assetCard", "image", "video", "audio", "file", "shotBlock", "somethingNew"];
    const blocks = kinds.map((type) => block(type, type, { props: { taskId: "t", assetId: "a", deliverableId: "d", url: "https://x.test", title: "SECRET" } }));
    expect(outsideScriptBlocks(blocks, () => true)).toEqual([]);
  });

  it("keeps a video only when the reader may open that very one, by its ids and with no words of its own", () => {
    const asked: ScriptReference[] = [];
    const may = (reference: ScriptReference) => (asked.push(reference), reference.id === "open");
    const props = { title: "SECRET", versionLabel: "SECRET", url: "https://x.test" };
    const shown = outsideScriptBlocks(
      [
        block("1", "videoEmbed", { props: { ...props, deliverableId: "open", versionId: "v1", frame: 24 } }),
        block("2", "videoEmbed", { props: { ...props, deliverableId: "closed" } }),
        // Made before blocks held ids: nobody can say whose it is.
        block("3", "videoEmbed", { props }),
      ],
      may,
    );
    expect(shown).toEqual([block("1", "videoEmbed", { props: { deliverableId: "open", versionId: "v1", frame: 24 } })]);
    expect(asked).toEqual([
      { blockId: "1", kind: "deliverable", id: "open", versionId: "v1" },
      { blockId: "2", kind: "deliverable", id: "closed" },
    ]);
  });

  it("counts what no reader outside gets, with what stands below it, and not a video some of them may open", () => {
    const text = block("p", "paragraph", { content: words("Kept") });
    const under = (type: string, props = {}) => block(type, type, { props, children: [block(`${type}-1`, "paragraph"), block(`${type}-2`, "paragraph")] });
    expect(strippedScriptBlocks([text])).toBe(0);
    expect(strippedScriptBlocks([text, under("taskReference"), under("videoEmbed", { deliverableId: "d" })])).toBe(3);
    // One from before blocks held ids is nobody's to open.
    expect(strippedScriptBlocks([block("old", "videoEmbed")])).toBe(1);
  });

  it("a removed block takes what stands below it along, and nothing else", () => {
    const inside = block("deep", "paragraph", { content: words("SECRET about the task") });
    const shown = outsideScriptBlocks(
      [block("p", "paragraph", { content: words("Kept"), children: [block("task", "taskReference", { props: { taskId: "t" }, children: [inside] }), block("child", "bulletListItem", { content: words("Kept") })] }), block("q", "quote")],
      nothing,
    );
    expect(idsOf(shown)).toEqual([["p", ["child"]], "q"]);
    expect(JSON.stringify(shown)).not.toContain("SECRET");
  });
});

describe("inline content a client or guest reads", () => {
  const plain = (text: string) => ({ type: "text" as const, text, styles: {} });
  // A node of a later kind, such as a mention: it has no `styles` and names a person.
  const mention = { type: "mention", props: { userId: "SECRET" } } as unknown as ReturnType<typeof plain>;
  const shownContent = (content: ScriptBlock["content"]) => outsideScriptBlocks([block("p", "paragraph", { content })], nothing)[0]!.content;

  it("drops an inline node it does not know, in a paragraph, a link and a table cell", () => {
    const link = { type: "link" as const, href: "https://x.test", content: [mention, plain("there")] };
    expect(shownContent([plain("Hi "), mention, link])).toEqual([plain("Hi "), { ...link, content: [plain("there")] }]);
    const table = (content: (typeof link | ReturnType<typeof plain>)[]) => ({
      type: "tableContent" as const,
      rows: [{ cells: [{ type: "tableCell" as const, props: {}, content }] }],
    });
    expect(shownContent(table([mention, plain("Shot")]))).toEqual(table([plain("Shot")]));
  });

  it("keeps a link only to the web or to mail, and otherwise keeps its words", () => {
    const link = (href: string) => ({ type: "link" as const, href, content: [plain("here")] });
    for (const href of ["http://x.test", "https://x.test/a", "HTTPS://x.test", "mailto:a@x.test"]) expect(shownContent([link(href)])).toEqual([link(href)]);
    for (const href of ["javascript:alert(1)", " JavaScript:alert(1)", "java\tscript:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc/passwd", "/projects/p1", "//x.test", ""]) {
      expect(shownContent([link(href)]), href).toEqual([plain("here")]);
    }
  });
});
