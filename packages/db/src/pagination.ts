/**
 * Keyset pagination: a list is ordered by `(sort key, id)` and a page starts
 * after the last row of the one before. The cursor carries the sort key as
 * Postgres stores it, to the microsecond: cut to the milliseconds of a JS
 * `Date`, rows that share a millisecond would be skipped or repeated at a page
 * edge. It names the list, order and filters it came from and is refused for any
 * other; that is not access control, which stays in the query.
 */
import { createHash } from "node:crypto";
import { cursorPayloadSchema, MAX_CURSOR_LENGTH } from "@repo/shared";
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
 * A sort key that is not one column: a `timestamptz` expression that is never
 * null, with the name that binds its cursors in place of a column's.
 */
export interface NamedSortKey {
  readonly name: string;
  readonly expression: SQL;
}

function scopeOf(list: string, sortBy: AnyColumn | NamedSortKey, direction: string, filters: ListFilters): string {
  const canonical = Object.entries(filters)
    .filter(([, value]) => value !== undefined && value !== "")
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const hash = createHash("sha256").update(JSON.stringify(canonical)).digest("base64url");
  return `${list}:${sortBy.name}:${direction}:${hash}`;
}

function decodeCursor(cursor: string, scope: string): { k: string; id: string } {
  // `Buffer` skips what is not base64url, so the shape is checked first.
  if (cursor.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new InvalidCursorError();
  let parsed;
  try {
    parsed = cursorPayloadSchema.safeParse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
  } catch {
    throw new InvalidCursorError();
  }
  if (!parsed.success || parsed.data.s !== scope) throw new InvalidCursorError();
  // Postgres would refuse a day that does not exist with a 500; refuse it here.
  const millis = `${parsed.data.k.slice(0, 23)}Z`;
  const date = new Date(millis);
  if (Number.isNaN(date.getTime()) || date.toISOString() !== millis) throw new InvalidCursorError();
  return parsed.data;
}

const encodeCursor = (k: string, id: string, s: string) =>
  Buffer.from(JSON.stringify({ k, id, s })).toString("base64url");

export interface PageRequest {
  /** The list's name, its own among all paged lists. */
  readonly list: string;
  /** Everything else that decides which rows are listed. */
  readonly filters?: ListFilters;
  /** A `timestamptz` column that is never null, or a named expression. */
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
  const last = cursor === undefined ? null : decodeCursor(cursor, scope);
  const compare = direction === "asc" ? sql.raw(">") : sql.raw("<");
  const order = direction === "asc" ? asc : desc;
  const sortKey = "expression" in sortBy ? sortBy.expression : sortBy;
  return {
    key: sql<string>`to_char(${sortKey} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    after: last ? sql`(${sortKey}, ${id}) ${compare} (${last.k}::timestamptz, ${last.id})` : undefined,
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
      return { items, nextCursor: rows.length > limit && tail ? encodeCursor(lastKey, idOf(tail), scope) : null };
    },
  };
}
