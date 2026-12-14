import type { DbClientHandle } from "../src/client.js";
import { createTestDatabase } from "../src/test-databases.js";

/** A migrated throwaway database; `handle` connects as `app_migrator`, `drop()` removes it. */
export async function createTempDatabase(
  label: string,
): Promise<{ handle: DbClientHandle; drop: () => Promise<void> }> {
  const database = await createTestDatabase(label);
  return { handle: database.migrator, drop: database.drop };
}
