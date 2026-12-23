/** B6a: whoever reads the logs must not be able to open a share link with what is in them. */
import { loadShareTokens } from "@repo/commands";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app, asOwnerA, guestCodes, startHarnessWith, stopHarness } from "../test/fixtures.js";
import { Browser, makeLink } from "../test/guest-browser.js";

const lines: string[] = [];
let token = "";

beforeAll(async () => {
  await startHarnessWith(undefined, undefined, undefined, {
    logger: { stream: { write: (line: string) => void lines.push(line) } },
  });
  const made = await asOwnerA("POST", "/share-links", { scope: "video", assetId: "asset-a", mode: "review", passcode: "4321" });
  token = (made.json() as { token: string }).token;
}, 60_000);
afterAll(stopHarness);
beforeEach(() => {
  lines.length = 0;
});

describe("share tokens in the API's log", () => {
  it.each([
    ["the share itself", "GET", (t: string) => `/api/v1/share/${t}`, 200],
    ["with a query", "GET", (t: string) => `/api/v1/share/${t}?limit=5`, 200],
    ["entering it", "POST", (t: string) => `/api/v1/share/${t}/guest`, 403],
    ["a route under it", "GET", (t: string) => `/api/v1/share/${t}/versions/none/download`, 401],
    ["a route that does not exist, which is named in a message", "GET", (t: string) => `/api/v1/share/${t}/nothing`, 404],
    ["a doubled slash", "GET", (t: string) => `/api/v1/share//${t}`, 404],
    ["an escaped letter, which still opens the share", "GET", (t: string) => `/api/v1/%73hare/${t}`, 200],
    ["the page address in another request's query", "GET", (t: string) => `/health?from=${encodeURIComponent(`/share/${t}`)}`, null],
  ] as const)("%s", async (_name, method, url, status) => {
    const response = await app.inject({
      method,
      url: url(token),
      ...(method === "POST" ? { payload: { name: "Sam", email: "sam@client.test", passcode: "9999" } } : {}),
    });
    if (status) expect(response.statusCode, response.body).toBe(status);
    const log = lines.join("");
    expect(log).toContain("incoming request");
    expect(log).not.toContain(token);
    expect(log).toContain("[redacted]");
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();
  });

  it("keeps the rest of the address, and every other address, as it was", async () => {
    await app.inject({ method: "GET", url: `/api/v1/share/${token}/versions/none/download?part=1` });
    await asOwnerA("GET", "/share-links?assetId=asset-a");
    const urls = lines.map((line) => (JSON.parse(line) as { req?: { url: string } }).req?.url).filter(Boolean);
    expect(urls).toEqual([
      "/api/v1/share/[redacted]/versions/none/download?part=1",
      "/api/v1/workspace/share-links?assetId=asset-a",
    ]);
  });
});

describe("the token that stops mails", () => {
  it.each([
    ["the page", "GET", "/api/v1/notifications/unsubscribe/", 200],
    ["the button", "POST", "/api/v1/notifications/unsubscribe/", 404],
    ["an escaped letter", "GET", "/api/v1/notifications/%75nsubscribe/", 200],
  ] as const)("is in no log line: %s", async (_name, method, path, status) => {
    const stop = loadShareTokens().stopEmailsToken("9b1a4a3e-0000-4000-8000-000000000000");
    expect((await app.inject({ method, url: `${path}${stop}` })).statusCode).toBe(status);
    const log = lines.join("");
    expect(log).toContain("[redacted]");
    expect(log).not.toContain(stop);
  });
});

it("a guest's code and session are in no log line, whether the code is right or wrong", async () => {
  const link = await makeLink();
  const guest = new Browser();
  const entered = await guest.enter(link.token, { name: "Gina", email: "gina@client.test" });
  const session = String(entered.headers["set-cookie"]).split(";")[0]!.split("=")[1]!;
  const share = `/api/v1/share/${link.token}`;
  expect((await guest.send("POST", `${share}/verification`, {})).statusCode).toBe(202);
  const { code } = guestCodes.at(-1)!;
  const wrong = code === "000000" ? "111111" : "000000";
  expect((await guest.send("POST", `${share}/verification/confirm`, { code: wrong })).statusCode).toBe(422);
  expect((await guest.send("POST", `${share}/verification/confirm`, { code })).statusCode).toBe(200);
  const log = lines.join("");
  expect(log).toContain("/verification/confirm");
  for (const secret of [`"${code}"`, `"${wrong}"`, session, link.token, "gina@client.test"]) expect(log).not.toContain(secret);
});
