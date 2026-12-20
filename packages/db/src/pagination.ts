/**
 * Keyset pagination: a list is ordered by `(sort key, id)` and a page starts
 * after the last row of the one before. The cursor carries the sort key as
 * Postgres stores it, to the microsecond: cut to the milliseconds of a JS
 * `Date`, rows that share a millisecond would be skipped or repeated at a page
 * edge. It carries no scope; tenancy and visibility stay in the query.
 */
import { cursorPayloadSchema } from "@repo/shared";
import { asc, desc, sql, type AnyColumn, type SQL } from "drizzle-orm";

export class InvalidCursorError extends Error {
  constructor() {
    super("Invalid pagination cursor.");
    this.name = "InvalidCursorError";
  }
}

function decodeCursor(cursor: string): { k: string; id: string } {
  let parsed;
  try {
    parsed = cursorPayloadSchema.safeParse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
  } catch {
    throw new InvalidCursorError();
  }
  if (!parsed.success) throw new InvalidCursorError();
  // Postgres would refuse a day that does not exist with a 500; refuse it here.
  const millis = `${parsed.data.k.slice(0, 23)}Z`;
  const date = new Date(millis);
  if (Number.isNaN(date.getTime()) || date.toISOString() !== millis) throw new InvalidCursorError();
  return parsed.data;
}

const encodeCursor = (k: string, id: string) => Buffer.from(JSON.stringify({ k, id })).toString("base64url");

export interface PageRequest {
  /** A `timestamptz` column that is never null. */
  readonly sortBy: AnyColumn;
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
export function keyset({ sortBy, id, direction, limit, cursor }: PageRequest) {
  const last = cursor === undefined ? null : decodeCursor(cursor);
  const compare = direction === "asc" ? sql.raw(">") : sql.raw("<");
  const order = direction === "asc" ? asc : desc;
  return {
    key: sql<string>`to_char(${sortBy} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    after: last ? sql`(${sortBy}, ${id}) ${compare} (${last.k}::timestamptz, ${last.id})` : undefined,
    orderBy: [order(sortBy), order(id)] as [SQL, SQL],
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
      return { items, nextCursor: rows.length > limit && tail ? encodeCursor(lastKey, idOf(tail)) : null };
    },
  };
}
