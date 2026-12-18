export function validateRealtimeEnv(source: NodeJS.ProcessEnv = process.env): void {
  const required = [
    "DATABASE_URL",
    "REDIS_URL",
    "BETTER_AUTH_SECRET",
    "API_URL",
    "APP_URL",
    "ROOT_DOMAIN",
  ] as const;
  const missing = required.filter((key) => !source[key]?.trim());
  if (missing.length > 0) {
    throw new Error(
      `Realtime startup configuration is incomplete. Missing required environment variables: ${missing.join(", ")}. Load the repository .env file (pnpm dev does this automatically).`,
    );
  }

  if ((source.BETTER_AUTH_SECRET?.trim().length ?? 0) < 32) {
    throw new Error("BETTER_AUTH_SECRET must be at least 32 characters long.");
  }

  for (const key of ["DATABASE_URL", "REDIS_URL", "API_URL", "APP_URL"] as const) {
    try {
      new URL(source[key]!);
    } catch {
      throw new Error(`${key} must be a valid absolute URL.`);
    }
  }
}
