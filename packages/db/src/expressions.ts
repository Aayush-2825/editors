/**
 * The SQL that apps need beyond the predicate helpers of §5.3, as named
 * expressions, so that the raw `sql` template stays inside this package.
 * Values are always bound as parameters.
 */
import { ilike, or, sql, type AnyColumn, type SQL } from "drizzle-orm";

/** `count(*)` of the rows that match `condition`. */
export function countWhere(condition: SQL): SQL<number> {
  return sql<number>`count(*) filter (where ${condition})::int`;
}

/** Sum of a column, 0 when there are no rows. */
export function sumOrZero(column: AnyColumn): SQL<number> {
  return sql<number>`coalesce(sum(${column}), 0)::bigint`.mapWith(Number);
}

/** Largest value of a column, `fallback` when there are no rows. */
export function maxOr(column: AnyColumn, fallback: number): SQL<number> {
  return sql<number>`coalesce(max(${column}), ${fallback}::int)::int`;
}

/** `column` is later than `since`; every row matches when `since` is null. */
export function newerThan(column: AnyColumn, since: AnyColumn): SQL {
  return sql`${column} > coalesce(${since}, to_timestamp(0))`;
}

export function equalsIgnoreCase(column: AnyColumn, value: string): SQL {
  return sql`lower(${column}) = lower(${value})`;
}

/**
 * English full-text match on `title` (plus `body`), or a case-insensitive
 * pattern match on `title`.
 */
export function matchesText(input: {
  title: AnyColumn;
  body?: AnyColumn;
  query: string;
  likePattern: string;
}): SQL {
  const document = input.body
    ? sql`${input.title} || ' ' || coalesce(${input.body}, '')`
    : sql`${input.title}`;
  return or(
    sql`to_tsvector('english', ${document}) @@ plainto_tsquery('english', ${input.query})`,
    ilike(input.title, input.likePattern),
  )!;
}
