/** Download links for many raw files. A link is a credential: it is never logged, shown or stored. */
import { RAW_LINKS_LIMIT, type RawLink } from "@repo/shared";
import { api } from "./api-client";
import { steadily } from "./raw-retry";

/** A link this close to its end is not begun with. */
const MARGIN_MS = 10_000;

interface Held {
  link: RawLink;
  until: number;
  /** Which answer it came in. */
  round: number;
  /** The round of the refused link it was asked for in place of. */
  replaces?: number;
}

export class RawLinkSource {
  private readonly links = new Map<string, Held>();
  private round = 0;
  /** Those who wait for a batch find their link in the answer, instead of asking too. */
  private turn: Promise<unknown> = Promise.resolve();

  /** `upcoming` names the files that will need a link, in order. */
  constructor(
    private readonly projectId: string,
    private readonly upcoming: () => readonly string[],
  ) {}

  /** The link of a file, or why there is none. `refused` is one that storage did not take. */
  get(id: string, signal: AbortSignal, refused?: string): Promise<RawLink> {
    const link = this.turn.then(() => this.look(id, signal, refused));
    this.turn = link.catch(() => undefined);
    return link;
  }

  /**
   * Storage took the link of this file. If it was asked for in place of a refused one, then
   * the links were at fault and not the storage: those as old as the refused one are over.
   */
  worked(id: string) {
    const replaced = this.links.get(id)?.replaces;
    if (replaced === undefined) return;
    for (const [other, { round }] of this.links) if (round <= replaced) this.links.delete(other);
  }

  forget() {
    this.links.clear();
  }

  private async look(id: string, signal: AbortSignal, refused?: string): Promise<RawLink> {
    signal.throwIfAborted();
    const now = Date.now();
    for (const [other, { until }] of this.links) if (until <= now) this.links.delete(other);

    const known = this.links.get(id);
    const isRefused = known !== undefined && "url" in known.link && known.link.url === refused;
    if (known && !isRefused) return known.link;

    // A refused link says nothing of the others yet, so only its own file asks again.
    const ids = isRefused
      ? [id]
      : [...new Set([id, ...this.upcoming()])].filter((other) => !this.links.has(other)).slice(0, RAW_LINKS_LIMIT);
    const { files, until } = await steadily(async () => {
      const askedAt = Date.now();
      const answer = await api.getRawDownloadLinks(this.projectId, ids, signal);
      return { files: answer.files, until: askedAt + answer.expiresInSeconds * 1000 - MARGIN_MS };
    }, signal);
    signal.throwIfAborted();
    this.round += 1;
    const replaces = isRefused ? known.round : undefined;
    for (const link of files) this.links.set(link.id, { link, until, round: this.round, replaces });
    return this.links.get(id)?.link ?? { id, denied: "not_found" };
  }
}
