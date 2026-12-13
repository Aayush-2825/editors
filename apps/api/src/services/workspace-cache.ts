import type { Database } from "@repo/db";
import { findWorkspaceBySlug } from "@repo/db/lookups";
import { isWorkspaceReadable, workspaceStatusSchema } from "@repo/shared";
import type { Redis } from "ioredis";

const CACHE_TTL_SECONDS = 30;
const KEY_PREFIX = "ws:active:";

export interface WorkspaceSlugCache {
  isActive: (slug: string) => Promise<boolean>;
  invalidate: (slug: string) => Promise<void>;
}

export function createWorkspaceSlugCache(
  db: Database,
  redis?: Pick<Redis, "get" | "set" | "del" | "status">,
): WorkspaceSlugCache {
  const cacheKey = (slug: string) => `${KEY_PREFIX}${slug.trim().toLowerCase()}`;

  return {
    async isActive(slug: string): Promise<boolean> {
      const normalized = slug.trim().toLowerCase();
      if (!normalized) {
        return false;
      }

      if (redis && redis.status === "ready") {
        try {
          const cached = await redis.get(cacheKey(normalized));
          if (cached === "1") return true;
          if (cached === "0") return false;
        } catch {
          // Fall back to Postgres if Redis read fails
        }
      }

      const workspace = await findWorkspaceBySlug(db, normalized);
      const status = workspaceStatusSchema.safeParse(workspace?.status);
      const active = status.success && isWorkspaceReadable(status.data);

      if (redis && redis.status === "ready") {
        try {
          await redis.set(cacheKey(normalized), active ? "1" : "0", "EX", CACHE_TTL_SECONDS);
        } catch {
          // Ignore cache write errors
        }
      }

      return active;
    },

    async invalidate(slug: string): Promise<void> {
      const normalized = slug.trim().toLowerCase();
      if (!normalized || !redis || redis.status !== "ready") {
        return;
      }
      try {
        await redis.del(cacheKey(normalized));
      } catch {
        // Ignore cache invalidation errors
      }
    },
  };
}
