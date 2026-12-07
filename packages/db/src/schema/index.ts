export * from "./tables.js";
export * from "./relations.js";

import * as relations from "./relations.js";
import * as tables from "./tables.js";

export const dbSchema = {
  ...tables,
  ...relations,
};

/**
 * Exact model-name map expected by Better Auth's `drizzleAdapter(db, { provider: "pg", schema })`
 * matching the `modelName` values configured in `@repo/auth`.
 */
export const betterAuthDrizzleSchema = {
  users: tables.users,
  sessions: tables.sessions,
  accounts: tables.accounts,
  verifications: tables.verifications,
  two_factor: tables.twoFactor,
  workspaces: tables.workspaces,
  workspace_members: tables.workspaceMembers,
  invitations: tables.invitations,
};
