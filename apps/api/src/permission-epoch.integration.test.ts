/**
 * §5.8: `permission_epoch` moves on every change to a member's access. The API
 * runs as `app_runtime` here, so the triggers run with production rights.
 */
import {
  clientProjectAccess,
  clients,
  eq,
  projectMemberAssignments,
  projects,
  users,
  workspaceMembers,
} from "@repo/db/testing";
import type { InjectOptions } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app, asOwnerA, cookie, handle, startHarness, stopHarness } from "../test/fixtures.js";

const epochOf = async (memberId: string) => {
  const [row] = await handle.db
    .select({ epoch: workspaceMembers.permissionEpoch })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.id, memberId));
  return row!.epoch;
};

async function expectBump(memberId: string, change: () => Promise<unknown>) {
  const before = await epochOf(memberId);
  await change();
  expect(await epochOf(memberId)).toBeGreaterThan(before);
}

async function ok(method: InjectOptions["method"], url: string, payload?: object) {
  const response = await asOwnerA(method, url, payload);
  expect(response.statusCode, response.body).toBe(200);
}

let counter = 0;
let memberId = "";

beforeAll(async () => {
  await startHarness();
  await handle.db.insert(clients).values({ id: "client-a2", workspaceId: "a", name: "Nimbus Foods" });
}, 60_000);
afterAll(stopHarness);

beforeEach(async () => {
  counter += 1;
  memberId = `member-epoch-${counter}`;
  const userId = `user-epoch-${counter}`;
  await handle.db.insert(users).values({ id: userId, name: "Priya Nair", email: `priya${counter}@starship.test` });
  await handle.db.insert(workspaceMembers).values({ id: memberId, workspaceId: "a", userId, role: "editor" });
});

const assign = (projectId: string) =>
  handle.db
    .insert(projectMemberAssignments)
    .values({ id: `assignment-${counter}`, workspaceId: "a", projectId, memberId });

const grant = async (projectId: string) => {
  await handle.db
    .update(workspaceMembers)
    .set({ role: "client_reviewer", clientId: "client-a" })
    .where(eq(workspaceMembers.id, memberId));
  await handle.db
    .insert(clientProjectAccess)
    .values({ id: `grant-${counter}`, workspaceId: "a", clientId: "client-a", memberId, projectId });
};

describe("permission_epoch", () => {
  it("moves on a role change through the app route", async () => {
    await expectBump(memberId, () => ok("PATCH", `/members/${memberId}/role`, { role: "scriptwriter" }));
  });

  it("moves on a role change through Better Auth's organization endpoint", async () => {
    await expectBump(memberId, async () => {
      const response = await app.inject({
        method: "POST",
        url: "/api/auth/organization/update-member-role",
        headers: { cookie, origin: "http://localhost:3000" },
        payload: { memberId, role: "scriptwriter", organizationId: "a" },
      });
      expect(response.statusCode, response.body).toBe(200);
    });
  });

  it("moves when a member's client changes", async () => {
    await expectBump(memberId, () =>
      handle.db.update(workspaceMembers).set({ clientId: "client-a2" }).where(eq(workspaceMembers.id, memberId)),
    );
  });

  it("does not move on other member updates or on new grants", async () => {
    await handle.db
      .update(workspaceMembers)
      .set({ employmentType: "freelancer" })
      .where(eq(workspaceMembers.id, memberId));
    await assign("project-a");
    expect(await epochOf(memberId)).toBe(0);
  });

  it("moves when a project assignment is removed", async () => {
    await assign("project-a");
    await expectBump(memberId, () =>
      ok("PUT", "/projects/project-a/member-assignments", { memberId, assigned: false }),
    );
  });

  it("moves when a client grant is removed", async () => {
    await grant("project-a");
    await expectBump(memberId, () =>
      ok("PUT", `/members/${memberId}/client-access`, { projectIds: [] }),
    );
  });

  it("moves when deleting a project cascades to the grants", async () => {
    const projectId = `project-epoch-${counter}`;
    await handle.db.insert(projects).values({ id: projectId, workspaceId: "a", name: "Spring Launch" });
    await assign(projectId);
    await expectBump(memberId, () => ok("DELETE", `/projects/${projectId}`));
  });

  it("lets a member with grants be removed", async () => {
    await assign("project-a");
    await ok("DELETE", `/members/${memberId}`);
    const left = await handle.db
      .select()
      .from(projectMemberAssignments)
      .where(eq(projectMemberAssignments.memberId, memberId));
    expect(left).toEqual([]);
  });
});
