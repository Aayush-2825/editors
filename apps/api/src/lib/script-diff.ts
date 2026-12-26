/** Two versions of a script, block by block (SCRIPTS-V2-PLAN §5.2). */
import { eachScriptBlock, scriptBlockText, type ScriptBlock, type ScriptBlockChange } from "@repo/shared";

interface Side {
  readonly content: readonly ScriptBlock[] | null;
  readonly plainText: string;
}
interface Entry {
  readonly blockId: string;
  readonly type: string;
  readonly text: string;
  /** Everything of the block that can change, without what is below it. */
  readonly whole: string;
}

/** By id, in reading order. A document may hold an id twice: the second is one of its own. */
function keyed(entries: Iterable<Entry>): Map<string, Entry> {
  const found = new Map<string, Entry>();
  for (const entry of entries) {
    let key = entry.blockId;
    for (let n = 2; found.has(key); n += 1) key = `${entry.blockId}#${n}`;
    found.set(key, { ...entry, blockId: key });
  }
  return found;
}

function* blocksOf(content: readonly ScriptBlock[]): Generator<Entry> {
  for (const { id, type, props, content: words } of eachScriptBlock(content)) {
    yield { blockId: id, type, text: scriptBlockText({ type, props, ...(words ? { content: words } : {}) }), whole: JSON.stringify([type, props, words]) };
  }
}

/** A line is known by its words alone: it can come and go, and not change. */
function* linesOf(plainText: string): Generator<Entry> {
  for (const line of plainText.split("\n")) if (line !== "") yield { blockId: line, type: "line", text: line, whole: line };
}

/**
 * What became of each block, in the order of the newer version; one that is gone stands after
 * the block it used to follow. A version from before blocks were kept makes it a comparison of lines.
 */
export function diffScripts(before: Side, after: Side): ScriptBlockChange[] {
  const byBlock = before.content !== null && after.content !== null;
  const entriesOf = (side: Side) => keyed(byBlock ? blocksOf(side.content!) : linesOf(side.plainText));
  const [old, now] = [entriesOf(before), entriesOf(after)];

  const gone = new Map<string | null, Entry[]>();
  let last: string | null = null;
  for (const [key, entry] of old) {
    if (now.has(key)) last = key;
    else gone.set(last, [...(gone.get(last) ?? []), entry]);
  }
  const changes: ScriptBlockChange[] = [];
  const removed = (after: string | null) => {
    for (const { blockId, type, text } of gone.get(after) ?? []) changes.push({ blockId, type, change: "removed", before: text, after: null });
  };
  removed(null);
  for (const [key, entry] of now) {
    const was = old.get(key);
    changes.push({
      blockId: entry.blockId,
      type: entry.type,
      change: !was ? "added" : was.whole === entry.whole ? "same" : "changed",
      before: was?.text ?? null,
      after: entry.text,
    });
    removed(key);
  }
  return changes;
}
