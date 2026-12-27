/**
 * What apps may import (§5.3). Nothing here runs an unscoped query of the
 * caller's choosing; tests get that from `@repo/db/testing`.
 */
export * from "./schema/index.js";
export * from "./chat-access.js";
export * from "./expressions.js";
export * from "./script-comments.js";
export * from "./helpers.js";
export * from "./pagination.js";
export * from "./plan-config.js";
export { createDb, type Database, type DbClientHandle } from "./handle.js";
export * from "./repository/scoped.js";
export type { ContainerCrumb, PlacedTree } from "./repository/containers.js";
export { assignedRaw, type RawCondition, type RawOwnerFilter, type RawPlace } from "./repository/raw.js";
export type { StorageUsage } from "./repository/storage-usage.js";
export { TenantScopeError } from "./repository/tenancy.js";
export {
  StaleRowError,
  type UpdateVersioned,
  type VersionedSet,
  type VersionedTable,
  type VersionedUpdate,
} from "./repository/versioned.js";
export type { Queries, ScopedInsert } from "./repository/queries.js";
export {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  getTableColumns,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  not,
  or,
} from "drizzle-orm";
