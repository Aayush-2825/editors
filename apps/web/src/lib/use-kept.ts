import * as React from "react";

/** Half-written things by what they are written on. The screen that shows them holds one. */
export type Kept = Map<string, unknown>;

/** State that is still there when its panel is opened again, for as long as `kept` is held. */
export function useKept<T>(kept: Kept | undefined, key: string, initial: T) {
  const [value, setValue] = React.useState<T>(() => (kept?.has(key) ? (kept.get(key) as T) : initial));
  React.useEffect(() => {
    kept?.set(key, value);
  }, [kept, key, value]);
  return [value, setValue] as const;
}
