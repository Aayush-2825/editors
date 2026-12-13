import type { ScopedRepository } from "./repository/scoped.js";
import {
  type GdprDeleteResult,
  type GdprExportPayload,
  type WorkspaceRole,
  type WorkspaceStatus,
} from "@repo/shared";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { rawDatabase, type Database } from "./handle.js";
import {
  accounts,
  auditLogs,
  clientProjectAccess,
  consentRecords,
  sessions,
  twoFactor,
  users,
  workspaceMembers,
  workspaces,
} from "./schema/tables.js";

export interface TenantContext {
  workspaceId: string;
  workspaceSlug: string;
  workspaceStatus: WorkspaceStatus;
  userId: string;
  role: WorkspaceRole;
  isPlatformAdmin: boolean;
  clientId: string | null;
  allowedProjectIds: readonly string[];
}

/** Readiness check: succeeds when the database answers. */
export async function pingDatabase(db: Database): Promise<void> {
  await rawDatabase(db).execute(sql`SELECT 1`);
}

export function generateId(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * Enforces explicit `workspace_id = workspaceId` predicate in Drizzle queries.
 */
export function tenantWhere<TColumn extends PgColumn>(
  column: TColumn,
  workspaceId: string,
): SQL {
  return eq(column, workspaceId);
}

export async function getWorkspaceBySlug(handle: Database, slug: string) {
  const db = rawDatabase(handle);
  const normalized = slug.trim().toLowerCase();
  const [workspace] = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.slug, normalized))
    .limit(1);
  return workspace ?? null;
}

export async function isWorkspaceSlugActive(handle: Database, slug: string): Promise<boolean> {
  const workspace = await getWorkspaceBySlug(handle, slug);
  if (!workspace) return false;
  return workspace.status === "active" || workspace.status === "read_only";
}

export interface ResolveTenantContextInput {
  userId: string;
  workspaceSlug: string;
}

/**
 * Resolves a verified `TenantContext` for a user against a workspace slug.
 * Never trusts client-supplied `activeOrganizationId` across subdomain mismatches.
 * Returns `null` if the workspace does not exist, is suspended, or the user is neither
 * a member of that workspace nor a platform admin.
 */
export async function resolveTenantContext(
  handle: Database,
  input: ResolveTenantContextInput,
): Promise<TenantContext | null> {
  const db = rawDatabase(handle);
  const workspace = await getWorkspaceBySlug(handle, input.workspaceSlug);
  if (!workspace || workspace.status === "suspended") {
    return null;
  }

  const [user] = await db
    .select({
      id: users.id,
      isPlatformAdmin: users.isPlatformAdmin,
      deletedAt: users.deletedAt,
    })
    .from(users)
    .where(eq(users.id, input.userId))
    .limit(1);

  if (!user || user.deletedAt !== null) {
    return null;
  }

  const [membership] = await db
    .select()
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspace.id),
        eq(workspaceMembers.userId, user.id),
      ),
    )
    .limit(1);

  if (!membership) {
    if (user.isPlatformAdmin) {
      return {
        workspaceId: workspace.id,
        workspaceSlug: workspace.slug,
        workspaceStatus: workspace.status,
        userId: user.id,
        role: "platform_admin",
        isPlatformAdmin: true,
        clientId: null,
        allowedProjectIds: [],
      };
    }
    return null;
  }

  let allowedProjectIds: string[] = [];
  if (membership.role === "client_reviewer") {
    const accessRows = await db
      .select({ projectId: clientProjectAccess.projectId })
      .from(clientProjectAccess)
      .where(
        and(
          eq(clientProjectAccess.workspaceId, workspace.id),
          eq(clientProjectAccess.memberId, membership.id),
        ),
      );
    allowedProjectIds = accessRows.map((row) => row.projectId);
  }

  return {
    workspaceId: workspace.id,
    workspaceSlug: workspace.slug,
    workspaceStatus: workspace.status,
    userId: user.id,
    role: membership.role,
    isPlatformAdmin: user.isPlatformAdmin,
    clientId: membership.clientId ?? null,
    allowedProjectIds,
  };
}

export interface WriteAuditLogInput {
  workspaceId?: string | null;
  actorUserId?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, unknown>;
}

export async function writeAuditLog(
  db: Database | Pick<ScopedRepository, "insert">,
  input: WriteAuditLogInput,
): Promise<string> {
  const id = generateId();
  // A handle is a full database at runtime; a repository already has `insert`.
  const target = "insert" in db ? (db as Pick<ScopedRepository, "insert">) : rawDatabase(db);
  await target.insert(auditLogs).values({
    id,
    workspaceId: input.workspaceId ?? null,
    actorUserId: input.actorUserId ?? null,
    action: input.action,
    targetType: input.targetType ?? null,
    targetId: input.targetId ?? null,
    ipAddress: input.ipAddress ?? null,
    userAgent: input.userAgent ?? null,
    metadata: input.metadata ?? {},
  });
  return id;
}

/**
 * GDPR / India DPDP compliant PII anonymization:
 * - Scrubs user name (`Deleted User`), email (`deleted-<id>@anonymized.invalid`), image, and flags.
 * - Revokes all sessions, linked auth accounts, and 2FA secrets.
 * - Preserves workspace membership/audit history integrity without orphaned FKs.
 */
export async function anonymizeUserPii(
  handle: Database,
  userId: string,
  meta?: { ipAddress?: string | null; userAgent?: string | null },
): Promise<GdprDeleteResult> {
  const db = rawDatabase(handle);
  const anonymizedEmail = `deleted-${userId}@anonymized.invalid`;
  const completedAt = new Date();

  return db.transaction(async (tx) => {
    const deletedSessions = await tx
      .delete(sessions)
      .where(eq(sessions.userId, userId))
      .returning({ id: sessions.id });

    const deletedAccounts = await tx
      .delete(accounts)
      .where(eq(accounts.userId, userId))
      .returning({ id: accounts.id });

    const deletedTwoFactor = await tx
      .delete(twoFactor)
      .where(eq(twoFactor.userId, userId))
      .returning({ id: twoFactor.id });

    await tx
      .update(users)
      .set({
        name: "Deleted User",
        email: anonymizedEmail,
        emailVerified: false,
        image: null,
        twoFactorEnabled: false,
        isPlatformAdmin: false,
        deletedAt: completedAt,
        updatedAt: completedAt,
      })
      .where(eq(users.id, userId));

    await tx.insert(auditLogs).values({
      id: generateId(),
      workspaceId: null,
      actorUserId: userId,
      action: "user.gdpr_anonymized",
      targetType: "user",
      targetId: userId,
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
      metadata: {
        revokedSessions: deletedSessions.length,
        deletedAccounts: deletedAccounts.length,
      },
    });

    return {
      userId,
      anonymized: true,
      anonymizedEmail,
      revokedSessions: deletedSessions.length,
      deletedAccounts: deletedAccounts.length,
      deletedTwoFactor: deletedTwoFactor.length > 0,
      completedAt: completedAt.toISOString(),
    };
  });
}

export async function exportUserGdprData(
  handle: Database,
  userId: string,
): Promise<GdprExportPayload | null> {
  const db = rawDatabase(handle);
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) return null;

  const memberships = await db
    .select({
      id: workspaceMembers.id,
      workspaceId: workspaceMembers.workspaceId,
      workspaceName: workspaces.name,
      workspaceSlug: workspaces.slug,
      role: workspaceMembers.role,
      employmentType: workspaceMembers.employmentType,
      clientId: workspaceMembers.clientId,
      createdAt: workspaceMembers.createdAt,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
    .where(eq(workspaceMembers.userId, userId));

  const consents = await db
    .select()
    .from(consentRecords)
    .where(eq(consentRecords.userId, userId))
    .orderBy(desc(consentRecords.recordedAt));

  const recentAuditLogs = await db
    .select({
      id: auditLogs.id,
      action: auditLogs.action,
      workspaceId: auditLogs.workspaceId,
      targetType: auditLogs.targetType,
      targetId: auditLogs.targetId,
      createdAt: auditLogs.createdAt,
    })
    .from(auditLogs)
    .where(eq(auditLogs.actorUserId, userId))
    .orderBy(desc(auditLogs.createdAt))
    .limit(100);

  return {
    exportedAt: new Date().toISOString(),
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      emailVerified: user.emailVerified,
      twoFactorEnabled: user.twoFactorEnabled,
      isPlatformAdmin: user.isPlatformAdmin,
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
    },
    memberships: memberships.map((m) => ({
      id: m.id,
      workspaceId: m.workspaceId,
      workspaceName: m.workspaceName,
      workspaceSlug: m.workspaceSlug,
      role: m.role,
      employmentType: m.employmentType,
      clientId: m.clientId ?? null,
      createdAt: m.createdAt.toISOString(),
    })),
    consents: consents.map((c) => ({
      id: c.id,
      consentType: c.consentType,
      granted: c.granted,
      policyVersion: c.policyVersion,
      workspaceId: c.workspaceId ?? null,
      recordedAt: c.recordedAt.toISOString(),
    })),
    recentAuditLogs: recentAuditLogs.map((l) => ({
      id: l.id,
      action: l.action,
      workspaceId: l.workspaceId ?? null,
      targetType: l.targetType ?? null,
      targetId: l.targetId ?? null,
      createdAt: l.createdAt.toISOString(),
    })),
  };
}
