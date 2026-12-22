import type { ShareTokens } from "@repo/commands";
import { eq, workspaces, type ScopedRepository } from "@repo/db";
import { buildWorkspaceAppUrl, type DomainConfig } from "./domain.js";
import { ApiHttpError } from "./errors.js";

/** The address of a link, written again from its key. Links made before keys, or under a retired one, have none. */
export async function shareLinkUrl(
  repo: ScopedRepository,
  config: { readonly shareTokens: ShareTokens; readonly domainConfig: DomainConfig },
  link: { readonly id: string; readonly tokenKeyId: string | null },
): Promise<string> {
  const token = link.tokenKeyId === null ? null : config.shareTokens.token(link.id, link.tokenKeyId);
  if (token === null) {
    throw new ApiHttpError(409, "LINK_URL_UNAVAILABLE", "This link was made before links could be copied again. Create a new one.");
  }
  const [workspace] = await repo.select({ slug: workspaces.slug }).from(workspaces).where(eq(workspaces.id, repo.workspaceId)).limit(1);
  return `${buildWorkspaceAppUrl(workspace!.slug, config.domainConfig)}/share/${token}`;
}
