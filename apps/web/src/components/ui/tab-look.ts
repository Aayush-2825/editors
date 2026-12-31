/**
 * The one look of a tab, wherever tabs are (the Inbox's): flat parts that share their edges,
 * the chosen one with a fill and a 2px accent line under it. A radio group, a tab list and a
 * row of links keep their own roles and share only this.
 */
export const TAB_STRIP = "filter-bar flex w-max max-w-full flex-wrap pt-px pl-px";

/** Each part has its edge and lies over the one before it by that edge, also where they wrap. */
export const TAB_LOOK = [
  "relative -mt-px -ml-px inline-flex h-control-flat shrink-0 items-center justify-center gap-2 rounded-control border border-frame px-3",
  "bg-inset text-body-sm font-semibold whitespace-nowrap text-fg-secondary transition-colors duration-120",
  "hover:bg-selected hover:text-fg-strong focus-visible:z-10",
  "max-md:min-h-11 pointer-coarse:min-h-11 pointer-coarse:min-w-11",
].join(" ");

/** For a part that knows that it is the chosen one. */
export const TAB_CHOSEN = "bg-selected text-fg-strong after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-accent-text";

/** The same, for a Radix trigger, which says so in an attribute. */
export const TAB_CHOSEN_BY_STATE = [
  "data-[state=active]:bg-selected data-[state=active]:text-fg-strong data-[state=active]:after:absolute",
  "data-[state=active]:after:inset-x-0 data-[state=active]:after:bottom-0 data-[state=active]:after:h-0.5 data-[state=active]:after:bg-accent-text",
].join(" ");
