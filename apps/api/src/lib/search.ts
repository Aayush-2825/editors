/** A `LIKE` pattern that finds the text anywhere, as it is written: `%` and `_` stand for themselves. */
export const containing = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;
