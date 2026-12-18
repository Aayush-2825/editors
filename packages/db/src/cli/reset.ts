import { assertResettable, ResetRefusedError, resetDatabase } from "../maintenance.js";
import { requireEnv } from "./env.js";

async function main(): Promise<void> {
  const databaseUrl = requireEnv("MIGRATOR_DATABASE_URL");
  assertResettable({
    databaseUrl,
    nodeEnv: process.env.NODE_ENV,
    confirmed: process.argv.includes("--yes"),
  });

  const target = new URL(databaseUrl);
  console.log(`Resetting database ${target.pathname.slice(1)} on ${target.hostname}…`);
  await resetDatabase(databaseUrl);
  console.log("Database reset and all migrations applied.");
}

main().catch((err: unknown) => {
  if (err instanceof ResetRefusedError) {
    console.error(err.message);
  } else {
    console.error("Database reset failed:", err);
  }
  process.exit(1);
});
