/**
 * Unscoped access for tests, which have to set up data in several workspaces.
 * Import as `@repo/db/testing`, only from `*.test.ts` and `test/` paths.
 */
export * from "./index.js";
export * from "./client.js";
// Named here so that these win over the handle types of `./index.js`.
export { createDb, type Database, type DbClientHandle } from "./client.js";
export * from "./maintenance.js";
export * from "./roles.js";
export * from "./test-databases.js";
export { ne, notInArray, sql } from "drizzle-orm";
