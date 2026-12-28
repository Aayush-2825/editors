"use client";

/**
 * A comment box that offers names after an `@`. The list sits under the box, the keys stay in
 * the box, and only names are shown: the id of whoever is picked goes to the caller.
 */
import * as React from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { COMMENT_MENTIONS_LIMIT } from "@repo/shared";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/cn";
import { mentionAt, mentionedIds, type MentionCandidate, type MentionSubject } from "@/lib/mentions";
import { Textarea } from "./textarea";

/** Whom a draft comment has named so far. */
export function useMentions() {
  const [picked, setPicked] = React.useState<MentionCandidate[]>([]);
  return React.useMemo(
    () => ({
      picked,
      pick: (person: MentionCandidate) => setPicked((all) => [...all, person]),
      /** The ids the words still name. */
      ids: (body: string) => mentionedIds(body, picked),
      clear: () => setPicked([]),
    }),
    [picked],
  );
}

export interface MentionTextareaProps extends Omit<React.ComponentProps<typeof Textarea>, "value" | "onChange" | "ref"> {
  value: string;
  onValueChange: (value: string) => void;
  mentions: ReturnType<typeof useMentions>;
  /** What the comment is on. Left out, the box offers nobody. */
  subject?: MentionSubject;
  /** Who will read the comment being written. */
  audience?: "internal" | "client";
}

export const MentionTextarea = React.forwardRef<HTMLTextAreaElement, MentionTextareaProps>(function MentionTextarea(
  { value, onValueChange, mentions, subject, audience = "internal", onKeyDown, onSelect, onBlur, onFocus, readOnly, ...props },
  ref,
) {
  const box = React.useRef<HTMLTextAreaElement>(null);
  React.useImperativeHandle(ref, () => box.current!);
  const [caret, setCaret] = React.useState(0);
  const [isFocused, setFocused] = React.useState(false);
  /** Put away with Escape, or taken: not offered again while the name only grows. */
  const [closed, setClosed] = React.useState<{ at: number; query: string } | null>(null);
  /** The row chosen, and for which list: another starts at the top. */
  const [choice, setChoice] = React.useState({ list: "", index: 0 });
  const listId = React.useId();
  const place = React.useRef<number | null>(null);

  const token = subject && !readOnly && isFocused ? mentionAt(value, Math.min(caret, value.length)) : null;
  const isOpen = token !== null && !(closed !== null && closed.at === token.at && token.query.startsWith(closed.query));
  const query = isOpen ? token.query : "";

  // After a name is put in, the caret goes behind it.
  React.useLayoutEffect(() => {
    if (place.current === null) return;
    box.current?.setSelectionRange(place.current, place.current);
    place.current = null;
  }, [value]);

  const found = useQuery({
    queryKey: ["mention-candidates", subject?.kind, subject?.id, audience, query],
    queryFn: ({ signal }) => api.listMentionCandidates(subject!, audience, query, signal),
    enabled: isOpen,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
  const start = query.toLocaleLowerCase();
  // The server matches the start of a name too; an answer for fewer letters is cut to these.
  const people = isOpen ? (found.data?.candidates ?? []).filter((one) => one.name.toLocaleLowerCase().startsWith(start)) : [];
  const isFull = isOpen && mentions.ids(value).length >= COMMENT_MENTIONS_LIMIT;
  const options = isFull ? [] : people;
  const list = `${token?.at}:${query}`;
  const current = Math.min(choice.list === list ? choice.index : 0, options.length - 1);
  const setActive = (index: number) => setChoice({ list, index });

  React.useEffect(() => {
    document.getElementById(`${listId}-${current}`)?.scrollIntoView?.({ block: "nearest" });
  }, [listId, current]);

  const note = !isOpen
    ? null
    : isFull
      ? `A comment can name up to ${COMMENT_MENTIONS_LIMIT} people.`
      : found.isError
        ? "Could not load who can be mentioned."
        : found.data && !found.isPlaceholderData && people.length === 0 && !query.includes(" ")
          ? "Nobody who can see this comment matches."
          : null;

  // A dialog around the box hears Escape on the document before the box does, so the list
  // takes it on the window: the key closes the list alone.
  const isShown = options.length > 0 || note !== null;
  const tokenAt = token?.at;
  React.useEffect(() => {
    if (!isShown || tokenAt === undefined) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.target !== box.current) return;
      event.preventDefault();
      event.stopPropagation();
      setClosed({ at: tokenAt, query });
    };
    window.addEventListener("keydown", dismiss, true);
    return () => window.removeEventListener("keydown", dismiss, true);
  }, [isShown, tokenAt, query]);

  const take = (person: MentionCandidate) => {
    if (!token) return;
    const head = `${value.slice(0, token.at)}@${person.name} `;
    place.current = head.length;
    setChoice({ list: "", index: 0 });
    setCaret(head.length);
    setClosed({ at: token.at, query: `${person.name} ` });
    mentions.pick(person);
    onValueChange(head + value.slice(caret));
    box.current?.focus();
  };

  const keys = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || !isOpen || event.nativeEvent.isComposing) return;
    if (options.length === 0 || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
    } else if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
      event.preventDefault();
      take(options[current]!);
    }
  };

  return (
    <div className="flex w-full min-w-0 flex-col gap-1">
      <Textarea
        {...props}
        ref={box}
        value={value}
        readOnly={readOnly}
        aria-autocomplete={subject ? "list" : undefined}
        aria-controls={options.length ? listId : undefined}
        aria-activedescendant={options.length ? `${listId}-${current}` : undefined}
        onChange={(event) => {
          setCaret(event.target.selectionStart);
          if (!event.target.value.includes("@")) setClosed(null);
          setFocused(true);
          onValueChange(event.target.value);
        }}
        onSelect={(event) => {
          onSelect?.(event);
          setCaret(event.currentTarget.selectionStart);
        }}
        onFocus={(event) => {
          onFocus?.(event);
          setFocused(true);
        }}
        onBlur={(event) => {
          onBlur?.(event);
          setFocused(false);
        }}
        onKeyDown={keys}
      />
      {options.length ? (
        <ul id={listId} role="listbox" aria-label="People to mention" className="max-h-56 overflow-y-auto rounded-control border border-control layer-floating py-1">
          {options.map((person, index) => (
            <li
              key={person.userId}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === current}
              // The box keeps the focus, and with it the list.
              onMouseDown={(event) => event.preventDefault()}
              // A move, not an arrival: the list may open under a resting pointer.
              onMouseMove={() => setActive(index)}
              onClick={() => take(person)}
              className={cn("flex min-h-11 cursor-pointer items-center px-3 text-body-sm text-fg-primary", index === current && "bg-raised text-fg-strong")}
            >
              <span className="truncate">{person.name}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {note ? (
        <p role="status" className="text-caption text-fg-muted">
          {note}
        </p>
      ) : null}
    </div>
  );
});
