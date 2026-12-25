/**
 * The session handoff: a signed-in browser is given its session on a workspace's own host.
 * It must be asked for by one of our pages, on that workspace's host, and lead to a page there.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, cookie, startHarness, stopHarness } from "../test/fixtures.js";

const CONSUME = "/api/v1/auth/handoff/consume";
const APP = "http://localhost:3000";
const FORM = "application/x-www-form-urlencoded";

const handoff = async (redirectPath?: string) => {
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/auth/handoff",
    headers: { host: "localhost:3000", origin: APP, cookie },
    payload: { targetSlug: "studio-a", ...(redirectPath === undefined ? {} : { redirectPath }) },
  });
  expect(response.statusCode, response.body).toBe(200);
  return (response.json() as { token: string }).token;
};
let visitors = 0;
/** Each from an address of its own: thirty a minute are read from one. A header set to null is left out. */
const consume = (token: string, headers: Record<string, string | null> = {}) => {
  const sent = { host: "studio-a.localhost:3000", origin: APP, "content-type": FORM, "x-forwarded-for": `198.51.100.${++visitors}`, ...headers };
  return app.inject({
    method: "POST",
    url: CONSUME,
    headers: Object.fromEntries(Object.entries(sent).filter((entry): entry is [string, string] => entry[1] !== null)),
    payload: new URLSearchParams({ token }).toString(),
  });
};

beforeAll(startHarness);
afterAll(stopHarness);

describe("on the workspace's host, from one of our pages", () => {
  it("sets the session for that host alone and goes on to the page", async () => {
    const response = await consume(await handoff("/portal?tab=open"));
    expect(response.statusCode, response.body).toBe(303);
    expect(response.headers.location).toBe("/portal?tab=open");
    expect(response.headers["cache-control"]).toBe("no-store");
    const cookies = [response.headers["set-cookie"] ?? []].flat();
    expect(cookies.some((line) => line.startsWith("better-auth.session_token="))).toBe(true);
    for (const line of cookies) {
      expect(line).toMatch(/; HttpOnly; SameSite=Lax/);
      expect(line).not.toMatch(/domain=/i);
    }
  });

  it("also from another workspace, where people switch", async () => {
    expect((await consume(await handoff(), { origin: "http://studio-b.localhost:3000" })).statusCode).toBe(303);
  });

  it("works once", async () => {
    const token = await handoff();
    expect((await consume(token)).statusCode).toBe(303);
    const again = await consume(token);
    expect(again.statusCode).toBe(401);
    expect(again.headers["set-cookie"]).toBeUndefined();
  });
});

describe("where it leads", () => {
  it.each(["/\\evil.com", "\\evil.com", "/%5cevil.com", "//evil.com", "https://evil.com", "/\t/evil.com", "/a\r\nx: y"])(
    "is the first page for %j",
    async (redirectPath) => {
      const response = await consume(await handoff(redirectPath));
      expect(response.statusCode, response.body).toBe(303);
      expect(response.headers.location).toBe("/");
    },
  );
});

describe("on any other host", () => {
  it.each([
    ["the root domain", "localhost:3000"],
    ["the app's own", "app.localhost:3000"],
    ["the API's own", "api.localhost:4000"],
    ["an address", "127.0.0.1:4000"],
    ["a name that is not ours", "evil.example.com"],
    ["another workspace", "studio-b.localhost:3000"],
    ["a name below the workspace's", "x.studio-a.localhost:3000"],
  ])("sets nothing: %s", async (_label, host) => {
    const token = await handoff();
    const response = await consume(token, { host });
    expect(response.statusCode, response.body).toBe(403);
    expect(response.json()).toMatchObject({ code: "HANDOFF_HOST_MISMATCH" });
    expect(response.headers["set-cookie"]).toBeUndefined();
    // Seen on the wrong host, it is of no more use on the right one.
    expect((await consume(token)).statusCode).toBe(401);
  });

  it("goes by the host the proxy was asked for", async () => {
    expect((await consume(await handoff(), { host: "api:4000", "x-forwarded-host": "studio-a.localhost:3000" })).statusCode).toBe(303);
    expect((await consume(await handoff(), { "x-forwarded-host": "localhost:3000" })).statusCode).toBe(403);
  });
});

describe("asked for by anybody else", () => {
  it("a GET, which any link or image can send, signs nobody in and leaves the token as it was", async () => {
    const token = await handoff();
    const response = await app.inject({
      method: "GET",
      url: `${CONSUME}?token=${encodeURIComponent(token)}`,
      headers: { host: "studio-a.localhost:3000", origin: APP },
    });
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect(response.statusCode).toBe(404);
    expect((await consume(token)).statusCode).toBe(303);
  });

  it.each([
    ["another site", "https://evil.example.com"],
    ["a name that only starts like ours", "http://localhost.evil.com"],
    ["a subdomain that is no workspace", "http://not-a-studio.localhost:3000"],
    ["a page that hides where it is", "null"],
    ["nobody says who", null],
  ])("is refused before the token is looked at: %s", async (_label, origin) => {
    const token = await handoff();
    const response = await consume(token, { origin });
    expect(response.statusCode, response.body).toBe(403);
    expect(response.json()).toMatchObject({ code: "HANDOFF_ORIGIN_REFUSED" });
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect((await consume(token)).statusCode).toBe(303);
  });

  it("a form is read here and nowhere else in the account routes", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/handoff",
      headers: { host: "localhost:3000", origin: APP, cookie, "content-type": FORM },
      payload: "targetSlug=studio-a",
    });
    expect(response.statusCode).toBe(415);
  });
});
