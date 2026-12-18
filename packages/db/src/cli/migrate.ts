import { migrateDatabase } from "../maintenance.js";
import { requireEnv } from "./env.js";

migrateDatabase(requireEnv("MIGRATOR_DATABASE_URL"))
  .then(() => console.log("All migrations applied."))
  .catch((err: unknown) => {
    console.error("Migration failed:", err);
    process.exit(1);
  });
