/**
 * Every row lock and every write the server sends while something runs, in order, with
 * the values written: ids by the order they first appear, times left out. Two versions of
 * a command that record the same did the same to the database, in the same order.
 */
import { handle } from "./fixtures.js";

type Query = (this: unknown, ...args: unknown[]) => unknown;

const ISO_TIME = /\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d(?::?\d\d)?)?/g;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

function valueOf(param: unknown): unknown {
  if (param instanceof Date) return "<time>";
  if (typeof param !== "string" || !/^[[{]/.test(param)) return param;
  try {
    return JSON.parse(param) as unknown;
  } catch {
    return param;
  }
}

/** The columns an UPDATE sets or compares, or an INSERT fills; a column left to its default is not there. */
function valuesOf(text: string, params: readonly unknown[]): unknown {
  const insert = /^insert into "\w+" \(([^)]*)\) values (.*)$/s.exec(text);
  const at = (index: string) => valueOf(params[Number(index) - 1]);
  if (!insert) {
    return Object.fromEntries([...text.matchAll(/"(\w+)" (?:=|in) \(?\$(\d+)/g)].map(([, column, index]) => [column, at(index!)]));
  }
  const columns = insert[1]!.split(",").map((column) => column.trim().replaceAll('"', ""));
  return [...insert[2]!.matchAll(/\(([^()]*)\)/g)]
    .map(([, cells]) => cells!.split(",").map((cell) => cell.trim()))
    .filter((cells) => cells.length === columns.length)
    .map((cells) => Object.fromEntries(cells.flatMap((cell, i) => (cell.startsWith("$") ? [[columns[i]!, at(cell.slice(1))]] : []))));
}

function entryOf(text: string, params: readonly unknown[], tables: ReadonlySet<string>) {
  const write = /^(insert into|update|delete from) "(\w+)"/.exec(text);
  if (write) return tables.has(write[2]!) ? { [`${write[1]} ${write[2]}`]: valuesOf(text, params) } : null;
  const lock = / for (update|no key update|share|key share)\b/.exec(text);
  return lock ? `lock ${/ from "(\w+)"/.exec(text)?.[1]} ${lock[0].trim()}` : null;
}

/** Locks on any table, and writes to `tables`. `names` are ids to show by name. */
export async function recordStatements(
  options: { readonly tables: readonly string[]; readonly names: Readonly<Record<string, string>> },
  run: () => Promise<unknown>,
): Promise<unknown[]> {
  const tables = new Set(options.tables);
  const entries: unknown[] = [];
  const proto = (handle.pool as unknown as { Client: { prototype: { query: Query } } }).Client.prototype;
  const original = proto.query;
  proto.query = function (...args) {
    const [config, params] = args as [string | { text: string; values?: unknown[] }, unknown[] | undefined];
    const text = typeof config === "string" ? config : config.text;
    const entry = entryOf(text, (typeof config === "string" ? params : (config.values ?? params)) ?? [], tables);
    if (entry) entries.push(entry);
    return original.apply(this, args);
  };
  try {
    await run();
  } finally {
    proto.query = original;
  }
  const seen = new Map(Object.entries(options.names).map(([name, id]) => [id, name]));
  const label = (id: string) => {
    if (!seen.has(id)) seen.set(id, `id-${seen.size - Object.keys(options.names).length + 1}`);
    return seen.get(id)!;
  };
  return JSON.parse(JSON.stringify(entries).replace(ISO_TIME, "<time>").replace(UUID, label)) as unknown[];
}
