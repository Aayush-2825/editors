/**
 * Naming people in a comment, as the server reads it (CONVERSATIONS-PLAN §3): the words say
 * `@Name` and the ids travel beside them. Only names are ever shown.
 */

export type MentionSubject = { kind: "video" | "script_version" | "task" | "script"; id: string };

export interface MentionCandidate {
  userId: string;
  name: string;
}

/** A comment as it says whom it names. Outside the team there is no id. */
export interface Mention {
  name: string;
}

/** What `errorCopy` says of a name that may not see the comment. */
export const MENTION_REFUSED = "MENTION_NOT_VISIBLE";

const WORD = /[\p{L}\p{N}_]/u;

/** The name being typed at the caret, and where its `@` stands. An `@` inside a word is an address. */
export function mentionAt(text: string, caret: number): { at: number; query: string } | null {
  const head = text.slice(0, caret);
  const at = head.lastIndexOf("@");
  if (at === -1 || (at > 0 && WORD.test(head[at - 1]!))) return null;
  const query = head.slice(at + 1);
  // Longer than a name is likely to be: they have moved on.
  return query.length > 60 || query.startsWith(" ") || query.includes("\n") ? null : { at, query };
}

/**
 * Where the words say `@name`, longest name first, as the server marks them. With `once`, each
 * person stands for one place only.
 */
export function mentionRanges<P extends Mention>(text: string, people: readonly P[], once = false) {
  const left = [...people].sort((a, b) => b.name.length - a.name.length);
  const ranges: { from: number; to: number; person: P }[] = [];
  let end = 0;
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if (at < end || (at > 0 && WORD.test(text[at - 1]!))) continue;
    const found = left.findIndex((one) => text.startsWith(one.name, at + 1) && !WORD.test(text[at + 1 + one.name.length] ?? ""));
    if (found === -1) continue;
    const person = left[found]!;
    if (once) left.splice(found, 1);
    end = at + 1 + person.name.length;
    ranges.push({ from: at, to: end, person });
  }
  return ranges;
}

/** The ids to send: of those picked, whoever the words still name. */
export const mentionedIds = (text: string, picked: readonly MentionCandidate[]): string[] =>
  mentionRanges(text, picked, true).map(({ person }) => person.userId);
