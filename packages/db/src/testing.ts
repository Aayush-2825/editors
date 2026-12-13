/**
 * Unscoped access for tests, which have to set up data in several workspaces.
 * Import as `@repo/db/testing`, only from `*.test.ts` and `test/` paths.
 */
export * from "./client.js";
export * from "./index.js";
export { ne, notInArray, sql } from "drizzle-orm";
