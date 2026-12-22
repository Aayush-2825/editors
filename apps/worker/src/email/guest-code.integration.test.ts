/** B6b: the mail with a guest's code is sent once, and its row says how it went without the code. */
import { createTestDatabase, emailDeliveries, eq, projects, shareLinks, workspaces, type TestDatabase } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { GuestCodeJob } from "./guest-code.js";
import { createEmailProcessor, isValidEmailJobPayload } from "./worker.js";

let database: TestDatabase;
let made = 0;

beforeAll(async () => {
  database = await createTestDatabase("worker_guest_code");
  const { db } = database.migrator;
  await db.insert(workspaces).values({ id: "w", name: "Acme <Studio>", slug: "w" });
  await db.insert(projects).values({ id: "p", workspaceId: "w", name: "Launch" });
  await db.insert(shareLinks).values({ id: "l", workspaceId: "w", tokenHash: "hash", scopeType: "project", projectId: "p" });
}, 60_000);
afterAll(() => database?.drop());

async function job(over: Partial<GuestCodeJob> = {}): Promise<GuestCodeJob> {
  const deliveryId = `00000000-0000-4000-8000-${String(++made).padStart(12, "0")}`;
  await database.migrator.db.insert(emailDeliveries).values({
    id: deliveryId, workspaceId: "w", shareLinkId: "l", recipientKind: "email", recipient: "gina@client.test", template: "guest_code",
  });
  return {
    type: "guest_code", to: "gina@client.test", workspaceId: "w", workspaceName: "Acme <Studio>", deliveryId, code: "048213",
    expiresAt: new Date(Date.now() + 600_000).toISOString(), ...over,
  };
}
const rowOf = async (id: string) => (await database.runtime.db.select().from(emailDeliveries).where(eq(emailDeliveries.id, id)))[0]!;
const run = (sendMail: ReturnType<typeof vi.fn>, data: GuestCodeJob) =>
  createEmailProcessor({ sendMail } as never, "studio@codec.test", database.runtime.db)({ id: "j", data });

describe("the guest code mail", () => {
  it("carries the code, and its row says sent, once however often the job runs", async () => {
    const data = await job();
    const sendMail = vi.fn(async () => ({ messageId: "m-1" }));
    await run(sendMail, data);
    await run(sendMail, data);
    expect(sendMail).toHaveBeenCalledTimes(1);
    const mail = (sendMail.mock.calls as unknown[][])[0]![0] as { to: string; subject: string; html: string; text: string };
    expect(mail).toMatchObject({ to: "gina@client.test", subject: "Your code for Acme <Studio>" });
    for (const body of [mail.html, mail.text]) expect(body).toContain("048213");
    expect(mail.subject).not.toContain("048213");
    expect(mail.html).toContain("Acme &lt;Studio&gt;");
    expect(await rowOf(data.deliveryId)).toMatchObject({ status: "sent", attempts: 1, providerMessageId: "m-1", lastError: null });
  });

  it("keeps the reason of a failure without the code, and sends on the next try", async () => {
    const data = await job();
    const sendMail = vi.fn(async () => ({ messageId: "m-2" })).mockRejectedValueOnce(new Error("550 refused: 048213"));
    await expect(run(sendMail, data)).rejects.toThrow("550 refused: [code]");
    expect(await rowOf(data.deliveryId)).toMatchObject({ status: "failed", attempts: 1, lastError: "550 refused: [code]" });
    await run(sendMail, data);
    expect(await rowOf(data.deliveryId)).toMatchObject({ status: "sent", attempts: 2, lastError: null });
  });

  it("does not send a code that no longer works", async () => {
    const data = await job({ expiresAt: new Date(Date.now() - 1000).toISOString() });
    const sendMail = vi.fn();
    await run(sendMail, data);
    expect(sendMail).not.toHaveBeenCalled();
    expect(await rowOf(data.deliveryId)).toMatchObject({ status: "suppressed" });
  });

  it("takes only a whole job", async () => {
    const data = await job();
    expect(isValidEmailJobPayload(data)).toBe(true);
    expect(isValidEmailJobPayload({ ...data, code: "12345" })).toBe(false);
    expect(isValidEmailJobPayload({ ...data, deliveryId: undefined })).toBe(false);
  });
});
