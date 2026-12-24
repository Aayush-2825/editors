/** Download links for many raw files. A link is a credential: it is never logged, shown or stored. */
import { RAW_LINKS_LIMIT, type RawLink } from "@repo/shared";
import { api } from "./api-client";
import { patiently } from "./patiently";

/** A link this close to its end is not begun with. */
const MARGIN_MS = 10_000;

export class RawLinkSource {
  private readonly links = new Map<string, { link: RawLink; until: number }>();
  /** Those who wait for a batch find their link in the answer, instead of asking too. */
  private turn: Promise<unknown> = Promise.resolve();

  /** `upcoming` names the files that will need a link, in order. */
  constructor(
    private readonly projectId: string,
    private readonly upcoming: () => readonly string[],
  ) {}

  /** The link of a file, or why there is none. `refused` is one that storage no longer took. */
  get(id: string, signal: AbortSignal, refused?: string): Promise<RawLink> {
    const link = this.turn.then(() => this.look(id, signal, refused));
    this.turn = link.catch(() => undefined);
    return link;
  }

  forget() {
    this.links.clear();
  }

  private async look(id: string, signal: AbortSignal, refused?: string): Promise<RawLink> {
    signal.throwIfAborted();
    const known = this.links.get(id);
    const isRefused = known !== undefined && "url" in known.link && known.link.url === refused;
    if (known && !isRefused && known.until > Date.now()) return known.link;

    // Those made together run out together.
    const over = Math.max(Date.now(), isRefused ? known.until : 0);
    for (const [other, { until }] of this.links) if (until <= over) this.links.delete(other);

    const ids = [...new Set([id, ...this.upcoming()])].filter((other) => !this.links.has(other)).slice(0, RAW_LINKS_LIMIT);
    const { files, until } = await patiently(async () => {
      const askedAt = Date.now();
      const answer = await api.getRawDownloadLinks(this.projectId, ids, signal);
      return { files: answer.files, until: askedAt + answer.expiresInSeconds * 1000 - MARGIN_MS };
    }, signal);
    signal.throwIfAborted();
    for (const link of files) this.links.set(link.id, { link, until });
    return this.links.get(id)?.link ?? { id, denied: "not_found" };
  }
}
