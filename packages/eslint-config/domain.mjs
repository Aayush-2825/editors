import { config as base } from "./base.mjs";

/**
 * Lint config for `@repo/domain` (ARCHITECTURE §4). The state machines are
 * pure: no database, driver, storage, auth or billing imports, and no I/O.
 * A3.2 opens one persistence module to the scoped repository of `@repo/db`.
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
  message: "@repo/domain is pure: state machines take state and context, never a database.",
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
  message: "@repo/domain does not call services; return effects and let the caller run them.",
};

const IO = {
  group: ["node:fs", "node:fs/*", "node:net", "node:http", "node:https", "node:child_process", "fs", "net", "http", "https", "child_process"],
  message: "@repo/domain performs no I/O.",
};

export const config = [
  ...base,
  { rules: { "no-restricted-imports": ["error", { patterns: [DATABASE, SERVICES, IO] }] } },
];

export default config;
