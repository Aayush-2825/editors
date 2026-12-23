/** B6c: the mail to a guest is where the share link is written again, from its key. */
import { createShareTokens } from "@repo/commands";
import { createTestDatabase, workspaces, type TestDatabase } from "@repo/db/testing";
import type { OutgoingEmail } from "@repo/events/consumers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SendMailInput } from "../email/transport.js";
import { createEmailDeliver } from "./consumer-workers.js";

const LINK = "00000000-0000-4000-8000-00000000000a";
const tokens = createShareTokens(`k2:${"b".repeat(32)},k1:${"a".repeat(32)}`);
let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase("worker_guest_mail");
  await database.migrator.db.insert(workspaces).values({ id: "w", name: "Acme", slug: "acme" });
}, 60_000);
afterAll(() => database?.drop());

async function deliver(over: Partial<Extract<OutgoingEmail, { userId: null }>["guest"]> = {}, notificationType: OutgoingEmail["notificationType"] = "review_requested") {
  const sent: SendMailInput[] = [];
  const send = createEmailDeliver({
    db: database.runtime.db, transport: { sendMail: async (mail) => (sent.push(mail), { messageId: "m" }) }, fromAddress: "studio@codec.test",
    appUrl: "https://app.codec.test", rootDomain: "codec.test", shareTokens: tokens,
  });
  await send({
    deliveryId: LINK.replace("a", "d"), workspaceId: "w", userId: null, guest: { shareLinkId: LINK, tokenKeyId: "k1", hasPasscode: false, ...over },
    to: "gina@client.test", recipientName: "", subject: "Review requested: <Hero>", body: "Maya asked you to review <Hero> v2.", notificationType,
  });
  return sent[0]!;
}

describe("the mail to a guest", () => {
  it("opens their link, under the key it was made with, and can be stopped with one request", async () => {
    const mail = await deliver();
    const link = `https://acme.codec.test/share/${tokens.token(LINK, "k1")}`;
    const stop = `https://acme.codec.test/api/v1/notifications/unsubscribe/${tokens.stopEmailsToken(LINK.replace("a", "d"))}`;
    expect(mail).toMatchObject({ to: "gina@client.test", subject: "Review requested: <Hero>", unsubscribeUrl: stop });
    for (const body of [mail.html, mail.text]) for (const url of [link, stop]) expect(body).toContain(url);
    expect(mail.html).toContain("&lt;Hero&gt; v2");
    expect(mail.text).not.toMatch(/passcode|notification type/i);
    // The API takes a path segment of 100 characters.
    expect(stop.split("/").at(-1)!.length).toBeLessThanOrEqual(100);
  });

  it("names what the link opens", async () => {
    const asked = await deliver();
    for (const body of [asked.html, asked.text]) expect(body).toContain("Open the review");
    const delivered = await deliver({}, "delivered");
    for (const body of [delivered.html, delivered.text]) expect(body).toContain("Open the video");
  });

  it("says when the link asks for a passcode", async () => {
    expect((await deliver({ hasPasscode: true })).text).toContain("The link asks for a passcode.");
  });

  it("is not sent by a worker that lacks the key", async () => {
    await expect(deliver({ tokenKeyId: "k9" })).rejects.toThrow("the key of this share link is not configured");
  });
});
