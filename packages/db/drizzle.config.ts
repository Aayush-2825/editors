import { defineConfig } from "drizzle-kit";

try {
  process.loadEnvFile("../../.env");
} catch {
  // No .env file: the variables come from the environment.
}

// `generate` needs no connection; `migrate` and `studio` need the variable.
const databaseUrl =
  process.env.MIGRATOR_DATABASE_URL ?? "postgresql://app_migrator@localhost:5432/agency_workspace";

export default defineConfig({
  schema: "./src/schema/tables.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: databaseUrl,
  },
  strict: true,
  verbose: true,
});
