/**
 * A script's document as blocks (`script_versions.content`), and back. The shape is the web
 * editor's own (BlockNote), so that it can show a version without a document.
 *
 * Walked with lists and not by recursion: an editor may nest as deep as the size limit allows.
 */
import { SCRIPT_BLOCK_DEPTH, type ScriptBlock, type ScriptBlockProps, type ScriptInline, type ScriptTableContent, type ScriptText } from "@repo/shared";
import * as Y from "yjs";
import { SCRIPT_FRAGMENT, wordsOf } from "./script-text.js";

type Node = Y.XmlElement | Y.XmlText | Y.XmlHook;
type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type OpenBlock = Omit<Mutable<ScriptBlock>, "children"> & { children: OpenBlock[] };

/** Postgres refuses the zero character in jsonb as in text. */
const clean = (value: string) => value.replaceAll("\0", "");
const isProp = (value: unknown): value is string | number | boolean =>
  typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value));

const propsOf = (element: Y.XmlElement): ScriptBlockProps =>
  Object.fromEntries(
    Object.entries(element.getAttributes() as Record<string, unknown>).flatMap(([name, value]) =>
      isProp(value) ? [[name, typeof value === "string" ? clean(value) : value]] : [],
    ),
  );

/** `{bold: {}, textColor: {stringValue: "red"}}` as `{bold: true, textColor: "red"}`. */
function stylesOf(attributes: Record<string, unknown>): ScriptBlockProps {
  const styles: ScriptBlockProps = {};
  for (const [name, value] of Object.entries(attributes)) {
    if (name === "link" || value === null || value === undefined) continue;
    const given = typeof value === "object" ? (value as { stringValue?: unknown }).stringValue : value;
    styles[name] = isProp(given) ? given : true;
  }
  return styles;
}

const sameStyles = (a: ScriptBlockProps, b: ScriptBlockProps) => {
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every((name) => a[name] === b[name]);
};

/** A line break belongs to the text around it, as the web editor has it. */
function inlineOf(block: Y.XmlElement): ScriptInline[] {
  const parts: ScriptInline[] = [];
  const add = (text: ScriptText) => {
    const last = parts.at(-1);
    if (last?.type === "text" && sameStyles(last.styles, text.styles)) parts[parts.length - 1] = { ...last, text: last.text + text.text };
    else parts.push(text);
  };
  const stack: Node[] = (block.toArray() as Node[]).reverse();
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (node instanceof Y.XmlElement) {
      if (node.nodeName === "hardBreak") {
        const last = parts.at(-1);
        add({ type: "text", text: "\n", styles: last?.type === "text" ? last.styles : {} });
      }
      else for (const child of (node.toArray() as Node[]).reverse()) stack.push(child);
      continue;
    }
    if (!(node instanceof Y.XmlText)) continue;
    for (const { insert, attributes = {} } of node.toDelta() as { insert?: unknown; attributes?: Record<string, unknown> }[]) {
      if (typeof insert !== "string") continue;
      const text: ScriptText = { type: "text", text: clean(insert), styles: stylesOf(attributes) };
      const href = (attributes.link as { href?: unknown } | null | undefined)?.href;
      if (typeof href === "string") parts.push({ type: "link", href: clean(href), content: [text] });
      else add(text);
    }
  }
  return parts;
}

const elementsOf = (parent: Y.XmlFragment) => (parent.toArray() as Node[]).filter((node) => node instanceof Y.XmlElement);

const tableOf = (table: Y.XmlElement): ScriptTableContent => ({
  type: "tableContent",
  rows: elementsOf(table).map((row) => ({
    cells: elementsOf(row).map((cell) => ({ type: "tableCell", props: propsOf(cell), content: inlineOf(cell) })),
  })),
});

/** The blocks of a document, in order. */
export function scriptBlocks(doc: Y.Doc): ScriptBlock[] {
  const top: OpenBlock[] = [];
  /** Block containers and groups still to be read, with the list their blocks go into. */
  const stack: { node: Node; into: OpenBlock[]; depth: number }[] = [];
  const push = (parent: Y.XmlFragment, into: OpenBlock[], depth: number) => {
    for (const node of (parent.toArray() as Node[]).reverse()) stack.push({ node, into, depth });
  };
  push(doc.getXmlFragment(SCRIPT_FRAGMENT), top, 1);
  for (let next = stack.pop(); next; next = stack.pop()) {
    const { node, into, depth } = next;
    if (!(node instanceof Y.XmlElement)) continue;
    if (node.nodeName === "blockGroup") {
      push(node, into, depth);
      continue;
    }
    if (node.nodeName !== "blockContainer") continue;
    const id = node.getAttribute("id") as unknown;
    const [content, ...below] = elementsOf(node);
    if (!content) continue;
    const block: OpenBlock = {
      id: typeof id === "string" ? clean(id) : "",
      type: content.nodeName,
      props: propsOf(content),
      ...(content.nodeName === "table" ? { content: tableOf(content) } : content.length > 0 || wordsOf(content) ? { content: inlineOf(content) } : {}),
      children: [],
    };
    into.push(block);
    const nested = depth < SCRIPT_BLOCK_DEPTH ? { into: block.children, depth: depth + 1 } : { into, depth };
    for (const group of below.reverse()) stack.push({ node: group, ...nested });
  }
  return top;
}

/** The marks of a text as the editor stores them. */
const marksOf = (styles: ScriptBlockProps, href?: string) => ({
  ...Object.fromEntries(Object.entries(styles).flatMap(([name, value]) => (value === false ? [] : [[name, value === true ? {} : { stringValue: String(value) }]]))),
  ...(href === undefined ? {} : { link: { href } }),
});

function writeInline(element: Y.XmlElement, content: readonly ScriptInline[]) {
  const nodes: (Y.XmlText | Y.XmlElement)[] = [];
  let line: { insert: string; attributes: object }[] = [];
  const endLine = () => {
    if (line.length === 0) return;
    const text = new Y.XmlText();
    text.applyDelta(line);
    nodes.push(text);
    line = [];
  };
  for (const part of content) {
    const link = part.type === "link" ? part.href : undefined;
    for (const { text, styles } of part.type === "link" ? part.content : [part]) {
      // In code a line break is a character; elsewhere it is an element of its own.
      const pieces = element.nodeName === "codeBlock" ? [text] : text.split("\n");
      pieces.forEach((insert, at) => {
        if (at > 0) {
          endLine();
          nodes.push(new Y.XmlElement("hardBreak"));
        }
        if (insert) line.push({ insert, attributes: marksOf(styles, link) });
      });
    }
  }
  endLine();
  element.insert(0, nodes);
}

const setProps = (element: Y.XmlElement, props: ScriptBlockProps) => {
  for (const [name, value] of Object.entries(props)) element.setAttribute(name, value as string);
};

function containerOf(block: ScriptBlock): Y.XmlElement {
  const container = new Y.XmlElement("blockContainer");
  container.setAttribute("id", block.id);
  const content = new Y.XmlElement(block.type);
  setProps(content, block.props);
  if (block.content && "rows" in block.content) {
    content.insert(0, block.content.rows.map((row) => {
      const line = new Y.XmlElement("tableRow");
      line.insert(0, row.cells.map((cell) => {
        const box = new Y.XmlElement("tableCell");
        setProps(box, cell.props);
        const words = new Y.XmlElement("tableParagraph");
        writeInline(words, cell.content);
        box.insert(0, [words]);
        return box;
      }));
      return line;
    }));
  } else if (block.content) writeInline(content, block.content as readonly ScriptInline[]);
  const parts: Y.XmlElement[] = [content];
  if (block.children.length > 0) parts.push(groupOf(block.children));
  container.insert(0, parts);
  return container;
}

/** A group of blocks for a document. Blocks are nested at most `SCRIPT_BLOCK_DEPTH` deep, so this may recurse. */
export function groupOf(blocks: readonly ScriptBlock[]): Y.XmlElement {
  const group = new Y.XmlElement("blockGroup");
  group.insert(0, blocks.map(containerOf));
  return group;
}

/** Copies what is below `from` to below `to`, which is empty. */
function copyChildren(from: Y.XmlFragment, to: Y.XmlFragment) {
  const stack: [Y.XmlFragment, Y.XmlFragment][] = [[from, to]];
  for (let next = stack.pop(); next; next = stack.pop()) {
    const [source, target] = next;
    const copies = (source.toArray() as Node[]).map((node) => {
      if (node instanceof Y.XmlText) {
        const text = new Y.XmlText();
        text.applyDelta(node.toDelta() as unknown[]);
        return text;
      }
      if (!(node instanceof Y.XmlElement)) return node.clone();
      const element = new Y.XmlElement(node.nodeName);
      for (const [name, value] of Object.entries(node.getAttributes())) element.setAttribute(name, value as string);
      return element;
    });
    target.insert(0, copies as Y.XmlElement[]);
    (source.toArray() as Node[]).forEach((node, at) => {
      if (node instanceof Y.XmlElement) stack.push([node, copies[at] as Y.XmlElement]);
    });
  }
}

/**
 * Puts the content of `source` in place of what `doc` holds, as an edit like any other. The
 * group at the top stays the same one, so a block that someone adds at this moment, before they
 * have heard of it, still has its place.
 */
export function replaceScript(doc: Y.Doc, source: Y.Doc, origin?: object): void {
  doc.transact(() => {
    const root = doc.getXmlFragment(SCRIPT_FRAGMENT);
    const from = source.getXmlFragment(SCRIPT_FRAGMENT);
    const [group, newGroup] = [root.get(0), from.get(0)];
    if (root.length === 1 && from.length === 1 && group instanceof Y.XmlElement && newGroup instanceof Y.XmlElement && group.nodeName === newGroup.nodeName) {
      group.delete(0, group.length);
      copyChildren(newGroup, group);
      return;
    }
    root.delete(0, root.length);
    copyChildren(from, root);
  }, origin);
}
