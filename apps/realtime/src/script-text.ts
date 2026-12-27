/**
 * The two ways between a script's live document and its `plain_text` (SV1b).
 *
 * The web editor (BlockNote) keeps its blocks in the `document-store` fragment:
 * blockGroup > blockContainer > one content element, and a nested blockGroup.
 */
import * as Y from "yjs";

export const SCRIPT_FRAGMENT = "document-store";
/** Elements that only hold other blocks. */
const HOLDS_BLOCKS = new Set(["blockGroup", "blockContainer", "table"]);
/** Written by the server, never by a person: every load of the same text makes the same document. */
const FILL_CLIENT_ID = 1;

type Node = Y.XmlElement | Y.XmlText | Y.XmlHook;

// Walked with a list and not by recursion: an editor may nest as deep as the size limit allows.
const pushChildren = (stack: Node[], parent: Y.XmlFragment) => {
  for (const child of (parent.toArray() as Node[]).reverse()) stack.push(child);
};

/** The words inside one block, in order. */
export function wordsOf(block: Y.XmlFragment): string {
  let words = "";
  const stack: Node[] = [];
  pushChildren(stack, block);
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (node instanceof Y.XmlText) {
      for (const part of node.toDelta() as { insert?: unknown }[]) if (typeof part.insert === "string") words += part.insert;
    } else if (node instanceof Y.XmlElement) {
      if (node.nodeName === "hardBreak") words += "\n";
      else pushChildren(stack, node);
    }
  }
  return words;
}

/**
 * A script as text: one line per block, table cells divided by tabs. A section
 * gives its title, which is script text. Its notes stay out (a team field), and so do
 * the titles copied from tasks, assets and videos (SCRIPTS-V2-PLAN 5.3).
 */
export function scriptPlainText(doc: Y.Doc): string {
  const lines: string[] = [];
  const stack: Node[] = [];
  pushChildren(stack, doc.getXmlFragment(SCRIPT_FRAGMENT));
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (!(node instanceof Y.XmlElement)) continue;
    if (HOLDS_BLOCKS.has(node.nodeName)) {
      pushChildren(stack, node);
    } else if (node.nodeName === "tableRow") {
      lines.push(node.toArray().map((cell) => (cell instanceof Y.XmlElement ? wordsOf(cell) : "")).join("\t"));
    } else {
      const line = node.nodeName === "scriptSection" ? String(node.getAttribute("title") ?? "") : wordsOf(node);
      if (line || node.nodeName === "paragraph") lines.push(line);
    }
  }
  // Postgres refuses the zero character in text, and would refuse the whole save with it.
  const text = lines.join("\n").replaceAll("\0", "");
  // The editor keeps an empty paragraph at the end. A loop, since `/\n+$/` takes seconds on a long run of empty lines.
  let end = text.length;
  while (end > 0 && text[end - 1] === "\n") end -= 1;
  return text.slice(0, end);
}

/** True when nothing but empty paragraphs is left, which is what an editor makes of an empty script. */
function isSkeleton(root: Y.XmlFragment): boolean {
  const stack: Node[] = [];
  pushChildren(stack, root);
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (!(node instanceof Y.XmlElement)) return false;
    if (HOLDS_BLOCKS.has(node.nodeName)) pushChildren(stack, node);
    else if (node.nodeName !== "paragraph") return false;
  }
  return true;
}

const paragraphsOf = (text: string) =>
  text.split("\n").map((line, index) => {
    const paragraph = new Y.XmlElement("paragraph");
    if (line) paragraph.insert(0, [new Y.XmlText(line)]);
    const container = new Y.XmlElement("blockContainer");
    container.setAttribute("id", `line-${index + 1}`);
    container.insert(0, [paragraph]);
    return container;
  });

/**
 * Gives a script whose document has no words one paragraph per line of its text, or one
 * empty paragraph when there is no document at all. An emptied script has no text either
 * (both are stored together), so it stays empty.
 *
 * Done here and not in the browser, so that two people who open it together do not each
 * add it. The edit is made on a copy by a fixed client with fixed ids: every load of the
 * same row makes the same update, and a tab that still holds an earlier one merges into it.
 */
export function fillEmptyScript(doc: Y.Doc, text: string): void {
  if (doc.getXmlFragment(SCRIPT_FRAGMENT).length > 0 && (!text || scriptPlainText(doc))) return;

  const filled = new Y.Doc();
  Y.applyUpdate(filled, Y.encodeStateAsUpdate(doc));
  filled.clientID = FILL_CLIENT_ID;

  filled.transact(() => {
    const root = filled.getXmlFragment(SCRIPT_FRAGMENT);
    const top = root.length > 0 ? root.get(0) : null;
    if (top instanceof Y.XmlElement && top.nodeName === "blockGroup" && !isSkeleton(root)) {
      // Cards without words: they stay, below the text.
      top.insert(0, paragraphsOf(text));
      return;
    }
    if (root.length > 0) root.delete(0, root.length);
    const group = new Y.XmlElement("blockGroup");
    group.insert(0, paragraphsOf(text));
    root.insert(0, [group]);
  });
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(filled, Y.encodeStateVector(doc)));
  filled.destroy();
}
