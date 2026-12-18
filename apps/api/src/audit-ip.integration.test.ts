/**
 * A9 review G: the address an audit row records is the one Fastify resolved
 * through the trusted proxy hops (`request.ip`), not whatever the client put
 * in X-Forwarded-For.
 */
import { and, auditLogs, eq } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, handle, PASSWORD, startHarness, stopHarness } from "../test/fixtures.js";

const HEADERS = { origin: "http://localhost:3000", "x-workspace-slug": "studio-a" };
let owner = "";

beforeAll(async () => {
  await startHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers: HEADERS,
    payload: { email: "maya@starship.test", password: PASSWORD },
  });
  expect(response.statusCode).toBe(200);
  owner = [response.headers["set-cookie"] ?? []].flat().map((c) => String(c).split(";")[0]).join("; ");
});
afterAll(stopHarness);

async function invite(email: string, remoteAddress: string, forwardedFor: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/workspace/invitations",
    remoteAddress,
    headers: { ...HEADERS, cookie: owner, "x-forwarded-for": forwardedFor },
    payload: { email, role: "editor", employmentType: "in_house" },
  });
  expect(response.statusCode).toBe(201);
  const id = response.json<{ invitation: { id: string } }>().invitation.id;
  const [row] = await handle.db
    .select({ ipAddress: auditLogs.ipAddress })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, "member.invited"), eq(auditLogs.targetId, id)));
  return row?.ipAddress;
}

describe("audit rows record request.ip", () => {
  it("a client that is not a trusted proxy cannot write its own address", async () => {
    expect(await invite("audit-ip-1@nobody.test", "203.0.113.50", "198.51.100.7")).toBe("203.0.113.50");
  });

  it("behind the trusted proxy, the address the proxy appended is used, not the client's own entries", async () => {
    // The proxy on loopback appends the peer it saw; the first entry is the client's claim.
    expect(await invite("audit-ip-2@nobody.test", "127.0.0.1", "198.51.100.7, 203.0.113.60")).toBe("203.0.113.60");
  });
});
