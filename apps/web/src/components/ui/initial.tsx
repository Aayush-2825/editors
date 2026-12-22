import { initialsOf } from "./avatar";

/**
 * A person in a line of text: an 18px circle with one initial, because two do not
 * fit in 18px at the smallest text size of 12px. The name stands beside it.
 */
export function Initial({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-4.5 shrink-0 items-center justify-center rounded-full bg-selected text-caption text-fg-primary"
    >
      {initialsOf(name).slice(0, 1)}
    </span>
  );
}
