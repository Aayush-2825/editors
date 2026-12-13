import { createDb, type DbClientHandle } from "../src/client.js";
import { resetDatabase } from "../src/maintenance.js";

const serverUrl =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres_dev_password_change_me@localhost:5432/agency_workspace";

/** A migrated throwaway database on the same server; `drop()` removes it. */
export async function createTempDatabase(
  label: string,
): Promise<{ handle: DbClientHandle; drop: () => Promise<void> }> {
  const name = `codec_${label}_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;

  const admin = createDb(serverUrl, { max: 1 });
  await admin.pool.query(`CREATE DATABASE "${name}"`);
  await resetDatabase(url.toString());
  const handle = createDb(url.toString());

  return {
    handle,
    drop: async () => {
      await handle.close();
      await admin.pool.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await admin.close();
    },
  };
}
