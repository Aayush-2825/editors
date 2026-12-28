import { randomUUID } from "node:crypto";
import type { createAuth } from "@repo/auth";
import { eq, generateId, invitations, users, workspaceMembers, type TestDatabase } from "@repo/db/testing";
import type { AuthEmailPayload } from "@repo/shared";
import { expect } from "vitest";

const PASSWORD = "SyncTest!Password123";
export type Person = { userId: string; memberId: string; cookie: string };

const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0]!)
    .filter((pair) => !pair.endsWith("="))
    .join("; ");

/** Somebody who signed up by invitation and is in the workspace, with the cookies of a real sign-in. */
export async function createPerson(
  { database, mailbox, auth }: { database: TestDatabase; mailbox: readonly AuthEmailPayload[]; auth: ReturnType<typeof createAuth> },
  name: string,
  workspaceId: string,
  role: "agency_owner" | "scriptwriter" | "editor" | "client_reviewer",
) {
  const { db } = database.migrator;
  const email = `${name}-${randomUUID()}@sync.test`;
  const inviterId = generateId();
  await db.insert(users).values({ id: inviterId, name: "Inviter", email: `inviter-${randomUUID()}@sync.test`, emailVerified: true });
  const invitationId = generateId();
  await db.insert(invitations).values({
    id: invitationId,
    workspaceId,
    email,
    role,
    inviterId,
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  const headers = { "content-type": "application/json", origin: "http://localhost:3000" };
  const signUp = await auth.handler(
    new Request("http://localhost:4000/api/auth/sign-up/email", {
      method: "POST",
      headers,
      body: JSON.stringify({ name, email, password: PASSWORD, invitationId }),
    }),
  );
  expect(signUp.status, await signUp.clone().text()).toBe(200);
  const mail = [...mailbox].reverse().find((m) => m.type === "verification" && m.to === email) as { url: string } | undefined;
  expect(mail, "verification email").toBeDefined();
  const verified = await auth.handler(new Request(mail!.url, { headers: { ...headers, cookie: cookiesOf(signUp) }, redirect: "manual" }));
  expect(verified.status).toBe(302);
  const signIn = await auth.handler(
    new Request("http://localhost:4000/api/auth/sign-in/email", {
      method: "POST",
      headers,
      body: JSON.stringify({ email, password: PASSWORD }),
    }),
  );
  expect(signIn.status, await signIn.clone().text()).toBe(200);
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  const memberId = generateId();
  await db.insert(workspaceMembers).values({ id: memberId, workspaceId, userId: user!.id, role, employmentType: "in_house" });
  return { userId: user!.id, memberId, cookie: cookiesOf(signIn) } satisfies Person;
}
