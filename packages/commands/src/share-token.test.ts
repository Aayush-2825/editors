import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createShareTokens, loadShareTokens } from "./share-token.js";

const [A, B] = ["a".repeat(32), "b".repeat(40)];
const LINK = "0b9c1c0e-7a53-4d0b-9a63-0f6a3a1d2b11";

describe("share link tokens", () => {
  it("are an HMAC of the link's id, under the key the link names", () => {
    const tokens = createShareTokens(`k2:${B}, k1:${A}`);
    expect(tokens.currentKeyId).toBe("k2");
    expect(tokens.token(LINK, "k1")).toBe(createHmac("sha256", A).update(LINK).digest("base64url"));
    expect(tokens.token(LINK, "k2")).toBe(createHmac("sha256", B).update(LINK).digest("base64url"));
    expect(tokens.token(LINK, "k0")).toBeNull();
  });

  it("refuse a short secret, a missing id and a repeated one, without repeating the value", () => {
    for (const bad of ["k1:short-secret", `:${A}`, A, `k1:${A},k1:${B}`, `k1:${A},`]) {
      expect(() => createShareTokens(bad)).toThrow(/^SHARE_LINK_TOKEN_KEYS: key \d/);
      try {
        createShareTokens(bad);
      } catch (error) {
        expect((error as Error).message).not.toMatch(/short-secret|aaaa|bbbb/);
      }
    }
  });

  it("need a key in production only", () => {
    expect(() => loadShareTokens({ NODE_ENV: "production" })).toThrow("SHARE_LINK_TOKEN_KEYS is required in production.");
    expect(loadShareTokens({}).currentKeyId).toBe("dev");
    expect(loadShareTokens({ NODE_ENV: "production", SHARE_LINK_TOKEN_KEYS: `k1:${A}` }).currentKeyId).toBe("k1");
  });
});

describe("stop these emails", () => {

  it("reads back what it wrote, also after the key was rotated", () => {
    const token = createShareTokens(`k1:${A}`).stopEmailsToken(LINK);
    expect(createShareTokens(`k2:${B},k1:${A}`).readStopEmailsToken(token)).toBe(LINK);
  });

  it("reads nothing else: another mail, another key, a share token", () => {
    const tokens = createShareTokens(`k1:${A}`);
    const token = tokens.stopEmailsToken(LINK);
    const forged = [token.replace("-7a53-", "-7a54-"), `${token}x`, `${token}.x`, token.replace("k1", "k2"), tokens.token(LINK, "k1")!, ""];
    for (const other of [...forged, createShareTokens(`k1:${B}`).stopEmailsToken(LINK)]) expect(tokens.readStopEmailsToken(other)).toBeNull();
  });
});

it("a passcode's mark says whether two are the same, and nothing without the key", () => {
  const [one, other] = [createShareTokens(`k1:${A}`), createShareTokens(`k1:${B}`)];
  expect(one.passcodeMark("4321")).toBe(one.passcodeMark("4321"));
  expect(new Set([one.passcodeMark("4321"), one.passcodeMark("4322"), other.passcodeMark("4321"), one.token("4321", "k1")]).size).toBe(4);
});
