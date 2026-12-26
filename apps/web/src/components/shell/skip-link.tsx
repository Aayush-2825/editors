/** Where the link leads: the id of the page's one `<main>`, which also has `tabIndex={-1}` to take the focus. */
export const MAIN_ID = "main-content";

/** The first stop of the keyboard on every page: past the navigation. Seen only while it has the focus. */
export function SkipLink() {
  return (
    <a
      href={`#${MAIN_ID}`}
      className="sr-only rounded-control bg-raised text-body-sm font-semibold text-fg-strong focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:px-4"
    >
      Skip to main content
    </a>
  );
}
