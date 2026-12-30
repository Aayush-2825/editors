/**
 * A folder, drawn: what stands in a grid for a folder (DESIGN_SYSTEM 12.10). A full one has
 * its contents peeking out, which rise when the tile is pointed at or has the focus. The
 * cards say "something is in here", not what: they are not previews of its files.
 */
const CARD = "motion-safe:transition-transform motion-safe:duration-120 ease-ui";

export function FolderArt({ shape, className }: { shape: "folder" | "empty-folder"; className?: string }) {
  return (
    <svg data-glyph={shape} aria-hidden="true" viewBox="0 0 160 110" className={className}>
      <path d="M20 30a6 6 0 0 1 6-6h34l10 10h64a6 6 0 0 1 6 6v52H20Z" className="fill-folder-back" />
      {shape === "folder" ? (
        <>
          <g className={`${CARD} motion-safe:group-focus-within/media:-translate-x-2 motion-safe:group-focus-within/media:-translate-y-3 motion-safe:group-hover/media:-translate-x-2 motion-safe:group-hover/media:-translate-y-3`}>
            <g transform="rotate(-9 55 50)">
              <rect x="32" y="28" width="50" height="40" rx="4" className="fill-folder-clip" />
              <path d="M51 40l14 8-14 8Z" className="fill-folder-ink" />
            </g>
          </g>
          <g className={`${CARD} motion-safe:group-focus-within/media:translate-x-2 motion-safe:group-focus-within/media:-translate-y-3 motion-safe:group-hover/media:translate-x-2 motion-safe:group-hover/media:-translate-y-3`}>
            <g transform="rotate(9 105 50)">
              <rect x="80" y="28" width="50" height="40" rx="4" className="fill-folder-photo" />
              <circle cx="94" cy="40" r="5" className="fill-folder-ink" />
              <path d="M84 64l18-18 14 12 10-8v14Z" className="fill-folder-ink" />
            </g>
          </g>
          <g className={`${CARD} motion-safe:group-focus-within/media:-translate-y-2 motion-safe:group-hover/media:-translate-y-2`}>
            <rect x="56" y="24" width="48" height="42" rx="4" className="fill-folder-page" />
            <path d="M66 36h28M66 44h28M66 52h18" strokeWidth="3" strokeLinecap="round" className="stroke-folder-ink" />
          </g>
        </>
      ) : null}
      <path d="M16 58a6 6 0 0 1 6-6h116a6 6 0 0 1 6 6l-4 38a6 6 0 0 1-6 5H26a6 6 0 0 1-6-5Z" className="fill-folder-front" />
    </svg>
  );
}
