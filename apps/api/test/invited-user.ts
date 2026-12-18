/**
 * Accounts for tests, made the way production makes them (A9): an invitation
 * for the address, sign-up through the API's invitation gate, the emailed
 * verification link opened in the same browser, then password sign-in.
 * No public sign-up and no `emailVerified` written to the database.
 */
import type { AuthEmailPayload } from "@repo/shared";
import { and, eq, generateId, gt, invitations, users, workspaceMembers, type DbClientHandle } from "@repo/db/testing";
import type { FastifyInstance } from "fastify";
import { expect } from "vitest";

/** Collects what the auth layer sends; pass `mailbox.send` as the auth `sendEmail`. */
export function createMailbox() {
  const sent: AuthEmailPayload[] = [];
  return {
    sent,
    send: async (payload: AuthEmailPayload) => {
      sent.push(payload);
    },
  };
}
export type Mailbox = ReturnType<typeof createMailbox>;

const cookiesOf = (setCookie: unknown) =>
  [setCookie ?? []]
    .flat()
    .map((line) => String(line).split(";")[0]!)
    .filter((pair) => !pair.endsWith("="))
    .join("; ");

export interface InvitedUserInput {
  email: string;
  name: string;
  password: string;
  workspaceId: string;
  role?: string;
  clientId?: string | null;
  /** Defaults to an owner of the workspace. */
  inviterId?: string;
  /**
   * Use this invitation. Without one, the address's pending invitation in the
   * workspace is used, or a new one is made.
   */
  invitationId?: string;
  /** Request headers for every call (origin or host). Defaults to the web origin. */
  headers?: Record<string, string>;
}

export interface InvitedUser {
  userId: string;
  invitationId: string;
  /** Session cookie from a password sign-in. */
  cookie: string;
}

/** A pending invitation the test already made for this address in this workspace. */
async function findPendingInvitation(db: DbClientHandle["db"], input: InvitedUserInput): Promise<string | undefined> {
  const [row] = await db
    .select({ id: invitations.id })
    .from(invitations)
    .where(
      and(
        eq(invitations.workspaceId, input.workspaceId),
        eq(invitations.email, input.email),
        eq(invitations.status, "pending"),
        gt(invitations.expiresAt, new Date()),
      ),
    )
    .limit(1);
  return row?.id;
}

async function createInvitation(db: DbClientHandle["db"], input: InvitedUserInput): Promise<string> {
  const inviterId =
    input.inviterId ??
    (
      await db
        .select({ userId: workspaceMembers.userId })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, input.workspaceId), eq(workspaceMembers.role, "agency_owner")))
        .limit(1)
    )[0]?.userId;
  if (!inviterId) throw new Error(`signUpInvited: workspace ${input.workspaceId} has no owner to invite from`);

  const invitationId = generateId();
  await db.insert(invitations).values({
    id: invitationId,
    workspaceId: input.workspaceId,
    email: input.email,
    role: (input.role ?? "editor") as "editor",
    clientId: input.clientId ?? null,
    inviterId,
    expiresAt: new Date(Date.now() + 7 * 86_400_000),
  });
  return invitationId;
}

export async function signUpInvited(
  app: FastifyInstance,
  db: DbClientHandle["db"],
  mailbox: Mailbox,
  input: InvitedUserInput,
): Promise<InvitedUser> {
  const headers = input.headers ?? { origin: "http://localhost:3000" };
  const invitationId =
    input.invitationId ?? (await findPendingInvitation(db, input)) ?? (await createInvitation(db, input));

  const signUp = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers,
    payload: { name: input.name, email: input.email, password: input.password, invitationId },
  });
  expect(signUp.statusCode, signUp.body).toBe(200);
  const proof = cookiesOf(signUp.headers["set-cookie"]);

  const mail = [...mailbox.sent].reverse().find((m) => m.type === "verification" && m.to === input.email);
  expect(mail, `no verification email for ${input.email}`).toBeDefined();
  const link = new URL((mail as { url: string }).url);
  const verified = await app.inject({
    method: "GET",
    url: `${link.pathname}${link.search}`,
    headers: { ...headers, cookie: proof },
  });
  expect(verified.statusCode, verified.body).toBe(302);

  const signIn = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers,
    payload: { email: input.email, password: input.password },
  });
  expect(signIn.statusCode, signIn.body).toBe(200);

  const [user] = await db.select({ id: users.id, emailVerified: users.emailVerified }).from(users).where(eq(users.email, input.email));
  expect(user?.emailVerified).toBe(true);
  return { userId: user!.id, invitationId, cookie: cookiesOf(signIn.headers["set-cookie"]) };
}
