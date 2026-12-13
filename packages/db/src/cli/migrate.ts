import { migrateDatabase } from "../maintenance.js";

const DEFAULT_DATABASE_URL =
  "postgresql://postgres:postgres_dev_password_change_me@localhost:5432/agency_workspace";

migrateDatabase(process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL)
  .then(() => console.log("All migrations applied."))
  .catch((err: unknown) => {
    console.error("Migration failed:", err);
    process.exit(1);
  });
