import { config as base } from "./base.mjs";

/**
 * Lint config for `@repo/authz` (ARCHITECTURE §5). `authorize`, `allowedActions`
 * and the rules are pure: they read a loaded `PolicyContext` and never touch a
 * database, a service or the network. Only the loaders in `src/load/` (A5.2)
 * may read through the scoped repository of `@repo/db`.
 */

const DATABASE = {
  group: [
    "@repo/db",
    "@repo/db/*",
    "**/packages/db/*",
    "**/packages/db/**",
    "**/db/src/**",
    "**/db/dist/**",
    "drizzle-orm",
    "drizzle-orm/*",
    "pg",
    "pg/*",
  ],
  message: "authorize() is pure: load data in src/load/ and pass a PolicyContext.",
};

const RAW_DATABASE = {
  group: ["drizzle-orm", "drizzle-orm/*", "pg", "pg/*", "@repo/db/testing", "@repo/db/global"],
  message: "Loaders read through the scoped repository from @repo/db only.",
};

const SERVICES = {
  group: [
    "@repo/auth",
    "@repo/auth/*",
    "@repo/storage",
    "@repo/storage/*",
    "@repo/billing",
    "@repo/billing/*",
  ],
  message: "@repo/authz decides; it does not call services.",
};

const IO = {
  group: ["node:fs", "node:fs/*", "node:net", "node:http", "node:https", "node:child_process", "fs", "net", "http", "https", "child_process"],
  message: "@repo/authz performs no I/O.",
};

export const config = [
  ...base,
  { rules: { "no-restricted-imports": ["error", { patterns: [DATABASE, SERVICES, IO] }] } },
  {
    files: ["src/load/**"],
    rules: { "no-restricted-imports": ["error", { patterns: [RAW_DATABASE, SERVICES, IO] }] },
  },
  {
    files: ["**/*.test.ts", "test/**"],
    rules: { "no-restricted-imports": ["error", { patterns: [SERVICES] }] },
  },
];

export default config;
