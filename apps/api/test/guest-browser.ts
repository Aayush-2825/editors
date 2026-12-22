/** A guest's browser, and share links to open with it. */
import { createHash, randomUUID } from "node:crypto";
import { shareLinks } from "@repo/db/testing";
import type { LightMyRequestResponse } from "fastify";
import { app, handle } from "./fixtures.js";

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** Keeps cookies as a browser does: by name and path, sent only under that path. */
export class Browser {
  private readonly jar = new Map<string, { path: string; pair: string }>();
  static addresses = 0;

  constructor(private readonly ip = `10.1.${Math.floor(++Browser.addresses / 250)}.${Browser.addresses % 250}`) {}

  async send(method: "GET" | "POST", url: string, payload?: object, headers: Record<string, string> = {}): Promise<LightMyRequestResponse> {
    const cookie = [...this.jar.values()]
      .filter(({ path }) => path === "/" || url === path || url.startsWith(`${path}/`))
      .map(({ pair }) => pair)
      .join("; ");
    const response = await app.inject({
      method,
      url,
      headers: { "x-forwarded-for": this.ip, ...(cookie ? { cookie } : {}), ...headers },
      ...(payload ? { payload } : {}),
    });
    for (const header of [response.headers["set-cookie"] ?? []].flat()) this.keep(header);
    return response;
  }

  keep(header: string) {
    const [pair, ...attributes] = header.split(";").map((part) => part.trim());
    const path = attributes.find((a) => a.startsWith("Path="))?.slice(5) ?? "/";
    this.jar.set(`${pair!.split("=")[0]}|${path}`, { path, pair: pair! });
  }

  enter(token: string, body: { name: string; email: string; passcode?: string }) {
    return this.send("POST", `/api/v1/share/${token}/guest`, body);
  }

  view(token: string) {
    return this.send("GET", `/api/v1/share/${token}`);
  }

  comment(token: string, versionId = "version-a", body = "Trim it") {
    return this.send("POST", `/api/v1/share/${token}/versions/${versionId}/comments`, { body, frame: 0 });
  }
}

/** A review link to `asset-a` of workspace A that may comment, unless told otherwise. */
export async function makeLink(over: Partial<typeof shareLinks.$inferInsert> = {}) {
  const id = randomUUID();
  const token = `token-${id}`;
  await handle.db.insert(shareLinks).values({
    id,
    workspaceId: "a",
    tokenHash: sha256(token),
    scopeType: "deliverable",
    mode: "review",
    deliverableId: "asset-a",
    canComment: true,
    ...over,
  });
  return { id, token };
}
