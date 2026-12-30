/**
 * The A / B / C folder family (DESIGN_SYSTEM 12.10), which every drawing in `components/icons`
 * grows from. A is the closed folder, B has its contents peeking out, C carries a strip of
 * film. The cards say "something is in here", not what: they are not previews of its files.
 *
 * Movement answers to the `poke` variant (theme.css): the tile is pointed at or has the
 * keyboard's focus. All of it is `motion-safe:`, so with reduced motion nothing changes place.
 */
export const MOVE = "pivot-self motion-safe:transition-transform motion-safe:duration-200 ease-snap";

/** The front lip tips forward on its bottom edge. */
const LIP = `${MOVE} origin-bottom motion-safe:poke:-skew-x-3 motion-safe:poke:scale-y-90`;

export const FOLDER_BACK = "M20 30a6 6 0 0 1 6-6h34l10 10h64a6 6 0 0 1 6 6v52H20Z";
export const FOLDER_FRONT = "M16 58a6 6 0 0 1 6-6h116a6 6 0 0 1 6 6l-4 38a6 6 0 0 1-6 5H26a6 6 0 0 1-6-5Z";

/** The three cards that peek out of B (video, script, picture). They fan out one after another. */
function PeekingCards() {
  return (
    <g aria-hidden="true">
      <g data-card="video" className={`${MOVE} origin-center motion-safe:poke:-translate-x-2 motion-safe:poke:-translate-y-3 motion-safe:poke:-rotate-3`}>
        <g transform="rotate(-9 55 50)">
          <rect x="32" y="28" width="50" height="40" rx="4" className="fill-folder-clip" />
          <path d="M51 40l14 8-14 8Z" className="fill-folder-ink" />
        </g>
      </g>
      <g data-card="picture" className={`${MOVE} origin-center motion-safe:delay-50 motion-safe:poke:translate-x-2 motion-safe:poke:-translate-y-3 motion-safe:poke:rotate-3`}>
        <g transform="rotate(9 105 50)">
          <rect x="80" y="28" width="50" height="40" rx="4" className="fill-folder-photo" />
          <circle cx="94" cy="40" r="5" className="fill-folder-ink" />
          <path d="M84 64l18-18 14 12 10-8v14Z" className="fill-folder-ink" />
        </g>
      </g>
      <g data-card="script" className={`${MOVE} motion-safe:delay-25 motion-safe:poke:-translate-y-3`}>
        <rect x="56" y="24" width="48" height="42" rx="4" className="fill-folder-page" />
        <path d="M66 36h28M66 44h28M66 52h18" strokeWidth="3" strokeLinecap="round" className="fill-none stroke-folder-ink" />
      </g>
    </g>
  );
}

/** C's film, standing in the pocket: it rises out of the folder as B's cards do. */
function PeekingFilm() {
  return (
    <g aria-hidden="true">
      <g data-strip="" className={`${MOVE} origin-bottom motion-safe:poke:-translate-y-3 motion-safe:poke:rotate-3`}>
        <g transform="rotate(-5 80 46)">
          <rect x="38" y="20" width="84" height="54" rx="4" strokeWidth="3" className="fill-canvas stroke-folder-front" />
          {[44, 57, 70, 83, 96, 109].map((x) => (
            <path key={x} d={`M${x} 25h7v5h-7ZM${x} 62h7v5h-7Z`} className="fill-folder-front" />
          ))}
          <path d="M74 32l15 8-15 8Z" className="fill-fg-strong" />
        </g>
      </g>
    </g>
  );
}

export type FolderShape = "folder" | "empty-folder" | "film-folder";

export function FolderArt({ shape, glyph = shape, className }: { shape: FolderShape; /** What it stands for, where that is not the folder itself. */ glyph?: string; className?: string }) {
  return (
    <svg data-glyph={glyph} aria-hidden="true" focusable="false" viewBox="0 0 160 110" className={className}>
      <path d={FOLDER_BACK} className="fill-folder-back" />
      {shape === "folder" ? <PeekingCards /> : null}
      {shape === "film-folder" ? <PeekingFilm /> : null}
      <path data-lip="" d={FOLDER_FRONT} className={`fill-folder-front ${LIP}`} />
    </svg>
  );
}
