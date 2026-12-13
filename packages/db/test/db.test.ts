import { afterAll, describe, expect, it } from "vitest";
import {
  anonymizeUserPii,
  clientProjectAccess,
  clients,
  consentRecords,
  createDb,
  eq,
  exportUserGdprData,
  generateId,
  isWorkspaceSlugActive,
  projects,
  resolveTenantContext,
  tenantWhere,
  users,
  workspaceMembers,
  workspaces,
} from "../src/index.js";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres_dev_password_change_me@localhost:5432/agency_workspace";

const handle = createDb(databaseUrl);

describe("@repo/db tenant resolution and GDPR helpers", () => {
  const createdWorkspaceIds: string[] = [];
  const createdUserIds: string[] = [];

  afterAll(async () => {
    for (const workspaceId of createdWorkspaceIds) {
      await handle.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    }
    for (const userId of createdUserIds) {
      await handle.db.delete(users).where(eq(users.id, userId));
    }
    await handle.close();
  });

  it("builds explicit tenant predicate via tenantWhere", () => {
    const predicate = tenantWhere(workspaceMembers.workspaceId, "ws_123");
    expect(predicate).toBeDefined();
  });

  it("resolves tenant context with client_reviewer allowlist and handles GDPR anonymization", async () => {
    const suffix = generateId().slice(0, 8);
    const workspaceId = generateId();
    const suspendedWorkspaceId = generateId();
    const userId = generateId();
    const adminId = generateId();
    const clientId = generateId();
    const memberId = generateId();
    const projectId = generateId();

    createdWorkspaceIds.push(workspaceId, suspendedWorkspaceId);
    createdUserIds.push(userId, adminId);

    await handle.db.insert(workspaces).values([
      {
        id: workspaceId,
        name: "Test Studio",
        slug: `test-studio-${suffix}`,
        status: "active",
      },
      {
        id: suspendedWorkspaceId,
        name: "Suspended Studio",
        slug: `suspended-${suffix}`,
        status: "suspended",
      },
    ]);

    await handle.db.insert(users).values([
      {
        id: userId,
        name: "Client User",
        email: `client-${suffix}@example.com`,
        emailVerified: true,
      },
      {
        id: adminId,
        name: "Platform Admin",
        email: `admin-${suffix}@example.com`,
        emailVerified: true,
        isPlatformAdmin: true,
      },
    ]);

    await handle.db.insert(clients).values({
      id: clientId,
      workspaceId,
      name: "Acme Brand",
    });

    await handle.db.insert(workspaceMembers).values({
      id: memberId,
      workspaceId,
      userId,
      role: "client_reviewer",
      employmentType: "client_contact",
      clientId,
    });

    await handle.db.insert(projects).values({ id: projectId, workspaceId, name: "Launch" });

    await handle.db.insert(clientProjectAccess).values({
      id: generateId(),
      workspaceId,
      clientId,
      memberId,
      projectId,
    });

    await handle.db.insert(consentRecords).values({
      id: generateId(),
      userId,
      workspaceId,
      consentType: "dpdp_processing",
      granted: true,
      policyVersion: "2026-01",
    });

    expect(await isWorkspaceSlugActive(handle.db, `test-studio-${suffix}`)).toBe(true);
    expect(await isWorkspaceSlugActive(handle.db, `suspended-${suffix}`)).toBe(false);

    const clientCtx = await resolveTenantContext(handle.db, {
      userId,
      workspaceSlug: `test-studio-${suffix}`,
    });
    expect(clientCtx).toEqual({
      workspaceId,
      workspaceSlug: `test-studio-${suffix}`,
      workspaceStatus: "active",
      userId,
      role: "client_reviewer",
      isPlatformAdmin: false,
      clientId,
      allowedProjectIds: [projectId],
    });

    const suspendedCtx = await resolveTenantContext(handle.db, {
      userId: adminId,
      workspaceSlug: `suspended-${suffix}`,
    });
    expect(suspendedCtx).toBeNull();

    const adminCtx = await resolveTenantContext(handle.db, {
      userId: adminId,
      workspaceSlug: `test-studio-${suffix}`,
    });
    expect(adminCtx?.role).toBe("platform_admin");
    expect(adminCtx?.isPlatformAdmin).toBe(true);

    const exported = await exportUserGdprData(handle.db, userId);
    expect(exported?.user.email).toBe(`client-${suffix}@example.com`);
    expect(exported?.memberships).toHaveLength(1);
    expect(exported?.consents).toHaveLength(1);

    const deleteResult = await anonymizeUserPii(handle.db, userId);
    expect(deleteResult.anonymized).toBe(true);
    expect(deleteResult.anonymizedEmail).toBe(`deleted-${userId}@anonymized.invalid`);

    const postDeleteCtx = await resolveTenantContext(handle.db, {
      userId,
      workspaceSlug: `test-studio-${suffix}`,
    });
    expect(postDeleteCtx).toBeNull();
  });
});
