/**
 * Keyset pagination: a list is ordered by `(sort key, id)` and a page starts
 * after the last row of the one before. The cursor carries the sort key as
 * Postgres stores it, to the microsecond: cut to the milliseconds of a JS
 * `Date`, rows that share a millisecond would be skipped or repeated at a page
 * edge. It names the list, order and filters it came from and is refused for any
 * other; that is not access control, which stays in the query.
 */
import { createHash } from "node:crypto";
import {
  cursorPayloadSchema,
  MAX_CURSOR_LENGTH,
  MAX_TEXT_CURSOR_LENGTH,
  textCursorPayloadSchema,
} from "@repo/shared";
import { asc, desc, sql, type AnyColumn, type SQL } from "drizzle-orm";

export class InvalidCursorError extends Error {
  constructor() {
    super("Invalid pagination cursor.");
    this.name = "InvalidCursorError";
  }
}

/** What narrows a list. Unset values are left out, so write defaults in. */
export type ListFilters = Readonly<Record<string, string | undefined>>;

/**
 * A sort key that is not one column: an expression that is never null, with the
 * name that binds its cursors in place of a column's. A `timestamptz` unless
 * `kind` is `text`: then it must be cut to `TEXT_SORT_KEY_LENGTH` characters and
 * carry `COLLATE "C"` itself (`projectName`), so that order, comparison and
 * cursor use one value.
 */
export interface NamedSortKey {
  readonly name: string;
  readonly expression: SQL;
  readonly kind?: "timestamp" | "text";
}

function scopeOf(list: string, sortBy: AnyColumn | NamedSortKey, direction: string, filters: ListFilters): string {
  const canonical = Object.entries(filters)
    .filter(([, value]) => value !== undefined && value !== "")
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const hash = createHash("sha256").update(JSON.stringify(canonical)).digest("base64url");
  return `${list}:${sortBy.name}:${direction}:${hash}`;
}

/** The JSON a cursor holds; the caller checks its shape. */
function readCursor(cursor: string, maxLength: number): unknown {
  // `Buffer` skips what is not base64url, so the shape is checked first.
  if (cursor.length > maxLength || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new InvalidCursorError();
  try {
    return JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw new InvalidCursorError();
  }
}

function decodeTextCursor(cursor: string, scope: string): { k: string; id: string } {
  const parsed = textCursorPayloadSchema.safeParse(readCursor(cursor, MAX_TEXT_CURSOR_LENGTH));
  if (!parsed.success || parsed.data.s !== scope) throw new InvalidCursorError();
  return { k: parsed.data.t, id: parsed.data.id };
}

function decodeCursor(cursor: string, scope: string): { k: string; id: string } {
  const parsed = cursorPayloadSchema.safeParse(readCursor(cursor, MAX_CURSOR_LENGTH));
  if (!parsed.success || parsed.data.s !== scope) throw new InvalidCursorError();
  // Postgres would refuse a day that does not exist with a 500; refuse it here.
  const millis = `${parsed.data.k.slice(0, 23)}Z`;
  const date = new Date(millis);
  if (Number.isNaN(date.getTime()) || date.toISOString() !== millis) throw new InvalidCursorError();
  return parsed.data;
}

const encodeCursor = (payload: { k: string; id: string; s: string } | { t: string; id: string; s: string }) =>
  Buffer.from(JSON.stringify(payload)).toString("base64url");

export interface PageRequest {
  /** The list's name, its own among all paged lists. */
  readonly list: string;
  /** Everything else that decides which rows are listed. */
  readonly filters?: ListFilters;
  /** A `timestamptz` column that is never null, or a named expression (which may be text). */
  readonly sortBy: AnyColumn | NamedSortKey;
  /** Unique within the list; breaks ties of `sortBy`. */
  readonly id: AnyColumn;
  readonly direction: "asc" | "desc";
  readonly limit: number;
  readonly cursor?: string;
}

/**
 * The parts of one page query. Select `key` as `cursorKey`, add `after` to the
 * conditions, order by `orderBy`, fetch `fetch` rows and hand them to `page`.
 */
export function keyset({ list, filters = {}, sortBy, id, direction, limit, cursor }: PageRequest) {
  const scope = scopeOf(list, sortBy, direction, filters);
  const byText = "expression" in sortBy && sortBy.kind === "text";
  const last = cursor === undefined ? null : (byText ? decodeTextCursor : decodeCursor)(cursor, scope);
  const compare = direction === "asc" ? sql.raw(">") : sql.raw("<");
  const order = direction === "asc" ? asc : desc;
  const sortKey = "expression" in sortBy ? sortBy.expression : sortBy;
  return {
    key: byText
      ? sql<string>`${sortKey}`
      : sql<string>`to_char(${sortKey} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    after: last
      ? sql`(${sortKey}, ${id}) ${compare} (${byText ? sql`${last.k}::text collate "C"` : sql`${last.k}::timestamptz`}, ${last.id})`
      : undefined,
    orderBy: [order(sortKey), order(id)] as [SQL, SQL],
    fetch: limit + 1,
    /** The rows of this page without their key, and the cursor of the next page if there is one. */
    page<T extends { cursorKey: string }>(rows: T[], idOf: (row: Omit<T, "cursorKey">) => string) {
      let lastKey = "";
      const items = rows.slice(0, limit).map((row): Omit<T, "cursorKey"> => {
        const { cursorKey, ...rest } = row;
        lastKey = cursorKey;
        return rest;
      });
      const tail = items.at(-1);
      if (rows.length <= limit || !tail) return { items, nextCursor: null };
      const at = { id: idOf(tail), s: scope };
      return { items, nextCursor: encodeCursor(byText ? { t: lastKey, ...at } : { k: lastKey, ...at }) };
    },
  };
}
