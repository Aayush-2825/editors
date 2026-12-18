import { config as base } from "./base.mjs";

/**
 * Lint config for apps that reach the database (ARCHITECTURE §5.3): apps go
 * through the scoped repository of `@repo/db`, never through Drizzle, `pg` or
 * the unscoped entry points.
 */

const DRIVERS = {
  group: ["drizzle-orm", "drizzle-orm/*", "pg", "pg/*"],
  message: "Apps query through the workspace-scoped repository from @repo/db.",
};

const RAW_DB = {
  // Everything but the public entry points, including a relative path into the package.
  group: [
    "@repo/db/testing",
    "@repo/db/dist/*",
    "@repo/db/src/*",
    "**/packages/db/*",
    "**/packages/db/**",
  ],
  message: "Unscoped database access is for *.test.ts files and test/ paths only.",
};

const GLOBAL_REPO = {
  group: ["@repo/db/global"],
  message: "globalRepo is for the auth and platform modules only.",
};

const RAW_EXPORTS = {
  name: "@repo/db",
  importNames: ["sql", "createDbFromPool", "createPgPool", "rawDatabase"],
  message: "Not available to apps; use the helpers that @repo/db exports.",
};

const restrict = (...groups) => ({
  "no-restricted-imports": ["error", { paths: [RAW_EXPORTS], patterns: groups }],
});

/**
 * @param {{ globalRepoModules?: string[] }} [options] files, relative to the
 * app, that may import `@repo/db/global`.
 */
export function serverApp({ globalRepoModules = [] } = {}) {
  return [
    ...base,
    { rules: restrict(DRIVERS, RAW_DB, GLOBAL_REPO) },
    ...(globalRepoModules.length > 0
      ? [{ files: globalRepoModules, rules: restrict(DRIVERS, RAW_DB) }]
      : []),
    { files: ["**/*.test.ts", "**/test/**"], rules: { "no-restricted-imports": "off" } },
  ];
}

export default serverApp();
