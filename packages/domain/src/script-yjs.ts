/**
 * The blocks of a script as it is stored while being written, for reading only
 * (CANVAS-MODE-PLAN §6). What was last saved, which may be some seconds old: nothing here
 * asks the live server or changes the document. The words come out as `scriptBlockText`
 * gives them for a published version, which a test holds against the live server's decoder.
 *
 * On its own path and not in the package's index: only the API needs Yjs.
 */
import * as Y from "yjs";

/** Where the web editor keeps its blocks. */
const FRAGMENT = "document-store";

export interface LiveScriptBlock {
  readonly id: string;
  readonly type: string;
  readonly text: string;
}

type Node = Y.XmlElement | Y.XmlText | Y.XmlHook;

/** Postgres gives no zero character back from jsonb, so a version has none either. */
const clean = (value: string) => value.replaceAll("\0", "");
const elementsOf = (parent: Y.XmlFragment) => (parent.toArray() as Node[]).filter((node) => node instanceof Y.XmlElement);

// Walked with a list and not by recursion: an editor may nest as deep as the size limit allows.
function wordsOf(block: Y.XmlFragment): string {
  let words = "";
  const stack = (block.toArray() as Node[]).reverse();
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (node instanceof Y.XmlText) {
      for (const part of node.toDelta() as { insert?: unknown }[]) if (typeof part.insert === "string") words += part.insert;
    } else if (node instanceof Y.XmlElement) {
      if (node.nodeName === "hardBreak") words += "\n";
      else for (const child of (node.toArray() as Node[]).reverse()) stack.push(child);
    }
  }
  return clean(words);
}

function textOf(content: Y.XmlElement): string {
  if (content.nodeName === "scriptSection") return clean(String(content.getAttribute("title") ?? ""));
  if (content.nodeName !== "table") return wordsOf(content);
  return elementsOf(content).map((row) => elementsOf(row).map(wordsOf).join("\t")).join("\n");
}

/** By id, in reading order. `states` are updates of one document, merged; a missing one is skipped. */
export function liveScriptBlocks(states: readonly (Uint8Array | null)[]): Map<string, LiveScriptBlock> {
  const doc = new Y.Doc();
  const blocks = new Map<string, LiveScriptBlock>();
  try {
    for (const state of states) if (state) Y.applyUpdate(doc, state);
    const stack = (doc.getXmlFragment(FRAGMENT).toArray() as Node[]).reverse();
    for (let node = stack.pop(); node; node = stack.pop()) {
      if (!(node instanceof Y.XmlElement)) continue;
      let below: Node[];
      if (node.nodeName === "blockGroup") below = node.toArray() as Node[];
      else if (node.nodeName === "blockContainer") {
        const [content, ...groups] = elementsOf(node);
        if (!content) continue;
        const id = node.getAttribute("id") as unknown;
        const block = { id: typeof id === "string" ? clean(id) : "", type: content.nodeName, text: textOf(content) };
        blocks.set(block.id, block);
        below = groups;
      } else continue;
      for (const child of [...below].reverse()) stack.push(child);
    }
  } finally {
    doc.destroy();
  }
  return blocks;
}
