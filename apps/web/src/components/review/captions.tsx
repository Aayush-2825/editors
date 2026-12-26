/** Captions that exist as a file of their own. A playlist can bring its own beside these. */
export interface CaptionTrack {
  src: string;
  /** As in `<track srclang>`: `en`, `pt-BR`. */
  language: string;
  label: string;
}

/** Inside a `<video>`. Nothing where there are none: a player never offers captions it does not have. */
export function CaptionTracks({ tracks = [] }: { tracks?: readonly CaptionTrack[] }) {
  return tracks.map(({ src, language, label }) => <track key={src} kind="captions" src={src} srcLang={language} label={label} />);
}
