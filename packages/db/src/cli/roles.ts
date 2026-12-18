/**
 * `pnpm db:roles` — creates `app_migrator` and `app_runtime` on an existing
 * database. Connects as the superuser (`POSTGRES_USER`) to the server and
 * database named by `DATABASE_URL`.
 */
import { provisionRoles } from "../roles.js";
import { requireEnv } from "./env.js";

async function main(): Promise<void> {
  const adminUrl = new URL(requireEnv("DATABASE_URL"));
  adminUrl.username = encodeURIComponent(requireEnv("POSTGRES_USER"));
  adminUrl.password = encodeURIComponent(requireEnv("POSTGRES_PASSWORD"));

  await provisionRoles({
    adminUrl: adminUrl.toString(),
    migratorPassword: requireEnv("APP_MIGRATOR_PASSWORD"),
    runtimePassword: requireEnv("APP_RUNTIME_PASSWORD"),
    allowCreateDatabase: (process.env.NODE_ENV ?? "").toLowerCase() !== "production",
  });
  console.log(`Roles app_migrator and app_runtime are ready on ${adminUrl.pathname.slice(1)}.`);
}

main().catch((err: unknown) => {
  console.error("Creating the database roles failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
