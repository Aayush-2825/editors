import { inArray, or } from "@repo/db";

type Column = Parameters<typeof inArray>[0];
type Condition = NonNullable<ReturnType<typeof or>>;

/** `column` is one of `ids`, or `undefined` when there are none. */
export function among(column: Column, ids: readonly string[]): Condition | undefined {
  return ids.length > 0 ? inArray(column, [...ids]) : undefined;
}

/** Any of the conditions that exist; `undefined` when none does (skip the query). */
export function anyOf(...conditions: (Condition | undefined)[]): Condition | undefined {
  const present = conditions.filter((c): c is Condition => c !== undefined);
  return present.length > 0 ? or(...present) : undefined;
}

export const unique = (ids: readonly (string | null | undefined)[] = []): string[] => [
  ...new Set(ids.filter((id): id is string => typeof id === "string")),
];
